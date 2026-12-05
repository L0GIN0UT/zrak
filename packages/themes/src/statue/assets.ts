import { decodeFace, type FaceAssets } from '../face/assets';
import { BODY_B64, FACE_COLS, FACE_META, FACE_ROWS, JAW_B64, TONE_B64 } from './assets.generated';

let cached: FaceAssets | null = null;

/** The decoded layers of the statue (built on first use and shared; never written to). */
export function statueAssets(): FaceAssets {
  cached ??= decodeFace(FACE_COLS, FACE_ROWS, FACE_META, TONE_B64, BODY_B64, JAW_B64);
  return cached;
}
