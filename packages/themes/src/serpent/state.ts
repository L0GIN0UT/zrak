/** Eased input, the strike, the anger it leaves and idle life. */

import { createMood, stepMood, type Mood } from '../common/mood';
import { bassOf } from '../head3d/state';
import { TAU, clamp, clamp01, finiteOr, lerp, rand4, smoothstep } from '../math';
import type { ThemeInput } from '../types';
import { createCoilMotion, initCoils, type CoilMotion } from './coils';
import * as C from './constants';
import type { SerpentCache } from './compose';
import { createHeadPose, setHeadPose, type HeadPose } from './head';
import { COILS, createPool, type Pool } from './pool';

const POINTER_LIMIT = 1.25;
const AWAY_FROM = 1.0;
const AWAY_TO = 1.22;
const TYPING_RISE_TC = 0.09;
const TYPING_FALL_TC = 0.55;
const TONGUE_GAP: readonly [number, number] = [1.8, 4.6];
const WRAP = TAU * 1000;
/** A whole number of periods of the scale lattice (640) and of the dot rows (132). */
const CREEP_WRAP = 21120;
/** A whole number of turns for both rates the tongue trembles at (1 and 0.7). */
const TONGUE_WRAP = TAU * 10;

export interface SerpentState {
  readonly seed: number;
  time: number;
  readonly mood: Mood;
  primed: boolean;
  clicks: number;
  clickCount: number;
  sinceClick: number;
  /** Strike progress 0..1 and its rate. */
  lunge: number;
  lungeV: number;
  /** Where the current strike looks, -1..1. */
  aimX: number;
  aimY: number;
  /** What the clicks of the last seconds have left, 0..1. */
  anger: number;
  /** Springs [x, v]: where the head and where the pupils look, -1..1. */
  readonly yaw: Float64Array;
  readonly pitch: Float64Array;
  readonly gazeX: Float64Array;
  readonly gazeY: Float64Array;
  creep: number;
  breath: number;
  typing: number;
  typePhase: number;
  bass: number;
  level: number;
  tongueIdx: number;
  tongueStart: number;
  tongueNext: number;
  readonly motion: CoilMotion;
  readonly head: HeadPose;
  readonly pool: Pool;
  cache: SerpentCache | null;
}

export function createSerpent(seed: number): SerpentState {
  const pool = createPool();
  initCoils(pool);
  const s: SerpentState = {
    seed: Math.trunc(finiteOr(seed, 0)) >>> 0,
    time: 0,
    mood: createMood(),
    primed: false,
    clicks: 0,
    clickCount: 0,
    sinceClick: 1e6,
    lunge: 0,
    lungeV: 0,
    aimX: 0,
    aimY: 0,
    anger: 0,
    yaw: new Float64Array(2),
    pitch: new Float64Array(2),
    gazeX: new Float64Array(2),
    gazeY: new Float64Array(2),
    creep: 0,
    breath: 0,
    typing: 0,
    typePhase: 0,
    bass: 0,
    level: 0,
    tongueIdx: 0,
    tongueStart: -10,
    tongueNext: 0,
    motion: createCoilMotion(),
    head: createHeadPose(),
    pool,
    cache: null,
  };
  s.creep = rand4(0, 0, s.seed, 2) * 60;
  s.breath = rand4(0, 1, s.seed, 2) * TAU;
  s.tongueNext = lerp(0.6, 2.4, rand4(0, 0, s.seed, 3));
  return s;
}

const chase = (value: number, goal: number, tc: number, dt: number): number =>
  value + (goal - value) * (1 - Math.exp(-dt / tc));

/** One critically damped step of the spring `[position, rate]`. */
function spring(s: Float64Array, goal: number, omega: number, dt: number): void {
  const x = s[0] as number;
  const v = s[1] as number;
  const nv = v + (omega * omega * (goal - x) - 2 * omega * v) * dt;
  s[0] = x + nv * dt;
  s[1] = nv;
}

