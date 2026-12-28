//! What keeps the app honest over its life: showing windows once they have drawn, the render pause
//! while nobody can see a window, closing the launcher while wallpapers run, the way out (tray,
//! exit) and recovery of the wallpapers after Explorer restarts.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, Window, WindowEvent};

use crate::commands::{hwnd_from, on_main};
use crate::export;
use crate::power::{self, Saver};
use crate::runs::{self, Run, RunKind, Runs};
use crate::settings::{CloseAction, LastWallpaper, Settings, SettingsStore, Switches};
use crate::stats::StatsStore;
use crate::tray;
use crate::util::{lock, CmdResult};
use crate::wallpaper::{self, monitor_fate, Fate, Place, WINDOW_GONE};

/// How long a hidden window may take to draw its first frame before it is shown anyway.
const FIRST_FRAME_WAIT: Duration = Duration::from_secs(3);
/// How long recovery waits for Explorer to come back.
const EXPLORER_WAIT: Duration = Duration::from_secs(60);
const MONITOR_PERIOD: Duration = Duration::from_millis(500);
/// How often the order of the desktop layers is looked at while a wallpaper runs.
const ORDER_PERIOD: Duration = Duration::from_millis(40);
/// The power status is read every this many monitor ticks (about 5 s).
const POWER_EVERY_TICKS: u32 = 10;
/// A monitor tick that comes later than this after the previous one means the PC slept.
const SLEEP_GAP_MS: u64 = 8_000;
/// After sign-in the shell needs a moment after Progman exists before a wallpaper can be attached.
/// Kept short: a wallpaper attached too early is found and put back by the monitor loop.
const AUTOSTART_SETTLE: Duration = Duration::from_millis(300);
/// How long the exit waits for the user's Windows colours to be put back.
const ACCENT_EXIT_WAIT: Duration = Duration::from_secs(3);

/// The user asked to quit: a closed window is not a reason to keep running then.
static QUITTING: AtomicBool = AtomicBool::new(false);
static RECOVERING: AtomicBool = AtomicBool::new(false);
/// The launcher window is hidden on purpose (in the tray): its page must not render.
static LAUNCHER_HIDDEN: AtomicBool = AtomicBool::new(false);
/// The launcher was closed while only windowed themes ran: leave when the last of them closes.
static EXIT_WHEN_IDLE: AtomicBool = AtomicBool::new(false);
/// `--autostart` is bringing the last wallpapers back: they are not recorded as "last" meanwhile.
static RESTORING: AtomicBool = AtomicBool::new(false);
/// Last reported maximised state of the launcher window.
static MAXIMIZED: AtomicBool = AtomicBool::new(false);

/// Close requests sent to the page so far, and the newest one it has acknowledged.
static CLOSE_SEQ: AtomicU64 = AtomicU64::new(0);
static CLOSE_ACKED: AtomicU64 = AtomicU64::new(0);
/// How long the page has to acknowledge a close request before the shell decides by itself.
const CLOSE_ACK_WAIT: Duration = Duration::from_secs(1);

/// The displays as last reported to the page.
static LAST_DISPLAYS: Mutex<Vec<(u32, String, [i32; 4])>> = Mutex::new(Vec::new());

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

/// Whether the launcher page has been told to stop rendering.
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

/// Waits (at most [`FIRST_FRAME_WAIT`]) until the page of window `label` has drawn its first frame.
pub fn wait_first_frame(app: &AppHandle, label: &str) {
    let store = app.state::<StatsStore>();
    let end = Instant::now() + FIRST_FRAME_WAIT;
    while Instant::now() < end && !store.latest_for(label).is_some_and(|s| s.report.frames > 0) {
        sleep(25);
    }
}

/// Shows the (hidden at creation) window `label` once its page has drawn, so no blank frame flashes.
pub fn show_when_ready(app: AppHandle, label: String) {
    let spawned = std::thread::Builder::new()
        .name("show-window".into())
        .spawn({
            let app = app.clone();
            let label = label.clone();
            move || {
                wait_first_frame(&app, &label);
                if let Some(window) = app.get_webview_window(&label) {
                    let _ = window.show();
                }
            }
        });
    if spawned.is_err() {
        // No thread: show it now rather than never.
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.show();
        }
    }
}

/// Runs a JavaScript call on one window. `call` is a constant name, `value` is serialised twice
/// (to JSON, then to a JSON string literal) and parsed in the page, so it cannot break out.
fn push_json(window: &tauri::WebviewWindow, value: &serde_json::Value) {
    if let Ok(text) = serde_json::to_string(value) {
        if let Ok(literal) = serde_json::to_string(&text) {
            let _ = window.eval(format!("window.__asciEmit?.(JSON.parse({literal}))"));
        }
    }
}

/// Sends an event to the launcher page.
pub fn emit_main(app: &AppHandle, value: &serde_json::Value) {
    if let Some(window) = app.get_webview_window("main") {
        push_json(&window, value);
    }
}

