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

/** A kick twice a second with real bands, over a quiet bed (a fresh array per call). */
function song(t: number, bed: number): ThemeInput {
  const bands = new Float32Array(AUDIO_BANDS);
  const kick = t >= 0.5 ? Math.exp(-(t % 0.5) / 0.12) : 0;
  for (let b = 0; b < AUDIO_BANDS; b++) {
    bands[b] = clamp01(bed + 0.85 * kick * Math.exp(-b / 7));
  }
  return input(0, 0, { audioBands: bands, audioLevel: clamp01(bed + 0.4 * kick) });
}

/** A slow figure across the surface. */
const stroll = (t: number): ThemeInput =>
  input(
    through(t, [
      [0.5, 0],
      [2.5, -0.65],
      [6, 0.6],
      [9, 0.55],
      [12, -0.5],
      [15, -0.3],
      [18, 0.45],
    ]),
    through(t, [
      [0.5, 0],
      [2.5, -0.45],
      [6, -0.3],
      [9, 0.5],
      [12, 0.45],
      [15, -0.4],
      [18, 0.1],
    ]),
  );

export const SPIDER_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  /** `night` (00:00), `dusk` (19:12) and `load-high` (load 1) on the resting input. */
  ...moodScripts(() => input(0, 0)),
  /** The pointer parked on the centre. */
  rest: () => input(0, 0),
  /** A long walk in a figure across the surface. */
  walk: stroll,
  /** The pointer goes to one side and rests: it creeps up and stretches a spike at it. */
  stalk: (t: number) =>
    input(
      through(t, [
        [0.5, 0],
        [1.1, 0.45],
      ]),
      through(t, [
        [0.5, 0],
        [1.1, -0.15],
      ]),
    ),
  /** The pointer whips about for a second (it freezes), then stops (it dashes). */
  freeze: (t: number) => {
    if (t < 2) return input(-0.6, 0.2);
    if (t < 3) return input(0.8 * Math.sin((t - 2) * 16), 0.6 * Math.cos((t - 2) * 13));
    return input(0.65, -0.3);
  },
  /** Fast changes of direction, a jump every 0.7 s. */
  chase: (t: number) => {
    const k = Math.floor(t / 0.7);
    return input(((k * 5) % 7) / 4 - 0.75, ((k * 3) % 5) / 3 - 0.66);
  },
  /** The pointer leaves the surface to the right: the spider waits at the edge. */
  edge: (t: number) => input(t < 0.5 ? 0 : 4, t < 0.5 ? 0 : 0.3),
  /** One click at 2 s on a point off to the side; the button is down for 0.15 s. */
  click: (t: number) =>
    t < 2 ? input(-0.25, 0.1) : input(0.35, -0.15, { clicks: 1, pointerDown: t < 2.15 }),
  /** Walking while the typing rate rises to 1. */
  typing: (t: number) => ({
    ...stroll(t),
    typingRate: through(t, [
      [0.5, 0],
      [1.5, 1],
    ]),
  }),
  /** The beat with real bands, pointer at rest. */
  music: (t: number) => song(t, 0.12),
  /** Level only (no bands), hard beats. */
  beat: (t: number) => input(0, 0, { audioLevel: t >= 0.5 && t % 0.5 < 0.1 ? 0.95 : 0.08 }),
});
