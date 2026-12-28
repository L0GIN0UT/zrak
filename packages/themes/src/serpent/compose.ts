/**
 * The frame: the point renderer gives coverage, depth, normals and light; this file lays the scale
 * lattice and the glowing marks on the coils, the plates on the head, and draws the eyes, fangs and
 * tongue.
 */

import type { MutableEffects } from '@asci/engine';
import { gradeCells } from '../common/mood';
import {
  clearSplat,
  createSplatScene,
  setView,
  splatPoints,
  type SplatScene,
} from '../common/splat3d';
import { buildPalette, ensureLut, writeCells } from '../common/splat3d-output';
import * as K from '../eye/constants';
import { TAU, clamp01, hash4, lerp, rand4 } from '../math';
import type { ThemeSurface } from '../types';
import { COIL_MESH, placeCoils } from './coils';
import * as C from './constants';
import {
  EYE_ANGLE,
  EYE_R,
  EYE_X,
  HINGE_X,
  LIP_V,
  MOUTH_Y,
  SNOUT,
  buildHead,
  profileAt,
} from './head';
import { COILS, MAT_HEAD, MAT_JAW, type Pool } from './pool';
import { poseSerpent, type SerpentState } from './state';

/** Diamond scales of the body: size along it and around it. */
const SCALE_U = 5;
const SCALE_V = 5.6;
/** How pale each section is: the right hump, the bottom coil, the left hump and the inner loop. */
const ALBEDO: readonly number[] = [1.08, 0.72, 1.12, 0.74];
/** Glowing marks repeat this far along the body. */
const MARK_PERIOD = 33;
/** Per section: place of the row in the period, its slant, its middle around the body, dot pitch. */
const MARKS: readonly number[] = [
  8, 0.6, 3, 4.4, 22, -0.2, 0, 5.6, 27, -0.75, -5, 3.9, 3, 0.3, 2, 5,
];

/** Slots of `SerpentCache.frame`. */
const CREEP = 0;
const SHIVER = 1;
const PHASE = 2;
const FLARE = 3;
const OPEN = 4;
const EYE_COL = 5;
const EYE_ROW = 6;
const EYE_RADIUS = 7;
const EYE_WIDE = 8;
const EYE_DEPTH = 9;
const EYE_LOOK_X = 10;
const EYE_LOOK_Y = 11;
/** Lowest row an eye reaches. */
export const EYE_BOTTOM = 12;
const AT_U = 13;
const AT_W = 14;
const THROAT = 15;
const SLOTS = 16;

/** What a stroke put on a cell, in `SerpentCache.marks`. */
export const FANG_A = 1;
export const FANG_B = 2;
export const TONGUE = 3;
export const MAW = 4;
export const EYE = 6;
const SHADOW = 5;

/** Samples along each side of a lip when the outline of the open mouth is traced. */
const LIP_SAMPLES = 64;

/** The fangs: root on the upper jaw, length and how far they swing from lying along its roof. */
const FANG_X = 14.5;
const FANG_Z = 3.6;
const FANG_LEN = 9;
const FANG_SWING = 1.65;

export interface SerpentCache extends SplatScene {
  readonly pool: Pool;
  readonly frame: Float64Array;
  /** One period of a sine in 256 steps, for the shiver. */
  readonly wave: Float32Array;
  /** A strength per scale, repeating every 256 scales. */
  readonly shades: Float32Array;
  /** Tone of each covered cell before the scales: 0 in a seam between two bodies. */
  readonly light: Float32Array;
  /** `FANG_A`, `FANG_B`, `TONGUE`, `MAW` or `EYE` where one was drawn this frame, else 0. */
  readonly marks: Uint8Array;
  /** Per column, the rows the open mouth spans and the row of its upper lip; -1 where none. */
  readonly mawTop: Int16Array;
  readonly mawBottom: Int16Array;
  readonly lipRow: Int16Array;
}

function buildCache(s: SerpentState, surface: ThemeSurface, asp: number): SerpentCache {
  const c: SerpentCache = {
    ...createSplatScene(
      surface.cols,
      surface.rows,
      asp,
      C.LOOK,
      surface.coverage.length,
      'serpent',
    ),
    pool: s.pool,
    frame: new Float64Array(SLOTS),
    shades: new Float32Array(256),
    wave: new Float32Array(256),
    light: new Float32Array(surface.cols * surface.rows),
    marks: new Uint8Array(surface.cols * surface.rows),
    mawTop: new Int16Array(surface.cols),
    mawBottom: new Int16Array(surface.cols),
    lipRow: new Int16Array(surface.cols),
  };
  c.pal.set(buildPalette(C.PALETTE));
  for (let i = 0; i < 256; i++) {
    c.shades[i] = 0.92 + 0.16 * rand4(i, 0, s.seed, 71);
    c.wave[i] = Math.sin((i / 256) * TAU);
  }
  return c;
}

