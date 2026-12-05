import type { ThemeInput } from '../types';
import { rand4 } from '../math';
import { createMood, stepMood, type Mood } from '../common/mood';
import { CH } from './channels';
import { EYE_CHARSET, buildTables, copySpokes, type EyeTables } from './tables';
import * as K from './constants';

// Module-local copies of the tiny helpers of `../math` (the same code): the per-step functions are
// small and hot, and a helper imported from another module is called through an accessor under the
// test transform (no inlining, boxed numbers).
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const finiteOr = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** `overdrive` is the hard event of a click on the eye (12 frames). */
export type EyePhase = 'calm' | 'blink' | 'burst' | 'overdrive';

/** Everything the eye simulates, plus caches that render fills (so render allocates nothing). */
export interface EyeState {
  readonly seed: number;
  primed: boolean;
  clicks: number;
  /** One click that arrived while a phase could not take it; consumed when the phase allows. */
  pendingClick: boolean;
  /** Pointer (surface units) at the pending click. */
  pendingX: number;
  pendingY: number;
  /** Idle micro-saccade: current offset of the gaze target (radians), countdown and counter. */
  sacYaw: number;
  sacPitch: number;
  sacTimer: number;
  sacCount: number;
  // gaze (radians): critically damped follow of the pointer
  yaw: number;
  pitch: number;
  yawVel: number;
  pitchVel: number;
  /** Gaze the spring follows this step (radians): the pointer's angles plus the idle saccade. */
  goalYaw: number;
  goalPitch: number;
  /** 0..1 eased closeness of the pointer to the pupil. */
  threat: number;
  /** Pupil scale, 1 = `PUPIL_R` rows radius. */
  pupil: number;
  /**
   * Hooks for themes that react to more than the pointer; both are neutral by default (the crimson
   * eye never moves them). `gazePull` 0..1 = how far the gaze target is drawn toward a point below
   * the centre; `pupilGain` multiplies the pupil the threat asks for.
   */
  gazePull: number;
  pupilGain: number;
  /** True while the pupil re-dilates linearly after a hard click. */
  redilating: boolean;
  /** Lid opening, 1 = rest aperture, 0 = closed. */
  lidOpen: number;
  /** Rows the upper lid sits low after a hard click. */
  lidDrop: number;
  /** 0..1 pink of the whole iris (clicks). */
  flush: number;
  phase: EyePhase;
  phaseTime: number;
  sinceBlink: number;
  nextBlink: number;
  blinkCount: number;
  burstCount: number;
  burstSeed: number;
  // seeded per-spoke tables (static for the life of the state)
  readonly spokeJitter: Float32Array;
  /** Reach at rest and at full threat (0 at the inner radius, 1 at the limbal ring). */
  readonly spokeLength: Float32Array;
  readonly spokeTip: Float32Array;
  readonly spokeWidth: Float32Array;
  readonly spokeCurve: Float32Array;
  readonly spokeStart: Float32Array;
  /** Tone strength of each spoke (0..1 share of the saturation). */
  readonly spokeTone: Float32Array;
  spokePhase: number;
  /** Eased time of day and PC load (neutral without the optional inputs). */
  readonly mood: Mood;
  /** Clock of the pupil tremor (s); runs only while the load is high. */
  tremorT: number;
  /** Static per-surface tables, built by the first render (and again when the surface changes). */
  tables: EyeTables | null;
}

/** The seeded per-spoke tables of one eye. */
type SpokeTables = Pick<
  EyeState,
  | 'spokeJitter'
  | 'spokeLength'
  | 'spokeTip'
  | 'spokeWidth'
  | 'spokeCurve'
  | 'spokeStart'
  | 'spokeTone'
>;

/**
 * Seeded spoke tables. The rank of a spoke's random score decides its class at rest: a few reach
 * the ring, some are long, the rest stay short.
 */
