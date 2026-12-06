//! First start under the `dev.zrak.app` identifier: carries the settings folder of the old
//! identifier over, so nobody loses their settings, library or imported setups.
//!
//! The old folder is copied, never moved or deleted (a rollback to the old build keeps working).
//! `settings.json` is written last, through a temporary sibling, and its absence is what says
//! "not migrated yet", so an interrupted copy is simply repeated at the next start. Paths inside
//! the settings that point into the old folder (imported setups live there) are rewritten to the
//! new one.

use serde_json::Value;
use std::io;
use std::path::{Path, PathBuf};

/// The identifier the app had before `dev.zrak.app`.
pub const OLD_IDENTIFIER: &str = "dev.asci-render.launcher";

const SETTINGS_FILE: &str = "settings.json";
/// Files that belong to a run of the old build and mean nothing to the new one.
const SKIPPED: [&str; 1] = ["export-parts.json"];

/// The old settings folder that corresponds to `new` (a sibling named after the old identifier).
pub fn old_dir_for(new: &Path) -> Option<PathBuf> {
    Some(new.parent()?.join(OLD_IDENTIFIER))
}

fn same_prefix(text: &str, prefix: &str) -> bool {
    text.len() >= prefix.len()
        && text.is_char_boundary(prefix.len())
        && text[..prefix.len()].eq_ignore_ascii_case(prefix)
        && matches!(text.as_bytes().get(prefix.len()), None | Some(b'\\' | b'/'))
}

/// Rewrites every string in `value` that starts with the folder `old` so that it starts with `new`.
/// Pure. Returns how many strings were changed.
pub fn rebase_paths(value: &mut Value, old: &str, new: &str) -> usize {
    match value {
        Value::String(s) if same_prefix(s, old) => {
            *s = format!("{new}{}", &s[old.len()..]);
            1
        }
        Value::Array(items) => items.iter_mut().map(|v| rebase_paths(v, old, new)).sum(),
        Value::Object(map) => map.values_mut().map(|v| rebase_paths(v, old, new)).sum(),
        _ => 0,
    }
}

fn copy_tree(from: &Path, to: &Path, top: bool) -> io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let lossy = name.to_string_lossy();
        let skip = lossy.ends_with(".part")
            || lossy.ends_with(".tmp")
            || (top && (SKIPPED.contains(&&*lossy) || &*lossy == SETTINGS_FILE));
        if skip {
            continue;
        }
        let target = to.join(&name);
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &target, false)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// Copies `old` into `new` unless `new` already has settings. Returns whether it migrated.
pub fn migrate_config(old: &Path, new: &Path) -> io::Result<bool> {
    let old_settings = old.join(SETTINGS_FILE);
    let new_settings = new.join(SETTINGS_FILE);
    if new_settings.exists() || !old_settings.is_file() {
        return Ok(false);
    }
    copy_tree(old, new, true)?;
    let mut doc: Value = serde_json::from_slice(&std::fs::read(&old_settings)?)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    rebase_paths(&mut doc, &old.to_string_lossy(), &new.to_string_lossy());
    let tmp = new.join("settings.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(&doc)?)?;
    std::fs::rename(&tmp, &new_settings)?;
    Ok(true)
}

#[cfg(test)]
#[allow(clippy::expect_used)] // a failed setup step should abort the test loudly
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zrak-migrate-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch folder");
        dir
    }

    #[test]
    fn paths_into_the_old_folder_move_and_others_stay() {
        let mut v = json!({
            "own": [
                { "path": r"C:\Users\a\AppData\Roaming\dev.asci-render.launcher\setups\x.mp4" },
                { "path": r"D:\clips\y.mp4" },
                { "path": r"C:\Users\a\AppData\Roaming\dev.asci-render.launcher2\z.mp4" }
            ],
            "lastTheme": "eye"
        });
        let n = rebase_paths(
            &mut v,
            r"C:\Users\a\AppData\Roaming\dev.asci-render.launcher",
            r"C:\Users\a\AppData\Roaming\dev.zrak.app",
        );
        assert_eq!(n, 1);
        assert_eq!(
            v["own"][0]["path"],
            r"C:\Users\a\AppData\Roaming\dev.zrak.app\setups\x.mp4"
        );
        assert_eq!(v["own"][1]["path"], r"D:\clips\y.mp4");
        assert_eq!(
            v["own"][2]["path"], r"C:\Users\a\AppData\Roaming\dev.asci-render.launcher2\z.mp4",
            "a sibling folder with a longer name is not the old folder"
        );
    }

    #[test]
    fn the_old_folder_is_copied_once_and_left_in_place() {
        let root = scratch("copy");
        let old = root.join(OLD_IDENTIFIER);
        let new = root.join("dev.zrak.app");
        std::fs::create_dir_all(old.join("setups")).expect("old folder");
        std::fs::write(old.join("setups").join("a.bin"), b"media").expect("media");
        std::fs::write(old.join("export-parts.json"), b"[]").expect("parts");
        std::fs::write(old.join("half.part"), b"x").expect("part");
        let text = serde_json::to_string(&json!({
            "version": 1,
            "language": "ru",
            "own": [{ "path": old.join("setups").join("a.bin").to_string_lossy() }]
        }))
        .expect("json");
        std::fs::write(old.join(SETTINGS_FILE), text).expect("settings");

        assert_eq!(old_dir_for(&new), Some(old.clone()));
        assert!(migrate_config(&old, &new).expect("migrates"));
        assert!(old.join(SETTINGS_FILE).is_file(), "the old copy stays");
        assert!(new.join("setups").join("a.bin").is_file());
        assert!(!new.join("export-parts.json").exists());
        assert!(!new.join("half.part").exists());
        let moved: Value =
            serde_json::from_slice(&std::fs::read(new.join(SETTINGS_FILE)).expect("new settings"))
                .expect("json");
        assert_eq!(moved["language"], "ru");
        assert_eq!(
            moved["own"][0]["path"].as_str().map(PathBuf::from),
            Some(new.join("setups").join("a.bin"))
        );
        // A second start finds settings and does nothing, even if the old folder changed.
        std::fs::write(old.join(SETTINGS_FILE), b"{}").expect("changed");
        assert!(!migrate_config(&old, &new).expect("no-op"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn nothing_happens_without_old_settings_or_with_new_ones() {
        let root = scratch("none");
        let old = root.join(OLD_IDENTIFIER);
        let new = root.join("dev.zrak.app");
        assert!(!migrate_config(&old, &new).expect("no old folder"));
        assert!(!new.exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
