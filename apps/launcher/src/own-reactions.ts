/**
 * The fixed reactions of an own photo or video, as plain mapping code in the host. Input values
 * arrive already gated and smoothed (`PointerInput`); this turns them into a picture shift, glitch
 * effects, a gamma pulse and a night grade. The same inputs at the same times give the same output.
 */
import {
  DEFAULT_EFFECTS,
  glitchBurstInto,
  type ColorMode,
  type MutableEffects,
} from '@asci/engine';
import { daylight } from '@asci/themes';

/** Largest shift of the picture, as a fraction of the canvas size. */
export const PARALLAX_MAX = 0.015;
/** Time constant of the shift easing (seconds): about 0.6 s to settle. */
export const PARALLAX_TAU = 0.2;
/** A click makes this glitch burst. */
export const CLICK_BURST = { duration: 0.7, strength: 1 } as const;
/** Gamma added at full sound level (above 1 brightens). */
export const AUDIO_GAMMA = 0.5;
/** Scan amount at full typing rate. */
export const TYPING_SCAN = 0.7;
/** Exposure (stops) removed at full night. */
export const NIGHT_EXPOSURE = 0.7;

export interface ReactionInput {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly clicks: number;
  readonly audioLevel: number;
  readonly typingRate: number;
  /** Absent while the time-of-day reaction is off. */
  readonly dayPhase?: number | undefined;
}

export interface ReactionTick {
  /** Eased picture shift, -1..1 on each axis (multiply by `PARALLAX_MAX` x size). */
  shiftX: number;
  shiftY: number;
  /** Gamma added to the look's own. */
  gammaAdd: number;
  /** 0 = day, 1 = full night. */
  night: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const finite = (v: number): number => (Number.isFinite(v) ? v : 0);

/** The state between frames: eased shift, the last click count and the running burst. */
export class OwnReactions {
  /** Live effects for `renderer.setEffects`; the host reuses this object. */
  readonly effects: MutableEffects = { ...DEFAULT_EFFECTS };
  private shiftX = 0;
  private shiftY = 0;
  private clicks: number | null = null;
  private burstAt = -1e9;
  private burstSeed = 0;
  private last: number | null = null;
  private readonly out: ReactionTick = { shiftX: 0, shiftY: 0, gammaAdd: 0, night: 0 };

  /** One frame at theme time `t` (seconds). The returned object is reused. */
  tick(t: number, input: ReactionInput): ReactionTick {
    const dt = this.last === null ? 0 : clamp(t - this.last, 0, 0.25);
    this.last = t;
    const k = 1 - Math.exp(-dt / PARALLAX_TAU);
    this.shiftX += (clamp(finite(input.pointerX), -1, 1) - this.shiftX) * k;
    this.shiftY += (clamp(finite(input.pointerY), -1, 1) - this.shiftY) * k;

    if (this.clicks !== null && input.clicks > this.clicks) {
      this.burstAt = t;
      this.burstSeed = input.clicks;
    }
    this.clicks = input.clicks;
    glitchBurstInto(this.effects, t, {
      start: this.burstAt,
      duration: CLICK_BURST.duration,
      strength: CLICK_BURST.strength,
      seed: this.burstSeed,
    });
    // Typing adds scan bands under whatever the burst does.
    this.effects.scan = Math.max(this.effects.scan, clamp(input.typingRate, 0, 1) * TYPING_SCAN);

    const o = this.out;
    o.shiftX = this.shiftX;
    o.shiftY = this.shiftY;
    o.gammaAdd = clamp(input.audioLevel, 0, 1) * AUDIO_GAMMA;
    o.night = input.dayPhase === undefined ? 0 : 1 - daylight(input.dayPhase);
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
