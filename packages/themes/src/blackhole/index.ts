import type { ThemeDefinition } from '../types';
import * as C from './constants';
import { renderBlackhole } from './render';
import {
  createBlackhole,
  formatBlackholeReadout,
  updateBlackhole,
  type BlackholeState,
} from './state';
import { BLACKHOLE_CHARSET } from './tables';

export { BLACKHOLE_SCRIPTS } from './scripts';
export { BLACKHOLE_CHARSET } from './tables';
export type { BlackholeState } from './state';
export * as BlackholeConstants from './constants';

/**
 * Black Hole: a black horizon inside a tilted, turbulent accretion disc whose far side is bent over
 * and under it, in a field of dust that spirals in. The hole keeps to the middle and drifts
 * a little on its own, its disc leans toward the pointer; a click makes it swallow and eject (shock ring and two jets); typing sends clumps of matter
 * falling in from the edges; sound lights the disc by frequency.
 */
export const blackholeTheme: ThemeDefinition<BlackholeState> = {
  id: 'blackhole',
  name: 'Black Hole',
  reacts: ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  grid: C.GRID,
  charset: BLACKHOLE_CHARSET,
  fontWeight: C.FONT_WEIGHT,
  background: C.BACKGROUND_RGB,
  cellAspect: C.CELL_ASPECT,
  step: C.STEP,
  create: createBlackhole,
  update: updateBlackhole,
  render: renderBlackhole,
  describe: formatBlackholeReadout,
};
