import * as R from '../common/reference';
import { GROUND_V } from './assets.generated';

/**
 * Tuning constants of the `rain` theme: a lamp in a foggy park at night, in the rain (a photograph turned
 * into layers, see ASSETS.md), driven mainly by the typing rate. World units:
 * 1 = the height of the grid, x runs 0..`WORLD_W` (the width of the 168 x 74 reference grid at its
 * cell aspect); every grid size maps the world onto its cells by fractions, so other densities draw
 * the same picture. Times in seconds.
 */

export const GRID = R.REFERENCE_GRID;
export const CELL_ASPECT = R.REFERENCE_CELL_ASPECT;
export const FONT_WEIGHT = R.REFERENCE_FONT_WEIGHT;
/** Near-black maroon, the same background as the other themes. */
export const BACKGROUND_RGB = R.REFERENCE_BACKGROUND;
export const DEFAULT_SPLIT_CELLS = R.DEFAULT_SPLIT_CELLS;
/** Fixed simulation step: 120 Hz, a whole number of steps per 30 fps frame. */
export const STEP = 1 / 120;
/** Video frame of the lightning pattern. */
export const FRAME = 1 / 30;
/** Size of the noise lattice (a power of two): the noise wraps every LAT units. */
export const LAT = 128;
export const WORLD_W = (GRID.cols * CELL_ASPECT) / GRID.rows;

// --- tone mapping -------------------------------------------------------------------------------------
/** Glyphs of the general ramp (sky, ground, glows) and of the rain ramp (cells where rain dominates). */
export const RAMP_CHARS: readonly string[] = [...'.,:;+*%#$@'];
export const RAIN_RAMP_CHARS: readonly string[] = [...".':|"];
/** Past this slant (tan of the wind angle) the `|` of the rain ramp becomes `\` or `/`. */
export const SLANT_GLYPH_FROM = 0.15;
export const LUT_N = 1024;
export const EMPTY_L = 0.07;
/** Static dither of the glyph lookup, in ramp steps. */
export const DITHER_STEPS = 0.6;
/** Rain brightness is lifted by this power before it is shaded (faint streaks stay legible). */
export const RAIN_GAMMA = 0.7;
/** Rain dominates a cell when its energy exceeds this multiple of everything else. */
export const RAIN_DOMINANCE = 0.9;

// --- layout (shares of the grid height) ----------------------------------------------------------------
/** Where the wet ground starts (share of the grid height), from the photograph. */
export const HORIZON = GROUND_V;

// --- typing -------------------------------------------------------------------------------------------
/** Time constants of the eased typing rate: reaches ~90 % in 0.4 s up, ~90 % of the drop in 2.5 s. */
export const TYPING_RISE_TC = 0.4 / 2.3;
export const TYPING_FALL_TC = 2.5 / 2.3;
/** Below this the storm counts as a drizzle, above it as a downpour (gusts, mist, splashes). */
export const STORM_FROM = 0.5;
export const STORM_TO = 0.85;

// --- rain streaks -------------------------------------------------------------------------------------
export const NEAR_N = 56;
export const MID_N = 560;
/** Share of each layer visible at rest and at full typing. */
export const NEAR_REST = 0.16;
export const MID_REST = 0.55;
/** Fall speed (world units / s) at rest and at full typing; per streak x 0.85..1.15. */
export const NEAR_SPEED: readonly [number, number] = [1.7, 3.6];
export const MID_SPEED: readonly [number, number] = [0.95, 2.1];
/** Streak length in rows (at rest scale; it stretches with the speed). */
export const NEAR_LEN: readonly [number, number] = [4, 8];
export const MID_LEN: readonly [number, number] = [3, 5];
export const NEAR_PEAK = 1.5;
export const MID_PEAK = 1.0;
/** Landing row of the streaks (world y): the near ones land on the front of the ground plane. */
export const NEAR_LAND: readonly [number, number] = [HORIZON + 0.05, 0.99];
export const MID_LAND: readonly [number, number] = [HORIZON - 0.05, HORIZON + 0.1];
/** Wind angle (rad from vertical): at rest, extra at full typing, gust swing in a downpour. */
export const WIND_REST = 0.1;
export const WIND_TYPE = 0.2;
export const WIND_GUST = 0.2;
/** Far drizzle: its noise scales (across, along the fall), speed (world / s) and gain. */
export const DRIZZLE_SPEED: readonly [number, number] = [0.75, 1.6];
export const DRIZZLE_GAIN: readonly [number, number] = [0.8, 1.1];
/** Drizzle tiles (power-of-two sides) and the streak layers baked into them. */
export const DZ_W = 256;
export const DZ_H = 128;
export interface DrizzleLayer {
  /** Share of the columns that rain, streak length range in cells (at 74 rows). */
  readonly share: number;
  readonly len: readonly [number, number];
  readonly gain: number;
}
export const DZ_A: DrizzleLayer = { share: 0.85, len: [4, 8], gain: 1.0 };
export const DZ_B: DrizzleLayer = { share: 0.9, len: [2, 5], gain: 0.8 };

// --- ground -------------------------------------------------------------------------------------------
export const MAX_RIPPLES = 56;
export const RIPPLE_LIFE: readonly [number, number] = [0.9, 1.6];
export const RIPPLE_R: readonly [number, number] = [0.03, 0.075];
/** Vertical share of a ripple ellipse. */
export const RIPPLE_SQUASH = 0.33;
export const MAX_SPLASH = 72;
export const SPLASH_LIFE = 0.3;
export const SPLASH_GRAVITY = 3.2;

