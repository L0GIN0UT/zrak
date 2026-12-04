import { describe, expect, it } from 'vitest';
import { FrameWindow } from './stats';

describe('FrameWindow', () => {
  it('reports zeros with fewer than two frames', () => {
    const w = new FrameWindow(1000);
    expect(w.summary().fps).toBe(0);
    w.push(0);
    expect(w.summary().fps).toBe(0);
  });

  it('computes fps and 1 % low for a steady 60 Hz stream with one hitch', () => {
    const w = new FrameWindow(5000);
    let t = 0;
    for (let i = 0; i < 100; i++) {
      w.push(t);
      t += i === 50 ? 50 : 1000 / 60;
    }
    const s = w.summary();
    expect(s.worstMs).toBeCloseTo(50, 5);
    expect(s.low1).toBeCloseTo(20, 5);
    expect(s.fps).toBeGreaterThan(55);
    expect(s.fps).toBeLessThan(60);
  });

  it('drops frames older than the window', () => {
    const w = new FrameWindow(100);
    for (let t = 0; t <= 1000; t += 10) w.push(t);
    expect(w.summary().fps).toBeCloseTo(100, 5);
  });

  it('forgets everything on reset so a pause is not counted as a slow frame', () => {
    const w = new FrameWindow(5000);
    for (let t = 0; t <= 100; t += 10) w.push(t);
    w.reset();
    w.push(4000);
    w.push(4010);
    expect(w.summary().worstMs).toBeCloseTo(10, 5);
  });
});
