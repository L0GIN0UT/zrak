import { finiteOr, clamp, clamp01, lerp, rand4, smoothstep, TAU } from '../math';
import { chase } from '../common/ease';
import { createMood, nightOf, stepMood, type Mood } from '../common/mood';
import type { EyeState } from '../eye/state';
import { createAmbient, updateAmbient, type AmbientState } from '../eye-photo/ambient';
import { AUDIO_BANDS, type ThemeInput } from '../types';
import * as K from './constants';
import { buildSites, type Site } from './layout';
import type { WallTables } from './tables';

const BLINK_LEN = 0.2;
const LONG_AGO = 1e6;
const BASS_BANDS = 6;

/** Per-site values, one typed array each. */
export interface EyeArrays {
  /** Iris position (-1..1 of the travel) and its velocity. */
  readonly gx: Float64Array;
  readonly gy: Float64Array;
  readonly vx: Float64Array;
  readonly vy: Float64Array;
  /** Lid opening: 0 shut, 1 rest, above 1 wide. */
  readonly open: Float64Array;
  /** Pupil radius as a share of the iris. */
  readonly pupil: Float64Array;
  readonly veins: Float64Array;
  /** 0 bare flesh .. 1 an eye socket. */
  readonly presence: Float64Array;
  /** 0 lids still together after appearing .. 1 fully awake. */
  readonly wake: Float64Array;
  /** 1 the site should hold an eye, 0 it should close for good. */
  readonly want: Uint8Array;
  /** Seconds until the click wave reaches the eye (negative: none on the way). */
  readonly arrive: Float64Array;
  /** Seconds since the wave hit, and since the current blink began. */
  readonly hit: Float64Array;
  readonly blink: Float64Array;
  readonly nextBlink: Float64Array;
  readonly blinks: Float64Array;
  /** Idle glance: countdown, count and goal. */
  readonly glance: Float64Array;
  readonly glances: Float64Array;
  readonly tx: Float64Array;
  readonly ty: Float64Array;
  /** Micro-saccade: countdown, count and offset. */
  readonly micro: Float64Array;
  readonly micros: Float64Array;
  readonly mx: Float64Array;
  readonly my: Float64Array;
  /** Seeded constants. */
  readonly omega: Float64Array;
  readonly release: Float64Array;
  readonly phase: Float64Array;
  readonly sleep: Float64Array;
  /** Fixed aiming error. */
  readonly errX: Float64Array;
  readonly errY: Float64Array;
}

export interface EyewallState {
  readonly seed: number;
  time: number;
  readonly sites: readonly Site[];
  readonly eyes: EyeArrays;
  primed: boolean;
  clicks: number;
  waves: number;
  /** Seconds since the last click. */
  glitch: number;
  /** Cursor in rows, the last position that counted as motion, seconds at rest. */
  px: number;
  py: number;
  anchorX: number;
  anchorY: number;
  idle: number;
  typing: number;
  typingClock: number;
  bass: number;
  bassSlow: number;
  onsetWait: number;
  onsets: number;
  turnWait: number;
  turns: number;
  readonly mood: Mood;
  /** The photo eye's seeded ambient glitch, and the few values it reads of its host. */
  readonly ambient: AmbientState;
  readonly host: EyeState;
  tables: WallTables | null;
}