function makeSpokes(sd: number): SpokeTables {
  const n = K.SPOKES;
  const jitter = new Float32Array(n);
  const length = new Float32Array(n);
  const tip = new Float32Array(n);
  const width = new Float32Array(n);
  const curve = new Float32Array(n);
  const start = new Float32Array(n);
  const tone = new Float32Array(n);
  const [restLo, restHi] = K.SPOKE_REACH_REST;
  const [longLo, longHi] = K.SPOKE_REACH_LONG;
  const [ringLo, ringHi] = K.SPOKE_REACH_RING;
  const [tipLo, tipHi] = K.SPOKE_REACH_THREAT;
  const [widthLo, widthHi] = K.SPOKE_WIDTH_RANGE;
  const [startLo, startHi] = K.SPOKE_START;
  const [toneLo, toneHi] = K.SPOKE_TONE_RANGE;
  const score = new Float32Array(n);
  for (let k = 0; k < n; k++) score[k] = rand4(k, 0, sd, CH.SPOKE_LONG);
  for (let k = 0; k < n; k++) {
    let rank = 0;
    for (let j = 0; j < n; j++) if ((score[j] as number) < (score[k] as number)) rank++;
    const u = rand4(k, 0, sd, CH.SPOKE_LENGTH);
    length[k] =
      rank < K.SPOKE_RING_COUNT
        ? lerp(ringLo, ringHi, u)
        : rank < K.SPOKE_RING_COUNT + K.SPOKE_LONG_COUNT
          ? lerp(longLo, longHi, u)
          : lerp(restLo, restHi, u);
    tip[k] = Math.max(length[k] as number, lerp(tipLo, tipHi, rand4(k, 1, sd, CH.SPOKE_TIP)));
    jitter[k] = (rand4(k, 0, sd, CH.SPOKE_JITTER) - 0.5) * 2 * K.SPOKE_JITTER;
    width[k] = lerp(widthLo, widthHi, rand4(k, 0, sd, CH.SPOKE_WIDTH));
    curve[k] = (rand4(k, 0, sd, CH.SPOKE_CURVE) - 0.5) * 2 * K.SPOKE_CURVE;
    start[k] =
      rand4(k, 0, sd, CH.SPOKE_DETACHED) < K.SPOKE_START_SHARE
        ? lerp(startLo, startHi, rand4(k, 0, sd, CH.SPOKE_START))
        : 0;
    tone[k] = lerp(toneLo, toneHi, rand4(k, 0, sd, CH.SPOKE_TONE));
  }
  return {
    spokeJitter: jitter,
    spokeLength: length,
    spokeTip: tip,
    spokeWidth: width,
    spokeCurve: curve,
    spokeStart: start,
    spokeTone: tone,
  };
}

export function createEye(seed: number): EyeState {
  const sd = Math.trunc(finiteOr(seed, 0)) | 0;
  const s: EyeState = {
    seed: sd,
    primed: false,
    clicks: 0,
    pendingClick: false,
    pendingX: 0,
    pendingY: 0,
    sacYaw: 0,
    sacPitch: 0,
    sacTimer: lerp(K.SACCADE_GAP[0], K.SACCADE_GAP[1], rand4(sd, 0, 0, CH.SACCADE_GAP)),
    sacCount: 1,
    yaw: 0,
    pitch: 0,
    yawVel: 0,
    pitchVel: 0,
    goalYaw: 0,
    goalPitch: 0,
    threat: 0,
    pupil: K.PUPIL_FAR,
    gazePull: 0,
    pupilGain: 1,
    redilating: false,
    lidOpen: 1,
    lidDrop: 0,
    flush: 0,
    phase: 'calm',
    phaseTime: 0,
    sinceBlink: 0,
    nextBlink: blinkInterval(sd, 0),
    blinkCount: 1,
    burstCount: 0,
    burstSeed: 0,
    ...makeSpokes(sd),
    spokePhase: rand4(sd, 5, 0, CH.SPOKE_PHASE) * K.SPOKES,
    // The tables of the theme's own grid are built here, so the first frame does not pay for them.
    mood: createMood(),
    tremorT: 0,
    tables: buildTables(sd, K.GRID.cols, K.GRID.rows, EYE_CHARSET.length),
  };
  if (s.tables !== null) copySpokes(s.tables, s);
  return s;
}

/** Seconds from one idle blink to the next (4-7 s, seeded). */
function blinkInterval(seed: number, count: number): number {
  return lerp(K.BLINK_PERIOD[0], K.BLINK_PERIOD[1], rand4(seed, count, 0, CH.BLINK_JITTER));
}

