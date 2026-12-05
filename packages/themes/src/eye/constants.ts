/**
 * Tuning constants of the crimson eye. Lengths are in DESIGN ROWS (rows of the 168x74 reference
 * grid; a surface with another density scales them) unless the name says cells; times in seconds.
 * Measured behaviour is in the reference notes; the numbers here are what we build from it.
 *
 * The picture is a SHADED image: every cell gets a brightness `L` (0..1) and a palette tone, and
 * the glyph follows `L` through the density ramp of the surface (see `render.ts`).
 */

export const GRID = { cols: 168, rows: 74 } as const;
/** Cell width / height of the reference (2.08 x 2.97 px). */
export const CELL_ASPECT = 0.7;
/** Fixed simulation step: 120 Hz, a whole number of steps per 30 fps frame. */
export const STEP = 1 / 120;
/** Font weight the theme is drawn for. */
export const FONT_WEIGHT = 600;
/** Colour of everything that is not glyph ink: a very dark maroon. */
export const BACKGROUND_RGB = [14, 5, 7] as const;
/** The engine's default `splitCells` (a test pins it to the engine constant). */
export const DEFAULT_SPLIT_CELLS = 0.75;

// --- tone mapping (brightness -> glyph) ---------------------------------------------------------
/** Cells darker than this stay empty. */
export const EMPTY_L = 0.045;
/** Static per-cell dither of the glyph lookup, in ramp steps (+-half of it). */
export const DITHER_STEPS = 1;
/** Colour brightness is `COLOR_K + COLOR_K_SPAN * L`: near full, the glyph carries the tone. */
export const COLOR_K = 0.86;
export const COLOR_K_SPAN = 0.14;

// --- anatomy --------------------------------------------------------------------------------
/** Eye centre row as a fraction of the grid height. */
export const CENTRE_ROW = 0.5;
/** Radius of the eyeball sphere; gaze travel is `SPHERE_R * sin(angle)`. */
export const SPHERE_R = 37.7;
/** The eye looks a little below the lens centre when the pointer is on it (reference f227: about 2 rows). */
export const PUPIL_DROP = 2;
/** Iris radius (about 46 cells at 0.7), limbal ring width (about 2.7 cells), pupil radius at 1.0. */
export const IRIS_R = 33.5;
export const RING_W = 2.6;
export const PUPIL_R = 15.5;
/** Limbal ring: dark core half width and the soft edge on each side (rows). */
export const RING_CORE = 1;
export const RING_SOFT = 1;
/** Eye opening: half widths of the almond (rows) and the lid travel at its centre. */
export const HALF_WIDTH_LEFT = 50;
export const HALF_WIDTH_RIGHT = 52;
export const LID_UP = 19;
export const LID_DOWN = 21;
/** Row of the corner line at the lens centre, and its slope (right corner lower). */
export const LENS_CENTRE_ROW = 34;
export const LENS_TILT = 0.12;
/** Shape exponent of the lids: `(1 - s^2)^p`, p < 1 gives pointed corners. */
export const LENS_EXP = 0.9;
/** The lens drifts sideways with the pupil by this share of the pupil offset. */
export const LENS_FOLLOW = 0.2;
/** Upper lid follows an upward gaze, lower lid a downward one (share of the pupil row offset). */
export const LID_UP_FOLLOW = 0.3;
export const LID_DOWN_FOLLOW = 0.3;
/** Rows of lid edge that fade out inside the opening. */
export const LID_SOFT = 1.4;
/** Dark crease (rows) above the upper lid and below the lower lid at the lens centre. */
export const SHADOW_UP = 11;
export const SHADOW_DOWN = 9;
/** Lid shading inside the opening: floor and reach in rows (upper lid: a broad soft shadow). */
export const SHADE_UP_MIN = 0.3;
export const SHADE_UP_ROWS = 12;
export const SHADE_LO_MIN = 0.55;
export const SHADE_LO_ROWS = 4.5;
/** The iris centre follows the gaze by this share of the pupil offset (the pupil sits off-centre). */
export const IRIS_FOLLOW = 0.8;
/** Share of the gaze angle that foreshortens the iris and pupil: `cos(angle * FORESHORTEN)`. */
export const FORESHORTEN = 0.75;
/** Base brightness of the iris and of the sclera, and the fibre modulation depth of the iris. */
export const IRIS_L = 1;
export const SCLERA_L = 0.96;
export const FIBRE_DEPTH = 0.2;
export const FIBRE_N = 120;
/** Static texture of the sclera: per-cell noise and per-row banding depth. */
export const SCLERA_NOISE = 0.14;
export const SCLERA_BAND = 0.14;
/** Pupil rim: width of the soft edge (rows) and the ragged-edge noise (rows). */
export const PUPIL_EDGE = 0.8;
export const PUPIL_RAGGED = 0.9;
/** Pupil glint: radius (rows), peak brightness, and its position on the ball (rows, carried along by `GLINT_FOLLOW`). */
export const GLINT_R = 1.6;
export const GLINT_L = 0.5;
export const GLINT_BASE = [-4.5, -5.5] as const;
export const GLINT_FOLLOW = 0.7;
/** Ball shading: the lit centre follows the gaze by this share, falloff from..to (1 = half width), depth. */
export const BALL_FOLLOW = 0.8;
export const BALL_HALF_HEIGHT = 26;
export const BALL_FROM = 0.6;
export const BALL_TO = 1;
export const BALL_DIM = 0.88;
/** Extra grain of the sclera where it darkens. */
export const SCLERA_NOISE_DARK = 0.9;
/** Pink cast of the sclera toward the corners (palette coordinate), where it starts, and the share on the right. */
export const SCLERA_TINT_FROM = 0.5;
export const SCLERA_TINT_RIGHT = 0.6;
/** Tone of the skin texture (palette coordinate: slightly warm white). */
export const SKIN_Q = 0.05;
/** The lid counts as open above this lid opening. */
export const LID_OPEN_MIN = 0.004;
/** Dark line along a lid margin / seam: smoothstep edges in rows. */
export const LID_LINE_LO = 0.3;
export const LID_LINE_HI = 1.5;
export const SCLERA_TINT = 0.5;

