import { FACE_SCRIPTS } from '../face/scripts';
import { createFaceTheme } from '../face/theme';
import type { FaceConfig } from '../face/config';
import { skullAssets } from './assets';

export { skullAssets } from './assets';
export type { FaceState as SkullState } from '../face/state';

export const SKULL_SCRIPTS = FACE_SCRIPTS;

const config: FaceConfig = {
  kind: 'skull',
  assets: skullAssets,
  ambient: 0.4,
  lightGain: [1.0, 0.85],
  lightZ: 0.62,
  restBias: 0.8,
  detailMin: -0.5,
  detailMax: 1.5,
  mirror: false,
  hollow: 0,
  emberSigma: 0.4,
  jawMax: 3,
};

/** A human skull with a jaw that chatters, relit by the cursor, with embers in the sockets. */
export const skullTheme = createFaceTheme('skull', 'Череп', config);
