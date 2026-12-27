//! What is running: one record per theme window (separate window or wallpaper). A theme runs in
//! its own window and never in the launcher window; a wallpaper covers one monitor, and one monitor
//! shows one theme. The launcher page mirrors this list (`Snapshot`); this side is the authority.

use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::commands::{hwnd_from, on_main};
use crate::lifecycle;
use crate::settings::{LastWallpaper, SettingsStore, ZoneConfig};
use crate::stats::StatsStore;
use crate::tray;
use crate::util::{lock, CmdResult};
use crate::wallpaper::{self, Place, WallpaperState};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunKind {
    Window,
    Wallpaper,
}

/// One running theme window.
pub struct Run {
    /// The webview window's label; the window's page asks who it is by this.
    pub label: String,
    pub theme_id: String,
    /// Display name for the tray (given by the page, sanitised here).
    pub title: String,
    pub kind: RunKind,
    /// 1-based monitor of a wallpaper right now (0 = none); renumbered when displays change.
    monitor: AtomicU32,
    /// The display the wallpaper covers and the rectangle it was given.
    place: Mutex<Option<Place>>,
    pub wp: WallpaperState,
}

impl Run {
    pub fn new(
        label: String,
        theme_id: String,
        title: String,
        kind: RunKind,
        monitor: Option<u32>,
        place: Option<Place>,
    ) -> Self {
        Self {
            label,
            theme_id,
            title,
            kind,
            monitor: AtomicU32::new(monitor.unwrap_or(0)),
            place: Mutex::new(place),
            wp: WallpaperState::default(),
        }
    }

    /// 1-based monitor of a wallpaper.
    pub fn monitor(&self) -> Option<u32> {
        match self.monitor.load(Ordering::Relaxed) {
            0 => None,
            m => Some(m),
        }
    }

    pub fn place(&self) -> Option<Place> {
        lock(&self.place).clone()
    }

    /// The display moved to another index and/or rectangle.
    pub fn set_place(&self, index: u32, place: Place) {
        self.monitor.store(index, Ordering::Relaxed);
        *lock(&self.place) = Some(place);
    }
}

/// A run as the page sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunView {
    pub theme_id: String,
    pub kind: RunKind,
    pub monitor: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
pub struct Snapshot {
    pub runs: Vec<RunView>,
}

/// How long a start, stop or recovery waits for the one before it.
const OPS_WAIT: Duration = Duration::from_secs(20);

/// One operation on the list of runs at a time. A start is "check, push, build, show, replace"
/// across several steps and threads; without this a stop, a second start or a recovery could
/// interleave with it. The wait is bounded so that a stuck operation yields an error, not a freeze.
#[derive(Default)]
pub struct OpsLock(Mutex<()>);

impl OpsLock {
    pub fn acquire(&self, wait: Duration) -> CmdResult<MutexGuard<'_, ()>> {
        let end = Instant::now() + wait;
        loop {
            match self.0.try_lock() {
                Ok(g) => return Ok(g),
                Err(TryLockError::Poisoned(p)) => return Ok(p.into_inner()),
                Err(TryLockError::WouldBlock) => {
                    if Instant::now() >= end {
                        return Err("another start or stop is still running".into());
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
        }
    }
}

#[derive(Default)]
pub struct Runs {
    list: Mutex<Vec<Arc<Run>>>,
    seq: AtomicU32,
    ops: OpsLock,
    /// Display names by theme id, given by the launcher page.
    titles: Mutex<HashMap<String, String>>,
}

impl Runs {
    /// Waits for the one operation lock (see [`OpsLock`]).
    pub fn ops(&self) -> CmdResult<MutexGuard<'_, ()>> {
        self.ops.acquire(OPS_WAIT)
    }

    /// Takes the operation lock only if nobody holds it (background checks skip a busy tick).
    pub fn try_ops(&self) -> Option<MutexGuard<'_, ()>> {
        self.ops.acquire(Duration::ZERO).ok()
    }

    /// Remembers display names (at most 256, cleaned, valid ids only).
    pub fn set_titles(&self, titles: HashMap<String, String>) -> CmdResult<()> {
        if titles.len() > 256 {
            return Err("too many titles".into());
        }
        let mut next = HashMap::new();
        for (id, title) in titles {
            check_theme(&id)?;
            next.insert(id, clean_title(&title));
        }
        *lock(&self.titles) = next;
        Ok(())
    }

