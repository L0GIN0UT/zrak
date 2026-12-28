import { createMood, stepMood, type Mood } from '../common/mood';
import { buildLattice, lattice } from '../common/noise';
import { TAU, clamp, clamp01, finiteOr, rand4, smoothstep } from '../math';
import type { ThemeInput } from '../types';
import * as C from './constants';
import type { BlackholeTables } from './tables';

/** Hash channels (the fourth argument of `rand4`): every use has its own stream. */
export const CH = { LATTICE: 3, DUST: 5, CLUMP: 7, DRIFT: 9, DITHER: 13 } as const;

/** Turbulence texture: azimuth (one turn) by radius (repeats every `TURB_SPAN` rows). */
export const TURB_A = 512;
export const TURB_R = 256;
export const TURB_SPAN = 94;
const LATTICE_SIZE = 32;

/** Two octaves of streaks, centred on 0. */
function buildTurbulence(seed: number): Float32Array {
  const lat = buildLattice(seed, CH.LATTICE, LATTICE_SIZE);
  const tex = new Float32Array(TURB_A * TURB_R);
  for (let y = 0; y < TURB_R; y++) {
    const v = (y / TURB_R) * LATTICE_SIZE;
    for (let x = 0; x < TURB_A; x++) {
      const u = (x / TURB_A) * LATTICE_SIZE;
      tex[y * TURB_A + x] =
        1.9 * (lattice(lat, LATTICE_SIZE, u, v) - 0.5) +
        0.42 * (lattice(lat, LATTICE_SIZE, u * 2, v * 2 + 9) - 0.5);
    }
  }
  return tex;
}

export interface BlackholeState {
  readonly seed: number;
  time: number;
  readonly mood: Mood;
  /** Seeded turbulence texture (see `TURB_A` x `TURB_R`). */
  readonly turb: Float32Array;

  // the hole: offset from the frame centre (row units) and its velocity
  hx: number;
  hy: number;
  vx: number;
  vy: number;
  /** Disc roll and squash, and the azimuth (disc plane) of the bright, approaching side. */
  roll: number;
  squash: number;
  bright: number;
  /** Advection clock of the turbulence (runs faster under load). */
  spin: number;

  // dust: polar around the hole, outward kick, brightness seed
  readonly dr: Float32Array;
  readonly da: Float32Array;
  readonly dk: Float32Array;
  readonly dz: Float32Array;
  dustSpawns: number;
  /** Time the dust has not been moved for (it moves once per video frame). */
  dustLag: number;

  // infalling clumps (radius < 0 = free)
  readonly cr: Float32Array;
  readonly ca: Float32Array;
  readonly cs: Float32Array;
  clumpSpawns: number;
  clumpAcc: number;
  typing: number;

  // where clumps landed (age < 0 = free)
  readonly spA: Float32Array;
  readonly spAge: Float32Array;
  spNext: number;

  // click (age < 0 = none); `echoAge` holds earlier clicks that have not played out yet
  clickAge: number;
  readonly echoAge: Float32Array;
  echoNext: number;
  clicksSeen: number;
  clicksPrimed: boolean;
  clicksDone: number;

  // sound
  readonly bands: Float32Array;
  /** Overall presence of sound, 0..1. */
  loud: number;
  bassSlow: number;
  pulse: number;
  pulseHold: number;

  /** Render scratch for the current surface (replaced when the grid changes). */
  tables: BlackholeTables | null;
}

function respawnDust(s: BlackholeState, i: number, initial: boolean): void {
  const n = s.dustSpawns++;
  const u = rand4(n, 0, s.seed, CH.DUST);
  s.dr[i] = initial ? C.HORIZON_R + (C.DUST_FAR - C.HORIZON_R) * Math.sqrt(u) : C.DUST_FAR - 26 * u;
  s.da[i] = rand4(n, 1, s.seed, CH.DUST) * TAU;
  s.dk[i] = 0;
  s.dz[i] = rand4(n, 2, s.seed, CH.DUST);
}

