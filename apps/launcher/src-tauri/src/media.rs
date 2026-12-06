//! The converter's view of the user's files: picking a source (native dialog owned by Rust, or a file
//! dropped on the window), probing and validating it with ffprobe, picking an output, and serving
//! the preview of the picked file to the page.
//!
//! The page never holds a path. It gets opaque tokens (128 random bits from the OS) for sources and
//! outputs; a token is the only way to name a file in every later command. Errors are strings of the
//! form `code: English text`; the screen maps the code to its own words.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::http;
use tauri::ipc::Channel;
use tauri::{
    AppHandle, Builder, DragDropEvent, Manager, Runtime, State, UriSchemeResponder, WebviewWindow,
    Window, WindowEvent,
};

use crate::disk;
use crate::export::ExportFormat;
use crate::ffmpeg::FfmpegManager;
use crate::util::{lock, CmdResult};

/// Origin the preview is served from (WebView2 maps the `asciprev` scheme to this host).
pub const PREVIEW_ORIGIN: &str = "http://asciprev.localhost";
/// Pages allowed to read the preview with CORS (needed so that WebGL may upload the frames).
const PAGE_ORIGINS: [&str; 2] = ["http://tauri.localhost", "http://127.0.0.1:1420"];
/// Largest slice of a video served per request: a seek reads one chunk, never the whole file.
const PREVIEW_CHUNK: u64 = 4 * 1024 * 1024;
/// Largest still image served whole.
const MAX_IMAGE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_SOURCES: usize = 16;
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const PROBE_LIMIT: usize = 4 * 1024 * 1024;
const MAX_SIDE: u32 = 16_384;

pub const IMAGE_EXTS: [&str; 5] = ["png", "jpg", "jpeg", "webp", "bmp"];
const IMAGE_CODECS: [&str; 4] = ["png", "mjpeg", "webp", "bmp"];
/// Playlist-like files make ffmpeg open other locations; they are not media.
const REFUSED_EXTS: [&str; 7] = ["m3u", "m3u8", "sdp", "ffconcat", "txt", "url", "lnk"];

pub fn err(code: &str, text: impl std::fmt::Display) -> String {
    format!("{code}: {text}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Image,
    Video,
}

/// Facts about a source file as ffprobe reports them, already normalised.
#[derive(Debug, Clone, PartialEq)]
pub struct Probe {
    pub kind: MediaKind,
    /// Displayed size: rotation metadata applied.
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub frames: u64,
    pub duration_sec: f64,
    pub has_audio: bool,
    pub codec: String,
    pub preview_playable: bool,
    pub mime: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub token: String,
    pub name: String,
    pub kind: MediaKind,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub frames: u64,
    pub duration_sec: f64,
    pub has_audio: bool,
    pub preview_url: String,
    pub codec: String,
    pub preview_playable: bool,
}

pub struct SourceEntry {
    pub path: PathBuf,
    pub probe: Probe,
    seq: u64,
}

#[cfg(test)]
impl SourceEntry {
    pub fn for_test(path: PathBuf, probe: Probe) -> Self {
        Self {
            path,
            probe,
            seq: 0,
        }
    }
}

pub struct OutputEntry {
    /// Final file, or for a PNG sequence the final folder.
    pub path: PathBuf,
    pub format: ExportFormat,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DropMsg {
    Hover { over: bool },
    Source(SourceInfo),
    Error { message: String },
}

/// Sources, outputs and the drop subscriber of the converter screen.
#[derive(Default)]
pub struct Library {
    sources: Mutex<HashMap<String, Arc<SourceEntry>>>,
    /// Sources of the library's own themes: never dropped to make room, released explicitly.
    pinned: Mutex<HashMap<String, Arc<SourceEntry>>>,
    outputs: Mutex<HashMap<String, Arc<OutputEntry>>>,
    drops: Mutex<Option<Channel<DropMsg>>>,
    seq: AtomicU64,
}

impl Library {
    pub fn source(&self, token: &str) -> Option<Arc<SourceEntry>> {
        lock(&self.sources)
            .get(token)
            .cloned()
            .or_else(|| lock(&self.pinned).get(token).cloned())
    }

    pub fn output(&self, token: &str) -> Option<Arc<OutputEntry>> {
        lock(&self.outputs).get(token).cloned()
    }

    pub fn add_source(&self, path: PathBuf, name: &str, probe: Probe) -> SourceInfo {
        self.insert_source(path, name, probe, false)
    }

    pub fn add_pinned_source(&self, path: PathBuf, name: &str, probe: Probe) -> SourceInfo {
        self.insert_source(path, name, probe, true)
    }

    fn insert_source(&self, path: PathBuf, name: &str, probe: Probe, pinned: bool) -> SourceInfo {
        let token = new_token();
        let info = SourceInfo {
            token: token.clone(),
            name: name.to_owned(),
            kind: probe.kind,
            width: probe.width,
            height: probe.height,
            fps: probe.fps,
            frames: probe.frames,
            duration_sec: probe.duration_sec,
            has_audio: probe.has_audio,
            preview_url: format!("{PREVIEW_ORIGIN}/{token}"),
            codec: probe.codec.clone(),
            preview_playable: probe.preview_playable,
        };
        let entry = Arc::new(SourceEntry {
            path,
            probe,
            seq: self.seq.fetch_add(1, Ordering::Relaxed),
        });
        if pinned {
            lock(&self.pinned).insert(token, entry);
            return info;
        }
        let mut map = lock(&self.sources);
        if map.len() >= MAX_SOURCES {
            // A page that never releases must not grow the table forever: drop the oldest.
            if let Some(oldest) = map
                .iter()
                .min_by_key(|(_, e)| e.seq)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest);
            }
        }
        map.insert(token, entry);
        info
    }

    pub fn add_output(&self, path: PathBuf, format: ExportFormat, name: String) -> String {
        let token = new_token();
        let mut map = lock(&self.outputs);
        if map.len() >= MAX_SOURCES {
            map.clear();
        }
        map.insert(token.clone(), Arc::new(OutputEntry { path, format, name }));
        token
    }

    pub fn release(&self, token: &str) {
        lock(&self.sources).remove(token);
        lock(&self.pinned).remove(token);
    }
}

