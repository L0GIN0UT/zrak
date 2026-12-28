import type { MutableEffects } from '@asci/engine';
import { gradeCells } from '../common/mood';
import { TAU, clamp01, rand4, smoothstep } from '../math';
import type { ThemeSurface } from '../types';
import * as C from './constants';
import {
  CH,
  TURB_A,
  TURB_R,
  TURB_SPAN,
  clumpFall,
  clumpSpeed,
  clumpTurn,
  dustFall,
  ringRadius,
  swirl,
  type BlackholeState,
} from './state';
import { P_DUST, P_GREY, P_HEAT, ensureTables, type BlackholeTables, type Frame } from './tables';

const INV_TAU = 1 / TAU;

const SIN_N = 1024;
const SIN = new Float32Array(SIN_N);
for (let i = 0; i < SIN_N; i++) SIN[i] = Math.sin((i / SIN_N) * TAU);
const TURN = SIN_N * INV_TAU;
const RADIAL = TURB_R / TURB_SPAN;

// Slots of `tables.at`. The hot helpers take their doubles from there and leave their results there:
// a double passed to or returned from a call that is not inlined is boxed on the heap.
const AY = 0;
const AX = 1;
const ANGLE = 2;
const RADIUS = 3;
const OMEGA = 4;
const NOISE = 5;
const PX = 6;
const PY = 7;
const LUM = 8;
const HEAT = 9;
const SHARE = 10;
const EDGE = 11;
const DOPPLER = 12;
const SOUND = 13;

/** atan2 of the slots `AY`, `AX` to within 0.005 rad, into `ANGLE`. */
function angle(at: Float64Array): void {
  const y = at[AY] as number;
  const x = at[AX] as number;
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  const a = ax > ay ? ay / ax : ax === 0 && ay === 0 ? 0 : ax / ay;
  let r = (Math.PI / 4) * a + 0.273 * a * (1 - a);
  if (ay > ax) r = Math.PI / 2 - r;
  if (x < 0) r = Math.PI - r;
  at[ANGLE] = y < 0 ? -r : r;
}

/** Keeps the brighter of what cell `i` holds and the sample in the slots `LUM`, `HEAT`. */
function put(t: BlackholeTables, i: number, pal: number): void {
  const lum = t.at[LUM] as number;
  if (lum > (t.lum[i] as number)) {
    t.lum[i] = lum;
    t.heat[i] = t.at[HEAT] as number;
    t.pal[i] = pal;
  }
}

/** `put` at the row-unit position (`PX`, `PY`) relative to the hole. */
function splat(t: BlackholeTables, pal: number): void {
  const c = Math.round(t.f.cx + (t.at[PX] as number) / t.f.du);
  const r = Math.round(t.f.cy + (t.at[PY] as number) / t.f.dv);
  if (c >= 0 && c < t.cols && r >= 0 && r < t.rows) put(t, r * t.cols + c, pal);
}

/** Adds the shock ring and the jets of a click of that age to the frame. */
function addClick(f: Frame, age: number): void {
  const radius = ringRadius(age);
  if (radius >= 0) {
    f.ringR[f.rings] = radius;
    f.ringA[f.rings] = 1 - (age / C.SHOCK_LIFE) ** 2;
    f.rings++;
  }
  if (age >= 0 && age < C.JET_LIFE) {
    f.jetLen = Math.max(f.jetLen, Math.min(C.JET_LENGTH, 8 + 120 * age));
    f.jetA = Math.max(f.jetA, 1 - (age / C.JET_LIFE) ** 3);
  }
}

