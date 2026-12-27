//! The Windows calls behind the cursor sets. The change lasts for the session only: the registry
//! holding the user's own cursors is never written, so a sign-out, a restart or a crash cannot
//! leave the user without them.

use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, FILETIME, STILL_ACTIVE};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::System::Threading::{
    GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyCursor, GetSystemMetrics, LoadImageW, SetSystemCursor, SystemParametersInfoW, HCURSOR,
    IMAGE_CURSOR, LR_LOADFROMFILE, OCR_APPSTARTING, OCR_CROSS, OCR_HAND, OCR_HELP, OCR_IBEAM,
    OCR_NO, OCR_NORMAL, OCR_SIZEALL, OCR_SIZENESW, OCR_SIZENS, OCR_SIZENWSE, OCR_SIZEWE, OCR_UP,
    OCR_WAIT, SM_CXCURSOR, SPI_SETCURSORS, SYSTEM_CURSOR_ID, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
};

use super::sets::Role;
use crate::util::CmdResult;

pub const MIN_SIZE: u32 = 32;
pub const MAX_SIZE: u32 = 256;

fn system_id(role: Role) -> SYSTEM_CURSOR_ID {
    match role {
        Role::Arrow => OCR_NORMAL,
        Role::Help => OCR_HELP,
        Role::AppStarting => OCR_APPSTARTING,
        Role::Wait => OCR_WAIT,
        Role::Cross => OCR_CROSS,
        Role::IBeam => OCR_IBEAM,
        Role::No => OCR_NO,
        Role::SizeNs => OCR_SIZENS,
        Role::SizeWe => OCR_SIZEWE,
        Role::SizeNwse => OCR_SIZENWSE,
        Role::SizeNesw => OCR_SIZENESW,
        Role::SizeAll => OCR_SIZEALL,
        Role::UpArrow => OCR_UP,
        Role::Hand => OCR_HAND,
    }
}

/// The size of the cursor on screen. `base` is the user's cursor size at 100 % scaling (the
/// accessibility setting), `metric` the system cursor metric, which grows with the display scale
/// from 32. Pure.
pub fn scaled_size(base: Option<u32>, metric: i32) -> u32 {
    let metric = u32::try_from(metric).unwrap_or(0).max(MIN_SIZE);
    let base = base.unwrap_or(MIN_SIZE).min(MAX_SIZE);
    ((base * metric + MIN_SIZE / 2) / MIN_SIZE).clamp(MIN_SIZE, MAX_SIZE)
}

/// The user's cursor size right now (read only).
pub fn cursor_size() -> u32 {
    let mut base = 0u32;
    let mut len = 4u32;
    // SAFETY: `base` and `len` are valid for the call; the names are NUL-terminated constants.
    let read = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Control Panel\Cursors"),
            w!("CursorBaseSize"),
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut base).cast()),
            Some(&raw mut len),
        )
    };
    // SAFETY: a plain read of one system metric.
    let metric = unsafe { GetSystemMetrics(SM_CXCURSOR) };
    scaled_size((read == ERROR_SUCCESS).then_some(base), metric)
}

/// Loads one of the files written by this module's caller. The caller owns the cursor.
pub fn load(path: &Path, size: u32) -> CmdResult<HCURSOR> {
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let side = i32::try_from(size).map_err(|e| e.to_string())?;
    // SAFETY: `wide` is a NUL-terminated path that outlives the call.
    let handle = unsafe {
        LoadImageW(
            None,
            PCWSTR(wide.as_ptr()),
            IMAGE_CURSOR,
            side,
            side,
            LR_LOADFROMFILE,
        )
    }
    .map_err(|e| format!("cursor file not loaded: {e}"))?;
    Ok(HCURSOR(handle.0))
}

#[cfg(any(test, feature = "spike"))]
pub fn destroy(cursor: HCURSOR) -> CmdResult<()> {
    // SAFETY: the handle came from `load` and was not given to the system.
    unsafe { DestroyCursor(cursor) }.map_err(|e| e.to_string())
}

/// Makes the file the system cursor of `role` for this session.
pub fn set(role: Role, path: &Path, size: u32) -> CmdResult<()> {
    let cursor = load(path, size)?;
    // SAFETY: a freshly loaded cursor that nothing else holds; on success Windows owns it (and
    // keeps an animated one animated, which a copy would not).
    let done = unsafe { SetSystemCursor(cursor, system_id(role)) };
    done.map_err(|e| {
        // SAFETY: the system did not take the handle, so it is still ours to free.
        let _ = unsafe { DestroyCursor(cursor) };
        format!("the {} cursor was refused: {e}", role.id())
    })
}

/// Reloads the user's own cursors from their settings.
pub fn restore() -> CmdResult<()> {
    // SAFETY: no data is passed; the call only reloads the cursors.
    unsafe {
        SystemParametersInfoW(
            SPI_SETCURSORS,
            0,
            None,
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .map_err(|e| format!("the cursors were not restored: {e}"))
}

/// When the running process `pid` started; `None` when there is no such process. Together the two
/// name one process even after the number is used again.
pub fn process_started(pid: u32) -> Option<u64> {
    // SAFETY: plain call; no such process (or no access) is an error.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut code = 0u32;
    let mut times = [FILETIME::default(); 4];
    let [created, exited, kernel, user] = &mut times;
    // SAFETY: `handle` is open and every out parameter is valid for its call.
    let read = unsafe {
        GetExitCodeProcess(handle, &raw mut code)
            .and_then(|()| GetProcessTimes(handle, created, exited, kernel, user))
    };
    // SAFETY: `handle` was opened above and is closed once.
    let _ = unsafe { CloseHandle(handle) };
    read.ok()?;
    (code == STILL_ACTIVE.0 as u32)
        .then(|| u64::from(times[0].dwHighDateTime) << 32 | u64::from(times[0].dwLowDateTime))
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_running_process_has_a_start_time_and_an_absent_one_has_none() {
        let own = super::process_started(std::process::id());
        assert!(own.is_some() && own == super::process_started(std::process::id()));
        // Process ids are multiples of four: this one cannot exist.
        assert_eq!(super::process_started(u32::MAX), None);
    }

    use super::*;

    #[test]
    fn the_size_follows_the_setting_and_the_scale() {
        assert_eq!(scaled_size(None, 32), 32);
        assert_eq!(scaled_size(Some(32), 48), 48);
        assert_eq!(scaled_size(Some(64), 32), 64);
        assert_eq!(scaled_size(Some(64), 48), 96);
        assert_eq!(scaled_size(Some(0), 0), 32);
        assert_eq!(scaled_size(Some(u32::MAX), 64), 256);
    }
}
