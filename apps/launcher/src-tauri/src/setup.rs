//! Setups: a configured theme as one file (`.zrak`) or one self-contained HTML page.
//!
//! The container is `MAGIC`, a little-endian `u32` header length, a JSON header and the media
//! bytes (length stated in the header). Nothing about the sender goes in: no paths, no user or
//! machine names; the header holds the display name, the look, the reaction links and the media
//! type only. Reading is strict: sizes are checked before anything is allocated or parsed, the
//! media is sniffed (the claimed type must be the real one), every field of the look goes through
//! the validators the settings file uses, unknown fields are ignored and an older `formatVersion`
//! is migrated field by field. Everything here is pure except the commands at the bottom.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::io::Write;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::lifecycle;
use crate::media::{self, DialogLabels, MediaKind};
use crate::own::{self, OwnEntry, OwnStyle, OwnView};
use crate::settings::SettingsStore;
use crate::util::{lock, CmdResult};

pub const MAGIC: &[u8; 8] = b"ZRAKSET\n";
pub const FORMAT_VERSION: u64 = 1;
/// A header is a few hundred bytes; this is room for 24 links and a long name, not for abuse.
const MAX_HEADER: usize = 64 * 1024;
/// Largest media a `.zrak` carries.
pub const MAX_MEDIA: u64 = 200 * 1024 * 1024;
/// Largest media inlined into an HTML page (base64 plus decoding in the browser).
pub const MAX_HTML_MEDIA: u64 = 64 * 1024 * 1024;
const MAX_TEMPLATE: usize = 8 * 1024 * 1024;
const MAX_LINKS: usize = 24;
const PLACEHOLDER: &str = "<!--ZRAK:SETUP-->";
const LINK_KEYS: [&str; 6] = ["id", "source", "target", "amount", "smooth", "enabled"];

// ---- media sniffing ----

/// What the first bytes of a media file say it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sniffed {
    pub mime: &'static str,
    pub kind: MediaKind,
    pub ext: &'static str,
}

const fn sn(mime: &'static str, kind: MediaKind, ext: &'static str) -> Sniffed {
    Sniffed { mime, kind, ext }
}

/// Recognises the formats a setup may carry by their magic bytes (never by a name).
pub fn sniff(b: &[u8]) -> Option<Sniffed> {
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some(sn("image/png", MediaKind::Image, "png"));
    }
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(sn("image/jpeg", MediaKind::Image, "jpg"));
    }
    if b.len() >= 12 && &b[..4] == b"RIFF" {
        match &b[8..12] {
            b"WEBP" => return Some(sn("image/webp", MediaKind::Image, "webp")),
            b"AVI " => return Some(sn("video/x-msvideo", MediaKind::Video, "avi")),
            _ => {}
        }
    }
    if b.starts_with(b"BM") && b.len() > 26 {
        return Some(sn("image/bmp", MediaKind::Image, "bmp"));
    }
    if b.len() >= 12 && &b[4..8] == b"ftyp" {
        return Some(if &b[8..12] == b"qt  " {
            sn("video/quicktime", MediaKind::Video, "mov")
        } else {
            sn("video/mp4", MediaKind::Video, "mp4")
        });
    }
    if b.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return Some(sn("video/webm", MediaKind::Video, "webm"));
    }
    None
}

// ---- the header ----

