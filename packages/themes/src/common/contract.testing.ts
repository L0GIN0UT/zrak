/* eslint-disable no-restricted-imports --
   Test kit shared by the theme test files: it needs the test runner. */
import { describe, expect, it } from 'vitest';
import { createThemeRunner, type ThemeRunner } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import {
  NEUTRAL_INPUT,
  type InputScript,
  type MutableThemeSurface,
  type ThemeDefinition,
  type ThemeInput,
} from '../types';
import { getGc, measureHeapPerFrame } from './heap.testing';

/** What a theme's test file tells the shared contract about its state. */
export interface ThemeContract<S> {
  readonly theme: ThemeDefinition<S>;
  readonly scripts: Readonly<Record<string, InputScript>>;
  /** Two scripts of the theme (different seeds are used too) for the interleaving test. */
  readonly scriptNames: readonly [string, string];
  /** How many host clicks the state has acted on so far (never decreases). */
  clicksRegistered(state: S): number;
  /** Largest heap allocation per rendered frame, in bytes (the contract says zero on the steady path). */
  readonly maxRenderBytes?: number;
}

const GUARD = 64;
const GLYPH_SENTINEL = 0xfffe;
const COLOR_SENTINEL = 0xa5;

/** A surface whose buffers are longer than the grid: whatever lands past the end shows in the guard cells. */
function guardedSurface(
  theme: ThemeDefinition<unknown>,
  grid: { cols: number; rows: number },
): { surface: MutableThemeSurface; check: (label: string) => void } {
  const base = makeSurface(theme, grid);
  const n = grid.cols * grid.rows;
  const glyphs = new Uint16Array(n + GUARD).fill(GLYPH_SENTINEL);
  const colors = new Uint8Array((n + GUARD) * 3).fill(COLOR_SENTINEL);
  glyphs.fill(0, 0, n);
  colors.fill(0, 0, n * 3);
  const surface: MutableThemeSurface = { ...base, glyphs, colors };
  return {
    surface,
    check: (label) => {
      // A theme may legitimately clear a whole buffer (the guard then reads 0); anything else is a stray write.
      for (let i = n; i < n + GUARD; i++) {
        const g = glyphs[i] as number;
        expect(
          g === GLYPH_SENTINEL || g === 0,
          `${label}: glyph guard cell ${i - n} holds ${g}`,
        ).toBe(true);
      }
      for (let i = n * 3; i < (n + GUARD) * 3; i++) {
        const c = colors[i] as number;
        expect(
          c === COLOR_SENTINEL || c === 0,
          `${label}: colour guard byte ${i - n * 3} holds ${c}`,
        ).toBe(true);
      }
    },
  };
}

