import * as R from '../common/reference';

/**
 * Tuning constants of the `swarm` theme: a murmuration of particles that follows the pointer. The
 * simulation runs in WORLD UNITS: one unit is one row of the 168 x 74 reference grid (a cell is
 * `CELL_ASPECT` units wide), so circles stay circles. Times are seconds.
 */

export const GRID = R.REFERENCE_GRID;
export const CELL_ASPECT = R.REFERENCE_CELL_ASPECT;
export const FONT_WEIGHT = R.REFERENCE_FONT_WEIGHT;
export const BACKGROUND_RGB = R.REFERENCE_BACKGROUND;
export const DEFAULT_SPLIT_CELLS = R.DEFAULT_SPLIT_CELLS;
/** Fixed simulation step: 120 Hz. */
export const STEP = 1 / 120;
/** Video frame of a glitch pattern and of the sparkle. */
export const FRAME = 1 / 30;

// --- world ------------------------------------------------------------------------------------------
export const WORLD_W = GRID.cols * CELL_ASPECT;
export const WORLD_H = GRID.rows;

// --- particles ----------------------------------------------------------------------------------------
export const PARTICLES = 4000;
/** Orbit radius of a particle = R * (RI_MIN + (1 - RI_MIN) * h^RI_POW), h seeded 0..1. */
export const RI_MIN = 0.28;
export const RI_POW = 0.7;
/** Resting vortex radius (units). */
export const R_REST = 19;
/** Share of the particles that lag behind a moving target: kappa = KAPPA_MIN .. 1. */
export const KAPPA_MIN = 0.35;
/** Each particle's orbit radius breathes: amplitude (share) and angular speed range (rad/s). */
export const WOBBLE = 0.12;
export const WOBBLE_OMEGA: readonly [number, number] = [0.5, 1.7];
export const SPEED_MAX = 420;
/** Particles may leave the world by this margin (units); beyond it they are reflected. */
export const WORLD_MARGIN = 26;

// --- pointer target -------------------------------------------------------------------------------------
/** The pointer counts as present inside this many surface units (the host feeds the global cursor). */
export const POINTER_RANGE = 1.3;
/** Critically damped easing of the target: natural frequency (rad/s). */
export const TARGET_OMEGA = 7.5;
/** Target margin kept free of the world edge (units). */
export const TARGET_MARGIN = 5;
/** Presence blending (s) between the pointer and the wander path. */
export const PRESENCE_TC = 0.5;
/** Speed (units/s) range mapped to `fast` 0..1, and its smoothing (s). */
export const FAST_FROM = 30;
export const FAST_TO = 150;
export const SPEED_TC = 0.12;

// --- spring, swirl, arms ------------------------------------------------------------------------------
/** Radial spring (rad/s) of a particle towards its orbit, damping ratio. */
export const OMEGA = 8;
export const ZETA = 0.85;
/** Orbit radius of a moving flock shrinks to this share at full `fast`. */
export const FAST_SHRINK = 0.75;
/** Fast pointer: stretch along the motion axis, pinch across it, axis smoothing (s). */
export const FAST_STRETCH = 1.1;
export const FAST_PINCH = 0.75;
export const AXIS_TC = 0.15;
/** The dark eye: radius (share of R) kept clear at the pattern centre and the push (units/s^2). */
export const EYE_R = 0.2;
export const EYE_PUSH = 160;
/** A pressed button: ring radius (units), thickness share, how fast it forms (s). */
export const RING_R = 25;
export const RING_THICK = 0.34;
export const DOWN_RISE_TC = 0.1;
export const DOWN_FALL_TC = 0.45;

// --- coarse flow grid (alignment, separation, turbulence) ----------------------------------------------
export const COARSE = 3;
export const GX = Math.ceil(WORLD_W / COARSE);
export const GY = Math.ceil(WORLD_H / COARSE);
/** Alignment with the neighbours' mean velocity (1/s). */
export const ALIGN = 1.7;
/** Count smoothing floor of the mean velocity. */
export const ALIGN_EPS = 1.2;
/** Cohesion: acceleration per particle-per-coarse-cell of density gradient (gathers knots). */
export const COHESION = 0.5;
/** Curl-noise turbulence: acceleration scale, spatial scale (coarse cells per lattice unit) and drift. */
export const TURB = 55;
export const TURB_CELLS = 2.6;
export const TURB_DRIFT: readonly [number, number] = [0.11, -0.08];
/** The coarse field is rebuilt every this many steps. */
export const COARSE_EVERY = 4;
/** The density field is splatted every this many steps. */
export const FIELD_EVERY = 2;
export const LAT = 64;

// --- idle life ----------------------------------------------------------------------------------------
/** Wander path: amplitudes as shares of the world half size, angular speeds (rad/s). */
export const WANDER_AX = 0.85;
export const WANDER_AY = 0.78;
export const WANDER_W1: readonly [number, number] = [0.19, 0.23];
export const WANDER_W2: readonly [number, number] = [0.47, 0.41];
export const WANDER_MIX = 0.35;
/** Two-lobe split: gap between events (s), length (s), lobe offset (units), radius share per lobe. */
export const SPLIT_GAP: readonly [number, number] = [7, 13];
export const SPLIT_LEN: readonly [number, number] = [4, 6];
export const SPLIT_DIST = 20;
export const SPLIT_SHRINK = 0.62;
export const SPLIT_TC = 0.9;

// --- click --------------------------------------------------------------------------------------------
/** Radial impulse (units/s) at the click, its reach (units) and the spring lost while scattered. */
export const IMPULSE = 150;
export const IMPULSE_REACH = 30;
export const SCATTER_TC = 0.62;
export const SCATTER_FLOOR = 0.1;
export const SHOCK_SPEED = 150;
export const SHOCK_WIDTH = 1.7;
export const SHOCK_LIFE = 0.75;
export const MAX_SHOCKS = 4;