/// What a setup holds.
#[derive(Debug, Clone, PartialEq)]
pub enum Body {
    /// A theme that ships with the app: only its id travels.
    Builtin { theme_id: String },
    /// The user's own photo or video with its look and links; `media` indexes the input bytes.
    Media {
        sniffed: Sniffed,
        style: OwnStyle,
        links: Option<Vec<Value>>,
        media: Range<usize>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Setup {
    pub name: String,
    pub body: Body,
}

fn bad(code: &str, text: impl std::fmt::Display) -> String {
    media::err(code, text)
}

fn kind_text(k: MediaKind) -> &'static str {
    match k {
        MediaKind::Image => "image",
        MediaKind::Video => "video",
    }
}

/// The header of a setup (version 1). The only writer of the format.
pub fn header_value(
    name: &str,
    theme_id: Option<&str>,
    media: Option<(&Sniffed, u64)>,
    style: &OwnStyle,
    links: Option<&[Value]>,
) -> Value {
    let mut h = Map::new();
    h.insert("formatVersion".into(), json!(FORMAT_VERSION));
    h.insert("name".into(), json!(name));
    match (theme_id, media) {
        (Some(id), _) => {
            h.insert("kind".into(), json!("builtin"));
            h.insert("themeId".into(), json!(id));
        }
        (None, Some((s, len))) => {
            h.insert("kind".into(), json!("media"));
            h.insert(
                "media".into(),
                json!({ "mime": s.mime, "kind": kind_text(s.kind), "length": len }),
            );
            h.insert("style".into(), json!(style));
            h.insert("links".into(), json!(links));
        }
        (None, None) => {}
    }
    Value::Object(h)
}

/// A container: magic, header length, header, media.
pub fn encode(header: &Value, media: &[u8]) -> Vec<u8> {
    let head = serde_json::to_vec(header).unwrap_or_default();
    let mut out = Vec::with_capacity(12 + head.len() + media.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&u32::try_from(head.len()).unwrap_or(0).to_le_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(media);
    out
}

/// A container for an own entry. The entry's path is never read into the header.
pub fn container_for_entry(entry: &OwnEntry, bytes: &[u8]) -> CmdResult<Vec<u8>> {
    let sniffed =
        sniff(bytes).ok_or_else(|| bad("unsupported", "this file type cannot be shared"))?;
    if bytes.len() as u64 > MAX_MEDIA {
        return Err(bad("too-large", "the file is over the setup limit"));
    }
    let h = header_value(
        &entry.name,
        None,
        Some((&sniffed, bytes.len() as u64)),
        &entry.style,
        entry.links.as_deref(),
    );
    Ok(encode(&h, bytes))
}

/// Upgrades an older header to the current shape, one version at a time. A version this app does
/// not know yet is refused with its own message (the file is fine, the app is old).
fn migrate(header: Value) -> CmdResult<Value> {
    let version = header
        .get("formatVersion")
        .and_then(Value::as_u64)
        .ok_or_else(|| bad("damaged", "the header has no version"))?;
    if version > FORMAT_VERSION {
        return Err(bad(
            "version-newer",
            "the setup was made by a newer version",
        ));
    }
    if version == 0 {
        return from_v0(&header);
    }
    Ok(header)
}

/// Version 0 kept everything flat: `title`, `theme`, `mime`, `size`, and the look beside them.
fn from_v0(h: &Value) -> CmdResult<Value> {
    let text = |k: &str| h.get(k).and_then(Value::as_str);
    let title = text("title").unwrap_or("");
    let kind = text("kind").unwrap_or("");
    let mut out = Map::new();
    out.insert("formatVersion".into(), json!(1));
    out.insert("name".into(), json!(title));
    out.insert("kind".into(), json!(kind));
    if kind == "builtin" {
        out.insert("themeId".into(), json!(text("theme").unwrap_or("")));
    } else {
        let mime = text("mime").unwrap_or("");
        let media_kind = if mime.starts_with("video/") {
            "video"
        } else {
            "image"
        };
        out.insert(
            "media".into(),
            json!({ "mime": mime, "kind": media_kind, "length": h.get("size").cloned().unwrap_or(Value::Null) }),
        );
        let mut style = Map::new();
        for k in ["palette", "cols", "charset", "weight", "fit"] {
            if let Some(v) = h.get(k) {
                style.insert(k.into(), v.clone());
            }
        }
        out.insert("style".into(), Value::Object(style));
        out.insert("links".into(), Value::Null);
    }
    Ok(Value::Object(out))
}

/// The look from a header: known fields only, anything absent is the default, anything present
/// goes through the same validator as the settings file.
fn style_from(v: Option<&Value>) -> CmdResult<OwnStyle> {
    let mut s = OwnStyle::default();
    let Some(o) = v.and_then(Value::as_object) else {
        return if v.is_none_or(Value::is_null) {
            Ok(s)
        } else {
            Err(bad("bad-look", "the look is not an object"))
        };
    };
    let text = |k: &str| o.get(k).map(|v| v.as_str().map(str::to_owned));
    let num = |k: &str| o.get(k).map(Value::as_u64);
    let wrong = || bad("bad-look", "the look has a value the app does not offer");
    if let Some(p) = text("palette") {
        s.palette = p.ok_or_else(wrong)?;
    }
    if let Some(c) = text("charset") {
        s.charset = c.ok_or_else(wrong)?;
    }
    if let Some(f) = text("fit") {
        s.fit = f.ok_or_else(wrong)?;
    }
    if let Some(c) = num("cols") {
        s.cols = u32::try_from(c.ok_or_else(wrong)?).map_err(|_| wrong())?;
    }
    if let Some(w) = num("weight") {
        s.weight = u32::try_from(w.ok_or_else(wrong)?).map_err(|_| wrong())?;
    }
    s.validate().map_err(|_| wrong())?;
    Ok(s)
}

/// The links of a header: at most `MAX_LINKS`, unknown fields of a link dropped, then the
/// settings validator (ranges, ids, sources and targets).
fn links_from(v: Option<&Value>) -> CmdResult<Option<Vec<Value>>> {
    let wrong = || {
        bad(
            "bad-look",
            "a reaction link has a value the app does not offer",
        )
    };
    let Some(v) = v.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let list = v.as_array().ok_or_else(wrong)?;
    if list.len() > MAX_LINKS {
        return Err(wrong());
    }
    let mut out = Vec::with_capacity(list.len());
    for l in list {
        let o = l.as_object().ok_or_else(wrong)?;
        let mut kept = Map::new();
        for k in LINK_KEYS {
            if let Some(x) = o.get(k) {
                kept.insert(k.into(), x.clone());
            }
        }
        out.push(Value::Object(kept));
    }
    own::validate_links(&out).map_err(|_| wrong())?;
    Ok(Some(out))
}

/// A display name: text only. Control characters (NUL among them) mean a forged file; path
/// characters are replaced because the name may become a file name in a save dialog. It is never
/// used as a path inside the app.
fn name_from(v: Option<&Value>) -> CmdResult<String> {
    let raw = v
        .and_then(Value::as_str)
        .ok_or_else(|| bad("damaged", "the setup has no name"))?;
    if raw.chars().any(char::is_control) {
        return Err(bad("damaged", "the name has control characters"));
    }
    let name = media::sanitize_name(raw);
    Ok(if raw.trim().is_empty() {
        "Setup".into()
    } else {
        name
    })
}

/// Reads a whole container. Sizes are checked before any parsing.
pub fn parse(bytes: &[u8]) -> CmdResult<Setup> {
    if bytes.len() < 12 || &bytes[..8] != MAGIC {
        return Err(bad("not-setup", "this is not a Zrak setup file"));
    }
    let hlen = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    if hlen == 0 || hlen > MAX_HEADER {
        return Err(bad("damaged", "the header size is not valid"));
    }
    let body_at = 12 + hlen;
    if body_at > bytes.len() {
        return Err(bad("truncated", "the file ends inside the header"));
    }
    let header: Value = serde_json::from_slice(&bytes[12..body_at])
        .map_err(|_| bad("damaged", "the header is not valid"))?;
    let h = migrate(header)?;
    let name = name_from(h.get("name"))?;
    let rest = bytes.len() - body_at;
    match h.get("kind").and_then(Value::as_str) {
        Some("builtin") => {
            let id = h.get("themeId").and_then(Value::as_str).unwrap_or("");
            if !crate::cli::valid_theme_id(id) || id.starts_with(own::ID_PREFIX) {
                return Err(bad("damaged", "the theme id is not valid"));
            }
            if rest != 0 {
                return Err(bad("damaged", "unexpected data after the header"));
            }
            Ok(Setup {
                name,
                body: Body::Builtin {
                    theme_id: id.to_owned(),
                },
            })
        }
        Some("media") => {
            let m = h
                .get("media")
                .and_then(Value::as_object)
                .ok_or_else(|| bad("damaged", "the setup has no media"))?;
            let length = m
                .get("length")
                .and_then(Value::as_u64)
                .filter(|n| *n > 0)
                .ok_or_else(|| bad("damaged", "the media length is not valid"))?;
            if length > MAX_MEDIA {
                return Err(bad("too-large", "the media is over the setup limit"));
            }
            let length = length as usize;
            if length > rest {
                return Err(bad("truncated", "the file ends inside the media"));
            }
            if length < rest {
                return Err(bad("damaged", "unexpected data after the media"));
            }
            let data = &bytes[body_at..];
            let sniffed =
                sniff(data).ok_or_else(|| bad("bad-media", "this is not a picture or video"))?;
            let claimed = m.get("mime").and_then(Value::as_str);
            if claimed != Some(sniffed.mime) {
                return Err(bad("bad-media", "the media is not what the header says"));
            }
            Ok(Setup {
                name,
                body: Body::Media {
                    sniffed,
                    style: style_from(h.get("style"))?,
                    links: links_from(h.get("links"))?,
                    media: body_at..bytes.len(),
                },
            })
        }
        _ => Err(bad("damaged", "the setup kind is not known")),
    }
}

// ---- HTML page ----

fn b64(out: &mut impl Write, data: &[u8]) -> std::io::Result<()> {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut buf = Vec::with_capacity(64 * 1024);
    for chunk in data.chunks(3 * 16 * 1024) {
        buf.clear();
        for c in chunk.chunks(3) {
            let n = (u32::from(c[0]) << 16)
                | (u32::from(*c.get(1).unwrap_or(&0)) << 8)
                | u32::from(*c.get(2).unwrap_or(&0));
            buf.push(A[(n >> 18) as usize & 63]);
            buf.push(A[(n >> 12) as usize & 63]);
            buf.push(if c.len() > 1 {
                A[(n >> 6) as usize & 63]
            } else {
                b'='
            });
            buf.push(if c.len() > 2 {
                A[n as usize & 63]
            } else {
                b'='
            });
        }
        out.write_all(&buf)?;
    }
    Ok(())
}

/// Writes the page: `template` with the setup (header JSON and the media as base64) in place of
/// the placeholder. The JSON sits in a data block, so a `<` in it is escaped.
pub fn write_html(
    out: &mut impl Write,
    template: &str,
    header: &Value,
    media: Option<&[u8]>,
) -> CmdResult<()> {
    if template.len() > MAX_TEMPLATE || template.matches(PLACEHOLDER).count() != 1 {
        return Err(bad("internal", "the page template is not valid"));
    }
    let (head, tail) = template.split_once(PLACEHOLDER).unwrap_or((template, ""));
    let json = serde_json::to_string(header)
        .map_err(|e| bad("internal", e))?
        .replace('<', "\\u003c");
    let io = |e: std::io::Error| bad("write-failed", e);
    out.write_all(head.as_bytes()).map_err(io)?;
    write!(
        out,
        "<script type=\"application/json\" id=\"zrak-setup\">{json}</script>"
    )
    .map_err(io)?;
    if let Some(m) = media {
        write!(
            out,
            "<script type=\"application/octet-stream\" id=\"zrak-media\">"
        )
        .map_err(io)?;
        b64(out, m).map_err(io)?;
        write!(out, "</script>").map_err(io)?;
    }
    out.write_all(tail.as_bytes()).map_err(io)
}

// ---- commands ----

/// Where a setup came from the picker or a drop, waiting for the user to confirm it.
#[derive(Default)]
pub struct SetupState {
    staged: Mutex<Option<(String, PathBuf)>>,
}

/// What the page shows before an imported setup is added.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupSummary {
    pub token: String,
    pub name: String,
    /// `builtin`, `image` or `video`.
    pub kind: String,
    pub theme_id: Option<String>,
    /// `None` = never edited (the page applies its default list).
    pub links: Option<Vec<Value>>,
    pub bytes: u64,
}

fn read_limited(path: &Path) -> CmdResult<Vec<u8>> {
    let meta =
        std::fs::metadata(path).map_err(|_| bad("unreadable", "the file cannot be opened"))?;
    if !meta.is_file() {
        return Err(bad("unreadable", "this is not a file"));
    }
    if meta.len() > MAX_MEDIA + MAX_HEADER as u64 + 12 {
        return Err(bad("too-large", "the file is over the setup limit"));
    }
    std::fs::read(path).map_err(|_| bad("unreadable", "the file cannot be read"))
}

/// Reads and checks `path`, remembers it for `setup_import_confirm`, describes it.
pub fn stage(app: &AppHandle, path: &Path) -> CmdResult<SetupSummary> {
    let bytes = read_limited(path)?;
    let setup = parse(&bytes)?;
    let token = media::new_token();
    *lock(&app.state::<SetupState>().staged) = Some((token.clone(), path.to_path_buf()));
    let (kind, theme_id, links) = match setup.body {
        Body::Builtin { theme_id } => ("builtin", Some(theme_id), None),
        Body::Media { sniffed, links, .. } => (kind_text(sniffed.kind), None, links),
    };
    Ok(SetupSummary {
        token,
        name: setup.name,
        kind: kind.into(),
        theme_id,
        links,
        bytes: bytes.len() as u64,
    })
}

/// A `.zrak` dropped on the launcher: staged in the background, the page is told either way.
pub fn on_drop(app: &AppHandle, path: PathBuf) {
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("setup-drop".into())
        .spawn(move || {
            let event = match stage(&app, &path) {
                Ok(summary) => json!({ "type": "setup-staged", "summary": summary }),
                Err(message) => json!({ "type": "setup-failed", "message": message }),
            };
            lifecycle::emit_main(&app, &event);
        });
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ImportDone {
    Builtin { theme_id: String },
    Media { view: OwnView },
}

fn setups_dir(app: &AppHandle) -> CmdResult<PathBuf> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| bad("write-failed", e))?
        .join("setups");
    std::fs::create_dir_all(&dir).map_err(|e| bad("write-failed", e))?;
    Ok(dir)
}

