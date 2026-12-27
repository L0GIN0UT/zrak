//! The user's own photos and videos as library themes.
//!
//! An entry is an id, a display name, the path of the file and the look the user chose. The list
//! lives in the settings file (the only place a path is stored); a page never sees a path: it gets
//! [`OwnView`]s, and for running a theme it asks for a source token (`own_open`), which the
//! preview protocol serves like any other source. Nothing is copied: a moved or deleted file shows
//! up as `missing` and can be relinked or removed.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::media::{self, DialogLabels, Library, SourceInfo};
use crate::settings::SettingsStore;
use crate::util::{lock, CmdResult};

pub const ID_PREFIX: &str = "own-";
/// More than this is not a library, it is a mistake (or a damaged file).
const MAX_ENTRIES: usize = 200;
const MAX_NAME_CHARS: usize = 120;
const MAX_PATH_CHARS: usize = 1024;

const PALETTES: [&str; 5] = ["crimson", "mono", "amber", "source", "custom"];
pub const HUE: std::ops::RangeInclusive<i32> = -180..=180;
pub const SATURATION_MAX: u32 = 200;
pub const STRENGTH_MAX: u32 = 100;
const CHARSETS: [&str; 3] = ["symbols", "extended", "ascii"];
const FITS: [&str; 2] = ["cover", "contain"];
pub const COLS: std::ops::RangeInclusive<u32> = 40..=240;

/// The converter's look, as far as a library theme keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct OwnStyle {
    pub palette: String,
    pub cols: u32,
    pub charset: String,
    pub weight: u32,
    pub fit: String,
    /// Play the video's own sound (off by default).
    pub sound: bool,
    /// Sound volume in percent, 0..=100.
    pub volume: u32,
    /// The three tones and the background of the `custom` palette.
    pub custom: CustomColors,
    /// Hue rotation of the file's own colours in degrees, -180..=180.
    pub hue: i32,
    /// Saturation of the file's own colours in percent, 0..=200 (100 = as in the file).
    pub saturation: u32,
    /// Strength of the reaction links in percent, 0..=100.
    pub strength: u32,
}

/// `#rrggbb` colours of the `custom` palette.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct CustomColors {
    pub dark: String,
    pub mid: String,
    pub light: String,
    pub background: String,
}

impl Default for CustomColors {
    fn default() -> Self {
        Self {
            dark: "#1d4a63".into(),
            mid: "#3ec6e0".into(),
            light: "#eefbff".into(),
            background: "#000000".into(),
        }
    }
}

impl CustomColors {
    fn is_valid(&self) -> bool {
        [&self.dark, &self.mid, &self.light, &self.background]
            .into_iter()
            .all(|c| crate::scheme::is_hex(c))
    }
}

pub const VOLUME_MAX: u32 = 100;

impl Default for OwnStyle {
    fn default() -> Self {
        Self {
            // A new entry shows the file's own colours: it is the user's picture.
            palette: "source".into(),
            cols: 168,
            charset: "symbols".into(),
            weight: 500,
            fit: "cover".into(),
            sound: false,
            volume: 50,
            custom: CustomColors::default(),
            hue: 0,
            saturation: 100,
            strength: STRENGTH_MAX,
        }
    }
}

impl OwnStyle {
    pub fn validate(&self) -> CmdResult<()> {
        let ok = PALETTES.contains(&self.palette.as_str())
            && CHARSETS.contains(&self.charset.as_str())
            && FITS.contains(&self.fit.as_str())
            && COLS.contains(&self.cols)
            && self.volume <= VOLUME_MAX
            && self.custom.is_valid()
            && HUE.contains(&self.hue)
            && self.saturation <= SATURATION_MAX
            && self.strength <= STRENGTH_MAX
            && [400, 500, 600, 700].contains(&self.weight);
        if ok {
            Ok(())
        } else {
            Err("the look has a value the app does not offer".into())
        }
    }
}

/// What a code scene declares in its manifest (never read from the code itself): the inputs it
/// may be given and the grid its card shows. The host sends a scene only the inputs listed here.
pub const REACTS: [&str; 6] = ["pointer", "click", "audio", "typing", "time", "load"];
pub const CODE_COLS_MAX: u32 = 320;
pub const CODE_ROWS_MAX: u32 = 160;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CodeMeta {
    pub reacts: Vec<String>,
    pub cols: u32,
    pub rows: u32,
}

