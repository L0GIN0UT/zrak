import { describe, expect, it } from 'vitest';
import { THEMES } from '../registry';
import { makeEffects, makeSurface } from '../testing';
import { measureHeapPerFrame } from './heap.testing';
import {
  SCHEME_PRESETS,
  createSchemeRemap,
  deriveScheme,
  normalizeScheme,
  type ColorScheme,
} from './scheme';

/** Every colour on a 16-step cube, black and white included. */
const cube = (): Uint8Array => {
  const out: number[] = [];
  for (let r = 0; r < 256; r += 17)
    for (let g = 0; g < 256; g += 17) for (let b = 0; b < 256; b += 17) out.push(r, g, b);
  return Uint8Array.from(out);
};

const applied = (scheme: ColorScheme, source: Uint8Array = cube()): Uint8Array => {
  const colors = source.slice();
  createSchemeRemap(scheme).apply(colors);
  return colors;
};

const triples = (colors: Uint8Array): number[][] =>
  Array.from({ length: colors.length / 3 }, (_, i) => [...colors.subarray(i * 3, i * 3 + 3)]);

const presets = Object.entries(SCHEME_PRESETS);

describe('scheme remap', () => {
  it('carmine changes nothing and keeps the theme background', () => {
    expect(applied(SCHEME_PRESETS.carmine)).toEqual(cube());
    expect(createSchemeRemap(SCHEME_PRESETS.carmine).background).toBeNull();
  });

  it.each(presets)('%s leaves black, greys and white unchanged', (_, scheme) => {
    const greys = Uint8Array.from({ length: 768 }, (_, i) => Math.floor(i / 3));
    expect(applied(scheme, greys)).toEqual(greys);
  });

  it.each(presets)('%s keeps the value of every cell', (_, scheme) => {
    const before = triples(cube());
    triples(applied(scheme)).forEach((after, i) => {
      expect(Math.abs(Math.max(...after) - Math.max(...(before[i] as number[])))).toBeLessThan(2);
    });
  });

  it('mono yields greyscale', () => {
    for (const [r, g, b] of triples(applied(SCHEME_PRESETS.mono))) {
      expect([g, b]).toEqual([r, r]);
    }
  });

  it('turns the reference crimson into the main hue and keeps a hue offset', () => {
    const [ice, warm] = triples(
      applied(SCHEME_PRESETS.ice, Uint8Array.from([150, 22, 45, 150, 60, 22])),
    ) as [number[], number[]];
    expect(ice[1]).toBeGreaterThan(ice[0] as number);
    expect(ice[2]).toBe(150);
    // a warmer source sits further along the hue circle than the crimson itself: towards blue
    expect((warm[1] as number) - (warm[2] as number)).toBeLessThan(
      (ice[1] as number) - (ice[2] as number),
    );
  });

  it('uses explicit shadows for dark cells and explicit highlights for bright ones', () => {
    const scheme = {
      main: SCHEME_PRESETS.carmine.main,
      shadows: [0, 0, 200],
      highlights: [0, 200, 0],
    } as const;
    const [dark, bright] = triples(applied(scheme, Uint8Array.from([40, 6, 12, 250, 40, 75]))) as [
      number[],
      number[],
    ];
    expect(Math.max(...dark)).toBe(dark[2]);
    expect(Math.max(...bright)).toBe(bright[1]);
  });

  it('gives a derived scheme a black background and an explicit one wins', () => {
    expect(createSchemeRemap(SCHEME_PRESETS.ice).background).toEqual([0, 0, 0]);
    const own = { ...SCHEME_PRESETS.carmine, background: [1, 2, 3] } as const;
    expect(createSchemeRemap(own).background).toEqual([1, 2, 3]);
  });

  it('derives grey tones from a grey main', () => {
    const { shadows, highlights } = deriveScheme([120, 120, 120]);
    expect(new Set(shadows).size).toBe(1);
    expect(new Set(highlights).size).toBe(1);
  });

  it('allocates nothing per frame', (context) => {
    const remap = createSchemeRemap(SCHEME_PRESETS.ice);
    const source = cube();
    const colors = source.slice();
    const probe = measureHeapPerFrame(() => {
      colors.set(source);
      remap.apply(colors);
    });
    if (!probe) return context.skip();
    expect(probe.bytesPerFrame).toBeLessThan(64);
  });
});

describe('normalizeScheme', () => {
  it('clamps and rounds channels and keeps only known fields', () => {
    expect(normalizeScheme({ main: [300, -5, 12.6], shadows: [1, 2, 3], x: 1 })).toEqual({
      main: [255, 0, 13],
      shadows: [1, 2, 3],
    });
  });

  it.each([
    null,
    undefined,
    'ice',
    7,
    {},
    { main: [1, 2] },
    { main: ['1', 2, 3] },
    { main: [Number.NaN, 2, 3] },
    { main: [1, 2, 3], highlights: 'white' },
    { main: [1, 2, 3], background: [0, 0, Infinity] },
  ])('rejects %j', (value) => {
    expect(normalizeScheme(value)).toBeNull();
  });
});

describe('runner scheme', () => {
  it.each(Object.entries(THEMES))(
    '%s: recolours each frame once, deterministically, and can be switched off',
    (_, entry) => {
      const script = Object.values(entry.scripts)[0];
      if (!script) throw new Error('theme without scripts');
      const runner = entry.runScript(1, script, 0.5);
      const fresh = makeSurface(entry.theme);
      const reused = makeSurface(entry.theme);
      const fx = makeEffects();
      runner.render(fresh, fx);
      const plain = fresh.colors.slice();
      const expected = applied(SCHEME_PRESETS.ice, plain);
      runner.setScheme(SCHEME_PRESETS.ice);
      // a second render on the same buffers must not remap already remapped cells
      runner.render(reused, fx);
      runner.render(reused, fx);
      const inked = (colors: Uint8Array): number[] =>
        [...colors].filter((_, i) => reused.glyphs[Math.floor(i / 3)] !== 0);
      expect(inked(reused.colors)).toEqual(inked(expected));
      runner.setScheme(null);
      runner.render(reused, fx);
      expect(inked(reused.colors)).toEqual(inked(plain));
      expect(runner.background).toBeNull();
    },
  );
});