function prepare(s: BlackholeState, t: BlackholeTables, surface: ThemeSurface): void {
  const f = t.f;
  const { cols, rows, cellAspect } = surface;
  const sc = Math.max(1e-3, Math.min(rows / C.GRID.rows, cols / C.GRID.cols));
  f.sx = sc;
  f.du = cellAspect / sc;
  f.dv = 1 / sc;
  f.cx = (cols - 1) / 2 + s.hx / f.du;
  f.cy = (rows - 1) / 2 + s.hy / f.dv;
  f.cos = Math.cos(s.roll);
  f.sin = Math.sin(s.roll);
  f.squash = s.squash;
  const age = s.clickAge;
  const click = age >= 0;
  const swell = !click
    ? 0
    : age < 0.04
      ? age / 0.04
      : age < 0.14
        ? 1
        : Math.exp(-(age - 0.14) / 0.12);
  f.horizon = C.HORIZON_R * (1 + C.SWELL * swell);
  f.flash = click ? Math.exp(-age / 0.2) : 0;
  f.rings = 0;
  f.jetLen = 0;
  f.jetA = 0;
  addClick(f, age);
  for (let k = 0; k < C.MAX_ECHOES; k++) addClick(f, s.echoAge[k] as number);
  f.pulse = s.pulse;
  // a loud bass pushes the rim of the disc outwards
  f.heave = s.loud * (((s.bands[0] as number) + (s.bands[2] as number)) / 2) * 0.22;
  const load = s.mood.load;
  f.flicker = 1 + load * 0.22 * (rand4(Math.floor(s.time * 14), 0, s.seed, CH.DITHER) - 0.35);
  f.contrast = 1 + 0.5 * load;
  f.brightCos = Math.cos(s.bright);
  f.brightSin = Math.sin(s.bright);
  // two copies of the turbulence, each reset while it is faded out, so the shear never winds up
  const a = s.spin / C.FLOW_PERIOD;
  const b = a + 0.5;
  const pa = a - Math.floor(a);
  const pb = b - Math.floor(b);
  f.wA = 1 - Math.abs(2 * pa - 1);
  f.wB = 1 - f.wA;
  f.tA = pa * C.FLOW_PERIOD;
  f.tB = pb * C.FLOW_PERIOD;
  f.oA = (Math.floor(a) % 32) * 37;
  f.oB = (Math.floor(b) % 32) * 37 + 131;
  f.norm = 1 / Math.sqrt(f.wA * f.wA + f.wB * f.wB);
}

/** Extra brightness by azimuth where clumps have just landed. */
function prepareBoost(s: BlackholeState, t: BlackholeTables): void {
  const boost = t.boost;
  boost.fill(0);
  for (let k = 0; k < C.MAX_SPLASH; k++) {
    const age = s.spAge[k] as number;
    if (age < 0) continue;
    const amp = (1 - age / C.SPLASH_LIFE) * 0.55;
    const at = ((s.spA[k] as number) + age * 1.2) * INV_TAU * C.BOOST_BINS;
    for (let d = -6; d <= 6; d++) {
      const bin = (Math.floor(at) + d + 4 * C.BOOST_BINS) % C.BOOST_BINS;
      const w = 1 - Math.abs(d) / 7;
      boost[bin] = Math.max(boost[bin] as number, amp * w * w);
    }
  }
}

/** Turbulent streaks 0..1 at `ANGLE`, `RADIUS` of matter turning at `OMEGA`, into `NOISE`. */
function streaks(s: BlackholeState, t: BlackholeTables): void {
  const f = t.f;
  const at = t.at;
  const turb = s.turb;
  const r = at[RADIUS] as number;
  const omega = at[OMEGA] as number;
  // a trailing spiral: the streaks lie at a slant to the circle; the offsets keep it positive
  const u = ((at[ANGLE] as number) + r * 0.045) * INV_TAU + 64;
  const uA = (((u - omega * f.tA * INV_TAU) * TURB_A) | 0) & (TURB_A - 1);
  const uB = (((u - omega * f.tB * INV_TAU) * TURB_A) | 0) & (TURB_A - 1);
  const vA = ((r * RADIAL + f.oA) | 0) & (TURB_R - 1);
  const vB = ((r * RADIAL + f.oB) | 0) & (TURB_R - 1);
  const n = f.wA * (turb[vA * TURB_A + uA] as number) + f.wB * (turb[vB * TURB_A + uB] as number);
  at[NOISE] = clamp01(0.5 + n * f.norm * f.contrast);
}

