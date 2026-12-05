import type { MutableEffects } from '@asci/engine';
import type { ThemeSurface } from '../types';
import { clamp, lerp, rand4 } from '../math';
import { gradeCells } from '../common/mood';
import { CH } from './channels';
import * as K from './constants';
import {
  frameOf,
  irisFrameInto,
  pupilOffsetX,
  pupilOffsetY,
  type EyeState,
  type IrisFrame,
} from './state';
import {
  EYE_CHARSET,
  G_DASH,
  G_EQ,
  LUT_N,
  buildTables,
  copySpokes,
  ensureLut,
  resolveGlyphsInto,
  type EyeTables,
  type FrameConsts,
} from './tables';

export { EYE_CHARSET };

/** The vertical-hold smear shows while the lid opening is below this. */
const SMEAR_LID_MAX = 0.3;
/** Centre of the limbal ring (rows from the iris centre). */
const RING_C = K.IRIS_R - K.RING_W / 2;
/** Tear streaks over empty cells: share drawn and brightness. */
const TEAR_DASH_SHARE = 0.55;
const TEAR_DASH_BRIGHT = 0.75;

// The cell loops use these module-local copies of the tiny shared helpers (the same values and
// code as `../math`): a function or constant imported from another module is reached through an
// accessor under the test transform, which keeps it from being inlined and boxes its numbers.
const W_LUM = 0;
const W_Q = 1;
const W_ANG = 2;
const W_RI = 3;
const INV255 = 1 / 255;
const TAU = Math.PI * 2;
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

// Constants of the cell loops, copied out of the namespaces once so that the loops read plain
// module constants (the same doubles, folded exactly as the original expressions were).
const EMPTY_L = K.EMPTY_L;
const COLOR_K = K.COLOR_K;
const COLOR_K_SPAN = K.COLOR_K_SPAN;
const LUT_TOP = LUT_N - 1;
const BALL_FROM = K.BALL_FROM;
const BALL_SPAN = K.BALL_TO - K.BALL_FROM;
const BALL_DIM = K.BALL_DIM;
const SHADE_UP_MIN = K.SHADE_UP_MIN;
const SHADE_UP_REST = 1 - K.SHADE_UP_MIN;
const SHADE_UP_SPAN = K.SHADE_UP_ROWS - 0;
const SHADE_LO_MIN = K.SHADE_LO_MIN;
const SHADE_LO_REST = 1 - K.SHADE_LO_MIN;
const SHADE_LO_SPAN = K.SHADE_LO_ROWS - 0;
const LID_SOFT_SPAN = K.LID_SOFT - 0;
const RING_CORE = K.RING_CORE;
const RING_SPAN = K.RING_CORE + K.RING_SOFT - K.RING_CORE;
const SCLERA_L = K.SCLERA_L;
const SCLERA_NOISE = K.SCLERA_NOISE;
const SCLERA_NOISE_DARK = K.SCLERA_NOISE_DARK;
const SCLERA_BAND = K.SCLERA_BAND;
const SCLERA_TINT = K.SCLERA_TINT;
const SCLERA_TINT_FROM = K.SCLERA_TINT_FROM;
const SCLERA_TINT_SPAN = 1 - K.SCLERA_TINT_FROM;
const SCLERA_TINT_RIGHT = K.SCLERA_TINT_RIGHT;
const SHADOW_LO = 0.5;
const SHADOW_SPAN = 1.15 - 0.5;
const LID_LINE_LO = K.LID_LINE_LO;
const LID_LINE_SPAN = K.LID_LINE_HI - K.LID_LINE_LO;
const FADE_SPAN = 3 - 0;
const FADE_EDGE_SPAN = 1 - 0.7;
const PUPIL_RAGGED = K.PUPIL_RAGGED;
const PUPIL_EDGE_SPAN = K.PUPIL_EDGE - 0;
const GLINT_R = K.GLINT_R;
const GLINT_L = K.GLINT_L;
const FIBRE_N = K.FIBRE_N;
const FIBRE_DEPTH = K.FIBRE_DEPTH;
const IRIS_L = K.IRIS_L;
const SPOKE_BOOST = K.SPOKE_L_BOOST - 1;
const SPOKE_SOLID_Q = K.SPOKE_SOLID_Q;
const SKIN_Q = K.SKIN_Q;
const SPOKE_R_IN = K.SPOKE_R_IN;
const SPOKES = K.SPOKES;
const SPOKES_PER_TURN = K.SPOKES / TAU;
const MOTTLE = K.MOTTLE;
const WIDEN_IN = K.SPOKE_WIDEN_IN;
const WIDEN = K.SPOKE_WIDEN;
const TIP_FADE = K.SPOKE_TIP_FADE;
const SPOKE_EDGE_SPAN = 1.1 - 0.55;
const WASH_SPAN = 1 - 0.85;
const FLUSH_SPAN = 1 - 0.92;

/**
 * The tables for this surface: built once per (cols, rows, seed, ramp length). The glyph slots and
 * the brightness lookup follow the surface `chars` and `coverage`: the same arrays as last time cost
 * two comparisons, a pair with other identities is compared by value (a few comparisons, no rebuild
 * when nothing changed).
 */