impl Default for CodeMeta {
    fn default() -> Self {
        Self {
            reacts: Vec::new(),
            cols: 120,
            rows: 50,
        }
    }
}

impl CodeMeta {
    pub fn validate(&self) -> CmdResult<()> {
        let mut seen: Vec<&str> = Vec::new();
        for r in &self.reacts {
            if !REACTS.contains(&r.as_str()) || seen.contains(&r.as_str()) {
                return Err("a code theme declares a reaction the app does not offer".into());
            }
            seen.push(r);
        }
        if (1..=CODE_COLS_MAX).contains(&self.cols) && (1..=CODE_ROWS_MAX).contains(&self.rows) {
            Ok(())
        } else {
            Err("a code theme has a grid the app does not offer".into())
        }
    }
}

const MAX_LINKS: usize = 24;
const LINK_SOURCES: [&str; 11] = [
    "pointerX", "pointerY", "click", "sound", "bass", "mid", "treble", "typing", "daylight",
    "load", "battery",
];
const LINK_TARGETS: [&str; 11] = [
    "shiftX",
    "shiftY",
    "zoom",
    "brightness",
    "detail",
    "glitch",
    "tear",
    "split",
    "scan",
    "night",
    "density",
];
const LINK_KEYS: [&str; 6] = ["id", "source", "target", "amount", "smooth", "enabled"];

/// The links a newly added file starts with: the reaction switches that are on by default. The
/// page reads the same file.
fn new_entry_links() -> Vec<serde_json::Value> {
    serde_json::from_str(include_str!("../../src/model/new-entry-links.json")).unwrap_or_default()
}