/*
 * The cell loops below take only whole numbers and write the cell buffers directly: a double passed
 * to or returned from a call per cell would allocate a heap number.
 */

/**
 * The light on every covered cell: a body is bright along its ridge and falls to dark at both
 * edges, the head is lit from above.
 */
function lightRow(c: SerpentCache, pool: Pool, r: number): void {
  const { cols, win, light } = c;
  const { nx, ny, nz, mat } = pool;
  for (let col = 0; col < cols; col++) {
    const cell = r * cols + col;
    const i = (win[cell] as number) - 1;
    if (i < 0) {
      light[cell] = 0;
      continue;
    }
    const z = nz[i] as number;
    const y = ny[i] as number;
    if ((mat[i] as number) < COILS) {
      const front = z > 0 ? z : 0;
      light[cell] = 0.1 + 0.9 * front * front * (0.9 + 0.4 * y);
    } else {
      const lit = 0.6 * y + 0.8 * z + 0.08 * (nx[i] as number);
      light[cell] = 0.2 + 0.8 * (lit > 0 ? lit * lit : 0);
    }
  }
}

/**
 * Whether the winner of `other` is another body lying in front of the cell: its edge then draws a
 * dark crevice on the cell, so two coils touch without merging.
 */
function covers(c: SerpentCache, pool: Pool, cell: number, other: number): boolean {
  const w = (c.win[other] as number) - 1;
  if (w < 0) return false;
  const mat = pool.mat[w] as number;
  const gap = (c.zb[other] as number) - (c.zb[cell] as number);
  return mat < MAT_HEAD && mat !== pool.mat[(c.win[cell] as number) - 1] && gap > 0.5;
}

function isHead(c: SerpentCache, pool: Pool, cell: number): boolean {
  const w = (c.win[cell] as number) - 1;
  return w >= 0 && (pool.mat[w] === MAT_HEAD || pool.mat[w] === MAT_JAW);
}

/** Darkening of a body cell beside the head (a wider seam) or a nearer section. */
function crevice(c: SerpentCache, pool: Pool, col: number, r: number): void {
  const { cols, rows, light } = c;
  const cell = r * cols + col;
  if (
    (col > 0 && covers(c, pool, cell, cell - 1)) ||
    (col < cols - 1 && covers(c, pool, cell, cell + 1)) ||
    (r > 0 && covers(c, pool, cell, cell - cols)) ||
    (r < rows - 1 && covers(c, pool, cell, cell + cols)) ||
    (col > 1 && isHead(c, pool, cell - 2)) ||
    (col < cols - 2 && isHead(c, pool, cell + 2)) ||
    (r > 1 && isHead(c, pool, cell - 2 * cols)) ||
    (r < rows - 2 && isHead(c, pool, cell + 2 * cols))
  )
    light[cell] = 0;
  else if (
    (col > 2 && covers(c, pool, cell, cell - 3)) ||
    (col < cols - 3 && covers(c, pool, cell, cell + 3)) ||
    (r > 1 && covers(c, pool, cell, cell - 2 * cols)) ||
    (r < rows - 2 && covers(c, pool, cell, cell + 2 * cols))
  )
    light[cell] = (light[cell] as number) * 0.45;
}

/** A glowing mark on the cell, if one is there; returns whether it took the cell. */
function markCell(c: SerpentCache, cell: number, id: number): boolean {
  const { vf, qf, dim, frame } = c;
  const u = frame[AT_U] as number;
  const w = frame[AT_W] as number;
  const slant = MARKS[id * 4 + 1] as number;
  const mid = MARKS[id * 4 + 2] as number;
  const pitch = MARKS[id * 4 + 3] as number;
  let along = u - (MARKS[id * 4] as number) - slant * (w - mid);
  const turn = Math.round(along / MARK_PERIOD);
  along -= turn * MARK_PERIOD;
  if (along >= 3 || along <= -3) return false;
  const count = 1 + ((turn * 5 + id * 3) & 3);
  let k = Math.round((w - mid) / pitch);
  k = k < -count ? -count : k > count ? count : k;
  const off = w - mid - k * pitch;
  const d2 = along * along + off * off;
  const flare = frame[FLARE] as number;
  if (d2 >= 4.8 + 1.5 * flare) return false;
  const core = d2 < 1.9 + flare;
  vf[cell] = core ? 1 : 0.3 + 0.25 * flare;
  qf[cell] = C.Q_GLOW;
  dim[cell] = core ? 1.1 + 0.25 * flare : 0.55 + 0.3 * flare;
  return true;
}

