//! Diagnostics of the cursor sets: every file is written and loaded by Windows without becoming a
//! system cursor, and a contact sheet of all sets for the eye.

use std::path::Path;

use super::sets::{Role, Set};
use super::sync::{write_set, DEFAULT_TINT};
use super::win;
use crate::util::CmdResult;

/// Writes every cursor of every set into `dir` and loads each one. Returns how many loaded.
pub fn load_every_file(dir: &Path, sizes: &[u32]) -> CmdResult<usize> {
    let mut loaded = 0;
    for set in Set::ALL {
        for &size in sizes {
            let folder = dir.join(format!("{}-{size}", set.id()));
            for (role, file) in write_set(&folder, set, size, DEFAULT_TINT)? {
                let cursor = win::load(&file, size)
                    .map_err(|e| format!("{} {} {size}: {e}", set.id(), role.id()))?;
                win::destroy(cursor)?;
                loaded += 1;
            }
        }
    }
    debug_assert_eq!(loaded, Set::ALL.len() * sizes.len() * Role::ALL.len());
    Ok(loaded)
}

/// The self-test's entry: every file generated and loaded in the temp folder, none of them made a
/// system cursor.
pub fn selftest() -> serde_json::Value {
    let dir = std::env::temp_dir().join(format!("zrak-selftest-cursors-{}", std::process::id()));
    let loaded = load_every_file(&dir, &[32, 48, 256]);
    let _ = std::fs::remove_dir_all(&dir);
    match loaded {
        Ok(n) => serde_json::json!({ "ok": true, "filesLoaded": n }),
        Err(e) => serde_json::json!({ "ok": false, "error": e }),
    }
}

/// One PNG: a row per set, size and background, a column per role.
#[cfg(feature = "spike")]
pub fn write_sheet(path: &Path) -> CmdResult<()> {
    use super::sets::art;

    const CELL: u32 = 80;
    const SIZES: [u32; 2] = [32, 64];
    const BACKGROUNDS: [[u8; 3]; 2] = [[0x80, 0x80, 0x80], [0x12, 0x12, 0x16]];
    let width = CELL * Role::ALL.len() as u32;
    let height = CELL * (Set::ALL.len() * SIZES.len() * BACKGROUNDS.len()) as u32;
    let mut sheet = vec![0u8; (width * height * 3) as usize];
    let mut top = 0;
    for set in Set::ALL {
        for size in SIZES {
            for background in BACKGROUNDS {
                for (column, role) in Role::ALL.into_iter().enumerate() {
                    let image = &art(set, role, size, DEFAULT_TINT).frames[0];
                    let margin = (CELL - size) / 2;
                    let left = column as u32 * CELL;
                    for y in 0..CELL {
                        for x in 0..CELL {
                            let inside = |v: u32| v >= margin && v < margin + size;
                            let pixel = if inside(x) && inside(y) {
                                image.pixel(x - margin, y - margin)
                            } else {
                                [0; 4]
                            };
                            let alpha = u32::from(pixel[3]);
                            let at = (((top + y) * width + left + x) * 3) as usize;
                            for c in 0..3 {
                                sheet[at + c] = ((u32::from(pixel[c]) * alpha
                                    + u32::from(background[c]) * (255 - alpha)
                                    + 127)
                                    / 255) as u8;
                            }
                        }
                    }
                }
                top += CELL;
            }
        }
    }
    let file = std::fs::File::create(path).map_err(|e| format!("sheet: {e}"))?;
    let mut encoder = png::Encoder::new(std::io::BufWriter::new(file), width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .write_header()
        .and_then(|mut w| w.write_image_data(&sheet).and_then(|()| w.finish()))
        .map_err(|e| format!("sheet: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_loads_every_file_of_every_set() {
        let report = selftest();
        assert_eq!(report["ok"], true, "{report}");
        assert_eq!(report["filesLoaded"], 3 * 3 * Role::ALL.len());
    }
}
