//! Aggregate render statistics pushed by the page, plus the optional stats file used by the
//! measurement script. Only aggregate numbers: counts, FPS, sizes. Never input data.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;

use crate::util::{epoch_ms, lock};

/// Mirrors `StatsReport` in `src/ipc.ts`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageReport {
    pub frames: u64,
    pub fps: f64,
    pub low1: f64,
    pub avg_ms: f64,
    pub worst_ms: f64,
    pub window_ms: f64,
    pub visibility: String,
    /// The page stopped its frame loop because nobody can see the window.
    pub paused: bool,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub cols: u32,
    pub rows: u32,
    pub device_pixel_ratio: f64,
    pub gpu: String,
    /// The page's own size in CSS pixels (what the webview really gives it).
    #[serde(default)]
    pub inner_width: u32,
    #[serde(default)]
    pub inner_height: u32,
    /// Wall-clock time (ms since the Unix epoch) of the first drawn frame.
    pub first_frame_epoch_ms: Option<f64>,
}

/// Result of the page's one-off check that every command is reachable over IPC.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProbeReport {
    pub pointer: bool,
    pub audio: bool,
    pub wallpaper: bool,
    pub ffmpeg_unknown_job_rejected: bool,
    /// The library page loaded and listed this many themes (selftest wants at least one).
    pub library_themes: u32,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Stored {
    pub report: PageReport,
}

pub struct StatsStore {
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub process_start_epoch_ms: u64,
    /// The newest report of every window, by label.
    latest: Mutex<HashMap<String, Stored>>,
    probe: Mutex<Option<ProbeReport>>,
}

impl StatsStore {
    pub fn new() -> Self {
        Self {
            process_start_epoch_ms: epoch_ms(),
            latest: Mutex::new(HashMap::new()),
            probe: Mutex::new(None),
        }
    }

    pub fn set(&self, label: &str, report: PageReport) {
        lock(&self.latest).insert(label.to_owned(), Stored { report });
    }

    /// Forgets one window's reports (the window is gone).
    pub fn remove(&self, label: &str) {
        lock(&self.latest).remove(label);
    }

    /// The launcher window's latest report.
    #[cfg(feature = "spike")]
    pub fn latest(&self) -> Option<Stored> {
        self.latest_for("main")
    }

    pub fn latest_for(&self, label: &str) -> Option<Stored> {
        lock(&self.latest).get(label).cloned()
    }

    pub fn set_probe(&self, probe: ProbeReport) {
        *lock(&self.probe) = Some(probe);
    }

    #[cfg(feature = "spike")]
    pub fn probe(&self) -> Option<ProbeReport> {
        lock(&self.probe).clone()
    }

    /// Cold start: process start to the first drawn frame, in milliseconds.
    #[cfg(feature = "spike")]
    pub fn cold_start_ms(&self) -> Option<f64> {
        let stored = self.latest()?;
        let first = stored.report.first_frame_epoch_ms?;
        #[allow(clippy::cast_precision_loss)]
        Some(first - self.process_start_epoch_ms as f64)
    }
}

/// Writes `value` to `path` through a temporary sibling file so a reader never sees half a file.
pub fn write_json_atomic(path: &std::path::Path, value: &serde_json::Value) -> Result<(), String> {
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string(value).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))
}
