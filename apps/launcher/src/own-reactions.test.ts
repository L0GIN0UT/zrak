import { describe, expect, it } from 'vitest';
import { OwnReactions, gradeColor } from './own-reactions';

const idle = { pointerX: 0, pointerY: 0, clicks: 0, audioLevel: 0, typingRate: 0 };

describe('own reactions', () => {
  it('a click starts a burst that recovers to a clean picture', () => {
    const r = new OwnReactions();
    r.tick(0, idle);
    r.tick(1, { ...idle, clicks: 1 });
    r.tick(1.1, { ...idle, clicks: 1 });
    expect(Math.max(r.effects.tear, r.effects.split, r.effects.scan)).toBeGreaterThan(0);
    r.tick(3, { ...idle, clicks: 1 });
    expect(r.effects.tear + r.effects.split + r.effects.scan).toBe(0);
  });

  it('clicks already counted at the start do not glitch', () => {
    const r = new OwnReactions();
    r.tick(0, { ...idle, clicks: 5 });
    expect(r.effects.tear + r.effects.split + r.effects.scan).toBe(0);
  });

  it('the shift eases towards the pointer and stays within -1..1', () => {
    const r = new OwnReactions();
    r.tick(0, idle);
    const a = r.tick(0.1, { ...idle, pointerX: 5 }).shiftX;
    const b = r.tick(0.2, { ...idle, pointerX: 5 }).shiftX;
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    expect(b).toBeLessThanOrEqual(1);
  });

  it('sound, typing and the time of day map to gamma, scan and night', () => {
    const r = new OwnReactions();
    const t = r.tick(0, { ...idle, audioLevel: 1, typingRate: 1, dayPhase: 0 });
    expect(t.gammaAdd).toBeGreaterThan(0);
    expect(r.effects.scan).toBeGreaterThan(0);
    expect(t.night).toBeCloseTo(1);
    expect(r.tick(0.1, { ...idle, dayPhase: 0.5 }).night).toBeCloseTo(0);
    expect(r.tick(0.2, idle).night).toBe(0); // reaction off: no day phase, no grade
  });

  it('the same inputs at the same times give the same output', () => {
    const run = (): number[] => {
      const r = new OwnReactions();
      const out: number[] = [];
      for (let i = 0; i < 30; i++) {
        const t = r.tick(i / 30, { ...idle, pointerX: Math.sin(i), clicks: i > 10 ? 1 : 0 });
        out.push(t.shiftX, r.effects.tear);
      }
      return out;
    };
    expect(run()).toEqual(run());
  });

  it('night dims and cools a palette, and leaves a source palette alone', () => {
    const pal = {
      mode: 'palette',
      blend: 1,
      stops: [{ at: 0, color: [200, 100, 100] as const }],
    } as const;
    const g = gradeColor(pal, 1);
    expect(g.mode === 'palette' && g.stops[0]?.color[0]).toBeLessThan(200);
    expect(g.mode === 'palette' && g.stops[0]?.color[2]).toBeGreaterThan(100);
    expect(gradeColor(pal, 0)).toBe(pal);
    const src = { mode: 'source' } as const;
    expect(gradeColor(src, 1)).toBe(src);
  });
});
