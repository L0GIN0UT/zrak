//! Updates, inert until a release has an endpoint and a signing key.
//!
//! The code path exists but does nothing on its own: the real updater is only compiled with the
//! cargo feature `updater` and only registered when `tauri.conf.json` has `plugins.updater` with a
//! public key and at least one endpoint (see `docs/release.md`). Without them every command
//! answers `inert` and no network access is ever made. The page never talks to the plugin; it only
//! calls the three commands below (and polls `updater_status` for the download progress).
//!
//! Rules when enabled: nothing is checked or installed while an export runs; a failed check or
//! download changes nothing; if wallpapers were running, a marker file asks the next start to bring
//! them back (the installer restarts the app, but without `--autostart`).

use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

use crate::settings::SettingsStore;
use crate::util::{lock, CmdResult};

/// Release notes are shown as text in Settings; anything longer is cut.
#[cfg_attr(not(feature = "updater"), allow(dead_code))]
const NOTES_LIMIT: usize = 1500;
/// A restart marker older than this is stale (the update did not finish; do not act on it).
const MARKER_MAX_AGE: Duration = Duration::from_secs(15 * 60);
const MARKER_FILE: &str = "resume-after-update";

/// A newer version found by a check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    pub version: String,
    pub notes: Option<String>,
}

/// What the checks found (so Settings can offer it without asking again) and how far the download
/// of the offered installer is.
#[derive(Default)]
pub struct Found {
    offer: Mutex<Option<Offer>>,
    installing: AtomicBool,
    downloaded: AtomicU64,
    total: AtomicU64,
}

/// What the page needs to draw the update row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterInfo {
    /// `inert` (no endpoint or key yet), `idle`, `latest`, `available`, `failed` or `exporting`
    /// (an export is running: nothing is checked or installed until it ends).
    pub state: &'static str,
    /// Version of this build.
    pub current: String,
    /// Version offered, when `state` is `available`.
    pub available: Option<String>,
    /// Release notes of the offered version (plain text, cut to a screenful).
    pub notes: Option<String>,
    /// The installer is being downloaded or run.
    pub installing: bool,
    /// Bytes of the installer received so far, and its size (0 when unknown).
    pub downloaded: u64,
    pub total: u64,
}

/// The notes as the page shows them: trimmed, cut at [`NOTES_LIMIT`] characters, `None` when empty.
#[cfg_attr(not(feature = "updater"), allow(dead_code))]
pub fn clean_notes(raw: Option<&str>) -> Option<String> {
    let text = raw?.trim();
    if text.is_empty() {
        return None;
    }
    let mut out: String = text.chars().take(NOTES_LIMIT).collect();
    if text.chars().count() > NOTES_LIMIT {
        out.push('…');
    }
    Some(out)
}

/// Whether a `plugins.updater` config section is complete enough to switch updates on: a non-empty
/// public key (the key itself, not a path) and at least one non-empty endpoint. Pure.
pub fn config_ready(section: Option<&Value>) -> bool {
    let Some(section) = section else {
        return false;
    };
    let key_ok = section
        .get("pubkey")
        .and_then(Value::as_str)
        .is_some_and(|k| !k.trim().is_empty());
    let endpoints_ok = section
        .get("endpoints")
        .and_then(Value::as_array)
        .is_some_and(|e| {
            !e.is_empty()
                && e.iter()
                    .all(|u| u.as_str().is_some_and(|s| !s.trim().is_empty()))
        });
    key_ok && endpoints_ok
}

/// Whether the config of this build has a complete updater section.
pub fn configured(config: &tauri::Config) -> bool {
    config_ready(config.plugins.0.get("updater"))
}

/// Whether updates are really switched on: compiled in and configured.
fn enabled(app: &AppHandle) -> bool {
    cfg!(feature = "updater") && configured(app.config())
}

