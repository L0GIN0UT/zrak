import type { InputScript, ThemeInput } from '../types';
import { NEUTRAL_INPUT } from '../types';
import { smoothstep } from '../math';
import { moodScripts } from '../common/mood';

/** Pointer parked far from the eye, upper left (threat 0, gaze looking away up and left). */
const FAR_X = -1.0;
const FAR_Y = -0.7;
/** Where the pointer rests on the eye (just beside the pupil centre). */
const EYE_X = 0.04;
const EYE_Y = 0.02;

const input = (x: number, y: number, clicks: number): ThemeInput => ({
  ...NEUTRAL_INPUT,
  pointerX: x,
  pointerY: y,
  clicks,
});

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Parks far, then moves to the pupil between `from` and `from + duration`. */
function approachPath(t: number, from: number, duration: number): { x: number; y: number } {
  const k = smoothstep(0, 1, (t - from) / duration);
  return { x: lerp(FAR_X, EYE_X, k), y: lerp(FAR_Y, EYE_Y, k) };
}

/** Named deterministic input scripts: pure functions of time. */
export const EYE_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** `night` (midnight), `dusk` (19:12) and `load-high` (full load) on the parked pointer. */
  ...moodScripts(() => input(FAR_X, FAR_Y, 0)),
  /** Pointer parked far, upper left. */
  rest: () => input(FAR_X, FAR_Y, 0),
  /** Crosses left to right along the upper third in 0.9 s (frames 11-37 of the reference). */
  sweep: (t: number) => {
    const k = Math.min(1, Math.max(0, (t - 11 / 30) / 0.9));
    return input(lerp(-1, 1, k), -0.33, 0);
  },
  /** Parked far until 1.0 s, then moves to the pupil in 0.5 s and stays. */
  approach: (t: number) => {
    const p = approachPath(t, 1.0, 0.5);
    return input(p.x, p.y, 0);
  },
  /** Parked far, one click at 1.0 s. */
  'click-far': (t: number) => input(FAR_X, FAR_Y, t >= 1.0 ? 1 : 0),
  /** Approach, then one click on the eye at 2.0 s. */
  'click-eye': (t: number) => {
    const p = approachPath(t, 1.0, 0.5);
    return input(p.x, p.y, t >= 2.0 ? 1 : 0);
  },
  /** Reference pose f76: cursor far lower right (col 147, row 65), calm, big pupil. */
  'pose-calm': () => input(0.75, 0.77, 0),
  /** Reference pose f291: gaze up, cursor at col 103, row 3. */
  'pose-up': () => input(0.23, -0.92, 0),
  /** Reference poses f378 / f227: cursor on the pupil, full threat (judge at t = 1.0-1.5, before the blink). */
  'pose-threat': () => input(-0.06, 0.01, 0),
  /** Approach and stay for 4 s without clicking: hovering alone starts nothing. */
  poke: (t: number) => {
    const p = approachPath(t, 1.0, 0.5);
    return input(p.x, p.y, 0);
  },
});

export const EYE_SCRIPT_NAMES: readonly string[] = Object.freeze(Object.keys(EYE_SCRIPTS));
