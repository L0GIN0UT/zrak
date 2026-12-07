//! Start with Windows: one value in the per-user Run key (no administrator rights, no service),
//! or, when the user asks for the early start, one task of the Windows scheduler that runs at
//! sign-in (creating it needs an administrator's consent once; removing it does not).
//!
//! The entry is `"<this exe>" --autostart`. Task Manager's Startup tab keeps its own on/off switch
//! in `StartupApproved\Run`; the real state is "the Run value exists AND it is not switched off
//! there". Turning the setting on also clears a switch-off made there, so the user's last choice
//! wins; turning it off removes the Run value.

use std::path::Path;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
    HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ,
    REG_VALUE_TYPE,
};

use crate::util::CmdResult;

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVED_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
/// The value name in both keys.
pub const VALUE_NAME: &str = "Zrak";

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The command the Run value holds. Rejects a path that cannot be quoted safely. Pure.
pub fn run_command(exe: &Path) -> CmdResult<String> {
    let text = exe.to_str().ok_or("the program path is not valid text")?;
    if text.contains('"') || text.contains('\0') {
        return Err("the program path contains a quote".into());
    }
    Ok(format!("\"{text}\" --autostart"))
}

/// Task Manager's byte for an entry: an odd first byte (3) means "switched off"; 2 and 6 mean on.
/// A missing value counts as on. Pure.
pub fn approved(bytes: Option<&[u8]>) -> bool {
    bytes.and_then(|b| b.first()).is_none_or(|b| b & 1 == 0)
}

/// An open registry key, closed on drop.
struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        // SAFETY: the handle was opened by this module and is closed exactly once.
        let _ = unsafe { RegCloseKey(self.0) };
    }
}

fn open(path: &str, access: windows::Win32::System::Registry::REG_SAM_FLAGS) -> Option<Key> {
    let p = wide(path);
    let mut h = HKEY::default();
    // SAFETY: `p` is NUL-terminated and outlives the call; `h` is a valid out pointer.
    let r = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(p.as_ptr()),
            None,
            access,
            &raw mut h,
        )
    };
    (r == ERROR_SUCCESS).then_some(Key(h))
}

fn create(path: &str) -> CmdResult<Key> {
    let p = wide(path);
    let mut h = HKEY::default();
    // SAFETY: `p` is NUL-terminated and outlives the call; `h` is a valid out pointer.
    let r = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(p.as_ptr()),
            None,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            None,
            &raw mut h,
            None,
        )
    };
    if r == ERROR_SUCCESS {
        Ok(Key(h))
    } else {
        Err(format!("registry: error {}", r.0))
    }
}

/// Reads a value as raw bytes with its type; `None` when it does not exist.
fn read(key: &Key, name: &str) -> Option<(REG_VALUE_TYPE, Vec<u8>)> {
    let n = wide(name);
    let mut size = 0u32;
    let mut kind = REG_VALUE_TYPE(0);
    // SAFETY: `n` is NUL-terminated; a null data pointer asks for the size.
    let r = unsafe {
        RegQueryValueExW(
            key.0,
            PCWSTR(n.as_ptr()),
            None,
            Some(&raw mut kind),
            None,
            Some(&raw mut size),
        )
    };
    if r != ERROR_SUCCESS {
        return None;
    }
    let mut buf = vec![0u8; size as usize];
    // SAFETY: `buf` is `size` bytes long and stays valid for the call.
    let r = unsafe {
        RegQueryValueExW(
            key.0,
            PCWSTR(n.as_ptr()),
            None,
            Some(&raw mut kind),
            Some(buf.as_mut_ptr()),
            Some(&raw mut size),
        )
    };
    (r == ERROR_SUCCESS).then(|| {
        buf.truncate(size as usize);
        (kind, buf)
    })
}

fn delete(key: &Key, name: &str) -> CmdResult<()> {
    let n = wide(name);
    // SAFETY: `n` is NUL-terminated and outlives the call.
    let r = unsafe { RegDeleteValueW(key.0, PCWSTR(n.as_ptr())) };
    if r == ERROR_SUCCESS || r == ERROR_FILE_NOT_FOUND {
        Ok(())
    } else {
        Err(format!("registry: error {}", r.0))
    }
}

/// Whether entry `name` is set and not switched off in Task Manager.
pub fn is_enabled_as(name: &str) -> bool {
    let Some(run) = open(RUN_KEY, KEY_READ) else {
        return false;
    };
    if read(&run, name).is_none() {
        return false;
    }
    let flags = open(APPROVED_KEY, KEY_READ).and_then(|k| read(&k, name));
    approved(flags.as_ref().map(|(_, b)| b.as_slice()))
}

