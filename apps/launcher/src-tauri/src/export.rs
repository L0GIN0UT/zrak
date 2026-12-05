//! The converter's export pipeline.
//!
//! ```text
//! ffmpeg #1 (decode, downscaled) --pipe--> reader thread --slot ring--> convert_pull --> page
//! page (render, readPixels into a sink slot) --> convert_push --> ffmpeg #2 stdin (encode + audio)
//! ```
//!
//! Frames never travel through a command: both directions use WebView2 shared buffers (see
//! `shm.rs`), a command carries only a slot number. The page never supplies a path or an argument:
//! it names a source and an output by token, and every ffmpeg argument is built here, as an array,
//! from a validated [`Plan`]. Output is written next to its final name as `<name>.part` and renamed
//! when ffmpeg exits cleanly; a `.part` left behind by a crash is swept at the next start.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::ffmpeg::{drain_lines, parse_progress_line, FfmpegManager, Progress};
use crate::media::{err, ext_of, Library, MediaKind, SourceEntry};
use crate::shm::{create_ring_for, Ring};
use crate::stats::write_json_atomic;
use crate::util::{lock, CmdResult};

/// Decoded source frames the page may hold at once (and the reader may run ahead by).
const SRC_SLOTS: usize = 4;
/// Output frames: one being written by the page, one being pushed to the encoder.
const SINK_SLOTS: usize = 2;
const STDERR_TAIL: usize = 12;
const DEFAULT_DECODE_SIDE: u32 = 1280;
const MAX_FRAMES: u64 = 1_000_000;
const MAX_OUT_SIDE: u32 = 8192;
const MIN_OUT_SIDE: u32 = 16;
/// How long the shared buffers may take to be created and posted.
const RING_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
pub enum ExportFormat {
    #[serde(rename = "mp4")]
    Mp4,
    #[serde(rename = "prores4444")]
    Prores4444,
    #[serde(rename = "png-sequence")]
    PngSequence,
    #[serde(rename = "gif")]
    Gif,
    /// One picture (a photo or a single frame), PNG, with or without transparency.
    #[serde(rename = "png")]
    Png,
    /// One picture, JPEG (no transparency).
    #[serde(rename = "jpg")]
    Jpg,
}

impl ExportFormat {
    /// File extension of a single-file output; `None` for a folder of frames.
    pub fn extension(self) -> Option<&'static str> {
        match self {
            Self::Mp4 => Some("mp4"),
            Self::Prores4444 => Some("mov"),
            Self::Gif => Some("gif"),
            Self::Png => Some("png"),
            Self::Jpg => Some("jpg"),
            Self::PngSequence => None,
        }
    }

    /// The format can carry transparency (PNG only when the request asks for it).
    pub fn has_alpha(self) -> bool {
        matches!(self, Self::Prores4444 | Self::PngSequence | Self::Png)
    }

    /// The output is one picture, not a clip.
    pub fn is_still(self) -> bool {
        matches!(self, Self::Png | Self::Jpg)
    }

    pub fn can_carry_audio(self) -> bool {
        matches!(self, Self::Mp4 | Self::Prores4444)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OutLayout {
    Rgba,
    Nv12,
}

/// What the page may choose for one export. Everything else is decided here.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportSpecDto {
    pub source: String,
    pub output: String,
    pub format: ExportFormat,
    pub layout: OutLayout,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub start_sec: f64,
    pub end_sec: f64,
    pub keep_audio: bool,
    #[serde(default)]
    pub decode_max_side: Option<u32>,
    /// A PNG with transparency (default: yes for PNG, ignored by the other formats).
    #[serde(default)]
    pub alpha: Option<bool>,
}

fn bad(text: impl std::fmt::Display) -> String {
    err("invalid-spec", text)
}

/// The export frame rate as an exact fraction: integers and the NTSC rates only.
pub fn fps_rational(fps: f64) -> CmdResult<(u32, u32)> {
    for (n, d, v) in [
        (24_000, 1001, 23.976),
        (30_000, 1001, 29.97),
        (60_000, 1001, 59.94),
        (120_000, 1001, 119.88),
    ] {
        if (fps - v).abs() < 0.0051 {
            return Ok((n, d));
        }
    }
    let r = fps.round();
    if fps.is_finite() && (fps - r).abs() < 1e-6 && (1.0..=120.0).contains(&r) {
        Ok((r as u32, 1))
    } else {
        Err(bad(
            "the frame rate must be a whole number from 1 to 120, or 23.976, 29.97, 59.94",
        ))
    }
}

/// `max(1, round((end - start) * fps))`, the same rule the page uses.
pub fn frame_count(start: f64, end: f64, num: u32, den: u32) -> u64 {
    let n = ((end - start) * f64::from(num) / f64::from(den)).round();
    if n.is_finite() && n >= 1.0 {
        n as u64
    } else {
        1
    }
}

/// Size of the decoded frames: the source's shape, longest side at most `max_side`, never enlarged,
/// both sides even when `even` (video); a picture keeps its own odd sizes, so that the export
/// draws the very pixels the preview shows.
pub fn decode_size(src_w: u32, src_h: u32, max_side: u32, even: bool) -> (u32, u32) {
    let long = src_w.max(src_h);
    let scale = if long > max_side {
        f64::from(max_side) / f64::from(long)
    } else {
        1.0
    };
    let fit = |v: u32| -> u32 {
        let s = (f64::from(v) * scale).round() as u32;
        if even {
            (s.max(2) + 1) & !1
        } else {
            s.max(1)
        }
    };
    (fit(src_w), fit(src_h))
}

/// A validated export, with everything the argument builders need.
#[derive(Debug, Clone)]
pub struct Plan {
    pub format: ExportFormat,
    pub layout: OutLayout,
    pub width: u32,
    pub height: u32,
    pub fps_num: u32,
    pub fps_den: u32,
    pub start_sec: f64,
    pub frames: u64,
    pub kind: MediaKind,
    pub src_path: PathBuf,
    pub dec_w: u32,
    pub dec_h: u32,
    /// Audio of the source goes into the output.
    pub audio: bool,
    /// The output keeps transparency (PNG: as asked; ProRes 4444 and a PNG sequence: always).
    pub alpha: bool,
    pub final_path: PathBuf,
    pub partial: PathBuf,
}

impl Plan {
    pub fn fps(&self) -> f64 {
        f64::from(self.fps_num) / f64::from(self.fps_den)
    }

    pub fn duration_sec(&self) -> f64 {
        self.frames as f64 / self.fps()
    }

    pub fn src_frame_bytes(&self) -> usize {
        self.dec_w as usize * self.dec_h as usize * 4
    }

    /// Source frames the page may hold: one picture needs one slot, a clip a small ring.
    pub fn src_slots(&self) -> usize {
        if self.frames == 1 {
            1
        } else {
            SRC_SLOTS
        }
    }

    pub fn out_frame_bytes(&self) -> usize {
        let px = self.width as usize * self.height as usize;
        match self.layout {
            OutLayout::Rgba => px * 4,
            OutLayout::Nv12 => px * 3 / 2,
        }
    }
}

