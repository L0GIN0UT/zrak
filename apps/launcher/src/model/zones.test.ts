import { describe, expect, it } from 'vitest';
import { PointerInput, mapPointer } from '../input';
import type { RunView, Settings } from '../ipc';
import { capRenderSize } from '../theme-view';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings-model';
import { SettingsSync, applyPatch, diffSettings } from './settings-sync';
import {
  activeZones,
  assignZone,
  changePreset,
  dividers,
  effectiveRuns,
  emptyConfig,
  moveDivider,
  parseZoneConfig,
  placeTheme,
  removeTheme,
  snapSplit,
  snapPointOf,
  zoneBox,
  zoneBudget,
  zoneCount,
  zoneRects,
  zoneThemes,
  ZONE_PRESETS,
  type Rect,
  type ZoneConfig,
} from './zones';

const area = (rs: Rect[]): number => rs.reduce((a, r) => a + r.w * r.h, 0);

describe('zone rectangles', () => {
  it('every preset tiles the monitor exactly, with at most four zones', () => {
    for (const preset of ZONE_PRESETS) {
      const cfg = emptyConfig(preset);
      const rects = zoneRects(preset, cfg.splits);
      expect(rects.length).toBe(zoneCount(preset));
      expect(rects.length).toBeLessThanOrEqual(4);
      expect(area(rects)).toBeCloseTo(1, 9);
    }
  });

  it('follows the split ratios', () => {
    expect(zoneRects('cols', [0.3])).toEqual([
      { x: 0, y: 0, w: 0.3, h: 1 },
      { x: 0.3, y: 0, w: 0.7, h: 1 },
    ]);
    const [main, top, bottom] = zoneRects('main-side', [0.6, 0.25]);
    expect(main).toEqual({ x: 0, y: 0, w: 0.6, h: 1 });
    expect(top).toEqual({ x: 0.6, y: 0, w: 0.4, h: 0.25 });
    expect(bottom?.y).toBeCloseTo(0.25, 9);
    expect(bottom?.h).toBeCloseTo(0.75, 9);
    expect(zoneRects('grid', [0.4, 0.6])[3]).toEqual({ x: 0.4, y: 0.6, w: 0.6, h: 0.4 });
  });

  it('dividers run along the edges between zones', () => {
    expect(dividers('one', [])).toEqual([]);
    expect(dividers('main-side', [0.6, 0.3])).toEqual([
      { index: 0, axis: 'x', at: 0.6, from: 0, to: 1 },
      { index: 1, axis: 'y', at: 0.3, from: 0.6, to: 1 },
    ]);
  });
});

describe('snapping and moving dividers', () => {
  it('clamps to 0.2..0.8', () => {
    expect(snapSplit(0)).toBe(0.2);
    expect(snapSplit(1)).toBe(0.8);
    expect(snapSplit(Number.NaN)).toBe(0.5);
  });

  it('knows which stored split sits on a snap point', () => {
    expect(snapPointOf(snapSplit(0.34))).toBeCloseTo(1 / 3, 6);
    expect(snapPointOf(0.5)).toBe(0.5);
    expect(snapPointOf(0.4)).toBeNull();
  });

  it('snaps to a third, a half and two thirds when close, and only then', () => {
    expect(snapSplit(0.34)).toBeCloseTo(1 / 3, 3);
    expect(snapSplit(0.51)).toBe(0.5);
    expect(snapSplit(0.65)).toBeCloseTo(2 / 3, 3);
    expect(snapSplit(0.4)).toBe(0.4);
    expect(snapSplit(0.37)).toBe(0.37);
  });

  it('keyboard steps of 0.05 never stick on a snap point', () => {
    let v = 0.2;
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) {
      v = snapSplit(v + 0.05);
      seen.push(v);
    }
    expect(new Set(seen).size).toBeGreaterThan(8);
    expect(v).toBe(0.8);
  });

  it('moveDivider returns the same object when nothing changes', () => {
    const cfg = emptyConfig('cols');
    expect(moveDivider(cfg, 0, 0.5)).toBe(cfg);
    expect(moveDivider(cfg, 5, 0.3)).toBe(cfg);
    expect(moveDivider(cfg, 0, 0.3).splits).toEqual([0.3]);
  });
});

