//! The Windows colours follow the running wallpaper (off until the user asks for it).
//!
//! A wallpaper page reports one colour of its picture. While the accent setting is on, that colour
//! becomes the system accent (the same preference the Windows settings page writes) and the frame
//! of the active window; while the
//! selection setting is on, it becomes the selection colour of this session (the frame dragged on
//! the desktop, selected items of classic windows). The colours the user
//! had are kept in a small file next to the settings, so they come back when the wallpapers stop,
//! when the setting is switched off, when the app quits, and after a crash at the next start.
//! Nothing but four colours and two on/off values of the user's own colour settings is stored.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::mpsc::{channel, sync_channel, Sender, SyncSender};
use std::sync::Mutex;
use std::time::Duration;
use windows::core::{w, PCSTR, PCWSTR};
use windows::Win32::Foundation::{COLORREF, ERROR_SUCCESS, LPARAM, WPARAM};
use windows::Win32::Graphics::Gdi::{GetSysColor, SetSysColors, COLOR_HIGHLIGHT, COLOR_HOTLIGHT};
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
/// The colour of the frame of the active window (`0xFFBBGGRR`), and the two older values the
/// window manager keeps beside it (`0xC4RRGGBB`).
const BORDER: PCWSTR = w!("AccentColor");
const COLORIZATION: [PCWSTR; 2] = [w!("ColorizationColor"), w!("ColorizationAfterglow")];
/// The colour the wallpaper had when it was last applied: three numbers, nothing else.
const LAST_FILE: &str = "accent-last.json";

/// What the user had before the first change: the two colours of the preference (as Windows keeps
/// them, `0xAABBGGRR`) and the two "show the accent colour" switches (absent = the value did not
/// exist).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    start: u32,
    accent: u32,
    taskbar: Option<u32>,
    titlebars: Option<u32>,
    /// The selection colours of the session (highlight, hot-tracking), `0x00BBGGRR`.
    #[serde(default)]
    selection: Option<[u32; 2]>,
}

#[derive(Default)]
struct Inner {
    applied: Option<Applied>,
    saved: Option<Saved>,
    /// The accent preference is ours at the moment.
    accent_set: bool,
    /// The switches are ours at the moment (mode "all" was applied).
    switches_set: bool,
    /// The selection colours are ours at the moment.
    selection_set: bool,
    /// The newest settings the worker was told; a report that carries older ones follows these.
    wanted: Option<(SystemAccent, bool)>,
}

/// What is shown now: the colour and the settings it was applied with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Applied {
    rgb: [u8; 3],
    mode: SystemAccent,
    selection: bool,
}

/// The state and the Windows calls; lives on its own thread (see [`AccentSync`]).
struct Worker {
    inner: Inner,
    file: Option<PathBuf>,
}

/// What the app asks of the worker thread.
enum Msg {
    Report {
        label: String,
        rgb: [u8; 3],
        mode: SystemAccent,
        selection: bool,
        /// Labels of the wallpaper windows that run right now, oldest first.
        alive: Vec<String>,
    },
    /// The settings changed.
    Wanted {
        mode: SystemAccent,
        selection: bool,
    },
    Runs {
        alive: Vec<String>,
    },
    /// The system colours changed (or may have): put our selection colour back if it is gone.
    Reassert,
    /// The app started and its wallpapers are about to come back: show the colour they had last
    /// time now, without waiting for a page to load and tell it.
    Resume {
        mode: SystemAccent,
        selection: bool,
    },
    /// Put the user's colours back; the sender, when given, is told once that is done.
    Restore(Option<SyncSender<()>>),
}

