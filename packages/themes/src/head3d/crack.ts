import { hash4, mix32, rand4 } from '../math';
import type { HeadModel } from './model';

/**
 * Hairline fractures live in the model's own coordinates: a 3D Voronoi edge field, thinned into
 * sparse branches, grown from each impact point. Up to `MAX_IMPACTS` impacts accumulate; the oldest
 * is replaced by the next one. The network is computed in chunks over several steps.
 */
export const CRACK_REACH = 26;
export const MAX_IMPACTS = 4;
/** Cell size of the network (rows). */
const CELL = 10.5;
/** Strength of the domain warp that bends the straight cell edges (rows). */
const WARP = 1.4;
const WARP_FREQ = 0.3;
/** Points of the network computed per simulation step. */
const CHUNK = 1500;

export interface CrackField {
  readonly n: number;
  /** Per impact slot (slot * n + point): distance from the impact (rows), -1 beyond the reach. */
  readonly d: Float32Array;
  /** Distance to the nearest cell edge, F2 - F1 (rows; 0 on an edge); -1 until computed; large when thinned out. */
  readonly e: Float32Array;
  /** Static random 0..1 (healing order). */
  readonly j: Float32Array;
  /** Time of each impact (seconds, -1 = slot unused) and the network seed and progress. */
  readonly t0: Float64Array;
  readonly seed: Uint32Array;
  readonly next: Int32Array;
  /** Impact point (model coordinates) of each slot. */
  readonly origin: Float32Array;
  live: boolean;
}

export function createCrackField(n: number): CrackField {
  return {
    n,
    d: new Float32Array(n * MAX_IMPACTS).fill(-1),
    e: new Float32Array(n * MAX_IMPACTS).fill(-1),
    j: new Float32Array(n * MAX_IMPACTS),
    t0: new Float64Array(MAX_IMPACTS).fill(-1),
    seed: new Uint32Array(MAX_IMPACTS),
    next: new Int32Array(MAX_IMPACTS).fill(1 << 30),
    origin: new Float32Array(MAX_IMPACTS * 3),
    live: false,
  };
}

/** Starts the fractures of an impact at the model point (ox, oy, oz) in `slot`. */
export function startCrack(
  f: CrackField,
  m: HeadModel,
  slot: number,
  seed: number,
  time: number,
  ox: number,
  oy: number,
  oz: number,
): void {
  const base = slot * f.n;
  for (let i = 0; i < f.n; i++) {
    const d = Math.hypot(
      (m.px[i] as number) - ox,
      (m.py[i] as number) - oy,
      (m.pz[i] as number) - oz,
    );
    if (d > CRACK_REACH) {
      f.d[base + i] = -1;
    } else {
      f.d[base + i] = d;
      f.j[base + i] = rand4(i, 0, seed, 61);
    }
    f.e[base + i] = -1;
  }
  f.t0[slot] = time;
  f.seed[slot] = seed >>> 0;
  f.next[slot] = 0;
  f.origin[slot * 3] = ox;
  f.origin[slot * 3 + 1] = oy;
  f.origin[slot * 3 + 2] = oz;
  f.live = true;
}

/** Computes the next chunk of every growing network. */
export function stepCrack(f: CrackField, m: HeadModel): void {
  for (let slot = 0; slot < MAX_IMPACTS; slot++) {
    const from = f.next[slot] as number;
    if (from >= f.n) continue;
    const to = Math.min(f.n, from + CHUNK);
    const seed = f.seed[slot] as number;
    const base = slot * f.n;
    const ph = rand4(0, 0, seed, 60) * 6.283;
    const ph2 = rand4(1, 0, seed, 60) * 6.283;
    const ph3 = rand4(2, 0, seed, 60) * 6.283;
    for (let i = from; i < to; i++) {
      const dist = f.d[base + i] as number;
      if (dist < 0) continue;
      const x = m.px[i] as number;
      const y = m.py[i] as number;
      const z = m.pz[i] as number;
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
      // thin the network into sparse branches: a smooth mask removes whole stretches, more so
      // the farther from the impact
      const mask =
        0.5 +
        0.5 * Math.sin(x * 0.23 + ph) * Math.sin(y * 0.19 + ph2) * Math.sin(z * 0.21 + ph3) * 1.6 +
        0.25 * Math.sin((x + y - z) * 0.11 + ph3);
      const keep = mask - 0.2 * (dist / CRACK_REACH) - 0.3;
      f.e[base + i] = keep > 0 ? f2 - f1 : 9;
    }
    f.next[slot] = to;
  }
}