export function ensureTables(s: EyeState, surface: ThemeSurface): EyeTables {
  let t = s.tables;
  if (
    t === null ||
    t.cols !== surface.cols ||
    t.rows !== surface.rows ||
    t.seed !== s.seed ||
    t.lutCoverage.length !== surface.coverage.length
  ) {
    t = buildTables(s.seed, surface.cols, surface.rows, surface.coverage.length);
    copySpokes(t, s);
    s.tables = t;
  }
  if (t.charsRef !== surface.chars || t.covRef !== surface.coverage) {
    resolveGlyphsInto(t.glyph, surface.chars);
    ensureLut(t, surface.coverage, surface.chars);
    t.charsRef = surface.chars;
    t.covRef = surface.coverage;
  }
  return t;
}

// --- colour ----------------------------------------------------------------------------------

/** The palette as flat red, green, blue triples, and the step from each stop to the next. */
const PAL_LAST = K.PALETTE.length - 1;
const PAL = new Float64Array(K.PALETTE.length * 3);
const PAL_STEP = new Float64Array(K.PALETTE.length * 3);
for (let k = 0; k < K.PALETTE.length; k++) {
  const a = K.PALETTE[k] as readonly [number, number, number];
  const b = K.PALETTE[k + 1] ?? a;
  for (let j = 0; j < 3; j++) {
    PAL[k * 3 + j] = a[j] as number;
    PAL_STEP[k * 3 + j] = (b[j] as number) - (a[j] as number);
  }
}

const byte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/**
 * Writes glyph `g` in palette tone `q` (0..1, 0 white .. 1 crimson core, evenly spaced stops of
 * `K.PALETTE`) scaled by brightness `k`.
 */
export function put(
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  g: number,
  q: number,
  k: number,
): void {
  glyphs[i] = g;
  const x = q <= 0 ? 0 : q >= 1 ? PAL_LAST : q * PAL_LAST;
  const p = (x >= PAL_LAST ? PAL_LAST - 1 : Math.floor(x)) | 0;
  const m = x - p;
  const o = i * 3;
  const b = p * 3;
  colors[o] = byte(((PAL[b] as number) + (PAL_STEP[b] as number) * m) * k);
  colors[o + 1] = byte(((PAL[b + 1] as number) + (PAL_STEP[b + 1] as number) * m) * k);
  colors[o + 2] = byte(((PAL[b + 2] as number) + (PAL_STEP[b + 2] as number) * m) * k);
}

/**
 * The colour `put` writes for tone `q` at brightness `k`, as three bytes: for glyphs that are drawn
 * in the same colour many times (tear streaks, full-width lines), so that the cells then cost no
 * boxed numbers.
 */
export function inkOf(q: number, k: number): Uint8Array {
  const out = new Uint8Array(3);
  put(new Uint16Array(1), out, 0, 1, q, k);
  return out;
}

/** `put` of a colour made by `inkOf`. */
export function putInk(
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  g: number,
  ink: Uint8Array,
): void {
  glyphs[i] = g;
  const o = i * 3;
  colors[o] = ink[0] as number;
  colors[o + 1] = ink[1] as number;
  colors[o + 2] = ink[2] as number;
}

/** Full-width red lines (the scramble of a hard click, the chroma line of an ambient glitch). */
export const LINE_INK = inkOf(1, 1);
const DASH_INK = inkOf(0, TEAR_DASH_BRIGHT);

/**
 * The second stage: the brightness in register `W_LUM` (0..1) to a glyph through the density ramp,
 * with the static per-cell dither (+-half of `DITHER_STEPS` ramp steps), in the tone of register
 * `W_Q`. Darker than `EMPTY_L` stays an empty cell. Values travel in registers, so that the call
 * boxes no doubles.
 */
export function emit(t: EyeTables, glyphs: Uint16Array, colors: Uint8Array, i: number): void {
  const w = t.w;
  const lum = w[W_LUM] as number;
  if (!(lum >= EMPTY_L)) return;
  const v = lum + (t.dither[i] as number);
  const idx = v <= 0 ? 0 : v >= 1 ? LUT_TOP : Math.round(v * LUT_TOP);
  const g = t.lut[idx] as number;
  glyphs[i] = g === 0 ? 1 : g;
  const q = w[W_Q] as number;
  const x = q <= 0 ? 0 : q >= 1 ? PAL_LAST : q * PAL_LAST;
  const p = (x >= PAL_LAST ? PAL_LAST - 1 : Math.floor(x)) | 0;
  const m = x - p;
  const k = COLOR_K + COLOR_K_SPAN * (lum > 1 ? 1 : lum);
  const o = i * 3;
  const b = p * 3;
  colors[o] = byte(((PAL[b] as number) + (PAL_STEP[b] as number) * m) * k);
  colors[o + 1] = byte(((PAL[b + 1] as number) + (PAL_STEP[b + 1] as number) * m) * k);
  colors[o + 2] = byte(((PAL[b + 2] as number) + (PAL_STEP[b + 2] as number) * m) * k);
}

/** `emit` for callers outside the hot loops: brightness `lum` in tone `q`. */
export function shadeCell(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  lum: number,
  q: number,
): void {
  t.w[W_LUM] = lum;
  t.w[W_Q] = q;
  emit(t, glyphs, colors, i);
}

