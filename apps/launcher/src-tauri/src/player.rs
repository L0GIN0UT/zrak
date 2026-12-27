//! A shared setup as a program: a copy of this exe with the setup appended and a footer.
//!
//! Layout of a player: `[the exe][the setup container][footer]`, the footer being `len: u64 LE`,
//! `crc32: u32 LE` of the container and the 8 magic bytes. At start the app reads the last 20 bytes
//! of its own file FIRST: no magic = the launcher as usual; magic = a player, and then the container
//! must be whole (length and checksum) and pass `setup::parse` like any imported file, or the app
//! says so and exits without opening anything. A player has no library and no settings file: its
//! settings live in memory, sound and typing analysis start off, and the setup's files are
//! extracted into a folder of the system temp directory that is deleted at exit.

use serde_json::json;
use std::io::{Read, Seek, SeekFrom, Write};
#[cfg(feature = "spike")]
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

use crate::media;
use crate::own::{OwnEntry, OwnStyle};
use crate::scheme::ThemeScheme;
use crate::setup::{self, Body, Setup};
use crate::util::{lock, CmdResult};

pub const MAGIC: &[u8; 8] = b"ZRAKPLAY";
pub const FOOTER_LEN: u64 = 20;
/// The largest container a player may carry: what `setup::parse` accepts anyway.
const MAX_CONTAINER: u64 = setup::MAX_MEDIA + 64 * 1024 + 12;
/// The id the player's own entry has in its in-memory library.
pub const ENTRY_ID: &str = "own-player";

// ---- the footer ----

/// CRC-32 (IEEE), bitwise: setups are read once, speed does not matter.
pub fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= u32::from(b);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

pub fn footer(container: &[u8]) -> [u8; FOOTER_LEN as usize] {
    let mut f = [0u8; FOOTER_LEN as usize];
    f[..8].copy_from_slice(&(container.len() as u64).to_le_bytes());
    f[8..12].copy_from_slice(&crc32(container).to_le_bytes());
    f[12..].copy_from_slice(MAGIC);
    f
}

/// Where the container sits in a file that ends in a footer.
#[derive(Debug, PartialEq, Eq)]
struct Located {
    /// Length of the program part (everything before the container).
    base: u64,
    len: u64,
    crc: u32,
}

fn damaged(why: &str) -> String {
    media::err(
        "damaged",
        format!("the program's tail is not valid ({why})"),
    )
}

/// Reads only the last 20 bytes: `None` when the file is no player (no magic).
fn locate<R: Read + Seek>(r: &mut R) -> CmdResult<Option<Located>> {
    let file_len = r
        .seek(SeekFrom::End(0))
        .map_err(|e| damaged(&e.to_string()))?;
    if file_len < FOOTER_LEN {
        return Ok(None);
    }
    r.seek(SeekFrom::Start(file_len - FOOTER_LEN))
        .map_err(|e| damaged(&e.to_string()))?;
    let mut f = [0u8; FOOTER_LEN as usize];
    r.read_exact(&mut f).map_err(|e| damaged(&e.to_string()))?;
    if &f[12..] != MAGIC {
        return Ok(None);
    }
    let len = u64::from_le_bytes([f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7]]);
    let crc = u32::from_le_bytes([f[8], f[9], f[10], f[11]]);
    let room = file_len - FOOTER_LEN;
    if len == 0 || len > MAX_CONTAINER || len > room {
        return Err(damaged("length"));
    }
    Ok(Some(Located {
        base: room - len,
        len,
        crc,
    }))
}

/// The container of a player and where the program part ends; `None` for a plain launcher.
pub fn read_tail<R: Read + Seek>(r: &mut R) -> CmdResult<Option<(u64, Vec<u8>)>> {
    let Some(at) = locate(r)? else {
        return Ok(None);
    };
    r.seek(SeekFrom::Start(at.base))
        .map_err(|e| damaged(&e.to_string()))?;
    let mut data = vec![0u8; at.len as usize];
    r.read_exact(&mut data).map_err(|_| damaged("short"))?;
    if crc32(&data) != at.crc {
        return Err(damaged("checksum"));
    }
    Ok(Some((at.base, data)))
}

