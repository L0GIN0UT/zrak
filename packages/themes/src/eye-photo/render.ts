import type { MutableEffects } from '@asci/engine';
import type { ThemeSurface } from '../types';
import { clamp, smoothstep } from '../math';
import { gradeCells } from '../common/mood';
import * as K from '../eye/constants';
import {
  emit,
  ensureTables,
  irisTone,
  prepareCommon,
  pupilTears,
  inkOf,
  putInk,
  scramble,
  setEffects,
} from '../eye/render';
import { frameOf } from '../eye/state';
import { G_DASH, G_EQ, W_ANG, W_LUM, W_Q, W_RI, type EyeTables } from '../eye/tables';
import { ambientActive, drawAmbient } from './ambient';
import { photoAssets, type PhotoAssets } from './assets';
import * as P from './constants';
import { FLASH_Q } from './react';
import type { PhotoCache, PhotoState } from './state';

/** Colour of the seam where the lids meet. */
const SEAM_INK = inkOf(P.SEAM_Q, P.SEAM_L);
/** Centre of the limbal ring (rows from the iris centre). */
const RING_C = P.IRIS_R - P.RING_W / 2;

// Module-local copies of the tiny shared helpers for the cell loops (see `../eye/render`).
const INV255 = 1 / 255;
const TAU = Math.PI * 2;
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

// Constants of the cell loops, copied out of the namespaces once so that the loops read plain
// module constants (the same doubles, folded exactly as the original expressions were).
const EMPTY_L = K.EMPTY_L;
const TEXELS = P.TEXELS;
const TAP = P.TAP;
const TAP_V = P.TAP * 0.55;
const SKIN_GAIN = P.SKIN_GAIN;
const SKIN_Q = K.SKIN_Q;
const MIN_GAP = P.MIN_GAP;
const BALL_FROM = K.BALL_FROM;
const BALL_SPAN = K.BALL_TO - K.BALL_FROM;
const BALL_DIM = P.BALL_DIM;
const SHADE_UP_MIN = P.SHADE_UP_MIN;
const SHADE_UP_REST = 1 - P.SHADE_UP_MIN;
const SHADE_UP_SPAN = P.SHADE_UP_ROWS - 0;
const SHADE_LO_MIN = P.SHADE_LO_MIN;
const SHADE_LO_REST = 1 - P.SHADE_LO_MIN;
const SHADE_LO_SPAN = P.SHADE_LO_ROWS - 0;
const LID_SOFT_SPAN = K.LID_SOFT - 0;
const RING_CORE = K.RING_CORE;
const RING_SPAN = K.RING_CORE + K.RING_SOFT - K.RING_CORE;
const SCLERA_L = P.SCLERA_L;
const SCLERA_NOISE = K.SCLERA_NOISE;
const SCLERA_NOISE_DARK = K.SCLERA_NOISE_DARK;
const SCLERA_BAND = K.SCLERA_BAND;
const SCLERA_TINT = P.SCLERA_TINT;
const SCLERA_FLUSH = P.SCLERA_FLUSH;
const SCLERA_TINT_FROM = P.SCLERA_TINT_FROM;
const SCLERA_TINT_SPAN = 1 - P.SCLERA_TINT_FROM;
const SCLERA_TINT_RIGHT = K.SCLERA_TINT_RIGHT;
const PUPIL_RAGGED = K.PUPIL_RAGGED;
const PUPIL_EDGE_SPAN = K.PUPIL_EDGE - 0;
const GLINT_R = K.GLINT_R;
const GLINT_L = K.GLINT_L;
const SPOKE_BOOST = K.SPOKE_L_BOOST - 1;
const SPOKE_SOLID_Q = K.SPOKE_SOLID_Q;
const IRIS_BASE = P.IRIS_BASE;
const IRIS_GAIN = P.IRIS_GAIN;

/**
 * Lid curves of the picture at rest for this surface's columns, and the sampling tables of the skin
 * layer (which texels each cell's two taps read, the closure ramps). Rebuilt when the tables object,
 * the grid or the cell aspect changes (the aspect decides how many design columns one cell spans).
 */