// --- cell-level glitch -----------------------------------------------------------------------

/**
 * Replaces cells [c0, c1) of row `r` with the same row's content displaced by `k` cells (as dash
 * glyphs when `streak` is set).
 */
export function shiftSegment(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  r: number,
  c0: number,
  c1: number,
  k: number,
  streak = false,
): void {
  const { cols, rowGlyphs, rowColors } = t;
  const base = r * cols;
  for (let c = 0; c < cols; c++) {
    rowGlyphs[c] = glyphs[base + c] as number;
    rowColors[c * 3] = colors[(base + c) * 3] as number;
    rowColors[c * 3 + 1] = colors[(base + c) * 3 + 1] as number;
    rowColors[c * 3 + 2] = colors[(base + c) * 3 + 2] as number;
  }
  const lo = Math.max(0, c0);
  const hi = Math.min(cols, c1);
  for (let c = lo; c < hi; c++) {
    const src = c - k;
    const o = (base + c) * 3;
    if (src < 0 || src >= cols) {
      glyphs[base + c] = 0;
      colors[o] = 0;
      colors[o + 1] = 0;
      colors[o + 2] = 0;
    } else {
      // A thin tear reads as a dash streak across the lattice.
      const moved = rowGlyphs[src] as number;
      glyphs[base + c] = streak && moved !== 0 ? (t.glyph[G_DASH] as number) : moved;
      colors[o] = rowColors[src * 3] as number;
      colors[o + 1] = rowColors[src * 3 + 1] as number;
      colors[o + 2] = rowColors[src * 3 + 2] as number;
    }
  }
}

/**
 * Tears of a short burst or of the recovering frames of a hard click: `countMin + 0..countSpan-1`
 * one-row segments of 15-50 cells whose rows are STRATIFIED over the whole height (one per band,
 * new rows every frame), plus one aimed at the pupil and one running most of the width.
 */
export function burstTears(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
  pupilCol: number,
  pupilRow: number,
  pupilRows: number,
  countMin: number,
  countSpan: number,
): void {
  const { cols, rows } = t;
  const n = countMin + Math.floor(rand4(fi, 0, seed, CH.TEAR_COUNT) * countSpan);
  const band = rows / n;
  for (let j = 0; j < n + 2; j++) {
    let r: number;
    let len = 15 + Math.floor(rand4(fi, j, seed, CH.TEAR_LEN) * 36);
    let mid = rand4(fi, j, seed, CH.BURST_COL) * cols;
    if (j < n) {
      r = Math.floor((j + rand4(fi, j, seed, CH.BURST_BAND)) * band);
    } else if (j === n) {
      // Through the pupil, straddling its rim.
      r = Math.round(pupilRow + (rand4(fi, j, seed, CH.TEAR_ROW) - 0.5) * 2 * pupilRows);
      const side = rand4(fi, j, seed, CH.TEAR_SIDE) < 0.5 ? -1 : 1;
      mid = pupilCol + side * pupilRows * (0.5 + rand4(fi, j, seed, CH.TEAR_MID));
    } else {
      r = Math.floor(rand4(fi, j, seed, CH.BURST_FULL) * rows);
      len = Math.floor(cols * 0.85);
      mid = cols / 2;
    }
    r = clamp(r, 0, rows - 1);
    const k =
      (rand4(fi, j, seed, CH.TEAR_DIR) < 0.5 ? -1 : 1) *
      (4 + Math.floor(rand4(fi, j, seed, CH.TEAR_MAG) * 11));
    const c0 = Math.round(mid - len / 2);
    shiftSegment(t, glyphs, colors, r, c0, c0 + len, k, true);
    // Over empty cells the tear shows as a thin dashed white streak.
    for (let c = Math.max(0, c0); c < Math.min(cols, c0 + len); c++) {
      const i = r * cols + c;
      if (
        glyphs[i] === 0 &&
        rand4(c + fi * cols, r + 1000 * j, seed, CH.TEAR_DASH) < TEAR_DASH_SHARE
      ) {
        putInk(glyphs, colors, i, t.glyph[G_DASH] as number, DASH_INK);
      }
    }
  }
}

/**
 * The scramble of the shut-lid frames of a hard click: single rows and blocks of 1-3 rows of the
 * WHOLE frame displaced, plus 3-5 full-width red one-row lines (the same rows on the first three
 * frames, as in the reference).
 */
export function scramble(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
): void {
  const { cols, rows } = t;
  const eq = t.glyph[G_EQ] as number;
  for (let r = 0; r < rows;) {
    const h = 1 + Math.floor(rand4(r, fi, seed, CH.OD_BLOCK) * 3);
    if (rand4(r, fi, seed, CH.OD_ON) < 0.66) {
      const mag = 2 + Math.floor(rand4(r, fi, seed, CH.OD_MAG) * 24);
      const k = rand4(r, fi, seed, CH.OD_DIR) < 0.5 ? -mag : mag;
      for (let rr = r; rr < r + h && rr < rows; rr++)
        shiftSegment(t, glyphs, colors, rr, 0, cols, k);
    }
    r += h;
  }
  const lineFrame = fi < 3 ? 0 : fi;
  const lines = 3 + Math.floor(rand4(lineFrame, 0, seed, CH.OD_LINES) * 3);
  for (let j = 0; j < lines; j++) {
    const r = Math.floor(rand4(lineFrame, j, seed, CH.OD_LINE_ROW) * rows);
    for (let c = 0; c < cols; c++) {
      if (rand4(c, r + 1000 * j, seed, CH.OD_LINE_GAPS) < 0.1) continue;
      putInk(glyphs, colors, r * cols + c, eq, LINE_INK);
    }
  }
}

