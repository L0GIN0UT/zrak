//! What keeps wallpaper mode honest over the life of the app: the hidden start, the render pause
//! while nobody can see the window, the way out (tray, exit), and recovery after Explorer restarts.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder};

use crate::commands::{hwnd_from, main_hwnd, on_main};
use crate::stats::StatsStore;
use crate::tray;
use crate::util::{lock, CmdResult};
use crate::wallpaper::{self, WallpaperState, WINDOW_GONE};

/// How long a hidden, attached window may take to draw its first frame before it is shown anyway.
const FIRST_FRAME_WAIT: Duration = Duration::from_secs(3);
/// How long recovery waits for Explorer to come back.
const EXPLORER_WAIT: Duration = Duration::from_secs(60);
const MONITOR_PERIOD: Duration = Duration::from_millis(500);

/// The user asked to quit: a closed window is not a reason to keep running then.
static QUITTING: AtomicBool = AtomicBool::new(false);
static RECOVERING: AtomicBool = AtomicBool::new(false);

/// Clears [`RECOVERING`] when recovery ends, however it ends.
struct RecoveryGuard;

impl Drop for RecoveryGuard {
    fn drop(&mut self) {
        RECOVERING.store(false, Ordering::SeqCst);
    }
}

/// Something the page should tell the user: why the app does not look the way it was asked to (the
/// wallpaper could not be set up, say). Plain text from this process, never from the page.
#[derive(Default)]
pub struct Notice(Mutex<Option<String>>);

impl Notice {
    pub fn get(&self) -> Option<String> {
        lock(&self.0).clone()
    }

    fn set(&self, text: String) {
        *lock(&self.0) = Some(text);
    }
}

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

/// Waits (at most [`FIRST_FRAME_WAIT`]) until the page has drawn its first frame.
fn wait_first_frame(app: &AppHandle) {
    let store = app.state::<StatsStore>();
    let end = Instant::now() + FIRST_FRAME_WAIT;
    while Instant::now() < end && !store.latest().is_some_and(|s| s.report.frames > 0) {
        sleep(25);
    }
}

/// Shows the (hidden at creation) main window once the page has drawn, so no blank frame flashes.
pub fn show_when_ready(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("show-window".into())
        .spawn({
            let app = app.clone();
            move || {
                wait_first_frame(&app);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                }
            }
        });
    if spawned.is_err() {
        // No thread: show it now rather than never.
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
        }
    }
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
    wait_first_frame(app);
    on_main(app, move || wallpaper::show(hwnd_from(raw))).and_then(|r| r)
}

/// Tells the page about `text` (and remembers it for a page that loads later). The script is a
/// constant plus a JSON string literal, which cannot break out of the call.
fn tell_notice(app: &AppHandle, text: &str) {
    app.state::<Notice>().set(text.to_owned());
    if let (Some(window), Ok(literal)) =
        (app.get_webview_window("main"), serde_json::to_string(text))
    {
        let _ = window.eval(format!("window.__asciNotice?.({literal})"));
    }
}

/// The app must never be invisible: tells the user what went wrong and makes sure the window is on
/// screen. With no window left there is nothing to show, so the process ends (exit code 1).
fn surface_failure(app: &AppHandle, text: &str) {
    eprintln!("asci-launcher: {text}");
    let Some(window) = app.get_webview_window("main") else {
        app.exit(1);
        return;
    };
    tell_notice(app, text);
    let _ = window.unminimize();
    let _ = window.show();
}

