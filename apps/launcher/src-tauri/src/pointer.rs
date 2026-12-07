//! Global pointer: cursor position and mouse button state while the app is not focused.
//!
//! Polling only (`GetCursorPos`, `GetAsyncKeyState` on the three mouse buttons): no hooks are
//! installed and no keyboard key is ever queried here (the one place that reads the keyboard, as a
//! bare press count, is `keys.rs`). Nothing is stored; the caller smooths and discards the values.

use serde::Serialize;
use std::sync::Mutex;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetClassNameW, GetClientRect, GetCursorPos, GetSystemMetrics, WindowFromPoint,
    GA_ROOT, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_SWAPBUTTON, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN,
};

use crate::util::CmdResult;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerSample {
    /// Physical pixels in virtual-screen coordinates (negative on monitors left of/above the primary).
    pub x: i32,
    pub y: i32,
    /// Physical left / right buttons (Windows reports the physical state regardless of the
    /// "switch primary and secondary buttons" setting).
    pub left: bool,
    pub right: bool,
    pub middle: bool,
    /// The user's primary button (the one that clicks): the physical right one when swapped.
    pub primary: bool,
    pub secondary: bool,
    pub in_virtual_screen: bool,
    /// The window's client area in the same coordinates (so the page can place the cursor on its
    /// canvas without knowing where the window is); `None` when it cannot be read.
    pub client: Option<ClientArea>,
    /// The cursor is over this window and no other window covers it there. Always true for a
    /// wallpaper and while the cursor is not read.
    pub over: bool,
}

/// Client area of a window: top-left corner in virtual-screen coordinates and size, physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ClientArea {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Where the client area of `hwnd` is on the virtual screen. Works for a top-level window and for
/// the child of the desktop window alike (wallpaper mode). A minimised window reports size 0.
pub fn client_area(hwnd: HWND) -> Option<ClientArea> {
    let mut origin = POINT::default();
    let mut rect = RECT::default();
    // SAFETY: `origin` and `rect` are valid out parameters; an invalid handle makes the calls fail,
    // which is handled below.
    unsafe {
        if !ClientToScreen(hwnd, &raw mut origin).as_bool() {
            return None;
        }
        GetClientRect(hwnd, &raw mut rect).ok()?;
    }
    Some(ClientArea {
        x: origin.x,
        y: origin.y,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
    })
}

/// `[left, top, width, height]` of the rectangle spanning all monitors, in physical pixels.
pub fn virtual_screen() -> [i32; 4] {
    // SAFETY: GetSystemMetrics takes a plain index and has no preconditions.
    unsafe {
        [
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        ]
    }
}

/// True when the button is physically down right now (the high bit of the async state).
fn is_down(vk: i32) -> bool {
    // SAFETY: GetAsyncKeyState takes a plain virtual-key code; only mouse button codes are passed.
    let state = unsafe { GetAsyncKeyState(vk) };
    state < 0
}

/// Maps the physical buttons to (primary, secondary): swapped buttons exchange the roles.
pub fn primary_secondary(left: bool, right: bool, swapped: bool) -> (bool, bool) {
    if swapped {
        (right, left)
    } else {
        (left, right)
    }
}

/// True when the user switched the primary and secondary mouse buttons.
fn buttons_swapped() -> bool {
    // SAFETY: GetSystemMetrics takes a plain index and has no preconditions.
    unsafe { GetSystemMetrics(SM_SWAPBUTTON) != 0 }
}

/// Whether any mouse button was down at the previous sample, and whether the press that is being
/// held began on the desktop. One pair for the process: every wallpaper window sees the same press.
/// Read and written under one lock, so two wallpapers sampling at the same moment agree.
static PRESS: Mutex<(bool, bool)> = Mutex::new((false, true));

/// The desktop layer itself: its two top-level classes. Pure.
fn is_desktop_class(class: &str) -> bool {
    matches!(class, "Progman" | "WorkerW")
}

/// Class of the top-level window `hwnd` belongs to (only compared with the desktop's, then dropped).
fn root_class(hwnd: HWND) -> String {
    // SAFETY: plain calls; a vanished handle gives a null root and an empty class.
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    let mut buf = [0u16; 64];
    // SAFETY: `buf` is a valid, writable slice for the duration of the call.
    let n = unsafe { GetClassNameW(root, &mut buf) };
    usize::try_from(n)
        .ok()
        .and_then(|n| buf.get(..n))
        .map_or_else(String::new, String::from_utf16_lossy)
}

/// True when `window` lives inside the desktop layer, i.e. it is shown as wallpaper.
fn is_wallpaper_window(window: HWND) -> bool {
    // SAFETY: plain call with a handle that may have vanished (then the root is null).
    let root = unsafe { GetAncestor(window, GA_ROOT) };
    root != window && is_desktop_class(&root_class(window))
}

