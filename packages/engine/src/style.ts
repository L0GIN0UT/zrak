/**
 * Style parameters of the image -> glyph conversion: a plain, serialisable, immutable object
 * with pure helpers (clamping, palette lookup, tone curve). The GPU convert pass implements
 * the same maths in GLSL; `toneMap`, `applyDetail` and `samplePalette` are the reference the
 * tests pin down.
 */
import { uniqueGlyphs } from './ramp';

export type RGB = readonly [number, number, number];

export interface PaletteStop {
  /** Position on the 0..1 luminance axis (after the black threshold is removed). */
  readonly at: number;
  /** sRGB colour, 0..255 per channel. */
  readonly color: RGB;
}

export type ColorMode =
  | {
      readonly mode: 'palette';
      /** Ordered by `at`; at most MAX_PALETTE_STOPS. */
      readonly stops: readonly PaletteStop[];
      /** 0 = hard steps between stops, 1 = linear blend. */
      readonly blend: number;
    }
  | {
      /** Cell colour from the source, normalised so its brightest channel is 1 (hue kept). */
      readonly mode: 'source';
    };

export interface Style {
  /** Characters to build the ramp from (see CHARSETS). */
  readonly charset: string;
  /** Exposure in stops (EV), applied in linear light. */
  readonly exposure: number;
  /** Contrast around mid grey in encoded (sRGB) brightness; 1 = unchanged. */
  readonly contrast: number;
  /** Gamma applied to encoded brightness; > 1 brightens mid tones. */
  readonly gamma: number;
  /** Encoded brightness at or below which a cell is empty ("black is empty"). */
  readonly blackThreshold: number;
  /** 0..1: local contrast and thin-line preservation (see `applyDetail`). */
  readonly detail: number;
  readonly invert: boolean;
  readonly color: ColorMode;
}

/** A look: everything except the charset, which is chosen independently. */
export type PresetStyle = Omit<Style, 'charset'>;

export const MAX_PALETTE_STOPS = 8;

/** Detail pass weights; the GLSL convert pass is generated from these same constants. */
export const DETAIL_THIN = 0.5;
export const DETAIL_LOCAL = 1;
/** The coarse luma tap is read this many mip levels above the cell-footprint level. */
export const DETAIL_COARSE_LOD = 3;

/**
 * Named charsets. Order inside a string is irrelevant (the ramp is sorted by measured ink
 * coverage); the leading space documents that slot 0 of every ramp is the empty cell.
 * There is deliberately no `blocks` set: the bundled JetBrains Mono subsets contain no
 * U+2580..U+259F glyphs (checked against the font cmap), so it would render fallback boxes.
 */
export const CHARSETS = Object.freeze({
  /** Short, tonal ramp: reads as texture rather than letters. */
  symbols: ' .:-=+*#%@',
  /** Full printable ASCII. */
  ascii: ` ${Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('')}`,
} as const);

export type CharsetName = keyof typeof CHARSETS;

export const DEFAULT_CHARSET: string = CHARSETS.symbols;

