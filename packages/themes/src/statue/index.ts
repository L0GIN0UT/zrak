import { HEAD_SCRIPTS } from '../head3d/scripts';
import { createHeadTheme } from '../head3d/theme';
import type { HeadConfig } from '../head3d/config';
import { statueModel } from './assets';

export { statueModel } from './assets';
export type { HeadState as StatueState } from '../head3d/state';

export const STATUE_SCRIPTS = HEAD_SCRIPTS;

const config: HeadConfig = {
  kind: 'statue',
  model: statueModel,
  light: [-0.62, 0.38, 0.69],
  diffuse: 0.66,
  ambient: 0.1,
  rim: 0.34,
  spec: 0.1,
  fillGain: 0.5,
  contrast: 1.1,
  gamma: 1.45,
  scale: 0.95,
  tilt: 0,
  embers: [],
  jawMax: 0,
};

/** A marble bust that turns slowly on its plinth; a click cracks it and the cracks heal. */
export const statueTheme = createHeadTheme(
  'statue',
  'Статуя',
  ['click', 'audio', 'typing'],
  config,
);
