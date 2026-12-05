import { glitchBurst } from '@asci/engine';
import { describe, expect, it } from 'vitest';
import { OPEN_GATE } from './input';
import type { ReactionLink, SourceId, TargetId } from './model/reactions';
import { OwnReactions, gradeColor } from './own-reactions';

const idle = { pointerX: 0, pointerY: 0, clicks: 0, audioLevel: 0, typingRate: 0 };
const link = (
  source: SourceId,
  target: TargetId,
  amount = 1,
  id = `${source}-${target}`,
): ReactionLink => ({ id, source, target, amount, smooth: 0, enabled: true });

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

  it('the default list reproduces the former fixed mapping', () => {
    // Same numbers as before the links: gamma = 0.5 x level, scan = 0.7 x typing, night = 1 - day,
    // the shift follows the cursor, a click gives exactly the engine's burst.
    const r = new OwnReactions();
    r.tick(0, idle);
    let t = r.tick(0.1, { ...idle, audioLevel: 0.6, typingRate: 0.5, dayPhase: 0.5 });
    expect(t.gammaAdd).toBeCloseTo(0.3);
    expect(r.effects.scan).toBeCloseTo(0.35);
    expect(t.night).toBeCloseTo(0);
    for (let i = 2; i < 200; i++) t = r.tick(i * 0.05, { ...idle, pointerX: 0.5, pointerY: -0.25 });
    expect(t.shiftX).toBe(0.5);
    expect(t.shiftY).toBe(-0.25);
    const c = new OwnReactions();
    c.tick(0, idle);
    c.tick(1, { ...idle, clicks: 1 });
    for (const dt of [0.1, 0.2, 0.5, 0.69, 0.8]) {
      c.tick(1 + dt, { ...idle, clicks: 1 });
      const ref = glitchBurst(1 + dt, { start: 1, duration: 0.7, strength: 1 });
      expect(c.effects.tear).toBeCloseTo(ref.tear, 6);
      expect(c.effects.split).toBeCloseTo(ref.split, 6);
      expect(c.effects.scan).toBeCloseTo(ref.scan, 6);
    }
  });

  it('no links give the plain picture whatever the input', () => {
    const r = new OwnReactions([]);
    for (let i = 0; i < 20; i++) {
      const t = r.tick(i / 30, {
        pointerX: 1,
        pointerY: -1,
        clicks: i > 5 ? 3 : 0,
        audioLevel: 1,
        typingRate: 1,
        dayPhase: 0,
      });
      expect(t).toEqual({
        shiftX: 0,
        shiftY: 0,
        zoom: 0,
        gammaAdd: 0,
        detailAdd: 0,
        night: 0,
        densityStep: 0,
      });
      expect(r.effects.tear + r.effects.split + r.effects.scan).toBe(0);
    }
  });

  it('a link follows its band; with no spectrum the bands fall back to the level', () => {
    const bands = new Float32Array(32);
    bands.fill(0.5, 0, 8); // bass only
    const bass = new OwnReactions([link('bass', 'brightness')]);
    const treble = new OwnReactions([link('treble', 'brightness')]);
    expect(bass.tick(0, { ...idle, audioBands: bands }).gammaAdd).toBeGreaterThan(0.3);
    expect(treble.tick(0, { ...idle, audioBands: bands }).gammaAdd).toBe(0);
    const level = new OwnReactions([link('treble', 'brightness')]);
    expect(level.tick(0, { ...idle, audioLevel: 1 }).gammaAdd).toBeCloseTo(0.5);
  });

  it('a closed global switch silences the links of that source, inverted ones included', () => {
    const r = new OwnReactions([link('sound', 'brightness', -1)]);
    expect(r.tick(0, idle).gammaAdd).toBeCloseTo(0.5); // quiet + inverted = bright
    const off = new OwnReactions([link('sound', 'brightness', -1)]);
    expect(off.tick(0, idle, { ...OPEN_GATE, audio: false }).gammaAdd).toBe(0);
    expect(off.sources.sound).toBeNull();
  });

  it('density, zoom and detail come out of their links', () => {
    const r = new OwnReactions([
      link('typing', 'density', 1, 'a'),
      link('typing', 'zoom', 1, 'b'),
      link('typing', 'detail', 1, 'c'),
    ]);
    const t = r.tick(0, { ...idle, typingRate: 1 });
    expect(t.densityStep).toBe(2);
    expect(t.zoom).toBe(1);
    expect(t.detailAdd).toBeCloseTo(0.5);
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
