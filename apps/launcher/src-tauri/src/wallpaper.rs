//! Wallpaper mode: puts the app window between the desktop wallpaper and the desktop icons.
//!
//! The window hierarchy of the desktop differs between Windows builds, so the target parent is
//! detected at run time (see [`Layout`]) instead of being hard-coded:
//! * `TopLevelSibling` (Windows 7 up to 11 23H2): after the `0x052C` message to `Progman` a
//!   top-level `WorkerW` appears behind the window that hosts `SHELLDLL_DefView` (the icons).
//! * `ProgmanLayer` (Windows 11 from 24H2, seen on 26300): `Progman` has no surface of its own
//!   (`WS_EX_NOREDIRECTIONBITMAP`) and holds two children: `SHELLDLL_DefView` (the icons, a layered
//!   window, mostly transparent) on top and a `WorkerW` below it, in which Windows draws its own
//!   background. The app window becomes a third child of `Progman`, between the two. It has to be
//!   a layered window as well (opacity 255): a plain child of a window without a surface is never
//!   seen. Being a child of the `WorkerW` instead works only while Windows shows a still picture:
//!   with a slideshow it draws over the children of that window, and the wallpaper is gone a
//!   moment after it appeared.
//! * `ProgmanChild`: `Progman` holds a `WorkerW` but is an ordinary window with a surface. The app
//!   window becomes a child of that `WorkerW`, at the bottom of its z-order.
//! * `ProgmanDirect`: neither exists; the window becomes a child of `Progman` itself, below the
//!   icons.
//!
//! All state changes go through the [`Shell`] trait so that the attach/detach state machine can be
//! unit-tested with a fake; [`Win32`] is the real implementation.

use serde::Serialize;
use std::sync::Mutex;
use windows::core::{w, BOOL, PCWSTR};
use windows::Win32::Foundation::{
    GetLastError, SetLastError, COLORREF, HWND, LPARAM, POINT, RECT, WIN32_ERROR, WPARAM,
};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, MapWindowPoints, MonitorFromPoint, MonitorFromWindow,
    HDC, HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTOPRIMARY,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, OpenInputDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_SWITCHDESKTOP,
};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Shell::{
    SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
};
#[cfg(feature = "spike")]
use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, FindWindowW, GetAncestor, GetClassNameW, GetClientRect,
    GetDesktopWindow, GetForegroundWindow, GetLayeredWindowAttributes, GetParent, GetShellWindow,
    GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindow,
    IsWindowVisible, SendMessageTimeoutW, SetForegroundWindow, SetLayeredWindowAttributes,
    SetParent, SetWindowLongPtrW, SetWindowPos, GA_PARENT, GWL_EXSTYLE, GWL_STYLE, GW_CHILD,
    GW_HWNDNEXT, HWND_BOTTOM, LAYERED_WINDOW_ATTRIBUTES_FLAGS, LWA_ALPHA, LWA_COLORKEY,
    SET_WINDOW_POS_FLAGS, SMTO_NORMAL, SWP_FRAMECHANGED, SWP_HIDEWINDOW, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, WINDOW_LONG_PTR_INDEX, WS_CAPTION,
    WS_CHILD, WS_EX_APPWINDOW, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME, WS_EX_LAYERED,
    WS_EX_NOACTIVATE, WS_EX_NOREDIRECTIONBITMAP, WS_EX_STATICEDGE, WS_EX_TOOLWINDOW,
    WS_EX_TRANSPARENT, WS_EX_WINDOWEDGE, WS_MAXIMIZE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP,
    WS_SYSMENU, WS_THICKFRAME,
};

use crate::util::{lock, CmdResult};

/// Message that asks Explorer to create the `WorkerW` layer behind the icons.
const SPAWN_WORKERW: u32 = 0x052C;

/// Error text for "the native window no longer exists" (its parent was destroyed with Explorer).
pub const WINDOW_GONE: &str = "the main window no longer exists";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Layout {
    TopLevelSibling,
    ProgmanLayer,
    ProgmanChild,
    ProgmanDirect,
}

/// Picks the parent from what was found. `surfaceless`: `Progman` has no surface of its own, so
/// its children are separate layers. Pure, so the detection rules have a test.
fn pick_target<H: Copy>(
    progman: H,
    progman_child: Option<H>,
    sibling: Option<H>,
    surfaceless: bool,
) -> (H, Layout) {
    if let Some(workerw) = progman_child {
        if surfaceless {
            return (progman, Layout::ProgmanLayer);
        }
        return (workerw, Layout::ProgmanChild);
    }
    if let Some(workerw) = sibling {
        return (workerw, Layout::TopLevelSibling);
    }
    (progman, Layout::ProgmanDirect)
}

/// Window style and extended style bits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Styles {
    pub style: u32,
    pub ex_style: u32,
}

impl Styles {
    /// The styles of a desktop-layer child: no frame, not a popup, no taskbar button; a layered
    /// window where the layout asks for a layer of its own. The visible bit is left as it is;
    /// showing is the job of `SetWindowPos`. Pure; restoring is simply putting the original
    /// `Styles` back.
    pub fn for_wallpaper(self, layout: Layout) -> Self {
        let drop = WS_POPUP.0
            | WS_CAPTION.0
            | WS_THICKFRAME.0
            | WS_SYSMENU.0
            | WS_MINIMIZEBOX.0
            | WS_MAXIMIZEBOX.0;
        // Edges of any kind would eat pixels at the border of the picture.
        let edges = WS_EX_APPWINDOW.0
            | WS_EX_CLIENTEDGE.0
            | WS_EX_DLGMODALFRAME.0
            | WS_EX_STATICEDGE.0
            | WS_EX_WINDOWEDGE.0;
        let layer = if layout == Layout::ProgmanLayer {
            WS_EX_LAYERED.0
        } else {
            0
        };
        Self {
            style: (self.style & !drop) | WS_CHILD.0,
            ex_style: (self.ex_style & !edges) | WS_EX_TOOLWINDOW.0 | layer,
        }
    }
}

/// What the window looked like before attaching; restored on detach.
#[derive(Debug, Clone, Copy)]
pub struct Saved {
    styles: Styles,
    rect: RECT,
}

/// A live attachment. Handles are stored as integers so the state is `Send`.
#[derive(Debug, Clone, Copy)]
pub struct Attached {
    saved: Saved,
    layout: Layout,
    parent: isize,
}

/// What is true now, and what the user asked for. They differ after a failed re-attach: the window
/// is an ordinary visible one (`current` empty) while wallpaper mode is still wanted.
#[derive(Default)]
struct Inner {
    /// The window really is a child of the desktop layer.
    current: Option<Attached>,
    /// Wallpaper mode is on as far as the user is concerned; the styles to restore when it ends.
    wanted: Option<Saved>,
    /// The monitor (1-based, as listed by [`monitors`]) the wallpaper covers; `None` = primary.
    monitor: Option<u32>,
}

#[derive(Default)]
pub struct WallpaperState(Mutex<Inner>);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperInfo {
    pub attached: bool,
    pub layout: Option<Layout>,
    /// Window classes from the app window up to the desktop root, e.g. `[..., "WorkerW", "Progman"]`.
    pub parent_chain: Vec<String>,
    pub top_level: bool,
    pub visible: bool,
    pub minimized: bool,
    pub focused: bool,
    /// Screen rectangle `[left, top, right, bottom]` in physical pixels.
    pub rect: [i32; 4],
    pub monitor_rect: [i32; 4],
    pub sized_to_monitor: bool,
    /// Nobody can see the desktop: a full-screen game or presentation, a maximised foreground
    /// window on the wallpaper's monitor, a locked session or a switched-off display.
    pub desktop_covered: bool,
}

fn rect_arr(r: &RECT) -> [i32; 4] {
    [r.left, r.top, r.right, r.bottom]
}

fn class_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    // SAFETY: `buf` is a valid, writable slice for the duration of the call.
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    usize::try_from(n)
        .ok()
        .and_then(|n| buf.get(..n))
        .map_or_else(String::new, String::from_utf16_lossy)
}

fn primary_monitor() -> HMONITOR {
    // SAFETY: plain value arguments; MONITOR_DEFAULTTOPRIMARY always yields a monitor.
    unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) }
}

/// One display, as listed for the page: 1-based index (primary first, then left to right), the
/// primary flag and the rectangle in virtual-screen pixels.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub index: u32,
    pub primary: bool,
    pub rect: [i32; 4],
    /// The display's device name (`\\.\DISPLAY1`): stable while the monitor stays connected, unlike
    /// the index, which shifts when another monitor comes or goes. Not sent to the page.
    #[serde(skip)]
    pub device: String,
}

/// Where a wallpaper was put: the display it covers and the rectangle it was given.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub device: String,
    pub rect: [i32; 4],
}

/// What a monitor change means for one wallpaper.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fate {
    /// Same display, same place, same number.
    Keep,
    /// The display is still there but at another index or rectangle: renumber, and re-place the
    /// window when the rectangle changed.
    Moved { index: u32, rect: [i32; 4] },
    /// The display is gone.
    Lost,
}

/// Decides what happened to a wallpaper's monitor. Matches by device name (by rectangle when the
/// name is unknown); never by index alone, which shifts. Pure.
pub fn monitor_fate(index_now: u32, place: &Place, current: &[MonitorInfo]) -> Fate {
    let found = if place.device.is_empty() {
        current.iter().find(|m| m.rect == place.rect)
    } else {
        current.iter().find(|m| m.device == place.device)
    };
    match found {
        None => Fate::Lost,
        Some(m) if m.index == index_now && m.rect == place.rect => Fate::Keep,
        Some(m) => Fate::Moved {
            index: m.index,
            rect: m.rect,
        },
    }
}

/// Orders raw `(primary, rect, device)` triples: primary first, then by left edge, then by top edge.
fn order_monitors(raw: &mut [(bool, [i32; 4], String)]) {
    raw.sort_by_key(|(primary, rect, _)| (!*primary, rect[0], rect[1]));
}

unsafe extern "system" fn collect_monitor(
    monitor: HMONITOR,
    _dc: HDC,
    _clip: *mut RECT,
    lparam: LPARAM,
) -> BOOL {
    // SAFETY: `lparam` is the address of the Vec owned by `monitors` for the whole call.
    let out = unsafe { &mut *(lparam.0 as *mut Vec<(bool, [i32; 4], String)>) };
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = u32::try_from(size_of::<MONITORINFOEXW>()).unwrap_or(0);
    // SAFETY: `info` is a MONITORINFOEXW whose first member is a MONITORINFO with `cbSize` set to
    // the size of the whole struct, which is how the API tells the extended form.
    let ok = unsafe { GetMonitorInfoW(monitor, (&raw mut info).cast::<MONITORINFO>()) }.as_bool();
    if ok {
        let len = info
            .szDevice
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(info.szDevice.len());
        let device = String::from_utf16_lossy(&info.szDevice[..len]);
        out.push((
            info.monitorInfo.dwFlags & 1 != 0,
            rect_arr(&info.monitorInfo.rcMonitor),
            device,
        ));
    }
    BOOL(1)
}