/// Validates the page's request against what the source really is. Pure (no file system access).
pub fn plan_export(
    spec: &ExportSpecDto,
    source: &SourceEntry,
    output_path: &Path,
    output_format: ExportFormat,
) -> CmdResult<Plan> {
    if spec.format != output_format {
        return Err(bad("the output was picked for another format"));
    }
    let f = spec.format;
    let side_ok = |v: u32| (MIN_OUT_SIDE..=MAX_OUT_SIDE).contains(&v);
    if !side_ok(spec.width) || !side_ok(spec.height) {
        return Err(bad(format!(
            "the size must be {MIN_OUT_SIDE} to {MAX_OUT_SIDE} pixels on each side"
        )));
    }
    if f == ExportFormat::Mp4 && (!spec.width.is_multiple_of(2) || !spec.height.is_multiple_of(2)) {
        return Err(bad("MP4 needs an even width and height"));
    }
    if f == ExportFormat::Gif && (spec.width > 4096 || spec.height > 4096) {
        return Err(bad("a GIF can be at most 4096 pixels on a side"));
    }
    if spec.layout == OutLayout::Nv12 && (f != ExportFormat::Mp4) {
        return Err(bad("NV12 frames can only go into an MP4"));
    }
    if (f.has_alpha() || f.is_still()) && spec.layout != OutLayout::Rgba {
        return Err(bad("this format needs RGBA frames"));
    }
    let (num, den) = fps_rational(spec.fps)?;
    if f == ExportFormat::Gif && num / den > 50 {
        return Err(bad("a GIF can run at 50 frames per second at most"));
    }
    if !(spec.start_sec.is_finite() && spec.end_sec.is_finite()) || spec.start_sec < 0.0 {
        return Err(bad("the range is not valid"));
    }
    let probe = &source.probe;
    match probe.kind {
        MediaKind::Video => {
            let slack = 2.0 * f64::from(den) / f64::from(num);
            if spec.end_sec <= spec.start_sec || spec.end_sec > probe.duration_sec + slack {
                return Err(bad("the range is outside the video"));
            }
        }
        MediaKind::Image => {
            if spec.end_sec < spec.start_sec || spec.end_sec - spec.start_sec > 3600.0 {
                return Err(bad("the length of a still must be 0 to 3600 seconds"));
            }
        }
    }
    let frames = frame_count(spec.start_sec, spec.end_sec, num, den);
    if frames > MAX_FRAMES {
        return Err(bad("too many frames"));
    }
    if f.is_still() && frames != 1 {
        return Err(bad("a single picture holds one frame"));
    }
    let side = spec.decode_max_side.unwrap_or(DEFAULT_DECODE_SIDE);
    if !(64..=4096).contains(&side) {
        return Err(bad("decodeMaxSide must be 64 to 4096"));
    }
    let (dec_w, dec_h) = decode_size(
        probe.width,
        probe.height,
        side,
        probe.kind == MediaKind::Video,
    );
    let audio =
        spec.keep_audio && probe.has_audio && f.can_carry_audio() && probe.kind == MediaKind::Video;
    let partial = {
        let mut s = output_path.as_os_str().to_owned();
        s.push(".part");
        PathBuf::from(s)
    };
    if f != ExportFormat::PngSequence && ext_of(output_path) == "part" {
        return Err(bad("the output name cannot end in .part"));
    }
    Ok(Plan {
        format: f,
        layout: spec.layout,
        width: spec.width,
        height: spec.height,
        fps_num: num,
        fps_den: den,
        start_sec: if probe.kind == MediaKind::Image {
            0.0
        } else {
            spec.start_sec
        },
        frames,
        kind: probe.kind,
        src_path: source.path.clone(),
        dec_w,
        dec_h,
        audio,
        alpha: match f {
            ExportFormat::Png => spec.alpha.unwrap_or(true),
            other => other.has_alpha(),
        },
        final_path: output_path.to_path_buf(),
        partial,
    })
}

// ---- ffmpeg arguments ----

fn s(items: &[&str]) -> Vec<String> {
    items.iter().map(|i| (*i).to_owned()).collect()
}

fn rate(plan: &Plan) -> String {
    if plan.fps_den == 1 {
        plan.fps_num.to_string()
    } else {
        format!("{}/{}", plan.fps_num, plan.fps_den)
    }
}

/// ffmpeg #1: the source, scaled to the decode size, at the export frame rate, as raw RGBA frames on
/// stdout. Exactly `frames` of them: the frame-rate filter makes a variable-rate source constant, and
/// the last frame is repeated (at most three times) when the source ends a hair early.
pub fn decoder_args(plan: &Plan) -> Vec<String> {
    let mut a = s(&["-hide_banner", "-loglevel", "error", "-nostdin"]);
    let scale = format!("scale={}:{}:flags=area", plan.dec_w, plan.dec_h);
    match plan.kind {
        MediaKind::Video => {
            a.extend(s(&["-protocol_whitelist", "file"]));
            if plan.start_sec > 0.0 {
                a.extend(["-ss".into(), format!("{:.6}", plan.start_sec)]);
            }
            a.push("-i".into());
            a.push(plan.src_path.display().to_string());
            a.extend(s(&["-map", "0:v:0", "-an", "-sn", "-dn", "-vf"]));
            a.push(format!(
                "fps={},{scale},tpad=stop_mode=clone:stop=3",
                rate(plan)
            ));
        }
        MediaKind::Image => {
            a.extend(s(&[
                "-protocol_whitelist",
                "file",
                "-loop",
                "1",
                "-framerate",
            ]));
            a.push(rate(plan));
            a.push("-i".into());
            a.push(plan.src_path.display().to_string());
            a.extend(s(&["-map", "0:v:0", "-an", "-sn", "-dn", "-vf"]));
            a.push(scale);
        }
    }
    a.extend(s(&["-pix_fmt", "rgba", "-frames:v"]));
    a.push(plan.frames.to_string());
    a.extend(s(&["-f", "rawvideo", "pipe:1"]));
    a
}

/// The file ffmpeg #2 writes: the `.part` file, or the pattern inside the `.part` folder.
fn encoder_target(plan: &Plan) -> String {
    if plan.format == ExportFormat::PngSequence {
        let stem = plan
            .final_path
            .file_name()
            .map(|n| n.to_string_lossy().replace('%', "%%"))
            .unwrap_or_default();
        // The whole path is an image2 pattern, so a `%` in a folder name needs escaping as well.
        let dir = plan.partial.display().to_string().replace('%', "%%");
        format!("{dir}{}{stem}_%05d.png", std::path::MAIN_SEPARATOR)
    } else {
        plan.partial.display().to_string()
    }
}