fn current(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

fn info(app: &AppHandle, state: &'static str, offer: Option<Offer>) -> UpdaterInfo {
    let found = app.state::<Found>();
    let (available, notes) = match offer {
        Some(o) => (Some(o.version), o.notes),
        None => (None, None),
    };
    UpdaterInfo {
        state,
        current: current(app),
        available,
        notes,
        installing: found.installing.load(Ordering::SeqCst),
        downloaded: found.downloaded.load(Ordering::SeqCst),
        total: found.total.load(Ordering::SeqCst),
    }
}

#[cfg(feature = "updater")]
mod live {
    use super::{clean_notes, info, remove_marker, write_marker, Found, Offer, UpdaterInfo};
    use std::sync::atomic::Ordering;
    use tauri::{AppHandle, Manager};
    use tauri_plugin_updater::UpdaterExt;

    async fn offered(app: &AppHandle) -> Result<Option<Offer>, String> {
        let updater = app.updater().map_err(|e| e.to_string())?;
        let found = updater.check().await.map_err(|e| e.to_string())?;
        Ok(found.map(|u| Offer {
            version: u.version,
            notes: clean_notes(u.body.as_deref()),
        }))
    }

    /// Asks the endpoint for a version newer than this build.
    pub async fn check(app: &AppHandle) -> (UpdaterInfo, Option<Offer>) {
        match offered(app).await {
            Ok(Some(offer)) => (info(app, "available", Some(offer.clone())), Some(offer)),
            Ok(None) => (info(app, "latest", None), None),
            Err(e) => {
                eprintln!("zrak: update check failed: {e}");
                (info(app, "failed", None), None)
            }
        }
    }

    /// Downloads, verifies the signature and runs the installer. On Windows the app quits itself
    /// before the installer runs. A failed download or signature leaves the installed version alone.
    pub async fn install(app: &AppHandle, resume_wallpapers: bool) -> Result<(), String> {
        let found = app.state::<Found>();
        found.downloaded.store(0, Ordering::SeqCst);
        found.total.store(0, Ordering::SeqCst);
        let updater = app.updater().map_err(|e| e.to_string())?;
        let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
            return Err("no update".into());
        };
        if resume_wallpapers {
            write_marker(app);
        }
        let result = update
            .download_and_install(
                |chunk, total| {
                    let found = app.state::<Found>();
                    found.downloaded.fetch_add(chunk as u64, Ordering::SeqCst);
                    found.total.store(total.unwrap_or(0), Ordering::SeqCst);
                },
                || {},
            )
            .await;
        result.map_err(|e| {
            eprintln!("zrak: update failed: {e}");
            remove_marker(app);
            "update-failed".to_owned()
        })
    }
}

#[cfg(not(feature = "updater"))]
mod live {
    use super::{info, Offer, UpdaterInfo};
    use tauri::AppHandle;

    pub async fn check(app: &AppHandle) -> (UpdaterInfo, Option<Offer>) {
        (info(app, "inert", None), None)
    }

    pub async fn install(_app: &AppHandle, _resume_wallpapers: bool) -> Result<(), String> {
        Err("updates are not compiled into this build".into())
    }
}

// ---- restart marker ---------------------------------------------------------------------------

fn marker_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join(MARKER_FILE))
}

#[cfg_attr(not(feature = "updater"), allow(dead_code))]
fn write_marker(app: &AppHandle) {
    if let Some(path) = marker_path(app) {
        let _ = std::fs::create_dir_all(path.parent().unwrap_or(Path::new(".")));
        let _ = std::fs::write(path, b"1");
    }
}

#[cfg_attr(not(feature = "updater"), allow(dead_code))]
fn remove_marker(app: &AppHandle) {
    if let Some(path) = marker_path(app) {
        let _ = std::fs::remove_file(path);
    }
}

/// Reads and deletes the marker; true when it exists and is fresh. Pure over the file system.
pub fn take_marker_at(path: &Path, now: SystemTime) -> bool {
    let fresh = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| now.duration_since(t).ok())
        .is_some_and(|age| age <= MARKER_MAX_AGE);
    let existed = std::fs::remove_file(path).is_ok();
    existed && fresh
}

/// At start: true when the previous run left the marker because an update restarted the app while
/// wallpapers were running (the caller then brings them back).
pub fn take_resume_marker(app: &AppHandle) -> bool {
    marker_path(app).is_some_and(|p| take_marker_at(&p, SystemTime::now()))
}

/// The state of updates for the page (no network access).
#[tauri::command]
pub fn updater_status(app: AppHandle) -> UpdaterInfo {
    if !enabled(&app) {
        return info(&app, "inert", None);
    }
    let offer = lock(&app.state::<Found>().offer).clone();
    match offer {
        Some(o) => info(&app, "available", Some(o)),
        None => info(&app, "idle", None),
    }
}

/// Keeps what a check found and tells the launcher page (it marks its Settings tab while a newer
/// version waits).
fn remember(app: &AppHandle, offer: Option<Offer>) {
    let version = offer.as_ref().map(|o| o.version.clone());
    *lock(&app.state::<Found>().offer) = offer;
    crate::lifecycle::emit_main(
        app,
        &serde_json::json!({ "type": "update-available", "version": version }),
    );
}