/** Every number reachable from `value` (typed arrays and plain objects, the render tables skipped) is finite. */
export function assertFiniteState(value: unknown, path = 'state', seen = new Set<unknown>()): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} is ${value}`).toBe(true);
    return;
  }
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (ArrayBuffer.isView(value)) {
    const a = value as unknown as ArrayLike<number>;
    for (let i = 0; i < a.length; i++) {
      if (!Number.isFinite(a[i])) expect.fail(`${path}[${i}] is ${a[i]}`);
    }
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    if (k === 'tables') continue;
    assertFiniteState(v, `${path}.${k}`, seen);
  }
}

function steps<S>(r: ThemeRunner<S>, n: number, input: ThemeInput): void {
  const step = 1 / 120;
  const from = Math.round(r.time / step);
  for (let i = 1; i <= n; i++) r.advance((from + i) * step, input);
}

const hash = (parts: ArrayLike<number>[]): number => {
  let h = 2166136261;
  for (const a of parts)
    for (let i = 0; i < a.length; i++) h = Math.imul(h ^ (a[i] as number), 16777619) >>> 0;
  return h;
};

/** The checks every theme must pass, written once; a theme's test file calls this next to its own tests. */
export function describeThemeContract<S>(c: ThemeContract<S>): void {
  const { theme } = c;
  const script = (name: string): InputScript => c.scripts[name] as InputScript;

  describe(`${theme.id}: shared contract`, () => {
    it('writes only inside the grid (guard cells past the end stay untouched)', () => {
      for (const grid of [
        { cols: 0, rows: 0 },
        { cols: 1, rows: 1 },
        { cols: 12, rows: 6 },
        { cols: 39, rows: 20 },
        { cols: 84, rows: 37 },
        { cols: 210, rows: 93 },
        theme.grid,
      ]) {
        for (const name of c.scriptNames) {
          const r = createThemeRunner(theme, 3);
          for (let i = 1; i <= 240; i++) r.advance(i / 120, script(name)(i / 120));
          const { surface, check } = guardedSurface(theme, grid);
          const fx = makeEffects();
          r.render(surface, fx);
          r.render(surface, fx);
          check(`${grid.cols}x${grid.rows} ${name}`);
          for (let i = 0; i < grid.cols * grid.rows; i++) {
            expect(surface.glyphs[i] as number).toBeLessThan(surface.chars.length);
          }
        }
      }
    });

    it('draws a 0 x 0 and a 1 x 1 surface without throwing', () => {
      const r = createThemeRunner(theme, 1);
      steps(r, 60, NEUTRAL_INPUT);
      for (const grid of [
        { cols: 0, rows: 0 },
        { cols: 1, rows: 1 },
        { cols: 1, rows: 40 },
        { cols: 60, rows: 1 },
      ]) {
        expect(() => r.render(makeSurface(theme, grid), makeEffects())).not.toThrow();
      }
    });

    it('survives hostile input: NaN, backwards clicks, band arrays of any length', () => {
      const r = createThemeRunner(theme, 2);
      const bands = (n: number, v: number): number[] => Array.from({ length: n }, () => v);
      const hostile: ThemeInput[] = [
        { ...NEUTRAL_INPUT, clicks: NaN, pointerX: NaN, pointerY: NaN, audioLevel: NaN },
        { ...NEUTRAL_INPUT, clicks: 100, audioBands: [] },
        { ...NEUTRAL_INPUT, clicks: 0, audioBands: bands(5, NaN), typingRate: NaN },
        { ...NEUTRAL_INPUT, clicks: 1e9, audioBands: bands(100, NaN), pointerX: Infinity },
        { ...NEUTRAL_INPUT, clicks: -5, audioBands: bands(100, 7), pointerY: -Infinity },
        { ...NEUTRAL_INPUT, clicks: Infinity, audioBands: bands(5, -3), audioLevel: 9 },
        { ...NEUTRAL_INPUT, clicks: 2, audioBands: bands(32, NaN), typingRate: 1e9 },
      ];
      for (const input of hostile) {
        steps(r, 30, input);
        const surface = makeSurface(theme);
        r.render(surface, makeEffects());
        for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
        assertFiniteState(r.state);
      }
      expect(r.describe()).not.toMatch(/NaN|Infinity/);
    });

    it('ignores a zero, negative or NaN step', () => {
      const state = theme.create(1);
      const input = { ...NEUTRAL_INPUT, pointerX: 0.3, typingRate: 0.5, audioLevel: 0.4 };
      for (let i = 0; i < 30; i++) theme.update(state, input, theme.step);
      for (const dt of [0, -0.01, NaN, 0]) theme.update(state, input, dt);
      for (let i = 0; i < 30; i++) theme.update(state, input, theme.step);
      assertFiniteState(state);
      const surface = makeSurface(theme);
      theme.render(state, surface, makeEffects());
      expect(surface.glyphs.some((g) => g > 0)).toBe(true);
    });

    it('registers clicks after a NaN first frame, a backwards counter and a huge jump', () => {
      const run = (counts: number[]): number[] => {
        const r = createThemeRunner(theme, 4);
        const seen: number[] = [];
        for (const clicks of counts) {
          steps(r, 150, { ...NEUTRAL_INPUT, clicks });
          seen.push(c.clicksRegistered(r.state));
        }
        return seen;
      };
      // NaN on the first frame must not poison the counter.
      const nan = run([NaN, NaN, 0, 1]);
      expect(nan[2]).toBe(0);
      expect(nan[3]).toBe(1);
      // A host that restarts its counter (100 -> 0): the next click still counts.
      const back = run([100, 100, 0, 0, 1]);
      expect(back[3]).toBe(0);
      expect(back[4]).toBe(1);
      // A jump to 1e9 is one click; after a reset the following click is not lost.
      const jump = run([0, 1e9, 1e9, 0, 1]);
      expect(jump[2]).toBe(1);
      expect(jump[4]).toBeGreaterThan(jump[3] as number);
    });

    it('two instances advanced alternately draw the same frames as when run alone', () => {
      const [nameA, nameB] = c.scriptNames;
      const gridB = { cols: 84, rows: 37 };
      const frames = (
        r: ThemeRunner<S>,
        name: string,
        grid: { cols: number; rows: number },
        k: number,
      ) => {
        r.advance(k * 0.05, script(name)(k * 0.05));
        const surface = makeSurface(theme, grid);
        const fx = makeEffects();
        r.render(surface, fx);
        return hash([
          surface.glyphs,
          surface.colors,
          [fx.tear, fx.split, fx.scan, fx.seed, fx.splitCells],
        ]);
      };
      const solo = (seed: number, name: string, grid: { cols: number; rows: number }) => {
        const r = createThemeRunner(theme, seed);
        return Array.from({ length: 40 }, (_, k) => frames(r, name, grid, k + 1));
      };
      const aSolo = solo(1, nameA, theme.grid);
      const bSolo = solo(2, nameB, gridB);
      const a = createThemeRunner(theme, 1);
      const b = createThemeRunner(theme, 2);
      const aMix: number[] = [];
      const bMix: number[] = [];
      for (let k = 1; k <= 40; k++) {
        aMix.push(frames(a, nameA, theme.grid, k));
        bMix.push(frames(b, nameB, gridB, k));
      }
      expect(aMix).toEqual(aSolo);
      expect(bMix).toEqual(bSolo);
    });

    it('still renders finite output after a 24 hour time offset', () => {
      const r = createThemeRunner(theme, 5);
      (r.state as { time: number }).time = 86_400;
      for (const name of c.scriptNames) {
        for (let i = 1; i <= 240; i++) r.advance(i / 120, script(name)(i / 120));
        const surface = makeSurface(theme);
        const fx = makeEffects();
        r.render(surface, fx);
        for (const g of surface.glyphs) expect(g).toBeLessThan(surface.chars.length);
        expect(surface.glyphs.some((g) => g > 0)).toBe(true);
        expect(Number.isFinite(fx.tear + fx.split + fx.scan + fx.seed + fx.splitCells)).toBe(true);
        assertFiniteState(r.state);
      }
    });

    it('a render does not allocate (heap bytes per frame after a collection)', (ctx) => {
      if (!getGc()) ctx.skip();
      const r = createThemeRunner(theme, 1);
      const name = c.scriptNames[0];
      for (let i = 1; i <= 360; i++) r.advance(i / 120, script(name)(i / 120));
      const surface = makeSurface(theme);
      const fx = makeEffects();
      const probe = measureHeapPerFrame(() => r.render(surface, fx), { frames: 8, tries: 400 });
      if (!probe) ctx.skip();
      expect(probe!.bytesPerFrame).toBeLessThan(c.maxRenderBytes ?? 8192);
    });
  });
}
