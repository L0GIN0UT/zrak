import { buildLattice } from '../common/noise';
import { createMood, stepMood, type Mood } from '../common/mood';
import { clamp, clamp01, finiteOr, lerp, rand4, smoothstep } from '../math';
import type { ThemeInput } from '../types';
import * as C from './constants';
import { CH } from './channels';
import { buildTables, type RainTables } from './tables';

export { CH };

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

  /** Eased time of day and PC load (neutral when the host gives neither). */
  readonly mood: Mood;
  /** Eased typing rate 0..1 and the downpour share 0..1 derived from it. */
  typing: number;
  /** What drives the rain: the typing plus a small push from the PC load (equal to `typing` without load). */
  drive: number;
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
  /** Sideways drift of the fog billows (world units). */
  fogX: number;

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
  /** Smoothed pointer velocity in world units per second. */
  vx: number;
  vy: number;
  pointerPrimed: boolean;
  uGain: number;
  ux: number;
  uy: number;
  /** Underdamped wake offset of the run-off streams (world x) and its rate. */
  wk: number;
  wkv: number;
  // run-off drops: kind 0 slides on the dome (dth = angle from the top), 1 falls, 2 is a spark
  readonly dk: Int8Array;
  readonly dx: Float32Array;
  readonly dy: Float32Array;
  readonly dvx: Float32Array;
  readonly dvy: Float32Array;
  readonly dth: Float32Array;
  readonly dside: Float32Array;
  readonly dage: Float32Array;
  readonly dlife: Float32Array;
  dNext: number;
  dCount: number;
  dAcc: number;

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
    lat: buildLattice(sd, CH.LATTICE, C.LAT),
    mood: createMood(),
    typing: 0,
    drive: 0,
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
    fogX: 0,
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
    wk: 0,
    wkv: 0,
    dk: new Int8Array(C.MAX_RUNOFF).fill(-1),
    dx: new Float32Array(C.MAX_RUNOFF),
    dy: new Float32Array(C.MAX_RUNOFF),
    dvx: new Float32Array(C.MAX_RUNOFF),
    dvy: new Float32Array(C.MAX_RUNOFF),
    dth: new Float32Array(C.MAX_RUNOFF),
    dside: new Float32Array(C.MAX_RUNOFF),
    dage: new Float32Array(C.MAX_RUNOFF),
    dlife: new Float32Array(C.MAX_RUNOFF),
    dNext: 0,
    dCount: 0,
    dAcc: 0,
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
  // The scene tables of the theme grid are built here (not on the first frame): the build costs
  // about 100 ms. A surface with another grid replaces them lazily in the first render.
  s.tables = buildTables(sd, C.GRID.cols, C.GRID.rows, s.lat);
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
  const ty = s.drive;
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
    cover =
      (1 - smoothstep(C.DOME_R - C.DOME_EDGE, C.DOME_R, d)) *
      (1 - smoothstep(C.DRY_DEPTH[0], C.DRY_DEPTH[1], y - cy));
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

const HALF_PI = Math.PI / 2;

function spawnRunoff(
  s: RainState,
  kind: number,
  x: number,
  y: number,
  vx: number,
  vy: number,
  th: number,
  side: number,
  life: number,
): void {
  const k = s.dNext;
  s.dNext = (k + 1) % C.MAX_RUNOFF;
  s.dk[k] = kind;
  s.dx[k] = x;
  s.dy[k] = y;
  s.dvx[k] = vx;
  s.dvy[k] = vy;
  s.dth[k] = th;
  s.dside[k] = side;
  s.dage[k] = 0;
  s.dlife[k] = life;
}

/**
 * Rain deflected by the umbrella: drops slide over the dome to its rim and fall off both sides as two
 * streams. The streams hang on an underdamped wake (swings against a quick move, settles in ~0.3 s),
 * a fast shake throws drops sideways, and a few tiny sparks bounce off the top.
 */
