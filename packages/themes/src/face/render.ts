import type { MutableEffects } from '@asci/engine';
import type { ThemeSurface } from '../types';
import { clamp, clamp01, hash4, lerp, rand4, smoothstep as smooth01 } from '../math';
import * as K from '../eye/constants';
import { put } from '../eye/render';
import { LUT_N, RAMP_CHARS } from '../eye/tables';
import type { FaceAssets } from './assets';
import {
  BURST_LEN,
  CRACK_HEAL,
  CRACK_HOLD,
  CRACK_SPEED,
  POINTER_LIMIT,
  type FaceState,
} from './state';
import type { CrackSet } from './cracks';

/** Design cell aspect of the layers (the grid they were built for). */
const DESIGN_ASPECT = K.CELL_ASPECT;
/** Dither: +- half of this many ramp steps, static per cell (as the eye's). */
const DITHER_STEPS = 1;
/** Rim light: gain of the bass envelope on the dome edge. */
const RIM_GAIN = 1.5;
/** Light wander while idle (pointer units), periods in seconds. */
const DRIFT_AMP: readonly [number, number] = [0.12, 0.08];
const DRIFT_PERIOD: readonly [number, number] = [19, 27];
/** Row-shift bands of a glitch: count and size ranges. */
const BANDS = 6;
/** Burst glitch levels. */
const BURST_TEAR = 0.12;
const BURST_SCAN = 0.25;
const AMBIENT_TEAR = 0.05;
const AMBIENT_SPLIT = 0.8;
const AMBIENT_SCAN = 0.12;
const SHARD_LEN = 0.38;

export interface FaceCache {
  readonly cols: number;
  readonly rows: number;
  readonly cellAspect: number;
  /** Layer cells per surface cell, horizontally and vertically. */
  readonly kx: number;
  readonly ky: number;
  readonly tone: Float32Array;
  readonly body: Float32Array;
  readonly jaw: Float32Array;
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  /** Ambient plus the coarse lighting of the photograph's own light, per cell. */
  readonly c0: Float32Array;
  /** The picture mirrored about the face axis (statue: light from the other side), with its own coarse lighting. */
  readonly mt: Float32Array | null;
  readonly mb: Float32Array | null;
  readonly mnx: Float32Array | null;
  readonly mny: Float32Array | null;
  readonly mnz: Float32Array | null;
  readonly mc0: Float32Array | null;
  /** Albedo scale: the body's mean photographic tone over its mean coarse lighting. */
  kA: number;
  /** Per-frame scratch: relit tone, tone times jaw mask, composed tone and palette coordinate. */
  readonly v0: Float32Array;
  readonly vj: Float32Array;
  readonly vf: Float32Array;
  readonly qf: Float32Array;
  readonly emb: Float32Array;
  readonly crk: Float32Array;
  readonly noise: Uint8Array;
  readonly rowShift: Int16Array;
  readonly lut: Uint16Array;
  readonly lutCoverage: Float32Array;
  lutBuilt: boolean;
  lutStep: number;
  crkDirty: boolean;
  ember: boolean;
}

function sampleLayer(a: Float32Array, w: number, h: number, x: number, y: number): number {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const at = (xx: number, yy: number): number =>
    xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : (a[yy * w + xx] as number);
  const top = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
  const bottom = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
  return top * (1 - ty) + bottom * ty;
}