function arrays(seed: number, sites: readonly Site[]): EyeArrays {
  const n = sites.length;
  const f = (): Float64Array => new Float64Array(n);
  const e: EyeArrays = {
    gx: f(),
    gy: f(),
    vx: f(),
    vy: f(),
    open: f(),
    pupil: f(),
    veins: f(),
    presence: f(),
    wake: f(),
    want: new Uint8Array(n),
    arrive: f(),
    hit: f(),
    blink: f(),
    nextBlink: f(),
    blinks: f(),
    glance: f(),
    glances: f(),
    tx: f(),
    ty: f(),
    micro: f(),
    micros: f(),
    mx: f(),
    my: f(),
    omega: f(),
    release: f(),
    phase: f(),
    sleep: f(),
    errX: f(),
    errY: f(),
  };
  // The dormant sites are drawn from the medium and small ones by a seeded score.
  const score = sites.map((s, i) => (s.size === 0 ? 2 : rand4(i, 0, seed, K.CH.TURN)));
  const dormant = [...score].sort((a, b) => a - b)[K.DORMANT - 1] as number;
  for (let i = 0; i < n; i++) {
    const awake = (score[i] as number) > dormant ? 1 : 0;
    e.want[i] = awake;
    e.presence[i] = awake;
    e.wake[i] = awake;
    e.open[i] = awake;
    e.pupil[i] = 0.46;
    e.arrive[i] = -1;
    e.hit[i] = LONG_AGO;
    e.blink[i] = LONG_AGO;
    e.nextBlink[i] = lerp(0.8, 8, rand4(i, 0, seed, K.CH.BLINK));
    e.micro[i] = rand4(i, 0, seed, K.CH.MICRO);
    const spread = 1 + (rand4(i, 0, seed, K.CH.RATE) - 0.5) * 2 * K.OMEGA_SPREAD;
    e.omega[i] = (K.OMEGA[(sites[i] as Site).size] as number) * spread;
    e.release[i] = lerp(K.RELEASE[0], K.RELEASE[1], rand4(i, 0, seed, K.CH.RELEASE));
    e.phase[i] = rand4(i, 1, seed, K.CH.RATE) * TAU;
    e.sleep[i] = rand4(i, 0, seed, K.CH.SLEEP);
    e.errX[i] = (rand4(i, 2, seed, K.CH.RATE) - 0.5) * 2 * K.AIM_ERROR;
    e.errY[i] = (rand4(i, 3, seed, K.CH.RATE) - 0.5) * 2 * K.AIM_ERROR;
  }
  return e;
}

export function createEyewall(seed: number): EyewallState {
  const sd = Math.trunc(finiteOr(seed, 0)) | 0;
  const sites = buildSites(sd);
  const mood = createMood();
  // The ambient schedule reads only these fields of an eye state: the wall is always calm, has no
  // threat and never holds an event back for a blink of its own.
  const host = {
    seed: sd,
    phase: 'calm',
    pendingClick: false,
    threat: 0,
    sinceBlink: 0,
    nextBlink: Number.MAX_VALUE,
    mood,
  } as unknown as EyeState;
  return {
    seed: sd,
    time: 0,
    sites,
    eyes: arrays(sd, sites),
    primed: false,
    clicks: 0,
    waves: 0,
    glitch: LONG_AGO,
    px: 0,
    py: 0,
    anchorX: 0,
    anchorY: 0,
    idle: 0,
    typing: 0,
    typingClock: 0,
    bass: 0,
    bassSlow: 0,
    onsetWait: 0,
    onsets: 0,
    turnWait: 0,
    turns: 0,
    mood,
    ambient: createAmbient(sd),
    host,
    tables: null,
  };
}

function bassOf(input: ThemeInput): number {
  const bands = input.audioBands;
  if (bands && bands.length >= AUDIO_BANDS) {
    let sum = 0;
    for (let b = 0; b < BASS_BANDS; b++) sum += clamp01(finiteOr(bands[b] as number, 0));
    return sum / BASS_BANDS;
  }
  return clamp01(finiteOr(input.audioLevel, 0));
}

function startWave(s: EyewallState): void {
  const e = s.eyes;
  s.waves++;
  s.glitch = 0;
  s.idle = 0;
  const ox = clamp(s.px, -K.HALF_W, K.HALF_W);
  const oy = clamp(s.py, -K.HALF_H, K.HALF_H);
  for (let i = 0; i < s.sites.length; i++) {
    const site = s.sites[i] as Site;
    e.arrive[i] = Math.hypot(site.x - ox, site.y - oy) / K.WAVE_SPEED;
  }
}