/// The connected displays, primary first.
pub fn monitors() -> Vec<MonitorInfo> {
    let mut raw: Vec<(bool, [i32; 4], String)> = Vec::new();
    // SAFETY: the callback only dereferences `lparam` as the Vec that outlives the call.
    let _ = unsafe {
        EnumDisplayMonitors(
            None,
            None,
            Some(collect_monitor),
            LPARAM(&raw mut raw as isize),
        )
    };
    order_monitors(&mut raw);
    raw.into_iter()
        .zip(1u32..)
        .map(|((primary, rect, device), index)| MonitorInfo {
            index,
            primary,
            rect,
            device,
        })
        .collect()
}

/// The rectangle of monitor `index` (1-based); `None` = the primary monitor.
pub fn monitor_rect(index: Option<u32>) -> CmdResult<RECT> {
    let Some(index) = index else {
        return primary_monitor_rect();
    };
    monitors()
        .into_iter()
        .find(|m| m.index == index)
        .map(|m| RECT {
            left: m.rect[0],
            top: m.rect[1],
            right: m.rect[2],
            bottom: m.rect[3],
        })
        .ok_or_else(|| format!("monitor {index} not found"))
}

/// The monitor a window is mostly on (primary when it is on none).
fn window_monitor_rect(hwnd: HWND) -> CmdResult<RECT> {
    // SAFETY: plain call; an invalid window yields the primary monitor.
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY) };
    monitor_rect_of(monitor)
}

fn primary_monitor_rect() -> CmdResult<RECT> {
    monitor_rect_of(primary_monitor())
}

fn monitor_rect_of(monitor: HMONITOR) -> CmdResult<RECT> {
    let mut info = MONITORINFO {
        cbSize: u32::try_from(size_of::<MONITORINFO>()).unwrap_or(0),
        ..Default::default()
    };
    // SAFETY: `info` is a properly initialised MONITORINFO with `cbSize` set.
    if unsafe { GetMonitorInfoW(monitor, &raw mut info) }.as_bool() {
        Ok(info.rcMonitor)
    } else {
        Err("GetMonitorInfoW failed".into())
    }
}

fn window_rect(hwnd: HWND) -> CmdResult<RECT> {
    let mut r = RECT::default();
    // SAFETY: `r` is a valid out parameter.
    unsafe { GetWindowRect(hwnd, &raw mut r) }.map_err(|e| format!("GetWindowRect: {e}"))?;
    Ok(r)
}

/// Makes the calling thread per-monitor-v2 DPI aware for as long as it lives, so that every
/// rectangle read or written meanwhile (monitors, window rectangles, `SetWindowPos`) is in the same
/// physical pixels whatever the process default is. Restores the previous state on drop.
pub struct PhysicalScope(Option<DPI_AWARENESS_CONTEXT>);

impl PhysicalScope {
    pub fn enter() -> Self {
        // SAFETY: plain call; on failure it returns a null context, which is not restored.
        let old =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        Self((!old.0.is_null()).then_some(old))
    }
}

impl Drop for PhysicalScope {
    fn drop(&mut self) {
        if let Some(old) = self.0 {
            // SAFETY: `old` is the context this thread had before `enter`.
            let _ = unsafe { SetThreadDpiAwarenessContext(old) };
        }
    }
}

/// Where a wallpaper window was asked to be and where it really is (screen coordinates, physical
/// pixels). The mismatch, if any, is what the state report shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub requested: [i32; 4],
    pub actual: [i32; 4],
    /// Width and height of the client area.
    pub client: [i32; 2],
    /// `SetWindowPos` calls the placement needed (2 = the first one was corrected).
    pub attempts: u32,
    /// Corrections made later, when the window was found off its monitor.
    pub fixups: u32,
    #[serde(skip)]
    stuck: u32,
}

/// Corrections in a row after which a window that keeps coming out wrong is left alone.
const MAX_STUCK: u32 = 6;

static PLACEMENTS: Mutex<Vec<(isize, Placement)>> = Mutex::new(Vec::new());

fn record(hwnd: HWND, f: impl FnOnce(Option<Placement>) -> Placement) {
    let mut all = lock(&PLACEMENTS);
    all.retain(|(h, _)| is_window(handle(*h)));
    let key = raw(hwnd);
    if let Some(slot) = all.iter_mut().find(|(h, _)| *h == key) {
        slot.1 = f(Some(slot.1));
    } else {
        all.push((key, f(None)));
    }
}

/// The last placement of a wallpaper window.
pub fn placement_of(hwnd: HWND) -> Option<Placement> {
    let key = raw(hwnd);
    lock(&PLACEMENTS)
        .iter()
        .find(|(h, _)| *h == key)
        .map(|(_, p)| *p)
}

fn client_size(hwnd: HWND) -> [i32; 2] {
    let mut r = RECT::default();
    // SAFETY: `r` is a valid out parameter.
    if unsafe { GetClientRect(hwnd, &raw mut r) }.is_ok() {
        [r.right - r.left, r.bottom - r.top]
    } else {
        [0, 0]
    }
}

/// New `[x, y, width, height]` for a child window that was sent `sent` and came out on screen at
/// `actual` instead of `target`. Scales by how far screen pixels and window units differ (they do
/// when the parent lives in another DPI context), so it works at a scale other than 1. Pure.
fn corrected(sent: [i32; 4], actual: [i32; 4], target: [i32; 4]) -> [i32; 4] {
    let (aw, ah) = (actual[2] - actual[0], actual[3] - actual[1]);
    if aw <= 0 || ah <= 0 || sent[2] <= 0 || sent[3] <= 0 {
        return sent;
    }
    let kx = f64::from(sent[2]) / f64::from(aw);
    let ky = f64::from(sent[3]) / f64::from(ah);
    #[allow(clippy::cast_possible_truncation)]
    let scale = |v: i32, k: f64| (f64::from(v) * k).round() as i32;
    [
        sent[0] + scale(target[0] - actual[0], kx),
        sent[1] + scale(target[1] - actual[1], ky),
        sent[2] + scale((target[2] - target[0]) - aw, kx),
        sent[3] + scale((target[3] - target[1]) - ah, ky),
    ]
}

fn fresh_placement(monitor: [i32; 4], actual: [i32; 4]) -> Placement {
    Placement {
        requested: monitor,
        actual,
        client: [0, 0],
        attempts: 0,
        fixups: 0,
        stuck: 0,
    }
}

/// Whether a shown wallpaper window is off its monitor and still worth correcting.
pub fn placement_off(hwnd: HWND, monitor: [i32; 4]) -> bool {
    let _dpi = PhysicalScope::enter();
    // SAFETY: plain call; an invalid handle yields false.
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
        return false;
    }
    let Ok(now) = window_rect(hwnd) else {
        return false;
    };
    let actual = rect_arr(&now);
    let off = actual != monitor;
    let mut stuck = false;
    record(hwnd, |old| {
        let mut p = old.unwrap_or_else(|| fresh_placement(monitor, actual));
        p.actual = actual;
        p.requested = monitor;
        if !off {
            p.stuck = 0;
        }
        stuck = p.stuck >= MAX_STUCK;
        p
    });
    off && !stuck
}

/// Puts a wallpaper window back on `monitor` (main thread).
pub fn refit(hwnd: HWND, monitor: [i32; 4]) -> CmdResult<()> {
    // SAFETY: plain call; a window without a parent yields an error.
    let parent =
        unsafe { GetParent(hwnd) }.map_err(|_| "the wallpaper has no parent".to_owned())?;
    let rect = RECT {
        left: monitor[0],
        top: monitor[1],
        right: monitor[2],
        bottom: monitor[3],
    };
    let result = Win32.place_wallpaper(hwnd, parent, rect, false);
    record(hwnd, |old| {
        let mut p = old.unwrap_or_else(|| fresh_placement(monitor, monitor));
        p.fixups += 1;
        p.stuck += 1;
        p
    });
    result
}

/// Makes the webview fill the whole client area of its host window. The webview normally follows
/// the host by itself; after a programmatic move into the desktop layer this makes sure. Fire and
/// forget: the work runs on the UI thread.
pub fn sync_webview(window: &tauri::WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else { return };
    let key = raw(hwnd);
    let _ = window.with_webview(move |pv| {
        let mut r = RECT::default();
        // SAFETY: `r` is a valid out parameter; the controller is a live COM object used on its UI
        // thread (this closure runs there).
        unsafe {
            if GetClientRect(handle(key), &raw mut r).is_ok() && r.right > 0 && r.bottom > 0 {
                let controller = pv.controller();
                let _ = controller.SetBounds(r);
                let _ = controller.NotifyParentWindowPositionChanged();
            }
        }
    });
}

/// The webview's bounds inside its host window, `[left, top, right, bottom]` (None: unknown).
pub fn webview_bounds(window: &tauri::WebviewWindow) -> Option<[i32; 4]> {
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .with_webview(move |pv| {
            let mut b = RECT::default();
            // SAFETY: `b` is a valid out parameter; the controller is a live COM object used on
            // its UI thread.
            if unsafe { pv.controller().Bounds(&raw mut b) }.is_ok() {
                let _ = tx.send(rect_arr(&b));
            }
        })
        .ok()?;
    rx.recv_timeout(std::time::Duration::from_millis(800)).ok()
}

pub fn is_window(hwnd: HWND) -> bool {
    // SAFETY: plain call; any handle value is acceptable and an invalid one yields false.
    unsafe { IsWindow(Some(hwnd)) }.as_bool()
}

/// True while the desktop `Progman` window exists (Explorer is running).
pub fn progman_exists() -> bool {
    // SAFETY: plain call with valid arguments.
    unsafe { FindWindowW(w!("Progman"), PCWSTR::null()) }.is_ok()
}

struct FindDefView {
    top: HWND,
}

unsafe extern "system" fn find_defview_host(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: `lparam` is the address of the `FindDefView` that `layout_target` keeps alive for the
    // whole (synchronous) EnumWindows call.
    let found = unsafe { &mut *(lparam.0 as *mut FindDefView) };
    // SAFETY: plain call with valid arguments.
    let defview =
        unsafe { FindWindowExW(Some(hwnd), None, w!("SHELLDLL_DefView"), PCWSTR::null()) };
    if defview.is_ok() {
        found.top = hwnd;
        return BOOL(0); // stop
    }
    BOOL(1)
}