/// Adds the staged setup: the media is copied under a generated name into the app's own folder,
/// probed like any picked file, and only then listed.
#[tauri::command]
pub async fn setup_import_confirm(app: AppHandle, token: String) -> CmdResult<ImportDone> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = {
            let state = app.state::<SetupState>();
            let mut staged = lock(&state.staged);
            match staged.take() {
                Some((t, p)) if t == token => p,
                other => {
                    *staged = other;
                    return Err(bad("source-gone", "nothing is waiting to be added"));
                }
            }
        };
        let bytes = read_limited(&path)?;
        let setup = parse(&bytes)?;
        let (sniffed, style, links, range) = match setup.body {
            Body::Builtin { theme_id } => return Ok(ImportDone::Builtin { theme_id }),
            Body::Media {
                sniffed,
                style,
                links,
                media,
            } => (sniffed, style, links, media),
        };
        let target =
            setups_dir(&app)?.join(format!("{}.{}", &media::new_token()[..16], sniffed.ext));
        std::fs::write(&target, &bytes[range]).map_err(|e| bad("write-failed", e))?;
        let finish = || -> CmdResult<OwnView> {
            let (real, _) = own::probe_pick(&app, &target)
                .map_err(|_| bad("bad-media", "the app cannot read this picture or video"))?;
            let entry = OwnEntry {
                id: format!("{}{}", own::ID_PREFIX, &media::new_token()[..12]),
                name: setup.name,
                path: real.to_string_lossy().into_owned(),
                style,
                links,
            };
            let view = own::view_of(&entry);
            app.state::<SettingsStore>().update(|s| s.own.push(entry))?;
            Ok(view)
        };
        match finish() {
            Ok(view) => Ok(ImportDone::Media { view }),
            Err(e) => {
                let _ = std::fs::remove_file(&target);
                Err(e)
            }
        }
    })
    .await
    .map_err(|e| bad("internal", e))?
}