describe('assignment', () => {
  it('keeps themes by zone index when the preset changes and drops the surplus', () => {
    let cfg = changePreset(undefined, 'grid');
    cfg = assignZone(assignZone(assignZone(cfg, 0, 'a'), 2, 'c'), 3, 'd');
    const three = changePreset(cfg, 'main-side');
    expect(three.themes).toEqual(['a', null, 'c']);
    expect(three.splits).toEqual([0.5, 0.5]);
    expect(changePreset(cfg, 'grid')).toBe(cfg);
  });

  it('places a theme into the selected zone, or into the first empty one', () => {
    const cfg = assignZone(emptyConfig('cols'), 0, 'a');
    expect(placeTheme(cfg, 'b', 0).themes).toEqual(['b', null]);
    expect(placeTheme(cfg, 'b', null).themes).toEqual(['a', 'b']);
    expect(placeTheme(cfg, 'a', null)).toBe(cfg);
    const full = assignZone(cfg, 1, 'c');
    expect(placeTheme(full, 'x', null).themes).toEqual(['x', 'c']);
  });

  it('removes a theme from every zone and lists the distinct rest', () => {
    const cfg: ZoneConfig = { preset: 'grid', splits: [0.5, 0.5], themes: ['a', 'b', 'a', null] };
    expect(removeTheme(cfg, 'a').themes).toEqual([null, 'b', null, null]);
    expect(zoneThemes(cfg)).toEqual(['a', 'b']);
    expect(activeZones(cfg)).toEqual([0, 1, 2]);
  });
});

describe('the wallpaper page layout', () => {
  it('leaves a thin dark gap only between zones, never at the monitor edge', () => {
    const [left, right] = zoneRects('cols', [0.5]) as [Rect, Rect];
    const a = zoneBox(left, 1000, 600, 4);
    const b = zoneBox(right, 1000, 600, 4);
    expect(a).toEqual({ left: 0, top: 0, width: 498, height: 600 });
    expect(b).toEqual({ left: 502, top: 0, width: 498, height: 600 });
    expect(zoneBox({ x: 0, y: 0, w: 1, h: 1 }, 800, 450)).toEqual({
      left: 0,
      top: 0,
      width: 800,
      height: 450,
    });
  });

  it('shares the canvas pixel budget by area once several zones run', () => {
    const rect = { x: 0, y: 0, w: 0.5, h: 0.5 };
    expect(zoneBudget(rect, 1, 2_400_000)).toBe(2_400_000);
    expect(zoneBudget(rect, 4, 2_400_000)).toBe(600_000);
    expect(zoneBudget({ x: 0, y: 0, w: 0.1, h: 0.1 }, 2, 2_400_000)).toBe(400_000);
    const big = capRenderSize(1920, 1080, 1, 600_000);
    expect(big.width * big.height).toBeLessThan(600_000 * 1.01); // rounded to whole pixels
    expect(capRenderSize(1920, 1080, 1)).toEqual({ width: 1920, height: 1080 });
  });
});

describe('pointer remapping', () => {
  // A 2000 x 1000 wallpaper window, two columns with a 4 px gap.
  const client = { x: 0, y: 0, width: 2000, height: 1000 };
  const grid = { originX: 0, originY: 0, width: 998, height: 1000 };
  const [leftRect, rightRect] = zoneRects('cols', [0.5]) as [Rect, Rect];
  const origin = (r: Rect): { left: number; top: number; width: number; height: number } =>
    zoneBox(r, client.width, client.height, 4);
  const sample = (x: number, y: number) => ({ x, y, client });

  it('a theme sees the pointer relative to its own zone', () => {
    const right = origin(rightRect);
    const canvas = { width: right.width, height: right.height };
    const centre = mapPointer(sample(1501, 500), canvas, grid, right);
    expect(centre?.x).toBeCloseTo(0, 2);
    expect(centre?.y).toBeCloseTo(0, 2);
    const leftEdge = mapPointer(sample(1002, 500), canvas, grid, right);
    expect(leftEdge?.x).toBeCloseTo(-1, 2);
    // The same cursor, seen from the left zone's theme, is far outside its grid.
    const left = origin(leftRect);
    const seenByLeft = mapPointer(
      sample(1501, 500),
      { width: left.width, height: left.height },
      grid,
      left,
    );
    expect(seenByLeft?.x).toBeGreaterThan(1.5);
  });

  it('a zone keeps following the cursor over its neighbour: the monitor edge is the full turn', () => {
    const left = origin(leftRect);
    const canvas = { width: left.width, height: left.height };
    const see = (x: number) => mapPointer(sample(x, 500), canvas, grid, left, true)?.x ?? NaN;
    expect(see(0)).toBeCloseTo(-1, 2); // its own outer edge
    expect(see(500)).toBeCloseTo(0, 1);
    const mid = see(1500); // the middle of the other zone
    expect(mid).toBeGreaterThan(0.5);
    expect(mid).toBeLessThan(0.8);
    expect(see(1999)).toBeCloseTo(1, 2); // the far edge of the monitor
    expect(see(1700)).toBeGreaterThan(mid); // still moving there, not stuck
  });

  it('a click anywhere on the wallpaper counts for a zone, as it does for a whole wallpaper', () => {
    const right = origin(rightRect);
    const canvas = { width: right.width, height: right.height };
    const press = { ...sample(200, 500), primary: true } as Parameters<PointerInput['apply']>[0];
    const plain = new PointerInput({ pointerX: 0, pointerY: 0 });
    plain.apply(press, canvas, grid, 0, plain.ticket(), right);
    expect(plain.input.clicks).toBe(0); // outside the picture of a preview: refused
    const zone = new PointerInput({ pointerX: 0, pointerY: 0 });
    zone.apply(press, canvas, grid, 0, zone.ticket(), right, true);
    expect(zone.input.clicks).toBe(1);
  });
});