/// Writes a player: this program, then the container, then the footer. If this program is itself a
/// player its old tail is left out.
pub fn write_player(out: &mut impl Write, container: &[u8]) -> CmdResult<()> {
    let io = |e: std::io::Error| media::err("write-failed", e);
    let exe = std::env::current_exe().map_err(io)?;
    let mut f = std::fs::File::open(&exe).map_err(io)?;
    let base = match locate(&mut f) {
        Ok(Some(at)) => at.base,
        _ => f.metadata().map_err(io)?.len(),
    };
    f.seek(SeekFrom::Start(0)).map_err(io)?;
    let copied = std::io::copy(&mut f.take(base), out).map_err(io)?;
    if copied != base {
        return Err(media::err(
            "write-failed",
            "the program file changed while copying",
        ));
    }
    out.write_all(container).map_err(io)?;
    out.write_all(&footer(container)).map_err(io)
}

/// Size of this program without a tail (what a shared program adds the setup to).
pub fn own_exe_len() -> u64 {
    let Ok(exe) = std::env::current_exe() else {
        return 0;
    };
    let Ok(mut f) = std::fs::File::open(exe) else {
        return 0;
    };
    match locate(&mut f) {
        Ok(Some(at)) => at.base,
        _ => f.metadata().map_or(0, |m| m.len()),
    }
}

// ---- start-up ----

/// A player's setup, read and checked.
pub struct Found {
    pub setup: Setup,
    bytes: Vec<u8>,
}

/// Looks at this program's own tail. `Err` carries the code for a damaged tail or setup.
pub fn detect() -> CmdResult<Option<Found>> {
    let exe = std::env::current_exe().map_err(|e| damaged(&e.to_string()))?;
    let mut f = std::fs::File::open(exe).map_err(|e| damaged(&e.to_string()))?;
    let Some((_, bytes)) = read_tail(&mut f)? else {
        return Ok(None);
    };
    let setup = setup::parse(&bytes)?;
    Ok(Some(Found { setup, bytes }))
}

/// A damaged player says so and exits; nothing opens. `quiet` (a timed check run) skips the dialog.
pub fn fatal(error: &str, quiet: bool) -> ! {
    eprintln!("asci-launcher: {error}");
    if !quiet {
        let _ = rfd::MessageDialog::new()
            .set_title("Zrak")
            .set_description(crate::locale::text(crate::locale::Text::PlayerDamaged))
            .set_level(rfd::MessageLevel::Error)
            .show();
    }
    std::process::exit(3)
}

/// What the running player knows about itself.
pub struct PlayerState {
    pub name: String,
    pub theme_id: String,
    kind: &'static str,
    /// The colour scheme a built-in theme's setup carries.
    colours: Option<ThemeScheme>,
    dir: PathBuf,
    marker: Option<PathBuf>,
    scene: Mutex<String>,
}

pub fn is_active(app: &AppHandle) -> bool {
    app.try_state::<PlayerState>().is_some()
}

pub fn state(app: &AppHandle) -> Option<tauri::State<'_, PlayerState>> {
    app.try_state::<PlayerState>()
}