/** Gaze angles the pointer asks for (pointer clamped to the surface edge) plus the idle saccade. */
function gazeTarget(input: ThemeInput, s: EyeState): void {
  let yaw = clamp(finiteOr(input.pointerX, 0), -1, 1) * K.YAW_MAX;
  const py = clamp(finiteOr(input.pointerY, 0), -1, 1);
  let pitch = py * (py < 0 ? K.PITCH_UP : K.PITCH_DOWN);
  if (s.gazePull > 0) {
    yaw = lerp(yaw, 0, s.gazePull);
    pitch = lerp(pitch, K.PITCH_DOWN * K.GAZE_PULL_DOWN, s.gazePull);
  }
  s.goalYaw = yaw + s.sacYaw;
  s.goalPitch = pitch + s.sacPitch;
}

/** Pupil centre relative to the eye centre, in rows (x right, y down). */
export function pupilOffsetX(yaw: number, pitch: number): number {
  return K.SPHERE_R * Math.sin(yaw) * Math.cos(pitch);
}
export function pupilOffsetY(pitch: number): number {
  return K.SPHERE_R * Math.sin(pitch) + K.PUPIL_DROP;
}

/** Where the iris sits and how it is foreshortened, in rows (x right, y down) from the eye centre. */
export interface IrisFrame {
  ix: number;
  iy: number;
  /** Horizontal and vertical scale of the iris and pupil ellipses (1 = facing the viewer). */
  sx: number;
  sy: number;
}

/** The iris centre trails the pupil a little; both foreshorten softly with the gaze angle. */
export function irisFrameInto(out: IrisFrame, yaw: number, pitch: number): IrisFrame {
  out.ix = K.IRIS_FOLLOW * pupilOffsetX(yaw, pitch);
  out.iy = K.IRIS_FOLLOW * pupilOffsetY(pitch);
  out.sx = Math.cos(yaw * K.FORESHORTEN);
  out.sy = Math.cos(pitch * K.FORESHORTEN);
  return out;
}

/** First-order ease toward `goal` with separate rise and fall time constants. */
function chase(value: number, goal: number, tcUp: number, tcDown: number, dt: number): number {
  const tc = goal > value ? tcUp : tcDown;
  return value + (goal - value) * (1 - Math.exp(-dt / tc));
}

/** Threat the pointer asks for: eased closeness to the pupil, 1 at the pupil, 0 at the reach. */
function threatTarget(input: ThemeInput, s: EyeState): number {
  const halfW = (K.GRID.cols * K.CELL_ASPECT) / 2;
  const halfH = K.GRID.rows / 2;
  const px = clamp(finiteOr(input.pointerX, 0), -3, 3) * halfW;
  const py = clamp(finiteOr(input.pointerY, 0), -3, 3) * halfH;
  const eyeY = K.GRID.rows * K.CENTRE_ROW - halfH; // eye centre relative to the surface centre
  const dx = px - pupilOffsetX(s.yaw, s.pitch);
  const dy = (py - (eyeY + pupilOffsetY(s.pitch))) * K.THREAT_VERTICAL;
  const d = Math.sqrt(dx * dx + dy * dy);
  const closeness = clamp01(1 - Math.max(0, d - K.THREAT_NEAR) / (K.THREAT_REACH - K.THREAT_NEAR));
  return smoothstep(0, 1, closeness);
}

/** Frame index of a time within a phase (30 fps frames, tolerant of float error). */
export const frameOf = (phaseTime: number): number => Math.floor(phaseTime * 30 + 1e-6);

/** Lid opening for the current phase. */
function lidFor(phase: EyePhase, u: number): number {
  switch (phase) {
    case 'blink': {
      if (u < K.BLINK_CLOSE) return 1 - smoothstep(0, 1, u / K.BLINK_CLOSE);
      if (u < K.BLINK_CLOSE + K.BLINK_CLOSED) return 0;
      return smoothstep(0, 1, (u - K.BLINK_CLOSE - K.BLINK_CLOSED) / K.BLINK_OPEN);
    }
    case 'overdrive': {
      const f = frameOf(u);
      return f === 0 ? K.HARD_FIRST_LID : f < K.HARD_SHUT_FRAMES ? 0 : 1;
    }
    default:
      return 1;
  }
}

