import type { MutableEffects } from '@asci/engine';
import type { ThemeSurface } from '../types';
import { INV255, TAU, clamp, clamp01, smoothstep } from '../math';
import * as K from '../eye/constants';
import {
  F,
  ensureTables,
  irisTone,
  prepareCommon,
  pupilTears,
  put,
  scramble,
  setEffects,
  shadeCell,
} from '../eye/render';
import { frameOf } from '../eye/state';
import { G_DASH, G_EQ, type EyeTables } from '../eye/tables';
import { ambientActive, drawAmbient } from './ambient';
import { photoAssets, type PhotoAssets } from './assets';
import * as P from './constants';
import { FLASH_Q } from './react';
import type { PhotoCache, PhotoState } from './state';

/** Centre of the limbal ring (rows from the iris centre). */
const RING_C = P.IRIS_R - P.RING_W / 2;

/**
 * Lid curves of the picture at rest for this surface's columns. Rebuilt when the tables object, the
 * grid or the cell aspect changes (the aspect decides how many design columns one cell spans).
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
    c.cellAspect === cellAspect
  ) {
    return c;
  }
  c = { forTables: t, cols, rows, cellAspect, maxGap: 0, profile: new Float32Array(cols) };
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
  s.photo = c;
  return c;
}

// --- sampling ----------------------------------------------------------------------------------

/**
 * Bilinear sample of the skin layer at texel-index coordinates, clamped to the edge. Above the
 * picture (`v < 0`) the sample fades into the edge row of bars, which is what a stretched, clamped
 * texture shows there.
 */
function skinAt(a: PhotoAssets, u: number, v: number): number {
  const w = a.skinW;
  const h = a.skinH;
  const x = u < 0 ? 0 : u > w - 1 ? w - 1 : u;
  const y = v < 0 ? 0 : v > h - 1 ? h - 1 : v;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const fx = x - x0;
  const fy = y - y0;
  const d = a.skin;
  const top = (d[y0 * w + x0] as number) * (1 - fx) + (d[y0 * w + x1] as number) * fx;
  const bot = (d[y1 * w + x0] as number) * (1 - fx) + (d[y1 * w + x1] as number) * fx;
  const inside = (top * (1 - fy) + bot * fy) * INV255;
  if (v >= 0) return inside;
  const e = ((a.edge[x0] as number) * (1 - fx) + (a.edge[x1] as number) * fx) * INV255;
  const k = v < -1 ? 1 : -v;
  return inside + (e - inside) * k;
}

/** Bilinear sample of the polar iris texture: `ra` radius index, `an` angle index (wraps). */
function irisAt(a: PhotoAssets, ra: number, an: number): number {
  const R = a.irisR;
  const A = a.irisA;
  const r = ra < 0 ? 0 : ra > R - 1 ? R - 1 : ra;
  const r0 = Math.floor(r);
  const r1 = r0 + 1 < R ? r0 + 1 : r0;
  const fr = r - r0;
  const a0f = Math.floor(an);
  const fa = an - a0f;
  const a0 = ((a0f % A) + A) % A;
  const a1 = a0 + 1 < A ? a0 + 1 : 0;
  const d = a.iris;
  const lo = (d[r0 * A + a0] as number) * (1 - fa) + (d[r0 * A + a1] as number) * fa;
  const hi = (d[r1 * A + a0] as number) * (1 - fa) + (d[r1 * A + a1] as number) * fa;
  return (lo * (1 - fr) + hi * fr) * INV255;
}

// --- frame -------------------------------------------------------------------------------------

/** The shared frame constants, this eye's iris ring, and the lid curves per column. */
function prepareFrame(s: PhotoState, surface: ThemeSurface, t: EyeTables, c: PhotoCache): void {
  const { cols } = surface;
  prepareCommon(s, surface, t);
  F.ringInner = P.IRIS_R - P.RING_W;

  // Lid margins now: the upper lid does most of the travel and leads on the left (a diagonal
  // sweep), a downward gaze lowers the lower lid, an upward one raises the upper.
  const upShift = F.pcy < 0 ? K.LID_UP_FOLLOW * F.pcy : 0;
  const loShift = F.pcy > 0 ? K.LID_DOWN_FOLLOW * F.pcy : 0;
  const lidK = s.lidOpen;
  // Typing: the upper lid sits a little lower (a share of the opening; nothing while a blink runs).
  const squint = s.react.squint * lidK;
  if (s.react.flash > 0) F.sat += FLASH_Q * s.react.flash;
  for (let col = 0; col < cols; col++) {
    const f = c.profile[col] as number;
    const ur = t.upRest[col] as number;
    const lr = t.loRest[col] as number;
    const gap = lr - ur;
    const lead = 1 + P.LID_TILT * (1 - (2 * (col + 0.5)) / cols) * (1 - lidK);
    const close = Math.min(1, (1 - lidK) * lead);
    t.upNow[col] = ur + close * 0.8 * gap + s.lidDrop * f + upShift * f + squint * gap;
    t.loNow[col] = lr - close * 0.2 * gap + loShift * f;
  }
}