/** One cell of the body: the lit cylinder with the scale lattice on it, and the glowing marks. */
function coilCell(c: SerpentCache, pool: Pool, i: number, col: number, r: number): void {
  const { cols, view, frame, vf, qf, dim, shades, light, wave } = c;
  const cell = r * cols + col;
  if (light[cell] === 0) {
    vf[cell] = 0;
    return;
  }
  const id = pool.mat[i] as number;
  const dx = (col + 0.5 - (view[2] as number)) / (view[0] as number) - (pool.x[i] as number);
  const dy = ((view[3] as number) - r - 0.5) / (view[1] as number) - (pool.y[i] as number);
  let u = (pool.u[i] as number) + dx * (pool.ux[i] as number) + dy * (pool.uy[i] as number);
  const w = (pool.v[i] as number) + dx * (pool.vx[i] as number) + dy * (pool.vy[i] as number);
  u += frame[CREEP] as number;
  const shiver = frame[SHIVER] as number;
  if (shiver > 0) {
    const at = (w * 0.9 + u * 0.35 - (frame[PHASE] as number)) * (256 / TAU);
    u += shiver * 1.5 * (wave[Math.floor(at) & 255] as number);
  }
  frame[AT_U] = u;
  frame[AT_W] = w;
  if (markCell(c, cell, id)) return;

  // the light falls off toward the bottom of the frame, into black
  let low = ((pool.y[i] as number) + 46) * (1 / 60);
  low = low < 0 ? 0 : low > 1 ? 1 : low;
  const fall = 0.18 + 0.82 * low * low * (3 - 2 * low);
  let tone = (light[cell] as number) * (ALBEDO[id] as number) * fall;

  const a = u / SCALE_U + w / SCALE_V;
  const b = u / SCALE_U - w / SCALE_V;
  const ia = Math.floor(a);
  const ib = Math.floor(b);
  const fa = a - ia;
  const fb = b - ib;
  if (fa < 0.19 || fb < 0.19) tone *= 0.55;
  else tone *= (shades[(ia * 37 + ib * 101) & 255] as number) * (1.17 - 0.14 * (fa + fb));
  if (shiver > 0) {
    const at = (u * 0.8 - (frame[PHASE] as number) * 2) * (256 / TAU);
    tone *= 1 + 0.35 * shiver * (wave[Math.floor(at) & 255] as number);
  }
  if (tone > 1) tone = 1;
  // what is nearly dark stays empty
  if (tone < 0.11) tone = 0;
  vf[cell] = tone;
  qf[cell] = tone > 0.66 ? C.Q_PALE : tone > 0.3 ? C.Q_SLATE : C.Q_DEEP;
  dim[cell] = 0.62 + 0.38 * tone;
}

/**
 * One cell of the head: small scales on the flat crown, a bright ridge from each nostril back over
 * the eye, a band of lip plates with dark heat pits, and the lower jaw darker under it.
 */