/**
 * The "vertical hold" smear of a shut lid: in the rows `r0..r1` of columns `c0..c1` the picture is
 * held and repeated downward column-wise. Columns come in groups 1-4 wide; each group copies the
 * cell at its source row (`src`, a little different per group) over the rest of the band, so a
 * textured column becomes a solid bar and an empty source leaves a dark gap.
 */
function smear(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  seed: number,
  c0: number,
  c1: number,
  src: number,
  r1: number,
  gapShare: number,
): void {
  const { cols, rows } = t;
  let c = Math.max(0, c0);
  const end = Math.min(cols, c1);
  let group = 0;
  while (c < end) {
    const w = 1 + Math.floor(rand4(group, src, seed, CH.BAR_LEN) * 4);
    let s0 = Math.min(rows - 1, src + Math.floor(rand4(group, src, seed, CH.BAR_TONE) * 4));
    // The held cell is the nearest inked one at or above the source row (within 8 rows).
    for (let up = 0; up < 8 && s0 - up >= 0 && glyphs[(s0 - up) * cols + c] === 0; up++) {
      if (s0 - up - 1 < 0 || glyphs[(s0 - up - 1) * cols + c] !== 0) {
        s0 = Math.max(0, s0 - up - 1);
        break;
      }
    }
    // A dropped group leaves a dark gap.
    const gap = rand4(group, src, seed, CH.BAR_ON) < gapShare;
    for (let k = 0; k < w && c + k < end; k++) {
      const cc = c + k;
      const so = (s0 * cols + c) * 3;
      const sg = glyphs[s0 * cols + c] as number;
      for (let r = s0 + 1; r < Math.min(rows, r1); r++) {
        const o = (r * cols + cc) * 3;
        const i = r * cols + cc;
        if (gap || sg === 0) {
          glyphs[i] = 0;
          colors[o] = colors[o + 1] = colors[o + 2] = 0;
        } else {
          glyphs[i] = sg;
          colors[o] = colors[so] as number;
          colors[o + 1] = colors[so + 1] as number;
          colors[o + 2] = colors[so + 2] as number;
        }
      }
    }
    c += w;
    group++;
  }
}

/** Both smears of a shut lid: the bottom band and the patch in the top-left corner. */
function smearBands(t: EyeTables, glyphs: Uint16Array, colors: Uint8Array, seed: number): void {
  const { cols, rows } = t;
  smear(t, glyphs, colors, seed, 0, cols, rows - 12, rows, 0.3);
  smear(t, glyphs, colors, seed + 1, Math.floor(cols * 0.03), Math.floor(cols * 0.27), 1, 18, 0.3);
}

// --- the eye ---------------------------------------------------------------------------------

/** Writes every effect level (all zero, and the default split width, outside the events). */
export function setEffects(s: EyeState, fx: MutableEffects, fi: number): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = K.DEFAULT_SPLIT_CELLS;
  if (s.phase === 'burst') {
    // Split strength rises through the burst and cuts off with it.
    const p = clamp01(fi / 6);
    fx.tear = K.BURST_TEAR;
    fx.split = lerp(K.BURST_SPLIT[0], K.BURST_SPLIT[1], p);
    fx.splitCells = lerp(K.BURST_SPLIT_CELLS[0], K.BURST_SPLIT_CELLS[1], p);
    fx.seed = s.burstSeed >>> 0;
  } else if (s.phase === 'overdrive') {
    if (fi < K.HARD_SHUT_FRAMES) {
      fx.tear = K.HARD_HEAVY_TEAR;
      fx.split = 1;
      fx.splitCells = K.HARD_HEAVY_SPLIT_CELLS;
      fx.scan = K.HARD_HEAVY_SCAN;
    } else {
      const p = clamp01((fi - K.HARD_SHUT_FRAMES) / 7);
      fx.tear = K.HARD_LIGHT_TEAR;
      fx.split = lerp(K.HARD_LIGHT_SPLIT[0], K.HARD_LIGHT_SPLIT[1], p);
      fx.splitCells = lerp(K.HARD_LIGHT_SPLIT_CELLS[0], K.HARD_LIGHT_SPLIT_CELLS[1], p);
    }
    fx.seed = s.burstSeed >>> 0;
  }
}

/**
 * Copies what the frame reads of the state into the frame constants. It is the only place that
 * reads the state object (host-visible, so it may be extended or replaced), so the code that does
 * the arithmetic never depends on the state's shape.
 */
function captureState(s: EyeState, F: FrameConsts): void {
  F.yaw = s.yaw;
  F.pitch = s.pitch;
  F.pupil = s.pupil;
  F.threat = s.threat;
  F.flush = s.flush;
  F.lidOpen = s.lidOpen;
  F.lidDrop = s.lidDrop;
  F.phase = s.spokePhase;
  F.load = s.mood.load;
  F.tremor = s.tremorT;
  F.squint = 0;
  F.flash = 0;
}

