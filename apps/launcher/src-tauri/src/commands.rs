//! Tauri commands: thin, typed wrappers over the capability modules. Which of them a webview may
//! call is decided by `capabilities/*.json`.

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use windows::Win32::Foundation::HWND;

use crate::audio::{self, AudioMeter};
use crate::cursors::sync::CursorSync;
use crate::ffmpeg::{FfmpegManager, JobStatus};
use crate::keys::KeyCounter;
use crate::lifecycle::{self, Notice};
use crate::loopback::Loopback;
use crate::pointer::{self, PointerSample};
use crate::runs::{self, RunKind, Runs, Snapshot};
use crate::settings::{Settings, SettingsPatch, SettingsStore, Switches};
use crate::stats::{PageReport, ProbeReport, StatsStore};
use crate::sysload::SysLoad;
#[cfg(feature = "spike")]
use crate::test_encode::TestEncodeSpec;
use crate::util::CmdResult;
use crate::wallpaper::{self, MonitorInfo, WallpaperInfo};

/// How the process was started (only what the page may know).
pub struct LaunchFlags {
    pub selftest: bool,
    pub debug_marker: bool,
    pub theme: Option<String>,
}

/// Which page this window shows.
#[derive(Serialize)]
#[serde(rename_all = "kebab-case")]
enum Role {
    Launcher,
    Theme,
    /// A shared program: one setup in a resizable window.
    Player,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchInfo {
    /// The launcher itself, or a theme window (separate window or wallpaper).
    role: Role,
    /// Theme windows: the theme to run and whether the window is a wallpaper.
    theme_id: Option<String>,
    wallpaper: bool,
    /// 1-based monitor of a wallpaper (the key of its zones).
    monitor: Option<u32>,
    selftest: bool,
    debug_marker: bool,
    /// Requested theme id (`--theme`), shape-checked; the page resolves it.
    theme: Option<String>,
    /// Something the user should be told (wallpaper mode failed to start, say).
    notice: Option<String>,
    /// A player: the name of the setup it shows.
    player_name: Option<String>,
    /// The launcher window is hidden (started for the wallpapers): its page keeps the heavy work
    /// (stills, the preview) for when it is shown.
    hidden: bool,
}

#[tauri::command]
pub fn launch_info(
    app: AppHandle,
    window: WebviewWindow,
    flags: State<'_, LaunchFlags>,
    notice: State<'_, Notice>,
    runs: State<'_, Runs>,
) -> LaunchInfo {
    let run = runs.by_label(window.label());
    let player = crate::player::state(&app).filter(|_| run.is_none());
    LaunchInfo {
        role: if run.is_some() {
            Role::Theme
        } else if player.is_some() {
            Role::Player
        } else {
            Role::Launcher
        },
        theme_id: run
            .as_ref()
            .map(|r| r.theme_id.clone())
            .or_else(|| player.as_ref().map(|p| p.theme_id.clone())),
        wallpaper: run.as_ref().is_some_and(|r| r.kind == RunKind::Wallpaper),
        monitor: run.as_ref().and_then(|r| r.monitor()),
        selftest: flags.selftest,
        debug_marker: flags.debug_marker,
        theme: flags.theme.clone(),
        notice: notice.get(),
        player_name: player.as_ref().map(|p| p.name.clone()),
        hidden: run.is_none() && lifecycle::launcher_hidden(),
    }
}

/// Everything the launcher page needs at start, in one request.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    settings: Settings,
    monitors: Vec<MonitorInfo>,
    snapshot: Snapshot,
    maximized: bool,
}

#[tauri::command]
pub fn bootstrap(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    runs: State<'_, Runs>,
) -> Bootstrap {
    Bootstrap {
        settings: store.get(),
        monitors: wallpaper::monitors(),
        snapshot: runs.snapshot(),
        maximized: lifecycle::launcher_maximized(&app),
    }
}

#[tauri::command]
pub fn settings_get(store: State<'_, SettingsStore>) -> Settings {
    store.get()
}

