//! Spike-only (cargo feature `spike`): the unattended end-to-end check of the converter backend.
//!
//! `--convert-check <result.json> --convert-check-spec <spec.json>` opens a small window of its own
//! that runs the scenarios of the spec through the real backend (`src/convert/tauri-backend.ts`)
//! and writes the results. The page cannot open dialogs here, so these commands register a source
//! and an output by path; they exist only in a spike build and only accept files inside the temp
//! folder. A default build has none of this.

use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::export::ExportFormat;
use crate::media::{register_path, Library, SourceInfo};
use crate::stats::write_json_atomic;
use crate::util::{lock, CmdResult};

struct Cfg {
    spec: Value,
    result: PathBuf,
}

#[derive(Default)]
pub struct CheckState {
    cfg: Mutex<Option<Cfg>>,
}

fn in_temp(path: &Path) -> CmdResult<PathBuf> {
    let parent = path
        .parent()
        .ok_or("no folder")?
        .canonicalize()
        .map_err(|e| format!("{}: {e}", path.display()))?;
    let temp = std::env::temp_dir()
        .canonicalize()
        .map_err(|e| format!("temp folder: {e}"))?;
    if parent.starts_with(&temp) {
        Ok(parent.join(path.file_name().ok_or("no file name")?))
    } else {
        Err(format!("{} is outside the temp folder", path.display()))
    }
}

pub fn start(app: &AppHandle, result: PathBuf, spec_path: PathBuf) -> CmdResult<()> {
    let text =
        std::fs::read_to_string(&spec_path).map_err(|e| format!("{}: {e}", spec_path.display()))?;
    let spec: Value = serde_json::from_str(&text).map_err(|e| format!("spec: {e}"))?;
    // The screen scenario needs a window of the size of the real launcher.
    let side = |key: &str, default: f64| {
        spec.get("window")
            .and_then(|w| w.get(key))
            .and_then(Value::as_f64)
            .filter(|v| (200.0..=4000.0).contains(v))
            .unwrap_or(default)
    };
    let (width, height) = (side("width", 480.0), side("height", 300.0));
    *lock(&app.state::<CheckState>().cfg) = Some(Cfg { spec, result });
    WebviewWindowBuilder::new(
        app,
        "convert-check",
        WebviewUrl::App("convert-check.html".into()),
    )
    .title("convert check")
    .inner_size(width, height)
    .resizable(false)
    .focused(false)
    .build()
    .map_err(|e| format!("check window: {e}"))?;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.destroy();
    }
    Ok(())
}

#[tauri::command]
pub async fn convcheck_spec(state: State<'_, CheckState>) -> CmdResult<Value> {
    lock(&state.cfg)
        .as_ref()
        .map(|c| c.spec.clone())
        .ok_or_else(|| "no check spec".to_owned())
}

/// Registers a file of the temp folder as a source, exactly as a dialog or a drop would.
#[tauri::command]
pub async fn convcheck_source(app: AppHandle, path: String) -> CmdResult<SourceInfo> {
    let p = in_temp(Path::new(&path))?;
    tauri::async_runtime::spawn_blocking(move || register_path(&app, &p))
        .await
        .map_err(|e| e.to_string())?
}

/// Registers an output path in the temp folder (a folder name for a PNG sequence).
#[tauri::command]
pub async fn convcheck_output(
    library: State<'_, Library>,
    path: String,
    format: ExportFormat,
) -> CmdResult<String> {
    let p = in_temp(Path::new(&path))?;
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(library.add_output(p, format, name))
}

/// Writes raw bytes (a frame the page read back) into the temp folder as `asci-convcheck-<name>.rgba`
/// and returns the path, so that the driving script can compare them with an exported file.
#[tauri::command]
pub async fn convcheck_dump(request: tauri::ipc::Request<'_>) -> CmdResult<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".to_owned());
    };
    let name = request
        .headers()
        .get("x-name")
        .and_then(|v| v.to_str().ok())
        .filter(|n| {
            !n.is_empty()
                && n.len() <= 40
                && n.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
        .ok_or("bad or missing x-name")?;
    let path = std::env::temp_dir().join(format!("asci-convcheck-{name}.rgba"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

#[tauri::command]
pub async fn convcheck_report(
    app: AppHandle,
    state: State<'_, CheckState>,
    result: Value,
    exit: bool,
) -> CmdResult<()> {
    let path = lock(&state.cfg)
        .as_ref()
        .map(|c| c.result.clone())
        .ok_or("no check spec")?;
    write_json_atomic(&path, &result)?;
    if exit {
        app.exit(0);
    }
    Ok(())
}