/// Finds the window the app must become a child of.
fn layout_target(progman: HWND) -> (HWND, Layout) {
    // SAFETY: plain call with valid arguments.
    let child = unsafe { FindWindowExW(Some(progman), None, w!("WorkerW"), PCWSTR::null()) }.ok();
    if child.is_some() {
        // SAFETY: plain call with a valid handle; the cast keeps the 32 style bits.
        let ex = unsafe { GetWindowLongPtrW(progman, GWL_EXSTYLE) } as u32;
        let surfaceless = ex & WS_EX_NOREDIRECTIONBITMAP.0 != 0 && icons_of(progman).is_some();
        return pick_target(progman, child, None, surfaceless);
    }
    let mut found = FindDefView {
        top: HWND::default(),
    };
    // SAFETY: the callback only dereferences `lparam` as the `FindDefView` that outlives the call.
    // EnumWindows reports an error when the callback stops the enumeration; that is expected.
    let _ = unsafe { EnumWindows(Some(find_defview_host), LPARAM(&raw mut found as isize)) };
    let sibling = if found.top.is_invalid() {
        None
    } else {
        // SAFETY: plain call with valid arguments.
        unsafe { FindWindowExW(None, Some(found.top), w!("WorkerW"), PCWSTR::null()) }.ok()
    };
    pick_target(progman, None, sibling, false)
}

/// The icon window among the direct children of `parent`, if `parent` is the window that holds it.
fn icons_of(parent: HWND) -> Option<HWND> {
    // SAFETY: plain call with valid arguments.
    unsafe { FindWindowExW(Some(parent), None, w!("SHELLDLL_DefView"), PCWSTR::null()) }.ok()
}

/// One child of the window that holds the icons, as the order rule sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sibling {
    Icons,
    /// The wallpaper window being checked.
    This,
    /// A layer in which Windows draws its own background.
    Background,
    Other,
}

/// Whether the wallpaper is out of its place among `siblings` (front to back): it belongs behind
/// the icons and in front of every background layer of Windows. Pure.
fn out_of_order(siblings: &[Sibling]) -> bool {
    let at = |kind: Sibling| siblings.iter().position(|s| *s == kind);
    let Some(this) = at(Sibling::This) else {
        return false;
    };
    let before_icons = at(Sibling::Icons).is_some_and(|icons| this < icons);
    let behind_background = siblings
        .iter()
        .take(this)
        .any(|s| *s == Sibling::Background);
    before_icons || behind_background
}

/// The children of `parent` from the front to the back, as the order rule sees them.
fn siblings_of(parent: HWND, hwnd: HWND) -> Vec<Sibling> {
    let mut out = Vec::new();
    // SAFETY: plain calls with valid handles; the walk ends at the last child or after a bounded
    // number of steps.
    let mut cur = unsafe { GetWindow(parent, GW_CHILD) }.ok();
    while let Some(child) = cur {
        if out.len() >= 64 {
            break;
        }
        out.push(if child == hwnd {
            Sibling::This
        } else {
            match class_of(child).as_str() {
                "SHELLDLL_DefView" => Sibling::Icons,
                "WorkerW" => Sibling::Background,
                _ => Sibling::Other,
            }
        });
        // SAFETY: as above.
        cur = unsafe { GetWindow(child, GW_HWNDNEXT) }.ok();
    }
    out
}

/// The background layers of Windows that are in front of `hwnd` among the children of `parent`.
fn backgrounds_in_front(parent: HWND, hwnd: HWND) -> Vec<HWND> {
    let mut out = Vec::new();
    // SAFETY: plain calls with valid handles; the walk ends at `hwnd`, at the last child or after
    // a bounded number of steps.
    let mut cur = unsafe { GetWindow(parent, GW_CHILD) }.ok();
    let mut steps = 0;
    while let Some(child) = cur {
        if child == hwnd || steps >= 64 {
            break;
        }
        if class_of(child) == "WorkerW" {
            out.push(child);
        }
        steps += 1;
        // SAFETY: as above.
        cur = unsafe { GetWindow(child, GW_HWNDNEXT) }.ok();
    }
    out
}

/// Whether a wallpaper that shares its parent with the icons has lost its place between them and
/// the background of Windows (the shell rebuilt or raised its own layer).
pub fn order_off(hwnd: HWND) -> bool {
    // SAFETY: plain call; a window without a parent yields an error.
    let Ok(parent) = (unsafe { GetParent(hwnd) }) else {
        return false;
    };
    icons_of(parent).is_some() && out_of_order(&siblings_of(parent, hwnd))
}

/// Puts a wallpaper window back between the icons and the background of Windows (main thread).
pub fn restack(hwnd: HWND) -> CmdResult<()> {
    // SAFETY: plain call; a window without a parent yields an error.
    let parent =
        unsafe { GetParent(hwnd) }.map_err(|_| "the wallpaper has no parent".to_owned())?;
    set_pos(
        hwnd,
        parent,
        [0; 4],
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
    )
}

/// One top-level window, reduced to the facts the cover rule needs: where it is and what kind of
/// window it is. Never its title, never which program it belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TopWindow {
    /// Screen rectangle `[left, top, right, bottom]`, physical pixels.
    pub rect: [i32; 4],
    pub visible: bool,
    pub minimized: bool,
    /// Hidden by DWM (another virtual desktop, a suspended app): visible by style, not on screen.
    pub cloaked: bool,
    /// The desktop, the shell or the taskbar.
    pub is_shell: bool,
    /// The desktop layer itself (not the taskbar).
    pub desktop: bool,
    /// A window of this very program (the launcher, a wallpaper).
    pub is_own: bool,
    pub maximized: bool,
    /// `WS_EX_TOOLWINDOW`.
    pub tool: bool,
    /// `WS_EX_TRANSPARENT`: mouse clicks fall through it, the mark of an overlay.
    pub click_through: bool,
    /// `WS_EX_NOACTIVATE`: never takes the focus; overlays and on-screen helpers.
    pub no_activate: bool,
    /// Layered with a colour key or (almost) zero opacity, or per-pixel alpha: you see through it.
    pub see_through: bool,
}

/// Why a monitor counts as covered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoverRule {
    /// A maximised window of another program fills the monitor (the taskbar may stay visible).
    Maximized,
    /// A window without a frame fills the whole monitor (a game, a video, a slideshow).
    FullScreen,
}

impl CoverRule {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Maximized => "maximised window",
            Self::FullScreen => "full-screen window",
        }
    }
}

/// Why nobody can see a wallpaper right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HiddenBy {
    SessionLocked,
    DisplayOff,
    Covered(CoverRule),
}

impl HiddenBy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SessionLocked => "session locked",
            Self::DisplayOff => "display off",
            Self::Covered(rule) => rule.as_str(),
        }
    }
}

/// A maximised window must fill at least this much of the monitor (the taskbar takes the rest).
const MAXIMIZED_FILL: f64 = 0.85;
/// A window that is not maximised must fill at least this much to count as full-screen.
const FULLSCREEN_FILL: f64 = 0.97;
/// Windows covering less than this share of the monitor are not even looked at.
const RELEVANT_FILL: f64 = 0.5;

fn area(r: [i32; 4]) -> i64 {
    i64::from((r[2] - r[0]).max(0)) * i64::from((r[3] - r[1]).max(0))
}

/// The part of `r` that lies on `monitor`.
fn clip(r: [i32; 4], monitor: [i32; 4]) -> [i32; 4] {
    [
        r[0].max(monitor[0]),
        r[1].max(monitor[1]),
        r[2].min(monitor[2]),
        r[3].min(monitor[3]),
    ]
}

/// The share (0..=1) of `monitor` that window rectangle `r` covers.
fn fill_of(r: [i32; 4], monitor: [i32; 4]) -> f64 {
    let whole = area(monitor);
    if whole == 0 {
        return 0.0;
    }
    #[allow(clippy::cast_precision_loss)]
    let share = area(clip(r, monitor)) as f64 / whole as f64;
    share
}

/// Whether the monitor's picture is hidden by one of `windows` (the top-level windows from the
/// front to the back, as the system lists them). Minimised, hidden, cloaked, shell, own and overlay
/// windows never count; of the rest a window counts when it fills the monitor: maximised
/// (`MAXIMIZED_FILL`) or frameless full-screen (`FULLSCREEN_FILL`). Windows on other monitors do
/// not reach this monitor's rectangle.
///
/// Only windows in front of the desktop layer can hide it: "show desktop" (Win+D, the touchpad
/// gesture) minimises nothing, it raises the desktop above the windows, and they stay "visible"
/// behind it. So the walk ends at the desktop layer. Pure.
pub fn covering_rule(monitor: [i32; 4], windows: &[TopWindow]) -> Option<CoverRule> {
    for w in windows {
        if !w.visible || w.cloaked {
            continue;
        }
        let fill = fill_of(w.rect, monitor);
        if w.desktop {
            if fill >= FULLSCREEN_FILL {
                return None; // everything further back is behind the desktop
            }
            continue;
        }
        let overlay = w.tool || w.click_through || w.no_activate || w.see_through;
        if w.minimized || w.is_shell || w.is_own || overlay {
            continue;
        }
        if w.maximized && fill >= MAXIMIZED_FILL {
            return Some(CoverRule::Maximized);
        }
        if fill >= FULLSCREEN_FILL {
            return Some(CoverRule::FullScreen);
        }
    }
    None
}

/// The desktop layer by its window class. Pure.
fn is_desktop_class(class: &str) -> bool {
    matches!(class, "Progman" | "WorkerW")
}

/// The desktop itself is the window in front (the user pressed on it, or asked to see it).
fn desktop_in_front() -> bool {
    // SAFETY: plain call; a null result means "no foreground window".
    let fg = unsafe { GetForegroundWindow() };
    !fg.is_invalid() && is_desktop_class(&class_of(fg))
}

/// Everything that can hide one wallpaper, as read from the system.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DesktopFacts {
    /// The rule that says a window covers this wallpaper's monitor, if any.
    pub covering: Option<CoverRule>,
    pub session_locked: bool,
    pub display_off: bool,
}

/// Whether, and why, the wallpaper should stop rendering. Pure: tested without a desktop.
pub fn desktop_hidden(facts: &DesktopFacts) -> Option<HiddenBy> {
    if facts.session_locked {
        Some(HiddenBy::SessionLocked)
    } else if facts.display_off {
        Some(HiddenBy::DisplayOff)
    } else {
        facts.covering.map(HiddenBy::Covered)
    }
}

/// Classes of the desktop and the taskbar. Only these are compared against; the class of any other
/// window is read to rule these out and dropped.
fn is_shell_class(class: &str) -> bool {
    matches!(
        class,
        "Progman" | "WorkerW" | "SHELLDLL_DefView" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    )
}

/// What the shell thinks of the user's state, as a name, for the state report only. It is global
/// (it cannot say which monitor), so it never decides anything.
pub fn shell_state_name() -> &'static str {
    // SAFETY: no arguments; returns the shell's notification state.
    match unsafe { SHQueryUserNotificationState() } {
        Ok(s) if s == QUNS_BUSY => "busy",
        Ok(s) if s == QUNS_RUNNING_D3D_FULL_SCREEN => "d3d-full-screen",
        Ok(s) if s == QUNS_PRESENTATION_MODE => "presentation",
        Ok(_) => "normal",
        Err(_) => "unknown",
    }
}

/// Enumeration state for [`top_windows`].
struct Collect {
    monitor: [i32; 4],
    own_pid: u32,
    out: Vec<TopWindow>,
}

