import { through } from '../common/ease';
import { moodScripts } from '../common/mood';
import { clamp01 } from '../math';
import { AUDIO_BANDS, type InputScript, type ThemeInput } from '../types';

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

/** Input with real bands (a fresh array per call) and the level derived from them. */
function withBands(bands: Float32Array): ThemeInput {
  let sum = 0;
  for (let b = 0; b < AUDIO_BANDS; b++) sum += bands[b] as number;
  return input(0, 0, { audioBands: bands, audioLevel: clamp01(sum / AUDIO_BANDS) });
}

/** Pseudo-song: kick on every beat, snare on 2 and 4, hats from 2 s, a slow bass swell. */
function music(t: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  const kick = t >= 0.5 ? Math.exp(-(t % 0.5) / 0.11) : 0;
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
  return withBands(bands);
}

/** A kick in the low bands on every beat (120 BPM) over a quiet pad. */
function beat(t: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  const kick = t >= 0.5 ? Math.exp(-(t % 0.5) / 0.1) : 0;
  for (let b = 0; b < AUDIO_BANDS; b++) {
    const u = b / (AUDIO_BANDS - 1);
    bands[b] = 0.06 + kick * (0.9 * Math.exp(-(u * u) / 0.012) + 0.06 * Math.exp(-6 * u));
  }
  return withBands(bands);
}

export const BLACKHOLE_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** `night` (00:00), `dusk` (19:12) and `load-high` (load 1) on the resting input. */
  ...moodScripts(() => input(0, 0)),
  rest: () => input(0, 0),
  /** Rightwards across (1-2.5 s), still, then back left and down (4.5-6 s). */
  sweep: (t: number) =>
    input(
      through(t, [
        [1, -0.7],
        [2.5, 0.7],
        [4.5, 0.7],
        [6, -0.4],
      ]),
      through(t, [
        [1, -0.3],
        [2.5, 0],
        [4.5, 0],
        [6, 0.6],
      ]),
    ),
  /** One click at 2.0 s (the button is down for 0.15 s). */
  click: (t: number) => input(0, 0, { clicks: t >= 2 ? 1 : 0, pointerDown: t >= 2 && t < 2.15 }),
  /** Typing rate 0 to 1 (0.5-2 s), held to 6 s, stops at 6.5 s. */
  typing: (t: number) =>
    input(0, 0, {
      typingRate: through(t, [
        [0.5, 0],
        [2, 1],
        [6, 1],
        [6.5, 0],
      ]),
    }),
  music,
  beat,
});