function buildCache(
  a: FaceAssets,
  surface: ThemeSurface,
  ambient: number,
  mirror: boolean,
): FaceCache {
  const { cols, rows } = surface;
  const asp =
    Number.isFinite(surface.cellAspect) && surface.cellAspect > 0
      ? surface.cellAspect
      : DESIGN_ASPECT;
  const ky = a.rows / rows;
  const kx = (ky * asp) / DESIGN_ASPECT;
  const n = cols * rows;
  const c: FaceCache = {
    cols,
    rows,
    cellAspect: surface.cellAspect,
    kx,
    ky,
    tone: new Float32Array(n),
    body: new Float32Array(n),
    jaw: new Float32Array(n),
    nx: new Float32Array(n),
    ny: new Float32Array(n),
    nz: new Float32Array(n),
    c0: new Float32Array(n),
    mt: mirror ? new Float32Array(n) : null,
    mb: mirror ? new Float32Array(n) : null,
    mnx: mirror ? new Float32Array(n) : null,
    mny: mirror ? new Float32Array(n) : null,
    mnz: mirror ? new Float32Array(n) : null,
    mc0: mirror ? new Float32Array(n) : null,
    kA: 1,
    v0: new Float32Array(n),
    vj: new Float32Array(n),
    vf: new Float32Array(n),
    qf: new Float32Array(n),
    emb: new Float32Array(n),
    crk: new Float32Array(n),
    noise: new Uint8Array(n),
    rowShift: new Int16Array(rows),
    lut: new Uint16Array(LUT_N),
    lutCoverage: new Float32Array(surface.coverage.length),
    lutBuilt: false,
    lutStep: 0.1,
    crkDirty: false,
    ember: false,
  };
  const [l0x, l0y, l0z] = a.light;
  const axis =
    ((a.eyes[0] as readonly [number, number])[0] + (a.eyes[1] as readonly [number, number])[0]) / 2;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const i = r * cols + col;
      const lx = a.cols / 2 + (col + 0.5 - cols / 2) * kx;
      const ly = (r + 0.5) * ky;
      c.tone[i] = sampleLayer(a.tone, a.cols, a.rows, lx, ly);
      c.body[i] = sampleLayer(a.body, a.cols, a.rows, lx, ly);
      c.jaw[i] = sampleLayer(a.jaw, a.cols, a.rows, lx, ly);
      const nx = sampleLayer(a.nx, a.cols, a.rows, lx, ly);
      const ny = sampleLayer(a.ny, a.cols, a.rows, lx, ly);
      const nzv = sampleLayer(a.nz, a.cols, a.rows, lx, ly);
      c.nx[i] = nx;
      c.ny[i] = ny;
      c.nz[i] = Math.min(1, nzv);
      c.c0[i] = ambient + nx * l0x + ny * l0y + c.nz[i] * l0z;
      c.noise[i] = hash4(col, r, 7, 99) & 255;
      if (c.mt && c.mb && c.mnx && c.mny && c.mnz && c.mc0) {
        const mx = 2 * axis - lx;
        c.mt[i] = sampleLayer(a.tone, a.cols, a.rows, mx, ly);
        c.mb[i] = sampleLayer(a.body, a.cols, a.rows, mx, ly);
        c.mnx[i] = -sampleLayer(a.nx, a.cols, a.rows, mx, ly);
        c.mny[i] = sampleLayer(a.ny, a.cols, a.rows, mx, ly);
        c.mnz[i] = Math.min(1, sampleLayer(a.nz, a.cols, a.rows, mx, ly));
        c.mc0[i] = ambient + c.mnx[i] * -l0x + c.mny[i] * l0y + c.mnz[i] * l0z;
      }
    }
  }
  let num = 0;
  let den = 0;
  for (let i = 0; i < cols * rows; i++) {
    const b = c.body[i] as number;
    num += (c.tone[i] as number) * b;
    den += b * b * (c.c0[i] as number);
  }
  c.kA = den > 0 ? num / den : 1;
  return c;
}

