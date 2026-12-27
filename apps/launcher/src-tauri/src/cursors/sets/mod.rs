//! The built-in cursor sets, drawn in code. Each gives the frames and the hotspot of a role at a
//! size, tinted with one colour.

mod blade;
mod glyph;
mod reticle;

use super::file::Art;
use super::raster::{render, Drawing, Rgb, Shape};

/// The body of every cursor.
const BODY: Rgb = [0xf4, 0xf1, 0xf1];
/// The unlit part of a busy indicator.
const UNLIT: Rgb = [0x6e, 0x6b, 0x70];

/// Frames of one turn of a busy indicator, and how long each shows (1/60 s).
const SPIN_FRAMES: u32 = 12;
const SPIN_RATE: u32 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Set {
    Glyph,
    Blade,
    Reticle,
}

impl Set {
    pub const ALL: [Self; 3] = [Self::Glyph, Self::Blade, Self::Reticle];

    pub fn id(self) -> &'static str {
        match self {
            Self::Glyph => "glyph",
            Self::Blade => "blade",
            Self::Reticle => "reticle",
        }
    }

    /// Key of the set's display name in the page's texts.
    pub fn name_key(self) -> &'static str {
        match self {
            Self::Glyph => "cursors.set.glyph",
            Self::Blade => "cursors.set.blade",
            Self::Reticle => "cursors.set.reticle",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.id() == id)
    }
}

/// The system cursors a set replaces.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Role {
    Arrow,
    Help,
    AppStarting,
    Wait,
    Cross,
    IBeam,
    No,
    SizeNs,
    SizeWe,
    SizeNwse,
    SizeNesw,
    SizeAll,
    UpArrow,
    Hand,
}

impl Role {
    pub const ALL: [Self; 14] = [
        Self::Arrow,
        Self::Help,
        Self::AppStarting,
        Self::Wait,
        Self::Cross,
        Self::IBeam,
        Self::No,
        Self::SizeNs,
        Self::SizeWe,
        Self::SizeNwse,
        Self::SizeNesw,
        Self::SizeAll,
        Self::UpArrow,
        Self::Hand,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Arrow => "arrow",
            Self::Help => "help",
            Self::AppStarting => "app-starting",
            Self::Wait => "wait",
            Self::Cross => "cross",
            Self::IBeam => "ibeam",
            Self::No => "no",
            Self::SizeNs => "size-ns",
            Self::SizeWe => "size-we",
            Self::SizeNwse => "size-nwse",
            Self::SizeNesw => "size-nesw",
            Self::SizeAll => "size-all",
            Self::UpArrow => "up-arrow",
            Self::Hand => "hand",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|r| r.id() == id)
    }

    pub fn animated(self) -> bool {
        matches!(self, Self::Wait | Self::AppStarting)
    }
}

/// One frame of a set: what to draw and where the hotspot is, in units of the square.
struct Pose {
    drawing: Drawing,
    hotspot: (f32, f32),
}

pub fn art(set: Set, role: Role, size: u32, tint: Rgb) -> Art {
    let pose = |frame: u32| match set {
        Set::Glyph => glyph::pose(role, size, tint, frame),
        Set::Blade => blade::pose(role, tint, frame),
        Set::Reticle => reticle::pose(role, tint, frame),
    };
    let frames = if role.animated() { SPIN_FRAMES } else { 1 };
    let first = pose(0);
    let pixel = |v: f32| ((v * size as f32) as u32).min(size.saturating_sub(1));
    let hotspot = (pixel(first.hotspot.0), pixel(first.hotspot.1));
    let mut images = vec![render(&first.drawing, size)];
    images.extend((1..frames).map(|f| render(&pose(f).drawing, size)));
    Art {
        frames: images,
        hotspot,
        rates: vec![SPIN_RATE; frames as usize],
    }
}

