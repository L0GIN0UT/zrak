//! A still frame of a theme as the picture of the Windows lock screen.
//!
//! Windows draws the lock screen itself and lets a program give it one picture, nothing that moves.
//! The page renders the frame (a JPEG); this module hands it to Windows and keeps the picture that
//! was there before, so it can be put back. Everything lives in one folder next to the settings:
//! the frame, the previous picture and a small note of which theme the frame shows.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use windows::core::HSTRING;
use windows::Storage::StorageFile;
use windows::Storage::Streams::DataReader;
use windows::System::UserProfile::LockScreen;

use crate::util::{lock, CmdResult};

/// A frame larger than this is not a frame of ours.
const MAX_FRAME_BYTES: usize = 40 * 1024 * 1024;
/// The previous picture is kept only up to this size.
const MAX_ORIGINAL_BYTES: u64 = 60 * 1024 * 1024;
const FRAME_FILE: &str = "frame.jpg";
const STATE_FILE: &str = "state.json";

/// What the page is told.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LockState {
    /// The theme whose frame is on the lock screen; `None` when the picture is not ours.
    pub theme_id: Option<String>,
    /// The picture that was there before is kept and can be put back.
    pub can_restore: bool,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct Note {
    theme_id: String,
    /// File name of the kept previous picture, when there is one.
    original: Option<String>,
}

/// Keeps only what a theme id may hold (built-in and own ids alike). Pure.
pub fn clean_theme_id(id: &str) -> String {
    id.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'))
        .take(64)
        .collect()
}

/// A JPEG by its first bytes. Pure.
pub fn is_jpeg(bytes: &[u8]) -> bool {
    bytes.len() > 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF
}

/// The file extension for a picture by its first bytes (the lock screen reads the type from it).
/// Pure.
pub fn picture_ext(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "png"
    } else if bytes.starts_with(b"BM") {
        "bmp"
    } else {
        "jpg"
    }
}

fn read_note(dir: &Path) -> Option<Note> {
    let bytes = std::fs::read(dir.join(STATE_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// What is known without asking Windows: whether the last picture set was ours.
pub fn state(dir: &Path) -> LockState {
    match read_note(dir) {
        Some(note) => LockState {
            can_restore: note
                .original
                .as_ref()
                .is_some_and(|name| dir.join(name).is_file()),
            theme_id: Some(note.theme_id),
        },
        None => LockState::default(),
    }
}

fn win(e: &windows::core::Error) -> String {
    format!("lock screen: {e}")
}

/// Hands the picture at `path` to Windows as the lock screen picture.
fn set_picture(path: &Path) -> CmdResult<()> {
    let text = path.to_str().ok_or("the picture path is not valid text")?;
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(text))
        .and_then(|op| op.join())
        .map_err(|e| win(&e))?;
    LockScreen::SetImageFileAsync(&file)
        .and_then(|op| op.join())
        .map_err(|e| win(&e))
}

/// Reads the picture the lock screen shows now; `None` when Windows does not give it.
fn current_picture() -> Option<Vec<u8>> {
    let stream = LockScreen::GetImageStream().ok()?;
    let size = stream.Size().ok()?;
    if size == 0 || size > MAX_ORIGINAL_BYTES {
        return None;
    }
    let len = u32::try_from(size).ok()?;
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).ok()?).ok()?;
    reader.LoadAsync(len).ok()?.join().ok()?;
    let mut bytes = vec![0u8; len as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    Some(bytes)
}

/// One change of the lock screen at a time (two commands must not race on the same files).
static BUSY: Mutex<()> = Mutex::new(());

fn write_note(dir: &Path, note: &Note) -> CmdResult<()> {
    let text = serde_json::to_vec(note).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(STATE_FILE), text).map_err(|e| format!("lock screen note: {e}"))
}

/// The previous picture to keep for a new frame. It is read from Windows only when no frame of
/// ours is on the lock screen yet (`note` is `None`): afterwards the lock screen shows our own
/// frame, which must never be kept as "the previous picture". Pure but for `capture`.
fn previous_for(
    dir: &Path,
    note: Option<&Note>,
    capture: impl FnOnce() -> Option<Vec<u8>>,
) -> Option<String> {
    match note {
        Some(note) => note
            .original
            .clone()
            .filter(|name| dir.join(name).is_file()),
        None => {
            let bytes = capture()?;
            let name = format!("previous.{}", picture_ext(&bytes));
            std::fs::write(dir.join(&name), bytes).ok()?;
            Some(name)
        }
    }
}

