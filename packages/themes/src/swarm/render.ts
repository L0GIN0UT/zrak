import type { MutableEffects } from '@asci/engine';
import { clamp01, rand4 } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import { CH, SHOCK_CLICK, SHOCK_NONE, type SwarmState } from './state';
import { gradeCells, nightOf } from '../common/mood';
import { ensureLut, ensureTables, type SwarmTables } from './tables';

const byte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** Band profiles over q = (distance - radius) / width in [-5, 2.5], sampled once (no exp per cell). */
const PROF_N = 512;
const PROF_Q0 = -5;
const PROF_SCALE = PROF_N / 7.5;
const RIPPLE_PROFILE = new Float32Array(PROF_N + 1);
const ICE_PROFILE = new Float32Array(PROF_N + 1);
for (let i = 0; i <= PROF_N; i++) {
  const q = PROF_Q0 + i / PROF_SCALE;
  RIPPLE_PROFILE[i] = Math.exp(-q * q) - 0.45 * Math.exp(-((q + 2.6) * (q + 2.6)) * 0.5);
  ICE_PROFILE[i] = q > 2.5 || q < -2.5 ? 0 : Math.exp(-q * q);
}

function collectShocks(s: SwarmState, t: SwarmTables): number {
  const { liveX, liveY, liveR, liveA, liveW, liveIce } = t;
  let n = 0;
  for (let k = 0; k < C.MAX_SHOCKS; k++) {
    const kind = s.shKind[k] as number;
    if (kind === SHOCK_NONE) continue;
    const age = s.shAge[k] as number;
    const click = kind === SHOCK_CLICK;
    const life = click ? C.SHOCK_LIFE : C.RIPPLE_LIFE;
    const fade = 1 - age / life;
    if (fade <= 0) continue;
    liveX[n] = s.shX[k] as number;
    liveY[n] = s.shY[k] as number;
    liveR[n] = click ? C.SHOCK_SPEED * age : C.RIPPLE_SPEED * age + 2;
    liveA[n] = (s.shAmp[k] as number) * fade * fade;
    liveW[n] = click ? C.SHOCK_WIDTH : C.RIPPLE_WIDTH;
    liveIce[n] = click ? 1 : 0;
    n++;
  }
  return n;
}

/**
 * Writes the shock bands of one row into the table scratch, visiting only the columns of the two
 * arcs where the annulus of each shock crosses the row. Returns whether anything was written.
 */
function shockRow(t: SwarmTables, wy: number, n: number): boolean {
  const { colX, shMul, shAdd, shIce, shBand, liveX, liveY, liveR, liveA, liveW, liveIce } = t;
  const cols = t.cols;
  const x0 = colX[0] as number;
  const cw = cols > 1 ? ((colX[cols - 1] as number) - x0) / (cols - 1) : 1;
  let any = false;
  for (let k = 0; k < n; k++) {
    const dy = wy - (liveY[k] as number);
    const rad = liveR[k] as number;
    const w = liveW[k] as number;
    const hi = rad + 5 * w;
    const hi2 = hi * hi - dy * dy;
    if (hi2 <= 0) continue;
    const ahi = Math.sqrt(hi2);
    const lo = rad - 5 * w;
    const lo2 = lo > 0 ? lo * lo - dy * dy : 0;
    const alo = lo2 > 0 ? Math.sqrt(lo2) : 0;
    const ox = liveX[k] as number;
    const ice = liveIce[k] === 1;
    const amp = liveA[k] as number;
    for (let arc = 0; arc < 2; arc++) {
      const sgn = arc === 0 ? 1 : -1;
      if (arc === 1 && alo === 0) break; // one interval already covers the middle
      // columns whose dx = x - ox lies in [alo, ahi] (right arc) or [-ahi, -alo] (left arc)
      const xa = alo === 0 && arc === 0 ? ox - ahi : sgn > 0 ? ox + alo : ox - ahi;
      const xb = alo === 0 && arc === 0 ? ox + ahi : sgn > 0 ? ox + ahi : ox - alo;
      let c0 = Math.ceil((xa - x0) / cw);
      let c1 = Math.floor((xb - x0) / cw);
      if (c0 < 0) c0 = 0;
      if (c1 >= cols) c1 = cols - 1;
      for (let c = c0; c <= c1; c++) {
        const dx = (colX[c] as number) - ox;
        const q = (Math.sqrt(dx * dx + dy * dy) - rad) / w;
        let m: number;
        let a: number;
        if (ice) {
          if (q > 2.5 || q < -2.5) continue;
          const g = (ICE_PROFILE[((q - PROF_Q0) * PROF_SCALE + 0.5) | 0] as number) * amp;
          m = 1 + 2.4 * g;
          a = 0.5 * g;
          shIce[c] = (shIce[c] as number) + g;
        } else {
          // a bright band with a dark wake behind it, travelling through the body
          if (q > 2.5 || q < -5) continue;
          const mm = (RIPPLE_PROFILE[((q - PROF_Q0) * PROF_SCALE + 0.5) | 0] as number) * amp;
          m = 1 + 4.5 * mm;
          a = mm > 0 ? 0.25 * mm : 0;
          if (mm > 0) shBand[c] = (shBand[c] as number) + mm;
        }
        if (m < 0) m = 0;
        shMul[c] = (shMul[c] as number) * m;
        shAdd[c] = (shAdd[c] as number) * m + a;
        any = true;
      }
    }
  }
  return any;
}