/** Gain of the sound at `SHARE` of the disc (0 inner = high bands, 1 outer = low bands), into `SOUND`. */
function soundGain(s: BlackholeState, at: Float64Array): void {
  const u = at[SHARE] as number;
  const b = ((u <= 0 ? 1 : u >= 1 ? 0 : 1 - u) * (C.BANDS - 1) + 0.5) | 0;
  at[SOUND] = s.loud === 0 ? 1 : 1 + s.loud * (1.9 * (s.bands[b] as number) - 0.55);
}

/**
 * The flat disc seen at a tilt, cell `c` of the row in hand: whether the matter reaches it, and if so
 * its share of the width, its edge fade and its streaks.
 */
function discShape(s: BlackholeState, t: BlackholeTables, c: number): boolean {
  const f = t.f;
  const at = t.at;
  const X = t.rowX[c] as number;
  const w = (t.rowY[c] as number) / f.squash;
  const r2 = X * X + w * w;
  const outer = C.DISC_OUT + 6;
  if (r2 > outer * outer || r2 < (C.DISC_IN - 3) * (C.DISC_IN - 3)) return false;
  const r = Math.sqrt(r2);
  at[AY] = w;
  at[AX] = X;
  angle(at);
  at[RADIUS] = r;
  at[OMEGA] = C.SPIN * (C.DISC_IN / r) * Math.sqrt(C.DISC_IN / r);
  streaks(s, t);
  const u = (r - C.DISC_IN) / (C.DISC_OUT - C.DISC_IN);
  // ragged edges: the noise moves where the band ends
  let rise = (r - (C.DISC_IN - 2)) / 3.5;
  rise = rise <= 0 ? 0 : rise >= 1 ? 1 : rise * rise * (3 - 2 * rise);
  let fall = (u + (0.5 - (at[NOISE] as number)) * 0.34 - f.heave - 0.62) / 0.43;
  fall = fall <= 0 ? 0 : fall >= 1 ? 1 : fall * fall * (3 - 2 * fall);
  const edge = rise * (1 - fall);
  at[SHARE] = u;
  at[EDGE] = edge;
  at[DOPPLER] = 1 + 0.42 * ((X * f.brightCos + w * f.brightSin) / r);
  return edge > 0;
}

/** Colour and brightness of the disc in cell `i` (after `discShape` of its column `c`). */
function discShade(s: BlackholeState, t: BlackholeTables, i: number, c: number): void {
  const f = t.f;
  const at = t.at;
  soundGain(s, at);
  const u = at[SHARE] as number;
  const r = at[RADIUS] as number;
  const n = at[NOISE] as number;
  const edge = at[EDGE] as number;
  const doppler = at[DOPPLER] as number;
  const sound = at[SOUND] as number;
  const bin = (((at[ANGLE] as number) * INV_TAU + 1) * C.BOOST_BINS) & (C.BOOST_BINS - 1);
  const boost = t.boost[bin] as number;
  const core = u <= 0 ? 1 : u >= 1 ? 0 : 1 - u;
  const core2 = core * core;
  let rim = 1 - (r - C.DISC_IN) / 11;
  rim = rim <= 0 ? 0 : rim >= 1 ? 1 : rim;
  const heat =
    (0.22 + 0.55 * core2 + 0.65 * core2 * core2) * (0.66 + 0.68 * n) * doppler * sound * f.flicker +
    // the white-hot inner rim
    0.36 * rim * doppler +
    boost +
    0.5 * f.flash * core +
    0.12 * s.mood.load;
  const front = (t.rowY[c] as number) > 0;
  // the far side is bent away by the hole: the flat plane shows it only out at the tips
  const seen = front
    ? 1
    : 0.06 + 0.94 * smoothstep(C.ARC_SIDE - 4, C.ARC_SIDE + 12, Math.abs(t.rowX[c] as number));
  const lum =
    seen * edge * (0.44 + 0.4 * n + 0.34 * core) * (0.55 + 0.45 * doppler) * (0.55 + 0.45 * sound) +
    boost;
  at[LUM] = lum > 1 ? 1 : lum;
  at[HEAT] = heat >= 1 ? 1 : heat > 0 ? heat : 0;
  // the near side lies over everything behind it; the far side only adds light
  if (front && edge > 0.45) t.lum[i] = 0;
  put(t, i, P_HEAT);
}