function ensureCache(
  s: PhotoState,
  t: EyeTables,
  a: PhotoAssets,
  surface: ThemeSurface,
): PhotoCache {
  const { cols, rows, cellAspect } = surface;
  let c = s.photo;
  if (
    c !== null &&
    c.forTables === t &&
    c.cols === cols &&
    c.rows === rows &&
    Object.is(c.cellAspect, cellAspect)
  ) {
    return c;
  }
  c = {
    forTables: t,
    cols,
    rows,
    cellAspect,
    maxGap: 0,
    profile: new Float32Array(cols),
    tapOk: new Uint8Array(cols),
    tapX0: new Int32Array(cols * 2),
    tapX1: new Int32Array(cols * 2),
    tapFx: new Float64Array(cols * 2),
    tapOm: new Float64Array(cols * 2),
    wxCol: new Float64Array(cols),
    rampRow: new Float64Array(rows),
    wyRow: new Float64Array(rows),
  };
  // A surface column spans `span` design columns (the layers are built on the 168-column grid);
  // a missing or non-positive aspect falls back to the design one, so no column is empty (NaN).
  const asp = Number.isFinite(cellAspect) && cellAspect > 0 ? cellAspect : K.CELL_ASPECT;
  const span = (asp * (K.GRID.rows / rows)) / K.CELL_ASPECT;
  const last = a.skinW - 1;
  for (let col = 0; col < cols; col++) {
    const centre = K.GRID.cols / 2 + (col + 0.5 - cols / 2) * span;
    const u0 = clamp(Math.floor((centre - span / 2) * P.TEXELS), 0, last);
    const u1 = clamp(Math.ceil((centre + span / 2) * P.TEXELS) - 1, u0, last);
    let up = 0;
    let lo = 0;
    for (let u = u0; u <= u1; u++) {
      up += a.upper[u] as number;
      lo += a.lower[u] as number;
    }
    const n = u1 - u0 + 1;
    t.upRest[col] = up / n;
    t.loRest[col] = lo / n;
    const g = (t.loRest[col] as number) - (t.upRest[col] as number);
    if (g > c.maxGap) c.maxGap = g;
    t.colS[col] = (centre - P.OPEN_COL_MID) / P.OPEN_COL_HALF;
  }
  for (let col = 0; col < cols; col++) {
    const g = (t.loRest[col] as number) - (t.upRest[col] as number);
    c.profile[col] = g > P.MIN_GAP ? g / c.maxGap : 0;
  }

  // The skin layer is sampled at two diagonal taps per cell. The horizontal part of a tap (clamped
  // position, the two texel columns and the weight) depends on the column only.
  const ik = K.GRID.rows / rows;
  const w = a.skinW;
  for (let col = 0; col < cols; col++) {
    const dcol = K.GRID.cols / 2 + ((col + 0.5 - cols / 2) * cellAspect * ik) / K.CELL_ASPECT;
    const u = dcol * P.TEXELS - 0.5;
    c.tapOk[col] = Number.isNaN(u) ? 0 : 1;
    for (let tap = 0; tap < 2; tap++) {
      const uu = tap === 0 ? u - TAP : u + TAP;
      const x = uu < 0 ? 0 : uu > w - 1 ? w - 1 : uu;
      const x0 = Math.floor(x);
      const x1 = x0 + 1 < w ? x0 + 1 : x0;
      const fx = x - x0;
      const k = col * 2 + tap;
      if (c.tapOk[col] === 1) {
        c.tapX0[k] = x0;
        c.tapX1[k] = x1;
        c.tapFx[k] = fx;
        c.tapOm[k] = 1 - fx;
      }
    }
    // Closure: the skin drags toward the left corner with these column weights.
    c.wxCol[col] = 1 - smoothstep(P.TOPLEFT_COLS[0], P.TOPLEFT_COLS[1], (col + 0.5) / cols);
  }
  const rb = K.GRID.rows;
  for (let r = 0; r < rows; r++) {
    const yd = (r + 0.5) * ik;
    c.rampRow[r] = smoothstep(rb - P.DRAG_BOTTOM_ROWS, rb, yd);
    c.wyRow[r] = 1 - smoothstep(0, P.TOPLEFT_ROWS, yd);
  }
  s.photo = c;
  return c;
}

// --- frame -------------------------------------------------------------------------------------

