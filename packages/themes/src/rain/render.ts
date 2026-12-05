import type { MutableEffects } from '@asci/engine';
import { DEFAULT_SPLIT_CELLS } from '../eye/constants';
import { clamp01, lerp, rand4, smoothstep } from '../math';
import type { ThemeSurface } from '../types';
import { baseLevel, sampleLayer, sceneAssets, type Layer } from './assets';
import * as C from './constants';
import { lattice } from './noise';
import { CH, wetAt, type RainState } from './state';
import { ensureLut, ensureTables, type RainTables } from './tables';

const REF_ROWS = C.GRID.rows;

/** Light of the current strike: bolt amplitude, sky flash, crimson afterglow. */
interface Strike {
  bolt: number;
  flash: number;
  after: number;
  frame: number;
}
const STRIKE: Strike = { bolt: 0, flash: 0, after: 0, frame: -1 };

function strikeLight(s: RainState): Strike {
  const out = STRIKE;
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

/** Adds `v` at the float cell position (fc, fr) with a horizontally sharpened bilinear weight. */
function splat(
  buf: Float32Array,
  cols: number,
  rows: number,
  fc: number,
  fr: number,
  v: number,
  max: boolean,
): void {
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
  for (let r = r0; r < rows; r++) {
    const y = rowY[r] as number;
    for (let c = c0; c <= c1; c++) wet[r * cols + c] = wetAt(s, colX[c] as number, y);
  }
}

// --- the scene: photograph, reflections, sky flash --------------------------------------------------
/**
 * The lit scene. Above the water it is the photograph (static, precomputed per cell) with slowly
 * twinkling lights; on the water it is the photograph sampled through a travelling displacement
 * (the reflections shimmer more the harder it rains, and stay calm under the umbrella). A flash
 * lights the cloud layer, rims the skyline, flares the lit windows and is mirrored in the water.
 */
function drawScene(s: RainState, t: RainTables, st: Strike): void {
  const { cols, rows, bB, bW, bC, bD, bF, wet, colX, rowY, waterFrom, lit } = t;
  const { sBase, sWarm, sLights, sGlow, skyM, waterM, rim, skyShape, phase, waterRow, sHalo } = t;
  const a = sceneAssets();
  const base = a.base[baseLevel(cols)] as Layer;
  const lat = s.lat;
  const time = s.time;
  const ty = s.typing;
  const kx = cols / C.GRID.cols;
  const ky = rows / C.GRID.rows;
  const ax = lerp(C.WARP_X[0], C.WARP_X[1], ty) * kx;
  const ay = lerp(C.WARP_Y[0], C.WARP_Y[1], ty) * ky;
  const H = C.HORIZON;
  const flash = st.flash;
  const after = st.after;
  const rumble = s.rumble;
  const n = cols * rows;
  // the photograph as it is: lit scene, crimson share, and the halo of the skyline over the sky
  bB.set(sBase);
  bW.set(sWarm);
  const haloK = C.HALO_GAIN * (1 + 0.8 * flash + 0.3 * rumble);
  for (let i = 0; i < n; i++) bF[i] = (sHalo[i] as number) * haloK;

  // water: the photograph sampled through a travelling displacement (noise on a coarse column grid)
  const cxk = 0.22 / kx;
  const cyk = 0.7 / ky;
  const dxk = 0.6 / kx;
  const dyk = 1.3 / ky;
  const n1 = t.nzA;
  const n2 = t.nzB;
  const S1 = 3;
  const S2 = 2;
  const nodes1 = Math.ceil((cols - 1) / S1) + 2;
  const nodes2 = Math.ceil((cols - 1) / S2) + 2;
  for (let r = waterFrom; r < rows; r++) {
    const depth = clamp01(((rowY[r] as number) - H) / (1 - H));
    const rb = r * cols;
    const rp = t.rowHash[r] as number;
    const y1 = r * cyk + 11.3;
    const y2 = r * dyk + time * 0.4 + 31.7;
    for (let k = 0; k < nodes1; k++) n1[k] = lattice(lat, k * S1 * cxk + time * 0.31, y1);
    for (let k = 0; k < nodes2; k++) n2[k] = lattice(lat, k * S2 * dxk - time * 0.5, y2);
    for (let c = 0; c < cols; c++) {
      const i = rb + c;
      const wm = waterM[i] as number;
      if (wm <= 0) continue;
      const k1 = (c / S1) | 0;
      const f1 = c / S1 - k1;
      const v1 = (n1[k1] as number) * (1 - f1) + (n1[k1 + 1] as number) * f1;
      const k2 = c >> 1;
      const f2 = c * 0.5 - k2;
      const v2 = (n2[k2] as number) * (1 - f2) + (n2[k2 + 1] as number) * f2;
      const calm = 0.15 + 0.85 * (wet[i] as number);
      const amp = (0.25 + 0.75 * depth) * calm;
      const m = sampleLayer(
        base,
        (c + 0.5 + (v1 - 0.5) * 2 * ax * amp) / cols,
        (r + 0.5 + (v2 - 0.5) * 2 * ay * amp) / rows,
      );
      // sparkle: the displaced image brightens where the surface tilts toward the viewer
      const sp = 1 + (v2 - 0.5) * 0.7 * amp * (0.4 + ty);
      // broken dashes that drift along the rows
      const du = c * 0.31 + time * (0.25 + 0.5 * rp) + rp * 23;
      const dash = du - Math.floor(du) < 0.6 ? 1 : 0.4;
      const mm = m * sp * (1 - (1 - dash) * (0.35 + 0.4 * depth));
      const b0 = bB[i] as number;
      bB[i] = b0 + (mm - b0) * wm;
    }
  }

  // the shoreline: one continuous dim line
  for (let c = 0; c < cols; c++) {
    const i = t.shore[c] as number;
    if ((bB[i] as number) < 0.3) bB[i] = 0.3;
  }

  // lights: a few twinkle slowly, all pulse with the lows
  for (let k = 0; k < t.litCount; k++) {
    const i = lit[k] as number;
    const ph = phase[i] as number;
    let g = 0;
    if (ph < C.TWINKLE_SHARE) g += C.TWINKLE_DEPTH * Math.sin(time * (0.5 + ph * 5) + ph * 40);
    if (rumble > 0.01) g += 0.4 * rumble * Math.sin(time * (7 + ph * 9) + ph * 31);
    if (g !== 0) bB[i] = (bB[i] as number) * (1 + (sLights[i] as number) * g);
  }

  if (flash <= 0.005 && after <= 0.005) return;
  // a flash lifts the lit scene slightly, lights the cloud layer, rims the skyline and is mirrored
  // in the water; the afterglow is crimson
  const lightK = 1 + C.FLASH_LIFT * flash + 0.45 * after;
  const sx = s.lX;
  const skyRows = t.skyRows;
  for (let i = 0; i < n; i++) {
    if ((skyM[i] as number) < 1) bB[i] = (bB[i] as number) * lightK;
  }
  for (let r = 0; r < rows; r++) {
    const depth = clamp01(((rowY[r] as number) - H) / (1 - H));
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const sm = skyM[i] as number;
      const wm = waterM[i] as number;
      const x = colX[c] as number;
      if (sm > 0 && r < skyRows) {
        const d = (x - sx) / 0.5;
        const env = 0.35 + 0.65 * Math.exp(-d * d);
        const top = 1 - 0.4 * (r / Math.max(1, t.skyRow[c] as number));
        bD[i] =
          (bD[i] as number) +
          flash * sm * (0.02 + 0.36 * (skyShape[i] as number) * env * top + 0.04 * env);
        bC[i] = (bC[i] as number) + after * sm * (0.1 + 0.55 * (sGlow[i] as number));
      }
      const rm = rim[i] as number;
      if (rm > 0) bD[i] = (bD[i] as number) + flash * C.FLASH_RIM * rm;
      if (wm > 0) {
        // the sky mirrored in the water: the cloud layer, with the buildings as dark gaps
        const mr = Math.floor(2 * (waterRow[c] as number) - r - 1);
        if (mr >= 0 && mr < skyRows) {
          const j = mr * cols + c;
          const d = (x - sx) / 0.5;
          const env = 0.35 + 0.65 * Math.exp(-d * d);
          const refl = (skyM[j] as number) * (skyShape[j] as number) * env;
          bD[i] = (bD[i] as number) + flash * C.FLASH_WATER * refl * (1 - 0.5 * depth) * wm;
        }
        bC[i] = (bC[i] as number) + after * 0.4 * (sGlow[i] as number) * wm;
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
  const gain = lerp(C.DRIZZLE_GAIN[0], C.DRIZZLE_GAIN[1], s.typing) * light;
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
        bA[i] = (bA[i] as number) + d * gain * (C.DRIZZLE_LIT + 0.9 * gl) * (wet[i] as number);
      }
    }
  }
}

