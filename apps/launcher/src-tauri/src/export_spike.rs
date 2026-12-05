//! Spike-only (cargo feature `spike`): measures how frames travel between the page and two ffmpeg
//! processes for the converter's export, and proves back-pressure, cancel and exit clean-up.
//!
//! Shape of the pipeline under test (the product would reuse it):
//!
//! ```text
//! ffmpeg #1 (decode, scaled) --stdout--> reader thread --bounded queue--> espike_pull --> page
//! page (WebGL render + readPixels) --> espike_push (raw body) --> ffmpeg #2 stdin (encode + audio)
//! ```
//!
//! The page never supplies a path: the clip and the output folder come from the spike spec that
//! Rust read, and ffmpeg arguments are an array built here from a validated struct.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::http;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use tauri::{
    AppHandle, Builder, Manager, Runtime, State, UriSchemeResponder, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17,
    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
};
use windows::core::{Interface, HSTRING, PCWSTR};

use crate::ffmpeg::{drain_lines, parse_progress_line, FfmpegManager, Progress};
use crate::stats::write_json_atomic;
use crate::util::{lock, CmdResult};
use crate::winproc::pid_alive;

/// Decoded source frames waiting for the page (back-pressure on ffmpeg #1).
const PREFETCH_FRAMES: usize = 4;
/// Largest blob the transport benchmarks may ask for (4K RGBA is 33 MB).
const MAX_BLOB: usize = 64 * 1024 * 1024;
const STDERR_TAIL: usize = 20;
const PRESETS: [&str; 9] = [
    "ultrafast",
    "superfast",
    "veryfast",
    "faster",
    "fast",
    "medium",
    "slow",
    "slower",
    "veryslow",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OutFmt {
    Rgba,
    Nv12,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SrcFmt {
    Rgba,
    Rgb24,
}

/// What the page may choose for one export run. Everything else is decided here.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartArgs {
    pub out_fmt: OutFmt,
    pub width: u32,
    pub height: u32,
    pub src_fmt: SrcFmt,
    pub src_width: u32,
    pub src_height: u32,
    pub fps: u32,
    pub frames: u32,
    pub preset: String,
    pub crf: u32,
    /// Frames travel through WebView2 shared-memory buffers instead of request bodies.
    #[serde(default)]
    pub shm: bool,
}

impl StartArgs {
    pub fn validate(&self) -> CmdResult<()> {
        let ok = (16..=7680).contains(&self.width)
            && (16..=4320).contains(&self.height)
            && self.width.is_multiple_of(4)
            && self.height.is_multiple_of(2)
            && (16..=4096).contains(&self.src_width)
            && (16..=4096).contains(&self.src_height)
            && (1..=120).contains(&self.fps)
            && (1..=200_000).contains(&self.frames)
            && self.crf <= 51
            && PRESETS.contains(&self.preset.as_str());
        if ok {
            Ok(())
        } else {
            Err("export arguments out of range".into())
        }
    }

    pub fn src_frame_bytes(&self) -> usize {
        let px = (self.src_width as usize) * (self.src_height as usize);
        match self.src_fmt {
            SrcFmt::Rgba => px * 4,
            SrcFmt::Rgb24 => px * 3,
        }
    }

    pub fn out_frame_bytes(&self) -> usize {
        let px = (self.width as usize) * (self.height as usize);
        match self.out_fmt {
            OutFmt::Rgba => px * 4,
            OutFmt::Nv12 => px * 3 / 2,
        }
    }

    /// ffmpeg #1: source → scaled raw frames at the export frame rate on stdout.
    pub fn decoder_args(&self, clip: &Path) -> Vec<String> {
        let pix = match self.src_fmt {
            SrcFmt::Rgba => "rgba",
            SrcFmt::Rgb24 => "rgb24",
        };
        let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin", "-i"]
            .map(String::from)
            .into();
        a.push(clip.display().to_string());
        a.extend(["-map", "0:v:0", "-an", "-sn", "-dn", "-vf"].map(String::from));
        a.push(format!(
            "fps={},scale={}:{}:flags=bilinear",
            self.fps, self.src_width, self.src_height
        ));
        a.extend(["-pix_fmt".into(), pix.into()]);
        a.extend(["-frames:v".into(), self.frames.to_string()]);
        a.extend(["-f", "rawvideo", "pipe:1"].map(String::from));
        a
    }

    /// ffmpeg #2: raw frames on stdin + the audio of the source → MP4 (written under `partial`).
    pub fn encoder_args(&self, clip: &Path, partial: &Path) -> Vec<String> {
        let in_pix = match self.out_fmt {
            OutFmt::Rgba => "rgba",
            OutFmt::Nv12 => "nv12",
        };
        let mut a: Vec<String> = [
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-y",
            "-progress",
            "pipe:1",
            "-nostats",
            "-f",
            "rawvideo",
            "-pix_fmt",
            in_pix,
            "-video_size",
        ]
        .map(String::from)
        .into();
        a.push(format!("{}x{}", self.width, self.height));
        a.extend(["-framerate".into(), self.fps.to_string()]);
        a.extend(["-i".into(), "pipe:0".into(), "-i".into()]);
        a.push(clip.display().to_string());
        a.extend(
            [
                "-map", "0:v:0", "-map", "1:a:0?", "-c:v", "libx264", "-preset",
            ]
            .map(String::from),
        );
        a.push(self.preset.clone());
        a.extend(["-crf".into(), self.crf.to_string()]);
        if self.out_fmt == OutFmt::Rgba {
            // RGB input needs an explicit matrix; NV12 from the GPU is already BT.709 limited range.
            a.extend(
                [
                    "-vf",
                    "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
                ]
                .map(String::from),
            );
        }
        a.extend(
            [
                "-colorspace",
                "bt709",
                "-color_primaries",
                "bt709",
                "-color_trc",
                "bt709",
                "-color_range",
                "tv",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-t",
            ]
            .map(String::from),
        );
        a.push(format!(
            "{:.6}",
            f64::from(self.frames) / f64::from(self.fps)
        ));
        a.extend(["-movflags", "+faststart", "-f", "mp4"].map(String::from));
        a.push(partial.display().to_string());
        a
    }
}

#[derive(Default)]
struct Stats {
    dec_frames: AtomicU64,
    dec_read_ns: AtomicU64,
    dec_blocked_ns: AtomicU64,
    pull_wait_ns: AtomicU64,
    pushes: AtomicU64,
    push_write_ns: AtomicU64,
}

fn ns(t: Instant) -> u64 {
    u64::try_from(t.elapsed().as_nanos()).unwrap_or(u64::MAX)
}

fn push_tail(tail: &Mutex<VecDeque<String>>, line: &str) {
    let mut t = lock(tail);
    if t.len() == STDERR_TAIL {
        t.pop_front();
    }
    t.push_back(line.to_owned());
}

/// A decoded source frame on its way to the page.
enum Frame {
    Bytes(Vec<u8>),
    /// Already written into shared-memory source slot `n`.
    Slot(usize),
}

/// One WebView2 shared buffer: memory mapped in both this process and the page.
struct ShmBuf {
    _obj: ICoreWebView2SharedBuffer,
    ptr: *mut u8,
    len: usize,
}

// SAFETY: the pointer is plain mapped memory owned by the COM object kept alive in `_obj`; who may
// touch a slot at a time is decided by the pull/push/release protocol, not by the type system.
unsafe impl Send for ShmBuf {}
// SAFETY: as above.
unsafe impl Sync for ShmBuf {}

impl ShmBuf {
    fn read_from(&self, reader: &mut impl Read, bytes: usize) -> std::io::Result<()> {
        if bytes > self.len {
            return Err(std::io::Error::other("slot too small"));
        }
        // SAFETY: `ptr..ptr+len` stays mapped while `_obj` lives; `bytes <= len`; the protocol gives
        // this thread exclusive use of the slot until it is announced to the page.
        let slice = unsafe { std::slice::from_raw_parts_mut(self.ptr, bytes) };
        reader.read_exact(slice)
    }

    fn write_to(&self, writer: &mut impl Write, bytes: usize) -> std::io::Result<()> {
        if bytes > self.len {
            return Err(std::io::Error::other("slot too small"));
        }
        // SAFETY: as in `read_from`; the page does not write the slot between its push call and
        // the reply.
        let slice = unsafe { std::slice::from_raw_parts(self.ptr, bytes) };
        writer.write_all(slice)
    }

    fn fill_from(&self, src: &[u8]) -> CmdResult<()> {
        if src.len() > self.len {
            return Err("slot too small".into());
        }
        // SAFETY: both ranges are valid for `src.len()` bytes and do not overlap (`src` is heap
        // memory of this process).
        unsafe { std::ptr::copy_nonoverlapping(src.as_ptr(), self.ptr, src.len()) };
        Ok(())
    }

    /// Reads one byte per 4 KiB page: proves the memory is mapped and readable, cheaply.
    fn touch(&self, bytes: usize) -> u64 {
        let mut sum = 0u64;
        let mut i = 0;
        while i < bytes.min(self.len) {
            // SAFETY: `i < len`.
            sum += u64::from(unsafe { self.ptr.add(i).read() });
            i += 4096;
        }
        sum
    }
}

struct Shm {
    src: Vec<ShmBuf>,
    sink: Vec<ShmBuf>,
}

struct Session {
    args: StartArgs,
    partial: PathBuf,
    final_path: PathBuf,
    rx: Mutex<Option<Receiver<Frame>>>,
    shm: Option<Arc<Shm>>,
    free_tx: Mutex<Option<SyncSender<usize>>>,
    pull_seq: Mutex<u64>,
    stdin: Mutex<Option<ChildStdin>>,
    push_seq: Mutex<u64>,
    decoder: Mutex<Option<Child>>,
    encoder: Mutex<Option<Child>>,
    pids: (u32, u32),
    threads: Mutex<Vec<JoinHandle<()>>>,
    stats: Stats,
    progress: Mutex<Progress>,
    enc_err: Mutex<VecDeque<String>>,
    dec_err: Mutex<VecDeque<String>>,
    started: Instant,
    ended: AtomicBool,
}

impl Session {
    fn pull(&self, seq: u64, release: Option<usize>) -> CmdResult<Option<Frame>> {
        let mut next = lock(&self.pull_seq);
        if *next != seq {
            return Err(format!("pull out of order: expected {}, got {seq}", *next));
        }
        if let (Some(slot), Some(tx)) = (release, lock(&self.free_tx).as_ref()) {
            let _ = tx.send(slot);
        }
        let t = Instant::now();
        let frame = lock(&self.rx).as_ref().and_then(|rx| rx.recv().ok());
        self.stats.pull_wait_ns.fetch_add(ns(t), Ordering::Relaxed);
        *next += 1;
        Ok(frame)
    }

    fn push(&self, seq: u64, bytes: &[u8]) -> CmdResult<()> {
        if bytes.len() != self.args.out_frame_bytes() {
            return Err(format!(
                "frame is {} bytes, expected {}",
                bytes.len(),
                self.args.out_frame_bytes()
            ));
        }
        self.push_with(seq, |stdin| stdin.write_all(bytes))
    }

    fn push_slot(&self, seq: u64, slot: usize) -> CmdResult<()> {
        let shm = self.shm.as_ref().ok_or("no shared memory")?;
        let buf = shm.sink.get(slot).ok_or("bad sink slot")?;
        let n = self.args.out_frame_bytes();
        self.push_with(seq, |stdin| buf.write_to(stdin, n))
    }

    fn push_with(
        &self,
        seq: u64,
        write: impl FnOnce(&mut ChildStdin) -> std::io::Result<()>,
    ) -> CmdResult<()> {
        let mut next = lock(&self.push_seq);
        if *next != seq {
            return Err(format!("push out of order: expected {}, got {seq}", *next));
        }
        let t = Instant::now();
        let mut guard = lock(&self.stdin);
        let stdin = guard.as_mut().ok_or("encoder input is closed")?;
        // Blocks while the pipe is full: this is the back-pressure from the encoder to the page.
        write(stdin).map_err(|e| format!("encoder write: {e}"))?;
        self.stats.push_write_ns.fetch_add(ns(t), Ordering::Relaxed);
        self.stats.pushes.fetch_add(1, Ordering::Relaxed);
        *next += 1;
        Ok(())
    }

    /// Stops both processes, drops the queue so no thread stays blocked, reaps and joins.
    fn kill_all(&self) {
        self.ended.store(true, Ordering::SeqCst);
        // Kill first: a push blocked in `write_all` holds the stdin lock and a pull blocked in
        // `recv` holds the queue lock; both are released only when the processes are gone.
        for child in [&self.decoder, &self.encoder] {
            if let Some(c) = lock(child).as_mut() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
        *lock(&self.stdin) = None;
        *lock(&self.rx) = None;
        *lock(&self.free_tx) = None;
        let handles: Vec<_> = lock(&self.threads).drain(..).collect();
        for h in handles {
            let _ = h.join();
        }
    }

    fn remove_partial(&self) -> bool {
        match std::fs::remove_file(&self.partial) {
            Ok(()) => true,
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        }
    }

    fn stats_json(&self) -> Value {
        let ms = |a: &AtomicU64| a.load(Ordering::Relaxed) as f64 / 1e6;
        json!({
            "decodedFrames": self.stats.dec_frames.load(Ordering::Relaxed),
            "decoderReadMs": ms(&self.stats.dec_read_ns),
            "decoderBlockedOnQueueMs": ms(&self.stats.dec_blocked_ns),
            "pullWaitMs": ms(&self.stats.pull_wait_ns),
            "pushes": self.stats.pushes.load(Ordering::Relaxed),
            "pushWriteMs": ms(&self.stats.push_write_ns),
            "elapsedMs": self.started.elapsed().as_secs_f64() * 1000.0,
            "progress": lock(&self.progress).clone(),
            "encoderStderr": lock(&self.enc_err).iter().cloned().collect::<Vec<_>>(),
            "decoderStderr": lock(&self.dec_err).iter().cloned().collect::<Vec<_>>(),
        })
    }
}

struct SpikeCfg {
    spec: Value,
    clip: PathBuf,
    out_dir: PathBuf,
    result: PathBuf,
}

/// Stop flag and handle of the main-thread latency sampler.
type LagSampler = (Arc<AtomicBool>, JoinHandle<Vec<f64>>);

#[derive(Default)]
pub struct ExportSpike {
    cfg: Mutex<Option<SpikeCfg>>,
    session: Mutex<Option<Arc<Session>>>,
    counter: AtomicU64,
    blob: Mutex<Arc<Vec<u8>>>,
    lag: Mutex<Option<LagSampler>>,
    shm: Mutex<Option<Arc<Shm>>>,
    http: Mutex<Option<(u16, String)>>,
}

impl ExportSpike {
    fn session(&self) -> CmdResult<Arc<Session>> {
        lock(&self.session)
            .clone()
            .ok_or_else(|| "no export session".to_owned())
    }

    fn blob(&self, bytes: usize) -> CmdResult<Arc<Vec<u8>>> {
        if bytes == 0 || bytes > MAX_BLOB {
            return Err("blob size out of range".into());
        }
        let mut b = lock(&self.blob);
        if b.len() < bytes {
            *b = Arc::new((0..bytes.max(1 << 20)).map(|i| (i % 251) as u8).collect());
        }
        Ok(Arc::clone(&b))
    }
}

fn in_temp(path: &Path) -> CmdResult<PathBuf> {
    let p = path
        .canonicalize()
        .map_err(|e| format!("{}: {e}", path.display()))?;
    let temp = std::env::temp_dir()
        .canonicalize()
        .map_err(|e| format!("temp folder: {e}"))?;
    if p.starts_with(&temp) {
        Ok(p)
    } else {
        Err(format!("{} is outside the temp folder", p.display()))
    }
}

/// Reads the spec, remembers the paths and opens the spike's own small window; the launcher's main
/// window is closed so that it does not render during the measurement.
pub fn start(app: &AppHandle, result: PathBuf, spec_path: PathBuf) -> CmdResult<()> {
    let text =
        std::fs::read_to_string(&spec_path).map_err(|e| format!("{}: {e}", spec_path.display()))?;
    let spec: Value = serde_json::from_str(&text).map_err(|e| format!("spec: {e}"))?;
    let clip = spec
        .get("clip")
        .and_then(Value::as_str)
        .ok_or("spec has no clip")?;
    let clip = in_temp(Path::new(clip))?;
    let out_dir = std::env::temp_dir().join(format!("asci-export-spike-{}", std::process::id()));
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("{}: {e}", out_dir.display()))?;
    let state = app.state::<ExportSpike>();
    *lock(&state.cfg) = Some(SpikeCfg {
        spec,
        clip,
        out_dir,
        result,
    });
    WebviewWindowBuilder::new(
        app,
        "export-spike",
        WebviewUrl::App("export-spike.html".into()),
    )
    .title("export spike")
    .inner_size(480.0, 300.0)
    .resizable(false)
    .focused(false)
    .build()
    .map_err(|e| format!("spike window: {e}"))?;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.destroy();
    }
    Ok(())
}

