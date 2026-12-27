//! Settings → About → "Copy the state report": plain text the user can send when the picture does
//! not look right on their PC. Only geometry and numbers: versions, displays, window rectangles,
//! sizes, the graphics renderer's name, the frame limiter and the switches. Never a window title, a
//! program name, a file path or anything about input. Nothing is written to disk or sent.

use serde::Serialize;
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Threading::GetCurrentProcess;
use windows::Win32::UI::HiDpi::{
    AreDpiAwarenessContextsEqual, GetAwarenessFromDpiAwarenessContext,
    GetDpiAwarenessContextForProcess, GetDpiForMonitor, GetWindowDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, MDT_EFFECTIVE_DPI,
};
use windows::Win32::UI::WindowsAndMessaging::GetParent;

use crate::cursors::sync::CursorSync;
use crate::lifecycle;
use crate::power;
use crate::runs::{RunKind, Runs};
use crate::settings::{SettingsStore, Switches};
use crate::stats::StatsStore;
use crate::util::CmdResult;
use crate::wallpaper::{self, HiddenBy};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorFacts {
    pub index: u32,
    pub primary: bool,
    pub rect: [i32; 4],
    pub scale_percent: Option<u32>,
    pub orientation: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperFacts {
    pub monitor: Option<u32>,
    pub requested_rect: Option<[i32; 4]>,
    pub window_rect: Option<[i32; 4]>,
    pub client_size: Option<[i32; 2]>,
    pub webview_bounds: Option<[i32; 4]>,
    pub placement_attempts: Option<u32>,
    pub placement_fixups: Option<u32>,
    pub window_dpi_awareness: &'static str,
    pub parent_dpi_awareness: &'static str,
    pub canvas_px: Option<[u32; 2]>,
    pub device_pixel_ratio: Option<f64>,
    pub page_inner_css_px: Option<[u32; 2]>,
    pub covered: bool,
    pub covered_by: Option<&'static str>,
    pub paused_reason: Option<&'static str>,
    pub page_paused: Option<bool>,
    pub fps: Option<f64>,
    pub gpu: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportData {
    /// How the start went: step names and milliseconds since the process began.
    pub startup: Vec<(String, u64)>,
    pub version: String,
    pub os: String,
    pub process_dpi_awareness: &'static str,
    pub desktop_layout: Option<wallpaper::Layout>,
    pub shell_state: &'static str,
    pub session_locked: bool,
    pub display_off: bool,
    pub monitors: Vec<MonitorFacts>,
    pub wallpapers: Vec<WallpaperFacts>,
    pub frame_limit: u32,
    pub launcher_fps: Option<f64>,
    pub launcher_gpu: Option<String>,
    pub switches: Vec<(&'static str, bool)>,
    pub cursors: CursorFacts,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorFacts {
    pub enabled: bool,
    pub set: String,
    pub applied: bool,
    pub size: u32,
}

/// `RtlGetVersion` is the one honest version call (`GetVersionEx` lies without a manifest).
#[repr(C)]
struct OsVersion {
    size: u32,
    major: u32,
    minor: u32,
    build: u32,
    platform: u32,
    csd: [u16; 128],
}

#[link(name = "ntdll")]
extern "system" {
    fn RtlGetVersion(info: *mut OsVersion) -> i32;
}

fn os_text() -> String {
    let mut v = OsVersion {
        size: u32::try_from(size_of::<OsVersion>()).unwrap_or(0),
        major: 0,
        minor: 0,
        build: 0,
        platform: 0,
        csd: [0; 128],
    };
    // SAFETY: `v` is a properly sized OSVERSIONINFOW with `size` set, which is what the call fills.
    if unsafe { RtlGetVersion(&raw mut v) } == 0 {
        format!("Windows {}.{} build {}", v.major, v.minor, v.build)
    } else {
        "Windows (version unknown)".to_owned()
    }
}

fn awareness_name(ctx: DPI_AWARENESS_CONTEXT) -> &'static str {
    // SAFETY: plain calls on a context value.
    unsafe {
        if AreDpiAwarenessContextsEqual(ctx, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2).as_bool() {
            return "per-monitor v2";
        }
        match GetAwarenessFromDpiAwarenessContext(ctx).0 {
            0 => "unaware",
            1 => "system",
            2 => "per-monitor v1",
            _ => "unknown",
        }
    }
}

fn process_awareness() -> &'static str {
    // SAFETY: plain call with the pseudo handle of this process.
    awareness_name(unsafe { GetDpiAwarenessContextForProcess(GetCurrentProcess()) })
}

fn window_awareness(hwnd: HWND) -> &'static str {
    // SAFETY: plain call; an invalid window yields a null context, named "unknown".
    awareness_name(unsafe { GetWindowDpiAwarenessContext(hwnd) })
}

fn scale_percent(rect: [i32; 4]) -> Option<u32> {
    let centre = POINT {
        x: i32::midpoint(rect[0], rect[2]),
        y: i32::midpoint(rect[1], rect[3]),
    };
    // SAFETY: plain call; the nearest monitor always exists.
    let monitor = unsafe { MonitorFromPoint(centre, MONITOR_DEFAULTTONEAREST) };
    let (mut x, mut y) = (0u32, 0u32);
    // SAFETY: both out parameters are valid for the call.
    unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &raw mut x, &raw mut y) }.ok()?;
    Some((x * 100 + 48) / 96)
}