    /// What to call a run in the tray and dialogs: the page's name for the theme when known.
    pub fn display_title(&self, run: &Run) -> String {
        lock(&self.titles)
            .get(&run.theme_id)
            .cloned()
            .unwrap_or_else(|| run.title.clone())
    }

    pub fn all(&self) -> Vec<Arc<Run>> {
        lock(&self.list).clone()
    }

    pub fn by_label(&self, label: &str) -> Option<Arc<Run>> {
        lock(&self.list).iter().find(|r| r.label == label).cloned()
    }

    pub fn wallpapers(&self) -> Vec<Arc<Run>> {
        self.all()
            .into_iter()
            .filter(|r| r.kind == RunKind::Wallpaper)
            .collect()
    }

    pub fn wallpapers_on(&self, monitor: u32) -> Vec<Arc<Run>> {
        self.wallpapers()
            .into_iter()
            .filter(|r| r.monitor() == Some(monitor))
            .collect()
    }

    pub fn window_of(&self, theme_id: &str) -> Option<Arc<Run>> {
        self.all()
            .into_iter()
            .find(|r| r.kind == RunKind::Window && r.theme_id == theme_id)
    }

    pub fn of_theme(&self, theme_id: &str) -> Vec<Arc<Run>> {
        self.all()
            .into_iter()
            .filter(|r| r.theme_id == theme_id)
            .collect()
    }

    pub fn is_empty(&self) -> bool {
        lock(&self.list).is_empty()
    }

    fn push(&self, run: Arc<Run>) {
        lock(&self.list).push(run);
    }

    pub fn remove(&self, label: &str) -> Option<Arc<Run>> {
        let mut list = lock(&self.list);
        let at = list.iter().position(|r| r.label == label)?;
        Some(list.remove(at))
    }

    /// A label nobody has used: replaced windows never share a label with their successor.
    fn next_label(&self, prefix: &str) -> String {
        format!("{prefix}-{}", self.seq.fetch_add(1, Ordering::Relaxed) + 1)
    }

    pub fn snapshot(&self) -> Snapshot {
        let mut runs: Vec<RunView> = self
            .all()
            .iter()
            .map(|r| RunView {
                theme_id: r.theme_id.clone(),
                kind: r.kind,
                monitor: r.monitor(),
            })
            .collect();
        runs.sort_by(|a, b| {
            (a.monitor, &a.theme_id, a.kind == RunKind::Window).cmp(&(
                b.monitor,
                &b.theme_id,
                b.kind == RunKind::Window,
            ))
        });
        Snapshot { runs }
    }
}

/// A short single-line title: no control characters, at most 60 characters.
pub fn clean_title(raw: &str) -> String {
    let t: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(60)
        .collect::<String>()
        .trim()
        .to_owned();
    if t.is_empty() {
        "Zrak".into()
    } else {
        t
    }
}

fn check_theme(theme_id: &str) -> CmdResult<()> {
    if crate::cli::valid_theme_id(theme_id) {
        Ok(())
    } else {
        Err("not a valid theme id".into())
    }
}

/// Tells the launcher page and the tray that the list of runs changed.
pub fn notify(app: &AppHandle) {
    let snapshot = app.state::<Runs>().snapshot();
    lifecycle::emit_main(
        app,
        &serde_json::json!({ "type": "runtime", "snapshot": snapshot }),
    );
    tray::sync(app);
    remember_wallpapers(app);
    accent_runs_changed(app);
}

