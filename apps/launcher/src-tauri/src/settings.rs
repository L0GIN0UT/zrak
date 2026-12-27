//! The app's settings: one small JSON file in the app config directory with a versioned schema.
//!
//! Only preferences live here (which reactions are on, window behaviour, the last theme id).
//! Nothing about user input is ever stored: no typing data, no audio data, no pointer positions.
//! The page may ask for the file's content and replace it; every value is validated here.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;

use crate::own::OwnEntry;
use crate::scheme::ThemeScheme;
use crate::util::{lock, CmdResult};

/// Schema version written to the file. A file with a newer version is not read (defaults are used)
/// so that an older build never misreads a newer layout.
pub const VERSION: u32 = 1;

/// What happens when the launcher window is closed while wallpapers run and the question is off.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CloseAction {
    #[default]
    Tray,
    Quit,
}

/// Whether the Windows accent colour follows the running wallpaper.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SystemAccent {
    /// Windows colours are never touched.
    #[default]
    Off,
    /// The accent colour only.
    Accent,
    /// The accent colour, also shown on the taskbar, Start and title bars.
    All,
}

/// The reaction toggles for all themes: what a theme uses unless it has a choice of its own (see
/// `Settings::theme_reactions`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Reactions {
    pub cursor: bool,
    pub clicks: bool,
    pub audio: bool,
    pub typing: bool,
    /// Time of day (a clock read on the page; nothing else).
    pub time: bool,
    /// Overall CPU / GPU load percentage (no per-process data).
    pub load: bool,
    /// Battery charge in percent (absent on a PC without a battery; nothing else is read).
    pub battery: bool,
    /// Whether the desktop or some application has the foreground: one 0/1 number, never a name.
    pub focus: bool,
    /// 0..=100, 50 = unchanged.
    pub audio_sensitivity: u32,
}

impl Default for Reactions {
    fn default() -> Self {
        Self {
            cursor: true,
            clicks: true,
            // Sound analysis and typing-speed counting start OFF: the user turns them on in the
            // first-run card (or later in the drawer), knowing what they do.
            audio: false,
            typing: false,
            // A clock and a load percentage reveal nothing about what the user does.
            time: true,
            load: true,
            battery: true,
            // Reads which kind of window is in front: off until the user asks for it.
            focus: false,
            audio_sensitivity: 50,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Settings {
    pub version: u32,
    /// Id of the theme that was selected or launched last (not input data).
    pub last_theme: Option<String>,
    /// Interface language (`ru` or `en`); `None` until the page has stored the system's.
    pub language: Option<String>,
    pub reactions: Reactions,
    /// A theme's own reaction choices (key = theme id): only the switches the user set for that
    /// theme; everything else follows `reactions`.
    pub theme_reactions: BTreeMap<String, ReactionsPatch>,
    /// Colour schemes of built-in themes (key = theme id); a theme without one looks as designed.
    #[serde(deserialize_with = "crate::scheme::lenient")]
    pub theme_schemes: BTreeMap<String, ThemeScheme>,
    /// Settings screen: the typing rate may be measured at all (master switch).
    pub typing_allowed: bool,
    /// Settings screen: the sound may be analysed at all (master switch).
    pub audio_allowed: bool,
    /// Wallpapers stop drawing while a full-screen or maximised window covers the desktop.
    pub pause_fullscreen: bool,
    /// Ask what to do when the launcher is closed while wallpapers run.
    pub ask_on_close: bool,
    /// The remembered answer when the question is switched off.
    pub close_action: CloseAction,
    /// The first-run card (what sound and typing analysis do) was dismissed.
    pub first_run_done: bool,
    /// The first-start setup (language, reactions, start with Windows, colours) was finished.
    pub setup_done: bool,
    /// The Windows accent colour follows the running wallpaper (off until the user asks).
    pub system_accent: SystemAccent,
    /// The selection colour of Windows (the frame dragged on the desktop, selected items) follows
    /// the running wallpaper (off until the user asks).
    pub system_selection: bool,
    /// The cursor set applied while a wallpaper runs.
    #[serde(deserialize_with = "or_default")]
    pub cursors: Cursors,
    /// A theme's own cursor set (theme id to set id).
    #[serde(deserialize_with = "or_default")]
    pub theme_cursors: BTreeMap<String, String>,
    /// Frame rate cap of previews, theme windows and wallpapers: 0 = the display's, else 30 or 60.
    pub frame_rate: u32,
    /// On battery, previews, theme windows and wallpapers draw at most 30 frames per second.
    pub battery_fps30: bool,
    /// On battery below this charge (percent) wallpapers are paused; 0 = never.
    pub battery_stop_below: u32,
    /// Which wallpapers ran when the list last changed (theme ids and monitor numbers, nothing
    /// else): `--autostart` brings them back. Not sent to a page.
    #[serde(skip_serializing)]
    pub last_wallpapers: Vec<LastWallpaper>,
    /// Look for a new version when the app starts (inert until the release has an update endpoint).
    pub check_updates: bool,
    /// The `ffmpeg.exe` the user pointed at when none is on PATH. A path: never sent to a page
    /// (`skip_serializing`), written to the file through [`FileForm`].
    #[serde(skip_serializing)]
    pub ffmpeg_path: Option<String>,
    /// Wallpaper zones per monitor (key = 1-based monitor number as text): the layout and a theme
    /// id per zone. Preferences only; every wallpaper page reads its own monitor's entry.
    pub zones: BTreeMap<String, ZoneConfig>,
    /// The user's own photos and videos (paths live here and nowhere else). Never sent to a page:
    /// `skip_serializing` keeps the paths out of every page-facing copy, and the file is written
    /// through [`FileForm`], which adds them back.
    #[serde(skip_serializing)]
    pub own: Vec<OwnEntry>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: VERSION,
            last_theme: None,
            language: None,
            reactions: Reactions::default(),
            theme_reactions: BTreeMap::new(),
            theme_schemes: BTreeMap::new(),
            typing_allowed: true,
            audio_allowed: true,
            pause_fullscreen: true,
            ask_on_close: true,
            close_action: CloseAction::Tray,
            first_run_done: false,
            setup_done: false,
            system_accent: SystemAccent::Off,
            system_selection: false,
            cursors: Cursors::default(),
            theme_cursors: BTreeMap::new(),
            frame_rate: 60,
            battery_fps30: true,
            battery_stop_below: 20,
            last_wallpapers: Vec::new(),
            check_updates: true,
            ffmpeg_path: None,
            zones: BTreeMap::new(),
            own: Vec::new(),
        }
    }
}

/// The layouts a monitor's wallpaper can be split into, as the page names them.
const ZONE_PRESETS: [(&str, usize, usize); 5] = [
    // (preset, zones, splits)
    ("one", 1, 0),
    ("cols", 2, 1),
    ("rows", 2, 1),
    ("main-side", 3, 2),
    ("grid", 4, 2),
];
/// Divider ratios stay inside this range (a tolerance for float round trips).
const SPLIT_RANGE: std::ops::RangeInclusive<f64> = 0.199_999..=0.800_001;
const MAX_ZONE_MONITORS: usize = 16;

/// The layout of one monitor's wallpaper and what runs in each zone (`None` = black).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ZoneConfig {
    pub preset: String,
    pub splits: Vec<f64>,
    pub themes: Vec<Option<String>>,
}

