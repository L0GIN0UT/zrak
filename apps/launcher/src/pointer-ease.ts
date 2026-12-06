/**
 * Eases the pointer value a theme is fed, so "the pointer is here" and "the pointer is gone" never
 * jump. Host side only: the themes see one smooth number.
 *
 * Leaving the picture: the fed value glides from where it was to the rest position, a critically
 * damped spring (settles in about 0.8 s). Coming back: it glides to the real pointer (about 150 ms),
 * then follows it exactly. Either can interrupt the other; position and speed carry over.
 */

/** Spring rate (1/s) of the way to rest: about 2.5 % left after 0.75 s. */
export const LEAVE_OMEGA = 7.5;
/** Spring rate (1/s) of the way back to the pointer: about 2 % left after 150 ms. */
export const ENTER_OMEGA = 40;
/** Within this distance of the real pointer the fed value locks onto it. */
const LOCK_DISTANCE = 0.01;
/** Within this distance and speed of rest the fed value sits exactly on it. */
const REST_DISTANCE = 0.002;
/** A single step never covers more than this (a stalled frame is not replayed). */
export const MAX_STEP_SECONDS = 0.1;

export interface PointerEase {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** The fed value equals the real pointer (the steady state while the pointer is present). */
  tracking: boolean;
}

export function createPointerEase(x: number, y: number): PointerEase {
  return { x, y, vx: 0, vy: 0, tracking: false };
}

/** Exact critically damped step towards a fixed goal; position and speed stay continuous. */
function spring(
  pos: number,
  vel: number,
  goal: number,
  omega: number,
  dt: number,
): readonly [number, number] {
  const e = Math.exp(-omega * dt);
  const d = pos - goal;
  const tmp = vel + omega * d;
  return [goal + (d + tmp * dt) * e, (vel - omega * tmp * dt) * e];
}

/**
 * Advances the state by `dtSeconds`. `target` is the real pointer, or null when it is absent (left
 * the picture, input off); then the value eases to (`restX`, `restY`). Non-finite input counts as
 * absent. Mutates `s`; allocation-free apart from the two small spring results.
 */
export function stepPointerEase(
  s: PointerEase,
  target: { x: number; y: number } | null,
  restX: number,
  restY: number,
  dtSeconds: number,
): void {
  const dt = Number.isFinite(dtSeconds) ? Math.min(MAX_STEP_SECONDS, Math.max(0, dtSeconds)) : 0;
  const live = target !== null && Number.isFinite(target.x) && Number.isFinite(target.y);
  if (live) {
    if (s.tracking) {
      s.x = target.x;
      s.y = target.y;
      s.vx = 0;
      s.vy = 0;
      return;
    }
    if (dt > 0) {
      const [x, vx] = spring(s.x, s.vx, target.x, ENTER_OMEGA, dt);
      const [y, vy] = spring(s.y, s.vy, target.y, ENTER_OMEGA, dt);
      s.x = x;
      s.vx = vx;
      s.y = y;
      s.vy = vy;
    }
    if (Math.hypot(s.x - target.x, s.y - target.y) < LOCK_DISTANCE) {
      s.tracking = true;
      s.x = target.x;
      s.y = target.y;
      s.vx = 0;
      s.vy = 0;
    }
    return;
  }
  s.tracking = false;
  if (dt <= 0) return;
  const [x, vx] = spring(s.x, s.vx, restX, LEAVE_OMEGA, dt);
  const [y, vy] = spring(s.y, s.vy, restY, LEAVE_OMEGA, dt);
  s.x = x;
  s.vx = vx;
  s.y = y;
  s.vy = vy;
  if (
    Math.hypot(s.x - restX, s.y - restY) < REST_DISTANCE &&
    Math.hypot(s.vx, s.vy) < REST_DISTANCE
  ) {
    s.x = restX;
    s.y = restY;
    s.vx = 0;
    s.vy = 0;
  }
}

/** The pointer is paused (blur, covered, locked): the next real value is eased in, not jumped to. */
export function resumePointerEase(s: PointerEase): void {
  s.tracking = false;
  s.vx = 0;
  s.vy = 0;
}