/// The reaction links of an entry (the page's model, kept as JSON): every field checked here.
pub fn validate_links(links: &[serde_json::Value]) -> CmdResult<()> {
    let bad = || Err("a reaction link has a value the app does not offer".to_string());
    if links.len() > MAX_LINKS {
        return bad();
    }
    let mut ids: Vec<&str> = Vec::new();
    for l in links {
        let Some(o) = l.as_object() else { return bad() };
        if o.len() != LINK_KEYS.len() || !LINK_KEYS.iter().all(|k| o.contains_key(*k)) {
            return bad();
        }
        let text = |k: &str| o.get(k).and_then(|v| v.as_str());
        let num = |k: &str| o.get(k).and_then(|v| v.as_f64());
        let id = text("id").unwrap_or("");
        let id_ok = !id.is_empty()
            && id.len() <= 40
            && id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
        let ok = id_ok
            && !ids.contains(&id)
            && text("source").is_some_and(|s| LINK_SOURCES.contains(&s))
            && text("target").is_some_and(|s| LINK_TARGETS.contains(&s))
            && num("amount").is_some_and(|a| (-1.0..=1.0).contains(&a))
            && num("smooth").is_some_and(|s| (0.0..=3.0).contains(&s))
            && o.get("enabled").is_some_and(|v| v.is_boolean());
        if !ok {
            return bad();
        }
        ids.push(id);
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnEntry {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub style: OwnStyle,
    /// The user's links «event → parameter». `None` = never edited: the page uses its default list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<Vec<serde_json::Value>>,
    /// Set for a code theme: `path` is then the stored `.js` (in the app's own folder), not media.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<CodeMeta>,
    /// Whether the file has an audio track: probed once (on import / relink / the first list after
    /// an upgrade), `None` = not known yet. A relink resets it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio: Option<bool>,
}

impl OwnEntry {
    fn validate(&self) -> CmdResult<()> {
        if !self.id.starts_with(ID_PREFIX) || !crate::cli::valid_theme_id(&self.id) {
            return Err("an own theme has a bad id".into());
        }
        if self.name.chars().count() > MAX_NAME_CHARS {
            return Err("an own theme has a name that is too long".into());
        }
        if self.path.is_empty()
            || self.path.chars().count() > MAX_PATH_CHARS
            || !Path::new(&self.path).is_absolute()
        {
            return Err("an own theme has a bad path".into());
        }
        if let Some(links) = &self.links {
            validate_links(links)?;
        }
        if let Some(code) = &self.code {
            code.validate()?;
        }
        self.style.validate()
    }
}

/// Every entry valid, ids unique, not too many.
pub fn validate_all(list: &[OwnEntry]) -> CmdResult<()> {
    if list.len() > MAX_ENTRIES {
        return Err("too many own themes".into());
    }
    for (i, e) in list.iter().enumerate() {
        e.validate()?;
        if list[..i].iter().any(|o| o.id == e.id) {
            return Err("two own themes share an id".into());
        }
    }
    Ok(())
}

/// Drops entries that would not validate (a hand-edited or damaged file), first one wins on ids.
pub fn keep_valid(list: &mut Vec<OwnEntry>) {
    // Damaged links cost the entry its links (the page falls back to the default list), not the entry.
    for e in list.iter_mut() {
        if e.links
            .as_deref()
            .is_some_and(|l| validate_links(l).is_err())
        {
            e.links = None;
        }
    }
    let mut seen: Vec<String> = Vec::new();
    list.retain(|e| {
        let ok = e.validate().is_ok() && !seen.contains(&e.id);
        if ok {
            seen.push(e.id.clone());
        }
        ok
    });
    list.truncate(MAX_ENTRIES);
}

/// What a page may know about an entry: no path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnView {
    pub id: String,
    pub name: String,
    /// The file is not there any more (moved, deleted, drive gone).
    pub missing: bool,
    pub style: OwnStyle,
    /// `null` = never edited (the page applies its default list).
    pub links: Option<Vec<serde_json::Value>>,
    /// Set for a code theme (its declared reactions and grid).
    pub code: Option<CodeMeta>,
    /// The file has an audio track (`false` while unknown, for a photo and for a code theme).
    pub has_audio: bool,
}

pub(crate) fn view_of(e: &OwnEntry) -> OwnView {
    OwnView {
        id: e.id.clone(),
        name: e.name.clone(),
        missing: !Path::new(&e.path).is_file(),
        style: e.style.clone(),
        links: e.links.clone(),
        code: e.code.clone(),
        has_audio: e.code.is_none() && e.audio == Some(true),
    }
}

/// The last removed entry (so that "Undo" can bring it back to where it was) and the source token
/// each entry runs with (made on first use, kept while the path stays the same).
#[derive(Default)]
pub struct OwnState {
    removed: Mutex<Option<(usize, OwnEntry)>>,
    tokens: Mutex<HashMap<String, (String, SourceInfo)>>,
}

impl OwnState {
    fn forget(&self, library: &Library, id: &str) {
        if let Some((_, info)) = lock(&self.tokens).remove(id) {
            library.release(&info.token);
        }
    }
}

fn views(store: &SettingsStore) -> Vec<OwnView> {
    store.get().own.iter().map(view_of).collect()
}

/// What a page needs to run an own theme: the source (token and preview URL) and the look.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnOpen {
    /// The picture or video; absent for a code theme.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub info: Option<SourceInfo>,
    /// The source text of a code theme (it runs only in the page's sandbox).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<CodeMeta>,
    pub style: OwnStyle,
    pub links: Option<Vec<serde_json::Value>>,
}

/// The list; an entry whose audio track is not known yet (saved before the flag existed, or made by
/// a setup import) is probed once here and the answer kept in the settings.
#[tauri::command]
pub async fn own_list(app: AppHandle) -> Vec<OwnView> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SettingsStore>();
        let unknown: Vec<(String, String)> = store
            .get()
            .own
            .iter()
            .filter(|e| e.audio.is_none() && e.code.is_none() && Path::new(&e.path).is_file())
            .map(|e| (e.id.clone(), e.path.clone()))
            .collect();
        for (id, path) in unknown {
            let Ok((_, _, audio)) = probe_pick(&app, Path::new(&path)) else {
                continue; // no ffprobe or an unreadable file: stays unknown, no sound controls
            };
            let _ = store.update(|s| {
                if let Some(e) = s.own.iter_mut().find(|e| e.id == id && e.path == path) {
                    e.audio = Some(audio);
                }
            });
        }
        views(&store)
    })
    .await
    .unwrap_or_default()
}

