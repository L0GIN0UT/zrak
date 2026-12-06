//! Finding ffmpeg for the converter. Export needs `ffmpeg` and `ffprobe`; Zrak does not ship them.
//! They are looked for on PATH, or in the folder of an `ffmpeg.exe` the user pointed at through a
//! native dialog owned by this side (the page never sees a path). Every candidate is validated by
//! running `-version` and reading the banner.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{Manager, State, WebviewWindow};

use crate::ffmpeg::FfmpegManager;
use crate::media::err;
use crate::settings::SettingsStore;
use crate::util::CmdResult;

const VERSION_TIMEOUT: Duration = Duration::from_secs(8);
const VERSION_LIMIT: usize = 16 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegInfo {
    /// Both `ffmpeg` and `ffprobe` start and identify themselves.
    pub available: bool,
    /// `path`, `custom` or `none`.
    pub source: &'static str,
    /// The version token of the banner (`7.1.1-essentials_build`), when found.
    pub version: Option<String>,
    /// The user has pointed at an `ffmpeg.exe` (it may not work any more).
    pub custom_set: bool,
}

/// The version token of a `-version` banner for `tool` (`ffmpeg version 7.1 Copyright ...`), or
/// `None` when the text is not that tool's banner. Pure.
pub fn parse_banner(tool: &str, text: &str) -> Option<String> {
    let first = text.lines().next()?.trim_start_matches('\u{feff}').trim();
    let rest = first
        .strip_prefix(tool)?
        .trim_start()
        .strip_prefix("version")?;
    let token = rest.split_whitespace().next()?;
    (token.len() <= 64).then(|| token.to_owned())
}

fn run_version(manager: &FfmpegManager, program: &str) -> Option<String> {
    let args = vec!["-version".to_owned()];
    let (code, out) = manager
        .run_capture(program, &args, VERSION_TIMEOUT, VERSION_LIMIT)
        .ok()?;
    if code != Some(0) {
        return None;
    }
    let tool = if program.to_ascii_lowercase().contains("ffprobe") {
        "ffprobe"
    } else {
        "ffmpeg"
    };
    parse_banner(tool, &String::from_utf8_lossy(&out))
}

/// Checks the pair `ffmpeg` / `ffprobe` as the manager would start them now.
fn probe_pair(manager: &FfmpegManager) -> Option<String> {
    let version = run_version(manager, "ffmpeg")?;
    run_version(manager, "ffprobe")?;
    Some(version)
}

/// What the converter can use right now. A configured `ffmpeg.exe` that no longer works is dropped
/// from memory (the saved path stays, so a moved folder can be pointed at again) when PATH has a
/// working pair.
pub fn detect(manager: &FfmpegManager, custom_set: bool) -> FfmpegInfo {
    let configured = manager.configured();
    if configured.is_some() {
        if let Some(version) = probe_pair(manager) {
            return FfmpegInfo {
                available: true,
                source: "custom",
                version: Some(version),
                custom_set,
            };
        }
        manager.set_configured(None);
    }
    let version = probe_pair(manager);
    if version.is_none() {
        manager.set_configured(configured);
    }
    FfmpegInfo {
        available: version.is_some(),
        source: if version.is_some() { "path" } else { "none" },
        version,
        custom_set,
    }
}

/// Validates a user-chosen `ffmpeg.exe` without changing what the manager uses: it must be a file,
/// `ffprobe.exe` must sit next to it, and both must print their banner. Returns the version.
pub fn validate_candidate(manager: &FfmpegManager, ffmpeg: &Path) -> CmdResult<String> {
    if !ffmpeg.is_absolute() || !ffmpeg.is_file() {
        return Err(err("unreadable", "the file does not exist"));
    }
    let has_exe_name = ffmpeg
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("exe"));
    if !has_exe_name {
        return Err(err("not-ffmpeg", "this is not a program"));
    }
    let probe = ffmpeg
        .parent()
        .map(|d| d.join("ffprobe.exe"))
        .filter(|p| p.is_file())
        .ok_or_else(|| err("no-ffprobe", "ffprobe.exe is not next to this file"))?;
    let path_text = |p: &Path| p.to_string_lossy().into_owned();
    let version = run_version(manager, &path_text(ffmpeg))
        .ok_or_else(|| err("not-ffmpeg", "this file does not report an ffmpeg version"))?;
    run_version(manager, &path_text(&probe))
        .ok_or_else(|| err("not-ffmpeg", "ffprobe.exe does not report a version"))?;
    Ok(version)
}

