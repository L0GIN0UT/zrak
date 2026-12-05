import { AUDIO_BANDS, type ThemeInput } from '../types';
import { TAU, clamp, clamp01, finiteOr, hash4, lerp, rand4, smoothstep } from '../math';
import type { HeadConfig } from './config';
import { MAX_IMPACTS, createCrackField, startCrack, stepCrack, type CrackField } from './crack';
import type { HeadModel } from './model';
import { buildMatrix, lightInModel, transformPoints } from './pose';
import type { HeadCache } from './render';

// --- tuning -----------------------------------------------------------------------------------
/** Natural frequency (rad/s) of the critically damped head follower (settles in about 0.2 s). */
export const FOLLOW_OMEGA = 28;
/** Pointer values are clamped to this range (the cursor may be far outside the surface). */
export const POINTER_LIMIT = 1.25;
/** Skull: largest turn toward the cursor (yaw 35 degrees, pitch 20 degrees). */
export const YAW_MAX = 0.61;
export const PITCH_MAX = 0.35;
/** Skull: how far out the cursor must be before the head sways on its own, and the sway. */
const AWAY_FROM = 1.0;
const AWAY_TO = 1.22;
const SWAY_YAW = 0.32;
const SWAY_PITCH = 0.09;
/**
 * Statue: the turntable turns one way at `TURN_RATE` through the back and slows to `TURN_FRONT` of
 * that through the front, so the face is on screen most of the time.
 */
export const TURN_RATE = TAU / 6;
export const TURN_FRONT = 0.28;
const FRONT_FROM = 0.95;
const FRONT_TO = 2.2;
const STOP_FOR = 0.07;
const RESUME_BY = 0.75;
const JOLT_V = 1.8;
const JOLT_OMEGA = 36;
const JOLT_ZETA = 0.18;
/** Statue: extra speed with typing (share of the base) and extra spin of a sound onset (rad/s). */
const TYPING_SPIN = 1.1;
const ONSET_SPIN = 0.55;
const SPIN_TC = 0.35;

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
/** Design surface half size in rows (168 x 74 cells at aspect 0.7), to place a click on the head. */
const HALF_W = 58.8;
const HALF_H = 37;

export interface HeadState {
  readonly cfg: HeadConfig;
  readonly model: HeadModel;
  readonly seed: number;
  time: number;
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
  /** Statue: shake of a hit and its rate; extra spin of a sound onset. */
  jolt: number;
  joltV: number;
  spin: number;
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
    spin: 0,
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
    m: new Float64Array(9),
    vx: new Float32Array(n),
    vy: new Float32Array(n),
    vz: new Float32Array(n),
    wz: new Float32Array(n),
    wl: new Float32Array(n),
    lm: new Float64Array(3),
    crack: createCrackField(cfg.kind === 'statue' ? n : 0),
    cache: null,
  };
  s.ambNext = lerp(AMBIENT_GAP[0], AMBIENT_GAP[1], rand4(0, 0, s.seed, 21)) * 0.6;
  if (cfg.kind === 'statue') s.yaw = (rand4(0, 0, s.seed, 28) - 0.5) * 0.3;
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
const SPRING = new Float64Array(2);
/** Pupils: spring rate (faster than the head), reach in rows and how far past the head's own turn they look. */
export const EYE_OMEGA = 60;
export const EYE_REACH_X = 4.4;
export const EYE_REACH_Y = 3.0;
const EYE_LEAD = 1.7;
const EYE_GAIN = 11;
const SACCADE_GAP: readonly [number, number] = [0.5, 2.1];
const SACCADE_SIZE = 1.1;
const FLARE_TIME = 0.45;

/** Statue: the visible point nearest to the cursor; the cracks start there. Writes `PICK`. */
const PICK = new Float64Array(3);
function pickPoint(s: HeadState): void {
  const wantX = s.tx * HALF_W;
  const wantY = -s.ty * HALF_H;
  const md = s.model;
  let best = 1e18;
  let bi = 0;
  for (let i = 0; i < md.n; i++) {
    if ((s.wz[i] as number) < 0.3) continue;
    const dx = (s.vx[i] as number) - wantX;
    const dy = (s.vy[i] as number) - wantY;
    const d = dx * dx + dy * dy - 0.05 * (s.vz[i] as number);
    if (d < best) {
      best = d;
      bi = i;
    }
  }
  PICK[0] = md.px[bi] as number;
  PICK[1] = md.py[bi] as number;
  PICK[2] = md.pz[bi] as number;
}

function onClick(s: HeadState): void {
  s.sinceClick = 0;
  s.clickCount++;
  s.burstSeed = hash4(s.clickCount, 0, s.seed, 30);
  if (s.cfg.kind === 'statue') {
    s.joltV = JOLT_V * (s.clickCount % 2 === 0 ? -1 : 1);
    buildMatrix(s);
    lightInModel(s, 0, 0, 1);
    transformPoints(s);
    pickPoint(s);
    startCrack(
      s.crack,
      s.model,
      (s.clickCount - 1) % MAX_IMPACTS,
      hash4(s.clickCount, 1, s.seed, 31),
      s.time,
      PICK[0] as number,
      PICK[1] as number,
      PICK[2] as number,
    );
  }
}