function updateRunoff(s: RainState, dt: number): void {
  const g = s.uGain;
  const R = C.DOME_R;
  const H = C.DOME_H;
  // wake: a spring towards an offset opposite to the pointer velocity
  const target = -clamp(s.vx * C.WAKE_GAIN, -C.WAKE_MAX, C.WAKE_MAX);
  const w = C.WAKE_OMEGA;
  s.wkv += (w * w * (target - s.wk) - 2 * C.WAKE_ZETA * w * s.wkv) * dt;
  s.wk += s.wkv * dt;

  if (g > 0.05) {
    const speed = Math.hypot(s.vx, s.vy);
    const shake = clamp01((speed - C.SHAKE_SPEED) / C.SHAKE_SPEED);
    s.dAcc += (lerp(C.RUNOFF_RATE[0], C.RUNOFF_RATE[1], s.typing) + shake * C.SHAKE_RATE) * g * dt;
    while (s.dAcc >= 1) {
      s.dAcc -= 1;
      const n = s.dCount++;
      const side = rand4(n, 0, s.seed, CH.RUNOFF) < 0.5 ? -1 : 1;
      if (shake > 0 && rand4(n, 1, s.seed, CH.RUNOFF) < 0.55 * shake + 0.1) {
        // thrown off the rim, sideways and along the move
        const vxo =
          side * (0.12 + 0.35 * rand4(n, 2, s.seed, CH.RUNOFF) * (0.4 + shake)) + s.vx * 0.3;
        spawnRunoff(
          s,
          1,
          s.ux + side * R,
          s.uy,
          vxo,
          -0.1 * rand4(n, 3, s.seed, CH.RUNOFF),
          0,
          side,
          between(rand4(n, 4, s.seed, CH.RUNOFF), C.RUNOFF_LIFE),
        );
      } else {
        const th = rand4(n, 2, s.seed, CH.RUNOFF) * 0.55;
        spawnRunoff(s, 0, s.ux, s.uy - H, 0, 0, th, side, 3);
        if (rand4(n, 5, s.seed, CH.RUNOFF) < 0.15 + 0.5 * s.storm) {
          const sx = s.ux + side * R * Math.sin(th);
          const sy = s.uy - H * Math.cos(th);
          spawnRunoff(
            s,
            2,
            sx,
            sy - 0.004,
            side * 0.18 * rand4(n, 6, s.seed, CH.RUNOFF) + s.vx * 0.2,
            -0.3 - 0.25 * rand4(n, 7, s.seed, CH.RUNOFF),
            0,
            side,
            C.SPARK_LIFE,
          );
        }
      }
    }
  }

  for (let k = 0; k < C.MAX_RUNOFF; k++) {
    const kind = s.dk[k] as number;
    if (kind < 0) continue;
    const age = (s.dage[k] as number) + dt;
    s.dage[k] = age;
    const side = s.dside[k] as number;
    if (kind === 0) {
      const th = (s.dth[k] as number) + dt * (3.4 + 2 * Math.abs(s.sinA));
      if (th >= HALF_PI) {
        s.dk[k] = 1;
        s.dage[k] = 0;
        s.dx[k] = s.ux + side * R + s.wk;
        s.dy[k] = s.uy;
        s.dvx[k] = side * 0.03 + s.sinA * 0.12 + s.vx * 0.3;
        s.dvy[k] = 0.1;
        s.dlife[k] = between(rand4(k, s.dCount, s.seed, CH.RUNOFF), C.RUNOFF_LIFE);
        continue;
      }
      s.dth[k] = th;
      s.dx[k] = s.ux + side * R * Math.sin(th) + s.wk * (th / HALF_PI);
      s.dy[k] = s.uy - H * Math.cos(th);
      continue;
    }
    if (age >= (s.dlife[k] as number)) {
      s.dk[k] = -1;
      const x = s.dx[k] as number;
      const y = s.dy[k] as number;
      if (kind === 1 && y > C.HORIZON + 0.02 && y < 1) {
        const roll = rand4(k, s.dCount + 7, s.seed, CH.RUNOFF);
        if (roll < 0.6) {
          spawnRipple(s, x, y, roll);
          if (roll < 0.25) spawnSplash(s, x, y);
        }
      }
      continue;
    }
    if (kind === 1) {
      s.dvy[k] = (s.dvy[k] as number) + C.RUNOFF_GRAVITY * dt;
      s.dvx[k] = (s.dvx[k] as number) + s.sinA * 0.5 * dt;
    } else {
      s.dvy[k] = (s.dvy[k] as number) + 1.6 * dt;
    }
    s.dx[k] = (s.dx[k] as number) + (s.dvx[k] as number) * dt;
    s.dy[k] = (s.dy[k] as number) + (s.dvy[k] as number) * dt;
  }
}

/** Seeded value of the bolt `serial` at slot `k`. */
const boltRand = (s: RainState, serial: number, k: number): number =>
  rand4(serial, k, s.seed, CH.BOLT);

/**
 * Builds the bolt: a jittered main path from the top of the frame down into the trees, plus short branches.
 */
