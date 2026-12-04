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
    GetMonitorInfoW, MapWindowPoints, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
};
use windows::Win32::UI::Shell::{
    SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
};
#[cfg(feature = "spike")]
use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, FindWindowW, GetAncestor, GetClassNameW, GetDesktopWindow,
    GetForegroundWindow, GetParent, GetShellWindow, GetWindowLongPtrW, GetWindowRect, IsIconic,
    IsWindow, IsWindowVisible, SendMessageTimeoutW, SetForegroundWindow, SetParent,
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

#[derive(Default)]
pub struct WallpaperState(Mutex<Option<Attached>>);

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
    /// A full-screen game, presentation or busy state is covering the desktop.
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

fn primary_monitor_rect() -> CmdResult<RECT> {
    // SAFETY: plain value arguments; MONITOR_DEFAULTTOPRIMARY always yields a monitor.
    let monitor = unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) };
    let mut info = MONITORINFO {
        cbSize: u32::try_from(size_of::<MONITORINFO>()).unwrap_or(0),
        ..Default::default()
    };
    // SAFETY: `info` is a properly initialised MONITORINFO with `cbSize` set.
    if unsafe { GetMonitorInfoW(monitor, &raw mut info) }.as_bool() {
        Ok(info.rcMonitor)
    } else {
        Err("GetMonitorInfoW failed for the primary monitor".into())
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

/// True when a full-screen game, presentation or other busy state hides the desktop.
pub fn query_covered() -> bool {
    // SAFETY: no arguments; returns the shell's notification state.
    let state = unsafe { SHQueryUserNotificationState() };
    matches!(
        state,
        Ok(s) if s == QUNS_BUSY || s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_PRESENTATION_MODE
    )
}

/// True while the window is minimised (iconic).
pub fn is_minimized(hwnd: HWND) -> bool {
    // SAFETY: plain call; an invalid handle yields false.
    unsafe { IsIconic(hwnd) }.as_bool()
}

/// Reads the current wallpaper-related facts about `hwnd`.
pub fn inspect(hwnd: HWND, attached: bool, layout: Option<Layout>) -> CmdResult<WallpaperInfo> {
    let rect = window_rect(hwnd)?;
    let monitor = primary_monitor_rect()?;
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
        desktop_covered: query_covered(),
    })
}

/// The operations the attach/detach state machine needs from the OS.
pub trait Shell {
    fn is_window(&self, hwnd: HWND) -> bool;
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

impl Shell for Win32 {
    fn is_window(&self, hwnd: HWND) -> bool {
        is_window(hwnd)
    }

