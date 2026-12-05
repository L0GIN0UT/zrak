import type { ThemeDefinition } from '../types';
import * as K from './constants';
import { renderEye } from './render';
import { EYE_CHARSET } from './tables';
import { createEye, formatEyeReadout, updateEye, type EyeState } from './state';

export { EYE_CHARSET } from './tables';
export { EYE_SCRIPTS, EYE_SCRIPT_NAMES } from './scripts';
export { eyeReadout, formatEyeReadout, pupilOffsetX, pupilOffsetY } from './state';
export type { EyePhase, EyeReadout, EyeState } from './state';
export * as EyeConstants from './constants';

/** The crimson eye: watches the pointer, fills with blood as the pointer nears, blinks, glitches. */
export const eyeTheme: ThemeDefinition<EyeState> = {
  id: 'eye',
  name: 'Eye - Crimson',
  reacts: ['pointer', 'click', 'time', 'load'],
  grid: K.GRID,
  charset: EYE_CHARSET,
  fontWeight: K.FONT_WEIGHT,
  background: K.BACKGROUND_RGB,
  cellAspect: K.CELL_ASPECT,
  step: K.STEP,
  create: createEye,
  update: updateEye,
  render: renderEye,
  describe: formatEyeReadout,
};
