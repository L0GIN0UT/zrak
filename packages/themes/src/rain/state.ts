import { clamp, clamp01, finiteOr, lerp, rand4, smoothstep } from '../math';
import type { ThemeInput } from '../types';
import { profileAt, sceneAssets } from './assets';
import * as C from './constants';
import { buildLattice } from './noise';
import type { RainTables } from './tables';

/** Hash channels (the fourth argument of `rand4`): every use has its own stream. */
export const CH = {
  LATTICE: 11,
  P_X: 12,
  P_Y: 13,
  P_V: 14,
  P_TH: 15,
  P_LEN: 16,
  P_GY: 17,
  PHASE: 18,
  RIPPLE: 20,
  SPLASH: 21,
  STRIKE_GAP: 22,
  STRIKE_X: 23,
  BOLT: 24,
  PATTERN: 25,
  NOISE: 41,
} as const;

/** Audio strikes keep at least this long apart (a kick drum must not strobe the sky). */
export const AUDIO_GAP = 2.5;
const PARTICLES = C.NEAR_N + C.MID_N;
/** Rows of the reference grid: converts a streak length in rows to world units. */
const REF_ROWS = C.GRID.rows;

export interface RainState {
  readonly seed: number;
  time: number;
  steps: number;
  readonly lat: Float32Array;

  /** Eased typing rate 0..1 and the downpour share 0..1 derived from it. */
  typing: number;
  storm: number;
  /** Wind: sign of the slant, gust phases, and the angle (rad from vertical) with its trig. */
  readonly windSign: number;
  readonly phase1: number;
  readonly phase2: number;
  wind: number;
  sinA: number;
  cosA: number;
  tanA: number;
  /** Integrated fall phases of the two drizzle layers and the mist. */
  fall1: number;
  fall2: number;
  mistT: number;

  // streaks: near first, then mid
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pv: Float32Array;
  readonly pgy: Float32Array;
  readonly pth: Float32Array;
  readonly plen: Float32Array;
  readonly pcount: Int32Array;

  // ripples (ring buffer) and splash droplets
  readonly rx: Float32Array;
  readonly ry: Float32Array;
  readonly rage: Float32Array;
  readonly rlife: Float32Array;
  readonly rR: Float32Array;
  rNext: number;
  rCount: number;
  readonly sx: Float32Array;
  readonly sy: Float32Array;
  readonly svx: Float32Array;
  readonly svy: Float32Array;
  readonly sage: Float32Array;
  sNext: number;
  sCount: number;

  // umbrella: eased pointer in surface units, presence 0..1, dome centre in world units
  px0: number;
  py0: number;
  vx: number;
  vy: number;
  pointerPrimed: boolean;
  uGain: number;
  ux: number;
  uy: number;

  // audio
  bass: number;
  bassAvg: number;
  rumble: number;
  audioSince: number;

  // lightning
  /** Seconds since the strike began (-1 = none) and the video frames of its bolt. */
  lAge: number;
  lFrames: number;
  lSerial: number;
  lX: number;
  /** Seconds since the last strike began (rate limit). */
  lSince: number;
  /** Counts down to the next scheduled strike (runs faster while typing). */
  lTimer: number;
  lRolls: number;
  readonly lPat: Float32Array;
  readonly bx: Float32Array;
  readonly by: Float32Array;
  readonly bw: Float32Array;
  clicksSeen: number;
  clicksPrimed: boolean;
  pendingClick: boolean;
  pendingX: number;
  /** Strikes so far (tests and the read-out). */
  strikes: number;

  /** Render scratch for the current surface (replaced when the grid changes). */
  tables: RainTables | null;
}

const between = (r: number, range: readonly [number, number]): number =>
  range[0] + (range[1] - range[0]) * r;
const byTyping = (range: readonly [number, number], ty: number): number =>
  range[0] + (range[1] - range[0]) * ty;

function respawn(s: RainState, i: number, initial: boolean): void {
  const near = i < C.NEAR_N;
  const n = (s.pcount[i] as number) + 1;
  s.pcount[i] = n;
  const key = initial ? 0 : n;
  const landing = near ? C.NEAR_LAND : C.MID_LAND;
  const gy = between(rand4(i, key, s.seed, CH.P_GY), landing);
  s.pgy[i] = gy;
  const lo = Math.min(0, -s.tanA);
  s.px[i] = lo + rand4(i, key, s.seed, CH.P_X) * (C.WORLD_W + Math.abs(s.tanA));
  const len = (s.plen[i] as number) / REF_ROWS;
  s.py[i] = initial
    ? -0.1 + rand4(i, 0, s.seed, CH.P_Y) * (gy + 0.1)
    : -len - rand4(i, key, s.seed, CH.P_Y) * 0.06;
}

