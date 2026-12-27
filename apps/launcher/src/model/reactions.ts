/**
 * Reaction links of an own photo or video: «event -> parameter -> strength and smoothness». Pure: the
 * shapes, the checks on what the shell stores, the ready sets and one evaluation function
 * `(links, sources, dt, state) -> target values`. Nothing here touches the DOM, the clock or the
 * engine; the host (`own-reactions.ts`) feeds it source values and applies the result.
 */
import type { ReactionRow } from './settings-model';

export const SOURCE_IDS = [
  'pointerX',
  'pointerY',
  'click',
  'sound',
  'bass',
  'mid',
  'treble',
  'typing',
  'daylight',
  'load',
  'battery',
] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

export const TARGET_IDS = [
  'shiftX',
  'shiftY',
  'zoom',
  'brightness',
  'detail',
  'glitch',
  'tear',
  'split',
  'scan',
  'night',
  'density',
] as const;
export type TargetId = (typeof TARGET_IDS)[number];

/** A source is -1..1 (the pointer) or 0..1; `row` is the global switch that gates it. */
export const SOURCES: Readonly<Record<SourceId, { bipolar: boolean; row: ReactionRow }>> = {
  pointerX: { bipolar: true, row: 'cursor' },
  pointerY: { bipolar: true, row: 'cursor' },
  click: { bipolar: false, row: 'clicks' },
  sound: { bipolar: false, row: 'audio' },
  bass: { bipolar: false, row: 'audio' },
  mid: { bipolar: false, row: 'audio' },
  treble: { bipolar: false, row: 'audio' },
  typing: { bipolar: false, row: 'typing' },
  daylight: { bipolar: false, row: 'time' },
  load: { bipolar: false, row: 'load' },
  battery: { bipolar: false, row: 'battery' },
};

/** The safe range each target is clamped to after the links are summed. */
export const TARGETS: Readonly<Record<TargetId, { min: number; max: number }>> = {
  shiftX: { min: -1, max: 1 },
  shiftY: { min: -1, max: 1 },
  zoom: { min: 0, max: 1 },
  brightness: { min: -1, max: 1 },
  detail: { min: -1, max: 1 },
  glitch: { min: 0, max: 1 },
  tear: { min: 0, max: 1 },
  split: { min: 0, max: 1 },
  scan: { min: 0, max: 1 },
  night: { min: 0, max: 1 },
  density: { min: -1, max: 1 },
};

export interface ReactionLink {
  id: string;
  source: SourceId;
  target: TargetId;
  /** -1..1; a negative amount inverts the source (stronger when the source is lower). */
  amount: number;
  /** Seconds of critically damped smoothing, 0..3. */
  smooth: number;
  enabled: boolean;
}

export const MAX_LINKS = 24;
export const SMOOTH_MAX = 3;

/** The three smoothness steps of the UI. */
export const SMOOTH_STEPS = { sharp: 0, soft: 0.3, slow: 1.2 } as const;
export type SmoothStep = keyof typeof SMOOTH_STEPS;

