import type { MutableEffects } from '@asci/engine';
import { TAU, rand4, smoothstep } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import { CH, G_CHROMA, G_CLICK, G_NONE, type SignalState } from './state';
import { gradeCells, nightOf } from '../common/mood';
import { ensureLut, ensureTables, type Layout, type SignalTables } from './tables';

const byte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** A crisp HUD glyph in bone ink scaled by `k`. */
function ink(
  t: SignalTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
  r: number,
  c: number,
  ch: string,
  k: number,
): void {
  if (r < 0 || r >= rows || c < 0 || c >= cols) return;
  const o = r * cols + c;
  if (ch === ' ') {
    glyphs[o] = 0;
    return;
  }
  const g = t.ascii[ch.charCodeAt(0)] as number;
  if (g === 0) return;
  glyphs[o] = g;
  colors[o * 3] = byte(C.BONE[0] * k);
  colors[o * 3 + 1] = byte(C.BONE[1] * k);
  colors[o * 3 + 2] = byte(C.BONE[2] * k);
}

function text(
  t: SignalTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
  r: number,
  c: number,
  s: string,
  k: number,
): void {
  for (let i = 0; i < s.length; i++)
    ink(t, glyphs, colors, cols, rows, r, c + i, s[i] as string, k);
}

// --- layout ---------------------------------------------------------------------------------------
/** Fills (and returns) the panel layout kept in the tables of this surface. */
function layoutFor(t: SignalTables, cols: number, rows: number): Layout {
  const L = t.layout;
  L.on = rows >= 24 && cols >= 48;
  if (!L.on) return L;
  const sy = rows / C.GRID.rows;
  L.heatTop = Math.max(1, Math.round(rows * C.HEAT_TOP));
  L.eqTop = Math.max(L.heatTop + 4, Math.round(rows * C.EQ_TOP));
  L.refl = Math.max(2, Math.round(C.REFL_ROWS * sy));
  L.base = Math.min(Math.round(rows * C.EQ_BASE), rows - L.refl - 4);
  L.eqH = L.base - L.eqTop + 1;
  L.scale = L.base + L.refl + 1;
  if (L.eqH < 6) L.on = false;
  return L;
}

/** Per row above a bar tip: the age of the heat there and its cooling; per panel row: the fade near the top and the height share. */
function fillHeatTables(t: SignalTables, L: Layout): void {
  const hRef = Math.max(1, L.base - L.heatTop);
  for (let k = 0; k <= hRef + 1; k++) {
    const age = C.HEAT_SPAN * Math.pow(k / hRef, C.HEAT_RISE);
    t.ageT[k] = age;
    t.coolT[k] = Math.exp(-age / C.HEAT_COOL);
  }
  for (let r = L.heatTop; r <= L.base; r++) {
    const up = Math.min(1, (L.base - r + 0.5) / hRef);
    t.rowUp[r] = up;
    t.rowFade[r] = 1 - smoothstep(1 - C.HEAT_TOP_FADE, 1, up);
  }
}

// --- the field ------------------------------------------------------------------------------------
const SQ = (f: number): number => {
  const x = f < 0.25 ? 0 : f > 0.75 ? 1 : (f - 0.25) * 2;
  return x * x * (3 - 2 * x);
};

/**
 * Heat of one band at `d` rows above its tip: the band energy that many seconds ago (the age grows
 * with the distance) times the cooling. Neighbouring columns of a bar ask for the same value.
 * The distance goes in through `t.heat.f[HEAT_D]` and the value comes out in `f[HEAT_OUT]`: doubles
 * passed or returned by a call that is not inlined are boxed on the heap, once per cell.
 */