/// Sends an event to every page (settings changes reach theme windows too).
pub fn emit_all(app: &AppHandle, value: &serde_json::Value) {
    for window in app.webview_windows().values() {
        push_json(window, value);
    }
}

/// Tells the launcher page about `text` (and remembers it for a page that loads later).
fn tell_notice(app: &AppHandle, text: &str) {
    app.state::<Notice>().set(text.to_owned());
    emit_main(app, &serde_json::json!({ "type": "notice", "text": text }));
}

/// Brings the launcher window up (tray: open, double click).
pub fn show_main(app: &AppHandle) {
    LAUNCHER_HIDDEN.store(false, Ordering::SeqCst);
    EXIT_WHEN_IDLE.store(false, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Hides the launcher window (the app lives on in the tray); its page stops rendering.
fn hide_main(app: &AppHandle) {
    LAUNCHER_HIDDEN.store(true, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

/// The launcher stays hidden from the start (`--wallpaper`).
pub fn start_hidden() {
    LAUNCHER_HIDDEN.store(true, Ordering::SeqCst);
}

/// The launcher window is hidden right now (started for the wallpapers, or sent to the tray).
pub fn launcher_hidden() -> bool {
    LAUNCHER_HIDDEN.load(Ordering::SeqCst)
}

/// A `--wallpaper` start failed: the launcher window is shown instead, with the reason.
pub fn fall_back_to_window(app: &AppHandle, reason: &str) {
    let text = format!("Wallpaper mode could not start: {reason}");
    eprintln!("asci-launcher: {text}");
    tell_notice(app, &text);
    if app.get_webview_window("main").is_none() {
        app.exit(1);
        return;
    }
    show_main(app);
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

/// Builds the wallpaper window again (it was destroyed with Explorer's desktop). The caller holds
/// the operation lock.
fn recreate(app: &AppHandle, run: &Run) -> CmdResult<()> {
    let Some(monitor) = run.monitor() else {
        return Err("a wallpaper without a monitor".into());
    };
    runs::stop_run(app, run);
    runs::start_wallpaper_locked(app, &run.theme_id, monitor, &run.title).map(|_| ())
}

/// Brings one wallpaper back. Takes the operation lock, so a start or stop by the user cannot
/// interleave; a run the user stopped meanwhile is left alone.
fn recover_one(app: &AppHandle, run: &std::sync::Arc<Run>, force: bool) -> CmdResult<()> {
    let runs = app.state::<Runs>();
    let _ops = runs.ops()?;
    if app.state::<Runs>().by_label(&run.label).is_none() {
        return Ok(());
    }
    let Some(window) = app.get_webview_window(&run.label) else {
        return recreate(app, run);
    };
    let raw = window
        .hwnd()
        .map_err(|e| format!("no native window: {e}"))?
        .0 as isize;
    let r = std::sync::Arc::clone(run);
    let result = on_main(app, move || {
        wallpaper::reattach(&r.wp, hwnd_from(raw), force)
    })
    .and_then(|r| r);
    match result {
        Ok(_) => {
            wallpaper::sync_webview(&window);
            Ok(())
        }
        Err(e) if e == WINDOW_GONE => recreate(app, run),
        Err(e) => Err(e),
    }
}

/// Re-attaches every wallpaper after an Explorer restart (the desktop windows were destroyed and
/// rebuilt), recreating windows that were destroyed with them. A wallpaper that cannot be brought
/// back is dropped and the page is told (it shows the failed-attach banner). One at a time.
pub fn recover(app: &AppHandle, force: bool) {
    if QUITTING.load(Ordering::Relaxed) || RECOVERING.swap(true, Ordering::SeqCst) {
        return;
    }
    let _guard = RecoveryGuard;
    let wanted: Vec<_> = app
        .state::<Runs>()
        .wallpapers()
        .into_iter()
        .filter(|r| wallpaper::is_wanted(&r.wp))
        .collect();
    if wanted.is_empty() {
        return;
    }
    let waited = wait_for_explorer();
    for run in wanted {
        let result = waited.clone().and_then(|()| recover_one(app, &run, force));
        if let Err(reason) = result {
            eprintln!("asci-launcher: wallpaper lost: {reason}");
            runs::stop_run(app, &run);
            emit_main(
                app,
                &serde_json::json!({
                    "type": "wallpaper-failed", "themeId": run.theme_id, "monitor": run.monitor(),
                }),
            );
            runs::notify(app);
        }
    }
}

/// Tells a page to stop or resume its frame loop (WebView2 keeps `visibilityState` at "visible"
/// for a minimised window, so only this side knows). Constant script, no data from outside.
fn tell_page(window: &tauri::WebviewWindow, paused: bool) {
    let script = if paused {
        "window.__asciPause?.(true)"
    } else {
        "window.__asciPause?.(false)"
    };
    let _ = window.eval(script);
}

/// Whether to send the pause state to the page: when it changed, or when the page's own report
/// (every 250 ms) still shows the old state, e.g. because it was not ready to hear the message.
fn should_tell_page(changed: bool, paused: bool, page_paused: Option<bool>) -> bool {
    changed || page_paused.is_some_and(|p| p != paused)
}

/// Pauses that do not depend on one window: the session is locked or the display is off (every
/// window), or the battery is below the user's limit (wallpapers only). Pure.
fn system_pause(away: bool, saver: Saver, is_wallpaper: bool) -> bool {
    away || (is_wallpaper && saver.stopped)
}

/// Why nobody can see window `label` right now (`None`: somebody can). `away`: the session is
/// locked or the display is off. A wallpaper is covered only by a window on ITS monitor.
pub fn pause_reason(
    app: &AppHandle,
    label: &str,
    window: &tauri::WebviewWindow,
    away: bool,
    saver: Saver,
) -> Option<&'static str> {
    let hwnd = window.hwnd().ok()?;
    if !wallpaper::is_window(hwnd) {
        return None;
    }
    let run = app.state::<Runs>().by_label(label);
    let wallpaper_run = run
        .as_ref()
        .is_some_and(|r| r.kind == RunKind::Wallpaper && wallpaper::is_attached(&r.wp));
    if system_pause(away, saver, wallpaper_run) {
        return Some(if away {
            "session locked or display off"
        } else {
            "battery saver"
        });
    }
    if wallpaper::is_minimized(hwnd) {
        return Some("window minimised");
    }
    if label == "main" {
        return LAUNCHER_HIDDEN
            .load(Ordering::Relaxed)
            .then_some("launcher hidden in the tray");
    }
    if !wallpaper_run || !app.state::<Switches>().pause_covered() {
        return None;
    }
    let monitor = run?.place()?.rect;
    wallpaper::query_covered(monitor).map(wallpaper::HiddenBy::as_str)
}

/// Tells a page what the battery saver does (constant script, integers only).
fn tell_power(window: &tauri::WebviewWindow, saver: Saver) {
    let charge = saver
        .charge
        .map_or_else(|| "null".to_owned(), |c| c.to_string());
    let _ = window.eval(format!(
        "window.__asciPower?.({{capped:{},stopped:{},charge:{charge}}})",
        saver.capped, saver.stopped
    ));
}

/// Whether the gap between two monitor ticks shows that the PC slept. Pure.
fn slept(prev_ms: u64, now_ms: u64) -> bool {
    prev_ms != 0 && now_ms.saturating_sub(prev_ms) > SLEEP_GAP_MS
}

/// Re-attaches wallpapers that were lost (after a sleep, a lock or a display-off the desktop
/// windows may have been rebuilt); a no-op for a wallpaper that is still attached.
fn recover_later(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("resume-recover".into())
        .spawn(move || recover(&app, false));
    if let Err(e) = spawned {
        eprintln!("asci-launcher: could not start the wallpaper check after resume: {e}");
    }
}

/// Whether wallpapers are being brought back by `--autostart` (see [`restore_wallpapers`]).
pub fn restoring() -> bool {
    RESTORING.load(Ordering::Relaxed)
}

/// `--autostart`: waits for the desktop, then starts the wallpapers of the last session one by one.
/// A wallpaper that cannot start is skipped (the tray stays); nothing pops up at sign-in.
pub fn restore_wallpapers(app: AppHandle, list: Vec<LastWallpaper>) {
    if list.is_empty() {
        return;
    }
    RESTORING.store(true, Ordering::SeqCst);
    let spawned = std::thread::Builder::new()
        .name("autostart-restore".into())
        .spawn(move || {
            if wait_for_explorer().is_ok() {
                crate::startup::mark("desktop ready");
                sleep(u64::try_from(AUTOSTART_SETTLE.as_millis()).unwrap_or(300));
                for w in &list {
                    if let Err(e) = runs::start_wallpaper(&app, &w.theme_id, w.monitor, &w.theme_id)
                    {
                        eprintln!(
                            "asci-launcher: wallpaper '{}' not restored: {e}",
                            w.theme_id
                        );
                    }
                }
            } else {
                eprintln!("asci-launcher: the desktop did not appear, wallpapers not restored");
            }
            RESTORING.store(false, Ordering::SeqCst);
            crate::startup::mark("wallpapers restored");
            // Colours shown ahead of the wallpapers go back when none of them came up.
            runs::accent_runs_changed(&app);
        });
    if let Err(e) = spawned {
        RESTORING.store(false, Ordering::SeqCst);
        eprintln!("asci-launcher: could not restore the wallpapers: {e}");
    }
}

/// What to do with one wallpaper after the displays changed.
#[derive(Debug, PartialEq, Eq)]
enum MonitorAction {
    Nothing,
    /// Only the number changed.
    Renumber(u32, [i32; 4]),
    /// The display moved or was resized: put the window on its new rectangle.
    Replace(u32, [i32; 4]),
    /// The display is gone: stop the wallpaper and say so.
    Stop,
}

/// Turns a [`Fate`] into an action. A "lost" verdict is acted on only when it was also seen on the
/// previous check (`seen_lost`): during a dock or a mode switch the list of displays can be empty
/// or incomplete for a moment. Pure.
fn monitor_action(fate: &Fate, old_rect: [i32; 4], seen_lost: bool) -> MonitorAction {
    match fate {
        Fate::Keep => MonitorAction::Nothing,
        Fate::Moved { index, rect } if *rect == old_rect => MonitorAction::Renumber(*index, *rect),
        Fate::Moved { index, rect } => MonitorAction::Replace(*index, *rect),
        Fate::Lost if seen_lost => MonitorAction::Stop,
        Fate::Lost => MonitorAction::Nothing,
    }
}

/// Compares every wallpaper's remembered display with the displays now: a gone display stops its
/// wallpaper (the page is told), a moved or resized one gets its window placed again, a renumbered
/// one only its number. `lost_before` carries the "gone" verdicts of the previous check; `settled`
/// acts on a "gone" verdict at once (the caller has already waited for the displays to settle).
pub fn reconcile_monitors(app: &AppHandle, lost_before: &mut HashSet<String>, settled: bool) {
    let runs = app.state::<Runs>();
    let current = wallpaper::monitors();
    if !current.is_empty() {
        tell_displays(app, &current);
    }
    let wallpapers = runs.wallpapers();
    if wallpapers.is_empty() {
        lost_before.clear();
        return;
    }
    if current.is_empty() {
        return; // no display list at all: not a verdict
    }
    // A busy tick is skipped (a start or stop is in progress); the next check sees the result.
    let Some(_ops) = runs.try_ops() else { return };
    let mut changed = false;
    let mut seen: HashSet<String> = HashSet::new();
    for run in wallpapers {
        let (Some(index), Some(place)) = (run.monitor(), run.place()) else {
            continue;
        };
        let fate = monitor_fate(index, &place, &current);
        let was_lost = settled || lost_before.contains(&run.label);
        let action = monitor_action(&fate, place.rect, was_lost);
        if fate == Fate::Lost {
            seen.insert(run.label.clone());
        }
        match action {
            // After a display change the desktop layer itself is rebuilt: its origin moves when a
            // display appears to the left or above, and its size changes. A display that kept its
            // own rectangle still needs its window placed again in the new layer coordinates.
            MonitorAction::Nothing if settled && fate == Fate::Keep => {
                let _ = replace_wallpaper(app, &run, index);
            }
            MonitorAction::Nothing => {}
            MonitorAction::Renumber(i, rect) => {
                if settled {
                    let _ = replace_wallpaper(app, &run, i);
                }
                run.set_place(
                    i,
                    Place {
                        device: place.device.clone(),
                        rect,
                    },
                );
                changed = true;
            }
            MonitorAction::Replace(i, rect) => {
                if replace_wallpaper(app, &run, i) {
                    run.set_place(
                        i,
                        Place {
                            device: place.device.clone(),
                            rect,
                        },
                    );
                } else {
                    stop_lost(app, &run, index);
                }
                changed = true;
            }
            MonitorAction::Stop => {
                stop_lost(app, &run, index);
                changed = true;
            }
        }
    }
    *lost_before = seen;
    if changed {
        runs::notify(app);
    }
}

/// Tells the page when the list of displays changed (its monitor choice must follow).
fn tell_displays(app: &AppHandle, current: &[wallpaper::MonitorInfo]) {
    let now: Vec<(u32, String, [i32; 4])> = current
        .iter()
        .map(|m| (m.index, m.device.clone(), m.rect))
        .collect();
    {
        let mut last = lock(&LAST_DISPLAYS);
        if *last == now {
            return;
        }
        let first = last.is_empty();
        *last = now;
        if first {
            return; // the page got this list from `bootstrap`
        }
    }
    emit_main(
        app,
        &serde_json::json!({ "type": "monitors", "monitors": current }),
    );
}

/// Puts the wallpaper window on monitor `index` (1-based) again.
fn replace_wallpaper(app: &AppHandle, run: &std::sync::Arc<Run>, index: u32) -> bool {
    let Some(window) = app.get_webview_window(&run.label) else {
        return false;
    };
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let raw = hwnd.0 as isize;
    let r = std::sync::Arc::clone(run);
    let done = on_main(app, move || {
        wallpaper::retarget(&r.wp, hwnd_from(raw), index)
    })
    .and_then(|r| r)
    .is_ok();
    if done {
        wallpaper::sync_webview(&window);
    }
    done
}

fn stop_lost(app: &AppHandle, run: &Run, monitor: u32) {
    runs::stop_run(app, run);
    emit_main(
        app,
        &serde_json::json!({
            "type": "monitor-lost", "themeId": run.theme_id, "monitor": monitor,
        }),
    );
}

/// A wallpaper window must fill its monitor exactly. When it does not (something resized it: a DPI
/// change handler, the shell, another tool), it is put back and its webview told to fill it.
fn keep_wallpapers_on_monitors(app: &AppHandle) {
    for run in app.state::<Runs>().wallpapers() {
        let Some(place) = run.place() else { continue };
        let Some(window) = app.get_webview_window(&run.label) else {
            continue;
        };
        let Ok(hwnd) = window.hwnd() else { continue };
        if !wallpaper::is_attached(&run.wp) {
            continue;
        }
        if !wallpaper::placement_off(hwnd, place.rect) {
            continue;
        }
        let (raw, rect) = (hwnd.0 as isize, place.rect);
        let fixed = on_main(app, move || wallpaper::refit(hwnd_from(raw), rect)).and_then(|r| r);
        match fixed {
            Ok(()) => wallpaper::sync_webview(&window),
            Err(e) => eprintln!("asci-launcher: wallpaper placement not corrected: {e}"),
        }
    }
}

/// A wallpaper must stay between the icons and the background of Windows. With a slideshow the
/// shell builds a new background layer for every slide, in front of the wallpaper, and removes the
/// old one a second later; the wallpaper goes back in front of it. Returns whether any wallpaper
/// is attached (there is something to watch).
fn keep_wallpapers_in_order(app: &AppHandle) -> bool {
    let mut any = false;
    for run in app.state::<Runs>().wallpapers() {
        if !wallpaper::is_attached(&run.wp) {
            continue;
        }
        any = true;
        let Some(window) = app.get_webview_window(&run.label) else {
            continue;
        };
        let Ok(hwnd) = window.hwnd() else { continue };
        if !wallpaper::order_off(hwnd) {
            continue;
        }
        let raw = hwnd.0 as isize;
        let fixed = on_main(app, move || wallpaper::restack(hwnd_from(raw))).and_then(|r| r);
        if let Err(e) = fixed {
            eprintln!("asci-launcher: wallpaper order not corrected: {e}");
        }
    }
    any
}

/// Watches the order of the desktop layers while a wallpaper runs: often, because every moment the
/// background of Windows spends in front of the wallpaper is seen as a flash.
fn spawn_order_watch(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("wallpaper-order".into())
        .spawn(move || loop {
            let watching = !QUITTING.load(Ordering::Relaxed) && keep_wallpapers_in_order(&app);
            std::thread::sleep(if watching {
                ORDER_PERIOD
            } else {
                MONITOR_PERIOD
            });
        });
    if let Err(e) = spawned {
        eprintln!("asci-launcher: the order watch could not start: {e}");
    }
}

/// Watches whether anybody can see each window (and tells its page), and whether a monitor went.
pub fn spawn_monitor(app: AppHandle) {
    spawn_order_watch(app.clone());
    let spawned = std::thread::Builder::new()
        .name("pause-monitor".into())
        .spawn(move || {
            let mut last: std::collections::HashMap<String, (isize, bool)> =
                std::collections::HashMap::new();
            let mut lost_before: HashSet<String> = HashSet::new();
            let mut power_sent: std::collections::HashMap<String, (isize, Saver)> =
                std::collections::HashMap::new();
            let (mut tick, mut prev_ms, mut was_away) = (0u32, 0u64, false);
            power::refresh();
            // Monitor and window rectangles of this thread are physical pixels, like the placement's.
            let _dpi = wallpaper::PhysicalScope::enter();
            loop {
                std::thread::sleep(MONITOR_PERIOD);
                let now_ms = crate::util::epoch_ms();
                let away = wallpaper::session_locked() || crate::shellwatch::display_off();
                if slept(prev_ms, now_ms) || (was_away && !away) {
                    recover_later(&app);
                }
                (prev_ms, was_away) = (now_ms, away);
                // Every few seconds: read the power status and say it to every page again (a page
                // that was still loading missed the last message).
                let power_tick = tick % POWER_EVERY_TICKS == 0;
                if power_tick {
                    power::refresh();
                }
                tick = tick.wrapping_add(1);
                let switches = app.state::<Switches>();
                let saver = power::saver(
                    power::current(),
                    switches.battery_fps30(),
                    switches.battery_stop_below(),
                );
                reconcile_monitors(&app, &mut lost_before, false);
                keep_wallpapers_on_monitors(&app);
                let windows = app.webview_windows();
                last.retain(|label, _| windows.contains_key(label));
                power_sent.retain(|label, _| windows.contains_key(label));
                for (label, window) in &windows {
                    let Ok(hwnd) = window.hwnd() else { continue };
                    let raw = hwnd.0 as isize;
                    let paused = pause_reason(&app, label, window, away, saver).is_some();
                    if power_tick || power_sent.get(label) != Some(&(raw, saver)) {
                        tell_power(window, saver);
                        power_sent.insert(label.clone(), (raw, saver));
                    }
                    if label == "main" {
                        app.state::<RenderPause>()
                            .0
                            .store(paused, Ordering::Relaxed);
                    }
                    let page_paused = app
                        .state::<StatsStore>()
                        .latest_for(label)
                        .map(|s| s.report.paused);
                    let changed = last.get(label) != Some(&(raw, paused));
                    if should_tell_page(changed, paused, page_paused) {
                        tell_page(window, paused);
                    }
                    last.insert(label.clone(), (raw, paused));
                }
            }
        });
    if let Err(e) = spawned {
        eprintln!("asci-launcher: the pause monitor could not start: {e}");
    }
}

/// Quits the app; the wallpapers are put away in the exit handler.
pub fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::Relaxed);
    app.exit(0);
}

/// Tray "Quit": quits at once, unless an export is running. Then the launcher is shown with the
/// "export is running" question (wait, cancel it and quit, or stay); quitting kills the export and
/// throws its partial file away, so the user decides.
pub fn quit_requested(app: &AppHandle) {
    if QUITTING.load(Ordering::Relaxed) || !export::is_running(app) {
        quit(app);
        return;
    }
    show_main(app);
    let settings = app.state::<SettingsStore>().get();
    ask_page(
        app,
        &[],
        &settings,
        Ask {
            export: true,
            quit: true,
        },
    );
}

/// After a theme window closed: leaves if the launcher was closed and nothing runs any more.
pub fn quit_if_nothing_left(app: &AppHandle) {
    if EXIT_WHEN_IDLE.load(Ordering::SeqCst)
        && app.state::<Runs>().is_empty()
        && !export::is_running(app)
    {
        quit(app);
    }
}

/// Hides every wallpaper window and puts it back before the app goes away, so that no normal
/// window flashes and the desktop is left tidy.
fn detach_for_exit(app: &AppHandle) {
    for run in app.state::<Runs>().wallpapers() {
        if !wallpaper::is_attached(&run.wp) {
            continue;
        }
        if let Some(window) = app.get_webview_window(&run.label) {
            if let Ok(hwnd) = window.hwnd() {
                let _ = wallpaper::detach(&run.wp, hwnd, false);
            }
        }
    }
}

/// Whether a request to exit must be refused so that wallpapers can be recovered: it came from the
/// windows going away (no exit code), a wallpaper is on and the user did not ask to quit.
fn must_keep_running(code: Option<i32>, wanted: bool, quitting: bool) -> bool {
    code.is_none() && wanted && !quitting
}

/// What closing the launcher window does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseStep {
    /// Nothing runs: close, and the app ends.
    Allow,
    /// Ask the page (wallpapers run and the question is on).
    Ask,
    /// Ask the page about the running export (always asked: closing would destroy its output).
    AskExport,
    /// Hide the window, the app lives on in the tray.
    Hide,
    Quit,
}

/// Decides what the close button does. Pure.
pub fn close_step(
    wallpapers: bool,
    windows: bool,
    settings: &Settings,
    quitting: bool,
    exporting: bool,
) -> CloseStep {
    if quitting {
        return CloseStep::Allow;
    }
    if exporting {
        return CloseStep::AskExport;
    }
    if !wallpapers && !windows {
        return CloseStep::Allow;
    }
    if !wallpapers {
        return CloseStep::Hide; // only windowed themes: the launcher goes, their windows stay
    }
    if settings.ask_on_close {
        return CloseStep::Ask;
    }
    match settings.close_action {
        CloseAction::Tray => CloseStep::Hide,
        CloseAction::Quit => CloseStep::Quit,
    }
}

fn on_launcher_close_request(app: &AppHandle) -> CloseStep {
    let runs = app.state::<Runs>();
    let all = runs.all();
    let wallpapers = all.iter().any(|r| r.kind == RunKind::Wallpaper);
    let windows = all.iter().any(|r| r.kind == RunKind::Window);
    let settings = app.state::<SettingsStore>().get();
    let step = close_step(
        wallpapers,
        windows,
        &settings,
        QUITTING.load(Ordering::Relaxed),
        export::is_running(app),
    );
    match step {
        CloseStep::Allow => {}
        CloseStep::AskExport => ask_page(
            app,
            &[],
            &settings,
            Ask {
                export: true,
                quit: false,
            },
        ),
        CloseStep::Ask => {
            let mut names: Vec<String> = all
                .iter()
                .filter(|r| r.kind == RunKind::Wallpaper)
                .map(|r| runs.display_title(r))
                .collect();
            names.sort();
            names.dedup();
            ask_page(app, &names, &settings, Ask::default());
        }
        CloseStep::Hide => {
            if !wallpapers {
                EXIT_WHEN_IDLE.store(true, Ordering::SeqCst);
            }
            hide_main(app);
        }
        CloseStep::Quit => quit(app),
    }
    step
}

/// What the close button does when the page cannot be asked: the saved answer (hide to the tray by
/// default, so the wallpapers keep running). Pure.
fn fallback_step(settings: &Settings) -> CloseStep {
    match settings.close_action {
        CloseAction::Tray => CloseStep::Hide,
        CloseAction::Quit => CloseStep::Quit,
    }
}

/// Waits until `acked` says yes, at most `wait`, checking every `tick`. Pure apart from the clock.
fn wait_for_ack(acked: impl Fn() -> bool, wait: Duration, tick: Duration) -> bool {
    let end = Instant::now() + wait;
    loop {
        if acked() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        std::thread::sleep(tick);
    }
}

/// The page confirms it got close request `id`.
pub fn close_ack(id: u64) {
    CLOSE_ACKED.fetch_max(id, Ordering::SeqCst);
}

/// Which question the page is asked on close.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Ask {
    /// An export is running (the page offers wait / cancel it and close / stay).
    export: bool,
    /// The way out is "quit the app" (the tray entry), not just closing the window.
    quit: bool,
}

