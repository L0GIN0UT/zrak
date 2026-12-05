import { clamp, clamp01, finiteOr, rand4 } from '../math';
import type { ThemeInput } from '../types';
import { bandsLevel, createAudio, stepAudio, type AudioState } from './audio';
import * as C from './constants';
import { buildLattice } from '../common/noise';
import { createMood, stepMood, type Mood } from '../common/mood';
import { synthBands } from './spectrum';
import type { SignalTables } from './tables';

/** Hash channels (the fourth argument of `rand4`): every use has its own stream. */
export const CH = {
  LATTICE: 11,
  AMBIENT_GAP: 23,
  AMBIENT_KIND: 24,
  AMBIENT_FRAMES: 25,
  ACCENT_CHANCE: 26,
  ACCENT_FRAMES: 27,
  GLITCH_BANDS: 31,
  GLITCH_ROW: 32,
  GLITCH_HEIGHT: 33,
  GLITCH_SHIFT: 34,
  GLITCH_SIDE: 35,
  GLITCH_START: 36,
  GLITCH_LEN: 37,
  NOISE: 41,
  EMBER_SLOT: 51,
  EMBER_HIT: 52,
  EMBER_POS: 53,
  EMBER_COL: 54,
  HOP_SLOT: 55,
  HOP_HIT: 56,
  HOP_SIZE: 57,
} as const;

/** Glitch kinds. */
export const G_NONE = 0;
export const G_SLIP = 1;
export const G_CHROMA = 2;
export const G_CLICK = 3;

export interface SignalState {
  readonly seed: number;
  time: number;
  readonly audio: AudioState;
  /** Eased time of day and PC load (neutral when the host gives neither). */
  readonly mood: Mood;

  /** Seeded noise lattice. */
  readonly lat: Float32Array;

  /** Target bands of this step (display gain applied; synthesised when the host gives none). */
  readonly raw: Float32Array;
  /** Smoothed bands (fast attack, slower fall): the sound only, then the shown bars with the idle ripple. */
  readonly snd: Float32Array;
  readonly bar: Float32Array;
  /** Peak caps (0..1) and their hold timers. */
  readonly peak: Float32Array;
  readonly peakT: Float32Array;
  /** True when the last update used host bands (false: synthesised from the level). */
  hasBands: boolean;

  /** Band history ring (`C.HIST` columns, newest at `head`) and the time since the head was written. */
  readonly hist: Float32Array;
  head: number;
  histFrac: number;
  /** Idle weight 0..1 (1 = silence). */
  idle: number;

  // click shocks (pointer x at the click in -1..1, age in s; negative = free)
  readonly shX: Float32Array;
  readonly shAge: Float32Array;
  shNext: number;
  clicksSeen: number;
  clicksPrimed: boolean;

  // eased pointer (critically damped)
  px: number;
  py: number;
  vx: number;
  vy: number;

  // typing and the idle clock it speeds up (embers)
  typing: number;
  flow: number;

  // glitch event
  gKind: number;
  gAge: number;
  gFrames: number;
  gSerial: number;
  /** Seconds since the last glitch began. */
  gSince: number;
  ambientTimer: number;
  ambientNo: number;

  /** Render scratch for the current surface (replaced when the grid changes). */
  tables: SignalTables | null;
}

const between = (r: number, range: readonly [number, number]): number =>
  range[0] + (range[1] - range[0]) * r;

function nextAmbient(s: SignalState): number {
  return between(rand4(s.ambientNo++, 0, s.seed, CH.AMBIENT_GAP), C.AMBIENT_GAP);
}

export function createSignal(seed: number): SignalState {
  const sd = Math.trunc(finiteOr(seed, 1)) | 0;
  const lat = buildLattice(sd, CH.LATTICE, C.LAT);
  const s: SignalState = {
    seed: sd,
    time: 0,
    audio: createAudio(),
    mood: createMood(),
    lat,
    raw: new Float32Array(C.BANDS),
    snd: new Float32Array(C.BANDS),
    bar: new Float32Array(C.BANDS),
    peak: new Float32Array(C.BANDS),
    peakT: new Float32Array(C.BANDS),
    hasBands: false,
    hist: new Float32Array(C.HIST * C.BANDS),
    head: 0,
    histFrac: 0,
    idle: 1,
    shX: new Float32Array(C.MAX_SHOCKS),
    shAge: new Float32Array(C.MAX_SHOCKS).fill(-1),
    shNext: 0,
    clicksSeen: 0,
    clicksPrimed: false,
    px: 0,
    py: 0,
    vx: 0,
    vy: 0,
    typing: 0,
    flow: 0,
    gKind: G_NONE,
    gAge: 0,
    gFrames: 0,
    gSerial: 0,
    gSince: 10,
    ambientTimer: 0,
    ambientNo: 0,
    tables: null,
  };
  s.ambientTimer = nextAmbient(s);
  // The picture already exists at t = 0: the idle ripple fills the whole history.
  stepBars(s, 0, undefined);
  for (let j = 0; j < C.HIST; j++) s.hist.set(s.bar, j * C.BANDS);
  return s;
}

