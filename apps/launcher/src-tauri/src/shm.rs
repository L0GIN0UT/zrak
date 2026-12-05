//! WebView2 shared buffers: memory mapped in this process and in the page, used for the frames of
//! an export (decoded source frames go down, rendered output frames come up). Measured in the export
//! spike: 1.6-3 GB/s, against about 35 MB/s for invoke bodies or a custom protocol.
//!
//! Nothing here decides who may touch a slot when: that is the pull / push / release protocol of
//! `export.rs`. The page learns about each buffer through `sharedbufferreceived` with the additional
//! data `{"session":n,"kind":"src"|"sink","slot":i}`.

use std::io::{Read, Write};
use std::sync::Arc;
use tauri::{AppHandle, Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17,
    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
};
use windows::core::{Interface, HSTRING, PCWSTR};

use crate::util::CmdResult;

/// Runs a closure on the webview's UI thread (the thread WebView2 objects belong to).
pub type OnUiThread = Arc<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>;

/// The COM object on its way to the UI thread to be closed there.
struct UiBound(ICoreWebView2SharedBuffer);

// SAFETY: the object is only touched once it has arrived on the UI thread (`Close` and the final
// `Release` in `Drop`); while it travels nobody uses it.
unsafe impl Send for UiBound {}

/// One shared buffer. Closed (the backing memory released on this side) when dropped.
///
/// WebView2 states that its objects are single threaded: "requests into the WebView2 must be done
/// on that thread" (threading model, learn.microsoft.com). The reference page of `Close` does not
/// exempt it, so `Close` and the release of the object are sent to the UI thread instead of being
/// run on whichever thread drops the session (a command's worker). The pointer stays valid until
/// then, and nothing reads it any more: a ring is dropped only when its session has ended.
pub struct ShmBuf {
    obj: Option<ICoreWebView2SharedBuffer>,
    ui: OnUiThread,
    ptr: *mut u8,
    len: usize,
}

// SAFETY: the pointer is plain mapped memory owned by the COM object kept alive in `obj`; who may
// touch a slot at a time is decided by the pull / push / release protocol, not by the type system.
unsafe impl Send for ShmBuf {}
// SAFETY: as above.
unsafe impl Sync for ShmBuf {}

impl Drop for ShmBuf {
    fn drop(&mut self) {
        let Some(obj) = self.obj.take() else {
            return;
        };
        let bound = UiBound(obj);
        (self.ui)(Box::new(move || {
            let bound = bound;
            // SAFETY: `Close` is called once, on the UI thread, after every thread that used `ptr`
            // was joined (a `Ring` is only dropped when its session has ended).
            let _ = unsafe { bound.0.Close() };
        }));
    }
}

impl ShmBuf {
    /// Fills the first `bytes` of the slot from `reader` (a decoder's pipe).
    pub fn read_from(&self, reader: &mut impl Read, bytes: usize) -> std::io::Result<()> {
        if bytes > self.len {
            return Err(std::io::Error::other("slot too small"));
        }
        // SAFETY: `ptr..ptr+len` stays mapped while `obj` lives; `bytes <= len`; the protocol gives
        // the calling thread exclusive use of the slot until it is announced to the page.
        let slice = unsafe { std::slice::from_raw_parts_mut(self.ptr, bytes) };
        reader.read_exact(slice)
    }

    /// Writes the first `bytes` of the slot to `writer` (an encoder's pipe).
    pub fn write_to(&self, writer: &mut impl Write, bytes: usize) -> std::io::Result<()> {
        if bytes > self.len {
            return Err(std::io::Error::other("slot too small"));
        }
        // SAFETY: as in `read_from`; the page does not write the slot between its push call and the
        // reply.
        let slice = unsafe { std::slice::from_raw_parts(self.ptr, bytes) };
        writer.write_all(slice)
    }
}

/// The slots of one export session.
pub struct Ring {
    pub src: Vec<ShmBuf>,
    pub sink: Vec<ShmBuf>,
}

/// Creates `src_slots` buffers of `src_bytes` and `sink_slots` of `sink_bytes` and posts each one to
/// the page. Must run on the webview's UI thread (call it from `WebviewWindow::with_webview`).
pub fn create_ring(
    pv: &tauri::webview::PlatformWebview,
    session: u64,
    layout: &[(&str, usize, usize)],
    ui: &OnUiThread,
) -> CmdResult<Ring> {
    let env: ICoreWebView2Environment12 = pv
        .environment()
        .cast()
        .map_err(|e| format!("shared-memory: environment: {e}"))?;
    // SAFETY: the controller is a live COM object owned by the webview, used on its UI thread.
    let core = unsafe { pv.controller().CoreWebView2() }
        .map_err(|e| format!("shared-memory: core: {e}"))?;
    let wv: ICoreWebView2_17 = core
        .cast()
        .map_err(|e| format!("shared-memory: webview17: {e}"))?;
    let mut ring = Ring {
        src: Vec::new(),
        sink: Vec::new(),
    };
    for (kind, slots, bytes) in layout {
        for slot in 0..*slots {
            // SAFETY: plain COM calls on live objects; `ptr` is valid until the buffer is closed,
            // which only happens when `ShmBuf` (holding the object) is dropped.
            let buf = unsafe { env.CreateSharedBuffer(*bytes as u64) }
                .map_err(|e| format!("shared-memory: CreateSharedBuffer: {e}"))?;
            let mut ptr: *mut u8 = std::ptr::null_mut();
            // SAFETY: `ptr` is a valid out-pointer.
            unsafe { buf.Buffer(&mut ptr) }.map_err(|e| format!("shared-memory: Buffer: {e}"))?;
            let data = HSTRING::from(format!(
                "{{\"session\":{session},\"kind\":\"{kind}\",\"slot\":{slot}}}"
            ));
            // SAFETY: `data` outlives the call; the buffer is shared read-write with the page.
            unsafe {
                wv.PostSharedBufferToScript(
                    &buf,
                    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
                    PCWSTR(data.as_ptr()),
                )
            }
            .map_err(|e| format!("shared-memory: PostSharedBufferToScript: {e}"))?;
            let sb = ShmBuf {
                obj: Some(buf),
                ui: Arc::clone(ui),
                ptr,
                len: *bytes,
            };
            if *kind == "src" {
                ring.src.push(sb);
            } else {
                ring.sink.push(sb);
            }
        }
    }
    Ok(ring)
}

/// A dispatcher onto the main thread, which is where the webviews live. When the event loop is gone
/// (the app is exiting) the task is dropped and the OS frees the memory with the process.
pub fn ui_thread(app: &AppHandle) -> OnUiThread {
    let app = app.clone();
    Arc::new(move |task| {
        let _ = app.run_on_main_thread(task);
    })
}

/// Creates the ring for `window`'s webview from any thread (the work runs on the UI thread).
pub fn create_ring_for(
    window: &WebviewWindow,
    session: u64,
    layout: Vec<(&'static str, usize, usize)>,
) -> CmdResult<std::sync::mpsc::Receiver<CmdResult<Ring>>> {
    let (tx, rx) = std::sync::mpsc::channel();
    let ui = ui_thread(window.app_handle());
    window
        .with_webview(move |pv| {
            let _ = tx.send(create_ring(&pv, session, &layout, &ui));
        })
        .map_err(|e| format!("shared-memory: with_webview: {e}"))?;
    Ok(rx)
}
