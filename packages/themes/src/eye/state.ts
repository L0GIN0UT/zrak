import type { ThemeInput } from '../types';
import { clamp, clamp01, finiteOr, lerp, rand4, smoothstep } from '../math';
import { CH } from './channels';
import type { EyeTables } from './tables';
import * as K from './constants';

export type EyePhase = 'calm' | 'blink' | 'burst' | 'overdrive' | 'squint';

/** Everything the eye simulates, plus caches that render fills (so render allocates nothing). */
export interface EyeState {
  readonly seed: number;
  primed: boolean;
  clicks: number;
  /** One click that arrived while a phase could not take it; consumed when the phase allows. */
  pendingClick: boolean;
  // gaze (radians): critically damped follow of the pointer
  yaw: number;
  pitch: number;
  yawVel: number;
  pitchVel: number;
  /** 0..1 eased closeness of the pointer to the pupil. */
  threat: number;
  /** Pupil scale, 1 = 14 rows radius. */
  pupil: number;
  /** Lid opening, 1 = rest aperture, 0 = closed. */
  lidOpen: number;
  phase: EyePhase;
  phaseTime: number;
  sinceBlink: number;
  nextBlink: number;
  blinkCount: number;
  burstCount: number;
  burstSeed: number;
  // seeded per-spoke tables (static for the life of the state)
  readonly spokeJitter: Float32Array;
  /** Reach at rest and at full threat (0 at the pupil rim, 1 at the limbal ring). */
  readonly spokeLength: Float32Array;
  readonly spokeTip: Float32Array;
  readonly spokeWidth: Float32Array;
  readonly spokeCurve: Float32Array;
  spokePhase: number;
  /** Static per-surface tables, built by the first render (and again when the surface changes). */
  tables: EyeTables | null;
}

export function createEye(seed: number): EyeState {
  const sd = Math.trunc(finiteOr(seed, 0)) | 0;
  const jitter = new Float32Array(K.SPOKES);
  const length = new Float32Array(K.SPOKES);
  const tip = new Float32Array(K.SPOKES);
  const width = new Float32Array(K.SPOKES);
  const curve = new Float32Array(K.SPOKES);
  const [restLo, restHi] = K.SPOKE_REACH_REST;
  const [longLo, longHi] = K.SPOKE_REACH_LONG;
  const [tipLo, tipHi] = K.SPOKE_REACH_THREAT;
  for (let k = 0; k < K.SPOKES; k++) {
    jitter[k] = (rand4(k, 0, sd, CH.SPOKE_JITTER) - 0.5) * 0.4;
    // Most spokes are short at rest; about one in six is much longer.
    const u = rand4(k, 0, sd, CH.SPOKE_LENGTH);
    length[k] =
      rand4(k, 0, sd, CH.SPOKE_LONG) < K.SPOKE_LONG_SHARE
        ? lerp(longLo, longHi, u)
        : lerp(restLo, restHi, u);
    tip[k] = lerp(tipLo, tipHi, rand4(k, 1, sd, CH.SPOKE_TIP));
    width[k] = 0.8 + 0.45 * rand4(k, 0, sd, CH.SPOKE_WIDTH);
    curve[k] = (rand4(k, 0, sd, CH.SPOKE_CURVE) - 0.5) * 0.5;
  }
  return {
    seed: sd,
    primed: false,
    clicks: 0,
    pendingClick: false,
    yaw: 0,
    pitch: 0,
    yawVel: 0,
    pitchVel: 0,
    threat: 0,
    pupil: K.PUPIL_FAR,
    lidOpen: 1,
    phase: 'calm',
    phaseTime: 0,
    sinceBlink: 0,
    nextBlink: blinkInterval(sd, 0),
    blinkCount: 1,
    burstCount: 0,
    burstSeed: 0,
    spokeJitter: jitter,
    spokeLength: length,
    spokeTip: tip,
    spokeWidth: width,
    spokeCurve: curve,
    spokePhase: rand4(sd, 5, 0, CH.SPOKE_PHASE) * K.SPOKES,
    tables: null,
  };
}

function blinkInterval(seed: number, count: number): number {
  return K.BLINK_PERIOD + (rand4(seed, count, 0, CH.BLINK_JITTER) - 0.5) * K.BLINK_JITTER;
}

/** Gaze angles the pointer asks for (pointer clamped to the surface edge). */
function gazeTarget(input: ThemeInput, out: { yaw: number; pitch: number }): void {
  out.yaw = clamp(finiteOr(input.pointerX, 0), -1, 1) * K.YAW_MAX;
  const py = clamp(finiteOr(input.pointerY, 0), -1, 1);
  out.pitch = py * (py < 0 ? K.PITCH_UP : K.PITCH_DOWN);
}

const target = { yaw: 0, pitch: 0 };

/** Pupil centre relative to the eye centre, in rows (x right, y down). */
export function pupilOffsetX(yaw: number, pitch: number): number {
  return K.SPHERE_R * Math.sin(yaw) * Math.cos(pitch);
}
export function pupilOffsetY(pitch: number): number {
  return K.SPHERE_R * Math.sin(pitch);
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
  const dy = py - (eyeY + pupilOffsetY(s.pitch));
  const d = Math.hypot(dx, dy);
  const closeness = clamp01(1 - Math.max(0, d - K.THREAT_NEAR) / (K.THREAT_REACH - K.THREAT_NEAR));
  return smoothstep(0, 1, closeness);
}