unsafe extern "system" fn collect_top(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: `lparam` is the address of the `Collect` that `top_windows` keeps alive for the whole
    // (synchronous) EnumWindows call.
    let c = unsafe { &mut *(lparam.0 as *mut Collect) };
    // Cheapest checks first: most of the windows are hidden or nowhere near the monitor.
    // SAFETY: plain calls with a handle that may vanish meanwhile (they then report false / fail).
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
        return BOOL(1);
    }
    let mut r = RECT::default();
    // SAFETY: `r` is a valid out parameter.
    if unsafe { GetWindowRect(hwnd, &raw mut r) }.is_err() {
        return BOOL(1);
    }
    let rect = rect_arr(&r);
    if fill_of(rect, c.monitor) < RELEVANT_FILL {
        return BOOL(1);
    }
    // SAFETY: plain calls with a valid handle; the cast keeps the 32 style bits.
    let (style, ex) = unsafe {
        (
            GetWindowLongPtrW(hwnd, GWL_STYLE) as u32,
            GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32,
        )
    };
    let mut cloaked = 0u32;
    // SAFETY: `cloaked` is a valid 4-byte out parameter, as DWMWA_CLOAKED requires.
    let _ = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&raw mut cloaked).cast(),
            size_of::<u32>() as u32,
        )
    };
    let mut pid = 0u32;
    // SAFETY: `pid` is a valid out parameter.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
    let see_through = ex & WS_EX_LAYERED.0 != 0 && layered_see_through(hwnd);
    let class = class_of(hwnd);
    c.out.push(TopWindow {
        rect,
        visible: true,
        // SAFETY: plain call; an invalid handle yields false.
        minimized: unsafe { IsIconic(hwnd) }.as_bool(),
        cloaked: cloaked != 0,
        is_shell: is_shell_class(&class),
        desktop: is_desktop_class(&class),
        is_own: pid == c.own_pid,
        maximized: style & WS_MAXIMIZE.0 != 0,
        tool: ex & WS_EX_TOOLWINDOW.0 != 0,
        click_through: ex & WS_EX_TRANSPARENT.0 != 0,
        no_activate: ex & WS_EX_NOACTIVATE.0 != 0,
        see_through,
    });
    BOOL(1)
}

/// A layered window you can see through: a colour key, (almost) no opacity, or per-pixel alpha
/// (then the attributes cannot be read at all).
fn layered_see_through(hwnd: HWND) -> bool {
    let (mut key, mut alpha, mut flags) = (COLORREF(0), 0u8, LAYERED_WINDOW_ATTRIBUTES_FLAGS(0));
    // SAFETY: the three out parameters are valid for the call.
    let read = unsafe {
        GetLayeredWindowAttributes(
            hwnd,
            Some(&raw mut key),
            Some(&raw mut alpha),
            Some(&raw mut flags),
        )
    };
    match read {
        Err(_) => true,
        Ok(()) => flags.0 & LWA_COLORKEY.0 != 0 || (flags.0 & LWA_ALPHA.0 != 0 && alpha < 16),
    }
}

/// The top-level windows that cover at least half of `monitor` (everything else cannot hide it).
pub fn top_windows(monitor: [i32; 4]) -> Vec<TopWindow> {
    let mut c = Collect {
        monitor,
        // SAFETY: plain call, no arguments.
        own_pid: unsafe { GetCurrentProcessId() },
        out: Vec::new(),
    };
    // SAFETY: the callback only dereferences `lparam` as the `Collect` that outlives the call.
    let _ = unsafe { EnumWindows(Some(collect_top), LPARAM(&raw mut c as isize)) };
    c.out
}

/// What a top-level window means for a press at a point it contains.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Under {
    /// The desktop layer: the press is on the wallpaper.
    Desktop,
    /// Something you cannot see or cannot click (cloaked, click-through, see-through): look below.
    Nothing,
    /// A window of some program, or the taskbar: the press is theirs.
    Window,
}

/// Classifies one window by its kind alone. Pure.
pub fn under_kind(desktop: bool, cloaked: bool, click_through: bool, see_through: bool) -> Under {
    if desktop {
        Under::Desktop
    } else if cloaked || click_through || see_through {
        Under::Nothing
    } else {
        Under::Window
    }
}

/// Enumeration state for [`desktop_at`].
struct Probe {
    at: [i32; 2],
    verdict: Option<bool>,
}

unsafe extern "system" fn probe_top(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: `lparam` is the address of the `Probe` that `desktop_at` keeps alive for the whole
    // (synchronous) EnumWindows call.
    let probe = unsafe { &mut *(lparam.0 as *mut Probe) };
    // SAFETY: plain calls with a handle that may vanish meanwhile (they then report false / fail).
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() || unsafe { IsIconic(hwnd) }.as_bool() {
        return BOOL(1);
    }
    let mut r = RECT::default();
    // SAFETY: `r` is a valid out parameter.
    if unsafe { GetWindowRect(hwnd, &raw mut r) }.is_err() {
        return BOOL(1);
    }
    let [x, y] = probe.at;
    if x < r.left || x >= r.right || y < r.top || y >= r.bottom {
        return BOOL(1);
    }
    let desktop = matches!(class_of(hwnd).as_str(), "Progman" | "WorkerW");
    // SAFETY: plain call with a valid handle; the cast keeps the 32 style bits.
    let ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
    let mut cloaked = 0u32;
    // SAFETY: `cloaked` is a valid 4-byte out parameter, as DWMWA_CLOAKED requires.
    let _ = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&raw mut cloaked).cast(),
            size_of::<u32>() as u32,
        )
    };
    let kind = under_kind(
        desktop,
        cloaked != 0,
        ex & WS_EX_TRANSPARENT.0 != 0,
        ex & WS_EX_LAYERED.0 != 0 && layered_see_through(hwnd),
    );
    match kind {
        Under::Nothing => BOOL(1),
        Under::Desktop | Under::Window => {
            probe.verdict = Some(kind == Under::Desktop);
            BOOL(0)
        }
    }
}

/// True when a press at the screen point (physical pixels) lands on the desktop: walking the
/// top-level windows from the front, the first one that is really there at the point is the desktop
/// layer and not a program's window or the taskbar. Invisible helper windows that happen to lie
/// over a monitor are passed through, which a plain "window at the point" lookup does not do.
pub fn desktop_at(x: i32, y: i32) -> bool {
    let _physical = PhysicalScope::enter();
    let mut probe = Probe {
        at: [x, y],
        verdict: None,
    };
    // SAFETY: the callback only dereferences `lparam` as the `Probe` that outlives the call. The
    // call reports an error when the callback stops it early; the verdict is what matters.
    let _ = unsafe { EnumWindows(Some(probe_top), LPARAM(&raw mut probe as isize)) };
    // Nothing found at all (the point is on no window): there is only the desktop there.
    probe.verdict.unwrap_or(true)
}

/// True while the session is locked or another secure desktop (UAC prompt, sign-in screen) has the
/// input: the interactive desktop cannot be opened then.
pub fn session_locked() -> bool {
    // SAFETY: plain call; access to switch desktops is only probed, the handle is closed at once.
    match unsafe { OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_SWITCHDESKTOP) } {
        Ok(desktop) => {
            // SAFETY: `desktop` was just opened by this call and is closed exactly once.
            let _ = unsafe { CloseDesktop(desktop) };
            false
        }
        Err(_) => true,
    }
}

/// The `focus` theme input: 0.0 when the desktop (or nothing) is in front, 1.0 when some
/// application is. Only the shell classes are ruled out; the class, title and process of the
/// front window are neither kept nor reported. Pure.
pub fn focus_value(front_class: Option<&str>) -> f32 {
    match front_class {
        Some(c) if !is_shell_class(c) => 1.0,
        _ => 0.0,
    }
}

/// Reads [`focus_value`] for the window in front right now.
pub fn focus_level() -> f32 {
    // SAFETY: plain call; a null result means "no foreground window".
    let fg = unsafe { GetForegroundWindow() };
    if fg.is_invalid() {
        return focus_value(None);
    }
    focus_value(Some(&class_of(fg)))
}

/// Why nobody can see the wallpaper that fills `monitor` (screen rectangle), if that is so. Per
/// monitor: a full-screen window on another monitor, or none at all, never hides this one.
pub fn query_covered(monitor: [i32; 4]) -> Option<HiddenBy> {
    let _dpi = PhysicalScope::enter();
    // With the desktop in front nothing covers it, whatever the list of windows says.
    let covering = if desktop_in_front() {
        None
    } else {
        covering_rule(monitor, &top_windows(monitor))
    };
    desktop_hidden(&DesktopFacts {
        covering,
        session_locked: session_locked(),
        display_off: crate::shellwatch::display_off(),
    })
}

/// True while the window is minimised (iconic).
pub fn is_minimized(hwnd: HWND) -> bool {
    // SAFETY: plain call; an invalid handle yields false.
    unsafe { IsIconic(hwnd) }.as_bool()
}

/// Reads the current wallpaper-related facts about `hwnd`.
pub fn inspect(hwnd: HWND, attached: bool, layout: Option<Layout>) -> CmdResult<WallpaperInfo> {
    let rect = window_rect(hwnd)?;
    let monitor = window_monitor_rect(hwnd)?;
    // SAFETY: plain call; the desktop window handle is always valid.
    let desktop = unsafe { GetDesktopWindow() };
    let mut chain = Vec::new();
    // SAFETY: plain call with a valid handle.
    let mut cur = unsafe { GetAncestor(hwnd, GA_PARENT) };
    while !cur.is_invalid() && cur != desktop && chain.len() < 8 {
        chain.push(class_of(cur));
        // SAFETY: plain call with a valid handle.
        cur = unsafe { GetAncestor(cur, GA_PARENT) };
    }
    // SAFETY: plain calls with a valid handle.
    let (top_level, visible, foreground) = unsafe {
        (
            GetAncestor(hwnd, GA_PARENT) == desktop,
            IsWindowVisible(hwnd).as_bool(),
            GetForegroundWindow(),
        )
    };
    Ok(WallpaperInfo {
        attached,
        layout,
        parent_chain: chain,
        top_level,
        visible,
        minimized: is_minimized(hwnd),
        focused: foreground == hwnd,
        rect: rect_arr(&rect),
        monitor_rect: rect_arr(&monitor),
        sized_to_monitor: rect_arr(&rect) == rect_arr(&monitor),
        desktop_covered: query_covered(rect_arr(&monitor)).is_some(),
    })
}

