use super::*;
use crate::cursors::file::{ani, cur};

fn picture(size: u32, colour: [u8; 4]) -> Image {
    let mut rgba = vec![0; (size * size * 4) as usize];
    rgba[..4].copy_from_slice(&colour);
    Image { size, rgba }
}

fn le16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn le32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

/// A `.cur` holding the given image blobs as (side, data).
fn container(images: &[(u8, Vec<u8>)]) -> Vec<u8> {
    let mut out = vec![0, 0, 2, 0];
    le16(&mut out, images.len() as u16);
    let mut offset = 6 + 16 * images.len();
    for (side, data) in images {
        out.extend_from_slice(&[*side, *side, 0, 0]);
        le16(&mut out, 1);
        le16(&mut out, 0);
        le32(&mut out, data.len() as u32);
        le32(&mut out, offset as u32);
        offset += data.len();
    }
    for (_, data) in images {
        out.extend_from_slice(data);
    }
    out
}

/// A 2×2 bitmap: the top row is white then red, the bottom row is masked out.
fn bitmap(depth: u16) -> Vec<u8> {
    let mut out = Vec::new();
    for v in [40, 2, 4] {
        le32(&mut out, v);
    }
    le16(&mut out, 1);
    le16(&mut out, depth);
    for _ in 0..6 {
        le32(&mut out, 0);
    }
    let white = [255, 255, 255, 0];
    let red = [0, 0, 255, 0];
    if depth <= 8 {
        let mut palette = vec![[0u8; 4]; 1 << depth];
        palette[1] = if depth == 1 { red } else { white };
        if depth == 1 {
            palette[0] = white;
        } else {
            palette[2] = red;
        }
        out.extend(palette.into_iter().flatten());
    }
    let (bottom, top): (Vec<u8>, Vec<u8>) = match depth {
        1 => (vec![0, 0, 0, 0], vec![0b0100_0000, 0, 0, 0]),
        4 => (vec![0, 0, 0, 0], vec![0x12, 0, 0, 0]),
        8 => (vec![0, 0, 0, 0], vec![1, 2, 0, 0]),
        24 => (vec![0; 8], vec![255, 255, 255, 0, 0, 255, 0, 0]),
        _ => (vec![0; 8], vec![255, 255, 255, 255, 0, 0, 255, 255]),
    };
    out.extend(bottom);
    out.extend(top);
    out.extend([0b1100_0000, 0, 0, 0]); // mask of the bottom row
    out.extend([0; 4]);
    out
}

#[test]
fn every_bitmap_depth_reads() {
    for depth in [1, 4, 8, 24, 32] {
        let art = cursor(&container(&[(2, bitmap(depth))]), 32);
        let Ok(art) = art else {
            panic!("depth {depth}: {art:?}");
        };
        let img = &art.frames[0];
        assert_eq!(img.size, 2, "depth {depth}");
        assert_eq!(img.pixel(0, 0), [255, 255, 255, 255], "depth {depth}");
        assert_eq!(img.pixel(1, 0), [255, 0, 0, 255], "depth {depth}");
        // Masked over black is clear. The 1-bit palette here has no black, so its masked white
        // means "invert the screen", which shows black.
        let hidden = if depth == 1 { [0, 0, 0, 255] } else { [0; 4] };
        assert_eq!(img.pixel(0, 1), hidden, "depth {depth}");
        assert_eq!(art.hotspot, (1, 0), "depth {depth}");
    }
}

#[test]
fn a_32_bit_picture_without_alpha_uses_its_mask() {
    let mut data = bitmap(32);
    for at in [40 + 8 + 3, 40 + 8 + 7] {
        data[at] = 0;
    }
    let art = cursor(&container(&[(2, data)]), 32);
    assert!(art.is_ok_and(|a| a.frames[0].pixel(0, 0)[3] == 255 && a.frames[0].pixel(0, 1)[3] == 0));
}