/// Changes the named settings fields (validated), applies them to the input readers and tells
/// every page. Only the fields the page changed are sent, see [`SettingsPatch`].
#[tauri::command]
pub fn settings_save(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    switches: State<'_, Switches>,
    accent: State<'_, crate::accent::AccentSync>,
    patch: SettingsPatch,
) -> CmdResult<()> {
    let saved = store.update(|s| s.apply(&patch));
    // Even when the file could not be written the new values are in effect for this session.
    let now = store.get();
    switches.apply(&now);
    if patch.system_accent.is_some() || patch.system_selection.is_some() {
        accent.wanted_changed(now.system_accent, now.system_selection);
    }
    if patch.language.is_some() {
        crate::locale::apply(now.language.as_deref());
        crate::tray::relocalize(&app);
    }
    lifecycle::emit_all(
        &app,
        &serde_json::json!({ "type": "settings", "settings": store.get() }),
    );
    saved.map(|_| ())
}

/// The launcher page tells which display name each theme has, so that the tray and the close
/// dialog show it (a theme started from the command line only has an id until then).
#[tauri::command]
pub fn theme_titles_set(
    app: AppHandle,
    runs: State<'_, Runs>,
    titles: std::collections::HashMap<String, String>,
) -> CmdResult<()> {
    runs.set_titles(titles)?;
    crate::tray::sync(&app);
    Ok(())
}

/// The page confirms it received a close request (so the shell does not fall back).
/// Whether the app starts with Windows, as the system will really treat it.
#[tauri::command]
pub async fn autostart_get() -> bool {
    crate::autostart::is_enabled()
}

/// Turns start with Windows on or off and returns the state read back from the registry.
#[tauri::command]
pub async fn autostart_set(enabled: bool) -> CmdResult<bool> {
    crate::autostart::set(enabled)?;
    Ok(crate::autostart::is_enabled())
}

/// Whether Windows starts the app through its task scheduler (earlier than the usual start-up
/// queue).
#[tauri::command]
pub async fn autostart_fast_get() -> bool {
    crate::autostart::fast_enabled()
}

/// Switches the early start on or off and returns the state read back. Switching it on asks
/// Windows for an administrator's consent once; a refusal is an error.
#[tauri::command]
pub async fn autostart_fast_set(enabled: bool) -> CmdResult<bool> {
    crate::autostart::set_fast(enabled)?;
    Ok(crate::autostart::fast_enabled())
}

/// A wallpaper page reports one colour of its picture; it tints the cursor set and, while the
/// settings ask for it, becomes the Windows accent colour and the selection colour. Ignored from any window that is not a running wallpaper. Returns at
/// once: the change itself happens on a thread of its own.
#[tauri::command]
pub fn accent_report(
    window: WebviewWindow,
    runs: State<'_, Runs>,
    store: State<'_, SettingsStore>,
    accent: State<'_, crate::accent::AccentSync>,
    r: u8,
    g: u8,
    b: u8,
) {
    let alive: Vec<String> = runs.wallpapers().iter().map(|r| r.label.clone()).collect();
    // The cursors follow the wallpaper started last, as the accent does.
    if alive.last().is_some_and(|l| l == window.label()) {
        window.state::<CursorSync>().tint([r, g, b]);
    }
    if alive.iter().any(|l| l == window.label()) {
        let s = store.get();
        accent.report(
            window.label(),
            [r, g, b],
            s.system_accent,
            s.system_selection,
            alive,
        );
    }
}

fn lockscreen_dir(app: &AppHandle) -> CmdResult<std::path::PathBuf> {
    use tauri::Manager as _;
    app.path()
        .app_config_dir()
        .map(|d| d.join("lockscreen"))
        .map_err(|e| format!("settings folder: {e}"))
}

/// Whether the lock screen shows a frame of ours, and whether the previous picture is kept.
#[tauri::command]
pub async fn lockscreen_state(app: AppHandle) -> CmdResult<crate::lockscreen::LockState> {
    Ok(crate::lockscreen::state(&lockscreen_dir(&app)?))
}

/// Puts a still frame of a theme (a JPEG the page rendered) on the Windows lock screen.
#[tauri::command]
pub async fn lockscreen_set(
    app: AppHandle,
    theme_id: String,
    data: Vec<u8>,
) -> CmdResult<crate::lockscreen::LockState> {
    crate::lockscreen::set(&lockscreen_dir(&app)?, &theme_id, &data)
}

/// Puts back the picture the lock screen had before the first frame.
#[tauri::command]
pub async fn lockscreen_restore(app: AppHandle) -> CmdResult<crate::lockscreen::LockState> {
    crate::lockscreen::restore(&lockscreen_dir(&app)?)
}

