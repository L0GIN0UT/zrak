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
      /**
       * What drives the palette coordinate, 0..1 (default 0). 0 = luminance only. Above 0 the
       * coordinate becomes `q * (1 - colorBy * saturation)` (see `paletteCoord`): saturated
       * source areas move toward the low end of the palette, desaturated bright areas keep
       * the high end. Glyph density is always luminance only. On input the strings 'luma'
       * (0) and 'saturation' (1) are accepted too (JSON friendly); the stored value is a number.
       */
      readonly colorBy?: number;
    }
  | {
      /** Cell colour from the source, normalised so its brightest channel is 1 (hue kept). */
      readonly mode: 'source';
      /** Hue rotation in degrees, -180..180 (default 0 = as in the source). See `shiftColor`. */
      readonly hue?: number;
      /** Saturation multiplier, 0..2 (default 1 = as in the source; 0 = white cells). */
      readonly saturation?: number;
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
  /**
   * 0..1: rolls off the top of the tone curve (see `applyShoulder`) so bright flat areas sit
   * in the upper-middle of the ramp and the densest glyph is left for specular highlights.
   */
  readonly shoulder: number;
  /**
   * 0..1: static ordered dither (Bayer 4x4 by cell coordinates, see `ditherBrightness`), up to
   * +-0.5 ramp step times this value. 0 = off. Identical every frame.
   */
  readonly dither: number;
  readonly invert: boolean;
  readonly color: ColorMode;
  /**
   * sRGB 0..255 colour of every pixel not covered by glyph ink: empty cells, gaps inside cells
   * and the letterbox around the grid. Glyph ink is blended over it by coverage. Default black;
   * not part of the presets. Does not affect the cell grid.
   */
  readonly background: RGB;
}

/** A look: everything except the charset, which is chosen independently. */
export type PresetStyle = Omit<Style, 'charset' | 'background'>;

export const MAX_PALETTE_STOPS = 8;

/** Detail pass weights; the GLSL convert pass is generated from these same constants. */
export const DETAIL_THIN = 0.5;
export const DETAIL_LOCAL = 1;
/** The coarse luma tap is read this many mip levels above the cell-footprint level. */
export const DETAIL_COARSE_LOD = 3;

/** Rec. 709 luma weights (linear light). */
export const LUMA_WEIGHTS: RGB = [0.2126, 0.7152, 0.0722];

/** sRGB OETF constants. */
export const SRGB = {
  linearSlope: 12.92,
  scale: 1.055,
  offset: 0.055,
  gamma: 2.4,
  /** Linear value at which the OETF switches from the linear segment to the power segment. */
  cutoff: 0.0031308,
} as const;

/** Degrees of one of the six HSV hue sectors. */
export const HUE_SECTOR_DEGREES = 60;

/** Palette positions of the dark, mid and light colours of `customPalette`. */
const CUSTOM_PALETTE_AT = [0.1, 0.5, 0.85] as const;

/** Epsilons guarding the palette divisions; shared with the GLSL palette(). */
export const PALETTE_EPS_AT = 1e-5;
export const PALETTE_EPS_BLEND = 1e-4;
/** Guards the hue normalisation and the saturation division. */
export const COLOR_EPS = 1e-4;

/**
 * Shoulder: `f(v) = v - s * SHOULDER_GAIN * v^SHOULDER_POWER * (1 - v)`. The correction term
 * vanishes at 0 and 1 (endpoints fixed) and its steepest slope is below 1 for
 * SHOULDER_GAIN < 5.37, so f is monotonic for every s in 0..1. The POWER = 6 form leaves the
 * lower half almost untouched and pulls v = 0.9 down to about 0.63 at s = 1.
 */
export const SHOULDER_GAIN = 5;
export const SHOULDER_POWER = 6;

/**
 * Bayer 4x4 ranks, row-major (rank 0..15). The dither offset of a cell is
 * `((rank + 0.5) / 16 - 0.5) * dither` ramp steps: in [-0.47, +0.47] and zero-mean over a block.
 */
export const BAYER_4X4: readonly number[] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * Named charsets. Order inside a string is irrelevant (the ramp is sorted by measured ink
 * coverage); the leading space documents that slot 0 of every ramp is the empty cell.
 * There is deliberately no `blocks` set: the bundled JetBrains Mono subsets contain no
 * U+2580..U+259F glyphs (checked against the font cmap), so it would render fallback boxes.
 */
export const CHARSETS = Object.freeze({
  /** Short, tonal ramp: reads as texture rather than letters. */
  symbols: ' .:-=+*#%@',
  /**
   * `symbols` plus ` , ; $ &`: finer steps on smooth gradients. The ramp order comes from
   * measured ink, not from the position in this string.
   */
  extended: ' .:-=+*#%@,;$&',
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
  shoulder: [0, 1],
  dither: [0, 1],
  blend: [0, 1],
  colorBy: [0, 1],
  hue: [-180, 180],
  saturation: [0, 2],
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
  colorBy: 0,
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
  shoulder: 0,
  dither: 0,
  invert: false,
  color: WHITE_PALETTE,
  background: [0, 0, 0],
});

