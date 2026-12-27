import type { ThemeDefinition } from '../types';
import * as C from './constants';
import { renderSpider } from './render';
import { createSpider, formatSpiderReadout, updateSpider, type SpiderState } from './state';
import { SPIDER_CHARSET } from './tables';

export { SPIDER_SCRIPTS } from './scripts';
export { SPIDER_CHARSET } from './tables';
export type { SpiderState } from './state';
export * as SpiderConstants from './constants';

/**
 * Spider: an angular thing of straight white bars and thin spikes with one eye where they meet,
 * stalking the pointer over a dim field of characters and contaminating what it walks on. It moves
 * in skitters and dead stops, freezes while the pointer whips about and dashes after it, and when
 * the pointer rests it creeps up and stretches a spike to it. The eye follows the pointer whatever
 * the limbs do. A dash leaves a crimson ghost and a limb now and then slips out of register. A
 * click makes it flinch and lunge with a burst of contamination and a short glitch; sound pulses
 * its glow and iris and snaps the spikes outward; typing makes it agitated.
 */
export const spiderTheme: ThemeDefinition<SpiderState> = {
  id: 'spider',
  name: 'Паук',
  reacts: ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  grid: C.GRID,
  charset: SPIDER_CHARSET,
  fontWeight: C.FONT_WEIGHT,
  background: C.BACKGROUND_RGB,
  cellAspect: C.CELL_ASPECT,
  step: C.STEP,
  create: createSpider,
  update: updateSpider,
  render: renderSpider,
  describe: formatSpiderReadout,
};