fn orientation(rect: [i32; 4]) -> &'static str {
    if rect[2] - rect[0] >= rect[3] - rect[1] {
        "landscape"
    } else {
        "portrait"
    }
}

fn wallpaper_facts(app: &AppHandle, away: bool, saver: power::Saver) -> Vec<WallpaperFacts> {
    let _dpi = wallpaper::PhysicalScope::enter();
    let stats = app.state::<StatsStore>();
    let mut out = Vec::new();
    for run in app.state::<Runs>().wallpapers() {
        if run.kind != RunKind::Wallpaper {
            continue;
        }
        let window = app.get_webview_window(&run.label);
        let hwnd = window.as_ref().and_then(|w| w.hwnd().ok());
        let place = run.place();
        let rect_of = |h: HWND| {
            let mut r = windows::Win32::Foundation::RECT::default();
            // SAFETY: `r` is a valid out parameter.
            unsafe { windows::Win32::UI::WindowsAndMessaging::GetWindowRect(h, &raw mut r) }
                .ok()
                .map(|()| [r.left, r.top, r.right, r.bottom])
        };
        let placement = hwnd.and_then(wallpaper::placement_of);
        let hidden = place
            .as_ref()
            .and_then(|p| wallpaper::query_covered(p.rect));
        let covered_by = match hidden {
            Some(HiddenBy::Covered(rule)) => Some(rule.as_str()),
            _ => None,
        };
        let page = stats.latest_for(&run.label).map(|s| s.report);
        // SAFETY: plain call with a valid (or vanished: then failing) handle.
        let parent = hwnd.and_then(|h| unsafe { GetParent(h) }.ok());
        out.push(WallpaperFacts {
            monitor: run.monitor(),
            requested_rect: place.as_ref().map(|p| p.rect),
            window_rect: hwnd.and_then(rect_of),
            client_size: placement.map(|p| p.client),
            webview_bounds: window.as_ref().and_then(wallpaper::webview_bounds),
            placement_attempts: placement.map(|p| p.attempts),
            placement_fixups: placement.map(|p| p.fixups),
            window_dpi_awareness: hwnd.map_or("unknown", window_awareness),
            parent_dpi_awareness: parent.map_or("unknown", window_awareness),
            canvas_px: page.as_ref().map(|p| [p.canvas_width, p.canvas_height]),
            device_pixel_ratio: page.as_ref().map(|p| p.device_pixel_ratio),
            page_inner_css_px: page
                .as_ref()
                .map(|p| [p.inner_width, p.inner_height])
                .filter(|s| s[0] > 0),
            covered: hidden.is_some_and(|h| matches!(h, HiddenBy::Covered(_))),
            covered_by,
            paused_reason: window
                .as_ref()
                .and_then(|w| lifecycle::pause_reason(app, &run.label, w, away, saver)),
            page_paused: page.as_ref().map(|p| p.paused),
            fps: page.as_ref().map(|p| p.fps),
            gpu: page.as_ref().map(|p| p.gpu.clone()),
        });
    }
    out
}

