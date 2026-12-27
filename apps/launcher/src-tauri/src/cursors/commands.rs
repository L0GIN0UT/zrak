//! What the launcher page may ask about cursor sets. Every argument is checked here.

use serde::Serialize;
use tauri::{AppHandle, State};

use super::raster::Rgb;
use super::sets::{art, Role, Set};
use super::sync::{Config, CursorSync};
use crate::lifecycle;
use crate::settings::SettingsStore;
use crate::util::CmdResult;

/// Sizes a preview may be asked for.
const PREVIEW_SIZES: std::ops::RangeInclusive<u32> = 16..=256;

#[derive(Debug, Serialize)]
pub struct SetView {
    id: &'static str,
    name_key: &'static str,
    builtin: bool,
}

/// The first frame of one cursor, straight alpha, top row first.
#[derive(Debug, Serialize)]
pub struct Preview {
    width: u32,
    height: u32,
    hotspot_x: u32,
    hotspot_y: u32,
    rgba: Vec<u8>,
}

#[tauri::command]
pub fn cursor_sets() -> Vec<SetView> {
    Set::ALL
        .into_iter()
        .map(|s| SetView {
            id: s.id(),
            name_key: s.name_key(),
            builtin: true,
        })
        .collect()
}

fn known_set(id: &str) -> CmdResult<Set> {
    Set::from_id(id).ok_or_else(|| "unknown cursor set".into())
}

fn preview(set: &str, role: &str, size: u32, tint: Rgb) -> CmdResult<Preview> {
    let set = known_set(set)?;
    let role = Role::from_id(role).ok_or("unknown cursor role")?;
    if !PREVIEW_SIZES.contains(&size) {
        return Err("the preview size must be 16..=256".into());
    }
    let art = art(set, role, size, tint);
    let (hotspot_x, hotspot_y) = art.hotspot;
    let first = art
        .frames
        .into_iter()
        .next()
        .ok_or("a cursor without a picture")?;
    Ok(Preview {
        width: size,
        height: size,
        hotspot_x,
        hotspot_y,
        rgba: first.rgba,
    })
}

#[tauri::command]
pub async fn cursor_preview(set: String, role: String, size: u32, tint: Rgb) -> CmdResult<Preview> {
    preview(&set, &role, size, tint)
}

/// Stores a change, hands it to the cursor thread and tells the pages.
fn save(
    app: &AppHandle,
    store: &SettingsStore,
    cursors: &CursorSync,
    change: impl FnOnce(&mut crate::settings::Settings),
) -> CmdResult<()> {
    let saved = store.update(change);
    // Even when the file could not be written the new values are in effect for this session.
    let now = store.get();
    cursors.configure(Config::of(&now));
    lifecycle::emit_all(
        app,
        &serde_json::json!({ "type": "settings", "settings": now }),
    );
    // The running wallpapers tell their colour again, for the tint.
    if now.cursors.enabled {
        lifecycle::emit_all(app, &serde_json::json!({ "type": "accent-ask" }));
    }
    saved.map(|_| ())
}

#[tauri::command]
pub fn cursor_settings_set(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    cursors: State<'_, CursorSync>,
    enabled: bool,
    set: String,
) -> CmdResult<()> {
    let set = known_set(&set)?;
    save(&app, &store, &cursors, |s| {
        s.cursors.enabled = enabled;
        set.id().clone_into(&mut s.cursors.set);
    })
}

/// `set` absent removes the theme's own choice.
#[tauri::command]
pub fn theme_cursor_set(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    cursors: State<'_, CursorSync>,
    theme: String,
    set: Option<String>,
) -> CmdResult<()> {
    if !crate::cli::valid_theme_id(&theme) {
        return Err("not a valid theme id".into());
    }
    let set = set.as_deref().map(known_set).transpose()?;
    save(&app, &store, &cursors, |s| match set {
        Some(set) => {
            s.theme_cursors.insert(theme, set.id().to_owned());
        }
        None => {
            s.theme_cursors.remove(&theme);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preview_is_checked_and_complete() {
        let tint = [1, 2, 3];
        let ok = preview("glyph", "arrow", 48, tint);
        assert!(ok.is_ok_and(|p| {
            p.width == 48 && p.height == 48 && p.rgba.len() == 48 * 48 * 4 && p.hotspot_x < 48
        }));
        assert!(preview("neon", "arrow", 48, tint).is_err());
        assert!(preview("glyph", "pin", 48, tint).is_err());
        assert!(preview("glyph", "arrow", 15, tint).is_err());
        assert!(preview("glyph", "arrow", 257, tint).is_err());
    }

    #[test]
    fn the_list_names_the_three_sets() {
        let ids: Vec<_> = cursor_sets().iter().map(|s| s.id).collect();
        assert_eq!(ids, ["glyph", "blade", "reticle"]);
    }
}