/**
 * The far side of the disc bent over the top of the hole, and its fainter image underneath, cell `c`
 * of the row in hand: whether it reaches there, and if so its share, edge fade and streaks.
 */
function arcShape(s: BlackholeState, t: BlackholeTables, c: number): boolean {
  const at = t.at;
  const rho = t.rowRho[c] as number;
  const inner = t.f.horizon + C.RING_W + 1.3;
  if (rho < inner - 0.6 || rho > C.ARC_SIDE + 2) return false;
  const X = t.rowX[c] as number;
  const Y = t.rowY[c] as number;
  const side = (X < 0 ? -X : X) / rho;
  const side3 = side * side * side;
  const out =
    Y < 0
      ? C.ARC_TOP + (C.ARC_SIDE - C.ARC_TOP) * side3
      : C.UNDER_OUT + (C.ARC_SIDE - C.UNDER_OUT) * side3 * side3;
  if (rho > out + 2) return false;
  const u = (rho - inner) / (out - inner);
  at[AY] = Y;
  at[AX] = X;
  angle(at);
  at[RADIUS] = rho * 1.5;
  at[OMEGA] = C.SPIN * 0.55 * (inner / rho);
  streaks(s, t);
  let rise = (rho - (inner - 0.6)) / 1.3;
  rise = rise <= 0 ? 0 : rise >= 1 ? 1 : rise * rise * (3 - 2 * rise);
  let fall = (u + (0.5 - (at[NOISE] as number)) * 0.3 - 0.66) / 0.36;
  fall = fall <= 0 ? 0 : fall >= 1 ? 1 : fall * fall * (3 - 2 * fall);
  const edge = rise * (1 - fall);
  at[SHARE] = u;
  at[EDGE] = edge;
  return edge > 0;
}

/** Colour and brightness of the arcs in cell `i` (after `arcShape` of its column `c`). */
function arcShade(s: BlackholeState, t: BlackholeTables, i: number, c: number): void {
  const f = t.f;
  const at = t.at;
  soundGain(s, at);
  const u = at[SHARE] as number;
  const n = at[NOISE] as number;
  const rho = t.rowRho[c] as number;
  const X = t.rowX[c] as number;
  const side = (X < 0 ? -X : X) / rho;
  const doppler = 1 + 0.34 * ((X * f.brightCos) / rho);
  const strength = (t.rowY[c] as number) < 0 ? 1 : 0.6 + 0.4 * side * side;
  const core = u <= 0 ? 1 : u >= 1 ? 0 : 1 - u;
  const heat =
    (0.26 + 0.66 * core * core) *
      (0.6 + 0.8 * n) *
      doppler *
      strength *
      (at[SOUND] as number) *
      f.flicker +
    0.5 * f.flash +
    0.12 * s.mood.load;
  const lum = (at[EDGE] as number) * (0.34 + 0.5 * n + 0.3 * core) * (0.35 + 0.65 * strength);
  at[LUM] = lum > 1 ? 1 : lum;
  at[HEAT] = heat >= 1 ? 1 : heat > 0 ? heat : 0;
  put(t, i, P_HEAT);
}