/// Called on app exit: kills a running export and removes its partial file.
pub fn cleanup(app: &AppHandle) {
    let state = app.state::<ExportSpike>();
    let session = lock(&state.session).take();
    if let Some(s) = session {
        s.kill_all();
        s.remove_partial();
    }
    let dir = lock(&state.cfg).as_ref().map(|c| c.out_dir.clone());
    if let Some(dir) = dir {
        // Finished outputs are verified by the harness script before it deletes the folder; keep them.
        let _ = std::fs::remove_dir(&dir);
    }
}

// ---- custom protocol (benchmark candidate b) ----

fn cors(builder: http::response::Builder) -> http::response::Builder {
    builder
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        .header("Access-Control-Allow-Headers", "*")
}

/// `exportspike://` handler: `POST sink` swallows the body, `GET src/<bytes>` returns that many bytes.
pub fn install<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(
        "exportspike",
        |ctx, request: http::Request<Vec<u8>>, responder: UriSchemeResponder| {
            let app = ctx.app_handle().clone();
            let respond = move |status: u16, body: Vec<u8>| {
                let r = cors(http::Response::builder().status(status))
                    .header("Content-Type", "application/octet-stream")
                    .body(body)
                    .unwrap_or_else(|_| http::Response::new(Vec::new()));
                responder.respond(r);
            };
            let method = request.method().clone();
            let path = request.uri().path().to_owned();
            if method == http::Method::OPTIONS {
                respond(204, Vec::new());
            } else if method == http::Method::POST && path == "/log" {
                // Page-side diagnostics that work even when IPC is refused (one file in temp).
                let line = String::from_utf8_lossy(request.body()).into_owned();
                let file = std::env::temp_dir().join("asci-export-spike-page.log");
                if let Ok(mut f) = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(file)
                {
                    let _ = writeln!(f, "{line}");
                }
                respond(200, Vec::new());
            } else if method == http::Method::POST && path == "/sink" {
                let n = request.body().len();
                respond(200, n.to_string().into_bytes());
            } else if method == http::Method::GET && path.starts_with("/src") {
                // `GET /src/<bytes>` (the page may percent-encode the slash).
                let bytes = path[4..]
                    .trim_start_matches("%2F")
                    .trim_start_matches('/')
                    .parse::<usize>()
                    .unwrap_or(0);
                // Off the UI thread: the copy of a multi-megabyte frame must not block the window.
                thread::spawn(move || {
                    let state = app.state::<ExportSpike>();
                    match state.blob(bytes) {
                        Ok(b) => respond(200, b.get(..bytes).unwrap_or(&b[..]).to_vec()),
                        Err(_) => respond(400, Vec::new()),
                    }
                });
            } else {
                respond(404, Vec::new());
            }
        },
    )
}