/// A `--wallpaper` start failed: gives wallpaper mode up, leaves an ordinary visible window and says
/// why (the page shows the notice).
pub fn fall_back_to_window(app: &AppHandle, reason: &str) {
    if let Ok(raw) = main_hwnd(app) {
        let a = app.clone();
        let abandoned = on_main(app, move || {
            wallpaper::abandon(&a.state::<WallpaperState>(), hwnd_from(raw))
        })
        .and_then(|r| r);
        if let Err(e) = abandoned {
            eprintln!("asci-launcher: could not undo the wallpaper attach: {e}");
        }
    }
    surface_failure(app, &format!("Wallpaper mode could not start: {reason}"));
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
    if !wallpaper::is_wanted(&app.state::<WallpaperState>()) {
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
    let _guard = RecoveryGuard;
    if let Err(e) = recover_inner(app, force) {
        // Without a window the process would idle invisibly (the exit request was refused for
        // this very recovery): leave. With one, make sure it is on screen and says what happened.
        surface_failure(app, &format!("Wallpaper mode was lost: {e}"));
    }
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

/// Whether to send the pause state to the page: when it changed, or when the page's own report
/// (every 250 ms) still shows the old state, e.g. because it was not ready to hear the message.
fn should_tell_page(changed: bool, paused: bool, page_paused: Option<bool>) -> bool {
    changed || page_paused.is_some_and(|p| p != paused)
}

/// Watches whether anybody can see the window and keeps the tray menu in step with the state.
/// Paused means: minimised, or (in wallpaper mode) the desktop is hidden (see
/// [`wallpaper::query_covered`]).
pub fn spawn_monitor(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("pause-monitor".into())
        .spawn(move || {
            let mut last: Option<(isize, bool)> = None;
            let mut last_wanted: Option<bool> = None;
            loop {
                std::thread::sleep(MONITOR_PERIOD);
                let state = app.state::<WallpaperState>();
                let (attached, wanted) =
                    (wallpaper::is_attached(&state), wallpaper::is_wanted(&state));
                if last_wanted != Some(wanted) {
                    tray::sync(&app, wanted);
                    last_wanted = Some(wanted);
                }
                let Ok(raw) = main_hwnd(&app) else {
                    last = None;
                    continue;
                };
                let hwnd = hwnd_from(raw);
                let paused = wallpaper::is_window(hwnd)
                    && (wallpaper::is_minimized(hwnd)
                        || (attached && wallpaper::query_covered(hwnd)));
                app.state::<RenderPause>()
                    .0
                    .store(paused, Ordering::Relaxed);
                let page_paused = app.state::<StatsStore>().latest().map(|s| s.report.paused);
                let changed = last != Some((raw, paused));
                if should_tell_page(changed, paused, page_paused) {
                    tell_page(&app, paused);
                }
                last = Some((raw, paused));
            }
        });
    if let Err(e) = spawned {
        eprintln!("asci-launcher: the pause monitor could not start: {e}");
    }
}

/// Leaves wallpaper mode, keeping the app as a normal window (tray: "Exit wallpaper mode").
pub fn exit_wallpaper_mode(app: &AppHandle) {
    let state = app.state::<WallpaperState>();
    if !wallpaper::is_attached(&state) {
        // Waiting for a re-attach: the window is an ordinary one already, only the wish goes.
        wallpaper::clear(&state);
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
    use super::{must_keep_running, should_tell_page, RecoveryGuard, RECOVERING};
    use std::sync::atomic::Ordering;

    #[test]
    fn the_page_is_told_on_change_or_when_it_disagrees() {
        assert!(should_tell_page(true, false, None), "changed");
        assert!(
            !should_tell_page(false, false, None),
            "steady, page not reporting yet"
        );
        assert!(
            !should_tell_page(false, true, Some(true)),
            "steady and acknowledged"
        );
        assert!(
            should_tell_page(false, true, Some(false)),
            "paused but the page still draws"
        );
        assert!(
            should_tell_page(false, false, Some(true)),
            "resumed but the page is stopped"
        );
    }

    #[test]
    fn the_recovery_flag_is_cleared_even_when_recovery_panics() {
        RECOVERING.store(true, Ordering::SeqCst);
        let result = std::panic::catch_unwind(|| {
            let _guard = RecoveryGuard;
            std::panic::resume_unwind(Box::new("recovery blew up"));
        });
        assert!(result.is_err());
        assert!(!RECOVERING.load(Ordering::SeqCst));
    }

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
