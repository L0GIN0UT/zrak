import type { RGB } from '@asci/engine';

/**
 * A colour scheme: a recolouring of a finished frame. The themes are drawn in a crimson / white /
 * black family; the remap turns that family towards `main` and leaves black, greys and white alone.
 * Brightness (HSV value) is always the theme's own, so a tone only decides hue and saturation.
 */
export interface ColorScheme {
  readonly main: RGB;
  readonly shadows?: RGB;
  readonly highlights?: RGB;
  /** Colour behind the glyphs (engine `Style.background`); the remap itself never draws it. */
  readonly background?: RGB;
}

export type SchemePresetId = 'carmine' | 'amber' | 'ice' | 'acid' | 'mono' | 'ultra';

/** The crimson the themes are drawn in: a scheme with this `main` changes no cell. */
const CARMINE: RGB = [200, 30, 60];

export const SCHEME_PRESETS: Readonly<Record<SchemePresetId, ColorScheme>> = Object.freeze({
  carmine: { main: CARMINE },
  amber: { main: [240, 160, 32] },
  ice: { main: [62, 198, 224] },
  acid: { main: [155, 227, 28] },
  mono: { main: [200, 200, 200] },
  ultra: { main: [154, 92, 240] },
});

const BLACK: RGB = [0, 0, 0];

/** Derived shadows: share of `main`'s value kept, and the saturation boost (a grey stays grey). */
const SHADOW_VALUE = 0.45;
const SHADOW_SATURATION = 1.2;
/** Derived highlights: how far `main` is lifted towards white. */
const HIGHLIGHT_LIFT = 0.5;

/** Hue in degrees (0..360) of a colour whose largest channel is `max` and whose chroma is `c` > 0. */
function hueOf(r: number, g: number, b: number, max: number, c: number): number {
  if (max === r) return (60 * (g - b)) / c + (g < b ? 360 : 0);
  if (max === g) return (60 * (b - r)) / c + 120;
  return (60 * (r - g)) / c + 240;
}

/** One channel of the colour with hue `h` (degrees, 0..360), value `v` and chroma `c`. */
function channel(n: number, h: number, v: number, c: number): number {
  const k = (n + h / 60) % 6;
  const t = k < 4 - k ? k : 4 - k;
  return (v - c * (t <= 0 ? 0 : t >= 1 ? 1 : t) + 0.5) | 0;
}

function hueSaturation([r, g, b]: RGB): { readonly h: number; readonly s: number } {
  const max = Math.max(r, g, b);
  const c = max - Math.min(r, g, b);
  return c > 0 ? { h: hueOf(r, g, b, max, c), s: c / max } : { h: 0, s: 0 };
}

/** The full scheme of one colour: darker and richer shadows, pale highlights, a black background. */
export function deriveScheme(main: RGB): Required<ColorScheme> {
  const { h, s } = hueSaturation(main);
  const v = Math.max(...main) * SHADOW_VALUE;
  const c = v * Math.min(1, s * SHADOW_SATURATION);
  const lift = (x: number): number => Math.round(x + (255 - x) * HIGHLIGHT_LIFT);
  return {
    main,
    shadows: [channel(5, h, v, c), channel(3, h, v, c), channel(1, h, v, c)],
    highlights: [lift(main[0]), lift(main[1]), lift(main[2])],
    background: BLACK,
  };
}

function toRgb(value: unknown): RGB | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  if (!value.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  const [r, g, b] = (value as number[]).map((x) => Math.round(Math.min(255, Math.max(0, x))));
  return [r as number, g as number, b as number];
}

/** A scheme from untrusted JSON: channels are clamped to 0..255; anything malformed is `null`. */
export function normalizeScheme(value: unknown): ColorScheme | null {
  if (typeof value !== 'object' || value === null) return null;
  const source = value as Record<string, unknown>;
  const main = toRgb(source.main);
  if (!main) return null;
  const scheme: { -readonly [K in keyof ColorScheme]: ColorScheme[K] } = { main };
  for (const key of ['shadows', 'highlights', 'background'] as const) {
    if (source[key] === undefined) continue;
    const colour = toRgb(source[key]);
    if (!colour) return null;
    scheme[key] = colour;
  }
  return scheme;
}