/// At start, when updates are switched on and the setting allows it: one quiet check in the
/// background. Does nothing (no thread, no network) otherwise.
pub fn spawn_startup_check(app: &AppHandle) {
    if !enabled(app) || !app.state::<SettingsStore>().get().check_updates {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if crate::export::is_running(&app) {
            return;
        }
        let (result, offer) = live::check(&app).await;
        if result.state != "failed" {
            remember(&app, offer);
        }
    });
}

/// Asks the endpoint whether a newer version exists. `inert` without an endpoint and key,
/// `exporting` while an export runs.
#[tauri::command]
pub async fn updater_check(app: AppHandle) -> CmdResult<UpdaterInfo> {
    if !enabled(&app) {
        return Ok(info(&app, "inert", None));
    }
    if crate::export::is_running(&app) {
        return Ok(info(&app, "exporting", None));
    }
    let (result, offer) = live::check(&app).await;
    if result.state != "failed" {
        remember(&app, offer);
    }
    Ok(result)
}

/// Installs the offered version. The page offers this only after a check said `available`.
#[tauri::command]
pub async fn updater_install(app: AppHandle) -> CmdResult<()> {
    if !enabled(&app) {
        return Err("updates are not switched on".into());
    }
    if crate::export::is_running(&app) {
        return Err("export-running".into());
    }
    let found = app.state::<Found>();
    if found.installing.swap(true, Ordering::SeqCst) {
        return Err("already installing".into());
    }
    let resume = !app
        .state::<SettingsStore>()
        .get()
        .last_wallpapers
        .is_empty();
    let result = live::install(&app, resume).await;
    app.state::<Found>()
        .installing
        .store(false, Ordering::SeqCst);
    result
}

#[cfg(test)]
#[allow(clippy::expect_used)] // a failed set-up step should fail the test loudly
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn updates_stay_inert_until_key_and_endpoint_are_both_present() {
        assert!(!config_ready(None));
        assert!(!config_ready(Some(&json!({}))));
        assert!(!config_ready(Some(&json!({ "pubkey": "abc" }))));
        assert!(!config_ready(Some(
            &json!({ "endpoints": ["https://x/y.json"] })
        )));
        assert!(!config_ready(Some(
            &json!({ "pubkey": "  ", "endpoints": ["https://x/y.json"] })
        )));
        assert!(!config_ready(Some(
            &json!({ "pubkey": "abc", "endpoints": [] })
        )));
        assert!(!config_ready(Some(
            &json!({ "pubkey": "abc", "endpoints": [""] })
        )));
        assert!(config_ready(Some(
            &json!({ "pubkey": "abc", "endpoints": ["https://x/latest.json"] })
        )));
    }

    #[test]
    fn the_committed_config_names_the_github_endpoint_and_stays_inert_without_a_key() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("config");
        let section = conf.pointer("/plugins/updater");
        let endpoint = section
            .and_then(|s| s.pointer("/endpoints/0"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        assert_eq!(
            endpoint,
            "https://github.com/L0GIN0UT/zrak/releases/latest/download/latest.json"
        );
        // The owner pastes the public key later; until then nothing is compiled in or contacted.
        let key = section
            .and_then(|s| s.get("pubkey"))
            .and_then(Value::as_str);
        if key.is_none_or(|k| k.trim().is_empty()) {
            assert!(!config_ready(section));
        }
        assert!(
            conf.pointer("/bundle/createUpdaterArtifacts").is_none(),
            "added by `pnpm release` only for a signed build"
        );
    }

    #[test]
    fn notes_are_trimmed_and_cut_and_empty_ones_are_dropped() {
        assert_eq!(clean_notes(None), None);
        assert_eq!(clean_notes(Some("  \n ")), None);
        assert_eq!(clean_notes(Some(" Fixes. \n")), Some("Fixes.".into()));
        let long = "я".repeat(NOTES_LIMIT + 50);
        let cut = clean_notes(Some(&long)).unwrap_or_default();
        assert_eq!(cut.chars().count(), NOTES_LIMIT + 1);
        assert!(cut.ends_with('…'));
    }

    #[test]
    fn the_restart_marker_is_taken_once_and_only_while_fresh() {
        let dir = std::env::temp_dir().join(format!("zrak-marker-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join(MARKER_FILE);
        assert!(!take_marker_at(&path, SystemTime::now()));
        std::fs::write(&path, b"1").expect("write");
        assert!(take_marker_at(&path, SystemTime::now()));
        assert!(!path.exists());
        assert!(!take_marker_at(&path, SystemTime::now()));
        std::fs::write(&path, b"1").expect("write");
        let later = SystemTime::now() + MARKER_MAX_AGE + Duration::from_secs(60);
        assert!(!take_marker_at(&path, later), "a stale marker is ignored");
        assert!(!path.exists(), "and still removed");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
