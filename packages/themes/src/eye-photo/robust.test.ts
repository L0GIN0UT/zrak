import { describe, expect, it } from 'vitest';
import { describeThemeContract } from '../common/contract.testing';
import { measureHeapPerFrame } from '../common/heap.testing';
import { createThemeRunner, runScript } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { NEUTRAL_INPUT, type InputScript } from '../types';
import { EYE_PHOTO_SCRIPTS, eyePhotoTheme } from './index';

describeThemeContract({
  theme: eyePhotoTheme,
  scripts: EYE_PHOTO_SCRIPTS,
  scriptNames: ['sweep', 'click-eye'],
  clicksRegistered: (s) => s.burstCount,
  maxRenderBytes: 5 * 1024,
});

describe('eye-photo: robustness', () => {
  it('builds the tables of its own grid in create, so the first frame does not', () => {
    const r = createThemeRunner(eyePhotoTheme, 1);
    const built = r.state.tables;
    expect(built).not.toBeNull();
    r.render(makeSurface(eyePhotoTheme), makeEffects());
    expect(r.state.tables).toBe(built);
  });

  it('a zero, negative or non-finite step changes nothing', () => {
    const r = runScript(eyePhotoTheme, 1, EYE_PHOTO_SCRIPTS['typing'] as InputScript, 3);
    const before = JSON.stringify({ ...r.state, tables: null, photo: null });
    for (const dt of [0, -1 / 120, Number.NaN, Infinity, -Infinity]) {
      eyePhotoTheme.update(
        r.state,
        { ...NEUTRAL_INPUT, pointerX: 0.9, clicks: 5, audioLevel: 0.9, typingRate: 1 },
        dt,
      );
    }
    expect(JSON.stringify({ ...r.state, tables: null, photo: null })).toBe(before);
  });

  it('two eyes with different seeds and grids do not share scratch', () => {
    const grid = { cols: 84, rows: 37 };
    const a = createThemeRunner(eyePhotoTheme, 1);
    const b = createThemeRunner(eyePhotoTheme, 2);
    a.render(makeSurface(eyePhotoTheme), makeEffects());
    b.render(makeSurface(eyePhotoTheme, grid), makeEffects());
    expect(a.state.tables?.f).not.toBe(b.state.tables?.f);
    expect(a.state.tables?.w).not.toBe(b.state.tables?.w);
    expect(a.state.photo).not.toBe(b.state.photo);
  });

  it('allocates (almost) nothing per frame of a moving scene, update and render together', () => {
    const r = createThemeRunner(eyePhotoTheme, 1);
    const sc = EYE_PHOTO_SCRIPTS['sweep'] as InputScript;
    const surface = makeSurface(eyePhotoTheme);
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
