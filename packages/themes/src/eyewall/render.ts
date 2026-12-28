import type { MutableEffects } from '@asci/engine';
import { gradeCells } from '../common/mood';
import { buildRampLut, checkCoverageFinite, checkRampShape, coverageMatches } from '../common/ramp';
import { ambientActive, drawAmbient } from '../eye-photo/ambient';
import { photoAssets, type PhotoAssets } from '../eye-photo/assets';
import * as P from '../eye-photo/constants';
import { hash4 } from '../math';
import type { ThemeSurface } from '../types';
import * as K from './constants';
import type { Site } from './layout';
import type { EyewallState } from './state';
import {
  BAND_V0,
  BAND_V1,
  buildTables,
  EF,
  F_IX,
  F_IY,
  F_OPEN,
  F_PRESENCE,
  F_PUPIL,
  F_VEINS,
  IRIS_ANGLE,
  LUT_N,
  P_FLESH,
  P_IRIS,
  P_LID,
  P_WHITE,
  type Mip,
  type WallTables,
} from './tables';

/** Registers of `WallTables.w`: brightness of the cell, lid edges of the column. */
const W_V = 0;
const W_TOP = 1;
const W_LOW = 2;

// Module-local copies: under the test transform an imported function or constant is reached through
// an accessor, which keeps it from being inlined and boxes its numbers.
const LUT_TOP = LUT_N - 1;
const V0 = BAND_V0;
const V1 = BAND_V1;

const texelAt = (m: Mip, u: number, v: number): number => {
  const x = (u / m.step) | 0;
  const y = (v / m.step) | 0;
  return (m.data[(y < m.h ? y : m.h - 1) * m.w + (x < m.w ? x : m.w - 1)] as number) / 255;
};

/** Iris radius, limbal ring and the iris rest position below the eye centre (design rows). */
const IRIS_R = P.IRIS_R;
const TEXELS = P.TEXELS;
const SHADE_UP = P.SHADE_UP_ROWS * 1.5;
const SHADE_LO = P.SHADE_LO_ROWS * 2;
const EYE_HALF = K.EYE_HALF;
const LID_WIDTH = K.LID_WIDTH;
const RING_W = 4.2;
const IRIS_DROP = 1.5;
const GLINT_R = 3.6;

const sat = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const step01 = (v: number): number => {
  const t = v < 0 ? 0 : v > 1 ? 1 : v;
  return t * t * (3 - 2 * t);
};

/** Writes brightness `v` of palette `family`: the glyph follows `v`, the colour a lifted `v`. */
function paint(
  t: WallTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  family: number,
): void {
  const v = t.w[W_V] as number;
  const o = i * 3;
  if (!(v > 0.055)) {
    glyphs[i] = 0;
    colors[o] = colors[o + 1] = colors[o + 2] = 0;
    return;
  }
  const k = v < 1 ? v : 1;
  // The first half of the lookup is for skin, the second for the eyeball.
  glyphs[i] = t.lut[(family <= P_LID ? 0 : LUT_N) + ((k * LUT_TOP) | 0)] as number;
  // The white stays pale while its glyph falls off; everything else darkens with its value.
  const lift = family === P_WHITE ? 0.56 : 0.16;
  const p = family + (((lift + (1 - lift) * k) * 255) | 0) * 3;
  colors[o] = t.palette[p] as number;
  colors[o + 1] = t.palette[p + 1] as number;
  colors[o + 2] = t.palette[p + 2] as number;
}

/** Rebuilds the glyph lookup, the glitch glyphs and the bare wall when the surface ramp changes. */
function ensureRamp(t: WallTables, surface: ThemeSurface): void {
  const { chars, coverage } = surface;
  if (coverageMatches(t.lutCoverage, coverage) && t.lut[LUT_N - 1] !== 0) return;
  checkRampShape('eyewall', chars, coverage);
  checkCoverageFinite('eyewall', coverage);
  buildRampLut('eyewall', t.lut.subarray(0, LUT_N), K.SKIN_RAMP_CHARS, chars, coverage);
  buildRampLut('eyewall', t.lut.subarray(LUT_N), K.RAMP_CHARS, chars, coverage);
  t.lutCoverage.set(coverage);
  t.glitch.glyph[0] = Math.max(0, chars.indexOf('-'));
  t.glitch.glyph[1] = Math.max(0, chars.indexOf('='));
  for (let i = 0; i < t.flesh.length; i++) {
    t.w[W_V] = t.flesh[i] as number;
    paint(t, t.baseGlyphs, t.baseColors, i, P_FLESH);
  }
}

