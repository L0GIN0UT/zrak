import { rand4, TAU } from '../math';
import * as C from './constants';

/**
 * Procedural legs. A foot stays planted in the world and steps when the resting position of its leg
 * has moved too far away; the two alternating groups of four never lift at the same time.
 */
export interface Legs {
  readonly footX: Float64Array;
  readonly footY: Float64Array;
  readonly fromX: Float64Array;
  readonly fromY: Float64Array;
  readonly toX: Float64Array;
  readonly toY: Float64Array;
  /** Progress of a step 0..1, or -1 when planted. */
  readonly step: Float64Array;
  /** Seconds left of a twitch. */
  readonly twitch: Float64Array;
  /** Set for one update when a foot has just been put down. */
  readonly landed: Uint8Array;
  /** Resting foot in the body frame, rolled anew at every step. */
  readonly restX: Float64Array;
  readonly restY: Float64Array;
  /** Knee side now, and where the step in flight takes it from and to. */
  readonly bend: Float64Array;
  readonly bendFrom: Float64Array;
  readonly bendTo: Float64Array;
  /** Poses rolled so far (the seed counter of the next one). */
  rolls: number;
}

export interface Pose {
  x: number;
  y: number;
  vx: number;
  vy: number;
  heading: number;
  speed: number;
}

/** Picks a new resting foot (and now and then a new knee side) for limb `i`. */
export function rollPose(l: Legs, i: number, seed: number): void {
  const limb = C.LIMBS[i] as C.Limb;
  const n = l.rolls++;
  const angle = limb.angle + (rand4(n, i, seed, C.CH.POSE) - 0.5) * 2 * C.ANGLE_ROLL;
  const knee = limb.knee + (rand4(n, i + 8, seed, C.CH.POSE) - 0.5) * 2 * C.KNEE_ROLL;
  const { thigh, shin } = limb;
  // the knee angle fixes how far from the hip the foot stands
  const far = Math.sqrt(
    thigh * thigh + shin * shin - 2 * thigh * shin * Math.cos((knee / 360) * TAU),
  );
  l.restX[i] = Math.cos((angle / 360) * TAU) * far;
  l.restY[i] = Math.sin((angle / 360) * TAU) * far;
  const flip = limb.width < C.HEAVY_WIDTH && rand4(n, i + 16, seed, C.CH.POSE) < C.FLIP_CHANCE;
  l.bendTo[i] = flip ? -limb.bend : limb.bend;
}

export function createLegs(seed: number): Legs {
  const make = (): Float64Array => new Float64Array(C.LEGS);
  const legs: Legs = {
    restX: make(),
    restY: make(),
    bend: make(),
    bendFrom: make(),
    bendTo: make(),
    rolls: 0,
    footX: make(),
    footY: make(),
    fromX: make(),
    fromY: make(),
    toX: make(),
    toY: make(),
    step: new Float64Array(C.LEGS).fill(-1),
    twitch: make(),
    landed: new Uint8Array(C.LEGS),
  };
  for (let i = 0; i < C.LEGS; i++) {
    rollPose(legs, i, seed);
    legs.bend[i] = legs.bendTo[i] as number;
  }
  return legs;
}

/** -1 for the four legs of one side, +1 for the other. */
export const sideOf = (i: number): number => (i < 4 ? -1 : 1);
/** The alternating tetrapod group of a leg. */
export const groupOf = (i: number): number => ((i & 3) + (i < 4 ? 0 : 1)) & 1;

const restX = (l: Legs, p: Pose, i: number): number =>
  p.x + (l.restX[i] as number) * Math.cos(p.heading) - (l.restY[i] as number) * Math.sin(p.heading);
const restY = (l: Legs, p: Pose, i: number): number =>
  p.y + (l.restX[i] as number) * Math.sin(p.heading) + (l.restY[i] as number) * Math.cos(p.heading);

export function plantFeet(l: Legs, p: Pose): void {
  for (let i = 0; i < C.LEGS; i++) {
    l.footX[i] = restX(l, p, i);
    l.footY[i] = restY(l, p, i);
  }
}