/// Asks the page what to do on close; when it does not acknowledge in time (not loaded yet, hung,
/// crashed) the saved answer is applied, so the window always reacts.
fn ask_page(app: &AppHandle, names: &[String], settings: &Settings, ask: Ask) {
    let id = CLOSE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    emit_main(
        app,
        &serde_json::json!({
            "type": "close-requested", "themes": names, "id": id,
            "export": ask.export, "quit": ask.quit
        }),
    );
    let step = if ask.quit {
        CloseStep::Quit
    } else {
        fallback_step(settings)
    };
    let handle = app.clone();
    let spawned = std::thread::Builder::new()
        .name("close-ack".into())
        .spawn(move || {
            let acked = wait_for_ack(
                || CLOSE_ACKED.load(Ordering::SeqCst) >= id,
                CLOSE_ACK_WAIT,
                Duration::from_millis(25),
            );
            if !acked {
                eprintln!("asci-launcher: the page did not answer the close request");
                apply_close_fallback(&handle, step);
            }
        });
    if spawned.is_err() {
        apply_close_fallback(app, step);
    }
}

fn apply_close_fallback(app: &AppHandle, step: CloseStep) {
    match step {
        CloseStep::Quit => quit(app),
        _ => hide_main(app),
    }
}

/// The answer of the close dialog: `tray`, `quit` or `cancel`; `remember` stops the question.
pub fn close_decision(app: &AppHandle, action: &str, remember: bool) -> CmdResult<()> {
    let choice = match action {
        "tray" => CloseAction::Tray,
        "quit" => CloseAction::Quit,
        "cancel" => return Ok(()),
        other => return Err(format!("unknown close action '{other}'")),
    };
    if remember {
        let next = app.state::<SettingsStore>().update(|s| {
            s.ask_on_close = false;
            s.close_action = choice;
        })?;
        app.state::<Switches>().apply(&next);
        emit_all(
            app,
            &serde_json::json!({ "type": "settings", "settings": next }),
        );
    }
    match choice {
        CloseAction::Tray => hide_main(app),
        CloseAction::Quit => quit(app),
    }
    Ok(())
}

