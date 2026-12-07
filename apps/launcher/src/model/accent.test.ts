import { describe, expect, it } from 'vitest';
import { accentFromPixels, NEUTRAL_ACCENT, tuneAccent } from './accent';

/** RGBA bytes of `count` pixels of one colour. */
const fill = (rgb: readonly [number, number, number], count: number): number[] =>
  Array.from({ length: count }).flatMap(() => [rgb[0], rgb[1], rgb[2], 255]);

describe('accentFromPixels', () => {
  it('a black or grey picture has the neutral accent', () => {
    expect(accentFromPixels(fill([0, 0, 0], 100))).toEqual(NEUTRAL_ACCENT);
    expect(accentFromPixels(fill([200, 200, 200], 100))).toEqual(NEUTRAL_ACCENT);
    expect(accentFromPixels([])).toEqual(NEUTRAL_ACCENT);
  });

  it('mostly black with crimson glyphs is crimson, bright enough to be an accent', () => {
    const [r, g, b] = accentFromPixels([...fill([0, 0, 0], 900), ...fill([120, 20, 34], 100)]);
    expect(r).toBeGreaterThanOrEqual(160);
    expect(r).toBeGreaterThan(g * 3);
    expect(r).toBeGreaterThan(b * 2);
  });

  it('white highlights do not wash the colour out', () => {
    const [r, g, b] = accentFromPixels([
      ...fill([255, 255, 255], 300),
      ...fill([230, 150, 40], 200),
      ...fill([0, 0, 0], 500),
    ]);
    expect(r).toBeGreaterThan(b * 2);
    expect(g).toBeGreaterThan(b);
  });

  it('the hue with the most vivid area wins over a small patch of another', () => {
    const [r, , b] = accentFromPixels([...fill([30, 60, 220], 400), ...fill([220, 40, 40], 60)]);
    expect(b).toBeGreaterThan(r * 2);
  });

  it('is stable: the same picture gives the same colour', () => {
    const picture = [...fill([10, 180, 160], 50), ...fill([0, 0, 0], 50)];
    expect(accentFromPixels(picture)).toEqual(accentFromPixels(picture));
  });
});

describe('tuneAccent', () => {
  it('lifts a dark colour and keeps a good one', () => {
    const lifted = tuneAccent([60, 10, 16]);
    expect(Math.max(...lifted)).toBe(160);
    expect(tuneAccent([200, 40, 60])).toEqual([200, 40, 60]);
  });

  it('saturates a pale colour and caps a glaring one', () => {
    const [r, g, b] = tuneAccent([200, 170, 170]);
    expect((r - Math.min(g, b)) / r).toBeGreaterThan(0.3);
    expect(Math.max(...tuneAccent([255, 0, 0]))).toBe(225);
  });
});
