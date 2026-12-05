import { describe, expect, it } from 'vitest';
import { describeThemeContract } from '../common/contract.testing';
import { measureHeapPerFrame } from '../common/heap.testing';
import { createThemeRunner, runScript } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript } from '../types';
import { EYE_SCRIPTS, eyeTheme } from './index';

describeThemeContract({
  theme: eyeTheme,
  scripts: EYE_SCRIPTS,
  scriptNames: ['sweep', 'click-eye'],
  clicksRegistered: (s) => s.burstCount,
  maxRenderBytes: 5 * 1024,
});

describe('eye: robustness', () => {
  it('builds the tables of its own grid in create, so the first frame does not', () => {
    const r = createThemeRunner(eyeTheme, 1);
    const built = r.state.tables;
    expect(built).not.toBeNull();
    r.render(makeSurface(eyeTheme), makeEffects());
    expect(r.state.tables).toBe(built);
  });

  it('a zero, negative or non-finite step changes nothing', () => {
    const r = runScript(eyeTheme, 1, EYE_SCRIPTS['approach'] as InputScript, 1.2);
    const before = JSON.stringify({ ...r.state, tables: null });
    for (const dt of [0, -1 / 120, Number.NaN, Infinity, -Infinity]) {
      eyeTheme.update(r.state, { ...NEUTRAL_INPUT, pointerX: 0.9, clicks: 5 }, dt);
    }
    expect(JSON.stringify({ ...r.state, tables: null })).toBe(before);
  });

  it('two eyes with different seeds and grids do not share scratch', () => {
    const grid = { cols: 84, rows: 37 };
    const a = createThemeRunner(eyeTheme, 1);
    const b = createThemeRunner(eyeTheme, 2);
    const sa = makeSurface(eyeTheme);
    const sb = makeSurface(eyeTheme, grid);
    a.render(sa, makeEffects());
    b.render(sb, makeEffects());
    const ta = a.state.tables;
    const tb = b.state.tables;
    expect(ta).not.toBe(tb);
    expect(ta?.f).not.toBe(tb?.f);
    expect(ta?.w).not.toBe(tb?.w);
    expect(ta?.upNow).not.toBe(tb?.upNow);
  });

  it('allocates (almost) nothing per frame of a moving scene, update and render together', () => {
    const r = createThemeRunner(eyeTheme, 1);
    const sc = EYE_SCRIPTS['sweep'] as InputScript;
    const surface = makeSurface(eyeTheme);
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