fn png_blob(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let written = encoder.write_header().and_then(|mut w| {
        w.write_image_data(&vec![7; (width * height * 4) as usize])
            .and_then(|()| w.finish())
    });
    assert!(written.is_ok());
    out
}

#[test]
fn a_png_entry_reads_and_the_closest_size_wins() {
    let file = container(&[(2, bitmap(32)), (48, png_blob(48, 48))]);
    let art = cursor(&file, 40);
    assert!(art.is_ok_and(|a| a.frames[0].size == 48 && a.frames[0].pixel(5, 5) == [7; 4]));
    assert!(cursor(&file, 4).is_ok_and(|a| a.frames[0].size == 2));
    // Not square: padded, never cut.
    let wide = container(&[(16, png_blob(16, 8))]);
    assert!(
        cursor(&wide, 32).is_ok_and(|a| a.frames[0].size == 16 && a.frames[0].pixel(0, 15)[3] == 0)
    );
    assert_eq!(
        cursor(&container(&[(0, png_blob(300, 300))]), 32).err(),
        Some(Bad::TooLarge)
    );
}

#[test]
fn files_of_our_writer_read_back() {
    let image = picture(48, [1, 2, 3, 200]);
    let still = cursor(&cur(&image, (4, 5)), 48);
    assert!(still.is_ok_and(|a| a.frames == [image.clone()] && a.hotspot == (4, 5)));
    let frames = [picture(32, [9, 9, 9, 255]), picture(32, [8, 8, 8, 255])];
    let moving = cursor(&ani(&frames, (1, 2), &[3, 9]), 32);
    assert!(moving.is_ok_and(|a| a.frames == frames && a.rates == [3, 9] && a.hotspot == (1, 2)));
}

/// An `.ani` with two frames shown as three steps.
fn sequenced(frames: u32, steps: u32, seq: &[u32]) -> Vec<u8> {
    let mut body = b"ACONanih".to_vec();
    le32(&mut body, 36);
    for v in [36, frames, steps, 0, 0, 0, 0, 10, 1] {
        le32(&mut body, v);
    }
    for (id, values) in [(b"rate", &[1, 2, 3][..]), (b"seq ", seq)] {
        body.extend_from_slice(id);
        le32(&mut body, values.len() as u32 * 4);
        for &v in values {
            le32(&mut body, v);
        }
    }
    let mut list = b"fram".to_vec();
    for colour in [[10, 0, 0, 255], [20, 0, 0, 255]] {
        let frame = cur(&picture(32, colour), (0, 0));
        list.extend_from_slice(b"icon");
        le32(&mut list, frame.len() as u32);
        list.extend(frame);
    }
    body.extend_from_slice(b"LIST");
    le32(&mut body, list.len() as u32);
    body.extend(list);
    let mut out = b"RIFF".to_vec();
    le32(&mut out, body.len() as u32);
    out.extend(body);
    out
}

#[test]
fn an_animation_follows_its_sequence_and_rates() {
    let art = cursor(&sequenced(2, 3, &[1, 0, 1]), 32);
    let reds: Option<Vec<u8>> = art
        .as_ref()
        .ok()
        .map(|a| a.frames.iter().map(|f| f.pixel(0, 0)[0]).collect());
    assert_eq!(reds, Some(vec![20, 10, 20]));
    assert!(art.is_ok_and(|a| a.rates == [1, 2, 3]));
}

#[test]
fn hostile_animations_are_refused() {
    let bad = |b: Vec<u8>| cursor(&b, 32).err();
    assert_eq!(bad(sequenced(2, 3, &[1, 0, 2])), Some(Bad::Broken));
    assert_eq!(bad(sequenced(u32::MAX, 3, &[0, 0, 0])), Some(Bad::TooLarge));
    assert_eq!(bad(sequenced(2, u32::MAX, &[0])), Some(Bad::TooLarge));
    assert_eq!(bad(sequenced(3, 3, &[0, 0, 0])), Some(Bad::Broken));
    let mut raw = sequenced(2, 3, &[0, 0, 0]);
    raw[52] = 0; // no icon flag
    assert_eq!(bad(raw), Some(Bad::Unsupported));
    let many = vec![picture(32, [0; 4]); MAX_FRAMES + 1];
    assert_eq!(bad(ani(&many, (0, 0), &[1])), Some(Bad::TooLarge));
}

