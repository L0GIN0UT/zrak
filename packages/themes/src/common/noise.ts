import { rand4 } from '../math';

/** A seeded, tileable value-noise lattice (`size` x `size` values in 0..1); `size` is a power of two. */
export function buildLattice(seed: number, channel: number, size: number): Float32Array {
  const t = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) t[y * size + x] = rand4(x, y, seed, channel);
  }
  return t;
}

/** Smooth 2D value noise 0..1 from the lattice; wraps every `size` units. Pure and allocation free. */
export function lattice(tbl: Float32Array, size: number, x: number, y: number): number {
  const mask = size - 1;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let fx = x - xi;
  let fy = y - yi;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const x0 = xi & mask;
  const x1 = (xi + 1) & mask;
  const y0 = (yi & mask) * size;
  const y1 = ((yi + 1) & mask) * size;
  const a = tbl[y0 + x0] as number;
  const b = tbl[y0 + x1] as number;
  const c = tbl[y1 + x0] as number;
  const d = tbl[y1 + x1] as number;
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
