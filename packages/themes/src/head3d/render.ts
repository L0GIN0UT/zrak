import type { MutableEffects } from '@asci/engine';
import type { ThemeSurface } from '../types';
import { clamp, clamp01, hash4, lerp, rand4, smoothstep as smooth01, TAU } from '../math';
import * as K from '../eye/constants';
import { EYE_CHARSET, LUT_N, RAMP_CHARS } from '../eye/tables';
import { CRACK_REACH, MAX_IMPACTS } from './crack';
import { gradeCells, nightOf } from '../common/mood';
import { lightInModel, transformPoints, viewNormal } from './pose';
import { BURST_LEN, CRACK_HEAL, CRACK_HOLD, CRACK_SPEED, type HeadState } from './state';

/** Design rows: the model is drawn at `rows / DESIGN_ROWS` cells per model row. */
const DESIGN_ROWS = 74;
/** Dither: +- half of this many ramp steps, static per cell (as the eye's). */
const DITHER_STEPS = 1;
/** Splat footprint of a point (half size in cells at the design scale). */
const SPLAT_X = 0.95;
const SPLAT_Y = 0.8;
/** Back faces further turned away than this are culled (their points never show). */
const CULL = -0.12;
/** Shadow map: texels per side, splat size, and the depth bias (model rows). */
const SM = 128;
const SM_BIAS = 1.5;
/** Burst glitch levels. */
const BURST_TEAR = 0.12;
const BURST_SCAN = 0.25;
const AMBIENT_TEAR = 0.05;
const AMBIENT_SPLIT = 0.8;
const AMBIENT_SCAN = 0.12;
/** Statue click: duration of the light split. */
const STATUE_FX_LEN = 0.18;
/** The background never exceeds this brightness (a quarter of the head's peak). */
export const BG_CAP = 0.24;
const BG_HAZE = 0.06;
const BG_DOTS = 0.2;
/** Background particles: motes (statue) or rising embers (skull), and constants stored for each. */
const BG_PARTICLES = 40;
const BG_STRIDE = 5;
/**
 * Mood. PC load 1 raises, per kind (skull / statue): the eye glow, the rim light and the haze behind
 * the head. Night enriches the haze and the background dots. All are zero-neutral.
 */
const LOAD_GLOW_SKULL = 0.3;
const LOAD_GLOW_STATUE = 0.15;
const LOAD_RIM_SKULL = 0.12;
const LOAD_RIM_STATUE = 0.3;
const LOAD_HAZE_SKULL = 0.35;
const LOAD_HAZE_STATUE = 0.1;
const NIGHT_HAZE = 0.4;
const NIGHT_DOTS = 0.5;
/** Resolution of the tone curve table (steps per unit of brightness). */
const GAMMA_SCALE = 512;
/** Cells dimmer than this get a static scatter of this width around the empty threshold. */
const SOFT_EDGE = 0.1;
const SOFT_SPREAD = 0.07;
/** The haze fades to nothing over this many cells at the frame edge. */
const EDGE_FADE = 6;

export interface HeadCache {
  readonly cols: number;
  readonly rows: number;
  readonly cellAspect: number;
  /** Nearest depth and winning point (index + 1, 0 = none) per cell. */
  readonly zb: Float32Array;
  readonly win: Int32Array;
  /** Nearest-to-light depth per shadow texel. */
  readonly smap: Float32Array;
  /** Per-cell composed tone and palette coordinate, ember core and halo. */
  readonly vf: Float32Array;
  readonly qf: Float32Array;
  readonly emb: Float32Array;
  readonly tmp: Float32Array;
  readonly hal: Float32Array;
  /** Static haze behind the head (0..1 of `BG_HAZE`). */
  readonly haze: Float32Array;
  /** Tone curve (v^gamma) sampled at `GAMMA_SCALE` steps per unit. */
  readonly gammaLut: Float32Array;
  readonly noise: Uint8Array;
  readonly rowShift: Int16Array;
  readonly lut: Uint16Array;
  lutCoverage: Float32Array;
  lutBuilt: boolean;
  lutStep: number;
  /** Per-instance scratch: view normal of the shaded point, fracture state of the shaded point. */
  readonly nrm: Float64Array;
  /** Static per-particle constants of the background (see `drawBackground`), `BG_STRIDE` each. */
  readonly bg: Float64Array;
  /** Palette sampled at `PAL_N` coordinates, RGB triples (0..255 floats). */
  readonly pal: Float32Array;
  readonly ck: Float64Array;
  /** Light and shadow basis (view space), set once per cache. */
  readonly lx: Float64Array;
}