const HEAT_D = 0;
const HEAT_OUT = 1;
function heatE(t: SignalTables, s: SignalState, band: number): void {
  const HC = t.heat;
  const hf = HC.f;
  const d = hf[HEAT_D] as number;
  if (HC.b0 === band && hf[2] === d) {
    hf[HEAT_OUT] = hf[3] as number;
    return;
  }
  if (HC.b1 === band && hf[4] === d) {
    hf[HEAT_OUT] = hf[5] as number;
    return;
  }
  const k0 = d | 0;
  const fk = d - k0;
  const a0 = t.ageT[k0] as number;
  const age = a0 + ((t.ageT[k0 + 1] as number) - a0) * fk;
  const c0 = t.coolT[k0] as number;
  const cool = c0 + ((t.coolT[k0 + 1] as number) - c0) * fk;
  const p = age * C.HIST_RATE;
  const frac = s.histFrac;
  const hist = s.hist;
  let e: number;
  if (p < frac) {
    const rt = frac > 1e-6 ? p / frac : 1;
    e = (s.bar[band] as number) * (1 - rt) + (hist[s.head * C.BANDS + band] as number) * rt;
  } else {
    const y = p - frac;
    const j = y | 0;
    const rt = y - j;
    let ia = s.head + j;
    if (ia >= C.HIST) ia -= C.HIST;
    let ib = ia + 1;
    if (ib >= C.HIST) ib -= C.HIST;
    e =
      (hist[ia * C.BANDS + band] as number) * (1 - rt) + (hist[ib * C.BANDS + band] as number) * rt;
  }
  const v = e * cool;
  if (HC.flip === 0) {
    HC.b0 = band;
    hf[2] = d;
    hf[3] = v;
  } else {
    HC.b1 = band;
    hf[4] = d;
    hf[5] = v;
  }
  HC.flip ^= 1;
  hf[HEAT_OUT] = v;
}

/** Idle embers: a seeded spark leaves a bar tip, rises a few cells and fades (a pure function of the flow clock). */
function drawEmbers(
  s: SignalState,
  t: SignalTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  L: Layout,
  sy: number,
): void {
  const flow = s.flow;
  const chance =
    C.EMBER_CHANCE + C.LOAD_EMBER_CHANCE * s.mood.load + C.NIGHT_EMBER_CHANCE * nightOf(s.mood);
  for (let b = 0; b < C.BANDS; b++) {
    const c0 = t.bandC0[b] as number;
    if (c0 < 0) continue;
    const period = C.EMBER_PERIOD * (0.8 + 0.8 * rand4(b, 0, s.seed, CH.EMBER_SLOT));
    const x = flow / period + rand4(b, 1, s.seed, CH.EMBER_SLOT);
    const slot = Math.floor(x);
    const local = (x - slot) * period;
    if (local >= C.EMBER_LIFE) continue;
    if (rand4(slot, b, s.seed, CH.EMBER_HIT) >= chance) continue;
    const u = local / C.EMBER_LIFE;
    const rise = (2 + (C.EMBER_RISE - 2) * rand4(slot, b, s.seed, CH.EMBER_POS)) * sy;
    const steps = Math.floor(rise * (1 - (1 - u) * (1 - u)));
    const c1 = t.bandC1[b] as number;
    const col = c0 + Math.floor(rand4(slot, b, s.seed, CH.EMBER_COL) * (c1 - c0 + 1));
    const row = L.base - Math.round(t.bandH[b] as number) - 1 - steps;
    if (row < L.heatTop || row > L.base) continue;
    const o = row * cols + col;
    const ch = u < 0.3 ? 43 : u < 0.6 ? 58 : 46;
    glyphs[o] = t.ascii[ch] as number;
    const i = Math.round((0.15 + 0.7 * (1 - u)) * 255) * 3;
    const k = 1 - C.SCAN_DEPTH * (row & 1);
    const o3 = o * 3;
    colors[o3] = Math.round((t.hot[i] as number) * k);
    colors[o3 + 1] = Math.round((t.hot[i + 1] as number) * k);
    colors[o3 + 2] = Math.round((t.hot[i + 2] as number) * k);
  }
}