/** The ring hugging the horizon, cell `i` (column `c` of the row in hand). */
function ring(s: BlackholeState, t: BlackholeTables, i: number, c: number): void {
  const f = t.f;
  const at = t.at;
  const rho = t.rowRho[c] as number;
  const width = C.RING_W + 1.3 * f.pulse;
  const d = rho - f.horizon;
  if (d < -0.1 || d >= width + 1) return;
  const X = t.rowX[c] as number;
  const high = s.loud === 0 ? 0 : (s.bands[24] as number) * s.loud;
  at[AY] = t.rowY[c] as number;
  at[AX] = X;
  angle(at);
  const shimmer = 0.9 + 0.1 * Math.sin((at[ANGLE] as number) * 7 - s.spin * 3.1);
  // fades out over the outer 40 % of the ring
  let e = (d - width * 0.6) / (width * 0.4 + 1);
  e = e <= 0 ? 0 : e >= 1 ? 1 : e * e * (3 - 2 * e);
  const k = (1 - e) * shimmer;
  // the ring is the hottest thing on screen: it wins over whatever lies behind it
  if (k <= 0.3) return;
  const side = 1 + 0.16 * ((X * f.brightCos) / (rho + 1e-6));
  const lum = 0.55 + 0.45 * k * side + high;
  const heat = 0.72 + 0.26 * k * side + high + f.pulse;
  t.lum[i] = lum > 1 ? 1 : lum;
  t.heat[i] = heat > 1 ? 1 : heat;
  t.pal[i] = P_HEAT;
}

/** The click's shock ring, cell `i` (column `c` of the row in hand). */
function shockWave(t: BlackholeTables, i: number, c: number): void {
  const f = t.f;
  const rho = t.rowRho[c] as number;
  const q = (rho - f.shockR) / C.SHOCK_WIDTH;
  if (rho < f.horizon || q <= -1.6 || q >= 1) return;
  const k = q > 0 ? 1 - q : 1 + q / 1.6;
  const lum = f.shockA * k * (0.75 + 0.6 * (t.noise[i] as number));
  const heat = f.shockA * (0.35 + 0.75 * k);
  t.at[LUM] = lum > 1 ? 1 : lum;
  t.at[HEAT] = heat > 1 ? 1 : heat;
  put(t, i, P_HEAT);
}

/** The two jets along the disc's axis, cell `i` (column `c` of the row in hand). */
function jets(s: BlackholeState, t: BlackholeTables, i: number, c: number): void {
  const f = t.f;
  const X = t.rowX[c] as number;
  const Y = t.rowY[c] as number;
  const up = Y < 0 ? -Y : Y;
  const along = up - f.horizon;
  if (along < 0 || along > f.jetLen) return;
  const off = (X < 0 ? -X : X) / (1.8 + along * 0.17);
  if (off >= 1) return;
  const u = ((X * 14 + 4096) | 0) & (TURB_A - 1);
  const v = (((up - (s.time % 4096) * 95) * 0.8 + 4096) | 0) & (TURB_R - 1);
  const n = clamp01(0.5 + (s.turb[v * TURB_A + u] as number));
  const tip = 1 - smoothstep(0.6, 1, along / f.jetLen);
  const k = f.jetA * tip * (1 - off * off);
  t.at[LUM] = Math.min(1, k * (0.55 + 0.9 * n));
  t.at[HEAT] = clamp01(k * (0.5 + 0.8 * n));
  put(t, i, P_HEAT);
}

/** Disc, arcs, rings and the black of the horizon for one row. */
function fieldRow(s: BlackholeState, t: BlackholeTables, row: number): void {
  const f = t.f;
  const { rowX, rowY, rowRho, cols } = t;
  const dy = (row - f.cy) * f.dv;
  const base = row * cols;
  for (let c = 0; c < cols; c++) {
    const dx = (c - f.cx) * f.du;
    const X = dx * f.cos + dy * f.sin;
    const Y = dy * f.cos - dx * f.sin;
    rowX[c] = X;
    rowY[c] = Y;
    rowRho[c] = Math.sqrt(X * X + Y * Y);
  }
  for (let c = 0; c < cols; c++) {
    if ((rowRho[c] as number) < f.horizon) t.lum[base + c] = 0;
  }
  for (let c = 0; c < cols; c++) {
    if (arcShape(s, t, c)) arcShade(s, t, base + c, c);
  }
  for (let c = 0; c < cols; c++) ring(s, t, base + c, c);
  for (let k = 0; k < f.rings; k++) {
    f.shockR = f.ringR[k] as number;
    f.shockA = f.ringA[k] as number;
    for (let c = 0; c < cols; c++) shockWave(t, base + c, c);
  }
  if (f.jetA > 0) for (let c = 0; c < cols; c++) jets(s, t, base + c, c);
  for (let c = 0; c < cols; c++) {
    if (discShape(s, t, c)) discShade(s, t, base + c, c);
  }
  // only the near side of the disc may cross the horizon
  for (let c = 0; c < cols; c++) {
    if ((rowRho[c] as number) < f.horizon && (rowY[c] as number) <= 0) t.lum[base + c] = 0;
  }
}

