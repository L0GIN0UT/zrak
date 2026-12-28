/**
 * The cocoon: one thick body along one Catmull-Rom curve. From the front it shows as four sections
 * side by side (two outer humps, the inner loop the head rests on and the coil across the bottom);
 * what joins them runs outside the frame or behind. Everything but the positions is written into
 * the pool once; a frame only swells the sections (breathing) and draws them together (anger).
 */

import { lerp } from '../math';
import { COILS, type Pool } from './pool';

const HUMP_R = 0;
const BOTTOM = 1;
const HUMP_L = 2;
const INNER = 3;

/** x, y, z, radius and section of each control point, from one end of the body to the other. */
const PATH: readonly number[] = [
  // the big near hump on the right, from behind the top of the frame down
  74,
  50,
  -36,
  13,
  HUMP_R,
  62,
  22,
  -14,
  16,
  HUMP_R,
  47,
  13,
  0,
  21,
  HUMP_R,
  38,
  -5,
  2,
  23,
  HUMP_R,
  41,
  -23,
  -3,
  20,
  HUMP_R,
  // the coil across the bottom, falling to the left
  31,
  -30,
  -2,
  12,
  BOTTOM,
  10,
  -33,
  2,
  12.5,
  BOTTOM,
  -15,
  -37,
  0,
  12,
  BOTTOM,
  -46,
  -42,
  -10,
  11,
  BOTTOM,
  -84,
  -46,
  -24,
  11,
  BOTTOM,
  // round outside the frame into the smaller hump on the left, which sits higher
  -84,
  -54,
  -20,
  14,
  HUMP_L,
  -58,
  -34,
  -12,
  15,
  HUMP_L,
  -47,
  -12,
  -7,
  16.5,
  HUMP_L,
  -44,
  8,
  -6,
  17.5,
  HUMP_L,
  -52,
  27,
  -8,
  16,
  HUMP_L,
  -66,
  36,
  -18,
  13,
  HUMP_L,
  // over the top, out of sight, and down the right side of the inner loop, narrow and tall
  -66,
  56,
  -36,
  11,
  INNER,
  -34,
  60,
  -34,
  11,
  INNER,
  8,
  56,
  -36,
  10,
  INNER,
  22,
  38,
  -12,
  9.5,
  INNER,
  21,
  19,
  3,
  10,
  INNER,
  19,
  1,
  8,
  10.5,
  INNER,
  15,
  -15,
  10,
  11,
  INNER,
  4,
  -22,
  10,
  11,
  INNER,
  // up its wider, lower left side
  -10,
  -19,
  10,
  13,
  INNER,
  -16,
  -6,
  8,
  13.5,
  INNER,
  -17,
  9,
  3,
  13,
  INNER,
  // the neck, narrower than the head, turning back to it
  -12,
  26,
  -5,
  9,
  INNER,
  -2,
  34,
  -3,
  7,
  INNER,
  3,
  30,
  2,
  6.5,
  INNER,
];
const STRIDE = 5;

const RING_STEP = 1.05;
const ARC_STEP = 1.22;
const DENSE_PER = 24;
/** Arc around the body that can face the viewer. */
const FROM = -0.08 * Math.PI;
const SPAN = 1.16 * Math.PI;
/** Half the design frame, past which a ring is never seen. */
const HALF_W = 60;
const HALF_H = 39;

export interface CoilMesh {
  readonly count: number;
  /** Centre line and radius of each point's ring; the unit normal. */
  readonly centre: Float32Array;
  readonly normal: Float32Array;
  readonly radius: Float32Array;
  /** u, v, du/dx, du/dy, dv/dx, dv/dy. */
  readonly surface: Float32Array;
  readonly coil: Uint8Array;
}

function catmull(seg: number, t: number, field: number): number {
  const last = PATH.length / STRIDE - 1;
  const at = (i: number): number => PATH[Math.max(0, Math.min(last, i)) * STRIDE + field] as number;
  const a = at(seg - 1);
  const b = at(seg);
  const c = at(seg + 1);
  const d = at(seg + 2);
  return (
    0.5 *
    (2 * b +
      (c - a) * t +
      (2 * a - 5 * b + 4 * c - d) * t * t +
      (3 * b - a - 3 * c + d) * t * t * t)
  );
}

interface Sample {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly r: number;
  readonly s: number;
  readonly id: number;
}