// --- sound --------------------------------------------------------------------------------------------
export const BASS_BANDS = 6;
export const HIGH_FROM = 18;
export const ATTACK_TC = 0.035;
export const RELEASE_TC = 0.22;
export const SLOW_TC = 0.8;
export const FAST_TC = 0.03;
export const ONSET_MARGIN = 0.16;
export const ONSET_MIN = 0.25;
export const ONSET_GAP = 0.28;
export const REARM_MARGIN = 0.06;
/** Breathing: orbit radius and brightness gain per unit of bass. */
export const BREATH_R = 0.32;
export const BREATH_GAIN = 0.4;
/** Ripple from an onset: speed, width, life, kick (units/s) and the pulse count kept. */
export const RIPPLE_SPEED = 62;
export const RIPPLE_WIDTH = 3.2;
export const RIPPLE_LIFE = 1.1;
export const RIPPLE_KICK = 650;
export const SPARKLE_GAIN = 0.55;

// --- typing -------------------------------------------------------------------------------------------
export const TYPING_RISE_TC = 0.12;
export const TYPING_FALL_TC = 0.9;
export const TYPING_TURB = 6;
export const TYPING_SPIN = 1.5;
export const TYPING_OMEGA = 0.25;

// --- the field --------------------------------------------------------------------------------------
/** Particles per cell that count as 1.0 of density. */
export const DENS_REF = 1.95;
/** The trail keeps the density and fades with this time constant; its weight against the body. */
export const TRAIL_TC = 0.3;
export const TRAIL_GAIN = 0.32;
/** Tone curve `x / (x + k)`: keeps a gradient inside dense cores. */
export const TONE_K = 0.5;
/** Everything dimmer than this (density) stays an empty cell. */
export const X_CUT = 0.06;
export const LUT_N = 1024;
export const TONE_N = 1024;
export const TONE_RANGE = 10;
export const DITHER_STEPS = 1;
/** Glyph ramp, sparse to dense. */
export const RAMP_CHARS: readonly string[] = [...'.,-:=+*#$@'];
/** Speed (units/s) at which the local speed tint is full. */
export const SPEED_TINT = 170;
/** Fast particles glow: density gain at full local speed. */
export const SPEED_GLOW = 0.5;

// --- colour -----------------------------------------------------------------------------------------
/** Body: violet fringe, crimson, hot pink, bone-white core. */
export const BODY_STOPS: readonly (readonly [number, number, number, number])[] = [
  [0, 62, 34, 150],
  [0.16, 108, 36, 156],
  [0.32, 176, 34, 134],
  [0.5, 232, 44, 104],
  [0.7, 255, 96, 138],
  [0.88, 255, 190, 196],
  [1, 255, 244, 236],
];
/** Trails: deep blue to violet. */
export const TRAIL_STOPS: readonly (readonly [number, number, number, number])[] = [
  [0, 26, 40, 150],
  [0.4, 40, 72, 206],
  [0.7, 88, 84, 220],
  [1, 150, 100, 226],
];
export const ICE: readonly [number, number, number] = [206, 236, 255];

// --- click glitch (engine effects) ------------------------------------------------------------------
export const CLICK_FRAMES = 10;
export const CLICK_TEAR = 0.3;
export const CLICK_SPLIT = 0.9;
export const CLICK_SCAN = 0.3;
export const CLICK_CELLS = 1.5;

// --- pattern: arms, tilt, satellites, scouts -----------------------------------------------------------
/** Pattern rotation (rad/s) and the spread of the rate between particles (share). */
export const PAT_OMEGA = 0.7;
export const PAT_SPREAD = 0.08;
/** Spiral arms of unequal weight, the share of particles that sit between them, arm width (rad) and twist (rad). */
export const ARM_SHARES: readonly number[] = [0.5, 0.32, 0.18];
export const ARM_VEIL = 0.04;
export const ARM_WIDTH = 0.15;
export const ARM_TWIST = 2.8;
/** Thickness of the disc as a share of the radius. */
export const ZH = 0.3;
/** The disc plane is tilted by TILT_MID +- TILT_SWING rad (0 = face-on) about a slowly turning axis. */
export const TILT_MID = 0.6;
export const TILT_SWING = 0.35;
export const TILT_RATE = 0.13;
export const TILT_AXIS_RATE = 0.06;
/** Nearer particles weigh DEPTH_MIN .. DEPTH_MIN + DEPTH_GAIN. */
export const DEPTH_MIN = 0.5;
export const DEPTH_GAIN = 0.95;
/** Satellite groups: count, share of the particles each, their pattern size (share of R) and distance range (share of R). */
export const SAT_N = 3;
export const SAT_SHARE = 0.04;
export const SAT_SCALE = 0.22;
export const SAT_DIST: readonly [number, number] = [0.3, 1.5];
/** Scouts: share of the main body that hovers far out, its radius multiplier and spring factor. */
export const SCOUT_SHARE = 0.07;
export const SCOUT_R: readonly [number, number] = [1.35, 2.1];
export const SCOUT_SPRING = 0.25;

/**
 * PC load 1 (all zero at load 0): extra curl-noise turbulence (a share of `TURB`), orbit spin and
 * wobble, and the share of the spring that loose scouts lose. Night adds a faint glitter: at full night it lights the faint cells whose noise byte is below `NIGHT_GLITTER - 1`.
 */
export const LOAD_TURB = 0.5;
export const LOAD_SPIN = 0.3;
export const LOAD_WOBBLE = 0.5;
export const LOAD_SCOUT = 0.4;
export const NIGHT_GLITTER = 3.4;
