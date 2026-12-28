import { through } from '../common/ease';
import { moodScripts } from '../common/mood';
import { clamp01 } from '../math';
import { AUDIO_BANDS, NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';

const input = (
  pointerX: number,
  pointerY: number,
  extra: Partial<ThemeInput> = {},
): ThemeInput => ({ ...NEUTRAL_INPUT, pointerX, pointerY, ...extra });

/** A beat every half second in the low bands (a fresh array per call). */
function music(t: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  const kick = t >= 0.5 ? Math.exp(-(t % 0.5) / 0.11) : 0;
  for (let b = 0; b < AUDIO_BANDS; b++) {
    const u = b / (AUDIO_BANDS - 1);
    bands[b] = clamp01(0.06 + 0.9 * kick * Math.exp(-(u * u) / 0.04) + 0.15 * u * kick);
  }
  return input(0.5, -0.9, { audioBands: bands, audioLevel: clamp01(0.1 + 0.6 * kick) });
}

export const EYEWALL_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** `night` (00:00), `dusk` (19:12) and `load-high` (load 1) on the resting input. */
  ...moodScripts(() => input(0.55, -0.15)),
  /** The pointer parked right of the centre: stare, then (after a few seconds) idle life. */
  rest: () => input(0.55, -0.15),
  /** Left to right and back again. */
  sweep: (t: number) =>
    input(
      through(t, [
        [0.5, -0.85],
        [2.5, 0.85],
        [3, 0.85],
        [3.8, -0.2],
      ]),
      through(t, [
        [0.5, -0.5],
        [1.5, 0.4],
        [2.5, -0.2],
      ]),
    ),
  /** One click near the lower left at 2.0 s. */
  click: (t: number) =>
    input(-0.35, 0.3, { clicks: t >= 2 ? 1 : 0, pointerDown: t >= 2 && t < 2.15 }),
  /** The pointer far outside and still: the wall lives on its own and slowly changes. */
  idle: () => input(1.6, 1.4),
  /** Typing rate 0 to 1 (0.5-2 s), held to 6 s, stops at 6.5 s. */
  typing: (t: number) =>
    input(0, -0.9, {
      typingRate: through(t, [
        [0.5, 0],
        [2, 1],
        [6, 1],
        [6.5, 0],
      ]),
    }),
  music,
});
