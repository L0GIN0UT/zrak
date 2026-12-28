import type { ThemeDefinition } from '../types';
import * as C from './constants';
import { renderEyewall } from './render';
import { createEyewall, formatEyewallReadout, updateEyewall, type EyewallState } from './state';

export { EYEWALL_SCRIPTS } from './scripts';
export { EYEWALL_CHARSET } from './constants';
export type { EyewallState } from './state';
export * as EyewallConstants from './constants';

/**
 * Wall of eyes: shaded eyes of three sizes set in a dim wall of flesh. All of them follow the
 * pointer, each at its own pace; a click sends a blink wave across the wall; left alone they drift,
 * glance at each other, and now and then one closes for good while another opens elsewhere. Typing
 * makes them read, the bass dilates the pupils and beats make some blink.
 */
export const eyewallTheme: ThemeDefinition<EyewallState> = {
  id: 'eyewall',
  name: 'Wall of Eyes',
  reacts: ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  grid: C.GRID,
  charset: C.EYEWALL_CHARSET,
  fontWeight: C.FONT_WEIGHT,
  background: C.BACKGROUND_RGB,
  cellAspect: C.CELL_ASPECT,
  step: C.STEP,
  create: createEyewall,
  update: updateEyewall,
  render: renderEyewall,
  describe: formatEyewallReadout,
};