/// Collects the facts. Blocks briefly (the webview bounds are read on the UI thread), so call it
/// off the main thread.
pub fn collect(app: &AppHandle) -> ReportData {
    let _dpi = wallpaper::PhysicalScope::enter();
    let switches = app.state::<Switches>();
    let settings = app.state::<SettingsStore>().get();
    let saver = power::saver(
        power::current(),
        switches.battery_fps30(),
        switches.battery_stop_below(),
    );
    let (locked, off) = (
        wallpaper::session_locked(),
        crate::shellwatch::display_off(),
    );
    let launcher = app
        .state::<StatsStore>()
        .latest_for("main")
        .map(|s| s.report);
    let layout = app
        .state::<Runs>()
        .wallpapers()
        .iter()
        .find_map(|r| wallpaper::current_layout(&r.wp));
    let cursors = app.state::<CursorSync>().status();
    ReportData {
        cursors: CursorFacts {
            enabled: settings.cursors.enabled,
            set: settings.cursors.set.clone(),
            applied: cursors.applied,
            size: cursors.size,
        },
        startup: crate::startup::marks(),
        version: app.package_info().version.to_string(),
        os: os_text(),
        process_dpi_awareness: process_awareness(),
        desktop_layout: layout,
        shell_state: wallpaper::shell_state_name(),
        session_locked: locked,
        display_off: off,
        monitors: wallpaper::monitors()
            .into_iter()
            .map(|m| MonitorFacts {
                index: m.index,
                primary: m.primary,
                rect: m.rect,
                scale_percent: scale_percent(m.rect),
                orientation: orientation(m.rect),
            })
            .collect(),
        wallpapers: wallpaper_facts(app, locked || off, saver),
        frame_limit: settings.frame_rate,
        launcher_fps: launcher.as_ref().map(|r| r.fps),
        launcher_gpu: launcher.map(|r| r.gpu),
        switches: vec![
            ("cursor", switches.cursor()),
            ("clicks", switches.clicks()),
            ("sound", switches.audio()),
            ("typing speed", switches.keys()),
            ("time of day", settings.reactions.time),
            ("pc load", switches.load()),
            ("battery", switches.battery()),
            ("front window", switches.focus()),
            ("pause when covered", switches.pause_covered()),
            ("30 fps on battery", switches.battery_fps30()),
        ],
    }
}

fn rect_text(r: [i32; 4]) -> String {
    format!(
        "[{}, {}, {}, {}] = {}x{}",
        r[0],
        r[1],
        r[2],
        r[3],
        r[2] - r[0],
        r[3] - r[1]
    )
}

fn opt<T>(v: Option<T>, f: impl FnOnce(T) -> String) -> String {
    v.map_or_else(|| "n/a".to_owned(), f)
}

fn yes(b: bool) -> &'static str {
    if b {
        "yes"
    } else {
        "no"
    }
}

/// The report as plain text. Pure.
pub fn render(d: &ReportData) -> String {
    use std::fmt::Write;
    let mut t = String::new();
    let _ = writeln!(t, "Zrak state report");
    let _ = writeln!(t, "version: {}", d.version);
    let _ = writeln!(t, "os: {}", d.os);
    let _ = writeln!(t, "process dpi awareness: {}", d.process_dpi_awareness);
    if !d.startup.is_empty() {
        // Seconds since the program began: where a slow start spent its time.
        let steps: Vec<String> = d
            .startup
            .iter()
            .map(|(step, ms)| format!("{step} {}.{:01} s", ms / 1000, (ms % 1000) / 100))
            .collect();
        let _ = writeln!(t, "start: {}", steps.join(" | "));
    }
    let _ = writeln!(
        t,
        "desktop layer: {}",
        opt(d.desktop_layout, |l| format!("{l:?}"))
    );
    let _ = writeln!(
        t,
        "shell state: {}; session locked: {}; display off: {}",
        d.shell_state,
        yes(d.session_locked),
        yes(d.display_off)
    );
    let _ = writeln!(t, "monitors: {}", d.monitors.len());
    for m in &d.monitors {
        let _ = writeln!(
            t,
            "  #{} {}{} {} scale {}",
            m.index,
            if m.primary { "primary, " } else { "" },
            m.orientation,
            rect_text(m.rect),
            opt(m.scale_percent, |p| format!("{p}%"))
        );
    }
    let _ = writeln!(t, "wallpapers: {}", d.wallpapers.len());
    for w in &d.wallpapers {
        let _ = writeln!(
            t,
            "  wallpaper on monitor {}",
            opt(w.monitor, |m| m.to_string())
        );
        let _ = writeln!(
            t,
            "    requested rect: {}",
            opt(w.requested_rect, rect_text)
        );
        let _ = writeln!(t, "    window rect:    {}", opt(w.window_rect, rect_text));
        let _ = writeln!(
            t,
            "    client: {}; webview bounds: {}",
            opt(w.client_size, |c| format!("{}x{}", c[0], c[1])),
            opt(w.webview_bounds, rect_text)
        );
        let _ = writeln!(
            t,
            "    placement calls: {}; later corrections: {}",
            opt(w.placement_attempts, |n| n.to_string()),
            opt(w.placement_fixups, |n| n.to_string())
        );
        let _ = writeln!(
            t,
            "    dpi awareness: window {}, parent {}",
            w.window_dpi_awareness, w.parent_dpi_awareness
        );
        let _ = writeln!(
            t,
            "    canvas: {} px; dpr: {}; page: {} css px",
            opt(w.canvas_px, |c| format!("{}x{}", c[0], c[1])),
            opt(w.device_pixel_ratio, |r| format!("{r:.3}")),
            opt(w.page_inner_css_px, |c| format!("{}x{}", c[0], c[1]))
        );
        let _ = writeln!(
            t,
            "    covered: {} (rule: {}); paused: {} (shell reason: {}; page says {})",
            yes(w.covered),
            w.covered_by.unwrap_or("none"),
            yes(w.paused_reason.is_some()),
            w.paused_reason.unwrap_or("none"),
            opt(w.page_paused, |p| yes(p).to_owned())
        );
        let _ = writeln!(
            t,
            "    fps: {}; renderer: {}",
            opt(w.fps, |f| format!("{f:.1}")),
            w.gpu.as_deref().unwrap_or("n/a")
        );
    }
    let _ = writeln!(
        t,
        "frame limiter: {}",
        if d.frame_limit == 0 {
            "display rate".to_owned()
        } else {
            format!("{} fps", d.frame_limit)
        }
    );
    let _ = writeln!(
        t,
        "launcher: {} fps; renderer: {}",
        opt(d.launcher_fps, |f| format!("{f:.1}")),
        d.launcher_gpu.as_deref().unwrap_or("n/a")
    );
    let on: Vec<String> = d
        .switches
        .iter()
        .map(|(name, on)| format!("{name} {}", if *on { "on" } else { "off" }))
        .collect();
    let _ = writeln!(t, "switches: {}", on.join(", "));
    let _ = writeln!(
        t,
        "cursors: enabled {}; set {}; applied {}; size {} px",
        yes(d.cursors.enabled),
        d.cursors.set,
        yes(d.cursors.applied),
        d.cursors.size
    );
    t
}

