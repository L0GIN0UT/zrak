/**
 * Tuning of the wall of eyes. Lengths are in DESIGN ROWS (rows of the 168x74 grid), times in
 * seconds, iris positions in shares of the travel an eye has (-1..1).
 */
export const GRID = { cols: 168, rows: 74 } as const;
export const CELL_ASPECT = 0.7;
export const STEP = 1 / 120;
export const FONT_WEIGHT = 600;
export const BACKGROUND_RGB = [7, 1, 3] as const;
export const DEFAULT_SPLIT_CELLS = 0.75;

export const HALF_W = (GRID.cols * CELL_ASPECT) / 2;
export const HALF_H = GRID.rows / 2;

export const EYEWALL_CHARSET = ' .,-:=+*#$@';
export const RAMP_CHARS: readonly string[] = [...EYEWALL_CHARSET.slice(1)];
/** Skin is drawn without the flat strokes: rows of `-` or `=` read as stripes. */
export const SKIN_RAMP_CHARS: readonly string[] = [...'.,:+*#$@'];

// --- layout ---------------------------------------------------------------------------------
/** The photo eye's opening at scale 1, design rows: half width and the two half heights. */
export const EYE_HALF = 50;
export const EYE_UP = 24;
export const EYE_LO = 22;
/** Scale of the photo (wall rows per design row) and count of the large, medium and small sites. */
export const SIZES: readonly { readonly scale: number; readonly count: number }[] = [
  { scale: 0.315, count: 3 },
  { scale: 0.248, count: 7 },
  { scale: 0.183, count: 10 },
];
export const SITES = 20;
/** Sites that start as bare flesh and open later. */
export const DORMANT = 2;
/** Width of the lids and the hollow around an eye, design rows from the lid margin. */
export const LID_WIDTH = 17;
/** Iris centre travel (design rows) at full gaze. */
export const GAZE_X = 17;
export const GAZE_Y = 8;
/** Rest opening of the lids: from wide awake to nearly shut. */
export const REST_OPEN: readonly number[] = [1.12, 1.02, 0.96, 0.86, 0.74, 0.62];
/** Largest fixed aiming error of an eye (share of the gaze travel). */
export const AIM_ERROR = 0.09;

// --- gaze -----------------------------------------------------------------------------------
/** Spring rate (rad/s) per size class and its seeded spread, and the damping ratio. */
export const OMEGA: readonly number[] = [8, 12, 16];
export const OMEGA_SPREAD = 0.45;
export const ZETA = 0.62;
/** Distance (rows) at which the iris reaches half of its travel toward the cursor. */
export const GAZE_SOFT = 12;
/** Cursor travel (rows) that counts as motion. */
export const MOTION_MIN = 1;
/** An eye lets go of the cursor between these many seconds of rest. */
export const RELEASE: readonly [number, number] = [3, 9];
export const NEAR_FROM = 10;
export const NEAR_TO = 34;

// --- click ----------------------------------------------------------------------------------
/** Blink wave speed (rows/s): the far corner is reached in about half a second. */
export const WAVE_SPEED = 270;
export const WAVE_SHUT = 0.17;
export const WAVE_FADE = 2;
export const GLITCH_SECONDS = 0.4;

// --- idle turnover --------------------------------------------------------------------------
export const TURN_AFTER = 7;
export const TURN_GAP: readonly [number, number] = [5, 9];

// --- seeded channels ------------------------------------------------------------------------
export const CH = {
  PLACE: 1,
  SHAPE: 2,
  RATE: 3,
  RELEASE: 4,
  BLINK: 5,
  GLANCE: 6,
  MICRO: 7,
  ONSET: 8,
  TURN: 9,
  SLEEP: 10,
  NOISE_A: 11,
  NOISE_B: 12,
  NOISE_C: 13,
  FIBRE: 14,
  GLITCH: 15,
  GRAIN: 16,
  LOOK: 17,
} as const;
