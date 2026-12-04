import type { MutableEffects } from '@asci/engine';
import type { ThemeSurface } from '../types';
import { lerp, rand4, smoothstep } from '../math';
import { CH } from './channels';
import * as K from './constants';
import { irisFrameInto, pupilOffsetX, pupilOffsetY, type EyeState, type IrisFrame } from './state';
import {
  EYE_CHARSET,
  G_BAR,
  G_COLON,
  G_DASH,
  G_DOT,
  G_EQ,
  G_PLUS,
  G_STAR,
  buildTables,
  type EyeTables,
} from './tables';

export { EYE_CHARSET };

const TAU = Math.PI * 2;
const INV255 = 1 / 255;
/** Skin cells inside a closed-lid area and the lid shadow bands. */
const LID_SKIN_DIM = 0.6;
const SHADOW_TOP_MIN = 1.2;
/** Brightness falloff of the iris and sclera under the upper and lower lid (rows). */
const SHADE_UP_ROWS = 7;
const SHADE_LO_ROWS = 4;
const SHADE_UP_MIN = 0.62;
const SHADE_LO_MIN = 0.75;
/** The lid counts as open above this lid opening. */
const LID_OPEN_MIN = 0.004;
/** Closed-lid stroke noise shows while the opening is below this. */
const NOISE_LID_MAX = 0.25;
/** The pupil rim reads a little darker over this share of the annulus. */
const RIM_SHARE = 0.05;
const RIM_BRIGHT = 0.9;
/** Pink cast of the sclera toward the corners. */
const SCLERA_TINT_FROM = 0.4;
const SCLERA_TINT = 0.32;
/** Sclera glyph levels: `=` below the first, then `-`, `:` and `.`. */
const SCLERA_DASH_LEVEL = 0.35;
const SCLERA_COLON_LEVEL = 0.6;
const SCLERA_DOT_LEVEL = 0.82;
const SCLERA_LEVEL_NOISE = 0.35;
/** The sclera takes only this share of the lid shading (it stays pale up to the lids). */
const SCLERA_SHADE_MIN = 0.75;
/** Tear streaks over empty cells: share drawn and brightness. */
const TEAR_DASH_SHARE = 0.55;
const TEAR_DASH_BRIGHT = 0.75;

/** The tables for this surface, rebuilt only when the surface, the seed or the charset changes. */
function ensureTables(s: EyeState, surface: ThemeSurface): EyeTables {
  const t = s.tables;
  if (
    t !== null &&
    t.cols === surface.cols &&
    t.rows === surface.rows &&
    t.chars === surface.chars
  ) {
    return t;
  }
  const fresh = buildTables(s.seed, surface.cols, surface.rows, surface.chars);
  s.tables = fresh;
  return fresh;
}

// --- colour ----------------------------------------------------------------------------------

let tr = 0;
let tg = 0;
let tb = 0;

/** Palette coordinate: 0 white, 0.5 pink, 1 crimson (written to the module scratch). */
function tone(q: number): void {
  const W = K.WHITE_RGB;
  const P = K.PINK_RGB;
  const C = K.CRIMSON_RGB;
  if (q <= 0) {
    tr = W[0];
    tg = W[1];
    tb = W[2];
  } else if (q < 0.5) {
    const m = q * 2;
    tr = W[0] + (P[0] - W[0]) * m;
    tg = W[1] + (P[1] - W[1]) * m;
    tb = W[2] + (P[2] - W[2]) * m;
  } else if (q < 1) {
    const m = (q - 0.5) * 2;
    tr = P[0] + (C[0] - P[0]) * m;
    tg = P[1] + (C[1] - P[1]) * m;
    tb = P[2] + (C[2] - P[2]) * m;
  } else {
    tr = C[0];
    tg = C[1];
    tb = C[2];
  }
}