/** Lid opening for the current phase. */
function lidFor(phase: EyePhase, u: number): number {
  switch (phase) {
    case 'blink': {
      if (u < K.BLINK_CLOSE) return 1 - smoothstep(0, 1, u / K.BLINK_CLOSE);
      if (u < K.BLINK_CLOSE + K.BLINK_CLOSED) return 0;
      return smoothstep(0, 1, (u - K.BLINK_CLOSE - K.BLINK_CLOSED) / K.BLINK_OPEN);
    }
    case 'overdrive': {
      const frame = Math.floor(u * 30 + 1e-6);
      return frame < K.SLAM_FRAMES.length ? (K.SLAM_FRAMES[frame] ?? K.SQUINT_OPEN) : K.SQUINT_OPEN;
    }
    case 'squint':
      return u < K.SQUINT_HOLD
        ? K.SQUINT_OPEN
        : lerp(K.SQUINT_OPEN, 1, smoothstep(0, 1, (u - K.SQUINT_HOLD) / K.SQUINT_RECOVER));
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

function startOverdrive(s: EyeState): void {
  enter(s, 'overdrive');
  s.burstSeed = (rand4(s.seed, ++s.burstCount, 0, CH.OVERDRIVE_SEED) * 0x7fffffff) | 0;
  // The overdrive replaces the scheduled blink; the cooldown is one blink period.
  s.sinceBlink = 0;
  s.nextBlink = blinkInterval(s.seed, s.blinkCount++);
}

/** True while threat and pupil are held at their maximum (overdrive and the 8 frames after it). */
export function isPinned(s: EyeState): boolean {
  return s.phase === 'overdrive' || (s.phase === 'squint' && s.phaseTime < K.PIN_HOLD);
}

export function updateEye(s: EyeState, input: ThemeInput, dt: number): void {
  gazeTarget(input, target);

  if (!s.primed) {
    // The first call snaps to the input so a parked pointer does not cause an intro swing.
    s.primed = true;
    s.clicks = Math.max(0, finiteOr(input.clicks, 0));
    s.yaw = target.yaw;
    s.pitch = target.pitch;
    s.threat = threatTarget(input, s);
    s.pupil = lerp(K.PUPIL_FAR, K.PUPIL_NEAR, s.threat);
  }

  // Gaze: exact critically damped spring (no overshoot, no idle jitter).
  {
    const w = K.GAZE_OMEGA;
    const e = Math.exp(-w * dt);
    const jx = s.yawVel + w * (s.yaw - target.yaw);
    s.yaw = target.yaw + (s.yaw - target.yaw + jx * dt) * e;
    s.yawVel = (s.yawVel - w * jx * dt) * e;
    const jy = s.pitchVel + w * (s.pitch - target.pitch);
    s.pitch = target.pitch + (s.pitch - target.pitch + jy * dt) * e;
    s.pitchVel = (s.pitchVel - w * jy * dt) * e;
  }

  // Phase machine.
  s.sinceBlink += dt;
  s.phaseTime += dt;
  const eps = 1e-9;
  switch (s.phase) {
    case 'blink':
      if (s.phaseTime >= K.BLINK_TOTAL - eps) enter(s, 'calm');
      break;
    case 'burst':
      if (s.phaseTime >= K.BURST_TOTAL - eps) enter(s, 'calm');
      break;
    case 'overdrive':
      if (s.phaseTime >= K.OVERDRIVE_TOTAL - eps) enter(s, 'squint');
      break;
    case 'squint':
      if (s.phaseTime >= K.SQUINT_TOTAL - eps) enter(s, 'calm');
      break;
    default:
      break;
  }

  // A click is an edge of the monotonically increasing press count.
  const clicks = Math.max(0, finiteOr(input.clicks, 0));
  if (clicks > s.clicks) s.pendingClick = true;
  s.clicks = clicks;
  // A click during a blink, an overdrive or a squint is latched (one at most) and served as soon
  // as the phase is over.
  if (s.pendingClick && (s.phase === 'calm' || s.phase === 'burst')) {
    s.pendingClick = false;
    if (s.threat >= K.CLICK_OVERDRIVE_THREAT) startOverdrive(s);
    else startBurst(s);
  }
  if (s.phase === 'calm' && s.sinceBlink >= s.nextBlink) {
    if (s.threat >= K.BLINK_OVERDRIVE_THREAT) startOverdrive(s);
    else startBlink(s);
  }

  // Threat and pupil.
  const pinned = isPinned(s);
  const goalThreat = pinned ? 1 : threatTarget(input, s);
  s.threat = chase(s.threat, goalThreat, K.THREAT_RISE_TC, K.THREAT_FALL_TC, dt);
  let goalPupil = lerp(K.PUPIL_FAR, K.PUPIL_NEAR, s.threat);
  if (pinned) goalPupil = K.PUPIL_OVERDRIVE;
  if (s.phase === 'burst') {
    goalPupil -= K.PUPIL_BURST_DIP * Math.sin((Math.PI * s.phaseTime) / K.BURST_TOTAL);
  }
  s.pupil = chase(s.pupil, goalPupil, K.PUPIL_TC, K.PUPIL_TC, dt);
  s.lidOpen = lidFor(s.phase, s.phaseTime);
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