/// The operations the attach/detach state machine needs from the OS.
pub trait Shell {
    fn is_window(&self, hwnd: HWND) -> bool;
    /// The window `hwnd` is a child (or owned window) of; `None` for an ordinary top-level window.
    fn parent_of(&self, hwnd: HWND) -> Option<HWND>;
    /// Finds the desktop layer to attach to (spawning it if the shell needs asking first).
    fn target(&self) -> CmdResult<(HWND, Layout)>;
    /// The monitor the wallpaper is shown on (1-based; `None` = primary), in screen coordinates.
    fn monitor(&self, index: Option<u32>) -> CmdResult<RECT>;
    /// The window's present styles and rectangle.
    fn snapshot(&self, hwnd: HWND) -> CmdResult<Saved>;
    /// Sets style and ex-style together: either both change or neither does.
    fn set_styles(&self, hwnd: HWND, styles: Styles) -> CmdResult<()>;
    /// `None` makes the window top-level again.
    fn reparent(&self, hwnd: HWND, parent: Option<HWND>) -> CmdResult<()>;
    /// Sizes the window to `monitor` (screen coordinates), at the bottom of `parent`'s z-order.
    fn place_wallpaper(&self, hwnd: HWND, parent: HWND, monitor: RECT, show: bool)
        -> CmdResult<()>;
    /// Puts a top-level window back at `rect`, shown or hidden.
    fn place_window(&self, hwnd: HWND, rect: RECT, show: bool) -> CmdResult<()>;
}

/// The real desktop.
pub struct Win32;

/// `SetWindowLongPtrW` returns the previous value, which can legitimately be 0: only a zero result
/// together with a non-zero last error is a failure.
fn set_long(hwnd: HWND, index: WINDOW_LONG_PTR_INDEX, value: isize, what: &str) -> CmdResult<()> {
    // SAFETY: plain calls on a window handle; the last error is cleared right before and read right
    // after the call, with nothing in between that could set it.
    let (failed, code) = unsafe {
        SetLastError(WIN32_ERROR(0));
        let previous = SetWindowLongPtrW(hwnd, index, value);
        let code = GetLastError();
        (previous == 0 && code != WIN32_ERROR(0), code)
    };
    if failed {
        Err(format!(
            "SetWindowLongPtrW({what}) failed: error {}",
            code.0
        ))
    } else {
        Ok(())
    }
}

/// Applies the style, then the ex-style; if the second fails the first is put back. `set` receives
/// which of the two to write and the value.
fn set_both(
    old: (isize, isize),
    new: (isize, isize),
    mut set: impl FnMut(bool, isize) -> CmdResult<()>,
) -> CmdResult<()> {
    set(false, new.0)?;
    if let Err(e) = set(true, new.1) {
        return Err(match set(false, old.0) {
            Ok(()) => e,
            Err(rollback) => format!("{e}; putting the style back failed too: {rollback}"),
        });
    }
    Ok(())
}

/// `SetWindowPos` for a wallpaper child of `parent`. Where `parent` also holds the icons, the
/// window goes right behind them and every background layer of Windows behind the window;
/// elsewhere it goes to the bottom of the parent's z-order.
fn set_pos(hwnd: HWND, parent: HWND, at: [i32; 4], flags: SET_WINDOW_POS_FLAGS) -> CmdResult<()> {
    let icons = icons_of(parent);
    let after = icons.unwrap_or(HWND_BOTTOM);
    // SAFETY: valid window handles; the flags only move, resize and show.
    unsafe { SetWindowPos(hwnd, Some(after), at[0], at[1], at[2], at[3], flags) }
        .map_err(|e| format!("SetWindowPos failed: {e}"))?;
    if icons.is_none() {
        return Ok(());
    }
    // Several wallpapers (one per monitor) share this parent: the background goes behind all of
    // them, not right behind this one.
    let order = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
    for layer in backgrounds_in_front(parent, hwnd) {
        // SAFETY: valid window handles; only the z-order of the shell's layer changes.
        unsafe { SetWindowPos(layer, Some(HWND_BOTTOM), 0, 0, 0, 0, order) }
            .map_err(|e| format!("SetWindowPos(background layer) failed: {e}"))?;
    }
    Ok(())
}

impl Shell for Win32 {
    fn is_window(&self, hwnd: HWND) -> bool {
        is_window(hwnd)
    }

    fn parent_of(&self, hwnd: HWND) -> Option<HWND> {
        // SAFETY: plain call; failure (no parent) means an ordinary top-level window.
        unsafe { GetParent(hwnd) }.ok()
    }

    fn target(&self) -> CmdResult<(HWND, Layout)> {
        // SAFETY: plain call with valid arguments.
        let progman = unsafe { FindWindowW(w!("Progman"), PCWSTR::null()) }
            .map_err(|_| "Progman window not found (is Explorer running?)".to_owned())?;
        let mut result = 0usize;
        // SAFETY: `result` outlives the call; the message is the documented-by-practice WorkerW
        // spawn. The return value only tells whether the message timed out, which `layout_target`
        // re-checks.
        let _ = unsafe {
            SendMessageTimeoutW(
                progman,
                SPAWN_WORKERW,
                WPARAM(0xD),
                LPARAM(1),
                SMTO_NORMAL,
                1000,
                Some(&raw mut result),
            )
        };
        Ok(layout_target(progman))
    }

    fn monitor(&self, index: Option<u32>) -> CmdResult<RECT> {
        monitor_rect(index)
    }

    fn snapshot(&self, hwnd: HWND) -> CmdResult<Saved> {
        Ok(Saved {
            styles: Styles {
                // SAFETY: plain call with a valid handle; the cast keeps the 32 style bits.
                style: unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) } as u32,
                // SAFETY: as above.
                ex_style: unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32,
            },
            rect: window_rect(hwnd)?,
        })
    }

    fn set_styles(&self, hwnd: HWND, styles: Styles) -> CmdResult<()> {
        // SAFETY: plain calls with a valid handle; they only read the current values.
        let old = unsafe {
            (
                GetWindowLongPtrW(hwnd, GWL_STYLE),
                GetWindowLongPtrW(hwnd, GWL_EXSTYLE),
            )
        };
        set_both(
            old,
            (styles.style as isize, styles.ex_style as isize),
            |ex, value| {
                if ex {
                    set_long(hwnd, GWL_EXSTYLE, value, "ex-style")
                } else {
                    set_long(hwnd, GWL_STYLE, value, "style")
                }
            },
        )?;
        let layered = WS_EX_LAYERED.0 as isize;
        if styles.ex_style as isize & layered != 0 && old.1 & layered == 0 {
            // A window that has just become layered shows nothing until it is told its opacity.
            // SAFETY: plain call with a valid handle; fully opaque, no colour key.
            unsafe { SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA) }
                .map_err(|e| format!("SetLayeredWindowAttributes failed: {e}"))?;
        }
        Ok(())
    }

    fn reparent(&self, hwnd: HWND, parent: Option<HWND>) -> CmdResult<()> {
        // SAFETY: both handles are valid windows of this desktop session (or `None`).
        unsafe { SetParent(hwnd, parent) }
            .map(|_| ())
            .map_err(|e| format!("SetParent failed: {e}"))
    }

    fn place_wallpaper(
        &self,
        hwnd: HWND,
        parent: HWND,
        monitor: RECT,
        show: bool,
    ) -> CmdResult<()> {
        // Everything below is in physical pixels, whatever the process default is.
        let _dpi = PhysicalScope::enter();
        let target = rect_arr(&monitor);
        // Position in the parent's client coordinates.
        let mut origin = [POINT {
            x: monitor.left,
            y: monitor.top,
        }];
        // SAFETY: `origin` is a valid one-element slice of points.
        unsafe { MapWindowPoints(None, Some(parent), &mut origin) };
        let o = origin.first().copied().unwrap_or_default();
        let mut flags = SWP_NOACTIVATE | SWP_FRAMECHANGED;
        if show {
            flags |= SWP_SHOWWINDOW;
        }
        let mut sent = [
            o.x,
            o.y,
            monitor.right - monitor.left,
            monitor.bottom - monitor.top,
        ];
        set_pos(hwnd, parent, sent, flags)?;
        let mut attempts = 1;
        let mut actual = window_rect(hwnd).map_or(target, |r| rect_arr(&r));
        if actual != target {
            // Came out elsewhere (another DPI context between the parent and us, a frame, a handler
            // that resized the window): once more, corrected by the difference that was read back.
            sent = corrected(sent, actual, target);
            set_pos(hwnd, parent, sent, flags)?;
            attempts = 2;
            actual = window_rect(hwnd).map_or(target, |r| rect_arr(&r));
        }
        record(hwnd, |old| Placement {
            requested: target,
            actual,
            client: client_size(hwnd),
            attempts,
            fixups: old.map_or(0, |p| p.fixups),
            stuck: old.map_or(0, |p| p.stuck),
        });
        Ok(())
    }

    fn place_window(&self, hwnd: HWND, rect: RECT, show: bool) -> CmdResult<()> {
        let visibility = if show { SWP_SHOWWINDOW } else { SWP_HIDEWINDOW };
        // SAFETY: valid window handle; frame-changed makes the restored styles take effect.
        unsafe {
            SetWindowPos(
                hwnd,
                None,
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED | visibility,
            )
        }
        .map_err(|e| format!("SetWindowPos failed: {e}"))
    }
}

fn raw(hwnd: HWND) -> isize {
    hwnd.0 as isize
}

fn handle(raw: isize) -> HWND {
    HWND(raw as *mut std::ffi::c_void)
}

/// Attach steps. On any failure the window is put back as it was and `current` stays empty; if even
/// that fails the window is really a wallpaper child, so the state is kept (and the error still
/// reported) so that a later detach can finish the job.
fn attach_with(
    shell: &impl Shell,
    inner: &mut Inner,
    hwnd: HWND,
    target: (HWND, Layout),
    saved: Saved,
    monitor: RECT,
    show: bool,
) -> CmdResult<()> {
    if inner.current.is_some() {
        return Err("already attached".into());
    }
    let (parent, layout) = target;
    // Style first, then SetParent (documented order for popup -> child).
    shell.set_styles(hwnd, saved.styles.for_wallpaper(layout))?;
    if let Err(e) = shell.reparent(hwnd, Some(parent)) {
        let _ = shell.set_styles(hwnd, saved.styles);
        return Err(e);
    }
    let attached = Attached {
        saved,
        layout,
        parent: raw(parent),
    };
    if let Err(e) = shell.place_wallpaper(hwnd, parent, monitor, show) {
        if undo(shell, hwnd, &attached).is_err() {
            inner.current = Some(attached);
            inner.wanted = Some(saved);
        }
        return Err(e);
    }
    inner.current = Some(attached);
    inner.wanted = Some(saved);
    Ok(())
}

/// The whole attach: finds the target, reads the window and attaches. `saved` is the original look
/// to restore later (kept from a previous attach when re-attaching).
fn attach_core(
    shell: &impl Shell,
    inner: &mut Inner,
    hwnd: HWND,
    show: bool,
    saved: Option<Saved>,
    monitor_index: Option<u32>,
) -> CmdResult<Layout> {
    if inner.current.is_some() {
        return Err("already attached".into());
    }
    if !shell.is_window(hwnd) {
        return Err(WINDOW_GONE.into());
    }
    let target = shell.target()?;
    let monitor = shell.monitor(monitor_index)?;
    let saved = match saved {
        Some(s) => s,
        None => shell.snapshot(hwnd)?,
    };
    attach_with(shell, inner, hwnd, target, saved, monitor, show)?;
    inner.monitor = monitor_index;
    Ok(target.1)
}