/// Checks that the picked file is media and gives its canonical path, a name for the card and
/// whether it has an audio track.
pub(crate) fn probe_pick(app: &AppHandle, picked: &Path) -> CmdResult<(PathBuf, String, bool)> {
    let info = media::register_path(app, picked)?;
    let library = app.state::<Library>();
    let path = library.source(&info.token).map(|e| e.path.clone());
    library.release(&info.token);
    let path = path.ok_or_else(|| media::err("internal", "the file went away"))?;
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let name: String = stem.chars().take(MAX_NAME_CHARS).collect();
    Ok((path, name, info.has_audio))
}

/// What the picker produced: an entry, or a setup file waiting for the user's confirmation.
#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OwnAdded {
    Added { view: OwnView },
    Staged { summary: crate::setup::SetupSummary },
}

/// Native picker, then a new entry (or the existing one when the file is already in the library).
/// A `.zrak` setup file is only checked and described here; `setup_import_confirm` adds it.
#[tauri::command]
pub async fn own_add(
    window: WebviewWindow,
    labels: Option<DialogLabels>,
) -> CmdResult<Option<OwnAdded>> {
    let app = window.app_handle().clone();
    let labels = labels.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(picked) = media::pick_source_path(&window, &labels, &["zrak", "js"]) else {
            return Ok(None);
        };
        if matches!(media::ext_of(&picked).as_str(), "zrak" | "js") {
            // `setup-` marks the code as a setup file's, whose words differ from a picture's.
            return crate::setup::stage(&app, &picked)
                .map(|summary| Some(OwnAdded::Staged { summary }))
                .map_err(|e| format!("setup-{e}"));
        }
        let (path, name, audio) = probe_pick(&app, &picked)?;
        let path = path.to_string_lossy().into_owned();
        let store = app.state::<SettingsStore>();
        if let Some(found) = store.get().own.iter().find(|e| e.path == path) {
            return Ok(Some(OwnAdded::Added {
                view: view_of(found),
            }));
        }
        let entry = OwnEntry {
            id: format!("{ID_PREFIX}{}", &media::new_token()[..12]),
            name,
            path,
            style: OwnStyle::default(),
            links: Some(new_entry_links()),
            code: None,
            audio: Some(audio),
        };
        let view = view_of(&entry);
        store.update(|s| s.own.push(entry))?;
        Ok(Some(OwnAdded::Added { view }))
    })
    .await
    .map_err(|e| media::err("internal", e))?
}

/// Picks another file for an entry whose file is gone; the name and the look stay.
#[tauri::command]
pub async fn own_relink(
    window: WebviewWindow,
    id: String,
    labels: Option<DialogLabels>,
) -> CmdResult<Option<OwnView>> {
    let app = window.app_handle().clone();
    let labels = labels.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SettingsStore>();
        if store
            .get()
            .own
            .iter()
            .any(|e| e.id == id && e.code.is_some())
        {
            return Err(media::err(
                "unsupported",
                "a code theme has no picture to find",
            ));
        }
        let Some(picked) = media::pick_source_path(&window, &labels, &[]) else {
            return Ok(None);
        };
        let (path, _, audio) = probe_pick(&app, &picked)?;
        let path = path.to_string_lossy().into_owned();
        let next = store.update(|s| {
            if let Some(e) = s.own.iter_mut().find(|e| e.id == id) {
                e.path = path;
                e.audio = Some(audio);
            }
        })?;
        app.state::<OwnState>().forget(&app.state::<Library>(), &id);
        Ok(next.own.iter().find(|e| e.id == id).map(view_of))
    })
    .await
    .map_err(|e| media::err("internal", e))?
}

/// Gives a card another name; the file on disk keeps its own.
#[tauri::command]
pub fn own_rename(
    store: State<'_, SettingsStore>,
    id: String,
    name: String,
) -> CmdResult<Vec<OwnView>> {
    let name = clean_name(&name)?;
    store.update(|s| {
        if let Some(e) = s.own.iter_mut().find(|e| e.id == id) {
            e.name = name;
        }
    })?;
    Ok(views(&store))
}

/// A card name typed by the user: trimmed, not empty, one line, not too long.
fn clean_name(name: &str) -> CmdResult<String> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > MAX_NAME_CHARS
        || name.chars().any(char::is_control)
    {
        return Err("an own theme has a bad name".into());
    }
    Ok(name.to_owned())
}