// ---- commands: transport benchmarks ----

#[tauri::command]
pub async fn espike_spec(state: State<'_, ExportSpike>) -> CmdResult<Value> {
    lock(&state.cfg)
        .as_ref()
        .map(|c| c.spec.clone())
        .ok_or_else(|| "no spike spec".to_owned())
}

/// Page → Rust, raw body: reports how many bytes arrived and drops them.
#[tauri::command]
pub async fn espike_sink_raw(request: Request<'_>) -> CmdResult<u64> {
    match request.body() {
        InvokeBody::Raw(b) => Ok(b.len() as u64),
        InvokeBody::Json(_) => Err("body must be raw".into()),
    }
}

/// Rust → page, raw response.
#[tauri::command]
pub async fn espike_source(state: State<'_, ExportSpike>, bytes: usize) -> CmdResult<Response> {
    let blob = state.blob(bytes)?;
    Ok(Response::new(
        blob.get(..bytes).unwrap_or(&blob[..]).to_vec(),
    ))
}

/// Rust → page through a channel, `count` raw frames of `bytes` each.
#[tauri::command]
pub async fn espike_source_channel(
    state: State<'_, ExportSpike>,
    bytes: usize,
    count: u32,
    on_frame: Channel<InvokeResponseBody>,
) -> CmdResult<()> {
    let blob = state.blob(bytes)?;
    for _ in 0..count.min(1000) {
        let v = blob.get(..bytes).unwrap_or(&blob[..]).to_vec();
        on_frame
            .send(InvokeResponseBody::Raw(v))
            .map_err(|e| format!("channel: {e}"))?;
    }
    Ok(())
}

