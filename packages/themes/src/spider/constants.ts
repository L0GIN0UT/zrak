import type { ColorStop } from '../common/color';
import * as R from '../common/reference';

/**
 * Tuning constants of the `spider` theme. The simulation runs in WORLD UNITS: one unit is one row
 * of the 168 x 74 reference grid (a cell is `CELL_ASPECT` units wide). Times are seconds.
 */

export const GRID = R.REFERENCE_GRID;
export const CELL_ASPECT = R.REFERENCE_CELL_ASPECT;
export const FONT_WEIGHT = R.REFERENCE_FONT_WEIGHT;
export const BACKGROUND_RGB = R.REFERENCE_BACKGROUND;
export const DEFAULT_SPLIT_CELLS = R.DEFAULT_SPLIT_CELLS;
export const STEP = 1 / 120;
export const FRAME = 1 / 30;
export const WORLD_W = GRID.cols * CELL_ASPECT;
export const WORLD_H = GRID.rows;

/** Seed channels (the last argument of `rand4`). */
export const CH = {
  SPLAT: 11,
  STROKE: 12,
  TWITCH: 13,
  CELL: 14,
  FIELD: 15,
  BURST: 16,
  POSE: 17,
  BRAIN: 18,
} as const;

// --- stalking ------------------------------------------------------------------------------------
/** The pointer reaches this share of the half width / height: the junction never leaves it. */
export const REACH_X = 0.92;
export const REACH_Y = 0.86;
/** It stops this far short of a pointer on the surface (0 for one outside, and for a lunge). */
export const STANDOFF = 23;
/** Where it creeps to once the pointer has rested, and how slowly. */
export const CREEP_STANDOFF = 22;
export const CREEP_SPEED = 4.5;
export const CREEP_AFTER = 1.3;
/** Then one thin spike stretches to the pointer. */
export const REACH_AFTER = 2.4;
export const REACH_TC = 0.3;
export const RETRACT_TC = 0.07;
/** While the spike is out the limbs swing out of this half sector round it (degrees). */
export const CLEAR_SECTOR = 90;
export const SPEED_MAX = 46;
/** The dash after a freeze. */
export const DASH_SPEED = 80;
export const APPROACH_GAIN = 5;
/** Seconds of one skitter and of the dead-still pause after it (shorter while far away). */
export const DASH_SECONDS: readonly [number, number] = [0.3, 0.7];
export const PAUSE_SECONDS: readonly [number, number] = [0.09, 0.28];
export const FAR_GAP = 28;
/** A pointer faster than this (units/s) makes it freeze; it moves again below the second value. */
export const FREEZE_SPEED = 130;
export const THAW_SPEED = 30;
export const THAW_SECONDS = 0.09;
export const LUNGE_SPEED = 110;
export const LUNGE_SECONDS = 0.45;
/** It flinches away from the click before lunging at it. */
export const RECOIL_SECONDS = 0.11;
export const RECOIL_SPEED = 34;
export const VELOCITY_TC = 0.07;
export const BRAKE_TC = 0.035;
export const LUNGE_TC = 0.04;
export const TURN_MIN_SPEED = 2.5;
export const TURN_GAIN = 7;
export const TURN_RATE = 3.6;

// --- the eye -------------------------------------------------------------------------------------
/** Half axes of the white, radius of the iris and of the pupil, width of the dark socket (units). */
export const EYE_RX = 5.2;
export const EYE_RY = 3;
export const IRIS_RADIUS = 2.3;
export const PUPIL_RADIUS = 1.05;
export const SOCKET = 1.5;
export const LOOK_TC = 0.045;
export const BLINK_SECONDS = 0.16;
export const BLINK_GAP: readonly [number, number] = [2.8, 7.5];
export const WIDE_SECONDS = 0.45;

// --- glitch events --------------------------------------------------------------------------------
/** A limb now and then slips out of register for a few frames. */
export const DESYNC_GAP: readonly [number, number] = [3.5, 8];
export const DESYNC_SECONDS = 0.14;
export const DESYNC_CELLS = 6;
/** The heavy limbs: only their slip reads. */
export const DESYNC_LIMBS: readonly number[] = [0, 2, 7];
/** The crimson ghost a dash leaves behind: fade time constant and age of the pose it shows. */
export const GHOST_TC = 0.13;
export const GHOST_LAG = 0.07;

