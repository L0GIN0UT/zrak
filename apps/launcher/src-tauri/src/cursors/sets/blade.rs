//! The `blade` set: sharp angular solid shapes, hard corners, one tinted facet along an edge.

use super::{polar, spin_colour, turned, Pose, Role, BODY, SPIN_FRAMES};
use crate::cursors::raster::{Drawing, Group, Rgb, Shape};

const OUTLINE: f32 = 0.05;

fn poly(points: &[(f32, f32)]) -> Shape {
    Shape::Poly(points.to_vec())
}

/// The shard arrow with its tip at (0.07, 0.06), scaled from the tip.
fn shard(scale: f32, tint: Rgb) -> Group {
    let at = |x: f32, y: f32| (0.07 + x * scale, 0.06 + y * scale);
    vec![
        (
            poly(&[at(0.0, 0.0), at(0.63, 0.55), at(0.31, 0.57), at(0.07, 0.86)]),
            BODY,
        ),
        (poly(&[at(0.0, 0.0), at(0.63, 0.55), at(0.34, 0.49)]), tint),
    ]
}

/// A double-headed blade across the middle, turned by `degrees`; the lower half is tinted.
fn resize(degrees: f32, tint: Rgb) -> Group {
    const WHOLE: [(f32, f32); 10] = [
        (-0.46, 0.0),
        (-0.18, -0.21),
        (-0.18, -0.08),
        (0.18, -0.08),
        (0.18, -0.21),
        (0.46, 0.0),
        (0.18, 0.21),
        (0.18, 0.08),
        (-0.18, 0.08),
        (-0.18, 0.21),
    ];
    const FACET: [(f32, f32); 5] = [
        (0.0, 0.0),
        (0.46, 0.0),
        (0.18, 0.21),
        (0.18, 0.08),
        (0.0, 0.08),
    ];
    vec![
        (turned(&WHOLE, degrees), BODY),
        (turned(&FACET, degrees), tint),
    ]
}

/// Twelve sharp segments around `centre`.
fn spinner(centre: (f32, f32), radius: f32, frame: u32, tint: Rgb) -> Group {
    (0..SPIN_FRAMES)
        .map(|i| {
            let turn = i as f32 / SPIN_FRAMES as f32;
            let segment = poly(&[
                polar(centre, radius, turn - 0.012),
                polar(centre, radius, turn + 0.045),
                polar(centre, radius * 0.56, turn + 0.012),
            ]);
            (segment, spin_colour(i, SPIN_FRAMES, frame, tint))
        })
        .collect()
}

