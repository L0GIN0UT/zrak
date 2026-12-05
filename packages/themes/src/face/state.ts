import { AUDIO_BANDS, type ThemeInput } from '../types';
import { TAU, clamp, clamp01, finiteOr, hash4, lerp, rand4, smoothstep } from '../math';
import type { FaceAssets } from './assets';
import type { FaceConfig } from './config';
import { createCrackSet, growCracks, type CrackSet } from './cracks';
import type { FaceCache } from './render';

// --- tuning -----------------------------------------------------------------------------------
/** Natural frequency (rad/s) of the critically damped pointer and glow followers. */
export const FOLLOW_OMEGA = 28;
/** Pointer values are clamped to this range (the cursor may be far outside the surface). */
export const POINTER_LIMIT = 1.25;
/** How near the cursor must be to the face for "close approach" (surface units, 0..1 ramp). */
const NEAR_FROM = 0.95;
const NEAR_TO = 0.3;
const NEAR_TC = 0.22;
/** Glow gaze: the ember stays this share of the socket half size from its centre at most. */
export const GAZE_SHARE: readonly [number, number] = [0.62, 0.5];
/** Cursor distance (rows) at which the gaze is fully turned toward it. */
const GAZE_REACH = 18;

/** Idle blink of the glow: gap range and length (s). */
const BLINK_GAP: readonly [number, number] = [3.4, 8];
const BLINK_LEN = 0.22;
/** Rare ambient glitch: gap and length ranges (s). */
const AMBIENT_GAP: readonly [number, number] = [3.2, 8.5];
const AMBIENT_LEN: readonly [number, number] = [0.14, 0.36];
/** Seconds of a click burst (the glitch levels fall to 0 inside it). */
export const BURST_LEN = 0.55;

/** Skull jaw: click chatter frequency (Hz), decay time (s), attack (s) and length. */
const CHATTER_HZ = 7.5;
const CHATTER_TC = 0.38;
const CHATTER_ATTACK = 0.05;
const CHATTER_LEN = 1.6;
/** Statue cracks: path speed (steps per s), hold before healing, healing time (s). */
export const CRACK_SPEED = 120;
export const CRACK_HOLD = 0.9;
export const CRACK_HEAL = 3;
const CRACK_RAYS = 5;
const HAIR_RAYS = 4;
/** Typing: eased rate time constants, and the jaw chatter frequency range (Hz). */
const TYPING_RISE_TC = 0.09;
const TYPING_FALL_TC = 0.55;
const TYPING_HZ: readonly [number, number] = [5, 13];
/** Sound onset detector (as the eye's): constants of the fast / slow follower and the trigger. */
const SLOW_TC = 0.8;
const FAST_TC = 0.03;
const ONSET_MARGIN = 0.22;
const ONSET_SLOPE = 0.3;
const ONSET_MIN = 0.3;
const ONSET_GAP = 0.3;
const REARM_MARGIN = 0.08;
const FLASH_TIME = 0.16;
const RATTLE_TIME = 0.24;
const ENV_RISE_TC = 0.25;
const ENV_FALL_TC = 0.6;
/** Bands that count as bass (of AUDIO_BANDS log-spaced bands). */
const BASS_BANDS = 6;

export interface FaceState {
  readonly cfg: FaceConfig;
  readonly assets: FaceAssets;
  readonly seed: number;
  time: number;
  primed: boolean;
  /** Eased pointer (the light) and its velocity, in pointer units. */
  px: number;
  py: number;
  pvx: number;
  pvy: number;
  /** Raw clamped pointer of this step. */
  tx: number;
  ty: number;
  /** 0..1: how close the cursor is to the face. */
  near: number;
  /** Glow gaze per eye: [x, y, vx, vy] x 2, in layer cells from the eye centre. */
  readonly gaze: Float64Array;
  clicks: number;
  /** Seconds since the last click (a large value when none yet). */
  sinceClick: number;
  clickCount: number;
  burstSeed: number;
  /** Eased typing rate and the phase of its chatter. */
  typing: number;
  typePhase: number;
  /** Sound: slow, fast, envelope, onset flash, rattle (1 -> 0), armed flag, time since onset. */
  slow: number;
  fast: number;
  env: number;
  flash: number;
  rattle: number;
  armed: boolean;
  sinceOnset: number;
  /** Candle flicker (-1..1) and breathing (0..1) of the light. */
  flicker: number;
  breath: number;
  /** Idle blink of the glow: schedule and current depth (0..1). */
  blinkAt: number;
  blinkIdx: number;
  blink: number;
  /** Ambient glitch event schedule. */
  ambIdx: number;
  ambStart: number;
  ambEnd: number;
  ambNext: number;
  /** Rows the jaw (skull) or the chin (statue) is dropped now. */
  jaw: number;
  /** Statue cracks: the last click's network and the faint permanent hairlines. */
  readonly cracks: CrackSet;
  readonly hair: CrackSet;
  /** Per-surface caches of the renderer. */
  cache: FaceCache | null;
}

