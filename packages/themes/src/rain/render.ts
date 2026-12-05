import type { MutableEffects } from '@asci/engine';
import { gradeCells } from '../common/mood';
import { clamp01, lerp, rand4, smoothstep } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import { lattice } from '../common/noise';
import { CH, wetAt, type RainState } from './state';
import { ensureLut, ensureTables, shaftTable, type RainTables, type StrikeLight } from './tables';

const REF_ROWS = C.GRID.rows;

/** Light of the current strike, written into the scratch kept in the tables. */
function strikeLight(s: RainState, t: RainTables): StrikeLight {
  const out = t.strike;
  out.bolt = 0;
  out.flash = 0;
  out.after = 0;
  out.frame = -1;
  if (s.lAge < 0) return out;
  const end = s.lFrames * C.FRAME;
  if (s.lAge < end) {
    const f = Math.min(s.lFrames - 1, Math.floor(s.lAge / C.FRAME + 1e-6));
    out.frame = f;
    out.bolt = s.lPat[f] as number;
    out.flash = out.bolt;
    out.after = 0.3;
  } else {
    const u = s.lAge - end;
    out.flash = (s.lPat[s.lFrames - 1] as number) * Math.exp(-u / 0.09);
    const k = 1 - clamp01(u / C.AFTER_S);
    out.after = k * k;
  }
  return out;
}

/**
 * Adds `v` at the float cell position (fc, fr) with a horizontally sharpened bilinear weight.
 * The doubles are parked in `sp` and the heavy part reads them back: a call that is not inlined
 * would box every double argument on the heap, once per splat.
 */
function splat(
  sp: Float64Array,
  buf: Float32Array,
  cols: number,
  rows: number,
  fc: number,
  fr: number,
  v: number,
  max: boolean,
): void {
  sp[0] = fc;
  sp[1] = fr;
  sp[2] = v;
  splatAt(sp, buf, cols, rows, max);
}

function splatAt(
  sp: Float64Array,
  buf: Float32Array,
  cols: number,
  rows: number,
  max: boolean,
): void {
  const fc = sp[0] as number;
  const fr = sp[1] as number;
  const v = sp[2] as number;
  const c0 = Math.floor(fc);
  const r0 = Math.floor(fr);
  if (c0 < -1 || c0 >= cols || r0 < -1 || r0 >= rows) return;
  let fx = fc - c0;
  const fy = fr - r0;
  fx = smoothstep(0.2, 0.8, fx);
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  const inC0 = c0 >= 0;
  const inC1 = c0 + 1 < cols;
  const inR0 = r0 >= 0;
  const inR1 = r0 + 1 < rows;
  const o = r0 * cols + c0;
  if (max) {
    if (inR0 && inC0 && v * w00 > (buf[o] as number)) buf[o] = v * w00;
    if (inR0 && inC1 && v * w10 > (buf[o + 1] as number)) buf[o + 1] = v * w10;
    if (inR1 && inC0 && v * w01 > (buf[o + cols] as number)) buf[o + cols] = v * w01;
    if (inR1 && inC1 && v * w11 > (buf[o + cols + 1] as number)) buf[o + cols + 1] = v * w11;
  } else {
    if (inR0 && inC0) buf[o] = (buf[o] as number) + v * w00;
    if (inR0 && inC1) buf[o + 1] = (buf[o + 1] as number) + v * w10;
    if (inR1 && inC0) buf[o + cols] = (buf[o + cols] as number) + v * w01;
    if (inR1 && inC1) buf[o + cols + 1] = (buf[o + cols + 1] as number) + v * w11;
  }
}

// --- dry cone ---------------------------------------------------------------------------------------
function drawWet(s: RainState, t: RainTables): void {
  const { cols, rows, wet, colX, rowY } = t;
  wet.fill(1);
  if (s.uGain < 0.002) return;
  const reach = C.DOME_R + C.DOME_EDGE + Math.abs(s.tanA) * 1.2;
  const c0 = Math.max(0, Math.floor(((s.ux - reach) / C.WORLD_W) * cols));
  const c1 = Math.min(cols - 1, Math.ceil(((s.ux + reach) / C.WORLD_W) * cols));
  const r0 = Math.max(0, Math.floor((s.uy - C.DOME_H) * rows) - 1);
  const r1 = Math.min(rows - 1, Math.ceil((s.uy + C.DRY_DEPTH[1]) * rows));
  for (let r = r0; r <= r1; r++) {
    const y = rowY[r] as number;
    for (let c = c0; c <= c1; c++) wet[r * cols + c] = wetAt(s, colX[c] as number, y);
  }
}

