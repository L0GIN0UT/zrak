import { describe, expect, it } from 'vitest';
import { previewFps } from './ui/library/preview';
import { capRenderSize } from './theme-view';

describe('preview frame cap', () => {
  it('follows the setting while watched', () => {
    expect(previewFps(undefined, true)).toBeUndefined();
    expect(previewFps(60, true)).toBe(60);
  });
  it('is at most 30 when nobody is watching', () => {
    expect(previewFps(undefined, false)).toBe(30);
    expect(previewFps(60, false)).toBe(30);
    expect(previewFps(30, false)).toBe(30);
  });
});

describe('render size cap', () => {
  it('keeps small boxes as they are at DPR 1', () => {
    expect(capRenderSize(1280, 720, 1)).toEqual({ width: 1280, height: 720 });
  });
  it('limits the device pixel ratio to 1.5', () => {
    expect(capRenderSize(1800, 1000, 2)).toEqual({ width: 1350, height: 750 });
  });
  it('limits the area and keeps the shape', () => {
    const c = capRenderSize(3840, 2160, 1);
    expect(c.width * c.height).toBeLessThanOrEqual(2_400_000 * 1.001);
    expect(c.width / c.height).toBeCloseTo(16 / 9, 1);
  });
});
