//! What keeps wallpaper mode honest over the life of the app: the hidden start, the render pause
//! while nobody can see the window, the way out (tray, exit), and recovery after Explorer restarts.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder};

use crate::commands::{hwnd_from, main_hwnd, on_main};
use crate::stats::StatsStore;
use crate::tray;
use crate::util::CmdResult;
use crate::wallpaper::{self, WallpaperState, WINDOW_GONE};

/// How long a hidden, attached window may take to draw its first frame before it is shown anyway.
const FIRST_FRAME_WAIT: Duration = Duration::from_secs(3);
/// How long recovery waits for Explorer to come back.
const EXPLORER_WAIT: Duration = Duration::from_secs(60);
const MONITOR_PERIOD: Duration = Duration::from_millis(500);

/// The user asked to quit: a closed window is not a reason to keep running then.
static QUITTING: AtomicBool = AtomicBool::new(false);
static RECOVERING: AtomicBool = AtomicBool::new(false);

/// Whether the page has been told to stop rendering.
#[derive(Default)]
pub struct RenderPause(AtomicBool);

impl RenderPause {
    #[cfg(feature = "spike")]
    pub fn get(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

/// Attaches the (still hidden) main window to the desktop, waits for the page's first frame, then
/// shows it: the user never sees a small window, and the wallpaper is only replaced by a picture.
pub fn attach_when_ready(app: &AppHandle) -> CmdResult<()> {
    let raw = main_hwnd(app)?;
    let a = app.clone();
    on_main(app, move || {
        wallpaper::attach(&a.state::<WallpaperState>(), hwnd_from(raw), false)
    })
    .and_then(|r| r.map(|_| ()))?;
    let store = app.state::<StatsStore>();
    let end = Instant::now() + FIRST_FRAME_WAIT;
    while Instant::now() < end && !store.latest().is_some_and(|s| s.report.frames > 0) {
        sleep(25);
    }
    on_main(app, move || wallpaper::show(hwnd_from(raw))).and_then(|r| r)
}

fn wait_for_explorer() -> CmdResult<()> {
    let end = Instant::now() + EXPLORER_WAIT;
    while Instant::now() < end {
        if wallpaper::progman_exists() {
            sleep(500); // let Explorer finish building its desktop windows
            return Ok(());
        }
        sleep(250);
    }
    Err("Explorer did not come back".into())
}

/// Builds a fresh main window from the configuration (hidden) once the old one is gone.
fn recreate_window(app: &AppHandle) -> CmdResult<()> {
    let end = Instant::now() + Duration::from_secs(5);
    while app.get_webview_window("main").is_some() && Instant::now() < end {
        sleep(50);
    }
    let conf = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or("no window in the configuration")?;
    WebviewWindowBuilder::from_config(app, &conf)
        .and_then(WebviewWindowBuilder::build)
        .map_err(|e| format!("could not recreate the window: {e}"))?;
    wallpaper::clear(&app.state::<WallpaperState>());
    app.state::<StatsStore>().clear();
    attach_when_ready(app)
}

fn recover_inner(app: &AppHandle, force: bool) -> CmdResult<()> {
    if !wallpaper::is_attached(&app.state::<WallpaperState>()) {
        return Ok(()); // wallpaper mode is not wanted: nothing to restore
    }
    wait_for_explorer()?;
    let Ok(raw) = main_hwnd(app) else {
        return recreate_window(app);
    };
    let a = app.clone();
    let result = on_main(app, move || {
        wallpaper::reattach(&a.state::<WallpaperState>(), hwnd_from(raw), force)
    })
    .and_then(|r| r);
    match result {
        Ok(_) => Ok(()),
        Err(e) if e == WINDOW_GONE => recreate_window(app),
        Err(e) => Err(e),
    }
}

/// Re-attaches after an Explorer restart (the desktop windows were destroyed and rebuilt), and
/// recreates the window if it was destroyed with them. Runs on its own thread; one at a time.
pub fn recover(app: &AppHandle, force: bool) {
    if QUITTING.load(Ordering::Relaxed) || RECOVERING.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(e) = recover_inner(app, force) {
        eprintln!("asci-launcher: wallpaper recovery failed: {e}");
    }
    RECOVERING.store(false, Ordering::SeqCst);
}

/// Tells the page to stop or resume its frame loop (WebView2 keeps `visibilityState` at "visible"
/// for a minimised window, so only this side knows). Constant script, no data from outside.
fn tell_page(app: &AppHandle, paused: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let script = if paused {
            "window.__asciPause?.(true)"
        } else {
            "window.__asciPause?.(false)"
        };
        let _ = window.eval(script);
    }
}

/// Watches whether anybody can see the window and keeps the tray menu in step with the state.
/// Paused means: minimised, or (in wallpaper mode) a full-screen app covers the desktop.
pub fn spawn_monitor(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last: Option<(isize, bool)> = None;
        loop {
            std::thread::sleep(MONITOR_PERIOD);
            let attached = wallpaper::is_attached(&app.state::<WallpaperState>());
            tray::sync(&app, attached);
            let Ok(raw) = main_hwnd(&app) else {
                last = None;
                continue;
            };
            let hwnd = hwnd_from(raw);
            let paused = wallpaper::is_window(hwnd)
                && (wallpaper::is_minimized(hwnd) || (attached && wallpaper::query_covered()));
            app.state::<RenderPause>()
                .0
                .store(paused, Ordering::Relaxed);
            // A paused state is repeated every tick: the page may not have been ready to hear it.
            if paused || last != Some((raw, paused)) {
                tell_page(&app, paused);
            }
            last = Some((raw, paused));
        }
    });
}