/** The old bulb: now and then (seeded, a few seconds apart) it stutters for half a second. 0..1. */
export function lampDip(s: RainState): number {
  const slot = Math.floor(s.time / C.FLICKER_SLOT);
  if (rand4(slot, 0, s.seed, CH.LAMP) > C.FLICKER_SHARE) return 0;
  const u = s.time - (slot * C.FLICKER_SLOT + 1 + 3.5 * rand4(slot, 1, s.seed, CH.LAMP));
  if (u < 0 || u > C.FLICKER_LEN) return 0;
  const ph = u * 11;
  return (ph - Math.floor(ph) < 0.45 ? 1 : 0.25) * (1 - u / C.FLICKER_LEN);
}

// --- the scene: the lamp in the fog, reflections, flash ---------------------------------------------
/**
 * The lit scene. The photograph (static per cell) is the body: the lamp, its graded halo, the trunks
 * as black silhouettes with a rim light, faint branches. Over it: a slow breathing of the halo (lows,
 * storm), the rare flicker of the bulb, fog billows that drift sideways in a storm, the lamp's
 * reflection on the wet ground (rippling, calmer under the umbrella). A flash turns the backdrop
 * behind the trunks cold white-blue so that every trunk and branch is a hard silhouette, the lamp
 * looks dim by contrast and the shadows lean the other way; the afterglow is crimson.
 */