const byte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** Writes glyph `g` in palette tone `q` (0..1) scaled by brightness `k`. */
function put(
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

// --- cell-level glitch -----------------------------------------------------------------------

/**
 * Replaces cells [c0, c1) of row `r` with the same row's content displaced by `k` cells (as dash
 * glyphs when `streak` is set).
 */
function shiftSegment(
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
 * Tears of 15-45 cells in single rows, mostly through the pupil and iris (the displaced lattice
 * pokes into the black pupil like the thin streaks of the reference). `n = countMin + 0..countSpan-1`.
 */
function burstTears(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
  pupilCol: number,
  pupilRow: number,
  pupilRows: number,
  pupilCols: number,
  countMin: number,
  countSpan: number,
): void {
  const { cols, rows } = t;
  const n = countMin + Math.floor(rand4(fi, 0, seed, CH.TEAR_COUNT) * countSpan);
  for (let j = 0; j < n; j++) {
    const aim = rand4(fi, j, seed, CH.TEAR_AIM) < 0.8;
    const r = aim
      ? Math.round(pupilRow + (rand4(fi, j, seed, CH.TEAR_ROW) - 0.5) * 2 * pupilRows * 1.3)
      : Math.floor(rand4(fi, j, seed, CH.TEAR_ROW) * rows);
    if (r < 0 || r >= rows) continue;
    const len = 15 + Math.floor(rand4(fi, j, seed, CH.TEAR_LEN) * 31);
    // Aimed tears straddle the pupil rim (left or right) so the displaced lattice shows.
    const side = rand4(fi, j, seed, CH.TEAR_SIDE) < 0.5 ? -1 : 1;
    const mid = aim
      ? pupilCol + side * pupilCols * (0.7 + 0.5 * rand4(fi, j, seed, CH.TEAR_MID))
      : rand4(fi, j, seed, CH.TEAR_MID) * cols;
    const k =
      (rand4(fi, j, seed, CH.TEAR_DIR) < 0.5 ? -1 : 1) *
      (4 + Math.floor(rand4(fi, j, seed, CH.TEAR_MAG) * 11));
    const c0 = Math.round(mid - len / 2);
    shiftSegment(t, glyphs, colors, r, c0, c0 + len, k, true);
    // Over the black pupil the tear shows as a thin dashed white streak.
    for (let c = Math.max(0, c0); c < Math.min(cols, c0 + len); c++) {
      const i = r * cols + c;
      if (glyphs[i] === 0 && rand4(c, r + 1000 * j, seed ^ fi, CH.TEAR_DASH) < TEAR_DASH_SHARE) {
        put(glyphs, colors, i, t.glyph[G_DASH] as number, 0, TEAR_DASH_BRIGHT);
      }
    }
  }
}

/** Overdrive slam: more than half of the rows displaced in blocks of 1-3 rows, full-width red lines. */
function overdriveTears(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
  g: Uint16Array,
): void {
  const { cols, rows } = t;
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
  const lines = 5 + Math.floor(rand4(fi, 0, seed, CH.OD_LINES) * 5);
  for (let j = 0; j < lines; j++) {
    const r = Math.floor(rand4(fi, j, seed, CH.OD_LINE_ROW) * rows);
    for (let c = 0; c < cols; c++) {
      if (rand4(c, r + 1000 * j, seed, CH.OD_LINE_GAPS) < 0.1) continue;
      put(glyphs, colors, r * cols + c, g[G_EQ] as number, 1, 1);
    }
  }
}

/** Vertical-stroke noise in the bottom 8-12 rows (closed lid and overdrive). */
function bottomNoise(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fi: number,
  seed: number,
  crimsonShare: number,
  share: number,
): void {
  const { cols, rows } = t;
  const g = t.glyph[G_BAR] as number;
  for (let c = 0; c < cols; c++) {
    if (rand4(c, fi, seed, CH.BAR_ON) >= share) continue;
    const len = 3 + Math.floor(rand4(c, fi, seed, CH.BAR_LEN) * 9);
    const tn = rand4(c, fi, seed, CH.BAR_TONE);
    for (let r = Math.max(0, rows - len); r < rows; r++) {
      put(glyphs, colors, r * cols + c, g, tn < crimsonShare ? 1 : 0, 0.7 + 0.3 * tn);
    }
  }
}

// --- the eye ---------------------------------------------------------------------------------

/** Per-frame constants shared by the cell helpers (one module object: nothing is allocated). */
const F = {
  asp: 0,
  ik: 0,
  kk: 0,
  cx: 0,
  cyD: 0,
  /** Pupil centre and iris centre, rows from the eye centre. */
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
  hw0: 0,
  open: false,
};
const IRIS: IrisFrame = { ix: 0, iy: 0, sx: 1, sy: 1 };

/** Writes every effect level (all zero, and the default split width, outside the bursts). */
function setEffects(s: EyeState, fx: MutableEffects, fi: number): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = K.DEFAULT_SPLIT_CELLS;
  if (s.phase === 'burst') {
    fx.tear = K.BURST_TEAR;
    fx.split = K.BURST_SPLIT;
    fx.splitCells = K.BURST_SPLIT_CELLS;
    fx.seed = s.burstSeed >>> 0;
  } else if (s.phase === 'overdrive') {
    const heavy = fi < K.OVERDRIVE_HEAVY_FRAMES;
    fx.tear = heavy ? K.OVERDRIVE_TEAR : K.OVERDRIVE_LIGHT_TEAR;
    fx.split = heavy ? 1 : K.OVERDRIVE_LIGHT_SPLIT;
    fx.splitCells = heavy ? K.OVERDRIVE_SPLIT_CELLS : K.OVERDRIVE_LIGHT_SPLIT_CELLS;
    fx.scan = heavy ? K.OVERDRIVE_SCAN : 0;
    fx.seed = s.burstSeed >>> 0;
  }
}

/** Frame constants, the lid curves per column and the spoke reach and width for this threat. */
function prepareFrame(s: EyeState, surface: ThemeSurface, t: EyeTables): void {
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
  F.glintU = F.pcx - 0.3 * F.pupilR;
  F.glintV = F.pcy - 0.38 * F.pupilR;
  F.open = s.lidOpen > LID_OPEN_MIN;

  const thr = s.threat;
  F.hw0 = lerp(K.SPOKE_HW_REST, K.SPOKE_HW_THREAT, thr);
  for (let k = 0; k < K.SPOKES; k++) {
    t.spokeReach[k] = lerp(s.spokeLength[k] as number, s.spokeTip[k] as number, thr);
    t.spokeHalf[k] = F.hw0 * (s.spokeWidth[k] as number);
  }

  // Lid curves per column.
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
    t.upNow[c] = ur + (1 - lidK) * 0.8 * gap;
    t.loNow[c] = lr - (1 - lidK) * 0.2 * gap;
    t.shadowUp[c] = SHADOW_TOP_MIN + (K.SHADOW_UP - SHADOW_TOP_MIN) * f;
    t.shadowLo[c] = 1 + (K.SHADOW_DOWN - 1) * f;
  }
}