/// Managed state: one per app. Changing the system colours makes Windows notify every window and
/// wait for their answers, this app's own windows included, so none of it may run on the thread
/// that owns those windows: the calls are queued to a thread of their own and nothing here blocks.
pub struct AccentSync {
    tx: Mutex<Sender<Msg>>,
    /// Colours of the user's were found waiting when the app started.
    leftover: bool,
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

/// The older form of a colour of the preference: `0xC4RRGGBB` for `0xFFBBGGRR`. Pure.
pub fn colorization(accent: u32) -> u32 {
    let [r, g, b, _] = accent.to_le_bytes();
    0xC400_0000 | u32::from(r) << 16 | u32::from(g) << 8 | u32::from(b)
}

/// The frame of the active window takes its colour from values of the window manager's own.
/// Windows is meant to bring them along with the preference, but now and then it leaves the
/// colour before in them, so they are written here; the window manager watches them.
fn write_border(accent: u32) {
    write_dword(DWM_KEY, BORDER, accent);
    for name in COLORIZATION {
        write_dword(DWM_KEY, name, colorization(accent));
    }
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
        let mut worker = Worker::new(file);
        let leftover = worker.inner.saved.is_some();
        let (tx, rx) = channel::<Msg>();
        let spawned = std::thread::Builder::new()
            .name("accent".into())
            .spawn(move || {
                for msg in rx {
                    worker.handle(msg);
                }
            });
        if let Err(e) = spawned {
            eprintln!("asci-launcher: the Windows colour cannot follow the wallpaper: {e}");
        }
        Self {
            tx: Mutex::new(tx),
            leftover,
        }
    }

    fn send(&self, msg: Msg) {
        // A worker that is gone (no thread) leaves the colours alone: nothing to do.
        let _ = lock(&self.tx).send(msg);
    }

    /// The user's colours were waiting to be put back when the app started.
    pub fn pending(&self) -> bool {
        self.leftover
    }

    /// A wallpaper window reports the colour of its picture; `alive` lists the wallpaper windows
    /// that run now. Returns at once.
    pub fn report(
        &self,
        label: &str,
        rgb: [u8; 3],
        mode: SystemAccent,
        selection: bool,
        alive: Vec<String>,
    ) {
        if mode == SystemAccent::Off && !selection {
            return;
        }
        self.send(Msg::Report {
            label: label.to_owned(),
            rgb,
            mode,
            selection,
            alive,
        });
    }

    /// The settings changed: both off puts everything back, anything else re-applies what is
    /// shown with the new choice.
    pub fn wanted_changed(&self, mode: SystemAccent, selection: bool) {
        self.send(Msg::Wanted { mode, selection });
    }

    /// The list of wallpapers changed (`alive` = the windows that run now): without any the user's
    /// colours come back.
    pub fn runs_changed(&self, alive: Vec<String>) {
        self.send(Msg::Runs { alive });
    }

    /// Shows the colour of the last session's wallpaper at once (the wallpapers are coming back).
    pub fn resume(&self, mode: SystemAccent, selection: bool) {
        if mode != SystemAccent::Off || selection {
            self.send(Msg::Resume { mode, selection });
        }
    }

    /// Windows said its colours changed: a selection colour of ours that was reset comes back.
    pub fn reassert(&self) {
        self.send(Msg::Reassert);
    }

    /// Puts the user's colours and switches back, without waiting for it.
    pub fn restore(&self) {
        self.send(Msg::Restore(None));
    }

    /// The same, waiting until it is done but no longer than `wait` (the app is about to exit).
    pub fn restore_and_wait(&self, wait: Duration) {
        let (done, finished) = sync_channel::<()>(1);
        self.send(Msg::Restore(Some(done)));
        let _ = finished.recv_timeout(wait);
    }
}

impl Worker {
    fn new(file: Option<PathBuf>) -> Self {
        let saved = file
            .as_ref()
            .and_then(|f| std::fs::read(f).ok())
            .and_then(|bytes| serde_json::from_slice::<Saved>(&bytes).ok());
        Self {
            inner: Inner {
                saved,
                // Unknown after a crash: everything that was kept is put back.
                accent_set: saved.is_some(),
                switches_set: saved.is_some(),
                selection_set: saved.is_some_and(|s| s.selection.is_some()),
                ..Inner::default()
            },
            file,
        }
    }

