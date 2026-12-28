import type { MutableEffects } from '@asci/engine';
import type { ThemeSurface } from '../types';
import { clamp, clamp01, hash4, lerp, rand4 } from '../math';
import * as K from '../eye/constants';
import { EYE_CHARSET } from '../eye/tables';
import { CRACK_REACH, MAX_IMPACTS } from './crack';
import { gradeCells } from '../common/mood';
import {
  clearSplat,
  createSplatScene,
  setView,
  splatPoints,
  type SplatPoints,
  type SplatScene,
} from '../common/splat3d';
import {
  commitShade,
  createShadeParams,
  shadeCells,
  sharpenCells,
  type ShadeParams,
} from '../common/splat3d-shade';
import { ensureLut, writeCells } from '../common/splat3d-output';
import {
  BG_PARTICLES,
  BG_STRIDE,
  BG_CAP,
  TEX_H,
  TEX_W,
  buildField,
  drawParticles,
  fillField,
} from './background';
import { lightInModel, transformPoints, viewNormal } from './pose';
import { BURST_LEN, CRACK_HEAL, CRACK_HOLD, CRACK_SPEED, type HeadState } from './state';

/** Design rows: the model is drawn at `rows / DESIGN_ROWS` cells per model row. */
const DESIGN_ROWS = 74;
/** Burst glitch levels. */
const BURST_TEAR = 0.12;
const BURST_SCAN = 0.25;
const AMBIENT_TEAR = 0.05;
const AMBIENT_SPLIT = 0.8;
const AMBIENT_SCAN = 0.12;
/** Statue click: duration of the light split. */
const STATUE_FX_LEN = 0.18;
export { BG_CAP };
/**
 * Mood. PC load 1 raises, per kind (skull / statue): the eye glow and the rim light (the background
 * has its own mood terms in `background.ts`). All are zero-neutral.
 */
const LOAD_GLOW_SKULL = 0.3;
const LOAD_GLOW_STATUE = 0.15;
const LOAD_RIM_SKULL = 0.12;
const LOAD_RIM_STATUE = 0.3;
export { ensureLut };

export interface HeadCache extends SplatScene {
  /** Scratch of `drawEmbers`: iris glow, halo on nearby walls and hot pupil per cell. */
  readonly emb: Float32Array;
  readonly hal: Float32Array;
  readonly tmp: Float32Array;
  /** Static background field behind the head (0..1), see `background.ts`. */
  readonly haze: Float32Array;
  /** Tileable noise texture that gives the field its drifting body. */
  readonly tex: Float32Array;
  /** Fade of the background toward the frame edge, 0..1 (static). */
  readonly edge: Float32Array;
  /** Blurred head coverage and its horizontal pass (scratch of `fillField`). */
  readonly occ: Float32Array;
  readonly occTmp: Float32Array;
  /** Scalar arguments of the background's streak routine (see `background.ts`). */
  readonly sp: Float64Array;
  /** Static per-particle constants of the background (see `drawBackground`), `BG_STRIDE` each. */
  readonly bg: Float64Array;
  /** Fracture state of the shaded point. */
  readonly ck: Float64Array;
  /** The state's transformed cloud, as the splat core reads it. */
  readonly points: SplatPoints;
  readonly shade: ShadeParams;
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
    ...createSplatScene(cols, rows, cellAspect, s.cfg, coverageLength, 'head'),
    emb: new Float32Array(n),
    hal: new Float32Array(n),
    tmp: new Float32Array(n),
    haze: new Float32Array(n),
    tex: new Float32Array(TEX_W * TEX_H),
    edge: new Float32Array(n),
    occ: new Float32Array(n),
    occTmp: new Float32Array(n),
    sp: new Float64Array(10),
    bg: new Float64Array(BG_PARTICLES * BG_STRIDE),
    ck: new Float64Array(2),
    points: { x: s.vx, y: s.vy, z: s.vz, face: s.wz, lit: s.wl, ao: s.model.ao },
    shade: createShadeParams(s.cfg),
  };
  // the statue dissolves toward the bottom of the frame
  if (s.cfg.kind === 'statue') {
    const fadeFrom = rows * 0.83;
    const fadeTo = rows * 0.985;
    for (let r = 0; r < rows; r++) {
      const ft = Math.min(1, Math.max(0, (r + 0.5 - fadeFrom) / (fadeTo - fadeFrom)));
      c.rowGain[r] = 1 - ft * ft * (3 - 2 * ft);
    }
  }
  buildField(s, c, asp);
  return c;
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
        c.dim[cell] = 1;
        c.dim[cell] = 1;
      }
    }
  }
}