/** Skin outside the opening: lid-covered skin, the empty lid shadow, or the static texture. */
function skinCell(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  c: number,
  yd: number,
  inLens: boolean,
): void {
  const sg = t.skinG[i] as number;
  if (sg === 0) return;
  let k = (t.skinK[i] as number) * INV255;
  const ur = t.upRest[c] as number;
  const lr = t.loRest[c] as number;
  if (inLens && yd >= ur && yd <= lr) k *= LID_SKIN_DIM;
  else if (yd >= ur - (t.shadowUp[c] as number) && yd <= lr + (t.shadowLo[c] as number)) return;
  put(glyphs, colors, i, t.glyph[sg - 1] as number, 0, k);
}

/** Pupil: pure black (empty) with a soft glint of dot glyphs in the upper half. */
function pupilCell(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  ud: number,
  v: number,
): void {
  const gu = (ud - F.glintU) / K.GLINT_R;
  const gv = (v - F.glintV) / K.GLINT_R;
  const q = gu * gu + gv * gv;
  if (q < 1) {
    put(glyphs, colors, i, t.glyph[q < K.GLINT_CORE ? G_COLON : G_DOT] as number, 0, 0.95);
  }
}

/**
 * Distance ratio `u` of a cell to spoke `k` (0 on its axis, 1 at its edge), or a large number
 * when the cell is beyond the spoke's reach. `frac` is the angle from the spoke's nominal sector
 * centre in sectors, `tt` the radial coordinate (0 pupil rim, 1 ring).
 */
