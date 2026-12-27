//! Writers for the two cursor file formats Windows loads: `.cur` (one picture) and `.ani` (a RIFF
//! `ACON` of `.cur` frames). Pixels are stored with straight alpha; Windows premultiplies them
//! when it loads the file.

use super::raster::Image;

/// What one cursor looks like: the frames of one role (one for a static cursor), all of one size.
#[derive(Debug, Clone)]
pub struct Art {
    pub frames: Vec<Image>,
    pub hotspot: (u32, u32),
    /// How long each frame of an animated cursor shows, in 1/60 s; one per frame.
    pub rates: Vec<u32>,
}

impl Art {
    pub fn animated(&self) -> bool {
        self.frames.len() > 1
    }

    pub fn extension(&self) -> &'static str {
        if self.animated() {
            "ani"
        } else {
            "cur"
        }
    }

    /// The bytes of the file Windows loads. `None` without a frame.
    pub fn encode(&self) -> Option<Vec<u8>> {
        if self.animated() {
            Some(ani(&self.frames, self.hotspot, &self.rates))
        } else {
            self.frames.first().map(|f| cur(f, self.hotspot))
        }
    }
}

const BITMAP_HEADER: u32 = 40;
/// `anih` flag: the frames are icon / cursor files.
const AF_ICON: u32 = 1;

fn put16(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&(v as u16).to_le_bytes());
}

fn put32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

pub fn cur(image: &Image, hotspot: (u32, u32)) -> Vec<u8> {
    let size = image.size;
    // The 1-bit mask rows are padded to 32 bits.
    let mask_row = size.div_ceil(32) * 4;
    let data = BITMAP_HEADER + size * size * 4 + mask_row * size;
    let mut out = Vec::with_capacity(22 + data as usize);
    put16(&mut out, 0);
    put16(&mut out, 2); // a cursor
    put16(&mut out, 1); // one picture
                        // In the directory 0 stands for 256.
    let side = if size >= 256 { 0 } else { size as u8 };
    out.extend_from_slice(&[side, side, 0, 0]);
    put16(&mut out, hotspot.0);
    put16(&mut out, hotspot.1);
    put32(&mut out, data);
    put32(&mut out, 22);
    put32(&mut out, BITMAP_HEADER);
    put32(&mut out, size);
    put32(&mut out, size * 2); // colour and mask
    put16(&mut out, 1);
    put16(&mut out, 32);
    for _ in 0..6 {
        put32(&mut out, 0);
    }
    let row = size as usize * 4;
    for line in image.rgba.chunks_exact(row).rev() {
        for p in line.as_chunks::<4>().0 {
            out.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
    }
    for line in image.rgba.chunks_exact(row).rev() {
        let mut mask = vec![0u8; mask_row as usize];
        for (x, p) in line.as_chunks::<4>().0.iter().enumerate() {
            if p[3] == 0 {
                mask[x / 8] |= 0x80 >> (x % 8);
            }
        }
        out.extend_from_slice(&mask);
    }
    out
}

fn chunk(out: &mut Vec<u8>, id: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(id);
    put32(out, data.len() as u32);
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}

pub fn ani(frames: &[Image], hotspot: (u32, u32), rates: &[u32]) -> Vec<u8> {
    let count = frames.len() as u32;
    let mut header = Vec::with_capacity(36);
    let rate = rates.first().copied().unwrap_or(1).max(1);
    for v in [36, count, count, 0, 0, 0, 0, rate, AF_ICON] {
        put32(&mut header, v);
    }
    let mut list = b"fram".to_vec();
    for frame in frames {
        chunk(&mut list, b"icon", &cur(frame, hotspot));
    }
    let mut body = b"ACON".to_vec();
    chunk(&mut body, b"anih", &header);
    // Only needed when the frames do not all show equally long.
    if rates.iter().any(|&r| r != rate) {
        let times: Vec<u8> = rates.iter().flat_map(|r| r.to_le_bytes()).collect();
        chunk(&mut body, b"rate", &times);
    }
    chunk(&mut body, b"LIST", &list);
    let mut out = Vec::with_capacity(body.len() + 8);
    chunk(&mut out, b"RIFF", &body);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u16_at(b: &[u8], at: usize) -> u32 {
        u32::from(u16::from_le_bytes([b[at], b[at + 1]]))
    }

    fn u32_at(b: &[u8], at: usize) -> u32 {
        u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
    }

    /// (images, width, hotspot) of a `.cur`, after checking that its lengths add up.
    fn read_cur(b: &[u8]) -> (u32, u32, (u32, u32)) {
        assert_eq!((u16_at(b, 0), u16_at(b, 2)), (0, 2));
        let size = u32_at(b, 26);
        assert_eq!(u32_at(b, 22), 40);
        assert_eq!(u32_at(b, 30), size * 2);
        assert_eq!(u16_at(b, 36), 32);
        assert_eq!(u32_at(b, 14) + u32_at(b, 18), b.len() as u32);
        (u16_at(b, 4), size, (u16_at(b, 10), u16_at(b, 12)))
    }

    fn picture(size: u32) -> Image {
        let mut rgba = vec![0; (size * size * 4) as usize];
        rgba[..4].copy_from_slice(&[10, 20, 30, 200]);
        Image { size, rgba }
    }

    #[test]
    fn a_static_cursor_reads_back() {
        for size in [32, 48, 256] {
            let bytes = cur(&picture(size), (3, 5));
            assert_eq!(read_cur(&bytes), (1, size, (3, 5)));
        }
        // The top-left pixel is in the last stored row, in BGRA order, and its mask bit is clear.
        let bytes = cur(&picture(32), (0, 0));
        let top = 62 + 31 * 32 * 4;
        assert_eq!(bytes[top..top + 4], [30, 20, 10, 200]);
        let mask = 62 + 32 * 32 * 4 + 31 * 4;
        assert_eq!(bytes[mask], 0x7F);
    }

    #[test]
    fn an_animated_cursor_reads_back() {
        let frames = vec![picture(32); 12];
        let bytes = ani(&frames, (16, 16), &[4; 12]);
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(u32_at(&bytes, 4) as usize, bytes.len() - 8);
        assert_eq!(&bytes[8..16], b"ACONanih");
        assert_eq!(u32_at(&bytes, 16), 36);
        assert_eq!(u32_at(&bytes, 24), 12, "frames");
        assert_eq!(u32_at(&bytes, 28), 12, "steps");
        assert_eq!(u32_at(&bytes, 48), 4, "rate in jiffies");
        assert_eq!(u32_at(&bytes, 52), AF_ICON);
        assert_eq!(&bytes[56..60], b"LIST");
        assert_eq!(&bytes[64..68], b"fram");
        let mut at = 68;
        let mut found = 0;
        while at < bytes.len() {
            assert_eq!(&bytes[at..at + 4], b"icon");
            let len = u32_at(&bytes, at + 4) as usize;
            assert_eq!(read_cur(&bytes[at + 8..at + 8 + len]), (1, 32, (16, 16)));
            at += 8 + len + len % 2;
            found += 1;
        }
        assert_eq!(found, 12);
    }
}
