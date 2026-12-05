//! Wallpaper mode: puts the app window between the desktop wallpaper and the desktop icons.
//!
//! The window hierarchy of the desktop differs between Windows builds, so the target parent is
//! detected at run time (see [`Layout`]) instead of being hard-coded:
//! * `TopLevelSibling` (Windows 7 up to 11 23H2): after the `0x052C` message to `Progman` a
//!   top-level `WorkerW` appears behind the window that hosts `SHELLDLL_DefView` (the icons).
//! * `ProgmanChild` (recent Windows 11 builds, seen on 26300): `Progman` holds `SHELLDLL_DefView`
//!   (icons, on top) and a `WorkerW` below it that paints the wallpaper. The app window becomes a
//!   child of that `WorkerW` and goes to the bottom of its z-order, so it covers the wallpaper and
//!   stays under the icons. Parenting to `Progman` instead (just above or below the `WorkerW`)
//!   puts the window behind the wallpaper layer, where it cannot be seen.
//! * `ProgmanDirect`: neither exists; the window becomes a child of `Progman` itself, at the bottom.
//!
//! All state changes go through the [`Shell`] trait so that the attach/detach state machine can be
//! unit-tested with a fake; [`Win32`] is the real implementation.

use serde::Serialize;
use std::sync::Mutex;
use windows::core::{w, BOOL, PCWSTR};
use windows::Win32::Foundation::{
    GetLastError, SetLastError, HWND, LPARAM, POINT, RECT, WIN32_ERROR, WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, MapWindowPoints, MonitorFromPoint, MonitorFromWindow,
    HDC, HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONULL, MONITOR_DEFAULTTOPRIMARY,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, OpenInputDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_SWITCHDESKTOP,
};
use windows::Win32::UI::Shell::{
    SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
};
#[cfg(feature = "spike")]
use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, FindWindowW, GetAncestor, GetClassNameW, GetDesktopWindow,
    GetForegroundWindow, GetParent, GetShellWindow, GetWindowLongPtrW, GetWindowRect, IsIconic,
    IsWindow, IsWindowVisible, IsZoomed, SendMessageTimeoutW, SetForegroundWindow, SetParent,
    SetWindowLongPtrW, SetWindowPos, GA_PARENT, GWL_EXSTYLE, GWL_STYLE, HWND_BOTTOM, SMTO_NORMAL,
    SWP_FRAMECHANGED, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    SWP_SHOWWINDOW, WINDOW_LONG_PTR_INDEX, WS_CAPTION, WS_CHILD, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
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
    ProgmanChild,
    ProgmanDirect,
}

