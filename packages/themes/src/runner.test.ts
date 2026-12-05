import { describe, expect, it } from 'vitest';
import {
  createThemeRunner,
  MAX_CATCH_UP_STEPS,
  MAX_SCRIPT_SECONDS,
  runScript,
  type ThemeRunner,
} from './runner';
import { eyeTheme, EYE_SCRIPTS } from './eye';
import { makeEffects, makeSurface } from './testing';
import { NEUTRAL_INPUT, type ThemeInput } from './types';

function frame(runner: ThemeRunner<unknown>) {
  const surface = makeSurface(eyeTheme);
  const fx = makeEffects();
  runner.render(surface, fx);
  return { glyphs: surface.glyphs, colors: surface.colors, fx };
}

describe('theme runner', () => {
  it('is deterministic: the same script twice gives identical buffers and effects', () => {
    for (const name of ['sweep', 'click-eye', 'poke']) {
      const a = frame(runScript(eyeTheme, 3, EYE_SCRIPTS[name]!, 2.7));
      const b = frame(runScript(eyeTheme, 3, EYE_SCRIPTS[name]!, 2.7));
      expect(a.glyphs).toEqual(b.glyphs);
      expect(a.colors).toEqual(b.colors);
      expect(a.fx).toEqual(b.fx);
    }
  });

  it('different seeds differ only in seeded texture and jitter', () => {
    const a = runScript(eyeTheme, 1, EYE_SCRIPTS.approach!, 1.8);
    const b = runScript(eyeTheme, 2, EYE_SCRIPTS.approach!, 1.8);
    // The seeds differ in the idle micro-saccades only (a fraction of a cell).
    expect(Math.abs(a.state.yaw - b.state.yaw)).toBeLessThan(0.04);
    expect(Math.abs(a.state.pitch - b.state.pitch)).toBeLessThan(0.06);
    expect(Math.abs(a.state.threat - b.state.threat)).toBeLessThan(0.05);
    expect(Math.abs(a.state.pupil - b.state.pupil)).toBeLessThan(0.05);
    const fa = frame(a);
    const fb = frame(b);
    let differing = 0;
    let maskDiffering = 0;
    for (let i = 0; i < fa.glyphs.length; i++) {
      if (fa.glyphs[i] !== fb.glyphs[i]) differing++;
      if (Boolean(fa.glyphs[i]) !== Boolean(fb.glyphs[i])) maskDiffering++;
    }
    expect(differing).toBeGreaterThan(100);
    // ... and the structure is shared: the empty/non-empty pattern (pupil, ring, lids, skin
    // patches) matches far more than chance would; only the seeded texture and dither differ.
    expect(maskDiffering).toBeLessThan(fa.glyphs.length * 0.2);
  });

  it('is invariant to how the time is sliced (one call vs many small calls)', () => {
    const input: ThemeInput = { ...NEUTRAL_INPUT, pointerX: 0.3, pointerY: -0.2 };
    const one = createThemeRunner(eyeTheme, 5);
    one.advance(1.0, input);
    const many = createThemeRunner(eyeTheme, 5);
    for (let i = 1; i <= 100; i++) many.advance(i * 0.01, input);
    expect(many.time).toBeCloseTo(one.time, 12);
    expect(many.describe()).toBe(one.describe());
    expect(frame(many).colors).toEqual(frame(one).colors);
    expect(frame(many).glyphs).toEqual(frame(one).glyphs);
  });

  it('runs whole steps only, holds the input and caps catch-up', () => {
    const r = createThemeRunner(eyeTheme, 0);
    expect(r.advance(eyeTheme.step * 0.5, NEUTRAL_INPUT)).toBe(0);
    expect(r.advance(eyeTheme.step * 3.2, NEUTRAL_INPUT)).toBe(3);
    expect(r.time).toBeCloseTo(eyeTheme.step * 3, 12);
    expect(r.advance(0, NEUTRAL_INPUT)).toBe(0); // backwards is a no-op
    expect(r.advance(1000, NEUTRAL_INPUT)).toBe(MAX_CATCH_UP_STEPS);
    expect(r.time).toBeCloseTo(1000, 6); // the stall is dropped, not replayed
    expect(r.advance(Number.NaN, NEUTRAL_INPUT)).toBe(0);
  });

  it('detects click edges from the monotonic count, ignoring a non-zero start', () => {
    const r = createThemeRunner(eyeTheme, 0);
    const at = (clicks: number): ThemeInput => ({ ...NEUTRAL_INPUT, pointerX: -1, clicks });
    r.advance(0.1, at(7)); // the first sample only primes the counter
    expect(r.state.burstCount).toBe(0);
    r.advance(0.2, at(7));
    expect(r.state.burstCount).toBe(0);
    r.advance(0.3, at(8)); // one press
    expect(r.state.burstCount).toBe(1);
    expect(r.state.phase).toBe('burst');
    r.advance(0.4, at(8)); // held: no new edge
    expect(r.state.burstCount).toBe(1);
    r.advance(1.0, at(10)); // two presses in one sample are one edge
    expect(r.state.burstCount).toBe(2);
  });

  it('two runners advanced in turn equal the same two runners advanced separately', () => {
    const inputA: ThemeInput = { ...NEUTRAL_INPUT, pointerX: 0.6, pointerY: 0.1 };
    const inputB: ThemeInput = { ...NEUTRAL_INPUT, pointerX: -0.4, pointerY: -0.5 };
    const a1 = createThemeRunner(eyeTheme, 1);
    const b1 = createThemeRunner(eyeTheme, 2);
    for (let i = 1; i <= 300; i++) {
      a1.advance(i * 0.01, inputA);
      b1.advance(i * 0.013, inputB);
    }
    const a2 = createThemeRunner(eyeTheme, 1);
    for (let i = 1; i <= 300; i++) a2.advance(i * 0.01, inputA);
    const b2 = createThemeRunner(eyeTheme, 2);
    for (let i = 1; i <= 300; i++) b2.advance(i * 0.013, inputB);
    expect(a1.describe()).toBe(a2.describe());
    expect(b1.describe()).toBe(b2.describe());
    expect(frame(a1).glyphs).toEqual(frame(a2).glyphs);
    expect(frame(b1).colors).toEqual(frame(b2).colors);
  });

  it('runScript clamps huge, negative and infinite times and treats NaN as 0', () => {
    const rest = EYE_SCRIPTS.rest!;
    const huge = runScript(eyeTheme, 1, rest, 1e9);
    expect(huge.time).toBeCloseTo(MAX_SCRIPT_SECONDS, 3);
    expect(runScript(eyeTheme, 1, rest, -5).time).toBe(0);
    expect(runScript(eyeTheme, 1, rest, Number.NaN).time).toBe(0);
    expect(runScript(eyeTheme, 1, rest, Number.NEGATIVE_INFINITY).time).toBe(0);
    expect(runScript(eyeTheme, 1, rest, Number.POSITIVE_INFINITY).time).toBeCloseTo(
      MAX_SCRIPT_SECONDS,
      3,
    );
  });
});
