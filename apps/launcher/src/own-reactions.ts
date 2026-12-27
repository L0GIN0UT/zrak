/**
 * The reactions of an own photo or video: the user's list of links «event -> parameter» (see
 * `model/reactions.ts`) turned into a picture shift, zoom, gamma and detail changes, glitch
 * effects, a night grade and a grid density step. Input values arrive already gated and smoothed
 * (`PointerInput`); the same inputs at the same times give the same output.
 */
import {
  DEFAULT_EFFECTS,
  glitchBurstInto,
  type ColorMode,
  type MutableEffects,
} from '@asci/engine';
import { daylight } from '@asci/themes';
import { OPEN_GATE, type InputGate } from './input';
import {
  SOURCE_IDS,
  defaultLinks,
  densityStep,
  evaluateLinks,
  newEvalState,
  newTargetValues,
  type ReactionLink,
  type SourceId,
  type SourceValues,
} from './model/reactions';

/** Largest shift of the picture, as a fraction of the canvas size. */
export const PARALLAX_MAX = 0.015;
/** A click is an impulse that falls from 1 to 0 over this many seconds; a burst lasts as long. */
export const CLICK_BURST = { duration: 0.7, strength: 1 } as const;
/** Gamma added at brightness 1 (above 1 brightens). */
export const AUDIO_GAMMA = 0.5;
/** Detail added at detail 1. */
export const DETAIL_RANGE = 0.5;
/** Extra scale at zoom 1. */
export const ZOOM_MAX = 0.25;
/** Exposure (stops) removed at full night. */
export const NIGHT_EXPOSURE = 0.7;
/** The spectrum groups: bands 0..7 bass, 8..21 mid, 22..31 treble (32 log-spaced bands). */
const BASS_END = 8;
const MID_END = 22;
/** A group's mean is low for real music; this lifts it to a usable 0..1. */
const BAND_GAIN = 1.6;

export interface ReactionInput {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly clicks: number;
  readonly audioLevel: number;
  readonly audioBands?: ArrayLike<number> | undefined;
  readonly typingRate: number;
  /** Absent while the time-of-day reaction is off. */
  readonly dayPhase?: number | undefined;
  readonly load?: number | undefined;
  readonly battery?: number | undefined;
}

export interface ReactionTick {
  /** Eased picture shift, -1..1 on each axis (multiply by `PARALLAX_MAX` x size). */
  shiftX: number;
  shiftY: number;
  /** 0..1: extra scale = `ZOOM_MAX` x this. */
  zoom: number;
  /** Gamma added to the look's own. */
  gammaAdd: number;
  /** Detail added to the look's own. */
  detailAdd: number;
  /** 0 = day, 1 = full night. */
  night: number;
  /** Grid density step (see `densityStep`). */
  densityStep: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const finite = (v: number | undefined): number => (v !== undefined && Number.isFinite(v) ? v : 0);

function bandMean(bands: ArrayLike<number>, from: number, to: number): number {
  let sum = 0;
  const end = Math.min(to, bands.length);
  for (let i = from; i < end; i++) sum += finite(bands[i]);
  return end > from ? clamp((sum / (end - from)) * BAND_GAIN, 0, 1) : 0;
}

/** Which global switch hides a source from the links (a closed gate = the link does nothing). */
function gated(id: SourceId, gate: InputGate, input: ReactionInput): boolean {
  switch (id) {
    case 'pointerX':
    case 'pointerY':
      return !gate.cursor;
    case 'click':
      return !gate.clicks;
    case 'sound':
    case 'bass':
    case 'mid':
    case 'treble':
      return !gate.audio;
    case 'typing':
      return !gate.typing;
    case 'daylight':
      return !gate.time || input.dayPhase === undefined;
    case 'load':
      return !gate.load || input.load === undefined;
    case 'battery':
      return !gate.battery || input.battery === undefined;
  }
}

/** The state between frames: the click impulse, the smoothing of every link and the running burst. */
export class OwnReactions {
  /** Live effects for `renderer.setEffects`; the host reuses this object. */
  readonly effects: MutableEffects = { ...DEFAULT_EFFECTS };
  /** The source values of the last frame, for the meters (null = off); one reused object. */
  readonly sources = Object.fromEntries(SOURCE_IDS.map((s) => [s, null])) as SourceValues;
  private links: readonly ReactionLink[];
  private readonly state = newEvalState();
  private readonly values = newTargetValues();
  private clicks: number | null = null;
  private clickAt = -1e9;
  private burstAt = -1e9;
  private burstStrength = 0;
  private step = 0;
  private last: number | null = null;
  private readonly out: ReactionTick = {
    shiftX: 0,
    shiftY: 0,
    zoom: 0,
    gammaAdd: 0,
    detailAdd: 0,
    night: 0,
    densityStep: 0,
  };