export function createBlackhole(seed: number): BlackholeState {
  const sd = Math.trunc(finiteOr(seed, 1)) | 0;
  const s: BlackholeState = {
    seed: sd,
    time: 0,
    mood: createMood(),
    turb: buildTurbulence(sd),
    hx: 0,
    hy: 0,
    vx: 0,
    vy: 0,
    roll: C.DISC_ROLL,
    squash: C.DISC_SQUASH,
    bright: Math.PI,
    spin: 0,
    dr: new Float32Array(C.DUST),
    da: new Float32Array(C.DUST),
    dk: new Float32Array(C.DUST),
    dz: new Float32Array(C.DUST),
    dustSpawns: 0,
    dustLag: 0,
    cr: new Float32Array(C.MAX_CLUMPS).fill(-1),
    ca: new Float32Array(C.MAX_CLUMPS),
    cs: new Float32Array(C.MAX_CLUMPS),
    clumpSpawns: 0,
    clumpAcc: 0.6,
    typing: 0,
    spA: new Float32Array(C.MAX_SPLASH),
    spAge: new Float32Array(C.MAX_SPLASH).fill(-1),
    spNext: 0,
    clickAge: -1,
    echoAge: new Float32Array(C.MAX_ECHOES).fill(-1),
    echoNext: 0,
    clicksSeen: 0,
    clicksPrimed: false,
    clicksDone: 0,
    bands: new Float32Array(C.BANDS),
    loud: 0,
    bassSlow: 0,
    pulse: 0,
    pulseHold: 0,
    tables: null,
  };
  for (let i = 0; i < C.DUST; i++) respawnDust(s, i, true);
  return s;
}

/** How long the ring and the jets of a click last. */
const ECHO_LIFE = Math.max(C.SHOCK_LIFE, C.JET_LIFE);

/** Radius of the shock ring of a click of that age, or -1 when there is none. */
export const ringRadius = (age: number): number =>
  age >= 0 && age < C.SHOCK_LIFE ? C.HORIZON_R + C.SHOCK_SPEED * age : -1;

/** Radius of the latest click's shock ring, or -1 when there is none. */
export const shockRadius = (s: BlackholeState): number => ringRadius(s.clickAge);

/** Whether a shock ring passed radius `r` during the step `dt` that has just been taken. */
function shocked(s: BlackholeState, r: number, dt: number): boolean {
  const step = C.SHOCK_SPEED * dt;
  let ring = ringRadius(s.clickAge);
  if (ring >= 0 && r <= ring && r > ring - step) return true;
  for (let k = 0; k < C.MAX_ECHOES; k++) {
    ring = ringRadius(s.echoAge[k] as number);
    if (ring >= 0 && r <= ring && r > ring - step) return true;
  }
  return false;
}

/** Radial infall speed (rows/s) of dust at radius `r`. */
export const dustFall = (r: number): number => 1.6 + 190 / (r + 5);
/** Angular speed (rad/s) of matter at radius `r` around the hole. */
export const swirl = (r: number): number => 34 / ((r + 4) * Math.sqrt(r + 4));

function stepHole(s: BlackholeState, input: ThemeInput, dt: number): void {
  const px = finiteOr(input.pointerX, 0);
  const py = finiteOr(input.pointerY, 0);
  const gone = Math.abs(px) > C.POINTER_GONE || Math.abs(py) > C.POINTER_GONE;
  const lx = gone ? 0 : clamp(px, -1, 1);
  const ly = gone ? 0 : clamp(py, -1, 1);
  const p1 = rand4(0, 0, s.seed, CH.DRIFT) * TAU;
  const p2 = rand4(1, 0, s.seed, CH.DRIFT) * TAU;
  const t = s.time;
  // the hole keeps to the middle of the frame: only a slow drift of its own, never the cursor
  const tx = C.DRIFT * Math.sin(t * 0.17 + p1) * (0.7 + 0.3 * Math.sin(t * 0.071 + p2));
  const ty = C.DRIFT * 0.6 * Math.sin(t * 0.23 + p2);
  const w = C.FOLLOW_OMEGA;
  s.vx += (w * w * (tx - s.hx) - 2 * w * s.vx) * dt;
  s.vy += (w * w * (ty - s.hy) - 2 * w * s.vy) * dt;
  s.hx += s.vx * dt;
  s.hy += s.vy * dt;

  // the disc leans toward the cursor and precesses slowly at rest
  const k = 1 - Math.exp(-dt / 0.35);
  const roll = C.DISC_ROLL + C.LEAN_ROLL * lx + 0.05 * Math.sin(t * 0.19 + p2);
  s.roll += (roll - s.roll) * k;
  const squash = C.DISC_SQUASH + C.LEAN_SQUASH * ly + 0.018 * Math.sin(t * 0.13 + p1);
  s.squash += (squash - s.squash) * k;
  const bright = lx > 0 ? Math.PI * (1 - lx) : Math.PI;
  s.bright += (bright - s.bright) * (1 - Math.exp(-dt / 0.6));
}

