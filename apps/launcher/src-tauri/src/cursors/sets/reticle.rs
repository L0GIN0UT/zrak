//! The `reticle` set: thin precise lines, small solid heads, ring and dot accents and a tinted dot
//! at the hotspot.

use super::{polar, spin_colour, turned, Pose, Role, BODY, SPIN_FRAMES};
use crate::cursors::raster::{Drawing, Group, Rgb, Shape};

const OUTLINE: f32 = 0.05;
/// Half the width of a line.
const LINE: f32 = 0.028;
const DOT: f32 = 0.065;

fn line(a: (f32, f32), b: (f32, f32)) -> (Shape, Rgb) {
    (Shape::Stroke { a, b, r: LINE }, BODY)
}

fn dot(c: (f32, f32), tint: Rgb) -> (Shape, Rgb) {
    (Shape::Disc { c, r: DOT }, tint)
}

fn ring(c: (f32, f32), r: f32, colour: Rgb) -> (Shape, Rgb) {
    (Shape::Ring { c, r, half: LINE }, colour)
}

const TIP: (f32, f32) = (0.11, 0.11);

/// The arrow: a small head, a fine tail and a ring at its end, scaled from the tip.
fn arrow(scale: f32, tint: Rgb) -> Group {
    let at = |x: f32, y: f32| (TIP.0 + x * scale, TIP.1 + y * scale);
    vec![
        (
            Shape::Poly(vec![at(0.0, 0.0), at(0.48, 0.18), at(0.18, 0.48)]),
            BODY,
        ),
        line(at(0.2, 0.2), at(0.54, 0.54)),
        ring(at(0.63, 0.63), 0.1 * scale, BODY),
        dot(TIP, tint),
    ]
}

/// A line with a small head at both ends and the dot in the middle, turned by `degrees`.
fn resize(degrees: f32, tint: Rgb) -> Group {
    let head = |side: f32| {
        (
            turned(
                &[
                    (0.45 * side, 0.0),
                    (0.25 * side, -0.14),
                    (0.25 * side, 0.14),
                ],
                degrees,
            ),
            BODY,
        )
    };
    let (sin, cos) = degrees.to_radians().sin_cos();
    let end = |s: f32| (0.5 + s * cos, 0.5 + s * sin);
    vec![
        head(1.0),
        head(-1.0),
        line(end(-0.3), end(0.3)),
        dot((0.5, 0.5), tint),
    ]
}

/// Twelve short ticks around `centre`.
fn spinner(centre: (f32, f32), radius: f32, frame: u32, tint: Rgb) -> Group {
    (0..SPIN_FRAMES)
        .map(|i| {
            let turn = i as f32 / SPIN_FRAMES as f32;
            let tick = Shape::Stroke {
                a: polar(centre, radius * 0.66, turn),
                b: polar(centre, radius, turn),
                r: LINE,
            };
            (tick, spin_colour(i, SPIN_FRAMES, frame, tint))
        })
        .collect()
}

pub(super) fn pose(role: Role, tint: Rgb, frame: u32) -> Pose {
    let middle = (0.5, 0.5);
    let (groups, hotspot) = match role {
        Role::Arrow => (vec![arrow(1.0, tint)], TIP),
        Role::Help => {
            let mark = vec![
                line((0.66, 0.58), (0.72, 0.51)),
                line((0.72, 0.51), (0.83, 0.51)),
                line((0.83, 0.51), (0.90, 0.58)),
                line((0.90, 0.58), (0.89, 0.66)),
                line((0.89, 0.66), (0.78, 0.74)),
                line((0.78, 0.74), (0.78, 0.79)),
                dot((0.78, 0.91), BODY),
            ];
            (vec![arrow(0.6, tint), mark], TIP)
        }
        Role::AppStarting => (
            vec![arrow(0.5, tint), spinner((0.72, 0.72), 0.22, frame, tint)],
            TIP,
        ),
        Role::Wait => {
            let mut group = spinner(middle, 0.43, frame, tint);
            group.push(dot(middle, tint));
            group.push(ring(middle, 0.15, BODY));
            (vec![group], middle)
        }
        Role::Cross => (
            vec![vec![
                line((0.5, 0.07), (0.5, 0.34)),
                line((0.5, 0.66), (0.5, 0.93)),
                line((0.07, 0.5), (0.34, 0.5)),
                line((0.66, 0.5), (0.93, 0.5)),
                ring(middle, 0.25, BODY),
                dot(middle, tint),
            ]],
            middle,
        ),
        Role::IBeam => (
            vec![vec![
                line((0.5, 0.12), (0.5, 0.88)),
                line((0.33, 0.08), (0.5, 0.14)),
                line((0.67, 0.08), (0.5, 0.14)),
                line((0.33, 0.92), (0.5, 0.86)),
                line((0.67, 0.92), (0.5, 0.86)),
                dot(middle, tint),
            ]],
            middle,
        ),
        Role::No => (
            vec![vec![
                ring(middle, 0.37, BODY),
                line((0.24, 0.24), (0.76, 0.76)),
                dot(middle, tint),
            ]],
            middle,
        ),
        Role::SizeNs => (vec![resize(90.0, tint)], middle),
        Role::SizeWe => (vec![resize(0.0, tint)], middle),
        Role::SizeNwse => (vec![resize(45.0, tint)], middle),
        Role::SizeNesw => (vec![resize(135.0, tint)], middle),
        Role::SizeAll => {
            let head = |d: f32| (turned(&[(0.46, 0.0), (0.29, -0.12), (0.29, 0.12)], d), BODY);
            (
                vec![vec![
                    head(0.0),
                    head(90.0),
                    head(180.0),
                    head(270.0),
                    line((0.5, 0.18), (0.5, 0.82)),
                    line((0.18, 0.5), (0.82, 0.5)),
                    ring(middle, 0.14, BODY),
                    dot(middle, tint),
                ]],
                middle,
            )
        }
        Role::UpArrow => (
            vec![vec![
                (
                    Shape::Poly(vec![(0.5, 0.1), (0.71, 0.42), (0.29, 0.42)]),
                    BODY,
                ),
                line((0.5, 0.4), (0.5, 0.72)),
                ring((0.5, 0.82), 0.09, BODY),
                dot((0.5, 0.11), tint),
            ]],
            (0.5, 0.11),
        ),
        Role::Hand => {
            // A hand drawn as an outline figure: the raised finger ends in the hotspot dot.
            let path = [
                (0.34, 0.14),
                (0.34, 0.62),
                (0.19, 0.53),
                (0.14, 0.62),
                (0.38, 0.90),
                (0.72, 0.90),
                (0.83, 0.72),
                (0.83, 0.48),
                (0.71, 0.45),
                (0.71, 0.55),
                (0.71, 0.45),
                (0.59, 0.42),
                (0.59, 0.55),
                (0.59, 0.42),
                (0.47, 0.40),
                (0.47, 0.55),
                (0.47, 0.14),
                (0.405, 0.09),
                (0.34, 0.14),
            ];
            let mut group: Group = path.windows(2).map(|p| line(p[0], p[1])).collect();
            group.push(dot((0.405, 0.11), tint));
            (vec![group], (0.405, 0.11))
        }
    };
    Pose {
        drawing: Drawing {
            groups,
            outline: OUTLINE,
        },
        hotspot,
    }
}