function drawField(
  s: SignalState,
  t: SignalTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
  asp: number,
  sy: number,
): void {
  const B = C.BANDS;
  const L = layoutFor(t, cols, rows);
  const { base, eqH, refl, heatTop } = L;
  const eqSpan = Math.max(1, eqH - 1);
  let liveTop = heatTop;
  let trailK = 0;

  // Columns of the bars: B slots across the width, each a bar with a one cell gap.
  const left = C.EQ_MARGIN;
  const width = cols - 2 * C.EQ_MARGIN;
  const slotW = width / B;
  const barW = slotW >= 2.5 ? slotW - 1 : slotW;
  t.bandC0.fill(-1);
  t.bandC1.fill(-1);
  let anyShock = false;
  for (let c = 0; c < cols; c++) {
    const x = (c + 0.5 - left) / slotW;
    let slot = -1;
    let gap = 0;
    if (L.on && x >= 0 && x < B) {
      slot = Math.floor(x);
      if ((x - slot) * slotW >= barW) gap = 1;
      else {
        if ((t.bandC0[slot] as number) < 0) t.bandC0[slot] = c;
        t.bandC1[slot] = c;
      }
    }
    t.colBand[c] = slot;
    t.colAlign[c] = 0.5 + 0.5 * Math.cos(TAU * (x - Math.floor(x)));
    t.colGap[c] = gap;
    t.colEdge[c] = 0;
    // Click shocks: a thin bright vertical line racing outward from the click column.
    let sh = 0;
    for (let i = 0; i < C.MAX_SHOCKS; i++) {
      const age = s.shAge[i] as number;
      if (age < 0) continue;
      const cx = ((s.shX[i] as number) + 1) * 0.5 * cols;
      const dx = Math.abs(c + 0.5 - cx) * asp;
      const u = (dx - C.SHOCK_SPEED * sy * age) / (C.SHOCK_WIDTH * sy);
      const life = 1 - age / C.SHOCK_LIFE;
      let g = u > -3 && u < 3 ? Math.exp(-u * u) * life * life : 0;
      const flash = 1 - age / 0.2;
      if (flash > 0) g = Math.max(g, Math.exp(-(dx * dx) / 1.5) * flash);
      if (g > sh) sh = g;
    }
    t.colShock[c] = sh;
    if (sh > 0) anyShock = true;
  }
  if (L.on) {
    for (let b = 0; b < B; b++) {
      const lvl = s.bar[b] as number;
      const hb = Math.pow(lvl, 0.92) * (eqSpan - 0.5);
      const pk = Math.pow(s.peak[b] as number, 0.92) * (eqSpan - 0.5);
      t.bandH[b] = hb;
      t.bandCapR[b] = pk > hb + 0.9 ? base - Math.round(pk) : -1;
      t.bandCore0[b] = Math.min(C.CORE_MAX, C.CORE_GAIN * Math.pow(lvl, C.CORE_POW));
      t.bandCoreLen[b] = (C.CORE_LEN0 + C.CORE_LEN1 * lvl) * sy;
      const c0 = t.bandC0[b] as number;
      const c1 = t.bandC1[b] as number;
      if (c0 >= 0 && c1 - c0 >= 2) {
        t.colEdge[c0] = 1;
        t.colEdge[c1] = 2;
      }
    }
    // Where the heat of a column starts: the tip of its bar; a gap takes the taller neighbour so the
    // sides of a bar stay clean, and a share of that neighbour's hot core.
    for (let c = 0; c < cols; c++) {
      const b = t.colBand[c] as number;
      let tip = 0;
      let core0 = 0;
      let coreLen = 1;
      if (b >= 0) {
        let bm = b;
        tip = t.bandH[b] as number;
        if (t.colGap[c]) {
          const nb = b + 1 < B ? b + 1 : b;
          if ((t.bandH[nb] as number) > tip) {
            bm = nb;
            tip = t.bandH[nb] as number;
          }
        }
        core0 = (t.bandCore0[bm] as number) * (t.colGap[c] ? C.CORE_GAP : 1);
        coreLen = t.bandCoreLen[bm] as number;
      }
      t.colTip[c] = tip;
      t.colCore0[c] = core0;
      t.colCoreLen[c] = coreLen;
    }
    fillHeatTables(t, L);
    t.heat.b0 = t.heat.b1 = -1;
    // How far above a tip anything can still be lit: the trail has cooled below the cut, the core is over.
    let k = 0;
    const kMax = Math.max(1, base - heatTop);
    while (k < kMax && (t.coolT[k] as number) * C.CORE_MAX > C.HEAT_CUT + C.HEAT_SHOW / C.HEAT_GAIN)
      k++;
    let reach = 0;
    for (let c = 0; c < cols; c++) {
      if ((t.colBand[c] as number) < 0) continue;
      const r1 = (t.colTip[c] as number) + Math.max(k, 1.5 * (t.colCoreLen[c] as number)) + 2;
      if (r1 > reach) reach = r1;
    }
    liveTop = Math.max(heatTop, base - Math.ceil(reach));
    trailK = k + 1;
  }

  // Lens set-up.
  const lensC = (0.5 + 0.5 * s.px * C.PAR_LENS) * cols;
  const lensRw = (0.5 + 0.5 * s.py * C.PAR_LENS) * rows;
  const lensR = C.LENS_R * sy;
  const lensHalf = lensR / asp + 1;
  const lc0 = Math.max(0, Math.floor(lensC - lensHalf));
  const lc1 = Math.min(cols - 1, Math.ceil(lensC + lensHalf));
  const lr0 = Math.max(0, Math.floor(lensRw - lensR));
  const lr1 = Math.min(rows - 1, Math.ceil(lensRw + lensR));
  const eq = t.eq;
  const hot = t.hot;
  const hf = t.heat.f;
  const GL_BODY = t.ascii[35] as number;
  const GL_TIP = t.ascii[64] as number;
  const GL_CAP = t.ascii[61] as number;
  const lut = t.lut;
  const lutTop = C.LUT_N - 1;
  const lut1 = lut[1] as number;
  const ditherAmp = C.DITHER_STEPS * t.lutStep;

  for (let r = 0; r < rows; r++) {
    const panel = L.on && r >= heatTop && r <= base;
    if (panel && r < liveTop && !anyShock) continue;
    const inRefl = L.on && r > base && r <= base + refl;
    const scan = 1 - C.SCAN_DEPTH * (r & 1);
    const lensRowOn = r >= lr0 && r <= lr1;
    const up = panel ? (t.rowUp[r] as number) : 0;
    const fade = panel ? (t.rowFade[r] as number) : 0;
    const aliK = C.HEAT_ALIGN * (1 - up);
    const yq = (base - r + 0.5) / eqSpan;
    const yI = Math.min(255, Math.round(yq * 255)) * 3;
    for (let c = 0; c < cols; c++) {
      const o = r * cols + c;
      let v = 0;
      let cr = 0;
      let cg = 0;
      let cb = 0;
      let gl = 0;

      if (panel) {
        const b = t.colBand[c] as number;
        const isGap = b >= 0 && t.colGap[c] === 1;
        const d = b >= 0 ? base - r - (t.colTip[c] as number) : 99;
        if (b >= 0 && !isGap && r === t.bandCapR[b]) {
          // The cap: a bright one-row line.
          gl = GL_CAP;
          cr = 255;
          cg = 238;
          cb = 232;
          v = 1;
        } else if (b >= 0 && !isGap && d < -0.5) {
          // A solid bar: one dense glyph, colour by height, a bright crimson-white top row.
          const edge = t.colEdge[c] as number;
          v = 1;
          if (d < -1.5) {
            const k = C.BODY_DIM * (edge === 1 ? C.EDGE_LIT : edge === 2 ? C.EDGE_SHADE : 1);
            gl = GL_BODY;
            cr = (eq[yI] as number) * k;
            cg = (eq[yI + 1] as number) * k;
            cb = (eq[yI + 2] as number) * k;
          } else {
            gl = GL_TIP;
            cr = 255;
            cg = 150 + 70 * yq;
            cb = 165 + 60 * yq;
          }
        } else if (
          b >= 0 &&
          d > -1 &&
          !(isGap && d < -0.5) &&
          (d < trailK || d < (t.colCoreLen[c] as number) * 1.5)
        ) {
          // Above the tip: the hot core of the bar, then the trail of its past energy.
          const dp = d > 0 ? d : 0;
          const wh = d >= 0 ? 1 : 1 + d;
          let lum = 0;
          const k0 = t.colCore0[c] as number;
          const len = t.colCoreLen[c] as number;
          if (k0 > 0 && dp < len * 1.5) {
            const u = dp / len;
            const f = u < 0.25 ? 0 : (u - 0.25) * 0.8;
            lum = k0 * (1 - f * f * (3 - 2 * f)) * wh;
          }
          let pb = (c + 0.5 - left) / slotW - 0.5;
          pb = pb < 0 ? 0 : pb > B - 1.0001 ? B - 1.0001 : pb;
          const b0 = pb | 0;
          const ft = SQ(pb - b0);
          hf[HEAT_D] = dp;
          let e: number;
          if (ft <= 0) {
            heatE(t, s, b0);
            e = hf[HEAT_OUT] as number;
          } else if (ft >= 1) {
            heatE(t, s, b0 + 1);
            e = hf[HEAT_OUT] as number;
          } else {
            heatE(t, s, b0);
            const e0 = hf[HEAT_OUT] as number;
            heatE(t, s, b0 + 1);
            e = e0 * (1 - ft) + (hf[HEAT_OUT] as number) * ft;
          }
          const x = e * (1 - aliK * (t.colAlign[c] as number)) * fade * wh - C.HEAT_CUT;
          if (x > 0 && x * C.HEAT_GAIN > lum) lum = x * C.HEAT_GAIN;
          if (lum >= C.HEAT_SHOW) {
            if (lum > 1) lum = 1;
            const i = Math.round(lum * 255) * 3;
            cr = hot[i] as number;
            cg = hot[i + 1] as number;
            cb = hot[i + 2] as number;
            v = lum;
          }
        }
      } else if (inRefl) {
        const b = t.colBand[c] as number;
        if (b >= 0 && !t.colGap[c]) {
          const hb = t.bandH[b] as number;
          const yy = r - base - 0.5;
          const rh = Math.min(refl, hb * C.REFL_SHARE + 0.3);
          if (hb > 0.6 && yy < rh) {
            const f = 1 - yy / (refl + 0.6);
            const vr = C.REFL_V * f * f * (0.5 + 0.5 * (s.bar[b] as number));
            const q = 0.05 + 0.3 * f * Math.min(1, (hb / eqSpan) * 2.5);
            const i = Math.round(q * 255) * 3;
            cr = (eq[i] as number) * 0.8;
            cg = (eq[i + 1] as number) * 0.8;
            cb = (eq[i + 2] as number) * 0.8;
            v = vr;
          }
        }
      }

      // The pointer lens: ink under it glows brighter and denser; empty cells stay empty.
      if (lensRowOn && c >= lc0 && c <= lc1 && v > 0) {
        const ex = (c + 0.5 - lensC) * asp;
        const ey = r + 0.5 - lensRw;
        const q = (ex * ex + ey * ey) / (lensR * lensR);
        if (q < 1) {
          const g = (1 - q) * (1 - q);
          const n8 = (t.noise[o] as number) * (1 / 255) - 0.5;
          v += g * (C.LENS_ADD * v + C.LENS_DETAIL * n8 * v);
          const w = g * C.LENS_TINT;
          cr += (255 - cr) * w;
          cg += (240 - cg) * w;
          cb += (232 - cb) * w;
        }
      }
      const sh = t.colShock[c] as number;
      if (sh > 0) {
        v = 1 - (1 - v) * (1 - 0.9 * sh);
        // The line is bright ice-white whatever it crosses.
        const w = sh > 0.7 ? 1 : sh * 1.4;
        cr += (205 - cr) * w;
        cg += (236 - cg) * w;
        cb += (248 - cb) * w;
      }

      if (gl === 0 && v > 0) {
        // glyph for brightness v (static dither); the cell stays empty below EMPTY_L
        const w = v + ((t.noise[o] as number) * (1 / 255) - 0.5) * ditherAmp;
        if (w >= C.EMPTY_L) {
          const g = lut[w >= 1 ? lutTop : Math.round(w * lutTop)] as number;
          gl = g === 0 ? lut1 : g;
        }
      }
      if (gl === 0) continue;
      glyphs[o] = gl;
      // colour bytes, written inline: a call with double arguments would box them on the heap
      const o3 = o * 3;
      const xr = cr * scan;
      const xg = cg * scan;
      const xb = cb * scan;
      colors[o3] = xr <= 0 ? 0 : xr >= 255 ? 255 : Math.round(xr);
      colors[o3 + 1] = xg <= 0 ? 0 : xg >= 255 ? 255 : Math.round(xg);
      colors[o3 + 2] = xb <= 0 ? 0 : xb >= 255 ? 255 : Math.round(xb);
    }
  }
  if (L.on) drawEmbers(s, t, glyphs, colors, cols, L, sy);
}

