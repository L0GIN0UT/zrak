import { hash4, mix32, rand4 } from '../math';
import type { HeadModel } from './model';

/** Cracks live in the model's own coordinates: a 3D Voronoi edge field, grown from the impact point. */
export const CRACK_REACH = 36;
/** Cell size of the network (rows). */
const CELL = 9.5;
/** Strength of the domain warp that bends the straight cell edges (rows). */
const WARP = 1.6;
const WARP_FREQ = 0.32;

export interface CrackField {
  /** Distance of each point from the impact (rows), or -1 beyond the reach. */
  readonly d: Float32Array;
  /** Distance to the nearest cell edge, as F2 - F1 (rows; 0 on an edge). */
  readonly e: Float32Array;
  /** Static random 0..1 per point (healing order). */
  readonly j: Float32Array;
  live: boolean;
}

export function createCrackField(n: number): CrackField {
  return {
    d: new Float32Array(n).fill(-1),
    e: new Float32Array(n),
    j: new Float32Array(n),
    live: false,
  };
}

/** Fills the field for a click at the model point (ox, oy, oz). */
export function growCrackField(
  f: CrackField,
  m: HeadModel,
  seed: number,
  ox: number,
  oy: number,
  oz: number,
): void {
  const ph = rand4(0, 0, seed, 60) * 6.283;
  const ph2 = rand4(1, 0, seed, 60) * 6.283;
  for (let i = 0; i < m.n; i++) {
    const x = m.px[i] as number;
    const y = m.py[i] as number;
    const z = m.pz[i] as number;
    const d = Math.hypot(x - ox, y - oy, z - oz);
    if (d > CRACK_REACH) {
      f.d[i] = -1;
      continue;
    }
    f.d[i] = d;
    f.j[i] = rand4(i, 0, seed, 61);
    const wx = x + WARP * Math.sin(y * WARP_FREQ + ph);
    const wy = y + WARP * Math.sin(z * WARP_FREQ + ph2);
    const wz = z + WARP * Math.sin(x * WARP_FREQ + ph + ph2);
    const cx = Math.floor(wx / CELL);
    const cy = Math.floor(wy / CELL);
    const cz = Math.floor(wz / CELL);
    let f1 = 1e9;
    let f2 = 1e9;
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        for (let c = -1; c <= 1; c++) {
          const gx = cx + a;
          const gy = cy + b;
          const gz = cz + c;
          const h = hash4(gx, gy, seed, mix32(gz + 977));
          const sx = (gx + ((h & 1023) + 0.5) / 1024) * CELL;
          const sy = (gy + (((h >>> 10) & 1023) + 0.5) / 1024) * CELL;
          const sz = (gz + (((h >>> 20) & 1023) + 0.5) / 1024) * CELL;
          const dd = Math.hypot(wx - sx, wy - sy, wz - sz);
          if (dd < f1) {
            f2 = f1;
            f1 = dd;
          } else if (dd < f2) f2 = dd;
        }
      }
    }
    f.e[i] = f2 - f1;
  }
  f.live = true;
}