/** Brightness -> glyph lookup, linear in measured coverage (as the engine's, restricted to the ramp). */
function ensureLut(c: FaceCache, coverage: readonly number[], chars: readonly string[]): void {
  const n = coverage.length;
  if (n < 2) throw new Error('face theme: the surface has no glyph coverage');
  if (chars.length !== n) throw new Error('face theme: characters and coverage differ in length');
  let same = c.lutBuilt && c.lutCoverage.length === n;
  for (let i = 0; same && i < n; i++) if (c.lutCoverage[i] !== coverage[i]) same = false;
  if (same) return;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(coverage[i])) throw new Error('face theme: non-finite glyph coverage');
    c.lutCoverage[i] = coverage[i] as number;
  }
  const cand: number[] = [];
  for (const ch of RAMP_CHARS) {
    const index = chars.indexOf(ch);
    if (index > 0) cand.push(index);
  }
  if (cand.length < 2) throw new Error('face theme: the surface charset lacks the ramp glyphs');
  cand.sort((a, b) => (coverage[a] as number) - (coverage[b] as number) || a - b);
  const max = coverage[cand[cand.length - 1] as number] as number;
  c.lut[0] = 0;
  let j = 0;
  for (let k = 1; k < LUT_N; k++) {
    const goal = (k / (LUT_N - 1)) * max;
    while (
      j < cand.length - 1 &&
      Math.abs((coverage[cand[j + 1] as number] as number) - goal) <=
        Math.abs((coverage[cand[j] as number] as number) - goal)
    ) {
      j++;
    }
    c.lut[k] = cand[j] as number;
  }
  c.lutStep = 1 / (cand.length - 1);
  c.lutBuilt = true;
}

/** Palette coordinate of a tone: bone white for lit planes, through pink to crimson in the shadows. */
function toneQ(v: number): number {
  const t = clamp01((0.6 - v) / 0.5);
  return t * t * (3 - 2 * t);
}

/** Layer cell to surface cell (float, centre-based). */
const toCol = (c: FaceCache, a: FaceAssets, lx: number): number =>
  (lx - a.cols / 2) / c.kx + c.cols / 2 - 0.5;
const toRow = (c: FaceCache, ly: number): number => ly / c.ky - 0.5;

function stamp(c: FaceCache, col: number, row: number, w: number): void {
  if (col < 0 || row < 0 || col >= c.cols || row >= c.rows) return;
  const i = row * c.cols + col;
  if (w > (c.crk[i] as number)) c.crk[i] = w;
}

function drawCrackSet(
  c: FaceCache,
  a: FaceAssets,
  set: CrackSet,
  front: number,
  heal: number,
  gain: number,
): void {
  for (let i = 0; i < set.n; i++) {
    const d = set.d[i] as number;
    if (d > front) continue;
    const key = 0.6 * (1 - d / set.reach) + 0.4 * (set.j[i] as number);
    const w = Math.min(1, clamp01((key + 0.12 - heal * 1.12) / 0.12) * gain);
    if (w < 0.02) continue;
    const col = Math.round(toCol(c, a, set.x[i] as number));
    const row = Math.round(toRow(c, set.y[i] as number));
    stamp(c, col, row, w);
    stamp(c, col - 1, row, w * 0.32);
    stamp(c, col + 1, row, w * 0.32);
    stamp(c, col, row - 1, w * 0.32);
    stamp(c, col, row + 1, w * 0.32);
  }
}

/** Row displacement table of the shard / slip glitches for this frame (zeros when none is active). */
function fillRowShift(s: FaceState, c: FaceCache): void {
  c.rowShift.fill(0);
  const frame = Math.floor(s.time * 30 + 1e-6);
  const shard = s.cfg.kind === 'statue' && s.sinceClick < SHARD_LEN;
  const slip = s.time >= s.ambStart && s.time < s.ambEnd;
  if (!shard && !slip) return;
  const n = shard ? BANDS : 3;
  const reach = shard ? 9 : 6;
  const salt = shard ? s.burstSeed : hash4(s.ambIdx, 0, s.seed, 40);
  const decay = shard ? 1 - s.sinceClick / SHARD_LEN : 1;
  for (let k = 0; k < n; k++) {
    const r0 = Math.floor(rand4(frame, k, salt, 41) * c.rows);
    const h = 2 + Math.floor(rand4(frame, k, salt, 42) * 5);
    const mag = Math.round((2 + rand4(frame, k, salt, 43) * reach) * decay);
    const sh = rand4(frame, k, salt, 44) < 0.5 ? -mag : mag;
    for (let r = r0; r < Math.min(c.rows, r0 + h); r++) c.rowShift[r] = sh;
  }
}