/// 128 random bits from the OS as 32 hex digits. Unguessable; never derived from a path.
pub fn new_token() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        // The OS generator failing is not a state to continue in with a guessable token.
        bytes = [0u8; 16];
        let t = crate::util::epoch_ms().to_le_bytes();
        bytes[..8].copy_from_slice(&t);
        bytes[8..12].copy_from_slice(&std::process::id().to_le_bytes());
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// ---- paths ----

/// Drops the `\\?\` prefix `canonicalize` adds, unless the path is long enough to need it.
pub fn simplify_verbatim(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if s.chars().count() >= 240 {
        return p.to_path_buf();
    }
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    match s.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => p.to_path_buf(),
    }
}

pub fn ext_of(p: &Path) -> String {
    p.extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default()
}

// ---- probing ----

fn parse_rate(s: &str) -> Option<f64> {
    let (n, d) = s.split_once('/')?;
    let (n, d): (f64, f64) = (n.parse().ok()?, d.parse().ok()?);
    (d > 0.0 && n > 0.0).then_some(n / d)
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

fn rotation_of(stream: &Value) -> f64 {
    let from_side = stream
        .get("side_data_list")
        .and_then(Value::as_array)
        .and_then(|l| l.iter().find_map(|d| d.get("rotation").and_then(num)));
    from_side
        .or_else(|| stream.pointer("/tags/rotate").and_then(num))
        .unwrap_or(0.0)
}

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    }
}

/// Reads ffprobe's JSON (`-show_format -show_streams`) and validates it for `ext`.
pub fn parse_probe(json: &str, ext: &str) -> CmdResult<Probe> {
    let v: Value =
        serde_json::from_str(json).map_err(|e| err("unreadable", format!("probe output: {e}")))?;
    let streams = v
        .get("streams")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let has_audio = streams
        .iter()
        .any(|s| s.get("codec_type").and_then(Value::as_str) == Some("audio"));
    let video = streams.iter().find(|s| {
        s.get("codec_type").and_then(Value::as_str) == Some("video")
            && s.pointer("/disposition/attached_pic")
                .and_then(Value::as_i64)
                != Some(1)
    });
    let Some(video) = video else {
        return Err(err(
            if streams.is_empty() {
                "unreadable"
            } else {
                "no-video"
            },
            "the file has no video or picture stream",
        ));
    };
    let codec = video
        .get("codec_name")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_owned();
    let (mut w, mut h) = (
        video.get("width").and_then(num).unwrap_or(0.0) as u32,
        video.get("height").and_then(num).unwrap_or(0.0) as u32,
    );
    if w == 0 || h == 0 {
        return Err(err("unreadable", "the picture has no size"));
    }
    let rot = rotation_of(video).rem_euclid(360.0).round() as i64;
    if rot == 90 || rot == 270 {
        std::mem::swap(&mut w, &mut h);
    }
    if w > MAX_SIDE || h > MAX_SIDE {
        return Err(err(
            "too-large",
            format!("{w}x{h} is larger than {MAX_SIDE}"),
        ));
    }
    let is_image_ext = IMAGE_EXTS.contains(&ext);
    if is_image_ext {
        if !IMAGE_CODECS.contains(&codec.as_str()) {
            return Err(err(
                "unsupported",
                format!("a .{ext} file holding {codec} is not a supported picture"),
            ));
        }
        return Ok(Probe {
            kind: MediaKind::Image,
            width: w,
            height: h,
            fps: 0.0,
            frames: 1,
            duration_sec: 0.0,
            has_audio: false,
            codec,
            preview_playable: true,
            mime: mime_for(ext),
        });
    }
    let rate = [
        video.get("avg_frame_rate").and_then(Value::as_str),
        video.get("r_frame_rate").and_then(Value::as_str),
    ]
    .into_iter()
    .flatten()
    .filter_map(parse_rate)
    .find(|r| (0.5..=1000.0).contains(r));
    let fps = rate.unwrap_or(30.0);
    let duration = video
        .get("duration")
        .and_then(num)
        .or_else(|| v.pointer("/format/duration").and_then(num))
        .filter(|d| d.is_finite() && *d > 0.0);
    let Some(duration) = duration else {
        return Err(err("unreadable", "the video has no duration"));
    };
    let frames = video
        .get("nb_frames")
        .and_then(num)
        .filter(|n| *n >= 1.0)
        .map_or_else(|| (duration * fps).round().max(1.0) as u64, |n| n as u64);
    let pix = video.get("pix_fmt").and_then(Value::as_str).unwrap_or("");
    let playable = matches!(ext, "mp4" | "m4v" | "mov" | "webm")
        && matches!(codec.as_str(), "h264" | "vp8" | "vp9" | "av1")
        && pix.starts_with("yuv420")
        && !pix.contains("10");
    Ok(Probe {
        kind: MediaKind::Video,
        width: w,
        height: h,
        fps,
        frames,
        duration_sec: duration,
        has_audio,
        codec,
        preview_playable: playable,
        mime: mime_for(ext),
    })
}