/// Starts sampling how long the main (UI) thread takes to run a posted closure.
#[tauri::command]
pub async fn espike_main_lag_start(app: AppHandle, state: State<'_, ExportSpike>) -> CmdResult<()> {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    let handle = thread::spawn(move || {
        let mut samples = Vec::new();
        while !flag.load(Ordering::Relaxed) {
            let t = Instant::now();
            let (tx, rx) = std::sync::mpsc::channel();
            if app
                .run_on_main_thread(move || {
                    let _ = tx.send(());
                })
                .is_err()
            {
                break;
            }
            if rx.recv_timeout(Duration::from_secs(5)).is_err() {
                break;
            }
            samples.push(t.elapsed().as_secs_f64() * 1000.0);
            thread::sleep(Duration::from_millis(5));
        }
        samples
    });
    *lock(&state.lag) = Some((stop, handle));
    Ok(())
}

/// Stops the sampler: `{ n, meanMs, p99Ms, maxMs }` of the main-thread round trip.
#[tauri::command]
pub async fn espike_main_lag_stop(state: State<'_, ExportSpike>) -> CmdResult<Value> {
    let entry = lock(&state.lag).take().ok_or("no sampler")?;
    entry.0.store(true, Ordering::Relaxed);
    let mut s = entry.1.join().map_err(|_| "sampler panicked".to_owned())?;
    s.sort_by(f64::total_cmp);
    let n = s.len();
    let mean = if n == 0 {
        0.0
    } else {
        s.iter().sum::<f64>() / n as f64
    };
    let at = |q: f64| {
        s.get(((n as f64 * q) as usize).min(n.saturating_sub(1)))
            .copied()
    };
    Ok(json!({ "n": n, "meanMs": mean, "p99Ms": at(0.99), "maxMs": s.last() }))
}