/** Smooth value noise in -1..1 (the same seed gives the same curve). */
function valueNoise(x: number, seed: number, channel: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = rand4(i, 0, seed, channel) * 2 - 1;
  const b = rand4(i + 1, 0, seed, channel) * 2 - 1;
  const t = f * f * (3 - 2 * f);
  return a + (b - a) * t;
}

export function createFace(cfg: FaceConfig, seed: number): FaceState {
  const assets = cfg.assets();
  const s: FaceState = {
    cfg,
    assets,
    seed: Math.trunc(finiteOr(seed, 0)) >>> 0,
    time: 0,
    primed: false,
    px: 0,
    py: 0,
    pvx: 0,
    pvy: 0,
    tx: 0,
    ty: 0,
    near: 0,
    gaze: new Float64Array(8),
    clicks: 0,
    sinceClick: 1e6,
    clickCount: 0,
    burstSeed: 0,
    typing: 0,
    typePhase: 0,
    slow: 0,
    fast: 0,
    env: 0,
    flash: 0,
    rattle: 0,
    armed: true,
    sinceOnset: ONSET_GAP,
    flicker: 0,
    breath: 0.5,
    blinkAt: 0,
    blinkIdx: 0,
    blink: 0,
    ambIdx: 0,
    ambStart: -1,
    ambEnd: -1,
    ambNext: 0,
    jaw: 0,
    cracks: createCrackSet(),
    hair: createCrackSet(),
    cache: null,
  };
  s.blinkAt = lerp(BLINK_GAP[0], BLINK_GAP[1], rand4(0, 0, s.seed, 20)) * 0.6;
  s.ambNext = lerp(AMBIENT_GAP[0], AMBIENT_GAP[1], rand4(0, 0, s.seed, 21)) * 0.6;
  if (cfg.kind === 'statue') {
    const [ex, ey] = assets.eyes[0] as readonly [number, number];
    const [fx] = assets.eyes[1] as readonly [number, number];
    growCracks(
      s.hair,
      s.seed,
      (ex + fx) / 2,
      ey - 6,
      HAIR_RAYS,
      0.9,
      assets.body,
      assets.cols,
      assets.rows,
    );
  }
  return s;
}

/** Bass level of the input: the low bands of the spectrum, or the plain level without one. */
export function bassOf(input: ThemeInput): number {
  const bands = input.audioBands;
  if (bands && bands.length >= AUDIO_BANDS) {
    let sum = 0;
    for (let i = 0; i < BASS_BANDS; i++) sum += finiteOr(bands[i] as number, 0);
    return clamp01(sum / BASS_BANDS);
  }
  return clamp01(finiteOr(input.audioLevel, 0));
}

const chase = (value: number, goal: number, tc: number, dt: number): number =>
  value + (goal - value) * (1 - Math.exp(-dt / tc));

/** One critically damped step toward `target` (semi-implicit Euler; stable for omega * dt < 2). */
function spring(
  x: number,
  v: number,
  target: number,
  omega: number,
  dt: number,
  out: Float64Array,
  k: number,
): void {
  const a = omega * omega * (target - x) - 2 * omega * v;
  const nv = v + a * dt;
  out[k] = x + nv * dt;
  out[k + 1] = nv;
}
const SPRING = new Float64Array(2);