/** The shared frame constants, this eye's iris ring, and the lid curves per column. */
function prepareFrame(s: PhotoState, surface: ThemeSurface, t: EyeTables, c: PhotoCache): void {
  const F = t.f;
  prepareCommon(s, surface, t);
  F.squint = s.react.squint;
  F.flash = s.react.flash;
  F.ringInner = P.IRIS_R - P.RING_W;

  // Lid margins now: the upper lid does most of the travel and leads on the left (a diagonal
  // sweep), a downward gaze lowers the lower lid, an upward one raises the upper.
  F.upShift = F.pcy < 0 ? K.LID_UP_FOLLOW * F.pcy : 0;
  F.loShift = F.pcy > 0 ? K.LID_DOWN_FOLLOW * F.pcy : 0;
  if (F.flash > 0) F.sat += FLASH_Q * F.flash;
  for (let col = 0; col < surface.cols; col++) prepareLidColumn(t, c, col);
}

/** Lid curves of column `col` now (a function of its own, see `prepareColumn` in `../eye/render`). */
function prepareLidColumn(t: EyeTables, c: PhotoCache, col: number): void {
  const F = t.f;
  const cols = c.cols;
  const lidK = F.lidOpen;
  // Typing: the upper lid sits a little lower (a share of the opening; nothing while a blink runs).
  const squint = F.squint * lidK;
  const f = c.profile[col] as number;
  const ur = t.upRest[col] as number;
  const lr = t.loRest[col] as number;
  const gap = lr - ur;
  const lead = 1 + P.LID_TILT * (1 - (2 * (col + 0.5)) / cols) * (1 - lidK);
  const close = Math.min(1, (1 - lidK) * lead);
  t.upNow[col] = ur + close * 0.8 * gap + F.lidDrop * f + F.upShift * f + squint * gap;
  t.loNow[col] = lr - close * 0.2 * gap + F.loShift * f;
}

// --- the picture -------------------------------------------------------------------------------

/**
 * The cells of the picture. Outside the opening: skin, the layer sampled through the lid warp (the
 * upper lid pulls the skin above it down over the opening, the picture above is stretched, so a
 * closing lid smears; the lower skin follows the lower lid; a lower and a top-left band are sampled
 * past the picture edge while the eye is shut: with clamp-to-edge sampling that repeats the edge row
 * as vertical bars). Inside it: a lit sphere (sclera shading falling to the corners and the lids), the
 * photo's iris redrawn from its polar texture at the gaze, foreshortened, with the pupil, the limbal
 * ring and the red spokes of the threat.
 */
