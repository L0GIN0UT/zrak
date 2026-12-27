//! A downloaded cursor pack: a `.zip` or a folder, read into memory under hard limits, and the
//! mapping of its files to cursor roles (from its `.inf`, else from the file names). Nothing of a
//! pack is ever extracted to disk or run.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read};
use std::path::Path;

use super::sets::Role;
use crate::locale::CURSOR_WORDS_RU;

const MAX_ARCHIVE: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 512;
const MAX_FILE: u64 = 16 * 1024 * 1024;
/// All the files read from one pack together (a small archive may inflate to a great deal).
const MAX_TOTAL: u64 = 64 * 1024 * 1024;
/// An `.inf` is a page of text; a longer one is not read.
const MAX_INF: u64 = 256 * 1024;
/// Longer lines and further fields of an `.inf` are not looked at: a scheme line needs 19 fields.
const MAX_LINE: usize = 4096;
const MAX_FIELDS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    Cancelled,
    Empty,
    TooLarge,
    Unreadable,
    /// There are as many imported sets as there may be.
    Limit,
}

impl Failure {
    /// The text a command answers with: a fixed code, then words for a log.
    pub fn message(self) -> String {
        let (code, text) = match self {
            Self::Cancelled => ("cancelled", "nothing was chosen"),
            Self::Empty => ("empty", "no usable arrow cursor in this pack"),
            Self::TooLarge => ("too-large", "this pack is larger than the limits"),
            Self::Unreadable => ("unreadable", "this pack could not be read"),
            Self::Limit => ("limit", "remove an imported set first"),
        };
        crate::media::err(code, text)
    }
}

/// The cursor and `.inf` files of a pack, by their lower-case bare name.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Files {
    pub files: BTreeMap<String, Vec<u8>>,
    /// Cursor files that could not be taken (unreadable, or a name used twice).
    pub skipped: usize,
    total: u64,
}

fn extension(name: &str) -> &str {
    name.rsplit_once('.').map_or("", |(_, e)| e)
}

fn is_cursor(name: &str) -> bool {
    matches!(extension(name), "cur" | "ani")
}

impl Files {
    /// Takes the file `path` names if it is one a pack needs. Only the last part of the path is
    /// kept, and only as a key.
    fn take(&mut self, path: &str, source: impl Read) -> Result<(), Failure> {
        let name = path
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .to_lowercase();
        // `._name` files are the metadata macOS adds to archives.
        if name.starts_with("._") || !(is_cursor(&name) || extension(&name) == "inf") {
            return Ok(());
        }
        if self.files.contains_key(&name) {
            self.skipped += usize::from(is_cursor(&name));
            return Ok(());
        }
        let limit = if is_cursor(&name) { MAX_FILE } else { MAX_INF };
        let mut bytes = Vec::new();
        let read = source.take(limit + 1).read_to_end(&mut bytes);
        // What a failing entry yielded was inflated all the same.
        let len = bytes.len() as u64;
        self.total += len;
        if self.total > MAX_TOTAL {
            return Err(Failure::TooLarge);
        }
        if read.is_err() {
            self.skipped += 1;
        } else if len <= limit {
            self.files.insert(name, bytes);
        } else if is_cursor(&name) {
            return Err(Failure::TooLarge);
        }
        Ok(())
    }
}

/// Whether some end record has a zip64 locator before it, the one place the archive reader looks
/// for one. A zip64 record may declare millions of entries, for which the reader reserves memory
/// before they can be counted; no pack within the limits needs it.
fn has_zip64_locator(archive: &[u8]) -> bool {
    archive
        .windows(24)
        .any(|w| w.starts_with(b"PK\x06\x07") && w.ends_with(b"PK\x05\x06"))
}

/// The number of entries the archive's end record claims, looked at before the archive is parsed.
fn declared_entries(archive: &[u8]) -> Option<usize> {
    let from = archive.len().saturating_sub(22 + usize::from(u16::MAX));
    let tail = &archive[from..];
    let at = tail.windows(4).rposition(|w| w == b"PK\x05\x06")?;
    let count = tail.get(at + 10..at + 12)?;
    Some(usize::from(u16::from_le_bytes([count[0], count[1]])))
}