export function ensureTables(s: EyewallState, surface: ThemeSurface): WallTables {
  let t = s.tables;
  if (
    t === null ||
    t.cols !== surface.cols ||
    t.rows !== surface.rows ||
    t.asp !== surface.cellAspect ||
    t.lutCoverage.length !== surface.coverage.length
  ) {
    t = buildTables(
      s.seed,
      s.sites,
      surface.cols,
      surface.rows,
      surface.cellAspect,
      surface.coverage.length,
    );
    s.tables = t;
  }
  ensureRamp(t, surface);
  return t;
}

/** Copies what the cells of eye `i` need into the frame array. */
function prepareEye(s: EyewallState, t: WallTables, i: number): void {
  const e = s.eyes;
  const site = s.sites[i] as Site;
  const F = t.frame;
  const o = i * EF;
  const gx = e.gx[i] as number;
  const gy = e.gy[i] as number;
  const open = (e.open[i] as number) * site.rest;
  F[o + F_OPEN] = open < 0.04 ? 0 : open > 1.45 ? 1.45 : open;
  F[o + F_IX] = (gx * site.cos + gy * site.sin) * site.mirror * K.GAZE_X;
  F[o + F_IY] = (gy * site.cos - gx * site.sin) * K.GAZE_Y + IRIS_DROP;
  F[o + F_PUPIL] = (e.pupil[i] as number) * IRIS_R * 0.82;
  F[o + F_VEINS] = e.veins[i] as number;
  F[o + F_PRESENCE] = e.presence[i] as number;
}

/** A cell of the eyeball: the pupil, the photograph's iris or the white, under the lid shadows. */
function drawBall(
  a: PhotoAssets,
  t: WallTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  site: Site,
  i: number,
  k: number,
): void {
  const { w } = t;
  const top = w[W_TOP] as number;
  const low = w[W_LOW] as number;
  const F = t.frame;
  const o = i * EF;
  const n = t.cell[k] as number;
  const x = t.ex[k] as number;
  const y = t.ey[k] as number;
  const g = t.grain[k] as number;
  const px = x - (F[o + F_IX] as number);
  const py = y - (F[o + F_IY] as number);
  const q = px * px + py * py;
  const dUp = y - top;
  const dLo = low - y;
  const shade = (0.3 + 0.7 * step01(dUp / SHADE_UP)) * (0.6 + 0.4 * step01(dLo / SHADE_LO));

  // The wet glint: fixed to the light, so it sits on the same side in mirrored eyes.
  const gu = px * site.mirror + IRIS_R * 0.3;
  const gv = py + IRIS_R * 0.34;
  const glint = GLINT_R > 0.8 / site.scale ? GLINT_R : 0.8 / site.scale;
  if (gu * gu + gv * gv < glint * glint) {
    w[W_V] = 1;
    paint(t, glyphs, colors, n, P_WHITE);
    return;
  }
  if (q < IRIS_R * IRIS_R) {
    const r = Math.sqrt(q);
    const pupil = F[o + F_PUPIL] as number;
    if (r < pupil + g * 1.6) {
      glyphs[n] = 0;
      const c = n * 3;
      colors[c] = colors[c + 1] = colors[c + 2] = 0;
      return;
    }
    let v: number;
    if (r > IRIS_R - RING_W) {
      v = 0.2 + g * 0.08;
    } else {
      // The photograph's iris from its polar form: pupil rim to limbus, all round.
      const rho = (r - pupil) / (IRIS_R - RING_W - pupil);
      const ang = (Math.atan2(py, px) * IRIS_ANGLE + 0.5) * a.irisA;
      const row = (sat(rho) * (a.irisR - 1)) | 0;
      const col = (ang | 0) % a.irisA;
      const tex = (a.iris[row * a.irisA + col] as number) / 255;
      // A bright collar at the pupil, the fibres stretched in contrast.
      const collar = 0.2 * (1 - step01(rho * 3.2));
      v = sat((0.74 + (tex - 0.5) * 1.5 + collar - 0.12 * step01((rho - 0.65) * 3)) * site.gain);
    }
    w[W_V] = v * (0.62 + 0.38 * shade);
    paint(t, glyphs, colors, n, P_IRIS);
    return;
  }
  // The white of the eye shades like a ball: dim under the lids and toward the corners.
  const across = x / EYE_HALF;
  const gap = low - top;
  const under =
    (0.3 + 0.7 * step01(dUp / (gap * 0.5))) * (0.55 + 0.45 * step01(dLo / (gap * 0.28)));
  let v = sat((1.3 - 0.68 * across * across) * under * (1 + g * 0.26));
  if (q < (IRIS_R + 2.5) * (IRIS_R + 2.5)) v *= 0.66;
  w[W_V] = v;
  paint(t, glyphs, colors, n, P_WHITE);
  const blood = site.kind === 1 ? 1 : 0;
  const veins = F[o + F_VEINS] as number;
  const red = sat(
    (t.vein[k] as number) * (0.25 + 0.8 * veins + 0.7 * blood) +
      step01((Math.abs(across) - 0.55) / 0.45) * (0.28 + 0.3 * blood),
  );
  const c = n * 3;
  const lr = colors[c] as number;
  colors[c] = (lr + (224 - lr) * red * 0.55) | 0;
  colors[c + 1] = ((colors[c + 1] as number) * (1 - 0.86 * red)) | 0;
  colors[c + 2] = ((colors[c + 2] as number) * (1 - 0.72 * red)) | 0;
}