/// Whether the launcher window is maximised (for the title bar's button).
pub fn launcher_maximized(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.is_maximized().unwrap_or(false))
}

/// Window events of every window.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    let main = window.label() == "main";
    match event {
        // A player has nothing to ask: closing its window ends the program (and its wallpaper).
        WindowEvent::CloseRequested { .. } if main && crate::player::is_active(app) => quit(app),
        WindowEvent::CloseRequested { api, .. } if main => {
            if on_launcher_close_request(app) != CloseStep::Allow {
                api.prevent_close();
            }
        }
        WindowEvent::Destroyed if !main => runs::window_gone(app, window.label()),
        WindowEvent::Resized(_) if main => {
            let now = launcher_maximized(app);
            if MAXIMIZED.swap(now, Ordering::Relaxed) != now {
                emit_main(
                    app,
                    &serde_json::json!({ "type": "window", "maximized": now }),
                );
            }
        }
        _ => {}
    }
}

/// The application's run-loop callback.
pub fn on_run_event(app: &AppHandle, event: &RunEvent) {
    match event {
        RunEvent::ExitRequested { code, api, .. } => {
            let wanted = app
                .state::<Runs>()
                .wallpapers()
                .iter()
                .any(|r| wallpaper::is_wanted(&r.wp));
            if must_keep_running(*code, wanted, QUITTING.load(Ordering::Relaxed)) {
                // The windows were destroyed under us (Explorer died): keep the process, bring the
                // wallpapers back when Explorer returns.
                api.prevent_exit();
                let app = app.clone();
                std::thread::spawn(move || recover(&app, false));
            } else {
                detach_for_exit(app);
                // Started now, while the windows still answer; `Exit` waits for the rest.
                if let Some(accent) = app.try_state::<crate::accent::AccentSync>() {
                    accent.restore();
                }
                if let Some(cursors) = app.try_state::<crate::cursors::sync::CursorSync>() {
                    cursors.shutdown();
                }
            }
        }
        RunEvent::Exit => {
            detach_for_exit(app);
            // The user's Windows colours come back before the process ends. The windows of this
            // app no longer answer Windows' notification here, so the wait is bounded.
            if let Some(accent) = app.try_state::<crate::accent::AccentSync>() {
                accent.restore_and_wait(ACCENT_EXIT_WAIT);
            }
            if let Some(cursors) = app.try_state::<crate::cursors::sync::CursorSync>() {
                cursors.shutdown_and_wait(ACCENT_EXIT_WAIT);
            }
            tray::remove(app);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locked_or_dark_pauses_everything_and_a_low_battery_only_wallpapers() {
        let stopped = Saver {
            capped: true,
            stopped: true,
            charge: Some(10),
        };
        assert!(system_pause(true, Saver::OFF, false), "locked: any window");
        assert!(
            system_pause(false, stopped, true),
            "low battery: a wallpaper"
        );
        assert!(
            !system_pause(false, stopped, false),
            "low battery: not the launcher"
        );
        assert!(!system_pause(false, Saver::OFF, true));
    }

    #[test]
    fn a_long_gap_between_ticks_means_the_pc_slept() {
        assert!(!slept(0, 5_000_000), "first tick");
        assert!(!slept(1_000, 1_500));
        assert!(slept(1_000, 1_000 + SLEEP_GAP_MS + 1));
        assert!(!slept(5_000, 1_000), "the clock went back");
    }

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
    fn vanished_wallpaper_windows_are_recovered_not_exited() {
        assert!(must_keep_running(None, true, false));
        assert!(
            !must_keep_running(None, false, false),
            "no wallpaper: closing quits"
        );
        assert!(
            !must_keep_running(Some(0), true, false),
            "an explicit exit is honoured"
        );
        assert!(!must_keep_running(None, true, true), "Quit always quits");
    }

    #[test]
    fn a_lost_display_stops_only_when_seen_twice_and_a_move_replaces() {
        let old = [0, 0, 1920, 1080];
        assert_eq!(
            monitor_action(&Fate::Lost, old, false),
            MonitorAction::Nothing,
            "first sight of a missing display is not a verdict"
        );
        assert_eq!(monitor_action(&Fate::Lost, old, true), MonitorAction::Stop);
        assert_eq!(
            monitor_action(&Fate::Keep, old, false),
            MonitorAction::Nothing
        );
        assert_eq!(
            monitor_action(
                &Fate::Moved {
                    index: 1,
                    rect: old
                },
                old,
                false
            ),
            MonitorAction::Renumber(1, old)
        );
        let bigger = [0, 0, 2560, 1440];
        assert_eq!(
            monitor_action(
                &Fate::Moved {
                    index: 2,
                    rect: bigger
                },
                old,
                false
            ),
            MonitorAction::Replace(2, bigger)
        );
    }

    #[test]
    fn without_an_answer_the_close_button_uses_the_saved_choice() {
        let mut s = Settings::default();
        assert_eq!(
            fallback_step(&s),
            CloseStep::Hide,
            "default: hide to the tray"
        );
        s.close_action = CloseAction::Quit;
        assert_eq!(fallback_step(&s), CloseStep::Quit);
    }

    #[test]
    fn waiting_for_the_page_ends_on_an_answer_or_on_time() {
        let tick = Duration::from_millis(5);
        assert!(wait_for_ack(|| true, Duration::ZERO, tick));
        let t0 = Instant::now();
        assert!(!wait_for_ack(|| false, Duration::from_millis(40), tick));
        assert!(t0.elapsed() >= Duration::from_millis(40));
        let flag = std::sync::atomic::AtomicBool::new(false);
        let late = std::thread::scope(|sc| {
            sc.spawn(|| {
                std::thread::sleep(Duration::from_millis(15));
                flag.store(true, Ordering::SeqCst);
            });
            wait_for_ack(
                || flag.load(Ordering::SeqCst),
                Duration::from_millis(500),
                tick,
            )
        });
        assert!(late, "an answer that comes before the deadline counts");
    }

    #[test]
    fn closing_the_launcher_follows_what_runs_and_the_settings() {
        let ask = Settings::default();
        assert_eq!(
            close_step(false, false, &ask, false, false),
            CloseStep::Allow
        );
        assert_eq!(
            close_step(true, true, &ask, true, false),
            CloseStep::Allow,
            "quitting"
        );
        assert_eq!(close_step(false, true, &ask, false, false), CloseStep::Hide);
        assert_eq!(close_step(true, false, &ask, false, false), CloseStep::Ask);
        assert_eq!(close_step(true, true, &ask, false, false), CloseStep::Ask);
        let mut quiet = Settings {
            ask_on_close: false,
            ..Settings::default()
        };
        assert_eq!(
            close_step(true, false, &quiet, false, false),
            CloseStep::Hide
        );
        quiet.close_action = CloseAction::Quit;
        assert_eq!(
            close_step(true, false, &quiet, false, false),
            CloseStep::Quit
        );
        // A running export is always asked about, whatever the saved choice is, and never when the
        // app is already quitting.
        assert_eq!(
            close_step(false, false, &quiet, false, true),
            CloseStep::AskExport
        );
        assert_eq!(
            close_step(true, true, &quiet, false, true),
            CloseStep::AskExport
        );
        assert_eq!(
            close_step(false, false, &quiet, true, true),
            CloseStep::Allow
        );
    }
}