/// True when the window under the cursor belongs to `window` (only handles are compared).
fn is_over(window: HWND, p: POINT) -> bool {
    // SAFETY: plain calls; a point over nothing gives a null handle and a null root.
    unsafe {
        let hit = GetAncestor(WindowFromPoint(p), GA_ROOT);
        !hit.is_invalid() && hit == GetAncestor(window, GA_ROOT)
    }
}

/// Decides whether the held press counts for a wallpaper: latched when the press begins. Pure.
fn press_counts(any_down: bool, was_down: bool, latched: bool, on_desktop_now: bool) -> bool {
    if any_down && !was_down {
        on_desktop_now
    } else {
        latched
    }
}

/// `window` is the window whose client area is reported alongside the cursor.
#[cfg(any(test, feature = "spike"))]
pub fn sample(window: Option<HWND>) -> CmdResult<PointerSample> {
    sample_gated(window, true, true)
}

/// The same, reading only what the user lets themes see: with `cursor` off the position is not
/// read (the sample says "nowhere"), with `clicks` off the mouse buttons are not read. The window's
/// own geometry is not input and is always given.
pub fn sample_gated(window: Option<HWND>, cursor: bool, clicks: bool) -> CmdResult<PointerSample> {
    let mut p = POINT::default();
    let [vx, vy, vw, vh] = virtual_screen();
    if cursor {
        // SAFETY: `p` is a valid out parameter. Fails e.g. on the secure desktop (lock screen).
        unsafe { GetCursorPos(&raw mut p) }.map_err(|e| format!("GetCursorPos: {e}"))?;
    }
    let (left, right, middle) = if clicks {
        (
            is_down(i32::from(VK_LBUTTON.0)),
            is_down(i32::from(VK_RBUTTON.0)),
            is_down(i32::from(VK_MBUTTON.0)),
        )
    } else {
        (false, false, false)
    };
    // A wallpaper reacts only to presses made on the desktop itself: a click inside an application
    // that happens to be above it is not a click on the wallpaper. Needs the cursor position, so
    // with the cursor switched off every press counts as before.
    let wallpaper = window.is_some_and(is_wallpaper_window);
    let over = !cursor || wallpaper || window.is_none_or(|w| is_over(w, p));
    let (left, right, middle) = if clicks && cursor && wallpaper {
        let any = left || right || middle;
        let mut press = PRESS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let (was_down, latched) = *press;
        // The desktop is looked up only at the moment a press begins.
        let begins = any && !was_down;
        let on_desktop = begins && crate::wallpaper::desktop_at(p.x, p.y);
        let counts = press_counts(any, was_down, latched, on_desktop);
        *press = (any, counts);
        drop(press);
        if counts {
            (left, right, middle)
        } else {
            (false, false, false)
        }
    } else {
        (left, right, middle)
    };
    let (primary, secondary) = if clicks {
        primary_secondary(left, right, buttons_swapped())
    } else {
        (false, false)
    };
    Ok(PointerSample {
        x: p.x,
        y: p.y,
        left,
        right,
        middle,
        primary,
        secondary,
        in_virtual_screen: cursor && p.x >= vx && p.x < vx + vw && p.y >= vy && p.y < vy + vh,
        client: window.and_then(client_area),
        over,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_without_a_window_has_no_client_area() {
        // GetCursorPos can fail on a locked desktop, so only the shape is checked here.
        if let Ok(s) = sample(None) {
            assert!(s.client.is_none());
        }
    }

    #[test]
    fn a_switched_off_cursor_and_buttons_are_not_read() {
        if let Ok(s) = sample_gated(None, false, false) {
            assert!((s.x, s.y) == (0, 0) && !s.in_virtual_screen);
            assert!(!s.left && !s.right && !s.middle && !s.primary && !s.secondary);
        }
    }

    #[test]
    fn swapped_buttons_exchange_primary_and_secondary() {
        assert_eq!(primary_secondary(true, false, false), (true, false));
        assert_eq!(primary_secondary(true, false, true), (false, true));
        assert_eq!(primary_secondary(false, true, true), (true, false));
        assert_eq!(primary_secondary(true, true, true), (true, true));
        assert_eq!(primary_secondary(false, false, true), (false, false));
    }

    #[test]
    fn a_press_counts_for_a_wallpaper_only_when_it_began_on_the_desktop() {
        // begins on the desktop, held while the cursor leaves it: still counts
        assert!(press_counts(true, false, false, true));
        assert!(press_counts(true, true, true, false));
        // begins inside an application, dragged onto the desktop: never counts
        assert!(!press_counts(true, false, true, false));
        assert!(!press_counts(true, true, false, true));
        assert!(is_desktop_class("WorkerW") && is_desktop_class("Progman"));
        assert!(!is_desktop_class("Shell_TrayWnd") && !is_desktop_class("Chrome_WidgetWin_1"));
    }

    #[test]
    fn an_invalid_window_has_no_client_area() {
        assert!(client_area(HWND(std::ptr::null_mut())).is_none());
    }
}
