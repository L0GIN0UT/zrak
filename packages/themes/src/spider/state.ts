import { chase } from '../common/ease';
import { createMood, stepMood, type Mood } from '../common/mood';
import { buildLattice } from '../common/noise';
import { clamp01, finiteOr, rand4, TAU } from '../math';
import type { ThemeInput } from '../types';
import { createAudio, stepAudio, type AudioState } from './audio';
import * as C from './constants';
import { createInfection, NOISE_SIZE, splat, stroke, type Infection } from './infection';
import { createLegs, plantFeet, rollPose, stepLegs, twitchLeg, type Legs, type Pose } from './legs';
import { PAUSE, pointerX, pointerY, stepBrain } from './brain';
import { POSE_SLOTS, solvePose } from './pose';
import type { SpiderTables } from './tables';

export interface SpiderState extends Pose {
  readonly seed: number;
  time: number;
  readonly legs: Legs;
  readonly field: Infection;
  readonly audio: AudioState;
  readonly mood: Mood;
  typing: number;
  /** Seconds the body has been (almost) still. */
  idle: number;
  lunge: number;
  /** Where the body last infected the field. */
  lastX: number;
  lastY: number;
  nextTwitch: number;
  twitches: number;
  /** Hip, knee and foot of every limb now, a moment ago and before that. */
  readonly pose: Float64Array;
  readonly recent: Float64Array;
  readonly lag: Float64Array;
  lagLeft: number;
  /** The pointer in world units, its speed, how long it has rested, whether it is off the surface. */
  px: number;
  py: number;
  seen: boolean;
  pointerSpeed: number;
  still: number;
  stirred: boolean;
  outside: boolean;
  /** Skitter / pause / freeze (see `brain`), the time left in it and the top speed of a skitter. */
  mode: number;
  modeLeft: number;
  dashTop: number;
  bursts: number;
  /** 0..1: how far the spike is stretched to the pointer, the dash ghost, the onset snap. */
  reach: number;
  ghost: number;
  snap: number;
  /** The eye. */
  lookX: number;
  lookY: number;
  dartX: number;
  dartY: number;
  dartLeft: number;
  blinkLeft: number;
  nextBlink: number;
  blinks: number;
  wide: number;
  /** A limb slipping out of register. */
  desyncLimb: number;
  desyncLeft: number;
  nextDesync: number;
  desyncs: number;
  /** Seconds until a limb shifts while the creature rests. */
  nextShift: number;
  landings: number;
  clicksSeen: number;
  /** False until the first update: the host counter it starts at is not a click. */
  primed: boolean;
  clickSerial: number;
  /** Seconds since the last click, -1 = none. */
  clickAge: number;
  burstX: number;
  burstY: number;
  burstRings: number;
  /** Render lookups of the current surface, built lazily. */
  tables: SpiderTables | null;
}

export function createSpider(seed: number): SpiderState {
  const s: SpiderState = {
    seed: seed | 0,
    time: 0,
    x: C.WORLD_W / 2,
    y: C.WORLD_H / 2,
    vx: 0,
    vy: 0,
    heading: -TAU / 4,
    speed: 0,
    legs: createLegs(seed | 0),
    field: createInfection(buildLattice(seed | 0, C.CH.SPLAT, NOISE_SIZE)),
    audio: createAudio(),
    mood: createMood(),
    typing: 0,
    idle: 0,
    lunge: 0,
    lastX: C.WORLD_W / 2,
    lastY: C.WORLD_H / 2,
    nextTwitch: C.TWITCH_GAP[0],
    twitches: 0,
    nextShift: C.SHIFT_GAP[1],
    pose: new Float64Array(C.LEGS * POSE_SLOTS),
    recent: new Float64Array(C.LEGS * POSE_SLOTS),
    lag: new Float64Array(C.LEGS * POSE_SLOTS),
    lagLeft: 0,
    px: C.WORLD_W / 2,
    py: C.WORLD_H / 2,
    seen: false,
    pointerSpeed: 0,
    still: 0,
    stirred: false,
    outside: false,
    mode: PAUSE,
    modeLeft: 0,
    dashTop: C.SPEED_MAX,
    bursts: 0,
    reach: 0,
    ghost: 0,
    snap: 0,
    lookX: 0,
    lookY: 0,
    dartX: 0,
    dartY: 0,
    dartLeft: 0,
    blinkLeft: 0,
    nextBlink: C.BLINK_GAP[0],
    blinks: 0,
    wide: 0,
    desyncLimb: 0,
    desyncLeft: 0,
    nextDesync: C.DESYNC_GAP[0],
    desyncs: 0,
    landings: 0,
    clicksSeen: 0,
    primed: false,
    clickSerial: 0,
    clickAge: -1,
    burstX: 0,
    burstY: 0,
    burstRings: 0,
    tables: null,
  };
  plantFeet(s.legs, s);
  solvePose(s, s.pose);
  s.recent.set(s.pose);
  s.lag.set(s.pose);
  return s;
}

/** At rest one limb now and then takes a new pose: the crouch never holds still for long. */
function shift(s: SpiderState, dt: number): void {
  if (s.idle <= 0) return;
  s.nextShift -= dt;
  if (s.nextShift > 0) return;
  const i = Math.floor(rand4(s.legs.rolls, 0, s.seed, C.CH.TWITCH) * C.LEGS);
  rollPose(s.legs, i, s.seed);
  const [lo, hi] = C.SHIFT_GAP;
  s.nextShift = lo + (hi - lo) * rand4(s.legs.rolls, 3, s.seed, C.CH.TWITCH);
}