// ---- commands: the export pipeline ----

#[tauri::command]
pub async fn espike_start(
    state: State<'_, ExportSpike>,
    ffmpeg: State<'_, FfmpegManager>,
    args: StartArgs,
) -> CmdResult<Value> {
    args.validate()?;
    if lock(&state.session).is_some() {
        return Err("an export is already running".into());
    }
    let (clip, out_dir) = {
        let cfg = lock(&state.cfg);
        let c = cfg.as_ref().ok_or("no spike spec")?;
        (c.clip.clone(), c.out_dir.clone())
    };
    let id = state.counter.fetch_add(1, Ordering::Relaxed);
    let final_path = out_dir.join(format!("export-{id}.mp4"));
    let partial = out_dir.join(format!("export-{id}.mp4.part"));
    let _ = std::fs::remove_file(&partial);

    let mut decoder =
        ffmpeg.spawn_piped(&args.decoder_args(&clip), Stdio::null(), Stdio::piped())?;
    let mut encoder = match ffmpeg.spawn_piped(
        &args.encoder_args(&clip, &partial),
        Stdio::piped(),
        Stdio::piped(),
    ) {
        Ok(c) => c,
        Err(e) => {
            let _ = decoder.kill();
            let _ = decoder.wait();
            return Err(e);
        }
    };
    let pids = (decoder.id(), encoder.id());
    let dec_out = decoder.stdout.take();
    let dec_err_pipe = decoder.stderr.take();
    let enc_out = encoder.stdout.take();
    let enc_err_pipe = encoder.stderr.take();
    let enc_in = encoder.stdin.take();
    let (tx, rx): (SyncSender<Frame>, Receiver<Frame>) = sync_channel(PREFETCH_FRAMES);
    let shm = if args.shm {
        let shm = lock(&state.shm)
            .clone()
            .ok_or("shared memory is not initialised")?;
        if shm.src.iter().any(|b| b.len < args.src_frame_bytes())
            || shm.sink.iter().any(|b| b.len < args.out_frame_bytes())
        {
            return Err("shared slots are smaller than a frame".into());
        }
        Some(shm)
    } else {
        None
    };
    let (free_tx, free_rx): (SyncSender<usize>, Receiver<usize>) =
        sync_channel(shm.as_ref().map_or(1, |m| m.src.len().max(1)));
    if let Some(m) = &shm {
        for i in 0..m.src.len() {
            let _ = free_tx.send(i);
        }
    }

    let session = Arc::new(Session {
        args: args.clone(),
        partial,
        final_path,
        rx: Mutex::new(Some(rx)),
        shm: shm.clone(),
        free_tx: Mutex::new(Some(free_tx)),
        pull_seq: Mutex::new(0),
        stdin: Mutex::new(enc_in),
        push_seq: Mutex::new(0),
        decoder: Mutex::new(Some(decoder)),
        encoder: Mutex::new(Some(encoder)),
        pids,
        threads: Mutex::new(Vec::new()),
        stats: Stats::default(),
        progress: Mutex::new(Progress::default()),
        enc_err: Mutex::new(VecDeque::new()),
        dec_err: Mutex::new(VecDeque::new()),
        started: Instant::now(),
        ended: AtomicBool::new(false),
    });

    let mut handles = Vec::new();
    if let Some(mut out) = dec_out {
        let s = Arc::clone(&session);
        let frame_bytes = args.src_frame_bytes();
        handles.push(thread::spawn(move || loop {
            let t = Instant::now();
            let frame = if let Some(shm) = &s.shm {
                // Straight from the decoder's pipe into the memory the page sees.
                let Ok(slot) = free_rx.recv() else { break };
                let Some(buf) = shm.src.get(slot) else { break };
                if buf.read_from(&mut out, frame_bytes).is_err() {
                    break;
                }
                Frame::Slot(slot)
            } else {
                let mut buf = vec![0u8; frame_bytes];
                if out.read_exact(&mut buf).is_err() {
                    break;
                }
                Frame::Bytes(buf)
            };
            s.stats.dec_read_ns.fetch_add(ns(t), Ordering::Relaxed);
            s.stats.dec_frames.fetch_add(1, Ordering::Relaxed);
            let t = Instant::now();
            if tx.send(frame).is_err() {
                break;
            }
            s.stats.dec_blocked_ns.fetch_add(ns(t), Ordering::Relaxed);
        }));
    }
    if let Some(pipe) = dec_err_pipe {
        let s = Arc::clone(&session);
        handles.push(thread::spawn(move || {
            drain_lines(pipe, |l| push_tail(&s.dec_err, l));
        }));
    }
    if let Some(pipe) = enc_err_pipe {
        let s = Arc::clone(&session);
        handles.push(thread::spawn(move || {
            drain_lines(pipe, |l| push_tail(&s.enc_err, l));
        }));
    }
    if let Some(pipe) = enc_out {
        let s = Arc::clone(&session);
        handles.push(thread::spawn(move || {
            drain_lines(pipe, |l| parse_progress_line(&mut lock(&s.progress), l));
        }));
    }
    *lock(&session.threads) = handles;
    *lock(&state.session) = Some(session);
    Ok(json!({ "decoderPid": pids.0, "encoderPid": pids.1 }))
}

