//! Global pointer: cursor position and mouse button state while the app is not focused.
//!
//! Polling only (`GetCursorPos`, `GetAsyncKeyState` on the three mouse buttons): no hooks are
//! installed and no keyboard key is ever queried. Nothing is stored; the caller smooths and
//! discards the values.

use serde::Serialize;
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN,
};

use crate::util::CmdResult;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerSample {
    /// Physical pixels in virtual-screen coordinates (negative on monitors left of/above the primary).
    pub x: i32,
    pub y: i32,
    pub left: bool,
    pub right: bool,
    pub middle: bool,
    pub in_virtual_screen: bool,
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

pub fn sample() -> CmdResult<PointerSample> {
    let mut p = POINT::default();
    // SAFETY: `p` is a valid out parameter. Fails e.g. on the secure desktop (lock screen).
    unsafe { GetCursorPos(&raw mut p) }.map_err(|e| format!("GetCursorPos: {e}"))?;
    let [vx, vy, vw, vh] = virtual_screen();
    Ok(PointerSample {
        x: p.x,
        y: p.y,
        left: is_down(i32::from(VK_LBUTTON.0)),
        right: is_down(i32::from(VK_RBUTTON.0)),
        middle: is_down(i32::from(VK_MBUTTON.0)),
        in_virtual_screen: p.x >= vx && p.x < vx + vw && p.y >= vy && p.y < vy + vh,
    })
}