/// Extracts what the setup carries into a temp folder and builds the in-memory entry the page opens
/// like any library theme. The folder is the player's own: `zrak-player-<pid>`.
pub fn prepare(
    found: Found,
    marker: Option<PathBuf>,
) -> CmdResult<(PlayerState, Option<OwnEntry>)> {
    let dir = std::env::temp_dir().join(format!("zrak-player-{}", std::process::id()));
    let io = |e: std::io::Error| media::err("write-failed", e);
    std::fs::create_dir_all(&dir).map_err(io)?;
    let name = found.setup.name.clone();
    let entry = |path: PathBuf, style: OwnStyle, links, code| OwnEntry {
        id: ENTRY_ID.into(),
        name: name.clone(),
        path: path.to_string_lossy().into_owned(),
        style,
        links,
        code,
        audio: None,
    };
    let mut scheme = None;
    let (kind, theme_id, own_entry) = match found.setup.body {
        Body::Builtin {
            theme_id,
            scheme: colours,
        } => {
            scheme = colours;
            ("builtin", theme_id, None)
        }
        Body::Media {
            sniffed,
            style,
            links,
            media,
        } => {
            let path = dir.join(format!("media.{}", sniffed.ext));
            std::fs::write(&path, &found.bytes[media]).map_err(io)?;
            let kind = if sniffed.kind == media::MediaKind::Video {
                "video"
            } else {
                "image"
            };
            (
                kind,
                ENTRY_ID.to_owned(),
                Some(entry(path, style, links, None)),
            )
        }
        Body::Code { meta, code } => {
            let path = dir.join("scene.js");
            std::fs::write(&path, &found.bytes[code]).map_err(io)?;
            (
                "code",
                ENTRY_ID.to_owned(),
                Some(entry(path, OwnStyle::default(), None, Some(meta))),
            )
        }
    };
    let state = PlayerState {
        name,
        theme_id,
        kind,
        colours: scheme,
        dir,
        marker,
        scene: Mutex::new("starting".into()),
    };
    state.write_marker();
    Ok((state, own_entry))
}

impl PlayerState {
    /// The theme and the colour scheme the setup brought, if it brought one.
    pub fn scheme(&self) -> Option<(String, ThemeScheme)> {
        self.colours.clone().map(|s| (self.theme_id.clone(), s))
    }

    fn write_marker(&self) {
        let Some(path) = &self.marker else { return };
        let value = json!({
            "player": true,
            "kind": self.kind,
            "name": self.name,
            "scene": *lock(&self.scene),
        });
        let _ = crate::stats::write_json_atomic(path, &value);
    }
}

/// Deletes the extracted files (at exit).
pub fn cleanup(app: &AppHandle) {
    if let Some(p) = state(app) {
        let _ = std::fs::remove_dir_all(&p.dir);
    }
}

// ---- commands ----

/// «На обои» / «Вернуть обои»: the tray (the way out of wallpaper mode) appears only now.
#[tauri::command]
pub async fn player_wallpaper(app: AppHandle, on: bool) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(p) = state(&app) else {
            return Err("this is not a player".to_owned());
        };
        if !on {
            crate::runs::stop_all_wallpapers(&app);
            return Ok(());
        }
        if !crate::tray::exists(&app) {
            let (tx, rx) = std::sync::mpsc::channel();
            let h = app.clone();
            app.run_on_main_thread(move || {
                let _ = tx.send(crate::tray::build(&h, false).map_err(|e| e.to_string()));
            })
            .map_err(|e| e.to_string())?;
            rx.recv_timeout(std::time::Duration::from_secs(5))
                .map_err(|e| e.to_string())??;
        }
        crate::runs::start_wallpaper_all(&app, &p.theme_id, &p.name).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Native full screen for the player's window (the page's own fullscreen API is not relied on).
#[tauri::command]
pub fn player_fullscreen(window: tauri::WebviewWindow, on: bool) -> CmdResult<()> {
    window.set_fullscreen(on).map_err(|e| e.to_string())
}

/// The page tells how the scene went (`running`, or `failed: <reason>`); only a check reads it.
#[tauri::command]
pub fn player_status(app: AppHandle, scene: String) {
    if let Some(p) = state(&app) {
        *lock(&p.scene) = scene
            .chars()
            .filter(|c| !c.is_control())
            .take(200)
            .collect();
        p.write_marker();
    }
}

// ---- the check path (spike builds) ----

/// `--make-player <out.exe> --make-player-from <setup.zrak>`: validates the setup like an import
/// does and writes a player, no dialogs. Both paths must be in the system temp folder.
#[cfg(feature = "spike")]
pub fn make(out: &Path, from: &Path) -> CmdResult<()> {
    let bytes = std::fs::read(from).map_err(|e| media::err("unreadable", e))?;
    setup::parse(&bytes)?;
    let mut f = std::fs::File::create(out).map_err(|e| media::err("write-failed", e))?;
    write_player(&mut f, &bytes)
}

