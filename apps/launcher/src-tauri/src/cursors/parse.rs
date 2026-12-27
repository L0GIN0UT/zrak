//! Readers for `.cur` and `.ani` files. The bytes come from the internet: every offset and size is
//! checked, and nothing larger than the limits below is ever allocated.

use super::file::Art;
use super::raster::{resample, Image};

/// Largest picture side.
pub const MAX_SIDE: u32 = 256;
/// Most pictures in one `.cur`.
const MAX_IMAGES: usize = 32;
/// Most frames, and most steps, of one animation.
pub const MAX_FRAMES: usize = 128;
/// What the PNG decoder may allocate.
const PNG_BYTES: usize = 4 * 1024 * 1024;
/// Longest a frame may show, in 1/60 s.
const MAX_RATE: u32 = 600;
const DEFAULT_RATE: u32 = 6;
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bad {
    Broken,
    TooLarge,
    Unsupported,
}

fn bytes_at(b: &[u8], at: usize, len: usize) -> Result<&[u8], Bad> {
    at.checked_add(len)
        .and_then(|end| b.get(at..end))
        .ok_or(Bad::Broken)
}

fn u16_at(b: &[u8], at: usize) -> Result<u32, Bad> {
    let v = bytes_at(b, at, 2)?;
    Ok(u32::from(u16::from_le_bytes([v[0], v[1]])))
}

fn u32_at(b: &[u8], at: usize) -> Result<u32, Bad> {
    let v = bytes_at(b, at, 4)?;
    Ok(u32::from_le_bytes([v[0], v[1], v[2], v[3]]))
}

fn size_at(b: &[u8], at: usize) -> Result<usize, Bad> {
    usize::try_from(u32_at(b, at)?).map_err(|_| Bad::TooLarge)
}

struct Raw {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

fn checked_side(v: u32) -> Result<u32, Bad> {
    match v {
        0 => Err(Bad::Broken),
        v if v > MAX_SIDE => Err(Bad::TooLarge),
        v => Ok(v),
    }
}

/// An uncompressed bitmap as cursors hold it: header, palette, colour rows, 1-bit mask rows, all
/// bottom-up.
fn dib(b: &[u8]) -> Result<Raw, Bad> {
    let header = size_at(b, 0)?;
    if header < 40 {
        return Err(Bad::Unsupported);
    }
    let width = u32_at(b, 4)?;
    let doubled = u32_at(b, 8)?;
    if (width as i32) < 0 || (doubled as i32) < 0 {
        return Err(Bad::Unsupported);
    }
    let width = checked_side(width)?;
    let height = checked_side(doubled / 2)?;
    let depth = u16_at(b, 14)?;
    if u32_at(b, 16)? != 0 || ![1, 4, 8, 24, 32].contains(&depth) {
        return Err(Bad::Unsupported);
    }
    let colours = if depth <= 8 {
        let used = u32_at(b, 32)?;
        match used {
            0 => 1 << depth,
            n if n <= 1 << depth => n,
            _ => return Err(Bad::Broken),
        }
    } else {
        0
    };
    let palette = bytes_at(b, header, colours as usize * 4)?;
    let colour_row = (width * depth).div_ceil(32) as usize * 4;
    let mask_row = width.div_ceil(32) as usize * 4;
    let rows = height as usize;
    let pixels_at = header.checked_add(palette.len()).ok_or(Bad::Broken)?;
    let pixels = bytes_at(b, pixels_at, colour_row * rows)?;
    let mask = bytes_at(b, pixels_at + pixels.len(), mask_row * rows);
    // A 32-bit picture may do without the mask: it carries its own alpha.
    let mask = match mask {
        Ok(m) => Some(m),
        Err(_) if depth == 32 => None,
        Err(e) => return Err(e),
    };
    let rgba = Bitmap {
        width: width as usize,
        depth: depth as usize,
        palette,
        pixels,
        mask,
        alpha_used: depth == 32 && pixels.chunks_exact(colour_row).any(row_has_alpha),
    }
    .rgba(rows)?;
    Ok(Raw {
        width,
        height,
        rgba,
    })
}

/// The checked parts of a bitmap, rows still bottom-up.
struct Bitmap<'a> {
    width: usize,
    depth: usize,
    palette: &'a [u8],
    pixels: &'a [u8],
    mask: Option<&'a [u8]>,
    /// The fourth byte of a 32-bit pixel is its alpha.
    alpha_used: bool,
}