/**
 * Frame constants shared by both eyes (gaze, pupil, iris frame, spoke reach and width for this
 * threat) in `t.f`, and the geometry of the columns and rows that the cell loops share (the lit
 * sphere's and the iris frame's coordinates per column and per row, squared where they are summed).
 * The caller fills the lid curves.
 */
/** Extra flush share at full load (the crimson eye's hover tint is about 0.33 at full flush). */
export const LOAD_FLUSH_Q = 0.06;

export function prepareCommon(s: EyeState, surface: ThemeSurface, t: EyeTables): void {
  const { cols, rows } = surface;
  const F = t.f;
  const iris: IrisFrame = F.iris;
  captureState(s, F);
  F.asp = surface.cellAspect;
  F.ik = K.GRID.rows / rows;
  F.kk = 1 / F.ik;
  F.cx = cols / 2;
  F.cyD = K.GRID.rows * K.CENTRE_ROW;
  F.pcx = pupilOffsetX(F.yaw, F.pitch);
  F.pcy = pupilOffsetY(F.pitch);
  irisFrameInto(iris, F.yaw, F.pitch);
  F.ix = iris.ix;
  F.iy = iris.iy;
  F.isx = iris.sx;
  F.isy = iris.sy;
  F.dxn = (F.pcx - iris.ix) / iris.sx;
  F.dyn = (F.pcy - iris.iy) / iris.sy;
  F.d2 = F.dxn * F.dxn + F.dyn * F.dyn;
  F.pupilR = K.PUPIL_R * F.pupil;
  if (F.load > K.TREMOR_FROM) {
    // a faint tremor of the pupil under a high load (the radius only, never the position)
    const k = (F.load - K.TREMOR_FROM) * (1 / (1 - K.TREMOR_FROM));
    F.pupilR *= 1 + K.TREMOR_DEPTH * k * Math.sin(F.tremor * (K.TREMOR_HZ * 2 * Math.PI));
  }
  F.pupilR2 = F.pupilR * F.pupilR;
  F.ringInner = K.IRIS_R - K.RING_W;
  // The glint is a reflection on the ball: fixed to it, carried along only part of the way.
  F.glintU = K.GLINT_BASE[0] + K.GLINT_FOLLOW * F.pcx;
  F.glintV = K.GLINT_BASE[1] + K.GLINT_FOLLOW * F.pcy;
  F.open = F.lidOpen > K.LID_OPEN_MIN;
  F.closure = 1 - F.lidOpen;

  const thr = F.threat;
  F.sat = lerp(K.SPOKE_Q_REST, K.SPOKE_Q_MAX, thr);
  F.wash = K.WASH_Q * thr;
  F.flushQ = K.FLUSH_Q * F.flush;
  // a loaded machine: the veins and the hover tint run a little redder
  if (F.load > 0) F.flushQ += LOAD_FLUSH_Q * F.load;
  F.spokeHw = lerp(K.SPOKE_HW_REST, K.SPOKE_HW_THREAT, thr);
  for (let k = 0; k < K.SPOKES; k++) prepareSpoke(t, k);
  for (let c = 0; c < cols; c++) prepareColumn(t, c);
  for (let r = 0; r < rows; r++) prepareRow(t, r);
}

// The per-column and per-row steps are functions of their own on purpose: a function that is called
// hundreds of times a frame reaches its optimised tier at once, a long loop in a function that is
// called once a frame can run in a slow tier (which boxes every number) for a long time.

/** Reach and width of one spoke for the current threat. */
function prepareSpoke(t: EyeTables, k: number): void {
  t.spokeReach[k] = lerp(t.spokeLength[k] as number, t.spokeTip[k] as number, t.f.threat);
  t.spokeHalf[k] = t.f.spokeHw * (t.spokeWidth[k] as number);
}

/** Horizontal geometry of column `c`: position, the lit sphere's and the iris frame's coordinates. */
function prepareColumn(t: EyeTables, c: number): void {
  const F = t.f;
  const ud = (c + 0.5 - F.cx) * F.asp * F.ik;
  const gx = (ud - K.BALL_FOLLOW * F.pcx) / K.HALF_WIDTH_RIGHT;
  const px = (ud - F.ix) / F.isx;
  t.colUd[c] = ud;
  t.colGx2[c] = gx * gx;
  t.colPx[c] = px;
  t.colPx2[c] = px * px;
}

/** Vertical geometry of row `r`, like `prepareColumn`. */
function prepareRow(t: EyeTables, r: number): void {
  const F = t.f;
  const yd = (r + 0.5) * F.ik;
  const v = yd - F.cyD;
  const gy = (v - K.BALL_FOLLOW * F.pcy) / K.BALL_HALF_HEIGHT;
  const py = (v - F.iy) / F.isy;
  t.rowYd[r] = yd;
  t.rowV[r] = v;
  t.rowGy2[r] = gy * gy;
  t.rowPy[r] = py;
  t.rowPy2[r] = py * py;
}