/** Extra cap height (share of the analyser) of band `b`: a short seeded jump at the start of some slots. */
function hop(s: SignalState, b: number): number {
  const period = C.HOP_PERIOD * (0.8 + rand4(b, 0, s.seed, CH.HOP_SLOT));
  const x = s.time / period + rand4(b, 1, s.seed, CH.HOP_SLOT);
  const slot = Math.floor(x);
  if ((x - slot) * period > 0.05 || s.time < 0.2) return 0;
  if (rand4(slot, b, s.seed, CH.HOP_HIT) >= C.HOP_CHANCE) return 0;
  return s.idle * between(rand4(slot, b, s.seed, CH.HOP_SIZE), C.HOP_HEIGHT);
}

/** Band target, smoothing, idle ripple, peak caps, ribbon amplitudes and phases for one step. */
function stepBars(s: SignalState, dt: number, bands: ArrayLike<number> | undefined): void {
  const B = C.BANDS;
  const a = s.audio;
  const n = bands ? bands.length : 0;
  s.hasBands = n > 0;
  if (n > 0) {
    for (let b = 0; b < B; b++) {
      const src = n === B ? b : Math.min(n - 1, Math.floor((b * n) / B));
      s.raw[b] = clamp01(finiteOr(bands?.[src] as number, 0)) * (1 + (C.HIGH_BOOST * b) / (B - 1));
    }
  } else {
    synthBands(s.raw, s.lat, s.time, a.env, a.fast, a.slow, a.kick);
  }
  const ka = 1 - Math.exp(-dt / C.BAR_ATTACK_TC);
  const kr = 1 - Math.exp(-dt / C.BAR_RELEASE_TC);
  s.idle = 1 - clamp01(a.env * 3.2 + a.fast);
  const breath = 0.85 + 0.15 * Math.sin(s.time * 0.6);
  const ld = s.mood.load;
  for (let b = 0; b < B; b++) {
    const target = s.raw[b] as number;
    const cur = s.snd[b] as number;
    const v = cur + (target - cur) * (target > cur ? ka : kr);
    s.snd[b] = v;
    const u = b / (B - 1);
    // Two waves travelling in opposite directions: neighbours differ clearly, the crest drifts.
    const wave = 0.5 + 0.5 * Math.sin(u * 12.5 - s.time * C.IDLE_SPEED);
    const fine = 0.5 + 0.5 * Math.sin(u * 29 + s.time * 0.8 + 1.3);
    const idleLevel =
      s.idle * breath * (C.IDLE_MEAN + C.IDLE_SWING * Math.pow(wave * (0.55 + 0.45 * fine), 1.8));
    // PC load: a faint hiss over the bars (zero without load)
    const hiss =
      ld *
      C.LOAD_HISS *
      (0.5 + 0.5 * Math.sin(b * 2.7 + s.time * 9.1 + 2 * Math.sin(b * 5.3 + s.time * 3.7)));
    const bar = (v > idleLevel ? v : idleLevel) + hiss;
    s.bar[b] = bar > 1 ? 1 : bar;
    // Peak cap: follows the bar up at once, holds, then falls. At rest it hovers above its bar.
    const hover = s.idle * C.IDLE_HOVER * (0.55 + 0.45 * Math.sin(s.time * 1.7 + b * 0.9));
    const lift = bar + hover + hop(s, b);
    const capIn = lift > 1 ? 1 : lift;
    const pk = s.peak[b] as number;
    if (capIn >= pk) {
      s.peak[b] = capIn;
      s.peakT[b] = C.PEAK_HOLD;
    } else if ((s.peakT[b] as number) > 0) {
      s.peakT[b] = (s.peakT[b] as number) - dt;
    } else {
      s.peak[b] = Math.max(capIn, pk - C.PEAK_FALL * dt);
    }
  }
  // History: a stored column at a fixed rate, the live one in between.
  s.histFrac += dt * C.HIST_RATE;
  while (s.histFrac >= 1) {
    s.histFrac -= 1;
    s.head = (s.head + C.HIST - 1) % C.HIST;
    s.hist.set(s.bar, s.head * C.BANDS);
  }
}

function launchShock(s: SignalState, x: number): void {
  let slot = -1;
  for (let i = 0; i < C.MAX_SHOCKS; i++) {
    if ((s.shAge[i] as number) < 0) {
      slot = i;
      break;
    }
  }
  if (slot < 0) {
    slot = s.shNext;
    s.shNext = (s.shNext + 1) % C.MAX_SHOCKS;
  }
  s.shX[slot] = x;
  s.shAge[slot] = 0;
}