function moveFoot(l: Legs, i: number, dt: number, duration: number): void {
  l.twitch[i] = Math.max(0, (l.twitch[i] as number) - dt);
  l.landed[i] = 0;
  let u = l.step[i] as number;
  if (u < 0) return;
  u += dt / duration;
  if (u >= 1) {
    l.step[i] = -1;
    l.footX[i] = l.toX[i] as number;
    l.footY[i] = l.toY[i] as number;
    l.bend[i] = l.bendTo[i] as number;
    l.landed[i] = 1;
    return;
  }
  l.step[i] = u;
  const e = u * u * (3 - 2 * u);
  const fx = l.fromX[i] as number;
  const fy = l.fromY[i] as number;
  l.footX[i] = fx + ((l.toX[i] as number) - fx) * e;
  l.footY[i] = fy + ((l.toY[i] as number) - fy) * e;
  const b = l.bendFrom[i] as number;
  l.bend[i] = b + ((l.bendTo[i] as number) - b) * e;
}

/** Lifts foot `i` towards a freshly rolled resting place. */
export function startStep(
  l: Legs,
  p: Pose,
  i: number,
  seed: number,
  duration = C.STEP_SECONDS,
): void {
  if ((l.step[i] as number) >= 0) return;
  rollPose(l, i, seed);
  const lead = duration * C.STEP_LEAD;
  l.step[i] = 0;
  l.bendFrom[i] = l.bend[i] as number;
  l.fromX[i] = l.footX[i] as number;
  l.fromY[i] = l.footY[i] as number;
  l.toX[i] = restX(l, p, i) + p.vx * lead;
  l.toY[i] = restY(l, p, i) + p.vy * lead;
}

/** Advances steps in flight and starts new ones. `nervous` is 0..1, `idle` the seconds at rest. */
export function stepLegs(
  l: Legs,
  p: Pose,
  nervous: number,
  idle: number,
  seed: number,
  dt: number,
): void {
  // a fast body needs quicker steps, or the feet are left behind
  const hurry = Math.max(1, p.speed / C.SPEED_MAX);
  const duration =
    (C.STEP_SECONDS + (C.STEP_SECONDS_NERVOUS - C.STEP_SECONDS) * nervous) / Math.min(hurry, 2.6);
  const threshold =
    idle > C.SETTLE_AFTER
      ? C.SETTLE_THRESHOLD
      : C.STEP_THRESHOLD + (C.STEP_THRESHOLD_NERVOUS - C.STEP_THRESHOLD) * nervous;
  let busy0 = 0;
  let busy1 = 0;
  for (let i = 0; i < C.LEGS; i++) {
    moveFoot(l, i, dt, duration);
    if ((l.step[i] as number) >= 0) {
      if (groupOf(i) === 0) busy0++;
      else busy1++;
    }
  }
  for (let i = 0; i < C.LEGS; i++) {
    if ((l.step[i] as number) >= 0) continue;
    const dx = restX(l, p, i) - (l.footX[i] as number);
    const dy = restY(l, p, i) - (l.footY[i] as number);
    const off = Math.sqrt(dx * dx + dy * dy);
    if (off <= threshold) continue;
    const group = groupOf(i);
    if ((group === 0 ? busy1 : busy0) > 0 && off < C.STEP_FORCE) continue;
    if (group === 0) busy0++;
    else busy1++;
    startStep(l, p, i, seed, duration);
  }
}

/** Starts a twitch of one seeded leg. */
export function twitchLeg(l: Legs, serial: number, seed: number): void {
  const i = Math.floor(rand4(serial, 0, seed, C.CH.TWITCH) * C.LEGS);
  l.twitch[i] = C.TWITCH_SECONDS;
}

/** Twitch displacement (units, outwards) of leg `i` right now. */
export const twitchReach = (l: Legs, i: number): number => {
  const t = l.twitch[i] as number;
  return t > 0 ? C.TWITCH_REACH * Math.sin((t / C.TWITCH_SECONDS) * TAU) : 0;
};

/** Factor on the foot distance after a click: a quick crouch, then every leg flares out. */
export function flareOf(clickAge: number): number {
  const [down, low] = C.CROUCH;
  const [up, high] = C.FLARE;
  if (clickAge < 0 || clickAge >= C.SETTLE_SECONDS) return 1;
  if (clickAge < down) return 1 + ((low - 1) * clickAge) / down;
  if (clickAge < up) return low + ((high - low) * (clickAge - down)) / (up - down);
  return high + ((1 - high) * (clickAge - up)) / (C.SETTLE_SECONDS - up);
}
