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
  light: [-0.55, 0.4, 0.73],
  diffuse: 0.5,
  ambient: 0.12,
  rim: 0.34,
  spec: 0.06,
  fillGain: 0.42,
  contrast: 0.6,
  gamma: 1.45,
  scale: 1.05,
  aoStrength: 0.5,
  offsetY: -3,
  tilt: 0,
  embers: [
    [-7.7, 2.7, 23.2],
    [10.3, 2.6, 22.0],
  ],
  yawMax: 0.52,
  pitchMax: 0.26,
  omega: 22,
  swayYaw: 0.14,
  swayPitch: 0.04,
  eyeReach: [1.6, 0.8],
  eyeScale: 0.45,
  eyeGlow: 0.7,
  blink: true,
  jawMax: 0,
};

/** A marble bust that turns slowly on its plinth; a click cracks it and the cracks heal. */
export const statueTheme = createHeadTheme(
  'statue',
  'Statue',
  ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  config,
);