function spokeU(s: EyeState, t: EyeTables, k: number, frac: number, tt: number): number {
  const reach = t.spokeReach[k] as number;
  if (tt >= reach) return 99;
  const hw = (t.spokeHalf[k] as number) * (K.SPOKE_TAPER_IN - K.SPOKE_TAPER * tt);
  const centre = (s.spokeJitter[k] as number) + (s.spokeCurve[k] as number) * (tt - 0.5);
  let u = Math.abs(frac - centre) / hw;
  const end = tt / reach;
  if (end > K.SPOKE_TIP_START) u += (end - K.SPOKE_TIP_START) * K.SPOKE_TIP_GAIN;
  return u;
}

/** Palette coordinate of a spoke distance ratio: crimson core, pink rim, a short pink-to-white halo. */
function spokeTone(u: number): number {
  if (u < K.SPOKE_CORE) return 1;
  if (u < K.SPOKE_RIM) return 1 - (0.5 * (u - K.SPOKE_CORE)) / (K.SPOKE_RIM - K.SPOKE_CORE);
  if (u < K.SPOKE_HALO_END) return 0.5 * (1 - (u - K.SPOKE_RIM) / (K.SPOKE_HALO_END - K.SPOKE_RIM));
  return 0;
}

/**
 * Iris cell at normalised iris-frame position (px, py): a `*` lattice (some `+` by row band)
 * coloured by the fibres. `rim` is the pupil rim radius along this ray, `tt` the share of the way
 * from the rim to the limbal ring.
 */
function irisCell(
  s: EyeState,
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  r: number,
  px: number,
  py: number,
  ri: number,
  rim: number,
  dMin: number,
  shade: number,
): void {
  const nA = (t.nzA[i] as number) * INV255;
  const nB = (t.nzB[i] as number) * INV255;
  const edge = smoothstep(0, K.LID_SOFT, dMin);
  if (nB >= K.IRIS_HOLE * edge) return;
  const tt = (ri - rim) / (F.ringInner - rim);
  const n = K.SPOKES;
  const ph = Math.atan2(py, px) * (n / TAU) + s.spokePhase;
  const kf = Math.floor(ph);
  const frac = ph - kf - 0.5;
  const k0 = kf - n * Math.floor(kf / n);
  const kPrev = k0 === 0 ? n - 1 : k0 - 1;
  const kNext = k0 === n - 1 ? 0 : k0 + 1;
  const u = Math.min(
    spokeU(s, t, k0, frac, tt),
    spokeU(s, t, kPrev, frac + 1, tt),
    spokeU(s, t, kNext, frac - 1, tt),
  );
  let g = nA < (t.rowPlus[r] as number) ? G_PLUS : G_STAR;
  if (edge < K.IRIS_THIN_EDGE) g = G_COLON;
  const rimK = tt < RIM_SHARE ? RIM_BRIGHT : 1;
  put(
    glyphs,
    colors,
    i,
    t.glyph[g] as number,
    spokeTone(u),
    K.IRIS_BRIGHT * shade * rimK * (0.94 + 0.06 * nB),
  );
}

/**
 * Sclera: dash rows of `=`, solid next to the ring, thinning through `-` and `:` to `.` and
 * dithering out toward the corners, with a pink cast that grows toward them.
 */
