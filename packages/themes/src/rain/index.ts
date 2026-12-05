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
 * Rain: a storm over a wet plain, driven mainly by the typing rate. Three depths of rain (a shaded
 * drizzle field, medium streaks, a few long bright streaks with motion blur) fall past slow clouds
 * onto a water plane with ripples and a crimson horizon haze. Typing thickens the rain, speeds it up,
 * slants it and in a downpour adds gusts, splashes and mist; the storm calms slowly afterwards.
 * Lightning is an event (a branching bolt, a flash from inside the clouds, a crimson afterglow); the
 * pointer carries an invisible umbrella that keeps a dry cone under it.
 */
export const rainTheme: ThemeDefinition<RainState> = {
  id: 'rain',
  name: 'Rain',
  reacts: ['typing', 'pointer', 'click', 'audio'],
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
