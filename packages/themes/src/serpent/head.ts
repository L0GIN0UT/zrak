/**
 * The python head in its own frame: x toward the snout (-19 .. 19), y up, z to the side. The skull
 * and the lower jaw are static meshes split at the mouth line and turn about the hinge; the pose
 * turns the whole head so that it looks at the viewer from above.
 */

import { clamp01, lerp } from '../math';
import { MAT_HEAD, MAT_JAW, type Pool } from './pool';

const BACK = -19;
export const SNOUT = 19;
export const HINGE_X = -13;
export const MOUTH_Y = -1.5;

/**
 * x, height above the mouth line, depth below it, half width: a python from above, narrow at the
 * neck, widest at the back of the jaws behind the eyes, running to a blunt squared snout.
 */
const PROFILE: readonly number[] = [
  -19, 4.6, 4.6, 5.2, -15, 6.6, 6, 9.4, -10, 7.4, 6.2, 12.6, -4, 7.4, 5.6, 11.6, 3, 7, 4.8, 8.8, 9,
  6, 4.2, 6.6, 14, 5.4, 3.8, 5.6, 17.5, 4.8, 3.2, 5.2, 19, 3.2, 2.2, 4.4,
];
const STRIDE = 4;

/** The eyes: place along the head and the angle from the top of the skull. */
export const EYE_X = 3;
export const EYE_ANGLE = 1.12;
export const EYE_R = 2.5;

/** Profile value `column` (1 top, 2 bottom, 3 half width) at `x`. */
export function profileAt(x: number, column: number): number {
  let i = STRIDE;
  while (i < PROFILE.length - STRIDE && (PROFILE[i] as number) < x) i += STRIDE;
  const a = PROFILE[i - STRIDE] as number;
  const b = PROFILE[i] as number;
  return lerp(
    PROFILE[i - STRIDE + column] as number,
    PROFILE[i + column] as number,
    clamp01((x - a) / (b - a)),
  );
}

export interface HeadMesh {
  readonly count: number;
  /** Points from here on belong to the lower jaw. */
  readonly jawFrom: number;
  /** x, y, z, nx, ny, nz, u, v per point. */
  readonly data: Float32Array;
  readonly mat: Uint8Array;
}

const DX = 0.65;
const AROUND = 52;
/** `v` runs from 0 on the midline to this at the edge of the head, evenly across it. */
export const LIP_V = 13;

function buildMesh(): HeadMesh {
  const data: number[] = [];
  const mat: number[] = [];
  const push = (values: readonly number[], m: number): void => {
    const [x, y, z, nx, ny, nz, u, v] = values as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const il = 1 / (Math.hypot(nx, ny, nz) || 1);
    data.push(x, y, z, nx * il, ny * il, nz * il, u, v);
    mat.push(m);
  };
  // `up` = +1 the skull, -1 the lower jaw
  const half = (up: number, column: number): void => {
    const skin = up > 0 ? MAT_HEAD : MAT_JAW;
    for (let x = BACK; x <= SNOUT + 1e-6; x += DX) {
      const h = profileAt(x, column);
      const w = profileAt(x, 3) * (up > 0 ? 1 : 0.9);
      const dh = profileAt(x + 0.5, column) - profileAt(x - 0.5, column);
      const dw = profileAt(x + 0.5, 3) - profileAt(x - 0.5, 3);
      for (let k = 0; k <= AROUND; k++) {
        const a = -Math.PI / 2 + (Math.PI * k) / AROUND;
        const s = Math.sin(a);
        const c = Math.max(0, Math.cos(a));
        // a flat crown and steep sides: the broad head of a python
        const y = MOUTH_Y + up * h * Math.pow(c, 0.6);
        const z = w * Math.sign(s) * Math.pow(Math.abs(s), 0.8);
        const nx = -(dh * c * c) / Math.max(1, h) - (dw * s * s) / Math.max(1, w);
        const ny = (up * c) / Math.max(1, h);
        const across = (z / Math.max(1, w)) * LIP_V;
        push([x, y, z, nx, ny, s / Math.max(1, w), x, across], skin);
      }
    }
    // the blunt end of the snout
    const h = profileAt(SNOUT, column);
    const w = profileAt(SNOUT, 3);
    for (let j = 0; j <= 4; j++)
      for (let k = -6; k <= 6; k++) {
        const y = MOUTH_Y + (up * h * j) / 4.4;
        const z = (w * k) / 6.6;
        push([SNOUT + 0.3, y, z, 1, up * 0.3, z / w, SNOUT + 0.3, (k / 6) * 5], skin);
      }
  };
  half(1, 1);
  const jawFrom = mat.length;
  half(-1, 2);
  return { count: mat.length, jawFrom, data: Float32Array.from(data), mat: Uint8Array.from(mat) };
}

