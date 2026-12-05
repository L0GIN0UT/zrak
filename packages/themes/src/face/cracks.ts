import { TAU, rand4 } from '../math';

/**
 * Seeded crack networks for the statue: random-walk rays with forks, in layer cells, each point
 * carrying its path distance from the origin so that a front can race along the paths. The
 * buffers are allocated once; `growCracks` refills them in place.
 */
export const CRACK_CAP = 1100;
/** Ray length range and fork chance per step, child length range (steps). */
const RAY_LEN: readonly [number, number] = [26, 52];
const FORK_CHANCE = 0.06;
const CHILD_LEN: readonly [number, number] = [8, 20];
/** Cell width / height: a step is isotropic in the picture, so x runs 1 / ASPECT cells per row. */
const ASPECT = 0.7;
/** Largest path distance a crack gets (steps); a point never exceeds it. */
export const CRACK_REACH = 64;

export interface CrackSet {
  n: number;
  /** Longest path distance in the set (steps), for normalising. */
  reach: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly d: Float32Array;
  /** Static jitter per point, 0..1. */
  readonly j: Float32Array;
}

export function createCrackSet(): CrackSet {
  return {
    n: 0,
    reach: 1,
    x: new Float32Array(CRACK_CAP),
    y: new Float32Array(CRACK_CAP),
    d: new Float32Array(CRACK_CAP),
    j: new Float32Array(CRACK_CAP),
  };
}

/** Walks one path; returns nothing, appends to the set. Stops at the cap or where `body` is thin. */
function walk(
  set: CrackSet,
  seed: number,
  salt: number,
  x0: number,
  y0: number,
  angle0: number,
  len: number,
  d0: number,
  depth: number,
  body: Float32Array,
  cols: number,
  rows: number,
): void {
  let x = x0;
  let y = y0;
  let a = angle0;
  for (let step = 0; step < len && set.n < CRACK_CAP; step++) {
    a += (rand4(step, salt, seed, 1) - 0.5) * 0.75;
    x += Math.cos(a) / ASPECT;
    y += Math.sin(a);
    const c = Math.round(x);
    const r = Math.round(y);
    if (c < 0 || r < 0 || c >= cols || r >= rows) return;
    if ((body[r * cols + c] as number) < 0.3) return;
    const i = set.n++;
    const d = d0 + step + 1;
    set.x[i] = x;
    set.y[i] = y;
    set.d[i] = d;
    set.j[i] = rand4(i, salt, seed, 2);
    if (d > set.reach) set.reach = d;
    if (depth < 2 && rand4(step, salt, seed, 3) < FORK_CHANCE) {
      const side = rand4(step, salt, seed, 4) < 0.5 ? -1 : 1;
      const childLen = CHILD_LEN[0] + rand4(step, salt, seed, 5) * (CHILD_LEN[1] - CHILD_LEN[0]);
      walk(
        set,
        seed,
        salt * 7 + step + 1,
        x,
        y,
        a + side * (0.5 + rand4(step, salt, seed, 6) * 0.6),
        Math.floor(childLen),
        d,
        depth + 1,
        body,
        cols,
        rows,
      );
    }
  }
}

/** Refills `set` with `rays` rays from (ox, oy) (layer cells); `lengthScale` shortens them. */
export function growCracks(
  set: CrackSet,
  seed: number,
  ox: number,
  oy: number,
  rays: number,
  lengthScale: number,
  body: Float32Array,
  cols: number,
  rows: number,
): void {
  set.n = 0;
  set.reach = 1;
  const base = rand4(0, 0, seed, 7) * TAU;
  for (let k = 0; k < rays; k++) {
    const angle = base + (k / rays) * TAU + (rand4(k, 1, seed, 8) - 0.5) * 0.7;
    const len = (RAY_LEN[0] + rand4(k, 2, seed, 9) * (RAY_LEN[1] - RAY_LEN[0])) * lengthScale;
    walk(set, seed, k + 1, ox, oy, angle, Math.floor(len), 0, 0, body, cols, rows);
  }
}