#[tauri::command]
pub fn own_remove(
    store: State<'_, SettingsStore>,
    state: State<'_, OwnState>,
    library: State<'_, Library>,
    id: String,
) -> CmdResult<Vec<OwnView>> {
    let mut taken = None;
    store.update(|s| {
        if let Some(at) = s.own.iter().position(|e| e.id == id) {
            taken = Some((at, s.own.remove(at)));
        }
    })?;
    if taken.is_some() {
        *lock(&state.removed) = taken;
        state.forget(&library, &id);
    }
    Ok(views(&store))
}

/// Puts the last removed entry back where it was.
#[tauri::command]
pub fn own_undo_remove(
    store: State<'_, SettingsStore>,
    state: State<'_, OwnState>,
) -> CmdResult<Vec<OwnView>> {
    if let Some((at, entry)) = lock(&state.removed).take() {
        store.update(|s| {
            if !s.own.iter().any(|e| e.id == entry.id) {
                s.own.insert(at.min(s.own.len()), entry);
            }
        })?;
    }
    Ok(views(&store))
}

#[tauri::command]
pub fn own_style_set(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    id: String,
    style: OwnStyle,
) -> CmdResult<()> {
    style.validate()?;
    let (sound, volume) = (style.sound, style.volume);
    let look = style.clone();
    store.update(|s| {
        if let Some(e) = s.own.iter_mut().find(|e| e.id == id) {
            e.style = style;
        }
    })?;
    // Theme windows and wallpapers take the new look without being restarted.
    crate::lifecycle::emit_all(
        &app,
        &serde_json::json!({ "type": "own-look", "entry": id, "style": look }),
    );
    // Running views change their sound at once, without restarting the video.
    crate::lifecycle::emit_all(
        &app,
        &serde_json::json!({ "type": "own-sound", "entry": id, "sound": sound, "volume": volume }),
    );
    Ok(())
}

/// Which view plays an entry's own sound. Every view that wants to play claims the entry; exactly
/// one claim is audible: the first claim made by a theme window or wallpaper, else the first claim
/// of the launcher window (its preview gives way to anything that runs). A holder is
/// `<window label>#<view number>`.
#[derive(Default)]
pub struct SoundClaims {
    list: Mutex<Vec<(String, String)>>,
}

const LAUNCHER_LABEL: &str = "main";

/// The audible holder among `holders` (in claim order): the first one outside the launcher
/// window, else the first one.
pub fn pick_sound_owner(holders: &[&str]) -> Option<String> {
    let outside = |h: &&str| h.split('#').next() != Some(LAUNCHER_LABEL);
    holders
        .iter()
        .find(|h| outside(h))
        .or_else(|| holders.first())
        .map(|h| (*h).to_owned())
}

impl SoundClaims {
    fn owner_of(list: &[(String, String)], entry: &str) -> Option<String> {
        let holders: Vec<&str> = list
            .iter()
            .filter(|(e, _)| e == entry)
            .map(|(_, h)| h.as_str())
            .collect();
        pick_sound_owner(&holders)
    }

    /// Adds a claim (once); returns the entry's owner afterwards.
    pub fn claim(&self, entry: &str, holder: &str) -> Option<String> {
        let mut list = lock(&self.list);
        if !list.iter().any(|(e, h)| e == entry && h == holder) {
            list.push((entry.to_owned(), holder.to_owned()));
        }
        Self::owner_of(&list, entry)
    }

    /// Drops the claims matching `matches`; returns the entries that lost one.
    fn drop_where(&self, matches: impl Fn(&str) -> bool) -> Vec<String> {
        let mut list = lock(&self.list);
        let mut touched: Vec<String> = Vec::new();
        list.retain(|(e, h)| {
            let hit = matches(h);
            if hit && !touched.contains(e) {
                touched.push(e.clone());
            }
            !hit
        });
        touched
    }

    pub fn owner(&self, entry: &str) -> Option<String> {
        Self::owner_of(&lock(&self.list), entry)
    }
}