/// The Windows accent colour and the cursor set follow the wallpapers: when the last one is gone
/// the user's colours and cursors come back, a moment later so that swapping one wallpaper for another does not flash them.
pub(crate) fn accent_runs_changed(app: &AppHandle) {
    let check = |app: &AppHandle| {
        let alive: Vec<String> = app
            .state::<Runs>()
            .wallpapers()
            .iter()
            .map(|r| r.label.clone())
            .collect();
        let any = !alive.is_empty();
        if let Some(cursors) = app.try_state::<crate::cursors::sync::CursorSync>() {
            let newest = app.state::<Runs>().wallpapers().pop();
            cursors.wallpaper_changed(newest.map(|r| r.theme_id.clone()));
        }
        if let Some(accent) = app.try_state::<crate::accent::AccentSync>() {
            accent.runs_changed(alive);
        }
        // Which wallpaper decides the colour may have changed: the pages tell theirs again.
        let s = app.state::<SettingsStore>().get();
        let on = s.system_accent != crate::settings::SystemAccent::Off
            || s.system_selection
            || s.cursors.enabled;
        if any && on {
            lifecycle::emit_all(app, &serde_json::json!({ "type": "accent-ask" }));
        }
    };
    if app.state::<Runs>().wallpapers().is_empty() {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(3));
            check(&app);
        });
    } else {
        check(app);
    }
}

/// Keeps which wallpapers run (theme ids and monitors, nothing else) for `--autostart`.
fn remember_wallpapers(app: &AppHandle) {
    if lifecycle::restoring() {
        return;
    }
    let mut list: Vec<LastWallpaper> = app
        .state::<Runs>()
        .wallpapers()
        .iter()
        .filter_map(|r| {
            r.monitor().map(|monitor| LastWallpaper {
                theme_id: r.theme_id.clone(),
                monitor,
            })
        })
        .collect();
    list.sort_by_key(|w| w.monitor);
    let store = app.state::<SettingsStore>();
    if store.get().last_wallpapers != list {
        if let Err(e) = store.update(|s| s.last_wallpapers = list) {
            eprintln!("asci-launcher: could not remember the wallpapers: {e}");
        }
    }
}

/// Removes a run and closes its window (a wallpaper window is hidden first so that nothing flashes).
pub fn stop_run(app: &AppHandle, run: &Run) {
    app.state::<Runs>().remove(&run.label);
    app.state::<StatsStore>().remove(&run.label);
    crate::own::sound_release_window(app, &run.label);
    wallpaper::clear(&run.wp);
    if let Some(window) = app.get_webview_window(&run.label) {
        let _ = window.hide();
        let _ = window.destroy();
    }
}

/// Starts `theme_id` in its own resizable window (one per theme); an existing window is focused.
/// The theme leaves the wallpaper if it was there.
pub fn start_window(app: &AppHandle, theme_id: &str, title: &str) -> CmdResult<Snapshot> {
    check_theme(theme_id)?;
    let runs = app.state::<Runs>();
    let _ops = runs.ops()?;
    if let Some(existing) = runs.window_of(theme_id) {
        if let Some(w) = app.get_webview_window(&existing.label) {
            let _ = w.unminimize();
            let _ = w.set_focus();
        }
        return Ok(runs.snapshot());
    }
    for run in runs.of_theme(theme_id) {
        stop_run(app, &run);
    }
    let title = clean_title(title);
    let label = runs.next_label("win");
    runs.push(Arc::new(Run::new(
        label.clone(),
        theme_id.to_owned(),
        title.clone(),
        RunKind::Window,
        None,
        None,
    )));
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title(format!("Zrak - {title}"))
        .inner_size(1280.0, 720.0)
        .min_inner_size(480.0, 270.0)
        .center()
        .visible(false)
        .build();
    if let Err(e) = built {
        runs.remove(&label);
        return Err(format!("could not open the window: {e}"));
    }
    lifecycle::show_when_ready(app.clone(), label);
    notify(app);
    Ok(runs.snapshot())
}

/// Puts `theme_id` behind the desktop icons of monitor `monitor` (1-based). Whatever wallpaper ran
/// on that monitor is replaced once the new one shows; the theme leaves its own window.
pub fn start_wallpaper(
    app: &AppHandle,
    theme_id: &str,
    monitor: u32,
    title: &str,
) -> CmdResult<Snapshot> {
    check_theme(theme_id)?;
    let runs = app.state::<Runs>();
    let _ops = runs.ops()?;
    start_wallpaper_locked(app, theme_id, monitor, title)
}