/// ffmpeg #2: raw frames on stdin (+ the audio of the source) to the output format.
pub fn encoder_args(plan: &Plan) -> Vec<String> {
    let mut a = s(&[
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
        "-progress",
        "pipe:1",
        "-nostats",
        "-stats_period",
        "0.25",
        "-f",
        "rawvideo",
        "-pix_fmt",
    ]);
    a.push(
        match plan.layout {
            OutLayout::Rgba => "rgba",
            OutLayout::Nv12 => "nv12",
        }
        .into(),
    );
    a.extend([
        "-video_size".into(),
        format!("{}x{}", plan.width, plan.height),
    ]);
    a.extend([
        "-framerate".into(),
        rate(plan),
        "-i".into(),
        "pipe:0".into(),
    ]);
    if plan.audio {
        a.extend(s(&["-protocol_whitelist", "file"]));
        if plan.start_sec > 0.0 {
            a.extend(["-ss".into(), format!("{:.6}", plan.start_sec)]);
        }
        a.extend(["-t".into(), format!("{:.6}", plan.duration_sec())]);
        a.push("-i".into());
        a.push(plan.src_path.display().to_string());
    }
    a.extend(s(&["-map", "0:v:0"]));
    if plan.audio {
        a.extend(s(&["-map", "1:a:0"]));
    }
    let bt709 = [
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
    ];
    match plan.format {
        ExportFormat::Mp4 => {
            a.extend(s(&["-c:v", "libx264", "-preset", "veryfast", "-crf", "17"]));
            if plan.layout == OutLayout::Rgba {
                // RGB input needs an explicit matrix; NV12 from the GPU is already BT.709 limited range.
                a.extend(s(&[
                    "-vf",
                    "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
                ]));
            }
            a.extend(s(&["-pix_fmt", "yuv420p"]));
            a.extend(s(&bt709));
            a.extend(s(&["-color_range", "tv"]));
            if plan.audio {
                a.extend(s(&["-c:a", "aac", "-b:a", "192k"]));
            }
            a.extend(["-t".into(), format!("{:.6}", plan.duration_sec())]);
            a.extend(s(&["-movflags", "+faststart", "-f", "mp4"]));
        }
        ExportFormat::Prores4444 => {
            // `-qscale:v 4` is visually lossless (about 50 dB on glyph pictures) and encodes about
            // three times faster than the encoder's default, which spends 7 MB a frame at 1080p.
            a.extend(s(&[
                "-c:v",
                "prores_ks",
                "-profile:v",
                "4",
                "-qscale:v",
                "4",
                "-vendor",
                "apl0",
            ]));
            a.extend(s(&[
                "-vf",
                "scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le",
                "-pix_fmt",
                "yuva444p10le",
            ]));
            a.extend(s(&bt709));
            a.extend(s(&["-color_range", "tv"]));
            if plan.audio {
                a.extend(s(&["-c:a", "pcm_s16le"]));
            }
            a.extend(["-t".into(), format!("{:.6}", plan.duration_sec())]);
            a.extend(s(&["-f", "mov"]));
        }
        ExportFormat::PngSequence => {
            a.extend(s(&[
                "-c:v",
                "png",
                "-pix_fmt",
                "rgba",
                "-compression_level",
                "3",
            ]));
            a.extend(s(&["-start_number", "1", "-f", "image2"]));
        }
        ExportFormat::Png => {
            // Opaque pictures are stored without an alpha channel (a smaller, plainer file).
            a.extend(s(&[
                "-c:v",
                "png",
                "-pix_fmt",
                if plan.alpha { "rgba" } else { "rgb24" },
                "-compression_level",
                "6",
            ]));
            a.extend(s(&["-frames:v", "1", "-update", "1", "-f", "image2"]));
        }
        ExportFormat::Jpg => {
            // 4:4:4 keeps the colour edges of glyphs sharp; quality 2 is visually lossless.
            a.extend(s(&["-c:v", "mjpeg", "-pix_fmt", "yuvj444p", "-q:v", "2"]));
            a.extend(s(&["-frames:v", "1", "-update", "1", "-f", "image2"]));
        }
        ExportFormat::Gif => {
            // One palette per frame: it streams (a single global palette would need the whole clip
            // held in memory), and a crimson / white / black picture needs few colours anyway.
            a.extend(s(&[
                "-filter_complex",
                "[0:v]split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1:dither=bayer:bayer_scale=4[v]",
                "-map",
                "[v]",
                "-loop",
                "0",
                "-f",
                "gif",
            ]));
            // `-map 0:v:0` above is replaced by the filter output.
            if let Some(pos) = a.iter().position(|x| x == "0:v:0") {
                a.drain(pos - 1..=pos);
            }
        }
    }
    a.push(encoder_target(plan));
    a
}

// ---- partial-file journal ----

/// The output paths of exports in flight, kept so that a crash does not leave a `.part` behind for
/// ever: the next start deletes what is listed (and only that, only names ending in `.part`).
///
/// The list is user data (it names the user's files), so it exists on disk only while an export is
/// in flight: when the last entry is removed the file is deleted, not left behind as `[]`.
#[derive(Default)]
pub struct Journal {
    file: Mutex<Option<PathBuf>>,
    entries: Mutex<Vec<String>>,
}

impl Journal {
    pub fn set_file(&self, path: PathBuf) {
        *lock(&self.file) = Some(path);
    }

    fn save(&self) {
        let Some(path) = lock(&self.file).clone() else {
            return;
        };
        let list = lock(&self.entries).clone();
        if list.is_empty() {
            let _ = std::fs::remove_file(&path);
            return;
        }
        let _ = write_json_atomic(&path, &serde_json::json!(list));
    }

    pub fn add(&self, partial: &Path) {
        lock(&self.entries).push(partial.display().to_string());
        self.save();
    }

    pub fn remove(&self, partial: &Path) {
        let key = partial.display().to_string();
        lock(&self.entries).retain(|e| *e != key);
        self.save();
    }

    /// Deletes every listed leftover and empties the list. Returns how many were removed.
    pub fn sweep(&self) -> usize {
        let Some(path) = lock(&self.file).clone() else {
            return 0;
        };
        let listed: Vec<String> = std::fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        let mut removed = 0;
        for entry in listed {
            let p = PathBuf::from(&entry);
            if p.extension().and_then(|e| e.to_str()) != Some("part") || !p.is_absolute() {
                continue;
            }
            let ok = if p.is_dir() {
                std::fs::remove_dir_all(&p).is_ok()
            } else {
                std::fs::remove_file(&p).is_ok()
            };
            removed += usize::from(ok);
        }
        lock(&self.entries).clear();
        self.save();
        removed
    }
}

// ---- the session ----