/// Reparents to the desktop and restores styles and rectangle. The `SetParent(null)` result decides:
/// if it fails nothing else is touched. Once it succeeded the window is top-level, so the later
/// steps run even if one of them fails (the first error is returned).
fn undo(shell: &impl Shell, hwnd: HWND, att: &Attached) -> CmdResult<()> {
    shell.reparent(hwnd, None)?;
    let styles = shell.set_styles(hwnd, att.saved.styles);
    let placed = shell.place_window(hwnd, att.saved.rect, true);
    styles.and(placed)
}

fn detach_with(shell: &impl Shell, inner: &mut Inner, hwnd: HWND, show: bool) -> CmdResult<()> {
    let Some(att) = inner.current else {
        // Asked to leave wallpaper mode while the window is already an ordinary one (a failed
        // re-attach): the wish ends here too.
        inner.wanted = None;
        return Err("not attached".into());
    };
    if !shell.is_window(hwnd) {
        *inner = Inner::default();
        return Err(WINDOW_GONE.into());
    }
    if !show {
        // Leaving the app: never flash a normal window on the way out.
        let _ = shell.place_window(hwnd, att.saved.rect, false);
    }
    shell.reparent(hwnd, None)?; // failure: state and window are untouched
    *inner = Inner::default();
    let styles = shell.set_styles(hwnd, att.saved.styles);
    let placed = shell.place_window(hwnd, att.saved.rect, show);
    styles.and(placed)
}

/// After an Explorer restart: if the recorded parent no longer exists (or `force`), attaches again
/// with the original styles. `Ok(false)`: nothing had to be done. On failure the wish for wallpaper
/// mode is kept (the next shell notification retries) while `current` tells what the window is now.
fn reattach_with(
    shell: &impl Shell,
    inner: &mut Inner,
    hwnd: HWND,
    force: bool,
) -> CmdResult<bool> {
    let previous = inner.current;
    let (saved, known_parent) = match (previous, inner.wanted) {
        (Some(att), _) => (att.saved, Some(handle(att.parent))),
        (None, Some(saved)) => (saved, None),
        (None, None) => return Ok(false),
    };
    if !shell.is_window(hwnd) {
        return Err(WINDOW_GONE.into());
    }
    if !force {
        if let Some(parent) = known_parent {
            if shell.is_window(parent) && shell.parent_of(hwnd) == Some(parent) {
                return Ok(false);
            }
        }
    }
    inner.current = None;
    let index = inner.monitor;
    match attach_core(shell, inner, hwnd, true, Some(saved), index) {
        Ok(_) => Ok(true),
        Err(e) => {
            inner.wanted = Some(saved);
            inner.monitor = index;
            // Still a child of the old parent (the new SetParent failed): say so.
            if inner.current.is_none() && shell.parent_of(hwnd).is_some() {
                inner.current = previous;
            }
            Err(e)
        }
    }
}

/// Attaches `hwnd` behind the desktop icons, sized to monitor `monitor` (1-based; `None` = primary).
/// Must run on the thread that owns the window (the Tauri main thread). With `show == false` the
/// window stays hidden until [`show`] is called, so nothing flashes before the first frame.
pub fn attach(
    state: &WallpaperState,
    hwnd: HWND,
    show: bool,
    monitor: Option<u32>,
) -> CmdResult<WallpaperInfo> {
    let layout = attach_core(&Win32, &mut lock(&state.0), hwnd, show, None, monitor)?;
    if show {
        release_focus(hwnd);
    }
    inspect(hwnd, true, Some(layout))
}

/// Shows a window that was attached hidden (does not activate it).
pub fn show(hwnd: HWND) -> CmdResult<()> {
    // SAFETY: valid window handle; the flags only show the window, nothing moves or activates.
    unsafe {
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    }
    .map_err(|e| format!("SetWindowPos(show) failed: {e}"))
}

/// A wallpaper must not keep the keyboard focus it had as a normal window: hand the foreground to
/// the shell (what clicking on the desktop does). Best effort; failing only leaves focus as it was.
fn release_focus(hwnd: HWND) {
    // SAFETY: plain calls; GetShellWindow may return a null handle, which is checked.
    unsafe {
        if GetForegroundWindow() == hwnd {
            let shell = GetShellWindow();
            if !shell.is_invalid() {
                let _ = SetForegroundWindow(shell);
            }
        }
    }
}

/// Detaches and restores a normal top-level window with its previous style and rectangle. A failed
/// `SetParent(null)` leaves the window and the state exactly as they were. With `show == false`
/// (the app is leaving) the window is hidden first and stays hidden.
pub fn detach(state: &WallpaperState, hwnd: HWND, show: bool) -> CmdResult<()> {
    detach_with(&Win32, &mut lock(&state.0), hwnd, show)
}

/// The window really is a wallpaper child right now.
pub fn is_attached(state: &WallpaperState) -> bool {
    lock(&state.0).current.is_some()
}

/// Wallpaper mode is on as far as the user is concerned (it may be waiting for a re-attach).
pub fn is_wanted(state: &WallpaperState) -> bool {
    lock(&state.0).wanted.is_some()
}

/// Which desktop layout the window is attached to, while attached.
pub fn current_layout(state: &WallpaperState) -> Option<Layout> {
    lock(&state.0).current.map(|a| a.layout)
}

/// Forgets the attachment and the wish without touching any window (the window is gone).
pub fn clear(state: &WallpaperState) {
    *lock(&state.0) = Inner::default();
}

/// Moves an attached wallpaper onto monitor `monitor` (1-based) after the displays changed.
/// Must run on the thread that owns the window.
pub fn retarget(state: &WallpaperState, hwnd: HWND, monitor: u32) -> CmdResult<bool> {
    let mut inner = lock(&state.0);
    inner.monitor = Some(monitor);
    let done = reattach_with(&Win32, &mut inner, hwnd, true)?;
    drop(inner);
    if done {
        release_focus(hwnd);
    }
    Ok(done)
}

/// See [`reattach_with`].
pub fn reattach(state: &WallpaperState, hwnd: HWND, force: bool) -> CmdResult<bool> {
    let done = reattach_with(&Win32, &mut lock(&state.0), hwnd, force)?;
    if done {
        release_focus(hwnd);
    }
    Ok(done)
}

/// Lists the direct children of `parent` by class (diagnostics for the selftest report).
#[cfg(feature = "spike")]
fn children_classes(parent: HWND) -> Vec<String> {
    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        // SAFETY: `lparam` is the address of the Vec owned by `children_classes` for the whole call.
        let out = unsafe { &mut *(lparam.0 as *mut Vec<String>) };
        out.push(class_of(hwnd));
        BOOL(1)
    }
    let mut out: Vec<String> = Vec::new();
    // SAFETY: the callback only dereferences `lparam` as the Vec that outlives the call.
    let _ = unsafe { EnumChildWindows(Some(parent), Some(collect), LPARAM(&raw mut out as isize)) };
    out
}