/// Next decoded source frame, in order; an empty body means the end of the stream.
#[tauri::command]
pub async fn espike_pull(state: State<'_, ExportSpike>, seq: u64) -> CmdResult<Response> {
    let s = state.session()?;
    let frame = tauri::async_runtime::spawn_blocking(move || s.pull(seq, None))
        .await
        .map_err(|e| format!("pull task: {e}"))??;
    match frame {
        Some(Frame::Bytes(b)) => Ok(Response::new(b)),
        _ => Ok(Response::new(Vec::new())),
    }
}

/// Shared-memory variant: returns the source slot holding the next frame, or -1 at the end.
/// `release` hands back a slot the page has finished with.
#[tauri::command]
pub async fn espike_shm_pull(
    state: State<'_, ExportSpike>,
    seq: u64,
    release: Option<usize>,
) -> CmdResult<i64> {
    let s = state.session()?;
    let frame = tauri::async_runtime::spawn_blocking(move || s.pull(seq, release))
        .await
        .map_err(|e| format!("pull task: {e}"))??;
    Ok(match frame {
        Some(Frame::Slot(n)) => i64::try_from(n).unwrap_or(-1),
        _ => -1,
    })
}

/// Shared-memory variant of push: the page already wrote the frame into sink slot `slot`.
#[tauri::command]
pub async fn espike_shm_push(
    state: State<'_, ExportSpike>,
    seq: u64,
    slot: usize,
) -> CmdResult<()> {
    let s = state.session()?;
    tauri::async_runtime::spawn_blocking(move || s.push_slot(seq, slot))
        .await
        .map_err(|e| format!("push task: {e}"))?
}

/// One rendered frame for the encoder; returns once the encoder's pipe has accepted all of it.
#[tauri::command]
pub async fn espike_push(state: State<'_, ExportSpike>, request: Request<'_>) -> CmdResult<()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("body must be raw".into());
    };
    let seq = request
        .headers()
        .get("x-seq")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or("missing x-seq header")?;
    let s = state.session()?;
    s.push(seq, bytes)
}

/// Closes the encoder input, waits for ffmpeg, publishes the file and returns the facts.
#[tauri::command]
pub async fn espike_finish(state: State<'_, ExportSpike>) -> CmdResult<Value> {
    let s = state.session()?;
    let s2 = Arc::clone(&s);
    let result = tauri::async_runtime::spawn_blocking(move || {
        *lock(&s2.stdin) = None; // EOF for the encoder
        let enc_status = lock(&s2.encoder).as_mut().map(Child::wait);
        let dec_status = lock(&s2.decoder).as_mut().map(Child::wait);
        *lock(&s2.rx) = None;
        *lock(&s2.free_tx) = None;
        let handles: Vec<_> = lock(&s2.threads).drain(..).collect();
        for h in handles {
            let _ = h.join();
        }
        let enc_code = enc_status.and_then(Result::ok).and_then(|st| st.code());
        let dec_code = dec_status.and_then(Result::ok).and_then(|st| st.code());
        let published = enc_code == Some(0) && std::fs::rename(&s2.partial, &s2.final_path).is_ok();
        if !published {
            s2.remove_partial();
        }
        s2.ended.store(true, Ordering::SeqCst);
        let size = std::fs::metadata(&s2.final_path).map(|m| m.len()).ok();
        json!({
            "published": published,
            "encoderExit": enc_code,
            "decoderExit": dec_code,
            "outputPath": published.then(|| s2.final_path.display().to_string()),
            "outputBytes": size,
            "stats": s2.stats_json(),
            "partialLeft": s2.partial.exists(),
        })
    })
    .await
    .map_err(|e| format!("finish task: {e}"))?;
    *lock(&state.session) = None;
    Ok(result)
}

/// Cancel: kill both processes, join the threads, delete the partial file.
#[tauri::command]
pub async fn espike_cancel(state: State<'_, ExportSpike>) -> CmdResult<Value> {
    let s = lock(&state.session).take().ok_or("no export session")?;
    let t = Instant::now();
    let s2 = Arc::clone(&s);
    let removed = tauri::async_runtime::spawn_blocking(move || {
        s2.kill_all();
        s2.remove_partial()
    })
    .await
    .map_err(|e| format!("cancel task: {e}"))?;
    Ok(json!({
        "cancelMs": t.elapsed().as_secs_f64() * 1000.0,
        "partialRemoved": removed && !s.partial.exists(),
        "decoderAlive": pid_alive(s.pids.0),
        "encoderAlive": pid_alive(s.pids.1),
        "stats": s.stats_json(),
    }))
}

/// Liveness and file facts for the harness (used after cancel / during the memory run).
#[tauri::command]
pub async fn espike_session_facts(state: State<'_, ExportSpike>) -> CmdResult<Value> {
    let s = state.session()?;
    Ok(json!({
        "decoderPid": s.pids.0,
        "encoderPid": s.pids.1,
        "decoderAlive": pid_alive(s.pids.0),
        "encoderAlive": pid_alive(s.pids.1),
        "partial": s.partial.display().to_string(),
        "partialExists": s.partial.exists(),
        "partialBytes": std::fs::metadata(&s.partial).map(|m| m.len()).ok(),
        "stats": s.stats_json(),
    }))
}

/// Writes the result file (path fixed by the command line) and optionally ends the app.
#[tauri::command]
pub async fn espike_report(
    app: AppHandle,
    state: State<'_, ExportSpike>,
    result: Value,
    exit: bool,
) -> CmdResult<()> {
    let path = lock(&state.cfg)
        .as_ref()
        .map(|c| c.result.clone())
        .ok_or("no spike spec")?;
    write_json_atomic(&path, &result)?;
    if exit {
        app.exit(0);
    }
    Ok(())
}