/** Lid curves per column. */
function prepareLids(surface: ThemeSurface, t: EyeTables): void {
  const F = t.f;
  F.lensShift = K.LENS_FOLLOW * F.pcx;
  F.upShift = F.pcy < 0 ? K.LID_UP_FOLLOW * F.pcy : 0;
  F.loShift = F.pcy > 0 ? K.LID_DOWN_FOLLOW * F.pcy : 0;
  for (let c = 0; c < surface.cols; c++) prepareLidColumn(t, c);
}

function prepareLidColumn(t: EyeTables, c: number): void {
  const F = t.f;
  const lidK = F.lidOpen;
  const lu = (c + 0.5 - F.cx) * F.asp * F.ik - F.lensShift;
  const sc = lu / (lu < 0 ? K.HALF_WIDTH_LEFT : K.HALF_WIDTH_RIGHT);
  const f = Math.abs(sc) < 1 ? Math.pow(1 - sc * sc, K.LENS_EXP) : 0;
  t.colS[c] = sc;
  const yc = K.LENS_CENTRE_ROW + K.LENS_TILT * lu;
  const ur = yc - K.LID_UP * f + F.upShift * f;
  const lr = yc + K.LID_DOWN * f + F.loShift * f;
  const gap = lr - ur;
  t.upRest[c] = ur;
  t.loRest[c] = lr;
  t.upNow[c] = ur + (1 - lidK) * 0.8 * gap + F.lidDrop * f;
  t.loNow[c] = lr - (1 - lidK) * 0.2 * gap;
  t.shadowUp[c] = 1.2 + (K.SHADOW_UP - 1.2) * f;
  t.shadowLo[c] = 1 + (K.SHADOW_DOWN - 1) * f;
}

/**
 * Tone of the iris cell `i` (palette coordinate) from the angle in `W_ANG` and the radius in `W_RI`,
 * written to `W_Q`: red spokes, the pink wash between them, the pink of a click. Also sets
 * `t.f.spoke`, the spoke-only tone (0 when no spoke covers the cell). Only the sector's own spoke
 * and its two neighbours can reach this far (the half width, the jitter and the curvature are
 * bounded by the constants); each spoke is a crimson core fading to white at the wedge edge and at
 * the tip.
 */
export function irisTone(t: EyeTables, i: number): void {
  const w = t.w;
  const F = t.f;
  const ang = w[W_ANG] as number;
  const ri = w[W_RI] as number;
  const nC = (t.nzC[i] as number) * INV255;
  const xr = (ri - SPOKE_R_IN) / (F.ringInner - SPOKE_R_IN);
  const x = (xr < 0 ? 0 : xr > 1 ? 1 : xr) + (nC - 0.5) * 0.06;
  const n = SPOKES;
  const ph = ang * SPOKES_PER_TURN + F.phase;
  const kf = Math.floor(ph);
  const frac = ph - kf - 0.5;
  const k0 = (kf - n * Math.floor(kf / n)) | 0;
  const kPrev = k0 === 0 ? n - 1 : k0 - 1;
  const kNext = k0 === n - 1 ? 0 : k0 + 1;
  let q = 0;
  for (let j = 0; j < 3; j++) {
    const k = j === 0 ? k0 : j === 1 ? kPrev : kNext;
    const fr = j === 0 ? frac : j === 1 ? frac + 1 : frac - 1;
    const reach = t.spokeReach[k] as number;
    if (x >= reach || x < (t.spokeStart[k] as number)) continue;
    const hw = (t.spokeHalf[k] as number) * (WIDEN_IN + WIDEN * x);
    const centre = (t.spokeJitter[k] as number) + (t.spokeCurve[k] as number) * (x - 0.5);
    const u = Math.abs(fr - centre) / hw;
    if (u >= 1.1) continue;
    let e = (u - 0.55) / SPOKE_EDGE_SPAN;
    e = Math.min(1, Math.max(0, e));
    const edge = 1 - e * e * (3 - 2 * e);
    let g = (x - (reach - TIP_FADE)) / (reach - (reach - TIP_FADE));
    g = Math.min(1, Math.max(0, g));
    const tip = 1 - g * g * (3 - 2 * g);
    const sq = F.sat * (t.spokeTone[k] as number) * edge * tip;
    if (sq > q) q = sq;
  }
  F.spoke = q;
  let a = (x - 0.85) / WASH_SPAN;
  a = Math.min(1, Math.max(0, a));
  const wash = F.wash * (1 - a * a * (3 - 2 * a));
  let b = (x - 0.92) / FLUSH_SPAN;
  b = Math.min(1, Math.max(0, b));
  const flush = F.flushQ * (1 - b * b * (3 - 2 * b));
  const floor = wash > flush ? wash : flush;
  if (floor > q) q = floor;
  if (q > 0.04) {
    const m = q + (nC - 0.5) * MOTTLE;
    q = m < 0 ? 0 : m > 1 ? 1 : m;
  }
  w[W_Q] = q;
}