pub(super) fn pose(role: Role, tint: Rgb, frame: u32) -> Pose {
    let tip = (0.07, 0.06);
    let middle = (0.5, 0.5);
    let (groups, hotspot) = match role {
        Role::Arrow => (vec![shard(1.0, tint)], tip),
        Role::Help => {
            let mark = vec![
                (
                    poly(&[
                        (0.56, 0.52),
                        (0.64, 0.43),
                        (0.84, 0.43),
                        (0.93, 0.52),
                        (0.93, 0.63),
                        (0.80, 0.73),
                        (0.80, 0.79),
                        (0.69, 0.79),
                        (0.69, 0.68),
                        (0.82, 0.59),
                        (0.82, 0.56),
                        (0.79, 0.53),
                        (0.69, 0.53),
                        (0.65, 0.58),
                    ]),
                    tint,
                ),
                (
                    poly(&[(0.745, 0.83), (0.82, 0.89), (0.745, 0.95), (0.67, 0.89)]),
                    BODY,
                ),
            ];
            (vec![shard(0.86, tint), mark], tip)
        }
        Role::AppStarting => (
            vec![shard(0.8, tint), spinner((0.71, 0.71), 0.25, frame, tint)],
            tip,
        ),
        Role::Wait => (vec![spinner(middle, 0.45, frame, tint)], middle),
        Role::Cross => {
            let arm = |d: f32| (turned(&[(0.07, -0.05), (0.46, 0.0), (0.07, 0.05)], d), BODY);
            let centre = (
                poly(&[(0.5, 0.43), (0.57, 0.5), (0.5, 0.57), (0.43, 0.5)]),
                tint,
            );
            (
                vec![vec![arm(0.0), arm(90.0), arm(180.0), arm(270.0), centre]],
                middle,
            )
        }
        Role::IBeam => {
            let body = poly(&[
                (0.28, 0.08),
                (0.46, 0.08),
                (0.5, 0.14),
                (0.54, 0.08),
                (0.72, 0.08),
                (0.66, 0.19),
                (0.56, 0.19),
                (0.56, 0.81),
                (0.66, 0.81),
                (0.72, 0.92),
                (0.54, 0.92),
                (0.5, 0.86),
                (0.46, 0.92),
                (0.28, 0.92),
                (0.34, 0.81),
                (0.44, 0.81),
                (0.44, 0.19),
                (0.34, 0.19),
            ]);
            let facet = poly(&[(0.5, 0.19), (0.56, 0.19), (0.56, 0.81), (0.5, 0.81)]);
            (vec![vec![(body, BODY), (facet, tint)]], middle)
        }
        Role::No => {
            let ring = (
                Shape::Ring {
                    c: middle,
                    r: 0.34,
                    half: 0.08,
                },
                BODY,
            );
            let slash = (
                poly(&[(0.23, 0.31), (0.31, 0.23), (0.77, 0.69), (0.69, 0.77)]),
                tint,
            );
            (vec![vec![ring, slash]], middle)
        }
        Role::SizeNs => (vec![resize(90.0, tint)], middle),
        Role::SizeWe => (vec![resize(0.0, tint)], middle),
        Role::SizeNwse => (vec![resize(45.0, tint)], middle),
        Role::SizeNesw => (vec![resize(135.0, tint)], middle),
        Role::SizeAll => {
            let arm = |d: f32| {
                (
                    turned(
                        &[
                            (0.0, -0.06),
                            (0.24, -0.06),
                            (0.24, -0.17),
                            (0.46, 0.0),
                            (0.24, 0.17),
                            (0.24, 0.06),
                            (0.0, 0.06),
                        ],
                        d,
                    ),
                    BODY,
                )
            };
            let centre = (
                poly(&[(0.5, 0.39), (0.61, 0.5), (0.5, 0.61), (0.39, 0.5)]),
                tint,
            );
            (
                vec![vec![arm(0.0), arm(90.0), arm(180.0), arm(270.0), centre]],
                middle,
            )
        }
        Role::UpArrow => {
            let body = poly(&[
                (0.5, 0.06),
                (0.76, 0.48),
                (0.57, 0.42),
                (0.55, 0.88),
                (0.5, 0.95),
                (0.45, 0.88),
                (0.43, 0.42),
                (0.24, 0.48),
            ]);
            let facet = poly(&[(0.5, 0.06), (0.76, 0.48), (0.57, 0.42)]);
            (vec![vec![(body, BODY), (facet, tint)]], (0.5, 0.07))
        }
        Role::Hand => {
            // A faceted pointing hand: raised finger, stepped knuckles, a thumb spur.
            let body = poly(&[
                (0.31, 0.14),
                (0.38, 0.06),
                (0.46, 0.14),
                (0.46, 0.45),
                (0.59, 0.40),
                (0.62, 0.49),
                (0.73, 0.45),
                (0.76, 0.54),
                (0.87, 0.51),
                (0.84, 0.77),
                (0.71, 0.94),
                (0.39, 0.94),
                (0.13, 0.58),
                (0.20, 0.52),
                (0.31, 0.62),
            ]);
            let facet = poly(&[(0.87, 0.51), (0.84, 0.77), (0.71, 0.94), (0.72, 0.62)]);
            let nail = poly(&[(0.38, 0.06), (0.46, 0.14), (0.46, 0.30)]);
            (
                vec![vec![(body, BODY), (facet, tint), (nail, tint)]],
                (0.38, 0.07),
            )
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