/// Sets or removes entry `name` (`command` is the Run value).
pub fn set_as(name: &str, enabled: bool, command: &str) -> CmdResult<()> {
    if enabled {
        let run = create(RUN_KEY)?;
        let n = wide(name);
        let data: Vec<u8> = wide(command).iter().flat_map(|u| u.to_le_bytes()).collect();
        // SAFETY: `n` is NUL-terminated; `data` is a NUL-terminated UTF-16 string as REG_SZ needs.
        let r = unsafe { RegSetValueExW(run.0, PCWSTR(n.as_ptr()), None, REG_SZ, Some(&data)) };
        if r != ERROR_SUCCESS {
            return Err(format!("registry: error {}", r.0));
        }
        // A switch-off made in Task Manager is overruled by the user's choice here.
        if let Some(k) = open(APPROVED_KEY, KEY_SET_VALUE) {
            delete(&k, name)?;
        }
        Ok(())
    } else {
        if let Some(run) = open(RUN_KEY, KEY_SET_VALUE) {
            delete(&run, name)?;
        }
        if let Some(k) = open(APPROVED_KEY, KEY_SET_VALUE) {
            delete(&k, name)?;
        }
        Ok(())
    }
}

/// Real state: the app starts with Windows, the usual way or the early one.
pub fn is_enabled() -> bool {
    is_enabled_as(VALUE_NAME) || fast_enabled()
}

/// Turns the start with Windows on (for the running exe) or off. Off removes the early start too;
/// on leaves an early start as it is.
pub fn set(enabled: bool) -> CmdResult<()> {
    if enabled {
        if fast_enabled() {
            return Ok(());
        }
        let exe = std::env::current_exe().map_err(|e| format!("program path: {e}"))?;
        set_as(VALUE_NAME, true, &run_command(&exe)?)
    } else {
        set_as(VALUE_NAME, false, "")?;
        match user_sid() {
            Ok(sid) => remove_task(&task_name(&sid)),
            Err(_) => Ok(()),
        }
    }
}

// ---- the early start: a task of the Windows scheduler ---------------------------------------

/// `CREATE_NO_WINDOW`: no console window flashes up for the helper.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// How long an elevated helper may take (the consent prompt is answered before it starts).
const HELPER_WAIT_MS: u32 = 30_000;
/// How long the tool may take when run with this program's own rights.
const PLAIN_WAIT: std::time::Duration = std::time::Duration::from_secs(10);
/// `FILE_SHARE_READ`: others may read the file, nobody may write, rename or delete it.
const SHARE_READ_ONLY: u32 = 0x0000_0001;

/// The signed-in user's security identifier as text (names the task and its owner; never leaves
/// this PC).
fn user_sid() -> CmdResult<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut token = HANDLE::default();
    // SAFETY: `token` is a valid out pointer; the pseudo handle of this process needs no closing.
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) }
        .map_err(|e| format!("user token: {e}"))?;
    // u64 storage keeps the buffer aligned for the structure the call writes.
    let mut buf = [0u64; 32];
    let mut len = 0u32;
    // SAFETY: `buf` is writable for the size passed; `len` is a valid out pointer.
    let read = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            Some(buf.as_mut_ptr().cast()),
            u32::try_from(std::mem::size_of_val(&buf)).unwrap_or(0),
            &raw mut len,
        )
    };
    // SAFETY: the handle was opened above and is closed exactly once.
    let _ = unsafe { CloseHandle(token) };
    read.map_err(|e| format!("user token: {e}"))?;
    let mut text = PWSTR::null();
    // SAFETY: the buffer starts with a TOKEN_USER the call above filled; its SID pointer points
    // into the same buffer, which outlives this call.
    unsafe {
        let user = &*buf.as_ptr().cast::<TOKEN_USER>();
        ConvertSidToStringSidW(user.User.Sid, &raw mut text)
            .map_err(|e| format!("user id: {e}"))?;
    }
    // SAFETY: `text` is the NUL-terminated string the call allocated; it is freed exactly once.
    let sid = unsafe {
        let s = text.to_string().map_err(|e| format!("user id: {e}"));
        let _ = LocalFree(Some(HLOCAL(text.0.cast())));
        s?
    };
    if sid.starts_with("S-1-") && sid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        Ok(sid)
    } else {
        Err("unexpected user id".into())
    }
}

/// The task's name: one per Windows user.
pub fn task_name(sid: &str) -> String {
    format!("Zrak autostart {sid}")
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The task: at sign-in of this user, with the user's own rights, on battery too, never stopped
/// by the scheduler, at normal priority. The user may remove it without an administrator. Pure.
pub fn task_xml(exe: &Path, sid: &str) -> CmdResult<String> {
    let path = exe.to_str().ok_or("the program path is not valid text")?;
    if path.contains('"') || path.contains('\0') {
        return Err("the program path contains a quote".into());
    }
    let exe = xml_escape(path);
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Zrak: wallpapers at sign-in.</Description>
    <SecurityDescriptor>D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;{sid})</SecurityDescriptor>
  </RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>{sid}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>{sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>false</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>{exe}</Command><Arguments>--autostart</Arguments></Exec></Actions>
</Task>
"#
    ))
}