function hear(s: EyewallState, input: ThemeInput, dt: number): void {
  const bass = bassOf(input);
  s.bass = chase(s.bass, bass, bass > s.bass ? 0.03 : 0.18, dt);
  s.onsetWait = Math.max(0, s.onsetWait - dt);
  if (s.onsetWait === 0 && bass > 0.25 && bass - s.bassSlow > 0.22) {
    s.onsetWait = 0.3;
    s.onsets++;
    for (let i = 0; i < s.sites.length; i++) {
      if (rand4(i, s.onsets, s.seed, K.CH.ONSET) < 0.3) s.eyes.blink[i] = 0;
    }
  }
  s.bassSlow = chase(s.bassSlow, bass, 0.25, dt);
}

/** One site closes for good and a bare one opens; only while nobody moves the cursor. */
function turnover(s: EyewallState, dt: number): void {
  if (s.idle < K.TURN_AFTER) {
    s.turnWait = 0;
    return;
  }
  s.turnWait -= dt;
  if (s.turnWait > 0) return;
  s.turns++;
  s.turnWait = lerp(K.TURN_GAP[0], K.TURN_GAP[1], rand4(s.turns, 0, s.seed, K.CH.TURN));
  const e = s.eyes;
  let close = -1;
  let open = -1;
  let closeScore = 2;
  let openScore = 2;
  for (let i = 0; i < s.sites.length; i++) {
    const score = rand4(i, s.turns, s.seed, K.CH.TURN);
    if (e.want[i] === 1) {
      if ((s.sites[i] as Site).size > 0 && (e.wake[i] as number) >= 1 && score < closeScore) {
        closeScore = score;
        close = i;
      }
    } else if ((e.presence[i] as number) <= 0 && score < openScore) {
      openScore = score;
      open = i;
    }
  }
  if (close >= 0 && open >= 0) {
    e.want[close] = 0;
    e.want[open] = 1;
  }
}

/** The idle goal of eye `i`: another eye, the viewer, or somewhere at random. */
function newGlance(s: EyewallState, i: number): void {
  const e = s.eyes;
  const c = (e.glances[i] as number) + 1;
  e.glances[i] = c;
  const pick = rand4(i, c, s.seed, K.CH.GLANCE);
  e.glance[i] = lerp(0.6, 2.8, rand4(c, i, s.seed, K.CH.GLANCE)) / (1 + 2 * s.mood.load);
  if (pick < 0.4) {
    const n = s.sites.length;
    const j = (i + 1 + Math.floor((pick / 0.4) * (n - 1))) % n;
    const me = s.sites[i] as Site;
    const other = s.sites[j] as Site;
    const dx = other.x - me.x;
    const dy = other.y - me.y;
    const d = Math.hypot(dx, dy) + K.GAZE_SOFT;
    e.tx[i] = dx / d;
    e.ty[i] = dy / d;
  } else if (pick < 0.55) {
    e.tx[i] = 0;
    e.ty[i] = 0;
  } else {
    e.tx[i] = rand4(i, c, s.seed + 1, K.CH.GLANCE) * 1.6 - 0.8;
    e.ty[i] = rand4(i, c, s.seed + 2, K.CH.GLANCE) * 1.2 - 0.6;
  }
}