/// The facts of a picture read from its header, for a PC without ffprobe.
fn probe_image_header(path: &Path, ext: &str) -> CmdResult<Probe> {
    let Some((width, height)) = crate::imagehead::read_dimensions(path, ext) else {
        return Err(err("unreadable", "the picture header could not be read"));
    };
    if width > MAX_SIDE || height > MAX_SIDE {
        return Err(err(
            "too-large",
            format!("{width}x{height} is larger than {MAX_SIDE}"),
        ));
    }
    Ok(Probe {
        kind: MediaKind::Image,
        width,
        height,
        fps: 0.0,
        frames: 1,
        duration_sec: 0.0,
        has_audio: false,
        codec: match ext {
            "jpg" | "jpeg" => "mjpeg",
            other => other,
        }
        .to_owned(),
        preview_playable: true,
        mime: mime_for(ext),
    })
}

/// Arguments of the ffprobe call. Local files only: `-protocol_whitelist file` stops a playlist from
/// making ffprobe open a network address.
pub fn probe_args(path: &Path) -> Vec<String> {
    let mut a: Vec<String> = [
        "-v",
        "error",
        "-hide_banner",
        "-protocol_whitelist",
        "file",
        "-of",
        "json",
        "-show_format",
        "-show_streams",
        "-i",
    ]
    .map(String::from)
    .into();
    a.push(path.display().to_string());
    a
}

/// English text for a failed open: the OS message is in the user's language and may name the path.
fn open_failure(e: &std::io::Error) -> &'static str {
    match e.kind() {
        std::io::ErrorKind::NotFound => "the file does not exist any more",
        std::io::ErrorKind::PermissionDenied => "the file cannot be read (access denied)",
        _ => "the file cannot be opened",
    }
}

/// Checks that `path` is a readable regular file, probes it and registers it.
pub fn register_path(app: &AppHandle, path: &Path) -> CmdResult<SourceInfo> {
    register_path_as(app, path, false)
}

/// As [`register_path`]; `pinned` sources stay until released (the library's own themes).
pub fn register_path_as(app: &AppHandle, path: &Path, pinned: bool) -> CmdResult<SourceInfo> {
    if !path.is_absolute() {
        return Err(err("unreadable", "the path is not absolute"));
    }
    let real = std::fs::canonicalize(path).map_err(|e| err("source-gone", open_failure(&e)))?;
    let meta = std::fs::metadata(&real).map_err(|e| err("source-gone", open_failure(&e)))?;
    if !meta.is_file() {
        return Err(err("not-a-file", "this is a folder, not a file"));
    }
    if meta.len() == 0 {
        return Err(err("unreadable", "the file is empty"));
    }
    let ext = ext_of(&real);
    if REFUSED_EXTS.contains(&ext.as_str()) {
        return Err(err("unsupported", format!(".{ext} is not a media file")));
    }
    let path = simplify_verbatim(&real);
    let ffmpeg = app.state::<FfmpegManager>();
    let probe = match ffmpeg.run_capture("ffprobe", &probe_args(&path), PROBE_TIMEOUT, PROBE_LIMIT)
    {
        // A photo needs no ffprobe: its size is in the file header (video needs the tool).
        Err(e) if e.starts_with("no-ffmpeg") && IMAGE_EXTS.contains(&ext.as_str()) => {
            probe_image_header(&path, &ext)?
        }
        Err(e) => return Err(e),
        Ok((code, out)) => {
            if code != Some(0) {
                return Err(err("unreadable", "ffprobe could not read this file"));
            }
            parse_probe(&String::from_utf8_lossy(&out), &ext)?
        }
    };
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let library = app.state::<Library>();
    Ok(if pinned {
        library.add_pinned_source(path, &name, probe)
    } else {
        library.add_source(path, &name, probe)
    })
}