/// Desktop windows relevant to wallpaper attachment, for the report: `Progman` children.
#[cfg(feature = "spike")]
pub fn desktop_layout_snapshot() -> Vec<String> {
    // SAFETY: plain call with valid arguments.
    match unsafe { FindWindowW(w!("Progman"), PCWSTR::null()) } {
        Ok(p) => children_classes(p),
        Err(_) => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    const VISIBLE: u32 = 0x1000_0000; // WS_VISIBLE
    const CLIP_CHILDREN: u32 = 0x0200_0000; // WS_CLIPCHILDREN

    #[test]
    fn wallpaper_styles_drop_the_frame_and_keep_unrelated_bits() {
        let original = Styles {
            style: WS_POPUP.0 | WS_CAPTION.0 | WS_THICKFRAME.0 | WS_SYSMENU.0 | CLIP_CHILDREN,
            ex_style: WS_EX_APPWINDOW.0 | 0x0010_0000,
        };
        let w = original.for_wallpaper(Layout::ProgmanChild);
        assert_eq!(w.style & WS_POPUP.0, 0);
        assert_eq!(w.style & WS_CAPTION.0, 0);
        assert_eq!(w.style & WS_THICKFRAME.0, 0);
        assert_ne!(w.style & WS_CHILD.0, 0);
        assert_ne!(w.style & CLIP_CHILDREN, 0);
        assert_eq!(w.ex_style & WS_EX_APPWINDOW.0, 0);
        assert_ne!(w.ex_style & WS_EX_TOOLWINDOW.0, 0);
        assert_ne!(w.ex_style & 0x0010_0000, 0);
        assert_eq!(
            w.for_wallpaper(Layout::ProgmanChild),
            w,
            "applying twice changes nothing"
        );
        assert_eq!(w.ex_style & WS_EX_LAYERED.0, 0);
        let layer = original.for_wallpaper(Layout::ProgmanLayer);
        assert_ne!(layer.ex_style & WS_EX_LAYERED.0, 0, "a layer of its own");
        assert_eq!(layer.style, w.style);
    }

    #[test]
    fn the_visible_bit_is_not_touched_by_the_style_maths() {
        let hidden = Styles {
            style: WS_POPUP.0 | WS_CAPTION.0,
            ex_style: 0,
        };
        assert_eq!(
            hidden.for_wallpaper(Layout::ProgmanChild).style & VISIBLE,
            0
        );
        let shown = Styles {
            style: hidden.style | VISIBLE,
            ex_style: 0,
        };
        assert_ne!(shown.for_wallpaper(Layout::ProgmanChild).style & VISIBLE, 0);
    }

    #[test]
    fn monitors_are_ordered_primary_first_then_left_to_right() {
        let mut raw = vec![
            (false, [1920, 0, 3840, 1080], String::new()),
            (false, [-1920, 0, 0, 1080], String::new()),
            (true, [0, 0, 1920, 1080], String::new()),
        ];
        order_monitors(&mut raw);
        assert_eq!(raw[0].1[0], 0);
        assert_eq!(raw[1].1[0], -1920);
        assert_eq!(raw[2].1[0], 1920);
    }

    fn mon(index: u32, device: &str, rect: [i32; 4]) -> MonitorInfo {
        MonitorInfo {
            index,
            primary: index == 1,
            rect,
            device: device.into(),
        }
    }

    const LEFT: [i32; 4] = [0, 0, 1920, 1080];
    const RIGHT: [i32; 4] = [1920, 0, 3840, 1080];

    fn place(device: &str, rect: [i32; 4]) -> Place {
        Place {
            device: device.into(),
            rect,
        }
    }

    #[test]
    fn a_monitor_that_is_still_there_is_kept() {
        let now = [mon(1, "D1", LEFT), mon(2, "D2", RIGHT)];
        assert_eq!(monitor_fate(2, &place("D2", RIGHT), &now), Fate::Keep);
    }

    #[test]
    fn a_monitor_that_is_gone_is_lost_even_when_another_took_its_index() {
        // D1 was unplugged: D2 is now monitor 1. The wallpaper that ran on D1 (index 1) is lost,
        // not silently moved onto D2, which the count alone would never show.
        let now = [mon(1, "D2", RIGHT)];
        assert_eq!(monitor_fate(1, &place("D1", LEFT), &now), Fate::Lost);
        // ... and the one that ran on D2 (index 2) is renumbered.
        assert_eq!(
            monitor_fate(2, &place("D2", RIGHT), &now),
            Fate::Moved {
                index: 1,
                rect: RIGHT
            }
        );
    }

    #[test]
    fn a_monitor_that_moved_or_changed_size_is_replaced() {
        let new_rect = [0, 0, 2560, 1440];
        let now = [mon(1, "D1", new_rect)];
        assert_eq!(
            monitor_fate(1, &place("D1", LEFT), &now),
            Fate::Moved {
                index: 1,
                rect: new_rect
            }
        );
    }

    #[test]
    fn without_a_device_name_the_rectangle_decides() {
        let now = [mon(1, "", LEFT), mon(2, "", RIGHT)];
        assert_eq!(monitor_fate(2, &place("", RIGHT), &now), Fate::Keep);
        assert_eq!(
            monitor_fate(3, &place("", [9, 9, 10, 10]), &now),
            Fate::Lost
        );
    }

    #[test]
    fn the_monitor_chosen_at_attach_is_kept_for_a_reattach() {
        let fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_core(&fake, &mut inner, win(), true, None, Some(2)).is_ok());
        assert_eq!(inner.monitor, Some(2));
        fake.parent_alive.set(false);
        fake.child.set(false);
        assert_eq!(reattach_with(&fake, &mut inner, win(), false), Ok(true));
        assert_eq!(inner.monitor, Some(2));
    }

    #[test]
    fn target_detection_prefers_the_progman_child() {
        assert_eq!(
            pick_target(1, Some(2), Some(3), false),
            (2, Layout::ProgmanChild)
        );
        assert_eq!(
            pick_target(1, None, Some(3), false),
            (3, Layout::TopLevelSibling)
        );
        assert_eq!(
            pick_target(1, None, None, false),
            (1, Layout::ProgmanDirect)
        );
    }

    #[test]
    fn a_progman_without_a_surface_takes_the_wallpaper_as_a_layer_of_its_own() {
        assert_eq!(
            pick_target(1, Some(2), Some(3), true),
            (1, Layout::ProgmanLayer)
        );
        // Without the background layer of Windows there is nothing to sit in front of.
        assert_eq!(
            pick_target(1, None, Some(3), true),
            (3, Layout::TopLevelSibling)
        );
    }

    #[test]
    fn a_wallpaper_belongs_behind_the_icons_and_in_front_of_the_background() {
        use Sibling::{Background, Icons, Other, This};
        assert!(!out_of_order(&[Icons, This, Background]));
        assert!(!out_of_order(&[Icons, Other, This, Background]));
        // A second wallpaper (another monitor) between the two is fine.
        assert!(!out_of_order(&[Icons, This, Other, Background, Background]));
        assert!(
            out_of_order(&[Icons, Background, This]),
            "Windows drew over it"
        );
        assert!(out_of_order(&[Background, Icons, This]));
        assert!(out_of_order(&[This, Icons, Background]), "over the icons");
        assert!(!out_of_order(&[Icons, Background]), "not among them at all");
        assert!(!out_of_order(&[This]));
    }

    const M1: [i32; 4] = [0, 0, 1920, 1080];
    /// A portrait monitor to the right of the first one.
    const M2: [i32; 4] = [1920, -420, 3000, 1500];

    /// A frameless window on `rect` that counts as an ordinary application window.
    fn top(rect: [i32; 4], f: impl FnOnce(&mut TopWindow)) -> TopWindow {
        let mut w = TopWindow {
            rect,
            visible: true,
            minimized: false,
            cloaked: false,
            is_shell: false,
            desktop: false,
            is_own: false,
            maximized: false,
            tool: false,
            click_through: false,
            no_activate: false,
            see_through: false,
        };
        f(&mut w);
        w
    }

    #[test]
    fn a_window_behind_the_raised_desktop_does_not_cover_it() {
        const M: [i32; 4] = [0, 0, 1920, 1080];
        let full = top(M, |_| {});
        let desktop = top([0, -420, 3000, 1500], |w| {
            w.is_shell = true;
            w.desktop = true;
        });
        // The usual order: windows in front, the desktop at the back.
        assert_eq!(
            covering_rule(M, &[full, desktop]),
            Some(CoverRule::FullScreen)
        );
        // "Show desktop": the desktop is raised above the windows, which stay where they were.
        assert_eq!(covering_rule(M, &[desktop, full]), None);
        // A hidden desktop helper window in front changes nothing.
        let hidden = top([0, -420, 3000, 1500], |w| {
            w.desktop = true;
            w.visible = false;
        });
        assert_eq!(
            covering_rule(M, &[hidden, full, desktop]),
            Some(CoverRule::FullScreen)
        );
    }

    #[test]
    fn a_maximised_window_covers_its_monitor_and_only_that_one() {
        // Maximised windows reach a little past the monitor and leave the taskbar free.
        let on_first = top([-8, -8, 1928, 1032], |w| w.maximized = true);
        assert_eq!(covering_rule(M1, &[on_first]), Some(CoverRule::Maximized));
        assert_eq!(
            covering_rule(M2, &[on_first]),
            None,
            "the other monitor is free"
        );
    }

    #[test]
    fn a_borderless_full_screen_window_covers_its_monitor() {
        let game = top(M2, |_| {});
        assert_eq!(covering_rule(M2, &[game]), Some(CoverRule::FullScreen));
        assert_eq!(covering_rule(M1, &[game]), None);
        // Not quite the whole monitor and not maximised: just a big window.
        let big = top([0, 0, 1800, 1000], |_| {});
        assert_eq!(covering_rule(M1, &[big]), None);
    }

    #[test]
    fn two_monitors_one_covered() {
        let all = [
            top([100, 100, 900, 700], |_| {}), // a small window on the first
            top(M2, |_| {}),                   // full-screen on the second
        ];
        assert_eq!(covering_rule(M1, &all), None);
        assert_eq!(covering_rule(M2, &all), Some(CoverRule::FullScreen));
    }

    #[test]
    fn windows_that_cannot_hide_the_desktop_are_ignored() {
        let cases: [(&str, TopWindow); 9] = [
            (
                "minimised",
                top(M1, |w| {
                    w.maximized = true;
                    w.minimized = true;
                }),
            ),
            ("hidden", top(M1, |w| w.visible = false)),
            ("cloaked", top(M1, |w| w.cloaked = true)),
            ("shell", top(M1, |w| w.is_shell = true)),
            ("own", top(M1, |w| w.is_own = true)),
            ("tool window", top(M1, |w| w.tool = true)),
            ("click-through overlay", top(M1, |w| w.click_through = true)),
            ("no-activate overlay", top(M1, |w| w.no_activate = true)),
            ("see-through layered", top(M1, |w| w.see_through = true)),
        ];
        for (what, w) in cases {
            assert_eq!(covering_rule(M1, &[w]), None, "{what}");
        }
        // ... but an ordinary one behind a pile of overlays still counts.
        let mut pile: Vec<TopWindow> = cases.iter().map(|(_, w)| *w).collect();
        pile.push(top(M1, |_| {}));
        assert_eq!(covering_rule(M1, &pile), Some(CoverRule::FullScreen));
    }

    #[test]
    fn a_press_passes_through_windows_that_are_not_really_there() {
        assert_eq!(under_kind(true, false, false, false), Under::Desktop);
        assert_eq!(under_kind(false, false, false, false), Under::Window);
        assert_eq!(under_kind(false, true, false, false), Under::Nothing);
        assert_eq!(under_kind(false, false, true, false), Under::Nothing);
        assert_eq!(under_kind(false, false, false, true), Under::Nothing);
    }

    #[test]
    fn an_empty_monitor_rectangle_is_never_covered() {
        assert_eq!(covering_rule([0, 0, 0, 0], &[top(M1, |_| {})]), None);
        assert_eq!(covering_rule(M1, &[]), None);
    }

    fn quiet() -> DesktopFacts {
        DesktopFacts {
            covering: None,
            session_locked: false,
            display_off: false,
        }
    }

    #[test]
    fn the_desktop_is_visible_when_nothing_hides_it() {
        assert_eq!(desktop_hidden(&quiet()), None);
    }

    #[test]
    fn a_covering_window_a_locked_session_or_a_dark_display_hide_the_desktop() {
        let covered = DesktopFacts {
            covering: Some(CoverRule::Maximized),
            ..quiet()
        };
        assert_eq!(
            desktop_hidden(&covered),
            Some(HiddenBy::Covered(CoverRule::Maximized))
        );
        let locked = DesktopFacts {
            session_locked: true,
            ..quiet()
        };
        assert_eq!(desktop_hidden(&locked), Some(HiddenBy::SessionLocked));
        let dark = DesktopFacts {
            display_off: true,
            ..quiet()
        };
        assert_eq!(desktop_hidden(&dark), Some(HiddenBy::DisplayOff));
    }

    #[test]
    fn a_correction_lands_the_window_on_the_target() {
        // Sent 1920x1080 at (0, 0); it came out 8 px short at the right and the bottom, 4 px down.
        let sent = [0, 0, 1920, 1080];
        let actual = [0, 4, 1912, 1072];
        let target = [0, 0, 1920, 1080];
        assert_eq!(corrected(sent, actual, target), [0, -4, 1928, 1092]);
        // Window units are 1.25 times the screen pixels (another DPI context between the parent
        // and the window): the correction is scaled the same way.
        let sent = [0, 0, 2400, 1350];
        let actual = [0, 0, 1920, 1080];
        assert_eq!(
            corrected(sent, [8, 0, 1928, 1080], [0, 0, 1920, 1080]),
            [-10, 0, 2400, 1350]
        );
        assert_eq!(corrected(sent, actual, actual), sent);
        // Nothing to go on: unchanged.
        assert_eq!(corrected(sent, [0, 0, 0, 0], target), sent);
    }

    #[test]
    fn wallpaper_styles_drop_every_edge() {
        let w = Styles {
            style: WS_POPUP.0,
            ex_style: WS_EX_CLIENTEDGE.0 | WS_EX_WINDOWEDGE.0 | WS_EX_DLGMODALFRAME.0,
        }
        .for_wallpaper(Layout::ProgmanChild);
        assert_eq!(
            w.ex_style & (WS_EX_CLIENTEDGE.0 | WS_EX_WINDOWEDGE.0 | WS_EX_DLGMODALFRAME.0),
            0
        );
    }

    #[test]
    fn only_the_desktop_and_the_taskbar_count_as_shell_windows() {
        for class in [
            "Progman",
            "WorkerW",
            "Shell_TrayWnd",
            "Shell_SecondaryTrayWnd",
        ] {
            assert!(is_shell_class(class), "{class}");
        }
        for class in ["", "Chrome_WidgetWin_1", "Notepad", "progman"] {
            assert!(!is_shell_class(class), "{class}");
        }
    }

    #[test]
    fn focus_is_one_only_while_an_application_is_in_front() {
        assert!(focus_value(None).abs() < f32::EPSILON);
        assert!(focus_value(Some("Progman")).abs() < f32::EPSILON);
        assert!(focus_value(Some("Shell_TrayWnd")).abs() < f32::EPSILON);
        assert!((focus_value(Some("Notepad")) - 1.0).abs() < f32::EPSILON);
    }

    #[test]
    fn a_failing_ex_style_puts_the_style_back() {
        let mut calls = Vec::new();
        let result = set_both((1, 2), (10, 20), |ex, v| {
            calls.push((ex, v));
            if ex {
                Err("no".into())
            } else {
                Ok(())
            }
        });
        assert_eq!(result, Err("no".to_owned()));
        assert_eq!(calls, vec![(false, 10), (true, 20), (false, 1)]);

        let mut calls = Vec::new();
        let result = set_both((1, 2), (10, 20), |ex, v| {
            calls.push((ex, v));
            Err("first".into())
        });
        assert_eq!(result, Err("first".to_owned()));
        assert_eq!(calls, vec![(false, 10)], "nothing changed, nothing to undo");

        let mut calls = Vec::new();
        assert!(set_both((1, 2), (10, 20), |ex, v| {
            calls.push((ex, v));
            Ok(())
        })
        .is_ok());
        assert_eq!(calls, vec![(false, 10), (true, 20)]);
    }

    fn some_handle(n: usize) -> HWND {
        HWND(n as *mut std::ffi::c_void)
    }

    const WINDOW: usize = 100;
    const PARENT: usize = 200;

    /// Records calls; selected operations can be made to fail.
    #[derive(Default)]
    struct Fake {
        log: RefCell<Vec<String>>,
        fail_reparent_to_desktop: bool,
        fail_reparent_to_parent: bool,
        fail_place_wallpaper: bool,
        fail_target: bool,
        window_alive: Cell<bool>,
        parent_alive: Cell<bool>,
        /// The window is a child of PARENT.
        child: Cell<bool>,
    }

    impl Fake {
        fn alive() -> Self {
            let f = Self::default();
            f.window_alive.set(true);
            f.parent_alive.set(true);
            f
        }
        fn note(&self, s: &str) {
            self.log.borrow_mut().push(s.to_owned());
        }
        fn calls(&self) -> Vec<String> {
            self.log.borrow().clone()
        }
    }

    impl Shell for Fake {
        fn is_window(&self, h: HWND) -> bool {
            if h == some_handle(PARENT) {
                self.parent_alive.get()
            } else {
                self.window_alive.get()
            }
        }
        fn parent_of(&self, _: HWND) -> Option<HWND> {
            self.child.get().then(|| some_handle(PARENT))
        }
        fn target(&self) -> CmdResult<(HWND, Layout)> {
            if self.fail_target {
                return Err("no desktop".into());
            }
            Ok((some_handle(PARENT), Layout::ProgmanChild))
        }
        fn monitor(&self, _: Option<u32>) -> CmdResult<RECT> {
            Ok(RECT::default())
        }
        fn snapshot(&self, _: HWND) -> CmdResult<Saved> {
            Ok(sample_saved())
        }
        fn set_styles(&self, _: HWND, s: Styles) -> CmdResult<()> {
            self.note(&format!("styles:{:#x}", s.style));
            Ok(())
        }
        fn reparent(&self, _: HWND, parent: Option<HWND>) -> CmdResult<()> {
            match parent {
                None if self.fail_reparent_to_desktop => Err("no".into()),
                Some(_) if self.fail_reparent_to_parent => Err("no".into()),
                None => {
                    self.child.set(false);
                    self.note("parent:none");
                    Ok(())
                }
                Some(_) => {
                    self.child.set(true);
                    self.note("parent:some");
                    Ok(())
                }
            }
        }
        fn place_wallpaper(&self, _: HWND, _: HWND, _: RECT, show: bool) -> CmdResult<()> {
            if self.fail_place_wallpaper {
                return Err("no".into());
            }
            self.note(&format!("wallpaper:show={show}"));
            Ok(())
        }
        fn place_window(&self, _: HWND, _: RECT, show: bool) -> CmdResult<()> {
            self.note(&format!("window:show={show}"));
            Ok(())
        }
    }

    fn sample_saved() -> Saved {
        Saved {
            styles: Styles {
                style: WS_POPUP.0 | WS_CAPTION.0,
                ex_style: 0,
            },
            rect: RECT {
                left: 10,
                top: 20,
                right: 1290,
                bottom: 740,
            },
        }
    }

    fn win() -> HWND {
        some_handle(WINDOW)
    }

    fn attach_fake(fake: &Fake, inner: &mut Inner) -> CmdResult<()> {
        attach_core(fake, inner, win(), true, None, None).map(|_| ())
    }

    fn original_styles_call() -> String {
        format!("styles:{:#x}", sample_saved().styles.style)
    }

    #[test]
    fn attach_then_detach_restores_and_clears_the_state() {
        let fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_ok());
        assert!(inner.current.is_some() && inner.wanted.is_some());
        assert!(attach_fake(&fake, &mut inner).is_err(), "no double attach");
        assert!(detach_with(&fake, &mut inner, win(), true).is_ok());
        assert!(inner.current.is_none() && inner.wanted.is_none());
        let calls = fake.calls();
        assert_eq!(calls.last().map(String::as_str), Some("window:show=true"));
        assert!(
            calls.contains(&original_styles_call()),
            "original styles were put back"
        );
        assert!(detach_with(&fake, &mut inner, win(), true).is_err());
    }

    #[test]
    fn a_failed_detach_keeps_the_state_and_touches_nothing() {
        let mut fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_ok());
        fake.fail_reparent_to_desktop = true;
        let before = fake.calls().len();
        assert!(detach_with(&fake, &mut inner, win(), true).is_err());
        assert!(
            inner.current.is_some(),
            "still attached: the state must say so"
        );
        assert_eq!(fake.calls().len(), before, "styles were not restored");
        fake.fail_reparent_to_desktop = false;
        assert!(detach_with(&fake, &mut inner, win(), true).is_ok());
        assert!(inner.current.is_none());
    }

    #[test]
    fn a_failed_attach_leaves_no_state_and_original_styles() {
        let mut fake = Fake::alive();
        fake.fail_reparent_to_parent = true;
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_err());
        assert!(inner.current.is_none() && inner.wanted.is_none());
        assert_eq!(fake.calls().last(), Some(&original_styles_call()));

        let mut fake = Fake::alive();
        fake.fail_place_wallpaper = true;
        assert!(attach_fake(&fake, &mut inner).is_err());
        assert!(inner.current.is_none(), "rolled back to a normal window");
        assert!(fake.calls().contains(&"parent:none".to_owned()));

        // Rollback impossible: the window really is a wallpaper child, so the state says so.
        fake.fail_reparent_to_desktop = true;
        assert!(attach_fake(&fake, &mut inner).is_err());
        assert!(inner.current.is_some());
    }

    #[test]
    fn detaching_a_destroyed_window_clears_the_state() {
        let fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_ok());
        fake.window_alive.set(false);
        assert_eq!(
            detach_with(&fake, &mut inner, win(), true),
            Err(WINDOW_GONE.to_owned())
        );
        assert!(inner.current.is_none() && inner.wanted.is_none());
    }

    #[test]
    fn leaving_the_app_hides_the_window_before_it_is_reparented() {
        let fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_ok());
        assert!(detach_with(&fake, &mut inner, win(), false).is_ok());
        let calls = fake.calls();
        let hide = calls.iter().position(|c| c == "window:show=false");
        let parent = calls.iter().position(|c| c == "parent:none");
        assert!(hide.is_some() && hide < parent);
        assert_eq!(calls.last().map(String::as_str), Some("window:show=false"));
    }

    #[test]
    fn reattach_does_nothing_while_the_parent_is_alive_and_wanted_is_empty_otherwise() {
        let fake = Fake::alive();
        let mut inner = Inner::default();
        assert_eq!(reattach_with(&fake, &mut inner, win(), false), Ok(false));
        assert!(attach_fake(&fake, &mut inner).is_ok());
        let before = fake.calls().len();
        assert_eq!(reattach_with(&fake, &mut inner, win(), false), Ok(false));
        assert_eq!(fake.calls().len(), before, "parent alive: untouched");
    }

    #[test]
    fn reattach_after_the_parent_is_gone_attaches_again_with_the_original_styles() {
        let fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_ok());
        fake.parent_alive.set(false);
        fake.child.set(false);
        assert_eq!(reattach_with(&fake, &mut inner, win(), false), Ok(true));
        assert!(inner.current.is_some() && inner.wanted.is_some());
        assert!(fake.calls().iter().filter(|c| *c == "parent:some").count() == 2);
        // Forced: re-attaches even though the parent exists.
        fake.parent_alive.set(true);
        assert_eq!(reattach_with(&fake, &mut inner, win(), true), Ok(true));
    }

    #[test]
    fn reattach_reports_a_vanished_window_and_keeps_the_intent() {
        let fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_ok());
        fake.window_alive.set(false);
        assert_eq!(
            reattach_with(&fake, &mut inner, win(), false),
            Err(WINDOW_GONE.to_owned())
        );
        assert!(inner.wanted.is_some(), "recover() recreates the window");
    }

    #[test]
    fn a_failed_reattach_keeps_the_wish_and_the_state_tells_the_truth() {
        let mut fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_ok());
        fake.parent_alive.set(false);
        fake.child.set(false);
        fake.fail_target = true; // Explorer is not ready yet
        assert!(reattach_with(&fake, &mut inner, win(), false).is_err());
        assert!(inner.wanted.is_some(), "the next notification retries");
        assert!(
            inner.current.is_none(),
            "the window is an ordinary one: the state must not say it is attached"
        );
        // The retry works from the wish alone.
        fake.fail_target = false;
        assert_eq!(reattach_with(&fake, &mut inner, win(), false), Ok(true));
        assert!(inner.current.is_some());
        // Giving up (tray: exit wallpaper mode) while waiting ends the wish.
        let mut inner = Inner {
            current: None,
            wanted: Some(sample_saved()),
            monitor: None,
        };
        assert!(detach_with(&fake, &mut inner, win(), true).is_err());
        assert!(inner.wanted.is_none());
    }

    #[test]
    fn a_reattach_that_cannot_move_the_window_leaves_it_marked_as_a_child() {
        let mut fake = Fake::alive();
        let mut inner = Inner::default();
        assert!(attach_fake(&fake, &mut inner).is_ok());
        // Forced re-attach fails; the window never stopped being a child of the old parent.
        fake.fail_target = true;
        assert!(reattach_with(&fake, &mut inner, win(), true).is_err());
        assert!(inner.current.is_some());
        assert!(inner.wanted.is_some());
    }
}