fn push_tail(tail: &Mutex<VecDeque<String>>, line: &str) {
    let mut t = lock(tail);
    if t.len() == STDERR_TAIL {
        t.pop_front();
    }
    t.push_back(line.to_owned());
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressMsg {
    pub frame: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Outcome {
    #[serde(rename_all = "camelCase")]
    Done {
        name: String,
        bytes: u64,
        frames: u64,
        took_sec: f64,
    },
    Cancelled,
    Failed {
        code: String,
        message: String,
    },
}

struct Session {
    id: u64,
    plan: Plan,
    name: String,
    ring: Ring,
    rx: Mutex<Option<Receiver<usize>>>,
    free_tx: Mutex<Option<SyncSender<usize>>>,
    pull_seq: Mutex<u64>,
    stdin: Mutex<Option<ChildStdin>>,
    push_seq: Mutex<u64>,
    decoder: Mutex<Option<Child>>,
    encoder: Mutex<Option<Child>>,
    threads: Mutex<Vec<JoinHandle<()>>>,
    progress: Mutex<Progress>,
    enc_err: Mutex<VecDeque<String>>,
    dec_err: Mutex<VecDeque<String>>,
    decoded: AtomicU64,
    pushed: AtomicU64,
    started: Instant,
    cancelled: AtomicBool,
}

impl Session {
    fn pull(&self, seq: u64, release: Option<usize>) -> CmdResult<Option<usize>> {
        let mut next = lock(&self.pull_seq);
        if *next != seq {
            return Err(err(
                "internal",
                format!("pull out of order: expected {}, got {seq}", *next),
            ));
        }
        if let (Some(slot), Some(tx)) = (release, lock(&self.free_tx).as_ref()) {
            let _ = tx.send(slot);
        }
        let frame = lock(&self.rx).as_ref().and_then(|rx| rx.recv().ok());
        *next += 1;
        Ok(frame)
    }

    fn push_slot(&self, seq: u64, slot: usize) -> CmdResult<()> {
        let buf = self
            .ring
            .sink
            .get(slot)
            .ok_or_else(|| err("internal", "bad sink slot"))?;
        let mut next = lock(&self.push_seq);
        if *next != seq {
            return Err(err(
                "internal",
                format!("push out of order: expected {}, got {seq}", *next),
            ));
        }
        if self.pushed.load(Ordering::Relaxed) >= self.plan.frames {
            return Err(err("internal", "more frames than the export has"));
        }
        let mut guard = lock(&self.stdin);
        let stdin = guard
            .as_mut()
            .ok_or_else(|| err("encoder-failed", "the encoder is not accepting frames"))?;
        // Blocks while the pipe is full: this is the back-pressure from the encoder to the page.
        buf.write_to(stdin, self.plan.out_frame_bytes())
            .map_err(|e| err("encoder-failed", format!("the encoder stopped: {e}")))?;
        self.pushed.fetch_add(1, Ordering::Relaxed);
        *next += 1;
        Ok(())
    }

    /// Stops both processes, drops the queues so that no thread stays blocked, reaps and joins.
    fn kill_all(&self) {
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

    fn remove_partial(&self) {
        let p = &self.plan.partial;
        let _ = if p.is_dir() {
            std::fs::remove_dir_all(p)
        } else {
            std::fs::remove_file(p)
        };
    }

    /// Waits for a child without holding its lock the whole time (a cancel must be able to kill it).
    fn wait_child(
        &self,
        which: &Mutex<Option<Child>>,
        limit: Option<Duration>,
    ) -> Option<Option<i32>> {
        let t = Instant::now();
        loop {
            if self.cancelled.load(Ordering::SeqCst) {
                return None;
            }
            let status = lock(which).as_mut().map(Child::try_wait);
            match status {
                Some(Ok(Some(st))) => return Some(st.code()),
                Some(Ok(None)) => {
                    if limit.is_some_and(|l| t.elapsed() >= l) {
                        return None;
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                Some(Err(_)) | None => return Some(None),
            }
        }
    }

    fn tail(tail: &Mutex<VecDeque<String>>) -> String {
        let t = lock(tail);
        t.iter()
            .rev()
            .take(3)
            .rev()
            .cloned()
            .collect::<Vec<_>>()
            .join(" | ")
    }

    fn output_bytes(&self) -> u64 {
        output_bytes(&self.plan.partial)
    }

    fn finish(&self) -> Outcome {
        let plan = &self.plan;
        *lock(&self.stdin) = None; // EOF for the encoder
        let enc = self.wait_child(&self.encoder, None);
        if self.cancelled.load(Ordering::SeqCst) {
            return Outcome::Cancelled;
        }
        // The decoder has delivered every frame it was asked for; give it a moment to exit.
        let _ = self.wait_child(&self.decoder, Some(Duration::from_secs(3)));
        self.kill_all();
        let decoded = self.decoded.load(Ordering::Relaxed);
        let pushed = self.pushed.load(Ordering::Relaxed);
        let enc_ok = enc == Some(Some(0));
        if !enc_ok || pushed != plan.frames {
            let enc_tail = Self::tail(&self.enc_err);
            let dec_tail = Self::tail(&self.dec_err);
            let enc_said_nothing = lock(&self.enc_err).is_empty();
            self.remove_partial();
            // The decoder gave fewer frames than asked for and the encoder has no complaint of its
            // own: the source ended early or could not be read.
            return if decoded < plan.frames && enc_said_nothing {
                Outcome::Failed {
                    code: "source-failed".into(),
                    message: format!(
                        "the source ended or could not be read after {decoded} of {} frames. {dec_tail}",
                        plan.frames
                    ),
                }
            } else {
                classify_encoder_failure(&enc_tail, &dec_tail, decoded, plan.frames)
            };
        }
        // Every frame was encoded: publish.
        let bytes = self.output_bytes();
        match publish(&plan.partial, &plan.final_path) {
            Ok(()) => Outcome::Done {
                name: self.name.clone(),
                bytes,
                frames: plan.frames,
                took_sec: self.started.elapsed().as_secs_f64(),
            },
            Err(e) => {
                self.remove_partial();
                Outcome::Failed {
                    code: "output-locked".into(),
                    message: e,
                }
            }
        }
    }
}

/// Turns what ffmpeg said into a code for the screen.
pub fn classify_encoder_failure(
    enc_tail: &str,
    dec_tail: &str,
    decoded: u64,
    frames: u64,
) -> Outcome {
    let low = enc_tail.to_ascii_lowercase();
    let (code, message) = if low.contains("no space left") || low.contains("not enough space") {
        ("output-failed", format!("the disk is full. {enc_tail}"))
    } else if low.contains("permission denied")
        || low.contains("no such file or directory")
        || low.contains("invalid argument")
        || low.contains("i/o error")
    {
        (
            "output-failed",
            format!("the output could not be written. {enc_tail}"),
        )
    } else if decoded < frames && !dec_tail.is_empty() {
        (
            "source-failed",
            format!("the source could not be read. {dec_tail}"),
        )
    } else {
        ("encoder-failed", format!("the encoder failed. {enc_tail}"))
    };
    Outcome::Failed {
        code: code.into(),
        message,
    }
}

/// Renames the `.part` file (or folder) to its final name, replacing an existing file.
fn publish(partial: &Path, final_path: &Path) -> Result<(), String> {
    if partial.is_dir() && final_path.exists() {
        return Err("a folder with this name appeared during the export".into());
    }
    std::fs::rename(partial, final_path)
        .map_err(|e| format!("the finished file could not be put in place: {e}"))
}

/// Size of a file, or of all files in a folder.
pub fn output_bytes(path: &Path) -> u64 {
    match std::fs::metadata(path) {
        Ok(m) if m.is_dir() => std::fs::read_dir(path)
            .map(|rd| {
                rd.flatten()
                    .filter_map(|e| e.metadata().ok())
                    .map(|m| m.len())
                    .sum()
            })
            .unwrap_or(0),
        Ok(m) => m.len(),
        Err(_) => 0,
    }
}

// ---- state ----

#[derive(Default)]
pub struct ExportState {
    session: Mutex<Option<Arc<Session>>>,
    busy: AtomicBool,
    counter: AtomicU64,
    pub journal: Journal,
}

/// Holds the "an export is running" flag; dropping it without `keep` gives the flag back.
struct Claim<'a> {
    state: &'a ExportState,
    kept: bool,
}

impl Claim<'_> {
    fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        if !self.kept {
            self.state.busy.store(false, Ordering::SeqCst);
        }
    }
}

impl ExportState {
    fn claim(&self) -> CmdResult<Claim<'_>> {
        self.busy
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| err("busy", "an export is already running"))?;
        Ok(Claim {
            state: self,
            kept: false,
        })
    }

    fn session(&self, id: u64) -> CmdResult<Arc<Session>> {
        lock(&self.session)
            .clone()
            .filter(|s| s.id == id)
            .ok_or_else(|| err("internal", "no such export"))
    }

    /// Removes session `id` if it is the current one and frees the "running" flag.
    fn end(&self, id: u64) -> Option<Arc<Session>> {
        let mut slot = lock(&self.session);
        if slot.as_ref().is_some_and(|s| s.id == id) {
            let s = slot.take();
            self.busy.store(false, Ordering::SeqCst);
            s
        } else {
            None
        }
    }
}