// ---- dialogs ----

/// Text the native dialogs show; the page may translate it (defaults are English).
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DialogLabels {
    pub media: String,
    pub all_files: String,
    pub output: String,
}

impl Default for DialogLabels {
    fn default() -> Self {
        Self {
            media: "Video and pictures".into(),
            all_files: "All files".into(),
            output: "Export".into(),
        }
    }
}

const VIDEO_EXTS: [&str; 10] = [
    "mp4", "mov", "mkv", "webm", "avi", "m4v", "wmv", "flv", "mpg", "gif",
];

/// `extra` adds extensions to the first filter (the library also takes `.zrak` setup files).
pub(crate) fn pick_source_path(
    window: &WebviewWindow,
    labels: &DialogLabels,
    extra: &[&str],
) -> Option<PathBuf> {
    let all: Vec<&str> = VIDEO_EXTS
        .iter()
        .chain(IMAGE_EXTS.iter())
        .chain(extra.iter())
        .copied()
        .collect();
    rfd::FileDialog::new()
        .set_parent(window)
        .add_filter(labels.media.clone(), &all)
        .add_filter(labels.all_files.clone(), &["*"])
        .pick_file()
}

#[tauri::command]
pub async fn convert_pick_source(
    window: WebviewWindow,
    labels: Option<DialogLabels>,
) -> CmdResult<Option<SourceInfo>> {
    let app = window.app_handle().clone();
    let labels = labels.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = pick_source_path(&window, &labels, &[]) else {
            return Ok(None);
        };
        register_path(&app, &path).map(Some)
    })
    .await
    .map_err(|e| err("internal", e))?
}

/// Replaces characters Windows forbids in a file name; never returns an empty name.
pub fn sanitize_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned: String = cleaned.chars().take(120).collect();
    let cleaned = cleaned.trim().trim_end_matches('.').trim().to_owned();
    if cleaned.is_empty() {
        "export".into()
    } else {
        cleaned
    }
}