#[test]
fn every_truncation_is_an_error() {
    let files = [
        cur(&picture(32, [1; 4]), (0, 0)),
        container(&[(2, bitmap(8))]),
        container(&[(8, png_blob(8, 8))]),
        sequenced(2, 3, &[0, 1, 0]),
    ];
    for file in files {
        for len in 0..file.len() {
            let cut = cursor(&file[..len], 32);
            // Only the mask of a 32-bit picture and a PNG's end marker may be missing, and the
            // directory then points past the file.
            assert!(cut.is_err(), "{len} of {}", file.len());
        }
    }
}

#[test]
fn hostile_headers_are_refused() {
    let with = |at: usize, value: u32| {
        let mut file = container(&[(2, bitmap(32))]);
        file[at..at + 4].copy_from_slice(&value.to_le_bytes());
        cursor(&file, 32).err()
    };
    let data = 22;
    assert_eq!(with(14, u32::MAX), Some(Bad::Broken), "data size");
    assert_eq!(with(18, u32::MAX), Some(Bad::Broken), "offset");
    assert_eq!(with(data + 4, 0), Some(Bad::Broken), "zero width");
    assert_eq!(with(data + 8, 0), Some(Bad::Broken), "zero height");
    assert_eq!(with(data + 4, 100_000), Some(Bad::TooLarge));
    assert_eq!(with(data + 8, 100_000), Some(Bad::TooLarge));
    assert_eq!(with(data + 4, u32::MAX), Some(Bad::Unsupported));
    let mut many = container(&[(2, bitmap(32))]);
    many[4..6].copy_from_slice(&u16::MAX.to_le_bytes());
    assert_eq!(cursor(&many, 32).err(), Some(Bad::TooLarge));
    // Every single byte damaged in turn: an answer either way, never a panic.
    let file = sequenced(2, 3, &[0, 1, 0]);
    for at in 0..file.len() {
        let mut damaged = file.clone();
        damaged[at] ^= 0xFF;
        let _ = cursor(&damaged, 32);
    }
}

#[test]
fn huge_and_foreign_fields_are_refused() {
    let data = 22;
    let with = |depth: u16, at: usize, value: u32| {
        let mut file = container(&[(2, bitmap(depth))]);
        file[data + at..data + at + 4].copy_from_slice(&value.to_le_bytes());
        cursor(&file, 32).err()
    };
    assert_eq!(with(8, 32, u32::MAX), Some(Bad::Broken), "colours used");
    assert_eq!(with(8, 32, 257), Some(Bad::Broken), "colours used");
    assert_eq!(with(32, 0, u32::MAX), Some(Bad::Broken), "header size");
    for compression in [1, 2, 3, u32::MAX] {
        assert_eq!(with(8, 16, compression), Some(Bad::Unsupported));
    }
    // The length of the first chunk, then of the whole file.
    for at in [16, 4] {
        let mut file = sequenced(2, 3, &[0, 1, 0]);
        file[at..at + 4].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(cursor(&file, 32).err(), Some(Bad::Broken), "{at}");
    }
}

#[test]
fn a_damaged_cur_never_panics() {
    for file in [
        container(&[(2, bitmap(1))]),
        container(&[(2, bitmap(8))]),
        container(&[(2, bitmap(32)), (8, png_blob(8, 8))]),
    ] {
        for at in 0..file.len() {
            for flip in [0x01, 0x80, 0xFF] {
                let mut damaged = file.clone();
                damaged[at] ^= flip;
                let _ = cursor(&damaged, 32);
                let _ = cursor(&damaged, 8);
            }
        }
    }
}