/** The step whose seconds equal `smooth`, or null for a custom value. */
export function smoothStepOf(smooth: number): SmoothStep | null {
  const hit = (Object.entries(SMOOTH_STEPS) as [SmoothStep, number][]).find(
    ([, s]) => Math.abs(s - smooth) < 1e-6,
  );
  return hit ? hit[0] : null;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const ID_RE = /^[a-z0-9_-]{1,40}$/;

/** A link from the shell; anything it could not trust is dropped (null = not a link). */
export function normalizeLink(raw: unknown): ReactionLink | null {
  if (!isObj(raw)) return null;
  const { id, source, target, amount, smooth, enabled } = raw;
  if (typeof id !== 'string' || !ID_RE.test(id)) return null;
  const src = SOURCE_IDS.find((s) => s === source);
  const tgt = TARGET_IDS.find((s) => s === target);
  if (!src || !tgt) return null;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  if (typeof smooth !== 'number' || !Number.isFinite(smooth)) return null;
  return {
    id,
    source: src,
    target: tgt,
    amount: clamp(amount, -1, 1),
    smooth: clamp(smooth, 0, SMOOTH_MAX),
    enabled: enabled !== false,
  };
}

/** The stored list; `null` when there is none (an entry that was never edited). */
export function normalizeLinks(raw: unknown): ReactionLink[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ReactionLink[] = [];
  for (const r of raw as unknown[]) {
    const l = normalizeLink(r);
    if (l && !out.some((o) => o.id === l.id) && out.length < MAX_LINKS) out.push(l);
  }
  return out;
}

let counter = 0;
/** A fresh id for a link made in the UI. */
export const newLinkId = (): string => `l-${Date.now().toString(36)}-${(counter++).toString(36)}`;

/** A new link with sensible values, used by «Добавить связь». */
export function newLink(): ReactionLink {
  return {
    id: newLinkId(),
    source: 'sound',
    target: 'brightness',
    amount: 0.6,
    smooth: SMOOTH_STEPS.soft,
    enabled: true,
  };
}

// ---- ready sets ----------------------------------------------------------------------------------

export const PRESET_IDS = ['calm', 'music', 'typing', 'alive'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

type Spec = readonly [SourceId, TargetId, number, number];

const PRESET_SPECS: Readonly<Record<PresetId, readonly Spec[]>> = {
  calm: [
    ['pointerX', 'shiftX', 1, SMOOTH_STEPS.slow],
    ['pointerY', 'shiftY', 1, SMOOTH_STEPS.slow],
    ['daylight', 'night', -1, SMOOTH_STEPS.slow],
  ],
  music: [
    ['bass', 'brightness', 0.8, SMOOTH_STEPS.soft],
    ['treble', 'scan', 0.6, SMOOTH_STEPS.soft],
    ['sound', 'glitch', 1, SMOOTH_STEPS.sharp],
  ],
  typing: [
    ['typing', 'tear', 0.5, SMOOTH_STEPS.soft],
    ['typing', 'scan', 0.7, SMOOTH_STEPS.sharp],
    ['click', 'glitch', 1, SMOOTH_STEPS.sharp],
  ],
  // What an own theme did before the links existed: shift by the cursor, a burst on a click, sound
  // pulses the brightness, typing adds scan bands, night dims and cools.
  alive: [
    ['pointerX', 'shiftX', 1, SMOOTH_STEPS.soft],
    ['pointerY', 'shiftY', 1, SMOOTH_STEPS.soft],
    ['click', 'glitch', 1, SMOOTH_STEPS.sharp],
    ['sound', 'brightness', 1, SMOOTH_STEPS.sharp],
    ['typing', 'scan', 0.7, SMOOTH_STEPS.sharp],
    ['daylight', 'night', -1, SMOOTH_STEPS.sharp],
  ],
};

/** A fresh list for a ready set (ids are stable per set, so applying it twice changes nothing). */
export function presetLinks(id: PresetId): ReactionLink[] {
  return PRESET_SPECS[id].map(([source, target, amount, smooth], i) => ({
    id: `${id}-${i + 1}`,
    source,
    target,
    amount,
    smooth,
    enabled: true,
  }));
}

/** The list of an entry that was never edited: the behaviour before the links existed. */
export const defaultLinks = (): ReactionLink[] => presetLinks('alive');

/** The ready set the list equals, if any (the list may be reordered or not). */
export function presetOf(links: readonly ReactionLink[]): PresetId | null {
  const key = (l: ReactionLink): string =>
    `${l.source}|${l.target}|${l.amount}|${l.smooth}|${l.enabled}`;
  const mine = links.map(key).sort().join('\n');
  return PRESET_IDS.find((p) => presetLinks(p).map(key).sort().join('\n') === mine) ?? null;
}

// ---- evaluation ----------------------------------------------------------------------------------

/** Source values; `null` = the source is off or unreadable (its links do nothing). */
export type SourceValues = Record<SourceId, number | null>;

/** Summed, clamped target values, plus the glitch trigger of this frame. */
export type TargetValues = Record<TargetId, number> & {
  /** > 0 on the frame a glitch burst should start; its strength (0.35..1). */
  trigger: number;
  /** How many bursts started so far (a seed for the band pattern). */
  triggers: number;
};

interface Damped {
  x: number;
  v: number;
}

export interface EvalState {
  time: number;
  damped: Map<string, Damped>;
  /** Slow average of the glitch input, for onset detection. */
  avg: number | null;
  /** The glitch input of the previous frame. */
  prev: number;
  lastTrigger: number;
  triggers: number;
}

export const newEvalState = (): EvalState => ({
  time: 0,
  damped: new Map(),
  avg: null,
  prev: 0,
  lastTrigger: Number.NEGATIVE_INFINITY,
  triggers: 0,
});

export function newTargetValues(): TargetValues {
  const out = { trigger: 0, triggers: 0 } as TargetValues;
  for (const id of TARGET_IDS) out[id] = 0;
  return out;
}

/** The glitch input must rise by this much above its slow average (and reach `GLITCH_MIN`) to fire. */
export const GLITCH_ONSET = 0.25;
export const GLITCH_MIN = 0.3;
/** Shortest time between two bursts. */
export const GLITCH_REFRACTORY = 0.15;
const GLITCH_AVG_TAU = 0.5;

/** One critically damped step towards `target` (no overshoot); exactly on target once settled. */
function damp(s: Damped, target: number, smoothTime: number, dt: number): number {
  if (smoothTime <= 1e-3) {
    s.x = target;
    s.v = 0;
    return target;
  }
  if (dt <= 0) return s.x;
  const omega = 2 / smoothTime;
  const x = omega * dt;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = s.x - target;
  const temp = (s.v + omega * change) * dt;
  s.v = (s.v - omega * temp) * e;
  s.x = target + (change + temp) * e;
  if (Math.abs(s.x - target) < 1e-4 && Math.abs(s.v) < 1e-3) {
    s.x = target;
    s.v = 0;
  }
  return s.x;
}

/** What one link asks of its target for the source value `v` (null = source unavailable). */
export function contribution(link: ReactionLink, v: number | null): number {
  if (!link.enabled || v === null) return 0;
  const a = Math.abs(link.amount);
  if (link.amount >= 0) return a * v;
  return a * (SOURCES[link.source].bipolar ? -v : 1 - v);
}

/**
 * One frame. Every enabled link turns its source into a contribution, eased with a critically
 * damped spring of its own; contributions are summed per target and clamped to the target's range.
 * With no links every value is exactly 0 (the plain picture). `dt` is seconds, clamped to 0..0.25.
 * The glitch target is an impulse: a burst starts when its input jumps above its slow average.
 * `strength` (0..1) scales what all links ask for: every target value and the burst. Whether a
 * burst starts is decided before it, so a weaker setting weakens a click instead of losing it.
 */
export function evaluateLinks(
  links: readonly ReactionLink[],
  sources: SourceValues,
  dtRaw: number,
  state: EvalState,
  out: TargetValues,
  strength = 1,
): TargetValues {
  const dt = Number.isFinite(dtRaw) ? clamp(dtRaw, 0, 0.25) : 0;
  state.time += dt;
  for (const id of TARGET_IDS) out[id] = 0;
  for (const l of links) {
    let s = state.damped.get(l.id);
    if (!s) {
      if (!l.enabled) continue;
      s = { x: 0, v: 0 };
      state.damped.set(l.id, s);
    }
    out[l.target] += damp(s, contribution(l, sources[l.source]), l.smooth, dt);
  }
  if (state.damped.size > links.length) {
    const live = new Set(links.map((l) => l.id));
    for (const id of state.damped.keys()) if (!live.has(id)) state.damped.delete(id);
  }
  for (const id of TARGET_IDS) out[id] = clamp(out[id], TARGETS[id].min, TARGETS[id].max);

  // The impulse target: onset detection on the glitch input.
  const g = out.glitch;
  const avg = state.avg ?? g;
  out.trigger = 0;
  if (
    g >= GLITCH_MIN &&
    g > state.prev && // rising: a falling impulse never fires again
    g - avg >= GLITCH_ONSET &&
    state.time - state.lastTrigger >= GLITCH_REFRACTORY
  ) {
    out.trigger = clamp(g, 0.35, 1);
    state.lastTrigger = state.time;
    state.triggers++;
  }
  state.prev = g;
  state.avg = dt > 0 ? avg + (g - avg) * (1 - Math.exp(-dt / GLITCH_AVG_TAU)) : avg;
  const k = Number.isFinite(strength) ? clamp(strength, 0, 1) : 1;
  if (k < 1) {
    for (const id of TARGET_IDS) out[id] *= k;
    out.trigger *= k;
  }
  out.triggers = state.triggers;
  return out;
}

// ---- grid density --------------------------------------------------------------------------------

/** Density steps either side of the look's own (columns x `DENSITY_FACTOR` per step). */
export const DENSITY_STEPS = 2;
export const DENSITY_FACTOR = 1.25;

/**
 * The density step for the continuous value `v` (-1..1): changes only when `v` has moved clearly
 * past the boundary (`margin` of a step beyond the halfway point), so it does not flicker.
 */
export function densityStep(prev: number, v: number, margin = 0.2): number {
  const x = clamp(v, -1, 1) * DENSITY_STEPS;
  return Math.abs(x - prev) >= 0.5 + margin ? Math.round(x) : prev;
}

/** Columns for a step: the look's own times `DENSITY_FACTOR^step`, within `min..max`. */
export function densityCols(base: number, step: number, min: number, max: number): number {
  return Math.round(clamp(base * DENSITY_FACTOR ** step, min, max));
}