export function createRain(seed: number): RainState {
  const sd = Math.trunc(finiteOr(seed, 1)) | 0;
  const s: RainState = {
    seed: sd,
    time: 0,
    steps: 0,
    lat: buildLattice(sd, CH.LATTICE),
    typing: 0,
    storm: 0,
    windSign: rand4(0, 0, sd, CH.PHASE) < 0.5 ? -1 : 1,
    phase1: rand4(1, 0, sd, CH.PHASE) * 6.283,
    phase2: rand4(2, 0, sd, CH.PHASE) * 6.283,
    wind: 0,
    sinA: 0,
    cosA: 1,
    tanA: 0,
    fall1: 0,
    fall2: 0,
    mistT: 0,
    px: new Float32Array(PARTICLES),
    py: new Float32Array(PARTICLES),
    pv: new Float32Array(PARTICLES),
    pgy: new Float32Array(PARTICLES),
    pth: new Float32Array(PARTICLES),
    plen: new Float32Array(PARTICLES),
    pcount: new Int32Array(PARTICLES),
    rx: new Float32Array(C.MAX_RIPPLES),
    ry: new Float32Array(C.MAX_RIPPLES),
    rage: new Float32Array(C.MAX_RIPPLES).fill(-1),
    rlife: new Float32Array(C.MAX_RIPPLES),
    rR: new Float32Array(C.MAX_RIPPLES),
    rNext: 0,
    rCount: 0,
    sx: new Float32Array(C.MAX_SPLASH),
    sy: new Float32Array(C.MAX_SPLASH),
    svx: new Float32Array(C.MAX_SPLASH),
    svy: new Float32Array(C.MAX_SPLASH),
    sage: new Float32Array(C.MAX_SPLASH).fill(-1),
    sNext: 0,
    sCount: 0,
    px0: 0,
    py0: 0,
    vx: 0,
    vy: 0,
    pointerPrimed: false,
    uGain: 0,
    ux: 0,
    uy: 0,
    bass: 0,
    bassAvg: 0,
    rumble: 0,
    audioSince: 100,
    lAge: -1,
    lFrames: 0,
    lSerial: 0,
    lX: 0,
    lSince: 100,
    lTimer: 0,
    lRolls: 0,
    lPat: new Float32Array(C.BOLT_FRAMES[1]),
    bx: new Float32Array(C.BOLT_POINTS),
    by: new Float32Array(C.BOLT_POINTS),
    bw: new Float32Array(C.BOLT_POINTS),
    clicksSeen: 0,
    clicksPrimed: false,
    pendingClick: false,
    pendingX: 0,
    strikes: 0,
    tables: null,
  };
  setWind(s);
  for (let i = 0; i < PARTICLES; i++) {
    const near = i < C.NEAR_N;
    s.pv[i] = 0.85 + 0.3 * rand4(i, 0, sd, CH.P_V);
    s.pth[i] = 0.88 * rand4(i, 0, sd, CH.P_TH);
    s.plen[i] = between(rand4(i, 0, sd, CH.P_LEN), near ? C.NEAR_LEN : C.MID_LEN);
    respawn(s, i, true);
    s.pcount[i] = 0;
  }
  s.lTimer = between(rand4(0, 0, sd, CH.STRIKE_GAP), C.REST_GAP);
  return s;
}

function setWind(s: RainState): void {
  const ty = s.typing;
  const gust =
    C.WIND_GUST *
    s.storm *
    (0.6 * Math.sin(s.time * 0.55 + s.phase1) + 0.4 * Math.sin(s.time * 1.27 + s.phase2));
  s.wind = s.windSign * (C.WIND_REST + C.WIND_TYPE * ty) + gust;
  s.sinA = Math.sin(s.wind);
  s.cosA = Math.cos(s.wind);
  s.tanA = s.sinA / s.cosA;
}