// --- red spokes -----------------------------------------------------------------------------
export const SPOKES = 30;
/**
 * Spokes live on a FIXED annulus (the pupil contracting uncovers them): `x` runs from
 * `SPOKE_R_IN` rows from the pupil centre (0) to the limbal ring (1).
 */
export const SPOKE_R_IN = 5.4;
/** Half width of a wedge as a share of its sector: at rest and at full threat. */
export const SPOKE_HW_REST = 0.15;
export const SPOKE_HW_THREAT = 0.22;
/** Wedges widen outward: `WIDEN_IN + WIDEN * x`. */
export const SPOKE_WIDEN_IN = 0.4;
export const SPOKE_WIDEN = 1.1;
export const SPOKE_WIDTH_RANGE = [0.75, 1.25] as const;
/** Half spread of the angular jitter and of the curvature (sectors). */
export const SPOKE_JITTER = 0.16;
export const SPOKE_CURVE = 0.2;
/** Reach (0 at the inner radius, 1 at the ring) at rest: short, long and ring-reaching spokes. */
export const SPOKE_REACH_REST = [0.62, 0.85] as const;
export const SPOKE_REACH_LONG = [0.85, 0.97] as const;
export const SPOKE_REACH_RING = [0.98, 1] as const;
export const SPOKE_LONG_COUNT = 6;
export const SPOKE_RING_COUNT = 2;
/** Reach at full threat (ragged: the tips differ). */
export const SPOKE_REACH_THREAT = [0.93, 1] as const;
/** A few spokes start off the inner radius (share of the annulus). */
export const SPOKE_START_SHARE = 0.3;
export const SPOKE_START = [0.02, 0.1] as const;
/** The tip of a spoke fades over this much of the annulus. */
export const SPOKE_TIP_FADE = 0.12;
/** Spoke strength (palette coordinate of the core): pale at rest, saturated at full threat. */
export const SPOKE_Q_REST = 0.58;
export const SPOKE_TONE_RANGE = [0.82, 1] as const;
/** Pink wash of the lattice between the spokes at full threat, and the pink of a click (palette coordinate). */
export const WASH_Q = 0.18;
export const FLUSH_Q = 0.5;
/** Strongest spoke tone (palette coordinate), the tone at which a spoke cell counts as solid, and its ink boost. */
export const SPOKE_Q_MAX = 0.8;
export const SPOKE_SOLID_Q = 0.3;
export const SPOKE_L_BOOST = 1.12;
/** Static per-cell mottling of the tone (palette coordinate units). */
export const MOTTLE = 0.12;

// --- gaze -----------------------------------------------------------------------------------
/** Gaze angle at the surface edge: about 20 cells sideways at the reference pose, 16 rows up. */
export const YAW_MAX = 0.6;
export const PITCH_UP = 0.56;
/** The eye turns less when looking down (reference pose f76: 6 rows at 0.76 of the half height). */
export const PITCH_DOWN = 0.32;
/** Critically damped follow: `omega` 22 1/s settles to 1 % in 0.30 s, lag of about 0.17 s. */
export const GAZE_OMEGA = 22;
/** Where a gaze pulled "down" (see `EyeState.gazePull`) ends up: this share of `PITCH_DOWN`. */
export const GAZE_PULL_DOWN = 0.85;

