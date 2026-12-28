//! The `blade` set: sharp angular solid shapes with hard corners; the cutting edge of each is a
//! tinted sliver.

use super::{polar, spin_colour, turned, Pose, Role, BODY};
use crate::cursors::raster::{Drawing, Group, Rgb, Shape};

const OUTLINE: f32 = 0.05;

fn poly(points: &[(f32, f32)]) -> Shape {
    Shape::Poly(points.to_vec())
}

/// The shard arrow with its tip at (0.07, 0.06), scaled from the tip: a long point, a wing and a
/// tail, the edge of the wing tinted.
fn shard(scale: f32, tint: Rgb) -> Group {
    let at = |x: f32, y: f32| (0.07 + x * scale, 0.06 + y * scale);
    vec![
        (
            poly(&[at(0.0, 0.0), at(0.58, 0.56), at(0.26, 0.54), at(0.05, 0.86)]),
            BODY,
        ),
        (poly(&[at(0.0, 0.0), at(0.58, 0.56), at(0.4, 0.55)]), tint),
    ]
}

/// A double-headed blade across the middle, turned by `degrees`; one edge of each head is
/// tinted.
fn resize(degrees: f32, tint: Rgb) -> Group {
    const WHOLE: [(f32, f32); 10] = [
        (-0.46, 0.0),
        (-0.17, -0.2),
        (-0.2, -0.06),
        (0.2, -0.06),
        (0.17, -0.2),
        (0.46, 0.0),
        (0.17, 0.2),
        (0.2, 0.06),
        (-0.2, 0.06),
        (-0.17, 0.2),
    ];
    const FACETS: [[(f32, f32); 3]; 2] = [
        [(0.46, 0.0), (0.17, 0.2), (0.2, 0.06)],
        [(-0.46, 0.0), (-0.17, -0.2), (-0.2, -0.06)],
    ];
    vec![
        (turned(&WHOLE, degrees), BODY),
        (turned(&FACETS[0], degrees), tint),
        (turned(&FACETS[1], degrees), tint),
    ]
}

/// Eight blades around `centre`, each leaning the way the light runs.
fn spinner(centre: (f32, f32), radius: f32, frame: u32, tint: Rgb) -> Group {
    const BLADES: u32 = 8;
    (0..BLADES)
        .map(|i| {
            let turn = i as f32 / BLADES as f32;
            let blade = poly(&[
                polar(centre, radius * 0.4, turn - 0.035),
                polar(centre, radius, turn + 0.03),
                polar(centre, radius * 0.5, turn + 0.055),
            ]);
            (blade, spin_colour(i, BLADES, frame, tint))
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
            let facet = poly(&[(0.5, 0.06), (0.76, 0.48), (0.63, 0.44)]);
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