/** 1 where the rain falls freely, down to 0 in the dry cone under the umbrella (soft edge). */
export function wetAt(s: RainState, x: number, y: number): number {
  const g = s.uGain;
  if (g < 0.002) return 1;
  const cy = s.uy;
  let cover: number;
  if (y >= cy) {
    const d = Math.abs(x - s.tanA * (y - cy) - s.ux);
    cover = 1 - smoothstep(C.DOME_R - C.DOME_EDGE, C.DOME_R, d);
  } else {
    const ex = (x - s.ux) / C.DOME_R;
    const ey = (y - cy) / C.DOME_H;
    cover = 1 - smoothstep(0.8, 1, ex * ex + ey * ey);
  }
  return 1 - g * cover;
}

function spawnRipple(s: RainState, x: number, y: number, r: number): void {
  const k = s.rNext;
  s.rNext = (k + 1) % C.MAX_RIPPLES;
  const n = s.rCount++;
  const depth = clamp01((y - C.HORIZON) / (1 - C.HORIZON));
  s.rx[k] = x;
  s.ry[k] = y;
  s.rage[k] = 0;
  s.rlife[k] = between(rand4(n, 0, s.seed, CH.RIPPLE), C.RIPPLE_LIFE);
  s.rR[k] =
    between(rand4(n, 1, s.seed, CH.RIPPLE), C.RIPPLE_R) * (0.45 + 0.9 * depth) * (0.8 + 0.4 * r);
}

function spawnSplash(s: RainState, x: number, y: number): void {
  for (let j = 0; j < 2; j++) {
    const k = s.sNext;
    s.sNext = (k + 1) % C.MAX_SPLASH;
    const n = s.sCount++;
    s.sx[k] = x;
    s.sy[k] = y;
    s.svx[k] = (rand4(n, 0, s.seed, CH.SPLASH) - 0.5) * 0.34 + s.sinA * 0.2;
    s.svy[k] = -(0.35 + rand4(n, 1, s.seed, CH.SPLASH) * 0.5);
    s.sage[k] = 0;
  }
}

/**
 * Builds the bolt: a jittered main path from the top of the sky down to the skyline under it, plus
 * short branches that stay inside the sky.
 */
function buildBolt(s: RainState, x: number): void {
  const serial = s.lSerial;
  const r = (k: number): number => rand4(serial, k, s.seed, CH.BOLT);
  const x0 = x + (r(0) - 0.5) * 0.2;
  const y0 = 0.01 + r(1) * 0.05;
  const a = sceneAssets();
  const y1 = Math.max(y0 + 0.12, profileAt(a.sky, x / C.WORLD_W) - 0.004);
  const span = y1 - y0;
  const m = C.BOLT_MAIN;
  let walk = 0;
  let last = 0;
  for (let i = 0; i < m; i++) {
    walk += (r(10 + i) - 0.5) * (r(40 + i) < 0.18 ? 0.05 : 0.018) * (span / 0.35);
    s.bx[i] = walk; // temporarily the raw walk
    last = walk;
  }
  for (let i = 0; i < m; i++) {
    const t = i / (m - 1);
    s.bx[i] = lerp(x0, x, t) + ((s.bx[i] as number) - t * last);
    s.by[i] = lerp(y0, y1, t) + (r(70 + i) - 0.5) * 0.008;
    s.bw[i] = i < m - 1 ? 1 : 0;
  }
  for (let b = 0; b < C.BOLT_BRANCHES; b++) {
    const base = m + b * C.BOLT_BRANCH_LEN;
    const from = 3 + Math.floor(r(100 + b) * 14);
    const dir = r(110 + b) < 0.5 ? -1 : 1;
    let bxv = s.bx[from] as number;
    let byv = s.by[from] as number;
    for (let j = 0; j < C.BOLT_BRANCH_LEN; j++) {
      s.bx[base + j] = bxv;
      s.by[base + j] = Math.min(byv, y1);
      s.bw[base + j] = j < C.BOLT_BRANCH_LEN - 1 ? 0.8 * (1 - 0.5 * (j / C.BOLT_BRANCH_LEN)) : 0;
      bxv += dir * 0.01 + (r(120 + b * 16 + j) - 0.5) * 0.012;
      byv += (0.008 + r(160 + b * 16 + j) * 0.008) * (span / 0.35);
    }
  }
}

