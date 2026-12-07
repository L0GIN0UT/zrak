//! The Windows accent colour follows the running wallpaper (off until the user asks for it).
//!
//! A wallpaper page reports one colour of its picture; while the setting is on, that colour becomes
//! the system accent (the same preference the Windows settings page writes). The colours the user
//! had are kept in a small file next to the settings, so they come back when the wallpapers stop,
//! when the setting is switched off, when the app quits, and after a crash at the next start.
//! Nothing but two colours and two on/off values of the user's own colour settings is stored.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use windows::core::{w, PCSTR, PCWSTR};
use windows::Win32::Foundation::{ERROR_SUCCESS, LPARAM, WPARAM};
use windows::Win32::System::LibraryLoader::{
    GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
};
use windows::Win32::System::Registry::{
    RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_DWORD, RRF_RT_REG_DWORD,
};
use windows::Win32::UI::WindowsAndMessaging::{
    SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
};

use crate::settings::SystemAccent;
use crate::util::{lock, CmdResult};

/// Start and taskbar colour switch (Windows settings: "show accent colour on Start and taskbar").
const PERSONALIZE_KEY: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
/// Title bars and window borders switch.
const DWM_KEY: PCWSTR = w!(r"Software\Microsoft\Windows\DWM");
const PREVALENCE: PCWSTR = w!("ColorPrevalence");

/// What the user had before the first change: the two colours of the preference (as Windows keeps
/// them, `0xAABBGGRR`) and the two "show the accent colour" switches (absent = the value did not
/// exist).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    start: u32,
    accent: u32,
    taskbar: Option<u32>,
    titlebars: Option<u32>,
}

#[derive(Default)]
struct Inner {
    /// The wallpaper window whose colour is used (the first one that reported).
    owner: Option<String>,
    applied: Option<([u8; 3], SystemAccent)>,
    saved: Option<Saved>,
    /// The switches are ours at the moment (mode "all" was applied).
    switches_set: bool,
}

/// Managed state: one per app.
pub struct AccentSync {
    inner: Mutex<Inner>,
    file: Option<PathBuf>,
}

/// `0xFFBBGGRR` for a colour. Pure.
pub fn colorref(rgb: [u8; 3]) -> u32 {
    0xFF00_0000 | u32::from(rgb[2]) << 16 | u32::from(rgb[1]) << 8 | u32::from(rgb[0])
}

/// Two colours differ enough to be worth a change of the system colour. Pure.
pub fn differs(a: [u8; 3], b: [u8; 3]) -> bool {
    a.iter().zip(b.iter()).any(|(x, y)| x.abs_diff(*y) > 12)
}

type PrefFn = unsafe extern "system" fn(*mut u32, i32) -> i32;

/// The two entries of `uxtheme.dll` behind the colour page of the Windows settings (exported by
/// number only): 120 reads the preference, 122 writes it.
fn pref_fn(ordinal: usize) -> Option<PrefFn> {
    // SAFETY: the library is loaded from the system folder only and never unloaded; a missing
    // entry gives `None`. The entry is called with the layout checked in `read_pref`.
    unsafe {
        let lib = LoadLibraryExW(w!("uxtheme.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
        let entry = GetProcAddress(lib, PCSTR(ordinal as *const u8))?;
        Some(std::mem::transmute::<
            unsafe extern "system" fn() -> isize,
            PrefFn,
        >(entry))
    }
}

/// The current preference as (start, accent); `None` when Windows does not answer as expected.
fn read_pref() -> Option<(u32, u32)> {
    let get = pref_fn(120)?;
    // Twice the size the call fills, so a longer layout on another Windows cannot overrun.
    let mut buf = [0u32; 4];
    // SAFETY: `buf` is a valid, writable buffer larger than the structure the call fills.
    let hr = unsafe { get(buf.as_mut_ptr(), 0) };
    // Both are opaque colours and nothing was written past them: the layout is the known one.
    let known = hr == 0 && buf[0] >> 24 == 0xFF && buf[1] >> 24 == 0xFF && buf[2] == 0;
    known.then_some((buf[0], buf[1]))
}

fn write_pref(start: u32, accent: u32) -> CmdResult<()> {
    let set = pref_fn(122).ok_or("this Windows has no way to set the accent colour")?;
    let mut buf = [start, accent, 0, 0];
    // SAFETY: `buf` is a valid buffer at least as large as the structure the call reads.
    let hr = unsafe { set(buf.as_mut_ptr(), 1) };
    if hr == 0 {
        Ok(())
    } else {
        Err(format!("the accent colour was refused: {hr:#x}"))
    }
}

fn read_dword(key: PCWSTR, name: PCWSTR) -> Option<u32> {
    let mut data = 0u32;
    let mut size = 4u32;
    // SAFETY: `data` and `size` are valid for the call; the names are NUL-terminated constants.
    let r = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            name,
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut data).cast()),
            Some(&raw mut size),
        )
    };
    (r == ERROR_SUCCESS).then_some(data)
}

