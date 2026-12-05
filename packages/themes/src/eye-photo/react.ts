import type { ThemeInput } from '../types';
import type { EyeState } from '../eye/state';
import { fireAmbient, type AmbientState } from './ambient';

// Module-local copies of the tiny helpers of `../math` (the same code): the per-step functions are
// small and hot, and a helper imported from another module is called through an accessor under the
// test transform (no inlining, boxed numbers).
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const finiteOr = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/**
 * What the photo eye does with the two derived intensities it is given: the sound level and the
 * typing rate. Both are only ever numbers in 0..1; nothing else about the user's input reaches a
 * theme. Everything is an accent on top of the cursor behaviour, and with both inputs at 0 every
 * value here stays at its neutral state, so the picture is exactly the unreactive one.
 */

// --- sound ---------------------------------------------------------------------------------------
/** Time constants (s) of the slow average, the fast value, and the pupil envelope (rise, fall). */
const SLOW_TC = 0.8;
const FAST_TC = 0.03;
const ENV_RISE_TC = 0.3;
const ENV_FALL_TC = 0.7;
/**
 * An onset: the fast value is this far above the slow average (plus a share of the average), but
 * never more than `ONSET_HEADROOM` of the room that is left above the average (and never less than
 * `ONSET_FLOOR`, which a slow swell's lag does not reach), so a beat on top of a loud bed (slow
 * average 0.7, at most 0.3 of room) still registers.
 */
const ONSET_MARGIN = 0.22;
const ONSET_SLOPE = 0.3;
const ONSET_MIN = 0.3;
/** The detector re-arms once the fast value is back within this of the average. */
const ONSET_HEADROOM = 0.75;
const ONSET_FLOOR = 0.2;
const REARM_MARGIN = 0.08;
/** At most one accent per this many seconds. */
export const ONSET_GAP = 0.35;
/** Iris spokes stay redder for this long after an onset. */
export const FLASH_TIME = 0.15;
/** Palette coordinate added to the spokes at the peak of the flash. */
export const FLASH_Q = 0.18;
/** Pupil dilation at a full envelope (share of the pupil the threat asks for). */
export const PUPIL_BREATH = 0.12;
/** Envelope range that maps to the full dilation. */
const ENV_DEAD = 0.02;
const ENV_FULL = 0.75;
/** Sustained loudness (slow average range) that shortens the ambient gap, and the shortening. */
const LOUD_FROM = 0.3;
const LOUD_TO = 0.65;

// --- typing --------------------------------------------------------------------------------------
/** The gaze goes this share of the way from the cursor target to the point below the centre. */
export const TYPING_PULL = 0.35;
/** Upper lid drop at full rate, share of the opening. */
export const TYPING_SQUINT = 0.12;
/** Micro-saccade timer runs this much faster at full rate. */
const TYPING_SACCADES = 1.5;
/** Rate eases up in about 0.3 s and is released over about 0.8 s. */
const TYPING_RISE_TC = 0.1;
const TYPING_FALL_TC = 0.27;
/** Above this eased rate the dropout events prefer the lower skin band. */
export const TYPING_FAST = 0.7;

export interface ReactState {
  primed: boolean;
  /** Slow average, fast value and eased envelope of the sound level (0..1). */
  slow: number;
  fast: number;
  env: number;
  armed: boolean;
  /** Seconds since the last accepted onset. */
  sinceOnset: number;
  /** An onset was accepted in this step (consumed by `fireOnset`). */
  onset: boolean;
  /** 1 at an onset, falling to 0 in `FLASH_TIME`. */
  flash: number;
  /** Eased typing rate 0..1. */
  typing: number;
  /** Share of the opening the upper lid has dropped. */
  squint: number;
}

export function createReact(): ReactState {
  return {
    primed: false,
    slow: 0,
    fast: 0,
    env: 0,
    armed: true,
    sinceOnset: ONSET_GAP,
    onset: false,
    flash: 0,
    typing: 0,
    squint: 0,
  };
}

const chase = (value: number, goal: number, tc: number, dt: number): number =>
  value + (goal - value) * (1 - Math.exp(-dt / tc));

/**
 * Advances the envelopes and writes the hooks the eye state machine reads (call BEFORE `updateEye`).
 * An accepted onset is only flagged here; the ambient event it asks for starts in `fireOnset`.
 */
export function stepReact(
  s: EyeState,
  r: ReactState,
  a: AmbientState,
  input: ThemeInput,
  dt: number,
): void {
  const level = clamp01(finiteOr(input.audioLevel, 0));
  const rate = clamp01(finiteOr(input.typingRate, 0));
  if (!r.primed) {
    // A level already present at the start is the bed, not an onset.
    r.primed = true;
    r.slow = r.fast = r.env = level;
  }

  // Sound: slow average, fast value, envelope.
  r.slow = chase(r.slow, level, SLOW_TC, dt);
  r.fast = chase(r.fast, level, FAST_TC, dt);
  r.env = chase(r.env, level, level > r.env ? ENV_RISE_TC : ENV_FALL_TC, dt);
  r.sinceOnset += dt;
  r.flash = Math.max(0, r.flash - dt / FLASH_TIME);
  r.onset = false;
  const jump = r.fast - r.slow;
  if (jump < REARM_MARGIN) r.armed = true;
  else if (
    r.armed &&
    r.fast > ONSET_MIN &&
    jump >
      Math.min(
        ONSET_MARGIN + ONSET_SLOPE * r.slow,
        Math.max(ONSET_FLOOR, ONSET_HEADROOM * (1 - r.slow)),
      )
  ) {
    if (s.phase !== 'calm' || s.pendingClick) {
      r.armed = false; // a click event or a blink owns the moment: the beat is skipped
    } else if (r.sinceOnset >= ONSET_GAP) {
      r.armed = false;
      r.sinceOnset = 0;
      r.onset = true;
    }
  }
  s.pupilGain = 1 + PUPIL_BREATH * smoothstep(ENV_DEAD, ENV_FULL, r.env);
  a.loud = smoothstep(LOUD_FROM, LOUD_TO, r.slow);

  // Typing: eased rate, the pull of the gaze, the squint, quicker micro-saccades.
  r.typing = chase(r.typing, rate, rate > r.typing ? TYPING_RISE_TC : TYPING_FALL_TC, dt);
  if (r.typing < 1e-4 && rate === 0) r.typing = 0;
  s.gazePull = TYPING_PULL * r.typing * (1 - smoothstep(0.1, 0.6, s.threat));
  r.squint = TYPING_SQUINT * r.typing;
  a.lowerBias = r.typing > TYPING_FAST;
  if (r.typing > 0) s.sacTimer -= dt * TYPING_SACCADES * r.typing;
}

/** Starts the accent of an onset (a short slip) when an ambient event may start right now. */
export function fireOnset(s: EyeState, r: ReactState, a: AmbientState): boolean {
  if (s.phase !== 'calm' || s.pendingClick) {
    // A click event (or one waiting for its turn) cancels the accent at once.
    r.flash = 0;
    r.onset = false;
    return false;
  }
  if (!r.onset) return false;
  r.onset = false;
  // The spokes flash only with the slip: a beat the ambient timer refuses stays invisible.
  const fired = fireAmbient(s, a);
  if (fired) r.flash = 1;
  return fired;
}