describe('effective runs', () => {
  const wall = (themeId: string, monitor: number): RunView => ({
    themeId,
    kind: 'wallpaper',
    monitor,
  });

  it('counts a theme as on the wallpaper when any zone runs it', () => {
    const zones = {
      '1': { preset: 'cols', splits: [0.5], themes: ['signal', 'rain'] } as ZoneConfig,
    };
    const out = effectiveRuns([wall('eye', 1), wall('eye', 2)], zones);
    expect(out).toEqual([wall('signal', 1), wall('rain', 1), wall('eye', 2)]);
  });

  it('leaves the shell list alone without zones or with an empty layout', () => {
    const runs = [wall('eye', 1), { themeId: 'x', kind: 'window', monitor: null } as RunView];
    expect(effectiveRuns(runs, {})).toEqual(runs);
    expect(effectiveRuns(runs, { '1': emptyConfig('grid') })).toEqual(runs);
  });
});

describe('persistence', () => {
  const cfg: ZoneConfig = {
    preset: 'main-side',
    splits: [0.6, 0.3333],
    themes: ['a', null, 'own-0123456789ab'],
  };

  it('parses what Rust stores and rejects what it would refuse', () => {
    expect(parseZoneConfig(JSON.parse(JSON.stringify(cfg)))).toEqual(cfg);
    expect(parseZoneConfig({ ...cfg, splits: [0.1, 0.5] })).toBeNull();
    expect(parseZoneConfig({ ...cfg, themes: ['a'] })).toBeNull();
    expect(parseZoneConfig({ ...cfg, preset: 'diagonal' })).toBeNull();
    expect(parseZoneConfig(null)).toBeNull();
  });

  it('a layout round-trips through the settings patch the page sends', () => {
    const base: Settings = normalizeSettings(DEFAULT_SETTINGS);
    const next: Settings = { ...base, zones: { '2': cfg } };
    const patch = diffSettings(base, next);
    expect(patch).toEqual({ zones: { '2': cfg } });
    // What goes over IPC is JSON; the shell stores it and sends the whole settings back.
    const sent = JSON.parse(JSON.stringify(patch)) as NonNullable<typeof patch>;
    const stored = JSON.parse(JSON.stringify(applyPatch(base, sent))) as Settings;
    expect(stored.zones).toEqual({ '2': cfg });
    expect(diffSettings(next, applyPatch(base, patch))).toBeNull();
  });

  it('removing a layout is a null in the patch, and only changed monitors are sent', () => {
    const base: Settings = {
      ...normalizeSettings(DEFAULT_SETTINGS),
      zones: { '1': cfg, '2': cfg },
    };
    const next: Settings = { ...base, zones: { '2': cfg } };
    const patch = diffSettings(base, next);
    expect(patch).toEqual({ zones: { '1': null } });
    expect(applyPatch(base, patch).zones).toEqual({ '2': cfg });
  });

  it('a newer copy from the shell keeps the page unsaved layout change on top', () => {
    const server = normalizeSettings(DEFAULT_SETTINGS);
    const sync = new SettingsSync(server);
    const local: Settings = { ...server, zones: { '1': cfg } };
    const fresh: Settings = { ...server, askOnClose: false };
    const shown = sync.receive(fresh, local);
    expect(shown.zones).toEqual({ '1': cfg });
    expect(shown.askOnClose).toBe(false);
  });

  it('an older settings file without zones reads as no layout', () => {
    const raw = { ...DEFAULT_SETTINGS } as Partial<Settings>;
    delete raw.zones;
    expect(normalizeSettings(raw as Settings).zones).toEqual({});
  });
});