/// The command behind the button: the text, ready for the clipboard.
#[tauri::command]
pub async fn state_report(app: AppHandle) -> CmdResult<String> {
    tauri::async_runtime::spawn_blocking(move || render(&collect(&app)))
        .await
        .map_err(|e| format!("the report failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> ReportData {
        ReportData {
            startup: vec![("setup".into(), 120), ("desktop ready".into(), 1840)],
            version: "0.1.1".into(),
            os: "Windows 10.0 build 26300".into(),
            process_dpi_awareness: "per-monitor v2",
            desktop_layout: Some(wallpaper::Layout::ProgmanChild),
            shell_state: "normal",
            session_locked: false,
            display_off: false,
            monitors: vec![
                MonitorFacts {
                    index: 1,
                    primary: true,
                    rect: [0, 0, 2560, 1440],
                    scale_percent: Some(125),
                    orientation: orientation([0, 0, 2560, 1440]),
                },
                MonitorFacts {
                    index: 2,
                    primary: false,
                    rect: [2560, -400, 3640, 1520],
                    scale_percent: None,
                    orientation: orientation([2560, -400, 3640, 1520]),
                },
            ],
            wallpapers: vec![WallpaperFacts {
                monitor: Some(2),
                requested_rect: Some([2560, -400, 3640, 1520]),
                window_rect: Some([2560, -400, 3632, 1520]),
                client_size: Some([1072, 1920]),
                webview_bounds: None,
                placement_attempts: Some(2),
                placement_fixups: Some(0),
                window_dpi_awareness: "per-monitor v2",
                parent_dpi_awareness: "system",
                canvas_px: Some([1072, 1920]),
                device_pixel_ratio: Some(1.0),
                page_inner_css_px: None,
                covered: false,
                covered_by: None,
                paused_reason: None,
                page_paused: Some(false),
                fps: Some(59.9),
                gpu: Some("ANGLE (Example GPU)".into()),
            }],
            frame_limit: 60,
            launcher_fps: None,
            launcher_gpu: None,
            switches: vec![("cursor", true), ("sound", false)],
            cursors: CursorFacts {
                enabled: true,
                set: "blade".into(),
                applied: false,
                size: 48,
            },
        }
    }

    #[test]
    fn the_text_shows_the_geometry_the_owner_needs() {
        let text = render(&sample());
        for needle in [
            "version: 0.1.1",
            "portrait",
            "scale 125%",
            "window rect:    [2560, -400, 3632, 1520] = 1072x1920",
            "requested rect: [2560, -400, 3640, 1520] = 1080x1920",
            "frame limiter: 60 fps",
            "covered: no (rule: none)",
            "switches: cursor on, sound off",
            "cursors: enabled yes; set blade; applied no; size 48 px",
        ] {
            assert!(text.contains(needle), "missing: {needle}\n{text}");
        }
    }

    #[test]
    fn orientation_follows_the_rectangle() {
        assert_eq!(orientation([0, 0, 1920, 1080]), "landscape");
        assert_eq!(orientation([0, 0, 1080, 1920]), "portrait");
        assert_eq!(orientation([0, 0, 1080, 1080]), "landscape");
    }
}
