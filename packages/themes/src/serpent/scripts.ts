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

/** The pointer is far outside the surface: the serpent looks around on its own. */
const away = (): ThemeInput => input(9, 9);

/** A kick every half second over a soft bed (a fresh band array per call). */
function music(t: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  const kick = t >= 0.5 ? Math.exp(-(t % 0.5) / 0.11) : 0;
  for (let b = 0; b < AUDIO_BANDS; b++) {
    const u = b / (AUDIO_BANDS - 1);
    bands[b] = clamp01(0.08 + 0.85 * kick * Math.exp(-(u * u) / 0.03) + 0.15 * (1 - u));
  }
  return input(9, 9, { audioBands: bands, audioLevel: clamp01(0.2 + 0.6 * kick) });
}

export const SERPENT_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** `night` (00:00), `dusk` (19:12) and `load-high` (load 1) on the idle look. */
  ...moodScripts(away),
  rest: away,
  /** The pointer crosses from the left to the right and back. */
  sweep: (t: number) =>
    input(
      through(t, [
        [1, -0.8],
        [5, 0.8],
        [7, 0.8],
        [11, -0.6],
      ]),
      0.35 * Math.sin(t * 0.7),
    ),
  left: () => input(-0.95, 0.1),
  right: () => input(0.95, 0.1),
  up: () => input(0, -0.95),
  /** The pointer rests left of the middle and is clicked at 3 s. */
  click: (t: number) =>
    input(-0.6, 0.25, { clicks: t >= 3 ? 1 : 0, pointerDown: t >= 3 && t < 3.15 }),
  /** Typing rate 0 to 1 (1-2 s), held to 8 s. */
  typing: (t: number) =>
    input(9, 9, {
      typingRate: through(t, [
        [1, 0],
        [2, 1],
        [8, 1],
        [8.5, 0],
      ]),
    }),
  music,
});