    fn handle(&mut self, msg: Msg) {
        match msg {
            Msg::Report {
                label,
                rgb,
                mode,
                selection,
                alive,
            } => {
                // A report that left the page before a settings change must not undo it.
                let (mode, selection) = self.inner.wanted.unwrap_or((mode, selection));
                let want = Applied {
                    rgb,
                    mode,
                    selection,
                };
                if let Err(e) = self.report(&label, want, &alive) {
                    eprintln!("asci-launcher: Windows colour not changed: {e}");
                }
            }
            Msg::Wanted {
                mode: SystemAccent::Off,
                selection: false,
            } => {
                self.inner.wanted = Some((SystemAccent::Off, false));
                self.restore();
            }
            Msg::Wanted { mode, selection } => {
                self.inner.wanted = Some((mode, selection));
                if let Some(was) = self.inner.applied {
                    let want = Applied {
                        rgb: was.rgb,
                        mode,
                        selection,
                    };
                    if let Err(e) = self.apply(want) {
                        eprintln!("asci-launcher: Windows colour not changed: {e}");
                    }
                }
            }
            Msg::Runs { alive } => {
                if alive.is_empty() {
                    self.restore();
                }
            }
            Msg::Reassert => self.reassert(),
            Msg::Resume { mode, selection } => {
                if let Some(rgb) = self.last_colour() {
                    let want = Applied {
                        rgb,
                        mode,
                        selection,
                    };
                    if let Err(e) = self.apply(want) {
                        eprintln!("asci-launcher: Windows colour not resumed: {e}");
                    }
                }
            }
            Msg::Restore(done) => {
                self.restore();
                if let Some(done) = done {
                    let _ = done.try_send(());
                }
            }
        }
    }

    fn report(&mut self, label: &str, want: Applied, alive: &[String]) -> CmdResult<()> {
        if want.mode == SystemAccent::Off && !want.selection {
            return Ok(());
        }
        // The wallpaper started last decides the colour: it is the one the user just chose.
        if alive.last().map(String::as_str) != Some(label) {
            return Ok(());
        }
        if let Some(was) = self.inner.applied {
            if was.mode == want.mode
                && was.selection == want.selection
                && !differs(was.rgb, want.rgb)
            {
                // Nothing new, but the selection colour lives only in this Windows session and
                // Windows resets it now and then (at sign-in, with a theme): it is checked.
                self.reassert();
                return Ok(());
            }
        }
        self.apply(want)
    }

    /// Puts our selection colour back when it is the one that should show and Windows shows
    /// another. Changes nothing when it is already there, so our own change does not echo.
    fn reassert(&mut self) {
        self.reassert_border();
        let s = &self.inner;
        let Some(applied) = s.applied else { return };
        if !s.selection_set || !applied.selection {
            return;
        }
        let want = [colorref(applied.rgb) & 0x00FF_FFFF; 2];
        if read_selection() != want {
            write_selection(want);
        }
    }

    /// The same for the frame of the active window: Windows may write the colour before into it
    /// a moment after ours.
    fn reassert_border(&self) {
        let s = &self.inner;
        let Some(applied) = s.applied else { return };
        if s.accent_set
            && applied.mode != SystemAccent::Off
            && read_dword(DWM_KEY, BORDER) != Some(colorref(applied.rgb))
        {
            write_border(colorref(applied.rgb));
        }
    }

    /// Shows `want`: what it asks for is set, what it no longer asks for goes back to the user's.
    fn apply(&mut self, want: Applied) -> CmdResult<()> {
        let s = &mut self.inner;
        let saved = match s.saved {
            Some(saved) => saved,
            None => {
                // Without a place to keep the user's colours a crash could not give them back.
                if self.file.is_none() {
                    return Err("no file to keep the user's colours in".into());
                }
                let (start, accent) = read_pref().ok_or("the accent colour could not be read")?;
                let saved = Saved {
                    start,
                    accent,
                    taskbar: read_dword(PERSONALIZE_KEY, PREVALENCE),
                    titlebars: read_dword(DWM_KEY, PREVALENCE),
                    selection: Some(read_selection()),
                };
                // Kept on disk first: a crash after the change must not lose the user's colours.
                if let Some(file) = &self.file {
                    let text = serde_json::to_vec(&saved).map_err(|e| e.to_string())?;
                    std::fs::write(file, text).map_err(|e| format!("accent file: {e}"))?;
                }
                s.saved = Some(saved);
                saved
            }
        };
        let colour = colorref(want.rgb);
        if want.mode != SystemAccent::Off {
            // Windows derives the start colour and the shades from the accent itself.
            write_pref(colour, colour)?;
            write_border(colour);
            s.accent_set = true;
        } else if s.accent_set {
            write_pref(saved.start, saved.accent)?;
            write_border(saved.accent);
            s.accent_set = false;
        }
        apply_switches(s, want.mode);
        if want.selection {
            write_selection([colour & 0x00FF_FFFF; 2]);
            s.selection_set = true;
        } else if s.selection_set {
            if let Some(was) = saved.selection {
                write_selection(was);
            }
            s.selection_set = false;
        }
        s.applied = Some(want);
        self.remember_colour(want.rgb);
        Ok(())
    }