  constructor(links: readonly ReactionLink[] = defaultLinks()) {
    this.links = links;
  }

  setLinks(links: readonly ReactionLink[]): void {
    this.links = links;
  }

  /**
   * One frame at theme time `t` (seconds); `strength` (0..1) scales the reactions. The returned
   * object is reused.
   */
  tick(t: number, input: ReactionInput, gate: InputGate = OPEN_GATE, strength = 1): ReactionTick {
    const dt = this.last === null ? 0 : clamp(t - this.last, 0, 0.25);
    this.last = t;
    if (this.clicks !== null && input.clicks > this.clicks) this.clickAt = t;
    this.clicks = input.clicks;

    const s = this.sources;
    const bands = input.audioBands;
    const level = clamp(finite(input.audioLevel), 0, 1);
    s.pointerX = clamp(finite(input.pointerX), -1, 1);
    s.pointerY = clamp(finite(input.pointerY), -1, 1);
    s.click = clamp(1 - (t - this.clickAt) / CLICK_BURST.duration, 0, 1);
    s.sound = level;
    s.bass = bands ? bandMean(bands, 0, BASS_END) : level;
    s.mid = bands ? bandMean(bands, BASS_END, MID_END) : level;
    s.treble = bands ? bandMean(bands, MID_END, bands.length) : level;
    s.typing = clamp(finite(input.typingRate), 0, 1);
    s.daylight = input.dayPhase === undefined ? null : daylight(input.dayPhase);
    s.load = input.load === undefined ? null : clamp(finite(input.load), 0, 1);
    s.battery = input.battery === undefined ? null : clamp(finite(input.battery), 0, 1);
    for (const id of SOURCE_IDS) if (gated(id, gate, input)) s[id] = null;

    const v = evaluateLinks(this.links, s, dt, this.state, this.values, strength);
    if (v.trigger > 0) {
      this.burstAt = t;
      this.burstStrength = v.trigger;
    }
    const e = glitchBurstInto(this.effects, t, {
      start: this.burstAt,
      duration: CLICK_BURST.duration,
      strength: this.burstStrength,
      seed: v.triggers,
    });
    // The glitch burst plus the levels the links set directly.
    e.tear = Math.min(1, e.tear + v.tear);
    e.split = Math.min(1, e.split + v.split);
    e.scan = Math.min(1, e.scan + v.scan);

    this.step = densityStep(this.step, v.density);
    const o = this.out;
    o.shiftX = v.shiftX;
    o.shiftY = v.shiftY;
    o.zoom = v.zoom;
    o.gammaAdd = v.brightness * AUDIO_GAMMA;
    o.detailAdd = v.detail * DETAIL_RANGE;
    o.night = v.night;
    o.densityStep = this.step;
    return o;
  }
}

/** A palette made dimmer, a little colder and bluer for `night` (0..1); a source palette is unchanged. */
export function gradeColor(color: ColorMode, night: number): ColorMode {
  if (night <= 0 || color.mode !== 'palette') return color;
  const k = clamp(night, 0, 1);
  const ch = (v: number, f: number): number => Math.round(clamp(v * (1 + f * k), 0, 255));
  return {
    ...color,
    stops: color.stops.map((s) => ({
      ...s,
      color: [ch(s.color[0], -0.3), ch(s.color[1], -0.12), ch(s.color[2], 0.1)] as const,
    })),
  };
}

/** Rounds to a step so that a style is re-applied only when something visible changed. */
export const quantise = (v: number, step: number): number => Math.round(v / step) * step;
