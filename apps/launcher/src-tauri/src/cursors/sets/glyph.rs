//! The `glyph` set: every cursor is built from a coarse grid of square cells with dark gaps, like
//! the product's ASCII cells. Solid shapes have a rim of body cells and a tinted inside; fine ones
//! are body cells with the hotspot cell tinted. In the art `#` is a body cell and `+` a tinted one.

use super::{polar, spin_colour, Pose, Role, BODY};
use crate::cursors::raster::{Drawing, Rgb, Shape};

type Cells = [&'static str];

/// The pictures of the set on one grid.
struct Art {
    /// Cells across the square that every picture fits into.
    grid: u32,
    arrow: &'static Cells,
    small_arrow: &'static Cells,
    help: &'static Cells,
    hand: &'static Cells,
    ibeam: &'static Cells,
    cross: &'static Cells,
    no: &'static Cells,
    size_ns: &'static Cells,
    size_we: &'static Cells,
    size_nwse: &'static Cells,
    size_nesw: &'static Cells,
    size_all: &'static Cells,
    up_arrow: &'static Cells,
}

/// The detailed pictures, for sizes that give their cells three pixels or more.
const LARGE: Art = Art {
    grid: 10,
    arrow: &[
        "#......", "##.....", "#+#....", "#++#...", "#+++#..", "#++++#.", "#+++###", "#+#+#..",
        "##.#+#.", "....##.",
    ],
    small_arrow: &[
        "#....", "##...", "#+#..", "#++#.", "#+###", "##+#.", "..##.",
    ],
    help: &[
        "#.........",
        "##........",
        "#+#...###.",
        "#++#.#...#",
        "#+###....#",
        "##+#....#.",
        "..##...#..",
        ".......#..",
        "..........",
        ".......+..",
    ],
    hand: &[
        "..#.....", ".#+#....", ".#+#....", ".#+####.", ".#+++++#", "##+++++#", "#++++++#",
        "#++++++#", ".#++++#.", "..####..",
    ],
    ibeam: &[
        "##.##", "..#..", "..#..", "..#..", "..+..", "..#..", "..#..", "..#..", "##.##",
    ],
    cross: &[
        "....#....",
        "....#....",
        "....#....",
        ".........",
        "###.+.###",
        ".........",
        "....#....",
        "....#....",
        "....#....",
    ],
    no: &[
        "..#####..",
        ".#.....#.",
        "#.+.....#",
        "#..+....#",
        "#...+...#",
        "#....+..#",
        "#.....+.#",
        ".#.....#.",
        "..#####..",
    ],
    size_ns: &[
        "..#..", ".###.", "#####", "..#..", "..+..", "..#..", "#####", ".###.", "..#..",
    ],
    size_we: &[
        "..#...#..",
        ".##...##.",
        "####+####",
        ".##...##.",
        "..#...#..",
    ],
    size_nwse: &[
        "#####....",
        "##.......",
        "#.#......",
        "#..#.....",
        "#...+...#",
        ".....#..#",
        "......#.#",
        ".......##",
        "....#####",
    ],
    size_nesw: &[
        "....#####",
        ".......##",
        "......#.#",
        ".....#..#",
        "#...+...#",
        "#..#.....",
        "#.#......",
        "##.......",
        "#####....",
    ],
    size_all: &[
        "....#....",
        "...###...",
        "....#....",
        ".#..#..#.",
        "####+####",
        ".#..#..#.",
        "....#....",
        "...###...",
        "....#....",
    ],
    up_arrow: &[
        "...#...", "..#+#..", ".#+++#.", "###+###", "..#+#..", "..#+#..", "..#+#..", "..#+#..",
        "..###..",
    ],
};

/// Fewer, larger cells for the small sizes.
const SMALL: Art = Art {
    grid: 7,
    arrow: &[
        "#....", "##...", "#+#..", "#++#.", "#+###", "##+#.", "..##.",
    ],
    small_arrow: &["#...", "##..", "#+#.", "#+##", "###."],
    help: &[
        "#..###.", "##....#", "#+#..#.", "#+##.#.", "###....", ".....+.",
    ],
    hand: &[
        "..#....", ".#+#...", ".#+###.", ".#++++#", "##++++#", "#+++++#", ".#####.",
    ],
    ibeam: &[
        "##.##", "..#..", "..#..", "..+..", "..#..", "..#..", "##.##",
    ],
    cross: &[
        "...#...", "...#...", ".......", "##.+.##", ".......", "...#...", "...#...",
    ],
    no: &[
        "..###..", ".#...#.", "#.+...#", "#..+..#", "#...+.#", ".#...#.", "..###..",
    ],
    size_ns: &[
        "..#..", ".###.", "#.#.#", "..+..", "#.#.#", ".###.", "..#..",
    ],
    size_we: &["..#.#..", ".#...#.", "###+###", ".#...#.", "..#.#.."],
    size_nwse: &[
        "####...", "##.....", "#.#....", "#..+..#", "....#.#", ".....##", "...####",
    ],
    size_nesw: &[
        "...####", ".....##", "....#.#", "#..+..#", "#.#....", "##.....", "####...",
    ],
    size_all: &[
        "..###..", "...#...", "#..#..#", "###+###", "#..#..#", "...#...", "..###..",
    ],
    up_arrow: &[
        "..#..", ".#+#.", "##+##", ".#+#.", ".#+#.", ".#+#.", ".###.",
    ],
};

/// Pixel measures of the cells at one size: whole pixels, so the cells stay crisp.
#[derive(Clone, Copy)]
struct Metrics {
    size: u32,
    outline: u32,
    pitch: u32,
    gap: u32,
    art: &'static Art,
}

impl Metrics {
    fn at(size: u32) -> Self {
        let outline = ((size + 12) / 24).max(1);
        let inner = size.saturating_sub(2 * outline);
        let art = if inner / LARGE.grid >= 4 {
            &LARGE
        } else {
            &SMALL
        };
        Self {
            size,
            outline,
            pitch: (inner / art.grid).max(4),
            gap: ((size + 24) / 48).max(1),
            art,
        }
    }

    /// `count` cells on a true circle of `radius` pixels around `centre`, on whole pixels, lit as
    /// a busy indicator in `frame`.
    fn ring(
        self,
        centre: f32,
        radius: f32,
        count: u32,
        frame: u32,
        tint: Rgb,
    ) -> Vec<(Shape, Rgb)> {
        let side = (self.pitch - self.gap) as f32;
        let unit = |v: f32| v / self.size as f32;
        (0..count)
            .map(|i| {
                let (x, y) = polar((centre, centre), radius, i as f32 / count as f32);
                let (x, y) = ((x - side / 2.0).round(), (y - side / 2.0).round());
                let cell = Shape::Rect {
                    min: (unit(x), unit(y)),
                    max: (unit(x + side), unit(y + side)),
                };
                (cell, spin_colour(i, count, frame, tint))
            })
            .collect()
    }

    /// Where the grid starts for a picture of `cells` cells that is centred in the square.
    fn centred(self, cells: u32) -> u32 {
        self.size.saturating_sub(cells * self.pitch - self.gap) / 2
    }

    fn cell(self, origin: (u32, u32), at: (u32, u32), colour: Rgb) -> (Shape, Rgb) {
        let unit = |v: u32| v as f32 / self.size as f32;
        let x = origin.0 + at.0 * self.pitch;
        let y = origin.1 + at.1 * self.pitch;
        let side = self.pitch - self.gap;
        (
            Shape::Rect {
                min: (unit(x), unit(y)),
                max: (unit(x + side), unit(y + side)),
            },
            colour,
        )
    }

    /// The middle of cell `at`, in units of the square.
    fn middle(self, origin: (u32, u32), at: (u32, u32)) -> (f32, f32) {
        let half = (self.pitch - self.gap) / 2;
        let unit = |o: u32, c: u32| (o + c * self.pitch + half) as f32 / self.size as f32;
        (unit(origin.0, at.0), unit(origin.1, at.1))
    }

    fn cells(self, origin: (u32, u32), art: &Cells, tint: Rgb) -> Vec<(Shape, Rgb)> {
        let mut out = Vec::new();
        for (row, line) in art.iter().enumerate() {
            for (column, mark) in line.bytes().enumerate() {
                let colour = match mark {
                    b'#' => BODY,
                    b'+' => tint,
                    _ => continue,
                };
                out.push(self.cell(origin, (column as u32, row as u32), colour));
            }
        }
        out
    }
}

pub(super) fn pose(role: Role, size: u32, tint: Rgb, frame: u32) -> Pose {
    let m = Metrics::at(size);
    let art = m.art;
    let corner = (m.outline, m.outline);
    let tip = m.outline as f32 / size as f32;
    let side = (m.pitch - m.gap) as f32;
    let edge = m.outline as f32 + side / 2.0;
    let width = |cells: &Cells| cells.first().map_or(0, |l| l.len()) as u32;
    // A picture in the middle of the square, its hotspot in the middle of its middle cell.
    let centred = |cells: &Cells| {
        let (w, h) = (width(cells), cells.len() as u32);
        let origin = (m.centred(w), m.centred(h));
        (
            vec![m.cells(origin, cells, tint)],
            m.middle(origin, (w / 2, h / 2)),
        )
    };
    // A picture that points up from the top edge, its hotspot on top of column `column`.
    let pointing = |cells: &Cells, column: u32| {
        let origin = (m.centred(width(cells)), m.outline);
        let (x, _) = m.middle(origin, (column, 0));
        (vec![m.cells(origin, cells, tint)], (x, tip))
    };
    let (groups, hotspot) = match role {
        Role::Arrow => (vec![m.cells(corner, art.arrow, tint)], (tip, tip)),
        Role::Help => (vec![m.cells(corner, art.help, tint)], (tip, tip)),
        Role::AppStarting => {
            // The small grid leaves the ring less room beside the arrow.
            let cells = if art.grid == LARGE.grid { 2.0 } else { 1.75 };
            let radius = cells * m.pitch as f32;
            let mut group = m.cells(corner, art.small_arrow, tint);
            group.extend(m.ring(size as f32 - edge - radius, radius, 8, frame, tint));
            (vec![group], (tip, tip))
        }
        Role::Wait => {
            let centre = size as f32 / 2.0;
            let radius = (centre - edge) * 0.92;
            (vec![m.ring(centre, radius, 12, frame, tint)], (0.5, 0.5))
        }
        Role::Hand => pointing(art.hand, 2),
        Role::UpArrow => pointing(art.up_arrow, width(art.up_arrow) / 2),
        Role::Cross => centred(art.cross),
        Role::IBeam => centred(art.ibeam),
        Role::No => centred(art.no),
        Role::SizeNs => centred(art.size_ns),
        Role::SizeWe => centred(art.size_we),
        Role::SizeNwse => centred(art.size_nwse),
        Role::SizeNesw => centred(art.size_nesw),
        Role::SizeAll => centred(art.size_all),
    };
    Pose {
        drawing: Drawing {
            groups,
            outline: m.outline as f32 / size as f32,
        },
        hotspot,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_picture_fits_its_grid_with_even_rows() {
        for set in [&LARGE, &SMALL] {
            for art in [
                set.arrow,
                set.small_arrow,
                set.help,
                set.hand,
                set.ibeam,
                set.cross,
                set.no,
                set.size_ns,
                set.size_we,
                set.size_nwse,
                set.size_nesw,
                set.size_all,
                set.up_arrow,
            ] {
                assert!(art.len() <= set.grid as usize, "{art:?}");
                let width = art[0].len();
                assert!(width <= set.grid as usize, "{art:?}");
                assert!(art.iter().all(|l| l.len() == width), "{art:?}");
            }
        }
    }

    #[test]
    fn cells_are_three_pixels_or_more_and_the_grid_fits_every_size() {
        for size in 32..=256 {
            let m = Metrics::at(size);
            assert!(
                m.outline * 2 + m.art.grid * m.pitch - m.gap <= size && m.pitch - m.gap >= 3,
                "size {size}"
            );
        }
    }
}