function timers(s: EyewallState, i: number, dt: number): void {
  const e = s.eyes;
  if ((e.arrive[i] as number) >= 0) {
    const left = (e.arrive[i] as number) - dt;
    e.arrive[i] = left;
    if (left < 0) {
      e.arrive[i] = -1;
      e.hit[i] = 0;
    }
  }
  e.hit[i] = (e.hit[i] as number) + dt;
  e.blink[i] = (e.blink[i] as number) + dt;
  e.nextBlink[i] = (e.nextBlink[i] as number) - dt;
  if (e.nextBlink[i] <= 0) {
    const c = (e.blinks[i] as number) + 1;
    e.blinks[i] = c;
    e.nextBlink[i] = lerp(2.5, 10, rand4(i, c, s.seed, K.CH.BLINK));
    e.blink[i] = 0;
  }
  e.glance[i] = (e.glance[i] as number) - dt;
  if (e.glance[i] <= 0) newGlance(s, i);
  e.micro[i] = (e.micro[i] as number) - dt;
  if (e.micro[i] <= 0) {
    const c = (e.micros[i] as number) + 1;
    e.micros[i] = c;
    const load = s.mood.load;
    e.micro[i] = lerp(0.4, 1.8, rand4(i, c, s.seed, K.CH.MICRO)) / (1 + 5 * load);
    const amp = 0.05 + 0.17 * load;
    e.mx[i] = (rand4(i, c, s.seed + 1, K.CH.MICRO) - 0.5) * 2 * amp;
    e.my[i] = (rand4(i, c, s.seed + 2, K.CH.MICRO) - 0.5) * 2 * amp;
  }
}

/** Lid opening multiplier of a blink that started `t` seconds ago. */
function blinkShape(t: number): number {
  if (t >= BLINK_LEN) return 1;
  if (t < 0.07) return 1 - t / 0.07;
  if (t < 0.1) return 0;
  return (t - 0.1) / (BLINK_LEN - 0.1);
}

function presenceStep(s: EyewallState, i: number, dt: number): void {
  const e = s.eyes;
  const presence = e.presence[i] as number;
  if (e.want[i] === 1) {
    e.presence[i] = Math.min(1, presence + dt / 1.4);
    if (presence >= 1) e.wake[i] = Math.min(1, (e.wake[i] as number) + dt / 3);
  } else {
    e.wake[i] = Math.max(0, (e.wake[i] as number) - dt / 1.6);
    if (e.wake[i] <= 0) e.presence[i] = Math.max(0, presence - dt / 2);
  }
}

function stepEye(s: EyewallState, i: number, dt: number): void {
  timers(s, i, dt);
  presenceStep(s, i, dt);
  const e = s.eyes;
  const site = s.sites[i] as Site;
  const t = s.time;
  const phase = e.phase[i] as number;
  const typing = s.typing;
  const dx = s.px - site.x;
  const dy = s.py - site.y;
  const d = Math.hypot(dx, dy);
  const loose = clamp01((s.idle - (e.release[i] as number)) / 0.8);

  // Gaze: the cursor, or the eye's own business once it has let go.
  let goalX = dx / (d + K.GAZE_SOFT);
  let goalY = dy / (d + K.GAZE_SOFT);
  goalX += ((e.tx[i] as number) + 0.08 * Math.sin(t * 0.7 + phase) - goalX) * loose;
  goalY += ((e.ty[i] as number) + 0.06 * Math.sin(t * 0.9 + 2 * phase) - goalY) * loose;
  if (typing > 0) {
    // Reading: four hops to the right and back, a line at a time.
    const hop = Math.floor(s.typingClock * 6 + phase) % 5;
    goalX += (-0.6 + 0.3 * hop - goalX) * typing;
    goalY += (0.85 - goalY) * typing;
  }
  goalX += (e.mx[i] as number) + (e.errX[i] as number);
  goalY += (e.my[i] as number) + (e.errY[i] as number);
  // A click snaps every eye to the point.
  const w = (e.omega[i] as number) * ((e.hit[i] as number) < 0.5 ? 2.2 : 1);
  const vx =
    (e.vx[i] as number) +
    (w * w * (goalX - (e.gx[i] as number)) - 2 * K.ZETA * w * (e.vx[i] as number)) * dt;
  const vy =
    (e.vy[i] as number) +
    (w * w * (goalY - (e.gy[i] as number)) - 2 * K.ZETA * w * (e.vy[i] as number)) * dt;
  e.vx[i] = vx;
  e.vy[i] = vy;
  e.gx[i] = (e.gx[i] as number) + vx * dt;
  e.gy[i] = (e.gy[i] as number) + vy * dt;

  // Lids and pupil.
  const near = (1 - smoothstep(K.NEAR_FROM, K.NEAR_TO, d)) * (1 - loose);
  const nx = dx / site.a;
  const ny = dy / (site.up * 1.1);
  const under = loose < 0.5 && nx * nx + ny * ny < 0.8;
  const hit = e.hit[i] as number;
  const after = hit < K.WAVE_FADE ? 1 - smoothstep(0.3, K.WAVE_FADE, hit) : 0;

  let open = 1 + 0.22 * near;
  let tc = 0.07;
  if (under) {
    // Narrowed against the cursor, with a wider peek now and then.
    const peek = smoothstep(0.55, 0.95, Math.sin(t * 2.3 + phase));
    open = 0.48 + 0.24 * peek;
    tc = 0.09;
  }
  open += (0.52 - open) * typing;
  open *= blinkShape(e.blink[i] as number);
  if ((e.blink[i] as number) < BLINK_LEN) tc = 0.015;
  if (hit < K.WAVE_FADE) {
    if (hit < K.WAVE_SHUT) {
      open = 0;
      tc = 0.022;
    } else {
      open += (1.38 - open) * after;
      tc = 0.028;
    }
  }
  // Night: the eyes with the lowest rank fall asleep, up to half of them.
  if ((e.sleep[i] as number) < 0.5 * nightOf(s.mood)) {
    open = 0;
    tc = 0.6;
  }
  const wake = e.wake[i] as number;
  if (wake < 1) open *= 0.18 * smoothstep(0, 0.35, wake) + 0.82 * smoothstep(0.55, 1, wake);
  e.open[i] = chase(e.open[i] as number, open, tc, dt);

  let pupil = 0.46 - 0.2 * near + 0.34 * s.bass;
  pupil += (0.17 - pupil) * after;
  e.pupil[i] = chase(e.pupil[i] as number, clamp(pupil, 0.14, 0.8), 0.06, dt);
  e.veins[i] = clamp01(after + 0.45 * s.mood.load);
}