/** Everything that depends only on the grid: buffers, light basis, haze, noise. */
export function buildCache(
  s: HeadState,
  cols: number,
  rows: number,
  cellAspect: number,
  coverageLength: number,
): HeadCache {
  const n = cols * rows;
  const asp = Number.isFinite(cellAspect) && cellAspect > 0 ? cellAspect : K.CELL_ASPECT;
  const c: HeadCache = {
    cols,
    rows,
    cellAspect,
    zb: new Float32Array(n),
    win: new Int32Array(n),
    smap: new Float32Array(SM * SM),
    vf: new Float32Array(n),
    qf: new Float32Array(n),
    emb: new Float32Array(n),
    tmp: new Float32Array(n),
    hal: new Float32Array(n),
    haze: new Float32Array(n),
    gammaLut: new Float32Array(Math.ceil(GAMMA_SCALE * 1.6) + 1),
    noise: new Uint8Array(n),
    rowShift: new Int16Array(rows),
    lut: new Uint16Array(LUT_N),
    lutCoverage: new Float32Array(coverageLength),
    lutBuilt: false,
    lutStep: 0.1,
    lx: new Float64Array(9),
    nrm: new Float64Array(3),
    bg: new Float64Array(BG_PARTICLES * BG_STRIDE),
    pal: buildPalette(),
    ck: new Float64Array(2),
  };
  // Light and the basis of the shadow map.
  const [x, y, z] = s.cfg.light;
  const il = 1 / Math.hypot(x, y, z);
  const lx = x * il;
  const ly = y * il;
  const lz = z * il;
  // Lx = normalize(up x L) = (lz, 0, -lx) / |.|, Ly = L x Lx
  const ia = 1 / Math.hypot(lz, lx);
  const ax = lz * ia;
  const ay = 0;
  const az = -lx * ia;
  c.lx.set([lx, ly, lz, ax, ay, az, ly * az - lz * ay, lz * ax - lx * az, lx * ay - ly * ax]);
  for (let i = 0; i < c.gammaLut.length; i++) c.gammaLut[i] = (i / GAMMA_SCALE) ** s.cfg.gamma;
  // The static haze: a soft aura behind the statue, a smouldering glow rising behind the skull.
  const vs = rows / DESIGN_ROWS;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const i = r * cols + col;
      const dx = ((col + 0.5 - cols / 2) * asp) / vs;
      const dy = (r + 0.5 - rows / 2) / vs;
      let h: number;
      if (s.cfg.kind === 'statue') {
        const d = Math.hypot(dx * 0.8, dy);
        h = Math.exp(-(((d - 31) / 6.5) ** 2));
      } else {
        const low = smooth01(-14, 36, dy);
        h = Math.exp(-((dx / 44) ** 2)) * low * low;
      }
      // nothing glows at the frame edge: true black stays dominant there
      const edge = Math.min(col + 0.5, cols - col - 0.5, r + 0.5, rows - r - 0.5);
      c.haze[i] = h * smooth01(0, EDGE_FADE, edge);
      c.noise[i] = hash4(col, r, 7, 99) & 255;
    }
  }
  return c;
}

/** Palette coordinates in the colour table (the coordinate is quantised to 1 / (PAL_N - 1)). */
const PAL_N = 512;

/** `K.PALETTE` sampled evenly: coordinate 0 (white) .. 1 (crimson) through its stops. */
function buildPalette(): Float32Array {
  const P = K.PALETTE;
  const last = P.length - 1;
  const out = new Float32Array(PAL_N * 3);
  for (let n = 0; n < PAL_N; n++) {
    const q = n / (PAL_N - 1);
    const x = q * last;
    const i = x >= last ? last - 1 : Math.floor(x);
    const m = x - i;
    const a = P[i] as readonly [number, number, number];
    const b = P[i + 1] as readonly [number, number, number];
    for (let ch = 0; ch < 3; ch++)
      out[n * 3 + ch] = (a[ch] as number) + ((b[ch] as number) - (a[ch] as number)) * m;
  }
  return out;
}

/** Brightness -> glyph lookup, linear in measured coverage (as the engine's, restricted to the ramp). */
export function ensureLut(
  c: HeadCache,
  coverage: readonly number[],
  chars: readonly string[],
): void {
  const n = coverage.length;
  if (n < 2) throw new Error('head theme: the surface has no glyph coverage');
  if (chars.length !== n) throw new Error('head theme: characters and coverage differ in length');
  let same = c.lutBuilt && c.lutCoverage.length === n;
  // the table stores Float32: compare against the rounded value, or a host passing doubles
  // would rebuild it every frame
  for (let i = 0; same && i < n; i++)
    if (c.lutCoverage[i] !== Math.fround(coverage[i] as number)) same = false;
  if (same) return;
  if (c.lutCoverage.length !== n) c.lutCoverage = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(coverage[i])) throw new Error('head theme: non-finite glyph coverage');
    c.lutCoverage[i] = coverage[i] as number;
  }
  const cand: number[] = [];
  for (const ch of RAMP_CHARS) {
    const index = chars.indexOf(ch);
    if (index > 0) cand.push(index);
  }
  if (cand.length < 2) throw new Error('head theme: the surface charset lacks the ramp glyphs');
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