/**
 * The cells of one eye from `from` to `to`. Outside the opening: the photograph's lid skin and
 * lashes, hung from the lid margins (mirrored upward on the upper lid, so they close with it),
 * fading through a dark crease into the wall. Inside it: the eyeball.
 */
function drawEye(
  a: PhotoAssets,
  t: WallTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  site: Site,
  i: number,
  from: number,
  to: number,
): void {
  const F = t.frame;
  const o = i * EF;
  const open = F[o + F_OPEN] as number;
  const presence = F[o + F_PRESENCE] as number;
  const mip = t.mips[i] as Mip;
  const { cell, ex, ey, up, lo, beyond, tu, tv, grain, flesh, w } = t;
  const scale = site.scale;
  // Half a cell and one cell, in design rows.
  const cellD = t.rows > 0 ? K.GRID.rows / t.rows / scale : 1;
  for (let k = from; k < to; k++) {
    const n = cell[k] as number;
    const y = ey[k] as number;
    const up0 = up[k] as number;
    const lo0 = lo[k] as number;
    const gap = lo0 - up0;
    // The upper lid does most of the travel; the lower one follows a little.
    const top = up0 + (1 - open) * 0.8 * gap;
    const low = lo0 - (open < 1 ? (1 - open) * 0.2 * gap : (1 - open) * 0.08 * gap);
    const side = beyond[k] as number;
    if (open > 0 && presence > 0.5 && side < 1 && gap > 1 && y > top && y < low) {
      w[W_TOP] = top;
      w[W_LOW] = low;
      drawBall(a, t, glyphs, colors, site, i, k);
      continue;
    }
    const meet = up0 + 0.8 * gap;
    const upper = y < (open > 0 ? (top + low) / 2 : meet);
    const over = upper ? top - y : y - low;
    const d =
      side > 0 ? Math.sqrt((over > 0 ? over * over : 0) + side * side) : over > 0 ? over : 0;
    const depth = d / LID_WIDTH;
    const weight = presence * (1 - step01((depth - 0.7) / 0.6));
    const base = flesh[n] as number;
    if (weight <= 0.01) continue;
    const u = tu[k] as number;
    // the row under the margin, reflected back into the textured band
    let v = (((tv[k] as number) + d * 0.6) * TEXELS - V0) % (2 * (V1 - V0));
    if (v < 0) v += 2 * (V1 - V0);
    v = V0 + (v > V1 - V0 ? 2 * (V1 - V0) - v : v);
    const tex = sat((texelAt(mip, u, v) + texelAt(mip, u + 3, v + 1) - 0.3) * 0.72);
    const g = grain[k] as number;
    // The lid is a fold of skin: lit on its crown, sinking into a crease before the wall.
    const crown = 1 - step01(Math.abs(depth - 0.3) / 0.42);
    const crease = 1 - 0.85 * (1 - step01(Math.abs(depth - 0.82) / 0.24));
    let lum = (0.12 + (upper ? 0.2 : 0.23) * crown + 0.38 * tex) * crease + g * 0.1;
    let family = P_LID;
    if (depth > 0.4 || (d > cellD && tex < 0.45)) family = P_FLESH;
    if (side < 1 && gap > 1 && d > 0) {
      if (upper) {
        // The lash line, and lashes standing up out of it.
        const line = (cellD > 3 ? cellD : 3) * 1.15;
        if (d < line) lum = 0;
        else if (d < line + cellD) lum = 0.66 + g * 0.3;
        else if (d < 10 && ((n % t.cols) * 7 + ((d / cellD) | 0)) % 3 === 0) lum *= 0.25;
      } else if (d < cellD) {
        lum = 0.68 + g * 0.2;
      }
    }
    if (open <= 0 && side < 1 && y > up0 && y < meet + 2) {
      // A shut lid bulges over the ball, the lashes hang along the seam.
      const across = (ex[k] as number) / EYE_HALF;
      const bulge = 1 - across * across - Math.abs((y - up0) / (gap + 1) - 0.45) * 0.9;
      lum = (0.2 + 0.62 * (bulge > 0 ? bulge : 0)) * (0.62 + 0.7 * tex) + g * 0.1;
      family = P_LID;
      const seam = meet - y;
      if (seam < cellD * 0.6) lum = 0;
      else if (seam < cellD * 1.7) lum = 0.9;
    }
    const mixed = base * 0.55 + (lum - base * 0.55) * weight;
    w[W_V] = weight < 1 ? mixed : lum;
    paint(t, glyphs, colors, n, family);
  }
}

