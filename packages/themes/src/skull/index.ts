import { HEAD_SCRIPTS } from '../head3d/scripts';
import { createHeadTheme } from '../head3d/theme';
import type { HeadConfig } from '../head3d/config';
import { skullModel } from './assets';

export { skullModel } from './assets';
export type { HeadState as SkullState } from '../head3d/state';

export const SKULL_SCRIPTS = HEAD_SCRIPTS;

const config: HeadConfig = {
  kind: 'skull',
  model: skullModel,
  light: [-0.58, 0.3, 0.76],
  diffuse: 0.8,
  ambient: 0.1,
  rim: 0.3,
  spec: 0.12,
  fillGain: 0.3,
  contrast: 0.7,
  gamma: 1.6,
  scale: 0.95,
  aoStrength: 1,
  offsetY: 0,
  tilt: 0.06,
  embers: [
    [-10, 0.5, 18.5],
    [11.5, 0.5, 18.5],
  ],
  yawMax: 0.61,
  pitchMax: 0.35,
  omega: 28,
  swayYaw: 0.32,
  swayPitch: 0.09,
  eyeReach: [4.4, 3],
  eyeScale: 1,
  eyeGlow: 1,
  blink: false,
  jawMax: 0.42,
};

/** A human skull that turns to look at the cursor, with embers in its sockets and a chattering jaw. */
export const skullTheme = createHeadTheme(
  'skull',
  'Skull',
  ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  config,
);