function setEffects(s: FaceState, fx: MutableEffects): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = K.DEFAULT_SPLIT_CELLS;
  const frame = Math.floor(s.time * 30 + 1e-6);
  if (s.sinceClick < BURST_LEN) {
    const p = 1 - s.sinceClick / BURST_LEN;
    fx.tear = BURST_TEAR * (0.4 + 0.6 * p);
    fx.split = clamp01(1.3 * p);
    fx.splitCells = lerp(0.75, 1.5, p);
    fx.scan = BURST_SCAN * p * p;
    fx.seed = hash4(frame, s.clickCount, s.seed, 50) >>> 0;
  } else if (s.time >= s.ambStart && s.time < s.ambEnd) {
    fx.tear = AMBIENT_TEAR;
    fx.split = AMBIENT_SPLIT;
    fx.splitCells = 1.25;
    fx.scan = AMBIENT_SCAN;
    fx.seed = hash4(frame, s.ambIdx, s.seed, 51) >>> 0;
  }
}

/** The light direction for this frame: unit vector and the detail ratio against the photograph's light. */
const LIGHT = { x: 0, y: 0, z: 1, r: 1 };

function aimLight(s: FaceState): void {
  const cfg = s.cfg;
  const a = s.assets;
  const [l0x, l0y] = a.light;
  const dx = DRIFT_AMP[0] * Math.sin((s.time / DRIFT_PERIOD[0]) * 6.2831853);
  const dy = DRIFT_AMP[1] * Math.sin((s.time / DRIFT_PERIOD[1]) * 6.2831853 + 1.3);
  const px = clamp(s.px, -POINTER_LIMIT, POINTER_LIMIT);
  const py = clamp(s.py, -POINTER_LIMIT, POINTER_LIMIT);
  const x = cfg.lightGain[0] * (px + dx) + cfg.restBias * l0x;
  const y = cfg.lightGain[1] * (py + dy) + cfg.restBias * l0y;
  const z = cfg.lightZ;
  const inv = 1 / Math.hypot(x, y, z);
  LIGHT.x = x * inv;
  LIGHT.y = y * inv;
  LIGHT.z = z * inv;
  LIGHT.r = clamp(
    (l0x * LIGHT.x + l0y * LIGHT.y) / (l0x * l0x + l0y * l0y),
    cfg.detailMin,
    cfg.detailMax,
  );
}

