//! Tauri commands: thin, typed wrappers over the capability modules. Which of them a webview may
//! call is decided by `capabilities/*.json`.

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use windows::Win32::Foundation::HWND;

use crate::audio::{self, AudioMeter};
use crate::ffmpeg::{FfmpegManager, JobStatus};
use crate::keys::KeyCounter;
use crate::lifecycle::Notice;
use crate::pointer::{self, PointerSample};
use crate::stats::{PageReport, ProbeReport, StatsStore};
#[cfg(feature = "spike")]
use crate::test_encode::TestEncodeSpec;
use crate::tray;
use crate::util::CmdResult;
use crate::wallpaper::{self, WallpaperInfo, WallpaperState};

/// How the process was started (only what the page may know).
pub struct LaunchFlags {
    pub wallpaper: bool,
    pub selftest: bool,
    pub debug_marker: bool,
    pub theme: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchInfo {
    wallpaper: bool,
    selftest: bool,
    debug_marker: bool,
    /// Requested theme id (`--theme`), shape-checked; the page resolves it.
    theme: Option<String>,
    /// Something the user should be told (wallpaper mode failed to start, say).
    notice: Option<String>,
}

#[tauri::command]
pub fn launch_info(flags: State<'_, LaunchFlags>, notice: State<'_, Notice>) -> LaunchInfo {
    LaunchInfo {
        wallpaper: flags.wallpaper,
        selftest: flags.selftest,
        debug_marker: flags.debug_marker,
        theme: flags.theme.clone(),
        notice: notice.get(),
    }
}

#[tauri::command]
pub fn report_stats(store: State<'_, StatsStore>, report: PageReport) {
    store.set(report);
}

#[tauri::command]
pub fn report_probe(store: State<'_, StatsStore>, probe: ProbeReport) {
    store.set_probe(probe);
}

fn hwnd_of(window: &WebviewWindow) -> CmdResult<HWND> {
    window.hwnd().map_err(|e| format!("no native window: {e}"))
}

/// Runs on the main thread (a synchronous command), which owns the window. A wallpaper has no title
/// bar and cannot be focused, so the tray icon is the only way out of it; without one the page may
/// not start wallpaper mode. (A missing tray is not fatal in a normal start: the window has its own
/// title bar there, and refusing to start at all would be worse than refusing this one command.)
#[tauri::command]
pub fn wallpaper_attach(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, WallpaperState>,
) -> CmdResult<WallpaperInfo> {
    if !tray::exists(&app) {
        return Err(
            "wallpaper mode needs the tray icon (the only way out), and it is missing".into(),
        );
    }
    wallpaper::attach(&state, hwnd_of(&window)?, true)
}

#[tauri::command]
pub fn wallpaper_detach(
    window: WebviewWindow,
    state: State<'_, WallpaperState>,
) -> CmdResult<WallpaperInfo> {
    let hwnd = hwnd_of(&window)?;
    wallpaper::detach(&state, hwnd, true)?;
    wallpaper::inspect(hwnd, false, None)
}

#[tauri::command]
pub fn wallpaper_state(
    window: WebviewWindow,
    state: State<'_, WallpaperState>,
) -> CmdResult<WallpaperInfo> {
    let layout = wallpaper::current_layout(&state);
    wallpaper::inspect(hwnd_of(&window)?, layout.is_some(), layout)
}

/// Everything the page samples in one request: the pointer, the system output level (0 when there
/// is no device) and the running count of key presses (a number, never which keys).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputSample {
    #[serde(flatten)]
    pointer: PointerSample,
    audio_peak: f32,
    key_presses: u64,
}

/// Builds one combined sample. `touch` tells the key counter that the page is alive.
pub fn input_sample(
    window: Option<HWND>,
    keys: &KeyCounter,
    meter: &AudioMeter,
) -> CmdResult<InputSample> {
    keys.touch();
    Ok(InputSample {
        pointer: pointer::sample(window)?,
        audio_peak: meter.level(),
        key_presses: keys.presses(),
    })
}

#[tauri::command]
pub async fn pointer_sample(
    window: WebviewWindow,
    keys: State<'_, KeyCounter>,
    meter: State<'_, AudioMeter>,
) -> CmdResult<InputSample> {
    input_sample(window.hwnd().ok(), &keys, &meter)
}

#[tauri::command]
pub async fn audio_peak() -> CmdResult<f32> {
    audio::peak()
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