/** 'luma' | 'saturation' | number -> number in 0..1, or `fallback` for anything else. */
function colorBy(v: unknown, fallback: number): number {
  if (v === 'luma') return 0;
  if (v === 'saturation') return 1;
  return num(v, STYLE_LIMITS.colorBy, fallback);
}

function normalizeRgb(v: unknown, base: RGB): RGB {
  if (!Array.isArray(v) || v.length < 3) return base;
  return [0, 1, 2].map((k) => Math.round(num(v[k], [0, 255], base[k] ?? 0))) as unknown as RGB;
}

function normalizeColor(c: unknown, base: ColorMode): ColorMode {
  if (typeof c !== 'object' || c === null) return base;
  const mode = (c as { mode?: unknown }).mode;
  if (mode === 'source') {
    const s = c as { hue?: unknown; saturation?: unknown };
    const hue = num(s.hue, STYLE_LIMITS.hue, 0);
    const saturation = num(s.saturation, STYLE_LIMITS.saturation, 1);
    return hue === 0 && saturation === 1 ? SOURCE_COLOR : { mode, hue, saturation };
  }
  if (mode === 'palette') {
    const p = c as { stops?: unknown; blend?: unknown; colorBy?: unknown };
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
      colorBy: colorBy(p.colorBy, base.mode === 'palette' ? (base.colorBy ?? 0) : 0),
    };
  }
  return base;
}

/**
 * A three-colour palette from dark to light, driven by luminance only. Spread it over a preset:
 * `{ ...PRESETS.mono, color: customPalette(dark, mid, light) }`. Channels are rounded and clamped
 * to 0..255; a colour or channel that is not a number becomes white.
 */
export function customPalette(dark: RGB, mid: RGB, light: RGB): ColorMode {
  const white: RGB = [255, 255, 255];
  return deepFreeze<ColorMode>({
    mode: 'palette',
    stops: [dark, mid, light].map((color, i) => ({
      at: CUSTOM_PALETTE_AT[i] as number,
      color: normalizeRgb(color, [...white]),
    })),
    blend: 1,
    colorBy: 0,
  });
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
    shoulder: num(patch.shoulder, STYLE_LIMITS.shoulder, base.shoulder),
    dither: num(patch.dither, STYLE_LIMITS.dither, base.dither),
    invert: typeof patch.invert === 'boolean' ? patch.invert : base.invert,
    color: patch.color === undefined ? base.color : normalizeColor(patch.color, base.color),
    background: normalizeRgb(patch.background, base.background),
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
    const s = (t - a.at) / Math.max(b.at - a.at, PALETTE_EPS_AT);
    const u = clamp((s - 0.5) / Math.max(blend, PALETTE_EPS_BLEND) + 0.5, 0, 1);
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
  return x <= SRGB.cutoff
    ? SRGB.linearSlope * x
    : SRGB.scale * Math.pow(x, 1 / SRGB.gamma) - SRGB.offset;
}