// --- legs ----------------------------------------------------------------------------------------
export const LEGS = 8;
/** One limb of the creature: two straight bones meeting at a sharp knee. */
export interface Limb {
  /** Direction of the resting foot from the heading, degrees (negative is the other side). */
  readonly angle: number;
  /** Lengths of the thick upper bone and of the thin spike below the knee (units). */
  readonly thigh: number;
  readonly shin: number;
  /** Angle between the two at rest, degrees: acute, so the knee sticks out. */
  readonly knee: number;
  /** Half width of the upper bone (units): heavy limbs read as near, light ones as far. */
  readonly width: number;
  /** Which side of the hip-to-foot line the knee is on (-1 or 1). */
  readonly bend: number;
  /** Length of the claw past the foot (units), 0 = none. */
  readonly claw: number;
}

/**
 * Deliberately lopsided: three heavy near limbs, two middling and three thin far ones, no two
 * alike. The first four are one side, the last four the other (the gait groups follow from that).
 */
export const LIMBS: readonly Limb[] = [
  { angle: -34, thigh: 11.5, shin: 11.5, knee: 100, width: 2.55, bend: 1, claw: 3.4 },
  { angle: -76, thigh: 6, shin: 11, knee: 90, width: 0.65, bend: -1, claw: 0 },
  { angle: -122, thigh: 9, shin: 10, knee: 94, width: 2.05, bend: -1, claw: 2.6 },
  { angle: -163, thigh: 7.5, shin: 13, knee: 104, width: 0.6, bend: 1, claw: 0 },
  { angle: 20, thigh: 8, shin: 13, knee: 102, width: 0.7, bend: -1, claw: 3 },
  { angle: 72, thigh: 8, shin: 10, knee: 96, width: 1.2, bend: 1, claw: 0 },
  { angle: 108, thigh: 5.5, shin: 10, knee: 92, width: 0.6, bend: -1, claw: 2.2 },
  { angle: 152, thigh: 12, shin: 11, knee: 96, width: 2.7, bend: -1, claw: 0 },
];
/** Limbs from this half width up are heavy: drawn last, with a dark seam round them. */
export const HEAVY_WIDTH = 1.5;
/** Far limbs first. */
export const DRAW_ORDER: readonly number[] = [6, 3, 1, 4, 5, 2, 0, 7];
/** Each step rolls a new resting place: direction (degrees either way) and knee angle. */
export const ANGLE_ROLL = 14;
export const KNEE_ROLL = 20;
/** Chance that a light limb flips its knee to the other side on a step. */
export const FLIP_CHANCE = 0.22;
/** At rest a limb shifts to a new pose this often (seconds). */
export const SHIFT_GAP: readonly [number, number] = [1.6, 3.4];
/** A limb never straightens past this share of its bone length, so the knee stays sharp. */
export const MAX_STRETCH = 0.86;
/** Spikes that stick out of the junction: direction (degrees), length, sway (degrees). */
export const SPURS: readonly (readonly [number, number, number])[] = [
  [-8, 8.5, 9],
  [-137, 7, 14],
  [112, 5.5, 18],
];
export const HUB_RADIUS = 2.6;
/** Click reaction of the legs: crouch, then flare, then settle (seconds, foot distance factor). */
export const CROUCH: readonly [number, number] = [0.08, 0.7];
export const FLARE: readonly [number, number] = [0.22, 1.28];
export const SETTLE_SECONDS = 0.5;
export const STEP_SECONDS = 0.15;
export const STEP_SECONDS_NERVOUS = 0.085;
export const STEP_THRESHOLD = 4.6;
export const STEP_THRESHOLD_NERVOUS = 2.7;
export const SETTLE_THRESHOLD = 1.3;
export const SETTLE_AFTER = 0.35;
/** Beyond this distance from the target a leg steps whatever the other group does. */
export const STEP_FORCE = 10.5;
/** The step target leads the body by this many step durations of its velocity. */
export const STEP_LEAD = 1.5;
export const TWITCH_SECONDS = 0.32;
export const TWITCH_GAP: readonly [number, number] = [1, 2.8];
export const TWITCH_REACH = 2.4;

