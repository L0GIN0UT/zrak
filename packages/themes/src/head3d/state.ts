import { AUDIO_BANDS, type ThemeInput } from '../types';
import { createMood, stepMood, type Mood } from '../common/mood';
import { TAU, clamp, clamp01, finiteOr, hash4, lerp, rand4, smoothstep } from '../math';
import type { HeadConfig } from './config';
import { MAX_IMPACTS, createCrackField, startCrack, stepCrack, type CrackField } from './crack';
import type { HeadModel } from './model';
import { buildMatrix } from './pose';
import type { HeadCache } from './render';

// --- tuning -----------------------------------------------------------------------------------
/** Pointer values are clamped to this range (the cursor may be far outside the surface). */
export const POINTER_LIMIT = 1.25;
/** How far out the cursor must be before the head sways on its own. */
const AWAY_FROM = 1.0;
const AWAY_TO = 1.22;
/** Statue: the shake of a hit. */
const JOLT_V = 1.8;
const JOLT_OMEGA = 36;
const JOLT_ZETA = 0.18;

/** Rare ambient glitch: gap and length ranges (s). */
const AMBIENT_GAP: readonly [number, number] = [3.2, 8.5];
const AMBIENT_LEN: readonly [number, number] = [0.14, 0.36];
/** Seconds of a click burst (the glitch levels fall to 0 inside it). */
export const BURST_LEN = 0.55;

/** Skull jaw: click chatter frequency (Hz), decay time (s), attack (s) and length. */
const CHATTER_HZ = 7.5;
const CHATTER_TC = 0.6;
const CHATTER_ATTACK = 0.05;
const CHATTER_HOLD = 0.2;
const CHATTER_LEN = 1.6;
/** Statue cracks: front speed (rows/s), hold before healing, healing time (s). */
export const CRACK_SPEED = 55;
export const CRACK_HOLD = 2.5;
export const CRACK_HEAL = 7;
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
/** PC load 1: background clock speed-up per kind, and the jaw tremor (share of the largest opening). */
const LOAD_BG_SKULL = 1.1;
const LOAD_BG_STATUE = 0.7;
const LOAD_JAW = 0.05;
/** Design surface half size in rows (168 x 74 cells at aspect 0.7), to place a click on the head. */
const HALF_W = 58.8;
const HALF_H = 37;