/** Built once and never written again. */
export const HEAD_MESH: HeadMesh = buildMesh();

export interface HeadPose {
  /** Columns of the rotation (forward, up, side), then the centre, then the scale. */
  readonly m: Float64Array;
  /** Opening of the lower and of the upper jaw, radians. */
  jawDown: number;
  jawUp: number;
  /** 0..1 how far the tongue is out, and the phase of its flicker. */
  tongue: number;
  tonguePhase: number;
}

export function createHeadPose(): HeadPose {
  return { m: new Float64Array(13), jawDown: 0, jawUp: 0, tongue: 0, tonguePhase: 0 };
}

/** Looks at the viewer; `yaw` turns to the viewer's right, `pitch` puts the nose down. */
export function setHeadPose(
  pose: HeadPose,
  yaw: number,
  pitch: number,
  x: number,
  y: number,
  z: number,
  scale: number,
  roll: number,
): void {
  const m = pose.m;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  m[0] = sy * cp;
  m[1] = -sp;
  m[2] = cy * cp;
  m[3] = sy * sp;
  m[4] = cp;
  m[5] = cy * sp;
  m[6] = cy;
  m[7] = 0;
  m[8] = -sy;
  // tilted about the way it looks
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  for (let i = 3; i < 6; i++) {
    const up = m[i] as number;
    const side = m[i + 3] as number;
    m[i] = up * cr + side * sr;
    m[i + 3] = side * cr - up * sr;
  }
  m[9] = x;
  m[10] = y;
  m[11] = z;
  m[12] = scale;
}

/** The mesh points `from`..`to`, turned by `angle` about the hinge, into the pool from `at`. */
function emit(
  pool: Pool,
  m: Float64Array,
  from: number,
  to: number,
  at: number,
  angle: number,
): void {
  const { data, mat } = HEAD_MESH;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const hx = HINGE_X;
  const hy = MOUTH_Y;
  const f0 = m[0] as number;
  const f1 = m[1] as number;
  const f2 = m[2] as number;
  const u0 = m[3] as number;
  const u1 = m[4] as number;
  const u2 = m[5] as number;
  const s0 = m[6] as number;
  const s1 = m[7] as number;
  const s2 = m[8] as number;
  const k = m[12] as number;
  // screen directions of the surface coordinates: forward for u, sideways for v
  const fl = 1 / (k * Math.max(0.3, f0 * f0 + f1 * f1));
  const sl = 1 / (k * Math.max(0.3, s0 * s0 + s1 * s1));
  for (let i = from, n = at; i < to; i++, n++) {
    const o = i * 8;
    let x = data[o] as number;
    let y = data[o + 1] as number;
    const z = data[o + 2] as number;
    let nx = data[o + 3] as number;
    let ny = data[o + 4] as number;
    const nz = data[o + 5] as number;
    // what lies behind the hinge stays with the neck
    if (x > hx) {
      const px = x - hx;
      const py = y - hy;
      x = hx + px * c - py * s;
      y = hy + px * s + py * c;
      const t = nx * c - ny * s;
      ny = nx * s + ny * c;
      nx = t;
    }
    pool.x[n] = (m[9] as number) + k * (f0 * x + u0 * y + s0 * z);
    pool.y[n] = (m[10] as number) + k * (f1 * x + u1 * y + s1 * z);
    pool.z[n] = (m[11] as number) + k * (f2 * x + u2 * y + s2 * z);
    pool.nx[n] = f0 * nx + u0 * ny + s0 * nz;
    pool.ny[n] = f1 * nx + u1 * ny + s1 * nz;
    pool.nz[n] = f2 * nx + u2 * ny + s2 * nz;
    pool.face[n] = pool.nz[n] as number;
    pool.mat[n] = mat[i] as number;
    pool.u[n] = data[o + 6] as number;
    pool.v[n] = data[o + 7] as number;
    pool.ux[n] = f0 * fl;
    pool.uy[n] = f1 * fl;
    pool.vx[n] = s0 * sl;
    pool.vy[n] = s1 * sl;
  }
}

/** Writes the head into the pool from `from`; returns the next free index. */
export function buildHead(pool: Pool, pose: HeadPose, from: number): number {
  const { jawFrom, count } = HEAD_MESH;
  emit(pool, pose.m, 0, jawFrom, from, pose.jawUp);
  emit(pool, pose.m, jawFrom, count, from + jawFrom, -pose.jawDown);
  return from + count;
}
