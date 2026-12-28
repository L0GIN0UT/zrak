//! The `reticle` set: dark glass shapes with a thin bright edge, fine lines and open heads, and a
//! tinted dot at the hotspot, like the marks of a sight.

use super::{polar, spin_colour, Pose, Role, BODY, SPIN_FRAMES};
use crate::cursors::raster::{Drawing, Group, Rgb, Shape, OUTLINE as GLASS};

const OUTLINE: f32 = 0.045;
/// Half the width of a line.
const LINE: f32 = 0.03;
const DOT: f32 = 0.07;

fn line(a: (f32, f32), b: (f32, f32)) -> (Shape, Rgb) {
    (Shape::Stroke { a, b, r: LINE }, BODY)
}

fn dot(c: (f32, f32), tint: Rgb) -> (Shape, Rgb) {
    (Shape::Disc { c, r: DOT }, tint)
}

fn ring(c: (f32, f32), r: f32) -> (Shape, Rgb) {
    (Shape::Ring { c, r, half: LINE }, BODY)
}

/// A dark shape with a bright line along its whole edge.
fn glass(points: &[(f32, f32)]) -> Group {
    let mut group = vec![(Shape::Poly(points.to_vec()), GLASS)];
    let mut prev = points.last().copied().unwrap_or_default();
    for &next in points {
        group.push(line(prev, next));
        prev = next;
    }
    group
}

/// Part of a circle line around `c`, from `from` to `to` of a turn clockwise from the top.
fn arc(c: (f32, f32), r: f32, from: f32, to: f32) -> Group {
    const STEPS: u32 = 10;
    let at = |i: u32| polar(c, r, from + (to - from) * i as f32 / STEPS as f32);
    (0..STEPS).map(|i| line(at(i), at(i + 1))).collect()
}

const TIP: (f32, f32) = (0.12, 0.11);

/// The arrow, scaled from its tip, with the dot on the tip.
fn arrow(scale: f32, tint: Rgb) -> Group {
    let at = |x: f32, y: f32| (TIP.0 + x * scale, TIP.1 + y * scale);
    let mut group = glass(&[
        at(0.0, 0.0),
        at(0.0, 0.63),
        at(0.155, 0.49),
        at(0.275, 0.77),
        at(0.385, 0.72),
        at(0.265, 0.45),
        at(0.47, 0.45),
    ]);
    group.push(dot(TIP, tint));
    group
}

/// An open head: two lines back from `tip`, which lies `reach` from the middle towards `degrees`.
fn head(degrees: f32, reach: f32, size: f32) -> Group {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let at = |along: f32, across: f32| {
        (
            0.5 + along * cos - across * sin,
            0.5 + along * sin + across * cos,
        )
    };
    vec![
        line(at(reach, 0.0), at(reach - size, -size)),
        line(at(reach, 0.0), at(reach - size, size)),
    ]
}

/// A fine line with an open head at both ends and the dot in the middle, turned by `degrees`.
fn resize(degrees: f32, tint: Rgb) -> Group {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let end = |s: f32| (0.5 + s * cos, 0.5 + s * sin);
    let mut group = vec![line(end(-0.4), end(0.4))];
    group.extend(head(degrees, 0.4, 0.15));
    group.extend(head(degrees + 180.0, 0.4, 0.15));
    group.push(dot((0.5, 0.5), tint));
    group
}

/// Short ticks around `centre`.
fn spinner(centre: (f32, f32), radius: f32, count: u32, frame: u32, tint: Rgb) -> Group {
    (0..count)
        .map(|i| {
            let turn = i as f32 / count as f32;
            let tick = Shape::Stroke {
                a: polar(centre, radius * 0.6, turn),
                b: polar(centre, radius, turn),
                r: LINE,
            };
            (tick, spin_colour(i, count, frame, tint))
        })
        .collect()
}

pub(super) fn pose(role: Role, tint: Rgb, frame: u32) -> Pose {
    let middle = (0.5, 0.5);
    let (groups, hotspot) = match role {
        Role::Arrow => (vec![arrow(1.0, tint)], TIP),
        Role::Help => {
            let mut mark = arc((0.76, 0.6), 0.115, -0.22, 0.38);
            mark.push(line((0.795, 0.71), (0.76, 0.76)));
            mark.push(line((0.76, 0.76), (0.76, 0.79)));
            mark.push((
                Shape::Disc {
                    c: (0.76, 0.905),
                    r: 0.04,
                },
                BODY,
            ));
            (vec![arrow(0.72, tint), mark], TIP)
        }
        Role::AppStarting => (
            vec![
                arrow(0.72, tint),
                spinner((0.73, 0.73), 0.21, 8, frame, tint),
            ],
            TIP,
        ),
        Role::Wait => {
            let mut group = spinner(middle, 0.42, SPIN_FRAMES, frame, tint);
            group.push(dot(middle, tint));
            (vec![group], middle)
        }
        Role::Cross => (
            vec![vec![
                line((0.5, 0.07), (0.5, 0.36)),
                line((0.5, 0.64), (0.5, 0.93)),
                line((0.07, 0.5), (0.36, 0.5)),
                line((0.64, 0.5), (0.93, 0.5)),
                ring(middle, 0.26),
                dot(middle, tint),
            ]],
            middle,
        ),
        Role::IBeam => (
            vec![vec![
                line((0.5, 0.1), (0.5, 0.9)),
                line((0.37, 0.1), (0.63, 0.1)),
                line((0.37, 0.9), (0.63, 0.9)),
                dot(middle, tint),
            ]],
            middle,
        ),
        Role::No => (
            vec![vec![
                ring(middle, 0.36),
                line((0.245, 0.245), (0.755, 0.755)),
                dot(middle, tint),
            ]],
            middle,
        ),
        Role::SizeNs => (vec![resize(90.0, tint)], middle),
        Role::SizeWe => (vec![resize(0.0, tint)], middle),
        Role::SizeNwse => (vec![resize(45.0, tint)], middle),
        Role::SizeNesw => (vec![resize(135.0, tint)], middle),
        Role::SizeAll => {
            let mut group = vec![
                line((0.5, 0.09), (0.5, 0.91)),
                line((0.09, 0.5), (0.91, 0.5)),
            ];
            for quarter in 0..4 {
                group.extend(head(quarter as f32 * 90.0, 0.41, 0.12));
            }
            group.push(dot(middle, tint));
            (vec![group], middle)
        }
        Role::UpArrow => {
            let tip = (0.5, 0.11);
            let mut group = glass(&[
                tip,
                (0.74, 0.43),
                (0.57, 0.43),
                (0.57, 0.89),
                (0.43, 0.89),
                (0.43, 0.43),
                (0.26, 0.43),
            ]);
            group.push(dot(tip, tint));
            (vec![group], tip)
        }
        Role::Hand => {
            // The raised finger ends in the hotspot dot; three short lines part the knuckles.
            let tip = (0.4, 0.11);
            let mut group = glass(&[
                (0.335, 0.11),
                (0.335, 0.6),
                (0.21, 0.5),
                (0.13, 0.58),
                (0.37, 0.9),
                (0.72, 0.9),
                (0.84, 0.73),
                (0.84, 0.49),
                (0.71, 0.455),
                (0.59, 0.425),
                (0.465, 0.4),
                (0.465, 0.11),
            ]);
            for (x, y) in [(0.71, 0.455), (0.59, 0.425)] {
                group.push(line((x, y), (x, y + 0.11)));
            }
            group.push(dot(tip, tint));
            (vec![group], tip)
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
