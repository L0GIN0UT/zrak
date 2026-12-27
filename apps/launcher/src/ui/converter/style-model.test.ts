import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STYLE_SETTINGS,
  COLS_MAX,
  COLS_MIN,
  densityOf,
  effectiveCols,
  effectiveFine,
  gridFor,
  groupChanged,
  isHex,
  parseHex,
  renderConfig,
  resetGroup,
  swatchBands,
  toHex,
  type StyleSettings,
} from './style-model';
import { PRESETS, customPalette } from '@asci/engine';

const S = DEFAULT_STYLE_SETTINGS;
const wide = { width: 1920, height: 1080 };
const tall = { width: 1080, height: 1920 };

describe('grid', () => {
  it('shapes the grid like the frame (cells are 2:3)', () => {
    expect(gridFor(168, wide)).toEqual({ width: 168, height: 63 });
    expect(gridFor(168, { width: 1500, height: 1000 })).toEqual({ width: 168, height: 75 });
    expect(gridFor(95, tall)).toEqual({ width: 95, height: 113 });
  });
  it('never returns an empty grid', () => {
    expect(gridFor(1, { width: 5120, height: 100 }).height).toBe(1);
    expect(gridFor(0, wide).width).toBe(1);
    expect(gridFor(168, { width: 0, height: 0 }).height).toBe(63);
  });
  it('gives a vertical frame fewer columns for the same density', () => {
    expect(effectiveCols(S, wide)).toBe(168);
    expect(effectiveCols(S, tall)).toBe(95);
    expect(effectiveCols({ ...S, density: 'high' }, wide)).toBe(224);
    expect(effectiveCols({ ...S, density: 'low' }, tall)).toBe(63);
    expect(effectiveCols({ ...S, density: 'low' }, { width: 1, height: 100 })).toBe(COLS_MIN);
  });
  it('keeps the users own column count and clamps it', () => {
    expect(effectiveCols({ ...S, density: 200 }, tall)).toBe(200);
    expect(effectiveCols({ ...S, density: 9999 }, wide)).toBe(COLS_MAX);
    expect(effectiveCols({ ...S, density: 1 }, wide)).toBe(COLS_MIN);
  });
  it('selects a density segment only while the columns match one', () => {
    expect(densityOf(S, wide)).toBe('medium');
    expect(densityOf({ ...S, density: 224 }, wide)).toBe('high');
    expect(densityOf({ ...S, density: 150 }, wide)).toBeNull();
  });
});

describe('colours', () => {
  it('parses and writes #rrggbb and #rgb', () => {
    expect(parseHex('#ff8000')).toEqual([255, 128, 0]);
    expect(parseHex('#f80')).toEqual([255, 136, 0]);
    expect(parseHex('nonsense')).toEqual([0, 0, 0]);
    expect(toHex([255, 128, 0])).toBe('#ff8000');
    expect(toHex([-5, 300, 15.4])).toBe('#00ff0f');
    expect(isHex('#00ff0f')).toBe(true);
    expect(isHex('00ff0f')).toBe(false);
    expect(isHex('#00ff0')).toBe(false);
  });
  it('builds swatches from the real palettes', () => {
    const crimson = swatchBands('crimson');
    expect(crimson).toHaveLength(4);
    expect(crimson.every(isHex)).toBe(true);
    expect(new Set(crimson).size).toBeGreaterThan(2);
    expect(swatchBands('source')).toHaveLength(4);
  });
});

