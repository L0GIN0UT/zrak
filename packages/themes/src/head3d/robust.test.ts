import { describe, expect, it } from 'vitest';
import { createThemeRunner, runScript } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript, type ThemeInput } from '../types';
import { measureHeapPerFrame } from '../common/heap.testing';
import { skullTheme, SKULL_SCRIPTS } from '../skull';
import { statueTheme, STATUE_SCRIPTS } from '../statue';
import { ensureLut, buildCache } from './render';
import { createHead } from './state';

const THEMES_UNDER_TEST = [
  { name: 'statue', theme: statueTheme, scripts: STATUE_SCRIPTS },
  { name: 'skull', theme: skullTheme, scripts: SKULL_SCRIPTS },
] as const;

const finite = (a: ArrayLike<number>): boolean => {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false;
  return true;
};

describe.each(THEMES_UNDER_TEST)('$name robustness', ({ theme, scripts }) => {
  const frame = (
    r: ReturnType<typeof createThemeRunner>,
    grid?: { cols: number; rows: number },
  ) => {
    const surface = makeSurface(theme, grid);
    r.render(surface, makeEffects());
    return surface;
  };

  it('survives hostile pointer, clicks, bands and dt = 0', () => {
    const r = createThemeRunner(theme, 5);
    const hostile: ThemeInput[] = [
      { ...NEUTRAL_INPUT, pointerX: Number.NaN, pointerY: Number.NEGATIVE_INFINITY },
      { ...NEUTRAL_INPUT, clicks: 50 },
      { ...NEUTRAL_INPUT, clicks: Number.NaN },
      { ...NEUTRAL_INPUT, clicks: -3 },
      { ...NEUTRAL_INPUT, clicks: 1e9 },
      { ...NEUTRAL_INPUT, audioBands: [Number.NaN, 1, 2], audioLevel: Number.POSITIVE_INFINITY },
      { ...NEUTRAL_INPUT, audioBands: [] },
    ];
    let t = 0;
    for (const input of hostile) {
      t += 0.2;
      r.advance(t, input);
      r.advance(t, input); // zero dt
      expect(() => frame(r)).not.toThrow();
    }
    const s = frame(r);
    expect(finite(s.colors)).toBe(true);
    expect(Number.isFinite(r.state.yaw) && Number.isFinite(r.state.pitch)).toBe(true);
  });

  it('renders 0x0 and 1x1 surfaces', () => {
    const r = createThemeRunner(theme, 5);
    r.advance(0.5, NEUTRAL_INPUT);
    for (const grid of [
      { cols: 0, rows: 0 },
      { cols: 1, rows: 1 },
    ]) {
      expect(() => frame(r, grid)).not.toThrow();
    }
  });

  it('stays sane after a 24 hour time offset', () => {
    const day = 24 * 3600;
    const r = runScript(theme, 2, scripts.click as InputScript, 3);
    const a = frame(r);
    const late = createThemeRunner(theme, 2);
    late.advance(day, NEUTRAL_INPUT);
    late.advance(day + 1, { ...NEUTRAL_INPUT, clicks: 1, pointerX: 0.8, pointerY: 0.4 });
    const b = frame(late);
    expect(finite(b.colors)).toBe(true);
    expect(Number.isFinite(late.state.yaw)).toBe(true);
    expect(a.glyphs.some((g) => g !== 0)).toBe(true);
    expect(b.glyphs.some((g) => g !== 0)).toBe(true);
  });

  it('allocates (almost) nothing per rendered frame', () => {
    const r = createThemeRunner(theme, 1);
    const sc = scripts.sweep as InputScript;
    const surface = makeSurface(theme);
    const fx = makeEffects();
    let k = 0;
    const probe = measureHeapPerFrame(
      () => {
        k++;
        r.advance(k / 60, sc(k / 60));
        r.render(surface, fx);
      },
      { warmup: 400 },
    );
    if (probe === null) return; // no gc in this runtime
    expect(probe.bytesPerFrame).toBeLessThan(8 * 1024);
  }, 60000);
});

describe('independent instances', () => {
  const frames = (theme: typeof statueTheme, seed: number, script: InputScript, n: number) => {
    const r = createThemeRunner(theme, seed);
    const out: { g: Uint16Array; c: Uint8Array }[] = [];
    return {
      r,
      out,
      step: (i: number) => {
        const t = (i + 1) / 30;
        r.advance(t, script(t));
        const s = makeSurface(theme);
        r.render(s, makeEffects());
        out.push({ g: s.glyphs, c: s.colors });
      },
      n,
    };
  };

  it('two interleaved instances match their solo runs (statue, skull, mixed)', () => {
    const pairs = [
      [statueTheme, statueTheme, STATUE_SCRIPTS.click, STATUE_SCRIPTS.sweep],
      [skullTheme, skullTheme, SKULL_SCRIPTS.click, SKULL_SCRIPTS.sweep],
      [statueTheme, skullTheme, STATUE_SCRIPTS.rapid, SKULL_SCRIPTS.click],
    ] as const;
    for (const [ta, tb, sa, sb] of pairs) {
      const N = 40;
      const soloA = frames(ta, 1, sa as InputScript, N);
      const soloB = frames(tb, 2, sb as InputScript, N);
      for (let i = 0; i < N; i++) soloA.step(i);
      for (let i = 0; i < N; i++) soloB.step(i);
      const a = frames(ta, 1, sa as InputScript, N);
      const b = frames(tb, 2, sb as InputScript, N);
      for (let i = 0; i < N; i++) {
        a.step(i);
        b.step(i);
      }
      for (let i = 0; i < N; i++) {
        expect(a.out[i]?.g).toEqual(soloA.out[i]?.g);
        expect(a.out[i]?.c).toEqual(soloA.out[i]?.c);
        expect(b.out[i]?.g).toEqual(soloB.out[i]?.g);
        expect(b.out[i]?.c).toEqual(soloB.out[i]?.c);
      }
    }
  });
});

describe('ramp table', () => {
  it('is not rebuilt when the host passes doubles that Float32 rounds', () => {
    const surface = makeSurface(statueTheme);
    const s = createHead(
      // the theme's own config is reachable through a created state
      (statueTheme.create(1) as { cfg: Parameters<typeof createHead>[0] }).cfg,
      1,
    );
    const c = buildCache(
      s,
      surface.cols,
      surface.rows,
      surface.cellAspect,
      surface.coverage.length,
    );
    const cov = surface.coverage.map((v) => v + 1e-9);
    ensureLut(c, cov, surface.chars);
    const table = c.lut.slice();
    const built = c.lutBuilt;
    c.lut.fill(7); // a rebuild would overwrite this marker
    ensureLut(c, cov, surface.chars);
    expect(built).toBe(true);
    expect(c.lut.every((v) => v === 7)).toBe(true);
    expect(table.length).toBe(c.lut.length);
  });

  it('is built before the first frame', () => {
    const s = statueTheme.create(1);
    expect(s.cache).not.toBeNull();
  });
});