impl Bitmap<'_> {
    /// Red, green, blue and the pixel's own alpha at `x` of one row.
    fn colour(&self, line: &[u8], x: usize) -> Result<[u8; 4], Bad> {
        Ok(match self.depth {
            32 => [
                line[x * 4 + 2],
                line[x * 4 + 1],
                line[x * 4],
                line[x * 4 + 3],
            ],
            24 => [line[x * 3 + 2], line[x * 3 + 1], line[x * 3], 255],
            depth => {
                let shift = 8 - depth - (x * depth) % 8;
                let index = usize::from(line[x * depth / 8] >> shift) & ((1 << depth) - 1);
                let c = self.palette.get(index * 4..index * 4 + 3);
                let c = c.ok_or(Bad::Broken)?;
                [c[2], c[1], c[0], 255]
            }
        })
    }

    /// The top-down straight-alpha picture.
    fn rgba(&self, rows: usize) -> Result<Vec<u8>, Bad> {
        let colour_row = self.pixels.len() / rows;
        let mask_row = self.width.div_ceil(32) * 4;
        let mut rgba = vec![0u8; self.width * rows * 4];
        for y in 0..rows {
            let from = rows - 1 - y;
            let line = &self.pixels[from * colour_row..(from + 1) * colour_row];
            for x in 0..self.width {
                let [r, g, b, own] = self.colour(line, x)?;
                let masked = self
                    .mask
                    .is_some_and(|m| m[from * mask_row + x / 8] & (0x80 >> (x % 8)) != 0);
                let out = &mut rgba[(y * self.width + x) * 4..][..4];
                if self.alpha_used {
                    out.copy_from_slice(&[r, g, b, own]);
                } else if !masked {
                    out.copy_from_slice(&[r, g, b, 255]);
                } else if (r, g, b) != (0, 0, 0) {
                    // "Invert the screen" has no equivalent with alpha: shown black, so a
                    // monochrome text cursor does not vanish.
                    out.copy_from_slice(&[0, 0, 0, 255]);
                }
            }
        }
        Ok(rgba)
    }
}

fn row_has_alpha(row: &[u8]) -> bool {
    row.iter().skip(3).step_by(4).any(|&a| a != 0)
}

fn png_picture(b: &[u8]) -> Result<Raw, Bad> {
    let limits = png::Limits { bytes: PNG_BYTES };
    let mut decoder = png::Decoder::new_with_limits(std::io::Cursor::new(b), limits);
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|_| Bad::Broken)?;
    let (width, height) = reader.info().size();
    let (width, height) = (checked_side(width)?, checked_side(height)?);
    let mut buf = vec![0; reader.output_buffer_size().ok_or(Bad::TooLarge)?];
    let frame = reader.next_frame(&mut buf).map_err(|_| Bad::Broken)?;
    let data = buf.get(..frame.buffer_size()).ok_or(Bad::Broken)?;
    let channels = match frame.color_type {
        png::ColorType::Grayscale => 1,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        png::ColorType::Indexed => return Err(Bad::Unsupported),
    };
    let mut rgba = Vec::with_capacity((width * height * 4) as usize);
    for p in data.chunks_exact(channels) {
        rgba.extend_from_slice(&match *p {
            [l] => [l, l, l, 255],
            [l, a] => [l, l, l, a],
            [r, g, bl] => [r, g, bl, 255],
            [r, g, bl, a] => [r, g, bl, a],
            _ => return Err(Bad::Broken),
        });
    }
    if rgba.len() != (width * height * 4) as usize {
        return Err(Bad::Broken);
    }
    Ok(Raw {
        width,
        height,
        rgba,
    })
}

/// Centres nothing and cuts nothing: a picture that is not square gets empty space on the right or
/// at the bottom, which leaves its hotspot where it was.
fn square(raw: Raw) -> Image {
    let size = raw.width.max(raw.height);
    if raw.width == raw.height {
        return Image {
            size,
            rgba: raw.rgba,
        };
    }
    let mut rgba = vec![0; (size * size * 4) as usize];
    for (y, row) in raw.rgba.chunks_exact(raw.width as usize * 4).enumerate() {
        rgba[y * size as usize * 4..][..row.len()].copy_from_slice(row);
    }
    Image { size, rgba }
}

/// A directory entry worth decoding: where it is described and where its picture is.
struct Candidate<'a> {
    /// Smaller is better.
    rank: (u32, u32, usize),
    entry: usize,
    data: &'a [u8],
}

/// The picture of a `.cur` (or an icon frame) whose side is closest to `target`, the larger one of
/// two equally close.
fn one(b: &[u8], target: u32) -> Result<(Image, (u32, u32)), Bad> {
    let kind = u16_at(b, 2)?;
    if u16_at(b, 0)? != 0 || !(1..=2).contains(&kind) {
        return Err(Bad::Broken);
    }
    let count = u16_at(b, 4)? as usize;
    if count == 0 {
        return Err(Bad::Broken);
    }
    if count > MAX_IMAGES {
        return Err(Bad::TooLarge);
    }
    let mut best: Option<Candidate> = None;
    for i in 0..count {
        let entry = 6 + i * 16;
        let side = match bytes_at(b, entry, 1)?[0] {
            0 => MAX_SIDE,
            v => u32::from(v),
        };
        let data = bytes_at(b, size_at(b, entry + 12)?, size_at(b, entry + 8)?)?;
        let rank = (
            side.abs_diff(target),
            u32::MAX - side,
            usize::MAX - data.len(),
        );
        if best.as_ref().is_none_or(|b| rank < b.rank) {
            best = Some(Candidate { rank, entry, data });
        }
    }
    let Candidate { entry, data, .. } = best.ok_or(Bad::Broken)?;
    let image = square(if data.starts_with(PNG_SIGNATURE) {
        png_picture(data)?
    } else {
        dib(data)?
    });
    // An icon (type 1) keeps other numbers where a cursor keeps its hotspot.
    let hotspot = if kind == 2 {
        (
            u16_at(b, entry + 4)?.min(image.size - 1),
            u16_at(b, entry + 6)?.min(image.size - 1),
        )
    } else {
        (0, 0)
    };
    Ok((image, hotspot))
}