/** Pointer units (+-1 = surface edges) to layer cells; beyond the edges the point is clamped to them. */
const layerX = (p: number, a: FaceAssets): number => ((clamp(p, -1, 1) + 1) / 2) * a.cols;
const layerY = (p: number, a: FaceAssets): number => ((clamp(p, -1, 1) + 1) / 2) * a.rows;

/** The face point nearest to (lx, ly) in layer cells that is lit enough for a crack to start. */
function nearestFace(a: FaceAssets, lx: number, ly: number): [number, number] {
  let best = 1e9;
  let bx = a.cols / 2;
  let by = a.rows / 2;
  for (let r = 0; r < a.rows; r++) {
    for (let c = 0; c < a.cols; c++) {
      const i = r * a.cols + c;
      if ((a.body[i] as number) < 0.8 || (a.tone[i] as number) < 0.2) continue;
      const dx = (c + 0.5 - lx) * 0.7;
      const dy = r + 0.5 - ly;
      const d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        bx = c + 0.5;
        by = r + 0.5;
      }
    }
  }
  return [bx, by];
}

function onClick(s: FaceState): void {
  s.sinceClick = 0;
  s.clickCount++;
  s.burstSeed = hash4(s.clickCount, 0, s.seed, 30);
  if (s.cfg.kind === 'statue') {
    const a = s.assets;
    const [ox, oy] = nearestFace(a, layerX(s.tx, a), layerY(s.ty, a));
    growCracks(
      s.cracks,
      hash4(s.clickCount, 1, s.seed, 31),
      ox,
      oy,
      CRACK_RAYS,
      1,
      a.body,
      a.cols,
      a.rows,
    );
  }
}