/// An export is in flight (started and not yet finished or cancelled).
pub fn is_running(app: &AppHandle) -> bool {
    app.state::<ExportState>().busy.load(Ordering::SeqCst)
}

/// Called at exit: kills a running export and removes its partial output.
pub fn cleanup(app: &AppHandle) {
    let state = app.state::<ExportState>();
    let taken = lock(&state.session).take();
    if let Some(s) = taken {
        s.cancelled.store(true, Ordering::SeqCst);
        s.kill_all();
        s.remove_partial();
        state.journal.remove(&s.plan.partial);
    }
}

/// Sets the journal file and deletes the partial outputs of an export that did not end cleanly.
pub fn sweep_stale(app: &AppHandle, journal_file: PathBuf) {
    let state = app.state::<ExportState>();
    state.journal.set_file(journal_file);
    state.journal.sweep();
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInfo {
    pub session: u64,
    pub frames: u64,
    pub fps_num: u32,
    pub fps_den: u32,
    pub dec_width: u32,
    pub dec_height: u32,
    pub src_slots: usize,
    pub sink_slots: usize,
    pub src_bytes: usize,
    pub out_bytes: usize,
    pub audio: bool,
    pub name: String,
}

fn spawn_session(
    app: &AppHandle,
    window: &WebviewWindow,
    plan: Plan,
    name: String,
    on_progress: Channel<ProgressMsg>,
    session_id: u64,
) -> CmdResult<Arc<Session>> {
    let ffmpeg = app.state::<FfmpegManager>();
    let layout = vec![
        ("src", plan.src_slots(), plan.src_frame_bytes()),
        ("sink", SINK_SLOTS, plan.out_frame_bytes()),
    ];
    // The buffers are created on the webview's thread; wait for them off the async runtime.
    let rx = create_ring_for(window, session_id, layout)?;
    let ring = rx.recv_timeout(RING_TIMEOUT).map_err(|e| {
        err(
            "shared-memory",
            format!("the shared buffers were not created: {e}"),
        )
    })??;

    let mut decoder = ffmpeg.spawn_piped(&decoder_args(&plan), Stdio::null(), Stdio::piped())?;
    let mut encoder = match ffmpeg.spawn_piped(&encoder_args(&plan), Stdio::piped(), Stdio::piped())
    {
        Ok(c) => c,
        Err(e) => {
            let _ = decoder.kill();
            let _ = decoder.wait();
            return Err(e);
        }
    };
    let dec_out = decoder.stdout.take();
    let dec_err_pipe = decoder.stderr.take();
    let enc_out = encoder.stdout.take();
    let enc_err_pipe = encoder.stderr.take();
    let enc_in = encoder.stdin.take();
    let slots = plan.src_slots();
    let (tx, rx): (SyncSender<usize>, Receiver<usize>) = sync_channel(slots);
    let (free_tx, free_rx): (SyncSender<usize>, Receiver<usize>) = sync_channel(slots);
    for i in 0..slots {
        let _ = free_tx.send(i);
    }
    let session = Arc::new(Session {
        id: session_id,
        plan,
        name,
        ring,
        rx: Mutex::new(Some(rx)),
        free_tx: Mutex::new(Some(free_tx)),
        pull_seq: Mutex::new(0),
        stdin: Mutex::new(enc_in),
        push_seq: Mutex::new(0),
        decoder: Mutex::new(Some(decoder)),
        encoder: Mutex::new(Some(encoder)),
        threads: Mutex::new(Vec::new()),
        progress: Mutex::new(Progress::default()),
        enc_err: Mutex::new(VecDeque::new()),
        dec_err: Mutex::new(VecDeque::new()),
        decoded: AtomicU64::new(0),
        pushed: AtomicU64::new(0),
        started: Instant::now(),
        cancelled: AtomicBool::new(false),
    });

    let mut handles = Vec::new();
    if let Some(mut out) = dec_out {
        let s = Arc::clone(&session);
        let frame_bytes = s.plan.src_frame_bytes();
        handles.push(thread::spawn(move || {
            // Straight from the decoder's pipe into the memory the page sees.
            while let Ok(slot) = free_rx.recv() {
                let Some(buf) = s.ring.src.get(slot) else {
                    break;
                };
                if buf.read_from(&mut out, frame_bytes).is_err() {
                    break;
                }
                s.decoded.fetch_add(1, Ordering::Relaxed);
                if tx.send(slot).is_err() {
                    break;
                }
            }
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
            let mut last_scan = Instant::now() - Duration::from_secs(10);
            let mut bytes = 0u64;
            drain_lines(pipe, |l| {
                let mut p = lock(&s.progress);
                parse_progress_line(&mut p, l);
                if l.starts_with("progress=") {
                    if p.total_size > 0 {
                        bytes = p.total_size;
                    } else if last_scan.elapsed() >= Duration::from_secs(1) {
                        last_scan = Instant::now();
                        bytes = s.output_bytes();
                    }
                    let _ = on_progress.send(ProgressMsg {
                        frame: p.frame,
                        bytes,
                    });
                }
            });
        }));
    }
    *lock(&session.threads) = handles;
    Ok(session)
}

#[tauri::command]
pub async fn convert_start(
    window: WebviewWindow,
    spec: ExportSpecDto,
    on_progress: Channel<ProgressMsg>,
) -> CmdResult<StartInfo> {
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ExportState>();
        let claim = state.claim()?;
        let library = app.state::<Library>();
        let source = library
            .source(&spec.source)
            .ok_or_else(|| err("source-gone", "the source is not open any more"))?;
        let output = library
            .output(&spec.output)
            .ok_or_else(|| err("internal", "unknown output"))?;
        if !source.path.is_file() {
            return Err(err("source-gone", "the source file is not there any more"));
        }
        let plan = plan_export(&spec, &source, &output.path, output.format)?;
        let same = |a: &Path, b: &Path| match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        };
        if same(&plan.final_path, &plan.src_path) || same(&plan.partial, &plan.src_path) {
            return Err(err("output-failed", "the output is the source file"));
        }
        prepare_target(&plan)?;
        state.journal.add(&plan.partial);
        let session_id = state.counter.fetch_add(1, Ordering::Relaxed) + 1;
        let name = output.name.clone();
        let window2 = window.clone();
        let session =
            match spawn_session(&app, &window2, plan.clone(), name, on_progress, session_id) {
                Ok(s) => s,
                Err(e) => {
                    let _ = if plan.partial.is_dir() {
                        std::fs::remove_dir_all(&plan.partial)
                    } else {
                        std::fs::remove_file(&plan.partial)
                    };
                    state.journal.remove(&plan.partial);
                    return Err(e);
                }
            };
        let info = StartInfo {
            session: session_id,
            frames: plan.frames,
            fps_num: plan.fps_num,
            fps_den: plan.fps_den,
            dec_width: plan.dec_w,
            dec_height: plan.dec_h,
            src_slots: plan.src_slots(),
            sink_slots: SINK_SLOTS,
            src_bytes: plan.src_frame_bytes(),
            out_bytes: plan.out_frame_bytes(),
            audio: plan.audio,
            name: session.name.clone(),
        };
        *lock(&state.session) = Some(session);
        claim.keep();
        Ok(info)
    })
    .await
    .map_err(|e| err("internal", format!("start task: {e}")))?
}