/// Ends the app at once, from the page, in the middle of an export (exit clean-up test).
#[tauri::command]
pub async fn espike_exit_now(app: AppHandle) -> CmdResult<()> {
    app.exit(0);
    Ok(())
}

// ---- shared memory (WebView2 shared buffers) ----

/// Creates `src_slots` buffers of `src_bytes` and `sink_slots` of `sink_bytes` and posts each one
/// to the page (`sharedbufferreceived`, additional data `{"kind":"src"|"sink","slot":n}`).
fn make_shm(
    pv: &tauri::webview::PlatformWebview,
    layout: &[(&str, usize, usize)],
) -> CmdResult<Shm> {
    let env: ICoreWebView2Environment12 = pv
        .environment()
        .cast()
        .map_err(|e| format!("environment12: {e}"))?;
    // SAFETY: the controller is a live COM object owned by the webview; called on its UI thread.
    let core = unsafe { pv.controller().CoreWebView2() }.map_err(|e| format!("core: {e}"))?;
    let wv: ICoreWebView2_17 = core.cast().map_err(|e| format!("webview17: {e}"))?;
    let mut shm = Shm {
        src: Vec::new(),
        sink: Vec::new(),
    };
    for (kind, slots, bytes) in layout {
        for slot in 0..*slots {
            // SAFETY: plain COM calls on live objects; `ptr` is valid until the buffer is closed,
            // which only happens when `ShmBuf` (holding the object) is dropped.
            let buf = unsafe { env.CreateSharedBuffer(*bytes as u64) }
                .map_err(|e| format!("CreateSharedBuffer: {e}"))?;
            let mut ptr: *mut u8 = std::ptr::null_mut();
            // SAFETY: `ptr` is a valid out-pointer.
            unsafe { buf.Buffer(&mut ptr) }.map_err(|e| format!("Buffer: {e}"))?;
            let data = HSTRING::from(format!("{{\"kind\":\"{kind}\",\"slot\":{slot}}}"));
            // SAFETY: `data` outlives the call; the buffer is shared read-write with the page.
            unsafe {
                wv.PostSharedBufferToScript(
                    &buf,
                    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
                    PCWSTR(data.as_ptr()),
                )
            }
            .map_err(|e| format!("PostSharedBufferToScript: {e}"))?;
            let sb = ShmBuf {
                _obj: buf,
                ptr,
                len: *bytes,
            };
            if *kind == "src" {
                shm.src.push(sb);
            } else {
                shm.sink.push(sb);
            }
        }
    }
    Ok(shm)
}

#[tauri::command]
pub async fn espike_shm_init(
    window: WebviewWindow,
    state: State<'_, ExportSpike>,
    src_slots: usize,
    src_bytes: usize,
    sink_slots: usize,
    sink_bytes: usize,
) -> CmdResult<()> {
    let ok = (1..=8).contains(&src_slots)
        && (1..=8).contains(&sink_slots)
        && (1..=MAX_BLOB).contains(&src_bytes)
        && (1..=MAX_BLOB).contains(&sink_bytes);
    if !ok {
        return Err("shared slots out of range".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .with_webview(move |pv| {
            let layout = [
                ("src", src_slots, src_bytes),
                ("sink", sink_slots, sink_bytes),
            ];
            let _ = tx.send(make_shm(&pv, &layout));
        })
        .map_err(|e| format!("with_webview: {e}"))?;
    let shm =
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(20)))
            .await
            .map_err(|e| format!("init task: {e}"))?
            .map_err(|e| format!("shared memory init timed out: {e}"))??;
    *lock(&state.shm) = Some(Arc::new(shm));
    Ok(())
}

fn shm_of(state: &ExportSpike) -> CmdResult<Arc<Shm>> {
    lock(&state.shm)
        .clone()
        .ok_or_else(|| "shared memory is not initialised".to_owned())
}

/// Benchmark: the page wrote `bytes` into sink slot `slot`; Rust only reads one byte per page.
#[tauri::command]
pub async fn espike_shm_sink(
    state: State<'_, ExportSpike>,
    slot: usize,
    bytes: usize,
) -> CmdResult<u64> {
    let shm = shm_of(&state)?;
    Ok(shm.sink.get(slot).ok_or("bad slot")?.touch(bytes))
}

/// Benchmark: Rust writes `bytes` into source slot `slot` (one memcpy), the page then reads it.
#[tauri::command]
pub async fn espike_shm_fill(
    state: State<'_, ExportSpike>,
    slot: usize,
    bytes: usize,
) -> CmdResult<()> {
    let shm = shm_of(&state)?;
    let blob = state.blob(bytes)?;
    shm.src
        .get(slot)
        .ok_or("bad slot")?
        .fill_from(blob.get(..bytes).ok_or("blob")?)
}

// ---- loopback HTTP (benchmark candidate) ----

const TAURI_ORIGIN: &str = "http://tauri.localhost";
const MAX_BODY: usize = 64 * 1024 * 1024;

fn http_reply(out: &mut TcpStream, status: &str, body: &[u8]) -> std::io::Result<()> {
    write!(
        out,
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: {TAURI_ORIGIN}\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Private-Network: true\r\nConnection: keep-alive\r\n\r\n",
        body.len()
    )?;
    out.write_all(body)
}

fn query_value<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query
        .split('&')
        .filter_map(|kv| kv.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v)
}

