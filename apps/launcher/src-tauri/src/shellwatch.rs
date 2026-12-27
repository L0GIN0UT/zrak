//! Notices an Explorer restart: Explorer broadcasts the registered `TaskbarCreated` message to every
//! top-level window when its taskbar is (re)created. The app window cannot receive it while it is a
//! child of the desktop, so a hidden top-level window on its own thread listens instead. The same
//! window hears when the display is switched off or on (a power-setting notification), which is one
//! of the reasons to stop rendering.

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Power::{RegisterPowerSettingNotification, POWERBROADCAST_SETTING};
use windows::Win32::System::SystemServices::GUID_CONSOLE_DISPLAY_STATE;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    RegisterWindowMessageW, TranslateMessage, DEVICE_NOTIFY_WINDOW_HANDLE, MSG,
    PBT_POWERSETTINGCHANGE, SPI_SETCURSORS, WINDOW_EX_STYLE, WM_DISPLAYCHANGE, WM_ENDSESSION,
    WM_POWERBROADCAST, WM_QUERYENDSESSION, WM_SETTINGCHANGE, WM_SYSCOLORCHANGE, WM_THEMECHANGED,
    WNDCLASSW, WS_EX_TOOLWINDOW, WS_POPUP,
};

#[cfg(feature = "spike")]
use windows::Win32::UI::WindowsAndMessaging::SendMessageW;

use crate::cursors::sync::CursorSync;
use crate::lifecycle;

/// How long the end of the Windows session waits for the user's colours and cursors to be put back.
const END_SESSION_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// What the accessibility page of the Windows settings sends after changing the cursor size
/// (not named in the headers).
const SPI_SETCURSORSIZE: usize = 0x2029;

static APP: OnceLock<AppHandle> = OnceLock::new();
static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);
/// The watcher window (0 until it exists).
static WATCHER: AtomicIsize = AtomicIsize::new(0);
/// How many `TaskbarCreated` messages were handled (diagnostics for the selftest).
static HANDLED: AtomicU32 = AtomicU32::new(0);
/// The display is switched off (not merely dimmed).
static DISPLAY_OFF: AtomicBool = AtomicBool::new(false);

/// Whether the display is off right now, as last reported by the system.
pub fn display_off() -> bool {
    DISPLAY_OFF.load(Ordering::Relaxed)
}

/// Reads a `GUID_CONSOLE_DISPLAY_STATE` change out of the `lparam` of `WM_POWERBROADCAST`.
///
/// # Safety
/// `lparam` must be the one delivered with `PBT_POWERSETTINGCHANGE`: null, or a pointer to a
/// `POWERBROADCAST_SETTING` followed by `DataLength` bytes, valid for the duration of the call.
unsafe fn read_display_state(lparam: LPARAM) -> Option<bool> {
    let setting = lparam.0 as *const POWERBROADCAST_SETTING;
    if setting.is_null() {
        return None;
    }
    // SAFETY: per the contract above; the struct is read field by field with unaligned reads (it is
    // a packed wire layout), never through a reference.
    unsafe {
        let guid = std::ptr::addr_of!((*setting).PowerSetting).read_unaligned();
        let len = std::ptr::addr_of!((*setting).DataLength).read_unaligned();
        if guid != GUID_CONSOLE_DISPLAY_STATE || usize::try_from(len).ok()? < size_of::<u32>() {
            return None;
        }
        // The payload is a DWORD: 0 = off, 1 = on, 2 = dimmed.
        let state = std::ptr::addr_of!((*setting).Data)
            .cast::<u32>()
            .read_unaligned();
        Some(state == 0)
    }
}

fn cursor_sync() -> Option<tauri::State<'static, CursorSync>> {
    APP.get().and_then(|app| app.try_state::<CursorSync>())
}