    fn set_styles(&self, hwnd: HWND, styles: Styles) -> CmdResult<()> {
        set_long(hwnd, GWL_STYLE, styles.style as isize, "style")?;
        set_long(hwnd, GWL_EXSTYLE, styles.ex_style as isize, "ex-style")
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

/// Attach steps on `slot`. On any failure the window is put back as it was and `slot` stays empty;
/// if even that fails the window is really a wallpaper child, so the state is kept (and the error
/// still reported) so that a later detach can finish the job.
fn attach_with(
    shell: &impl Shell,
    slot: &mut Option<Attached>,
    hwnd: HWND,
    target: (HWND, Layout),
    saved: Saved,
    monitor: RECT,
    show: bool,
) -> CmdResult<()> {
    if slot.is_some() {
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
            *slot = Some(attached);
        }
        return Err(e);
    }
    *slot = Some(attached);
    Ok(())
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

fn detach_with(
    shell: &impl Shell,
    slot: &mut Option<Attached>,
    hwnd: HWND,
    show: bool,
) -> CmdResult<()> {
    let Some(att) = *slot else {
        return Err("not attached".into());
    };
    if !shell.is_window(hwnd) {
        *slot = None;
        return Err(WINDOW_GONE.into());
    }
    if !show {
        // Leaving the app: never flash a normal window on the way out.
        let _ = shell.place_window(hwnd, att.saved.rect, false);
    }
    shell.reparent(hwnd, None)?; // failure: state and window are untouched
    *slot = None;
    let styles = shell.set_styles(hwnd, att.saved.styles);
    let placed = shell.place_window(hwnd, att.saved.rect, show);
    styles.and(placed)
}

/// Attaches `hwnd` behind the desktop icons, sized to the primary monitor. Must run on the thread
/// that owns the window (the Tauri main thread). With `show == false` the window stays hidden until
/// [`show`] is called, so nothing flashes before the first frame.
pub fn attach(state: &WallpaperState, hwnd: HWND, show: bool) -> CmdResult<WallpaperInfo> {
    attach_impl(state, hwnd, show, None)
}

fn attach_impl(
    state: &WallpaperState,
    hwnd: HWND,
    show: bool,
    saved: Option<Saved>,
) -> CmdResult<WallpaperInfo> {
    let mut slot = lock(&state.0);
    if slot.is_some() {
        return Err("already attached".into());
    }
    if !is_window(hwnd) {
        return Err(WINDOW_GONE.into());
    }
    // SAFETY: plain call with valid arguments.
    let progman = unsafe { FindWindowW(w!("Progman"), PCWSTR::null()) }
        .map_err(|_| "Progman window not found (is Explorer running?)".to_owned())?;
    let mut result = 0usize;
    // SAFETY: `result` outlives the call; the message is the documented-by-practice WorkerW spawn.
    // The return value only tells whether the message timed out, which `layout_target` re-checks.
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
    let target = layout_target(progman);
    let monitor = primary_monitor_rect()?;
    let saved = match saved {
        Some(s) => s,
        None => Saved {
            styles: Styles {
                // SAFETY: plain call with a valid handle; the cast keeps the 32 style bits.
                style: unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) } as u32,
                // SAFETY: as above.
                ex_style: unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32,
            },
            rect: window_rect(hwnd)?,
        },
    };
    attach_with(&Win32, &mut slot, hwnd, target, saved, monitor, show)?;
    drop(slot);
    if show {
        release_focus(hwnd);
    }
    inspect(hwnd, true, Some(target.1))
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
    let mut slot = lock(&state.0);
    detach_with(&Win32, &mut slot, hwnd, show)
}

pub fn is_attached(state: &WallpaperState) -> bool {
    lock(&state.0).is_some()
}

/// Which desktop layout the window is attached to, while attached.
pub fn current_layout(state: &WallpaperState) -> Option<Layout> {
    lock(&state.0).map(|a| a.layout)
}

/// Forgets the attachment without touching any window (the window is gone).
pub fn clear(state: &WallpaperState) {
    *lock(&state.0) = None;
}

/// After an Explorer restart: if the recorded parent no longer exists (or `force`), attaches again
/// with the original styles. Returns `Ok(false)` when nothing had to be done.
pub fn reattach(state: &WallpaperState, hwnd: HWND, force: bool) -> CmdResult<bool> {
    let Some(att) = *lock(&state.0) else {
        return Ok(false);
    };
    if !is_window(hwnd) {
        return Err(WINDOW_GONE.into());
    }
    let parent = handle(att.parent);
    // SAFETY: plain call; failure (no parent) is treated as "not our parent".
    let current_parent = unsafe { GetParent(hwnd) }.ok();
    if !force && is_window(parent) && current_parent == Some(parent) {
        return Ok(false);
    }
    clear(state);
    match attach_impl(state, hwnd, true, Some(att.saved)) {
        Ok(_) => Ok(true),
        Err(e) => {
            // Keep the intent so that the next shell notification retries.
            *lock(&state.0) = Some(att);
            Err(e)
        }
    }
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
    use std::cell::RefCell;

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
    fn target_detection_prefers_the_progman_child() {
        assert_eq!(pick_target(1, Some(2), Some(3)), (2, Layout::ProgmanChild));
        assert_eq!(pick_target(1, None, Some(3)), (3, Layout::TopLevelSibling));
        assert_eq!(pick_target(1, None, None), (1, Layout::ProgmanDirect));
    }

    /// Records calls; selected operations can be made to fail.
    #[derive(Default)]
    struct Fake {
        log: RefCell<Vec<String>>,
        fail_reparent_to_desktop: bool,
        fail_reparent_to_parent: bool,
        fail_place_wallpaper: bool,
        window_alive: bool,
    }

    impl Fake {
        fn alive() -> Self {
            Self {
                window_alive: true,
                ..Self::default()
            }
        }
        fn note(&self, s: &str) {
            self.log.borrow_mut().push(s.to_owned());
        }
        fn calls(&self) -> Vec<String> {
            self.log.borrow().clone()
        }
    }

    impl Shell for Fake {
        fn is_window(&self, _: HWND) -> bool {
            self.window_alive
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
                    self.note("parent:none");
                    Ok(())
                }
                Some(_) => {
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

    fn attach_fake(fake: &Fake, slot: &mut Option<Attached>) -> CmdResult<()> {
        attach_with(
            fake,
            slot,
            HWND::default(),
            (HWND::default(), Layout::ProgmanChild),
            sample_saved(),
            RECT::default(),
            true,
        )
    }

    fn original_styles_call() -> String {
        format!("styles:{:#x}", sample_saved().styles.style)
    }

    #[test]
    fn attach_then_detach_restores_and_clears_the_state() {
        let fake = Fake::alive();
        let mut slot = None;
        assert!(attach_fake(&fake, &mut slot).is_ok());
        assert!(slot.is_some());
        assert!(attach_fake(&fake, &mut slot).is_err(), "no double attach");
        assert!(detach_with(&fake, &mut slot, HWND::default(), true).is_ok());
        assert!(slot.is_none());
        let calls = fake.calls();
        assert_eq!(calls.last().map(String::as_str), Some("window:show=true"));
        assert!(
            calls.contains(&original_styles_call()),
            "original styles were put back"
        );
        assert!(detach_with(&fake, &mut slot, HWND::default(), true).is_err());
    }

    #[test]
    fn a_failed_detach_keeps_the_state_and_touches_nothing() {
        let mut fake = Fake::alive();
        let mut slot = None;
        assert!(attach_fake(&fake, &mut slot).is_ok());
        fake.fail_reparent_to_desktop = true;
        let before = fake.calls().len();
        assert!(detach_with(&fake, &mut slot, HWND::default(), true).is_err());
        assert!(slot.is_some(), "still attached: the state must say so");
        assert_eq!(fake.calls().len(), before, "styles were not restored");
        fake.fail_reparent_to_desktop = false;
        assert!(detach_with(&fake, &mut slot, HWND::default(), true).is_ok());
        assert!(slot.is_none());
    }

    #[test]
    fn a_failed_attach_leaves_no_state_and_original_styles() {
        let mut fake = Fake::alive();
        fake.fail_reparent_to_parent = true;
        let mut slot = None;
        assert!(attach_fake(&fake, &mut slot).is_err());
        assert!(slot.is_none());
        assert_eq!(fake.calls().last(), Some(&original_styles_call()));

        let mut fake = Fake::alive();
        fake.fail_place_wallpaper = true;
        assert!(attach_fake(&fake, &mut slot).is_err());
        assert!(slot.is_none(), "rolled back to a normal window");
        assert!(fake.calls().contains(&"parent:none".to_owned()));

        // Rollback impossible: the window really is a wallpaper child, so the state says so.
        fake.fail_reparent_to_desktop = true;
        assert!(attach_fake(&fake, &mut slot).is_err());
        assert!(slot.is_some());
    }

    #[test]
    fn detaching_a_destroyed_window_clears_the_state() {
        let mut fake = Fake::alive();
        let mut slot = None;
        assert!(attach_fake(&fake, &mut slot).is_ok());
        fake.window_alive = false;
        assert_eq!(
            detach_with(&fake, &mut slot, HWND::default(), true),
            Err(WINDOW_GONE.to_owned())
        );
        assert!(slot.is_none());
    }

    #[test]
    fn leaving_the_app_hides_the_window_before_it_is_reparented() {
        let fake = Fake::alive();
        let mut slot = None;
        assert!(attach_fake(&fake, &mut slot).is_ok());
        assert!(detach_with(&fake, &mut slot, HWND::default(), false).is_ok());
        let calls = fake.calls();
        let hide = calls.iter().position(|c| c == "window:show=false");
        let parent = calls.iter().position(|c| c == "parent:none");
        assert!(hide.is_some() && hide < parent);
        assert_eq!(calls.last().map(String::as_str), Some("window:show=false"));
    }
}