/// Makes room for the partial output: removes a stale one, creates the folder of a PNG sequence.
fn prepare_target(plan: &Plan) -> CmdResult<()> {
    let parent = plan
        .final_path
        .parent()
        .ok_or_else(|| err("output-failed", "no folder"))?;
    if !parent.is_dir() {
        return Err(err(
            "output-failed",
            "the output folder is not there any more",
        ));
    }
    if plan.partial.is_dir() {
        std::fs::remove_dir_all(&plan.partial).map_err(|e| {
            err(
                "output-locked",
                format!("a leftover folder could not be removed: {e}"),
            )
        })?;
    } else if plan.partial.exists() {
        std::fs::remove_file(&plan.partial).map_err(|e| {
            err(
                "output-locked",
                format!("a leftover file could not be removed: {e}"),
            )
        })?;
    }
    if plan.format == ExportFormat::PngSequence {
        if plan.final_path.exists() {
            return Err(err(
                "output-failed",
                "a folder with this name already exists",
            ));
        }
        std::fs::create_dir(&plan.partial).map_err(|e| {
            err(
                "output-failed",
                format!("the folder could not be created: {e}"),
            )
        })?;
    } else {
        // Prove the folder is writable before two processes start.
        std::fs::File::create(&plan.partial).map_err(|e| {
            err(
                "output-failed",
                format!("the output could not be created: {e}"),
            )
        })?;
    }
    Ok(())
}

/// The slot of the next decoded source frame, in order; -1 at the end of the stream.
/// `release` hands back a slot the page has finished with.
#[tauri::command]
pub async fn convert_pull(
    state: State<'_, ExportState>,
    session: u64,
    seq: u64,
    release: Option<usize>,
) -> CmdResult<i64> {
    let s = state.session(session)?;
    let frame = tauri::async_runtime::spawn_blocking(move || s.pull(seq, release))
        .await
        .map_err(|e| err("internal", format!("pull task: {e}")))??;
    Ok(frame.and_then(|n| i64::try_from(n).ok()).unwrap_or(-1))
}

/// The page wrote the output frame into sink slot `slot`; returns once the encoder has taken it.
#[tauri::command]
pub async fn convert_push(
    state: State<'_, ExportState>,
    session: u64,
    seq: u64,
    slot: usize,
) -> CmdResult<()> {
    let s = state.session(session)?;
    tauri::async_runtime::spawn_blocking(move || s.push_slot(seq, slot))
        .await
        .map_err(|e| err("internal", format!("push task: {e}")))?
}

/// Closes the encoder input, waits for ffmpeg, publishes the file and reports the outcome.
#[tauri::command]
pub async fn convert_finish(app: AppHandle, session: u64) -> CmdResult<Outcome> {
    let s = app.state::<ExportState>().session(session)?;
    let s2 = Arc::clone(&s);
    let outcome = tauri::async_runtime::spawn_blocking(move || s2.finish())
        .await
        .map_err(|e| err("internal", format!("finish task: {e}")))?;
    let state = app.state::<ExportState>();
    state.journal.remove(&s.plan.partial);
    state.end(session);
    Ok(outcome)
}

