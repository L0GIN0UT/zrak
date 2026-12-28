import * as K from '../eye/constants';
import type { ThemeDefinition } from '../types';
import { renderSerpent } from './compose';
import * as C from './constants';
import { createSerpent, formatSerpentReadout, updateSerpent, type SerpentState } from './state';

export { SERPENT_SCRIPTS } from './scripts';
export type { SerpentState } from './state';
export * as SerpentConstants from './constants';

/**
 * Serpent: a python wound into a cocoon that fills the frame, its broad head resting on the coils
 * and looking out. The head turns a little after the pointer, a click angers it into a strike with
 * the jaws open, typing shivers the scales, sound makes the glowing marks and the eyes pulse.
 */
export const serpentTheme: ThemeDefinition<SerpentState> = {
  id: 'serpent',
  name: 'Змей',
  reacts: ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  grid: K.GRID,
  charset: C.CHARSET,
  fontWeight: C.FONT_WEIGHT,
  background: [0, 0, 0],
  cellAspect: K.CELL_ASPECT,
  step: C.STEP,
  create: createSerpent,
  update: updateSerpent,
  render: renderSerpent,
  describe: formatSerpentReadout,
};