function drawScene(s: RainState, t: RainTables, st: StrikeLight): void {
  const { cols, rows, bB, bW, bC, bD, bF, wet, colX, rowY, groundFrom } = t;
  const { sBase, sTrunk, sGlow, sLamp, sCore, sRim, sBack, sPool, sWarmW, ray, groundM } = t;
  const lat = s.lat;
  const time = s.time;
  const ty = s.drive;
  const storm = s.storm;
  const flash = st.flash;
  const after = st.after;
  const dip = lampDip(s);
  const H = C.HORIZON;
  const kx = cols / C.GRID.cols;
  // the halo breathes: slowly at rest, faster in a storm, with the lows
  const breath =
    storm * (0.06 * Math.sin(time * 0.37) + 0.08 * Math.sin(time * 0.9 + 1)) + 0.35 * s.rumble;
  const lampDim = 1 - 0.55 * flash;
  const rimK = 0.3 * (1 - 0.6 * flash);
  const bill = 0.5 * storm;
  const fogOn = storm > 0.03;
  shaftTable(t.shaft, lat, s.fogX, storm, time);
  const { shaft, sAng, sRay } = t;
  const n1 = t.nzA;
  const n2 = t.nzB;
  const S1 = 3;
  const nodes1 = Math.ceil((cols - 1) / S1) + 2;
  const S2 = 2;
  const nodes2 = Math.ceil((cols - 1) / S2) + 2;
  for (let r = 0; r < rows; r++) {
    const rb = r * cols;
    const y = rowY[r] as number;
    // fog billows: noise on coarse nodes, advected sideways by the wind
    // (every other row: the noise is smooth across rows; calm fog is still, so no noise at all)
    if (fogOn && (r & 1) === 0) {
      for (let k = 0; k < nodes1; k++) {
        n1[k] = lattice(
          lat,
          C.LAT,
          ((k * S1) / cols) * C.WORLD_W * 3 - s.fogX * 3 + 17,
          y * 6 + time * 0.04 + 9,
        );
      }
    }
    for (let c = 0; c < cols; c++) {
      const i = rb + c;
      const k1 = (c / S1) | 0;
      const f1 = c / S1 - k1;
      const v = fogOn ? (n1[k1] as number) * (1 - f1) + (n1[k1 + 1] as number) * f1 : 0.5;
      const lamp = sLamp[i] as number;
      const gl = sGlow[i] as number;
      let b = sBase[i] as number;
      b *= 1 + breath * (0.25 + 0.75 * lamp);
      b *= 1 - dip * (0.1 + 0.5 * (sCore[i] as number) + 0.2 * lamp);
      if (fogOn) b *= 1 + bill * (v - 0.5) * 2 * (0.3 + gl);
      const sh = shaft[sAng[i] as number] as number;
      b = b * (0.72 + 0.56 * sh) + 0.16 * sh * (sRay[i] as number);
      b *=
        lampDim * (1 - 0.3 * (1 - (wet[i] as number))) * (1 - 0.8 * flash * (sTrunk[i] as number));
      b += (sRim[i] as number) * rimK;
      if (b > 0.88) b = 0.88 + (b - 0.88) * 0.4;
      const core = (sCore[i] as number) * (1 - Math.min(1, (sTrunk[i] as number) * 2));
      if (core > 0.05) b = Math.max(b, 1.05 * core * (1 - dip * 0.7) * (1 - 0.3 * flash));
      bB[i] = b;
      bW[i] = sWarmW[i] as number;
      if (storm > 0.02) {
        const m = smoothstep(0.4, 0.8, v);
        bF[i] =
          m * storm * (0.05 + 0.3 * gl) * (1 - 0.9 * (sTrunk[i] as number)) * (wet[i] as number);
      }
    }
  }

  // the lamp's reflection on the wet ground: a broken, rippling column
  const ax = (4 + 6 * ty) * kx;
  const cal = s.uGain > 0.002;
  const lcol = (t.lampX / C.WORLD_W) * cols;
  const pc0 = Math.max(0, Math.floor(lcol - 0.28 * cols * 0.5));
  const pc1 = Math.min(cols, Math.ceil(lcol + 0.28 * cols * 0.5));
  const pk0 = pc0 >> 1;
  const pk1 = Math.min(nodes2, (pc1 >> 1) + 2);
  for (let r = groundFrom; r < rows; r++) {
    const rb = r * cols;
    const y = rowY[r] as number;
    const depth = clamp01((y - H) / (1 - H));
    const rp = t.rowHash[r] as number;
    const y2 = r * 1.3 + time * 0.4 + 31.7;
    for (let k = pk0; k < pk1; k++) {
      n2[k] = lattice(lat, C.LAT, ((k * S2) / cols) * C.WORLD_W * 5 - time * 0.5, y2);
    }
    const colShift = s.tanA * (y - s.uy);
    for (let c = pc0; c < pc1; c++) {
      const i = rb + c;
      if ((groundM[i] as number) <= 0) continue;
      const k2 = c >> 1;
      const f2 = c * 0.5 - k2;
      const v2 = (n2[k2] as number) * (1 - f2) + (n2[k2 + 1] as number) * f2;
      let calm = 1;
      if (cal && y >= s.uy) {
        const dd = Math.abs((colX[c] as number) - colShift - s.ux);
        if (dd < C.DOME_R)
          calm = 1 - 0.5 * s.uGain * (1 - smoothstep(C.DOME_R - C.DOME_EDGE, C.DOME_R, dd));
      }
      let j = c + Math.round((v2 - 0.5) * ax * (0.4 + depth) * calm);
      j = j < 0 ? 0 : j >= cols ? cols - 1 : j;
      const du = c * 0.31 + time * (0.25 + 0.5 * rp) + rp * 23;
      const dash = du - Math.floor(du) < 0.6 ? 1 : 0.45;
      let m = (sPool[rb + j] as number) * dash * (0.5 + 0.5 * v2) * 1.0;
      m *= (1 - dip * 0.5) * lampDim * (1 + 0.3 * ty) * (1 - 0.9 * (sTrunk[i] as number));
      if (m > (bB[i] as number)) {
        bB[i] = m > 0.8 ? 0.8 : m;
        bW[i] = 0.85;
      }
    }
  }

  if (flash <= 0.005 && after <= 0.005) return;
  const sgn = s.lX < t.lampX ? 1 : -1;
  const envC = t.nzB;
  for (let c = 0; c < cols; c++) {
    const d = ((colX[c] as number) - s.lX) / 0.6;
    envC[c] = 0.5 + 0.5 * Math.exp(-d * d);
  }
  for (let r = 0; r < rows; r++) {
    const top = 1 - 0.35 * (r / rows);
    const shift = Math.round(r * 0.18 * sgn);
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const back = sBack[i] as number;
      const occ = Math.min(1, (sTrunk[i] as number) * 2);
      if (back > 0) {
        const env = envC[c] as number;
        const cc = (((c + shift) % cols) + cols) % cols;
        const streak = 1 - 0.3 * (ray[cc] as number);
        bD[i] = (bD[i] as number) + flash * back * 0.85 * env * top * streak * (1 - occ);
        bC[i] = (bC[i] as number) + after * back * (1 - occ) * (0.08 + 0.5 * (sGlow[i] as number));
      } else {
        bD[i] = (bD[i] as number) + flash * 0.1 * (1 - occ);
        bC[i] = (bC[i] as number) + after * 0.25 * (sGlow[i] as number) * (1 - occ);
      }
    }
  }
}

// --- far drizzle ------------------------------------------------------------------------------------
/**
 * Drizzle is a field of short streaks, visible only where the city lights the air (its brightness
 * follows the glow layer). Two pre-baked tiles are scrolled with the fall and sheared by the wind:
 * a lookup per cell, no noise.
 */