function headCell(c: SerpentCache, pool: Pool, i: number, col: number, r: number): void {
  const { cols, view, vf, qf, dim, shades, light, frame } = c;
  const cell = r * cols + col;
  const dx = (col + 0.5 - (view[2] as number)) / (view[0] as number) - (pool.x[i] as number);
  const dy = ((view[3] as number) - r - 0.5) / (view[1] as number) - (pool.y[i] as number);
  const x = (pool.u[i] as number) + dx * (pool.ux[i] as number) + dy * (pool.uy[i] as number);
  const v = (pool.v[i] as number) + dx * (pool.vx[i] as number) + dy * (pool.vy[i] as number);
  const side = v < 0 ? -v : v;
  const lit = light[cell] as number;
  const lip = x > -6 && side > LIP_V - 4.2;
  const p = x / 4.6;
  const f = p - Math.floor(p);
  let tone: number;
  if (pool.mat[i] === MAT_JAW) {
    tone = lip ? 0.5 : 0.24;
  } else if (lip) {
    // plates along the upper lip, each with a round heat pit near the snout
    const px = (f - 0.56) * 4.6;
    const ps = side - (LIP_V - 2);
    const pit = x > 4 && px * px + ps * ps * 0.7 < 2;
    // dimmer in an open mouth, so that nothing beside the fangs reads as a tooth
    const pale = (0.52 + 0.44 * lit) * (1 - 0.45 * (frame[OPEN] as number));
    tone = f < 0.13 || side < LIP_V - 3.5 ? 0.14 : pit ? 0 : pale;
  } else {
    const a = x / 3.4 + v / 4;
    const b = x / 3.4 - v / 4;
    const seam = a - Math.floor(a) < 0.22 || b - Math.floor(b) < 0.22;
    const own = shades[(Math.floor(a) * 37 + Math.floor(b) * 101) & 255] as number;
    tone = (0.12 + 0.4 * lit * own) * (seam ? 0.5 : 1);
    // the brow plate over each eye
    const bx = (x - EYE_X + 1) * (1 / 6);
    const bs = (side - 5.4) * (1 / 1.5);
    if (bx * bx + bs * bs < 1) tone = 0.82;
    // the squared plate at the tip of the snout and the two nostrils above it
    if (x > SNOUT - 1 && side < 4) tone = side > 2.8 ? 0.1 : 0.46;
    if (x > SNOUT - 4.2 && x < SNOUT - 1.2 && side > 2 && side < 4.8) tone = 0;
  }
  if (tone > 1) tone = 1;
  vf[cell] = tone;
  qf[cell] = tone > 0.66 ? C.Q_PALE : tone > 0.3 ? C.Q_SLATE : C.Q_DEEP;
  dim[cell] = 0.65 + 0.35 * tone;
}

function composeRow(s: SerpentState, c: SerpentCache, r: number): void {
  const { cols, win, vf, qf, dim } = c;
  const pool = s.pool;
  for (let col = 0; col < cols; col++) {
    const cell = r * cols + col;
    const i = (win[cell] as number) - 1;
    if (i < 0) {
      vf[cell] = 0;
      qf[cell] = C.Q_DEEP;
      dim[cell] = 1;
      continue;
    }
    const mat = pool.mat[i] as number;
    if (mat < COILS) {
      crevice(c, pool, col, r);
      coilCell(c, pool, i, col, r);
    } else headCell(c, pool, i, col, r);
  }
}

/** One row of an eye: a glowing ball with a vertical slit, a glint and a black socket. */
function eyeRow(c: SerpentCache, r: number, c0: number, c1: number): void {
  const { cols, zb, vf, qf, dim, view, marks, frame: f } = c;
  const hs = view[0] as number;
  const vs = view[1] as number;
  const ecx = f[EYE_COL] as number;
  const R = f[EYE_RADIUS] as number;
  const wide = f[EYE_WIDE] as number;
  const depth = f[EYE_DEPTH] as number;
  const flare = f[FLARE] as number;
  const lookX = f[EYE_LOOK_X] as number;
  const dy = ((f[EYE_ROW] as number) - r) / vs;
  for (let col = c0; col <= c1; col++) {
    const cell = r * cols + col;
    const dx = (col - ecx) / hs / wide;
    // an almond: a little taller than wide
    const d = Math.sqrt(dx * dx + dy * dy * 0.82) / R;
    if (d > 1.45 + 0.3 * flare || (zb[cell] as number) > depth) continue;
    if (d > 1.28) {
      // the dark socket, which glows as the anger flares
      vf[cell] = 0.6 * flare;
      qf[cell] = C.Q_GLOW;
      dim[cell] = 0.5;
      continue;
    }
    marks[cell] = EYE;
    const px = dx - lookX;
    const py = dy - (f[EYE_LOOK_Y] as number);
    const slit = px * px * hs * hs < 0.3 && py * py < 0.7 * R * R;
    const gx = dx + 0.42 * R;
    const gy = dy - 0.42 * R;
    const glint = gx * gx + gy * gy < 0.075 * R * R;
    const ball = d <= 1;
    vf[cell] = !ball || (slit && !glint) ? 0 : 1;
    qf[cell] = glint ? C.Q_PALE : C.Q_GLOW;
    dim[cell] = ball ? 1.12 + 0.2 * flare - 0.3 * d * d : 1;
  }
}

