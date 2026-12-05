import { describe, expect, it } from 'vitest';
import { withMood } from '../common/mood';
import { EYE_SCRIPTS } from '../eye/scripts';
import { eyeTheme } from '../eye';
import { createThemeRunner, runScript } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { eyePhotoTheme, EYE_PHOTO_SCRIPTS } from './index';
import type { ThemeDefinition } from '../types';

const cases: [string, ThemeDefinition<never>, number][] = [
  ['eye', eyeTheme as ThemeDefinition<never>, 3],
  ['eye-photo', eyePhotoTheme as ThemeDefinition<never>, 3],
];

function mean(theme: ThemeDefinition<never>, script: string, t: number) {
  const surface = makeSurface(theme);
  runScript(theme, 1, EYE_PHOTO_SCRIPTS[script] ?? EYE_SCRIPTS[script]!, t).render(
    surface,
    makeEffects(),
  );
  let r = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < surface.glyphs.length; i++) {
    if (surface.glyphs[i] === 0) continue;
    r += surface.colors[i * 3] as number;
    b += surface.colors[i * 3 + 2] as number;
    n++;
  }
  return { r: r / n, b: b / n, n };
}

describe.each(cases)('%s: time of day and load', (_id, theme, t) => {
  it('declares the two reactions', () => {
    expect(theme.reacts).toContain('time');
    expect(theme.reacts).toContain('load');
  });

  it('absent inputs equal a script that sets neither (byte identity)', () => {
    const a = makeSurface(theme);
    const b = makeSurface(theme);
    runScript(theme, 1, EYE_SCRIPTS.rest!, t).render(a, makeEffects());
    runScript(theme, 1, withMood(EYE_SCRIPTS.rest!, {}), t).render(b, makeEffects());
    expect(Array.from(a.colors)).toEqual(Array.from(b.colors));
    expect(Array.from(a.glyphs)).toEqual(Array.from(b.glyphs));
  });

  it('night is dimmer and colder than the day; dusk is warmer', () => {
    const day = mean(theme, 'rest', 12);
    const night = mean(theme, 'night', 12);
    const dusk = mean(theme, 'dusk', 12);
    expect(night.r).toBeLessThan(day.r * 0.9);
    expect(night.b / night.r).toBeGreaterThan(day.b / day.r);
    expect(dusk.r / Math.max(1, dusk.b)).toBeGreaterThan(day.r / Math.max(1, day.b));
  });

  it('the load never changes the layout, only tint and tremor, and eases in over time', () => {
    const calm = mean(theme, 'rest', 12);
    const loaded = mean(theme, 'load-high', 12);
    expect(loaded.r / loaded.b).toBeGreaterThanOrEqual(calm.r / calm.b - 1e-9);
    const early = mean(theme, 'load-high', 0.2);
    const first = mean(theme, 'rest', 0.2);
    expect(early.r).toBeCloseTo(first.r, 0);
  });

  it('a high load makes the pupil tremble; no load, no tremor', () => {
    const sizes = (script: string): Set<number> => {
      const out = new Set<number>();
      const runner = createThemeRunner(theme, 1);
      const surface = makeSurface(theme);
      const fx = makeEffects();
      const sc = EYE_SCRIPTS[script]!;
      for (let k = 1; k <= 1800; k++) {
        runner.advance(k / 60 + 0, sc(k / 60));
        if (k > 1500 && k % 3 === 0) {
          runner.render(surface, fx);
          let n = 0;
          for (let i = 0; i < surface.glyphs.length; i++) if (surface.glyphs[i] === 0) n++;
          out.add(n);
        }
      }
      return out;
    };
    expect(sizes('load-high').size).toBeGreaterThan(sizes('rest').size);
  });
});

describe('eye-photo: ambient glitch rate under load', () => {
  const events = (script: string): number => {
    const runner = createThemeRunner(eyePhotoTheme, 7);
    const sc = EYE_PHOTO_SCRIPTS[script]!;
    let n = 0;
    let prev = 0;
    for (let k = 1; k <= 60 * 120; k++) {
      runner.advance(k / 60, sc(k / 60));
      const now = runner.state.ambient.count;
      n += now - prev;
      prev = now;
    }
    return n;
  };
  it('full load starts clearly more events than idle, never all the time', () => {
    const idle = events('idle');
    const loaded = events('load-high');
    expect(loaded).toBeGreaterThan(idle * 1.2);
    expect(loaded).toBeLessThan(idle * 2.2);
  });
});
