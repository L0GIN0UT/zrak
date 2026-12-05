import type { ThemeDefinition } from '../types';
import * as C from './constants';
import { renderRain } from './render';
import { createRain, formatRainReadout, updateRain, type RainState } from './state';
import { RAIN_CHARSET } from './tables';

export { RAIN_SCRIPTS } from './scripts';
export { RAIN_CHARSET } from './tables';
export type { RainState } from './state';
export * as RainConstants from './constants';

/**
 * Rain: a street lamp in a foggy park at night, in the rain. The picture is the lamp's graded halo
 * through the fog with the trunks as black silhouettes; rain lives in the light (three depths: a shaded
 * drizzle field, medium streaks, a few long bright streaks) and splashes on a wet ground that mirrors
 * the lamp. Typing thickens the rain, speeds it up and slants it; in a downpour the fog thickens and
 * drifts and the halo breathes. Lightning is an event (a branching bolt, a cold flash behind the trunks
 * that turns them into hard silhouettes, a crimson afterglow); the pointer carries an invisible
 * umbrella that keeps a small dry pocket under it with run-off streams.
 */
export const rainTheme: ThemeDefinition<RainState> = {
  id: 'rain',
  name: 'Rain',
  reacts: ['typing', 'pointer', 'click', 'audio', 'time', 'load'],
  grid: C.GRID,
  charset: RAIN_CHARSET,
  fontWeight: C.FONT_WEIGHT,
  background: C.BACKGROUND_RGB,
  cellAspect: C.CELL_ASPECT,
  step: C.STEP,
  create: createRain,
  update: updateRain,
  render: renderRain,
  describe: formatRainReadout,
};