// --- skin --------------------------------------------------------------------------------------

/**
 * Skin around the eye: the layer sampled through the lid warp. The upper lid pulls the skin above it
 * down over the opening (the picture above is stretched, so a closing lid smears), the lower skin
 * follows the lower lid, and a lower and a top-left band are sampled past the picture edge while the
 * eye is shut: with clamp-to-edge sampling that repeats the edge row as vertical bars.
 */
function skinCell(
  a: PhotoAssets,
  t: EyeTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  i: number,
  c: number,
  yd: number,
  cols: number,
): void {
  const up0 = t.upRest[c] as number;
  const lo0 = t.loRest[c] as number;
  const un = t.upNow[c] as number;
  const ln = t.loNow[c] as number;
  let y = yd;
  if (lo0 - up0 > P.MIN_GAP) {
    if (yd <= un) y = un > 0.5 ? (yd * up0) / un : yd;
    else y = yd + (lo0 - ln);
  }
  const k = F.closure;
  let fade = 1;
  if (k > 0) {
    const rb = K.GRID.rows;
    const ramp = smoothstep(rb - P.DRAG_BOTTOM_ROWS, rb, yd);
    y += P.DRAG_BOTTOM * k * ramp;
    const xs = (c + 0.5) / cols;
    const wx = 1 - smoothstep(P.TOPLEFT_COLS[0], P.TOPLEFT_COLS[1], xs);
    const wy = 1 - smoothstep(0, P.TOPLEFT_ROWS, yd);
    y -= P.DRAG_TOPLEFT * k * wx * wy;
    // A stretched lid is smooth skin: the picture it pulls down fades, except the clamped bars.
    if (lo0 - up0 > P.MIN_GAP && yd <= un) fade = 1 - P.LID_FADE * k * (1 - wx * wy);
  }
  const dcol = K.GRID.cols / 2 + ((c + 0.5 - cols / 2) * F.asp * F.ik) / K.CELL_ASPECT;
  const u = dcol * P.TEXELS - 0.5;
  const v = y * P.TEXELS - 0.5;
  const s = (skinAt(a, u - P.TAP, v + P.TAP * 0.55) + skinAt(a, u + P.TAP, v - P.TAP * 0.55)) * 0.5;
  shadeCell(t, glyphs, colors, i, s * P.SKIN_GAIN * fade, K.SKIN_Q);
}

// --- eyeball -----------------------------------------------------------------------------------

/** Lit sphere: brightest around the pupil, falling to the corners (softer than the crimson eye). */
function ballLit(ud: number, v: number): number {
  const gx = (ud - K.BALL_FOLLOW * F.pcx) / K.HALF_WIDTH_RIGHT;
  const gy = (v - K.BALL_FOLLOW * F.pcy) / K.BALL_HALF_HEIGHT;
  const e = Math.sqrt(gx * gx + gy * gy);
  return 1 - P.BALL_DIM * smoothstep(K.BALL_FROM, K.BALL_TO, e);
}

/** Shadow under the upper lid and above the lower, by distance to each lid. */
function lidShade(dUp: number, dLo: number): number {
  return (
    (P.SHADE_UP_MIN + (1 - P.SHADE_UP_MIN) * smoothstep(0, P.SHADE_UP_ROWS, dUp)) *
    (P.SHADE_LO_MIN + (1 - P.SHADE_LO_MIN) * smoothstep(0, P.SHADE_LO_ROWS, dLo))
  );
}

/** Sclera: shaded white, grainier as it darkens, pinker toward the corners and with the click flush. */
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
  const lum = P.SCLERA_L * base * ring * (1 + (nC - 0.5) * grain + band * K.SCLERA_BAND);
  const sa = Math.abs(t.colS[c] as number);
  const corner = smoothstep(P.SCLERA_TINT_FROM, 1, sa) * (ud < 0 ? 1 : K.SCLERA_TINT_RIGHT);
  shadeCell(
    t,
    glyphs,
    colors,
    i,
    lum,
    0.04 + P.SCLERA_TINT * corner * (0.5 + 0.5 * nA) + P.SCLERA_FLUSH * F.flushQ,
  );
}