/** Frequency labels of the scale: band index and text. */
const SCALE_LABELS: readonly (readonly [number, string])[] = [
  [2, '60'],
  [9, '250'],
  [17, '1k'],
  [24, '4k'],
  [31, '16k'],
];
const MAJOR_BANDS: readonly number[] = SCALE_LABELS.map((l) => l[0]);

/** The analyser's frequency scale: a rule with ticks at every band and labels at a few decades. */
function drawScale(
  t: SignalTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
  L: Layout,
): void {
  const B = C.BANDS;
  for (let c = C.EQ_MARGIN; c < cols - C.EQ_MARGIN; c++) {
    ink(t, glyphs, colors, cols, rows, L.scale, c, '-', 0.2);
  }
  for (let b = 0; b < B; b++) {
    const c0 = t.bandC0[b] as number;
    const c1 = t.bandC1[b] as number;
    if (c0 < 0) continue;
    const mid = (c0 + c1) >> 1;
    const major = MAJOR_BANDS.includes(b);
    ink(t, glyphs, colors, cols, rows, L.scale, mid, '+', major ? 0.95 : 0.5);
  }
  if (cols < 90) return;
  for (let li = 0; li < SCALE_LABELS.length; li++) {
    const [b, label] = SCALE_LABELS[li] as readonly [number, string];
    const c0 = t.bandC0[b] as number;
    const c1 = t.bandC1[b] as number;
    if (c0 < 0) continue;
    let start = ((c0 + c1) >> 1) - ((label.length - 1) >> 1);
    start = Math.min(start, cols - C.EQ_MARGIN - label.length);
    text(t, glyphs, colors, cols, rows, L.scale + 1, start, label, 0.75);
  }
}

