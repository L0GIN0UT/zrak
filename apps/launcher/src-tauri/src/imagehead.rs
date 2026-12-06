//! Picture sizes read straight from the file header, so a photo opens in the converter on a PC
//! without ffprobe. Only what the page needs: width and height as displayed (EXIF orientation of a
//! JPEG applied). Covers PNG, JPEG, WebP and BMP, the same set the converter accepts as pictures.

use std::io::Read;
use std::path::Path;

/// How much of a file is looked at: JPEG headers can sit after a large EXIF block.
const HEAD_BYTES: u64 = 4 * 1024 * 1024;

/// Width and height as displayed, or `None` when the bytes are not a picture of `ext`'s kind.
pub fn dimensions(ext: &str, head: &[u8]) -> Option<(u32, u32)> {
    let (w, h) = match ext {
        "png" => png(head)?,
        "jpg" | "jpeg" => jpeg(head)?,
        "webp" => webp(head)?,
        "bmp" => bmp(head)?,
        _ => return None,
    };
    (w > 0 && h > 0).then_some((w, h))
}

/// Reads the head of `path` and returns its dimensions (see [`dimensions`]).
pub fn read_dimensions(path: &Path, ext: &str) -> Option<(u32, u32)> {
    let mut head = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(HEAD_BYTES)
        .read_to_end(&mut head)
        .ok()?;
    dimensions(ext, &head)
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn be16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(b.get(at..at + 2)?.try_into().ok()?))
}

fn le32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn png(b: &[u8]) -> Option<(u32, u32)> {
    if b.get(..8)? != b"\x89PNG\r\n\x1a\n" || b.get(12..16)? != b"IHDR" {
        return None;
    }
    Some((be32(b, 16)?, be32(b, 20)?))
}

fn bmp(b: &[u8]) -> Option<(u32, u32)> {
    if b.get(..2)? != b"BM" {
        return None;
    }
    let header = le32(b, 14)?;
    if header == 12 {
        // OS/2 core header: 16-bit sizes.
        let w = u16::from_le_bytes(b.get(18..20)?.try_into().ok()?);
        let h = u16::from_le_bytes(b.get(20..22)?.try_into().ok()?);
        return Some((u32::from(w), u32::from(h)));
    }
    let w = i32::from_le_bytes(b.get(18..22)?.try_into().ok()?);
    let h = i32::from_le_bytes(b.get(22..26)?.try_into().ok()?);
    // A negative height means rows are stored top-down.
    Some((u32::try_from(w).ok()?, h.unsigned_abs()))
}

fn webp(b: &[u8]) -> Option<(u32, u32)> {
    if b.get(..4)? != b"RIFF" || b.get(8..12)? != b"WEBP" {
        return None;
    }
    let le24 = |at: usize| -> Option<u32> {
        let s = b.get(at..at + 3)?;
        Some(u32::from(s[0]) | u32::from(s[1]) << 8 | u32::from(s[2]) << 16)
    };
    match b.get(12..16)? {
        b"VP8X" => Some((le24(24)? + 1, le24(27)? + 1)),
        b"VP8L" => {
            if *b.get(20)? != 0x2f {
                return None;
            }
            let bits = le32(b, 21)?;
            Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1))
        }
        b"VP8 " => {
            // Frame tag (3 bytes), start code 9d 01 2a, then 14-bit sizes.
            if b.get(23..26)? != [0x9d, 0x01, 0x2a] {
                return None;
            }
            let w = u16::from_le_bytes(b.get(26..28)?.try_into().ok()?) & 0x3fff;
            let h = u16::from_le_bytes(b.get(28..30)?.try_into().ok()?) & 0x3fff;
            Some((u32::from(w), u32::from(h)))
        }
        _ => None,
    }
}

/// EXIF orientation (1..=8) from an APP1 segment payload, if it holds one.
fn exif_orientation(exif: &[u8]) -> Option<u16> {
    if exif.get(..6)? != b"Exif\0\0" {
        return None;
    }
    let tiff = exif.get(6..)?;
    let little = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |at: usize| -> Option<u16> {
        let s: [u8; 2] = tiff.get(at..at + 2)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(s)
        } else {
            u16::from_be_bytes(s)
        })
    };
    let u32_at = |at: usize| -> Option<u32> {
        let s: [u8; 4] = tiff.get(at..at + 4)?.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(s)
        } else {
            u32::from_be_bytes(s)
        })
    };
    let ifd = usize::try_from(u32_at(4)?).ok()?;
    let count = usize::from(u16_at(ifd)?);
    for i in 0..count.min(64) {
        let entry = ifd + 2 + i * 12;
        if u16_at(entry)? == 0x0112 {
            let v = u16_at(entry + 8)?;
            return (1..=8).contains(&v).then_some(v);
        }
    }
    None
}

