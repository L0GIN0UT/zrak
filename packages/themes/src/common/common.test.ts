import { describe, expect, it } from 'vitest';
import * as eye from '../eye/constants';
import { createThemeRunner } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type ThemeDefinition, type ThemeSurface } from '../types';
import { rainTheme } from '../rain';
import { signalTheme } from '../signal';
import { swarmTheme } from '../swarm';
import { decodeBase64 } from './base64';
import { buildColorLut } from './color';
import { chase, through } from './ease';
import { buildLattice, lattice } from './noise';
import { buildRampLut, checkCoverageFinite, checkRampShape, coverageMatches } from './ramp';
import {
  DEFAULT_SPLIT_CELLS,
  REFERENCE_BACKGROUND,
  REFERENCE_CELL_ASPECT,
  REFERENCE_FONT_WEIGHT,
  REFERENCE_GRID,
} from './reference';

describe('common: base64', () => {
  it('decodes padded and unpadded input', () => {
    expect([...decodeBase64('TWFu')]).toEqual([77, 97, 110]);
    expect([...decodeBase64('TWE=')]).toEqual([77, 97]);
    expect([...decodeBase64('TQ==')]).toEqual([77]);
    expect(decodeBase64('').length).toBe(0);
  });
});

describe('common: colour ramps', () => {
  it('interpolates between stops and holds the ends', () => {
    const lut = buildColorLut([
      [0, 0, 0, 0],
      [0.5, 100, 50, 0],
      [1, 200, 250, 255],
    ]);
    expect(lut.length).toBe(768);
    expect([...lut.slice(0, 3)]).toEqual([0, 0, 0]);
    expect([...lut.slice(255 * 3)]).toEqual([200, 250, 255]);
    const mid = 128 * 3;
    expect(lut[mid]).toBeGreaterThanOrEqual(99);
    expect(lut[mid]).toBeLessThanOrEqual(102);
  });
});

describe('common: easing and ramps of time', () => {
  it('chase moves towards the goal without overshoot and is the identity at dt 0', () => {
    expect(chase(0, 1, 0.5, 0)).toBe(0);
    const a = chase(0, 1, 0.5, 0.1);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(1);
    expect(chase(0, 1, 0.5, 100)).toBeCloseTo(1, 6);
  });

  it('through is linear between the points and held outside them', () => {
    const pts: [number, number][] = [
      [1, 0],
      [3, 10],
    ];
    expect(through(0, pts)).toBe(0);
    expect(through(2, pts)).toBe(5);
    expect(through(9, pts)).toBe(10);
  });
});

describe('common: lattice noise', () => {
  it('is in 0..1, seeded, and tiles with the lattice size', () => {
    const a = buildLattice(7, 3, 32);
    const b = buildLattice(8, 3, 32);
    expect(a.length).toBe(32 * 32);
    let differs = false;
    for (let i = 0; i < 200; i++) {
      const x = i * 0.37;
      const y = i * 0.11;
      const v = lattice(a, 32, x, y);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      expect(lattice(a, 32, x + 32, y + 64)).toBeCloseTo(v, 6);
      if (lattice(b, 32, x, y) !== v) differs = true;
    }
    expect(differs).toBe(true);
  });
});

describe('common: glyph ramps', () => {
  const chars = [' ', '.', ':', '+', '#', '@'];
  const coverage = [0, 0.05, 0.1, 0.2, 0.3, 0.4];

  it('builds a monotone lookup that never uses the empty cell above 0', () => {
    const lut = new Uint16Array(256);
    const step = buildRampLut('test', lut, ['.', ':', '+', '#', '@'], chars, coverage);
    expect(step).toBeCloseTo(1 / 4, 10);
    expect(lut[0]).toBe(0);
    let last = 0;
    for (let k = 1; k < lut.length; k++) {
      expect(lut[k]).toBeGreaterThan(0);
      expect(coverage[lut[k] as number] as number).toBeGreaterThanOrEqual(last);
      last = coverage[lut[k] as number] as number;
    }
    expect(lut[255]).toBe(5);
  });

  it('rejects a ramp the charset cannot serve', () => {
    expect(() => buildRampLut('test', new Uint16Array(8), ['q', 'w'], chars, coverage)).toThrow(
      /lacks the ramp glyphs/,
    );
    expect(() => checkRampShape('test', chars, [0])).toThrow(/no glyph coverage/);
    expect(() => checkRampShape('test', chars, coverage.slice(1))).toThrow(/coverage values/);
    expect(() => checkCoverageFinite('test', [0, NaN])).toThrow(/not a finite number/);
  });

  it('compares coverage as 32-bit floats, so doubles from a host do not force a rebuild', () => {
    const doubles = [0, 0.1, 0.2, 0.3, 0.7, 1 / 3];
    const stored = Float32Array.from(doubles);
    expect(stored[1]).not.toBe(doubles[1]);
    expect(coverageMatches(stored, doubles)).toBe(true);
    expect(coverageMatches(stored, [...doubles.slice(0, 5), 0.34])).toBe(false);
    expect(coverageMatches(stored, doubles.slice(1))).toBe(false);
  });
});

describe('common: reference surface', () => {
  it('matches the eye constants it was copied from', () => {
    expect(REFERENCE_GRID).toEqual(eye.GRID);
    expect(REFERENCE_CELL_ASPECT).toBe(eye.CELL_ASPECT);
    expect(REFERENCE_FONT_WEIGHT).toBe(eye.FONT_WEIGHT);
    expect([...REFERENCE_BACKGROUND]).toEqual([...eye.BACKGROUND_RGB]);
    expect(DEFAULT_SPLIT_CELLS).toBe(eye.DEFAULT_SPLIT_CELLS);
  });
});

describe('themes keep their lookups when the host hands over equal coverage in a new array', () => {
  const cases: [string, ThemeDefinition<unknown>, string][] = [
    ['signal', signalTheme, 'lut'],
    ['rain', rainTheme, 'lutG'],
    ['swarm', swarmTheme, 'lut'],
  ];
  for (const [name, theme, field] of cases) {
    it(name, () => {
      const r = createThemeRunner(theme, 1);
      r.advance(0.5, NEUTRAL_INPUT);
      const surface = makeSurface(theme);
      r.render(surface, makeEffects());
      const tables = (r.state as { tables: Record<string, Uint16Array> | null }).tables;
      const lut = tables?.[field] as Uint16Array;
      lut[7] = 4321;
      // A host that re-derives the numbers every frame: new array objects, same values.
      const copy: ThemeSurface = {
        ...surface,
        chars: Object.freeze([...surface.chars]),
        coverage: Object.freeze(Array.from(surface.coverage, (v) => v)),
      };
      r.render(copy, makeEffects());
      expect(lut[7]).toBe(4321);
      // A real change of the ramp does rebuild it.
      const denser: ThemeSurface = {
        ...surface,
        coverage: Object.freeze(surface.coverage.map((v, i) => (i === 0 ? v : v * 0.5 + 0.01))),
      };
      r.render(denser, makeEffects());
      expect(lut[7]).not.toBe(4321);
    });
  }
});
