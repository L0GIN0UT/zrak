import { AUDIO_BANDS, NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import { TAU } from '../math';
import { moodScripts } from '../common/mood';

/** Input scripts shared by the head themes (the same names and timings, deterministic). */

const at = (over: Partial<{ -readonly [K in keyof ThemeInput]: ThemeInput[K] }>): ThemeInput => ({
  ...NEUTRAL_INPUT,
  ...over,
});

/** Linear ramp of `t` through the points (time, value), held before the first and after the last. */
function through(t: number, points: readonly (readonly [number, number])[]): number {
  let [pt, pv] = points[0] as readonly [number, number];
  if (t <= pt) return pv;
  for (const [nt, nv] of points) {
    if (t <= nt) return pv + ((nv - pv) * (t - pt)) / (nt - pt);
    [pt, pv] = [nt, nv];
  }
  return pv;
}

const smooth = (a: number, b: number, t: number): number => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};

/** A spectrum whose low bands carry `level` (falling off toward the treble). */
function spectrum(level: number): ArrayLike<number> {
  const bands = new Float32Array(AUDIO_BANDS);
  for (let i = 0; i < AUDIO_BANDS; i++) bands[i] = level * Math.max(0, 1 - i / 20);
  return bands;
}

/** A bass kick (0.09 s) every 0.5 s from 0.5 s on, over a quiet bed of 0.12. */
const kick = (t: number): number => (t >= 0.5 && t % 0.5 < 0.09 ? 0.9 : 0.12);

export const HEAD_SCRIPT_NAMES = [
  'rest',
  'sweep',
  'approach',
  'click',
  'rapid',
  'music',
  'typing',
  'idle',
  'left',
  'right',
  'up',
  'down',
  'night',
  'dusk',
  'load-high',
] as const;

export const HEAD_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** `night` (00:00), `dusk` (19:12) and `load-high` (load 1) on the resting input. */
  ...moodScripts(() => at({ pointerX: 0.0, pointerY: 0.05 })),
  /** The cursor parked on the face: the resting picture. */
  rest: () => at({ pointerX: 0.0, pointerY: 0.05 }),
  /** The cursor sweeps left to right and back every 6 s (left at 0 s, right at 3 s). */
  sweep: (t) => at({ pointerX: -1.1 * Math.cos((t / 6) * TAU), pointerY: -0.12 }),
  /** The cursor starts far up on the right and glides onto the face between 1 s and 2 s. */
  approach: (t) => {
    const k = smooth(1, 2, t);
    return at({ pointerX: 1.3 * (1 - k) + 0.02 * k, pointerY: -0.85 * (1 - k) + 0.06 * k });
  },
  /** The cursor on the face, one click at 1.0 s (button held for 0.08 s). */
  click: (t) =>
    at({ pointerX: 0.04, pointerY: 0.1, clicks: t >= 1 ? 1 : 0, pointerDown: t >= 1 && t < 1.08 }),
  /** Three clicks (1.0, 1.7, 2.4 s) at slightly different spots: fractures accumulate. */
  rapid: (t) => {
    const n = t >= 2.4 ? 3 : t >= 1.7 ? 2 : t >= 1 ? 1 : 0;
    return at({ pointerX: 0.04 + 0.08 * n, pointerY: 0.1 - 0.12 * n, clicks: n });
  },
  /** Kicks every 0.5 s from 0.5 s over a bed of 0.12 (bass bands and the level). */
  music: (t) =>
    at({ pointerX: 0.0, pointerY: 0.05, audioLevel: kick(t), audioBands: spectrum(kick(t)) }),
  /** Typing rate 0 to 1 (0.5-2.5 s), held to 6 s, stops at 6.4 s. */
  typing: (t) =>
    at({
      pointerX: 0.0,
      pointerY: 0.05,
      typingRate: through(t, [
        [0.5, 0],
        [2.5, 1],
        [6, 1],
        [6.4, 0],
      ]),
    }),
  /** Nothing happens: only the idle life (turn or sway, flicker, rare glitches). */
  idle: () => at({ pointerX: 0.0, pointerY: 0.05 }),
  /** The cursor parked to the left / right / above / below the head (fixed poses for strips). */
  left: () => at({ pointerX: -0.9, pointerY: 0.0 }),
  right: () => at({ pointerX: 0.9, pointerY: 0.0 }),
  up: () => at({ pointerX: 0.0, pointerY: -0.9 }),
  down: () => at({ pointerX: 0.0, pointerY: 0.9 }),
});
