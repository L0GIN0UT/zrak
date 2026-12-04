//! Notices an Explorer restart: Explorer broadcasts the registered `TaskbarCreated` message to every
//! top-level window when its taskbar is (re)created. The app window cannot receive it while it is a
//! child of the desktop, so a hidden top-level window on its own thread listens instead.

use std::sync::atomic::{AtomicIsize, AtomicU32, Ordering};
use std::sync::OnceLock;
use tauri::AppHandle;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    RegisterWindowMessageW, TranslateMessage, MSG, WINDOW_EX_STYLE, WNDCLASSW, WS_EX_TOOLWINDOW,
    WS_POPUP,
};

#[cfg(feature = "spike")]
use windows::Win32::UI::WindowsAndMessaging::SendMessageW;

use crate::lifecycle;

static APP: OnceLock<AppHandle> = OnceLock::new();
static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);
/// The watcher window (0 until it exists).
static WATCHER: AtomicIsize = AtomicIsize::new(0);
/// How many `TaskbarCreated` messages were handled (diagnostics for the selftest).
static HANDLED: AtomicU32 = AtomicU32::new(0);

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
            std::thread::spawn(move || lifecycle::recover(&app, false));
        }
        return LRESULT(0);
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
    let mut msg = MSG::default();
    // SAFETY: standard message loop on the thread that owns the window.
    while unsafe { GetMessageW(&raw mut msg, None, 0, 0) }.as_bool() {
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