function stepDust(s: BlackholeState, dt: number, hurry: number): void {
  const ringing = s.clickAge >= 0 && s.clickAge < ECHO_LIFE;
  const decay = Math.exp(-dt / 0.45);
  for (let i = 0; i < C.DUST; i++) {
    let r = s.dr[i] as number;
    let kick = s.dk[i] as number;
    if (ringing && shocked(s, r, dt)) kick += 42;
    r += (kick - dustFall(r) * hurry) * dt;
    s.dk[i] = kick * decay;
    s.dr[i] = r;
    s.da[i] = ((s.da[i] as number) + swirl(r) * hurry * dt) % TAU;
    if (r < C.HORIZON_R * 0.55 || r > C.DUST_FAR + 12) respawnDust(s, i, false);
  }
}

function spawnClump(s: BlackholeState): void {
  for (let i = 0; i < C.MAX_CLUMPS; i++) {
    if ((s.cr[i] as number) >= 0) continue;
    const n = s.clumpSpawns++;
    const a = rand4(n, 0, s.seed, CH.CLUMP) * TAU;
    const halfW = (C.GRID.cols * C.CELL_ASPECT) / 2;
    const halfH = C.GRID.rows / 2;
    // start on the frame's edge in that direction
    const ex = halfW / Math.max(1e-3, Math.abs(Math.cos(a)));
    const ey = halfH / Math.max(1e-3, Math.abs(Math.sin(a)));
    s.ca[i] = a;
    s.cr[i] = Math.min(ex, ey);
    s.cs[i] = 0.6 + 0.4 * rand4(n, 1, s.seed, CH.CLUMP);
    return;
  }
}

/**
 * A clump does not drop straight in: it moves the faster the nearer it is, and its path is bent
 * round the hole, so it swings in on a tightening curve. Tangent of the path's angle to the circle
 * of radius `r`:
 */
const clumpPitch = (r: number): number =>
  C.CLUMP_PITCH_NEAR + (C.CLUMP_PITCH_FAR - C.CLUMP_PITCH_NEAR) * smoothstep(26, 66, r);
/** Speed of a clump along its path (rows/s) at radius `r`. */
export const clumpSpeed = (r: number): number => C.CLUMP_SPEED / Math.sqrt(r + 2);
/** The part of that speed that takes it inwards. */
export function clumpFall(r: number): number {
  const p = clumpPitch(r);
  return (clumpSpeed(r) * p) / Math.sqrt(1 + p * p);
}
/** Its angular speed round the hole (rad/s). */
export function clumpTurn(r: number): number {
  const p = clumpPitch(r);
  return clumpSpeed(r) / (Math.sqrt(1 + p * p) * Math.max(1, r));
}

function stepClumps(s: BlackholeState, dt: number, hurry: number): void {
  s.clumpAcc += dt * (C.IDLE_CLUMP_RATE + C.TYPING_CLUMP_RATE * s.typing);
  while (s.clumpAcc >= 1) {
    s.clumpAcc -= 1;
    spawnClump(s);
  }
  for (let i = 0; i < C.MAX_SPLASH; i++) {
    const age = s.spAge[i] as number;
    if (age >= 0) s.spAge[i] = age + dt > C.SPLASH_LIFE ? -1 : age + dt;
  }
  for (let i = 0; i < C.MAX_CLUMPS; i++) {
    let r = s.cr[i] as number;
    if (r < 0) continue;
    const a = (s.ca[i] as number) + clumpTurn(r) * hurry * dt;
    r -= clumpFall(r) * hurry * dt;
    s.ca[i] = a % TAU;
    s.cr[i] = r;
    if (r <= C.DISC_IN) {
      s.cr[i] = -1;
      s.spA[s.spNext] = a % TAU;
      s.spAge[s.spNext] = 0;
      s.spNext = (s.spNext + 1) % C.MAX_SPLASH;
    }
  }
}