describe('render config', () => {
  it('uses the palette values until the user moves a slider', () => {
    const fine = effectiveFine(S);
    expect(fine.shoulder).toBe(85); // crimson
    const mono = effectiveFine({ ...S, palette: 'mono' });
    expect(mono.dither).toBe(100);
    expect(effectiveFine({ ...S, palette: 'mono', dither: 20 }).dither).toBe(20);
  });
  it('is the same for the preview and the export of the same frame', () => {
    const a = renderConfig(S, wide, 'cover');
    const b = renderConfig(S, { width: 1920, height: 1080 }, 'cover');
    expect(a).toEqual(b);
    expect(a).toMatchObject({ cols: 168, rows: 63, fit: 'cover' });
    expect(a.font).toEqual({ family: '"JetBrains Mono"', weight: 500 });
  });
  it('turns percent into engine units', () => {
    const cfg = renderConfig(
      { ...S, detail: 25, shoulder: 50, dither: 10, gamma: 150, background: '#102030' },
      wide,
      'contain',
    );
    expect(cfg.style).toMatchObject({
      detail: 0.25,
      shoulder: 0.5,
      dither: 0.1,
      gamma: 1.5,
      background: [16, 32, 48],
    });
    expect(cfg.fit).toBe('contain');
  });
  it('keeps the effects off until the master strength is raised, then mixes them', () => {
    expect(renderConfig(S, wide, 'cover').effects).toMatchObject({ tear: 0, split: 0, scan: 0 });
    const fx = renderConfig({ ...S, fx: 50, tear: 100, split: 50, scan: 0 }, wide, 'cover').effects;
    expect(fx).toMatchObject({ tear: 0.5, split: 0.25, scan: 0 });
  });
  it('switches the charset text with the choice', () => {
    expect(
      renderConfig({ ...S, charset: 'ascii' }, wide, 'cover').charsetText.length,
    ).toBeGreaterThan(90);
    expect(renderConfig(S, wide, 'cover').style.charset).toBe(' .:-=+*#%@');
  });
});

describe('own colours', () => {
  const custom = { dark: '#102030', mid: '#405060', light: '#c0d0e0', background: '#050607' };

  it('draws the custom palette from its three tones over its own background', () => {
    const cfg = renderConfig(
      { ...S, palette: 'custom', custom, background: '#ffffff' },
      wide,
      'cover',
    );
    expect(cfg.style.background).toEqual([5, 6, 7]);
    expect(cfg.style.color).toEqual(customPalette([16, 32, 48], [64, 80, 96], [192, 208, 224]));
  });

  it('turns hue and saturation into the source colour mode only', () => {
    const tuned = { ...S, hue: -90, saturation: 150 };
    const source = renderConfig({ ...tuned, palette: 'source' }, wide, 'cover');
    expect(source.style.color).toEqual({ mode: 'source', hue: -90, saturation: 1.5 });
    const crimson = renderConfig(tuned, wide, 'cover');
    expect(crimson.style.color).toEqual(PRESETS.crimson.color);
  });

  it('counts a changed colour as part of the look group and resets it', () => {
    const changed = { ...S, custom, hue: 10 };
    expect(groupChanged(changed, 'look')).toBe(true);
    expect(groupChanged({ ...S, custom: { ...S.custom } }, 'look')).toBe(false);
    expect(resetGroup(changed, 'look')).toMatchObject({ custom: S.custom, hue: 0 });
  });
});

describe('resets', () => {
  const changed: StyleSettings = {
    ...S,
    palette: 'amber',
    density: 200,
    charset: 'ascii',
    weight: 700,
    fx: 40,
    tear: 10,
    detail: 10,
    background: '#222222',
  };
  it('resets only its group', () => {
    const look = resetGroup(changed, 'look');
    expect(look).toMatchObject({
      palette: 'crimson',
      density: 'medium',
      charset: 'symbols',
      weight: 500,
    });
    expect(look.fx).toBe(40);
    expect(look.detail).toBe(10);
    const fx = resetGroup(changed, 'fx');
    expect(fx).toMatchObject({ fx: 0, tear: 100 });
    expect(fx.palette).toBe('amber');
    expect(resetGroup(changed, 'fine')).toMatchObject({ detail: null, background: '#000000' });
  });
  it('knows which groups differ from the defaults', () => {
    expect(groupChanged(S, 'look')).toBe(false);
    expect(groupChanged(changed, 'look')).toBe(true);
    expect(groupChanged({ ...S, fx: 5 }, 'fx')).toBe(true);
    expect(groupChanged({ ...S, background: '#010101' }, 'fine')).toBe(true);
    expect(groupChanged(resetGroup(changed, 'fine'), 'fine')).toBe(false);
  });
});
