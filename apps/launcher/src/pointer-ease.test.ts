import { describe, expect, it } from 'vitest';
import {
  createPointerEase,
  resumePointerEase,
  stepPointerEase,
  type PointerEase,
} from './pointer-ease';

const DT = 1 / 60;

function run(
  s: PointerEase,
  target: { x: number; y: number } | null,
  seconds: number,
  rest = { x: 0, y: 0.05 },
): number {
  let maxDelta = 0;
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    const px = s.x;
    const py = s.y;
    stepPointerEase(s, target, rest.x, rest.y, DT);
    maxDelta = Math.max(maxDelta, Math.hypot(s.x - px, s.y - py));
  }
  return maxDelta;
}

describe('pointer ease', () => {
  it('follows a present pointer exactly once locked on', () => {
    const s = createPointerEase(0, 0);
    run(s, { x: 0.6, y: -0.3 }, 0.5);
    expect(s.tracking).toBe(true);
    expect(s.x).toBe(0.6);
    stepPointerEase(s, { x: -0.2, y: 0.4 }, 0, 0, DT);
    expect(s.x).toBe(-0.2);
  });

  it('eases in from the current value over about 150 ms, without a jump', () => {
    const s = createPointerEase(0, 0);
    const maxDelta = run(s, { x: 0.9, y: 0 }, 0.1);
    expect(maxDelta).toBeLessThan(0.5); // never the whole 0.9 at once
    expect(Math.abs(0.9 - s.x)).toBeLessThan(0.2);
    run(s, { x: 0.9, y: 0 }, 0.3);
    expect(s.x).toBe(0.9);
  });

  it('glides to rest when the pointer leaves: bounded steps, reaches rest', () => {
    const s = createPointerEase(0, 0);
    run(s, { x: 1, y: 0.8 }, 0.5);
    const maxDelta = run(s, null, 1.5, { x: 0, y: 0.05 });
    expect(maxDelta).toBeLessThan(0.12);
    expect(s.x).toBe(0);
    expect(s.y).toBe(0.05);
    expect(s.tracking).toBe(false);
  });

  it('is still on its way at 0.3 s and close at 0.9 s', () => {
    const s = createPointerEase(0, 0);
    run(s, { x: 1, y: 0 }, 0.5);
    run(s, null, 0.3);
    expect(s.x).toBeGreaterThan(0.2);
    run(s, null, 0.6);
    expect(s.x).toBeLessThan(0.05);
  });

  it('is continuous when the pointer returns mid-glide', () => {
    const s = createPointerEase(0, 0);
    run(s, { x: 1, y: 0 }, 0.5);
    run(s, null, 0.3);
    const before = s.x;
    const maxDelta = run(s, { x: 1, y: 0 }, 0.3);
    expect(maxDelta).toBeLessThan(0.25);
    expect(s.x).toBe(1);
    expect(before).toBeLessThan(1);
  });

  it('is continuous when the pointer leaves again mid-entry', () => {
    const s = createPointerEase(0, 0);
    const a = run(s, { x: 0.8, y: 0 }, 0.05);
    const mid = s.x;
    const b = run(s, null, 1.5, { x: 0, y: 0 });
    expect(Math.max(a, b)).toBeLessThan(0.3);
    expect(mid).toBeGreaterThan(0);
    expect(s.x).toBe(0);
  });

  it('eases back in after a resume instead of jumping', () => {
    const s = createPointerEase(0, 0);
    run(s, { x: 0.2, y: 0 }, 0.5);
    resumePointerEase(s);
    stepPointerEase(s, { x: -0.8, y: 0 }, 0, 0, DT);
    expect(s.x).toBeGreaterThan(-0.8);
    expect(s.x).toBeLessThan(0.2);
  });

  it('treats NaN as absent and survives a stalled frame', () => {
    const s = createPointerEase(0.5, 0);
    stepPointerEase(s, { x: Number.NaN, y: 0 }, 0, 0, DT);
    expect(Number.isFinite(s.x)).toBe(true);
    stepPointerEase(s, null, 0, 0, 5);
    expect(Number.isFinite(s.x)).toBe(true);
    expect(Math.abs(s.x)).toBeLessThanOrEqual(0.5);
  });
});
