//! Updates, inert until a release has an endpoint and a signing key.
//!
//! The code path exists but does nothing on its own: the real updater is only compiled with the
//! cargo feature `updater` and only registered when `tauri.conf.json` has `plugins.updater` with a
//! public key and at least one endpoint (see `docs/release.md`). Without them every command
//! answers `inert` and no network access is ever made. The page never talks to the plugin; it only
//! calls the three commands below.

use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

use crate::settings::SettingsStore;
use crate::util::{lock, CmdResult};

/// The version the start-up check found (if any), so Settings can offer it without asking again.
#[derive(Default)]
pub struct Found(Mutex<Option<String>>);

/// What the page needs to draw the update row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterInfo {
    /// `inert` (no endpoint or key yet), `idle`, `latest`, `available` or `failed`.
    pub state: &'static str,
    /// Version of this build.
    pub current: String,
    /// Version offered, when `state` is `available`.
    pub available: Option<String>,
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

fn info(app: &AppHandle, state: &'static str, available: Option<String>) -> UpdaterInfo {
    UpdaterInfo {
        state,
        current: current(app),
        available,
    }
}

#[cfg(feature = "updater")]
mod live {
    use super::{info, UpdaterInfo};
    use tauri::AppHandle;
    use tauri_plugin_updater::UpdaterExt;

    async fn offered(app: &AppHandle) -> Result<Option<String>, String> {
        let updater = app.updater().map_err(|e| e.to_string())?;
        let found = updater.check().await.map_err(|e| e.to_string())?;
        Ok(found.map(|u| u.version))
    }

    /// Asks the endpoint for a version newer than this build.
    pub async fn check(app: &AppHandle) -> UpdaterInfo {
        match offered(app).await {
            Ok(Some(version)) => info(app, "available", Some(version)),
            Ok(None) => info(app, "latest", None),
            Err(e) => {
                eprintln!("zrak: update check failed: {e}");
                info(app, "failed", None)
            }
        }
    }

    /// Downloads, verifies the signature and runs the installer. On Windows the app quits itself
    /// before the installer runs. A failed download or signature leaves the installed version alone.
    pub async fn install(app: &AppHandle) -> Result<(), String> {
        let updater = app.updater().map_err(|e| e.to_string())?;
        let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
            return Err("no update".into());
        };
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|e| {
                eprintln!("zrak: update failed: {e}");
                "update-failed".to_owned()
            })
    }
}

#[cfg(not(feature = "updater"))]
mod live {
    use super::{info, UpdaterInfo};
    use tauri::AppHandle;

    pub async fn check(app: &AppHandle) -> UpdaterInfo {
        info(app, "inert", None)
    }

    pub async fn install(_app: &AppHandle) -> Result<(), String> {
        Err("updates are not compiled into this build".into())
    }
}

/// The state of updates for the page (no network access).
#[tauri::command]
pub fn updater_status(app: AppHandle) -> UpdaterInfo {
    if !enabled(&app) {
        return info(&app, "inert", None);
    }
    match lock(&app.state::<Found>().0).clone() {
        Some(version) => info(&app, "available", Some(version)),
        None => info(&app, "idle", None),
    }
}

/// At start, when updates are switched on and the setting allows it: one quiet check in the
/// background. Does nothing (no thread, no network) otherwise.
pub fn spawn_startup_check(app: &AppHandle) {
    if !enabled(app) || !app.state::<SettingsStore>().get().check_updates {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = live::check(&app).await;
        *lock(&app.state::<Found>().0) = result.available;
    });
}

/// Asks the endpoint whether a newer version exists. `inert` without an endpoint and key.
#[tauri::command]
pub async fn updater_check(app: AppHandle) -> CmdResult<UpdaterInfo> {
    if !enabled(&app) {
        return Ok(info(&app, "inert", None));
    }
    let result = live::check(&app).await;
    if result.state != "failed" {
        *lock(&app.state::<Found>().0) = result.available.clone();
    }
    Ok(result)
}

/// Installs the offered version. The page offers this only after `updater_check` said `available`.
#[tauri::command]
pub async fn updater_install(app: AppHandle) -> CmdResult<()> {
    if !enabled(&app) {
        return Err("updates are not switched on".into());
    }
    live::install(&app).await
}

#[cfg(test)]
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
}