export function updateSerpent(s: SerpentState, input: ThemeInput, dt: number): void {
  if (!(dt > 0)) return;
  s.time += dt;
  const t = s.time;
  stepMood(s.mood, input, dt);
  const load = s.mood.load;

  const px = clamp(finiteOr(input.pointerX, 0), -POINTER_LIMIT, POINTER_LIMIT);
  const py = clamp(finiteOr(input.pointerY, 0), -POINTER_LIMIT, POINTER_LIMIT);
  const away = smoothstep(AWAY_FROM, AWAY_TO, Math.max(Math.abs(px), Math.abs(py)));
  // with the pointer away it takes small looks around
  const idleX = 0.45 * Math.sin((t / 7.3) * TAU) + 0.25 * Math.sin((t / 3.1) * TAU + 2);
  const idleY = 0.3 * Math.sin((t / 9.7) * TAU + 1);
  const lookX = lerp(clamp(px, -1, 1), idleX, away);
  const lookY = lerp(clamp(py, -1, 1), idleY, away);

  const clicks = finiteOr(input.clicks, 0);
  if (!s.primed) {
    s.primed = true;
    s.clicks = clicks;
  }
  s.sinceClick += dt;
  if (clicks > s.clicks) {
    s.sinceClick = 0;
    s.clickCount++;
    s.anger = Math.min(1, s.anger + 0.55);
    s.aimX = lookX;
    s.aimY = lookY;
    s.tongueStart = -10;
    s.tongueNext = s.time + C.TONGUE_REST;
  }
  s.clicks = clicks;
  s.anger = chase(s.anger, 0, C.CALM_TC, dt);
  if (s.anger < 1e-3) s.anger = 0;

  const out = s.sinceClick < C.STRIKE_HOLD;
  const omega = out ? C.STRIKE_OMEGA : C.RECOIL_OMEGA;
  s.lungeV += (omega * omega * ((out ? 1 : 0) - s.lunge) - 2 * omega * s.lungeV) * dt;
  s.lunge += s.lungeV * dt;
  // the recoil ends: the jaws are exactly shut again
  if (!out && s.lunge < 0.01 && Math.abs(s.lungeV) < 0.1) {
    s.lunge = 0;
    s.lungeV = 0;
  }
  if (!out && Math.abs(s.lunge) < 1e-4 && Math.abs(s.lungeV) < 1e-3) s.lunge = s.lungeV = 0;

  spring(s.yaw, out ? s.aimX : lookX, out ? 18 : 5, dt);
  spring(s.pitch, out ? s.aimY : lookY, out ? 18 : 5, dt);
  spring(s.gazeX, lookX, 14, dt);
  spring(s.gazeY, lookY, 14, dt);

  const stir = 1 + 1.6 * s.anger + load;
  s.creep = (s.creep + dt * 0.7 * stir) % CREEP_WRAP;
  s.breath = (s.breath + dt * 1.25 * stir) % WRAP;
  const rate = clamp01(finiteOr(input.typingRate, 0));
  s.typing = chase(s.typing, rate, rate > s.typing ? TYPING_RISE_TC : TYPING_FALL_TC, dt);
  if (s.typing < 1e-4 && rate === 0) s.typing = 0;
  s.typePhase = (s.typePhase + dt * TAU * lerp(2, 5, s.typing)) % WRAP;

  const bass = bassOf(input);
  s.bass = chase(s.bass, bass, bass > s.bass ? 0.03 : 0.22, dt);
  const level = clamp01(finiteOr(input.audioLevel, 0));
  s.level = chase(s.level, level, level > s.level ? 0.05 : 0.3, dt);

  if (t >= s.tongueNext) {
    s.tongueIdx++;
    s.tongueStart = t;
    const gap = lerp(TONGUE_GAP[0], TONGUE_GAP[1], rand4(s.tongueIdx, 0, s.seed, 4));
    s.tongueNext = t + C.TONGUE_LEN + gap * (1 - 0.7 * s.anger);
  }
}

/** Poses the coils and the head of this instant. */
export function poseSerpent(s: SerpentState): void {
  const L = s.lunge;
  const Lc = clamp01(L);
  const breath = Math.sin(s.breath);
  const tight = s.anger * 0.6 + 0.4 * Lc;
  const motion = s.motion;
  for (let i = 0; i < COILS; i++) {
    const own = Math.sin(s.breath - i * 1.3);
    motion.swell[i] = 1 + (0.022 + 0.012 * s.mood.load) * own + 0.035 * tight;
    motion.rise[i] = 0.45 * Math.sin(s.breath - i * 2.1);
    motion.pinch[i] = 0.05 * tight;
  }
  const yaw = (s.yaw[0] as number) * C.YAW_REACH;
  const nod = (s.pitch[0] as number) * C.PITCH_REACH;
  const head = s.head;
  setHeadPose(
    head,
    C.HEAD_YAW * (1 - Lc) + yaw * (1 + 0.1 * Lc),
    lerp(C.HEAD_PITCH + nod, C.STRIKE_PITCH + 0.3 * nod, L),
    C.HEAD_X * (1 - 0.5 * Lc) + (s.yaw[0] as number) * (3.2 + 6 * Lc),
    C.HEAD_Y + 0.7 * breath + 4 * L - (s.pitch[0] as number) * 2 * Lc,
    C.HEAD_Z + C.STRIKE_FORWARD * L,
    1 + C.STRIKE_GROW * L,
    C.HEAD_ROLL * (1 - 0.6 * Lc),
  );
  head.jawDown = C.JAW_DOWN * Lc;
  head.jawUp = C.JAW_UP * Lc;
  head.tongue = tongueOut(s);
  head.tonguePhase = (s.time * 24) % TONGUE_WRAP;
}

/** How far the tongue is out, 0..1: a flick from the closed mouth, none while the jaws are busy. */
export function tongueOut(s: SerpentState): number {
  const p = (s.time - s.tongueStart) / C.TONGUE_LEN;
  if (p <= 0 || p >= 1) return 0;
  const env = smoothstep(0, 0.2, p) * (1 - smoothstep(0.75, 1, p));
  return s.lunge === 0 ? env : 0;
}

export function formatSerpentReadout(s: SerpentState): string {
  const f = (v: number): string => v.toFixed(2);
  return `look ${f(s.yaw[0] as number)} ${f(s.pitch[0] as number)} strike ${f(s.lunge)} anger ${f(s.anger)} typing ${f(s.typing)} click ${s.clickCount}`;
}
