//! Start with Windows: one value in the per-user Run key (no administrator rights, no service).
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

/// Real state of the app's own entry.
pub fn is_enabled() -> bool {
    is_enabled_as(VALUE_NAME)
}

/// Turns the app's own entry on (for the running exe) or off.
pub fn set(enabled: bool) -> CmdResult<()> {
    let command = if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("program path: {e}"))?;
        run_command(&exe)?
    } else {
        String::new()
    };
    set_as(VALUE_NAME, enabled, &command)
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