/// The scheduler's own command-line tool, from the system folder.
fn schtasks() -> std::path::PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    Path::new(&root).join("System32").join("schtasks.exe")
}

/// Runs the tool with this program's own rights; true when it reports success. A tool that does
/// not answer in [`PLAIN_WAIT`] is stopped and counts as a failure.
fn run_plain(args: &[&str]) -> bool {
    use std::os::windows::process::CommandExt;
    let spawned = std::process::Command::new(schtasks())
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let Ok(mut child) = spawned else { return false };
    let end = std::time::Instant::now() + PLAIN_WAIT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if std::time::Instant::now() < end => {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// Runs the tool after Windows asked for an administrator's consent. A refusal is an error.
fn run_elevated(params: &str) -> CmdResult<()> {
    use windows::core::w;
    use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let file = wide(&schtasks().to_string_lossy());
    let args = wide(params);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: u32::try_from(std::mem::size_of::<SHELLEXECUTEINFOW>()).unwrap_or(0),
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(args.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: `info` is fully initialised and its strings outlive the call.
    if let Err(e) = unsafe { ShellExecuteExW(&raw mut info) } {
        return Err(if e.code() == ERROR_CANCELLED.to_hresult() {
            "cancelled".into()
        } else {
            format!("the consent prompt failed: {e}")
        });
    }
    if info.hProcess.is_invalid() {
        return Err("the helper did not start".into());
    }
    let mut code = 1u32;
    // SAFETY: the process handle was returned by the call above and is closed exactly once.
    unsafe {
        let _ = WaitForSingleObject(info.hProcess, HELPER_WAIT_MS);
        let _ = GetExitCodeProcess(info.hProcess, &raw mut code);
        let _ = CloseHandle(info.hProcess);
    }
    if code == 0 {
        Ok(())
    } else {
        Err(format!("the scheduler refused the task ({code})"))
    }
}

fn task_exists(name: &str) -> bool {
    run_plain(&["/query", "/tn", name])
}

/// Registers the task from its definition: first with this program's rights, and only when that
/// is refused (`elevate`) through the consent prompt.
fn create_task(name: &str, xml: &str, elevate: bool) -> CmdResult<()> {
    use std::io::{Read, Write};
    use std::os::windows::fs::OpenOptionsExt;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let file =
        std::env::temp_dir().join(format!("zrak-autostart-{}-{stamp}.xml", std::process::id()));
    let mut bytes = vec![0xFF, 0xFE]; // UTF-16, as the definition says
    bytes.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
    // A new file, written and closed, then held open for READING until the tool has read it.
    // A handle that only reads lets the tool read too, while nobody can write, replace or remove
    // the file; what is held is checked to be what was written. (Holding it open for writing
    // would lock the tool itself out.)
    {
        let mut new = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file)
            .map_err(|e| format!("task file: {e}"))?;
        new.write_all(&bytes)
            .and_then(|()| new.flush())
            .map_err(|e| format!("task file: {e}"))?;
    }
    let mut held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(SHARE_READ_ONLY)
        .open(&file)
        .map_err(|e| format!("task file: {e}"))?;
    let mut back = Vec::with_capacity(bytes.len());
    held.read_to_end(&mut back)
        .map_err(|e| format!("task file: {e}"))?;
    if back != bytes {
        drop(held);
        let _ = std::fs::remove_file(&file);
        return Err("the task file was changed by another program".into());
    }
    let path = file.to_string_lossy().into_owned();
    let done = if run_plain(&["/create", "/tn", name, "/xml", &path, "/f"]) {
        Ok(())
    } else if elevate && !path.contains('"') {
        run_elevated(&format!(r#"/create /tn "{name}" /xml "{path}" /f"#))
    } else {
        Err("the scheduler refused the task".into())
    };
    drop(held);
    let _ = std::fs::remove_file(&file);
    done
}

fn remove_task(name: &str) -> CmdResult<()> {
    if !task_exists(name) {
        return Ok(());
    }
    if run_plain(&["/delete", "/tn", name, "/f"]) {
        return Ok(());
    }
    run_elevated(&format!(r#"/delete /tn "{name}" /f"#))
}

/// Whether Windows starts the app through the scheduler at sign-in.
pub fn fast_enabled() -> bool {
    user_sid().is_ok_and(|sid| task_exists(&task_name(&sid)))
}

/// Switches the early start on (the Run entry goes: the scheduler starts the app now) or off
/// (the usual start with Windows stays on).
pub fn set_fast(enabled: bool) -> CmdResult<()> {
    let sid = user_sid()?;
    let name = task_name(&sid);
    let exe = std::env::current_exe().map_err(|e| format!("program path: {e}"))?;
    if enabled {
        create_task(&name, &task_xml(&exe, &sid)?, true)?;
        if !task_exists(&name) {
            return Err("the task was not created".into());
        }
        set_as(VALUE_NAME, false, "")
    } else {
        remove_task(&name)?;
        set_as(VALUE_NAME, true, &run_command(&exe)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn the_run_value_quotes_the_path_and_adds_the_flag() {
        let exe = PathBuf::from(r"C:\Program Files\Zrak\zrak.exe");
        assert_eq!(
            run_command(&exe).as_deref(),
            Ok(r#""C:\Program Files\Zrak\zrak.exe" --autostart"#)
        );
        assert!(run_command(&PathBuf::from("C:\\a\"b.exe")).is_err());
    }

    #[test]
    fn task_manager_bytes_decide_whether_the_entry_counts() {
        assert!(approved(None), "no value: on");
        assert!(approved(Some(&[2, 0, 0, 0])));
        assert!(approved(Some(&[6, 0, 0, 0])));
        assert!(!approved(Some(&[3, 0, 0, 0, 1, 2])));
        assert!(approved(Some(&[])));
    }

    #[test]
    fn the_task_runs_this_program_for_this_user_and_is_never_stopped() {
        let exe = PathBuf::from(r"C:\Users\a&b\Zrak.exe");
        let xml = task_xml(&exe, "S-1-5-21-1-2-3-1001").unwrap_or_default();
        assert!(xml.contains(r"<Command>C:\Users\a&amp;b\Zrak.exe</Command>"));
        assert!(xml.contains("<Arguments>--autostart</Arguments>"));
        assert!(xml.contains("<UserId>S-1-5-21-1-2-3-1001</UserId>"));
        assert!(xml.contains("(A;;FA;;;S-1-5-21-1-2-3-1001)"));
        assert!(xml.contains("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>"));
        assert!(xml.contains("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"));
        assert!(xml.contains("<RunLevel>LeastPrivilege</RunLevel>"));
        assert!(task_xml(&PathBuf::from("C:\\a\"b.exe"), "S-1-5-21-1").is_err());
    }

    #[test]
    fn the_user_id_is_read() {
        assert!(user_sid().is_ok_and(|s| s.starts_with("S-1-")));
    }

    /// Registers and removes a throw-away task; skipped where this needs an administrator (the
    /// consent prompt is never raised by a test).
    #[test]
    fn a_throwaway_task_round_trips_where_allowed() {
        let Ok(sid) = user_sid() else { return };
        let name = format!("ZrakTest{} {sid}", std::process::id());
        let xml = task_xml(&PathBuf::from(r"C:\none.exe"), &sid).unwrap_or_default();
        if create_task(&name, &xml, false).is_err() {
            return;
        }
        let existed = task_exists(&name);
        let removed = run_plain(&["/delete", "/tn", &name, "/f"]);
        assert!(existed && removed);
        assert!(!task_exists(&name));
    }

    /// The same with no way to skip: where this program may register a task (an administrator's
    /// session, as the build and the checks of this project run), registering MUST work. Run it
    /// by name with `--ignored`; it is not part of the ordinary run because an ordinary user's
    /// session is refused by Windows and that is not a defect.
    #[test]
    #[ignore = "needs a session that may register scheduler tasks"]
    fn a_throwaway_task_is_registered_from_its_definition_file() {
        let sid = user_sid().unwrap_or_default();
        let name = format!("ZrakTestStrict{} {sid}", std::process::id());
        let xml = task_xml(
            &PathBuf::from(
                r"C:
one.exe",
            ),
            &sid,
        )
        .unwrap_or_default();
        let made = create_task(&name, &xml, false);
        let existed = task_exists(&name);
        let _ = run_plain(&["/delete", "/tn", &name, "/f"]);
        assert_eq!(
            made,
            Ok(()),
            "the scheduler could not read the definition file"
        );
        assert!(existed);
    }

    /// Writes, reads and removes a throw-away entry in the real per-user key.
    #[test]
    fn a_throwaway_entry_round_trips_in_the_registry() {
        let name = format!("ZrakTest{}", std::process::id());
        assert!(!is_enabled_as(&name));
        assert!(set_as(&name, true, "\"C:\\none.exe\" --autostart").is_ok());
        let on = is_enabled_as(&name);
        let removed = set_as(&name, false, "");
        assert!(on, "the value was written and read back");
        assert!(removed.is_ok());
        assert!(!is_enabled_as(&name), "the value is gone");
    }
}
