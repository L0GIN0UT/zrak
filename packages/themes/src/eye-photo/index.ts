import type { InputScript, ThemeDefinition, ThemeInput } from '../types';
import * as K from '../eye/constants';
import { EYE_SCRIPTS } from '../eye/scripts';
import { EYE_CHARSET } from '../eye/tables';
import { formatEyeReadout } from '../eye/state';
import { renderPhoto } from './render';
import { createPhoto, updatePhoto, type PhotoState } from './state';

export { photoAssets } from './assets';
export type { PhotoAssets } from './assets';
export type { PhotoState } from './state';
export * as EyePhotoConstants from './constants';

/** Cursor parked like the `rest` script, with the given sound level and typing rate. */
const parked = (audioLevel: number, typingRate: number): ThemeInput => ({
  ...(EYE_SCRIPTS.rest as InputScript)(0),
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

/** Cursor far, then on the pupil between 1.0 and 1.5 s (as `approach`), with a typing rate. */
const typingHover = (t: number): ThemeInput => ({
  ...(EYE_SCRIPTS.approach as InputScript)(t),
  typingRate: t >= 0.2 ? 0.8 : 0,
});

/**
 * The photo eye takes the crimson eye's input scripts (same names, same timings) and adds scripts
 * for the two inputs only it reacts to (sound level, typing rate).
 */
export const EYE_PHOTO_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  ...EYE_SCRIPTS,
  /** Cursor parked like `rest`: only the idle life (blinks, saccades, ambient glitch). */
  idle: EYE_SCRIPTS.rest as InputScript,
  /** Quiet bed 0.15 with a sharp 0.9 pulse (0.08 s) every 0.5 s from 0.5 s, for 10 s. */
  'sound-beat': (t: number) => parked(t >= 0.5 && t % 0.5 < 0.08 ? 0.9 : 0.15, 0),
  /** Level ramps 0 to 0.9 and back to 0 over 8 s (the peak at 4 s). */
  'sound-swell': (t: number) =>
    parked(
      through(t, [
        [0, 0],
        [4, 0.9],
        [8, 0],
      ]),
      0,
    ),
  /** Typing rate 0 to 1 (0.5-2.5 s), held to 6 s, stops at 6.4 s; 3.6 s of release after that. */
  typing: (t: number) =>
    parked(
      0,
      through(t, [
        [0.5, 0],
        [2.5, 1],
        [6, 1],
        [6.4, 0],
      ]),
    ),
  /** Typing at 0.8 while the cursor moves onto the pupil (1.0-1.5 s): the cursor must win. */
  'typing-hover': typingHover,
});

/**
 * The photo eye: the same behaviour as the crimson eye, drawn from layers of a real eye photograph
 * (skin with lids and lashes over a shaded ball with the photo's iris), converted to ink-style glyphs.
 */
export const eyePhotoTheme: ThemeDefinition<PhotoState> = {
  id: 'eye-photo',
  name: 'Eye · Photo',
  reacts: ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  grid: K.GRID,
  charset: EYE_CHARSET,
  fontWeight: K.FONT_WEIGHT,
  background: K.BACKGROUND_RGB,
  cellAspect: K.CELL_ASPECT,
  step: K.STEP,
  create: createPhoto,
  update: updatePhoto,
  render: renderPhoto,
  describe: formatEyeReadout,
};