/// Text of the native dialog (the page translates it).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PickLabels {
    pub title: String,
    pub programs: String,
}

impl Default for PickLabels {
    fn default() -> Self {
        Self {
            title: "ffmpeg.exe".into(),
            programs: "Programs".into(),
        }
    }
}

fn custom_set(store: &SettingsStore) -> bool {
    store.get().ffmpeg_path.is_some()
}

#[tauri::command]
pub async fn ffmpeg_detect(
    app: tauri::AppHandle,
    store: State<'_, SettingsStore>,
) -> CmdResult<FfmpegInfo> {
    let custom = custom_set(&store);
    tauri::async_runtime::spawn_blocking(move || detect(&app.state::<FfmpegManager>(), custom))
        .await
        .map_err(|e| err("internal", e))
}

/// Native file dialog for `ffmpeg.exe`; a valid pick is stored in the settings and used from then
/// on. `Ok(None)` when the dialog was cancelled.
#[tauri::command]
pub async fn ffmpeg_pick_path(
    window: WebviewWindow,
    labels: Option<PickLabels>,
) -> CmdResult<Option<FfmpegInfo>> {
    let app = window.app_handle().clone();
    let labels = labels.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let title: String = labels.title.chars().take(80).collect();
        let programs: String = labels.programs.chars().take(40).collect();
        let Some(picked) = rfd::FileDialog::new()
            .set_parent(&window)
            .set_title(title)
            .add_filter(programs, &["exe"])
            .pick_file()
        else {
            return Ok(None);
        };
        let manager = app.state::<FfmpegManager>();
        validate_candidate(&manager, &picked)?;
        let text = picked.to_string_lossy().into_owned();
        let store = app.state::<SettingsStore>();
        store.update(|s| s.ffmpeg_path = Some(text.clone()))?;
        manager.set_configured(Some(PathBuf::from(&text)));
        Ok(Some(detect(&manager, true)))
    })
    .await
    .map_err(|e| err("internal", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn banners_are_read_for_their_own_tool_only() {
        assert_eq!(
            parse_banner(
                "ffmpeg",
                "ffmpeg version 9.0.2-essentials_build-www.gyan.dev Copyright"
            ),
            Some("9.0.2-essentials_build-www.gyan.dev".into())
        );
        assert_eq!(
            parse_banner("ffprobe", "\u{feff}ffprobe version N-1234-gabc Copyright"),
            Some("N-1234-gabc".into())
        );
        assert_eq!(parse_banner("ffprobe", "ffmpeg version 7.0"), None);
        assert_eq!(
            parse_banner("ffmpeg", "Microsoft Windows [Version 10]"),
            None
        );
        assert_eq!(parse_banner("ffmpeg", ""), None);
    }

    #[test]
    fn a_file_that_is_not_ffmpeg_is_refused_with_a_code() {
        let Ok(manager) = FfmpegManager::new() else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("zrak-ffmpeg-pick-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let txt = dir.join("notes.txt");
        let _ = std::fs::write(&txt, b"x");
        let e = validate_candidate(&manager, &txt).err().unwrap_or_default();
        assert!(e.starts_with("not-ffmpeg:"), "{e}");
        let exe = dir.join("ffmpeg.exe");
        let _ = std::fs::write(&exe, b"x");
        let e = validate_candidate(&manager, &exe).err().unwrap_or_default();
        assert!(e.starts_with("no-ffprobe:"), "{e}");
        let e = validate_candidate(&manager, &dir.join("gone.exe"))
            .err()
            .unwrap_or_default();
        assert!(e.starts_with("unreadable:"), "{e}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