/// [`start_wallpaper`] for a caller that already holds the operation lock.
pub(crate) fn start_wallpaper_locked(
    app: &AppHandle,
    theme_id: &str,
    monitor: u32,
    title: &str,
) -> CmdResult<Snapshot> {
    let listed = wallpaper::monitors();
    let Some(info) = listed.iter().find(|m| m.index == monitor) else {
        return Err(format!("monitor {monitor} not found"));
    };
    let place = Place {
        device: info.device.clone(),
        rect: info.rect,
    };
    if !tray::exists(app) {
        return Err(
            "wallpaper mode needs the tray icon (the only way out), and it is missing".into(),
        );
    }
    let runs = app.state::<Runs>();
    if runs
        .wallpapers_on(monitor)
        .iter()
        .any(|r| r.theme_id == theme_id)
    {
        return Ok(runs.snapshot());
    }
    let replaced = runs.wallpapers_on(monitor);
    let title = clean_title(title);
    let label = runs.next_label("wall");
    let run = Arc::new(Run::new(
        label.clone(),
        theme_id.to_owned(),
        title,
        RunKind::Wallpaper,
        Some(monitor),
        Some(place),
    ));
    runs.push(Arc::clone(&run));
    let abort = |app: &AppHandle, e: String| -> CmdResult<Snapshot> {
        // Someone removed the run meanwhile (the user stopped it, its monitor went): that is not a
        // failed attach, so no error and no banner.
        let removed = app.state::<Runs>().by_label(&run.label).is_none();
        stop_run(app, &run);
        if removed {
            Ok(app.state::<Runs>().snapshot())
        } else {
            Err(e)
        }
    };
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Zrak")
        .inner_size(800.0, 450.0)
        .decorations(false)
        // No frame shadow (it is a margin the picture does not cover), no transparency, and black
        // until the page paints: whatever the picture does not reach must not show the wallpaper
        // underneath.
        .shadow(false)
        .transparent(false)
        .resizable(false)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build();
    let window = match built {
        Ok(w) => w,
        Err(e) => return abort(app, format!("could not create the window: {e}")),
    };
    crate::startup::mark(format!("wallpaper {monitor}: window created"));
    let raw = match window.hwnd() {
        Ok(h) => h.0 as isize,
        Err(e) => return abort(app, format!("no native window: {e}")),
    };
    let r = Arc::clone(&run);
    let attached = on_main(app, move || {
        wallpaper::attach(&r.wp, hwnd_from(raw), false, Some(monitor))
    })
    .and_then(|r| r);
    if let Err(e) = attached {
        return abort(app, e);
    }
    wallpaper::sync_webview(&window);
    crate::startup::mark(format!("wallpaper {monitor}: attached"));
    lifecycle::wait_first_frame(app, &label);
    crate::startup::mark(format!(
        "wallpaper {monitor}: first frame (or the wait ended)"
    ));
    if let Err(e) = on_main(app, move || wallpaper::show(hwnd_from(raw))).and_then(|r| r) {
        return abort(app, e);
    }
    // The new picture is visible: now the one it replaces can go, and the theme's own window.
    for old in replaced {
        stop_run(app, &old);
    }
    if let Some(w) = runs.window_of(theme_id) {
        stop_run(app, &w);
    }
    notify(app);
    Ok(runs.snapshot())
}

/// Wallpaper on every monitor. A failure on one stops the ones started by this call.
pub fn start_wallpaper_all(app: &AppHandle, theme_id: &str, title: &str) -> CmdResult<Snapshot> {
    check_theme(theme_id)?;
    let runs = app.state::<Runs>();
    let _ops = runs.ops()?;
    let mut started: Vec<u32> = Vec::new();
    for m in wallpaper::monitors() {
        let before = app.state::<Runs>().wallpapers_on(m.index).is_empty();
        match start_wallpaper_locked(app, theme_id, m.index, title) {
            Ok(_) => {
                if before {
                    started.push(m.index);
                }
            }
            Err(e) => {
                for index in started {
                    for run in app.state::<Runs>().wallpapers_on(index) {
                        stop_run(app, &run);
                    }
                }
                notify(app);
                return Err(e);
            }
        }
    }
    Ok(app.state::<Runs>().snapshot())
}