/** The eye on the side `side` of the head. */
function drawEye(s: SerpentState, c: SerpentCache, side: number): void {
  const m = s.head.m;
  const k = m[12] as number;
  const h = profileAt(EYE_X, 1);
  const lx = EYE_X;
  const ly = MOUTH_Y + h * Math.pow(Math.cos(EYE_ANGLE), 0.6) + 0.4;
  const lz = side * profileAt(EYE_X, 3) * Math.pow(Math.sin(EYE_ANGLE), 0.8);
  const ex =
    (m[9] as number) + k * ((m[0] as number) * lx + (m[3] as number) * ly + (m[6] as number) * lz);
  const ey =
    (m[10] as number) + k * ((m[1] as number) * lx + (m[4] as number) * ly + (m[7] as number) * lz);
  const ez =
    (m[11] as number) + k * ((m[2] as number) * lx + (m[5] as number) * ly + (m[8] as number) * lz);
  const { cols, rows, view, frame: f } = c;
  const hs = view[0] as number;
  const vs = view[1] as number;
  const ecx = (view[2] as number) + ex * hs - 0.5;
  const ecy = (view[3] as number) - ey * vs - 0.5;
  const R = EYE_R * k;
  const wide = 0.9 + 0.22 * side * (m[8] as number);
  f[EYE_COL] = ecx;
  f[EYE_ROW] = ecy;
  f[EYE_RADIUS] = R;
  f[EYE_WIDE] = wide;
  f[EYE_DEPTH] = ez + 5 * k;
  f[EYE_LOOK_X] = (s.gazeX[0] as number) * 1.3;
  f[EYE_LOOK_Y] = -(s.gazeY[0] as number) * 0.7;
  const bottom = ecy + R * 1.1 * vs;
  if (bottom > (f[EYE_BOTTOM] as number)) f[EYE_BOTTOM] = bottom;
  const reach = R * 2;
  const c0 = Math.max(0, Math.floor(ecx - reach * hs));
  const c1 = Math.min(cols - 1, Math.ceil(ecx + reach * hs));
  const r0 = Math.max(0, Math.floor(ecy - reach * vs));
  const r1 = Math.min(rows - 1, Math.ceil(ecy + reach * vs));
  for (let r = r0; r <= r1; r++) eyeRow(c, r, c0, c1);
}

/**
 * A tapering curved stroke in head space, turned with its jaw by `angle` and drawn straight into the
 * cells so that it stays thin. From (x, y, z) it runs `dx`, `dy`, `dz`, bending by `bend` along x.
 * A cell takes it only where it is nearer to the viewer than what is already there.
 */
function stroke(
  s: SerpentState,
  c: SerpentCache,
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
  bend: number,
  width: number,
  angle: number,
  kind: number,
): void {
  const m = s.head.m;
  const k = m[12] as number;
  const { cols, rows, view, vf, qf, dim, win, zb, marks } = c;
  const hs = view[0] as number;
  const vs = view[1] as number;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const steps = 30;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const lx = x + dx * t + bend * t * (1 - t) - HINGE_X;
    const ly = y + dy * t - MOUTH_Y;
    const lz = z + dz * t;
    const hx = HINGE_X + lx * cos - ly * sin;
    const hy = MOUTH_Y + lx * sin + ly * cos;
    const wx =
      (m[9] as number) +
      k * ((m[0] as number) * hx + (m[3] as number) * hy + (m[6] as number) * lz);
    const wy =
      (m[10] as number) +
      k * ((m[1] as number) * hx + (m[4] as number) * hy + (m[7] as number) * lz);
    const wz =
      (m[11] as number) +
      k * ((m[2] as number) * hx + (m[5] as number) * hy + (m[8] as number) * lz);
    const col = (view[2] as number) + wx * hs - 0.5;
    const r = Math.round((view[3] as number) - wy * vs - 0.5);
    if (r < 0 || r >= rows) continue;
    const half = width * (1 - 0.75 * t);
    const to = Math.min(cols - 1, Math.floor(col + half + 0.45));
    for (let q = Math.max(0, Math.ceil(col - half - 0.45)); q <= to; q++) {
      const cell = r * cols + q;
      if (marks[cell] === EYE || (win[cell] !== 0 && (zb[cell] as number) > wz + 0.8)) continue;
      if (kind === SHADOW) {
        if (marks[cell] === MAW) vf[cell] = 0.14;
        continue;
      }
      marks[cell] = kind;
      // the tongue: bright, with a groove down its middle
      const groove = kind === TONGUE && width > 1.5 && Math.abs(q - col) < 0.5 && t < 0.85;
      vf[cell] = groove ? 0.45 : 1;
      qf[cell] = kind === TONGUE ? C.Q_GLOW : C.Q_PALE;
      dim[cell] = kind === TONGUE ? 1.1 : 1.05;
    }
  }
}

