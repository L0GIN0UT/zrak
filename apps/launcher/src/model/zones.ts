import type { RunView } from '../ipc';

/**
 * Zones: a monitor's wallpaper split into up to four rectangles, each running its own theme.
 * Everything here is pure; the wallpaper page and the launcher page both build on it.
 *
 * A layout is a preset plus its split ratios. Splits are fractions of the whole monitor:
 * - `one`: no splits.
 * - `cols`: [x] (vertical divider).
 * - `rows`: [y] (horizontal divider).
 * - `main-side`: [x, y] a big zone on the left, two stacked on the right; y splits the right column.
 * - `grid`: [x, y] two by two; the dividers cross.
 */

export const ZONE_PRESETS = ['one', 'cols', 'rows', 'main-side', 'grid'] as const;
export type ZonePreset = (typeof ZONE_PRESETS)[number];

export const MAX_ZONES = 4;
export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.8;
/** A divider within this distance of 1/3, 1/2 or 2/3 sits exactly on it. */
export const SNAP_DISTANCE = 0.02;
export const SNAP_POINTS: readonly number[] = [1 / 3, 1 / 2, 2 / 3];
/** The dark gap between two zones, in CSS pixels. */
export const ZONE_GAP_PX = 3;

/** A rectangle in 0..1 of the monitor. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What is stored for one monitor: the layout and which theme runs in each zone (null = black). */
export interface ZoneConfig {
  preset: ZonePreset;
  splits: number[];
  themes: (string | null)[];
}

/** Zone configs by monitor key (the 1-based monitor number as text). */
export type ZoneMap = Readonly<Record<string, ZoneConfig>>;

const SHAPE: Readonly<Record<ZonePreset, { zones: number; splits: number }>> = {
  one: { zones: 1, splits: 0 },
  cols: { zones: 2, splits: 1 },
  rows: { zones: 2, splits: 1 },
  'main-side': { zones: 3, splits: 2 },
  grid: { zones: 4, splits: 2 },
};

export const zoneCount = (preset: ZonePreset): number => SHAPE[preset].zones;
export const splitCount = (preset: ZonePreset): number => SHAPE[preset].splits;
export const isPreset = (v: unknown): v is ZonePreset =>
  typeof v === 'string' && (ZONE_PRESETS as readonly string[]).includes(v);

export const monitorKey = (monitor: number): string => String(monitor);

const round4 = (v: number): number => Math.round(v * 10000) / 10000;

/** A split ratio inside 0.2..0.8, snapped to 1/3, 1/2 or 2/3 when close to one of them. */
export function snapSplit(v: number): number {
  const c = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Number.isFinite(v) ? v : 0.5));
  for (const p of SNAP_POINTS) if (Math.abs(c - p) <= SNAP_DISTANCE) return round4(p);
  return round4(c);
}

/** The snap point a stored split sits exactly on, or null. */
export function snapPointOf(v: number): number | null {
  for (const p of SNAP_POINTS) if (Math.abs(v - round4(p)) < 1e-6) return p;
  return null;
}

/** Zone rectangles of a layout, in order (left to right, top to bottom). */
export function zoneRects(preset: ZonePreset, splits: readonly number[]): Rect[] {
  const x = splits[0] ?? 0.5;
  const y = splits[1] ?? splits[0] ?? 0.5;
  switch (preset) {
    case 'one':
      return [{ x: 0, y: 0, w: 1, h: 1 }];
    case 'cols':
      return [
        { x: 0, y: 0, w: x, h: 1 },
        { x, y: 0, w: 1 - x, h: 1 },
      ];
    case 'rows':
      return [
        { x: 0, y: 0, w: 1, h: x },
        { x: 0, y: x, w: 1, h: 1 - x },
      ];
    case 'main-side':
      return [
        { x: 0, y: 0, w: x, h: 1 },
        { x, y: 0, w: 1 - x, h: y },
        { x, y, w: 1 - x, h: 1 - y },
      ];
    case 'grid':
      return [
        { x: 0, y: 0, w: x, h: y },
        { x, y: 0, w: 1 - x, h: y },
        { x: 0, y, w: x, h: 1 - y },
        { x, y, w: 1 - x, h: 1 - y },
      ];
  }
}

/** A movable divider: `axis` x = a vertical line at `at`, y = a horizontal one; it spans from..to. */
export interface Divider {
  /** Index into `splits`. */
  index: number;
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
}

export function dividers(preset: ZonePreset, splits: readonly number[]): Divider[] {
  const a = splits[0] ?? 0.5;
  const b = splits[1] ?? 0.5;
  switch (preset) {
    case 'one':
      return [];
    case 'cols':
      return [{ index: 0, axis: 'x', at: a, from: 0, to: 1 }];
    case 'rows':
      return [{ index: 0, axis: 'y', at: a, from: 0, to: 1 }];
    case 'main-side':
      return [
        { index: 0, axis: 'x', at: a, from: 0, to: 1 },
        { index: 1, axis: 'y', at: b, from: a, to: 1 },
      ];
    case 'grid':
      return [
        { index: 0, axis: 'x', at: a, from: 0, to: 1 },
        { index: 1, axis: 'y', at: b, from: 0, to: 1 },
      ];
  }
}

const defaultSplits = (preset: ZonePreset): number[] => Array<number>(splitCount(preset)).fill(0.5);

/** A layout with no theme anywhere. */
export function emptyConfig(preset: ZonePreset): ZoneConfig {
  return {
    preset,
    splits: defaultSplits(preset),
    themes: Array<string | null>(zoneCount(preset)).fill(null),
  };
}

