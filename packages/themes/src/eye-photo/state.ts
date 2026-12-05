import type { ThemeInput } from '../types';
import { createEye, updateEye, type EyeState } from '../eye/state';
import { createAmbient, updateAmbient, type AmbientState } from './ambient';

/**
 * The photo eye behaves exactly like the crimson eye (the same state machine, timings, click-only
 * rule and seeded tables): only what is drawn differs. The extra field caches the per-surface lid
 * tables of the picture layers.
 */
export interface PhotoState extends EyeState {
  photo: PhotoCache | null;
  /** Seeded schedule of the ambient glitch (sparse events while nothing happens). */
  ambient: AmbientState;
}

/** Per-surface data of the renderer; rebuilt when the eye tables are (new grid, seed or ramp). */
export interface PhotoCache {
  /** The `EyeTables` object these curves were filled for (identity check). */
  forTables: object;
  cols: number;
  rows: number;
  cellAspect: number;
  /** Widest lid gap over the columns (design rows). */
  maxGap: number;
  /** Per-column opening profile: lid gap / widest gap (0..1). */
  readonly profile: Float32Array;
}

export function createPhoto(seed: number): PhotoState {
  const eye = createEye(seed);
  return { ...eye, photo: null, ambient: createAmbient(eye.seed) };
}

export function updatePhoto(s: PhotoState, input: ThemeInput, dt: number): void {
  updateEye(s, input, dt);
  updateAmbient(s, s.ambient, dt);
}