function buildBolt(s: RainState, x: number): void {
  const serial = s.lSerial;
  const x0 = x + (boltRand(s, serial, 0) - 0.5) * 0.2;
  const y0 = 0.01 + boltRand(s, serial, 1) * 0.05;
  const y1 = 0.45 + boltRand(s, serial, 2) * 0.25;
  const span = y1 - y0;
  const m = C.BOLT_MAIN;
  let walk = 0;
  let last = 0;
  for (let i = 0; i < m; i++) {
    walk +=
      (boltRand(s, serial, 10 + i) - 0.5) *
      (boltRand(s, serial, 40 + i) < 0.18 ? 0.05 : 0.018) *
      (span / 0.35);
    s.bx[i] = walk; // temporarily the raw walk
    last = walk;
  }
  for (let i = 0; i < m; i++) {
    const t = i / (m - 1);
    s.bx[i] = lerp(x0, x, t) + ((s.bx[i] as number) - t * last);
    s.by[i] = lerp(y0, y1, t) + (boltRand(s, serial, 70 + i) - 0.5) * 0.008;
    s.bw[i] = i < m - 1 ? 1 : 0;
  }
  for (let b = 0; b < C.BOLT_BRANCHES; b++) {
    const base = m + b * C.BOLT_BRANCH_LEN;
    const from = 3 + Math.floor(boltRand(s, serial, 100 + b) * 14);
    const dir = boltRand(s, serial, 110 + b) < 0.5 ? -1 : 1;
    let bxv = s.bx[from] as number;
    let byv = s.by[from] as number;
    for (let j = 0; j < C.BOLT_BRANCH_LEN; j++) {
      s.bx[base + j] = bxv;
      s.by[base + j] = Math.min(byv, y1);
      s.bw[base + j] = j < C.BOLT_BRANCH_LEN - 1 ? 0.8 * (1 - 0.5 * (j / C.BOLT_BRANCH_LEN)) : 0;
      bxv += dir * 0.01 + (boltRand(s, serial, 120 + b * 16 + j) - 0.5) * 0.012;
      byv += (0.008 + boltRand(s, serial, 160 + b * 16 + j) * 0.008) * (span / 0.35);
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
  // a zero, negative or NaN step would turn the velocity division below into NaN for good
  if (!(dt > 0)) return;
  s.time += dt;
  s.steps++;
  stepMood(s.mood, input, dt);
  const rate = clamp01(finiteOr(input.typingRate, 0));

  // --- typing: eased with a fast attack and a slow release ------------------------------------------
  s.typing +=
    (rate - s.typing) *
    (1 - Math.exp(-dt / (rate > s.typing ? C.TYPING_RISE_TC : C.TYPING_FALL_TC)));
  if (s.typing < 1e-4 && rate === 0) s.typing = 0;
  const ld = s.mood.load;
  s.drive = clamp01(s.typing + C.LOAD_PUSH * ld);
  const ty = s.drive;
  s.storm = smoothstep(C.STORM_FROM, C.STORM_TO, ty);
  setWind(s);
  s.fall1 += byTyping(C.DRIZZLE_SPEED, ty) * dt;
  s.fall2 += byTyping(C.DRIZZLE_SPEED, ty) * 0.8 * dt;
  s.mistT += dt;
  s.fogX += (0.12 * s.storm + C.LOAD_FOG * ld) * s.windSign * dt;

  // --- pointer: critically damped follow of the clamped cursor, umbrella presence ---------------------
  const rawX = finiteOr(input.pointerX, 3);
  const rawY = finiteOr(input.pointerY, 3);
  const tx = clamp(rawX, -1.3, 1.3);
  const tyP = clamp(rawY, -1.3, 1.3);
  const wxT = ((tx + 1) / 2) * C.WORLD_W;
  const wyT = (tyP + 1) / 2 - C.DOME_LIFT;
  if (!s.pointerPrimed) {
    s.pointerPrimed = true;
    s.ux = wxT;
    s.uy = wyT;
  } else {
    const kv = 1 - Math.exp(-dt / C.POINTER_VEL_TC);
    s.vx += (clamp((wxT - s.ux) / dt, -4, 4) - s.vx) * kv;
    s.vy += (clamp((wyT - s.uy) / dt, -4, 4) - s.vy) * kv;
  }
  // the dome sits exactly under the pointer: no positional smoothing, so no lag
  s.px0 = tx;
  s.py0 = tyP;
  s.ux = wxT;
  s.uy = wyT;
  const inside = 1 - smoothstep(1, 1.12, Math.max(Math.abs(tx), Math.abs(tyP)));
  const tcG = inside > s.uGain ? C.PRESENCE_ATTACK_TC : C.PRESENCE_RELEASE_TC;
  s.uGain += (inside - s.uGain) * (1 - Math.exp(-dt / tcG));
  if (s.uGain < 1e-3 && inside === 0) s.uGain = 0;
  updateRunoff(s, dt);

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
  // The host counter is sanitised like the other inputs; a counter that goes backwards (a host
  // reset) is adopted, so later clicks still register.
  const clicks = Math.trunc(finiteOr(input.clicks, 0));
  if (!s.clicksPrimed) {
    s.clicksPrimed = true;
    s.clicksSeen = clicks;
  } else if (clicks < s.clicksSeen) {
    s.clicksSeen = clicks;
  } else if (clicks > s.clicksSeen) {
    s.clicksSeen = clicks;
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
