import type { MutableEffects } from '@asci/engine';
import type { ThemeSurface } from '../types';
import { INV255, TAU, clamp, clamp01, lerp, rand4, smoothstep } from '../math';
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
  ensureLut,
  resolveGlyphsInto,
  type EyeTables,
} from './tables';

export { EYE_CHARSET };

/** The vertical-hold smear shows while the lid opening is below this. */
const SMEAR_LID_MAX = 0.3;
/** Centre of the limbal ring (rows from the iris centre). */
const RING_C = K.IRIS_R - K.RING_W / 2;
/** Tear streaks over empty cells: share drawn and brightness. */
const TEAR_DASH_SHARE = 0.55;
const TEAR_DASH_BRIGHT = 0.75;

/**
 * The tables for this surface: built once per (cols, rows, seed, ramp length). The glyph slots and
 * the brightness lookup are refreshed on every call by value, so a host that hands over fresh
 * `chars` and `coverage` arrays each frame costs a few comparisons and no rebuild.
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
    s.tables = t;
  }
  resolveGlyphsInto(t.glyph, surface.chars);
  ensureLut(t, surface.coverage, surface.chars);
  return t;
}

// --- colour ----------------------------------------------------------------------------------

let tr = 0;
let tg = 0;
let tb = 0;

/** Palette coordinate 0 (white) .. 1 (crimson core) through the evenly spaced stops of `K.PALETTE`. */
function tone(q: number): void {
  const P = K.PALETTE;
  const last = P.length - 1;
  const x = q <= 0 ? 0 : q >= 1 ? last : q * last;
  const i = x >= last ? last - 1 : Math.floor(x);
  const m = x - i;
  const a = P[i] as readonly [number, number, number];
  const b = P[i + 1] as readonly [number, number, number];
  tr = a[0] + (b[0] - a[0]) * m;
  tg = a[1] + (b[1] - a[1]) * m;
  tb = a[2] + (b[2] - a[2]) * m;
}

const byte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** Writes glyph `g` in palette tone `q` (0..1) scaled by brightness `k`. */
export function put(
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  g: number,
  q: number,
  k: number,
): void {
  glyphs[i] = g;
  tone(q);
  const o = i * 3;
  colors[o] = byte(tr * k);
  colors[o + 1] = byte(tg * k);
  colors[o + 2] = byte(tb * k);
}

/**
 * The second stage: brightness `lum` (0..1) to a glyph through the density ramp, with the static
 * per-cell dither (+-half of `DITHER_STEPS` ramp steps), in tone `q`. Darker than `EMPTY_L` stays
 * an empty cell.
 */
