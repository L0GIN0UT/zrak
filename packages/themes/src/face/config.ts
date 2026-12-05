import type { FaceAssets } from './assets';

/** What differs between the two heads (the behaviour switches on `kind`). */
export interface FaceConfig {
  readonly kind: 'skull' | 'statue';
  /** The decoded layers of the subject (memoised by the subject module). */
  readonly assets: () => FaceAssets;
  /** Ambient light of the relighting model (the share of the lit tone every cell keeps). */
  readonly ambient: number;
  /** Light direction: pointer gain (x, y), the height of the light above the face, rest bias. */
  readonly lightGain: readonly [number, number];
  readonly lightZ: number;
  readonly restBias: number;
  /** Detail ratio limits: negative values invert the modelling when the light is on the far side. */
  readonly detailMin: number;
  readonly detailMax: number;
  /** Light from the far side shows the mirrored picture (a frontal head only). */
  readonly mirror: boolean;
  /** Socket hollow (0..1): how much of the picture around the eye centre is darkened for the glow. */
  readonly hollow: number;
  /** Ember core width (share of the socket half width) and halo width (multiple of the core). */
  readonly emberSigma: number;
  /** Moving part: largest drop in rows at the jaw, and how it reacts. */
  readonly jawMax: number;
}

export const FACE_STEP = 1 / 120;