// --- lightning ----------------------------------------------------------------------------------------
export const BOLT_MAIN = 26;
export const BOLT_BRANCHES = 3;
export const BOLT_BRANCH_LEN = 6;
export const BOLT_POINTS = BOLT_MAIN + BOLT_BRANCHES * BOLT_BRANCH_LEN;
export const BOLT_FRAMES: readonly [number, number] = [4, 8];
/** Minimum time between two strikes, and the crimson afterglow length. */
export const MIN_GAP = 0.8;
export const AFTER_S = 0.45;
/** Seconds to the next strike at rest; typing shortens it by 1 + this x typing^2. */
export const REST_GAP: readonly [number, number] = [20, 40];
export const TYPING_STRIKE = 8;
/** Audio onset: the bass must rise this far above its slow average (and exceed `ONSET_MIN`). */
export const ONSET_RISE = 0.28;
export const ONSET_MIN = 0.4;
export const GLITCH_FRAMES = 3;
export const GLITCH_SPLIT = 0.55;
export const GLITCH_TEAR = 0.3;

// --- umbrella -----------------------------------------------------------------------------------------
/** Smoothing of the pointer velocity read-out (seconds); the position itself is never smoothed. */
export const POINTER_VEL_TC = 0.03;
/** Presence time constants: it snaps in, and fades out slowly when the pointer leaves. */
export const PRESENCE_ATTACK_TC = 0.012;
export const PRESENCE_RELEASE_TC = 0.25;
/** Dome half width, height and the soft edge of the dry zone (world units; a row is 0.0135). */
export const DOME_R = 0.058;
export const DOME_H = 0.026;
export const DOME_EDGE = 0.012;
/** The dome sits this far above the pointer. */
export const DOME_LIFT = 0.012;
/** The dry zone below the dome fades out between these depths below the dome centre. */
export const DRY_DEPTH: readonly [number, number] = [0.08, 0.17];
/** Underdamped wake of the run-off streams: natural frequency, damping ratio, offset per velocity. */
export const WAKE_OMEGA = 24;
export const WAKE_ZETA = 0.35;
export const WAKE_GAIN = 0.045;
export const WAKE_MAX = 0.12;
/** Run-off drops (slide on the dome, fall, sparks): pool size, rate per second (drizzle, storm). */
export const MAX_RUNOFF = 128;
export const RUNOFF_RATE: readonly [number, number] = [5, 75];
export const RUNOFF_GRAVITY = 1.7;
export const RUNOFF_LIFE: readonly [number, number] = [0.55, 1];
export const SPARK_LIFE = 0.14;
/** Pointer speed (world units per second) above which a move throws drops sideways, and the rate. */
export const SHAKE_SPEED = 0.7;
export const SHAKE_RATE = 60;

// --- audio --------------------------------------------------------------------------------------------
/** Lowest bands averaged into the rumble. */
export const BASS_BANDS = 6;
export const RUMBLE_ATTACK_TC = 0.04;
export const RUMBLE_RELEASE_TC = 0.45;
export const AVG_TC = 0.5;

// --- the backlit glow ---------------------------------------------------------------------------------
/** The hidden light behind the grove: horizontal stretch of its glow, its radius, shaft bins, drips. */
export const SRC_STRETCH = 1.35;
export const SRC_R = 0.5;
export const SHAFT_N = 128;
export const DRIPS_N = 24;

// --- the scene ------------------------------------------------------------------------------------------
/** What the rain picks up from the light, scaled by the fog glow (see render). */
export const DRIZZLE_LIT = 0;
/** The old bulb: a stutter happens in about this share of the slots, each this long (seconds). */
export const FLICKER_SLOT = 6;
export const FLICKER_SHARE = 0.45;
export const FLICKER_LEN = 0.55;

// --- colour ramps (brightness 0..1 -> RGB) ------------------------------------------------------------
type Stops = readonly (readonly [number, number, number, number])[];
/** Rain, ripples and haze: cold ice blue into bone white. */
export const RAIN_STOPS: Stops = [
  [0, 0, 0, 0],
  [0.12, 12, 22, 50],
  [0.3, 36, 66, 124],
  [0.55, 104, 148, 200],
  [0.8, 198, 222, 236],
  [1, 244, 242, 230],
];
/** The fog, far from the lamp: black into cold violet-blue, bone-white only at the very top. */
export const SCENE_STOPS: Stops = [
  [0, 0, 0, 0],
  [0.1, 12, 10, 38],
  [0.3, 54, 52, 130],
  [0.55, 116, 124, 206],
  [0.8, 190, 200, 232],
  [1, 246, 242, 228],
];
/** The fog near the lamp: deep crimson through pink into a bone-white core. */
export const WARM_STOPS: Stops = [
  [0, 0, 0, 0],
  [0.12, 52, 8, 36],
  [0.35, 160, 26, 74],
  [0.6, 230, 62, 96],
  [0.82, 250, 150, 150],
  [1, 255, 238, 224],
];
/** Lightning: dim steel blue, ice, bone white. */
export const FLASH_STOPS: Stops = [
  [0, 0, 0, 0],
  [0.25, 40, 70, 130],
  [0.6, 150, 200, 236],
  [1, 255, 252, 242],
];

/** PC load 1: extra drive of the rain (like that much typing) and extra fog drift (world units per second). */
export const LOAD_PUSH = 0.15;
export const LOAD_FOG = 0.05;