/// Puts `frame` (a JPEG of theme `theme_id`) on the lock screen. The picture that was there is
/// kept the first time, so that a later frame never overwrites the user's own picture; when
/// Windows does not give it, the state says that it cannot be put back.
pub fn set(dir: &Path, theme_id: &str, frame: &[u8]) -> CmdResult<LockState> {
    if !is_jpeg(frame) || frame.len() > MAX_FRAME_BYTES {
        return Err("the frame is not a picture".into());
    }
    let theme_id = clean_theme_id(theme_id);
    if theme_id.is_empty() {
        return Err("no theme".into());
    }
    let _one = lock(&BUSY);
    std::fs::create_dir_all(dir).map_err(|e| format!("lock screen folder: {e}"))?;
    let before = read_note(dir);
    let original = previous_for(dir, before.as_ref(), current_picture);
    let path = dir.join(FRAME_FILE);
    std::fs::write(&path, frame).map_err(|e| format!("lock screen frame: {e}"))?;
    // The note first: once Windows shows the frame, what is known about it is already on disk.
    write_note(
        dir,
        &Note {
            theme_id,
            original: original.clone(),
        },
    )?;
    if let Err(e) = set_picture(&path) {
        // Nothing changed on the lock screen: the note says what it said before.
        match &before {
            Some(note) => {
                let _ = write_note(dir, note);
            }
            None => {
                let _ = std::fs::remove_file(dir.join(STATE_FILE));
                if let Some(name) = original {
                    let _ = std::fs::remove_file(dir.join(name));
                }
            }
        }
        return Err(e);
    }
    Ok(state(dir))
}

/// Puts the kept previous picture back and forgets the frame.
pub fn restore(dir: &Path) -> CmdResult<LockState> {
    let _one = lock(&BUSY);
    let note = read_note(dir).ok_or("nothing to put back")?;
    let previous: PathBuf = note
        .original
        .map(|name| dir.join(name))
        .filter(|p| p.is_file())
        .ok_or("the previous picture was not kept")?;
    set_picture(&previous)?;
    let _ = std::fs::remove_file(dir.join(STATE_FILE));
    let _ = std::fs::remove_file(dir.join(FRAME_FILE));
    let _ = std::fs::remove_file(previous);
    Ok(state(dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_must_be_a_jpeg() {
        assert!(is_jpeg(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 16]));
        assert!(!is_jpeg(&[0x89, b'P', b'N', b'G', 0, 0]));
        assert!(!is_jpeg(&[0xFF, 0xD8]));
        let dir = std::env::temp_dir().join(format!("zrak-lock-test-{}", std::process::id()));
        assert!(set(&dir, "eye", b"not a picture").is_err());
        assert!(!dir.exists(), "a refused frame leaves nothing behind");
    }

    #[test]
    fn the_previous_picture_keeps_its_type() {
        assert_eq!(picture_ext(&[0x89, b'P', b'N', b'G']), "png");
        assert_eq!(picture_ext(b"BM\0\0"), "bmp");
        assert_eq!(picture_ext(&[0xFF, 0xD8, 0xFF]), "jpg");
    }

    #[test]
    fn a_theme_id_is_reduced_to_safe_characters() {
        assert_eq!(clean_theme_id("eye-photo"), "eye-photo");
        assert_eq!(clean_theme_id("own:1a2b/../x"), "own:1a2bx");
        assert_eq!(clean_theme_id(&"a".repeat(200)).len(), 64);
    }

    #[test]
    fn the_previous_picture_is_read_only_before_the_first_frame() {
        let dir = std::env::temp_dir().join(format!("zrak-lock-prev-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        // No frame of ours yet: what the lock screen shows is the user's picture and is kept.
        let kept = previous_for(&dir, None, || Some(vec![0xFF, 0xD8, 0xFF, 1]));
        assert_eq!(kept.as_deref(), Some("previous.jpg"));
        // A frame is on the lock screen and the user's picture could not be kept then: the lock
        // screen now shows our frame, so nothing is read and nothing is called "previous".
        let note = Note {
            theme_id: "eye".into(),
            original: None,
        };
        let again = previous_for(&dir, Some(&note), || {
            unreachable!("the lock screen is not read once a frame of ours is on it")
        });
        assert_eq!(again, None);
        // With a kept picture the same file stays the previous one for every later frame.
        let note = Note {
            theme_id: "eye".into(),
            original: kept,
        };
        let later = previous_for(&dir, Some(&note), || unreachable!("not read"));
        assert_eq!(later.as_deref(), Some("previous.jpg"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn without_a_note_the_picture_is_not_ours() {
        let dir = std::env::temp_dir().join(format!("zrak-lock-none-{}", std::process::id()));
        assert_eq!(state(&dir), LockState::default());
        assert!(restore(&dir).is_err());
    }

    #[test]
    fn a_note_names_the_theme_and_whether_the_previous_picture_is_kept() {
        let dir = std::env::temp_dir().join(format!("zrak-lock-note-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let note = Note {
            theme_id: "skull".into(),
            original: Some("previous.jpg".into()),
        };
        let text = serde_json::to_vec(&note).unwrap_or_default();
        assert!(std::fs::write(dir.join(STATE_FILE), text).is_ok());
        let s = state(&dir);
        assert_eq!(s.theme_id.as_deref(), Some("skull"));
        assert!(!s.can_restore, "the file itself is missing");
        assert!(std::fs::write(dir.join("previous.jpg"), [0xFF, 0xD8, 0xFF, 0]).is_ok());
        assert!(state(&dir).can_restore);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
