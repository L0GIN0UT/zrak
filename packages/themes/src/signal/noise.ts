import { rand4 } from '../math';
import * as C from './constants';

const MASK = C.LAT - 1;

/** A seeded, tileable value-noise lattice (LAT x LAT values in 0..1). Built once per theme state. */
export function buildLattice(seed: number, channel: number): Float32Array {
  const t = new Float32Array(C.LAT * C.LAT);
  for (let y = 0; y < C.LAT; y++) {
    for (let x = 0; x < C.LAT; x++) t[y * C.LAT + x] = rand4(x, y, seed, channel);
  }
  return t;
}

/** Smooth 2D value noise 0..1 from the lattice; wraps every LAT units. Pure and allocation free. */
export function lattice(tbl: Float32Array, x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let fx = x - xi;
  let fy = y - yi;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const x0 = xi & MASK;
  const x1 = (xi + 1) & MASK;
  const y0 = (yi & MASK) * C.LAT;
  const y1 = ((yi + 1) & MASK) * C.LAT;
  const a = tbl[y0 + x0] as number;
  const b = tbl[y0 + x1] as number;
  const c = tbl[y1 + x0] as number;
  const d = tbl[y1 + x1] as number;
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
