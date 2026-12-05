import { clamp01 } from '../math';
import { AUDIO_BANDS, type InputScript, type ThemeInput } from '../types';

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

const input = (
  pointerX: number,
  pointerY: number,
  extra: Partial<ThemeInput> = {},
): ThemeInput => ({
  pointerX,
  pointerY,
  pointerDown: false,
  clicks: 0,
  audioLevel: 0,
  typingRate: 0,
  ...extra,
});

/** Pseudo-song with real bands: kick on every beat, snare on 2 and 4, hats, a bass swell (a fresh array per call). */
function music(t: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  const beat = t % 0.5;
  const kick = t >= 0.5 ? Math.exp(-beat / 0.11) : 0;
  const snare = t >= 0.5 ? Math.exp(-((t + 0.5) % 1) / 0.08) : 0;
  const hat = t >= 2 ? Math.exp(-((t * 4) % 1) / 0.12) : 0;
  const swell = 0.25 + 0.2 * Math.sin(t * 0.8);
  for (let b = 0; b < AUDIO_BANDS; b++) {
    const u = b / (AUDIO_BANDS - 1);
    const low = Math.exp(-(u * u) / 0.025);
    const mid = Math.exp(-((u - 0.45) * (u - 0.45)) / 0.05);
    const hi = clamp01((u - 0.55) * 2.2);
    bands[b] = clamp01(
      0.05 + (0.85 * kick + swell * 0.5) * low + (snare + 0.2) * 0.3 * mid + 0.55 * hat * hi,
    );
  }
  let sum = 0;
  for (let b = 0; b < AUDIO_BANDS; b++) sum += bands[b] as number;
  return input(0, 0, { audioBands: bands, audioLevel: clamp01(sum / AUDIO_BANDS + 0.2 * kick) });
}

export const SWARM_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** The pointer parked on the centre: the flock settles into its vortex. */
  rest: () => input(0, 0),
  /** The pointer is far outside the surface: the flock wanders along its own path. */
  idle: () => input(9, 9),
  /** Slowly across (0.8-4.8 s), then back fast (5.2-5.55 s), then still. */
  sweep: (t: number) =>
    input(
      through(t, [
        [0.8, -0.7],
        [4.8, 0.7],
        [5.2, 0.7],
        [5.55, -0.7],
      ]),
      0.18 * Math.sin(t * 1.3),
    ),
  /** The pointer circles the centre (period 3.5 s from 0.5 s). */
  circle: (t: number) => {
    const a = (Math.max(0, t - 0.5) / 3.5) * Math.PI * 2;
    return input(0.42 * Math.cos(a), 0.5 * Math.sin(a));
  },
  /** Parked off-centre, one click at 2.0 s (the button is down for 0.15 s). */
  click: (t: number) =>
    input(0.2, 0.1, { clicks: t >= 2 ? 1 : 0, pointerDown: t >= 2 && t < 2.15 }),
  /** Parked on the centre, the button held from 2 s to 6 s: the flock forms a ring. */
  hold: (t: number) => input(0, 0, { clicks: t >= 2 ? 1 : 0, pointerDown: t >= 2 && t < 6 }),
  /** The pseudo-song with real bands. */
  music,
  /** Typing rate 0 to 1 (0.5-2 s), held to 6 s, stops at 6.5 s; the release follows. */
  typing: (t: number) =>
    input(0, 0, {
      typingRate: through(t, [
        [0.5, 0],
        [2, 1],
        [6, 1],
        [6.5, 0],
      ]),
    }),
});