impl ZoneConfig {
    fn validate(&self) -> bool {
        let Some(&(_, zones, splits)) = ZONE_PRESETS.iter().find(|(p, _, _)| *p == self.preset)
        else {
            return false;
        };
        self.splits.len() == splits
            && self.themes.len() == zones
            && self.splits.iter().all(|v| SPLIT_RANGE.contains(v))
            && self
                .themes
                .iter()
                .flatten()
                .all(|id| crate::cli::valid_theme_id(id))
    }
}

/// One wallpaper to bring back at `--autostart`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LastWallpaper {
    pub theme_id: String,
    /// 1-based monitor.
    pub monitor: u32,
}

/// Most wallpapers remembered (one per monitor).
const MAX_LAST_WALLPAPERS: usize = 16;

/// The cursor sets: off until the user asks for them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Cursors {
    pub enabled: bool,
    /// Id of the set used unless a theme names its own.
    pub set: String,
}

impl Default for Cursors {
    fn default() -> Self {
        Self {
            enabled: false,
            set: "glyph".into(),
        }
    }
}

/// An unusable value of a cursor field costs only that field, not the other settings.
fn or_default<'de, D, T>(d: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned + Default,
{
    let value = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// What is written to the settings file: everything a page may see, plus the own-theme entries and
/// the wallpapers to restore.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileForm<'a> {
    #[serde(flatten)]
    settings: &'a Settings,
    own: &'a [OwnEntry],
    last_wallpapers: &'a [LastWallpaper],
    ffmpeg_path: &'a Option<String>,
}

/// Some of the fields of [`Reactions`]: what a page wants to change, and also a theme's own
/// choices (only the switches that the user set for that theme).
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReactionsPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clicks: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typing: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_sensitivity: Option<u32>,
}

impl ReactionsPatch {
    /// Nothing is set: a theme with such choices simply follows the ones for all themes.
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// Most themes that can have reaction choices of their own.
const MAX_THEME_REACTIONS: usize = 512;

/// The fields a page wants to change. The page sends only what the user changed, so a value set
/// elsewhere in the meantime (the close dialog's "do not ask again") is never overwritten by a
/// stale copy of the whole file.
#[derive(Debug, Default, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsPatch {
    pub last_theme: Option<String>,
    pub language: Option<String>,
    pub reactions: Option<ReactionsPatch>,
    /// Themes whose own choices changed (the whole set for that theme); `null` removes them.
    pub theme_reactions: Option<BTreeMap<String, Option<ReactionsPatch>>>,
    /// Themes whose scheme changed; `null` returns a theme to its own colours.
    pub theme_schemes: Option<BTreeMap<String, Option<ThemeScheme>>>,
    pub typing_allowed: Option<bool>,
    pub audio_allowed: Option<bool>,
    pub pause_fullscreen: Option<bool>,
    pub ask_on_close: Option<bool>,
    pub close_action: Option<CloseAction>,
    pub first_run_done: Option<bool>,
    pub setup_done: Option<bool>,
    pub system_accent: Option<SystemAccent>,
    pub system_selection: Option<bool>,
    pub frame_rate: Option<u32>,
    pub battery_fps30: Option<bool>,
    pub battery_stop_below: Option<u32>,
    pub check_updates: Option<bool>,
    /// Monitors whose layout changed; `null` removes a monitor's layout.
    pub zones: Option<BTreeMap<String, Option<ZoneConfig>>>,
}