function drawDrizzle(s: RainState, t: RainTables, light: number): void {
  const { cols, rows, bA, wet, sGlow, dzA, dzB } = t;
  // columns of shear per row: a streak leans by tan(wind) in world units, cells are 0.7 as wide as tall
  const sh = (s.tanA * cols) / (rows * C.WORLD_W);
  const gain = lerp(C.DRIZZLE_GAIN[0], C.DRIZZLE_GAIN[1], s.drive) * light;
  const fa = s.fall1 * rows;
  const fb = s.fall2 * rows;
  const MW = C.DZ_W - 1;
  const MH = C.DZ_H - 1;
  const gA = C.DZ_A.gain;
  const gB = C.DZ_B.gain;
  for (let r = 0; r < rows; r++) {
    const rowA = (Math.floor(r - fa) & MH) * C.DZ_W;
    const rowB = (Math.floor(r - fb) & MH) * C.DZ_W;
    const c0 = -sh * r + 4096;
    const o = r * cols;
    for (let c = 0; c < cols; c++) {
      const i = o + c;
      const gl = sGlow[i] as number;
      if (gl < 0.05) continue;
      const u = Math.floor(c0 + c);
      const d =
        gA * (dzA[rowA + (u & MW)] as number) + gB * (dzB[rowB + ((u + 97) & MW)] as number);
      if (d > 0) {
        bA[i] =
          (bA[i] as number) +
          d * gain * (C.DRIZZLE_LIT + 4.5 * gl * (0.4 + gl)) * (wet[i] as number);
      }
    }
  }
}

// --- streaks, ripples, splashes ---------------------------------------------------------------------
function drawStreaks(s: RainState, t: RainTables, light: number): void {
  const { cols, rows, bA, bF, wet, sGlow } = t;
  const sp = t.splat;
  const ty = s.drive;
  const nearD = lerp(C.NEAR_REST, 1, ty);
  const midD = lerp(C.MID_REST, 1, ty);
  const total = C.NEAR_N + C.MID_N;
  for (let i = 0; i < total; i++) {
    const near = i < C.NEAR_N;
    const th = s.pth[i] as number;
    const gain = smoothstep(th, th + 0.12, near ? nearD : midD);
    if (gain < 0.01) continue;
    const len = ((s.plen[i] as number) / REF_ROWS) * (0.75 + 0.5 * ty);
    const peak = (near ? C.NEAR_PEAK : C.MID_PEAK) * gain * light;
    const hx = s.px[i] as number;
    const hy = s.py[i] as number;
    const gy = s.pgy[i] as number;
    // far from the light a streak is invisible: skip it
    const cH = Math.floor((hx / C.WORLD_W) * cols);
    const rH = Math.floor(Math.min(hy, gy) * rows);
    const cT = Math.floor(((hx - s.sinA * len) / C.WORLD_W) * cols);
    const rT = Math.floor(Math.min(hy - s.cosA * len, gy) * rows);
    const glH =
      cH >= 0 && cH < cols && rH >= 0 && rH < rows ? (sGlow[rH * cols + cH] as number) : 0;
    const glT =
      cT >= 0 && cT < cols && rT >= 0 && rT < rows ? (sGlow[rT * cols + cT] as number) : 0;
    if (glH < 0.012 && glT < 0.012) continue;
    const n = Math.max(2, Math.ceil(len * rows));
    const step = len / n;
    const dim = glH < 0.1 && glT < 0.1;
    for (let k = 0; k <= n; k++) {
      if (dim && (k & 1) === 1) continue;
      const wyp = hy - s.cosA * k * step;
      if (wyp > gy || wyp < 0) continue;
      const wxp = hx - s.sinA * k * step;
      const fc = (wxp / C.WORLD_W) * cols - 0.5;
      const fr = wyp * rows - 0.5;
      const ci = Math.round(fc);
      const ri = Math.round(fr);
      if (ci < 0 || ci >= cols || ri < 0 || ri >= rows) continue;
      const u = 1 - k / (n + 1);
      // near streaks always catch some light; the mid ones mostly where the air is lit
      const gl = sGlow[ri * cols + ci] as number;
      const lit = (near ? 6 : 4.5) * gl * (0.4 + gl);
      const v = peak * (dim ? 0.9 : 0.6) * u * (wet[ri * cols + ci] as number) * lit;
      if (v > 0.002) {
        splat(sp, bA, cols, rows, fc, fr, v, false);
        if (near) {
          splat(sp, bF, cols, rows, fc - 1.2, fr, v * 0.22, false);
          splat(sp, bF, cols, rows, fc + 1.2, fr, v * 0.22, false);
        }
      }
    }
  }
}

