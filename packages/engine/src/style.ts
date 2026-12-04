/**
 * Style parameters of the image -> glyph conversion: a plain, serialisable object with
 * pure helpers (clamping, palette lookup, tone curve). The GPU convert pass implements the
 * same maths in GLSL; `toneMap` and `samplePalette` are the reference the tests pin down.
 */
import { uniqueGlyphs } from './ramp';

export type RGB = readonly [number, number, number];

export interface PaletteStop {
  /** Position on the 0..1 luminance axis (after the black threshold is removed). */
  at: number;
  /** sRGB colour, 0..255 per channel. */
  color: RGB;
}

export type ColorMode =
  | {
      mode: 'palette';
      /** Ordered by `at`; at most MAX_PALETTE_STOPS. */
      stops: readonly PaletteStop[];
      /** 0 = hard steps between stops, 1 = linear blend. */
      blend: number;
    }
  | {
      mode: 'source';
      /** Floor for the brightest channel of the cell colour, so dark hues stay readable. */
      minLevel: number;
    };

export interface Style {
  /** Characters to build the ramp from. */
  charset: string;
  /** Exposure in stops (EV), applied in linear light. */
  exposure: number;
  /** Contrast around mid grey in encoded (sRGB) brightness; 1 = unchanged. */
  contrast: number;
  /** Gamma applied to encoded brightness; > 1 brightens mid tones. */
  gamma: number;
  /** Encoded brightness at or below which a cell is empty ("black is empty"). */
  blackThreshold: number;
  invert: boolean;
  color: ColorMode;
}

export const MAX_PALETTE_STOPS = 8;

/** Printable ASCII; the ramp order is computed from the font, not from this string. */
export const DEFAULT_CHARSET = Array.from({ length: 94 }, (_, i) =>
  String.fromCharCode(33 + i),
).join('');

export const STYLE_LIMITS = {
  exposure: [-4, 4],
  contrast: [0, 4],
  gamma: [0.2, 5],
  blackThreshold: [0, 0.95],
  blend: [0, 1],
  minLevel: [0, 1],
} as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Clamped finite number, or `fallback` for anything else (NaN, Infinity, non-numbers). */
function num(v: unknown, [lo, hi]: readonly [number, number], fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

export const WHITE_PALETTE: ColorMode = {
  mode: 'palette',
  stops: [{ at: 0, color: [255, 255, 255] }],
  blend: 1,
};

export const DEFAULT_STYLE: Style = {
  charset: DEFAULT_CHARSET,
  exposure: 0,
  contrast: 1,
  gamma: 1,
  blackThreshold: 0.1,
  invert: false,
  color: WHITE_PALETTE,
};

function normalizeColor(c: unknown, base: ColorMode): ColorMode {
  if (typeof c !== 'object' || c === null) return base;
  const mode = (c as { mode?: unknown }).mode;
  if (mode === 'source') {
    const fallback = base.mode === 'source' ? base.minLevel : 0.6;
    return {
      mode: 'source',
      minLevel: num((c as { minLevel?: unknown }).minLevel, STYLE_LIMITS.minLevel, fallback),
    };
  }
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

const WHITE_PALETTE_STOPS: readonly PaletteStop[] = [{ at: 0, color: [255, 255, 255] }];

/**
 * Applies `patch` on top of `base` and clamps every field to its legal range. Invalid
 * values (NaN, wrong type, empty charset) keep the base value. Pure; returns a new object.
 */
export function normalizeStyle(patch: Partial<Style>, base: Style = DEFAULT_STYLE): Style {
  const charset =
    typeof patch.charset === 'string' && uniqueGlyphs(patch.charset).length > 0
      ? patch.charset
      : base.charset;
  return {
    charset,
    exposure: num(patch.exposure, STYLE_LIMITS.exposure, base.exposure),
    contrast: num(patch.contrast, STYLE_LIMITS.contrast, base.contrast),
    gamma: num(patch.gamma, STYLE_LIMITS.gamma, base.gamma),
    blackThreshold: num(patch.blackThreshold, STYLE_LIMITS.blackThreshold, base.blackThreshold),
    invert: typeof patch.invert === 'boolean' ? patch.invert : base.invert,
    color: patch.color === undefined ? base.color : normalizeColor(patch.color, base.color),
  };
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
 * Tone curve from linear-light luminance to the brightness that drives the glyph LUT:
 * 0 means an empty cell, otherwise (0, 1] with the black threshold removed. Mirrors the
 * GLSL convert pass.
 */
export function toneMap(linearY: number, style: Style): number {
  let v = clamp(linearY * Math.pow(2, style.exposure), 0, 1);
  v = srgbEncode(v);
  v = clamp((v - 0.5) * style.contrast + 0.5, 0, 1);
  v = Math.pow(v, 1 / style.gamma);
  if (style.invert) v = 1 - v;
  if (v <= style.blackThreshold) return 0;
  return (v - style.blackThreshold) / (1 - style.blackThreshold);
}

export type PresetName = 'crimson' | 'mono' | 'amber' | 'source';

/** The four built-in looks. Treat as read-only; pass to `setStyle` or spread to customise. */
export const PRESETS: Readonly<Record<PresetName, Style>> = {
  // Ref 1: black / crimson / white. Shadows empty, mid tones crimson, highlights white.
  crimson: {
    ...DEFAULT_STYLE,
    contrast: 1.2,
    blackThreshold: 0.2,
    color: {
      mode: 'palette',
      stops: [
        { at: 0, color: [150, 12, 38] },
        { at: 0.4, color: [204, 22, 52] },
        { at: 0.8, color: [255, 255, 255] },
      ],
      blend: 0.3,
    },
  },
  mono: { ...DEFAULT_STYLE, contrast: 1.1, blackThreshold: 0.12, color: WHITE_PALETTE },
  // Ref 2: amber on black.
  amber: {
    ...DEFAULT_STYLE,
    contrast: 1.15,
    blackThreshold: 0.12,
    color: {
      mode: 'palette',
      stops: [
        { at: 0, color: [255, 150, 20] },
        { at: 1, color: [255, 200, 90] },
      ],
      blend: 1,
    },
  },
  source: {
    ...DEFAULT_STYLE,
    contrast: 1.1,
    blackThreshold: 0.12,
    color: { mode: 'source', minLevel: 0.6 },
  },
};