/// Leaves wallpaper mode, keeping the app as a normal window (tray: "Exit wallpaper mode").
pub fn exit_wallpaper_mode(app: &AppHandle) {
    let state = app.state::<WallpaperState>();
    if !wallpaper::is_attached(&state) {
        return;
    }
    match main_hwnd(app) {
        Ok(raw) => {
            if let Err(e) = wallpaper::detach(&state, hwnd_from(raw), true) {
                eprintln!("asci-launcher: could not leave wallpaper mode: {e}");
            }
        }
        Err(_) => wallpaper::clear(&state),
    }
}

/// Quits the app (tray: "Quit"); the detach happens in the exit handler.
pub fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::Relaxed);
    app.exit(0);
}

/// Detaches before the app goes away so that no normal window flashes and the desktop is left tidy.
fn detach_for_exit(app: &AppHandle) {
    let state = app.state::<WallpaperState>();
    if !wallpaper::is_attached(&state) {
        return;
    }
    match main_hwnd(app) {
        Ok(raw) => {
            let _ = wallpaper::detach(&state, hwnd_from(raw), false);
        }
        Err(_) => wallpaper::clear(&state),
    }
}

/// Whether a request to exit must be refused so that wallpaper mode can be recovered: it came from
/// the window going away (no exit code), wallpaper mode is on and the user did not ask to quit.
fn must_keep_running(code: Option<i32>, attached: bool, quitting: bool) -> bool {
    code.is_none() && attached && !quitting
}

/// The application's run-loop callback.
pub fn on_run_event(app: &AppHandle, event: &RunEvent) {
    match event {
        RunEvent::ExitRequested { code, api, .. } => {
            let attached = wallpaper::is_attached(&app.state::<WallpaperState>());
            if must_keep_running(*code, attached, QUITTING.load(Ordering::Relaxed)) {
                // The window was destroyed under us (Explorer died): keep the process, bring the
                // wallpaper back when Explorer returns.
                api.prevent_exit();
                let app = app.clone();
                std::thread::spawn(move || recover(&app, false));
            } else {
                detach_for_exit(app);
            }
        }
        RunEvent::Exit => {
            detach_for_exit(app);
            tray::remove(app);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::must_keep_running;

    #[test]
    fn a_vanished_window_in_wallpaper_mode_is_recovered_not_exited() {
        assert!(must_keep_running(None, true, false));
        assert!(
            !must_keep_running(None, false, false),
            "normal window: closing quits"
        );
        assert!(
            !must_keep_running(Some(0), true, false),
            "an explicit exit is honoured"
        );
        assert!(!must_keep_running(None, true, true), "Quit always quits");
    }
}