/** Top-left tag and the level meter strings `[|||...]` for 0..METER_N lit cells (built once). */
const TAG = '+- SIGNAL -+';
const METER_N = 12;
const METERS: readonly string[] = Array.from(
  { length: METER_N + 1 },
  (_, lit) => `[${'|'.repeat(lit)}${'.'.repeat(METER_N - lit)}]`,
);

// --- HUD ------------------------------------------------------------------------------------------
function drawHud(
  s: SignalState,
  t: SignalTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
): void {
  const a = s.audio;
  const L = layoutFor(t, cols, rows);
  if (L.on) drawScale(t, glyphs, colors, cols, rows, L);
  if (cols < 40) return;

  // Corner brackets of the analyser: in the side margins, so they never cut the heat above the bars.
  if (L.on) {
    for (let i = 0; i < 2; i++) {
      const r = i === 0 ? L.eqTop : L.base;
      ink(t, glyphs, colors, cols, rows, r, 0, '+', 0.9);
      ink(t, glyphs, colors, cols, rows, r, 1, '-', 0.9);
      ink(t, glyphs, colors, cols, rows, r, cols - 1, '+', 0.9);
      ink(t, glyphs, colors, cols, rows, r, cols - 2, '-', 0.9);
    }
    for (let i = 1; i <= 2; i++) {
      ink(t, glyphs, colors, cols, rows, L.eqTop + i, 0, '|', 0.9);
      ink(t, glyphs, colors, cols, rows, L.eqTop + i, cols - 1, '|', 0.9);
      ink(t, glyphs, colors, cols, rows, L.base - i, 0, '|', 0.9);
      ink(t, glyphs, colors, cols, rows, L.base - i, cols - 1, '|', 0.9);
    }
  }

  // Tag, top left, and a level meter, top right (derived level only).
  text(t, glyphs, colors, cols, rows, 0, 1, TAG, 0.95);
  const lit = Math.round(Math.min(1, a.fast * 1.15) * METER_N);
  const meter = METERS[lit > 0 ? (lit < METER_N ? lit : METER_N) : 0] as string;
  text(t, glyphs, colors, cols, rows, 0, cols - 2 - meter.length, meter, 0.9);
}