/** The cells of the picture: skin outside the opening, the lit ball and its iris inside it. */
function drawRow(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  r: number,
): void {
  const F = t.f;
  const w = t.w;
  const { upRest, loRest, upNow, loNow, shadowUp, shadowLo, colS, skinL, lidL } = t;
  const { nzA, nzB, nzC, rowBand, fibre } = t;
  const { colUd, colGx2, colPx, colPx2, rowYd, rowV, rowGy2, rowPy, rowPy2 } = t;
  const open = F.open;
  const dxn = F.dxn;
  const dyn = F.dyn;
  const d2 = F.d2;
  const pupilR2 = F.pupilR2;
  const glintU = F.glintU;
  const glintV = F.glintV;
  const yd = rowYd[r] as number;
  const v = rowV[r] as number;
  const gy2 = rowGy2[r] as number;
  const py = rowPy[r] as number;
  const py2 = rowPy2[r] as number;
  const band = (rowBand[r] as number) - 0.5;
  const rowBase = r * cols;
  for (let c = 0; c < cols; c++) {
    const i = rowBase + c;
    const ur = upRest[c] as number;
    const lr = loRest[c] as number;
    const inLens = ur < lr;
    const un = upNow[c] as number;
    const ln = loNow[c] as number;
    if (!(inLens && open && yd > un && yd < ln)) {
      // Skin outside the opening: the static bright texture, cut by the dark crease around the
      // lids. Inside the almond (lid skin) a closing lid shows its own fine speckle with a dark
      // line along the lid margin; a shut eye shows it with a dark seam where the lids meet.
      if (inLens && yd >= ur && yd <= lr) {
        const ll = lidL[i] as number;
        if (ll === 0) continue;
        const d = open ? (yd <= un ? un - yd : yd - ln) : Math.abs(yd - un);
        let u = (d + ((nzA[i] as number) * INV255 - 0.5) - LID_LINE_LO) / LID_LINE_SPAN;
        u = Math.min(1, Math.max(0, u));
        const edge = u * u * (3 - 2 * u);
        let f1 = (Math.min(yd - ur, lr - yd) - 0) / FADE_SPAN;
        f1 = Math.min(1, Math.max(0, f1));
        let f2 = (Math.abs(colS[c] as number) - 0.7) / FADE_EDGE_SPAN;
        f2 = Math.min(1, Math.max(0, f2));
        const fade = f1 * f1 * (3 - 2 * f1) * (1 - f2 * f2 * (3 - 2 * f2));
        w[W_LUM] = ll * INV255 * edge * fade;
        w[W_Q] = SKIN_Q;
        emit(t, glyphs, colors, i);
        continue;
      }
      const sl = skinL[i] as number;
      if (sl === 0) continue;
      let lum = sl * INV255;
      const rag = 0.7 + 0.6 * ((nzB[i] as number) * INV255);
      let u =
        yd < ur
          ? (ur - yd) / ((shadowUp[c] as number) * rag)
          : yd > lr
            ? (yd - lr) / ((shadowLo[c] as number) * rag)
            : 0.5 / ((shadowUp[c] as number) * rag);
      u = (u - SHADOW_LO) / SHADOW_SPAN;
      u = Math.min(1, Math.max(0, u));
      lum *= u * u * (3 - 2 * u);
      w[W_LUM] = lum;
      w[W_Q] = SKIN_Q;
      emit(t, glyphs, colors, i);
      continue;
    }

    // Inside the eye opening: brightness and tone of one cell, then the glyph through the ramp.
    const ud = colUd[c] as number;
    const dUp = yd - un;
    const dLo = ln - yd;
    const nA = (nzA[i] as number) * INV255;
    // Lit sphere: brightest around the pupil, falling smoothly toward the corners and the lids;
    // the lighting turns with the gaze like a rotating ball.
    let u = (Math.sqrt((colGx2[c] as number) + gy2) - BALL_FROM) / BALL_SPAN;
    u = Math.min(1, Math.max(0, u));
    const lit = 1 - BALL_DIM * (u * u * (3 - 2 * u));
    // Broad shadow under the upper lid and a short one above the lower, by distance to each lid.
    let a = (dUp - 0) / SHADE_UP_SPAN;
    a = Math.min(1, Math.max(0, a));
    let b = (dLo - 0) / SHADE_LO_SPAN;
    b = Math.min(1, Math.max(0, b));
    const shade =
      (SHADE_UP_MIN + SHADE_UP_REST * (a * a * (3 - 2 * a))) *
      (SHADE_LO_MIN + SHADE_LO_REST * (b * b * (3 - 2 * b)));
    let soft = (Math.min(dUp, dLo) + (nA - 0.5) * 0.8 - 0) / LID_SOFT_SPAN;
    soft = Math.min(1, Math.max(0, soft));
    const base = lit * shade * (soft * soft * (3 - 2 * soft));

    const px = colPx[c] as number;
    const ri = Math.sqrt((colPx2[c] as number) + py2);
    // Dark limbal ring with soft edges over about one cell on each side.
    let rg = (Math.abs(ri - RING_C) - RING_CORE) / RING_SPAN;
    rg = Math.min(1, Math.max(0, rg));
    const ring = rg * rg * (3 - 2 * rg);
    if (ri >= RING_C) {
      // Sclera: shaded white with static noise and row banding (grainier as it darkens), pinker
      // toward the corners and more so on the left.
      const nC = (nzC[i] as number) * INV255;
      const grain = SCLERA_NOISE + SCLERA_NOISE_DARK * (1 - lit);
      w[W_LUM] = SCLERA_L * base * ring * (1 + (nC - 0.5) * grain + band * SCLERA_BAND);
      const sa = Math.abs(colS[c] as number);
      let cn = (sa - SCLERA_TINT_FROM) / SCLERA_TINT_SPAN;
      cn = Math.min(1, Math.max(0, cn));
      const corner = cn * cn * (3 - 2 * cn) * (ud < 0 ? 1 : SCLERA_TINT_RIGHT);
      w[W_Q] = 0.04 + SCLERA_TINT * corner * (0.5 + 0.5 * nA);
      emit(t, glyphs, colors, i);
      continue;
    }
    // Pupil rim along this ray from the iris centre (the pupil sits off-centre in the iris).
    const ux = ri > 1e-6 ? px / ri : 1;
    const uy = ri > 1e-6 ? py / ri : 0;
    const proj = ux * dxn + uy * dyn;
    const rim = proj + Math.sqrt(Math.max(0, proj * proj - d2 + pupilR2));
    const dRim = ri - rim + (nA - 0.5) * PUPIL_RAGGED;
    if (dRim < 0) {
      // Pupil: black, with the dim glint.
      const gu = (ud - glintU) / GLINT_R;
      const gv = (v - glintV) / GLINT_R;
      const q2 = gu * gu + gv * gv;
      if (q2 < 1) {
        w[W_LUM] = GLINT_L * (1 - q2);
        w[W_Q] = 0;
        emit(t, glyphs, colors, i);
      }
      continue;
    }
    // Iris: slightly brighter than the sclera, radial fibres modulate it.
    const ang = Math.atan2(py, px);
    const fa = (ang / TAU + 0.5) * FIBRE_N;
    const fk = Math.floor(fa);
    const ff = fa - fk;
    const f0 = fibre[(fk % FIBRE_N) | 0] as number;
    const f1 = fibre[((fk + 1) % FIBRE_N) | 0] as number;
    const fib = f0 + (f1 - f0) * ff;
    w[W_ANG] = ang;
    w[W_RI] = ri;
    irisTone(t, i);
    // A spoke is solid: full ink, no fibre modulation.
    let solid = F.spoke / SPOKE_SOLID_Q;
    solid = Math.min(1, Math.max(0, solid));
    let pe = (dRim - 0) / PUPIL_EDGE_SPAN;
    pe = Math.min(1, Math.max(0, pe));
    w[W_LUM] =
      IRIS_L *
      (1 - FIBRE_DEPTH * (1 - fib) * (1 - solid)) *
      (1 + SPOKE_BOOST * solid) *
      base *
      ring *
      (pe * pe * (3 - 2 * pe));
    emit(t, glyphs, colors, i);
  }
}