/** Dust and stars falling in: lensed outwards near the hole and smeared along their path. */
function drawDust(s: BlackholeState, t: BlackholeTables): void {
  const lens = C.HORIZON_R * 1.45;
  const lens2 = 4 * lens * lens;
  const hurry = 1 + 0.9 * s.mood.load;
  const halfW = (C.GRID.cols * C.CELL_ASPECT) / 2;
  const halfH = C.GRID.rows / 2;
  const at = t.at;
  for (let k = 0; k < C.DUST; k++) {
    const r = s.dr[k] as number;
    const z = s.dz[k] as number;
    const star = z > 1 - C.STAR_SHARE;
    const seen = 0.5 * (r + Math.sqrt(r * r + lens2));
    const near = clamp01(1 - (r - C.HORIZON_R) / 34);
    const fall = (dustFall(r) - (s.dk[k] as number)) * hurry;
    const turn = swirl(r) * hurry * r;
    const speed = Math.sqrt(fall * fall + turn * turn);
    const samples = 1 + Math.min(7, Math.floor(speed * near * 0.55 + (s.dk[k] as number) * 0.2));
    // trail: back along the path, a fixed arc length per sample
    const back = 1.05 / Math.max(1, speed);
    const a0 = s.da[k] as number;
    for (let j = 0; j < samples; j++) {
      const a = a0 - swirl(r) * hurry * back * j;
      const dist = seen + fall * back * j;
      const turns = (a * TURN + 64 * SIN_N) | 0;
      const x = (SIN[(turns + SIN_N / 4) & (SIN_N - 1)] as number) * dist;
      const y = (SIN[turns & (SIN_N - 1)] as number) * dist;
      const wx = (x + s.hx) / halfW;
      const wy = (y + s.hy) / halfH;
      const corner = 1 - smoothstep(0.85, 1.75, wx * wx + wy * wy);
      const fade = (1 - (j / samples) * 0.75) * corner * (j === 0 ? 1 : 0.8);
      at[PX] = x;
      at[PY] = y;
      at[LUM] = (star ? 0.72 : 0.1 + 0.3 * z + 0.34 * near) * fade;
      at[HEAT] = star
        ? 0.55 + 0.45 * near
        : clamp01(0.3 + z * 0.35 + 0.55 * near) * (0.4 + 0.6 * corner);
      splat(t, star ? P_GREY : P_DUST);
    }
  }
}

/**
 * A filled blob of `reach` columns to each side and one row above and below, round (`PX`, `PY`) with
 * the brightness in `LUM`.
 */
function clot(t: BlackholeTables, reach: number): void {
  const { du, dv } = t.f;
  const at = t.at;
  const x = at[PX] as number;
  const y = at[PY] as number;
  const lum = at[LUM] as number;
  for (let k = -reach; k <= reach; k++) {
    at[PX] = x + k * du;
    for (let row = -1; row <= 1; row++) {
      if (row !== 0 && (k === -reach || k === reach)) continue;
      at[PY] = y + row * dv;
      at[LUM] = row === 0 ? lum : lum * 0.8;
      at[HEAT] = row === 0 ? 0.82 : 0.66;
      splat(t, P_HEAT);
    }
  }
}