fn tell_sound_owner(app: &AppHandle, entry: &str) {
    let owner = app.state::<SoundClaims>().owner(entry);
    crate::lifecycle::emit_all(
        app,
        &serde_json::json!({ "type": "sound-owner", "entry": entry, "owner": owner }),
    );
}

/// A window is gone (stopped or closed): its claims go with it and another view may take over.
pub fn sound_release_window(app: &AppHandle, label: &str) {
    let prefix = format!("{label}#");
    let touched = app
        .state::<SoundClaims>()
        .drop_where(|h| h.starts_with(&prefix));
    for entry in touched {
        tell_sound_owner(app, &entry);
    }
}

/// The page's view `view` wants to play the sound of `entry`. Answers its holder id; the owner
/// follows as a `sound-owner` event (to every page).
#[tauri::command]
pub fn sound_claim(window: WebviewWindow, view: u32, entry: String) -> CmdResult<String> {
    if !entry.starts_with(ID_PREFIX) || !crate::cli::valid_theme_id(&entry) {
        return Err("not an own theme".into());
    }
    let app = window.app_handle();
    let holder = format!("{}#{view}", window.label());
    app.state::<SoundClaims>().claim(&entry, &holder);
    tell_sound_owner(app, &entry);
    Ok(holder)
}

/// The view stops playing (switch off, entry changed, view closed).
#[tauri::command]
pub fn sound_release(window: WebviewWindow, view: u32) {
    let app = window.app_handle();
    let holder = format!("{}#{view}", window.label());
    let touched = app.state::<SoundClaims>().drop_where(|h| h == holder);
    for entry in touched {
        tell_sound_owner(app, &entry);
    }
}

/// Saves the links of an entry (the page's list, checked here field by field).
#[tauri::command]
pub fn own_links_set(
    store: State<'_, SettingsStore>,
    id: String,
    links: Vec<serde_json::Value>,
) -> CmdResult<()> {
    validate_links(&links)?;
    store.update(|s| {
        if let Some(e) = s.own.iter_mut().find(|e| e.id == id) {
            e.links = Some(links);
        }
    })?;
    Ok(())
}

/// The source token of an entry, made from the stored path (kept while the path stays the same;
/// the preview protocol serves it to every page). The page never holds the path.
#[tauri::command]
pub async fn own_open(
    app: AppHandle,
    store: State<'_, SettingsStore>,
    id: String,
) -> CmdResult<OwnOpen> {
    let entry = store
        .get()
        .own
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| media::err("source-gone", "this theme is not in the library"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<OwnState>();
        let library = app.state::<Library>();
        let path = Path::new(&entry.path);
        if let Some(code) = &entry.code {
            // A code theme: the text goes to the page, which only ever runs it in its sandbox.
            let source = crate::setup::read_code_file(path)?;
            return Ok(OwnOpen {
                info: None,
                code_source: Some(source),
                code: Some(code.clone()),
                style: entry.style,
                links: entry.links,
            });
        }
        // One open at a time: two quick calls for one entry must not make two tokens.
        let mut tokens = lock(&state.tokens);
        if !path.is_file() {
            if let Some((_, info)) = tokens.remove(&entry.id) {
                library.release(&info.token);
            }
            return Err(media::err(
                "source-gone",
                "the file does not exist any more",
            ));
        }
        if let Some((cached, info)) = tokens.get(&entry.id) {
            if *cached == entry.path {
                return Ok(OwnOpen {
                    info: Some(info.clone()),
                    code_source: None,
                    code: None,
                    style: entry.style,
                    links: entry.links,
                });
            }
        }
        // A shared player runs without ffmpeg on the recipient's PC: it knows the file by its
        // first bytes (the setup was checked when it was read) instead of probing it.
        let info = if crate::player::is_active(&app) {
            register_sniffed(&app, path)?
        } else {
            media::register_path_as(&app, path, true)?
        };
        if let Some((_, old)) = tokens.insert(entry.id.clone(), (entry.path, info.clone())) {
            library.release(&old.token);
        }
        Ok(OwnOpen {
            info: Some(info),
            code_source: None,
            code: None,
            style: entry.style,
            links: entry.links,
        })
    })
    .await
    .map_err(|e| media::err("internal", e))?
}