export function updateHead(s: HeadState, input: ThemeInput, dt: number): void {
  const cfg = s.cfg;
  s.time += dt;
  const t = s.time;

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
    s.spin += ONSET_SPIN;
  }
  s.spin *= Math.exp(-dt / SPIN_TC);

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
    // The turntable: a turn that stops dead on a hit, shakes, and eases back up; slow in front.
    const resume = ct < STOP_FOR ? 0 : smoothstep(STOP_FOR, RESUME_BY, ct);
    const wrapped = Math.abs(s.yaw - TAU * Math.round(s.yaw / TAU));
    const speed = lerp(TURN_FRONT, 1, smoothstep(FRONT_FROM, FRONT_TO, wrapped));
    const rateNow = TURN_RATE * speed * (1 + TYPING_SPIN * s.typing) * resume + s.spin;
    s.yaw += rateNow * dt;
    if (s.yaw > 1e4) s.yaw -= TAU * Math.floor(s.yaw / TAU);
    stepCrack(s.crack, s.model);
    let live = false;
    for (let k = 0; k < MAX_IMPACTS; k++) {
      const t0 = s.crack.t0[k] as number;
      if (t0 < 0) continue;
      if (t + 0 - t0 > CRACK_HOLD + CRACK_HEAL + 0.3) s.crack.t0[k] = -1;
      else live = true;
    }
    s.crack.live = live;
    const a = -JOLT_OMEGA * JOLT_OMEGA * s.jolt - 2 * JOLT_ZETA * JOLT_OMEGA * s.joltV;
    s.joltV += a * dt;
    s.jolt += s.joltV * dt;
    const ph = rand4(0, 0, s.seed, 29) * TAU;
    s.pitch = 0.045 * Math.sin((t / 17) * TAU + ph) + 0.02 * Math.sin((t / 7.3) * TAU + ph * 2);
    s.roll = 0.022 * Math.sin((t / 23) * TAU + ph * 3);
    s.jawAngle = 0;
  } else {
    // The skull looks at the cursor; with the cursor far away it sways by itself.
    const away = smoothstep(AWAY_FROM, AWAY_TO, Math.max(Math.abs(s.tx), Math.abs(s.ty)));
    const swayYaw = SWAY_YAW * Math.sin((t / 9) * TAU) + 0.1 * Math.sin((t / 3.7) * TAU + 1.1);
    const swayPitch = SWAY_PITCH * Math.sin((t / 12.5) * TAU + 0.6);
    const drift = 0.025 * Math.sin((t / 5.3) * TAU) + 0.012 * s.flicker;
    const goalYaw = lerp(clamp(s.tx, -1, 1) * YAW_MAX, swayYaw, away) + drift;
    const goalPitch = lerp(clamp(s.ty, -1, 1) * PITCH_MAX, swayPitch, away) + 0.4 * drift;
    spring(s.yaw, s.yawV, goalYaw, FOLLOW_OMEGA, dt, SPRING);
    s.yaw = SPRING[0] as number;
    s.yawV = SPRING[1] as number;
    spring(s.pitch, s.pitchV, goalPitch, FOLLOW_OMEGA, dt, SPRING);
    s.pitch = SPRING[0] as number;
    s.pitchV = SPRING[1] as number;
    s.roll = 0.5 * s.yawV * 0.02;
    const jm = cfg.jawMax;
    let drop = 0;
    if (ct < CHATTER_LEN) {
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
    s.jawAngle = Math.min(jm, Math.max(drop, typed, rattled));

    // Pupils: the eyes lead the head. They look at the cursor, minus what the head already covers.
    if (t >= s.sacNext) {
      s.sacIdx++;
      s.sacX = (rand4(s.sacIdx, 0, s.seed, 90) - 0.5) * 2 * SACCADE_SIZE;
      s.sacY = (rand4(s.sacIdx, 1, s.seed, 90) - 0.5) * 2 * SACCADE_SIZE * 0.6;
      s.sacNext = t + lerp(SACCADE_GAP[0], SACCADE_GAP[1], rand4(s.sacIdx, 2, s.seed, 91));
    }
    const lookX = clamp(s.tx, -POINTER_LIMIT, POINTER_LIMIT) * YAW_MAX * EYE_LEAD;
    const lookY = -clamp(s.ty, -POINTER_LIMIT, POINTER_LIMIT) * PITCH_MAX * EYE_LEAD;
    const goalX = clamp((lookX - s.yaw) * EYE_GAIN + s.sacX, -EYE_REACH_X, EYE_REACH_X);
    const goalY = clamp((lookY + s.pitch) * EYE_GAIN + s.sacY, -EYE_REACH_Y, EYE_REACH_Y);
    spring(s.eyeX, s.eyeVX, away > 0.5 ? s.sacX : goalX, EYE_OMEGA, dt, SPRING);
    s.eyeX = SPRING[0] as number;
    s.eyeVX = SPRING[1] as number;
    spring(s.eyeY, s.eyeVY, away > 0.5 ? s.sacY : goalY, EYE_OMEGA, dt, SPRING);
    s.eyeY = SPRING[0] as number;
    s.eyeVY = SPRING[1] as number;
    const near = 1 - smoothstep(0.1, 0.7, Math.hypot(s.tx, s.ty));
    const flare = ct < FLARE_TIME ? Math.exp(-ct / (FLARE_TIME * 0.35)) : 0;
    s.eyeSize = 1 - 0.18 * near * (1 - away) + 0.7 * flare;
  }
  buildMatrix(s);
}