impl Settings {
    /// Applies the named fields of `p`, leaves the rest.
    pub fn apply(&mut self, p: &SettingsPatch) {
        if let Some(v) = &p.last_theme {
            self.last_theme = Some(v.clone());
        }
        if let Some(v) = &p.language {
            self.language = Some(v.clone());
        }
        if let Some(r) = &p.reactions {
            let t = &mut self.reactions;
            t.cursor = r.cursor.unwrap_or(t.cursor);
            t.clicks = r.clicks.unwrap_or(t.clicks);
            t.audio = r.audio.unwrap_or(t.audio);
            t.typing = r.typing.unwrap_or(t.typing);
            t.time = r.time.unwrap_or(t.time);
            t.load = r.load.unwrap_or(t.load);
            t.battery = r.battery.unwrap_or(t.battery);
            t.focus = r.focus.unwrap_or(t.focus);
            t.audio_sensitivity = r.audio_sensitivity.unwrap_or(t.audio_sensitivity);
        }
        self.typing_allowed = p.typing_allowed.unwrap_or(self.typing_allowed);
        self.audio_allowed = p.audio_allowed.unwrap_or(self.audio_allowed);
        self.pause_fullscreen = p.pause_fullscreen.unwrap_or(self.pause_fullscreen);
        self.ask_on_close = p.ask_on_close.unwrap_or(self.ask_on_close);
        self.close_action = p.close_action.unwrap_or(self.close_action);
        self.first_run_done = p.first_run_done.unwrap_or(self.first_run_done);
        self.setup_done = p.setup_done.unwrap_or(self.setup_done);
        self.system_accent = p.system_accent.unwrap_or(self.system_accent);
        self.system_selection = p.system_selection.unwrap_or(self.system_selection);
        self.frame_rate = p.frame_rate.unwrap_or(self.frame_rate);
        self.battery_fps30 = p.battery_fps30.unwrap_or(self.battery_fps30);
        self.battery_stop_below = p.battery_stop_below.unwrap_or(self.battery_stop_below);
        self.check_updates = p.check_updates.unwrap_or(self.check_updates);
        if let Some(themes) = &p.theme_reactions {
            for (id, own) in themes {
                match own {
                    Some(own) if !own.is_empty() => {
                        self.theme_reactions.insert(id.clone(), own.clone());
                    }
                    _ => {
                        self.theme_reactions.remove(id);
                    }
                }
            }
        }
        if let Some(schemes) = &p.theme_schemes {
            for (id, scheme) in schemes {
                match scheme {
                    Some(s) => {
                        self.theme_schemes.insert(id.clone(), s.clone());
                    }
                    None => {
                        self.theme_schemes.remove(id);
                    }
                }
            }
        }
        if let Some(zones) = &p.zones {
            for (key, cfg) in zones {
                match cfg {
                    Some(c) => {
                        self.zones.insert(key.clone(), c.clone());
                    }
                    None => {
                        self.zones.remove(key);
                    }
                }
            }
        }
    }

    /// Whether some theme uses a reaction: the choice for all themes, or a theme's own. An input
    /// is read when at least one theme may use it; each page then gives a theme only what that
    /// theme has switched on.
    fn used(&self, for_all: bool, own: impl Fn(&ReactionsPatch) -> Option<bool>) -> bool {
        for_all || self.theme_reactions.values().any(|r| own(r) == Some(true))
    }

    /// Whether the pointer position may be read right now.
    pub fn cursor_on(&self) -> bool {
        self.used(self.reactions.cursor, |r| r.cursor)
    }

    /// Whether the mouse buttons may be read right now.
    pub fn clicks_on(&self) -> bool {
        self.used(self.reactions.clicks, |r| r.clicks)
    }

    /// Rejects values the app never writes itself.
    pub fn validate(&self) -> CmdResult<()> {
        if self.version != VERSION {
            return Err(format!("unsupported settings version {}", self.version));
        }
        if self.reactions.audio_sensitivity > 100 {
            return Err("audioSensitivity must be 0..=100".into());
        }
        if self.theme_reactions.len() > MAX_THEME_REACTIONS
            || self.theme_reactions.iter().any(|(id, own)| {
                !crate::cli::valid_theme_id(id) || own.audio_sensitivity.is_some_and(|v| v > 100)
            })
        {
            return Err("themeReactions is not valid".into());
        }
        if !crate::scheme::all_valid(&self.theme_schemes) {
            return Err("themeSchemes is not valid".into());
        }
        // Shape only: a set this build does not know falls back when the cursors are applied.
        if !crate::cli::valid_theme_id(&self.cursors.set) {
            return Err("cursors.set is not a valid set id".into());
        }
        if self.theme_cursors.len() > MAX_THEME_REACTIONS
            || self.theme_cursors.iter().any(|(theme, set)| {
                !crate::cli::valid_theme_id(theme) || !crate::cli::valid_theme_id(set)
            })
        {
            return Err("themeCursors is not valid".into());
        }
        if ![0, 30, 60].contains(&self.frame_rate) {
            return Err("frameRate must be 0, 30 or 60".into());
        }
        if self.battery_stop_below > 100 {
            return Err("batteryStopBelow must be 0..=100".into());
        }
        if !matches!(self.language.as_deref(), None | Some("ru" | "en")) {
            return Err("language must be ru or en".into());
        }
        if self.last_wallpapers.len() > MAX_LAST_WALLPAPERS
            || self
                .last_wallpapers
                .iter()
                .any(|w| !crate::cli::valid_theme_id(&w.theme_id) || !(1..=32).contains(&w.monitor))
        {
            return Err("lastWallpapers is not valid".into());
        }
        if self.zones.len() > MAX_ZONE_MONITORS
            || self.zones.iter().any(|(key, cfg)| {
                !key.parse::<u32>().is_ok_and(|m| (1..=32).contains(&m)) || !cfg.validate()
            })
        {
            return Err("zones is not valid".into());
        }
        if let Some(id) = &self.last_theme {
            if !crate::cli::valid_theme_id(id) {
                return Err("lastTheme is not a valid theme id".into());
            }
        }
        if let Some(p) = &self.ffmpeg_path {
            if p.len() > 1024 || p.contains('\0') || !std::path::Path::new(p).is_absolute() {
                return Err("ffmpegPath is not valid".into());
            }
        }
        crate::own::validate_all(&self.own)?;
        Ok(())
    }