// --- threat ---------------------------------------------------------------------------------
/** Threat is 1 within this many rows of the pupil centre and 0 from `THREAT_REACH` rows away. */
export const THREAT_NEAR = 6;
/** About 0.34 of the surface width (168 cells * 0.7 = 117.6 rows). */
export const THREAT_REACH = 40;
/** Vertical distances count this much more than horizontal ones (the eye is a wide almond). */
export const THREAT_VERTICAL = 3;
/** Rise about 15 frames (0.5 s), fall about 5 frames. */
export const THREAT_RISE_TC = 0.12;
export const THREAT_FALL_TC = 0.06;
/** Idle blinks never start while the threat is above this. */
export const BLINK_MAX_THREAT = 0.25;
/** Pupil scale: far, with the cursor on the eye; time constant of the contraction (about 0.4 s). */
export const PUPIL_FAR = 1.1;
export const PUPIL_NEAR = 0.74;
export const PUPIL_TC = 0.11;
/** Pupil dip of a short burst. */
export const PUPIL_BURST_DIP = 0.08;
/** After a hard click: pupil scale on reopening and the linear re-dilation rate (scale per second). */
export const PUPIL_CLICK = 0.35;
export const PUPIL_REDILATE = 1.8;

// --- blink and click events -------------------------------------------------------------------
/** Idle blink every 4-7 s; 1.6 closing / 2.6 closed / 2.9 opening frames at 30 fps (about 7 frames, f80-86 of the reference). */
export const BLINK_PERIOD = [4, 7] as const;
export const BLINK_CLOSE = 1.6 / 30;
export const BLINK_CLOSED = 2.6 / 30;
export const BLINK_OPEN = 2.9 / 30;
export const BLINK_TOTAL = BLINK_CLOSE + BLINK_CLOSED + BLINK_OPEN;
/** Short burst (click far from the eye): 7 frames. */
export const BURST_TOTAL = 7 / 30;
/**
 * Hard event (click on the eye): 12 frames. Frame 0 the lid is half shut, frames 1-3 closed, frame
 * 4 it reopens at once; the whole frame is scrambled while it is shut.
 */
export const HARD_TOTAL = 12 / 30;
export const HARD_SHUT_FRAMES = 4;
export const HARD_FIRST_LID = 0.5;
/** The upper lid sits this many rows low after reopening and recovers linearly in 6 frames. */
export const LID_DROP = 2.4;
export const LID_DROP_FRAMES = 6;
/** A click above this threat is a hard event, below it a short burst. */
export const CLICK_HARD_THREAT = 0.5;
/** Pink share of the iris during a short burst. */
export const BURST_FLUSH = 0.3;

// --- glitch -----------------------------------------------------------------------------------
/** Engine effect levels. Split widths stay off whole-cell distances (see the engine notes). */
export const BURST_TEAR = 0.05;
export const BURST_SPLIT = [0.45, 1] as const;
export const BURST_SPLIT_CELLS = [1.25, 1.85] as const;
export const HARD_HEAVY_TEAR = 0.14;
export const HARD_HEAVY_SPLIT_CELLS = 2.4;
export const HARD_HEAVY_SCAN = 0.3;
export const HARD_LIGHT_TEAR = 0.04;
export const HARD_LIGHT_SPLIT = [0.6, 1] as const;
export const HARD_LIGHT_SPLIT_CELLS = [1.35, 2.25] as const;
/** Cell-level tears of a short burst: count per frame (all stratified over the full height). */
export const BURST_TEARS = [6, 4] as const;

// --- palette (the engine's crimson preset plus the pink steps) --------------------------------
/** Palette stops from coordinate 0 (white) to 1 (crimson core), evenly spaced. */
export const PALETTE: readonly (readonly [number, number, number])[] = [
  [244, 238, 238],
  [240, 205, 208],
  [226, 150, 158],
  [205, 85, 100],
  [179, 18, 45],
];

// --- idle micro-saccades ------------------------------------------------------------------------
/** Amplitude in radians (about one cell sideways, one row vertically at the reference grid) and spacing. */
export const SACCADE_YAW = 0.018;
export const SACCADE_PITCH = 0.026;
export const SACCADE_GAP = [0.6, 1.4] as const;

/** PC load above which the pupil trembles, the tremor's frequency (Hz) and depth (share of the radius). */
export const TREMOR_FROM = 0.8;
export const TREMOR_HZ = 9;
export const TREMOR_DEPTH = 0.03;