/** View normals of the cell winners (the jaw points follow the opened jaw). */
function resolveHeadNormals(s: HeadState, c: HeadCache): void {
  const { win, normals } = c;
  for (let cell = 0; cell < win.length; cell++) {
    const wi = win[cell] as number;
    if (wi !== 0) viewNormal(s, wi - 1, normals, cell * 3);
  }
}

/** Dark hairlines with a brief warm glow over the shaded stone. */
function applyCracks(s: HeadState, c: HeadCache, glowPulse: number): void {
  const { win, toneRaw, coordRaw, ck } = c;
  for (let cell = 0; cell < win.length; cell++) {
    const wi = win[cell] as number;
    if (wi === 0) continue;
    crackAt(s, ck, wi - 1);
    const line = ck[0] as number;
    if (line <= 0.02) continue;
    let v = (toneRaw[cell] as number) * (1 - 0.92 * line);
    const glow = ck[1] as number;
    if (glow > 0.02) {
      v += 0.2 * glow * glowPulse;
      coordRaw[cell] = (coordRaw[cell] as number) * (1 - glow) + 0.95 * glow;
    }
    toneRaw[cell] = v;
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
  const vs = (rows / DESIGN_ROWS) * cfg.scale;
  const hs = vs / asp;
  const cx = cols / 2;
  const cy = rows / 2 - (cfg.offsetY * rows) / DESIGN_ROWS;
  const n = s.model.n;

  lightInModel(s, c.lx[0] as number, c.lx[1] as number, c.lx[2] as number);
  transformPoints(s);
  setView(c, vs, cx, cy, s.model.radius);
  clearSplat(c);
  splatPoints(c, c.points, 0, n);

  // --- shade the visible surface -------------------------------------------------------------------
  const ld = s.mood.load;
  const skull = cfg.kind === 'skull';
  c.shade.exposure = 1 + 0.05 * s.flicker + 0.04 * (s.breath - 0.5) + 0.08 * s.typing * s.flicker;
  c.shade.rim =
    cfg.rim *
    (1 + 1.8 * s.env + 1.0 * s.flash) *
    (1 + (skull ? LOAD_RIM_SKULL : LOAD_RIM_STATUE) * ld);
  const glowPulse =
    (1 + 0.7 * s.env + 0.9 * s.flash) * (1 + (skull ? LOAD_GLOW_SKULL : LOAD_GLOW_STATUE) * ld);
  fillField(s, c); // the background field goes into the cells the head leaves empty
  resolveHeadNormals(s, c);
  shadeCells(c, c.points, c.shade);
  if (cfg.kind === 'statue' && s.crack.live) applyCracks(s, c, glowPulse);
  commitShade(c);
  sharpenCells(c);

  // --- embers in the sockets (skull): glow from inside the 3D hollows ---------------------------------
  if (cfg.embers.length > 0) drawEmbers(s, c, hs, vs, cx, cy, glowPulse);

  // the background belongs to the frame, not to the (scaled, shifted) head
  drawParticles(s, c);
  if (cfg.kind === 'statue' && s.crack.live) drawDust(s, c, hs, vs, cx, cy);

  writeCells(c, surface);
  gradeCells(surface.glyphs, surface.colors, cols * rows, s.mood.day, s.mood.warm);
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
      c.dim[cell] = 1;
      if (em * 0.8 > (vf[cell] as number)) vf[cell] = em * 0.8;
    }
    if (pc > 0.12) {
      const pw = clamp01(pc * 1.8);
      qf[cell] = (qf[cell] as number) * (1 - pw) + 0.2 * pw;
      c.dim[cell] = 1;
      if (pc > (vf[cell] as number)) vf[cell] = Math.min(1.1, pc * (1 + 0.35 * s.eyeSize));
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