function enter(s: EyeState, phase: EyePhase): void {
  s.phase = phase;
  s.phaseTime = 0;
}

function startBlink(s: EyeState): void {
  enter(s, 'blink');
  s.sinceBlink = 0;
  s.nextBlink = blinkInterval(s.seed, s.blinkCount++);
}

function startBurst(s: EyeState): void {
  enter(s, 'burst');
  s.burstSeed = (rand4(s.seed, ++s.burstCount, 0, CH.BURST_SEED) * 0x7fffffff) | 0;
}

function startHard(s: EyeState): void {
  enter(s, 'overdrive');
  s.burstSeed = (rand4(s.seed, ++s.burstCount, 0, CH.OVERDRIVE_SEED) * 0x7fffffff) | 0;
  s.redilating = true;
  s.pupil = K.PUPIL_CLICK;
}

/** Idle micro-saccade: a new tiny gaze offset every 0.6-1.4 s (the spring below eases into it). */
function stepSaccade(s: EyeState, dt: number): void {
  s.sacTimer -= dt;
  if (s.sacTimer > 0) return;
  const n = s.sacCount++;
  s.sacYaw = (rand4(s.seed, n, 1, CH.SACCADE) - 0.5) * 2 * K.SACCADE_YAW;
  s.sacPitch = (rand4(s.seed, n, 2, CH.SACCADE) - 0.5) * 2 * K.SACCADE_PITCH;
  s.sacTimer += lerp(K.SACCADE_GAP[0], K.SACCADE_GAP[1], rand4(s.seed, n, 3, CH.SACCADE_GAP));
}

/**
 * Gaze: exact critically damped spring (no overshoot, no idle jitter). It keeps following the
 * pointer through every event.
 */
function stepGaze(s: EyeState, dt: number): void {
  const w = K.GAZE_OMEGA;
  const e = Math.exp(-w * dt);
  const jx = s.yawVel + w * (s.yaw - s.goalYaw);
  s.yaw = s.goalYaw + (s.yaw - s.goalYaw + jx * dt) * e;
  s.yawVel = (s.yawVel - w * jx * dt) * e;
  const jy = s.pitchVel + w * (s.pitch - s.goalPitch);
  s.pitch = s.goalPitch + (s.pitch - s.goalPitch + jy * dt) * e;
  s.pitchVel = (s.pitchVel - w * jy * dt) * e;
}

/** Ends the running blink, burst or hard event once its length has passed. */
function stepPhaseEnd(s: EyeState): void {
  const eps = 1e-9;
  switch (s.phase) {
    case 'blink':
      if (s.phaseTime >= K.BLINK_TOTAL - eps) enter(s, 'calm');
      break;
    case 'burst':
      if (s.phaseTime >= K.BURST_TOTAL - eps) enter(s, 'calm');
      break;
    case 'overdrive':
      if (s.phaseTime >= K.HARD_TOTAL - eps) enter(s, 'calm');
      break;
    default:
      break;
  }
}

/** Latches a click edge, starts the burst or hard event it asks for, and the idle blink. */
function stepEvents(s: EyeState, input: ThemeInput): void {
  // A click is an edge of the monotonically increasing press count.
  const clicks = Math.max(0, finiteOr(input.clicks, 0));
  if (clicks > s.clicks) {
    s.pendingClick = true;
    s.pendingX = clamp(finiteOr(input.pointerX, 0), -1.5, 1.5);
    s.pendingY = clamp(finiteOr(input.pointerY, 0), -1.5, 1.5);
  }
  s.clicks = clicks;
  // A click during a blink or a hard event is latched (one at most) and served as soon as the
  // phase is over; a click during a short burst restarts it.
  if (s.pendingClick && (s.phase === 'calm' || s.phase === 'burst')) {
    s.pendingClick = false;
    if (s.threat >= K.CLICK_HARD_THREAT) startHard(s);
    else startBurst(s);
  }
  // Idle blinks are clean and never happen while the pointer is on the eye.
  if (s.phase === 'calm' && s.sinceBlink >= s.nextBlink && s.threat < K.BLINK_MAX_THREAT) {
    startBlink(s);
  }
}