    /// Whether the keyboard may be looked at (to count presses) right now.
    pub fn keys_on(&self) -> bool {
        self.typing_allowed && self.used(self.reactions.typing, |r| r.typing)
    }

    /// Whether the machine load may be read right now.
    pub fn load_on(&self) -> bool {
        self.used(self.reactions.load, |r| r.load)
    }

    /// Whether the battery charge may be read for themes right now.
    pub fn battery_on(&self) -> bool {
        self.used(self.reactions.battery, |r| r.battery)
    }

    /// Whether the foreground kind (desktop or application) may be read right now.
    pub fn focus_on(&self) -> bool {
        self.used(self.reactions.focus, |r| r.focus)
    }

    /// Whether the output sound may be analysed right now.
    pub fn audio_on(&self) -> bool {
        self.audio_allowed && self.used(self.reactions.audio, |r| r.audio)
    }
}

/// Parses the file's text; anything unusable gives the defaults (the file is then overwritten by
/// the next save).
fn parse(text: &str) -> Settings {
    match serde_json::from_str::<Settings>(text) {
        Ok(mut s) => {
            // A damaged own entry is dropped; it must not cost the user the other settings.
            crate::own::keep_valid(&mut s.own);
            if s.validate().is_ok() {
                s
            } else {
                Settings::default()
            }
        }
        _ => Settings::default(),
    }
}

/// The settings in memory plus the file they are saved to (`None`: memory only, used by the
/// diagnostic self-test so that it never touches the user's file).
pub struct SettingsStore {
    path: Option<PathBuf>,
    current: Mutex<Settings>,
    io: Mutex<()>,
}

impl SettingsStore {
    pub fn load(path: Option<PathBuf>) -> Self {
        let current = path
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .map_or_else(Settings::default, |t| parse(&t));
        Self {
            path,
            current: Mutex::new(current),
            io: Mutex::new(()),
        }
    }

    pub fn get(&self) -> Settings {
        lock(&self.current).clone()
    }

    /// Validates, keeps in memory and writes the file. A failed write is reported but the new
    /// values stay in effect.
    #[cfg(test)]
    pub fn set(&self, next: Settings) -> CmdResult<()> {
        next.validate()?;
        *lock(&self.current) = next;
        self.write_latest()
    }

    /// Reads, changes, validates and stores under one lock (two writers never lose each other's
    /// field), then writes the file.
    pub fn update(&self, change: impl FnOnce(&mut Settings)) -> CmdResult<Settings> {
        let next = {
            let mut cur = lock(&self.current);
            let mut next = cur.clone();
            change(&mut next);
            next.validate()?;
            *cur = next.clone();
            next
        };
        self.write_latest()?;
        Ok(next)
    }

    /// Writes the newest in-memory values through a temporary sibling, so a reader never sees half
    /// a file. Writers are serialised and each writes the latest state, so the file never ends up
    /// older than memory.
    fn write_latest(&self) -> CmdResult<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let _io = lock(&self.io);
        let current = self.get();
        let form = FileForm {
            settings: &current,
            own: &current.own,
            last_wallpapers: &current.last_wallpapers,
            ffmpeg_path: &current.ffmpeg_path,
        };
        let text = serde_json::to_string_pretty(&form).map_err(|e| e.to_string())?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("settings folder: {e}"))?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, text).map_err(|e| format!("settings file: {e}"))?;
        std::fs::rename(&tmp, path).map_err(|e| format!("settings file: {e}"))
    }
}

/// What the input readers may do right now, derived from the settings. Read on every sample
/// request, so a switch takes effect at once; the keyboard is not looked at while `keys` is off.
pub struct Switches {
    cursor: AtomicBool,
    clicks: AtomicBool,
    keys: AtomicBool,
    audio: AtomicBool,
    load: AtomicBool,
    battery: AtomicBool,
    focus: AtomicBool,
    pause_covered: AtomicBool,
    battery_fps30: AtomicBool,
    battery_stop_below: AtomicU32,
}

impl Default for Switches {
    fn default() -> Self {
        Self {
            cursor: AtomicBool::new(true),
            clicks: AtomicBool::new(true),
            keys: AtomicBool::new(false),
            audio: AtomicBool::new(false),
            load: AtomicBool::new(true),
            battery: AtomicBool::new(true),
            focus: AtomicBool::new(false),
            pause_covered: AtomicBool::new(true),
            battery_fps30: AtomicBool::new(true),
            battery_stop_below: AtomicU32::new(20),
        }
    }
}