/** Rings on the water: bright where the surface reflects a light, a hint elsewhere. */
function drawRipples(s: RainState, t: RainTables): void {
  const { cols, rows, bF, colX, rowY, wet, sPool, groundM } = t;
  for (let k = 0; k < C.MAX_RIPPLES; k++) {
    const age = s.rage[k] as number;
    if (age < 0) continue;
    const p = age / (s.rlife[k] as number);
    const R = s.rR[k] as number;
    const x = s.rx[k] as number;
    const y = s.ry[k] as number;
    const ryW = R * C.RIPPLE_SQUASH;
    const rxC = (R / C.WORLD_W) * cols;
    const ryC = ryW * rows;
    const fade = (1 - p) ** 1.6;
    const rho = p ** 0.55;
    const wn2 = 1.7 * Math.max(0.15 + 0.1 * p, 0.8 / Math.max(1, ryC));
    const open = fade * smoothstep(0, 0.12, p);
    const c0 = Math.max(0, Math.floor((x / C.WORLD_W) * cols - rxC * 1.4 - 1));
    const c1 = Math.min(cols - 1, Math.ceil((x / C.WORLD_W) * cols + rxC * 1.4 + 1));
    const r0 = Math.max(0, Math.floor(y * rows - ryC * 1.4 - 1));
    const r1 = Math.min(rows - 1, Math.ceil(y * rows + ryC * 1.4 + 1));
    for (let r = r0; r <= r1; r++) {
      const dy = ((rowY[r] as number) - y) / ryW;
      for (let c = c0; c <= c1; c++) {
        const dx = ((colX[c] as number) - x) / R;
        const d = Math.sqrt(dx * dx + dy * dy);
        const z1 = (d - rho) / wn2;
        const z2 = (d - rho * 0.6) / wn2;
        const g1 = z1 * z1 < 1 ? 1 - z1 * z1 : 0;
        const g2 = z2 * z2 < 1 ? 1 - z2 * z2 : 0;
        const v = open * (g1 * g1 + 0.45 * g2 * g2);
        if (v < 0.01) continue;
        const i = r * cols + c;
        const catchLight = 0.15 + 1.9 * (sPool[i] as number);
        bF[i] =
          (bF[i] as number) + v * 0.8 * catchLight * (wet[i] as number) * (groundM[i] as number);
      }
    }
  }
}

function drawSplashes(s: RainState, t: RainTables): void {
  const { cols, rows, bA, sGlow, sPool } = t;
  const sp = t.splat;
  for (let k = 0; k < C.MAX_SPLASH; k++) {
    const age = s.sage[k] as number;
    if (age < 0) continue;
    const x = s.sx[k] as number;
    const y = s.sy[k] as number;
    const ci = Math.floor((x / C.WORLD_W) * cols);
    const ri = Math.floor(y * rows);
    // a splash is seen where the light is
    const gl = ci >= 0 && ci < cols && ri >= 0 && ri < rows ? (sGlow[ri * cols + ci] as number) : 0;
    const v =
      0.95 *
      (1 - age / C.SPLASH_LIFE) *
      Math.min(
        1,
        0.08 +
          2.2 * gl +
          (ci >= 0 && ci < cols && ri >= 0 && ri < rows
            ? 2 * (sPool[ri * cols + ci] as number)
            : 0),
      );
    splat(sp, bA, cols, rows, (x / C.WORLD_W) * cols - 0.5, y * rows - 0.5, v, false);
    splat(
      sp,
      bA,
      cols,
      rows,
      ((x - (s.svx[k] as number) * 0.02) / C.WORLD_W) * cols - 0.5,
      (y - (s.svy[k] as number) * 0.02) * rows - 0.5,
      v * 0.5,
      false,
    );
  }
}

/** Drops that fall from a few branches in the light, one after another. */
function drawDrips(s: RainState, t: RainTables, light: number): void {
  const { cols, rows, bA, dripX, dripY, dripL, dripP } = t;
  const sp = t.splat;
  for (let k = 0; k < t.dripN; k++) {
    const p = dripP[k] as number;
    const ph = s.time * (0.32 + 0.3 * p) + p * 7;
    const f = ph - Math.floor(ph);
    if (f > 0.55) continue;
    const fall = f / 0.55;
    const x = (dripX[k] as number) + s.sinA * fall * 0.06;
    const y = (dripY[k] as number) + fall * fall * 0.22;
    const v = (0.5 + 1.4 * (dripL[k] as number)) * light * (1 - 0.5 * fall);
    splat(sp, bA, cols, rows, (x / C.WORLD_W) * cols - 0.5, y * rows - 0.5, v, false);
    splat(
      sp,
      bA,
      cols,
      rows,
      (x / C.WORLD_W) * cols - 0.5,
      (y - 0.012) * rows - 0.5,
      v * 0.5,
      false,
    );
  }
}

