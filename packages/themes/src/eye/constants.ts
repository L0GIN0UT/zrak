/**
 * Tuning constants of the crimson eye. Lengths are in DESIGN ROWS (rows of the 168x74 reference
 * grid; a surface with another density scales them) unless the name says cells; times in seconds.
 * Measured behaviour is in the reference notes; the numbers here are what we build from it.
 */

export const GRID = { cols: 168, rows: 74 } as const;
/** Cell width / height of the reference (2.08 x 2.97 px). */
export const CELL_ASPECT = 0.7;
/** Fixed simulation step: 120 Hz, a whole number of steps per 30 fps frame. */
export const STEP = 1 / 120;
/** Font weight the theme is drawn for (denser ink than the 500 of the converter). */
export const FONT_WEIGHT = 700;
/** Colour of everything that is not glyph ink: a very dark maroon. */
export const BACKGROUND_RGB = [14, 5, 7] as const;
/** The engine's default `splitCells` (a test pins it to the engine constant). */
export const DEFAULT_SPLIT_CELLS = 0.75;

// --- anatomy --------------------------------------------------------------------------------
/** Eye centre row as a fraction of the grid height. */
export const CENTRE_ROW = 0.5;
/** Radius of the eyeball sphere; gaze travel is `SPHERE_R * sin(angle)`. */
export const SPHERE_R = 37.7;
/** Iris radius (about 46 cells at 0.7), limbal ring width (about 2.7 cells), pupil radius at 1.0. */
export const IRIS_R = 32;
export const RING_W = 2.0;
export const PUPIL_R = 15.5;
/** Eye opening: half widths of the almond (rows) and the lid travel at its centre. */
export const HALF_WIDTH_LEFT = 50;
export const HALF_WIDTH_RIGHT = 52;
export const LID_UP = 19;
export const LID_DOWN = 21;
/** Row of the corner line at the lens centre, and its slope (right corner lower). */
export const LENS_CENTRE_ROW = 34;
export const LENS_TILT = 0.09;
/** Shape exponent of the lids: `(1 - s^2)^p`, p < 1 gives pointed corners. */
export const LENS_EXP = 0.9;
/** The lens drifts sideways with the pupil by this share of the pupil offset. */
export const LENS_FOLLOW = 0.2;
/** Upper lid follows an upward gaze, lower lid a downward one (share of the pupil row offset). */
export const LID_UP_FOLLOW = 0.45;
export const LID_DOWN_FOLLOW = 0.4;
/** Rows of thinning inside the lid edge. */
export const LID_SOFT = 3.2;
/** Dark lid-shadow band (rows) above the upper and below the lower lid at the lens centre. */
export const SHADOW_UP = 6.5;
export const SHADOW_DOWN = 5;
/** The iris centre follows the gaze by this share of the pupil offset (the pupil sits off-centre). */
export const IRIS_FOLLOW = 0.8;
/** Share of the gaze angle that foreshortens the iris and pupil: `cos(angle * FORESHORTEN)`. */
export const FORESHORTEN = 0.6;
/** Share of iris cells left empty by the noise at full lid clearance (the dither under the lids). */
export const IRIS_HOLE = 0.97;
/** Below this lid-edge factor the iris lattice thins to `:`. */
export const IRIS_THIN_EDGE = 0.55;
/** Brightness of the iris and of the sclera (the iris stays the brightest region). */
export const IRIS_BRIGHT = 1;
export const SCLERA_BRIGHT = 0.82;
/** Pupil: glint radius (rows) and the share of it that shows the denser `:` glyph. */
export const GLINT_R = 1.5;
export const GLINT_CORE = 0.3;

// --- iris fibres ----------------------------------------------------------------------------
export const SPOKES = 40;
/** Angular half width of a spoke as a share of its sector: at rest and at full threat. */
export const SPOKE_HW_REST = 0.44;
export const SPOKE_HW_THREAT = 0.4;
/** Half width multiplier along the annulus: `SPOKE_TAPER_IN - SPOKE_TAPER * t` (wide at the pupil). */
export const SPOKE_TAPER_IN = 1.25;
export const SPOKE_TAPER = 0.65;
/** Reach (0 at the pupil rim, 1 at the ring) at rest and at full threat. */
export const SPOKE_REACH_REST = [0.28, 0.52] as const;
export const SPOKE_REACH_LONG = [0.55, 0.7] as const;
export const SPOKE_REACH_THREAT = [0.9, 1] as const;
/** Share of spokes that are long at rest. */
export const SPOKE_LONG_SHARE = 0.17;
/** Spoke distance ratio `u` (0 on the spoke axis, 1 at its edge): crimson core, pink rim, halo end. */
export const SPOKE_CORE = 0.25;
export const SPOKE_RIM = 0.85;
export const SPOKE_HALO_END = 1.35;
/** The last part of a spoke's reach turns pink, then white. */
export const SPOKE_TIP_START = 0.86;
export const SPOKE_TIP_GAIN = 5;
/** Iris lattice: share of `+` cells in a row is `PLUS_MIN + PLUS_SPAN * u^2`. */
export const PLUS_MIN = 0.06;
export const PLUS_SPAN = 0.4;

