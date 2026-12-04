import { describe, expect, it } from 'vitest';
import { FrameStats } from './stats';

describe('FrameStats', () => {
  it('reports average and worst frame time inside the window only', () => {
    const s = new FrameStats(2000, 64);
    s.push(0, 100); // outside the window at t = 2500
    s.push(1000, 10);
    s.push(2000, 30);
    const r = s.summary(2500);
    expect(r.frames).toBe(2);
    expect(r.avgMs).toBe(20);
    expect(r.worstMs).toBe(30);
    expect(r.fps).toBe(50);
  });

  it('survives ring wrap-around', () => {
    const s = new FrameStats(1_000_000, 4);
    for (let i = 0; i < 10; i++) s.push(i, i);
    const r = s.summary(10);
    expect(r.frames).toBe(4);
    expect(r.worstMs).toBe(9);
  });

  it('returns zeros when empty', () => {
    expect(new FrameStats().summary(0)).toEqual({ fps: 0, avgMs: 0, worstMs: 0, frames: 0 });
  });
});
