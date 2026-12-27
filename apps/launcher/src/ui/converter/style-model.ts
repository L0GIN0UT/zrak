/**
 * The style panel as data: what the user set, and the pure functions that turn it into the engine's
 * `Style`, `Effects`, grid and font. The preview and the export renderer both call `renderConfig`,
 * so what is on screen is what is exported.
 */
import {
  CHARSETS,
  DEFAULT_EFFECTS,
  PRESETS,
  customPalette,
  samplePalette,
  type CharsetName,
  type Effects,
  type PresetName,
  type RGB,
  type Style,
} from '@asci/engine';
import type { Dims, Fit } from './targets';

export type PaletteId = PresetName;
/** A palette of the chooser: an engine preset, or three colours of the user's own. */
export type PaletteChoice = PaletteId | 'custom';
/** The order of the palette swatches, the same in every panel: the file's own colours first. */
export const PALETTE_CHOICES: readonly PaletteChoice[] = [
  'source',
  'crimson',
  'mono',
  'amber',
  'custom',
];

export const CUSTOM_TONES = ['dark', 'mid', 'light', 'background'] as const;
export type CustomTone = (typeof CUSTOM_TONES)[number];
/** `#rrggbb` colours of the `custom` palette. */
export type CustomColors = Record<CustomTone, string>;

export const DEFAULT_CUSTOM_COLORS: CustomColors = Object.freeze({
  dark: '#1d4a63',
  mid: '#3ec6e0',
  light: '#eefbff',
  background: '#000000',
});

export const HUE_RANGE = { min: -180, max: 180 } as const;
/** Percent; 100 = as in the file. */
export const SATURATION_RANGE = { min: 0, max: 200 } as const;

/** What the colour controls edit. */
export interface ColourSettings {
  palette: PaletteChoice;
  /** The colours of the `custom` palette. */
  custom: CustomColors;
  /** Hue rotation of the source's own colours in degrees. */
  hue: number;
  /** Saturation of the source's own colours in percent. */
  saturation: number;
}

export type Density = 'low' | 'medium' | 'high';
export const DENSITIES: readonly Density[] = ['low', 'medium', 'high'];
/** Columns of each density for a 16:9-or-wider frame (the number the spec names). */
const DENSITY_COLS: Readonly<Record<Density, number>> = { low: 112, medium: 168, high: 224 };

export const COLS_MIN = 40;
export const COLS_MAX = 240;
export const CELL_ASPECT = 2 / 3;
export const CHARSET_IDS: readonly CharsetName[] = ['symbols', 'extended', 'ascii'];
export const WEIGHTS = [400, 500, 600, 700] as const;
export type Weight = (typeof WEIGHTS)[number];
export const FONT_FAMILY = '"JetBrains Mono"';

/** Everything the style panel controls. Numbers are percent (0..100) unless noted. */
export interface StyleSettings extends ColourSettings {
  /** A density preset follows the frame shape; a number is the user's own column count. */
  density: Density | number;
  charset: CharsetName;
  weight: Weight;
  /** Master strength of the glitch effects, 0 = clean. */
  fx: number;
  /** Share of the master strength each effect gets. */
  tear: number;
  split: number;
  scan: number;
  /** null = the palette's own value. */
  detail: number | null;
  shoulder: number | null;
  dither: number | null;
  /** Gamma x100 (20..500). */
  gamma: number | null;
  /** Colour of everything without ink, `#rrggbb`. */
  background: string;
}

export const DEFAULT_STYLE_SETTINGS: StyleSettings = Object.freeze({
  palette: 'crimson',
  custom: DEFAULT_CUSTOM_COLORS,
  hue: 0,
  saturation: 100,
  density: 'medium',
  charset: 'symbols',
  weight: 500,
  fx: 0,
  tear: 100,
  split: 100,
  scan: 60,
  detail: null,
  shoulder: null,
  dither: null,
  gamma: null,
  background: '#000000',
});

export type ResetGroup = 'look' | 'fx' | 'fine';

const GROUP_FIELDS: Readonly<Record<ResetGroup, readonly (keyof StyleSettings)[]>> = {
  look: ['palette', 'custom', 'hue', 'saturation', 'density', 'charset', 'weight'],
  fx: ['fx', 'tear', 'split', 'scan'],
  fine: ['detail', 'shoulder', 'dither', 'gamma', 'background'],
};

export function resetGroup(s: StyleSettings, group: ResetGroup): StyleSettings {
  const next: Record<string, unknown> = { ...s };
  for (const key of GROUP_FIELDS[group]) next[key] = DEFAULT_STYLE_SETTINGS[key];
  return next as unknown as StyleSettings;
}

