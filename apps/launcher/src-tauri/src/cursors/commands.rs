//! What the launcher page may ask about cursor sets. Every argument is checked here.

use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use super::imported::{self, Imported};
use super::pack::{self, Failure, Files};
use super::raster::Rgb;
use super::sets::{art, Role, Set};
use super::sync::{Config, CursorSync};
use crate::lifecycle;
use crate::locale::{self, Text};
use crate::settings::SettingsStore;
use crate::util::CmdResult;

/// Sizes a preview may be asked for.
const PREVIEW_SIZES: std::ops::RangeInclusive<u32> = 16..=256;

#[derive(Debug, Serialize)]
pub struct SetView {
    id: String,
    /// Built-in sets are named by a text key, imported ones by their own name.
    #[serde(skip_serializing_if = "Option::is_none")]
    name_key: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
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

fn sets(library: Option<&Path>) -> Vec<SetView> {
    let builtin = Set::ALL.into_iter().map(|s| SetView {
        id: s.id().to_owned(),
        name_key: Some(s.name_key()),
        name: None,
        builtin: true,
    });
    let own = library.map(imported::list).unwrap_or_default();
    builtin
        .chain(own.into_iter().map(|s| SetView {
            id: s.id,
            name_key: None,
            name: Some(s.name),
            builtin: false,
        }))
        .collect()
}

#[tauri::command]
pub async fn cursor_sets(cursors: State<'_, CursorSync>) -> CmdResult<Vec<SetView>> {
    Ok(sets(cursors.library()))
}

/// The id of a set that exists, built in or imported.
fn known_set(library: Option<&Path>, id: &str) -> CmdResult<String> {
    let known =
        Set::from_id(id).is_some() || library.is_some_and(|l| imported::info(l, id).is_some());
    if known {
        Ok(id.to_owned())
    } else {
        Err("unknown cursor set".into())
    }
}

fn preview(
    library: Option<&Path>,
    set: &str,
    role: &str,
    size: u32,
    tint: Rgb,
) -> CmdResult<Preview> {
    let role = Role::from_id(role).ok_or("unknown cursor role")?;
    if !PREVIEW_SIZES.contains(&size) {
        return Err("the preview size must be 16..=256".into());
    }
    let art = match Set::from_id(set) {
        Some(set) => art(set, role, size, tint),
        None => {
            let library = library.ok_or("unknown cursor set")?;
            let stored =
                imported::load(library, set, role, size).ok_or("this set has no such cursor")?;
            imported::fit(stored, size)
        }
    };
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
pub async fn cursor_preview(
    cursors: State<'_, CursorSync>,
    set: String,
    role: String,
    size: u32,
    tint: Rgb,
) -> CmdResult<Preview> {
    preview(cursors.library(), &set, &role, size, tint)
}

/// The dialog picks a file: an archive is the pack itself, any other file stands for its folder.
fn read_pack(picked: &Path) -> Result<(String, Files), Failure> {
    let zipped = picked
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"));
    let source = if zipped {
        picked
    } else {
        picked.parent().ok_or(Failure::Unreadable)?
    };
    let name = if zipped {
        source.file_stem()
    } else {
        source.file_name()
    };
    let files = if zipped {
        pack::read_zip(source)?
    } else {
        pack::read_folder(source)?
    };
    let name = name.map(|n| n.to_string_lossy().into_owned());
    Ok((name.unwrap_or_default(), files))
}

/// Asks for a downloaded cursor pack and stores it as a new set.
#[tauri::command]
pub async fn cursor_import(window: WebviewWindow) -> CmdResult<Imported> {
    let app = window.app_handle().clone();
    let done = tauri::async_runtime::spawn_blocking(move || {
        let cursors = app.state::<CursorSync>();
        let library = cursors.library().ok_or(Failure::Unreadable)?;
        let picked = rfd::FileDialog::new()
            .set_parent(&window)
            .set_title(locale::text(Text::CursorPackTitle))
            .add_filter(
                locale::text(Text::CursorPackFilter),
                &["zip", "inf", "cur", "ani"],
            )
            .pick_file()
            .ok_or(Failure::Cancelled)?;
        let (name, files) = read_pack(&picked)?;
        imported::import(library, &name, &files)
    })
    .await
    .map_err(|e| crate::media::err("internal", e))?;
    done.map_err(Failure::message)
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
    let set = known_set(cursors.library(), &set)?;
    save(&app, &store, &cursors, |s| {
        s.cursors.enabled = enabled;
        s.cursors.set = set;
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
    let set = set
        .map(|id| known_set(cursors.library(), &id))
        .transpose()?;
    save(&app, &store, &cursors, |s| match set {
        Some(set) => {
            s.theme_cursors.insert(theme, set);
        }
        None => {
            s.theme_cursors.remove(&theme);
        }
    })
}

/// Deletes an imported set; wherever it was chosen the brand set takes its place.
#[tauri::command]
pub fn cursor_remove(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    cursors: State<'_, CursorSync>,
    id: String,
) -> CmdResult<()> {
    let library = cursors.library().ok_or("no imported cursor sets here")?;
    imported::remove(library, &id)?;
    save(&app, &store, &cursors, |s| {
        let brand = Set::Glyph.id();
        if s.cursors.set == id {
            brand.clone_into(&mut s.cursors.set);
        }
        for set in s.theme_cursors.values_mut().filter(|set| **set == id) {
            brand.clone_into(set);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preview_is_checked_and_complete() {
        let tint = [1, 2, 3];
        let ok = preview(None, "glyph", "arrow", 48, tint);
        assert!(ok.is_ok_and(|p| {
            p.width == 48 && p.height == 48 && p.rgba.len() == 48 * 48 * 4 && p.hotspot_x < 48
        }));
        assert!(preview(None, "neon", "arrow", 48, tint).is_err());
        assert!(preview(None, "glyph", "pin", 48, tint).is_err());
        assert!(preview(None, "glyph", "arrow", 15, tint).is_err());
        assert!(preview(None, "glyph", "arrow", 257, tint).is_err());
    }

    #[test]
    fn an_imported_set_is_listed_and_previewed_at_the_asked_size() {
        use crate::cursors::file::cur;
        use crate::cursors::raster::Image;
        let library = std::env::temp_dir().join(format!("zrak-commands-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&library);
        let mut files = Files::default();
        let picture = Image {
            size: 32,
            rgba: vec![255; 32 * 32 * 4],
        };
        files
            .files
            .insert("arrow.cur".into(), cur(&picture, (8, 4)));
        let Ok(done) = imported::import(&library, "Mine", &files) else {
            panic!("not imported");
        };
        let listed = sets(Some(&library));
        assert_eq!(listed.len(), 4);
        assert!(listed[3].id == done.id && !listed[3].builtin);
        assert_eq!(listed[3].name.as_deref(), Some("Mine"));
        assert!(known_set(Some(&library), &done.id).is_ok());
        assert!(known_set(None, &done.id).is_err());
        let shown = preview(Some(&library), &done.id, "arrow", 64, [0; 3]);
        assert!(shown.is_ok_and(|p| p.width == 64 && (p.hotspot_x, p.hotspot_y) == (16, 8)));
        assert!(preview(Some(&library), &done.id, "hand", 64, [0; 3]).is_err());
        let _ = std::fs::remove_dir_all(library);
    }

    #[test]
    fn the_list_names_the_three_sets() {
        let ids: Vec<_> = sets(None).into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["glyph", "blade", "reticle"]);
    }
}
