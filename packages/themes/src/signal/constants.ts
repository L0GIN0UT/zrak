import * as R from '../common/reference';
import { AUDIO_BANDS } from '../types';

/**
 * Tuning constants of the `signal` theme: an audio-reactive ASCII instrument panel. A spectrum analyser
 * (32 bars) whose bars emit a heat map that rises from each tip: a hot core right above the tip, a
 * cooling trail behind it, true black elsewhere; embers and cap hops give the idle state its life. Lengths are in rows / columns of the 168 x 74 reference grid (another density
 * scales them), times in seconds.
 */

export const GRID = R.REFERENCE_GRID;
export const CELL_ASPECT = R.REFERENCE_CELL_ASPECT;
export const FONT_WEIGHT = R.REFERENCE_FONT_WEIGHT;
/** Same near-black maroon as the eye themes. */
export const BACKGROUND_RGB = R.REFERENCE_BACKGROUND;
export const DEFAULT_SPLIT_CELLS = R.DEFAULT_SPLIT_CELLS;
/** Fixed simulation step: 120 Hz, a whole number of steps per 30 fps frame. */
export const STEP = 1 / 120;
/** Video frame of a glitch pattern. */
export const FRAME = 1 / 30;

// --- tone mapping ---------------------------------------------------------------------------------
/** Glyphs the brightness lookup picks from, sparse to dense (sorted by the surface coverage). */
export const RAMP_CHARS: readonly string[] = [...'.,-:=+*#$@'];
export const LUT_N = 1024;
/** Cells darker than this stay empty. */
export const EMPTY_L = 0.05;
/** Static dither of the glyph lookup, in ramp steps. */
export const DITHER_STEPS = 1;

/**
 * Colour ramp of the heat: brightness 0..1 against RGB. Dim crimson at the low end (nothing darker than
 * that is drawn), crimson, hot pink, bone-white at the top.
 */
export const HEAT_STOPS: readonly (readonly [number, number, number, number])[] = [
  [0, 70, 14, 52],
  [0.12, 128, 24, 78],
  [0.3, 196, 32, 90],
  [0.5, 238, 52, 100],
  [0.7, 255, 104, 138],
  [0.86, 255, 190, 190],
  [1, 255, 244, 236],
];
/** Bar colour by height (0 = baseline, 1 = the top of the analyser): deep blue, cyan, crimson, bone. */
export const EQ_STOPS: readonly (readonly [number, number, number, number])[] = [
  [0, 22, 62, 160],
  [0.18, 36, 134, 208],
  [0.34, 60, 196, 226],
  [0.5, 140, 52, 150],
  [0.64, 218, 40, 84],
  [0.84, 250, 124, 140],
  [1, 255, 240, 230],
];
/** HUD ink (bone) as RGB. */
export const BONE: readonly [number, number, number] = [236, 228, 224];

// --- layout (shares of the grid height) -------------------------------------------------------------
/** Heat map: first row (it rises from the bar tips up to here, with no panel edge above the bars). */
export const HEAT_TOP = 0.04;
/** Analyser: top row (the tallest bar), baseline row, reflection rows (the scale sits below them). */
export const EQ_TOP = 0.385;
export const EQ_BASE = 0.8;
export const REFL_ROWS = 4;
/** Columns kept free at both sides of the analyser and the heat map. */
export const EQ_MARGIN = 2;

// --- spectrum -----------------------------------------------------------------------------------------
/** Frequency bands of `ThemeInput.audioBands`. */
export const BANDS = AUDIO_BANDS;
/** Display gain of the top bands (real spectra fall off with frequency). */
export const HIGH_BOOST = 0.5;
/** Silence floor of the synthetic spectrum. */
export const FLOOR_LO = 0.01;
export const FLOOR_SPAN = 0.04;
/** Row scanline: depth of the every-other-row dimming. */
export const SCAN_DEPTH = 0.16;
/** Heat below this brightness is not drawn at all (true black around the plumes). */
export const HEAT_SHOW = 0.12;

// --- analyser bars ------------------------------------------------------------------------------------
/** Bar smoothing (s): fast attack, slower fall. Peak caps hold, then fall (share of height per s). */
export const BAR_ATTACK_TC = 0.012;
export const BAR_RELEASE_TC = 0.2;
export const PEAK_HOLD = 0.3;
export const PEAK_FALL = 0.9;
/** Idle: bar level mean and swing, and the speed of the ripple travelling across the bands. */
export const IDLE_MEAN = 0.06;
export const IDLE_SWING = 0.55;
export const IDLE_SPEED = 1.1;
/** Idle caps hover this far above their bar (share of the height, scaled by a slow wobble). */
export const IDLE_HOVER = 0.075;
/** Bar body brightness against the colour of its height: lit left column, shaded right column, bright top row. */
export const BODY_DIM = 0.88;
export const EDGE_LIT = 1.18;
export const EDGE_SHADE = 0.72;
/** Reflection: share of the bar height that mirrors below the baseline and its brightness. */
export const REFL_SHARE = 0.22;
export const REFL_V = 0.7;

// --- heat map ---------------------------------------------------------------------------------------
/** Stored band columns (newest at the head) and how many are written per second. */
export const HIST = 160;
export const HIST_RATE = 30;
/** Seconds of history the panel shows (bottom row = now) and the row spacing exponent (< 1 speeds the rise up). */
export const HEAT_SPAN = 4.6;
export const HEAT_RISE = 0.9;
/** Cooling time constant (s) and the share of the rows at the top over which it fades out. */
export const HEAT_COOL = 1.1;
export const HEAT_TOP_FADE = 0.22;
/** Trail brightness = HEAT_GAIN * (energy - HEAT_CUT), clamped to 1. */
export const HEAT_GAIN = 2.1;
export const HEAT_CUT = 0.08;
/**
 * Hot core directly above a bar tip: brightness `CORE_GAIN * level^CORE_POW` (clamped to `CORE_MAX`, white
 * above ~0.9), a plateau of the first 0.25 lengths, then a fast falloff over 1.25 lengths. The length
 * (rows) grows with the level; the gap column next to a bar takes `CORE_GAP` of its core.
 */