/**
 * Traces the outline of the open mouth: rung by rung from the edge of the upper jaw to the edge of
 * the lower one, from the hinge along a side, across the snout and back. Per column it keeps the
 * rows the rungs span, and the row of the upper lip.
 */
function traceMaw(s: SerpentState, c: SerpentCache): void {
  const m = s.head.m;
  const k = m[12] as number;
  const { cols, view, mawTop, mawBottom, lipRow } = c;
  const hs = view[0] as number;
  const vs = view[1] as number;
  const cosUp = Math.cos(s.head.jawUp);
  const sinUp = Math.sin(s.head.jawUp);
  const cosDown = Math.cos(-s.head.jawDown);
  const sinDown = Math.sin(-s.head.jawDown);
  mawTop.fill(32767);
  mawBottom.fill(-1);
  lipRow.fill(-1);
  const total = 3 * LIP_SAMPLES;
  for (let i = 0; i <= total; i++) {
    const part = i < LIP_SAMPLES ? 0 : i <= 2 * LIP_SAMPLES ? 1 : 2;
    const along = part === 0 ? i / LIP_SAMPLES : part === 2 ? (total - i) / LIP_SAMPLES : 1;
    const x = HINGE_X + along * (SNOUT - HINGE_X);
    const across = part === 0 ? -1 : part === 2 ? 1 : (i - LIP_SAMPLES * 1.5) / (LIP_SAMPLES / 2);
    const wide = across * profileAt(x, 3);
    const lx = x - HINGE_X;
    let col0 = 0;
    let row0 = 0;
    let col1 = 0;
    let row1 = 0;
    for (let jaw = 0; jaw < 2; jaw++) {
      const hx = HINGE_X + lx * (jaw === 0 ? cosUp : cosDown);
      const hy = MOUTH_Y + lx * (jaw === 0 ? sinUp : sinDown);
      const lz = wide * (jaw === 0 ? 0.94 : 0.86);
      const wx =
        (m[9] as number) +
        k * ((m[0] as number) * hx + (m[3] as number) * hy + (m[6] as number) * lz);
      const wy =
        (m[10] as number) +
        k * ((m[1] as number) * hx + (m[4] as number) * hy + (m[7] as number) * lz);
      col1 = (view[2] as number) + wx * hs - 0.5;
      row1 = (view[3] as number) - wy * vs - 0.5;
      if (jaw === 0) {
        col0 = col1;
        row0 = row1;
        const q = Math.round(col1);
        const r = Math.round(row1);
        if (q >= 0 && q < cols && r > (lipRow[q] as number)) lipRow[q] = r;
      }
    }
    // a shut mouth has no rungs
    if (Math.abs(row1 - row0) < 0.8 && Math.abs(col1 - col0) < 0.8) continue;
    const n = Math.ceil(Math.max(Math.abs(col1 - col0), Math.abs(row1 - row0))) + 1;
    for (let j = 0; j <= n; j++) {
      const q = Math.round(col0 + ((col1 - col0) * j) / n);
      const r = Math.round(row0 + ((row1 - row0) * j) / n);
      if (q < 0 || q >= cols) continue;
      if (r < (mawTop[q] as number)) mawTop[q] = r;
      if (r > (mawBottom[q] as number)) mawBottom[q] = r;
    }
  }
}

/**
 * One column of the open mouth: the skin of the mouth corner above the upper lip, the roof under it,
 * the floor above the lower lip, both lighter toward the lips, and the small dark throat between.
 */
