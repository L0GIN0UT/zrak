//! A small rasteriser for cursor art: shapes are signed distance functions in a unit square, drawn
//! with a dark outline and 4×4 supersampling into straight-alpha RGBA.

pub type Rgb = [u8; 3];

/// The dark outline around every cursor, so it reads on any background.
pub const OUTLINE: Rgb = [0x0b, 0x0b, 0x0d];

/// Samples per pixel side.
const SS: u32 = 4;

#[derive(Debug, Clone)]
pub enum Shape {
    /// A simple polygon, any winding.
    Poly(Vec<(f32, f32)>),
    /// A stroke with round caps: `r` is half its width.
    Stroke {
        a: (f32, f32),
        b: (f32, f32),
        r: f32,
    },
    Disc {
        c: (f32, f32),
        r: f32,
    },
    /// A circle line of radius `r` and half width `half`.
    Ring {
        c: (f32, f32),
        r: f32,
        half: f32,
    },
    Rect {
        min: (f32, f32),
        max: (f32, f32),
    },
}

fn segment_distance(p: (f32, f32), a: (f32, f32), b: (f32, f32)) -> f32 {
    let (abx, aby) = (b.0 - a.0, b.1 - a.1);
    let (apx, apy) = (p.0 - a.0, p.1 - a.1);
    let len2 = abx * abx + aby * aby;
    let t = if len2 > 0.0 {
        ((apx * abx + apy * aby) / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (apx - abx * t).hypot(apy - aby * t)
}

impl Shape {
    /// Signed distance from `p`: zero or negative inside.
    fn distance(&self, p: (f32, f32)) -> f32 {
        match self {
            Self::Poly(points) => {
                let mut best = f32::MAX;
                let mut inside = false;
                let mut prev = points.last().copied().unwrap_or_default();
                for &next in points {
                    best = best.min(segment_distance(p, prev, next));
                    if (next.1 > p.1) != (prev.1 > p.1)
                        && p.0 < (prev.0 - next.0) * (p.1 - next.1) / (prev.1 - next.1) + next.0
                    {
                        inside = !inside;
                    }
                    prev = next;
                }
                if inside {
                    -best
                } else {
                    best
                }
            }
            Self::Stroke { a, b, r } => segment_distance(p, *a, *b) - r,
            Self::Disc { c, r } => (p.0 - c.0).hypot(p.1 - c.1) - r,
            Self::Ring { c, r, half } => ((p.0 - c.0).hypot(p.1 - c.1) - r).abs() - half,
            Self::Rect { min, max } => {
                let dx = (min.0 - p.0).max(p.0 - max.0);
                let dy = (min.1 - p.1).max(p.1 - max.1);
                if dx <= 0.0 && dy <= 0.0 {
                    dx.max(dy)
                } else {
                    dx.max(0.0).hypot(dy.max(0.0))
                }
            }
        }
    }
}

/// Shapes that share one outline; a later shape paints over an earlier one.
pub type Group = Vec<(Shape, Rgb)>;

/// What a cursor picture is made of. A later group lies above the earlier ones, outline included.
#[derive(Debug, Clone, Default)]
pub struct Drawing {
    pub groups: Vec<Group>,
    /// Outline width in units of the square.
    pub outline: f32,
}

/// Square RGBA picture, top row first, straight alpha.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Image {
    pub size: u32,
    pub rgba: Vec<u8>,
}

impl Image {
    #[cfg(any(test, feature = "spike"))]
    pub fn pixel(&self, x: u32, y: u32) -> [u8; 4] {
        let at = ((y * self.size + x) * 4) as usize;
        let mut p = [0; 4];
        p.copy_from_slice(&self.rgba[at..at + 4]);
        p
    }
}

/// The same picture at another size. Every new pixel is the average of the source area it covers,
/// weighted by alpha, so whole-number enlargements stay sharp.
pub fn resample(image: &Image, size: u32) -> Image {
    let from = image.size;
    if from == size {
        return image.clone();
    }
    // Source and target share a grid of `from * size` units per side: overlaps are whole numbers.
    let span = |i: u32| (i * from, (i + 1) * from);
    let covered = |(start, end): (u32, u32)| {
        (start / size..end.div_ceil(size))
            .map(move |s| (s, u64::from(end.min((s + 1) * size) - start.max(s * size))))
    };
    let total = u64::from(from) * u64::from(from);
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    for y in 0..size {
        for x in 0..size {
            let mut colour = [0u64; 3];
            let mut alpha = 0u64;
            for (sy, wy) in covered(span(y)) {
                for (sx, wx) in covered(span(x)) {
                    let at = ((sy * from + sx) * 4) as usize;
                    let weight = wx * wy * u64::from(image.rgba[at + 3]);
                    alpha += weight;
                    for (c, sum) in colour.iter_mut().enumerate() {
                        *sum += weight * u64::from(image.rgba[at + c]);
                    }
                }
            }
            if alpha == 0 {
                continue;
            }
            let at = ((y * size + x) * 4) as usize;
            for (c, sum) in colour.iter().enumerate() {
                rgba[at + c] = ((sum + alpha / 2) / alpha) as u8;
            }
            rgba[at + 3] = ((alpha + total / 2) / total) as u8;
        }
    }
    Image { size, rgba }
}

/// The colour at one sample: the topmost group that covers it or outlines it.
fn sample(near: &[(usize, &Shape, Rgb)], outline: f32, p: (f32, f32)) -> Option<Rgb> {
    let mut end = near.len();
    while end > 0 {
        let group = near[end - 1].0;
        let mut outlined = false;
        while end > 0 && near[end - 1].0 == group {
            let (_, shape, colour) = near[end - 1];
            let d = shape.distance(p);
            if d <= 0.0 {
                return Some(colour);
            }
            outlined |= d <= outline;
            end -= 1;
        }
        if outlined {
            return Some(OUTLINE);
        }
    }
    None
}

pub fn render(drawing: &Drawing, size: u32) -> Image {
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    let px = 1.0 / size as f32;
    let half_diagonal = px * std::f32::consts::FRAC_1_SQRT_2;
    let reach = drawing.outline + half_diagonal;
    let mut near = Vec::new();
    for y in 0..size {
        for x in 0..size {
            let centre = ((x as f32 + 0.5) * px, (y as f32 + 0.5) * px);
            near.clear();
            for (g, group) in drawing.groups.iter().enumerate() {
                near.extend(
                    group
                        .iter()
                        .filter(|(s, _)| s.distance(centre) <= reach)
                        .map(|(s, c)| (g, s, *c)),
                );
            }
            if near.is_empty() {
                continue;
            }
            let mut sum = [0u32; 3];
            let mut hits = 0u32;
            for sy in 0..SS {
                for sx in 0..SS {
                    let p = (
                        (x as f32 + (sx as f32 + 0.5) / SS as f32) * px,
                        (y as f32 + (sy as f32 + 0.5) / SS as f32) * px,
                    );
                    if let Some(c) = sample(&near, drawing.outline, p) {
                        hits += 1;
                        for (total, v) in sum.iter_mut().zip(c) {
                            *total += u32::from(v);
                        }
                    }
                }
            }
            if hits == 0 {
                continue;
            }
            let at = ((y * size + x) * 4) as usize;
            for (i, total) in sum.iter().enumerate() {
                rgba[at + i] = ((total + hits / 2) / hits) as u8;
            }
            rgba[at + 3] = ((hits * 255 + SS * SS / 2) / (SS * SS)) as u8;
        }
    }
    Image { size, rgba }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: Rgb = [255, 255, 255];

    fn square(outline: f32) -> Image {
        let drawing = Drawing {
            groups: vec![vec![(
                Shape::Rect {
                    min: (0.25, 0.25),
                    max: (0.75, 0.75),
                },
                WHITE,
            )]],
            outline,
        };
        render(&drawing, 16)
    }

    #[test]
    fn a_filled_square_covers_exactly_its_pixels() {
        let img = square(0.0);
        for y in 0..16 {
            for x in 0..16 {
                let inside = (4..12).contains(&x) && (4..12).contains(&y);
                let want = if inside { [255; 4] } else { [0; 4] };
                assert_eq!(img.pixel(x, y), want, "at {x},{y}");
            }
        }
    }

    #[test]
    fn the_outline_surrounds_the_shape() {
        let img = square(1.0 / 16.0);
        let dark = [OUTLINE[0], OUTLINE[1], OUTLINE[2], 255];
        for (x, y) in [(3, 8), (12, 8), (8, 3), (8, 12)] {
            assert_eq!(img.pixel(x, y), dark, "at {x},{y}");
        }
        assert_eq!(img.pixel(8, 8), [255; 4]);
        assert_eq!(img.pixel(1, 8), [0; 4]);
    }

    #[test]
    fn an_upper_group_keeps_its_outline_over_a_lower_one() {
        let rect = |min, max| Shape::Rect { min, max };
        let drawing = Drawing {
            groups: vec![
                vec![(rect((0.0, 0.0), (1.0, 1.0)), WHITE)],
                vec![(rect((0.5, 0.5), (0.75, 0.75)), WHITE)],
            ],
            outline: 1.0 / 16.0,
        };
        let img = render(&drawing, 16);
        assert_eq!(img.pixel(7, 9)[..3], OUTLINE);
        assert_eq!(img.pixel(9, 9)[..3], WHITE);
    }

    #[test]
    fn resampling_keeps_whole_steps_sharp_and_ignores_clear_pixels() {
        let img = Image {
            size: 2,
            rgba: [
                [255, 0, 0, 255],
                [0, 255, 0, 0],
                [255, 0, 0, 255],
                [0, 255, 0, 0],
            ]
            .concat(),
        };
        let up = resample(&img, 4);
        assert_eq!(up.pixel(1, 1), [255, 0, 0, 255]);
        assert_eq!(up.pixel(2, 1)[3], 0);
        assert_eq!(resample(&up, 2).pixel(0, 0), [255, 0, 0, 255]);
        // Half red, half clear: still pure red, half as opaque.
        assert_eq!(resample(&img, 1).pixel(0, 0), [255, 0, 0, 128]);
    }

    #[test]
    fn a_polygon_knows_its_inside() {
        let triangle = Shape::Poly(vec![(0.0, 0.0), (1.0, 0.0), (0.0, 1.0)]);
        assert!(triangle.distance((0.2, 0.2)) < 0.0);
        assert!(triangle.distance((0.8, 0.8)) > 0.0);
    }
}