function sampleCurve(): Sample[] {
  const segments = PATH.length / STRIDE - 1;
  const out: Sample[] = [];
  let length = 0;
  for (let i = 0; i <= segments * DENSE_PER; i++) {
    const seg = Math.min(segments - 1, Math.floor(i / DENSE_PER));
    const t = i / DENSE_PER - seg;
    const x = catmull(seg, t, 0);
    const y = catmull(seg, t, 1);
    const z = catmull(seg, t, 2);
    const last = out[out.length - 1];
    if (last) length += Math.hypot(x - last.x, y - last.y, z - last.z);
    const r = catmull(seg, t, 3);
    out.push({ x, y, z, r, s: length, id: PATH[seg * STRIDE + 4] as number });
  }
  return out;
}

function buildMesh(): CoilMesh {
  const centre: number[] = [];
  const normal: number[] = [];
  const radius: number[] = [];
  const surface: number[] = [];
  const coil: number[] = [];
  const dense = sampleCurve();
  const length = dense[dense.length - 1]!.s;
  let at = 0;
  for (let s = 0; s <= length; s += RING_STEP) {
    while (at < dense.length - 2 && dense[at + 1]!.s < s) at++;
    const a = dense[at]!;
    const b = dense[at + 1]!;
    const m = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
    const x = lerp(a.x, b.x, m);
    const y = lerp(a.y, b.y, m);
    const z = lerp(a.z, b.z, m);
    const r = lerp(a.r, b.r, m);
    if (Math.abs(x) > HALF_W + r || Math.abs(y) > HALF_H + r) continue;
    const il = 1 / (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) || 1);
    const tx = (b.x - a.x) * il;
    const ty = (b.y - a.y) * il;
    const tz = (b.z - a.z) * il;
    // in-plane normal N and B = T x N, turned to lean toward the viewer
    const ip = 1 / (Math.hypot(tx, ty) || 1);
    const ax = -ty * ip;
    const ay = tx * ip;
    const bx = -tz * ay;
    const by = tz * ax;
    const bz = tx * ay - ty * ax;
    const steps = Math.ceil((SPAN * r) / ARC_STEP);
    for (let k = 0; k <= steps; k++) {
      const angle = FROM + (SPAN * k) / steps;
      const c = Math.cos(angle);
      const sn = Math.sin(angle);
      centre.push(x, y, z);
      normal.push(ax * c + bx * sn, ay * c + by * sn, bz * sn);
      radius.push(r);
      // moving across the body on screen turns the angle, faster near the silhouette
      const across = -1 / Math.max(0.4, sn);
      surface.push(s, (angle - Math.PI / 2) * r, tx, ty, ax * across, ay * across);
      coil.push(a.id);
    }
  }
  return {
    count: coil.length,
    centre: Float32Array.from(centre),
    normal: Float32Array.from(normal),
    radius: Float32Array.from(radius),
    surface: Float32Array.from(surface),
    coil: Uint8Array.from(coil),
  };
}

/** Built once and never written again. */
export const COIL_MESH: CoilMesh = buildMesh();

/** Writes what never changes about the body into the first `COIL_MESH.count` points. */
export function initCoils(pool: Pool): void {
  const { count, normal, surface, coil } = COIL_MESH;
  for (let i = 0; i < count; i++) {
    pool.nx[i] = normal[i * 3] as number;
    pool.ny[i] = normal[i * 3 + 1] as number;
    pool.nz[i] = normal[i * 3 + 2] as number;
    pool.face[i] = normal[i * 3 + 2] as number;
    pool.u[i] = surface[i * 6] as number;
    pool.v[i] = surface[i * 6 + 1] as number;
    pool.ux[i] = surface[i * 6 + 2] as number;
    pool.uy[i] = surface[i * 6 + 3] as number;
    pool.vx[i] = surface[i * 6 + 4] as number;
    pool.vy[i] = surface[i * 6 + 5] as number;
    pool.mat[i] = coil[i] as number;
  }
}

/** Per section: the swelling of its radius, its rise and how far it is drawn to the middle. */
export interface CoilMotion {
  readonly swell: Float64Array;
  readonly rise: Float64Array;
  readonly pinch: Float64Array;
}

export function createCoilMotion(): CoilMotion {
  return {
    swell: new Float64Array(COILS).fill(1),
    rise: new Float64Array(COILS),
    pinch: new Float64Array(COILS),
  };
}

export function placeCoils(motion: CoilMotion, pool: Pool): void {
  const { count, centre, normal, radius, coil } = COIL_MESH;
  const { swell, rise, pinch } = motion;
  const { x, y, z } = pool;
  for (let i = 0; i < count; i++) {
    const id = coil[i] as number;
    const r = (radius[i] as number) * (swell[id] as number);
    const o = i * 3;
    x[i] = (centre[o] as number) * (1 - (pinch[id] as number)) + (normal[o] as number) * r;
    y[i] = (centre[o + 1] as number) + (rise[id] as number) + (normal[o + 1] as number) * r;
    z[i] = (centre[o + 2] as number) + (normal[o + 2] as number) * r;
  }
}