/** Pupil (black, with the dim glint) and the photo's iris redrawn from its polar texture. */
function irisCell(
  a: PhotoAssets,
  s: PhotoState,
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
  // Polar coordinates of the photo texture: 0 at the pupil rim, 1 at the limbal ring.
  const rho = clamp01((ri - rim) / (RING_C - rim));
  const ang = Math.atan2(py, px);
  const tex = irisAt(a, rho * a.irisR - 0.5, (ang / TAU + 0.5) * a.irisA - 0.5);
  const q = irisTone(s, t, i, ang, ri);
  const solid = clamp01(F.spoke / K.SPOKE_SOLID_Q);
  const lum =
    (P.IRIS_BASE + P.IRIS_GAIN * tex) *
    (1 + (K.SPOKE_L_BOOST - 1) * solid) *
    (1 - 0.25 * solid * (1 - tex)) *
    base *
    ring *
    smoothstep(0, K.PUPIL_EDGE, dRim);
  shadeCell(t, glyphs, colors, i, lum, q);
}

/**
 * Inside the opening: a lit sphere (sclera shading falling to the corners and the lids), the photo's
 * iris redrawn from its polar texture at the gaze, foreshortened, with the pupil, the limbal ring and
 * the red spokes of the threat.
 */
function ballCell(
  a: PhotoAssets,
  s: PhotoState,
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
  const ring = smoothstep(K.RING_CORE, K.RING_CORE + K.RING_SOFT, Math.abs(ri - RING_C));
  if (ri >= RING_C) scleraCell(t, glyphs, colors, i, c, r, ud, lit, base, ring, nA);
  else irisCell(a, s, t, glyphs, colors, i, ud, v, px, py, ri, nA, base, ring);
}

// --- shut lid ----------------------------------------------------------------------------------

/** Surface row of a design row (cell centres sit half a row down). */
const rowOf = (yd: number): number => Math.round(yd * F.kk - 0.5);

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
  const k = smoothstep(P.SPECK_CLOSURE_FROM, 1, F.closure) * P.SPECK_GAIN;
  if (k <= 0) return;
  for (let c = 0; c < cols; c++) {
    const f = profile[c] as number;
    if (f <= 0) continue;
    const fade = smoothstep(0, P.SPECK_EDGE, f) * k;
    const r0 = Math.max(0, rowOf(t.upRest[c] as number));
    const r1 = Math.min(rows - 1, rowOf(t.loRest[c] as number));
    for (let r = r0; r <= r1; r++) {
      const i = r * cols + c;
      if (glyphs[i] !== 0 || (t.nzB[i] as number) * INV255 > P.SPECK_KEEP) continue;
      shadeCell(t, glyphs, colors, i, (t.lidL[i] as number) * INV255 * fade, K.SKIN_Q);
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
  const eq = t.glyph[G_EQ] as number;
  const dash = t.glyph[G_DASH] as number;
  let prev = -1;
  for (let c = 0; c < cols; c++) {
    if ((profile[c] as number) <= 0) {
      prev = -1;
      continue;
    }
    // Where the upper lid meets the lower one (the lids are not yet level on the right while they close).
    const r = clamp(rowOf(((t.upNow[c] as number) + (t.loNow[c] as number)) / 2), 0, rows - 1);
    // Steps between neighbouring columns are bridged; a corner's steep jump is not (no vertical line).
    const bridge = prev >= 0 && Math.abs(prev - r) <= P.SEAM_BRIDGE_MAX;
    const lo = bridge ? Math.min(prev, r) : r;
    const hi = bridge ? Math.max(prev, r) : r;
    prev = r;
    if ((t.nzA[r * cols + c] as number) * INV255 >= w) continue;
    for (let rr = lo; rr <= hi; rr++) {
      const i = rr * cols + c;
      if (rr === r && (t.nzA[i] as number) * INV255 < P.SEAM_GAP_SHARE) continue;
      put(glyphs, colors, i, rr === r ? eq : dash, P.SEAM_Q, P.SEAM_L);
    }
    const below = r + 1;
    if (below < rows && (t.nzB[below * cols + c] as number) * INV255 < P.SEAM_LASH_SHARE) {
      put(glyphs, colors, below * cols + c, dash, P.SEAM_Q, P.SEAM_L);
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

  const { profile } = cache;
  const { upNow, loNow } = t;
  for (let r = 0; r < rows; r++) {
    const yd = (r + 0.5) * F.ik;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (
        F.open &&
        (profile[c] as number) > 0 &&
        yd > (upNow[c] as number) &&
        yd < (loNow[c] as number)
      ) {
        ballCell(a, s, t, glyphs, colors, i, c, r, yd);
      } else {
        skinCell(a, t, glyphs, colors, i, c, yd, cols);
      }
    }
  }

  if (F.closure > 0) {
    drawLidSpecks(t, glyphs, colors, profile, cols, rows);
    drawLidSeam(t, glyphs, colors, profile, cols, rows, s.lidOpen);
  }
  drawEvents(s, t, glyphs, colors, fx, fi);
}