#[cfg(feature = "spike")]
pub fn temp_path(path: &Path, ext: &str) -> Result<PathBuf, String> {
    let temp = std::env::temp_dir()
        .canonicalize()
        .map_err(|e| format!("temp folder: {e}"))?;
    let parent = path
        .parent()
        .ok_or("no parent folder")?
        .canonicalize()
        .map_err(|e| format!("folder: {e}"))?;
    let name = path.file_name().ok_or("no file name")?;
    if !path.is_absolute() || !parent.starts_with(&temp) || media::ext_of(path) != ext {
        return Err(format!(
            "'{}' must be a .{ext} file in the temp folder",
            path.display()
        ));
    }
    Ok(parent.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setup::{encode, header_value};
    use std::io::Cursor;

    fn container() -> Vec<u8> {
        let h = header_value("Глаз", Some("eye-photo"), None, &OwnStyle::default(), None);
        encode(&h, &[])
    }

    fn player_bytes(program: &[u8], container: &[u8]) -> Vec<u8> {
        let mut v = program.to_vec();
        v.extend_from_slice(container);
        v.extend_from_slice(&footer(container));
        v
    }

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
    }

    #[test]
    fn a_whole_tail_round_trips_and_a_plain_program_has_none() {
        let c = container();
        let file = player_bytes(&[7u8; 1000], &c);
        let got = read_tail(&mut Cursor::new(file));
        assert_eq!(got, Ok(Some((1000, c.clone()))));
        assert!(setup::parse(&c).is_ok());
        assert_eq!(read_tail(&mut Cursor::new(vec![7u8; 1000])), Ok(None));
        assert_eq!(read_tail(&mut Cursor::new(Vec::<u8>::new())), Ok(None));
        assert_eq!(read_tail(&mut Cursor::new(vec![0u8; 19])), Ok(None));
    }

    fn code(r: CmdResult<Option<(u64, Vec<u8>)>>) -> String {
        r.err()
            .unwrap_or_default()
            .split(':')
            .next()
            .unwrap_or("")
            .to_owned()
    }

    #[test]
    fn hostile_tails_end_in_a_message_not_a_crash() {
        let c = container();
        let good = player_bytes(&[7u8; 100], &c);
        // a flipped byte inside the container: checksum
        let mut flipped = good.clone();
        flipped[100 + 14] ^= 0xFF;
        assert_eq!(code(read_tail(&mut Cursor::new(flipped))), "damaged");
        // truncated: the footer is cut, so there is no magic and it reads as a plain program
        assert_eq!(
            read_tail(&mut Cursor::new(good[..good.len() - 1].to_vec())),
            Ok(None)
        );
        // the container is cut but the footer kept: the length no longer fits
        let mut cut = good[..100].to_vec();
        cut.extend_from_slice(&good[good.len() - FOOTER_LEN as usize..]);
        assert_eq!(code(read_tail(&mut Cursor::new(cut))), "damaged");
        // lengths: zero, huge, u64::MAX, larger than the file
        for len in [0u64, MAX_CONTAINER + 1, u64::MAX, 100_000] {
            let mut f = vec![1u8; 64];
            f.extend_from_slice(&len.to_le_bytes());
            f.extend_from_slice(&0u32.to_le_bytes());
            f.extend_from_slice(MAGIC);
            assert_eq!(code(read_tail(&mut Cursor::new(f))), "damaged", "len {len}");
        }
        // the magic with no room for a footer in front of it: a plain program
        assert_eq!(
            read_tail(&mut Cursor::new([MAGIC.as_slice()].concat())),
            Ok(None)
        );
        // a whole tail around something that is no setup: the tail is fine, parse refuses it
        let junk = player_bytes(&[7u8; 10], b"not a setup at all, just text");
        let (_, data) = read_tail(&mut Cursor::new(junk))
            .unwrap_or_default()
            .unwrap_or_default();
        assert!(setup::parse(&data).is_err());
    }

    #[test]
    fn the_old_tail_of_a_player_is_not_copied_into_the_next_one() {
        let c = container();
        let file = player_bytes(&[9u8; 500], &c);
        let at = locate(&mut Cursor::new(file.clone()));
        assert_eq!(
            at,
            Ok(Some(Located {
                base: 500,
                len: c.len() as u64,
                crc: crc32(&c)
            }))
        );
    }
}