function mawColumn(c: SerpentCache, col: number, first: number, last: number): void {
  const { cols, rows, win, vf, qf, dim, marks, noise, mawTop, mawBottom, lipRow, frame } = c;
  const pool = c.pool;
  const top = mawTop[col] as number;
  const bottom = mawBottom[col] as number;
  if (bottom < 0) return;
  const own = lipRow[col] as number;
  const lip = own < 0 ? top : own;
  const side = (col - (first + last) * 0.5) / Math.max(1, (last - first) * 0.5);
  const throatRow = frame[THROAT] as number;
  for (let r = Math.max(0, top); r <= bottom && r < rows; r++) {
    const cell = r * cols + col;
    const w = (win[cell] as number) - 1;
    if (marks[cell] === EYE) continue;
    // the upper head keeps its skin above the lip, and where its snout overhangs the mouth
    if (w >= 0 && pool.mat[w] === MAT_HEAD && (r <= lip || (vf[cell] as number) >= 0.15)) continue;
    let tone: number;
    let shade: number;
    if (r <= lip) {
      const down = (r - top + 1) / (lip - top + 1);
      tone = 0.42 + 0.2 * down;
      shade = 0.58 + 0.08 * down;
    } else {
      const t = (r - lip) / (bottom - lip + 1);
      const near = t < 0.45 ? 1 - t / 0.45 : (t - 0.45) / 0.55;
      const ridge = side < 0 ? -side : side;
      // two ridges along the palate
      const fold = t < 0.45 && ridge > 0.28 && ridge < 0.46 ? 1.3 : 1;
      tone = (0.4 + 0.36 * near) * (1 - 0.14 * side * side) * fold;
      shade = 0.55 + 0.24 * near;
      const dr = (r - throatRow) * (1 / 3.4);
      const dq = side * (1 / 0.34);
      const hole = dr * dr + dq * dq;
      if (hole < 1) tone = 0.14;
      else if (hole < 2.4) tone *= 0.7;
      if (r === bottom) tone = 0.95;
    }
    tone += 0.05 * ((noise[cell] as number) / 255);
    vf[cell] = tone > 1 ? 1 : tone;
    qf[cell] = C.Q_GLOW;
    dim[cell] = shade;
    marks[cell] = MAW;
  }
}

function drawMaw(s: SerpentState, c: SerpentCache): void {
  const { cols, mawBottom, lipRow, frame } = c;
  if (s.head.jawDown === 0) return;
  traceMaw(s, c);
  let first = cols;
  let last = -1;
  for (let col = 0; col < cols; col++) {
    if ((mawBottom[col] as number) < 0) continue;
    if (col < first) first = col;
    last = col;
  }
  if (last < 0) return;
  const mid = (first + last) >> 1;
  const lip = lipRow[mid] as number;
  frame[THROAT] = lerp(lip, mawBottom[mid] as number, 0.36);
  for (let col = first; col <= last; col++) mawColumn(c, col, first, last);
}

/**
 * The one tongue. In the shut mouth it flicks from the slit at the snout tip; as the jaw opens it
 * lies on the floor of the lower jaw, its fork lifting out over the lip and trembling.
 */
function drawTongue(s: SerpentState, c: SerpentCache): void {
  const { jawDown, tongue, tonguePhase } = s.head;
  const open = clamp01(jawDown / C.JAW_DOWN);
  const flick = tongue * (1 - open);
  const base = lerp(SNOUT - 1, 5, open);
  // behind the snout until the jaw is well open, so a closing mouth covers it
  const tip = SNOUT - 1 + 12 * flick + open * (7 * open - 3);
  const long = tip - base;
  if (long < 0.6) return;
  const sway = (1.3 * flick + 0.9 * open) * Math.sin(tonguePhase);
  const lift = 2.8 * open * (1 + 0.35 * Math.sin(tonguePhase * 0.7));
  const y = MOUTH_Y - 0.6 + 1.6 * open;
  const end = y - 3 * flick + lift * 0.4;
  const angle = -jawDown;
  // its shadow on the floor first, then the raised body over it
  if (open > 0) stroke(s, c, base, y - 0.4, 0, long, end - y, sway, 0, 3.6 * open, angle, SHADOW);
  stroke(s, c, base, y, 0, long, end - y, sway, 0, 0.8 + 1.7 * open, angle, TONGUE);
  const fork = Math.min(1, long / 6) * Math.max(flick, open * open);
  for (let side = -1; side <= 1; side += 2) {
    const reach = 4.5 * fork;
    const apart = side * 3.2 * fork;
    stroke(s, c, tip, end, sway, reach, lift * 0.6 - 2 * flick, apart, 0, 0.55, angle, TONGUE);
  }
}