function startGlitch(s: SignalState, kind: number, frames: number): void {
  s.gKind = kind;
  s.gAge = 0;
  s.gFrames = frames;
  s.gSerial++;
  s.gSince = 0;
}

export function updateSignal(s: SignalState, input: ThemeInput, dt: number): void {
  if (!(dt > 0)) return;
  s.time += dt;
  stepMood(s.mood, input, dt);
  const a = s.audio;
  const bands = input.audioBands;
  const level =
    bands && bands.length > 0
      ? Math.max(finiteOr(input.audioLevel, 0), bandsLevel(bands))
      : input.audioLevel;
  stepAudio(a, level, dt);
  const rate = clamp01(finiteOr(input.typingRate, 0));

  // --- pointer: critically damped follow of the (clamped) cursor -------------------------------
  const tx = clamp(finiteOr(input.pointerX, 0), -1, 1);
  const ty = clamp(finiteOr(input.pointerY, 0), -1, 1);
  const w = C.POINTER_OMEGA;
  s.vx += (w * w * (tx - s.px) - 2 * w * s.vx) * dt;
  s.vy += (w * w * (ty - s.py) - 2 * w * s.vy) * dt;
  s.px += s.vx * dt;
  s.py += s.vy * dt;

  stepBars(s, dt, bands);

  // --- click shocks ------------------------------------------------------------------------------
  for (let i = 0; i < C.MAX_SHOCKS; i++) {
    const age = s.shAge[i] as number;
    if (age < 0) continue;
    s.shAge[i] = age + dt > C.SHOCK_LIFE ? -1 : age + dt;
  }
  // The host counter is sanitised like the other inputs; a counter that goes backwards (a host
  // reset) is adopted, so later clicks still register.
  const clicks = Math.trunc(finiteOr(input.clicks, 0));
  if (!s.clicksPrimed) {
    s.clicksPrimed = true;
    s.clicksSeen = clicks;
  } else if (clicks < s.clicksSeen) {
    s.clicksSeen = clicks;
  } else if (clicks > s.clicksSeen) {
    s.clicksSeen = clicks;
    launchShock(s, tx);
    startGlitch(s, G_CLICK, C.CLICK_FRAMES);
    a.kick = Math.max(a.kick, 0.6);
  }

  // --- typing: the eased rate runs the ember clock faster ----------------------------------------
  s.typing +=
    (rate - s.typing) *
    (1 - Math.exp(-dt / (rate > s.typing ? C.TYPING_RISE_TC : C.TYPING_FALL_TC)));
  if (s.typing < 1e-4 && rate === 0) s.typing = 0;
  s.flow += (1 + C.EMBER_TYPE_GAIN * s.typing + C.LOAD_FLOW * s.mood.load) * dt;

  // --- glitch: an event in progress, a beat accent, the rare ambient one -------------------------
  s.gSince += dt;
  if (s.gKind !== G_NONE) {
    s.gAge += dt;
    if (Math.floor(s.gAge / C.FRAME + 1e-6) >= s.gFrames) s.gKind = G_NONE;
  }
  if (s.gKind === G_NONE) {
    if (a.onset && s.gSince >= C.ONSET_GAP) {
      const r = rand4(s.gSerial, a.strength > 0.5 ? 1 : 0, s.seed, CH.ACCENT_CHANCE);
      if (s.gSince >= C.ACCENT_CALM || r < C.ACCENT_CHANCE) {
        const f = Math.round(
          between(rand4(s.gSerial, 0, s.seed, CH.ACCENT_FRAMES), C.ACCENT_FRAMES),
        );
        startGlitch(s, G_SLIP, f);
      }
    }
    s.ambientTimer -= dt;
    if (s.ambientTimer <= 0 && s.gKind === G_NONE && s.gSince >= C.AMBIENT_QUIET) {
      const no = s.ambientNo;
      const chroma = rand4(no, 0, s.seed, CH.AMBIENT_KIND) < 0.4;
      const f = Math.round(between(rand4(no, 0, s.seed, CH.AMBIENT_FRAMES), C.AMBIENT_FRAMES));
      startGlitch(s, chroma ? G_CHROMA : G_SLIP, f);
      s.ambientTimer = nextAmbient(s);
    }
  }
}

export function formatSignalReadout(s: SignalState): string {
  const a = s.audio;
  let shocks = 0;
  for (const g of s.shAge) if (g >= 0) shocks++;
  return (
    `env ${a.env.toFixed(2)} fast ${a.fast.toFixed(2)} loud ${a.loud.toFixed(2)} ` +
    `shocks ${shocks} typing ${s.typing.toFixed(2)} glitch ${s.gKind}`
  );
}