/// Registers a media file the player extracted itself, without ffprobe. The page's own player
/// reads the real size; the numbers here are only placeholders.
fn register_sniffed(app: &AppHandle, path: &Path) -> CmdResult<SourceInfo> {
    let mut head = [0u8; 16];
    let n = std::fs::File::open(path)
        .and_then(|mut f| std::io::Read::read(&mut f, &mut head))
        .map_err(|_| media::err("unreadable", "the file cannot be read"))?;
    let s = crate::setup::sniff(&head[..n])
        .ok_or_else(|| media::err("unsupported", "this file type cannot be shown"))?;
    let probe = media::Probe {
        kind: s.kind,
        width: 0,
        height: 0,
        fps: 0.0,
        frames: 0,
        duration_sec: 0.0,
        has_audio: false,
        codec: String::new(),
        preview_playable: true,
        mime: s.mime,
    };
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(app
        .state::<Library>()
        .add_pinned_source(path.to_path_buf(), &name, probe))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str) -> OwnEntry {
        OwnEntry {
            id: id.into(),
            name: "clip".into(),
            path: if cfg!(windows) {
                r"C:\media\clip.mp4".into()
            } else {
                "/media/clip.mp4".into()
            },
            style: OwnStyle::default(),
            links: None,
            code: None,
            audio: None,
        }
    }

    #[test]
    fn colour_settings_default_for_old_records_and_are_checked() {
        let old: OwnStyle = serde_json::from_str(r#"{"palette":"mono"}"#).unwrap_or_default();
        assert_eq!((old.hue, old.saturation), (0, 100));
        assert_eq!(old.custom, CustomColors::default());
        assert!(old.validate().is_ok());
        let with = |f: &dyn Fn(&mut OwnStyle)| {
            let mut s = OwnStyle {
                palette: "custom".into(),
                ..OwnStyle::default()
            };
            f(&mut s);
            s.validate().is_ok()
        };
        assert!(with(&|_| {}) && with(&|s| s.hue = -180) && with(&|s| s.saturation = 0));
        assert!(!with(&|s| s.hue = 181) && !with(&|s| s.saturation = 201));
        assert!(!with(&|s| s.custom.light = "white".into()));
        assert!(!with(&|s| s.custom.background = "#000".into()));
    }

    #[test]
    fn the_reaction_strength_is_full_for_old_records_and_bounded() {
        let old: OwnStyle = serde_json::from_str(r#"{"palette":"mono"}"#).unwrap_or_default();
        assert_eq!(old.strength, STRENGTH_MAX);
        let with = |strength| {
            OwnStyle {
                strength,
                ..OwnStyle::default()
            }
            .validate()
            .is_ok()
        };
        assert!(with(0) && with(STRENGTH_MAX) && !with(STRENGTH_MAX + 1));
    }

    #[test]
    fn a_new_entry_starts_with_valid_links() {
        let links = new_entry_links();
        assert!(!links.is_empty() && validate_links(&links).is_ok());
    }

    #[test]
    fn a_typed_name_is_trimmed_and_checked() {
        assert!(matches!(clean_name("  Sea  "), Ok(n) if n == "Sea"));
        assert!(clean_name("   ").is_err());
        assert!(clean_name("two\nlines").is_err());
        assert!(clean_name(&"a".repeat(MAX_NAME_CHARS + 1)).is_err());
    }

    #[test]
    fn exactly_one_view_is_audible_and_windows_beat_the_launcher() {
        assert_eq!(pick_sound_owner(&[]), None);
        assert_eq!(pick_sound_owner(&["main#1"]).as_deref(), Some("main#1"));
        assert_eq!(
            pick_sound_owner(&["main#1", "wall-2#1", "win-3#1"]).as_deref(),
            Some("wall-2#1")
        );
        let claims = SoundClaims::default();
        assert_eq!(claims.claim("own-a", "main#1").as_deref(), Some("main#1"));
        assert_eq!(
            claims.claim("own-a", "wall-1#1").as_deref(),
            Some("wall-1#1")
        );
        assert_eq!(
            claims.claim("own-a", "wall-1#2").as_deref(),
            Some("wall-1#1")
        );
        // Another entry has its own owner.
        assert_eq!(claims.owner("own-b"), None);
        let touched = claims.drop_where(|h| h.starts_with("wall-1#"));
        assert_eq!(touched, ["own-a"]);
        assert_eq!(claims.owner("own-a").as_deref(), Some("main#1"));
    }

    #[test]
    fn the_look_keeps_sound_off_and_half_volume_by_default() {
        let old: Result<OwnStyle, _> = serde_json::from_str(r#"{"palette":"mono"}"#);
        let old = old.unwrap_or_default();
        assert!(!old.sound && old.volume == 50 && old.validate().is_ok());
        let loud = OwnStyle {
            volume: 101,
            ..OwnStyle::default()
        };
        assert!(loud.validate().is_err());
    }

    fn link(id: &str, source: &str, target: &str) -> serde_json::Value {
        serde_json::json!({
            "id": id, "source": source, "target": target,
            "amount": 0.5, "smooth": 0.3, "enabled": true
        })
    }

    #[test]
    fn links_are_checked_field_by_field() {
        assert!(validate_links(&[link("a", "bass", "zoom"), link("b", "click", "glitch")]).is_ok());
        assert!(validate_links(&[link("a", "bass", "zoom"), link("a", "mid", "zoom")]).is_err());
        assert!(validate_links(&[link("a", "keys", "zoom")]).is_err());
        assert!(validate_links(&[link("A b", "bass", "zoom")]).is_err());
        let mut loud = link("a", "bass", "zoom");
        loud["amount"] = serde_json::json!(4);
        assert!(validate_links(&[loud]).is_err());
        let mut extra = link("a", "bass", "zoom");
        extra["path"] = serde_json::json!("C:\\x");
        assert!(validate_links(&[extra]).is_err());
        let many: Vec<_> = (0..25)
            .map(|i| link(&format!("l{i}"), "bass", "zoom"))
            .collect();
        assert!(validate_links(&many).is_err());
    }

    #[test]
    fn damaged_links_cost_the_links_not_the_entry() {
        let mut e = entry("own-a");
        e.links = Some(vec![link("a", "nope", "zoom")]);
        let mut list = vec![e];
        keep_valid(&mut list);
        assert_eq!(list.len(), 1);
        assert!(list[0].links.is_none());
    }

    #[test]
    fn a_page_never_gets_the_path() {
        let json = serde_json::to_string(&view_of(&entry("own-aabbccddeeff"))).unwrap_or_default();
        assert!(!json.contains("clip.mp4") && json.contains("\"missing\":true"));
    }

    #[test]
    fn a_code_theme_keeps_its_manifest_in_range() {
        let mut e = entry("own-code");
        e.code = Some(CodeMeta {
            reacts: vec!["pointer".into(), "audio".into()],
            ..CodeMeta::default()
        });
        assert!(e.validate().is_ok());
        for bad in [
            CodeMeta {
                reacts: vec!["keys".into()],
                ..CodeMeta::default()
            },
            CodeMeta {
                reacts: vec!["audio".into(), "audio".into()],
                ..CodeMeta::default()
            },
            CodeMeta {
                cols: 0,
                ..CodeMeta::default()
            },
            CodeMeta {
                cols: CODE_COLS_MAX + 1,
                ..CodeMeta::default()
            },
            CodeMeta {
                rows: CODE_ROWS_MAX + 1,
                ..CodeMeta::default()
            },
        ] {
            e.code = Some(bad);
            assert!(e.validate().is_err());
        }
        let json = serde_json::to_string(&view_of(&entry("own-aabbccddeeff"))).unwrap_or_default();
        assert!(json.contains("\"code\":null"));
    }

    #[test]
    fn bad_entries_are_refused_or_dropped() {
        assert!(entry("eye").validate().is_err());
        assert!(entry("own-A").validate().is_err());
        let mut relative = entry("own-a");
        relative.path = "clip.mp4".into();
        assert!(relative.validate().is_err());
        let mut odd = entry("own-b");
        odd.style.cols = 9;
        assert!(odd.validate().is_err());
        let mut list = vec![
            entry("own-a"),
            entry("own-a"),
            relative,
            odd,
            entry("own-c"),
        ];
        keep_valid(&mut list);
        let ids: Vec<_> = list.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, ["own-a", "own-c"]);
        assert!(validate_all(&list).is_ok());
    }
}