// --- mist -------------------------------------------------------------------------------------------
function drawMist(s: RainState, t: RainTables): void {
  if (s.storm < 0.02) return;
  const { cols, rows, bF, colX, rowY, wet, sGlow } = t;
  const H = C.HORIZON;
  const r0 = Math.max(0, Math.floor((H - 0.06) * rows));
  const r1 = Math.min(rows - 1, Math.ceil((H + 0.3) * rows));
  for (let r = r0; r <= r1; r++) {
    const y = rowY[r] as number;
    const wy = smoothstep(H - 0.06, H + 0.01, y) * (1 - smoothstep(H + 0.08, H + 0.3, y));
    if (wy <= 0) continue;
    for (let c = 0; c < cols; c++) {
      const x = colX[c] as number;
      const mn = lattice(s.lat, x * 4 + s.mistT * 0.2, y * 16 + s.mistT * 0.4 + 60);
      const m = smoothstep(0.42, 0.85, mn);
      const i = r * cols + c;
      bF[i] =
        (bF[i] as number) +
        m * wy * s.storm * (0.1 + 0.3 * (sGlow[i] as number)) * (wet[i] as number);
    }
  }
}

// --- streaks, ripples, splashes ---------------------------------------------------------------------
function drawStreaks(s: RainState, t: RainTables, light: number): void {
  const { cols, rows, bA, bF, wet, sGlow } = t;
  const ty = s.typing;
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
    const n = Math.max(2, Math.ceil(len * rows));
    const step = len / n;
    for (let k = 0; k <= n; k++) {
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
      const lit = near ? 0.9 + 0.7 * gl : 0.72 + 0.9 * gl;
      const v = peak * 0.6 * u ** 1.1 * (wet[ri * cols + ci] as number) * lit;
      if (v > 0.002) {
        splat(bA, cols, rows, fc, fr, v, false);
        if (near) {
          splat(bF, cols, rows, fc - 1.2, fr, v * 0.22, false);
          splat(bF, cols, rows, fc + 1.2, fr, v * 0.22, false);
        }
      }
    }
  }
}