#[tauri::command]
pub fn close_ack(id: u64) {
    lifecycle::close_ack(id);
}

/// Runs a blocking start/stop job off the async runtime's threads.
async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| format!("the job failed: {e}"))?
}

#[tauri::command]
pub async fn theme_start_window(
    app: AppHandle,
    theme_id: String,
    title: String,
) -> CmdResult<Snapshot> {
    blocking(move || runs::start_window(&app, &theme_id, &title)).await
}

/// `monitor`: 1-based, or absent for every monitor.
#[tauri::command]
pub async fn theme_start_wallpaper(
    app: AppHandle,
    theme_id: String,
    monitor: Option<u32>,
    title: String,
) -> CmdResult<Snapshot> {
    blocking(move || match monitor {
        Some(m) => runs::start_wallpaper(&app, &theme_id, m, &title),
        None => runs::start_wallpaper_all(&app, &theme_id, &title),
    })
    .await
}

#[tauri::command]
pub async fn theme_stop(app: AppHandle, theme_id: String) -> CmdResult<Snapshot> {
    blocking(move || {
        if !crate::cli::valid_theme_id(&theme_id) {
            return Err("not a valid theme id".into());
        }
        Ok(runs::stop_theme(&app, &theme_id))
    })
    .await
}

#[tauri::command]
pub async fn wallpapers_stop_all(app: AppHandle) -> CmdResult<Snapshot> {
    blocking(move || Ok(runs::stop_all_wallpapers(&app))).await
}

#[tauri::command]
pub fn close_decision(app: AppHandle, action: String, remember: bool) -> CmdResult<()> {
    lifecycle::close_decision(&app, &action, remember)
}

// The window buttons of the custom title bar act on the window that asks (the launcher).
#[tauri::command]
pub fn window_minimize(window: WebviewWindow) -> CmdResult<()> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_toggle_maximize(window: WebviewWindow) -> CmdResult<()> {
    let result = if window.is_maximized().unwrap_or(false) {
        window.unmaximize()
    } else {
        window.maximize()
    };
    result.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_drag(window: WebviewWindow) -> CmdResult<()> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_close(window: WebviewWindow) -> CmdResult<()> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn report_stats(
    window: WebviewWindow,
    store: State<'_, StatsStore>,
    runs: State<'_, Runs>,
    report: PageReport,
) {
    // Only the launcher and windows that are still registered: a late report from a window that was
    // just stopped must not bring its record back.
    if window.label() == "main" || runs.by_label(window.label()).is_some() {
        store.set(window.label(), report);
    }
}

#[tauri::command]
pub fn report_probe(store: State<'_, StatsStore>, probe: ProbeReport) {
    store.set_probe(probe);
}

fn hwnd_of(window: &WebviewWindow) -> CmdResult<HWND> {
    window.hwnd().map_err(|e| format!("no native window: {e}"))
}

/// Facts about the calling window (the page's startup probe reads it to prove the command works).
#[tauri::command]
pub fn wallpaper_state(window: WebviewWindow, runs: State<'_, Runs>) -> CmdResult<WallpaperInfo> {
    let layout = runs
        .by_label(window.label())
        .and_then(|r| wallpaper::current_layout(&r.wp));
    wallpaper::inspect(hwnd_of(&window)?, layout.is_some(), layout)
}

/// Everything the page samples in one request: the pointer, the system output level (0 when there
/// is no device), the output spectrum (32 levels 0..=255, low to high; absent when unavailable) and
/// the running count of key presses (a number, never which keys).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputSample {
    #[serde(flatten)]
    pointer: PointerSample,
    audio_peak: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    audio_bands: Option<Vec<u8>>,
    key_presses: u64,
    /// Smoothed overall PC load 0..1; `null` when the reaction is off or the load is unavailable.
    load: Option<f32>,
    /// Battery charge 0..1; `null` on a PC without a battery, when the charge is unknown or the
    /// reaction is off.
    battery: Option<f32>,
    /// 0 = the desktop is in front, 1 = some application; `null` while the reaction is off.
    focus: Option<f32>,
}

