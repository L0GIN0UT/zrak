import { clamp01, rand4 } from '../math';
import { AUDIO_BANDS, type InputScript, type ThemeInput } from '../types';
import { bandsLevel } from './audio';
import { songBands } from './song';

/** Pointer parked on the centre of the surface, with the given sound level and typing rate. */
const parked = (audioLevel: number, typingRate = 0): ThemeInput => ({
  pointerX: 0,
  pointerY: 0,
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

/** Input with real bands (a fresh array per call) and the level derived from them. */
function withBands(bands: Float32Array): ThemeInput {
  return { ...parked(bandsLevel(bands)), audioBands: bands };
}

/** The seeded pseudo-song (see `songBands`): kick, snare, hats, bass and melody in 32 bands. */
function music(t: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  songBands(t, bands);
  return withBands(bands);
}

/** One band at a time lights up, low to high (0.35 s each, then a pause): a mapping check. */
function bandsSweep(t: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  const k = Math.floor(t / 0.35);
  if (t >= 0.35 && k - 1 < AUDIO_BANDS) bands[k - 1] = 0.9;
  return withBands(bands);
}

/** Kick in the lows on every beat (120 BPM) over a quiet pad: a clean beat for strips. */
function beatBands(t: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  const tau = t % 0.5;
  const kick = t >= 0.5 ? Math.exp(-tau / 0.1) : 0;
  for (let b = 0; b < AUDIO_BANDS; b++) {
    const u = b / (AUDIO_BANDS - 1);
    bands[b] = 0.06 + kick * (0.9 * Math.exp(-(u * u) / 0.012) + 0.06 * Math.exp(-6 * u));
  }
  return withBands(bands);
}

/** A seeded pseudo-song as a LEVEL only (no bands): exercises the synthesised fallback (20 s). */
function musicLevel(t: number): ThemeInput {
  const bed = through(t, [
    [0, 0.08],
    [4, 0.16],
    [6, 0.28],
    [10, 0.3],
    [14, 0.55],
    [15, 0.72],
    [18, 0.7],
    [20, 0.1],
  ]);
  const beat = Math.floor(t * 2);
  const inBeat = t * 2 - beat; // 0..1 inside a beat of 0.5 s
  let hit = 0;
  if (t >= 2) {
    // Kick on every beat (not in the intro), harder in the drop.
    const kick = (t >= 15 ? 0.3 : 0.55) * (0.8 + 0.2 * rand4(beat, 0, 7, 1));
    if (inBeat < 0.16) hit = Math.max(hit, kick);
    // Off-beat hat from the build on.
    if (t >= 10 && inBeat >= 0.5 && inBeat < 0.62)
      hit = Math.max(hit, 0.28 * rand4(beat, 1, 7, 2) + 0.15);
    // A skipped kick now and then keeps it from sounding like a metronome.
    if (t < 15 && rand4(beat, 2, 7, 3) < 0.12 && inBeat < 0.16) hit = 0;
  }
  return parked(clamp01(bed + hit));
}

/** Sweeps the pointer from one side to the other, then clicks twice, far apart. */
function click(t: number): ThemeInput {
  const x = through(t, [
    [0.3, -0.6],
    [1.8, 0.4],
    [3.2, 0.4],
    [3.4, -0.5],
  ]);
  const y = through(t, [
    [0.3, -0.3],
    [1.8, 0.45],
    [3.2, 0.45],
    [3.4, 0.7],
  ]);
  const clicks = (t >= 2 ? 1 : 0) + (t >= 5 ? 1 : 0);
  const down = (t >= 2 && t < 2.15) || (t >= 5 && t < 5.15);
  return {
    pointerX: x,
    pointerY: y,
    pointerDown: down,
    clicks,
    audioLevel: 0,
    typingRate: 0,
  };
}

export const SIGNAL_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** The pointer parked mid-surface, no sound: what the host feeds before the mouse moves. */
  rest: () => parked(0),
  /** No sound, no input, 12 s of idle life (drift, twinkles, an ambient glitch). */
  silence: () => parked(0),
  /** Quiet bed 0.15 with a sharp 0.9 pulse (0.08 s) every 0.5 s from 0.5 s. */
  beat: (t: number) => parked(t >= 0.5 && t % 0.5 < 0.08 ? 0.9 : 0.15),
  /** Level ramps 0 to 0.9 and back to 0 over 8 s (the peak at 4 s). */
  swell: (t: number) =>
    parked(
      through(t, [
        [0, 0],
        [4, 0.9],
        [8, 0],
      ]),
    ),
  /** The pseudo-song with real bands (loops every 32 s). */
  music,
  /** The same kind of song as one level only: no bands, so the fallback spectrum runs. */
  'music-level': musicLevel,
  /** Lights the 32 bars one after another, low to high. */
  'bands-sweep': bandsSweep,
  /** Kick on every beat in the low bands (bands present). */
  'beat-bands': beatBands,
  click,
  /** Typing rate 0 to 1 (0.5-2.5 s), held to 6 s, stops at 6.5 s; the release follows. */
  typing: (t: number) =>
    parked(
      0,
      through(t, [
        [0.5, 0],
        [2.5, 1],
        [6, 1],
        [6.5, 0],
      ]),
    ),
});