/** Rings on the water: bright where the surface reflects a light, a hint elsewhere. */
function drawRipples(s: RainState, t: RainTables): void {
  const { cols, rows, bF, colX, rowY, wet, sBase, waterM } = t;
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
        const catchLight = 0.5 + 1.4 * (sBase[i] as number);
        bF[i] =
          (bF[i] as number) + v * 0.8 * catchLight * (wet[i] as number) * (waterM[i] as number);
      }
    }
  }
}

function drawSplashes(s: RainState, t: RainTables): void {
  const { cols, rows, bA } = t;
  for (let k = 0; k < C.MAX_SPLASH; k++) {
    const age = s.sage[k] as number;
    if (age < 0) continue;
    const v = 0.95 * (1 - age / C.SPLASH_LIFE);
    const x = s.sx[k] as number;
    const y = s.sy[k] as number;
    splat(bA, cols, rows, (x / C.WORLD_W) * cols - 0.5, y * rows - 0.5, v, false);
    splat(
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

// --- umbrella ---------------------------------------------------------------------------------------
function drawUmbrella(s: RainState, t: RainTables, light: number): void {
  const g = s.uGain;
  if (g < 0.02) return;
  const { cols, rows, bA, colX, rowY } = t;
  const dens = lerp(0.35, 1, s.typing);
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
      const spark = smoothstep(0.5, 0.9, lattice(s.lat, ex * 6 + 3, s.time * 5 + 70));
      bA[r * cols + c] =
        (bA[r * cols + c] as number) + ring * (0.3 + 0.7 * spark) * g * dens * light * 0.9;
    }
  }
  // the edge of the dry cone: a bright run of streaks along both sides
  const wetA = t.wet;
  const rr0 = Math.max(0, Math.floor(cy * rows));
  for (let r = rr0; r < rows; r++) {
    for (let c = c0; c <= c1; c++) {
      const w = wetA[r * cols + c] as number;
      if (w > 0.04 && w < 0.96) {
        const e = 1 - Math.abs(2 * w - 1);
        const spark = smoothstep(0.35, 0.8, lattice(s.lat, c * 0.9, r * 0.35 + s.time * 6 + 90));
        bA[r * cols + c] = (bA[r * cols + c] as number) + e * g * light * (0.25 + 0.6 * spark);
      }
    }
  }
  // runoff: drops slide down the dome and leave its rim as brighter streams
  for (let side = 0; side < 2; side++) {
    const sgn = side === 0 ? -1 : 1;
    for (let k = 0; k < C.DRIPS; k++) {
      const key = side * 16 + k;
      const rate = (0.6 + 0.8 * rand4(key, 0, s.seed, CH.SPLASH)) * (0.6 + 0.9 * s.typing);
      const off = rand4(key, 1, s.seed, CH.SPLASH);
      const p = (s.time * rate * 0.7 + off) % 1;
      let x: number;
      let y: number;
      let len = 1;
      if (p < 0.4) {
        const th = (1 - p / 0.4) * 1.2;
        x = s.ux + sgn * R * Math.cos(th);
        y = cy - H * Math.sin(th);
      } else {
        const f = (p - 0.4) / 0.6;
        x = s.ux + sgn * R + s.sinA * f * 0.2;
        y = cy + f * f * 0.22 + f * 0.04;
        len = 1 + 5 * f;
      }
      const v = (0.4 + 0.6 * dens) * g * light;
      const steps = Math.ceil(len * 2);
      for (let j = 0; j < steps; j++) {
        const yy = y - ((j * 0.5 * len) / steps / REF_ROWS) * 2;
        splat(
          bA,
          cols,
          rows,
          (x / C.WORLD_W) * cols - 0.5,
          yy * rows - 0.5,
          v * 0.55 * (1 - j / (steps + 1)),
          false,
        );
      }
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

/** The bolt: a thin clean path drawn into the sky only (its glow stops at the skyline). */
function drawBolt(s: RainState, t: RainTables, st: Strike): void {
  if (st.bolt <= 0) return;
  const { cols, rows, bolt, blur, glow, bD, skyM, rim } = t;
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
  const r1 = Math.min(rows - 1, t.skyRows + 2);
  for (let r = r0; r <= r1; r++) bolt.fill(0, r * cols + c0, r * cols + c1 + 1);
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
      splat(bolt, cols, rows, lerp(x0, x1, u), lerp(y0, y1, u), st.bolt * w * 1.4, true);
    }
  }
  boxH(bolt, blur, cols, 1, c0, c1, r0, r1);
  boxV(blur, glow, cols, rows, 1, c0, c1, r0, r1);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const i = r * cols + c;
      const sky = Math.max(skyM[i] as number, rim[i] as number);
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
  st: Strike,
  glyphs: Uint16Array,
  colors: Uint8Array,
  fx: MutableEffects,
): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = DEFAULT_SPLIT_CELLS;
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
    const L = 1 - (1 - a) * (1 - b * 0.92) * (1 - c * 0.9) * (1 - d) * (1 - f);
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
  const st = strikeLight(s);
  const light = 1 + 0.4 * st.flash + 0.2 * st.after;
  drawWet(s, t);
  drawScene(s, t, st);
  drawDrizzle(s, t, light);
  drawMist(s, t);
  drawStreaks(s, t, light);
  drawRipples(s, t);
  drawSplashes(s, t);
  drawUmbrella(s, t, light);
  drawBolt(s, t, st);
  compose(t, s.tanA, glyphs, colors);
  applyGlitch(s, t, st, glyphs, colors, fx);
}