export function renderFace(s: FaceState, surface: ThemeSurface, fx: MutableEffects): void {
  const a = s.assets;
  const cfg = s.cfg;
  let c = s.cache;
  if (
    c === null ||
    c.cols !== surface.cols ||
    c.rows !== surface.rows ||
    c.cellAspect !== surface.cellAspect ||
    c.lutCoverage.length !== surface.coverage.length
  ) {
    c = buildCache(a, surface, cfg.ambient, cfg.mirror);
    s.cache = c;
  }
  ensureLut(c, surface.coverage, surface.chars);
  setEffects(s, fx);
  fillRowShift(s, c);
  aimLight(s);

  const { cols, rows } = c;
  const n = cols * rows;
  const { v0, vj, vf, qf, emb, crk, jaw: jawMask } = c;

  // --- relight: the photograph's modelling follows the light the cursor holds ---------------------
  const gain = 1 + 0.06 * s.flicker + 0.05 * (s.breath - 0.5) + 0.1 * s.typing * s.flicker;
  const rim = RIM_GAIN * (0.7 * s.env + 0.6 * s.flash);
  const { x: lx, y: ly, z: lz, r } = LIGHT;
  const kA = c.kA;
  const axis =
    ((a.eyes[0] as readonly [number, number])[0] + (a.eyes[1] as readonly [number, number])[0]) / 2;
  // A frontal head lit from the far side is the mirrored photograph: blend toward it with the light.
  const mw = c.mt ? clamp01(smooth01(-0.05, 0.5, -Math.sign(a.light[0]) * lx)) : 0;
  const lmx = -a.light[0];
  const rm = clamp(
    (lmx * lx + a.light[1] * ly) / (lmx * lmx + a.light[1] * a.light[1]),
    cfg.detailMin,
    cfg.detailMax,
  );
  for (let i = 0; i < n; i++) {
    const b = c.body[i] as number;
    const nzi = c.nz[i] as number;
    const lit = cfg.ambient + (c.nx[i] as number) * lx + (c.ny[i] as number) * ly + nzi * lz;
    let v = kA * b * lit + ((c.tone[i] as number) - kA * b * (c.c0[i] as number)) * r;
    if (mw > 0.001) {
      const mb = (c.mb as Float32Array)[i] as number;
      const mnz = (c.mnz as Float32Array)[i] as number;
      const mlit =
        cfg.ambient +
        ((c.mnx as Float32Array)[i] as number) * lx +
        ((c.mny as Float32Array)[i] as number) * ly +
        mnz * lz;
      const vm =
        kA * mb * mlit +
        (((c.mt as Float32Array)[i] as number) - kA * mb * ((c.mc0 as Float32Array)[i] as number)) *
          rm;
      v = v * (1 - mw) + vm * mw;
    }
    v += rim * b * (1 - nzi) * 0.9;
    v *= gain;
    v0[i] = v < 0 ? 0 : v > 1.25 ? 1.25 : v;
  }

  // --- the moving part ------------------------------------------------------------------------
  const drop = s.jaw / c.ky;
  if (drop > 0.02) {
    for (let i = 0; i < n; i++) vj[i] = (v0[i] as number) * (jawMask[i] as number);
    const whole = Math.floor(drop);
    const frac = drop - whole;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        const r0 = row - whole;
        const r1 = r0 - 1;
        const m0 = r0 >= 0 ? (vj[r0 * cols + col] as number) : 0;
        const m1 = r1 >= 0 ? (vj[r1 * cols + col] as number) : 0;
        vf[i] = (v0[i] as number) * (1 - (jawMask[i] as number)) + m0 * (1 - frac) + m1 * frac;
      }
    }
  } else {
    vf.set(v0);
  }

  // --- glow in the eyes / sockets ------------------------------------------------------------------
  const gl = 0.72 + 0.28 * s.near;
  const glow = clamp(
    gl *
      (1 + 0.2 * s.env + 0.4 * s.flash) *
      (1 + 0.14 * s.flicker + 0.06 * (s.breath - 0.5)) *
      (1 - 0.88 * s.blink),
    0,
    1.4,
  );
  if (c.ember) emb.fill(0);
  c.ember = true;
  const narrow = cfg.kind === 'statue' ? 0.42 : 0.18;
  for (let e = 0; e < 2; e++) {
    let eye = a.eyes[e] as readonly [number, number];
    if (mw > 0) {
      // In the mirrored picture the other eye sits where this one would be.
      const o = a.eyes[1 - e] as readonly [number, number];
      eye = [lerp(eye[0], 2 * axis - o[0], mw), lerp(eye[1], o[1], mw)];
    }
    const ecx = toCol(c, a, eye[0] + (s.gaze[e * 4] as number));
    const ecy = toRow(c, eye[1] + (s.gaze[e * 4 + 2] as number));
    const sx = (a.eyeR[0] * cfg.emberSigma) / c.kx;
    const sy = (a.eyeR[1] * cfg.emberSigma * (1 - narrow * s.near)) / c.ky;
    const hx = (a.eyeR[0] / c.kx) * 1.15;
    const hy = (a.eyeR[1] / c.ky) * 1.25;
    const c0 = Math.max(0, Math.floor(toCol(c, a, eye[0]) - hx * 1.6));
    const c1 = Math.min(cols - 1, Math.ceil(toCol(c, a, eye[0]) + hx * 1.6));
    const r0 = Math.max(0, Math.floor(toRow(c, eye[1]) - hy * 1.7));
    const r1 = Math.min(rows - 1, Math.ceil(toRow(c, eye[1]) + hy * 1.7));
    const ocx = toCol(c, a, eye[0]);
    const ocy = toRow(c, eye[1]);
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        const i = row * cols + col;
        const sock = Math.exp(-(((col - ocx) / hx) ** 2 + ((row - ocy) / hy) ** 2) * 1.6);
        const v = (vf[i] as number) * (1 - cfg.hollow * sock);
        vf[i] = v;
        const dx = col - ecx;
        const dy = row - ecy;
        const core = Math.exp(-(dx * dx) / (2 * sx * sx) - (dy * dy) / (2 * sy * sy));
        const halo = 0.4 * sock * (1 - clamp01(v * 1.5));
        const w = clamp((core + halo) * glow, 0, 1);
        if (w > (emb[i] as number)) emb[i] = w;
      }
    }
  }

  // --- cracks (statue) --------------------------------------------------------------------------
  if (cfg.kind === 'statue') {
    if (c.crkDirty) crk.fill(0);
    c.crkDirty = false;
    const ct = s.sinceClick;
    if (s.clickCount > 0 && ct < CRACK_HOLD + CRACK_HEAL + 0.2) {
      const heal = clamp01((ct - CRACK_HOLD) / CRACK_HEAL);
      drawCrackSet(c, a, s.cracks, ct * CRACK_SPEED, heal, 1 + 0.5 * Math.exp(-ct / 0.3));
      c.crkDirty = true;
    }
    const hairGain = 0.55 * s.flash;
    if (hairGain > 0.02) {
      drawCrackSet(c, a, s.hair, 1e9, 0, hairGain);
      c.crkDirty = true;
    }
  }

  // --- compose tone and colour, then emit the glyphs ------------------------------------------------
  const crackLive = cfg.kind === 'statue' && c.crkDirty;
  for (let i = 0; i < n; i++) {
    let v = vf[i] as number;
    let q = toneQ(v);
    const e = emb[i] as number;
    if (e > 0.01) {
      const ew = clamp01(e * 1.6);
      const hot = clamp01((e - 0.55) * 2.2);
      q = q * (1 - ew) + (1 - 0.68 * hot) * ew;
      if (e * 0.95 > v) v = e * 0.95;
    }
    if (crackLive) {
      const k = crk[i] as number;
      if (k > 0.01) {
        const cw = clamp01(k * 1.4);
        const hot = clamp01((k - 0.6) * 2.5);
        q = q * (1 - cw) + (0.95 - 0.5 * hot) * cw;
        const cv = 0.4 + 0.6 * k;
        if (cv > v) v = cv;
      }
    }
    vf[i] = v;
    qf[i] = q;
  }

  const { glyphs, colors } = surface;
  const lut = c.lut;
  const ditherK = DITHER_STEPS * c.lutStep;
  for (let row = 0; row < rows; row++) {
    const sh = c.rowShift[row] as number;
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const sc = col - sh;
      const j = sc < 0 || sc >= cols ? -1 : row * cols + sc;
      const v = j < 0 ? 0 : (vf[j] as number);
      if (!(v >= K.EMPTY_L)) {
        glyphs[i] = 0;
        const o = i * 3;
        colors[o] = 0;
        colors[o + 1] = 0;
        colors[o + 2] = 0;
        continue;
      }
      const d = v + ((c.noise[i] as number) / 255 - 0.5) * ditherK;
      const idx = d <= 0 ? 0 : d >= 1 ? LUT_N - 1 : Math.round(d * (LUT_N - 1));
      const g = lut[idx] as number;
      put(
        glyphs,
        colors,
        i,
        g === 0 ? 1 : g,
        qf[j] as number,
        K.COLOR_K + K.COLOR_K_SPAN * (v > 1 ? 1 : v),
      );
    }
  }
}

/** One-line read-out of the live values. */
export function formatFace(s: FaceState): string {
  const f = (v: number): string => v.toFixed(2);
  return `light ${f(s.px)},${f(s.py)} near ${f(s.near)} jaw ${f(s.jaw)} typing ${f(s.typing)} env ${f(s.env)} click ${s.clickCount}`;
}
