import { FACE_SCRIPTS } from '../face/scripts';
import { createFaceTheme } from '../face/theme';
import type { FaceConfig } from '../face/config';
import { statueAssets } from './assets';

export { statueAssets } from './assets';
export type { FaceState as StatueState } from '../face/state';

export const STATUE_SCRIPTS = FACE_SCRIPTS;

const config: FaceConfig = {
  kind: 'statue',
  assets: statueAssets,
  ambient: 0.4,
  lightGain: [1.0, 0.85],
  lightZ: 0.62,
  restBias: 0.8,
  detailMin: -0.5,
  detailMax: 1.5,
  mirror: true,
  hollow: 0.9,
  emberSigma: 0.5,
  jawMax: 0.9,
};

/** A classical marble head, relit by the cursor, with a living ember in each eye. */
export const statueTheme = createFaceTheme('statue', 'Статуя', config);