// --- glitch ---------------------------------------------------------------------------------------
/** Shifts cells [c0, c1) of row `r` sideways by `k` cells (vacated cells go empty). */
function slipRow(
  t: SignalTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  r: number,
  c0: number,
  c1: number,
  k: number,
): void {
  const { cols, rowGlyphs, rowColors } = t;
  const base = r * cols;
  const lo = Math.max(0, c0);
  const hi = Math.min(cols, c1);
  for (let c = lo; c < hi; c++) {
    rowGlyphs[c] = glyphs[base + c] as number;
    rowColors[c * 3] = colors[(base + c) * 3] as number;
    rowColors[c * 3 + 1] = colors[(base + c) * 3 + 1] as number;
    rowColors[c * 3 + 2] = colors[(base + c) * 3 + 2] as number;
  }
  for (let c = lo; c < hi; c++) {
    const src = c - k;
    const o = (base + c) * 3;
    if (src < lo || src >= hi) {
      glyphs[base + c] = 0;
      colors[o] = colors[o + 1] = colors[o + 2] = 0;
    } else {
      glyphs[base + c] = rowGlyphs[src] as number;
      colors[o] = rowColors[src * 3] as number;
      colors[o + 1] = rowColors[src * 3 + 1] as number;
      colors[o + 2] = rowColors[src * 3 + 2] as number;
    }
  }
}