fn handle_conn(app: &AppHandle, stream: TcpStream, token: &str) -> std::io::Result<()> {
    stream.set_nodelay(true)?;
    let mut reader = BufReader::with_capacity(256 * 1024, stream.try_clone()?);
    let mut out = stream;
    let mut body: Vec<u8> = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Ok(());
        }
        let mut parts = line.split_whitespace();
        let (Some(method), Some(target)) = (parts.next(), parts.next()) else {
            return Ok(());
        };
        let (method, target) = (method.to_owned(), target.to_owned());
        let mut length = 0usize;
        let mut origin = String::new();
        loop {
            let mut h = String::new();
            if reader.read_line(&mut h)? == 0 {
                return Ok(());
            }
            let h = h.trim_end();
            if h.is_empty() {
                break;
            }
            if let Some((k, v)) = h.split_once(':') {
                match k.trim().to_ascii_lowercase().as_str() {
                    "content-length" => length = v.trim().parse().unwrap_or(usize::MAX),
                    "origin" => origin = v.trim().to_owned(),
                    _ => {}
                }
            }
        }
        if length > MAX_BODY {
            return Ok(());
        }
        body.resize(length, 0);
        reader.read_exact(&mut body)?;
        let (path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
        if method == "OPTIONS" {
            http_reply(&mut out, "204 No Content", &[])?;
            continue;
        }
        if origin != TAURI_ORIGIN || query_value(query, "t") != Some(token) {
            http_reply(&mut out, "403 Forbidden", &[])?;
            continue;
        }
        let state = app.state::<ExportSpike>();
        let seq = query_value(query, "seq").and_then(|v| v.parse::<u64>().ok());
        let result: CmdResult<Vec<u8>> = match (method.as_str(), path) {
            ("POST", "/sink") => Ok(Vec::new()),
            ("GET", p) if p.starts_with("/src/") => p[5..]
                .parse::<usize>()
                .map_err(|e| e.to_string())
                .and_then(|n| state.blob(n).map(|b| b.get(..n).unwrap_or(&b[..]).to_vec())),
            ("POST", "/push") => seq
                .ok_or_else(|| "seq".to_owned())
                .and_then(|seq| state.session().and_then(|s| s.push(seq, &body)))
                .map(|()| Vec::new()),
            ("GET", "/pull") => seq
                .ok_or_else(|| "seq".to_owned())
                .and_then(|seq| state.session().and_then(|s| s.pull(seq, None)))
                .map(|f| match f {
                    Some(Frame::Bytes(b)) => b,
                    _ => Vec::new(),
                }),
            _ => Err("not found".into()),
        };
        match result {
            Ok(b) => http_reply(&mut out, "200 OK", &b)?,
            Err(e) => http_reply(&mut out, "500 Internal Server Error", e.as_bytes())?,
        }
    }
}

/// Starts the loopback server once; returns `{ port, token }`. The token is a per-run random
/// value (spike: `RandomState`; the product would use the OS random generator).
#[tauri::command]
pub async fn espike_http_start(app: AppHandle, state: State<'_, ExportSpike>) -> CmdResult<Value> {
    let mut slot = lock(&state.http);
    if let Some((port, token)) = slot.as_ref() {
        return Ok(json!({ "port": port, "token": token }));
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("bind: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let random = {
        use std::hash::{BuildHasher, Hasher};
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(u64::from(std::process::id()));
        format!("{:016x}{:016x}", h.finish(), {
            let mut h2 = std::collections::hash_map::RandomState::new().build_hasher();
            h2.write_u8(1);
            h2.finish()
        })
    };
    let token = random.clone();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            let token = token.clone();
            thread::spawn(move || {
                let _ = handle_conn(&app, stream, &token);
            });
        }
    });
    *slot = Some((port, random.clone()));
    Ok(json!({ "port": port, "token": random }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args() -> StartArgs {
        StartArgs {
            out_fmt: OutFmt::Nv12,
            width: 1920,
            height: 1080,
            src_fmt: SrcFmt::Rgba,
            src_width: 1280,
            src_height: 720,
            fps: 30,
            frames: 300,
            preset: "veryfast".into(),
            crf: 18,
            shm: false,
        }
    }

    #[test]
    fn frame_sizes() {
        let a = args();
        assert_eq!(a.out_frame_bytes(), 3_110_400);
        assert_eq!(a.src_frame_bytes(), 3_686_400);
        let rgba = StartArgs {
            out_fmt: OutFmt::Rgba,
            ..a
        };
        assert_eq!(rgba.out_frame_bytes(), 8_294_400);
    }

    #[test]
    fn validation_rejects_bad_values() {
        assert!(args().validate().is_ok());
        assert!(StartArgs {
            width: 1918,
            ..args()
        }
        .validate()
        .is_err());
        assert!(StartArgs { fps: 0, ..args() }.validate().is_err());
        assert!(StartArgs {
            preset: "x; rm".into(),
            ..args()
        }
        .validate()
        .is_err());
        assert!(StartArgs { crf: 99, ..args() }.validate().is_err());
    }

    #[test]
    fn args_are_arrays_and_the_page_text_never_reaches_them() {
        let clip = Path::new("C:/t/clip.mp4");
        let part = Path::new("C:/t/out.mp4.part");
        let enc = args().encoder_args(clip, part);
        assert_eq!(enc.last().map(String::as_str), Some("C:/t/out.mp4.part"));
        assert!(enc.contains(&"10.000000".to_owned()));
        assert!(enc.contains(&"1920x1080".to_owned()));
        let dec = args().decoder_args(clip);
        assert!(dec.contains(&"fps=30,scale=1280:720:flags=bilinear".to_owned()));
        assert_eq!(dec.last().map(String::as_str), Some("pipe:1"));
    }

    #[test]
    fn unknown_fields_are_rejected() {
        let bad = serde_json::from_str::<StartArgs>(
            r#"{"outFmt":"nv12","width":1920,"height":1080,"srcFmt":"rgba","srcWidth":1280,
            "srcHeight":720,"fps":30,"frames":3,"preset":"fast","crf":18,"output":"C:/x.mp4"}"#,
        );
        assert!(bad.is_err());
    }
}
