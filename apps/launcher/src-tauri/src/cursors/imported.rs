//! Imported cursor sets on disk: one folder per set with a file per role, written by this code,
//! and a small manifest with the display name. The pack's original files are not kept.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use super::pack::{map_roles, Failure, Files};
use super::parse;
use super::raster::resample;
use super::sets::Role;
use crate::cursors::file::Art;
use crate::util::CmdResult;

pub const MAX_SETS: usize = 32;
/// Which picture of a pack's file is kept: the one closest to this side, at its own size.
const KEEP_SIDE: u32 = 128;
/// Animations longer than this are not kept larger than [`KEEP_SIDE`].
const LONG: usize = 32;
/// The stored files of one set together: a small input can ask for far more than it holds.
const MAX_SET_BYTES: usize = 48 * 1024 * 1024;
const MAX_NAME: usize = 60;
const MANIFEST: &str = "manifest.json";
const VERSION: u32 = 1;
const PREFIX: &str = "pack-";
/// A stored file: at most 128 frames of 256 x 256, plus headers.
const MAX_STORED: u64 = 40 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
struct Manifest {
    version: u32,
    name: String,
    /// Role id to file extension.
    roles: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Info {
    pub id: String,
    pub name: String,
    pub roles: Vec<Role>,
}

/// What an import made.
#[derive(Debug, Serialize)]
pub struct Imported {
    pub id: String,
    pub name: String,
    pub roles: Vec<&'static str>,
    /// Cursor files of the pack that are not used.
    pub skipped: usize,
}

/// An id this code generates: never a path, never a built-in name.
pub fn is_id(id: &str) -> bool {
    id.strip_prefix(PREFIX).is_some_and(|hex| {
        hex.len() == 12 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

fn new_id() -> CmdResult<String> {
    let mut bytes = [0u8; 6];
    getrandom::fill(&mut bytes).map_err(|e| format!("no random numbers: {e}"))?;
    Ok(bytes.iter().fold(PREFIX.to_owned(), |mut id, b| {
        id.push_str(&format!("{b:02x}"));
        id
    }))
}

/// One line without control or direction characters, not too long, never empty.
pub fn clean_name(raw: &str) -> String {
    let hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    };
    let name: String = raw.chars().filter(|&c| !hidden(c)).collect();
    let name: String = name.trim().chars().take(MAX_NAME).collect();
    let name = name.trim_end();
    if name.is_empty() {
        "Cursors".into()
    } else {
        name.to_owned()
    }
}

fn read_bounded(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

/// The set `id` under `library`, when it exists and its manifest is sound.
pub fn info(library: &Path, id: &str) -> Option<Info> {
    if !is_id(id) {
        return None;
    }
    let bytes = read_bounded(&library.join(id).join(MANIFEST), 64 * 1024)?;
    let manifest: Manifest = serde_json::from_slice(&bytes).ok()?;
    let roles: Vec<Role> = Role::ALL
        .into_iter()
        .filter(|r| manifest.roles.contains_key(r.id()))
        .collect();
    (manifest.version == VERSION && roles.contains(&Role::Arrow)).then(|| Info {
        id: id.to_owned(),
        name: clean_name(&manifest.name),
        roles,
    })
}

/// Every imported set, by name.
pub fn list(library: &Path) -> Vec<Info> {
    let Ok(entries) = std::fs::read_dir(library) else {
        return Vec::new();
    };
    let mut sets: Vec<Info> = entries
        .flatten()
        .filter_map(|e| info(library, &e.file_name().to_string_lossy()))
        .collect();
    sets.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
    sets
}

/// The stored cursor of one role at its stored size. The path is built from the role, never from
/// anything the manifest says beyond the choice between the two extensions.
pub fn load(library: &Path, id: &str, role: Role, target: u32) -> Option<Art> {
    info(library, id)?;
    let dir = library.join(id);
    let bytes = ["cur", "ani"]
        .iter()
        .find_map(|ext| read_bounded(&dir.join(format!("{}.{ext}", role.id())), MAX_STORED))?;
    parse::cursor(&bytes, target).ok()
}

/// The same picture at `size`: area-weighted in both directions, so whole-number enlargements
/// stay sharp.
pub fn fit(art: Art, size: u32) -> Art {
    let from = art.frames.first().map_or(size, |f| f.size).max(1);
    let spot = |v: u32| (v * size / from).min(size.saturating_sub(1));
    Art {
        hotspot: (spot(art.hotspot.0), spot(art.hotspot.1)),
        frames: art.frames.iter().map(|f| resample(f, size)).collect(),
        rates: art.rates,
    }
}

/// Writes the files of an imported set at `size` into `dir`.
pub fn render(library: &Path, id: &str, size: u32, dir: &Path) -> CmdResult<Vec<(Role, PathBuf)>> {
    let fail = |e: std::io::Error| format!("cursor files: {e}");
    let set = info(library, id).ok_or("the imported set is gone")?;
    std::fs::create_dir_all(dir).map_err(fail)?;
    let mut files = Vec::with_capacity(set.roles.len());
    for role in set.roles {
        let art = load(library, id, role, KEEP_SIDE)
            .ok_or_else(|| format!("the stored {} cursor is damaged", role.id()))?;
        let art = fit(art, size);
        let bytes = art.encode().ok_or("a cursor without a picture")?;
        let path = dir.join(format!("{}.{}", role.id(), art.extension()));
        std::fs::write(&path, bytes).map_err(fail)?;
        files.push((role, path));
    }
    Ok(files)
}

/// Decodes a pack and stores it as a new set.
pub fn import(library: &Path, name: &str, pack: &Files) -> Result<Imported, Failure> {
    import_within(library, name, pack, MAX_SET_BYTES)
}

fn import_within(
    library: &Path,
    name: &str,
    pack: &Files,
    budget: usize,
) -> Result<Imported, Failure> {
    if list(library).len() >= MAX_SETS {
        return Err(Failure::Limit);
    }
    let mapping = map_roles(pack);
    if !mapping.contains_key(&Role::Arrow) {
        return Err(Failure::Empty);
    }
    let id = new_id().map_err(|_| Failure::Unreadable)?;
    let staging = library.join(format!("{id}.tmp"));
    let name = clean_name(name);
    let made = store(library, &staging, id, name, pack, &mapping, budget);
    if made.is_err() {
        if let Err(e) = std::fs::remove_dir_all(&staging) {
            if e.kind() != std::io::ErrorKind::NotFound {
                eprintln!("asci-launcher: a half-imported cursor set stays: {e}");
            }
        }
    }
    made
}

fn store(
    library: &Path,
    staging: &Path,
    id: String,
    name: String,
    pack: &Files,
    mapping: &BTreeMap<Role, String>,
    budget: usize,
) -> Result<Imported, Failure> {
    let io = |_: std::io::Error| Failure::Unreadable;
    std::fs::create_dir_all(staging).map_err(io)?;
    let mut roles = BTreeMap::new();
    let mut used: Vec<&str> = Vec::new();
    let mut stored = 0;
    for (&role, file) in mapping {
        let Some(bytes) = pack.files.get(file) else {
            continue;
        };
        let art = match parse::cursor(bytes, KEEP_SIDE) {
            Ok(art) => art,
            // Without the arrow there is no set; any other role just stays the user's own.
            Err(e) if role == Role::Arrow => {
                return Err(match e {
                    parse::Bad::TooLarge => Failure::TooLarge,
                    _ => Failure::Unreadable,
                })
            }
            Err(_) => continue,
        };
        let long = art.frames.len() > LONG;
        let art = match art.frames.first() {
            Some(frame) if long && frame.size > KEEP_SIDE => fit(art, KEEP_SIDE),
            _ => art,
        };
        let data = art.encode().ok_or(Failure::Unreadable)?;
        stored += data.len();
        if stored > budget {
            return Err(Failure::TooLarge);
        }
        let path = staging.join(format!("{}.{}", role.id(), art.extension()));
        std::fs::write(path, data).map_err(io)?;
        roles.insert(role.id().to_owned(), art.extension().to_owned());
        used.push(file);
    }
    let cursor_files = pack
        .files
        .keys()
        .filter(|n| !n.ends_with(".inf") && !used.contains(&n.as_str()))
        .count();
    let manifest = Manifest {
        version: VERSION,
        name: name.clone(),
        roles,
    };
    let text = serde_json::to_vec(&manifest).map_err(|_| Failure::Unreadable)?;
    std::fs::write(staging.join(MANIFEST), text).map_err(io)?;
    std::fs::rename(staging, library.join(&id)).map_err(io)?;
    Ok(Imported {
        roles: Role::ALL
            .into_iter()
            .filter(|r| manifest.roles.contains_key(r.id()))
            .map(Role::id)
            .collect(),
        id,
        name,
        skipped: pack.skipped + cursor_files,
    })
}

pub fn remove(library: &Path, id: &str) -> CmdResult<()> {
    if !is_id(id) {
        return Err("not an imported cursor set".into());
    }
    std::fs::remove_dir_all(library.join(id)).map_err(|e| format!("cursor set not removed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cursors::file::{ani, cur};
    use crate::cursors::raster::Image;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zrak-imported-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn picture(size: u32) -> Image {
        Image {
            size,
            rgba: vec![200; (size * size * 4) as usize],
        }
    }

    fn pack() -> Files {
        let mut pack = Files::default();
        pack.files
            .insert("arrow.cur".into(), cur(&picture(48), (6, 3)));
        pack.files.insert(
            "busy.ani".into(),
            ani(&[picture(32), picture(32)], (16, 16), &[5, 7]),
        );
        pack.files.insert("link.cur".into(), b"broken".to_vec());
        pack.files.insert("extra.cur".into(), b"unused".to_vec());
        pack
    }

    #[test]
    fn a_pack_is_stored_listed_rendered_and_removed() {
        let library = temp("round");
        let Ok(done) = import(&library, " My\u{202e} pack\n", &pack()) else {
            panic!("not imported");
        };
        assert!(is_id(&done.id) && done.name == "My pack");
        assert_eq!(done.roles, ["arrow", "wait"]);
        assert_eq!(done.skipped, 2);
        let listed = list(&library);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].roles, [Role::Arrow, Role::Wait]);
        assert_eq!(listed[0].name, "My pack");
        let out = temp("render");
        let files = render(&library, &done.id, 96, &out);
        assert!(files.is_ok_and(|f| f.len() == 2));
        let arrow = std::fs::read(out.join("arrow.cur")).unwrap_or_default();
        assert!(
            parse::cursor(&arrow, 96).is_ok_and(|a| a.frames[0].size == 96 && a.hotspot == (12, 6))
        );
        let wait = std::fs::read(out.join("wait.ani")).unwrap_or_default();
        assert!(parse::cursor(&wait, 96).is_ok_and(|a| a.rates == [5, 7]));
        assert!(load(&library, &done.id, Role::Hand, 32).is_none());
        assert!(remove(&library, &done.id).is_ok());
        assert!(list(&library).is_empty());
        let _ = std::fs::remove_dir_all(library);
        let _ = std::fs::remove_dir_all(out);
    }

    #[test]
    fn without_a_usable_arrow_nothing_is_stored() {
        let library = temp("arrow");
        let mut only = Files::default();
        only.files
            .insert("busy.cur".into(), cur(&picture(32), (0, 0)));
        assert_eq!(import(&library, "x", &only).err(), Some(Failure::Empty));
        only.files.insert("arrow.cur".into(), b"broken".to_vec());
        assert_eq!(
            import(&library, "x", &only).err(),
            Some(Failure::Unreadable)
        );
        assert_eq!(
            std::fs::read_dir(&library).map(Iterator::count).ok(),
            Some(0)
        );
        let _ = std::fs::remove_dir_all(library);
    }

    #[test]
    fn the_number_of_sets_is_limited() {
        let library = temp("limit");
        let mut small = Files::default();
        small
            .files
            .insert("arrow.cur".into(), cur(&picture(32), (0, 0)));
        for _ in 0..MAX_SETS {
            assert!(import(&library, "x", &small).is_ok());
        }
        assert_eq!(import(&library, "x", &small).err(), Some(Failure::Limit));
        let _ = std::fs::remove_dir_all(library);
    }

    #[test]
    fn a_set_is_bounded_and_long_animations_are_kept_small() {
        let library = temp("budget");
        let mut long = Files::default();
        long.files
            .insert("arrow.cur".into(), cur(&picture(32), (0, 0)));
        let frames = vec![picture(160); LONG + 1];
        long.files
            .insert("busy.ani".into(), ani(&frames, (80, 80), &[1]));
        assert_eq!(
            import_within(&library, "x", &long, 1 << 20).err(),
            Some(Failure::TooLarge)
        );
        assert_eq!(
            std::fs::read_dir(&library).map(Iterator::count).ok(),
            Some(0)
        );
        let Ok(done) = import(&library, "x", &long) else {
            panic!("not imported");
        };
        let wait = load(&library, &done.id, Role::Wait, 256);
        assert!(wait.is_some_and(|a| a.frames[0].size == KEEP_SIDE && a.hotspot == (64, 64)));
        let _ = std::fs::remove_dir_all(library);
    }

    #[test]
    fn only_generated_ids_reach_the_disk() {
        assert!(is_id("pack-0123456789ab"));
        for bad in [
            "glyph",
            "pack-..",
            "pack-0123456789aB",
            "../pack-0123456789ab",
            "",
        ] {
            assert!(!is_id(bad), "{bad}");
            assert!(remove(Path::new("nowhere"), bad).is_err());
        }
    }
}