/**
 * The two fangs of the upper jaw. They lie back along the roof of the mouth and swing down as the
 * jaw opens; shut, the head in front of them hides them.
 */
function drawMouth(s: SerpentState, c: SerpentCache): void {
  const { jawUp, jawDown } = s.head;
  drawMaw(s, c);
  drawTongue(s, c);
  const swing = FANG_SWING * clamp01(jawDown / C.JAW_DOWN);
  const dx = -FANG_LEN * Math.cos(swing);
  const dy = -FANG_LEN * Math.sin(swing);
  const bend = 2.6 * Math.sin(swing);
  stroke(s, c, FANG_X, MOUTH_Y, -FANG_Z, dx, dy, 0, bend, 1.3, jawUp, FANG_A);
  stroke(s, c, FANG_X, MOUTH_Y, FANG_Z, dx, dy, 0, bend, 1.3, jawUp, FANG_B);
}

function setEffects(s: SerpentState, fx: MutableEffects): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = K.DEFAULT_SPLIT_CELLS;
  if (!(s.sinceClick < C.BURST_LEN)) return;
  const p = 1 - s.sinceClick / C.BURST_LEN;
  fx.tear = 0.15 * (0.4 + 0.6 * p);
  fx.split = clamp01(p);
  fx.splitCells = lerp(0.5, 1.25, p);
  fx.scan = 0.26 * p * p;
  fx.seed = hash4(Math.floor(s.time * 30 + 1e-6), s.clickCount, s.seed, 50) >>> 0;
}

/** Rows torn sideways during the first quarter second of a strike. */
function fillRowShift(s: SerpentState, c: SerpentCache): void {
  c.rowShift.fill(0);
  if (!(s.sinceClick < 0.26)) return;
  const frame = Math.floor(s.time * 30 + 1e-6);
  const salt = hash4(s.clickCount, 1, s.seed, 40);
  for (let k = 0; k < 5; k++) {
    const r0 = Math.floor(rand4(frame, k, salt, 41) * c.rows);
    const h = 1 + Math.floor(rand4(frame, k, salt, 42) * 3);
    const mag = Math.round(2 + rand4(frame, k, salt, 43) * 7);
    const sh = rand4(frame, k, salt, 44) < 0.5 ? -mag : mag;
    for (let r = r0; r < Math.min(c.rows, r0 + h); r++) c.rowShift[r] = sh;
  }
}

export function renderSerpent(s: SerpentState, surface: ThemeSurface, fx: MutableEffects): void {
  const asp =
    Number.isFinite(surface.cellAspect) && surface.cellAspect > 0
      ? surface.cellAspect
      : K.CELL_ASPECT;
  let c = s.cache;
  if (c === null || c.cols !== surface.cols || c.rows !== surface.rows || c.cellAspect !== asp) {
    c = buildCache(s, surface, asp);
    s.cache = c;
  }
  ensureLut(c, surface.coverage, surface.chars);
  setEffects(s, fx);
  fillRowShift(s, c);

  const { cols, rows } = c;
  const pool = s.pool;
  poseSerpent(s);
  placeCoils(s.motion, pool);
  const count = buildHead(pool, s.head, COIL_MESH.count);
  setView(c, rows / C.DESIGN_ROWS, cols / 2, rows / 2, C.CLOUD_RADIUS, C.FOOTPRINT);
  clearSplat(c);
  // body and head apart: two batches keep the splat loop in the fast tier
  splatPoints(c, pool, 0, COIL_MESH.count);
  splatPoints(c, pool, COIL_MESH.count, count);

  const f = c.frame;
  f[CREEP] = s.creep;
  f[SHIVER] = s.typing;
  f[PHASE] = s.typePhase;
  f[OPEN] = clamp01(s.head.jawDown * 2.2);
  f[FLARE] = clamp01(
    0.7 * s.bass + clamp01(s.lunge) + 0.4 * s.anger + 0.08 * Math.sin((s.time / 3.7) * TAU),
  );
  f[EYE_BOTTOM] = 0;
  for (let r = 0; r < rows; r++) lightRow(c, pool, r);
  for (let r = 0; r < rows; r++) composeRow(s, c, r);
  c.marks.fill(0);
  drawEye(s, c, -1);
  drawEye(s, c, 1);
  drawMouth(s, c);
  writeCells(c, surface);
  gradeCells(surface.glyphs, surface.colors, cols * rows, s.mood.day, s.mood.warm);
}
