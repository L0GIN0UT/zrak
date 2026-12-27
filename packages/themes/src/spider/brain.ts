import { chase } from '../common/ease';
import { clamp, finiteOr, rand4, TAU } from '../math';
import type { ThemeInput } from '../types';
import * as C from './constants';
import { startStep, twitchLeg } from './legs';
import type { SpiderState } from './state';

/**
 * How the creature behaves: it stalks. Skitters and dead stops, a freeze when the pointer whips
 * about and a dash after it, a slow creep with one spike stretched out when the pointer rests, the
 * eye that never stops looking, and the rare events (blink, dart, desync).
 */

export const PAUSE = 0;
export const DASH = 1;
export const FREEZE = 2;

export const pointerX = (input: ThemeInput): number =>
  C.WORLD_W / 2 + clamp(finiteOr(input.pointerX, 0), -1, 1) * C.REACH_X * (C.WORLD_W / 2);
export const pointerY = (input: ThemeInput): number =>
  C.WORLD_H / 2 + clamp(finiteOr(input.pointerY, 0), -1, 1) * C.REACH_Y * (C.WORLD_H / 2);

const between = (range: readonly [number, number], u: number): number =>
  range[0] + (range[1] - range[0]) * u;

/** Follows the pointer: where it is, how fast it moves, how long it has rested. */
function watch(s: SpiderState, input: ThemeInput, dt: number): void {
  const x = pointerX(input);
  const y = pointerY(input);
  const rawX = finiteOr(input.pointerX, 0);
  const rawY = finiteOr(input.pointerY, 0);
  s.outside = Math.abs(rawX) > 1.02 || Math.abs(rawY) > 1.02;
  if (!s.seen) {
    s.seen = true;
    s.px = x;
    s.py = y;
    return;
  }
  const dx = x - s.px;
  const dy = y - s.py;
  const speed = Math.sqrt(dx * dx + dy * dy) / dt;
  s.stirred = speed > 2 && s.still > 0.4;
  s.still = speed > 2 ? 0 : s.still + dt;
  s.pointerSpeed = chase(s.pointerSpeed, Math.min(speed, 600), 0.05, dt);
  s.px = x;
  s.py = y;
}

function startDash(s: SpiderState): void {
  const n = ++s.bursts;
  s.mode = DASH;
  s.modeLeft = between(C.DASH_SECONDS, rand4(n, 0, s.seed, C.CH.BRAIN)) * (1 - 0.5 * s.typing);
  s.ghost = 1;
  // the first limb moves with the decision, not when the body has drifted far enough
  startStep(s.legs, s, Math.floor(rand4(n, 1, s.seed, C.CH.BRAIN) * C.LEGS), s.seed);
}

/** Skitter, stop, freeze. `gap` is the way left to where it wants to stand. */
function decide(s: SpiderState, gap: number, dt: number): void {
  s.modeLeft -= dt;
  if (s.lunge > 0) return;
  if (s.pointerSpeed > C.FREEZE_SPEED) {
    s.mode = FREEZE;
    return;
  }
  if (s.mode === FREEZE) {
    if (s.pointerSpeed < C.THAW_SPEED) {
      s.mode = PAUSE;
      s.modeLeft = C.THAW_SECONDS;
      s.dashTop = C.DASH_SPEED;
    }
  } else if (s.mode === DASH) {
    if (s.modeLeft > 0 && gap > 0) return;
    const pause = between(C.PAUSE_SECONDS, rand4(s.bursts, 2, s.seed, C.CH.BRAIN));
    s.mode = PAUSE;
    s.modeLeft = gap > C.FAR_GAP ? pause * 0.6 : pause;
    s.dashTop = C.SPEED_MAX;
  } else if (gap > 1.5 && (s.modeLeft <= 0 || s.stirred)) {
    startDash(s);
  }
}

/** Moves the junction for one step according to the mode. */
function move(s: SpiderState, dt: number): void {
  let dx = s.px - s.x;
  let dy = s.py - s.y;
  let dist = Math.sqrt(dx * dx + dy * dy);
  const standoff = s.outside ? 0 : C.STANDOFF;
  decide(s, dist - standoff - 0.5, dt);
  let want = 0;
  let tc = C.BRAKE_TC;
  if (s.lunge > C.LUNGE_SECONDS - C.RECOIL_SECONDS) {
    dx = s.x - s.burstX;
    dy = s.y - s.burstY;
    dist = Math.sqrt(dx * dx + dy * dy);
    want = C.RECOIL_SPEED;
    tc = C.LUNGE_TC;
    // a click right on the junction: flinch backwards
    if (dist < 1) {
      dx = -Math.cos(s.heading);
      dy = -Math.sin(s.heading);
      dist = 1;
    }
  } else if (s.lunge > 0) {
    dx = s.burstX - s.x;
    dy = s.burstY - s.y;
    dist = Math.sqrt(dx * dx + dy * dy);
    want = Math.min(C.LUNGE_SPEED, dist * 9);
    tc = C.LUNGE_TC;
  } else if (s.mode === DASH) {
    const top = s.dashTop * (1 + 0.25 * s.typing + 0.25 * s.mood.load);
    want = Math.min(top, Math.max(0, dist - standoff) * C.APPROACH_GAIN + 4);
    tc = C.VELOCITY_TC;
  } else if (s.mode === PAUSE && !s.outside && s.still > C.CREEP_AFTER) {
    want = dist > C.CREEP_STANDOFF ? C.CREEP_SPEED : 0;
    tc = C.VELOCITY_TC;
  }
  const k = dist > 0.5 ? want / dist : 0;
  s.vx = chase(s.vx, dx * k, tc, dt);
  s.vy = chase(s.vy, dy * k, tc, dt);
  s.x = clamp(s.x + s.vx * dt, 0, C.WORLD_W);
  s.y = clamp(s.y + s.vy * dt, 0, C.WORLD_H);
  s.speed = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  s.idle = s.speed < 1.5 ? s.idle + dt : 0;
  if (s.speed > C.TURN_MIN_SPEED && s.lunge <= C.LUNGE_SECONDS - C.RECOIL_SECONDS) {
    let turn = Math.atan2(s.vy, s.vx) - s.heading;
    turn -= TAU * Math.round(turn / TAU);
    const limit = (C.TURN_RATE + s.speed * 0.05) * dt;
    s.heading += clamp(turn * C.TURN_GAIN * dt, -limit, limit);
    s.heading -= TAU * Math.round(s.heading / TAU);
  }
}