/// Cancel: kill both processes, join the threads, delete the partial output. Idempotent.
#[tauri::command]
pub async fn convert_cancel(app: AppHandle) -> CmdResult<()> {
    let state = app.state::<ExportState>();
    let current = lock(&state.session).clone();
    let Some(s) = current else {
        return Ok(());
    };
    s.cancelled.store(true, Ordering::SeqCst);
    let s2 = Arc::clone(&s);
    tauri::async_runtime::spawn_blocking(move || {
        s2.kill_all();
        s2.remove_partial();
    })
    .await
    .map_err(|e| err("internal", format!("cancel task: {e}")))?;
    state.journal.remove(&s.plan.partial);
    state.end(s.id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::Probe;

    fn probe(kind: MediaKind) -> Probe {
        Probe {
            kind,
            width: 1920,
            height: 1080,
            fps: 30.0,
            frames: 300,
            duration_sec: 10.0,
            has_audio: true,
            codec: "h264".into(),
            preview_playable: true,
            mime: "video/mp4",
        }
    }

    fn source(kind: MediaKind) -> SourceEntry {
        SourceEntry::for_test(PathBuf::from(r"C:\media\clip.mp4"), probe(kind))
    }

    fn spec(format: ExportFormat) -> ExportSpecDto {
        ExportSpecDto {
            source: "s".into(),
            output: "o".into(),
            format,
            layout: OutLayout::Rgba,
            width: 1920,
            height: 1080,
            fps: 30.0,
            start_sec: 0.0,
            end_sec: 10.0,
            keep_audio: true,
            decode_max_side: None,
            alpha: None,
        }
    }

    fn plan(format: ExportFormat) -> CmdResult<Plan> {
        let out = match format.extension() {
            Some(e) => format!(r"C:\out\clip.{e}"),
            None => r"C:\out\clip".into(),
        };
        plan_export(
            &spec(format),
            &source(MediaKind::Video),
            Path::new(&out),
            format,
        )
    }

    fn has_pair(a: &[String], x: &str, y: &str) -> bool {
        a.windows(2).any(|w| w[0] == x && w[1] == y)
    }

    #[test]
    fn the_frame_count_is_round_of_duration_times_fps() {
        assert_eq!(frame_count(0.0, 10.0, 30, 1), 300);
        assert_eq!(frame_count(2.5, 7.5, 24, 1), 120);
        assert_eq!(frame_count(0.0, 10.01, 30_000, 1001), 300);
        assert_eq!(frame_count(0.0, 0.0, 30, 1), 1, "a still is one frame");
        assert_eq!(frame_count(0.0, 0.01, 30, 1), 1);
        assert_eq!(frame_count(0.0, 1.0 / 60.0, 30, 1), 1);
    }

    #[test]
    fn frame_rates_are_exact_fractions() {
        assert_eq!(fps_rational(30.0).ok(), Some((30, 1)));
        assert_eq!(fps_rational(29.97).ok(), Some((30_000, 1001)));
        assert_eq!(fps_rational(23.976).ok(), Some((24_000, 1001)));
        assert!(fps_rational(29.0 + 0.5).is_err());
        assert!(fps_rational(0.0).is_err());
        assert!(fps_rational(121.0).is_err());
        assert!(fps_rational(f64::NAN).is_err());
    }

    #[test]
    fn decode_size_keeps_the_shape_and_never_enlarges() {
        assert_eq!(decode_size(1920, 1080, 1280, true), (1280, 720));
        assert_eq!(decode_size(1080, 1920, 1280, true), (720, 1280));
        assert_eq!(decode_size(640, 360, 1280, true), (640, 360));
        assert_eq!(decode_size(3840, 2160, 1280, true), (1280, 720));
        let (w, h) = decode_size(1001, 563, 500, true);
        assert!(w % 2 == 0 && h % 2 == 0);
        assert_eq!(decode_size(1, 1, 1280, true), (2, 2));
        // A picture keeps odd sizes (the preview shows exactly these pixels).
        assert_eq!(decode_size(801, 501, 4096, false), (801, 501));
        assert_eq!(decode_size(8001, 4001, 4096, false).0, 4096);
    }

    #[test]
    fn mp4_arguments() {
        let p = plan(ExportFormat::Mp4).unwrap_or_else(|e| panic!("{e}"));
        let a = encoder_args(&p);
        assert!(has_pair(&a, "-c:v", "libx264"));
        assert!(has_pair(&a, "-pix_fmt", "yuv420p"));
        assert!(has_pair(&a, "-colorspace", "bt709"));
        assert!(has_pair(&a, "-movflags", "+faststart"));
        assert!(has_pair(&a, "-c:a", "aac"));
        assert!(has_pair(&a, "-map", "1:a:0"));
        assert!(has_pair(&a, "-t", "10.000000"));
        assert!(has_pair(&a, "-video_size", "1920x1080"));
        assert_eq!(a.last().map(String::as_str), Some(r"C:\out\clip.mp4.part"));
        assert!(a.contains(&r"C:\media\clip.mp4".to_owned()));
    }

    #[test]
    fn audio_is_trimmed_to_the_range_and_skipped_when_absent_or_unwanted() {
        let mut sp = spec(ExportFormat::Mp4);
        sp.start_sec = 2.0;
        sp.end_sec = 7.0;
        let src = source(MediaKind::Video);
        let p = plan_export(&sp, &src, Path::new(r"C:\o\a.mp4"), ExportFormat::Mp4)
            .unwrap_or_else(|e| panic!("{e}"));
        let a = encoder_args(&p);
        let i = a.iter().position(|x| x == "-ss").unwrap_or(usize::MAX);
        assert_eq!(a.get(i + 1).map(String::as_str), Some("2.000000"));
        assert!(has_pair(&a, "-t", "5.000000"));
        sp.keep_audio = false;
        let p = plan_export(&sp, &src, Path::new(r"C:\o\a.mp4"), ExportFormat::Mp4)
            .unwrap_or_else(|e| panic!("{e}"));
        assert!(!encoder_args(&p).contains(&"-c:a".to_owned()));
        // A source without audio and keepAudio: true is not an error.
        let mut silent = source(MediaKind::Video);
        silent.probe.has_audio = false;
        let p = plan_export(
            &spec(ExportFormat::Mp4),
            &silent,
            Path::new(r"C:\o\a.mp4"),
            ExportFormat::Mp4,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        assert!(!p.audio);
        let a = encoder_args(&p);
        assert!(!a.contains(&"1:a:0".to_owned()) && !a.contains(&"-c:a".to_owned()));
    }

    #[test]
    fn prores_png_and_gif_arguments() {
        let a = encoder_args(&plan(ExportFormat::Prores4444).unwrap_or_else(|e| panic!("{e}")));
        assert!(has_pair(&a, "-c:v", "prores_ks"));
        assert!(has_pair(&a, "-profile:v", "4"));
        assert!(has_pair(&a, "-qscale:v", "4"));
        assert!(has_pair(&a, "-pix_fmt", "yuva444p10le"));
        assert!(has_pair(&a, "-c:a", "pcm_s16le"));
        assert!(has_pair(&a, "-f", "mov"));

        let a = encoder_args(&plan(ExportFormat::PngSequence).unwrap_or_else(|e| panic!("{e}")));
        assert!(has_pair(&a, "-c:v", "png"));
        assert!(has_pair(&a, "-pix_fmt", "rgba"));
        assert!(!a.contains(&"-c:a".to_owned()), "frames carry no audio");
        assert_eq!(
            a.last().map(String::as_str),
            Some(r"C:\out\clip.part\clip_%05d.png")
        );

        let a = encoder_args(&plan(ExportFormat::Gif).unwrap_or_else(|e| panic!("{e}")));
        assert!(a
            .iter()
            .any(|x| x.contains("palettegen") && x.contains("paletteuse")));
        assert!(has_pair(&a, "-loop", "0"));
        assert!(has_pair(&a, "-map", "[v]"));
        assert!(!a.contains(&"0:v:0".to_owned()));
        assert!(!a.contains(&"-c:a".to_owned()));
    }

    fn still_plan(format: ExportFormat, alpha: Option<bool>) -> CmdResult<Plan> {
        let mut sp = spec(format);
        sp.end_sec = 0.0;
        sp.fps = 1.0;
        sp.keep_audio = false;
        sp.alpha = alpha;
        let out = format!(r"C:\out\photo.{}", format.extension().unwrap_or("png"));
        plan_export(&sp, &source(MediaKind::Image), Path::new(&out), format)
    }

    #[test]
    fn a_single_picture_is_one_frame_png_or_jpeg() {
        let p = still_plan(ExportFormat::Png, Some(true)).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!((p.frames, p.src_slots(), p.alpha), (1, 1, true));
        let a = encoder_args(&p);
        assert!(has_pair(&a, "-c:v", "png") && has_pair(&a, "-pix_fmt", "rgba"));
        assert!(has_pair(&a, "-frames:v", "1") && has_pair(&a, "-update", "1"));
        assert!(has_pair(&a, "-f", "image2"));
        assert_eq!(a.last().map(String::as_str), Some(r"C:\out\photo.png.part"));
        // Without transparency the file has no alpha channel.
        let p = still_plan(ExportFormat::Png, Some(false)).unwrap_or_else(|e| panic!("{e}"));
        assert!(!p.alpha && has_pair(&encoder_args(&p), "-pix_fmt", "rgb24"));
        let p = still_plan(ExportFormat::Jpg, None).unwrap_or_else(|e| panic!("{e}"));
        let a = encoder_args(&p);
        assert!(!p.alpha && has_pair(&a, "-c:v", "mjpeg") && has_pair(&a, "-q:v", "2"));
        assert!(
            !a.contains(&"-c:a".to_owned()),
            "a picture carries no audio"
        );
        assert_eq!(a.last().map(String::as_str), Some(r"C:\out\photo.jpg.part"));
        // A clip does not fit in one picture, and a picture needs RGBA frames.
        assert!(plan(ExportFormat::Png).is_err_and(|e| e.starts_with("invalid-spec:")));
        let mut sp = spec(ExportFormat::Jpg);
        sp.end_sec = 0.0;
        sp.layout = OutLayout::Nv12;
        assert!(plan_export(
            &sp,
            &source(MediaKind::Image),
            Path::new(r"C:\o.jpg"),
            ExportFormat::Jpg
        )
        .is_err());
        assert_eq!(ExportFormat::Png.extension(), Some("png"));
        assert_eq!(ExportFormat::Jpg.extension(), Some("jpg"));
    }

    #[test]
    fn a_clip_gets_the_full_ring_of_source_slots() {
        let p = plan(ExportFormat::Mp4).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(p.src_slots(), SRC_SLOTS);
    }

    #[test]
    fn a_percent_sign_in_a_frame_folder_name_is_escaped() {
        let sp = spec(ExportFormat::PngSequence);
        let p = plan_export(
            &sp,
            &source(MediaKind::Video),
            Path::new(r"C:\out\100%"),
            ExportFormat::PngSequence,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        assert!(encoder_args(&p)
            .last()
            .is_some_and(|l| l.contains(r"100%%.part") && l.ends_with(r"100%%_%05d.png")));
    }

    #[test]
    fn nv12_goes_into_an_mp4_only() {
        let mut sp = spec(ExportFormat::Mp4);
        sp.layout = OutLayout::Nv12;
        let p = plan_export(
            &sp,
            &source(MediaKind::Video),
            Path::new(r"C:\o\a.mp4"),
            ExportFormat::Mp4,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(p.out_frame_bytes(), 1920 * 1080 * 3 / 2);
        let a = encoder_args(&p);
        assert!(has_pair(&a, "-pix_fmt", "nv12"));
        assert!(!a.iter().any(|x| x.contains("out_color_matrix")));
        sp.format = ExportFormat::Gif;
        assert!(plan_export(
            &sp,
            &source(MediaKind::Video),
            Path::new(r"C:\o\a.gif"),
            ExportFormat::Gif
        )
        .is_err());
    }

    #[test]
    fn validation_rejects_bad_requests_with_a_code() {
        let src = source(MediaKind::Video);
        let out = Path::new(r"C:\o\a.mp4");
        let check = |edit: &dyn Fn(&mut ExportSpecDto)| {
            let mut sp = spec(ExportFormat::Mp4);
            edit(&mut sp);
            plan_export(&sp, &src, out, ExportFormat::Mp4)
        };
        assert!(check(&|s| s.width = 1919).is_err_and(|e| e.starts_with("invalid-spec:")));
        assert!(check(&|s| s.height = 1081).is_err());
        assert!(check(&|s| s.width = 8).is_err());
        assert!(check(&|s| s.width = 100_000).is_err());
        assert!(check(&|s| s.fps = 0.0).is_err());
        assert!(check(&|s| s.start_sec = -1.0).is_err());
        assert!(check(&|s| s.end_sec = 0.0).is_err());
        assert!(check(&|s| s.end_sec = 11.0).is_err());
        assert!(check(&|s| s.end_sec = f64::NAN).is_err());
        assert!(check(&|s| s.decode_max_side = Some(10)).is_err());
        assert!(check(&|_| ()).is_ok());
        assert!(plan_export(&spec(ExportFormat::Gif), &src, out, ExportFormat::Mp4).is_err());
        let mut gif = spec(ExportFormat::Gif);
        gif.fps = 60.0;
        assert!(plan_export(&gif, &src, Path::new(r"C:\o\a.gif"), ExportFormat::Gif).is_err());
        // Odd sizes are fine where the format allows them.
        let mut odd = spec(ExportFormat::Prores4444);
        odd.width = 1081;
        assert!(plan_export(
            &odd,
            &src,
            Path::new(r"C:\o\a.mov"),
            ExportFormat::Prores4444
        )
        .is_ok());
    }

    #[test]
    fn unknown_fields_in_a_request_are_rejected() {
        let bad = serde_json::from_str::<ExportSpecDto>(
            r#"{"source":"a","output":"b","format":"mp4","layout":"rgba","width":16,"height":16,
            "fps":30,"startSec":0,"endSec":1,"keepAudio":false,"path":"C:/x.mp4"}"#,
        );
        assert!(bad.is_err());
        let ok = serde_json::from_str::<ExportSpecDto>(
            r#"{"source":"a","output":"b","format":"png-sequence","layout":"rgba","width":16,"height":16,
            "fps":30,"startSec":0,"endSec":1,"keepAudio":false}"#,
        );
        assert!(ok.is_ok_and(|s| s.format == ExportFormat::PngSequence));
        assert!(serde_json::from_str::<ExportFormat>("\"avi\"").is_err());
    }

    #[test]
    fn decoder_arguments_make_a_constant_rate_and_never_use_the_network() {
        let a = decoder_args(&plan(ExportFormat::Mp4).unwrap_or_else(|e| panic!("{e}")));
        assert!(has_pair(&a, "-protocol_whitelist", "file"));
        assert!(has_pair(&a, "-frames:v", "300"));
        assert!(has_pair(
            &a,
            "-vf",
            "fps=30,scale=1280:720:flags=area,tpad=stop_mode=clone:stop=3"
        ));
        assert!(!a.contains(&"-ss".to_owned()));
        assert_eq!(a.last().map(String::as_str), Some("pipe:1"));
        let mut sp = spec(ExportFormat::Mp4);
        sp.start_sec = 3.5;
        sp.end_sec = 5.5;
        sp.fps = 29.97;
        let p = plan_export(
            &sp,
            &source(MediaKind::Video),
            Path::new(r"C:\o\a.mp4"),
            ExportFormat::Mp4,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        let a = decoder_args(&p);
        assert!(has_pair(&a, "-ss", "3.500000"));
        assert!(a.iter().any(|x| x.starts_with("fps=30000/1001,")));
        let img = plan_export(
            &{
                let mut s = spec(ExportFormat::Gif);
                s.end_sec = 0.0;
                s
            },
            &source(MediaKind::Image),
            Path::new(r"C:\o\a.gif"),
            ExportFormat::Gif,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(img.frames, 1);
        let a = decoder_args(&img);
        assert!(has_pair(&a, "-loop", "1"));
        assert!(has_pair(&a, "-frames:v", "1"));
        assert!(!img.audio);
    }

    #[test]
    fn page_text_never_reaches_the_arguments_except_as_a_whole_element() {
        // A hostile file name stays one element of the array, never split or interpreted.
        let sp = spec(ExportFormat::Mp4);
        let mut src = source(MediaKind::Video);
        src.path = PathBuf::from(r"C:\x\a b -i evil.mp4 & calc.mp4");
        let p = plan_export(&sp, &src, Path::new(r"C:\o\a.mp4"), ExportFormat::Mp4)
            .unwrap_or_else(|e| panic!("{e}"));
        let a = decoder_args(&p);
        assert_eq!(a.iter().filter(|x| x.contains("evil")).count(), 1);
    }

    #[test]
    fn ffmpeg_failures_get_codes() {
        let full = classify_encoder_failure(
            "av_interleaved_write_frame(): No space left on device",
            "",
            10,
            100,
        );
        assert!(matches!(full, Outcome::Failed { ref code, .. } if code == "output-failed"));
        let gone = classify_encoder_failure(
            "Error opening output: No such file or directory",
            "",
            10,
            100,
        );
        assert!(matches!(gone, Outcome::Failed { ref code, .. } if code == "output-failed"));
        let src = classify_encoder_failure("", "moov atom not found", 10, 100);
        assert!(matches!(src, Outcome::Failed { ref code, .. } if code == "source-failed"));
        let other = classify_encoder_failure("Conversion failed!", "", 100, 100);
        assert!(matches!(other, Outcome::Failed { ref code, .. } if code == "encoder-failed"));
    }

    #[test]
    fn the_journal_sweeps_only_part_leftovers() -> CmdResult<()> {
        let dir = std::env::temp_dir().join(format!("asci-journal-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let leftover = dir.join("a.mp4.part");
        let keep = dir.join("precious.mp4");
        std::fs::write(&leftover, b"x").map_err(|e| e.to_string())?;
        std::fs::write(&keep, b"x").map_err(|e| e.to_string())?;
        let j = Journal::default();
        j.set_file(dir.join("journal.json"));
        j.add(&leftover);
        // A tampered journal must not delete a file that is not a `.part`.
        lock(&j.entries).push(keep.display().to_string());
        j.save();
        let fresh = Journal::default();
        fresh.set_file(dir.join("journal.json"));
        assert_eq!(fresh.sweep(), 1);
        assert!(!leftover.exists() && keep.exists());
        // The list names the user's files: once nothing is in flight it is gone from the disk.
        assert!(!dir.join("journal.json").exists());
        j.add(&leftover);
        assert!(dir.join("journal.json").exists());
        j.remove(&leftover);
        lock(&j.entries).clear();
        j.save();
        assert!(!dir.join("journal.json").exists());
        let _ = std::fs::remove_dir_all(&dir);
        Ok(())
    }
}