export interface HeadState {
  readonly cfg: HeadConfig;
  readonly model: HeadModel;
  readonly seed: number;
  time: number;
  /** Eased time of day and PC load (neutral when the host gives neither). */
  readonly mood: Mood;
  /** Clock of the slow background life (haze breathing, motes, embers): runs faster under load. */
  bgTime: number;
  primed: boolean;
  /** Raw clamped pointer of this step. */
  tx: number;
  ty: number;
  /** Head angles (radians): eased yaw / pitch (skull) or the turntable angle (statue), their rates. */
  yaw: number;
  yawV: number;
  pitch: number;
  pitchV: number;
  roll: number;
  /** Statue: shake of a hit and its rate. */
  jolt: number;
  joltV: number;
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
  /** Ambient glitch event schedule. */
  ambIdx: number;
  ambStart: number;
  ambEnd: number;
  ambNext: number;
  /** Jaw opening (radians). */
  jawAngle: number;
  /** Skull pupils: eased offset inside the sockets (model rows), rate, saccade goal and schedule. */
  eyeX: number;
  eyeY: number;
  eyeVX: number;
  eyeVY: number;
  sacX: number;
  sacY: number;
  sacIdx: number;
  sacNext: number;
  /** Pupil size factor (contracts near the cursor, flares on a click). */
  eyeSize: number;
  /** Eye glow blink (0..1 of closed) and its schedule. */
  blink: number;
  blinkStart: number;
  blinkNext: number;
  blinkIdx: number;
  /** Rotation matrix of the current pose (row-major 3 x 3). */
  readonly m: Float64Array;
  /** View space positions / normals of every point (written by `transformPoints`). */
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly vz: Float32Array;
  /** z of the view normal and dot of the normal with the light, per point. */
  readonly wz: Float32Array;
  readonly wl: Float32Array;
  /** The light direction in model space for the current pose. */
  readonly lm: Float64Array;
  /** Statue: the cracks of the last click, in model coordinates. */
  readonly crack: CrackField;
  /** Scratch of the state machine (per instance): spring output, click pick. */
  readonly spr: Float64Array;
  readonly pick: Float64Array;
  /** Cosine and sine of the jaw angle of the current pose (set by `transformPoints`). */
  readonly jaw: Float64Array;
  /** Per-surface caches of the renderer. */
  cache: HeadCache | null;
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

export function createHead(cfg: HeadConfig, seed: number): HeadState {
  const model = cfg.model();
  const n = model.n;
  const s: HeadState = {
    cfg,
    model,
    seed: Math.trunc(finiteOr(seed, 0)) >>> 0,
    time: 0,
    mood: createMood(),
    bgTime: 0,
    primed: false,
    tx: 0,
    ty: 0,
    yaw: 0,
    yawV: 0,
    pitch: 0,
    pitchV: 0,
    roll: 0,
    jolt: 0,
    joltV: 0,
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
    ambIdx: 0,
    ambStart: -1,
    ambEnd: -1,
    ambNext: 0,
    jawAngle: 0,
    eyeX: 0,
    eyeY: 0,
    eyeVX: 0,
    eyeVY: 0,
    sacX: 0,
    sacY: 0,
    sacIdx: 0,
    sacNext: 0.8,
    eyeSize: 1,
    blink: 0,
    blinkStart: -1,
    blinkNext: 2.5,
    blinkIdx: 0,
    m: new Float64Array(9),
    vx: new Float32Array(n),
    vy: new Float32Array(n),
    vz: new Float32Array(n),
    wz: new Float32Array(n),
    wl: new Float32Array(n),
    lm: new Float64Array(3),
    spr: new Float64Array(2),
    pick: new Float64Array(3),
    jaw: new Float64Array(2),
    crack: createCrackField(cfg.kind === 'statue' ? n : 0),
    cache: null,
  };
  s.ambNext = lerp(AMBIENT_GAP[0], AMBIENT_GAP[1], rand4(0, 0, s.seed, 21)) * 0.6;
  buildMatrix(s);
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
): void {
  const a = omega * omega * (target - x) - 2 * omega * v;
  const nv = v + a * dt;
  out[0] = x + nv * dt;
  out[1] = nv;
}
/** Pupils: spring rate (faster than the head) and how far past the head's own turn they look. */
export const EYE_OMEGA = 60;
const EYE_LEAD = 1.7;
/** Angle (radians) of remaining gaze offset at which the pupil reaches the edge of its eye. */
const EYE_RANGE = 0.4;
const SACCADE_GAP: readonly [number, number] = [0.5, 2.1];
/** Saccade size as a share of the eye reach. */
const SACCADE_SHARE = 0.25;
/** Seconds of one slow blink of the eye glow. */
const BLINK_LEN = 0.45;
const FLARE_TIME = 0.45;

/**
 * Statue: the visible point nearest to the cursor; the cracks start there. Transforms points on
 * the fly (only what the choice needs) into `s.pick`, so a click costs a fraction of a frame.
 */
function pickPoint(s: HeadState): void {
  const wantX = (s.tx * HALF_W) / s.cfg.scale;
  const wantY = (-s.ty * HALF_H - s.cfg.offsetY) / s.cfg.scale;
  const md = s.model;
  const m = s.m;
  const m0 = m[0] as number;
  const m1 = m[1] as number;
  const m2 = m[2] as number;
  const m3 = m[3] as number;
  const m4 = m[4] as number;
  const m5 = m[5] as number;
  const m6 = m[6] as number;
  const m7 = m[7] as number;
  const m8 = m[8] as number;
  let best = 1e18;
  let bi = 0;
  for (let i = 0; i < md.n; i++) {
    const wz = m6 * (md.nx[i] as number) + m7 * (md.ny[i] as number) + m8 * (md.nz[i] as number);
    if (wz < 0.3) continue;
    const x = md.px[i] as number;
    const y = md.py[i] as number;
    const z = md.pz[i] as number;
    const dx = m0 * x + m1 * y + m2 * z - wantX;
    const dy = m3 * x + m4 * y + m5 * z - wantY;
    const d = dx * dx + dy * dy - 0.05 * (m6 * x + m7 * y + m8 * z);
    if (d < best) {
      best = d;
      bi = i;
    }
  }
  s.pick[0] = md.px[bi] as number;
  s.pick[1] = md.py[bi] as number;
  s.pick[2] = md.pz[bi] as number;
}

function onClick(s: HeadState): void {
  s.sinceClick = 0;
  s.clickCount++;
  s.burstSeed = hash4(s.clickCount, 0, s.seed, 30);
  if (s.cfg.kind === 'statue') {
    s.joltV = JOLT_V * (s.clickCount % 2 === 0 ? -1 : 1);
    pickPoint(s);
    startCrack(
      s.crack,
      (s.clickCount - 1) % MAX_IMPACTS,
      hash4(s.clickCount, 1, s.seed, 31),
      s.time,
      s.pick[0] as number,
      s.pick[1] as number,
      s.pick[2] as number,
    );
  }
}

export function updateHead(s: HeadState, input: ThemeInput, dt: number): void {
  const cfg = s.cfg;
  s.time += dt;
  const t = s.time;
  stepMood(s.mood, input, dt);
  s.bgTime += dt * (1 + (cfg.kind === 'skull' ? LOAD_BG_SKULL : LOAD_BG_STATUE) * s.mood.load);

  // Pointer (raw), clicks.
  s.tx = clamp(finiteOr(input.pointerX, 0), -POINTER_LIMIT, POINTER_LIMIT);
  s.ty = clamp(finiteOr(input.pointerY, 0), -POINTER_LIMIT, POINTER_LIMIT);
  const clicks = finiteOr(input.clicks, 0);
  if (!s.primed) {
    s.primed = true;
    s.clicks = clicks; // clicks that happened before the theme started are not events
    s.slow = s.fast = s.env = bassOf(input);
  }
  s.sinceClick += dt;
  if (clicks > s.clicks) {
    s.clicks = clicks;
    onClick(s);
  } else if (clicks < s.clicks) {
    s.clicks = clicks;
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

  // Idle life: candle flicker, breathing, ambient glitch.
  s.flicker =
    0.55 * valueNoise(t * 7.3, s.seed, 22) +
    0.3 * valueNoise(t * 2.9 + 40, s.seed, 23) +
    0.15 * valueNoise(t * 17, s.seed, 24);
  s.breath = 0.5 + 0.5 * Math.sin((t / 6.5) * TAU + rand4(0, 0, s.seed, 25) * TAU);
  if (t >= s.ambNext) {
    s.ambIdx++;
    s.ambStart = t;
    s.ambEnd = t + lerp(AMBIENT_LEN[0], AMBIENT_LEN[1], rand4(s.ambIdx, 0, s.seed, 27));
    s.ambNext = s.ambEnd + lerp(AMBIENT_GAP[0], AMBIENT_GAP[1], rand4(s.ambIdx, 1, s.seed, 27));
  }

  const ct = s.sinceClick;
  if (cfg.kind === 'statue') {
    stepCrack(s.crack, s.model);
    let live = false;
    for (let k = 0; k < MAX_IMPACTS; k++) {
      const t0 = s.crack.t0[k] as number;
      if (t0 < 0) continue;
      if (t - t0 > CRACK_HOLD + CRACK_HEAL + 0.3) s.crack.t0[k] = -1;
      else live = true;
    }
    s.crack.live = live;
    const a = -JOLT_OMEGA * JOLT_OMEGA * s.jolt - 2 * JOLT_ZETA * JOLT_OMEGA * s.joltV;
    s.joltV += a * dt;
    s.jolt += s.joltV * dt;
  }
  {
    // The head looks at the cursor; with the cursor far away it sways by itself.
    const away = smoothstep(AWAY_FROM, AWAY_TO, Math.max(Math.abs(s.tx), Math.abs(s.ty)));
    const swayYaw =
      cfg.swayYaw * Math.sin((t / 9) * TAU) + 0.3 * cfg.swayYaw * Math.sin((t / 3.7) * TAU + 1.1);
    const swayPitch = cfg.swayPitch * Math.sin((t / 12.5) * TAU + 0.6);
    const drift = 0.025 * Math.sin((t / 5.3) * TAU) + 0.012 * s.flicker;
    const goalYaw = lerp(clamp(s.tx, -1, 1) * cfg.yawMax, swayYaw, away) + drift;
    const goalPitch = lerp(clamp(s.ty, -1, 1) * cfg.pitchMax, swayPitch, away) + 0.4 * drift;
    spring(s.yaw, s.yawV, goalYaw, cfg.omega, dt, s.spr);
    s.yaw = s.spr[0] as number;
    s.yawV = s.spr[1] as number;
    spring(s.pitch, s.pitchV, goalPitch, cfg.omega, dt, s.spr);
    s.pitch = s.spr[0] as number;
    s.pitchV = s.spr[1] as number;
    s.roll = 0.5 * s.yawV * 0.02;
    const jm = cfg.jawMax;
    let drop = 0;
    if (jm > 0 && ct < CHATTER_LEN) {
      // snaps wide open, hangs there for an instant, then chatters while the swing dies away
      const attack = smoothstep(0, CHATTER_ATTACK, ct);
      const since = Math.max(0, ct - CHATTER_HOLD);
      drop =
        jm *
        attack *
        Math.exp(-since / CHATTER_TC) *
        (0.5 + 0.5 * Math.cos(TAU * CHATTER_HZ * since));
    }
    const typed = jm * 0.45 * s.typing * (0.5 + 0.5 * Math.sin(s.typePhase));
    const rattled = jm * 0.35 * s.rattle * (0.5 + 0.5 * Math.sin(t * TAU * 24));
    // a faint tremor of the jaw under a heavy load (none below 0.75)
    const tremor = jm * LOAD_JAW * smoothstep(0.75, 1, s.mood.load) * Math.sin(t * TAU * 19);
    s.jawAngle = Math.min(jm, Math.max(0, Math.max(drop, typed, rattled) + tremor));

    // Pupils: the eyes lead the head. They look at the cursor, minus what the head already covers.
    if (t >= s.sacNext) {
      s.sacIdx++;
      s.sacX = (rand4(s.sacIdx, 0, s.seed, 90) - 0.5) * 2 * SACCADE_SHARE * cfg.eyeReach[0];
      s.sacY = (rand4(s.sacIdx, 1, s.seed, 90) - 0.5) * 2 * SACCADE_SHARE * 0.6 * cfg.eyeReach[1];
      s.sacNext = t + lerp(SACCADE_GAP[0], SACCADE_GAP[1], rand4(s.sacIdx, 2, s.seed, 91));
    }
    const lookX = clamp(s.tx, -POINTER_LIMIT, POINTER_LIMIT) * cfg.yawMax * EYE_LEAD;
    const lookY = -clamp(s.ty, -POINTER_LIMIT, POINTER_LIMIT) * cfg.pitchMax * EYE_LEAD;
    const reachX = cfg.eyeReach[0];
    const reachY = cfg.eyeReach[1];
    const gazeX = clamp((lookX - s.yaw) / EYE_RANGE, -1, 1) * reachX;
    const gazeY = clamp((lookY + s.pitch) / EYE_RANGE, -1, 1) * reachY;
    const goalX = clamp(gazeX + s.sacX, -reachX, reachX);
    const goalY = clamp(gazeY + s.sacY, -reachY, reachY);
    spring(s.eyeX, s.eyeVX, away > 0.5 ? s.sacX : goalX, EYE_OMEGA, dt, s.spr);
    s.eyeX = s.spr[0] as number;
    s.eyeVX = s.spr[1] as number;
    spring(s.eyeY, s.eyeVY, away > 0.5 ? s.sacY : goalY, EYE_OMEGA, dt, s.spr);
    s.eyeY = s.spr[0] as number;
    s.eyeVY = s.spr[1] as number;
    const near = 1 - smoothstep(0.1, 0.7, Math.hypot(s.tx, s.ty));
    const flare = ct < FLARE_TIME ? Math.exp(-ct / (FLARE_TIME * 0.35)) : 0;
    s.eyeSize = 1 - 0.18 * near * (1 - away) + 0.7 * flare;
    // the glow of the eyes blinks slowly now and then (statue)
    if (cfg.blink) {
      if (t >= s.blinkNext) {
        s.blinkStart = t;
        s.blinkIdx++;
        s.blinkNext = t + lerp(3.2, 7.5, rand4(s.blinkIdx, 0, s.seed, 92));
      }
      const bt = (t - s.blinkStart) / BLINK_LEN;
      s.blink = bt >= 0 && bt < 1 ? Math.sin(bt * Math.PI) : 0;
    }
  }
  buildMatrix(s);
}