const between = (r: number, range: readonly [number, number]): number =>
  range[0] + (range[1] - range[0]) * r;

function applyGlitch(
  s: SignalState,
  t: SignalTables,
  glyphs: Uint16Array,
  colors: Uint8Array,
  cols: number,
  rows: number,
  sx: number,
  sy: number,
  fx: MutableEffects,
): void {
  fx.tear = 0;
  fx.split = 0;
  fx.scan = 0;
  fx.seed = 0;
  fx.splitCells = C.DEFAULT_SPLIT_CELLS;
  if (s.gKind === G_NONE) return;
  const frame = Math.min(s.gFrames - 1, Math.floor(s.gAge / C.FRAME + 1e-6));
  const key = s.gSerial * 64 + frame;
  fx.seed = s.gSerial * 16 + frame;
  const seed = s.seed;
  if (s.gKind === G_CHROMA) {
    fx.split = 1;
    fx.splitCells = C.CHROMA_CELLS;
    return;
  }
  const click = s.gKind === G_CLICK;
  const level = click ? 1 - frame / s.gFrames : 1;
  if (click) {
    fx.tear = C.CLICK_TEAR * level;
    fx.split = C.CLICK_SPLIT * level;
    fx.scan = C.CLICK_SCAN * level;
    fx.splitCells = C.CLICK_CELLS;
  } else {
    fx.split = C.ACCENT_SPLIT;
  }
  const bandsRange = click ? C.CLICK_BANDS : C.SLIP_BANDS;
  const heightRange = click ? C.CLICK_HEIGHT : C.SLIP_HEIGHT;
  const shiftRange = click ? C.CLICK_SHIFT : C.SLIP_SHIFT;
  const bands = Math.round(
    between(rand4(key, 0, seed, CH.GLITCH_BANDS), bandsRange) * (click ? level : 1),
  );
  for (let b = 0; b < bands; b++) {
    const row = Math.floor(rand4(key, b, seed, CH.GLITCH_START) * rows);
    const height = Math.max(
      1,
      Math.round(between(rand4(key, b, seed, CH.GLITCH_HEIGHT), heightRange) * sy),
    );
    const dir = rand4(key, b, seed, CH.GLITCH_SIDE) < 0.5 ? -1 : 1;
    const k =
      dir * Math.max(1, Math.round(between(rand4(key, b, seed, CH.GLITCH_SHIFT), shiftRange) * sx));
    const c0 = Math.floor(rand4(key, b, seed, CH.GLITCH_LEN) * cols * 0.4);
    const c1 = click
      ? cols
      : c0 + Math.floor(cols * (0.4 + 0.6 * rand4(key, b + 100, seed, CH.GLITCH_LEN)));
    for (let r = row; r < row + height && r < rows; r++)
      slipRow(t, glyphs, colors, r, click ? 0 : c0, c1, k);
  }
}

// --- frame ----------------------------------------------------------------------------------------
export function renderSignal(s: SignalState, surface: ThemeSurface, fx: MutableEffects): void {
  const { cols, rows, glyphs, colors } = surface;
  const t = ensureTables(s.tables, s.seed, surface);
  s.tables = t;
  ensureLut(t, surface);
  glyphs.fill(0);
  colors.fill(0);
  const sy = rows / C.GRID.rows;
  const sx = cols / C.GRID.cols;
  drawField(s, t, glyphs, colors, cols, rows, surface.cellAspect, sy);
  drawHud(s, t, glyphs, colors, cols, rows);
  applyGlitch(s, t, glyphs, colors, cols, rows, sx, sy, fx);
  gradeCells(glyphs, colors, cols * rows, s.mood.day, s.mood.warm);
}