export function updateFace(s: FaceState, input: ThemeInput, dt: number): void {
  const cfg = s.cfg;
  const a = s.assets;
  s.time += dt;
  const t = s.time;

  // Pointer (raw), clicks.
  s.tx = clamp(finiteOr(input.pointerX, 0), -POINTER_LIMIT, POINTER_LIMIT);
  s.ty = clamp(finiteOr(input.pointerY, 0), -POINTER_LIMIT, POINTER_LIMIT);
  const clicks = finiteOr(input.clicks, 0);
  if (!s.primed) {
    s.primed = true;
    s.clicks = clicks; // clicks that happened before the theme started are not events
    s.px = s.tx;
    s.py = s.ty;
    s.slow = s.fast = s.env = bassOf(input);
  }
  s.sinceClick += dt;
  if (clicks > s.clicks) {
    s.clicks = clicks;
    onClick(s);
  } else if (clicks < s.clicks) {
    s.clicks = clicks;
  }

  // The light follows the pointer (critically damped), with a slow idle wander on top.
  spring(s.px, s.pvx, s.tx, FOLLOW_OMEGA, dt, SPRING, 0);
  s.px = SPRING[0] as number;
  s.pvx = SPRING[1] as number;
  spring(s.py, s.pvy, s.ty, FOLLOW_OMEGA, dt, SPRING, 0);
  s.py = SPRING[0] as number;
  s.pvy = SPRING[1] as number;
  const d = Math.hypot(s.tx, s.ty * 1.2);
  s.near = chase(s.near, 1 - smoothstep(NEAR_TO, NEAR_FROM, d), NEAR_TC, dt);

  // Glow gaze: toward the cursor inside the socket, never beyond it.
  const lx = layerX(s.tx, a);
  const ly = layerY(s.ty, a);
  for (let e = 0; e < 2; e++) {
    const eye = a.eyes[e] as readonly [number, number];
    const dx = (lx - eye[0]) * 0.7;
    const dy = ly - eye[1];
    const dist = Math.hypot(dx, dy) + 1e-6;
    const k = Math.min(1, dist / GAZE_REACH);
    const gx = (dx / dist) * k * a.eyeR[0] * GAZE_SHARE[0];
    const gy = (dy / dist) * k * a.eyeR[1] * GAZE_SHARE[1];
    const o = e * 4;
    spring(s.gaze[o] as number, s.gaze[o + 1] as number, gx, FOLLOW_OMEGA, dt, SPRING, 0);
    s.gaze[o] = SPRING[0] as number;
    s.gaze[o + 1] = SPRING[1] as number;
    spring(s.gaze[o + 2] as number, s.gaze[o + 3] as number, gy, FOLLOW_OMEGA, dt, SPRING, 0);
    s.gaze[o + 2] = SPRING[0] as number;
    s.gaze[o + 3] = SPRING[1] as number;
  }

  // Sound.
  const level = bassOf(input);
  s.slow = chase(s.slow, level, SLOW_TC, dt);
  s.fast = chase(s.fast, level, FAST_TC, dt);
  s.env = chase(s.env, level, level > s.env ? ENV_RISE_TC : ENV_FALL_TC, dt);
  s.sinceOnset += dt;
  s.flash = Math.max(0, s.flash - dt / FLASH_TIME);
  s.rattle = Math.max(0, s.rattle - dt / RATTLE_TIME);
  const jump = s.fast - s.slow;
  if (jump < REARM_MARGIN) s.armed = true;
  else if (
    s.armed &&
    s.fast > ONSET_MIN &&
    jump > ONSET_MARGIN + ONSET_SLOPE * s.slow &&
    s.sinceOnset >= ONSET_GAP
  ) {
    s.armed = false;
    s.sinceOnset = 0;
    s.flash = 1;
    s.rattle = 1;
  }

  // Typing.
  const rate = clamp01(finiteOr(input.typingRate, 0));
  s.typing = chase(s.typing, rate, rate > s.typing ? TYPING_RISE_TC : TYPING_FALL_TC, dt);
  if (s.typing < 1e-4 && rate === 0) s.typing = 0;
  s.typePhase += dt * TAU * lerp(TYPING_HZ[0], TYPING_HZ[1], s.typing);
  if (s.typePhase > 1e5) s.typePhase -= 1e5 - (1e5 % TAU);

  // Idle life: candle flicker, breathing, blink, ambient glitch.
  s.flicker =
    0.55 * valueNoise(t * 7.3, s.seed, 22) +
    0.3 * valueNoise(t * 2.9 + 40, s.seed, 23) +
    0.15 * valueNoise(t * 17, s.seed, 24);
  s.breath = 0.5 + 0.5 * Math.sin((t / 6.5) * TAU + rand4(0, 0, s.seed, 25) * TAU);
  if (t >= s.blinkAt + BLINK_LEN) {
    s.blinkIdx++;
    s.blinkAt = t + lerp(BLINK_GAP[0], BLINK_GAP[1], rand4(s.blinkIdx, 0, s.seed, 26));
  }
  s.blink = t >= s.blinkAt ? Math.sin(((t - s.blinkAt) / BLINK_LEN) * Math.PI) : 0;
  if (t >= s.ambNext) {
    s.ambIdx++;
    s.ambStart = t;
    s.ambEnd = t + lerp(AMBIENT_LEN[0], AMBIENT_LEN[1], rand4(s.ambIdx, 0, s.seed, 27));
    s.ambNext = s.ambEnd + lerp(AMBIENT_GAP[0], AMBIENT_GAP[1], rand4(s.ambIdx, 1, s.seed, 27));
  }

  // The moving part.
  const jm = cfg.jawMax;
  const ct = s.sinceClick;
  if (cfg.kind === 'skull') {
    let drop = 0;
    if (ct < CHATTER_LEN) {
      const attack = smoothstep(0, CHATTER_ATTACK, ct);
      drop =
        jm *
        attack *
        Math.exp(-Math.max(0, ct - CHATTER_ATTACK) / CHATTER_TC) *
        (0.5 + 0.5 * Math.cos(TAU * CHATTER_HZ * (ct - CHATTER_ATTACK)));
    }
    const typed = jm * 0.5 * s.typing * (0.5 + 0.5 * Math.sin(s.typePhase));
    const rattled = jm * 0.4 * s.rattle * (0.5 + 0.5 * Math.sin(t * TAU * 24));
    s.jaw = Math.min(jm, Math.max(drop, typed, rattled));
  } else {
    s.jaw = jm * s.typing * (0.45 + 0.55 * (0.5 + 0.5 * Math.sin(s.typePhase * 0.5)));
  }
}