impl Switches {
    pub fn apply(&self, s: &Settings) {
        self.cursor.store(s.cursor_on(), Ordering::Relaxed);
        self.clicks.store(s.clicks_on(), Ordering::Relaxed);
        self.keys.store(s.keys_on(), Ordering::Relaxed);
        self.audio.store(s.audio_on(), Ordering::Relaxed);
        self.load.store(s.load_on(), Ordering::Relaxed);
        self.battery.store(s.battery_on(), Ordering::Relaxed);
        self.focus.store(s.focus_on(), Ordering::Relaxed);
        self.battery_fps30.store(s.battery_fps30, Ordering::Relaxed);
        self.battery_stop_below
            .store(s.battery_stop_below, Ordering::Relaxed);
        self.pause_covered
            .store(s.pause_fullscreen, Ordering::Relaxed);
    }

    pub fn cursor(&self) -> bool {
        self.cursor.load(Ordering::Relaxed)
    }

    pub fn clicks(&self) -> bool {
        self.clicks.load(Ordering::Relaxed)
    }

    pub fn keys(&self) -> bool {
        self.keys.load(Ordering::Relaxed)
    }

    pub fn audio(&self) -> bool {
        self.audio.load(Ordering::Relaxed)
    }

    pub fn load(&self) -> bool {
        self.load.load(Ordering::Relaxed)
    }

    pub fn battery(&self) -> bool {
        self.battery.load(Ordering::Relaxed)
    }

    pub fn focus(&self) -> bool {
        self.focus.load(Ordering::Relaxed)
    }

    pub fn battery_fps30(&self) -> bool {
        self.battery_fps30.load(Ordering::Relaxed)
    }

    pub fn battery_stop_below(&self) -> u32 {
        self.battery_stop_below.load(Ordering::Relaxed)
    }