// --- umbrella ---------------------------------------------------------------------------------------
function drawUmbrella(s: RainState, t: RainTables, light: number): void {
  const g = s.uGain;
  if (g < 0.02) return;
  const { cols, rows, bA, colX, rowY } = t;
  const sp = t.splat;
  const dens = lerp(0.35, 1, s.drive);
  const R = C.DOME_R;
  const H = C.DOME_H;
  const cy = s.uy;
  const c0 = Math.max(0, Math.floor(((s.ux - R * 1.15) / C.WORLD_W) * cols));
  const c1 = Math.min(cols - 1, Math.ceil(((s.ux + R * 1.15) / C.WORLD_W) * cols));
  const r0 = Math.max(0, Math.floor((cy - H * 1.2) * rows));
  const r1 = Math.min(rows - 1, Math.ceil((cy + 0.01) * rows));
  for (let r = r0; r <= r1; r++) {
    const ey = ((rowY[r] as number) - cy) / H;
    for (let c = c0; c <= c1; c++) {
      const ex = ((colX[c] as number) - s.ux) / R;
      const q = Math.sqrt(ex * ex + ey * ey);
      const ring = Math.exp(-(((q - 0.98) / 0.16) ** 2));
      if (ring < 0.02 || ey > 0.12) continue;
      const spark = smoothstep(0.5, 0.9, lattice(s.lat, C.LAT, ex * 6 + 3, s.time * 5 + 70));
      bA[r * cols + c] =
        (bA[r * cols + c] as number) + ring * (0.3 + 0.7 * spark) * g * dens * light * 1.8;
    }
  }
  // run-off: drops slide over the dome, fall off both sides as thin streams; sparks bounce off the top
  const v0 = (1 + 0.8 * dens) * g * light;
  for (let k = 0; k < C.MAX_RUNOFF; k++) {
    const kind = s.dk[k] as number;
    if (kind < 0) continue;
    const x = ((s.dx[k] as number) / C.WORLD_W) * cols - 0.5;
    const y = (s.dy[k] as number) * rows - 0.5;
    if (kind === 0) {
      splat(sp, bA, cols, rows, x, y, v0 * 0.5, false);
    } else if (kind === 2) {
      const f = 1 - (s.dage[k] as number) / C.SPARK_LIFE;
      splat(sp, bA, cols, rows, x, y, v0 * 0.9 * f, false);
    } else {
      const f = 1 - 0.5 * ((s.dage[k] as number) / (s.dlife[k] as number));
      const tx = ((s.dvx[k] as number) / C.WORLD_W) * cols * 0.05;
      const ty = (s.dvy[k] as number) * rows * 0.05;
      splat(sp, bA, cols, rows, x, y, v0 * 0.85 * f, false);
      const ci = Math.round(x);
      const ri = Math.round(y);
      const lit =
        ci >= 0 && ci < cols && ri >= 0 && ri < rows ? (t.sGlow[ri * cols + ci] as number) : 0;
      if (lit > 0.1) splat(sp, bA, cols, rows, x + 1, y, v0 * 0.7 * f, false);
      splat(sp, bA, cols, rows, x - tx, y - ty, v0 * 0.6 * f, false);
      splat(sp, bA, cols, rows, x - 2 * tx, y - 2 * ty, v0 * 0.45 * f, false);
      splat(sp, bA, cols, rows, x - 3 * tx, y - 3 * ty, v0 * 0.25 * f, false);
    }
  }
}

// --- lightning --------------------------------------------------------------------------------------
function boxH(
  src: Float32Array,
  dst: Float32Array,
  cols: number,
  rad: number,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
): void {
  const inv = 1 / (2 * rad + 1);
  for (let r = r0; r <= r1; r++) {
    const o = r * cols;
    for (let c = c0; c <= c1; c++) {
      let sum = 0;
      for (let k = -rad; k <= rad; k++) {
        const cc = c + k < 0 ? 0 : c + k >= cols ? cols - 1 : c + k;
        sum += src[o + cc] as number;
      }
      dst[o + c] = sum * inv;
    }
  }
}

function boxV(
  src: Float32Array,
  dst: Float32Array,
  cols: number,
  rows: number,
  rad: number,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
): void {
  const inv = 1 / (2 * rad + 1);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      let sum = 0;
      for (let k = -rad; k <= rad; k++) {
        const rr = r + k < 0 ? 0 : r + k >= rows ? rows - 1 : r + k;
        sum += src[rr * cols + c] as number;
      }
      dst[r * cols + c] = sum * inv;
    }
  }
}

/** Radius of the box blur of the bolt glow (cells). */
const BLUR_RAD = 1;