/** Row displacement table of the ambient slip glitch for this frame (zeros when none is active). */
function fillRowShift(s: HeadState, c: HeadCache): void {
  c.rowShift.fill(0);
  if (!(s.time >= s.ambStart && s.time < s.ambEnd)) return;
  const frame = Math.floor(s.time * 30 + 1e-6);
  const salt = hash4(s.ambIdx, 0, s.seed, 40);
  for (let k = 0; k < 3; k++) {
    const r0 = Math.floor(rand4(frame, k, salt, 41) * c.rows);
    const h = 2 + Math.floor(rand4(frame, k, salt, 42) * 5);
    const mag = Math.round(2 + rand4(frame, k, salt, 43) * 6);
    const sh = rand4(frame, k, salt, 44) < 0.5 ? -mag : mag;
    for (let r = r0; r < Math.min(c.rows, r0 + h); r++) c.rowShift[r] = sh;
  }
}

function setEffects(s: HeadState, fx: MutableEffects): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = K.DEFAULT_SPLIT_CELLS;
  const frame = Math.floor(s.time * 30 + 1e-6);
  if (s.cfg.kind === 'statue' && s.sinceClick < STATUE_FX_LEN) {
    // a click on the stone: a light red-cyan split for a moment, nothing else
    const p = 1 - s.sinceClick / STATUE_FX_LEN;
    fx.split = 0.5 * p;
    fx.splitCells = 0.75;
    fx.seed = hash4(frame, s.clickCount, s.seed, 50) >>> 0;
  } else if (s.cfg.kind === 'skull' && s.sinceClick < BURST_LEN) {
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

/** Fracture state of the point being shaded (set by `crackAt` into `c.ck`): dark hairline and warm glow. */
/** Hairline width (rows) of the dark fracture, and the part of it that glows. */
const CK_WIDTH = 0.42;
const CK_GLOW_TIME = 1.4;

function crackAt(s: HeadState, ck: Float64Array, i: number): void {
  let outLine = 0;
  let outGlow = 0;
  const f = s.crack;
  for (let k = 0; k < MAX_IMPACTS; k++) {
    const t0 = f.t0[k] as number;
    if (t0 < 0) continue;
    const at = k * f.n + i;
    const d = f.d[at] as number;
    const e = f.e[at] as number;
    if (d < 0 || e < 0) continue;
    const age = s.time - t0;
    const front = age * CRACK_SPEED;
    if (d > front) continue;
    const scale = 1 - d / CRACK_REACH;
    const width = CK_WIDTH * (0.7 + 0.6 * scale);
    if (e > width) continue;
    const heal = clamp01((age - CRACK_HOLD) / CRACK_HEAL);
    const key = 0.5 * scale + 0.5 * (f.j[at] as number);
    const w = clamp01((key + 0.1 - heal * 1.1) / 0.1);
    if (w <= 0) continue;
    const line = clamp01((1 - e / width) * 1.8) * w;
    if (line > outLine) outLine = line;
    // only the deepest (near the impact) glow faintly, and only for a moment
    const glow = line * clamp01((scale - 0.45) / 0.4) * Math.exp(-age / CK_GLOW_TIME);
    if (glow > outGlow) outGlow = glow;
  }
  ck[0] = outLine;
  ck[1] = outGlow;
}

/** Dust falling from the fractures and small chips that drop a few rows. */
const DUST = 14;
function drawDust(
  s: HeadState,
  c: HeadCache,
  hs: number,
  vs: number,
  cx: number,
  cy: number,
): void {
  const f = s.crack;
  const n = f.n;
  for (let k = 0; k < MAX_IMPACTS; k++) {
    const t0 = f.t0[k] as number;
    if (t0 < 0) continue;
    const age = s.time - t0;
    if (age > 3.2) continue;
    const base = k * n;
    for (let p = 0; p < DUST; p++) {
      const delay = 0.15 + rand4(p, k, f.seed[k] as number, 80) * 1.4;
      const life = age - delay;
      if (life < 0 || life > 1.5) continue;
      // a point on a visible stretch of the fracture (a few tries, the same every frame)
      let pi = -1;
      for (let tr = 0; tr < 6 && pi < 0; tr++) {
        const cand = Math.floor(rand4(p, tr, f.seed[k] as number, 81) * n);
        const dd = f.d[base + cand] as number;
        const ee = f.e[base + cand] as number;
        if (
          dd >= 0 &&
          dd < age * CRACK_SPEED &&
          ee >= 0 &&
          ee < 1.2 &&
          (s.wz[cand] as number) > 0.1
        )
          pi = cand;
      }
      if (pi < 0) continue;
      const chip = rand4(p, 2, f.seed[k] as number, 82) < 0.3;
      const fall = (chip ? 9 : 5) * life * (0.4 + life);
      const drift = (rand4(p, 3, f.seed[k] as number, 82) - 0.5) * 2.5 * life;
      const col = Math.floor(cx + ((s.vx[pi] as number) + drift) * hs);
      const row = Math.floor(cy - ((s.vy[pi] as number) - fall) * vs);
      if (col < 0 || row < 0 || col >= c.cols || row >= c.rows) continue;
      const cell = row * c.cols + col;
      const fade = 1 - life / 1.5;
      const dv = (chip ? 0.5 : 0.3) * fade;
      if (dv > (c.vf[cell] as number) * 0.9 || c.win[cell] === 0) {
        c.vf[cell] = Math.max(c.vf[cell] as number, dv);
        c.qf[cell] = chip ? 0.1 : 0.35;
      }
    }
  }
}

export function renderHead(s: HeadState, surface: ThemeSurface, fx: MutableEffects): void {
  const cfg = s.cfg;
  const asp =
    Number.isFinite(surface.cellAspect) && surface.cellAspect > 0
      ? surface.cellAspect
      : K.CELL_ASPECT;
  let c = s.cache;
  if (c === null || c.cols !== surface.cols || c.rows !== surface.rows || c.cellAspect !== asp) {
    c = buildCache(s, surface.cols, surface.rows, asp, surface.coverage.length);
    s.cache = c;
  }
  ensureLut(c, surface.coverage, surface.chars);
  setEffects(s, fx);
  fillRowShift(s, c);

  const { cols, rows } = c;
  const { zb, win, vf, qf, smap, gammaLut } = c;
  const NRM = c.nrm;
  const CK = c.ck;
  const vs = (rows / DESIGN_ROWS) * cfg.scale;
  const hs = vs / asp;
  const cx = cols / 2;
  const cy = rows / 2 - (cfg.offsetY * rows) / DESIGN_ROWS;
  const md = s.model;
  const n = md.n;

  const L = c.lx;
  const l0 = L[0] as number;
  const l1 = L[1] as number;
  const l2 = L[2] as number;
  const u0 = L[3] as number;
  const u1 = L[4] as number;
  const u2 = L[5] as number;
  const w0 = L[6] as number;
  const w1 = L[7] as number;
  const w2 = L[8] as number;
  lightInModel(s, l0, l1, l2);
  transformPoints(s);
  zb.fill(-1e9);
  win.fill(0);
  smap.fill(-1e9);

  // --- one pass over the points: z-buffer splat of the front faces, shadow map of the lit side ----
  const hx = Math.max(0.5, SPLAT_X * vs);
  const hy = Math.max(0.5, SPLAT_Y * vs);
  const smScale = (SM * 0.5) / (md.radius * 1.05);
  const smHalf = SM / 2 - 1;
  const pvx = s.vx;
  const pvy = s.vy;
  const pvz = s.vz;
  const pwz = s.wz;
  const pwl = s.wl;
  for (let i = 0; i < n; i++) {
    if ((pwz[i] as number) < CULL) continue;
    const x = pvx[i] as number;
    const y = pvy[i] as number;
    const z = pvz[i] as number;
    {
      const fx0 = cx + x * hs - 0.5;
      const fy0 = cy - y * vs - 0.5;
      let c0 = Math.ceil(fx0 - hx);
      let c1 = Math.floor(fx0 + hx);
      let r0 = Math.ceil(fy0 - hy);
      let r1 = Math.floor(fy0 + hy);
      if (c0 < 0) c0 = 0;
      if (r0 < 0) r0 = 0;
      if (c1 >= cols) c1 = cols - 1;
      if (r1 >= rows) r1 = rows - 1;
      for (let r = r0; r <= r1; r++) {
        const o = r * cols;
        for (let col = c0; col <= c1; col++) {
          if (z > (zb[o + col] as number)) {
            zb[o + col] = z;
            win[o + col] = i + 1;
          }
        }
      }
    }
    if ((pwl[i] as number) >= -0.3) {
      const iu = Math.floor((x * u0 + y * u1 + z * u2) * smScale + smHalf);
      const iw = Math.floor((x * w0 + y * w1 + z * w2) * smScale + smHalf);
      if (iu >= 0 && iw >= 0 && iu < SM - 1 && iw < SM - 1) {
        const d = x * l0 + y * l1 + z * l2;
        const o = iw * SM + iu;
        if (d > (smap[o] as number)) smap[o] = d;
        if (d > (smap[o + 1] as number)) smap[o + 1] = d;
        if (d > (smap[o + SM] as number)) smap[o + SM] = d;
        if (d > (smap[o + SM + 1] as number)) smap[o + SM + 1] = d;
      }
    }
  }

  // --- shade the visible surface -------------------------------------------------------------------
  const gain = 1 + 0.05 * s.flicker + 0.04 * (s.breath - 0.5) + 0.08 * s.typing * s.flicker;
  const ld = s.mood.load;
  const night = nightOf(s.mood);
  const skull = cfg.kind === 'skull';
  const rimK =
    cfg.rim *
    (1 + 1.8 * s.env + 1.0 * s.flash) *
    (1 + (skull ? LOAD_RIM_SKULL : LOAD_RIM_STATUE) * ld);
  // fill from the opposite side (toward the viewer), back light behind the shadow side
  const fi = 1 / Math.hypot(l0, 0.1, 0.75);
  const f0 = -l0 * fi;
  const f1 = 0.1 * fi;
  const f2 = 0.75 * fi;
  const side = l0 > 0 ? -1 : 1;
  const ri = 1 / Math.hypot(0.8, 0.25, 0.55);
  const r0 = side * 0.8 * ri;
  const r1 = 0.25 * ri;
  const r2 = -0.55 * ri;
  const hvx = l0;
  const hvy = l1;
  const hvz = l2 + 1;
  const ih = 1 / Math.hypot(hvx, hvy, hvz);
  const crackLive = cfg.kind === 'statue' && s.crack.live;
  const glowPulse =
    (1 + 0.7 * s.env + 0.9 * s.flash) * (1 + (skull ? LOAD_GLOW_SKULL : LOAD_GLOW_STATUE) * ld);
  const fadeFrom = rows * 0.83;
  const fadeTo = rows * 0.985;
  const t = s.bgTime;
  const breath = 0.5 + 0.5 * Math.sin((t / 8.5) * TAU + rand4(0, 0, s.seed, 70) * TAU);
  const pulse = 1 + 0.5 * s.env + 0.5 * s.flash;
  const hg =
    BG_HAZE *
    (0.72 + 0.28 * breath) *
    pulse *
    (1 + (skull ? LOAD_HAZE_SKULL : LOAD_HAZE_STATUE) * ld + NIGHT_HAZE * night);
  const gamTop = gammaLut.length - 1;
  for (let r = 0; r < rows; r++) {
    let fade = 1;
    if (cfg.kind === 'statue') {
      const ft = Math.min(1, Math.max(0, (r + 0.5 - fadeFrom) / (fadeTo - fadeFrom)));
      fade = 1 - ft * ft * (3 - 2 * ft);
    }
    for (let col = 0; col < cols; col++) {
      const cell = r * cols + col;
      const wi = win[cell] as number;
      if (wi === 0) {
        const h = (c.haze[cell] as number) * hg;
        vf[cell] = h < BG_CAP ? h : BG_CAP;
        qf[cell] = 0.82;
        continue;
      }
      const i = wi - 1;
      viewNormal(s, i, NRM);
      const nx = NRM[0] as number;
      const ny = NRM[1] as number;
      const nz = NRM[2] as number;
      const ao = md.ao[i] as number;
      const ndl = nx * l0 + ny * l1 + nz * l2;
      let lit = ndl > 0 ? ndl : 0;
      if (lit > 0) {
        const x = s.vx[i] as number;
        const y = s.vy[i] as number;
        const z = s.vz[i] as number;
        const tu = (x * u0 + y * u1 + z * u2) * smScale + smHalf;
        const tw = (x * w0 + y * w1 + z * w2) * smScale + smHalf;
        const d = x * l0 + y * l1 + z * l2 + SM_BIAS;
        const iu = Math.min(SM - 2, Math.max(0, Math.floor(tu)));
        const iw = Math.min(SM - 2, Math.max(0, Math.floor(tw)));
        const o = iw * SM + iu;
        let open = 0;
        if (d >= (smap[o] as number)) open++;
        if (d >= (smap[o + 1] as number)) open++;
        if (d >= (smap[o + SM] as number)) open++;
        if (d >= (smap[o + SM + 1] as number)) open++;
        lit *= open * 0.25;
      }
      const sky = 0.55 + 0.45 * (ny * 0.5 + 0.5);
      const ao2 = 1 - cfg.aoStrength * (1 - ao * ao);
      // key (bone white): shadowed Lambert, specular lobe on top
      let spec = 0;
      if (cfg.spec > 0 && lit > 0) {
        const nh = (nx * hvx + ny * hvy + nz * hvz) * ih;
        if (nh > 0) {
          const n2 = nh * nh;
          const n4 = n2 * n2;
          const n8 = n4 * n4;
          const n16 = n8 * n8;
          spec = cfg.spec * n16 * n8 * n4 * n2 * (lit / (ndl > 0 ? ndl : 1));
        }
      }
      const key = cfg.diffuse * lit * (0.2 + 0.8 * ao2) + spec;
      // fill (crimson) from the opposite side: wrapped so that the whole shadow side is modelled,
      // blocked only by deep occlusion (sockets, nostrils, under the chin)
      const fw = (nx * f0 + ny * f1 + nz * f2 + 0.3) * (1 / 1.3);
      const fillL = fw > 0 ? fw : 0;
      const fill = cfg.fillGain * fillL * fillL * (0.15 + 0.85 * ao2) + cfg.ambient * ao2 * sky;
      // thin back light (pale pink) along the silhouette on the shadow side
      const bw = nx * r0 + ny * r1 + nz * r2;
      const rimT = 1 - (nz > 0 ? nz : 0);
      const rim = bw > 0 ? rimK * bw * rimT * (0.35 + 0.65 * ao) : 0;
      let v = (key + fill + rim) * gain;
      const total = key + fill + rim + 1e-4;
      const gi = Math.round(v * GAMMA_SCALE);
      v = gi <= 0 ? 0 : (gammaLut[gi > gamTop ? gamTop : gi] as number);
      // colour by light: key -> bone white, fill -> crimson, rim -> pale pink
      // (smoothstep and toneQ are written out here: a call returning a double allocates a heap
      // number per cell once the optimiser stops inlining in a function this large)
      let sh = ((fill + 0.6 * rim) / total - 0.2) * (1 / 0.6);
      sh = sh < 0 ? 0 : sh > 1 ? 1 : sh;
      let q = 0.95 * (sh * sh * (3 - 2 * sh)) * (rim > 0.5 * fill ? 0.55 : 1);
      let tq = (0.5 - v) * (1 / 0.45);
      tq = tq < 0 ? 0 : tq > 1 ? 1 : tq;
      tq = tq * tq * (3 - 2 * tq) * 0.7;
      if (q < tq) q = tq;
      if (crackLive) {
        crackAt(s, CK, i);
        const line = CK[0] as number;
        if (line > 0.02) {
          v *= 1 - 0.92 * line;
          const glow = CK[1] as number;
          if (glow > 0.02) {
            v += 0.2 * glow * glowPulse;
            q = q * (1 - glow) + 0.95 * glow;
          }
        }
      }
      v *= fade;
      vf[cell] = v;
      qf[cell] = q;
    }
  }

  // --- local contrast on the lit surface: smooth the splat noise, then bring the relief back --------
  {
    const tmp = c.tmp;
    const sm = c.emb;
    for (let r = 1; r < rows - 1; r++) {
      for (let col = 1; col < cols - 1; col++) {
        const cell = r * cols + col;
        if (win[cell] === 0) continue;
        let sum = 2 * (vf[cell] as number);
        let w = 2;
        const na = cell - 1;
        const nb = cell + 1;
        const nc = cell - cols;
        const nd = cell + cols;
        if (win[na] !== 0) {
          sum += vf[na] as number;
          w++;
        }
        if (win[nb] !== 0) {
          sum += vf[nb] as number;
          w++;
        }
        if (win[nc] !== 0) {
          sum += vf[nc] as number;
          w++;
        }
        if (win[nd] !== 0) {
          sum += vf[nd] as number;
          w++;
        }
        sm[cell] = sum / w;
      }
    }
    for (let r = 1; r < rows - 1; r++) {
      for (let col = 1; col < cols - 1; col++) {
        const cell = r * cols + col;
        if (win[cell] === 0) continue;
        const v0 = sm[cell] as number;
        let sum = 0;
        let cnt = 0;
        const lo = cell - 2;
        const hi = cell + 2;
        const up = cell - 2 * cols;
        const dn = cell + 2 * cols;
        if (win[lo] !== 0) {
          sum += sm[lo] as number;
          cnt++;
        }
        if (win[hi] !== 0) {
          sum += sm[hi] as number;
          cnt++;
        }
        if (up >= 0 && win[up] !== 0) {
          sum += sm[up] as number;
          cnt++;
        }
        if (dn < cols * rows && win[dn] !== 0) {
          sum += sm[dn] as number;
          cnt++;
        }
        const nv = cnt > 0 ? v0 + cfg.contrast * (v0 - sum / cnt) : v0;
        tmp[cell] = nv > 0 ? nv : 0;
      }
    }
    for (let r = 1; r < rows - 1; r++) {
      for (let col = 1; col < cols - 1; col++) {
        const cell = r * cols + col;
        if (win[cell] !== 0) vf[cell] = tmp[cell] as number;
      }
    }
  }

  // --- embers in the sockets (skull): glow from inside the 3D hollows ---------------------------------
  if (cfg.embers.length > 0) drawEmbers(s, c, hs, vs, cx, cy, glowPulse);

  // the background belongs to the frame, not to the (scaled, shifted) head
  const bvs = rows / DESIGN_ROWS;
  drawBackground(s, c, bvs / asp, bvs, cx, rows / 2);
  if (cfg.kind === 'statue' && s.crack.live) drawDust(s, c, hs, vs, cx, cy);

  // --- emit the glyphs ---------------------------------------------------------------------------------
  const { glyphs, colors } = surface;
  const lut = c.lut;
  const pal = c.pal;
  const ditherK = DITHER_STEPS * c.lutStep;
  for (let row = 0; row < rows; row++) {
    const sh = c.rowShift[row] as number;
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const sc = col - sh;
      const j = sc < 0 || sc >= cols ? -1 : row * cols + sc;
      const v = j < 0 ? 0 : (vf[j] as number);
      // faint cells (the haze) thin out with a static scatter instead of ending on a hard edge
      const edge = v < SOFT_EDGE ? ((c.noise[i] as number) / 255 - 0.5) * SOFT_SPREAD : 0;
      if (!(v + edge >= K.EMPTY_L)) {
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
      glyphs[i] = g === 0 ? 1 : g;
      const q = qf[j] as number;
      const pi = (q <= 0 ? 0 : q >= 1 ? PAL_N - 1 : Math.round(q * (PAL_N - 1))) * 3;
      const k = K.COLOR_K + K.COLOR_K_SPAN * (v > 1 ? 1 : v);
      const o = i * 3;
      const r8 = (pal[pi] as number) * k + 0.5;
      const g8 = (pal[pi + 1] as number) * k + 0.5;
      const b8 = (pal[pi + 2] as number) * k + 0.5;
      colors[o] = r8 >= 255 ? 255 : r8 | 0;
      colors[o + 1] = g8 >= 255 ? 255 : g8 | 0;
      colors[o + 2] = b8 >= 255 ? 255 : b8 | 0;
    }
  }
  gradeCells(glyphs, colors, cols * rows, s.mood.day, s.mood.warm);
}

function drawEmbers(
  s: HeadState,
  c: HeadCache,
  hs: number,
  vs: number,
  cx: number,
  cy: number,
  glowPulse: number,
): void {
  const { cols, rows, zb, win, vf, qf, emb, hal, tmp } = c;
  emb.fill(0);
  hal.fill(0);
  tmp.fill(0);
  const glow =
    clamp(
      (0.78 + 0.22 * s.breath) * glowPulse * (1 + 0.14 * s.flicker + 0.06 * (s.breath - 0.5)),
      0,
      1.5,
    ) *
    (1 - 0.95 * s.blink);
  const irisK = s.cfg.eyeGlow;
  const esc = s.cfg.eyeScale;
  const m = s.m;
  const list = s.cfg.embers;
  const size = s.eyeSize;
  for (let e = 0; e < list.length; e++) {
    const p = list[e] as readonly [number, number, number];
    // the socket anchors the pupil in 3D: it moves inside the cavity and turns with the head;
    // the iris glow trails the pupil a little, which reads as depth
    for (let layer = 0; layer < 2; layer++) {
      const k = layer === 0 ? 0.55 : 1;
      const px = p[0] + s.eyeX * k;
      const py = p[1] + s.eyeY * k;
      const pz = p[2] - 1.2 * (1 - k);
      const ex = (m[0] as number) * px + (m[1] as number) * py + (m[2] as number) * pz;
      const ey = (m[3] as number) * px + (m[4] as number) * py + (m[5] as number) * pz;
      const ez = (m[6] as number) * px + (m[7] as number) * py + (m[8] as number) * pz;
      const ecx = cx + ex * hs - 0.5;
      const ecy = cy - ey * vs - 0.5;
      // iris: wide crimson glow; pupil: a 1-2 cell hot core
      const sx =
        (layer === 0 ? 2.1 : 0.62 * size) * (layer === 0 ? (0.9 + 0.2 * size) * esc : 1) * hs;
      const sy =
        (layer === 0 ? 1.55 : 0.5 * size) * (layer === 0 ? (0.9 + 0.2 * size) * esc : 1) * vs;
      const wx = sx * 3.4;
      const wy = sy * 3.4;
      const c0 = Math.max(0, Math.floor(ecx - wx));
      const c1 = Math.min(cols - 1, Math.ceil(ecx + wx));
      const r0 = Math.max(0, Math.floor(ecy - wy));
      const r1 = Math.min(rows - 1, Math.ceil(ecy + wy));
      for (let r = r0; r <= r1; r++) {
        for (let col = c0; col <= c1; col++) {
          const cell = r * cols + col;
          const dx = col - ecx;
          const dy = r - ecy;
          const g2 = (dx * dx) / (sx * sx) + (dy * dy) / (sy * sy);
          const surf = zb[cell] as number;
          // the glow is hidden by anything nearer to the viewer than itself
          const vis = clamp01((ez + 1.2 - surf) / 2.2);
          const core = Math.exp(-g2 * 0.5) * vis * glow * (layer === 0 ? irisK : 1);
          if (layer === 0) {
            if (core * 0.8 > (emb[cell] as number)) emb[cell] = core * 0.8;
            const near = surf > -1e8 ? Math.exp(-(((surf - ez) / 9) ** 2)) : 0;
            const halo = 0.5 * Math.exp(-g2 * 0.09) * near * glow;
            if (halo > (hal[cell] as number)) hal[cell] = halo;
          } else if (core > (tmp[cell] as number)) tmp[cell] = core;
        }
      }
    }
  }
  // compose: halo on nearby walls, iris glow, hot pupil
  for (let cell = 0; cell < cols * rows; cell++) {
    const h = hal[cell] as number;
    const em = emb[cell] as number;
    const pc = tmp[cell] as number;
    if (h > 0.01 && win[cell] !== 0) {
      const hw = clamp01(h * 1.6);
      qf[cell] = (qf[cell] as number) * (1 - hw) + 0.95 * hw;
      vf[cell] = Math.max(vf[cell] as number, h * 0.5);
    }
    if (em > 0.01) {
      const ew = clamp01(em * 1.6);
      qf[cell] = (qf[cell] as number) * (1 - ew) + 0.9 * ew;
      if (em * 0.8 > (vf[cell] as number)) vf[cell] = em * 0.8;
    }
    if (pc > 0.12) {
      const pw = clamp01(pc * 1.8);
      qf[cell] = (qf[cell] as number) * (1 - pw) + 0.2 * pw;
      if (pc > (vf[cell] as number)) vf[cell] = Math.min(1.1, pc * (1 + 0.35 * s.eyeSize));
    }
  }
}

/** Plots a background dot (brightness `b`, capped) into a cell the head left empty. */
function dot(c: HeadCache, col: number, row: number, z: number, b: number): void {
  if (col < 0 || row < 0 || col >= c.cols || row >= c.rows) return;
  const i = row * c.cols + col;
  if (c.win[i] !== 0 && (c.zb[i] as number) > z) return;
  if (c.win[i] !== 0) return;
  const v = b < BG_CAP ? b : BG_CAP;
  if (v > (c.vf[i] as number)) c.vf[i] = v;
}

/** The quiet background of each theme: orbiting motes and turntable rings (statue) or rising embers (skull). */
function drawBackground(
  s: HeadState,
  c: HeadCache,
  hs: number,
  vs: number,
  cx: number,
  cy: number,
): void {
  const t = s.bgTime;
  const pulse = 1 + 0.5 * s.env + 0.5 * s.flash;
  const dotB = BG_DOTS * pulse * (1 + NIGHT_DOTS * nightOf(s.mood));
  const tilt = s.cfg.tilt;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  if (s.cfg.kind === 'statue') {
    // Two faint rings on the turntable (they turn with the statue) and slow motes orbiting it.
    for (let ring = 0; ring < 2; ring++) {
      const count = ring === 0 ? 40 : 24;
      const radius = ring === 0 ? 47 : 33;
      for (let k = 0; k < count; k++) {
        const a = (k / count) * TAU + t * (ring === 0 ? 0.1 : -0.14);
        const x = radius * Math.cos(a);
        const z0 = radius * Math.sin(a);
        const y0 = -33;
        const yv = y0 * ct - z0 * st;
        const zv = y0 * st + z0 * ct;
        const front = 0.55 + 0.45 * (zv / radius);
        dot(c, Math.floor(cx + x * hs), Math.floor(cy - yv * vs), zv, dotB * front * 0.9);
      }
    }
    for (let k = 0; k < 34; k++) {
      const o = k * BG_STRIDE;
      const radius = c.bg[o] as number;
      const y0 = c.bg[o + 1] as number;
      const a = (c.bg[o + 3] as number) + t * (c.bg[o + 2] as number);
      const x = radius * Math.cos(a);
      const z0 = radius * Math.sin(a);
      const bob = 1.6 * Math.sin(t * (c.bg[o + 4] as number) + k);
      const yy = y0 + bob;
      const yv = yy * ct - z0 * st;
      const zv = yy * st + z0 * ct;
      const front = 0.45 + 0.55 * (0.5 + 0.5 * (zv / radius));
      dot(c, Math.floor(cx + x * hs), Math.floor(cy - yv * vs), zv, dotB * front);
    }
  } else {
    // Embers rising from below, drifting sideways, fading as they climb.
    for (let k = 0; k < 40; k++) {
      const o = k * BG_STRIDE;
      const life = (t * (c.bg[o] as number) + (c.bg[o + 1] as number)) % 1;
      const x0 = c.bg[o + 2] as number;
      const sway = 4 * Math.sin(t * (c.bg[o + 3] as number) + k * 1.7);
      const yy = -40 + life * 84;
      const z0 = c.bg[o + 4] as number;
      const fade = Math.sin(life * Math.PI) ** 1.5 * (1 - 0.55 * life);
      dot(c, Math.floor(cx + (x0 + sway) * hs), Math.floor(cy - yy * vs), z0, dotB * fade);
    }
  }
}

/** One-line read-out of the live values. */
export function formatHead(s: HeadState): string {
  const f = (v: number): string => v.toFixed(2);
  return `yaw ${f(s.yaw)} pitch ${f(s.pitch)} jaw ${f(s.jawAngle)} typing ${f(s.typing)} env ${f(s.env)} click ${s.clickCount}`;
}

/**
 * Builds the grid caches for the theme's own grid and renders one throwaway frame on a synthetic
 * surface, so the first real frame pays neither the buffers nor the JIT warm-up. Touches only the
 * cache (the simulation state is untouched).
 */
export function warmUp(s: HeadState): void {
  const { cols, rows } = K.GRID;
  const chars = Object.freeze([...EYE_CHARSET]);
  const coverage = Object.freeze(
    chars.map((ch, i) => (ch === ' ' ? 0 : 0.01 + (i / chars.length) * 0.34)),
  );
  const surface: ThemeSurface = {
    cols,
    rows,
    cellAspect: K.CELL_ASPECT,
    glyphs: new Uint16Array(cols * rows),
    colors: new Uint8Array(cols * rows * 3),
    chars,
    coverage,
  };
  const fx: MutableEffects = { ...DEFAULT_EFFECTS_SHAPE };
  for (let i = 0; i < 3; i++) renderHead(s, surface, fx);
}

const DEFAULT_EFFECTS_SHAPE: MutableEffects = {
  tear: 0,
  split: 0,
  scan: 0,
  seed: 0,
  splitCells: 0,
};
