//! A way to ask the running copy of THIS program to quit the normal way: `Zrak.exe --quit-running`.
//!
//! The uninstaller (and a person with a terminal) needs the wallpapers put back and the program
//! gone without killing it: a forced kill would skip the exit handler that detaches the wallpaper
//! windows. Each running copy owns a named event whose name comes from its exe path, so a portable
//! copy elsewhere is never touched. `--quit-running` sets the event and waits until it is gone
//! (the event disappears with the process).

use std::path::Path;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    CreateEventW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, INFINITE,
};

/// How long `--quit-running` waits for the other copy to go.
const GIVE_UP_AFTER: Duration = Duration::from_secs(15);

/// What `--quit-running` found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// No copy of this program was running.
    NotRunning,
    /// The copy was asked and has gone.
    Gone,
    /// The copy was asked and is still there.
    StillRunning,
}

/// The event's name for the program at `exe`: stable, per session, not guessable from outside the
/// path. Pure.
pub fn event_name(exe: &Path) -> String {
    let text = exe.to_string_lossy().to_lowercase();
    // FNV-1a: only a short stable tag of the path is needed.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.as_bytes() {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("Local\\ZrakQuit.{hash:016x}")
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The event this copy waits on. Owns the handle for the life of the process.
pub struct Listener(HANDLE);

// SAFETY: an event handle is a plain kernel handle; waiting on it from another thread is allowed.
unsafe impl Send for Listener {}

impl Listener {
    /// Creates the event for the program at `exe` (not signalled).
    pub fn create(exe: &Path) -> Result<Self, String> {
        let name = wide(&event_name(exe));
        // SAFETY: `name` is NUL-terminated and outlives the call; no security attributes; a
        // manual-reset event that starts unsignalled.
        unsafe { CreateEventW(None, true, false, PCWSTR(name.as_ptr())) }
            .map(Self)
            .map_err(|e| format!("CreateEventW: {e}"))
    }

    /// Blocks until the event is set (or the wait fails). True when it was set.
    pub fn wait(&self) -> bool {
        // SAFETY: the handle is valid for as long as `self` lives.
        unsafe { WaitForSingleObject(self.0, INFINITE) == WAIT_OBJECT_0 }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        // SAFETY: the handle was created by `create` and is closed exactly once, here.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// Starts the thread that quits the app the normal way when `--quit-running` asks.
pub fn spawn_listener(app: AppHandle) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let listener = match Listener::create(&exe) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("asci-launcher: no quit request channel: {e}");
            return;
        }
    };
    let spawned = std::thread::Builder::new()
        .name("quit-request".into())
        .spawn(move || {
            if listener.wait() {
                crate::lifecycle::quit(&app);
            }
        });
    if let Err(e) = spawned {
        eprintln!("asci-launcher: no quit request thread: {e}");
    }
}

fn open_for_signal(name: &[u16]) -> Option<HANDLE> {
    // SAFETY: `name` is NUL-terminated and outlives the call.
    unsafe { OpenEventW(EVENT_MODIFY_STATE, false, PCWSTR(name.as_ptr())) }.ok()
}

/// `--quit-running`: asks the copy of the program at `exe` to quit and waits until it has gone.
pub fn request(exe: &Path, give_up_after: Duration) -> Outcome {
    let name = wide(&event_name(exe));
    let Some(handle) = open_for_signal(&name) else {
        return Outcome::NotRunning;
    };
    // SAFETY: `handle` was just opened with the right to set it.
    let signalled = unsafe { SetEvent(handle) }.is_ok();
    // SAFETY: closing the handle opened above, once.
    let _ = unsafe { CloseHandle(handle) };
    if !signalled {
        return Outcome::StillRunning;
    }
    let started = Instant::now();
    loop {
        match open_for_signal(&name) {
            None => return Outcome::Gone,
            Some(h) => {
                // SAFETY: closing the probe handle opened above, once.
                let _ = unsafe { CloseHandle(h) };
            }
        }
        if started.elapsed() >= give_up_after {
            return Outcome::StillRunning;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Exit code of `--quit-running`: 0 when nothing is left running, 1 when the copy did not go.
pub fn run_cli() -> i32 {
    let Ok(exe) = std::env::current_exe() else {
        return 1;
    };
    match request(&exe, GIVE_UP_AFTER) {
        Outcome::NotRunning | Outcome::Gone => 0,
        Outcome::StillRunning => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn the_name_depends_on_the_path_only_and_ignores_case() {
        let a = event_name(Path::new(r"C:\Users\x\AppData\Local\Zrak\Zrak.exe"));
        assert_eq!(
            a,
            event_name(Path::new(r"c:\users\x\appdata\local\zrak\zrak.exe"))
        );
        assert_ne!(a, event_name(Path::new(r"D:\portable\Zrak.exe")));
        assert!(a.starts_with("Local\\ZrakQuit."));
    }

    #[test]
    fn a_request_reaches_the_listener_and_a_missing_one_is_not_an_error() {
        let exe = PathBuf::from(format!(r"C:\zrak-test\quit-{}.exe", std::process::id()));
        assert_eq!(request(&exe, Duration::from_secs(1)), Outcome::NotRunning);
        let Ok(listener) = Listener::create(&exe) else {
            return;
        };
        let waiting = std::thread::spawn(move || {
            let got = listener.wait();
            // Dropping the listener's handle is what a quitting process does.
            drop(listener);
            got
        });
        // The listener thread is still blocked: the request signals it, then sees the event go.
        assert_eq!(request(&exe, Duration::from_secs(5)), Outcome::Gone);
        assert_eq!(waiting.join().ok(), Some(true));
    }
}