/// Whether a wallpaper's monitor still has a theme in its zones: such a wallpaper keeps running
/// when the theme it was started under is stopped (the page empties the zones first, so a stop
/// that leaves them empty is not held back).
fn zones_keep(zones: &BTreeMap<String, ZoneConfig>, run: &Run) -> bool {
    run.kind == RunKind::Wallpaper
        && run
            .monitor()
            .and_then(|m| zones.get(&m.to_string()))
            .is_some_and(|cfg| cfg.themes.iter().any(Option::is_some))
}

/// Stops the theme everywhere (window and wallpapers).
pub fn stop_theme(app: &AppHandle, theme_id: &str) -> Snapshot {
    let runs = app.state::<Runs>();
    // A stop that cannot get the lock in time still has to stop: it goes ahead unserialised.
    let _ops = runs.ops().ok();
    let zones = app.state::<SettingsStore>().get().zones;
    for run in runs.of_theme(theme_id) {
        if zones_keep(&zones, &run) {
            continue;
        }
        stop_run(app, &run);
    }
    notify(app);
    runs.snapshot()
}

/// Stops every wallpaper (windows of themes keep running).
pub fn stop_all_wallpapers(app: &AppHandle) -> Snapshot {
    let runs = app.state::<Runs>();
    let _ops = runs.ops().ok();
    for run in runs.wallpapers() {
        stop_run(app, &run);
    }
    notify(app);
    runs.snapshot()
}