function stepSound(s: BlackholeState, input: ThemeInput, dt: number): void {
  const src = input.audioBands;
  const n = src ? src.length : 0;
  const level = clamp01(finiteOr(input.audioLevel, 0));
  const ka = 1 - Math.exp(-dt / C.BAND_ATTACK_TC);
  const kr = 1 - Math.exp(-dt / C.BAND_RELEASE_TC);
  let sum = 0;
  let bass = 0;
  for (let b = 0; b < C.BANDS; b++) {
    let target: number;
    if (n > 0) {
      const i = n === C.BANDS ? b : Math.min(n - 1, Math.floor((b * n) / C.BANDS));
      target = clamp01(finiteOr(src?.[i] as number, 0));
    } else {
      target = level * (1 - (0.4 * b) / C.BANDS);
    }
    const cur = s.bands[b] as number;
    let v = cur + (target - cur) * (target > cur ? ka : kr);
    if (v < 1e-4 && target === 0) v = 0;
    s.bands[b] = v;
    sum += v;
    if (b < 6) bass += v / 6;
  }
  const presence = clamp01((sum / C.BANDS) * 4);
  s.loud += (presence - s.loud) * (1 - Math.exp(-dt / 0.4));
  if (s.loud < 1e-4 && presence === 0) s.loud = 0;
  s.pulseHold -= dt;
  if (bass - s.bassSlow > C.ONSET_STEP && s.pulseHold <= 0) {
    s.pulse = 1;
    s.pulseHold = 0.16;
  }
  s.bassSlow += (bass - s.bassSlow) * (1 - Math.exp(-dt / 0.14));
  s.pulse *= Math.exp(-dt / C.PULSE_TC);
  if (s.pulse < 1e-4) s.pulse = 0;
}

function stepClick(s: BlackholeState, input: ThemeInput, dt: number): void {
  if (s.clickAge >= 0) {
    s.clickAge += dt;
    if (s.clickAge > C.CLICK_LIFE) s.clickAge = -1;
  }
  for (let k = 0; k < C.MAX_ECHOES; k++) {
    const age = s.echoAge[k] as number;
    if (age >= 0) s.echoAge[k] = age + dt > ECHO_LIFE ? -1 : age + dt;
  }
  // A counter that goes backwards (a host reset) is adopted, so later clicks still register.
  const clicks = Math.trunc(finiteOr(input.clicks, 0));
  if (!s.clicksPrimed) {
    s.clicksPrimed = true;
    s.clicksSeen = clicks;
  } else if (clicks < s.clicksSeen) {
    s.clicksSeen = clicks;
  } else if (clicks > s.clicksSeen) {
    s.clicksSeen = clicks;
    s.clicksDone++;
    // the ring and the jets of the click before go on to their end beside the new ones
    if (s.clickAge >= 0 && s.clickAge < ECHO_LIFE) {
      s.echoAge[s.echoNext] = s.clickAge;
      s.echoNext = (s.echoNext + 1) % C.MAX_ECHOES;
    }
    s.clickAge = 0;
  }
}

export function updateBlackhole(s: BlackholeState, input: ThemeInput, dt: number): void {
  if (!(dt > 0)) return;
  s.time += dt;
  stepMood(s.mood, input, dt);
  const rate = clamp01(finiteOr(input.typingRate, 0));
  s.typing += (rate - s.typing) * (1 - Math.exp(-dt / (rate > s.typing ? 0.3 : 0.8)));
  if (s.typing < 1e-4 && rate === 0) s.typing = 0;
  const hurry = 1 + 0.9 * s.mood.load;
  s.spin += dt * (1 + 1.3 * s.mood.load);
  stepClick(s, input, dt);
  stepHole(s, input, dt);
  stepSound(s, input, dt);
  s.dustLag += dt;
  if (s.dustLag > C.DUST_STEP - 1e-6) {
    stepDust(s, s.dustLag, hurry);
    s.dustLag = 0;
  }
  stepClumps(s, dt, hurry);
}

export function formatBlackholeReadout(s: BlackholeState): string {
  let clumps = 0;
  for (const r of s.cr) if (r >= 0) clumps++;
  return (
    `hole ${s.hx.toFixed(1)},${s.hy.toFixed(1)} roll ${s.roll.toFixed(2)} ` +
    `clumps ${clumps} typing ${s.typing.toFixed(2)} sound ${s.loud.toFixed(2)} ` +
    `click ${s.clickAge.toFixed(2)}`
  );
}
