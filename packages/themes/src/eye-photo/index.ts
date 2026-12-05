import type { InputScript, ThemeDefinition } from '../types';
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

/** The photo eye takes the crimson eye's input scripts (same names, same timings). */
export const EYE_PHOTO_SCRIPTS: Readonly<Record<string, InputScript>> = Object.freeze({
  ...EYE_SCRIPTS,
  /** Cursor parked like `rest`: only the idle life (blinks, saccades, ambient glitch). */
  idle: EYE_SCRIPTS.rest as InputScript,
});

/**
 * The photo eye: the same behaviour as the crimson eye, drawn from layers of a real eye photograph
 * (skin with lids and lashes over a shaded ball with the photo's iris), converted to ink-style glyphs.
 */
export const eyePhotoTheme: ThemeDefinition<PhotoState> = {
  id: 'eye-photo',
  name: 'Eye · Photo',
  reacts: ['pointer', 'click'],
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