/** Cells per call of `drawEye`: a function called often is optimised at once, a long loop is not. */
const CHUNK = 96;

function setEffects(s: EyewallState, fx: MutableEffects): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = K.DEFAULT_SPLIT_CELLS;
  const t = s.glitch;
  if (t >= K.GLITCH_SECONDS) return;
  const env = 1 - step01((t - 0.08) / (K.GLITCH_SECONDS - 0.08));
  fx.tear = 0.85 * env;
  fx.split = env;
  fx.scan = 0.5 * env;
  fx.splitCells = 1.75;
  // A new pattern every 1/30 s.
  fx.seed = hash4(s.waves, Math.floor(t * 30), s.seed, K.CH.GLITCH);
}

export function renderEyewall(s: EyewallState, surface: ThemeSurface, fx: MutableEffects): void {
  const { cols, rows, glyphs, colors } = surface;
  setEffects(s, fx);
  const a = photoAssets();
  const t = ensureTables(s, surface);
  const count = cols * rows;
  for (let i = 0; i < count; i++) glyphs[i] = t.baseGlyphs[i] as number;
  for (let i = 0; i < count * 3; i++) colors[i] = t.baseColors[i] as number;
  for (let i = 0; i < s.sites.length; i++) {
    prepareEye(s, t, i);
    const end = t.start[i + 1] as number;
    for (let k = t.start[i] as number; k < end; k += CHUNK) {
      const to = k + CHUNK < end ? k + CHUNK : end;
      drawEye(a, t, glyphs, colors, s.sites[i] as Site, i, k, to);
    }
  }
  if (s.glitch >= K.GLITCH_SECONDS && ambientActive(s.host, s.ambient)) {
    drawAmbient(s.ambient, t.glitch, glyphs, colors, fx);
  }
  gradeCells(glyphs, colors, count, s.mood.day, s.mood.warm);
}