fn jpeg(b: &[u8]) -> Option<(u32, u32)> {
    if b.get(..2)? != [0xff, 0xd8] {
        return None;
    }
    let mut at = 2;
    let mut orientation = 1;
    loop {
        // Skip fill bytes up to the next marker.
        while *b.get(at)? != 0xff {
            at += 1;
        }
        while *b.get(at)? == 0xff {
            at += 1;
        }
        let marker = *b.get(at)?;
        at += 1;
        if marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
            continue; // markers without a length
        }
        let len = usize::from(be16(b, at)?);
        if len < 2 {
            return None;
        }
        let body = b.get(at + 2..at + len)?;
        match marker {
            0xe1 => {
                if let Some(o) = exif_orientation(body) {
                    orientation = o;
                }
            }
            // Start of frame (baseline, extended, progressive, ...) but not DHT/JPG/DAC.
            0xc0..=0xcf if !matches!(marker, 0xc4 | 0xc8 | 0xcc) => {
                let h = u32::from(be16(body, 1)?);
                let w = u32::from(be16(body, 3)?);
                // Orientations 5..=8 turn the picture by a quarter.
                return Some(if orientation >= 5 { (h, w) } else { (w, h) });
            }
            0xd9 | 0xda => return None,
            _ => {}
        }
        at += len;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png_bytes(w: u32, h: u32) -> Vec<u8> {
        let mut v = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        v.extend(w.to_be_bytes());
        v.extend(h.to_be_bytes());
        v
    }

    fn jpeg_bytes(w: u16, h: u16, orientation: Option<u16>) -> Vec<u8> {
        let mut v = vec![0xff, 0xd8];
        if let Some(o) = orientation {
            let mut exif = b"Exif\0\0II*\0".to_vec();
            exif.extend(8u32.to_le_bytes());
            exif.extend(1u16.to_le_bytes());
            exif.extend(0x0112u16.to_le_bytes());
            exif.extend(3u16.to_le_bytes());
            exif.extend(1u32.to_le_bytes());
            exif.extend(o.to_le_bytes());
            exif.extend([0, 0]);
            v.extend([0xff, 0xe1]);
            v.extend(u16::try_from(exif.len() + 2).unwrap_or(0).to_be_bytes());
            v.extend(exif);
        }
        v.extend([0xff, 0xc0, 0, 17, 8]);
        v.extend(h.to_be_bytes());
        v.extend(w.to_be_bytes());
        v.extend([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
        v
    }

    #[test]
    fn png_and_bmp_sizes() {
        assert_eq!(
            dimensions("png", &png_bytes(1920, 1080)),
            Some((1920, 1080))
        );
        let mut bmp = vec![0u8; 26];
        bmp[..2].copy_from_slice(b"BM");
        bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp[18..22].copy_from_slice(&640i32.to_le_bytes());
        bmp[22..26].copy_from_slice(&(-480i32).to_le_bytes());
        assert_eq!(dimensions("bmp", &bmp), Some((640, 480)));
    }

    #[test]
    fn jpeg_size_and_exif_orientation() {
        assert_eq!(
            dimensions("jpg", &jpeg_bytes(4000, 3000, None)),
            Some((4000, 3000))
        );
        assert_eq!(
            dimensions("jpeg", &jpeg_bytes(4000, 3000, Some(1))),
            Some((4000, 3000))
        );
        assert_eq!(
            dimensions("jpg", &jpeg_bytes(4000, 3000, Some(6))),
            Some((3000, 4000)),
            "a phone photo stored sideways is shown upright"
        );
    }

    #[test]
    fn webp_variants() {
        let mut lossy = b"RIFF\0\0\0\0WEBPVP8 \0\0\0\0\0\0\0\x9d\x01\x2a".to_vec();
        lossy.extend(800u16.to_le_bytes());
        lossy.extend(600u16.to_le_bytes());
        assert_eq!(dimensions("webp", &lossy), Some((800, 600)));
        let mut ext = b"RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0".to_vec();
        ext.extend(&(1279u32).to_le_bytes()[..3]);
        ext.extend(&(719u32).to_le_bytes()[..3]);
        assert_eq!(dimensions("webp", &ext), Some((1280, 720)));
        let mut ll = b"RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f".to_vec();
        ll.extend((99u32 | (49u32 << 14)).to_le_bytes());
        assert_eq!(dimensions("webp", &ll), Some((100, 50)));
    }

    #[test]
    fn garbage_and_truncated_files_give_nothing() {
        assert_eq!(dimensions("png", b"not a picture"), None);
        assert_eq!(dimensions("png", &png_bytes(10, 10)[..20]), None);
        assert_eq!(dimensions("jpg", &[0xff, 0xd8, 0xff]), None);
        assert_eq!(dimensions("webp", b"RIFF"), None);
        assert_eq!(dimensions("gif", &png_bytes(1, 1)), None);
        assert_eq!(dimensions("png", &png_bytes(0, 5)), None);
    }
}