/// Builds one combined sample. `touch` tells the key counter that the page is alive.
///
/// What the settings switched off is not read at all: no key polling, no audio capture or meter.
pub fn input_sample(
    window: Option<HWND>,
    keys: &KeyCounter,
    meter: &AudioMeter,
    loopback: &Loopback,
    sysload: &SysLoad,
    switches: &Switches,
) -> CmdResult<InputSample> {
    let (keys_on, audio_on, load_on) = (switches.keys(), switches.audio(), switches.load());
    if keys_on {
        keys.touch();
    }
    if audio_on {
        loopback.touch();
    }
    if load_on {
        sysload.touch();
    }
    Ok(InputSample {
        pointer: pointer::sample_gated(window, switches.cursor(), switches.clicks())?,
        audio_peak: if audio_on { meter.level() } else { 0.0 },
        audio_bands: if audio_on {
            loopback.bands().map(|b| b.to_vec())
        } else {
            None
        },
        // The counter is cumulative: while typing is off it is frozen at its last value (nothing
        // is counted), so switching typing on again continues from there without a burst.
        key_presses: keys.presses(),
        load: if load_on { sysload.level() } else { None },
        battery: if switches.battery() {
            battery_level(crate::power::current())
        } else {
            None
        },
        focus: switches.focus().then(wallpaper::focus_level),
    })
}

/// The charge as 0..1, only for a PC that has a battery and knows its charge.
fn battery_level(p: crate::power::PowerState) -> Option<f32> {
    if !p.has_battery {
        return None;
    }
    p.charge.map(|c| f32::from(c) / 100.0)
}

#[tauri::command]
pub async fn pointer_sample(
    window: WebviewWindow,
    keys: State<'_, KeyCounter>,
    meter: State<'_, AudioMeter>,
    loopback: State<'_, Loopback>,
    sysload: State<'_, SysLoad>,
    switches: State<'_, Switches>,
) -> CmdResult<InputSample> {
    input_sample(
        window.hwnd().ok(),
        &keys,
        &meter,
        &loopback,
        &sysload,
        &switches,
    )
}

#[tauri::command]
pub async fn audio_peak(
    meter: State<'_, AudioMeter>,
    switches: State<'_, Switches>,
) -> CmdResult<f32> {
    if !meter.enabled() || !switches.audio() {
        return Ok(0.0);
    }
    audio::peak()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::power::map_status;

    #[test]
    fn the_battery_input_needs_a_battery_and_a_known_charge() {
        assert_eq!(battery_level(map_status(1, 128, 255)), None);
        assert_eq!(battery_level(map_status(0, 1, 255)), None);
        assert_eq!(battery_level(map_status(0, 1, 50)), Some(0.5));
        assert_eq!(battery_level(map_status(1, 9, 100)), Some(1.0));
    }
}

#[cfg(feature = "spike")]
#[tauri::command]
pub async fn ffmpeg_start_test(
    ffmpeg: State<'_, FfmpegManager>,
    spec: TestEncodeSpec,
) -> CmdResult<u32> {
    spec.validate()?;
    ffmpeg.start(&spec.args())
}

#[tauri::command]
pub async fn ffmpeg_cancel(ffmpeg: State<'_, FfmpegManager>, id: u32) -> CmdResult<()> {
    ffmpeg.cancel(id)
}

#[tauri::command]
pub async fn ffmpeg_status(ffmpeg: State<'_, FfmpegManager>, id: u32) -> CmdResult<JobStatus> {
    ffmpeg.status(id)
}

/// Runs `f` on the main thread and waits for its result (for background threads).
pub fn on_main<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce() -> T + Send + 'static,
) -> CmdResult<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| format!("main thread unavailable: {e}"))?;
    rx.recv_timeout(std::time::Duration::from_secs(10))
        .map_err(|e| format!("main thread did not answer: {e}"))
}

/// Raw main-window handle as an integer, so it can cross threads (HWND itself is not `Send`).
#[cfg(feature = "spike")]
pub fn main_hwnd(app: &AppHandle) -> CmdResult<isize> {
    let window = app
        .get_webview_window("main")
        .ok_or("main window missing")?;
    Ok(hwnd_of(&window)?.0 as isize)
}

/// Rebuilds a handle from [`main_hwnd`]. Only the numeric value is carried; the window outlives
/// every caller because they all run while the app is up.
pub fn hwnd_from(raw: isize) -> HWND {
    HWND(raw as *mut std::ffi::c_void)
}