/** Moves divider `index` to `value` (clamped and snapped). Returns the same object when unchanged. */
export function moveDivider(cfg: ZoneConfig, index: number, value: number): ZoneConfig {
  if (index < 0 || index >= cfg.splits.length) return cfg;
  const next = snapSplit(value);
  if (cfg.splits[index] === next) return cfg;
  const splits = cfg.splits.slice();
  splits[index] = next;
  return { ...cfg, splits };
}

/**
 * Switches the preset. Themes keep their zone index; new zones are empty and zones that no longer
 * exist drop their theme. Splits start at the middle.
 */
export function changePreset(cfg: ZoneConfig | undefined, preset: ZonePreset): ZoneConfig {
  if (cfg?.preset === preset) return cfg;
  const base = emptyConfig(preset);
  if (!cfg) return base;
  return { ...base, themes: base.themes.map((_, i) => cfg.themes[i] ?? null) };
}

export function assignZone(cfg: ZoneConfig, zone: number, themeId: string | null): ZoneConfig {
  if (zone < 0 || zone >= cfg.themes.length || cfg.themes[zone] === themeId) return cfg;
  const themes = cfg.themes.slice();
  themes[zone] = themeId;
  return { ...cfg, themes };
}

/**
 * Puts `themeId` into `zone`; with `zone` null into the first empty zone (zone 0 when all are
 * taken), unless some zone already shows it.
 */
export function placeTheme(cfg: ZoneConfig, themeId: string, zone: number | null): ZoneConfig {
  if (zone !== null) return assignZone(cfg, zone, themeId);
  if (cfg.themes.includes(themeId)) return cfg;
  const empty = cfg.themes.indexOf(null);
  return assignZone(cfg, empty >= 0 ? empty : 0, themeId);
}

/** Removes `themeId` from every zone. */
export function removeTheme(cfg: ZoneConfig, themeId: string): ZoneConfig {
  if (!cfg.themes.includes(themeId)) return cfg;
  return { ...cfg, themes: cfg.themes.map((t) => (t === themeId ? null : t)) };
}

/** Distinct themes of a layout, in zone order. */
export function zoneThemes(cfg: ZoneConfig): string[] {
  return [...new Set(cfg.themes.filter((t): t is string => t !== null))];
}

/** Indices of the zones that run something (the only ones that render). */
export function activeZones(cfg: ZoneConfig): number[] {
  return cfg.themes.flatMap((t, i) => (t === null ? [] : [i]));
}

/** Which edges of a zone touch a neighbour (and so get half of the gap). */
export function interiorEdges(r: Rect): {
  left: boolean;
  top: boolean;
  right: boolean;
  bottom: boolean;
} {
  const eps = 1e-6;
  return {
    left: r.x > eps,
    top: r.y > eps,
    right: r.x + r.w < 1 - eps,
    bottom: r.y + r.h < 1 - eps,
  };
}

/** A zone's box inside a `width` x `height` area, with half the gap taken off every interior edge. */
export function zoneBox(
  r: Rect,
  width: number,
  height: number,
  gap = ZONE_GAP_PX,
): { left: number; top: number; width: number; height: number } {
  const e = interiorEdges(r);
  const half = gap / 2;
  const left = r.x * width + (e.left ? half : 0);
  const top = r.y * height + (e.top ? half : 0);
  const right = (r.x + r.w) * width - (e.right ? half : 0);
  const bottom = (r.y + r.h) * height - (e.bottom ? half : 0);
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

/**
 * The pixel budget of one zone's canvas. One active zone keeps the whole budget; with several the
 * budget is shared by area, so a split screen costs about what a single one does. Never below `floor`.
 */
export function zoneBudget(
  rect: Rect,
  activeCount: number,
  totalPixels: number,
  floor = 400_000,
): number {
  if (activeCount <= 1) return totalPixels;
  return Math.max(floor, Math.round(totalPixels * rect.w * rect.h));
}

/** A config read from the shell or a page; null when it is not a valid layout. */
export function parseZoneConfig(raw: unknown): ZoneConfig | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Partial<Record<keyof ZoneConfig, unknown>>;
  if (!isPreset(r.preset) || !Array.isArray(r.splits) || !Array.isArray(r.themes)) return null;
  const preset = r.preset;
  if (r.splits.length !== splitCount(preset) || r.themes.length !== zoneCount(preset)) return null;
  if (
    !r.splits.every((v) => typeof v === 'number' && v >= SPLIT_MIN - 1e-9 && v <= SPLIT_MAX + 1e-9)
  )
    return null;
  if (!r.themes.every((t) => t === null || typeof t === 'string')) return null;
  return { preset, splits: r.splits as number[], themes: r.themes as (string | null)[] };
}

/**
 * The shell lists one wallpaper per monitor under the theme it was started with. On a monitor with
 * zones, what runs there is what the zones say: one entry per distinct zone theme. A layout with
 * nothing in it leaves the shell's entry as it is.
 */
export function effectiveRuns(runs: readonly RunView[], zones: ZoneMap | undefined): RunView[] {
  if (!zones) return [...runs];
  const out: RunView[] = [];
  const done = new Set<number>();
  for (const r of runs) {
    const cfg =
      r.kind === 'wallpaper' && r.monitor !== null ? zones[monitorKey(r.monitor)] : undefined;
    const themes = cfg ? zoneThemes(cfg) : [];
    if (r.monitor === null || themes.length === 0) {
      out.push(r);
    } else if (!done.has(r.monitor)) {
      done.add(r.monitor);
      for (const themeId of themes) out.push({ themeId, kind: 'wallpaper', monitor: r.monitor });
    }
  }
  return out;
}

/** Which themes run in zones of `monitor` (empty when it has no layout with themes). */
export function themesOnMonitor(zones: ZoneMap | undefined, monitor: number): string[] {
  const cfg = zones?.[monitorKey(monitor)];
  return cfg ? zoneThemes(cfg) : [];
}
