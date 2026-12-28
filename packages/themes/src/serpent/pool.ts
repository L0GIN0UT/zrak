/**
 * The point pool of a frame: the splat renderer's fields plus what the composition needs to lay
 * scales and features on the surface (material, surface coordinates and their screen directions).
 */

import type { NormalPoints } from '../common/splat3d';

/** Materials 0 .. COILS - 1 are the sections of the body. */
export const COILS = 4;
export const MAT_HEAD = 4;
export const MAT_JAW = 5;

export const CAPACITY = 36000;

export interface Pool extends NormalPoints {
  readonly mat: Uint8Array;
  /** Surface coordinates: along the body (or head) and around it. */
  readonly u: Float32Array;
  readonly v: Float32Array;
  /** Screen-plane change of `u` per unit of x and y. */
  readonly ux: Float32Array;
  readonly uy: Float32Array;
  /** The same for `v`. */
  readonly vx: Float32Array;
  readonly vy: Float32Array;
}

export function createPool(): Pool {
  const f = (): Float32Array => new Float32Array(CAPACITY);
  return {
    x: f(),
    y: f(),
    z: f(),
    face: f(),
    // no shadow map: the theme shades its cells itself
    lit: new Float32Array(CAPACITY).fill(-1),
    ao: f(),
    nx: f(),
    ny: f(),
    nz: f(),
    mat: new Uint8Array(CAPACITY),
    u: f(),
    v: f(),
    ux: f(),
    uy: f(),
    vx: f(),
    vy: f(),
  };
}