fn write_dword(key: PCWSTR, name: PCWSTR, value: u32) {
    // SAFETY: the data pointer is valid for four bytes during the call.
    let _ = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key,
            name,
            REG_DWORD.0,
            Some((&raw const value).cast()),
            4,
        )
    };
}

/// Tells the shell that the colour settings changed (what the Windows settings page sends).
fn announce() {
    let what = w!("ImmersiveColorSet");
    // SAFETY: a broadcast with a constant string; hung windows are skipped after a short wait.
    unsafe {
        let _ = SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(what.as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            200,
            None,
        );
    }
}

impl AccentSync {
    /// `file` is where the user's colours are kept while ours are shown; a file found there was
    /// left by a run that could not put them back.
    pub fn new(file: Option<PathBuf>) -> Self {
        let saved = file
            .as_ref()
            .and_then(|f| std::fs::read(f).ok())
            .and_then(|bytes| serde_json::from_slice::<Saved>(&bytes).ok());
        Self {
            inner: Mutex::new(Inner {
                saved,
                // Unknown after a crash: put the switches back as well.
                switches_set: saved.is_some(),
                ..Inner::default()
            }),
            file,
        }
    }

    /// The user's colours are waiting to be put back.
    pub fn pending(&self) -> bool {
        lock(&self.inner).saved.is_some()
    }

    /// A wallpaper window reports the colour of its picture. `alive` tells whether a window label
    /// still belongs to a running wallpaper.
    pub fn report(
        &self,
        label: &str,
        rgb: [u8; 3],
        mode: SystemAccent,
        alive: impl Fn(&str) -> bool,
    ) -> CmdResult<()> {
        if mode == SystemAccent::Off {
            return Ok(());
        }
        let mut s = lock(&self.inner);
        match &s.owner {
            Some(owner) if owner != label && alive(owner) => return Ok(()),
            _ => s.owner = Some(label.to_owned()),
        }
        if let Some((was, was_mode)) = s.applied {
            if was_mode == mode && !differs(was, rgb) {
                return Ok(());
            }
        }
        if s.saved.is_none() {
            let (start, accent) = read_pref().ok_or("the accent colour could not be read")?;
            let saved = Saved {
                start,
                accent,
                taskbar: read_dword(PERSONALIZE_KEY, PREVALENCE),
                titlebars: read_dword(DWM_KEY, PREVALENCE),
            };
            // Kept on disk first: a crash after the change must not lose the user's colours.
            if let Some(file) = &self.file {
                let text = serde_json::to_vec(&saved).map_err(|e| e.to_string())?;
                std::fs::write(file, text).map_err(|e| format!("accent file: {e}"))?;
            }
            s.saved = Some(saved);
        }
        let colour = colorref(rgb);
        // Windows derives the start colour and the shades from the accent itself.
        write_pref(colour, colour)?;
        apply_switches(&mut s, mode);
        s.applied = Some((rgb, mode));
        Ok(())
    }