// --- infection ----------------------------------------------------------------------------------
export const HALF_LIFE = 6;
/** Below this level a cell is clean again. */
export const LEVEL_CUT = 0.12;
/** A new hit restarts a cell only when it is this much stronger than what is left of the old one. */
export const REINFECT_MARGIN = 0.14;
/** Decay table resolution (entries per second) and length in seconds. */
export const AGE_HZ = 8;
export const AGE_SECONDS = 48;
/** Scrambling: total glyph changes of a fresh cell and the time constant of their slowing. */
export const SCRAMBLE_CHANGES = 16;
export const SCRAMBLE_TC = 2.4;
export const FOOT_RADIUS = 2.4;
export const BODY_RADIUS = 3.8;
/** The body infects again after moving this far (units). */
export const BODY_SPACING = 2.6;
export const STROKE_CHANCE = 0.075;
export const STROKE_CHANCE_NERVOUS = 0.45;
export const STROKE_CELLS: readonly [number, number] = [10, 40];

// --- click --------------------------------------------------------------------------------------
export const BURST_SECONDS = 0.28;
export const BURST_RADIUS = 17;
export const BURST_STROKES = 9;
export const CLICK_FRAMES = 8;
export const CLICK_TEAR = 0.55;
export const CLICK_SPLIT = 0.45;
export const CLICK_SCAN = 0.5;
export const CLICK_CELLS = 1.75;

// --- sound and typing ---------------------------------------------------------------------------
export const BASS_BANDS = 8;
export const ONSET_MIN = 0.22;
export const ONSET_MARGIN = 0.12;
export const ONSET_GAP = 0.2;
export const TYPING_RISE_TC = 0.35;
export const TYPING_FALL_TC = 1.4;

// --- picture ------------------------------------------------------------------------------------
export const GLOW_RADIUS = 4.8;
/** Width of the solid halo hugging the spider (units); beyond it the glow is scattered. */
export const HALO_WIDTH = 1.9;
export const HALO_AUDIO = 1.2;
export const GLOW_AUDIO = 4;
/** Glyph sets; the body ramp is ordered by measured coverage. */
export const BODY_RAMP = '.:-=+*#%@';
export const SCRAMBLE_SET = '#$%&@*+=-:;<>/\\|[]{}()!?^~';
export const STROKE_SET = '-=~-=';
export const FIELD_SET = '.:-\'`,;~"^=+<>';

// --- colours (every colour of the theme lives here) ---------------------------------------------
export type Rgb = readonly [number, number, number];
export const WHITE: Rgb = [244, 238, 238];
/** The halo goes from pink against the white to a smoky dark red. */
export const HALO_NEAR: Rgb = [214, 62, 98];
export const HALO_FAR: Rgb = [88, 8, 24];
export const CRIMSON: Rgb = [179, 18, 45];
export const DARK_RED: Rgb = [58, 6, 16];
export const BRIGHT_RED: Rgb = [232, 36, 68];
export const PINK_WHITE: Rgb = [250, 196, 206];
export const FIELD_COLOR: Rgb = [58, 32, 40];
/** The bars from their pink edges and far limbs to the lit white. */
export const BODY_STOPS: readonly ColorStop[] = [
  [0, ...CRIMSON],
  [0.32, 170, 66, 92],
  [0.55, 204, 160, 170],
  [0.8, ...WHITE],
  [1, 255, 250, 250],
];
/** Contamination from nearly healed to fresh. */
export const INFECTION_STOPS: readonly ColorStop[] = [
  [0, ...DARK_RED],
  [0.24, 96, 9, 25],
  [0.55, ...CRIMSON],
  [0.82, ...BRIGHT_RED],
  [1, ...PINK_WHITE],
];