// --- sclera ---------------------------------------------------------------------------------
/** The sclera is solid up to this many cells from the lens corner, then dithers out to `KEEP_MIN`. */
export const SCLERA_FADE_CELLS = 13;
export const SCLERA_KEEP_MIN = 0.4;
/** Dash gaps (one cell in `SCLERA_DASH_PERIOD`) start this many rows beyond the limbal ring. */
export const SCLERA_SOLID_RIM = 6;
export const SCLERA_DASH_PERIOD = 7;
/** Share of sclera cells left empty by the noise at full lid clearance. */
export const SCLERA_HOLE = 0.98;
/** Rows of lid thinning on the sclera (shorter than the iris one: the corners stay visible). */
export const SCLERA_LID_SOFT = 1.0;

// --- gaze -----------------------------------------------------------------------------------
/** Gaze angle at the surface edge: about 20 cells sideways at the reference pose, 16 rows up. */
export const YAW_MAX = 0.6;
export const PITCH_UP = 0.47;
/** The eye turns less when looking down (reference pose f76: 6 rows at 0.76 of the half height). */
export const PITCH_DOWN = 0.22;
/** Critically damped follow: `omega` 22 1/s settles to 1 % in 0.30 s, lag of about 0.17 s. */
export const GAZE_OMEGA = 22;

// --- threat ---------------------------------------------------------------------------------
/** Threat is 1 within this many rows of the pupil centre and 0 from `THREAT_REACH` rows away. */
export const THREAT_NEAR = 6;
/** About 0.34 of the surface width (168 cells * 0.7 = 117.6 rows). */
export const THREAT_REACH = 40;
/** Time constants of the eased follow of the pointer closeness. */
export const THREAT_RISE_TC = 0.12;
export const THREAT_FALL_TC = 0.2;
/** Pupil scale: far, with the cursor on the eye, in overdrive; time constant of its follow. */
export const PUPIL_FAR = 1.1;
export const PUPIL_NEAR = 0.72;
export const PUPIL_OVERDRIVE = 0.55;
export const PUPIL_TC = 0.07;
export const PUPIL_BURST_DIP = 0.08;

// --- blink and bursts -----------------------------------------------------------------------
export const BLINK_PERIOD = 2.5;
export const BLINK_JITTER = 0.4;
/** 2 closing / 3 closed / 2 opening frames at 30 fps. */
export const BLINK_CLOSE = 2 / 30;
export const BLINK_CLOSED = 3 / 30;
export const BLINK_OPEN = 2 / 30;
export const BLINK_TOTAL = BLINK_CLOSE + BLINK_CLOSED + BLINK_OPEN;
/** Short burst: 7 frames. */
export const BURST_TOTAL = 7 / 30;
/** Overdrive: 12 frames, the first 4 are the lid slam (aperture as a share of the open eye). */
export const OVERDRIVE_TOTAL = 12 / 30;
export const SLAM_FRAMES: readonly number[] = [0.58, 0.39, 0.47, 0.27];
export const SQUINT_OPEN = 0.6;
/** Squint holds, then the lids ease open. Threat and pupil stay pinned for the first 8 frames. */
export const SQUINT_HOLD = 0.35;
export const SQUINT_RECOVER = 0.25;
export const SQUINT_TOTAL = SQUINT_HOLD + SQUINT_RECOVER;
export const PIN_HOLD = 8 / 30;
/** A click above this threat is an overdrive, below it a short burst. */
export const CLICK_OVERDRIVE_THREAT = 0.5;
/** A scheduled blink at or above this threat becomes an overdrive. */
export const BLINK_OVERDRIVE_THREAT = 0.85;

// --- glitch drawn in cells --------------------------------------------------------------------
/** Engine effect levels while a burst runs (the engine tears whole rows only, so keep it low). */
export const BURST_TEAR = 0.1;
export const BURST_SPLIT = 0.6;
export const BURST_SPLIT_CELLS = 2;
/** Overdrive: the first frames are shredded (slam), the rest only carries light residual tears. */
export const OVERDRIVE_HEAVY_FRAMES = 5;
export const OVERDRIVE_TEAR = 0.18;
export const OVERDRIVE_SPLIT_CELLS = 3.5;
export const OVERDRIVE_SCAN = 0.3;
export const OVERDRIVE_LIGHT_TEAR = 0.05;
export const OVERDRIVE_LIGHT_SPLIT = 0.5;
export const OVERDRIVE_LIGHT_SPLIT_CELLS = 2;

// --- palette (the engine's crimson preset plus the pink transition) ---------------------------
export const CRIMSON_RGB = [179, 18, 45] as const;
export const PINK_RGB = [215, 120, 130] as const;
export const WHITE_RGB = [244, 238, 238] as const;
