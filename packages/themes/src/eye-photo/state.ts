import type { ThemeInput } from '../types';
import { createEye, updateEye, validStep, type EyeState } from '../eye/state';
import { photoAssets } from './assets';
import { createAmbient, updateAmbient, type AmbientState } from './ambient';
import { createReact, fireOnset, stepReact, type ReactState } from './react';

/**
 * The photo eye behaves exactly like the crimson eye (the same state machine, timings, click-only
 * rule and seeded tables): only what is drawn differs. The extra field caches the per-surface lid
 * tables of the picture layers.
 */
export interface PhotoState extends EyeState {
  photo: PhotoCache | null;
  /** Seeded schedule of the ambient glitch (sparse events while nothing happens). */
  ambient: AmbientState;
  /** Reactions to the sound level and the typing rate (neutral while both are 0). */
  react: ReactState;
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
  /**
   * Skin sampling per column (the horizontal part of the two diagonal taps, which depends on the
   * column only): 0 when the column's position is not a number (nothing is drawn there), the two
   * texel columns, the weight of the second and its complement. Index `2 * column + tap`.
   */
  readonly tapOk: Uint8Array;
  readonly tapX0: Int32Array;
  readonly tapX1: Int32Array;
  readonly tapFx: Float64Array;
  readonly tapOm: Float64Array;
  /** Closure weights of the top-left drag: per column and per row. */
  readonly wxCol: Float64Array;
  readonly rampRow: Float64Array;
  readonly wyRow: Float64Array;
}

export function createPhoto(seed: number): PhotoState {
  photoAssets(); // decoded here, not on the first frame
  const eye = createEye(seed);
  return { ...eye, photo: null, ambient: createAmbient(eye.seed), react: createReact() };
}

export function updatePhoto(s: PhotoState, input: ThemeInput, dt: number): void {
  if (!validStep(dt)) return;
  stepReact(s, s.react, s.ambient, input, dt);
  updateEye(s, input, dt);
  updateAmbient(s, s.ambient, dt);
  fireOnset(s, s.react, s.ambient);
}