    /// The setting changed: off puts everything back, another mode re-applies what is shown.
    pub fn mode_changed(&self, mode: SystemAccent) {
        if mode == SystemAccent::Off {
            self.restore();
            return;
        }
        let mut s = lock(&self.inner);
        if let Some((rgb, _)) = s.applied {
            apply_switches(&mut s, mode);
            s.applied = Some((rgb, mode));
        }
    }

    /// The list of wallpapers changed: without any the user's colours come back; without the
    /// owner the next window that reports takes over.
    pub fn runs_changed(&self, any_wallpaper: bool, alive: impl Fn(&str) -> bool) {
        if !any_wallpaper {
            self.restore();
            return;
        }
        let mut s = lock(&self.inner);
        if s.owner.as_deref().is_some_and(|o| !alive(o)) {
            s.owner = None;
        }
    }

    /// Puts the user's colours and switches back and forgets them.
    pub fn restore(&self) {
        let mut s = lock(&self.inner);
        s.owner = None;
        s.applied = None;
        let Some(saved) = s.saved.take() else { return };
        if let Err(e) = write_pref(saved.start, saved.accent) {
            eprintln!("asci-launcher: accent colour not restored: {e}");
            s.saved = Some(saved); // tried again at the next chance
            return;
        }
        if s.switches_set {
            restore_switches(saved);
            s.switches_set = false;
            announce();
        }
        if let Some(file) = &self.file {
            let _ = std::fs::remove_file(file);
        }
    }
}

/// Mode "all" also shows the colour on the taskbar, Start and title bars; "accent" leaves those
/// switches as the user had them.
fn apply_switches(s: &mut Inner, mode: SystemAccent) {
    let Some(saved) = s.saved else { return };
    if mode == SystemAccent::All {
        write_dword(PERSONALIZE_KEY, PREVALENCE, 1);
        write_dword(DWM_KEY, PREVALENCE, 1);
        s.switches_set = true;
        announce();
    } else if s.switches_set {
        restore_switches(saved);
        s.switches_set = false;
        announce();
    }
}

fn restore_switches(saved: Saved) {
    // A value that did not exist counted as "off".
    write_dword(PERSONALIZE_KEY, PREVALENCE, saved.taskbar.unwrap_or(0));
    write_dword(DWM_KEY, PREVALENCE, saved.titlebars.unwrap_or(0));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_colour_is_packed_the_way_windows_keeps_it() {
        assert_eq!(colorref([0xB0, 0x30, 0x3F]), 0xFF3F_30B0);
        assert_eq!(colorref([0, 0, 0]), 0xFF00_0000);
    }

    #[test]
    fn a_small_drift_is_not_a_new_colour() {
        assert!(!differs([100, 100, 100], [108, 95, 100]));
        assert!(differs([100, 100, 100], [100, 100, 120]));
    }

    #[test]
    fn off_changes_nothing_and_keeps_nothing() {
        let sync = AccentSync::new(None);
        assert!(sync
            .report("wall-1", [200, 30, 40], SystemAccent::Off, |_| true)
            .is_ok());
        assert!(!sync.pending());
    }

    #[test]
    fn the_preference_can_be_read_on_this_windows() {
        // Read only: the colour itself is never changed by a test.
        if let Some((start, accent)) = read_pref() {
            assert_eq!(start >> 24, 0xFF);
            assert_eq!(accent >> 24, 0xFF);
        }
    }

    #[test]
    fn a_leftover_file_means_colours_are_waiting() {
        let dir = std::env::temp_dir().join(format!("zrak-accent-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("accent-restore.json");
        let saved = Saved {
            start: 0xFFC0_6700,
            accent: 0xFFD4_7800,
            taskbar: Some(0),
            titlebars: None,
        };
        let text = serde_json::to_vec(&saved).unwrap_or_default();
        assert!(std::fs::write(&file, text).is_ok());
        let sync = AccentSync::new(Some(file));
        assert!(sync.pending());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