/** The spike that stretches to a resting pointer. */
function reachOut(s: SpiderState, dt: number): void {
  const dx = s.px - s.x;
  const dy = s.py - s.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const wants =
    !s.outside &&
    s.lunge <= 0 &&
    s.mode === PAUSE &&
    s.still > C.REACH_AFTER &&
    dist > 9 &&
    dist < C.STANDOFF + 3;
  s.reach = chase(s.reach, wants ? 1 : 0, wants ? C.REACH_TC : C.RETRACT_TC, dt);
}

/** The eye: looks at the pointer whatever the limbs do, blinks and darts now and then. */
function look(s: SpiderState, dt: number): void {
  const dx = s.px - s.x;
  const dy = s.py - s.y;
  const far = Math.max(12, Math.sqrt(dx * dx + dy * dy));
  s.dartLeft = Math.max(0, s.dartLeft - dt);
  const tx = s.dartLeft > 0 ? s.dartX : dx / far;
  const ty = s.dartLeft > 0 ? s.dartY : dy / far;
  s.lookX = chase(s.lookX, tx, C.LOOK_TC, dt);
  s.lookY = chase(s.lookY, ty, C.LOOK_TC, dt);
  s.blinkLeft = Math.max(0, s.blinkLeft - dt);
  s.nextBlink -= dt;
  if (s.nextBlink > 0) return;
  s.blinkLeft = C.BLINK_SECONDS;
  s.nextBlink = between(C.BLINK_GAP, rand4(++s.blinks, 3, s.seed, C.CH.BRAIN));
}

/** Small wrong movements while it lies in wait: a tapping spike, a darting eye. */
function fidget(s: SpiderState, dt: number): void {
  if (s.audio.onset) {
    s.snap = 1;
    for (let k = 0; k < 3; k++) twitchLeg(s.legs, ++s.twitches, s.seed);
  }
  s.nextTwitch -= dt;
  if (s.nextTwitch > 0) return;
  const n = ++s.twitches;
  if (rand4(n, 2, s.seed, C.CH.TWITCH) < 0.3) {
    const a = TAU * rand4(n, 3, s.seed, C.CH.TWITCH);
    s.dartX = Math.cos(a);
    s.dartY = Math.sin(a) * 0.6;
    s.dartLeft = 0.22;
  } else {
    twitchLeg(s.legs, n, s.seed);
  }
  const gap = between(C.TWITCH_GAP, rand4(n, 1, s.seed, C.CH.TWITCH));
  s.nextTwitch = gap / (1 + 5 * s.typing + 2 * s.mood.load);
}

function desync(s: SpiderState, dt: number): void {
  s.desyncLeft = Math.max(0, s.desyncLeft - dt);
  // nervousness spends the waiting time faster
  s.nextDesync -= dt * (1 + 4 * s.typing + 2 * s.mood.load);
  if (s.nextDesync > 0) return;
  const n = ++s.desyncs;
  s.desyncLeft = C.DESYNC_SECONDS;
  const pick = Math.floor(rand4(n, 4, s.seed, C.CH.BRAIN) * C.DESYNC_LIMBS.length);
  s.desyncLimb = C.DESYNC_LIMBS[pick] as number;
  s.nextDesync = between(C.DESYNC_GAP, rand4(n, 5, s.seed, C.CH.BRAIN));
}

export function stepBrain(s: SpiderState, input: ThemeInput, dt: number): void {
  watch(s, input, dt);
  move(s, dt);
  reachOut(s, dt);
  look(s, dt);
  fidget(s, dt);
  desync(s, dt);
  // the ghost holds as long as the dash is fast
  s.ghost = Math.max(chase(s.ghost, 0, C.GHOST_TC, dt), clamp((s.speed - 40) / 35, 0, 1));
  s.snap = chase(s.snap, 0, 0.05, dt);
}