export function shadeCell(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  lum: number,
  q: number,
): void {
  if (!(lum >= K.EMPTY_L)) return;
  const v = lum + ((t.nzB[i] as number) * INV255 - 0.5) * K.DITHER_STEPS * t.lutStep;
  const idx = v <= 0 ? 0 : v >= 1 ? LUT_N - 1 : Math.round(v * (LUT_N - 1));
  const g = t.lut[idx] as number;
  put(glyphs, colors, i, g === 0 ? 1 : g, q, K.COLOR_K + K.COLOR_K_SPAN * (lum > 1 ? 1 : lum));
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
        put(glyphs, colors, i, t.glyph[G_DASH] as number, 0, TEAR_DASH_BRIGHT);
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
      put(glyphs, colors, r * cols + c, eq, 1, 1);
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

/** Per-frame constants shared by the cell helpers (one module object: nothing is allocated). */
export const F = {
  asp: 0,
  ik: 0,
  kk: 0,
  cx: 0,
  cyD: 0,
  /** Pupil centre, rows from the eye centre. */
  pcx: 0,
  pcy: 0,
  /** Pupil centre relative to the iris centre in the normalised (un-foreshortened) iris frame. */
  dxn: 0,
  dyn: 0,
  d2: 0,
  isx: 1,
  isy: 1,
  ix: 0,
  iy: 0,
  pupilR: 0,
  pupilR2: 0,
  ringInner: 0,
  glintU: 0,
  glintV: 0,
  /** Strength of the spokes' tone and the lattice wash for this threat. */
  sat: 0,
  wash: 0,
  flushQ: 0,
  /** Spoke-only tone of the last iris cell (0 when no spoke covers it). */
  spoke: 0,
  open: false,
  /** 1 - lid opening. */
  closure: 0,
};
const IRIS: IrisFrame = { ix: 0, iy: 0, sx: 1, sy: 1 };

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
 * Frame constants shared by both eyes (gaze, pupil, iris frame, spoke reach and width for this
 * threat). The caller fills the lid curves.
 */
export function prepareCommon(s: EyeState, surface: ThemeSurface, t: EyeTables): void {
  const { cols, rows } = surface;
  F.asp = surface.cellAspect;
  F.ik = K.GRID.rows / rows;
  F.kk = 1 / F.ik;
  F.cx = cols / 2;
  F.cyD = K.GRID.rows * K.CENTRE_ROW;
  F.pcx = pupilOffsetX(s.yaw, s.pitch);
  F.pcy = pupilOffsetY(s.pitch);
  irisFrameInto(IRIS, s.yaw, s.pitch);
  F.ix = IRIS.ix;
  F.iy = IRIS.iy;
  F.isx = IRIS.sx;
  F.isy = IRIS.sy;
  F.dxn = (F.pcx - IRIS.ix) / IRIS.sx;
  F.dyn = (F.pcy - IRIS.iy) / IRIS.sy;
  F.d2 = F.dxn * F.dxn + F.dyn * F.dyn;
  F.pupilR = K.PUPIL_R * s.pupil;
  F.pupilR2 = F.pupilR * F.pupilR;
  F.ringInner = K.IRIS_R - K.RING_W;
  // The glint is a reflection on the ball: fixed to it, carried along only part of the way.
  F.glintU = K.GLINT_BASE[0] + K.GLINT_FOLLOW * F.pcx;
  F.glintV = K.GLINT_BASE[1] + K.GLINT_FOLLOW * F.pcy;
  F.open = s.lidOpen > K.LID_OPEN_MIN;
  F.closure = 1 - s.lidOpen;

  const thr = s.threat;
  F.sat = lerp(K.SPOKE_Q_REST, K.SPOKE_Q_MAX, thr);
  F.wash = K.WASH_Q * thr;
  F.flushQ = K.FLUSH_Q * s.flush;
  const hw = lerp(K.SPOKE_HW_REST, K.SPOKE_HW_THREAT, thr);
  for (let k = 0; k < K.SPOKES; k++) {
    t.spokeReach[k] = lerp(s.spokeLength[k] as number, s.spokeTip[k] as number, thr);
    t.spokeHalf[k] = hw * (s.spokeWidth[k] as number);
  }
}

/** Lid curves per column. */
function prepareLids(s: EyeState, surface: ThemeSurface, t: EyeTables): void {
  const { cols } = surface;
  const lensShift = K.LENS_FOLLOW * F.pcx;
  const upShift = F.pcy < 0 ? K.LID_UP_FOLLOW * F.pcy : 0;
  const loShift = F.pcy > 0 ? K.LID_DOWN_FOLLOW * F.pcy : 0;
  const lidK = s.lidOpen;
  for (let c = 0; c < cols; c++) {
    const lu = (c + 0.5 - F.cx) * F.asp * F.ik - lensShift;
    const sc = lu / (lu < 0 ? K.HALF_WIDTH_LEFT : K.HALF_WIDTH_RIGHT);
    const f = Math.abs(sc) < 1 ? Math.pow(1 - sc * sc, K.LENS_EXP) : 0;
    t.colS[c] = sc;
    const yc = K.LENS_CENTRE_ROW + K.LENS_TILT * lu;
    const ur = yc - K.LID_UP * f + upShift * f;
    const lr = yc + K.LID_DOWN * f + loShift * f;
    const gap = lr - ur;
    t.upRest[c] = ur;
    t.loRest[c] = lr;
    t.upNow[c] = ur + (1 - lidK) * 0.8 * gap + s.lidDrop * f;
    t.loNow[c] = lr - (1 - lidK) * 0.2 * gap;
    t.shadowUp[c] = 1.2 + (K.SHADOW_UP - 1.2) * f;
    t.shadowLo[c] = 1 + (K.SHADOW_DOWN - 1) * f;
  }
}

/**
 * Skin outside the opening: the static bright texture, cut by the dark crease around the lids.
 * Inside the almond (lid skin) a closing lid shows its own fine speckle with a dark line along the
 * lid margin; a shut eye shows it with a dark seam where the lids meet.
 */
function skinCell(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  c: number,
  yd: number,
  inLens: boolean,
): void {
  const ur = t.upRest[c] as number;
  const lr = t.loRest[c] as number;
  if (inLens && yd >= ur && yd <= lr) {
    const ll = t.lidL[i] as number;
    if (ll === 0) return;
    const un = t.upNow[c] as number;
    const d = F.open ? (yd <= un ? un - yd : yd - (t.loNow[c] as number)) : Math.abs(yd - un);
    const edge = smoothstep(
      K.LID_LINE_LO,
      K.LID_LINE_HI,
      d + ((t.nzA[i] as number) * INV255 - 0.5),
    );
    const fade =
      smoothstep(0, 3, Math.min(yd - ur, lr - yd)) *
      (1 - smoothstep(0.7, 1, Math.abs(t.colS[c] as number)));
    shadeCell(t, glyphs, colors, i, ll * INV255 * edge * fade, K.SKIN_Q);
    return;
  }
  const sl = t.skinL[i] as number;
  if (sl === 0) return;
  let lum = sl * INV255;
  const rag = 0.7 + 0.6 * ((t.nzB[i] as number) * INV255);
  if (yd < ur) lum *= smoothstep(0.5, 1.15, (ur - yd) / ((t.shadowUp[c] as number) * rag));
  else if (yd > lr) lum *= smoothstep(0.5, 1.15, (yd - lr) / ((t.shadowLo[c] as number) * rag));
  else lum *= smoothstep(0.5, 1.15, 0.5 / ((t.shadowUp[c] as number) * rag));
  shadeCell(t, glyphs, colors, i, lum, K.SKIN_Q);
}

/**
 * Tone of one spoke at sector position `frac` (angle from its nominal centre, in sectors) and
 * radial coordinate `x` (0 inner radius .. 1 ring): a crimson core fading to white at the wedge
 * edge and at the tip. 0 off the spoke.
 */
export function spokeQ(s: EyeState, t: EyeTables, k: number, frac: number, x: number): number {
  const reach = t.spokeReach[k] as number;
  if (x >= reach || x < (s.spokeStart[k] as number)) return 0;
  const hw = (t.spokeHalf[k] as number) * (K.SPOKE_WIDEN_IN + K.SPOKE_WIDEN * x);
  const centre = (s.spokeJitter[k] as number) + (s.spokeCurve[k] as number) * (x - 0.5);
  const u = Math.abs(frac - centre) / hw;
  if (u >= 1.1) return 0;
  const edge = 1 - smoothstep(0.55, 1.1, u);
  const tip = 1 - smoothstep(reach - K.SPOKE_TIP_FADE, reach, x);
  return F.sat * (s.spokeTone[k] as number) * edge * tip;
}

/** Palette coordinate of an iris cell: red spokes, the pink wash between them, the pink of a click. */
export function irisTone(s: EyeState, t: EyeTables, i: number, ang: number, ri: number): number {
  const nC = (t.nzC[i] as number) * INV255;
  const xr = (ri - K.SPOKE_R_IN) / (F.ringInner - K.SPOKE_R_IN);
  const x = (xr < 0 ? 0 : xr > 1 ? 1 : xr) + (nC - 0.5) * 0.06;
  const n = K.SPOKES;
  const ph = ang * (n / TAU) + s.spokePhase;
  const kf = Math.floor(ph);
  const frac = ph - kf - 0.5;
  const k0 = kf - n * Math.floor(kf / n);
  const kPrev = k0 === 0 ? n - 1 : k0 - 1;
  const kNext = k0 === n - 1 ? 0 : k0 + 1;
  // Only the sector's own spoke and its two neighbours can reach this far (the half width, the
  // jitter and the curvature are bounded by the constants).
  let q = Math.max(
    spokeQ(s, t, k0, frac, x),
    spokeQ(s, t, kPrev, frac + 1, x),
    spokeQ(s, t, kNext, frac - 1, x),
  );
  F.spoke = q;
  const floor = Math.max(
    F.wash * (1 - smoothstep(0.85, 1, x)),
    F.flushQ * (1 - smoothstep(0.92, 1, x)),
  );
  if (floor > q) q = floor;
  if (q > 0.04) q = clamp01(q + (nC - 0.5) * K.MOTTLE);
  return q;
}

/**
 * Lit sphere: brightest around the pupil, falling smoothly toward the corners and the lids; the
 * lighting turns with the gaze like a rotating ball.
 */
function ballLit(ud: number, v: number): number {
  const gx = (ud - K.BALL_FOLLOW * F.pcx) / K.HALF_WIDTH_RIGHT;
  const gy = (v - K.BALL_FOLLOW * F.pcy) / K.BALL_HALF_HEIGHT;
  const e = Math.sqrt(gx * gx + gy * gy);
  return 1 - K.BALL_DIM * smoothstep(K.BALL_FROM, K.BALL_TO, e);
}

/** Broad shadow under the upper lid and a short one above the lower, by distance to each lid. */
function lidShade(dUp: number, dLo: number): number {
  return (
    (K.SHADE_UP_MIN + (1 - K.SHADE_UP_MIN) * smoothstep(0, K.SHADE_UP_ROWS, dUp)) *
    (K.SHADE_LO_MIN + (1 - K.SHADE_LO_MIN) * smoothstep(0, K.SHADE_LO_ROWS, dLo))
  );
}

/**
 * Sclera: shaded white with static noise and row banding (grainier as it darkens), pinker toward
 * the corners and more so on the left.
 */
function scleraCell(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  c: number,
  r: number,
  ud: number,
  lit: number,
  base: number,
  ring: number,
  nA: number,
): void {
  const nC = (t.nzC[i] as number) * INV255;
  const band = (t.rowBand[r] as number) - 0.5;
  const grain = K.SCLERA_NOISE + K.SCLERA_NOISE_DARK * (1 - lit);
  const lum = K.SCLERA_L * base * ring * (1 + (nC - 0.5) * grain + band * K.SCLERA_BAND);
  const sa = Math.abs(t.colS[c] as number);
  const corner = smoothstep(K.SCLERA_TINT_FROM, 1, sa) * (ud < 0 ? 1 : K.SCLERA_TINT_RIGHT);
  shadeCell(t, glyphs, colors, i, lum, 0.04 + K.SCLERA_TINT * corner * (0.5 + 0.5 * nA));
}

/** Pupil (black, with the dim glint) and the fibrous iris around it, in tone `irisTone`. */
function irisCell(
  s: EyeState,
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  ud: number,
  v: number,
  px: number,
  py: number,
  ri: number,
  nA: number,
  base: number,
  ring: number,
): void {
  // Pupil rim along this ray from the iris centre (the pupil sits off-centre in the iris).
  const ux = ri > 1e-6 ? px / ri : 1;
  const uy = ri > 1e-6 ? py / ri : 0;
  const proj = ux * F.dxn + uy * F.dyn;
  const rim = proj + Math.sqrt(Math.max(0, proj * proj - F.d2 + F.pupilR2));
  const dRim = ri - rim + (nA - 0.5) * K.PUPIL_RAGGED;
  if (dRim < 0) {
    const gu = (ud - F.glintU) / K.GLINT_R;
    const gv = (v - F.glintV) / K.GLINT_R;
    const q2 = gu * gu + gv * gv;
    if (q2 < 1) shadeCell(t, glyphs, colors, i, K.GLINT_L * (1 - q2), 0);
    return;
  }
  // Iris: slightly brighter than the sclera, radial fibres modulate it.
  const ang = Math.atan2(py, px);
  const fa = (ang / TAU + 0.5) * K.FIBRE_N;
  const fk = Math.floor(fa);
  const ff = fa - fk;
  const f0 = t.fibre[fk % K.FIBRE_N] as number;
  const f1 = t.fibre[(fk + 1) % K.FIBRE_N] as number;
  const fibre = f0 + (f1 - f0) * ff;
  const q = irisTone(s, t, i, ang, ri);
  // A spoke is solid: full ink, no fibre modulation.
  const solid = clamp01(F.spoke / K.SPOKE_SOLID_Q);
  const lum =
    K.IRIS_L *
    (1 - K.FIBRE_DEPTH * (1 - fibre) * (1 - solid)) *
    (1 + (K.SPOKE_L_BOOST - 1) * solid) *
    base *
    ring *
    smoothstep(0, K.PUPIL_EDGE, dRim);
  shadeCell(t, glyphs, colors, i, lum, q);
}

/** Inside the eye opening: brightness and tone of one cell, then the glyph through the ramp. */
function eyeCell(
  s: EyeState,
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  c: number,
  r: number,
  yd: number,
): void {
  const v = yd - F.cyD;
  const ud = (c + 0.5 - F.cx) * F.asp * F.ik;
  const dUp = yd - (t.upNow[c] as number);
  const dLo = (t.loNow[c] as number) - yd;
  const nA = (t.nzA[i] as number) * INV255;
  const lit = ballLit(ud, v);
  const base =
    lit * lidShade(dUp, dLo) * smoothstep(0, K.LID_SOFT, Math.min(dUp, dLo) + (nA - 0.5) * 0.8);

  const px = (ud - F.ix) / F.isx;
  const py = (v - F.iy) / F.isy;
  const ri = Math.sqrt(px * px + py * py);
  // Dark limbal ring with soft edges over about one cell on each side.
  const ring = smoothstep(K.RING_CORE, K.RING_CORE + K.RING_SOFT, Math.abs(ri - RING_C));
  if (ri >= RING_C) scleraCell(t, glyphs, colors, i, c, r, ud, lit, base, ring, nA);
  else irisCell(s, t, glyphs, colors, i, ud, v, px, py, ri, nA, base, ring);
}

/** `burstTears` with the pupil of the current frame (taken from `F`) as the aim. */
export function pupilTears(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
  countMin: number,
  countSpan: number,
): void {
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
  prepareLids(s, surface, t);

  const { upRest, loRest, upNow, loNow } = t;
  for (let r = 0; r < rows; r++) {
    const yd = (r + 0.5) * F.ik;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const inLens = (upRest[c] as number) < (loRest[c] as number);
      if (inLens && F.open && yd > (upNow[c] as number) && yd < (loNow[c] as number)) {
        eyeCell(s, t, glyphs, colors, i, c, r, yd);
      } else {
        skinCell(t, glyphs, colors, i, c, yd, inLens);
      }
    }
  }
  drawGlitch(s, t, glyphs, colors, fi);
}