/// The chunks of a RIFF body as (id, data).
fn chunks(mut b: &[u8]) -> impl Iterator<Item = Result<(&[u8], &[u8]), Bad>> {
    std::iter::from_fn(move || {
        if b.len() < 8 {
            return None;
        }
        let read = size_at(b, 4).and_then(|len| Ok((&b[..4], bytes_at(b, 8, len)?)));
        b = match &read {
            // Chunks are padded to an even length.
            Ok((_, data)) => b.get(8 + data.len() + data.len() % 2..).unwrap_or_default(),
            Err(_) => &[],
        };
        Some(read)
    })
}

fn numbers(data: &[u8], count: usize) -> Result<Vec<u32>, Bad> {
    (0..count).map(|i| u32_at(data, i * 4)).collect()
}

/// The chunks of an `.ani` this reader uses.
struct Animation<'a> {
    header: Vec<u32>,
    rate: Option<&'a [u8]>,
    seq: Option<&'a [u8]>,
    icons: Vec<&'a [u8]>,
}

fn collect(b: &[u8]) -> Result<Animation<'_>, Bad> {
    let body = bytes_at(b, 8, size_at(b, 4)?)?;
    if body.get(..4) != Some(b"ACON") {
        return Err(Bad::Unsupported);
    }
    let mut header = None;
    let (mut rate, mut seq) = (None, None);
    let mut icons = Vec::new();
    for chunk in chunks(&body[4..]) {
        let (id, data) = chunk?;
        match id {
            b"anih" => header = Some(numbers(data, 9)?),
            b"rate" => rate = Some(data),
            b"seq " => seq = Some(data),
            b"LIST" if data.get(..4) == Some(b"fram") => {
                for icon in chunks(&data[4..]) {
                    let (id, data) = icon?;
                    if id != b"icon" {
                        continue;
                    }
                    if icons.len() == MAX_FRAMES {
                        return Err(Bad::TooLarge);
                    }
                    icons.push(data);
                }
            }
            _ => {}
        }
    }
    Ok(Animation {
        header: header.ok_or(Bad::Broken)?,
        rate,
        seq,
        icons,
    })
}

fn animation(b: &[u8], target: u32) -> Result<Art, Bad> {
    let Animation {
        header,
        rate,
        seq,
        icons,
    } = collect(b)?;
    let [frames, steps, default_rate, flags] = [header[1], header[2], header[7], header[8]];
    // Frames given as bare bitmaps are not read.
    if flags & 1 == 0 {
        return Err(Bad::Unsupported);
    }
    let frames = frames as usize;
    let steps = if steps == 0 { frames } else { steps as usize };
    if frames > MAX_FRAMES || steps > MAX_FRAMES {
        return Err(Bad::TooLarge);
    }
    if frames == 0 || icons.len() < frames {
        return Err(Bad::Broken);
    }
    let order = match seq {
        Some(data) => numbers(data, steps)?,
        None if steps <= frames => (0..steps as u32).collect(),
        None => return Err(Bad::Broken),
    };
    let rates = match rate {
        Some(data) => numbers(data, steps)?,
        None => vec![default_rate; steps],
    };
    let mut pictures = Vec::with_capacity(frames);
    let mut hotspot = (0, 0);
    let mut side = 0;
    for icon in icons.into_iter().take(frames) {
        let (image, spot) = one(icon, target)?;
        if pictures.is_empty() {
            (hotspot, side) = (spot, image.size);
        }
        pictures.push(resample(&image, side));
    }
    let frames = order
        .iter()
        .map(|&i| pictures.get(i as usize).cloned().ok_or(Bad::Broken))
        .collect::<Result<Vec<_>, _>>()?;
    let rates = rates
        .into_iter()
        .map(|r| {
            if r == 0 {
                DEFAULT_RATE
            } else {
                r.min(MAX_RATE)
            }
        })
        .collect();
    Ok(Art {
        frames,
        hotspot,
        rates,
    })
}

/// Reads a cursor file, static or animated, taking the pictures closest to `target`.
pub fn cursor(b: &[u8], target: u32) -> Result<Art, Bad> {
    if b.starts_with(b"RIFF") {
        animation(b, target)
    } else if u16_at(b, 2)? == 2 {
        let (image, hotspot) = one(b, target)?;
        Ok(Art {
            frames: vec![image],
            hotspot,
            rates: vec![DEFAULT_RATE],
        })
    } else {
        Err(Bad::Unsupported)
    }
}

#[cfg(test)]
mod tests;