pub fn read_zip_bytes(bytes: Vec<u8>) -> Result<Files, Failure> {
    if declared_entries(&bytes).ok_or(Failure::Unreadable)? > MAX_ENTRIES
        || has_zip64_locator(&bytes)
    {
        return Err(Failure::TooLarge);
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| Failure::Unreadable)?;
    if archive.len() > MAX_ENTRIES {
        return Err(Failure::TooLarge);
    }
    let mut files = Files::default();
    for i in 0..archive.len() {
        match archive.by_index(i) {
            Ok(entry) if entry.is_dir() => {}
            Ok(entry) => match entry.name().map(std::borrow::Cow::into_owned) {
                Ok(name) => files.take(&name, entry)?,
                Err(_) => files.skipped += 1,
            },
            // Encrypted or packed with a method this build does not have.
            Err(_) => files.skipped += 1,
        }
    }
    Ok(files)
}

pub fn read_zip(path: &Path) -> Result<Files, Failure> {
    let file = std::fs::File::open(path).map_err(|_| Failure::Unreadable)?;
    let mut bytes = Vec::new();
    file.take(MAX_ARCHIVE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Failure::Unreadable)?;
    if bytes.len() as u64 > MAX_ARCHIVE {
        return Err(Failure::TooLarge);
    }
    read_zip_bytes(bytes)
}

/// The files directly in `dir`; links and folders inside it are not followed.
pub fn read_folder(dir: &Path) -> Result<Files, Failure> {
    let entries = std::fs::read_dir(dir).map_err(|_| Failure::Unreadable)?;
    let mut paths = Vec::new();
    // A folder like Downloads holds much else: only the pack's kinds of file count.
    for entry in entries {
        let entry = entry.map_err(|_| Failure::Unreadable)?;
        let lower = entry.file_name().to_string_lossy().to_lowercase();
        let wanted = is_cursor(&lower) || extension(&lower) == "inf";
        if wanted && entry.file_type().is_ok_and(|t| t.is_file()) {
            if paths.len() == MAX_ENTRIES {
                return Err(Failure::TooLarge);
            }
            paths.push(entry.path());
        }
    }
    paths.sort();
    let mut files = Files::default();
    for path in paths {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        match std::fs::File::open(&path) {
            Ok(file) => files.take(&name, file)?,
            Err(_) => files.skipped += 1,
        }
    }
    Ok(files)
}