unsafe extern "system" fn watcher_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let registered = TASKBAR_CREATED.load(Ordering::Relaxed);
    if registered != 0 && msg == registered {
        HANDLED.fetch_add(1, Ordering::Relaxed);
        if let Some(app) = APP.get() {
            let app = app.clone();
            // Never work inside a window procedure: recovery waits for Explorer and the main thread.
            // `Builder::spawn` reports a failure; `thread::spawn` would panic here, and a panic
            // must not unwind across this FFI boundary.
            let spawned = std::thread::Builder::new()
                .name("shell-recover".into())
                .spawn(move || lifecycle::recover(&app, false));
            if let Err(e) = spawned {
                eprintln!("asci-launcher: could not start the wallpaper recovery: {e}");
            }
        }
        return LRESULT(0);
    }
    // Sign-out or shutdown: the app's normal exit does not run then, so the user's Windows colours
    // and cursors are put back here. The process may be ended as soon as this returns, hence the bounded wait
    // inside the window procedure.
    if msg == WM_QUERYENDSESSION {
        return LRESULT(1);
    }
    if msg == WM_ENDSESSION && wparam.0 != 0 {
        if let Some(accent) = APP
            .get()
            .and_then(|app| app.try_state::<crate::accent::AccentSync>())
        {
            accent.restore_and_wait(END_SESSION_WAIT);
        }
        if let Some(cursors) = cursor_sync() {
            cursors.shutdown_and_wait(END_SESSION_WAIT);
        }
        return LRESULT(0);
    }
    // The system colours changed (a theme was applied, Windows finished signing in): a selection
    // colour of ours that this reset is put back. Only a message to the worker: nothing waits here.
    if msg == WM_SYSCOLORCHANGE || msg == WM_THEMECHANGED {
        if let Some(accent) = APP
            .get()
            .and_then(|app| app.try_state::<crate::accent::AccentSync>())
        {
            accent.reassert();
        }
        return LRESULT(0);
    }
    // Windows reloaded the cursors (the mouse settings, a theme) or their size changed: ours go
    // back on. Setting a system cursor sends no such message, so this cannot loop.
    if msg == WM_SETTINGCHANGE
        && (wparam.0 == SPI_SETCURSORS.0 as usize || wparam.0 == SPI_SETCURSORSIZE)
    {
        if let Some(cursors) = cursor_sync() {
            cursors.reset();
        }
        return LRESULT(0);
    }
    if msg == WM_DISPLAYCHANGE {
        if let Some(cursors) = cursor_sync() {
            cursors.reset();
        }
        if let Some(app) = APP.get() {
            let app = app.clone();
            // Wait for the displays to settle (a dock or a mode switch sends several), then compare.
            let spawned = std::thread::Builder::new()
                .name("display-change".into())
                .spawn(move || {
                    // Twice: the shell rebuilds its desktop layer a little after the displays
                    // themselves settle, and the second pass places the windows in the final one.
                    for wait_ms in [1200u64, 2500] {
                        std::thread::sleep(std::time::Duration::from_millis(wait_ms));
                        lifecycle::reconcile_monitors(
                            &app,
                            &mut std::collections::HashSet::new(),
                            true,
                        );
                    }
                });
            if let Err(e) = spawned {
                eprintln!("asci-launcher: could not check the displays: {e}");
            }
        }
        return LRESULT(0);
    }
    if msg == WM_POWERBROADCAST
        && u32::try_from(wparam.0).is_ok_and(|w| w == PBT_POWERSETTINGCHANGE)
    {
        // SAFETY: this is the `lparam` of a `PBT_POWERSETTINGCHANGE` message.
        if let Some(off) = unsafe { read_display_state(lparam) } {
            DISPLAY_OFF.store(off, Ordering::Relaxed);
        }
        return LRESULT(1);
    }
    // SAFETY: forwards the unchanged arguments of this window procedure.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/// Starts the watcher thread. Failure is reported on stderr and is not fatal: without it the app