/** Pupil: contracts with threat; a hard click drops it and it re-dilates linearly. */
function stepPupil(s: EyeState, dt: number, hard: boolean, fi: number): void {
  let goalPupil = lerp(K.PUPIL_FAR, K.PUPIL_NEAR, s.threat);
  if (s.pupilGain !== 1) goalPupil *= s.pupilGain;
  if (s.phase === 'burst') {
    goalPupil -= K.PUPIL_BURST_DIP * Math.sin((Math.PI * s.phaseTime) / K.BURST_TOTAL);
  }
  if (s.redilating) {
    if (hard && fi < K.HARD_SHUT_FRAMES) {
      s.pupil = K.PUPIL_CLICK;
    } else {
      s.pupil = Math.min(goalPupil, s.pupil + K.PUPIL_REDILATE * dt);
      if (s.pupil >= goalPupil - 1e-6) s.redilating = false;
    }
  } else {
    s.pupil = chase(s.pupil, goalPupil, K.PUPIL_TC, K.PUPIL_TC, dt);
  }
}

/** A usable simulation step: finite and positive. Anything else leaves the state untouched. */
export const validStep = (dt: number): boolean => dt > 0 && dt < Infinity;

export function updateEye(s: EyeState, input: ThemeInput, dt: number): void {
  if (!validStep(dt)) return;
  stepMood(s.mood, input, dt);
  if (s.mood.load > K.TREMOR_FROM) s.tremorT += dt;
  stepSaccade(s, dt);
  gazeTarget(input, s);

  if (!s.primed) {
    // The first call snaps to the input so a parked pointer does not cause an intro swing.
    s.primed = true;
    s.clicks = Math.max(0, finiteOr(input.clicks, 0));
    s.yaw = s.goalYaw;
    s.pitch = s.goalPitch;
    s.threat = threatTarget(input, s);
    s.pupil = lerp(K.PUPIL_FAR, K.PUPIL_NEAR, s.threat);
  }
  stepGaze(s, dt);

  s.sinceBlink += dt;
  s.phaseTime += dt;
  stepPhaseEnd(s);
  stepEvents(s, input);

  const hard = s.phase === 'overdrive';
  const fi = frameOf(s.phaseTime);

  // Threat: pinned at the maximum for the whole hard event, then back to the pointer's closeness.
  const goalThreat = hard ? 1 : threatTarget(input, s);
  s.threat = chase(s.threat, goalThreat, K.THREAT_RISE_TC, K.THREAT_FALL_TC, dt);
  stepPupil(s, dt, hard, fi);

  // Lids and the pink of the iris.
  s.lidOpen = lidFor(s.phase, s.phaseTime);
  s.lidDrop =
    hard && fi >= K.HARD_SHUT_FRAMES
      ? K.LID_DROP * clamp01(1 - (s.phaseTime - K.HARD_SHUT_FRAMES / 30) / (K.LID_DROP_FRAMES / 30))
      : 0;
  s.flush = hard ? 1 : s.phase === 'burst' ? K.BURST_FLUSH : 0;
}

export interface EyeReadout {
  yaw: number;
  pitch: number;
  pupil: number;
  lidOpen: number;
  threat: number;
  state: EyePhase;
}

export function eyeReadout(s: EyeState): EyeReadout {
  return {
    yaw: s.yaw,
    pitch: s.pitch,
    pupil: s.pupil,
    lidOpen: s.lidOpen,
    threat: s.threat,
    state: s.phase,
  };
}

const signed = (v: number): string => (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(2);

/** `yaw=+0.41 pitch=-0.03 | pupil=1.06 | threat=0.32 | calm` */
export function formatEyeReadout(s: EyeState): string {
  return (
    `yaw=${signed(s.yaw)} pitch=${signed(s.pitch)} | pupil=${s.pupil.toFixed(2)} | ` +
    `threat=${s.threat.toFixed(2)} | ${s.phase}`
  );
}