/// The text of an `.inf`: UTF-16, UTF-8, or else the Cyrillic Windows code page.
fn text(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| u16::from_le_bytes([p[0], p[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    std::str::from_utf8(bytes).map_or_else(
        |_| {
            bytes
                .iter()
                .map(|&b| match b {
                    0xC0.. => char::from_u32(0x410 + u32::from(b - 0xC0)).unwrap_or('?'),
                    0xA8 => '\u{401}',
                    0xB8 => '\u{451}',
                    _ => char::from(b),
                })
                .collect()
        },
        str::to_owned,
    )
}

/// The order of the files in a cursor scheme line; `None` is a cursor Zrak has no role for.
const SCHEME: [Option<Role>; 15] = [
    Some(Role::Arrow),
    Some(Role::Help),
    Some(Role::AppStarting),
    Some(Role::Wait),
    Some(Role::Cross),
    Some(Role::IBeam),
    None, // NWPen
    Some(Role::No),
    Some(Role::SizeNs),
    Some(Role::SizeWe),
    Some(Role::SizeNwse),
    Some(Role::SizeNesw),
    Some(Role::SizeAll),
    Some(Role::UpArrow),
    Some(Role::Hand),
];

/// The registry value names of the roles, in the order of [`SCHEME`].
const VALUE_NAMES: [&str; 15] = [
    "arrow",
    "help",
    "appstarting",
    "wait",
    "crosshair",
    "ibeam",
    "nwpen",
    "no",
    "sizens",
    "sizewe",
    "sizenwse",
    "sizenesw",
    "sizeall",
    "uparrow",
    "hand",
];

/// Splits a line of an `.inf` at the commas outside quotes and drops the quotes.
fn fields(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut quoted = false;
    for c in line.chars() {
        match c {
            '"' => quoted = !quoted,
            ',' if !quoted && out.len() == MAX_FIELDS => break,
            ',' if !quoted => out.push(String::new()),
            c => {
                if let Some(last) = out.last_mut() {
                    last.push(c);
                }
            }
        }
    }
    out.iter().map(|f| f.trim().to_owned()).collect()
}

/// The role to file name pairs an `.inf` gives: from a scheme line, or from single values.
fn from_inf(inf: &str) -> BTreeMap<Role, String> {
    let mut strings = BTreeMap::new();
    let mut registry = Vec::new();
    let mut section = String::new();
    for line in inf.lines().map(str::trim) {
        if line.len() > MAX_LINE || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') {
            section = line.to_lowercase();
        } else if section == "[strings]" {
            if let Some((key, value)) = line.split_once('=') {
                strings.insert(
                    key.trim().to_lowercase(),
                    value.trim().trim_matches('"').to_owned(),
                );
            }
        } else if line.to_lowercase().starts_with("hkcu") {
            registry.push(fields(line));
        }
    }
    // `%10%\%CUR_DIR%\%pointer%` or `%10%\Cursors\x\arrow.cur`: the name after the last slash.
    let file = |value: &str| {
        let last = value.rsplit(['\\', '/']).next().unwrap_or_default().trim();
        let named = last
            .strip_prefix('%')
            .and_then(|s| s.strip_suffix('%'))
            .and_then(|key| strings.get(&key.to_lowercase()));
        named.map_or(last, String::as_str).to_lowercase()
    };
    let mut out = BTreeMap::new();
    for line in &registry {
        let [_, key, value, _, data @ ..] = line.as_slice() else {
            continue;
        };
        let key = key.to_lowercase();
        if key.ends_with(r"control panel\cursors\schemes") {
            // The scheme is one quoted value, or (unquoted) the rest of the line.
            let joined = data.join(",");
            for (role, path) in SCHEME.iter().zip(joined.split(',')) {
                if let Some(role) = role {
                    out.entry(*role).or_insert_with(|| file(path));
                }
            }
        } else if key.ends_with(r"control panel\cursors") {
            let value = value.to_lowercase();
            let role = VALUE_NAMES
                .iter()
                .position(|n| *n == value)
                .and_then(|i| SCHEME[i]);
            if let (Some(role), Some(path)) = (role, data.first()) {
                out.entry(role).or_insert_with(|| file(path));
            }
        }
    }
    out
}

/// Words of common file names. Matched exactly, or (four letters and longer) inside a name, the
/// longest word first.
const WORDS_EN: &[(Role, &[&str])] = &[
    (
        Role::Arrow,
        &["normal", "normalselect", "arrow", "pointer", "default"],
    ),
    (Role::Help, &["help", "helpselect"]),
    (
        Role::AppStarting,
        &[
            "working",
            "workinginbackground",
            "appstarting",
            "background",
            "progress",
        ],
    ),
    (Role::Wait, &["busy", "wait", "loading"]),
    (
        Role::Cross,
        &["precision", "precisionselect", "cross", "crosshair"],
    ),
    (Role::IBeam, &["text", "textselect", "beam", "ibeam"]),
    (Role::No, &["unavailable", "no", "notallowed", "forbidden"]),
    (
        Role::SizeNs,
        &["vertical", "verticalresize", "sizens", "ns"],
    ),
    (
        Role::SizeWe,
        &["horizontal", "horizontalresize", "sizewe", "ew", "we"],
    ),
    (
        Role::SizeNwse,
        &["diagonal1", "diagonalresize1", "dgn1", "sizenwse", "nwse"],
    ),
    (
        Role::SizeNesw,
        &["diagonal2", "diagonalresize2", "dgn2", "sizenesw", "nesw"],
    ),
    (Role::SizeAll, &["move", "sizeall"]),
    (
        Role::UpArrow,
        &["alternate", "alternateselect", "uparrow", "up"],
    ),
    (Role::Hand, &["link", "linkselect", "hand"]),
];

/// Lower-case letters and digits of a file name, without a leading ordinal number.
fn normalised(name: &str) -> String {
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    stem.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .skip_while(char::is_ascii_digit)
        .collect()
}

/// How well a name fits a role: exact beats contained, a longer word beats a shorter one.
fn guess(name: &str) -> Option<((bool, usize), Role)> {
    let stem = normalised(name);
    // "Handwriting" is the pen, which has no role, not the hand.
    if stem.contains("handwriting") {
        return None;
    }
    let russian = CURSOR_WORDS_RU
        .iter()
        .filter_map(|(id, words)| Role::from_id(id).map(|role| (role, *words)));
    let mut best = None;
    for (role, words) in WORDS_EN.iter().copied().chain(russian) {
        for word in words {
            let exact = stem == *word;
            let long = word.chars().count() >= 4;
            if exact || (long && stem.contains(word)) {
                let score = (exact, word.len());
                if best.is_none_or(|(s, _)| score > s) {
                    best = Some((score, role));
                }
            }
        }
    }
    best
}

fn from_names<'a>(names: impl Iterator<Item = &'a str>) -> BTreeMap<Role, String> {
    let mut found: Vec<_> = names
        .filter_map(|name| guess(name).map(|(score, role)| (score, role, name)))
        .collect();
    // Best score first, then the name, so the choice does not depend on the archive's order.
    found.sort_by(|a, b| b.0.cmp(&a.0).then(a.2.cmp(b.2)));
    let mut out = BTreeMap::new();
    for (_, role, name) in found {
        out.entry(role).or_insert_with(|| name.to_owned());
    }
    out
}

/// Which file of the pack serves which role. An `.inf` that names a present arrow decides;
/// otherwise the file names do.
pub fn map_roles(files: &Files) -> BTreeMap<Role, String> {
    let present: BTreeSet<&str> = files
        .files
        .keys()
        .map(String::as_str)
        .filter(|n| is_cursor(n))
        .collect();
    for (name, bytes) in &files.files {
        if extension(name) != "inf" {
            continue;
        }
        let mut mapped = from_inf(&text(bytes));
        mapped.retain(|_, file| present.contains(file.as_str()));
        if mapped.contains_key(&Role::Arrow) {
            return mapped;
        }
    }
    from_names(present.into_iter())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn archive(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in entries {
            let written = zip
                .start_file(*name, SimpleFileOptions::default())
                .map_err(std::io::Error::from)
                .and_then(|()| zip.write_all(data));
            assert!(written.is_ok(), "{name}");
        }
        zip.finish().map(Cursor::into_inner).unwrap_or_default()
    }

    fn names(files: &Files) -> Vec<&str> {
        files.files.keys().map(String::as_str).collect()
    }

    #[test]
    fn only_the_bare_names_of_wanted_files_are_kept() {
        let read = read_zip_bytes(archive(&[
            ("../../Arrow.CUR", b"a"),
            (r"C:\Windows\System32\wait.ani", b"w"),
            ("pack/readme.txt", b"no"),
            ("pack/setup.exe", b"no"),
            ("pack/install.inf", b"i"),
            ("other/arrow.cur", b"second"),
            ("__MACOSX/._arrow.cur", b"junk"),
        ]));
        let Ok(files) = read else {
            panic!("{read:?}");
        };
        assert_eq!(names(&files), ["arrow.cur", "install.inf", "wait.ani"]);
        assert_eq!(files.files["arrow.cur"], b"a");
        assert_eq!(files.skipped, 1);
    }

    #[test]
    fn a_zip_bomb_stops_at_the_limits() {
        let big = vec![0; MAX_FILE as usize + 1];
        let one = archive(&[("a.cur", &big)]);
        assert!(one.len() < 100_000, "it compresses well");
        assert_eq!(read_zip_bytes(one).err(), Some(Failure::TooLarge));
        let full = &big[..MAX_FILE as usize];
        let five = archive(&[
            ("a.cur", full),
            ("b.cur", full),
            ("c.cur", full),
            ("d.cur", full),
            ("e.cur", full),
        ]);
        assert_eq!(read_zip_bytes(five).err(), Some(Failure::TooLarge));
    }

    #[test]
    fn too_many_entries_and_broken_archives_are_refused() {
        let names: Vec<String> = (0..=MAX_ENTRIES).map(|i| format!("{i}.txt")).collect();
        let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b""[..])).collect();
        assert_eq!(
            read_zip_bytes(archive(&entries)).err(),
            Some(Failure::TooLarge)
        );
        let good = archive(&[("a.cur", b"abc")]);
        for len in 0..good.len() {
            assert!(read_zip_bytes(good[..len].to_vec()).is_err(), "{len}");
        }
        for at in 0..good.len() {
            let mut damaged = good.clone();
            damaged[at] ^= 0xFF;
            let _ = read_zip_bytes(damaged);
        }
        assert_eq!(
            read_zip_bytes(b"not a zip".to_vec()).err(),
            Some(Failure::Unreadable)
        );
    }

    #[test]
    fn a_folder_is_read_without_going_deeper() {
        let dir = std::env::temp_dir().join(format!("zrak-pack-{}", std::process::id()));
        let _ = std::fs::create_dir_all(dir.join("inner"));
        for name in ["Arrow.cur", "note.txt", "inner/wait.ani"] {
            assert!(std::fs::write(dir.join(name), b"x").is_ok());
        }
        let read = read_folder(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(read.is_ok_and(|f| names(&f) == ["arrow.cur"]));
    }

    fn files(list: &[&str]) -> Files {
        let mut out = Files::default();
        for name in list {
            assert!(out.take(name, &b"x"[..]).is_ok());
        }
        out
    }

    fn mapped(list: &[&str]) -> BTreeMap<Role, String> {
        map_roles(&files(list))
    }

    #[test]
    fn english_names_map_to_roles() {
        let pack = [
            "01 Normal Select.cur",
            "Help Select.cur",
            "Working in Background.ani",
            "Busy.ani",
            "Precision Select.cur",
            "Text Select.cur",
            "Handwriting.cur",
            "Unavailable.cur",
            "Vertical Resize.cur",
            "Horizontal Resize.cur",
            "Diagonal Resize 1.cur",
            "Diagonal Resize 2.cur",
            "Move.cur",
            "Alternate Select.cur",
            "Link Select.cur",
        ];
        let roles = mapped(&pack);
        assert_eq!(roles.len(), Role::ALL.len(), "{roles:?}");
        assert_eq!(roles[&Role::Arrow], "01 normal select.cur");
        assert_eq!(roles[&Role::Hand], "link select.cur");
        assert_eq!(roles[&Role::UpArrow], "alternate select.cur");
        assert_eq!(roles[&Role::SizeNesw], "diagonal resize 2.cur");
        let short = mapped(&[
            "no.cur",
            "up.cur",
            "ns.cur",
            "ew.cur",
            "uparrow.cur",
            "arrow.cur",
        ]);
        assert_eq!(short[&Role::No], "no.cur");
        assert_eq!(short[&Role::SizeNs], "ns.cur");
        assert_eq!(short[&Role::SizeWe], "ew.cur");
        assert_eq!(short[&Role::Arrow], "arrow.cur");
        assert_eq!(short[&Role::UpArrow], "uparrow.cur");
    }

    #[test]
    fn russian_names_map_to_roles() {
        let roles = mapped(&[
            "Обычный.cur",
            "Справка.cur",
            "Фоновый режим.ani",
            "Занят.ani",
            "Текст.cur",
            "Недоступно.cur",
            "Ссылка.cur",
            "Перемещение.cur",
            "Диагональный 1.cur",
        ]);
        for (role, file) in [
            (Role::Arrow, "обычный.cur"),
            (Role::Help, "справка.cur"),
            (Role::AppStarting, "фоновый режим.ani"),
            (Role::Wait, "занят.ani"),
            (Role::IBeam, "текст.cur"),
            (Role::No, "недоступно.cur"),
            (Role::Hand, "ссылка.cur"),
            (Role::SizeAll, "перемещение.cur"),
            (Role::SizeNwse, "диагональный 1.cur"),
        ] {
            assert_eq!(roles.get(&role).map(String::as_str), Some(file));
        }
    }

    const INF: &str = r#"
[Version]
signature="$CHICAGO$"
[Scheme.Reg]
HKCU,"Control Panel\Cursors\Schemes","%SCHEME%",,"%10%\%DIR%\%p%,%10%\%DIR%\%h%,%10%\%DIR%\c.ani,%10%\%DIR%\d.ani,%10%\%DIR%\e.cur,%10%\%DIR%\f.cur,%10%\%DIR%\g.cur,%10%\%DIR%\h.cur,i.cur,j.cur,k.cur,l.cur,m.cur,n.cur,o.cur"
[Strings]
SCHEME = "Test"
DIR = "Cursors\Test"
p = "A.cur"
h = "B.cur"
"#;

    fn with_inf(inf: &[u8], list: &[&str]) -> BTreeMap<Role, String> {
        let mut pack = files(list);
        pack.files.insert("install.inf".into(), inf.to_vec());
        map_roles(&pack)
    }

    #[test]
    fn an_inf_scheme_decides_the_roles() {
        let list = [
            "a.cur", "b.cur", "c.ani", "d.ani", "e.cur", "f.cur", "g.cur", "h.cur", "i.cur",
            "j.cur", "k.cur", "l.cur", "m.cur", "n.cur", "o.cur",
        ];
        let roles = with_inf(INF.as_bytes(), &list);
        assert_eq!(roles.len(), Role::ALL.len());
        assert_eq!(roles[&Role::Arrow], "a.cur");
        assert_eq!(roles[&Role::Help], "b.cur");
        assert_eq!(roles[&Role::No], "h.cur", "NWPen is skipped");
        assert_eq!(roles[&Role::Hand], "o.cur");
        let utf16: Vec<u8> = [0xFF, 0xFE]
            .into_iter()
            .chain(INF.encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        assert_eq!(with_inf(&utf16, &list), roles);
    }

    #[test]
    fn single_values_and_the_cyrillic_code_page_work_too() {
        // "Стрелка.cur" in the Windows Cyrillic code page.
        let mut inf =
            b"[Wreg]\r\nHKCU,\"Control Panel\\Cursors\",Arrow,0x00020000,\"%10%\\x\\".to_vec();
        inf.extend([0xD1, 0xF2, 0xF0, 0xE5, 0xEB, 0xEA, 0xE0]);
        inf.extend(b".cur\"\r\nHKCU,\"Control Panel\\Cursors\",Hand,,\"h1.cur\"\r\n");
        let roles = with_inf(&inf, &["Стрелка.cur", "h1.cur", "link.cur"]);
        assert_eq!(roles[&Role::Arrow], "стрелка.cur");
        assert_eq!(roles[&Role::Hand], "h1.cur");
    }

    #[test]
    fn an_inf_without_a_present_arrow_falls_back_to_names() {
        let roles = with_inf(INF.as_bytes(), &["arrow.cur", "b.cur"]);
        assert_eq!(roles.len(), 1);
        assert_eq!(roles[&Role::Arrow], "arrow.cur");
        // Garbage in place of an inf is no reason to fail.
        assert_eq!(with_inf(&[0xFF, 0xFE, 1], &["arrow.cur"]).len(), 1);
    }

    #[test]
    fn failing_entries_count_toward_the_total() {
        let full = vec![0; MAX_FILE as usize];
        let names = ["a.cur", "b.cur", "c.cur", "d.cur", "e.cur"];
        let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (*n, &full[..])).collect();
        let mut bad = archive(&entries);
        // Spoil the checksum in every central directory record.
        let records: Vec<usize> = (0..bad.len() - 4)
            .filter(|&i| bad[i..].starts_with(b"PK\x01\x02"))
            .collect();
        assert_eq!(records.len(), 5);
        for at in records {
            bad[at + 16] ^= 0xFF;
        }
        assert_eq!(read_zip_bytes(bad).err(), Some(Failure::TooLarge));
    }

    #[test]
    fn a_zip64_archive_is_refused() {
        let mut zip = archive(&[("a.cur", b"abc")]);
        let end = zip.len() - 22;
        let mut locator = b"PK\x06\x07".to_vec();
        locator.resize(20, 0);
        zip.splice(end..end, locator);
        assert_eq!(read_zip_bytes(zip).err(), Some(Failure::TooLarge));
    }

    #[test]
    fn a_huge_or_cut_inf_is_harmless() {
        let huge = format!("hkcu{}", ",".repeat(16 * 1024 * 1024 - 4));
        let read = read_zip_bytes(archive(&[("x.inf", huge.as_bytes()), ("arrow.cur", b"a")]));
        assert!(read.is_ok_and(|f| names(&f) == ["arrow.cur"]));
        assert_eq!(fields(&",".repeat(MAX_LINE)).len(), MAX_FIELDS);
        for len in 0..INF.len() {
            let roles = with_inf(&INF.as_bytes()[..len], &["arrow.cur"]);
            assert_eq!(roles.len(), 1, "{len}");
        }
    }

    #[test]
    fn a_crowded_folder_counts_only_pack_files() {
        let dir = std::env::temp_dir().join(format!("zrak-crowd-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        for i in 0..=MAX_ENTRIES {
            assert!(std::fs::write(dir.join(format!("{i}.txt")), b"").is_ok());
        }
        assert!(std::fs::write(dir.join("arrow.cur"), b"x").is_ok());
        let read = read_folder(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(read.is_ok_and(|f| names(&f) == ["arrow.cur"]));
    }
}