/** The bolt: a thin clean path drawn into the sky only (its glow stops at the skyline). */
function drawBolt(s: RainState, t: RainTables, st: StrikeLight): void {
  if (st.bolt <= 0) return;
  const { cols, rows, bolt, blur, glow, bD, sBack, sTrunk } = t;
  const sp = t.splat;
  let minC = cols;
  let maxC = -1;
  for (let i = 0; i < C.BOLT_POINTS; i++) {
    const fc = ((s.bx[i] as number) / C.WORLD_W) * cols;
    if (fc < minC) minC = fc;
    if (fc > maxC) maxC = fc;
  }
  const c0 = Math.max(0, Math.floor(minC) - 6);
  const c1 = Math.min(cols - 1, Math.ceil(maxC) + 6);
  const r0 = 0;
  const r1 = Math.min(rows - 1, Math.ceil(0.8 * rows));
  // clear every column the blur below reads: one beyond the range on each side (`BLUR_RAD`)
  const k0 = Math.max(0, c0 - BLUR_RAD);
  const k1 = Math.min(cols - 1, c1 + BLUR_RAD);
  for (let r = r0; r <= r1; r++) bolt.fill(0, r * cols + k0, r * cols + k1 + 1);
  for (let i = 0; i < C.BOLT_POINTS - 1; i++) {
    const w = s.bw[i] as number;
    if (w <= 0) continue;
    const x0 = ((s.bx[i] as number) / C.WORLD_W) * cols - 0.5;
    const y0 = (s.by[i] as number) * rows - 0.5;
    const x1 = ((s.bx[i + 1] as number) / C.WORLD_W) * cols - 0.5;
    const y1 = (s.by[i + 1] as number) * rows - 0.5;
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2));
    for (let k = 0; k <= n; k++) {
      const u = k / n;
      splat(sp, bolt, cols, rows, lerp(x0, x1, u), lerp(y0, y1, u), st.bolt * w * 1.4, true);
    }
  }
  boxH(bolt, blur, cols, BLUR_RAD, c0, c1, r0, r1);
  boxV(blur, glow, cols, rows, BLUR_RAD, c0, c1, r0, r1);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const i = r * cols + c;
      const sky = (sBack[i] as number) * (1 - Math.min(1, (sTrunk[i] as number) * 2));
      if (sky <= 0) continue;
      const v = Math.max(bolt[i] as number, (glow[i] as number) * 0.9);
      bD[i] = Math.max(bD[i] as number, v * sky);
    }
  }
}

// --- glitch -----------------------------------------------------------------------------------------
function slipRow(
  t: RainTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  r: number,
  k: number,
): void {
  const { cols, rowGlyphs, rowColors } = t;
  const o = r * cols;
  for (let c = 0; c < cols; c++) {
    const src = (((c - k) % cols) + cols) % cols;
    rowGlyphs[c] = glyphs[o + src] as number;
    rowColors[c * 3] = colors[(o + src) * 3] as number;
    rowColors[c * 3 + 1] = colors[(o + src) * 3 + 1] as number;
    rowColors[c * 3 + 2] = colors[(o + src) * 3 + 2] as number;
  }
  glyphs.set(rowGlyphs, o);
  colors.set(rowColors, o * 3);
}

function applyGlitch(
  s: RainState,
  t: RainTables,
  st: StrikeLight,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fx: MutableEffects,
): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = C.DEFAULT_SPLIT_CELLS;
  if (s.lAge < 0 || st.frame < 0 || st.frame >= C.GLITCH_FRAMES) return;
  const f = st.frame;
  const lvl = 1 - (f / C.GLITCH_FRAMES) * 0.5;
  fx.split = C.GLITCH_SPLIT * lvl;
  fx.tear = C.GLITCH_TEAR * lvl;
  fx.seed = s.lSerial * 16 + f;
  const { cols, rows } = t;
  const key = s.lSerial * 8 + f;
  const bands = 2 + (f === 0 ? 1 : 0);
  for (let b = 0; b < bands; b++) {
    const row = Math.floor(rand4(key, b, s.seed, CH.PATTERN) * rows);
    const h = 1 + Math.floor(rand4(key, b + 9, s.seed, CH.PATTERN) * 2 * (rows / REF_ROWS + 0.5));
    const dir = rand4(key, b + 17, s.seed, CH.PATTERN) < 0.5 ? -1 : 1;
    const k =
      dir *
      Math.max(
        1,
        Math.round((3 + rand4(key, b + 25, s.seed, CH.PATTERN) * 9) * (cols / C.GRID.cols)),
      );
    for (let r = row; r < row + h && r < rows; r++) slipRow(t, glyphs, colors, r, k);
  }
}