/** Starts a strike at world x (bolt, frames pattern); resets the rate limit and the schedule. */
function strike(s: RainState, x: number): void {
  s.lSerial++;
  s.strikes++;
  const serial = s.lSerial;
  s.lAge = 0;
  s.lSince = 0;
  s.lX = clamp(x, 0.04, C.WORLD_W - 0.04);
  s.lFrames = Math.round(
    between(rand4(serial, 0, s.seed, CH.PATTERN), [C.BOLT_FRAMES[0], C.BOLT_FRAMES[1]]),
  );
  for (let f = 0; f < s.lFrames; f++) {
    s.lPat[f] =
      f === 0
        ? 1
        : (0.45 + 0.55 * rand4(serial, f, s.seed, CH.PATTERN)) * (f === s.lFrames - 1 ? 0.55 : 1);
  }
  buildBolt(s, s.lX);
  s.lTimer = between(rand4(s.lRolls++, 0, s.seed, CH.STRIKE_GAP), C.REST_GAP);
}

export function updateRain(s: RainState, input: ThemeInput, dt: number): void {
  s.time += dt;
  s.steps++;
  const rate = clamp01(finiteOr(input.typingRate, 0));

  // --- typing: eased with a fast attack and a slow release ------------------------------------------
  s.typing +=
    (rate - s.typing) *
    (1 - Math.exp(-dt / (rate > s.typing ? C.TYPING_RISE_TC : C.TYPING_FALL_TC)));
  if (s.typing < 1e-4 && rate === 0) s.typing = 0;
  const ty = s.typing;
  s.storm = smoothstep(C.STORM_FROM, C.STORM_TO, ty);
  setWind(s);
  s.fall1 += byTyping(C.DRIZZLE_SPEED, ty) * dt;
  s.fall2 += byTyping(C.DRIZZLE_SPEED, ty) * 0.8 * dt;
  s.mistT += dt;

  // --- pointer: critically damped follow of the clamped cursor, umbrella presence ---------------------
  const rawX = finiteOr(input.pointerX, 3);
  const rawY = finiteOr(input.pointerY, 3);
  const tx = clamp(rawX, -1.3, 1.3);
  const tyP = clamp(rawY, -1.3, 1.3);
  if (!s.pointerPrimed) {
    s.pointerPrimed = true;
    s.px0 = tx;
    s.py0 = tyP;
  }
  const w = C.POINTER_OMEGA;
  s.vx += (w * w * (tx - s.px0) - 2 * w * s.vx) * dt;
  s.vy += (w * w * (tyP - s.py0) - 2 * w * s.vy) * dt;
  s.px0 += s.vx * dt;
  s.py0 += s.vy * dt;
  const inside = 1 - smoothstep(1, 1.12, Math.max(Math.abs(tx), Math.abs(tyP)));
  s.uGain += (inside - s.uGain) * (1 - Math.exp(-dt / 0.25));
  if (s.uGain < 1e-3 && inside === 0) s.uGain = 0;
  s.ux = ((clamp(s.px0, -1.3, 1.3) + 1) / 2) * C.WORLD_W;
  s.uy = (clamp(s.py0, -1.3, 1.3) + 1) / 2 - C.DOME_LIFT;

  // --- audio: bass energy, its slow average, rumble ------------------------------------------------
  const bands = input.audioBands;
  let bass: number;
  if (bands && bands.length > 0) {
    const n = Math.min(C.BASS_BANDS, bands.length);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += clamp01(finiteOr(bands[i] as number, 0));
    bass = sum / n;
  } else {
    bass = clamp01(finiteOr(input.audioLevel, 0));
  }
  s.bass = bass;
  s.rumble +=
    (bass - s.rumble) *
    (1 - Math.exp(-dt / (bass > s.rumble ? C.RUMBLE_ATTACK_TC : C.RUMBLE_RELEASE_TC)));
  const onset = bass - s.bassAvg > C.ONSET_RISE && bass > C.ONSET_MIN;
  s.bassAvg += (bass - s.bassAvg) * (1 - Math.exp(-dt / C.AVG_TC));
  s.audioSince += dt;

  // --- streaks ----------------------------------------------------------------------------------------
  const nearD = lerp(C.NEAR_REST, 1, ty);
  const midD = lerp(C.MID_REST, 1, ty);
  for (let i = 0; i < PARTICLES; i++) {
    const near = i < C.NEAR_N;
    const sp = byTyping(near ? C.NEAR_SPEED : C.MID_SPEED, ty) * (s.pv[i] as number);
    const oy = s.py[i] as number;
    const nx = (s.px[i] as number) + s.sinA * sp * dt;
    const ny = oy + s.cosA * sp * dt;
    const gy = s.pgy[i] as number;
    s.px[i] = nx;
    s.py[i] = ny;
    if (oy < gy && ny >= gy) {
      const th = s.pth[i] as number;
      const gain = smoothstep(th, th + 0.12, near ? nearD : midD);
      const n = s.pcount[i] as number;
      const roll = rand4(i, n, s.seed, CH.RIPPLE);
      if (gain > 0.3 && roll < (near ? 1 : 0.3) && wetAt(s, nx, gy) > 0.5) {
        spawnRipple(s, nx, gy, roll);
        if (near && rand4(i, n, s.seed, CH.SPLASH) < 0.35 + 0.6 * s.storm) spawnSplash(s, nx, gy);
        else if (s.storm > 0.2 && rand4(i, n, s.seed, CH.SPLASH) < 0.4 + 0.6 * s.storm)
          spawnSplash(s, nx, gy);
      }
    }
    const len = ((s.plen[i] as number) / REF_ROWS) * (0.75 + 0.5 * ty);
    if (ny - len >= gy) respawn(s, i, false);
  }

  // --- ripples and splash droplets -----------------------------------------------------------------
  for (let k = 0; k < C.MAX_RIPPLES; k++) {
    const age = s.rage[k] as number;
    if (age < 0) continue;
    s.rage[k] = age + dt > (s.rlife[k] as number) ? -1 : age + dt;
  }
  for (let k = 0; k < C.MAX_SPLASH; k++) {
    const age = s.sage[k] as number;
    if (age < 0) continue;
    if (age + dt > C.SPLASH_LIFE) {
      s.sage[k] = -1;
      continue;
    }
    s.sage[k] = age + dt;
    s.svy[k] = (s.svy[k] as number) + C.SPLASH_GRAVITY * dt;
    s.sx[k] = (s.sx[k] as number) + (s.svx[k] as number) * dt;
    s.sy[k] = (s.sy[k] as number) + (s.svy[k] as number) * dt;
  }

  // --- lightning -----------------------------------------------------------------------------------
  s.lSince += dt;
  if (s.lAge >= 0) {
    s.lAge += dt;
    if (s.lAge >= s.lFrames * C.FRAME + C.AFTER_S) s.lAge = -1;
  }
  if (!s.clicksPrimed) {
    s.clicksPrimed = true;
    s.clicksSeen = input.clicks;
  } else if (input.clicks > s.clicksSeen) {
    s.clicksSeen = input.clicks;
    s.pendingClick = true;
    s.pendingX =
      ((clamp(finiteOr(input.pointerX, 0), -1, 1) + 1) / 2) * C.WORLD_W +
      (rand4(s.clicksSeen, 0, s.seed, CH.STRIKE_X) - 0.5) * 0.04;
  }
  s.lTimer -= dt * (1 + C.TYPING_STRIKE * ty * ty);
  if (s.lSince >= C.MIN_GAP) {
    if (s.pendingClick) {
      s.pendingClick = false;
      strike(s, s.pendingX);
    } else if (onset && s.audioSince >= AUDIO_GAP) {
      s.audioSince = 0;
      strike(s, (0.1 + 0.8 * rand4(s.lRolls, 1, s.seed, CH.STRIKE_X)) * C.WORLD_W);
    } else if (s.lTimer <= 0) {
      strike(s, (0.1 + 0.8 * rand4(s.lRolls, 0, s.seed, CH.STRIKE_X)) * C.WORLD_W);
    }
  }
}

export function formatRainReadout(s: RainState): string {
  return (
    `typing ${s.typing.toFixed(2)} storm ${s.storm.toFixed(2)} wind ${s.wind.toFixed(2)} ` +
    `strikes ${s.strikes} ${s.lAge >= 0 ? `bolt ${s.lAge.toFixed(2)}s` : 'dry'} ` +
    `umbrella ${s.uGain.toFixed(2)} rumble ${s.rumble.toFixed(2)}`
  );
}