/** Rec. 709 luminance of linear RGB. */
export function linearLuminance(r: number, g: number, b: number): number {
  return LUMA_WEIGHTS[0] * r + LUMA_WEIGHTS[1] * g + LUMA_WEIGHTS[2] * b;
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
 * Highlight shoulder on encoded brightness 0..1 (after invert, before the black threshold):
 * identity at s = 0, f(0) = 0, f(1) = 1, smooth and monotonic. Mirrors the GLSL convert pass.
 */
export function applyShoulder(v: number, shoulder: number): number {
  const v2 = v * v;
  const v6 = v2 * v2 * v2; // SHOULDER_POWER = 6
  return v - shoulder * SHOULDER_GAIN * v6 * (1 - v);
}

/** Bayer 4x4 dither offset of cell (x, y) in ramp steps, in (-0.5, 0.5); zero-mean per 4x4 block. */
export function bayerOffset(x: number, y: number): number {
  const rank = BAYER_4X4[((y & 3) << 2) | (x & 3)] ?? 0;
  return (rank + 0.5) / 16 - 0.5;
}

/**
 * Dithers a post-threshold brightness `q` (0 = empty cell, otherwise (0, 1]) for cell (x, y).
 * `rampStep` is the brightness width of one ramp step. An empty cell stays empty. Static: no
 * time term. Mirrors the GLSL convert pass.
 */
export function ditherBrightness(
  q: number,
  x: number,
  y: number,
  dither: number,
  rampStep: number,
): number {
  if (!(q > 0)) return 0;
  return clamp(q + dither * bayerOffset(x, y) * rampStep, 0, 1);
}

/** HSV-style saturation (max - min) / max of an encoded colour; 0 for black. */
export function saturationOf(r: number, g: number, b: number): number {
  const mx = Math.max(r, g, b);
  return (mx - Math.min(r, g, b)) / Math.max(mx, COLOR_EPS);
}

/**
 * Rotates the hue of an encoded colour (channels 0..1) by `hue` degrees and multiplies its HSV
 * saturation by `saturation` (capped at full). The brightest channel is unchanged, so a source
 * cell stays normalised to 1. Mirrors the GLSL `shiftColor()`.
 */
export function shiftColor(
  r: number,
  g: number,
  b: number,
  hue: number,
  saturation: number,
): [number, number, number] {
  const mx = Math.max(r, g, b);
  const chroma = mx - Math.min(r, g, b);
  let sector = 0; // grey: no hue
  if (chroma > 0) {
    if (mx === r) sector = (g - b) / chroma;
    else if (mx === g) sector = (b - r) / chroma + 2;
    else sector = (r - g) / chroma + 4;
  }
  sector += hue / HUE_SECTOR_DEGREES;
  const amount = mx * Math.min((chroma / Math.max(mx, COLOR_EPS)) * saturation, 1);
  const channel = (n: number): number => {
    const k = (((n + sector) % 6) + 6) % 6;
    return mx - amount * clamp(Math.min(k, 4 - k), 0, 1);
  };
  return [channel(5), channel(3), channel(1)];
}

/**
 * Palette coordinate from the post-threshold luminance `q` and the source `saturation` (both
 * 0..1): `q * (1 - colorBy * saturation)`. colorBy 0 = luminance only.
 */
export function paletteCoord(q: number, saturation: number, colorBy: number): number {
  return q * (1 - colorBy * saturation);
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
  v = applyShoulder(v, style.shoulder);
  if (v <= style.blackThreshold) return 0;
  return (v - style.blackThreshold) / (1 - style.blackThreshold);
}

export type PresetName = 'crimson' | 'mono' | 'amber' | 'source';

/**
 * The four built-in looks, deeply frozen. They carry no charset, so `setStyle(PRESETS.x)`
 * never resets a custom one. Spread to customise: `{ ...PRESETS.crimson, detail: 0.3 }`.
 *
 * Gamma values are >= 1 on purpose: mid tones (an iris at ~0.45 luma) must land on mid-density
 * glyphs instead of sparse punctuation. The shoulder then keeps flat highlights (a sclera at
 * ~0.9 encoded) around 0.65 of the ramp so the densest glyph is left for real highlights, and
 * the dither smooths the ~9 visible steps of the 10-glyph ramp.
 */
export const PRESETS: Readonly<Record<PresetName, PresetStyle>> = deepFreeze({
  // Ref 1: black / crimson / white. Shadows empty, saturated or dark areas crimson, bright
  // desaturated areas white. colorBy 0.65 makes the palette coordinate q * (1 - 0.65 * saturation):
  // dark iris fibres (saturation ~0.7, q ~0.25) land at ~0.14 = crimson, bright fibres at ~0.36 =
  // pink-white, and a sclera (saturation ~0.07, q ~0.65) at ~0.6, well above the white stop so a
  // small change in luminance cannot flip a flat highlight between white and crimson.
  crimson: {
    exposure: 0,
    contrast: 1.05,
    gamma: 1.1,
    blackThreshold: 0.1,
    detail: DEFAULT_DETAIL,
    shoulder: 0.85,
    dither: 0.35,
    invert: false,
    color: {
      mode: 'palette',
      stops: [
        { at: 0, color: [58, 6, 16] }, // shadow #3A0610
        { at: 0.12, color: [179, 18, 45] }, // mid #B3122D
        { at: 0.28, color: [179, 18, 45] },
        { at: 0.42, color: [244, 238, 238] }, // highlight #F4EEEE
      ],
      blend: 0.8,
      colorBy: 0.65,
    },
  },
  // Gradient test: full dither so the ramp reads as a continuous tone.
  mono: {
    exposure: 0,
    contrast: 1.05,
    gamma: 1.1,
    blackThreshold: 0.08,
    detail: DEFAULT_DETAIL,
    shoulder: 0.5,
    dither: 1,
    invert: false,
    color: WHITE_PALETTE,
  },
  // Ref 2: amber on black, with a cream tone on the top ~15 % so highlights do not go flat orange.
  amber: {
    exposure: 0,
    contrast: 1.1,
    gamma: 1.1,
    blackThreshold: 0.1,
    detail: DEFAULT_DETAIL,
    shoulder: 0.6,
    dither: 0.7,
    invert: false,
    color: {
      mode: 'palette',
      stops: [
        { at: 0, color: [200, 120, 42] }, // mid #C8782A
        { at: 0.55, color: [255, 179, 71] }, // peak #FFB347
        { at: 0.85, color: [255, 226, 176] }, // cream #FFE2B0
      ],
      blend: 1,
      colorBy: 0,
    },
  },
  source: {
    exposure: 0,
    contrast: 1.05,
    gamma: 1.15,
    blackThreshold: 0.1,
    detail: DEFAULT_DETAIL,
    shoulder: 0.5,
    dither: 0.5,
    invert: false,
    color: SOURCE_COLOR,
  },
});