/// only loses the automatic re-attach after an Explorer restart.
pub fn spawn(app: AppHandle) {
    if APP.set(app).is_err() {
        return; // already running
    }
    let spawned = std::thread::Builder::new()
        .name("shell-watch".into())
        .spawn(|| {
            if let Err(e) = run() {
                eprintln!("asci-launcher: shell watcher stopped: {e}");
            }
        });
    if let Err(e) = spawned {
        eprintln!("asci-launcher: shell watcher could not start: {e}");
    }
}

fn run() -> Result<(), String> {
    // SAFETY: plain call with a constant, NUL-terminated name.
    let message = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };
    if message == 0 {
        return Err("RegisterWindowMessageW(TaskbarCreated) failed".into());
    }
    TASKBAR_CREATED.store(message, Ordering::Relaxed);
    // SAFETY: plain call; a null module name means the current executable.
    let module = unsafe { GetModuleHandleW(PCWSTR::null()) }
        .map_err(|e| format!("GetModuleHandleW: {e}"))?;
    let class = WNDCLASSW {
        lpfnWndProc: Some(watcher_proc),
        hInstance: module.into(),
        lpszClassName: w!("AsciRenderShellWatcher"),
        ..Default::default()
    };
    // SAFETY: `class` is fully initialised and its name and procedure outlive the process.
    if unsafe { RegisterClassW(&raw const class) } == 0 {
        return Err("RegisterClassW failed".into());
    }
    // SAFETY: a never-shown, zero-sized, unowned top-level window: unlike a message-only window it
    // receives broadcasts.
    let hwnd = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(WS_EX_TOOLWINDOW.0),
            w!("AsciRenderShellWatcher"),
            w!(""),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(module.into()),
            None,
        )
    }
    .map_err(|e| format!("CreateWindowExW: {e}"))?;
    WATCHER.store(hwnd.0 as isize, Ordering::Relaxed);
    // SAFETY: `hwnd` is the window created above; the GUID is a constant. The registration lives as
    // long as the window (the process), so the returned handle is not kept. Failing only means the
    // app cannot tell that the display went off.
    if let Err(e) = unsafe {
        RegisterPowerSettingNotification(
            HANDLE(hwnd.0),
            &GUID_CONSOLE_DISPLAY_STATE,
            DEVICE_NOTIFY_WINDOW_HANDLE,
        )
    } {
        eprintln!("asci-launcher: no display-state notifications: {e}");
    }
    let mut msg = MSG::default();
    // SAFETY: standard message loop on the thread that owns the window. GetMessageW returns -1 on
    // error, which must end the loop (`as_bool` would treat it as "a message arrived").
    while unsafe { GetMessageW(&raw mut msg, None, 0, 0) }.0 > 0 {
        // SAFETY: `msg` was filled in by GetMessageW.
        unsafe {
            let _ = TranslateMessage(&raw const msg);
            DispatchMessageW(&raw const msg);
        }
    }
    Ok(())
}

/// Sends the `TaskbarCreated` message to the watcher window only (what Explorer's broadcast would
/// do), without bothering any other application. Returns false when the watcher is not running.
#[cfg(feature = "spike")]
pub fn simulate_taskbar_created() -> bool {
    let hwnd = WATCHER.load(Ordering::Relaxed);
    let message = TASKBAR_CREATED.load(Ordering::Relaxed);
    if hwnd == 0 || message == 0 {
        return false;
    }
    // SAFETY: the handle belongs to this process's watcher window; the message takes no pointers.
    unsafe {
        SendMessageW(
            HWND(hwnd as *mut std::ffi::c_void),
            message,
            Some(WPARAM(0)),
            Some(LPARAM(0)),
        );
    }
    true
}

/// Number of `TaskbarCreated` messages handled so far.
#[cfg(feature = "spike")]
pub fn handled_count() -> u32 {
    HANDLED.load(Ordering::Relaxed)
}