export function updateEyewall(s: EyewallState, input: ThemeInput, dt: number): void {
  if (!(dt > 0)) return;
  s.time += dt;
  stepMood(s.mood, input, dt);
  s.px = clamp(finiteOr(input.pointerX, 0), -3, 3) * K.HALF_W;
  s.py = clamp(finiteOr(input.pointerY, 0), -3, 3) * K.HALF_H;
  const clicks = Math.max(0, finiteOr(input.clicks, 0));
  if (!s.primed) {
    s.primed = true;
    s.clicks = clicks;
    s.anchorX = s.px;
    s.anchorY = s.py;
  }
  if (Math.hypot(s.px - s.anchorX, s.py - s.anchorY) > K.MOTION_MIN) {
    s.anchorX = s.px;
    s.anchorY = s.py;
    s.idle = 0;
  } else {
    s.idle += dt;
  }
  s.glitch += dt;
  if (clicks > s.clicks) startWave(s);
  s.clicks = clicks;
  const rate = clamp01(finiteOr(input.typingRate, 0));
  s.typing = chase(s.typing, rate > 0 ? Math.min(1, 0.45 + rate) : 0, rate > 0 ? 0.2 : 0.6, dt);
  if (s.typing < 1e-4) s.typing = 0;
  else {
    s.typingClock += dt * (0.5 + rate);
    s.idle = 0;
  }
  hear(s, input, dt);
  turnover(s, dt);
  updateAmbient(s.host, s.ambient, dt);
  for (let i = 0; i < s.sites.length; i++) stepEye(s, i, dt);
}

export function formatEyewallReadout(s: EyewallState): string {
  let awake = 0;
  for (let i = 0; i < s.sites.length; i++) awake += s.eyes.want[i] as number;
  return `eyes ${awake} waves ${s.waves} rest ${s.idle.toFixed(1)}s turns ${s.turns}`;
}