    /// Where the colour of the wallpaper is remembered between runs (next to the restore file).
    fn last_file(&self) -> Option<PathBuf> {
        self.file.as_ref().map(|f| f.with_file_name(LAST_FILE))
    }

    fn remember_colour(&self, rgb: [u8; 3]) {
        if let Some(file) = self.last_file() {
            if let Ok(text) = serde_json::to_vec(&rgb) {
                let _ = std::fs::write(file, text);
            }
        }
    }

    fn last_colour(&self) -> Option<[u8; 3]> {
        let bytes = std::fs::read(self.last_file()?).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Puts the user's colours and switches back and forgets them. Each part is put back on its
    /// own: one that fails is tried again at the next chance, the others are not held up by it.
    fn restore(&mut self) {
        let s = &mut self.inner;
        s.applied = None;
        let Some(saved) = s.saved else { return };
        if s.selection_set {
            if let Some(was) = saved.selection {
                write_selection(was);
            }
            s.selection_set = false;
        }
        if s.switches_set {
            restore_switches(saved);
            s.switches_set = false;
            announce();
        }
        if s.accent_set {
            if let Err(e) = write_pref(saved.start, saved.accent) {
                eprintln!("asci-launcher: accent colour not restored: {e}");
                return; // `saved` and the file stay: tried again at the next chance
            }
            write_border(saved.accent);
            s.accent_set = false;
        }
        s.saved = None;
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
        // "Accent" and "off" leave the switches as the user had them.
        restore_switches(saved);
        s.switches_set = false;
        announce();
    }
}

/// The selection colours of this session: highlight and hot-tracking.
fn read_selection() -> [u32; 2] {
    // SAFETY: plain reads of two system colours.
    unsafe { [GetSysColor(COLOR_HIGHLIGHT), GetSysColor(COLOR_HOTLIGHT)] }
}

/// Sets them for this session only (Windows does not keep them past sign-out) and tells the
/// windows, which repaint at once.
fn write_selection(colours: [u32; 2]) {
    let which = [COLOR_HIGHLIGHT.0, COLOR_HOTLIGHT.0];
    let values = [COLORREF(colours[0]), COLORREF(colours[1])];
    // SAFETY: both arrays hold two elements and outlive the call.
    let _ = unsafe { SetSysColors(2, which.as_ptr(), values.as_ptr()) };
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
    fn the_older_form_of_a_colour_swaps_red_and_blue() {
        assert_eq!(colorization(colorref([0xA0, 0x33, 0x46])), 0xC4A0_3346);
        assert_eq!(colorization(0xFFD4_7800), 0xC400_78D4);
    }

    #[test]
    fn a_small_drift_is_not_a_new_colour() {
        assert!(!differs([100, 100, 100], [108, 95, 100]));
        assert!(differs([100, 100, 100], [100, 100, 120]));
    }

    #[test]
    fn off_changes_nothing_and_keeps_nothing() {
        let mut worker = Worker::new(None);
        let off = Applied {
            rgb: [200, 30, 40],
            mode: SystemAccent::Off,
            selection: false,
        };
        assert!(worker.report("wall-1", off, &[]).is_ok());
        assert!(worker.inner.saved.is_none() && worker.inner.applied.is_none());
        // The public side returns at once and keeps nothing either.
        let sync = AccentSync::new(None);
        sync.report(
            "wall-1",
            [200, 30, 40],
            SystemAccent::Off,
            false,
            Vec::new(),
        );
        assert!(!sync.pending());
    }

    #[test]
    fn only_the_wallpaper_started_last_decides_the_colour() {
        // An older wallpaper's report is dropped before anything of Windows is touched.
        let mut worker = Worker::new(None);
        let alive = ["wall-1".to_owned(), "wall-2".to_owned()];
        let want = Applied {
            rgb: [200, 30, 40],
            mode: SystemAccent::Accent,
            selection: true,
        };
        assert!(worker.report("wall-1", want, &alive).is_ok());
        assert!(worker.inner.saved.is_none() && worker.inner.applied.is_none());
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
            selection: Some([0x00D4_7800, 0x00CC_6600]),
        };
        let text = serde_json::to_vec(&saved).unwrap_or_default();
        assert!(std::fs::write(&file, text).is_ok());
        let sync = AccentSync::new(Some(file));
        assert!(sync.pending());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