fn is_reserved_device(stem: &str) -> bool {
    let up = stem.to_ascii_uppercase();
    matches!(up.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((up.starts_with("COM") || up.starts_with("LPT"))
            && up.len() == 4
            && up.as_bytes()[3].is_ascii_digit())
}

/// A folder name for a PNG sequence that does not exist yet next to `base`: `name`, `name (2)`, ...
pub fn unique_dir(parent: &Path, stem: &str) -> PathBuf {
    let first = parent.join(stem);
    if !first.exists() {
        return first;
    }
    (2..1000)
        .map(|n| parent.join(format!("{stem} ({n})")))
        .find(|p| !p.exists())
        .unwrap_or(first)
}

/// Where the final file of `format` goes for the dialog result `picked` (appends the extension).
pub fn output_path_for(picked: &Path, format: ExportFormat) -> PathBuf {
    match format.extension() {
        None => picked.to_path_buf(),
        Some(ext) => {
            if ext_of(picked) == ext {
                picked.to_path_buf()
            } else {
                let mut s = picked.as_os_str().to_owned();
                s.push(format!(".{ext}"));
                PathBuf::from(s)
            }
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedOutput {
    pub token: String,
    pub name: String,
    pub folder: String,
}

#[tauri::command]
pub async fn convert_pick_output(
    window: WebviewWindow,
    suggested_name: String,
    format: ExportFormat,
    labels: Option<DialogLabels>,
) -> CmdResult<Option<PickedOutput>> {
    let app = window.app_handle().clone();
    let labels = labels.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let stem = sanitize_name(&suggested_name);
        let stem = stem
            .rsplit_once('.')
            .filter(|(_, e)| format.extension() == Some(&e.to_ascii_lowercase()[..]))
            .map_or(stem.clone(), |(s, _)| s.to_owned());
        let suggested = match format.extension() {
            Some(ext) => format!("{stem}.{ext}"),
            None => stem,
        };
        let mut name_in_dialog = suggested;
        let mut chosen = None;
        // The dialog confirms an overwrite of the name it was given. When this code has to append
        // the extension, the resulting file is a different one, so ask again with the full name.
        for _ in 0..3 {
            let mut dlg = rfd::FileDialog::new()
                .set_parent(&window)
                .set_file_name(name_in_dialog.clone());
            // The folder the page's "free space" warning talks about (the user may navigate away,
            // the real answer is asked again for the picked output).
            if let Some(dir) = disk::default_folder(format) {
                dlg = dlg.set_directory(dir);
            }
            if let Some(ext) = format.extension() {
                dlg = dlg.add_filter(labels.output.clone(), &[ext]);
            }
            let Some(picked) = dlg.save_file() else {
                return Ok(None);
            };
            let full = output_path_for(&picked, format);
            if full == picked || !full.exists() {
                chosen = Some(full);
                break;
            }
            name_in_dialog = full
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
        }
        let Some(mut path) = chosen else {
            return Ok(None);
        };
        let Some(parent) = path.parent().map(Path::to_path_buf) else {
            return Err(err("output-failed", "no folder"));
        };
        if !parent.is_dir() {
            return Err(err("output-failed", "the folder does not exist"));
        }
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let stem_of_name = file_name.split('.').next().unwrap_or("");
        if file_name.chars().count() > 200 || is_reserved_device(stem_of_name) {
            return Err(err("output-failed", "this file name cannot be used"));
        }
        if format == ExportFormat::PngSequence {
            path = unique_dir(&parent, &sanitize_name(&file_name));
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let folder = parent.display().to_string();
        let token = app
            .state::<Library>()
            .add_output(path, format, name.clone());
        Ok(Some(PickedOutput {
            token,
            name,
            folder,
        }))
    })
    .await
    .map_err(|e| err("internal", e))?
}

/// Bytes free on the drive of an output the user picked (`output_token`) or, before that, on the
/// drive of the folder the save dialog opens in (`format` decides which). `None` when unknown.
#[tauri::command]
pub async fn convert_free_space(
    library: State<'_, Library>,
    output_token: Option<String>,
    format: Option<ExportFormat>,
) -> CmdResult<Option<u64>> {
    let dir = match output_token {
        Some(token) => library
            .output(&token)
            .and_then(|e| e.path.parent().map(Path::to_path_buf)),
        None => format.and_then(disk::default_folder),
    };
    tauri::async_runtime::spawn_blocking(move || dir.and_then(|d| disk::free_bytes(&d)))
        .await
        .map_err(|e| err("internal", e))
}

#[tauri::command]
pub fn convert_release(library: State<'_, Library>, source_token: String) {
    library.release(&source_token);
}

/// Shows the finished output in Explorer (the file selected, or the folder opened).
#[tauri::command]
pub async fn convert_reveal(library: State<'_, Library>, output_token: String) -> CmdResult<()> {
    use std::os::windows::process::CommandExt;
    let entry = library
        .output(&output_token)
        .ok_or_else(|| err("internal", "unknown output"))?;
    if !entry.path.exists() {
        return Err(err("output-gone", "the output no longer exists"));
    }
    let mut cmd = std::process::Command::new("explorer.exe");
    if entry.path.is_dir() {
        cmd.raw_arg(format!("\"{}\"", entry.path.display()));
    } else {
        cmd.raw_arg(format!("/select,\"{}\"", entry.path.display()));
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| err("internal", format!("explorer: {e}")))
}

// ---- drag and drop ----

#[tauri::command]
pub fn convert_subscribe_drops(library: State<'_, Library>, on_drop: Channel<DropMsg>) {
    *lock(&library.drops) = Some(on_drop);
}

#[tauri::command]
pub fn convert_unsubscribe_drops(library: State<'_, Library>) {
    *lock(&library.drops) = None;
}

fn send_drop(app: &AppHandle, msg: DropMsg) {
    let library = app.state::<Library>();
    let mut sub = lock(&library.drops);
    let dead = sub.as_ref().is_some_and(|ch| ch.send(msg).is_err());
    if dead {
        *sub = None;
    }
}

/// Window events the converter cares about: a file dropped on (or dragged over) the launcher window.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let WindowEvent::DragDrop(drag) = event else {
        return;
    };
    let app = window.app_handle().clone();
    match drag {
        DragDropEvent::Enter { .. } => send_drop(&app, DropMsg::Hover { over: true }),
        DragDropEvent::Leave => send_drop(&app, DropMsg::Hover { over: false }),
        DragDropEvent::Drop { paths, .. } => {
            send_drop(&app, DropMsg::Hover { over: false });
            let Some(first) = paths.first().cloned() else {
                return;
            };
            if ext_of(&first) == "zrak" {
                crate::setup::on_drop(&app, first);
                return;
            }
            // Probing runs ffprobe: off the window's thread.
            let _ = std::thread::Builder::new()
                .name("convert-drop".into())
                .spawn(move || {
                    let msg = match register_path(&app, &first) {
                        Ok(info) => DropMsg::Source(info),
                        Err(message) => DropMsg::Error { message },
                    };
                    send_drop(&app, msg);
                });
        }
        _ => {}
    }
}

// ---- preview protocol ----

/// What a `Range` header asks for, resolved against the file size.
#[derive(Debug, PartialEq, Eq)]
pub enum RangeAnswer {
    /// Serve bytes `start..=end` of a file of `total` bytes.
    Partial { start: u64, end: u64 },
    /// The range cannot be satisfied.
    Invalid,
}

/// Resolves `bytes=a-b`, `bytes=a-` and `bytes=-n` (suffix) against `total`, capping the slice at
/// `PREVIEW_CHUNK` so that no request reads a whole large file. Only the first range of a list counts.
pub fn parse_range(header: Option<&str>, total: u64) -> RangeAnswer {
    if total == 0 {
        return RangeAnswer::Invalid;
    }
    let Some(spec) = header.and_then(|h| h.trim().strip_prefix("bytes=")) else {
        return RangeAnswer::Partial {
            start: 0,
            end: (PREVIEW_CHUNK - 1).min(total - 1),
        };
    };
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((a, b)) = first.split_once('-') else {
        return RangeAnswer::Invalid;
    };
    let (start, end) = match (a.trim(), b.trim()) {
        ("", "") => return RangeAnswer::Invalid,
        ("", n) => match n.parse::<u64>() {
            Ok(n) if n > 0 => (total.saturating_sub(n), total - 1),
            _ => return RangeAnswer::Invalid,
        },
        (a, "") => match a.parse::<u64>() {
            Ok(a) => (a, total - 1),
            Err(_) => return RangeAnswer::Invalid,
        },
        (a, b) => match (a.parse::<u64>(), b.parse::<u64>()) {
            (Ok(a), Ok(b)) => (a, b.min(total - 1)),
            _ => return RangeAnswer::Invalid,
        },
    };
    if start > end || start >= total {
        return RangeAnswer::Invalid;
    }
    RangeAnswer::Partial {
        start,
        end: end.min(start + PREVIEW_CHUNK - 1),
    }
}

fn read_slice(path: &Path, start: u64, len: u64) -> std::io::Result<Vec<u8>> {
    let mut f = std::fs::File::open(path)?;
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity(usize::try_from(len).unwrap_or(0));
    f.take(len).read_to_end(&mut buf)?;
    Ok(buf)
}

fn preview_response(
    entry: &SourceEntry,
    range: Option<&str>,
    origin: Option<&str>,
) -> http::Response<Vec<u8>> {
    let builder = |status: u16| {
        let mut b = http::Response::builder()
            .status(status)
            .header("Cache-Control", "no-store")
            .header("Accept-Ranges", "bytes")
            .header("Cross-Origin-Resource-Policy", "cross-origin")
            .header("X-Content-Type-Options", "nosniff");
        if let Some(o) = origin.filter(|o| PAGE_ORIGINS.contains(o)) {
            b = b
                .header("Access-Control-Allow-Origin", o)
                .header("Vary", "Origin");
        }
        b
    };
    let fail = |status: u16| {
        builder(status)
            .body(Vec::new())
            .unwrap_or_else(|_| http::Response::new(Vec::new()))
    };
    let Ok(meta) = std::fs::metadata(&entry.path) else {
        return fail(404);
    };
    let total = meta.len();
    if entry.probe.kind == MediaKind::Image {
        if total > MAX_IMAGE_BYTES {
            return fail(413);
        }
        return match read_slice(&entry.path, 0, total) {
            Ok(body) => builder(200)
                .header("Content-Type", entry.probe.mime)
                .body(body)
                .unwrap_or_else(|_| http::Response::new(Vec::new())),
            Err(_) => fail(404),
        };
    }
    match parse_range(range, total) {
        RangeAnswer::Invalid => builder(416)
            .header("Content-Range", format!("bytes */{total}"))
            .body(Vec::new())
            .unwrap_or_else(|_| http::Response::new(Vec::new())),
        RangeAnswer::Partial { start, end } => {
            match read_slice(&entry.path, start, end - start + 1) {
                Ok(body) => builder(206)
                    .header("Content-Type", entry.probe.mime)
                    .header("Content-Range", format!("bytes {start}-{end}/{total}"))
                    .body(body)
                    .unwrap_or_else(|_| http::Response::new(Vec::new())),
                Err(_) => fail(404),
            }
        }
    }
}

/// Registers the `asciprev` scheme: `GET /<token>` serves the picked file, with Range support, to the
/// page and to nobody else (an unknown or released token is a 404).
pub fn install<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(
        "asciprev",
        |ctx, request: http::Request<Vec<u8>>, responder: UriSchemeResponder| {
            let app = ctx.app_handle().clone();
            // File reads must not run on the thread that serves the window.
            let _ = std::thread::Builder::new()
                .name("preview".into())
                .spawn(move || {
                    let token = request.uri().path().trim_start_matches('/').to_owned();
                    let header = |name: &str| {
                        request
                            .headers()
                            .get(name)
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_owned)
                    };
                    let entry = (request.method() == http::Method::GET)
                        .then(|| app.state::<Library>().source(&token))
                        .flatten();
                    let response = match entry {
                        Some(e) => preview_response(
                            &e,
                            header("range").as_deref(),
                            header("origin").as_deref(),
                        ),
                        None => http::Response::builder()
                            .status(404)
                            .body(Vec::new())
                            .unwrap_or_else(|_| http::Response::new(Vec::new())),
                    };
                    responder.respond(response);
                });
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const MP4_JSON: &str = r#"{"streams":[
      {"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p","width":1920,"height":1080,
       "avg_frame_rate":"30000/1001","r_frame_rate":"30/1","nb_frames":"300","duration":"10.010000"},
      {"codec_type":"audio","codec_name":"aac"}],"format":{"duration":"10.02"}}"#;

    #[test]
    fn probes_a_plain_video() {
        let p = parse_probe(MP4_JSON, "mp4").unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((p.width, p.height, p.frames), (1920, 1080, 300));
        assert!((p.fps - 29.97).abs() < 0.01);
        assert!(p.has_audio && p.preview_playable);
        assert_eq!(p.kind, MediaKind::Video);
    }

    #[test]
    fn rotation_swaps_the_displayed_size() {
        let j = r#"{"streams":[{"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p",
          "width":1920,"height":1080,"avg_frame_rate":"30/1","duration":"2",
          "side_data_list":[{"side_data_type":"Display Matrix","rotation":-90}]}]}"#;
        let p = parse_probe(j, "mov").unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((p.width, p.height), (1080, 1920));
        let old = j.replace(
            "\"side_data_list\":[{\"side_data_type\":\"Display Matrix\",\"rotation\":-90}]",
            "\"tags\":{\"rotate\":\"270\"}",
        );
        let p = parse_probe(&old, "mov").unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((p.width, p.height), (1080, 1920));
    }

    #[test]
    fn a_variable_rate_file_uses_the_average_and_falls_back_to_the_base_rate() {
        let j = r#"{"streams":[{"codec_type":"video","codec_name":"vp9","pix_fmt":"yuv420p",
          "width":640,"height":360,"avg_frame_rate":"0/0","r_frame_rate":"90000/1","duration":"3"}]}"#;
        assert!((parse_probe(j, "webm").unwrap_or_else(|e| panic!("{e}")).fps - 30.0).abs() < 1e-9);
        let j2 = j.replace("\"0/0\"", "\"2997/100\"");
        let p = parse_probe(&j2, "webm").unwrap_or_else(|e| panic!("{e}"));
        assert!((p.fps - 29.97).abs() < 1e-9);
        assert_eq!(p.frames, 90);
    }

    #[test]
    fn audio_only_and_empty_files_are_refused_with_codes() {
        let audio = r#"{"streams":[{"codec_type":"audio","codec_name":"mp3"}]}"#;
        assert!(parse_probe(audio, "mp3").is_err_and(|e| e.starts_with("no-video:")));
        assert!(parse_probe("{}", "mp4").is_err_and(|e| e.starts_with("unreadable:")));
        assert!(parse_probe("not json", "mp4").is_err_and(|e| e.starts_with("unreadable:")));
        let cover = r#"{"streams":[{"codec_type":"video","codec_name":"mjpeg","width":300,"height":300,
          "disposition":{"attached_pic":1}},{"codec_type":"audio","codec_name":"mp3"}]}"#;
        assert!(parse_probe(cover, "mp3").is_err_and(|e| e.starts_with("no-video:")));
    }

    #[test]
    fn pictures_must_really_be_pictures() {
        let png =
            r#"{"streams":[{"codec_type":"video","codec_name":"png","width":800,"height":600}]}"#;
        let p = parse_probe(png, "png").unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((p.kind, p.frames, p.fps), (MediaKind::Image, 1, 0.0));
        let liar = png.replace("png", "h264");
        assert!(parse_probe(&liar, "png").is_err_and(|e| e.starts_with("unsupported:")));
    }

    #[test]
    fn absurd_sizes_are_refused() {
        let j =
            r#"{"streams":[{"codec_type":"video","codec_name":"png","width":40000,"height":10}]}"#;
        assert!(parse_probe(j, "png").is_err_and(|e| e.starts_with("too-large:")));
    }

    #[test]
    fn hd_h265_and_prores_are_not_called_playable() {
        let j = MP4_JSON.replace("h264", "hevc");
        assert!(
            !parse_probe(&j, "mp4")
                .unwrap_or_else(|e| panic!("{e}"))
                .preview_playable
        );
        let ten = MP4_JSON.replace("yuv420p", "yuv420p10le");
        assert!(
            !parse_probe(&ten, "mp4")
                .unwrap_or_else(|e| panic!("{e}"))
                .preview_playable
        );
    }

    #[test]
    fn ranges_are_resolved_and_capped() {
        let t = 100 * 1024 * 1024;
        assert_eq!(
            parse_range(Some("bytes=0-"), t),
            RangeAnswer::Partial {
                start: 0,
                end: PREVIEW_CHUNK - 1
            }
        );
        assert_eq!(
            parse_range(Some("bytes=10-19"), t),
            RangeAnswer::Partial { start: 10, end: 19 }
        );
        assert_eq!(
            parse_range(Some("bytes=-1000"), t),
            RangeAnswer::Partial {
                start: t - 1000,
                end: t - 1
            }
        );
        assert_eq!(parse_range(Some("bytes=200-100"), t), RangeAnswer::Invalid);
        assert_eq!(
            parse_range(Some("bytes=999999999999-"), t),
            RangeAnswer::Invalid
        );
        assert_eq!(parse_range(Some("bytes=a-b"), t), RangeAnswer::Invalid);
        assert_eq!(parse_range(Some("bytes=0-0"), 0), RangeAnswer::Invalid);
        // A request without Range still gets a bounded slice.
        assert_eq!(
            parse_range(None, 1000),
            RangeAnswer::Partial { start: 0, end: 999 }
        );
        // The end past the file is clamped.
        assert_eq!(
            parse_range(Some("bytes=990-5000"), 1000),
            RangeAnswer::Partial {
                start: 990,
                end: 999
            }
        );
    }

    #[test]
    fn tokens_are_32_hex_digits_and_differ() {
        let (a, b) = (new_token(), new_token());
        assert_eq!(a.len(), 32);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn verbatim_prefix_is_removed_only_for_short_paths() {
        assert_eq!(
            simplify_verbatim(Path::new(r"\\?\C:\a\b.mp4")),
            PathBuf::from(r"C:\a\b.mp4")
        );
        assert_eq!(
            simplify_verbatim(Path::new(r"\\?\UNC\srv\share\a.mp4")),
            PathBuf::from(r"\\srv\share\a.mp4")
        );
        let long = format!(r"\\?\C:\{}\a.mp4", "x".repeat(300));
        assert_eq!(simplify_verbatim(Path::new(&long)), PathBuf::from(&long));
    }

    #[test]
    fn output_names_are_made_safe() {
        assert_eq!(sanitize_name("a<b>:c|d?.mp4"), "a_b__c_d_.mp4");
        assert_eq!(sanitize_name("  . "), "export");
        assert_eq!(sanitize_name(&"я".repeat(300)).chars().count(), 120);
        assert!(
            is_reserved_device("con") && is_reserved_device("COM3") && !is_reserved_device("COM10")
        );
        assert_eq!(
            output_path_for(Path::new(r"C:\x\clip"), ExportFormat::Mp4),
            PathBuf::from(r"C:\x\clip.mp4")
        );
        assert_eq!(
            output_path_for(Path::new(r"C:\x\clip.MP4"), ExportFormat::Mp4),
            PathBuf::from(r"C:\x\clip.MP4")
        );
        assert_eq!(
            output_path_for(Path::new(r"C:\x\clip"), ExportFormat::PngSequence),
            PathBuf::from(r"C:\x\clip")
        );
    }

    #[test]
    fn a_source_table_does_not_grow_without_bound() {
        let lib = Library::default();
        let probe = parse_probe(MP4_JSON, "mp4").unwrap_or_else(|e| panic!("{e}"));
        let mut first = None;
        for i in 0..(MAX_SOURCES + 4) {
            let info = lib.add_source(PathBuf::from("C:/x.mp4"), "x.mp4", probe.clone());
            if i == 0 {
                first = Some(info.token);
            }
        }
        assert_eq!(lock(&lib.sources).len(), MAX_SOURCES);
        assert!(
            lib.source(&first.unwrap_or_default()).is_none(),
            "the oldest is evicted"
        );
    }

    #[test]
    fn ffprobe_gets_a_local_file_only_argument_array() {
        let a = probe_args(Path::new(r"C:\a b\ф.mp4"));
        assert!(a.windows(2).any(|w| w == ["-protocol_whitelist", "file"]));
        assert_eq!(a.last().map(String::as_str), Some(r"C:\a b\ф.mp4"));
    }
}
