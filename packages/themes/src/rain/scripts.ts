import { AUDIO_BANDS, type InputScript, type ThemeInput } from '../types';

/** Pointer parked outside the surface (no umbrella), with the given typing rate and sound level. */
const parked = (typingRate: number, audioLevel = 0): ThemeInput => ({
  pointerX: 3,
  pointerY: 3,
  pointerDown: false,
  clicks: 0,
  audioLevel,
  typingRate,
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

/** A kick every 2 s over a quiet bed: the lows carry it, the highs only a little (fresh bands). */
function audioRumble(t: number): ThemeInput {
  const tau = t % 2;
  const kick = t >= 1.5 ? Math.exp(-tau / 0.25) : 0;
  const level = Math.min(1, 0.12 + 0.85 * kick);
  const bands = new Float32Array(AUDIO_BANDS);
  for (let b = 0; b < AUDIO_BANDS; b++) bands[b] = level * Math.exp(-b / 7) + 0.03;
  return { ...parked(0, level), audioBands: bands };
}

/** The pointer sweeps across the surface under a steady 0.6 typing rate. */
function umbrella(t: number): ThemeInput {
  return {
    pointerX: through(t, [
      [2, -0.8],
      [10, 0.8],
    ]),
    pointerY: 0.2,
    pointerDown: false,
    clicks: 0,
    audioLevel: 0,
    typingRate: through(t, [
      [0, 0],
      [1.5, 0.6],
    ]),
  };
}

/** A quick zig-zag (1.0-2.125 s, about 3.8 world units per second) and a sudden stop at 0.4. */
function umbrellaFast(t: number): ThemeInput {
  return {
    pointerX: through(t, [
      [1, 0],
      [1.125, 0.6],
      [1.375, -0.6],
      [1.625, 0.6],
      [1.875, -0.6],
      [2.125, 0.4],
    ]),
    pointerY: 0.2,
    pointerDown: false,
    clicks: 0,
    audioLevel: 0,
    typingRate: through(t, [
      [0, 0],
      [0.8, 0.6],
    ]),
  };
}

export const RAIN_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** Pointer parked outside, nothing typed: what the host feeds before the mouse moves. */
  rest: () => parked(0),
  /** 12 s of a light drizzle: no typing, no pointer. */
  calm: () => parked(0),
  /** Typing 0 to 1 (1-3 s), held to 9 s, stops at 9.5 s; the storm then calms slowly (14 s). */
  typing: (t: number) =>
    parked(
      through(t, [
        [1, 0],
        [3, 1],
        [9, 1],
        [9.5, 0],
      ]),
    ),
  /** Typing 0.9 from the start: a downpour with gust waves. */
  storm: () => parked(0.9),
  /** A click at 2 s (the pointer at 0.3 across, below the surface): a bolt lands near that column. */
  lightning: (t: number): ThemeInput => ({
    pointerX: 0.3,
    pointerY: 1.5,
    pointerDown: t >= 2 && t < 2.15,
    clicks: t >= 2 ? 1 : 0,
    audioLevel: 0,
    typingRate: 0,
  }),
  umbrella,
  'umbrella-fast': umbrellaFast,
  /** A kick every 2 s from 1.5 s with real bands: the clouds pulse, the first kicks can strike. */
  'audio-rumble': audioRumble,
});