    pub fn pause_covered(&self) -> bool {
        self.pause_covered.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("asci-settings-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        dir.join(name)
    }

    #[test]
    fn defaults_are_valid_and_privacy_friendly_in_what_they_store() {
        let d = Settings::default();
        assert!(d.validate().is_ok());
        let json = serde_json::to_string(&d).unwrap_or_default();
        // Only preferences: no field could hold input data.
        for word in ["key", "press", "sample", "position", "text"] {
            assert!(!json.to_lowercase().contains(word), "{word} in {json}");
        }
    }

    #[test]
    fn power_and_restore_settings_have_safe_defaults_and_validate() {
        let d = Settings::default();
        assert!(d.battery_fps30 && d.reactions.battery && !d.reactions.focus);
        assert_eq!(d.battery_stop_below, 20);
        let mut s = d.clone();
        s.apply(&SettingsPatch {
            battery_fps30: Some(false),
            battery_stop_below: Some(0),
            reactions: Some(ReactionsPatch {
                focus: Some(true),
                ..ReactionsPatch::default()
            }),
            ..SettingsPatch::default()
        });
        assert!(!s.battery_fps30 && s.reactions.focus && s.validate().is_ok());
        s.battery_stop_below = 101;
        assert!(s.validate().is_err());
        s.battery_stop_below = 20;
        s.last_wallpapers = vec![LastWallpaper {
            theme_id: "eye-photo".into(),
            monitor: 2,
        }];
        assert!(s.validate().is_ok());
        s.last_wallpapers[0].theme_id = "Bad Id".into();
        assert!(s.validate().is_err());
    }

    #[test]
    fn restored_wallpapers_are_saved_in_the_file_but_not_sent_to_a_page() {
        let path = temp_file("wallpapers.json");
        let _ = std::fs::remove_file(&path);
        let store = SettingsStore::load(Some(path.clone()));
        let mut s = store.get();
        s.last_wallpapers = vec![LastWallpaper {
            theme_id: "signal".into(),
            monitor: 1,
        }];
        assert!(store.set(s.clone()).is_ok());
        assert_eq!(SettingsStore::load(Some(path.clone())).get(), s);
        let page = serde_json::to_string(&s).unwrap_or_default();
        assert!(!page.contains("lastWallpapers"), "{page}");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn the_ffmpeg_path_is_saved_but_never_sent_to_a_page_and_updates_default_on() {
        let path = temp_file("ffmpeg-path.json");
        let _ = std::fs::remove_file(&path);
        let store = SettingsStore::load(Some(path.clone()));
        assert!(store.get().check_updates && store.get().ffmpeg_path.is_none());
        let exe = if cfg!(windows) {
            r"C:\tools\ffmpeg\bin\ffmpeg.exe"
        } else {
            "/opt/ffmpeg/bin/ffmpeg"
        };
        assert!(store
            .update(|s| {
                s.ffmpeg_path = Some(exe.into());
                s.check_updates = false;
            })
            .is_ok());
        let reloaded = SettingsStore::load(Some(path.clone())).get();
        assert_eq!(reloaded.ffmpeg_path.as_deref(), Some(exe));
        assert!(!reloaded.check_updates);
        let page = serde_json::to_string(&reloaded).unwrap_or_default();
        assert!(
            !page.contains("ffmpegPath") && !page.contains("ffmpeg.exe"),
            "{page}"
        );
        assert!(page.contains("checkUpdates"));
        // A relative path is not accepted.
        let mut bad = reloaded;
        bad.ffmpeg_path = Some("ffmpeg.exe".into());
        assert!(bad.validate().is_err());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn cursor_settings_survive_missing_and_garbage_fields() {
        let d = Settings::default();
        assert!(!d.cursors.enabled && d.cursors.set == "glyph" && d.theme_cursors.is_empty());
        assert_eq!(parse("{}").cursors, d.cursors);
        let partial = parse(r#"{"cursors":{"enabled":true,"extra":1}}"#);
        assert!(partial.cursors.enabled && partial.cursors.set == "glyph");
        let garbage = parse(r#"{"cursors":7,"themeCursors":[1],"frameRate":30}"#);
        assert_eq!(garbage.cursors, d.cursors);
        assert!(garbage.theme_cursors.is_empty());
        assert_eq!(garbage.frame_rate, 30);
        let mut s = d.clone();
        s.cursors.enabled = true;
        s.theme_cursors.insert("eye".into(), "blade".into());
        let text = serde_json::to_string(&s).unwrap_or_default();
        assert_eq!(parse(&text), s);
        s.cursors.set = "../x".into();
        assert!(s.validate().is_err());
    }

    #[test]
    fn theme_schemes_round_trip_patch_and_survive_garbage() {
        let scheme = ThemeScheme {
            main: "#3ec6e0".into(),
            shadows: None,
            highlights: None,
            background: Some("#101010".into()),
        };
        let patch = |v: Option<ThemeScheme>| SettingsPatch {
            theme_schemes: Some(BTreeMap::from([("eye".to_owned(), v)])),
            ..SettingsPatch::default()
        };
        let mut s = Settings::default();
        s.apply(&patch(Some(scheme.clone())));
        assert!(s.validate().is_ok());
        let text = serde_json::to_string(&s).unwrap_or_default();
        assert_eq!(parse(&text).theme_schemes.get("eye"), Some(&scheme));
        s.apply(&patch(None));
        assert!(s.theme_schemes.is_empty());
        // A page cannot store a colour that is not one.
        s.apply(&patch(Some(ThemeScheme {
            main: "url(x)".into(),
            ..scheme
        })));
        assert!(s.validate().is_err());
        // A damaged file loses the scheme, not the other settings.
        let kept = parse(r#"{"version":1,"frameRate":30,"themeSchemes":{"eye":{"main":5}}}"#);
        assert!(kept.theme_schemes.is_empty() && kept.frame_rate == 30);
    }

    #[test]
    fn a_saved_file_round_trips() {
        let path = temp_file("roundtrip.json");
        let _ = std::fs::remove_file(&path);
        let store = SettingsStore::load(Some(path.clone()));
        assert_eq!(store.get(), Settings::default());
        let mut s = store.get();
        s.last_theme = Some("eye-photo".into());
        s.first_run_done = true;
        s.reactions.cursor = false;
        s.reactions.audio_sensitivity = 80;
        s.ask_on_close = false;
        s.close_action = CloseAction::Quit;
        assert!(store.set(s.clone()).is_ok());
        assert_eq!(SettingsStore::load(Some(path.clone())).get(), s);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn own_themes_persist_in_the_file_but_never_in_what_a_page_gets() {
        let path = temp_file("own.json");
        let _ = std::fs::remove_file(&path);
        let store = SettingsStore::load(Some(path.clone()));
        let file = if cfg!(windows) {
            r"C:\media\clip.mp4"
        } else {
            "/media/clip.mp4"
        };
        let entry = OwnEntry {
            id: "own-0123456789ab".into(),
            name: "clip".into(),
            path: file.into(),
            style: crate::own::OwnStyle {
                palette: "amber".into(),
                cols: 200,
                ..Default::default()
            },
            links: None,
            code: None,
            audio: None,
        };
        assert!(store.update(|s| s.own.push(entry.clone())).is_ok());
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(text.contains("clip.mp4") && text.contains("\"amber\""));
        assert_eq!(SettingsStore::load(Some(path.clone())).get().own, [entry]);
        let page = serde_json::to_string(&store.get()).unwrap_or_default();
        assert!(!page.contains("clip.mp4") && !page.contains("own"));
        // A damaged entry is dropped, the rest of the file survives.
        let damaged = text.replace("own-0123456789ab", "OWN-1");
        let kept = parse(&damaged);
        assert!(kept.own.is_empty() && kept.first_run_done == store.get().first_run_done);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn broken_unknown_or_newer_files_fall_back_to_defaults() {
        assert_eq!(parse("{ not json"), Settings::default());
        assert_eq!(parse(r#"{"surprise":1}"#), Settings::default());
        assert_eq!(parse(r#"{"version":2}"#), Settings::default());
        assert_eq!(
            parse(r#"{"reactions":{"audioSensitivity":500}}"#),
            Settings::default()
        );
        // A partial file keeps what it states and defaults the rest.
        let s = parse(r#"{"version":1,"pauseFullscreen":false}"#);
        assert!(!s.pause_fullscreen && s.ask_on_close);
    }

    #[test]
    fn invalid_values_are_refused_and_memory_only_never_writes() {
        let store = SettingsStore::load(None);
        let bad_id = Settings {
            last_theme: Some("Bad Id!".into()),
            ..Settings::default()
        };
        assert!(store.set(bad_id).is_err());
        let loud = Settings {
            reactions: Reactions {
                audio_sensitivity: 101,
                ..Reactions::default()
            },
            ..Settings::default()
        };
        assert!(store.set(loud).is_err());
        let quiet = Settings {
            reactions: Reactions {
                cursor: false,
                ..Reactions::default()
            },
            ..Settings::default()
        };
        assert!(store.set(quiet).is_ok());
        assert!(!store.get().reactions.cursor);
    }

    fn all_on() -> Settings {
        Settings {
            reactions: Reactions {
                audio: true,
                typing: true,
                ..Reactions::default()
            },
            ..Settings::default()
        }
    }

    #[test]
    fn sound_and_typing_are_off_on_first_start_and_cursor_and_clicks_on() {
        let d = Settings::default();
        assert!(!d.keys_on() && !d.audio_on());
        assert!(d.cursor_on() && d.clicks_on());
        assert!(!d.first_run_done);
        let sw = Switches::default();
        sw.apply(&d);
        assert!(!sw.keys() && !sw.audio() && sw.cursor() && sw.clicks());
    }

    #[test]
    fn a_file_without_the_clock_and_load_keys_gets_them_on() {
        let s = parse(
            r#"{"version":1,"reactions":{"audio":false,"typing":false,"cursor":true,"clicks":true,"audioSensitivity":50}}"#,
        );
        assert!(s.reactions.time && s.reactions.load);
        let sw = Switches::default();
        sw.apply(&s);
        assert!(sw.load());
        let mut off = s;
        off.reactions.load = false;
        sw.apply(&off);
        assert!(!sw.load());
    }

    #[test]
    fn a_patch_can_switch_the_clock_and_load_off() {
        let mut s = Settings::default();
        s.apply(&SettingsPatch {
            reactions: Some(ReactionsPatch {
                time: Some(false),
                load: Some(false),
                ..ReactionsPatch::default()
            }),
            ..SettingsPatch::default()
        });
        assert!(!s.reactions.time && !s.reactions.load);
    }

    #[test]
    fn an_existing_file_keeps_its_stored_values() {
        let s = parse(
            r#"{"version":1,"reactions":{"audio":true,"typing":true,"cursor":true,"clicks":false,"audioSensitivity":50}}"#,
        );
        assert!(s.reactions.audio && s.reactions.typing && !s.reactions.clicks);
    }

    #[test]
    fn switches_follow_master_and_toggle_together() {
        let sw = Switches::default();
        let mut s = all_on();
        sw.apply(&s);
        assert!(sw.keys() && sw.audio() && sw.pause_covered());
        s.typing_allowed = false;
        s.reactions.audio = false;
        s.pause_fullscreen = false;
        sw.apply(&s);
        assert!(!sw.keys() && !sw.audio() && !sw.pause_covered());
        s.typing_allowed = true; // the toggle is still on
        sw.apply(&s);
        assert!(sw.keys());
        s.reactions.typing = false; // master on, toggle off
        sw.apply(&s);
        assert!(!sw.keys());
    }

    #[test]
    fn the_pointer_switches_follow_their_toggles() {
        let sw = Switches::default();
        let mut s = Settings::default();
        s.reactions.cursor = false;
        sw.apply(&s);
        assert!(!sw.cursor() && sw.clicks());
        s.reactions.clicks = false;
        sw.apply(&s);
        assert!(!sw.clicks());
    }

    #[test]
    fn a_patch_only_touches_the_fields_it_names() {
        // The close dialog stored "do not ask again" after the page's copy was made; the page then
        // saves a change of its own. The remembered answer must survive.
        let store = SettingsStore::load(None);
        let _ = store.update(|s| {
            s.ask_on_close = false;
            s.close_action = CloseAction::Quit;
        });
        let patch = SettingsPatch {
            reactions: Some(ReactionsPatch {
                audio_sensitivity: Some(70),
                ..ReactionsPatch::default()
            }),
            ..SettingsPatch::default()
        };
        assert!(store.update(|s| s.apply(&patch)).is_ok());
        let now = store.get();
        assert!(!now.ask_on_close && now.close_action == CloseAction::Quit);
        assert_eq!(now.reactions.audio_sensitivity, 70);
        assert!(
            now.reactions.cursor && !now.reactions.audio,
            "untouched fields stay"
        );
    }

    #[test]
    fn a_patch_is_validated_and_unknown_fields_are_refused() {
        let store = SettingsStore::load(None);
        let bad = SettingsPatch {
            reactions: Some(ReactionsPatch {
                audio_sensitivity: Some(900),
                ..ReactionsPatch::default()
            }),
            ..SettingsPatch::default()
        };
        assert!(store.update(|s| s.apply(&bad)).is_err());
        assert_eq!(
            store.get().reactions.audio_sensitivity,
            50,
            "a refused patch changes nothing"
        );
        assert!(serde_json::from_str::<SettingsPatch>(r#"{"surprise":1}"#).is_err());
        assert!(serde_json::from_str::<SettingsPatch>(r#"{"askOnClose":false}"#).is_ok());
    }

    #[test]
    fn two_writers_never_lose_each_others_field() {
        let store = std::sync::Arc::new(SettingsStore::load(None));
        let handles: Vec<_> = (0..2)
            .map(|i| {
                let store = std::sync::Arc::clone(&store);
                std::thread::spawn(move || {
                    for _ in 0..200 {
                        let _ = store.update(|s| {
                            if i == 0 {
                                s.ask_on_close = false;
                            } else {
                                s.pause_fullscreen = false;
                            }
                        });
                    }
                })
            })
            .collect();
        for h in handles {
            let _ = h.join();
        }
        let s = store.get();
        assert!(!s.ask_on_close && !s.pause_fullscreen);
    }

    fn zone(preset: &str, splits: &[f64], themes: &[Option<&str>]) -> ZoneConfig {
        ZoneConfig {
            preset: preset.into(),
            splits: splits.to_vec(),
            themes: themes.iter().map(|t| t.map(str::to_owned)).collect(),
        }
    }

    #[test]
    fn zones_round_trip_through_the_file_and_reach_the_page() {
        let path = temp_file("zones.json");
        let _ = std::fs::remove_file(&path);
        let store = SettingsStore::load(Some(path.clone()));
        let cfg = zone(
            "main-side",
            &[0.5, 0.3333],
            &[Some("eye-photo"), None, Some("signal")],
        );
        assert!(store
            .update(|s| {
                s.zones.insert("2".into(), cfg.clone());
            })
            .is_ok());
        let again = SettingsStore::load(Some(path.clone())).get();
        assert_eq!(again.zones.get("2"), Some(&cfg));
        let page = serde_json::to_string(&again).unwrap_or_default();
        assert!(
            page.contains("\"zones\"") && page.contains("main-side"),
            "{page}"
        );
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_zones_patch_sets_and_removes_one_monitor_and_leaves_the_rest() {
        let store = SettingsStore::load(None);
        let two = zone("cols", &[0.5], &[Some("signal"), None]);
        let patch = |key: &str, cfg: Option<ZoneConfig>| SettingsPatch {
            zones: Some(BTreeMap::from([(key.to_owned(), cfg)])),
            ..SettingsPatch::default()
        };
        assert!(store
            .update(|s| s.apply(&patch("1", Some(two.clone()))))
            .is_ok());
        assert!(store
            .update(|s| s.apply(&patch("2", Some(two.clone()))))
            .is_ok());
        assert!(store.update(|s| s.apply(&patch("1", None))).is_ok());
        let now = store.get();
        assert!(!now.zones.contains_key("1") && now.zones.get("2") == Some(&two));
        let json = r#"{"zones":{"1":{"preset":"cols","splits":[0.5],"themes":["a",null]}}}"#;
        assert!(serde_json::from_str::<SettingsPatch>(json).is_ok());
    }

    #[test]
    fn broken_zone_layouts_are_refused_and_a_damaged_file_falls_back() {
        let ok = zone("grid", &[0.5, 0.5], &[Some("a"), Some("b"), None, None]);
        let bad = [
            zone("diagonal", &[0.5], &[None, None]),
            zone("cols", &[], &[None, None]),
            zone("cols", &[0.1], &[None, None]),
            zone("cols", &[0.9], &[None, None]),
            zone("cols", &[f64::NAN], &[None, None]),
            zone("cols", &[0.5], &[None]),
            zone("grid", &[0.5, 0.5], &[None; 5]),
            zone("cols", &[0.5], &[Some("Bad Id!"), None]),
        ];
        let store = SettingsStore::load(None);
        assert!(store
            .update(|s| {
                s.zones.insert("1".into(), ok.clone());
            })
            .is_ok());
        for cfg in bad {
            let r = store.update(|s| {
                s.zones.insert("1".into(), cfg.clone());
            });
            assert!(r.is_err(), "{cfg:?}");
        }
        assert_eq!(
            store.get().zones.get("1"),
            Some(&ok),
            "a refused change keeps the old layout"
        );
        assert!(store
            .update(|s| {
                s.zones.insert("0".into(), ok.clone());
            })
            .is_err());
        let damaged =
            r#"{"version":1,"zones":{"1":{"preset":"cols","splits":[7],"themes":[null,null]}}}"#;
        assert_eq!(parse(damaged), Settings::default());
    }

    #[test]
    fn the_language_is_ru_or_en_and_patches_apply() {
        let mut s = Settings::default();
        assert_eq!(s.language, None);
        s.apply(&SettingsPatch {
            language: Some("en".into()),
            ..SettingsPatch::default()
        });
        assert_eq!(s.language.as_deref(), Some("en"));
        assert!(s.validate().is_ok());
        s.language = Some("de".into());
        assert!(s.validate().is_err());
        assert_eq!(
            parse(r#"{"version":1,"language":"ru"}"#)
                .language
                .as_deref(),
            Some("ru")
        );
    }

    #[test]
    fn a_theme_keeps_its_own_reaction_choices_and_an_input_is_read_when_any_theme_uses_it() {
        let mut s = Settings::default();
        s.reactions.cursor = false;
        assert!(!s.cursor_on());
        let own = ReactionsPatch {
            cursor: Some(true),
            ..ReactionsPatch::default()
        };
        let patch = SettingsPatch {
            theme_reactions: Some(BTreeMap::from([("skull".to_owned(), Some(own.clone()))])),
            ..SettingsPatch::default()
        };
        s.apply(&patch);
        assert_eq!(s.theme_reactions.get("skull"), Some(&own));
        assert!(s.cursor_on(), "one theme uses the cursor: it is read");
        assert!(s.validate().is_ok());
        // Typing needs the master switch of the Settings screen whatever a theme chose.
        s.theme_reactions.insert(
            "eye".to_owned(),
            ReactionsPatch {
                typing: Some(true),
                ..ReactionsPatch::default()
            },
        );
        s.typing_allowed = false;
        assert!(!s.keys_on());
        s.typing_allowed = true;
        assert!(s.keys_on());
        // An empty set or `null` takes a theme's own choices away again.
        let clear = SettingsPatch {
            theme_reactions: Some(BTreeMap::from([
                ("skull".to_owned(), None),
                ("eye".to_owned(), Some(ReactionsPatch::default())),
            ])),
            ..SettingsPatch::default()
        };
        s.apply(&clear);
        assert!(s.theme_reactions.is_empty() && !s.cursor_on());
        // The file keeps only what a theme set.
        let text = serde_json::to_string(&own).unwrap_or_default();
        assert_eq!(text, r#"{"cursor":true}"#);
    }
}