export const STYLE_LIMITS = {
  exposure: [-4, 4],
  contrast: [0, 4],
  gamma: [0.2, 5],
  blackThreshold: [0, 0.95],
  detail: [0, 1],
  blend: [0, 1],
} as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Clamped finite number, or `fallback` for anything else (NaN, Infinity, non-numbers). */
function num(v: unknown, [lo, hi]: readonly [number, number], fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

function deepFreeze<T>(o: T): T {
  if (typeof o === 'object' && o !== null && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

const WHITE_PALETTE_STOPS: readonly PaletteStop[] = [{ at: 0, color: [255, 255, 255] }];

export const WHITE_PALETTE: ColorMode = deepFreeze<ColorMode>({
  mode: 'palette',
  stops: WHITE_PALETTE_STOPS,
  blend: 1,
});

const SOURCE_COLOR: ColorMode = deepFreeze<ColorMode>({ mode: 'source' });

/** Tuned against the reference frames; see the preset notes below. */
export const DEFAULT_DETAIL = 0.6;

export const DEFAULT_STYLE: Style = deepFreeze<Style>({
  charset: DEFAULT_CHARSET,
  exposure: 0,
  contrast: 1,
  gamma: 1,
  blackThreshold: 0.1,
  detail: DEFAULT_DETAIL,
  invert: false,
  color: WHITE_PALETTE,
});

function normalizeColor(c: unknown, base: ColorMode): ColorMode {
  if (typeof c !== 'object' || c === null) return base;
  const mode = (c as { mode?: unknown }).mode;
  if (mode === 'source') return SOURCE_COLOR;
  if (mode === 'palette') {
    const p = c as { stops?: unknown; blend?: unknown };
    const baseStops = base.mode === 'palette' ? base.stops : WHITE_PALETTE_STOPS;
    const stops: PaletteStop[] = [];
    if (Array.isArray(p.stops)) {
      for (const raw of p.stops as unknown[]) {
        const s = raw as { at?: unknown; color?: unknown };
        const col = s.color;
        if (!Array.isArray(col) || col.length < 3) continue;
        const at = num(s.at, [0, 1], Number.NaN);
        if (Number.isNaN(at)) continue;
        stops.push({
          at,
          color: [0, 1, 2].map((k) => Math.round(num(col[k], [0, 255], 0))) as unknown as RGB,
        });
      }
    }
    stops.sort((a, b) => a.at - b.at);
    return {
      mode: 'palette',
      stops: (stops.length > 0 ? stops : baseStops).slice(0, MAX_PALETTE_STOPS),
      blend: num(p.blend, STYLE_LIMITS.blend, base.mode === 'palette' ? base.blend : 1),
    };
  }
  return base;
}

/**
 * Applies `patch` on top of `base` and clamps every field to its legal range. Invalid
 * values (NaN, wrong type, empty charset) keep the base value. Pure; returns a new, deeply
 * frozen object.
 */
export function normalizeStyle(patch: Partial<Style>, base: Style = DEFAULT_STYLE): Style {
  const charset =
    typeof patch.charset === 'string' && uniqueGlyphs(patch.charset).length > 0
      ? patch.charset
      : base.charset;
  return deepFreeze<Style>({
    charset,
    exposure: num(patch.exposure, STYLE_LIMITS.exposure, base.exposure),
    contrast: num(patch.contrast, STYLE_LIMITS.contrast, base.contrast),
    gamma: num(patch.gamma, STYLE_LIMITS.gamma, base.gamma),
    blackThreshold: num(patch.blackThreshold, STYLE_LIMITS.blackThreshold, base.blackThreshold),
    detail: num(patch.detail, STYLE_LIMITS.detail, base.detail),
    invert: typeof patch.invert === 'boolean' ? patch.invert : base.invert,
    color: patch.color === undefined ? base.color : normalizeColor(patch.color, base.color),
  });
}

/** Palette colour (0..255 floats) at luminance `t`. Mirrors the GLSL `palette()`. */
export function samplePalette(
  stops: readonly PaletteStop[],
  t: number,
  blend: number,
): [number, number, number] {
  const first = stops[0];
  if (!first) return [255, 255, 255];
  if (!(t > first.at)) return [...first.color];
  for (let i = 1; i < stops.length; i++) {
    const b = stops[i];
    const a = stops[i - 1];
    if (!a || !b || t > b.at) continue;
    const s = (t - a.at) / Math.max(b.at - a.at, 1e-5);
    const u = clamp((s - 0.5) / Math.max(blend, 1e-4) + 0.5, 0, 1);
    return [
      a.color[0] + (b.color[0] - a.color[0]) * u,
      a.color[1] + (b.color[1] - a.color[1]) * u,
      a.color[2] + (b.color[2] - a.color[2]) * u,
    ];
  }
  return [...(stops[stops.length - 1]?.color ?? first.color)];
}

/** sRGB OETF: linear 0..1 -> encoded 0..1. */
export function srgbEncode(x: number): number {
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

/** Rec. 709 luminance of linear RGB. */
export function linearLuminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Detail enhancement on encoded luma (0..1), before contrast and gamma. `mean` is the cell's
 * area average, `max` the brightest of its taps, `coarse` the luma of a much larger
 * neighbourhood. Thin-line preservation pulls the mean toward the max (a one-cell ring on a
 * dark ground keeps its brightness); local contrast adds the difference to the neighbourhood.
 * Flat areas (max = mean = coarse) are unchanged. Mirrors the GLSL convert pass.
 */
export function applyDetail(mean: number, max: number, coarse: number, detail: number): number {
  return clamp(
    mean + DETAIL_THIN * detail * (max - mean) + DETAIL_LOCAL * detail * (mean - coarse),
    0,
    1,
  );
}

/**
 * Tone curve from linear-light luminance to the brightness that drives the glyph LUT:
 * 0 means an empty cell, otherwise (0, 1] with the black threshold removed. `maxY` and
 * `coarseY` (linear luminance of the brightest tap / of the coarse neighbourhood) feed the
 * detail pass and default to the mean, which makes it a no-op. Mirrors the GLSL convert pass.
 */
export function toneMap(
  linearY: number,
  style: Style,
  maxY: number = linearY,
  coarseY: number = linearY,
): number {
  const gain = Math.pow(2, style.exposure);
  const enc = (y: number): number => srgbEncode(clamp(y * gain, 0, 1));
  let v = applyDetail(enc(linearY), enc(maxY), enc(coarseY), style.detail);
  v = clamp((v - 0.5) * style.contrast + 0.5, 0, 1);
  v = Math.pow(v, 1 / style.gamma);
  if (style.invert) v = 1 - v;
  if (v <= style.blackThreshold) return 0;
  return (v - style.blackThreshold) / (1 - style.blackThreshold);
}

export type PresetName = 'crimson' | 'mono' | 'amber' | 'source';

/**
 * The four built-in looks, deeply frozen. They carry no charset, so `setStyle(PRESETS.x)`
 * never resets a custom one. Spread to customise: `{ ...PRESETS.crimson, detail: 0.3 }`.
 *
 * Gamma values are > 1 on purpose: mid tones (an iris at ~0.45 luma) must land on mid-density
 * glyphs instead of sparse punctuation.
 */
export const PRESETS: Readonly<Record<PresetName, PresetStyle>> = deepFreeze({
  // Ref 1: black / crimson / white. Shadows empty, mid tones crimson, highlights white; the
  // crimson -> white switch sits at 0.60 of the post-threshold axis.
  crimson: {
    exposure: 0,
    contrast: 1.1,
    gamma: 1.25,
    blackThreshold: 0.1,
    detail: DEFAULT_DETAIL,
    invert: false,
    color: {
      mode: 'palette',
      stops: [
        { at: 0, color: [58, 6, 16] }, // shadow #3A0610
        { at: 0.22, color: [179, 18, 45] }, // mid #B3122D
        { at: 0.5, color: [179, 18, 45] },
        { at: 0.7, color: [244, 238, 238] }, // highlight #F4EEEE
      ],
      blend: 0.8,
    },
  },
  mono: {
    exposure: 0,
    contrast: 1.05,
    gamma: 1.1,
    blackThreshold: 0.08,
    detail: DEFAULT_DETAIL,
    invert: false,
    color: WHITE_PALETTE,
  },
  // Ref 2: amber on black.
  amber: {
    exposure: 0,
    contrast: 1.1,
    gamma: 1.2,
    blackThreshold: 0.1,
    detail: DEFAULT_DETAIL,
    invert: false,
    color: {
      mode: 'palette',
      stops: [
        { at: 0, color: [200, 120, 42] }, // mid #C8782A
        { at: 1, color: [255, 179, 71] }, // peak #FFB347
      ],
      blend: 1,
    },
  },
  source: {
    exposure: 0,
    contrast: 1.05,
    gamma: 1.15,
    blackThreshold: 0.1,
    detail: DEFAULT_DETAIL,
    invert: false,
    color: SOURCE_COLOR,
  },
});
