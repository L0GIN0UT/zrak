import { hash4, mix32, rand4 } from '../math';
import type { HeadModel } from './model';

/**
 * Hairline fractures live in the model's own coordinates: a 3D Voronoi edge field, thinned into
 * sparse branches, grown from each impact point. Up to `MAX_IMPACTS` impacts accumulate; the oldest
 * is replaced by the next one. The network is computed within a work budget per step.
 */
export const CRACK_REACH = 26;
export const MAX_IMPACTS = 4;
/** Cell size of the network (rows). */
const CELL = 10.5;
/** Strength of the domain warp that bends the straight cell edges (rows). */
const WARP = 1.4;
const WARP_FREQ = 0.3;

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

/** Starts the fractures of an impact at the model point (ox, oy, oz) in `slot` (no per-point work yet). */
export function startCrack(
  f: CrackField,
  slot: number,
  seed: number,
  time: number,
  ox: number,
  oy: number,
  oz: number,
): void {
  const base = slot * f.n;
  f.d.fill(-1, base, base + f.n);
  f.e.fill(-1, base, base + f.n);
  f.t0[slot] = time;
  f.seed[slot] = seed >>> 0;
  f.next[slot] = 0;
  f.origin[slot * 3] = ox;
  f.origin[slot * 3 + 1] = oy;
  f.origin[slot * 3 + 2] = oz;
  f.live = true;
}

/** Work limits of one simulation step: expensive network evaluations and points scanned. */
const EVAL_BUDGET = 140;
const SCAN_BUDGET = 2400;
const REACH2 = CRACK_REACH * CRACK_REACH;

/**
 * Spreads the work of the growing networks over steps: each step scans a slice of the points,
 * measures their distance from the impact and evaluates the network for those within reach.
 */
export function stepCrack(f: CrackField, m: HeadModel): void {
  let evals = 0;
  let scanned = 0;
  for (let slot = 0; slot < MAX_IMPACTS && evals < EVAL_BUDGET && scanned < SCAN_BUDGET; slot++) {
    let i = f.next[slot] as number;
    if (i >= f.n) continue;
    const seed = f.seed[slot] as number;
    const base = slot * f.n;
    const ox = f.origin[slot * 3] as number;
    const oy = f.origin[slot * 3 + 1] as number;
    const oz = f.origin[slot * 3 + 2] as number;
    const ph = rand4(0, 0, seed, 60) * 6.283;
    const ph2 = rand4(1, 0, seed, 60) * 6.283;
    const ph3 = rand4(2, 0, seed, 60) * 6.283;
    while (i < f.n && evals < EVAL_BUDGET && scanned < SCAN_BUDGET) {
      scanned++;
      const x = m.px[i] as number;
      const y = m.py[i] as number;
      const z = m.pz[i] as number;
      const dx = x - ox;
      const dy = y - oy;
      const dz = z - oz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > REACH2) {
        i++;
        continue;
      }
      evals++;
      const dist = Math.sqrt(d2);
      f.d[base + i] = dist;
      f.j[base + i] = rand4(i, 0, seed, 61);
      f.e[base + i] = edgeDistance(x, y, z, seed, ph, ph2, ph3, dist);
      i++;
    }
    f.next[slot] = i;
  }
}

/** F2 - F1 of the warped 3D Voronoi network at a point, thinned into sparse branches. */
function edgeDistance(
  x: number,
  y: number,
  z: number,
  seed: number,
  ph: number,
  ph2: number,
  ph3: number,
  dist: number,
): number {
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
        const sx = (gx + ((h & 1023) + 0.5) / 1024) * CELL - wx;
        const sy = (gy + (((h >>> 10) & 1023) + 0.5) / 1024) * CELL - wy;
        const sz = (gz + (((h >>> 20) & 1023) + 0.5) / 1024) * CELL - wz;
        const dd = sx * sx + sy * sy + sz * sz;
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
  return keep > 0 ? Math.sqrt(f2) - Math.sqrt(f1) : 9;
}