// --- compose ----------------------------------------------------------------------------------------
function compose(t: RainTables, slant: number, glyphs: Uint16Array, colors: Uint8Array): void {
  const { cols, rows, bA, bB, bC, bD, bF, bW, noise, lutG, rain, scene, warm, flash, gamma } = t;
  const n = cols * rows;
  const top = C.LUT_N - 1;
  const stepD = t.lutStep * C.DITHER_STEPS;
  if (t.ditherFor !== stepD) {
    for (let i = 0; i < n; i++) t.dither[i] = ((noise[i] as number) / 255 - 0.5) * stepD;
    t.ditherFor = stepD;
  }
  const { dither } = t;
  const lutR =
    slant > C.SLANT_GLYPH_FROM ? t.lutRR : slant < -C.SLANT_GLYPH_FROM ? t.lutRL : t.lutR;
  for (let i = 0; i < n; i++) {
    const a0 = bA[i] as number;
    const b0 = bB[i] as number;
    const c0 = bC[i] as number;
    const d0 = bD[i] as number;
    const f0 = bF[i] as number;
    const a = a0 > 0 ? (gamma[a0 >= 1 ? 1023 : (a0 * 1023) | 0] as number) : 0;
    // rain is in front of the scene: it dims what it crosses
    const b = (b0 > 1 ? 1 : b0) * (1 - 0.6 * a);
    const c = c0 > 1 ? 1 : c0;
    const d = d0 > 1 ? 1 : d0;
    const f = f0 > 1 ? 1 : f0;
    const L = 1 - (1 - a) * (1 - b * 0.96) * (1 - c * 0.9) * (1 - d) * (1 - f);
    const o = i * 3;
    if (L < C.EMPTY_L) {
      glyphs[i] = 0;
      colors[o] = 0;
      colors[o + 1] = 0;
      colors[o + 2] = 0;
      continue;
    }
    const kk = ((L + (dither[i] as number)) * top + 0.5) | 0;
    const k = kk > top ? top : kk < 1 ? 1 : kk;
    glyphs[i] = (a > 0.4 || a > (b + c + d + f) * C.RAIN_DOMINANCE ? lutR[k] : lutG[k]) as number;
    let cr = 0;
    let cg = 0;
    let cb = 0;
    if (a > 0) {
      const q = ((a * 255) | 0) * 3;
      cr += rain[q] as number;
      cg += rain[q + 1] as number;
      cb += rain[q + 2] as number;
    }
    if (f > 0) {
      const q = ((f * 255) | 0) * 3;
      cr += rain[q] as number;
      cg += rain[q + 1] as number;
      cb += rain[q + 2] as number;
    }
    if (b > 0) {
      const q = ((b * 255) | 0) * 3;
      const w = Math.min(255, ((bW[i] as number) * 256) | 0);
      const iw = 256 - w;
      cr += ((scene[q] as number) * iw + (warm[q] as number) * w) >> 8;
      cg += ((scene[q + 1] as number) * iw + (warm[q + 1] as number) * w) >> 8;
      cb += ((scene[q + 2] as number) * iw + (warm[q + 2] as number) * w) >> 8;
    }
    if (c > 0) {
      const q = ((c * 255) | 0) * 3;
      cr += warm[q] as number;
      cg += warm[q + 1] as number;
      cb += warm[q + 2] as number;
    }
    if (d > 0) {
      const q = ((d * 255) | 0) * 3;
      cr += flash[q] as number;
      cg += flash[q + 1] as number;
      cb += flash[q + 2] as number;
    }
    colors[o] = cr > 255 ? 255 : cr;
    colors[o + 1] = cg > 255 ? 255 : cg;
    colors[o + 2] = cb > 255 ? 255 : cb;
  }
}

// --- frame ----------------------------------------------------------------------------------------
export function renderRain(s: RainState, surface: ThemeSurface, fx: MutableEffects): void {
  const { glyphs, colors } = surface;
  const t = ensureTables(s.tables, s.seed, surface, s.lat);
  s.tables = t;
  ensureLut(t, surface);
  t.bA.fill(0);
  t.bB.fill(0);
  t.bC.fill(0);
  t.bD.fill(0);
  t.bF.fill(0);
  t.bW.fill(0);
  const st = strikeLight(s, t);
  const light = 1 + 0.4 * st.flash + 0.2 * st.after;
  drawWet(s, t);
  drawScene(s, t, st);
  drawDrizzle(s, t, light);
  drawStreaks(s, t, light);
  drawRipples(s, t);
  drawSplashes(s, t);
  drawDrips(s, t, light);
  drawUmbrella(s, t, light);
  drawBolt(s, t, st);
  compose(t, s.tanA, glyphs, colors);
  applyGlitch(s, t, st, glyphs, colors, fx);
  gradeCells(glyphs, colors, surface.cols * surface.rows, s.mood.day, s.mood.warm);
}
