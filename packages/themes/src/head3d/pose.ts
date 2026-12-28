import type { HeadState } from './state';

/** Rotation matrix of the head (row-major): tilt/pitch about x, roll about z, yaw about y. */
export function buildMatrix(s: HeadState): void {
  const m = s.m;
  const cy = Math.cos(s.yaw + s.jolt);
  const sy = Math.sin(s.yaw + s.jolt);
  const cp = Math.cos(s.pitch + s.cfg.tilt);
  const sp = Math.sin(s.pitch + s.cfg.tilt);
  const cr = Math.cos(s.roll);
  const sr = Math.sin(s.roll);
  // A = Rz * Ry
  const a00 = cr * cy;
  const a01 = -sr;
  const a02 = cr * sy;
  const a10 = sr * cy;
  const a11 = cr;
  const a12 = sr * sy;
  const a20 = -sy;
  const a21 = 0;
  const a22 = cy;
  // M = Rx * A
  m[0] = a00;
  m[1] = a01;
  m[2] = a02;
  m[3] = cp * a10 - sp * a20;
  m[4] = cp * a11 - sp * a21;
  m[5] = cp * a12 - sp * a22;
  m[6] = sp * a10 + cp * a20;
  m[7] = sp * a11 + cp * a21;
  m[8] = sp * a12 + cp * a22;
}

/** Light direction in model space for the current pose (the transpose of the rotation applied to L). */
export function lightInModel(s: HeadState, lx: number, ly: number, lz: number): void {
  const m = s.m;
  s.lm[0] = (m[0] as number) * lx + (m[3] as number) * ly + (m[6] as number) * lz;
  s.lm[1] = (m[1] as number) * lx + (m[4] as number) * ly + (m[7] as number) * lz;
  s.lm[2] = (m[2] as number) * lx + (m[5] as number) * ly + (m[8] as number) * lz;
}

/**
 * Positions of every point in view space (jaw opened about its hinge first), the z of its view
 * normal (`wz`, for culling) and the dot of its normal with the light (`wl`, for the shadow map).
 */
export function transformPoints(s: HeadState): void {
  const md = s.model;
  const m = s.m;
  const m0 = m[0] as number;
  const m1 = m[1] as number;
  const m2 = m[2] as number;
  const m3 = m[3] as number;
  const m4 = m[4] as number;
  const m5 = m[5] as number;
  const m6 = m[6] as number;
  const m7 = m[7] as number;
  const m8 = m[8] as number;
  const lmx = s.lm[0] as number;
  const lmy = s.lm[1] as number;
  const lmz = s.lm[2] as number;
  const ja = s.jawAngle;
  const cj = Math.cos(ja);
  const sj = Math.sin(ja);
  s.jaw[0] = cj;
  s.jaw[1] = sj;
  const hy = md.hinge[1];
  const hz = md.hinge[2];
  const open = ja > 1e-4;
  for (let i = 0; i < md.n; i++) {
    const x = md.px[i] as number;
    let y = md.py[i] as number;
    let z = md.pz[i] as number;
    const nx = md.nx[i] as number;
    let ny = md.ny[i] as number;
    let nz = md.nz[i] as number;
    if (open && md.jaw[i] === 1) {
      const dy = y - hy;
      const dz = z - hz;
      y = hy + dy * cj - dz * sj;
      z = hz + dy * sj + dz * cj;
      const ty = ny * cj - nz * sj;
      nz = ny * sj + nz * cj;
      ny = ty;
      s.wl[i] = nx * lmx + ny * lmy + nz * lmz;
      s.wz[i] = m6 * nx + m7 * ny + m8 * nz;
    } else {
      s.wl[i] = nx * lmx + ny * lmy + nz * lmz;
      s.wz[i] = m6 * nx + m7 * ny + m8 * nz;
    }
    s.vx[i] = m0 * x + m1 * y + m2 * z;
    s.vy[i] = m3 * x + m4 * y + m5 * z;
    s.vz[i] = m6 * x + m7 * y + m8 * z;
  }
}

/**
 * View-space normal of point `i` into `out` at `at` (jaw points follow the opened jaw; call after
 * `transformPoints`).
 */
export function viewNormal(s: HeadState, i: number, out: Float64Array, at: number): void {
  const md = s.model;
  const m = s.m;
  const nx = md.nx[i] as number;
  let ny = md.ny[i] as number;
  let nz = md.nz[i] as number;
  if (s.jawAngle > 1e-4 && md.jaw[i] === 1) {
    const cj = s.jaw[0] as number;
    const sj = s.jaw[1] as number;
    const ty = ny * cj - nz * sj;
    nz = ny * sj + nz * cj;
    ny = ty;
  }
  out[at] = (m[0] as number) * nx + (m[1] as number) * ny + (m[2] as number) * nz;
  out[at + 1] = (m[3] as number) * nx + (m[4] as number) * ny + (m[5] as number) * nz;
  out[at + 2] = (m[6] as number) * nx + (m[7] as number) * ny + (m[8] as number) * nz;
}