function scleraCell(
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  c: number,
  r: number,
  ri: number,
  dMin: number,
  shade: number,
): void {
  const edge = smoothstep(0, K.SCLERA_LID_SOFT, dMin);
  const sc = t.colS[c] as number;
  const sa = Math.abs(sc);
  // Cells to the lens corner decide the dither: solid, then thinning over the last few cells.
  const half = sc < 0 ? K.HALF_WIDTH_LEFT : K.HALF_WIDTH_RIGHT;
  const fade = smoothstep(0, K.SCLERA_FADE_CELLS, ((1 - sa) * half) / (F.asp * F.ik));
  const keep = K.SCLERA_KEEP_MIN + (1 - K.SCLERA_KEEP_MIN) * fade;
  const nA = (t.nzA[i] as number) * INV255;
  const nB = (t.nzB[i] as number) * INV255;
  const gapFree = ri < K.IRIS_R + K.SCLERA_SOLID_RIM;
  if (!gapFree && fade > 0.9 && (c + (t.rowPhase[r] as number)) % K.SCLERA_DASH_PERIOD === 0)
    return;
  if (nB >= K.SCLERA_HOLE * keep * edge) return;
  const corner = smoothstep(SCLERA_TINT_FROM, 1, sa);
  const level = corner + (nA - 0.5) * SCLERA_LEVEL_NOISE;
  const g =
    level < SCLERA_DASH_LEVEL
      ? G_EQ
      : level < SCLERA_COLON_LEVEL
        ? G_DASH
        : level < SCLERA_DOT_LEVEL
          ? G_COLON
          : G_DOT;
  const q = 0.05 + SCLERA_TINT * corner * (0.6 + 0.4 * nA);
  put(
    glyphs,
    colors,
    i,
    t.glyph[g] as number,
    q,
    (K.SCLERA_BRIGHT + 0.1 * fade) * (SCLERA_SHADE_MIN + (1 - SCLERA_SHADE_MIN) * shade),
  );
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
  const fi = Math.floor(s.phaseTime * 30 + 1e-6);
  setEffects(s, fx, fi);
  prepareFrame(s, surface, t);

  const { upRest, loRest, upNow, loNow } = t;
  for (let r = 0; r < rows; r++) {
    const yd = (r + 0.5) * F.ik;
    const v = yd - F.cyD;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const inLens = (upRest[c] as number) < (loRest[c] as number);
      const up = upNow[c] as number;
      const lo = loNow[c] as number;
      if (!(inLens && F.open && yd > up && yd < lo)) {
        skinCell(t, glyphs, colors, i, c, yd, inLens);
        continue;
      }

      // Inside the opening: lid falloff, then pupil / limbal ring / iris / sclera by position.
      const ud = (c + 0.5 - F.cx) * F.asp * F.ik;
      const dUp = yd - up;
      const dLo = lo - yd;
      const dMin = Math.min(dUp, dLo);
      const shade =
        (SHADE_UP_MIN + (1 - SHADE_UP_MIN) * smoothstep(0, SHADE_UP_ROWS, dUp)) *
        (SHADE_LO_MIN + (1 - SHADE_LO_MIN) * smoothstep(0, SHADE_LO_ROWS, dLo));
      const px = (ud - F.ix) / F.isx;
      const py = (v - F.iy) / F.isy;
      const ri = Math.hypot(px, py);
      if (ri >= K.IRIS_R) {
        scleraCell(t, glyphs, colors, i, c, r, ri, dMin, shade);
        continue;
      }
      // Pupil rim along this ray from the iris centre (the pupil sits off-centre in the iris).
      const ux = ri > 1e-6 ? px / ri : 1;
      const uy = ri > 1e-6 ? py / ri : 0;
      const proj = ux * F.dxn + uy * F.dyn;
      const rim = proj + Math.sqrt(Math.max(0, proj * proj - F.d2 + F.pupilR2));
      if (ri < rim) pupilCell(t, glyphs, colors, i, ud, v);
      else if (ri < F.ringInner) {
        irisCell(s, t, glyphs, colors, i, r, px, py, ri, rim, dMin, shade);
      }
      // else: the limbal ring stays empty
    }
  }

  // Glitch drawn in cells, over the picture.
  const pupilCol = F.cx + (F.pcx * F.kk) / F.asp;
  const pupilRow = (F.cyD + F.pcy) * F.kk - 0.5;
  const pupilRows = F.pupilR * F.kk;
  const pupilCols = (F.pupilR * F.isx * F.kk) / F.asp;
  if (s.phase === 'burst') {
    burstTears(t, glyphs, colors, fi, s.burstSeed, pupilCol, pupilRow, pupilRows, pupilCols, 3, 4);
  } else if (s.phase === 'overdrive') {
    if (fi < K.OVERDRIVE_HEAVY_FRAMES) {
      overdriveTears(t, glyphs, colors, fi, s.burstSeed, t.glyph);
      bottomNoise(t, glyphs, colors, fi, s.burstSeed, 0.4, 0.6);
    } else {
      burstTears(
        t,
        glyphs,
        colors,
        fi,
        s.burstSeed,
        pupilCol,
        pupilRow,
        pupilRows,
        pupilCols,
        1,
        3,
      );
      bottomNoise(t, glyphs, colors, fi, s.burstSeed, 0.4, 0.25);
    }
  } else if (s.phase === 'blink' && s.lidOpen < NOISE_LID_MAX) {
    bottomNoise(t, glyphs, colors, fi, s.seed, 0, 0.6);
  }
}