/// How brightly segment `i` of `count` of a busy indicator shows in `frame`: the lit head is the
/// tint, two segments behind it are the body colour, the rest wait.
fn spin_colour(i: u32, count: u32, frame: u32, tint: Rgb) -> Rgb {
    // How far the head is past the segment, in 1/(SPIN_FRAMES * count) of a turn.
    let turn = SPIN_FRAMES * count;
    let past = (frame * count + turn - i * SPIN_FRAMES) % turn;
    match past / SPIN_FRAMES {
        0 => tint,
        1 | 2 => BODY,
        _ => UNLIT,
    }
}

/// The point at `radius` from `centre`, `turn` of a full circle clockwise from the top.
fn polar(centre: (f32, f32), radius: f32, turn: f32) -> (f32, f32) {
    let (sin, cos) = (turn * std::f32::consts::TAU).sin_cos();
    (centre.0 + radius * sin, centre.1 - radius * cos)
}

/// A polygon given around the middle of the square, turned clockwise by `degrees`.
fn turned(points: &[(f32, f32)], degrees: f32) -> Shape {
    let (sin, cos) = degrees.to_radians().sin_cos();
    Shape::Poly(
        points
            .iter()
            .map(|&(x, y)| (0.5 + x * cos - y * sin, 0.5 + x * sin + y * cos))
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINT: Rgb = [0xc8, 0x1e, 0x3c];

    #[test]
    fn every_set_draws_every_role_with_its_hotspot_inside() {
        for set in Set::ALL {
            for role in Role::ALL {
                for size in [32, 48, 64] {
                    let art = art(set, role, size, TINT);
                    let name = format!("{} {} {size}", set.id(), role.id());
                    let want = if role.animated() { 12 } else { 1 };
                    assert_eq!(art.frames.len(), want, "{name}");
                    assert!(art.hotspot.0 < size && art.hotspot.1 < size, "{name}");
                    for frame in &art.frames {
                        assert_eq!(frame.rgba.len(), (size * size * 4) as usize);
                        let shown = |c: Rgb| {
                            frame
                                .rgba
                                .as_chunks::<4>()
                                .0
                                .iter()
                                .any(|p| p[3] == 255 && p[..3] == c)
                        };
                        assert!(shown(BODY) && shown(TINT), "{name}");
                    }
                }
            }
        }
    }

    #[test]
    fn the_hotspot_is_on_or_next_to_the_picture() {
        for set in Set::ALL {
            for role in Role::ALL {
                // The wait indicator is a ring around its hotspot.
                if role == Role::Wait {
                    continue;
                }
                let art = art(set, role, 64, TINT);
                let (hx, hy) = art.hotspot;
                let near = (hx.saturating_sub(4)..(hx + 5).min(64)).any(|x| {
                    (hy.saturating_sub(4)..(hy + 5).min(64))
                        .any(|y| art.frames[0].pixel(x, y)[3] > 0)
                });
                assert!(near, "{} {}", set.id(), role.id());
            }
        }
    }

    #[test]
    fn nothing_is_cut_off_at_the_edge_of_the_square() {
        for set in Set::ALL {
            for role in Role::ALL {
                let img = &art(set, role, 64, TINT).frames[0];
                let body_on_edge = (0..64).any(|i| {
                    [(i, 0), (i, 63), (0, i), (63, i)]
                        .iter()
                        .any(|&(x, y)| img.pixel(x, y)[..3] == BODY && img.pixel(x, y)[3] > 0)
                });
                assert!(!body_on_edge, "{} {}", set.id(), role.id());
            }
        }
    }

    #[test]
    fn ids_round_trip() {
        assert!(Set::ALL.iter().all(|s| Set::from_id(s.id()) == Some(*s)));
        assert!(Role::ALL.iter().all(|r| Role::from_id(r.id()) == Some(*r)));
        assert_eq!(Set::from_id("neon"), None);
        assert_eq!(Role::from_id("pin"), None);
    }
}