/** Clumps of matter swinging in round the hole: a hot head and a tail along its path. */
function drawClumps(s: BlackholeState, t: BlackholeTables): void {
  for (let k = 0; k < C.MAX_CLUMPS; k++) {
    let r = s.cr[k] as number;
    if (r < 0) continue;
    let a = s.ca[k] as number;
    const size = s.cs[k] as number;
    for (let j = 0; j < C.CLUMP_TAIL; j++) {
      // the path flattens into the disc plane as it gets close
      const flat = 1 - 0.55 * clamp01(1 - (r - C.DISC_IN) / 26);
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r * flat;
      if (x * x + y * y < t.f.horizon * t.f.horizon) break;
      const k1 = 1 - j / C.CLUMP_TAIL;
      const lum = size * (0.25 + 0.75 * k1 * k1);
      t.at[PX] = x;
      t.at[PY] = y;
      t.at[LUM] = lum;
      t.at[HEAT] = 0.3 + 0.7 * k1 * size;
      splat(t, P_HEAT);
      // the head is a small clot, the rest a thin tail along the way it came
      if (j < 3) {
        t.at[LUM] = lum * 0.85;
        clot(t, 1);
      }
      // one step back along its path
      const dtBack = 1.1 / clumpSpeed(r);
      a -= clumpTurn(r) * dtBack;
      r += clumpFall(r) * dtBack;
    }
  }
}

function emitRow(t: BlackholeTables, surface: ThemeSurface, row: number): void {
  const { glyphs, colors, cols } = surface;
  const { lum, heat, pal, lut, noise, hot } = t;
  const top = C.LUT_N - 1;
  const dither = C.DITHER_STEPS * t.lutStep;
  const base = row * cols;
  for (let c = 0; c < cols; c++) {
    const i = base + c;
    const o = i * 3;
    const l = lum[i] as number;
    let g = 0;
    if (l >= C.EMPTY_L) {
      let k = ((l + ((noise[i] as number) - 0.5) * dither) * top + 0.5) | 0;
      k = k < 1 ? 1 : k > top ? top : k;
      g = lut[k] as number;
    }
    glyphs[i] = g;
    if (g === 0) {
      colors[o] = 0;
      colors[o + 1] = 0;
      colors[o + 2] = 0;
      continue;
    }
    const h = heat[i] as number;
    const p = pal[i] as number;
    if (p === P_HEAT) {
      const j = ((h * 255 + 0.5) | 0) * 3;
      colors[o] = hot[j] as number;
      colors[o + 1] = hot[j + 1] as number;
      colors[o + 2] = hot[j + 2] as number;
    } else if (p === P_GREY) {
      const v = (110 + 145 * h + 0.5) | 0;
      colors[o] = v;
      colors[o + 1] = v;
      colors[o + 2] = v;
    } else {
      colors[o] = (C.DUST_RGB[0] * h + 0.5) | 0;
      colors[o + 1] = (C.DUST_RGB[1] * h + 0.5) | 0;
      colors[o + 2] = (C.DUST_RGB[2] * h + 0.5) | 0;
    }
  }
}

function setEffects(s: BlackholeState, fx: MutableEffects): void {
  const age = s.clickAge;
  const level = age >= 0 && age < C.GLITCH_LIFE ? 1 - age / C.GLITCH_LIFE : 0;
  fx.tear = C.GLITCH_TEAR * level;
  fx.split = C.GLITCH_SPLIT * level;
  fx.scan = C.GLITCH_SCAN * level;
  fx.seed = level > 0 ? s.clicksDone * 64 + Math.floor(age * 30) : 0;
  fx.splitCells = level > 0 ? C.GLITCH_CELLS : C.DEFAULT_SPLIT_CELLS;
}

export function renderBlackhole(
  s: BlackholeState,
  surface: ThemeSurface,
  fx: MutableEffects,
): void {
  const { cols, rows, glyphs, colors } = surface;
  const t = ensureTables(s.tables, s.seed, surface);
  s.tables = t;
  prepare(s, t, surface);
  prepareBoost(s, t);
  t.lum.fill(0);
  drawDust(s, t);
  drawClumps(s, t);
  for (let r = 0; r < rows; r++) fieldRow(s, t, r);
  for (let r = 0; r < rows; r++) emitRow(t, surface, r);
  setEffects(s, fx);
  gradeCells(glyphs, colors, cols * rows, s.mood.day, s.mood.warm);
}