/** Keeps the pose of a few hundredths of a second ago for the ghost of a dash. */
function remember(s: SpiderState, dt: number): void {
  s.lagLeft -= dt;
  if (s.lagLeft > 0) return;
  s.lagLeft = C.GHOST_LAG;
  s.lag.set(s.recent);
  s.recent.set(s.pose);
}

function contaminate(s: SpiderState): void {
  const { legs, field, time, seed } = s;
  const chance = C.STROKE_CHANCE + (C.STROKE_CHANCE_NERVOUS - C.STROKE_CHANCE) * s.typing;
  for (let i = 0; i < C.LEGS; i++) {
    if (legs.landed[i] === 0) continue;
    const fx = legs.footX[i] as number;
    const fy = legs.footY[i] as number;
    splat(field, fx, fy, C.FOOT_RADIUS, 0.92, time);
    const n = ++s.landings;
    if (rand4(n, 2, seed, C.CH.STROKE) < chance) {
      stroke(field, fx, fy, 0.62 + 0.3 * rand4(n, 3, seed, C.CH.STROKE), seed, time);
    }
  }
  const dx = s.x - s.lastX;
  const dy = s.y - s.lastY;
  if (dx * dx + dy * dy < C.BODY_SPACING * C.BODY_SPACING) return;
  s.lastX = s.x;
  s.lastY = s.y;
  splat(field, s.x, s.y, C.BODY_RADIUS, 0.8, time);
}

/** The click burst: rings of blots that open out from the click point, then stray strokes. */
function burst(s: SpiderState): void {
  if (s.clickAge < 0 || s.burstRings >= 4) return;
  if (s.clickAge < (s.burstRings * C.BURST_SECONDS) / 4) return;
  const ring = s.burstRings++;
  const radius = (C.BURST_RADIUS * (ring + 0.4)) / 4;
  const serial = s.clickSerial * 64 + ring * 16;
  const blots = 4 + ring * 3;
  for (let i = 0; i < blots; i++) {
    const a = TAU * ((i + rand4(serial, i, s.seed, C.CH.BURST)) / blots);
    const r = radius * (0.55 + 0.6 * rand4(serial + 1, i, s.seed, C.CH.BURST));
    const size = 4.6 - ring * 0.5;
    splat(
      s.field,
      s.burstX + Math.cos(a) * r * 1.25,
      s.burstY + Math.sin(a) * r * 0.85,
      size,
      1 - ring * 0.1,
      s.time,
    );
  }
  if (ring !== 2) return;
  for (let i = 0; i < C.BURST_STROKES; i++) {
    const oy = (rand4(serial + 2, i, s.seed, C.CH.BURST) - 0.5) * 2 * C.BURST_RADIUS;
    const ox = (rand4(serial + 3, i, s.seed, C.CH.BURST) - 0.5) * 2 * C.BURST_RADIUS;
    stroke(s.field, s.burstX + ox, s.burstY + oy, 0.85, s.seed, s.time);
  }
}

function click(s: SpiderState, input: ThemeInput, dt: number): void {
  const clicks = Math.trunc(finiteOr(input.clicks, 0));
  if (s.clickAge >= 0) {
    s.clickAge += dt;
    if (s.clickAge > 2) s.clickAge = -1;
  }
  if (!s.primed) {
    s.primed = true;
  } else if (clicks > s.clicksSeen) {
    s.clickSerial++;
    s.clickAge = 0;
    s.lunge = C.LUNGE_SECONDS;
    s.burstX = pointerX(input);
    s.burstY = pointerY(input);
    s.burstRings = 0;
    s.wide = C.WIDE_SECONDS;
    s.blinkLeft = 0;
    s.ghost = 1;
    for (let k = 0; k < 4; k++) twitchLeg(s.legs, ++s.twitches, s.seed);
  }
  s.clicksSeen = clicks;
}

export function updateSpider(s: SpiderState, input: ThemeInput, dt: number): void {
  if (!(dt > 0)) return;
  s.time += dt;
  stepMood(s.mood, input, dt);
  stepAudio(s.audio, input, dt);
  const rate = clamp01(finiteOr(input.typingRate, 0));
  s.typing = chase(s.typing, rate, rate > s.typing ? C.TYPING_RISE_TC : C.TYPING_FALL_TC, dt);
  click(s, input, dt);
  s.lunge = Math.max(0, s.lunge - dt);
  s.wide = Math.max(0, s.wide - dt);
  stepBrain(s, input, dt);
  stepLegs(s.legs, s, s.typing, s.idle, s.seed, dt);
  shift(s, dt);
  solvePose(s, s.pose);
  remember(s, dt);
  contaminate(s);
  burst(s);
}

export function formatSpiderReadout(s: SpiderState): string {
  return (
    `spider ${s.x.toFixed(1)},${s.y.toFixed(1)} speed ${s.speed.toFixed(1)} ` +
    `mode ${s.mode} reach ${s.reach.toFixed(2)} typing ${s.typing.toFixed(2)} bass ${s.audio.bass.toFixed(2)} clicks ${s.clickSerial}`
  );
}