/// A theme window went away on its own (the user closed it).
pub fn window_gone(app: &AppHandle, label: &str) {
    let runs = app.state::<Runs>();
    crate::own::sound_release_window(app, label);
    if let Some(run) = runs.by_label(label) {
        // A vanished wallpaper window stays registered: recovery recreates it.
        if run.kind == RunKind::Window {
            runs.remove(label);
            app.state::<StatsStore>().remove(label);
            notify(app);
        }
    }
    lifecycle::quit_if_nothing_left(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(label: &str, theme: &str, kind: RunKind, monitor: Option<u32>) -> Arc<Run> {
        Arc::new(Run::new(
            label.into(),
            theme.into(),
            theme.into(),
            kind,
            monitor,
            None,
        ))
    }

    #[test]
    fn queries_find_runs_by_monitor_theme_and_kind() {
        let runs = Runs::default();
        runs.push(run("wall-1", "a", RunKind::Wallpaper, Some(1)));
        runs.push(run("wall-2", "a", RunKind::Wallpaper, Some(2)));
        runs.push(run("win-3", "b", RunKind::Window, None));
        assert_eq!(runs.wallpapers().len(), 2);
        assert_eq!(runs.wallpapers_on(2).len(), 1);
        assert!(runs.window_of("b").is_some() && runs.window_of("a").is_none());
        assert_eq!(runs.of_theme("a").len(), 2);
        assert!(runs.remove("wall-1").is_some() && runs.remove("wall-1").is_none());
        assert!(!runs.is_empty());
    }

    #[test]
    fn a_wallpaper_whose_zones_still_hold_a_theme_survives_a_stop_of_its_label() {
        let zone = |themes: &[Option<&str>]| ZoneConfig {
            preset: "cols".into(),
            splits: vec![0.5],
            themes: themes.iter().map(|t| t.map(str::to_owned)).collect(),
        };
        let mut zones = BTreeMap::new();
        zones.insert("1".to_owned(), zone(&[None, Some("signal")]));
        zones.insert("2".to_owned(), zone(&[None, None]));
        let wall = |m| run("wall-1", "eye-photo", RunKind::Wallpaper, Some(m));
        assert!(zones_keep(&zones, &wall(1)));
        assert!(
            !zones_keep(&zones, &wall(2)),
            "empty zones: the stop goes through"
        );
        assert!(!zones_keep(&zones, &wall(3)), "no layout: as before");
        let win = run("win-2", "eye-photo", RunKind::Window, None);
        assert!(!zones_keep(&zones, &win));
    }

    #[test]
    fn labels_are_never_reused() {
        let runs = Runs::default();
        let a = runs.next_label("wall");
        let b = runs.next_label("wall");
        assert_ne!(a, b);
    }

    #[test]
    fn the_snapshot_is_ordered_and_carries_only_ids_and_places() {
        let runs = Runs::default();
        runs.push(run("win-1", "b", RunKind::Window, None));
        runs.push(run("wall-2", "a", RunKind::Wallpaper, Some(2)));
        runs.push(run("wall-3", "c", RunKind::Wallpaper, Some(1)));
        let snap = runs.snapshot();
        let order: Vec<_> = snap.runs.iter().map(|r| r.theme_id.as_str()).collect();
        assert_eq!(order, ["b", "c", "a"], "windows (no monitor) sort first");
        let json = serde_json::to_string(&snap).unwrap_or_default();
        assert!(json.contains("\"themeId\"") && !json.contains("title"));
    }

    /// Records the order in which operations begin and end while holding the lock.
    fn op(
        runs: &Arc<Runs>,
        log: &Arc<Mutex<Vec<String>>>,
        name: &'static str,
        work_ms: u64,
    ) -> std::thread::JoinHandle<()> {
        let (runs, log) = (Arc::clone(runs), Arc::clone(log));
        std::thread::spawn(move || {
            let Ok(_ops) = runs.ops() else { return };
            lock(&log).push(format!("{name}:begin"));
            std::thread::sleep(Duration::from_millis(work_ms));
            lock(&log).push(format!("{name}:end"));
        })
    }

    #[test]
    fn two_quick_starts_do_not_interleave() {
        let runs = Arc::new(Runs::default());
        let log = Arc::new(Mutex::new(Vec::new()));
        let a = op(&runs, &log, "start-a", 80);
        std::thread::sleep(Duration::from_millis(20));
        let b = op(&runs, &log, "start-b", 10);
        let _ = (a.join(), b.join());
        assert_eq!(
            *lock(&log),
            [
                "start-a:begin",
                "start-a:end",
                "start-b:begin",
                "start-b:end"
            ]
        );
    }

    #[test]
    fn a_stop_during_a_start_waits_for_it_and_then_stops() {
        let runs = Arc::new(Runs::default());
        let log = Arc::new(Mutex::new(Vec::new()));
        let start = op(&runs, &log, "start", 80);
        std::thread::sleep(Duration::from_millis(20));
        let stop = op(&runs, &log, "stop", 0);
        let _ = (start.join(), stop.join());
        assert_eq!(
            *lock(&log),
            ["start:begin", "start:end", "stop:begin", "stop:end"],
            "the stop runs after the start finished, never inside it"
        );
    }

    #[test]
    fn a_recovery_and_a_start_are_ordered_too() {
        let runs = Arc::new(Runs::default());
        let log = Arc::new(Mutex::new(Vec::new()));
        let recover = op(&runs, &log, "recover", 60);
        std::thread::sleep(Duration::from_millis(15));
        let start = op(&runs, &log, "start", 0);
        let _ = (recover.join(), start.join());
        assert_eq!(
            *lock(&log),
            ["recover:begin", "recover:end", "start:begin", "start:end"]
        );
    }

    #[test]
    fn a_wait_is_bounded_and_a_background_check_skips_a_busy_tick() {
        let runs = Runs::default();
        let held = runs.ops();
        assert!(held.is_ok());
        assert!(runs.try_ops().is_none());
        assert!(runs.ops.acquire(Duration::from_millis(30)).is_err());
        drop(held);
        assert!(runs.try_ops().is_some());
    }

    #[test]
    fn display_titles_come_from_the_page_when_known() {
        let runs = Runs::default();
        let r = run("wall-1", "eye-photo", RunKind::Wallpaper, Some(1));
        assert_eq!(runs.display_title(&r), "eye-photo");
        let mut t = HashMap::new();
        t.insert("eye-photo".to_owned(), "Глаз — фото".to_owned());
        assert!(runs.set_titles(t).is_ok());
        assert_eq!(runs.display_title(&r), "Глаз — фото");
        let mut bad = HashMap::new();
        bad.insert("Bad Id!".to_owned(), "x".to_owned());
        assert!(runs.set_titles(bad).is_err());
    }

    #[test]
    fn titles_are_cleaned() {
        assert_eq!(clean_title("  Глаз\n— фото "), "Глаз— фото");
        assert_eq!(clean_title("\u{7}"), "Zrak");
        assert_eq!(clean_title(&"x".repeat(200)).chars().count(), 60);
    }
}
