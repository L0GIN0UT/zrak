import type { ThemeDefinition } from '../types';
import * as C from './constants';
import { renderSwarm } from './render';
import { createSwarm, formatSwarmReadout, updateSwarm, type SwarmState } from './state';
import { SWARM_CHARSET } from './tables';

export { SWARM_SCRIPTS } from './scripts';
export { SWARM_CHARSET } from './tables';
export { flockStats } from './state';
export type { FlockStats, SwarmState } from './state';
export * as SwarmConstants from './constants';

/**
 * Swarm: a murmuration of thousands of particles. It streams after the pointer, wraps round it into a
 * slowly turning vortex with a dark eye when the pointer rests, stretches into a ribbon with a bright
 * head when the pointer moves fast, forms a ring while the button is held and bursts outwards on a
 * click, then re-forms. Sound makes it breathe (bass) and ripple (beats); typing agitates it. With
 * the pointer away it wanders on its own seeded path and now and then splits into two lobes.
 * The particles are never drawn one by one: they are splatted into a density field that is shaded
 * through the glyph coverage ramp.
 */
export const swarmTheme: ThemeDefinition<SwarmState> = {
  id: 'swarm',
  name: 'Рой',
  reacts: ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  grid: C.GRID,
  charset: SWARM_CHARSET,
  fontWeight: C.FONT_WEIGHT,
  background: C.BACKGROUND_RGB,
  cellAspect: C.CELL_ASPECT,
  step: C.STEP,
  create: createSwarm,
  update: updateSwarm,
  render: renderSwarm,
  describe: formatSwarmReadout,
};