// --- the remap ----------------------------------------------------------------------------------
/** A source hue may stray this far (degrees) from the reference crimson and keep its offset. */
const MAX_HUE_OFFSET = 40;
/**
 * Cell values (0..255) of the tones: shadows up to the first, `main` alone over the middle span,
 * highlights from the last; in between, neighbours blend. The themes' tinted cells lie mostly
 * between 100 and 235.
 */
const SHADOW_UPTO = 70;
const MAIN_FROM = 130;
const MAIN_TO = 200;
const HIGHLIGHT_FROM = 235;

const REFERENCE = deriveScheme(CARMINE);
const REFERENCE_HUE = hueSaturation(CARMINE).h;
const TONES = ['shadows', 'main', 'highlights'] as const;

/** A tone as a chroma vector relative to the same tone of the reference: rotation and saturation. */
function toneVector(tone: RGB, reference: RGB): readonly [number, number] {
  const { h, s } = hueSaturation(tone);
  const base = hueSaturation(reference);
  const turn = ((h - base.h) * Math.PI) / 180;
  const ratio = s / base.s;
  return [ratio * Math.cos(turn), ratio * Math.sin(turn)];
}

export interface SchemeRemap {
  /** What the host passes to `Style.background`; `null` keeps the theme's own background. */
  readonly background: RGB | null;
  /** Recolours RGB triples in place. */
  apply(colors: Uint8Array): void;
}

function remapCell(colors: Uint8Array, o: number, hues: Float32Array, ratios: Float32Array): void {
  const r = colors[o] as number;
  const g = colors[o + 1] as number;
  const b = colors[o + 2] as number;
  const v = r > g ? (r > b ? r : b) : g > b ? g : b;
  const chroma = v - (r < g ? (r < b ? r : b) : g < b ? g : b);
  if (chroma === 0) return;
  let offset = hueOf(r, g, b, v, chroma) - REFERENCE_HUE;
  if (offset > 180) offset -= 360;
  else if (offset < -180) offset += 360;
  if (offset > MAX_HUE_OFFSET) offset = MAX_HUE_OFFSET;
  else if (offset < -MAX_HUE_OFFSET) offset = -MAX_HUE_OFFSET;
  const h = ((hues[v] as number) + offset + 360) % 360;
  const scaled = chroma * (ratios[v] as number);
  const c = scaled < v ? scaled : v;
  colors[o] = channel(5, h, v, c);
  colors[o + 1] = channel(3, h, v, c);
  colors[o + 2] = channel(1, h, v, c);
}

/** Builds the per-value tables once; `apply` allocates nothing. */
export function createSchemeRemap(scheme: ColorScheme): SchemeRemap {
  const derived = deriveScheme(scheme.main);
  const vectors = TONES.map((tone) => toneVector(scheme[tone] ?? derived[tone], REFERENCE[tone]));
  const neutral = vectors.every(([x, y]) => x === 1 && y === 0);
  const hues = new Float32Array(256);
  const ratios = new Float32Array(256);
  const [low, mid, high] = vectors as [
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
  ];
  for (let v = 0; v < 256; v++) {
    const upper = v > MAIN_TO;
    const from = upper ? mid : low;
    const to = upper ? high : mid;
    const start = upper ? MAIN_TO : SHADOW_UPTO;
    const end = upper ? HIGHLIGHT_FROM : MAIN_FROM;
    const t = Math.min(1, Math.max(0, (v - start) / (end - start)));
    const x = from[0] + (to[0] - from[0]) * t;
    const y = from[1] + (to[1] - from[1]) * t;
    hues[v] = REFERENCE_HUE + (Math.atan2(y, x) * 180) / Math.PI;
    ratios[v] = Math.hypot(x, y);
  }
  return {
    background: scheme.background ?? (neutral ? null : derived.background),
    apply(colors) {
      if (neutral) return;
      for (let o = 0; o + 2 < colors.length; o += 3) remapCell(colors, o, hues, ratios);
    },
  };
}
