import * as R from '../common/reference';
import { AUDIO_BANDS } from '../types';

/**
 * Tuning constants of the `blackhole` theme. Lengths are in row units of the 168 x 74 reference grid
 * (another density scales them), times in seconds, angles in radians.
 */

export const GRID = R.REFERENCE_GRID;
export const CELL_ASPECT = R.REFERENCE_CELL_ASPECT;
export const FONT_WEIGHT = R.REFERENCE_FONT_WEIGHT;
export const DEFAULT_SPLIT_CELLS = R.DEFAULT_SPLIT_CELLS;
/** Pure black: the horizon is the deliberate black of the frame. */
export const BACKGROUND_RGB = [0, 0, 0] as const;
export const STEP = 1 / 120;
export const BANDS = AUDIO_BANDS;

// --- tone mapping ---------------------------------------------------------------------------------
export const RAMP_CHARS: readonly string[] = [...'.,-:=+*#$@'];
export const LUT_N = 1024;
export const EMPTY_L = 0.045;
export const DITHER_STEPS = 0.25;
/** Heat (0..1) against colour: maroon, crimson, pink, pink-white. */
export const HEAT_STOPS: readonly (readonly [number, number, number, number])[] = [
  [0, 70, 7, 24],
  [0.18, 128, 12, 40],
  [0.36, 196, 22, 56],
  [0.54, 244, 42, 78],
  [0.68, 255, 112, 138],
  [0.82, 255, 204, 212],
  [1, 255, 250, 250],
];
/** Maroon-grey of the infalling dust at full strength. */
export const DUST_RGB = [168, 112, 126] as const;

// --- geometry ---------------------------------------------------------------------------------------
export const HORIZON_R = 9;
/** The thin bright ring hugging the horizon: from `HORIZON_R` outwards by this much. */
export const RING_W = 1.7;
export const DISC_IN = 23;
export const DISC_OUT = 57;
/** cos of the disc inclination: the flat disc is this much squashed on screen. */
export const DISC_SQUASH = 0.185;
export const DISC_ROLL = -0.2;
/** Height of the bent far side above the horizon centre, and how far it flares at the sides. */
export const ARC_TOP = 20;
export const ARC_SIDE = 29;
export const UNDER_OUT = 14;

// --- motion -----------------------------------------------------------------------------------------
/** Spring rate of the hole on its slow drift about the middle of the frame. */
export const FOLLOW_OMEGA = 3.6;
/** How far the disc leans toward the cursor at the frame's edge: roll (radians) and squash. */
export const LEAN_ROLL = 0.22;
export const LEAN_SQUASH = 0.06;
/** A pointer further out than this (surface units) counts as absent. */
export const POINTER_GONE = 1.5;
export const DRIFT = 1.4;
/** Angular speed of the inner edge of the disc (rad/s); falls off as r^-1.5. */
export const SPIN = 0.75;
/** Period of one advection cycle of the turbulence (two cross-faded copies). */
export const FLOW_PERIOD = 7;

// --- dust -------------------------------------------------------------------------------------------
export const DUST = 1300;
export const DUST_STEP = 1 / 60;
export const DUST_FAR = 76;
export const STAR_SHARE = 0.05;

// --- infalling clumps -------------------------------------------------------------------------------
export const MAX_CLUMPS = 48;
/** Speed of a clump (rows/s) is this over the square root of its distance: faster the nearer. */
export const CLUMP_SPEED = 210;
/**
 * Tangent of the angle between a clump's path and the circle round the hole: far out it comes in
 * steeply, near the hole it is bent round and winds in.
 */
export const CLUMP_PITCH_NEAR = 0.16;
export const CLUMP_PITCH_FAR = 1;
export const CLUMP_TAIL = 16;
export const IDLE_CLUMP_RATE = 0.22;
export const TYPING_CLUMP_RATE = 7;
export const MAX_SPLASH = 12;
export const SPLASH_LIFE = 0.9;
export const BOOST_BINS = 64;

// --- click ------------------------------------------------------------------------------------------
export const CLICK_LIFE = 1.4;
/** Earlier clicks whose shock ring and jets are still playing when the next one comes. */
export const MAX_ECHOES = 3;
export const SHOCK_SPEED = 108;
export const SHOCK_LIFE = 0.75;
export const SHOCK_WIDTH = 4.2;
export const JET_LIFE = 0.75;
export const JET_LENGTH = 23;
export const SWELL = 0.15;
export const GLITCH_LIFE = 0.4;
export const GLITCH_TEAR = 0.85;
export const GLITCH_SPLIT = 0.9;
export const GLITCH_SCAN = 0.6;
export const GLITCH_CELLS = 1.75;

// --- sound ------------------------------------------------------------------------------------------
export const BAND_ATTACK_TC = 0.025;
export const BAND_RELEASE_TC = 0.18;
export const ONSET_STEP = 0.18;
export const PULSE_TC = 0.18;