export const CORE_GAIN = 1.7;
export const CORE_POW = 0.85;
export const CORE_MAX = 1.25;
export const CORE_LEN0 = 4;
export const CORE_LEN1 = 9;
export const CORE_GAP = 0.7;
/** Faint brightening at the bar centres, so the eye links a column with its bar. */
export const HEAT_ALIGN = 0.12;

// --- idle life -----------------------------------------------------------------------------------------
/**
 * Embers: per band a seeded slot of `EMBER_PERIOD` seconds (x 0.8..1.6) of the flow clock; a slot holds
 * an ember with chance `EMBER_CHANCE`. It leaves the tip, rises `EMBER_RISE` rows (2..this) in
 * `EMBER_LIFE` seconds and fades. Typing runs the clock faster.
 */
export const EMBER_PERIOD = 5.5;
export const EMBER_CHANCE = 0.3;
export const EMBER_LIFE = 1.2;
export const EMBER_RISE = 7;
export const EMBER_TYPE_GAIN = 8;
/** PC load 1: extra ember chance, extra flow clock rate, and the bar hiss (share of the analyser). Night: extra ember chance. */
export const LOAD_EMBER_CHANCE = 0.3;
export const LOAD_FLOW = 1.2;
export const LOAD_HISS = 0.06;
export const NIGHT_EMBER_CHANCE = 0.12;
/** Cap hops: per band a seeded slot of `HOP_PERIOD` seconds (x 0.8..1.8); in a slot with a hop the cap jumps by `HOP_HEIGHT` (share of the analyser height, a range) and falls back. */
export const HOP_PERIOD = 4.5;
export const HOP_CHANCE = 0.5;
export const HOP_HEIGHT: readonly [number, number] = [0.07, 0.14];

/** Size of the seeded noise lattice (synthesised spectrum). */
export const LAT = 64;

// --- pointer lens -----------------------------------------------------------------------------------
export const POINTER_OMEGA = 5;
export const LENS_R = 18;
export const LENS_ADD = 0.9;
export const LENS_DETAIL = 0.22;
export const LENS_TINT = 0.3;
export const PAR_LENS = 0.9;

// --- typing -----------------------------------------------------------------------------------------
export const TYPING_RISE_TC = 0.1;
export const TYPING_FALL_TC = 0.27;

// --- click shock ------------------------------------------------------------------------------------
/** Shock line speed (rows per second), half width (rows), life (s) and the number kept. */
export const SHOCK_SPEED = 150;
export const SHOCK_WIDTH = 0.45;
export const SHOCK_LIFE = 0.5;
export const MAX_SHOCKS = 3;

// --- sound ----------------------------------------------------------------------------------------
export const SLOW_TC = 0.8;
export const FAST_TC = 0.03;
export const ENV_RISE_TC = 0.15;
export const ENV_FALL_TC = 0.6;
/**
 * A beat is the fast value jumping above the slow average by at least `ONSET_MARGIN` plus
 * `ONSET_SLOPE` of the average, capped at `ONSET_HEADROOM` of the room left above the average (never
 * below `ONSET_FLOOR`), so beats on top of a loud bed still register and a slow swell does not.
 */
export const ONSET_MARGIN = 0.22;
export const ONSET_SLOPE = 0.3;
export const ONSET_HEADROOM = 0.75;
export const ONSET_FLOOR = 0.2;
export const ONSET_MIN = 0.3;
export const REARM_MARGIN = 0.08;
/** At most one beat accent per this many seconds. */
export const ONSET_GAP = 0.35;
/** The HUD and the bright band flash for this long after a beat. */
export const KICK_TC = 0.16;
/** Sustained loudness (slow average range). */
export const LOUD_FROM = 0.3;
export const LOUD_TO = 0.65;

// --- glitch ---------------------------------------------------------------------------------------
/** A beat accent: chance it glitches (a long calm always does), frames, split level. */
export const ACCENT_CHANCE = 0.3;
export const ACCENT_CALM = 1.5;
export const ACCENT_FRAMES: readonly [number, number] = [2, 3];
export const ACCENT_SPLIT = 0.5;
/** Ambient glitch: gap in seconds, frames, chroma separation in cell widths. */
export const AMBIENT_GAP: readonly [number, number] = [7, 15];
export const AMBIENT_FRAMES: readonly [number, number] = [2, 3];
export const CHROMA_CELLS = 2.5;
/** Click glitch: frames and the peak engine levels. */
export const CLICK_FRAMES = 10;
export const CLICK_TEAR = 0.4;
export const CLICK_SPLIT = 0.9;
export const CLICK_SCAN = 0.35;
export const CLICK_CELLS = 1.5;
/** Row slip: bands per frame, band height (rows) and shift (columns), design units. */
export const SLIP_BANDS: readonly [number, number] = [3, 5];
export const SLIP_HEIGHT: readonly [number, number] = [1, 3];
export const SLIP_SHIFT: readonly [number, number] = [3, 14];
export const CLICK_BANDS: readonly [number, number] = [10, 16];
export const CLICK_HEIGHT: readonly [number, number] = [1, 4];
export const CLICK_SHIFT: readonly [number, number] = [4, 22];
/** Quiet time after any glitch before an ambient one may start. */
export const AMBIENT_QUIET = 1;