function drawRow(
  a: PhotoAssets,
  t: EyeTables,
  c: PhotoCache,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  r: number,
): void {
  const F = t.f;
  const w = t.w;
  const { upRest, loRest, upNow, loNow, colS } = t;
  const { nzA, nzC, rowBand } = t;
  const { colUd, colGx2, colPx, colPx2, rowYd, rowV, rowGy2, rowPy, rowPy2 } = t;
  const { profile, tapOk, tapX0, tapX1, tapFx, tapOm, wxCol, rampRow, wyRow } = c;
  const skin = a.skin;
  const edge = a.edge;
  const iris = a.iris;
  const skinW = a.skinW;
  const skinH = a.skinH;
  const hMax = skinH - 1;
  const irisR = a.irisR;
  const irisA = a.irisA;
  const open = F.open;
  const closure = F.closure;
  const dxn = F.dxn;
  const dyn = F.dyn;
  const d2 = F.d2;
  const pupilR2 = F.pupilR2;
  const glintU = F.glintU;
  const glintV = F.glintV;
  const flushTint = SCLERA_FLUSH * F.flushQ;
  // Products of the closure that the skin warp uses (the same left-to-right products as before).
  const dragBottomK = P.DRAG_BOTTOM * closure;
  const dragTopK = P.DRAG_TOPLEFT * closure;
  const fadeK = P.LID_FADE * closure;
  const yd = rowYd[r] as number;
  const v0 = rowV[r] as number;
  const gy2 = rowGy2[r] as number;
  const py = rowPy[r] as number;
  const py2 = rowPy2[r] as number;
  const band = (rowBand[r] as number) - 0.5;
  const ramp = rampRow[r] as number;
  const wy = wyRow[r] as number;
  const rowBase = r * cols;
  for (let col = 0; col < cols; col++) {
    const i = rowBase + col;
    const un = upNow[col] as number;
    const ln = loNow[col] as number;
    if (!(open && (profile[col] as number) > 0 && yd > un && yd < ln)) {
      // Skin cell.
      if (tapOk[col] === 0) continue;
      const up0 = upRest[col] as number;
      const lo0 = loRest[col] as number;
      const gapOpen = lo0 - up0 > MIN_GAP;
      let y = yd;
      if (gapOpen) {
        if (yd <= un) y = un > 0.5 ? (yd * up0) / un : yd;
        else y = yd + (lo0 - ln);
      }
      let fade = 1;
      if (closure > 0) {
        y += dragBottomK * ramp;
        const wx = wxCol[col] as number;
        y -= dragTopK * wx * wy;
        // A stretched lid is smooth skin: the picture it pulls down fades, except the clamped bars.
        if (gapOpen && yd <= un) fade = 1 - fadeK * (1 - wx * wy);
      }
      const v = y * TEXELS - 0.5;
      let sum = 0;
      for (let tap = 0; tap < 2; tap++) {
        const vv = tap === 0 ? v + TAP_V : v - TAP_V;
        const k = col * 2 + tap;
        const x0 = tapX0[k] as number;
        const x1 = tapX1[k] as number;
        const fx = tapFx[k] as number;
        const om = tapOm[k] as number;
        const yc = vv < 0 ? 0 : vv > hMax ? hMax : vv;
        const y0 = yc | 0;
        const y1 = y0 + 1 < skinH ? y0 + 1 : y0;
        const fy = yc - y0;
        const row0 = y0 * skinW;
        const row1 = y1 * skinW;
        const top = (skin[row0 + x0] as number) * om + (skin[row0 + x1] as number) * fx;
        const bot = (skin[row1 + x0] as number) * om + (skin[row1 + x1] as number) * fx;
        const inside = (top * (1 - fy) + bot * fy) * INV255;
        if (vv >= 0) {
          sum += inside;
        } else {
          // Above the picture the sample fades into the edge row of bars.
          const e = ((edge[x0] as number) * om + (edge[x1] as number) * fx) * INV255;
          const kk = vv < -1 ? 1 : -vv;
          sum += inside + (e - inside) * kk;
        }
      }
      const lum = sum * 0.5 * SKIN_GAIN * fade;
      if (lum >= EMPTY_L) {
        w[W_LUM] = lum;
        w[W_Q] = SKIN_Q;
        emit(t, glyphs, colors, i);
      }
      continue;
    }

    // Inside the opening.
    const ud = colUd[col] as number;
    const dUp = yd - un;
    const dLo = ln - yd;
    const nA = (nzA[i] as number) * INV255;
    // Lit sphere: brightest around the pupil, falling to the corners (softer than the crimson eye).
    let u = (Math.sqrt((colGx2[col] as number) + gy2) - BALL_FROM) / BALL_SPAN;
    u = Math.min(1, Math.max(0, u));
    const lit = 1 - BALL_DIM * (u * u * (3 - 2 * u));
    // Shadow under the upper lid and above the lower, by distance to each lid.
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

    const px = colPx[col] as number;
    const ri = Math.sqrt((colPx2[col] as number) + py2);
    // Dark limbal ring with soft edges over about one cell on each side.
    let rg = (Math.abs(ri - RING_C) - RING_CORE) / RING_SPAN;
    rg = Math.min(1, Math.max(0, rg));
    const ring = rg * rg * (3 - 2 * rg);
    if (ri >= RING_C) {
      // Sclera: shaded white, grainier as it darkens, pinker toward the corners and with the
      // click flush.
      const nC = (nzC[i] as number) * INV255;
      const grain = SCLERA_NOISE + SCLERA_NOISE_DARK * (1 - lit);
      w[W_LUM] = SCLERA_L * base * ring * (1 + (nC - 0.5) * grain + band * SCLERA_BAND);
      const sa = Math.abs(colS[col] as number);
      let cn = (sa - SCLERA_TINT_FROM) / SCLERA_TINT_SPAN;
      cn = Math.min(1, Math.max(0, cn));
      const corner = cn * cn * (3 - 2 * cn) * (ud < 0 ? 1 : SCLERA_TINT_RIGHT);
      w[W_Q] = 0.04 + SCLERA_TINT * corner * (0.5 + 0.5 * nA) + flushTint;
      emit(t, glyphs, colors, i);
      continue;
    }
    // Pupil (black, with the dim glint) and the photo's iris redrawn from its polar texture.
    const ux = ri > 1e-6 ? px / ri : 1;
    const uy = ri > 1e-6 ? py / ri : 0;
    const proj = ux * dxn + uy * dyn;
    const rim = proj + Math.sqrt(Math.max(0, proj * proj - d2 + pupilR2));
    const dRim = ri - rim + (nA - 0.5) * PUPIL_RAGGED;
    if (dRim < 0) {
      const gu = (ud - glintU) / GLINT_R;
      const gv = (v0 - glintV) / GLINT_R;
      const q2 = gu * gu + gv * gv;
      if (q2 < 1) {
        w[W_LUM] = GLINT_L * (1 - q2);
        w[W_Q] = 0;
        emit(t, glyphs, colors, i);
      }
      continue;
    }
    // Polar coordinates of the photo texture: 0 at the pupil rim, 1 at the limbal ring.
    let rho = (ri - rim) / (RING_C - rim);
    rho = Math.min(1, Math.max(0, rho));
    const ang = Math.atan2(py, px);
    const ra = rho * irisR - 0.5;
    const an = (ang / TAU + 0.5) * irisA - 0.5;
    const rr = ra < 0 ? 0 : ra > irisR - 1 ? irisR - 1 : ra;
    const r0 = rr | 0;
    const r1 = r0 + 1 < irisR ? r0 + 1 : r0;
    const fr = rr - r0;
    const a0f = Math.floor(an);
    const fa = an - a0f;
    const a0 = (((a0f % irisA) + irisA) % irisA) | 0;
    const a1 = a0 + 1 < irisA ? a0 + 1 : 0;
    const lo =
      (iris[r0 * irisA + a0] as number) * (1 - fa) + (iris[r0 * irisA + a1] as number) * fa;
    const hi =
      (iris[r1 * irisA + a0] as number) * (1 - fa) + (iris[r1 * irisA + a1] as number) * fa;
    const tex = (lo * (1 - fr) + hi * fr) * INV255;
    w[W_ANG] = ang;
    w[W_RI] = ri;
    irisTone(t, i);
    let solid = F.spoke / SPOKE_SOLID_Q;
    solid = Math.min(1, Math.max(0, solid));
    let pe = (dRim - 0) / PUPIL_EDGE_SPAN;
    pe = Math.min(1, Math.max(0, pe));
    w[W_LUM] =
      (IRIS_BASE + IRIS_GAIN * tex) *
      (1 + SPOKE_BOOST * solid) *
      (1 - 0.25 * solid * (1 - tex)) *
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
  a: PhotoAssets,
  t: EyeTables,
  c: PhotoCache,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
): void {
  for (let r = 0; r < rows; r++) drawRow(a, t, c, glyphs, colors, cols, r);
}

// --- shut lid ----------------------------------------------------------------------------------

/** Surface row of a design row (cell centres sit half a row down). */
const rowOf = (yd: number, kk: number): number => Math.round(yd * kk - 0.5);

/**
 * Sparse skin specks on the shut lid, where the opening was (the lid comes down as textured skin,
 * not as a black hole): the speckle of the lid layer, thinned, only on empty cells.
 */
function drawLidSpecks(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  profile: Float32Array,
  cols: number,
  rows: number,
): void {
  const F = t.f;
  const w = t.w;
  const k = smoothstep(P.SPECK_CLOSURE_FROM, 1, F.closure) * P.SPECK_GAIN;
  if (k <= 0) return;
  for (let c = 0; c < cols; c++) {
    const f = profile[c] as number;
    if (f <= 0) continue;
    const fade = smoothstep(0, P.SPECK_EDGE, f) * k;
    const r0 = Math.max(0, rowOf(t.upRest[c] as number, F.kk));
    const r1 = Math.min(rows - 1, rowOf(t.loRest[c] as number, F.kk));
    for (let r = r0; r <= r1; r++) {
      const i = r * cols + c;
      if (glyphs[i] !== 0 || (t.nzB[i] as number) * INV255 > P.SPECK_KEEP) continue;
      w[W_LUM] = (t.lidL[i] as number) * INV255 * fade;
      w[W_Q] = SKIN_Q;
      emit(t, glyphs, colors, i);
    }
  }
}

/**
 * The seam where the lids meet: one continuous lash-line row of `=` along the lid curve (a few
 * cells left out by static noise, small steps between neighbouring columns bridged with dashes) and a
 * thinner row of dashes below it. It thins out while the lid opens, so it never pops.
 */
function drawLidSeam(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  profile: Float32Array,
  cols: number,
  rows: number,
  lidOpen: number,
): void {
  const w = 1 - clamp01(lidOpen / P.SEAM_OPEN_MAX);
  if (w <= 0) return;
  const kk = t.f.kk;
  const eq = t.glyph[G_EQ] as number;
  const dash = t.glyph[G_DASH] as number;
  let prev = -1;
  for (let c = 0; c < cols; c++) {
    if ((profile[c] as number) <= 0) {
      prev = -1;
      continue;
    }
    // Where the upper lid meets the lower one (the lids are not yet level on the right while they close).
    const r = clamp(rowOf(((t.upNow[c] as number) + (t.loNow[c] as number)) / 2, kk), 0, rows - 1);
    // Steps between neighbouring columns are bridged; a corner's steep jump is not (no vertical line).
    const bridge = prev >= 0 && Math.abs(prev - r) <= P.SEAM_BRIDGE_MAX;
    const lo = bridge ? Math.min(prev, r) : r;
    const hi = bridge ? Math.max(prev, r) : r;
    prev = r;
    if ((t.nzA[r * cols + c] as number) * INV255 >= w) continue;
    for (let rr = lo; rr <= hi; rr++) {
      const i = rr * cols + c;
      if (rr === r && (t.nzA[i] as number) * INV255 < P.SEAM_GAP_SHARE) continue;
      putInk(glyphs, colors, i, rr === r ? eq : dash, SEAM_INK);
    }
    const below = r + 1;
    if (below < rows && (t.nzB[below * cols + c] as number) * INV255 < P.SEAM_LASH_SHARE) {
      putInk(glyphs, colors, below * cols + c, dash, SEAM_INK);
    }
  }
}

/** Glitch drawn in cells over the finished picture: click events, or else the ambient event. */
function drawEvents(
  s: PhotoState,
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fx: MutableEffects,
  fi: number,
): void {
  if (s.phase === 'burst') {
    pupilTears(t, glyphs, colors, fi, s.burstSeed, K.BURST_TEARS[0], K.BURST_TEARS[1]);
  } else if (s.phase === 'overdrive') {
    if (fi < K.HARD_SHUT_FRAMES) scramble(t, glyphs, colors, fi, s.burstSeed);
    else pupilTears(t, glyphs, colors, fi, s.burstSeed, 3, 3);
  } else if (ambientActive(s, s.ambient)) {
    drawAmbient(s.ambient, t, glyphs, colors, fx);
  }
}

/**
 * Renders the photo eye into the surface and writes every effect level. Pure function of the state;
 * allocates nothing on the steady path (typed arrays and scalars only).
 */
export function renderPhoto(s: PhotoState, surface: ThemeSurface, fx: MutableEffects): void {
  const { cols, rows, glyphs, colors } = surface;
  const a = photoAssets();
  const t = ensureTables(s, surface);
  const cache = ensureCache(s, t, a, surface);
  glyphs.fill(0);
  colors.fill(0);
  const fi = frameOf(s.phaseTime);
  setEffects(s, fx, fi);
  prepareFrame(s, surface, t, cache);
  drawCells(a, t, cache, glyphs, colors, cols, rows);
  if (t.f.closure > 0) {
    drawLidSpecks(t, glyphs, colors, cache.profile, cols, rows);
    drawLidSeam(t, glyphs, colors, cache.profile, cols, rows, s.lidOpen);
  }
  drawEvents(s, t, glyphs, colors, fx, fi);
  gradeCells(glyphs, colors, glyphs.length, s.mood.day, s.mood.warm);
}
