import { TAU } from '../math';
import * as C from './constants';
import { flareOf, sideOf, twitchReach } from './legs';
import type { SpiderState } from './state';

/** Numbers per limb in a pose: hip, knee, foot (x, y each). */
export const POSE_SLOTS = 6;

/**
 * Solves limb `i` into `pose`: two bones of fixed length with the knee on the limb's side of the
 * hip-to-foot line. The foot is pulled in before the knee could open out into a gentle arc.
 */
function solveLimb(s: SpiderState, pose: Float64Array, i: number): void {
  const legs = s.legs;
  const limb = C.LIMBS[i] as C.Limb;
  const side = sideOf(i);
  const fx = Math.cos(s.heading);
  const fy = Math.sin(s.heading);
  // the hips sit a little apart around the junction
  const hip = s.heading + (limb.angle / 360) * TAU;
  const ax = s.x + Math.cos(hip) * 0.9;
  const ay = s.y + Math.sin(hip) * 0.9;
  const flare = flareOf(s.clickAge);
  const step = legs.step[i] as number;
  const lift = step >= 0 ? Math.sin(Math.PI * step) : 0;
  const reach = twitchReach(legs, i) + lift * 1.6;
  let dx = s.x + ((legs.footX[i] as number) - s.x) * flare - fy * side * reach - ax;
  let dy = s.y + ((legs.footY[i] as number) - s.y) * flare + fx * side * reach - ay;
  let d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1e-6) {
    dx = fx;
    dy = fy;
    d = 1;
  }
  // a flare stretches the bones with it
  const stretch = Math.max(1, flare);
  const thigh = limb.thigh * stretch;
  const shin = limb.shin * stretch;
  const max = (thigh + shin) * C.MAX_STRETCH;
  const min = Math.abs(thigh - shin) + 1.5;
  const want = d > max ? max : d < min ? min : d;
  dx *= want / d;
  dy *= want / d;
  d = want;
  const along = (thigh * thigh - shin * shin + d * d) / (2 * d);
  const off = Math.sqrt(Math.max(0, thigh * thigh - along * along)) * (legs.bend[i] as number);
  const at = i * POSE_SLOTS;
  pose[at] = ax;
  pose[at + 1] = ay;
  pose[at + 2] = ax + (dx * along - dy * off) / d;
  pose[at + 3] = ay + (dy * along + dx * off) / d;
  pose[at + 4] = ax + dx;
  pose[at + 5] = ay + dy;
  if (s.reach > 0.01) clearSector(s, pose, at);
}

/** With the spike out, the limbs on that side swing round the junction and leave it alone. */
function clearSector(s: SpiderState, pose: Float64Array, at: number): void {
  const toward = Math.atan2(s.py - s.y, s.px - s.x);
  let off = Math.atan2((pose[at + 3] as number) - s.y, (pose[at + 2] as number) - s.x) - toward;
  off -= TAU * Math.round(off / TAU);
  const sector = (C.CLEAR_SECTOR / 360) * TAU;
  if (Math.abs(off) >= sector) return;
  const turn = (off < 0 ? -1 : 1) * (sector - Math.abs(off)) * 0.85 * s.reach;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  for (let k = at + 2; k < at + POSE_SLOTS; k += 2) {
    const x = (pose[k] as number) - s.x;
    const y = (pose[k + 1] as number) - s.y;
    pose[k] = s.x + x * cos - y * sin;
    pose[k + 1] = s.y + x * sin + y * cos;
  }
}

export function solvePose(s: SpiderState, pose: Float64Array): void {
  for (let i = 0; i < C.LEGS; i++) solveLimb(s, pose, i);
}