function drawField(s: SwarmState, t: SwarmTables, surface: ThemeSurface): void {
  const { cols, rows, glyphs, colors } = surface;
  const { dens, trail, fvx, fvy, fz } = s;
  const { map, noise, lut, tone, body, trail: trailLut, shMul, shAdd, shIce, shBand } = t;
  const a = s.audio;
  const invRef = 1 / C.DENS_REF;
  const gain = (1 + C.BREATH_GAIN * a.bass + 0.2 * a.loud) * invRef;
  const trailGain = C.TRAIL_GAIN * invRef;
  const toneScale = C.TONE_N / C.TONE_RANGE;
  const toneMax = C.TONE_N - 1;
  const lutMax = C.LUT_N - 1;
  const ditherAmp = C.DITHER_STEPS * t.lutStep;
  const nShocks = collectShocks(s, t);
  // a night glitter on the faint cells joins the sound's sparkle; it starts late (a threshold below
  // one noise level lights nothing), so it never pops in at the first step of a switch
  const night = nightOf(s.mood);
  const sparkleCut =
    (a.high > 0.05 ? a.high * C.SPARKLE_GAIN : 0) * 36 +
    (night > 0 ? Math.max(0, C.NIGHT_GLITTER * night - 1) : 0);
  const frame = Math.floor(s.time / C.FRAME + 1e-6);
  // the sparkle pattern is the static noise table shifted by a hashed offset: it changes per 1/30 s frame
  const sparkleShift = Math.floor(rand4(frame, 0, s.seed, CH.SPARKLE) * noise.length);
  const bassTint = 0.08 * a.bass;
  const speedTint = 1 / C.SPEED_TINT;
  for (let r = 0; r < rows; r++) {
    const wy = t.rowY[r] as number;
    const rowActive = nShocks > 0 && shockRow(t, wy, nShocks);
    for (let c = 0; c < cols; c++) {
      const o = r * cols + c;
      const f = map[o] as number;
      let x = 0;
      let share = 0;
      let dd = 0;
      if (f >= 0) {
        dd = dens[f] as number;
        const d = dd * gain;
        const tr = (trail[f] as number) * trailGain;
        if (tr > d) {
          x = tr;
          share = (tr - d) / tr;
        } else {
          x = d;
        }
      }
      let ice = 0;
      let band = 0;
      if (rowActive) {
        x = x * (shMul[c] as number) + (shAdd[c] as number);
        ice = shIce[c] as number;
        band = shBand[c] as number;
        shMul[c] = 1;
        shAdd[c] = 0;
        shIce[c] = 0;
        shBand[c] = 0;
        if (x < 0) x = 0;
      }
      if (sparkleCut > 0 && x >= C.X_CUT && x < 0.6) {
        let ni = o + sparkleShift;
        if (ni >= noise.length) ni -= noise.length;
        if ((noise[ni] as number) < sparkleCut) x += 0.22;
      }
      // local speed, and the mean depth of the particles in the cell
      let spd = 0;
      let depth = 0.5;
      if (f >= 0 && dd > 0.02 && x > C.X_CUT * 0.5) {
        const vx = fvx[f] as number;
        const vy = fvy[f] as number;
        spd = (Math.sqrt(vx * vx + vy * vy) / dd) * speedTint;
        if (spd > 1) spd = 1;
        depth = (fz[f] as number) / dd;
        x *= 1 + C.SPEED_GLOW * spd * (share > 0 ? 0 : 1);
      }
      if (x < C.X_CUT) {
        glyphs[o] = 0;
        colors[o * 3] = colors[o * 3 + 1] = colors[o * 3 + 2] = 0;
        continue;
      }
      const ti = (x * toneScale) | 0;
      const L = tone[ti > toneMax ? toneMax : ti] as number;
      const w = L + ((noise[o] as number) * (1 / 255) - 0.5) * ditherAmp;
      let g = lut[w >= 1 ? lutMax : w <= 0 ? 1 : Math.round(w * lutMax)] as number;
      if (g === 0) g = lut[1] as number;
      glyphs[o] = g;
      // colour: density sets the tone, the near layer runs hotter and the far one cooler (violet),
      // fast cells and trails turn blue; the densest knots go bone-white
      const u =
        L * 0.82 + 0.3 * (depth - 0.5) + 0.12 * spd + bassTint + 0.25 * (band > 1 ? 1 : band);
      const ui = Math.round(clamp01(u) * 255) * 3;
      const li = Math.round(clamp01(L) * 255) * 3;
      let rr = body[ui] as number;
      let gg = body[ui + 1] as number;
      let bb = body[ui + 2] as number;
      let blue = share;
      const fastBlue = spd * 1.1 - 0.35;
      if (fastBlue > 0) blue += (1 - blue) * Math.min(1, fastBlue) * (1 - 0.7 * L);
      if (blue > 0) {
        rr += ((trailLut[li] as number) - rr) * blue;
        gg += ((trailLut[li + 1] as number) - gg) * blue;
        bb += ((trailLut[li + 2] as number) - bb) * blue;
      }
      if (ice > 0) {
        const k = ice > 1 ? 1 : ice;
        rr += (C.ICE[0] - rr) * k;
        gg += (C.ICE[1] - gg) * k;
        bb += (C.ICE[2] - bb) * k;
      }
      const kb = 0.74 + 0.26 * L;
      colors[o * 3] = byte(rr * kb);
      colors[o * 3 + 1] = byte(gg * kb);
      colors[o * 3 + 2] = byte(bb * kb);
    }
  }
}

function setEffects(s: SwarmState, fx: MutableEffects): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = C.DEFAULT_SPLIT_CELLS;
  if (s.gAge < 0) return;
  const frame = Math.min(C.CLICK_FRAMES - 1, Math.floor(s.gAge / C.FRAME + 1e-6));
  const level = 1 - frame / C.CLICK_FRAMES;
  fx.seed = s.gSerial * 16 + frame;
  fx.tear = C.CLICK_TEAR * level;
  fx.split = C.CLICK_SPLIT * level;
  fx.scan = C.CLICK_SCAN * level;
  fx.splitCells = C.CLICK_CELLS;
}

export function renderSwarm(s: SwarmState, surface: ThemeSurface, fx: MutableEffects): void {
  const t = ensureTables(s.tables, s.seed, surface);
  s.tables = t;
  ensureLut(t, surface);
  drawField(s, t, surface);
  setEffects(s, fx);
  gradeCells(surface.glyphs, surface.colors, surface.cols * surface.rows, s.mood.day, s.mood.warm);
}
