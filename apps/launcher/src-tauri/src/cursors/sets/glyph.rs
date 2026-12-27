//! The `glyph` set: every cursor is built from a coarse grid of square cells with dark gaps, like
//! the product's ASCII cells. In the art `#` is a body cell and `+` a tinted one.

use super::{spin_colour, Pose, Role, BODY};
use crate::cursors::raster::{Drawing, Rgb, Shape};

/// Cells across the square that every picture fits into.
const GRID: u32 = 10;

type Cells = [&'static str];

const ARROW: &Cells = &[
    "#......", //
    "#+.....", "##+....", "###+...", "####+..", "#####+.", "###++++", "#.#+...", "...#+..",
    "...++..",
];
const SMALL_ARROW: &Cells = &[
    "#....", "#+...", "##+..", "###+.", "####+", "##+..", "#..+.",
];
const HELP: &Cells = &[
    "#.........",
    "#+........",
    "##+.......",
    "###+..+++.",
    "####+....+",
    "##+......+",
    "#..+....+.",
    ".......+..",
    "..........",
    ".......+..",
];
const HAND: &Cells = &[
    "..#.....", //
    "..#+....", "..#+....", "..#+....", "..#+#+#+", "#.######", "######++", ".######+", "..####+.",
    "..++++..",
];
const IBEAM: &Cells = &[
    "##.##", //
    "..#..", "..#..", "..#..", "..#..", "..#..", "..#..", "..#..", "++.++",
];
const CROSS: &Cells = &[
    "....#....",
    "....#....",
    "....#....",
    ".........",
    "###.+.###",
    ".........",
    "....#....",
    "....#....",
    "....+....",
];
const NO: &Cells = &[
    "..#####..",
    ".##...##.",
    "##.....#+",
    "#.#.....+",
    "#..#....+",
    "#...#...+",
    "##...#.++",
    ".##...++.",
    "..+++++..",
];
const SIZE_NS: &Cells = &[
    "..#..", //
    ".###.", "#####", "..#..", "..#..", "..#..", "+++++", ".+++.", "..+..",
];
const SIZE_WE: &Cells = &[
    "..#...+..", //
    ".##...++.",
    "#########",
    ".##...++.",
    "..#...+..",
];
const SIZE_NWSE: &Cells = &[
    "#####....",
    "###......",
    "#.#......",
    "#..#.....",
    "#...#...+",
    ".....#..+",
    "......#.+",
    "......+++",
    "....+++++",
];
const SIZE_NESW: &Cells = &[
    "....#####",
    "......###",
    "......#.#",
    ".....#..#",
    "+...#...#",
    "+..#.....",
    "+.#......",
    "+++......",
    "+++++....",
];
const SIZE_ALL: &Cells = &[
    "....#....",
    "...###...",
    "....#....",
    ".#..#..+.",
    "#########",
    ".#..#..+.",
    "....#....",
    "...+++...",
    "....+....",
];
const UP_ARROW: &Cells = &[
    "...#...", "..###..", ".####+.", "####+++", "...#...", "...#...", "...#...", "...#...",
    "...+...",
];

/// The cells of the two busy indicators, clockwise from the top.
const WAIT_RING: [(u32, u32); 12] = [
    (4, 0),
    (6, 1),
    (7, 2),
    (8, 4),
    (7, 6),
    (6, 7),
    (4, 8),
    (2, 7),
    (1, 6),
    (0, 4),
    (1, 2),
    (2, 1),
];
const SMALL_RING: [(u32, u32); 12] = [
    (6, 5),
    (7, 5),
    (8, 5),
    (9, 6),
    (9, 7),
    (9, 8),
    (8, 9),
    (7, 9),
    (6, 9),
    (5, 8),
    (5, 7),
    (5, 6),
];

/// Pixel measures of the cells at one size: whole pixels, so the cells stay crisp.
#[derive(Clone, Copy)]
struct Metrics {
    size: u32,
    outline: u32,
    pitch: u32,
    gap: u32,
}

impl Metrics {
    fn at(size: u32) -> Self {
        let outline = ((size + 12) / 24).max(1);
        Self {
            size,
            outline,
            pitch: ((size.saturating_sub(2 * outline)) / GRID).max(3),
            gap: ((size + 24) / 48).max(1),
        }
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
    let corner = (m.outline, m.outline);
    let tip = m.outline as f32 / size as f32;
    let ring = |cells: &[(u32, u32)], origin: (u32, u32)| {
        cells
            .iter()
            .zip(0..)
            .map(|(&at, i)| m.cell(origin, at, spin_colour(i, frame, tint)))
            .collect::<Vec<_>>()
    };
    // A picture in the middle of the square, its hotspot in the middle of one of its cells.
    let centred = |art: &Cells, hot: (u32, u32)| {
        let width = art.first().map_or(0, |l| l.len()) as u32;
        let origin = (m.centred(width), m.centred(art.len() as u32));
        (vec![m.cells(origin, art, tint)], m.middle(origin, hot))
    };
    let (groups, hotspot) = match role {
        Role::Arrow => (vec![m.cells(corner, ARROW, tint)], (tip, tip)),
        Role::Help => (vec![m.cells(corner, HELP, tint)], (tip, tip)),
        Role::AppStarting => {
            let mut group = m.cells(corner, SMALL_ARROW, tint);
            group.extend(ring(&SMALL_RING, corner));
            (vec![group], (tip, tip))
        }
        Role::Wait => {
            let origin = (m.centred(9), m.centred(9));
            (vec![ring(&WAIT_RING, origin)], (0.5, 0.5))
        }
        // The fingertip: the top of the raised finger.
        Role::Hand => {
            let origin = (m.centred(8), m.outline);
            let (x, _) = m.middle(origin, (2, 0));
            (vec![m.cells(origin, HAND, tint)], (x, tip))
        }
        Role::UpArrow => {
            let origin = (m.centred(7), m.outline);
            let (x, _) = m.middle(origin, (3, 0));
            (vec![m.cells(origin, UP_ARROW, tint)], (x, tip))
        }
        Role::Cross => centred(CROSS, (4, 4)),
        Role::IBeam => centred(IBEAM, (2, 4)),
        Role::No => centred(NO, (4, 4)),
        Role::SizeNs => centred(SIZE_NS, (2, 4)),
        Role::SizeWe => centred(SIZE_WE, (4, 2)),
        Role::SizeNwse => centred(SIZE_NWSE, (4, 4)),
        Role::SizeNesw => centred(SIZE_NESW, (4, 4)),
        Role::SizeAll => centred(SIZE_ALL, (4, 4)),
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
    fn every_picture_fits_the_grid_with_even_rows() {
        for art in [
            ARROW,
            SMALL_ARROW,
            HELP,
            HAND,
            IBEAM,
            CROSS,
            NO,
            SIZE_NS,
            SIZE_WE,
            SIZE_NWSE,
            SIZE_NESW,
            SIZE_ALL,
            UP_ARROW,
        ] {
            assert!(art.len() <= GRID as usize, "{art:?}");
            let width = art[0].len();
            assert!(width <= GRID as usize, "{art:?}");
            assert!(art.iter().all(|l| l.len() == width), "{art:?}");
        }
    }

    #[test]
    fn the_grid_fits_every_cursor_size() {
        for size in 32..=256 {
            let m = Metrics::at(size);
            assert!(
                m.outline * 2 + GRID * m.pitch - m.gap <= size && m.pitch > m.gap,
                "size {size}"
            );
        }
    }
}