/// Picks the parent from what was found. Pure, so the detection rules have a test.
fn pick_target<H: Copy>(progman: H, progman_child: Option<H>, sibling: Option<H>) -> (H, Layout) {
    if let Some(workerw) = progman_child {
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
    /// The styles of a desktop-layer child: no frame, not a popup, no taskbar button. The visible
    /// bit is left as it is; showing is the job of `SetWindowPos`. Pure; restoring is simply
    /// putting the original `Styles` back.
    pub fn for_wallpaper(self) -> Self {
        let drop = WS_POPUP.0
            | WS_CAPTION.0
            | WS_THICKFRAME.0
            | WS_SYSMENU.0
            | WS_MINIMIZEBOX.0
            | WS_MAXIMIZEBOX.0;
        Self {
            style: (self.style & !drop) | WS_CHILD.0,
            ex_style: (self.ex_style & !WS_EX_APPWINDOW.0) | WS_EX_TOOLWINDOW.0,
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
        return pick_target(progman, child, None);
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
    pick_target(progman, None, sibling)
}

/// What the foreground window looks like, reduced to the facts the pause rule needs. Nothing about
/// which application it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Foreground {
    /// The desktop, the shell or the taskbar itself: clicking the desktop makes one of them the
    /// foreground window, and none of them hides it.
    pub is_shell: bool,
    pub is_own: bool,
    pub visible: bool,
    pub maximized: bool,
    /// Sits on the monitor the wallpaper is shown on.
    pub on_wallpaper_monitor: bool,
}

/// Everything that can hide the desktop, as read from the system.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DesktopFacts {
    /// Full-screen game, presentation mode or another "busy" shell state.
    pub shell_busy: bool,
    pub foreground: Option<Foreground>,
    pub session_locked: bool,
    pub display_off: bool,
}

/// A maximised, visible foreground window of some other application on the wallpaper's monitor.
fn foreground_covers_desktop(fg: Option<Foreground>) -> bool {
    fg.is_some_and(|f| {
        !f.is_shell && !f.is_own && f.visible && f.maximized && f.on_wallpaper_monitor
    })
}

/// Whether the wallpaper should stop rendering. Pure: the decision is tested without a desktop.
pub fn desktop_hidden(facts: &DesktopFacts) -> bool {
    facts.shell_busy
        || facts.session_locked
        || facts.display_off
        || foreground_covers_desktop(facts.foreground)
}

/// Classes of the desktop and the taskbar. Only these are compared against; the class of any other
/// window is read to rule these out and dropped.
fn is_shell_class(class: &str) -> bool {
    matches!(
        class,
        "Progman" | "WorkerW" | "SHELLDLL_DefView" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    )
}

fn shell_is_busy() -> bool {
    // SAFETY: no arguments; returns the shell's notification state.
    let state = unsafe { SHQueryUserNotificationState() };
    matches!(
        state,
        Ok(s) if s == QUNS_BUSY || s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_PRESENTATION_MODE
    )
}

/// The foreground window's state (never its title or its process).
fn foreground_facts(own: HWND) -> Option<Foreground> {
    // SAFETY: plain call; a null result means "no foreground window".
    let fg = unsafe { GetForegroundWindow() };
    if fg.is_invalid() {
        return None;
    }
    // SAFETY: plain calls with a handle that may have vanished meanwhile (they then report false /
    // a null monitor).
    let (visible, maximized, monitor) = unsafe {
        (
            IsWindowVisible(fg).as_bool(),
            IsZoomed(fg).as_bool(),
            MonitorFromWindow(fg, MONITOR_DEFAULTTONULL),
        )
    };
    Some(Foreground {
        is_shell: is_shell_class(&class_of(fg)),
        is_own: fg == own,
        visible,
        maximized,
        // SAFETY: plain call; the own window may be a desktop child, which has a monitor too.
        on_wallpaper_monitor: !monitor.is_invalid()
            && monitor == unsafe { MonitorFromWindow(own, MONITOR_DEFAULTTOPRIMARY) },
    })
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

/// True when nobody can see the desktop wallpaper of `own` right now.
pub fn query_covered(own: HWND) -> bool {
    desktop_hidden(&DesktopFacts {
        shell_busy: shell_is_busy(),
        foreground: foreground_facts(own),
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
        desktop_covered: query_covered(hwnd),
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
        )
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
        // SAFETY: valid window handles; the flags only move, resize and show.
        unsafe {
            SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                o.x,
                o.y,
                monitor.right - monitor.left,
                monitor.bottom - monitor.top,
                flags,
            )
        }
        .map_err(|e| format!("SetWindowPos failed: {e}"))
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
    shell.set_styles(hwnd, saved.styles.for_wallpaper())?;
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
        let w = original.for_wallpaper();
        assert_eq!(w.style & WS_POPUP.0, 0);
        assert_eq!(w.style & WS_CAPTION.0, 0);
        assert_eq!(w.style & WS_THICKFRAME.0, 0);
        assert_ne!(w.style & WS_CHILD.0, 0);
        assert_ne!(w.style & CLIP_CHILDREN, 0);
        assert_eq!(w.ex_style & WS_EX_APPWINDOW.0, 0);
        assert_ne!(w.ex_style & WS_EX_TOOLWINDOW.0, 0);
        assert_ne!(w.ex_style & 0x0010_0000, 0);
        assert_eq!(w.for_wallpaper(), w, "applying twice changes nothing");
    }

    #[test]
    fn the_visible_bit_is_not_touched_by_the_style_maths() {
        let hidden = Styles {
            style: WS_POPUP.0 | WS_CAPTION.0,
            ex_style: 0,
        };
        assert_eq!(hidden.for_wallpaper().style & VISIBLE, 0);
        let shown = Styles {
            style: hidden.style | VISIBLE,
            ex_style: 0,
        };
        assert_ne!(shown.for_wallpaper().style & VISIBLE, 0);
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
        assert_eq!(pick_target(1, Some(2), Some(3)), (2, Layout::ProgmanChild));
        assert_eq!(pick_target(1, None, Some(3)), (3, Layout::TopLevelSibling));
        assert_eq!(pick_target(1, None, None), (1, Layout::ProgmanDirect));
    }

    fn fg(f: impl FnOnce(&mut Foreground)) -> Foreground {
        let mut v = Foreground {
            is_shell: false,
            is_own: false,
            visible: true,
            maximized: true,
            on_wallpaper_monitor: true,
        };
        f(&mut v);
        v
    }

    fn quiet() -> DesktopFacts {
        DesktopFacts {
            shell_busy: false,
            foreground: Some(fg(|f| f.maximized = false)),
            session_locked: false,
            display_off: false,
        }
    }

    #[test]
    fn the_desktop_is_visible_when_nothing_hides_it() {
        assert!(!desktop_hidden(&quiet()));
        let none = DesktopFacts {
            foreground: None,
            ..quiet()
        };
        assert!(!desktop_hidden(&none), "no foreground window: visible");
    }

    #[test]
    fn a_maximised_foreground_window_on_the_wallpaper_monitor_hides_the_desktop() {
        let covered = DesktopFacts {
            foreground: Some(fg(|_| {})),
            ..quiet()
        };
        assert!(desktop_hidden(&covered));
        // ... and stops hiding it as soon as that is no longer true.
        for not_covering in [
            fg(|f| f.maximized = false),
            fg(|f| f.on_wallpaper_monitor = false),
            fg(|f| f.visible = false),
            fg(|f| f.is_shell = true),
            fg(|f| f.is_own = true),
        ] {
            let facts = DesktopFacts {
                foreground: Some(not_covering),
                ..quiet()
            };
            assert!(!desktop_hidden(&facts), "{not_covering:?}");
        }
    }

    #[test]
    fn a_locked_session_a_dark_display_or_a_busy_shell_hide_the_desktop() {
        for facts in [
            DesktopFacts {
                session_locked: true,
                ..quiet()
            },
            DesktopFacts {
                display_off: true,
                ..quiet()
            },
            DesktopFacts {
                shell_busy: true,
                ..quiet()
            },
        ] {
            assert!(desktop_hidden(&facts), "{facts:?}");
        }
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