/**
 * The cells of the picture, one row per call: a function that is called often reaches its
 * optimised tier within a few frames, one big loop nest called once per frame does not.
 */
function drawCells(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
): void {
  for (let r = 0; r < rows; r++) drawRow(t, glyphs, colors, cols, r);
}

/** `burstTears` with the pupil of the current frame (taken from `t.f`) as the aim. */
export function pupilTears(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
  countMin: number,
  countSpan: number,
): void {
  const F = t.f;
  const pupilCol = F.cx + (F.pcx * F.kk) / F.asp;
  const pupilRow = (F.cyD + F.pcy) * F.kk - 0.5;
  burstTears(t, glyphs, colors, fi, seed, pupilCol, pupilRow, F.pupilR * F.kk, countMin, countSpan);
}

/** Glitch drawn in cells over the finished picture: short burst, hard click, or the blink smear. */
function drawGlitch(
  s: EyeState,
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
): void {
  if (s.phase === 'burst') {
    pupilTears(t, glyphs, colors, fi, s.burstSeed, K.BURST_TEARS[0], K.BURST_TEARS[1]);
  } else if (s.phase === 'overdrive') {
    if (fi < K.HARD_SHUT_FRAMES) {
      if (fi > 0) smearBands(t, glyphs, colors, s.burstSeed + fi);
      scramble(t, glyphs, colors, fi, s.burstSeed);
    } else {
      pupilTears(t, glyphs, colors, fi, s.burstSeed, 3, 3);
    }
  } else if (s.phase === 'blink' && s.lidOpen < SMEAR_LID_MAX) {
    smearBands(t, glyphs, colors, s.seed + s.blinkCount);
  }
}

/**
 * Renders the eye into the surface and writes every effect level. Pure function of the state;
 * allocates nothing on the steady path (typed arrays and scalars only).
 */
export function renderEye(s: EyeState, surface: ThemeSurface, fx: MutableEffects): void {
  const { cols, rows, glyphs, colors } = surface;
  const t = ensureTables(s, surface);
  glyphs.fill(0);
  colors.fill(0);
  const fi = frameOf(s.phaseTime);
  setEffects(s, fx, fi);
  prepareCommon(s, surface, t);
  prepareLids(surface, t);
  drawCells(t, glyphs, colors, cols, rows);
  drawGlitch(s, t, glyphs, colors, fi);
  gradeCells(glyphs, colors, glyphs.length, s.mood.day, s.mood.warm);
}