/// The user said no: forget the staged file.
#[tauri::command]
pub fn setup_import_cancel(state: State<'_, SetupState>, token: String) {
    let mut staged = lock(&state.staged);
    if staged.as_ref().is_some_and(|(t, _)| *t == token) {
        *staged = None;
    }
}

/// What the share dialog needs before anything is written.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareInfo {
    /// `builtin`, `image` or `video`.
    pub kind: String,
    pub media_bytes: u64,
    pub limit_bytes: u64,
    pub html_limit_bytes: u64,
}

fn entry_of(store: &SettingsStore, id: &str) -> CmdResult<OwnEntry> {
    store
        .get()
        .own
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| bad("source-gone", "this theme is not in the library"))
}

#[tauri::command]
pub fn setup_share_info(store: State<'_, SettingsStore>, id: String) -> CmdResult<ShareInfo> {
    let mut info = ShareInfo {
        kind: "builtin".into(),
        media_bytes: 0,
        limit_bytes: MAX_MEDIA,
        html_limit_bytes: MAX_HTML_MEDIA,
    };
    if !id.starts_with(own::ID_PREFIX) {
        return if crate::cli::valid_theme_id(&id) {
            Ok(info)
        } else {
            Err(bad("damaged", "the theme id is not valid"))
        };
    }
    let entry = entry_of(&store, &id)?;
    let meta = std::fs::metadata(&entry.path)
        .ok()
        .filter(|m| m.is_file())
        .ok_or_else(|| bad("source-gone", "the file does not exist any more"))?;
    info.media_bytes = meta.len();
    // The kind is told by the file's own bytes, as it will be when the setup is written.
    let mut head = [0u8; 16];
    let n = std::fs::File::open(&entry.path)
        .and_then(|mut f| std::io::Read::read(&mut f, &mut head))
        .map_err(|_| bad("unreadable", "the file cannot be read"))?;
    let sniffed =
        sniff(&head[..n]).ok_or_else(|| bad("unsupported", "this file type cannot be shared"))?;
    info.kind = kind_text(sniffed.kind).into();
    Ok(info)
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ShareFormat {
    Zrak,
    Html,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDone {
    pub name: String,
    pub bytes: u64,
}

/// Save dialog, then the file. `name` is used for a built-in theme (an own entry has its own);
/// `template` is the page for `html` (checked: size and exactly one placeholder).
#[tauri::command]
pub async fn setup_export(
    window: WebviewWindow,
    id: String,
    format: ShareFormat,
    name: String,
    template: Option<String>,
    labels: Option<DialogLabels>,
) -> CmdResult<Option<ExportDone>> {
    let app = window.app_handle().clone();
    let labels = labels.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SettingsStore>();
        let own_entry = if id.starts_with(own::ID_PREFIX) {
            Some(entry_of(&store, &id)?)
        } else if crate::cli::valid_theme_id(&id) {
            None
        } else {
            return Err(bad("damaged", "the theme id is not valid"));
        };
        let display = match &own_entry {
            Some(e) => e.name.clone(),
            None => media::sanitize_name(&name),
        };
        // Everything that can be refused is refused before the dialog opens.
        let data = match &own_entry {
            Some(e) => {
                let limit = if format == ShareFormat::Html {
                    MAX_HTML_MEDIA
                } else {
                    MAX_MEDIA
                };
                let len = std::fs::metadata(&e.path)
                    .map_err(|_| bad("source-gone", "the file does not exist any more"))?
                    .len();
                if len > limit {
                    return Err(bad("too-large", "the file is over the limit"));
                }
                Some(
                    std::fs::read(&e.path)
                        .map_err(|_| bad("unreadable", "the file cannot be read"))?,
                )
            }
            None => None,
        };
        let ext = if format == ShareFormat::Zrak {
            "zrak"
        } else {
            "html"
        };
        let Some(picked) = rfd::FileDialog::new()
            .set_parent(&window)
            .set_file_name(format!("{}.{ext}", media::sanitize_name(&display)))
            .add_filter(labels.output.clone(), &[ext])
            .save_file()
        else {
            return Ok(None);
        };
        let mut path = picked;
        if media::ext_of(&path) != ext {
            let mut s = path.into_os_string();
            s.push(format!(".{ext}"));
            path = PathBuf::from(s);
        }
        let part = PathBuf::from(format!("{}.part", path.display()));
        let result = (|| -> CmdResult<u64> {
            let mut file = std::fs::File::create(&part).map_err(|e| bad("write-failed", e))?;
            let mut out = std::io::BufWriter::new(&mut file);
            let builtin = || {
                header_value(
                    &display,
                    Some(id.as_str()),
                    None,
                    &OwnStyle::default(),
                    None,
                )
            };
            match format {
                ShareFormat::Zrak => {
                    let bytes = match (&own_entry, data.as_deref()) {
                        (Some(e), Some(d)) => container_for_entry(e, d)?,
                        _ => encode(&builtin(), &[]),
                    };
                    out.write_all(&bytes).map_err(|e| bad("write-failed", e))?;
                }
                ShareFormat::Html => {
                    let template = template
                        .as_deref()
                        .ok_or_else(|| bad("internal", "no page template"))?;
                    let header = match (&own_entry, data.as_deref()) {
                        (Some(e), Some(d)) => {
                            let s = sniff(d).ok_or_else(|| {
                                bad("unsupported", "this file type cannot be shared")
                            })?;
                            let media = Some((&s, d.len() as u64));
                            header_value(&e.name, None, media, &e.style, e.links.as_deref())
                        }
                        _ => builtin(),
                    };
                    write_html(&mut out, template, &header, data.as_deref())?;
                }
            }
            out.flush().map_err(|e| bad("write-failed", e))?;
            drop(out);
            let bytes = file.metadata().map_or(0, |m| m.len());
            drop(file);
            std::fs::rename(&part, &path).map_err(|e| bad("write-failed", e))?;
            Ok(bytes)
        })();
        match result {
            Ok(bytes) => Ok(Some(ExportDone {
                name: path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                bytes,
            })),
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                Err(e)
            }
        }
    })
    .await
    .map_err(|e| bad("internal", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png() -> Vec<u8> {
        let mut v = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        v.extend_from_slice(&[0u8; 40]);
        v
    }

    fn entry(path: &str, name: &str) -> OwnEntry {
        OwnEntry {
            id: "own-aabbccddeeff".into(),
            name: name.into(),
            path: path.into(),
            style: OwnStyle {
                palette: "mono".into(),
                cols: 120,
                ..OwnStyle::default()
            },
            links: Some(vec![json!({
                "id": "a", "source": "bass", "target": "zoom",
                "amount": 0.5, "smooth": 0.3, "enabled": true
            })]),
        }
    }

    fn container(header: &Value, media: &[u8]) -> Vec<u8> {
        encode(header, media)
    }

    fn media_header(len: u64) -> Value {
        json!({
            "formatVersion": 1, "kind": "media", "name": "x",
            "media": { "mime": "image/png", "kind": "image", "length": len },
            "style": {}, "links": null
        })
    }

    #[test]
    fn a_media_setup_round_trips() {
        let bytes = container_for_entry(&entry(r"C:\media\a.png", "Моя картинка"), &png())
            .unwrap_or_default();
        let setup = parse(&bytes);
        let Ok(Setup {
            name,
            body:
                Body::Media {
                    sniffed,
                    style,
                    links,
                    media,
                },
        }) = setup
        else {
            panic!("did not parse: {setup:?}");
        };
        assert_eq!(name, "Моя картинка");
        assert_eq!(sniffed.mime, "image/png");
        assert_eq!((style.palette.as_str(), style.cols), ("mono", 120));
        assert_eq!(links.map(|l| l.len()), Some(1));
        assert_eq!(&bytes[media], &png()[..]);
    }

    #[test]
    fn a_builtin_setup_round_trips() {
        let h = header_value("Глаз", Some("eye-photo"), None, &OwnStyle::default(), None);
        let setup = parse(&encode(&h, &[]));
        assert_eq!(
            setup,
            Ok(Setup {
                name: "Глаз".into(),
                body: Body::Builtin {
                    theme_id: "eye-photo".into()
                }
            })
        );
    }

    #[test]
    fn the_file_carries_no_path_or_user_name() {
        let secret = r"C:\Users\someone-private\Pictures\holiday\a.png";
        let bytes = container_for_entry(&entry(secret, "picture"), &png()).unwrap_or_default();
        let text = String::from_utf8_lossy(&bytes);
        for needle in ["someone-private", "Pictures", "holiday", "C:\\", "Users"] {
            assert!(!text.contains(needle), "leaked {needle}");
        }
    }

    #[test]
    fn a_version_0_file_opens() {
        let v0 = json!({
            "formatVersion": 0, "kind": "media", "title": "Old one",
            "mime": "image/png", "size": png().len(),
            "palette": "amber", "cols": 100, "charset": "ascii", "weight": 600, "fit": "contain"
        });
        let bytes = container(&v0, &png());
        let Ok(Setup {
            name,
            body: Body::Media { style, links, .. },
        }) = parse(&bytes)
        else {
            panic!("version 0 was refused");
        };
        assert_eq!(name, "Old one");
        assert_eq!(
            (
                style.palette.as_str(),
                style.cols,
                style.charset.as_str(),
                style.weight,
                style.fit.as_str()
            ),
            ("amber", 100, "ascii", 600, "contain")
        );
        assert!(links.is_none());
        let builtin =
            json!({ "formatVersion": 0, "kind": "builtin", "title": "Rain", "theme": "rain" });
        assert_eq!(
            parse(&container(&builtin, &[])).map(|s| s.body),
            Ok(Body::Builtin {
                theme_id: "rain".into()
            })
        );
    }

    #[test]
    fn a_newer_version_says_so() {
        let mut h = media_header(png().len() as u64);
        h["formatVersion"] = json!(2);
        let e = parse(&container(&h, &png())).err().unwrap_or_default();
        assert!(e.starts_with("version-newer"), "{e}");
    }

    #[test]
    fn unknown_fields_are_ignored() {
        let mut h = media_header(png().len() as u64);
        h["futureThing"] = json!({ "a": 1 });
        h["style"] = json!({ "palette": "amber", "glow": 9 });
        h["links"] = json!([{
            "id": "a", "source": "bass", "target": "zoom",
            "amount": 0.5, "smooth": 0.3, "enabled": true, "note": "hi"
        }]);
        assert!(parse(&container(&h, &png())).is_ok());
    }

    fn code(r: CmdResult<Setup>) -> String {
        r.err()
            .unwrap_or_default()
            .split(':')
            .next()
            .unwrap_or("")
            .to_owned()
    }

    #[test]
    fn hostile_files_end_in_a_code_not_a_crash() {
        let good = container(&media_header(png().len() as u64), &png());
        // wrong magic, too short, empty
        let mut wrong = good.clone();
        wrong[0] = b'X';
        assert_eq!(code(parse(&wrong)), "not-setup");
        assert_eq!(code(parse(&good[..5])), "not-setup");
        assert_eq!(code(parse(&[])), "not-setup");
        // truncated inside the header and inside the media
        assert_eq!(code(parse(&good[..20])), "truncated");
        assert_eq!(code(parse(&good[..good.len() - 3])), "truncated");
        // trailing garbage
        let mut more = good.clone();
        more.push(0);
        assert_eq!(code(parse(&more)), "damaged");
        // a declared header of 4 GiB, and of zero
        let mut huge = good.clone();
        huge[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(code(parse(&huge)), "damaged");
        huge[8..12].copy_from_slice(&0u32.to_le_bytes());
        assert_eq!(code(parse(&huge)), "damaged");
        // a declared media of 10 TB
        let h = media_header(10_000_000_000_000);
        assert_eq!(code(parse(&container(&h, &png()))), "too-large");
        // a declared media longer than the file
        let h = media_header(png().len() as u64 + 100);
        assert_eq!(code(parse(&container(&h, &png()))), "truncated");
        // header that is not JSON
        let mut junk = MAGIC.to_vec();
        junk.extend_from_slice(&3u32.to_le_bytes());
        junk.extend_from_slice(b"{{{");
        assert_eq!(code(parse(&junk)), "damaged");
    }

    #[test]
    fn forged_media_is_refused() {
        // claims to be a PNG, is text
        let text = b"hello, this is not a picture at all";
        let h = media_header(text.len() as u64);
        assert_eq!(code(parse(&container(&h, text))), "bad-media");
        // claims video/mp4, is a PNG
        let mut h = media_header(png().len() as u64);
        h["media"]["mime"] = json!("video/mp4");
        assert_eq!(code(parse(&container(&h, &png()))), "bad-media");
        // an executable pretending to be anything
        let mz = b"MZ\x90\x00\x03\x00\x00\x00";
        assert_eq!(
            code(parse(&container(&media_header(mz.len() as u64), mz))),
            "bad-media"
        );
    }

    #[test]
    fn forged_look_and_links_are_refused() {
        let len = png().len() as u64;
        let with = |f: &dyn Fn(&mut Value)| {
            let mut h = media_header(len);
            f(&mut h);
            code(parse(&container(&h, &png())))
        };
        assert_eq!(with(&|h| h["style"] = json!({ "cols": 9 })), "bad-look");
        assert_eq!(
            with(&|h| h["style"] = json!({ "palette": "../../x" })),
            "bad-look"
        );
        assert_eq!(
            with(&|h| h["style"] = json!({ "weight": "700" })),
            "bad-look"
        );
        assert_eq!(with(&|h| h["style"] = json!(7)), "bad-look");
        assert_eq!(with(&|h| h["links"] = json!("x")), "bad-look");
        assert_eq!(
            with(
                &|h| h["links"] = json!([{ "id": "a", "source": "keys", "target": "zoom", "amount": 0, "smooth": 0, "enabled": true }])
            ),
            "bad-look"
        );
        // four hundred links fit in the header cap and is still too many
        let many: Vec<Value> = (0..400)
            .map(|i| json!({ "id": format!("l{i}"), "source": "bass", "target": "zoom", "amount": 0.5, "smooth": 0.3, "enabled": true }))
            .collect();
        assert_eq!(with(&|h| h["links"] = json!(many)), "bad-look");
    }

    #[test]
    fn a_million_links_do_not_fit_the_header_cap() {
        let many: Vec<Value> = (0..1_000_000)
            .map(|i| json!({ "id": format!("l{i}") }))
            .collect();
        let mut h = media_header(png().len() as u64);
        h["links"] = json!(many);
        assert_eq!(code(parse(&container(&h, &png()))), "damaged");
    }

    #[test]
    fn names_with_paths_or_control_characters() {
        let len = png().len() as u64;
        let mut h = media_header(len);
        h["name"] = json!("..\\..\\Windows\\system32/x");
        let Ok(Setup { name, .. }) = parse(&container(&h, &png())) else {
            panic!("a path-like name must still read as text");
        };
        assert!(!name.contains('\\') && !name.contains('/'), "{name}");
        h["name"] = json!("nul\u{0}byte");
        assert_eq!(code(parse(&container(&h, &png()))), "damaged");
        h["name"] = json!(7);
        assert_eq!(code(parse(&container(&h, &png()))), "damaged");
        let mut b =
            json!({ "formatVersion": 1, "kind": "builtin", "name": "x", "themeId": "../evil" });
        assert_eq!(code(parse(&container(&b, &[]))), "damaged");
        b["themeId"] = json!("own-aabbccddeeff");
        assert_eq!(code(parse(&container(&b, &[]))), "damaged");
    }

    #[test]
    fn sniffing_tells_real_types() {
        assert_eq!(sniff(&png()).map(|s| s.ext), Some("png"));
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0]).map(|s| s.ext), Some("jpg"));
        assert_eq!(sniff(b"\0\0\0\x18ftypmp42....").map(|s| s.ext), Some("mp4"));
        assert_eq!(sniff(b"\0\0\0\x14ftypqt  ....").map(|s| s.ext), Some("mov"));
        assert_eq!(
            sniff(&[0x1A, 0x45, 0xDF, 0xA3, 0]).map(|s| s.ext),
            Some("webm")
        );
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 ").map(|s| s.ext), Some("webp"));
        assert_eq!(sniff(b"#!/bin/sh\n"), None);
    }

    #[test]
    fn the_html_page_holds_the_setup_and_cannot_be_broken_out_of() {
        let template = "<html><body><!--ZRAK:SETUP--><script>run()</script></body></html>";
        let mut h = media_header(4);
        h["name"] = json!("</script><script>alert(1)</script>");
        let mut out = Vec::new();
        assert!(write_html(&mut out, template, &h, Some(&[1, 2, 3, 4])).is_ok());
        let html = String::from_utf8_lossy(&out).into_owned();
        assert_eq!(html.matches("</script>").count(), 3); // setup, media, player
        assert!(html.contains("AQIDBA==")); // base64 of 1,2,3,4
        assert!(!html.contains("alert(1)</script>"));
        assert!(!html.contains("http://") && !html.contains("https://"));
        // no placeholder or two placeholders: refused
        assert!(write_html(&mut Vec::new(), "<html></html>", &h, None).is_err());
        assert!(write_html(
            &mut Vec::new(),
            &format!("{PLACEHOLDER}{PLACEHOLDER}"),
            &h,
            None
        )
        .is_err());
    }

    #[test]
    fn base64_matches_the_standard() {
        let mut out = Vec::new();
        for (input, want) in [
            (&b""[..], ""),
            (b"f", "Zg=="),
            (b"fo", "Zm8="),
            (b"foo", "Zm9v"),
            (b"foob", "Zm9vYg=="),
        ] {
            out.clear();
            assert!(b64(&mut out, input).is_ok());
            assert_eq!(String::from_utf8_lossy(&out), want);
        }
    }

    /// Writes real pages for the browser check (`apps/launcher/scripts/check-html.mjs`); skipped
    /// in a normal run.
    #[test]
    #[ignore = "needs ZRAK_TEMPLATE, ZRAK_MEDIA and ZRAK_OUT"]
    fn write_html_samples() {
        let var = |k: &str| std::env::var(k).unwrap_or_default();
        let template = std::fs::read_to_string(var("ZRAK_TEMPLATE")).unwrap_or_default();
        let media = std::fs::read(var("ZRAK_MEDIA")).unwrap_or_default();
        let out = PathBuf::from(var("ZRAK_OUT"));
        let builtin = header_value(
            "Eye photo",
            Some("eye-photo"),
            None,
            &OwnStyle::default(),
            None,
        );
        let mut f =
            std::fs::File::create(out.join("builtin.html")).unwrap_or_else(|e| panic!("{e}"));
        assert!(write_html(&mut f, &template, &builtin, None).is_ok());
        let sniffed = sniff(&media).unwrap_or_else(|| panic!("the sample media is not recognised"));
        let h = header_value(
            "Sample",
            None,
            Some((&sniffed, media.len() as u64)),
            &OwnStyle::default(),
            None,
        );
        let mut f = std::fs::File::create(out.join("media.html")).unwrap_or_else(|e| panic!("{e}"));
        assert!(write_html(&mut f, &template, &h, Some(&media)).is_ok());
    }
}