/** True when the group differs from the defaults (the "reset" button is enabled). */
export function groupChanged(s: StyleSettings, group: ResetGroup): boolean {
  return GROUP_FIELDS[group].some((key) =>
    key === 'custom'
      ? CUSTOM_TONES.some((tone) => s.custom[tone] !== DEFAULT_CUSTOM_COLORS[tone])
      : s[key] !== DEFAULT_STYLE_SETTINGS[key],
  );
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Rows for `cols` columns so the grid has the shape of the frame (cells are 2:3 wide:high). */
export function gridFor(cols: number, frame: Dims, cellAspect = CELL_ASPECT): Dims {
  const c = Math.round(clamp(cols, 1, 1000));
  const aspect = frame.width > 0 && frame.height > 0 ? frame.width / frame.height : 16 / 9;
  return { width: c, height: Math.max(1, Math.round((c * cellAspect) / aspect)) };
}

/** Columns for the style: a density follows the frame (a 9:16 frame gets fewer columns). */
export function effectiveCols(s: StyleSettings, frame: Dims): number {
  if (typeof s.density === 'number') return Math.round(clamp(s.density, COLS_MIN, COLS_MAX));
  const aspect = frame.width > 0 && frame.height > 0 ? frame.width / frame.height : 16 / 9;
  const base = DENSITY_COLS[s.density];
  return Math.round(clamp(base * Math.min(1, aspect), COLS_MIN, COLS_MAX));
}

/** Which density segment is on (none while the user's own column count matches no preset). */
export function densityOf(s: StyleSettings, frame: Dims): Density | null {
  if (typeof s.density === 'string') return s.density;
  const cols = effectiveCols(s, frame);
  return DENSITIES.find((d) => effectiveCols({ ...s, density: d }, frame) === cols) ?? null;
}

/** The engine preset behind a choice: the custom colours take their tone settings from mono. */
const presetOf = (palette: PaletteChoice): PaletteId => (palette === 'custom' ? 'mono' : palette);

/** The palette's own values, shown by the sliders until the user moves them. */
export function paletteDefaults(palette: PaletteChoice): {
  detail: number;
  shoulder: number;
  dither: number;
  gamma: number;
} {
  const p = PRESETS[presetOf(palette)];
  return {
    detail: Math.round(p.detail * 100),
    shoulder: Math.round(p.shoulder * 100),
    dither: Math.round(p.dither * 100),
    gamma: Math.round(p.gamma * 100),
  };
}

export function effectiveFine(s: StyleSettings): {
  detail: number;
  shoulder: number;
  dither: number;
  gamma: number;
} {
  const d = paletteDefaults(s.palette);
  return {
    detail: s.detail ?? d.detail,
    shoulder: s.shoulder ?? d.shoulder,
    dither: s.dither ?? d.dither,
    gamma: s.gamma ?? d.gamma,
  };
}

/** `#rrggbb` (or `#rgb`) to RGB; anything else is black. */
export function parseHex(hex: string): RGB {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  let h = m[1] ?? '000';
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
}

export function toHex(rgb: RGB): string {
  return `#${rgb
    .map((v) =>
      Math.round(clamp(v, 0, 255))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

export function isHex(text: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(text.trim());
}

export interface RenderConfig {
  cols: number;
  rows: number;
  font: { family: string; weight: number };
  charsetText: string;
  style: Partial<Style>;
  effects: Partial<Effects>;
  fit: Fit;
  cellAspect: number;
}

/** The colour mode and background the choice puts over its preset. */
function paletteColours(s: StyleSettings): Partial<Style> {
  if (s.palette === 'custom') {
    const { dark, mid, light, background } = s.custom;
    return {
      color: customPalette(parseHex(dark), parseHex(mid), parseHex(light)),
      background: parseHex(background),
    };
  }
  const background = parseHex(s.background);
  if (s.palette !== 'source') return { background };
  return { color: { mode: 'source', hue: s.hue, saturation: s.saturation / 100 }, background };
}

/** What the engine needs for this look on a frame of this shape. */
export function renderConfig(s: StyleSettings, frame: Dims, fit: Fit): RenderConfig {
  const cols = effectiveCols(s, frame);
  const grid = gridFor(cols, frame);
  const fine = effectiveFine(s);
  const preset = PRESETS[presetOf(s.palette)];
  const level = clamp(s.fx, 0, 100) / 100;
  const charsetText = CHARSETS[s.charset];
  return {
    cols: grid.width,
    rows: grid.height,
    font: { family: FONT_FAMILY, weight: s.weight },
    charsetText,
    style: {
      ...preset,
      charset: charsetText,
      detail: fine.detail / 100,
      shoulder: fine.shoulder / 100,
      dither: fine.dither / 100,
      gamma: fine.gamma / 100,
      ...paletteColours(s),
    },
    effects: {
      ...DEFAULT_EFFECTS,
      tear: level * (clamp(s.tear, 0, 100) / 100),
      split: level * (clamp(s.split, 0, 100) / 100),
      scan: level * (clamp(s.scan, 0, 100) / 100),
    },
    fit,
    cellAspect: CELL_ASPECT,
  };
}

/** Four hard colour bands for a palette swatch (CSS gradient), taken from the real palette. */
export function swatchBands(palette: PaletteId): string[] {
  const color = PRESETS[palette].color;
  if (color.mode === 'source') return ['#3a6ea5', '#c4563a', '#e8c547', '#5aa469'];
  const at = [0.02, 0.15, 0.32, 0.9];
  return at.map((q) => toHex(samplePalette(color.stops, q, color.blend)));
}

export function swatchGradient(palette: PaletteId): string {
  const [a, b, c, d] = swatchBands(palette);
  return `linear-gradient(90deg, ${a} 0 25%, ${b} 25% 50%, ${c} 50% 75%, ${d} 75%)`;
}
