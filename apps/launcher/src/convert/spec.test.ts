import { describe, expect, it } from 'vitest';
import { exactFps, frameCount, normalizeSize, parseBackendError } from './spec';
import { ProgressMeter } from './progress';

describe('frame count and size rules', () => {
  it('counts round((end - start) * fps) with a floor of one', () => {
    expect(frameCount(0, 10, 30)).toBe(300);
    expect(frameCount(2.5, 7.5, 24)).toBe(120);
    expect(frameCount(0, 10.01, 29.97)).toBe(300);
    expect(frameCount(1, 1, 30)).toBe(1);
    expect(frameCount(0, Number.NaN, 30)).toBe(1);
  });

  it('maps NTSC rates to fractions', () => {
    expect(exactFps(29.97)).toEqual({ num: 30000, den: 1001 });
    expect(exactFps(25)).toEqual({ num: 25, den: 1 });
  });

  it('cuts an odd MP4 size by one pixel and leaves other formats alone', () => {
    expect(normalizeSize('mp4', 1081, 1919)).toEqual({ width: 1080, height: 1918 });
    expect(normalizeSize('mp4', 1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(normalizeSize('gif', 1081, 1919)).toEqual({ width: 1081, height: 1919 });
    expect(normalizeSize('prores4444', 1081, 1919)).toEqual({ width: 1081, height: 1919 });
  });

  it('splits "code: text" errors and keeps unknown text as internal', () => {
    const e = parseBackendError('no-video: the file has no video');
    expect(e.code).toBe('no-video');
    expect(e.message).toBe('the file has no video');
    expect(parseBackendError('something odd').code).toBe('internal');
  });
});

describe('ProgressMeter', () => {
  it('measures speed over a recent window and estimates the time left', () => {
    const m = new ProgressMeter(300, 3000);
    m.update(0, 0, 0);
    const p = m.update(60, 1000, 2000); // 30 fps
    expect(p.fps).toBeCloseTo(30, 5);
    expect(p.etaSec).toBeCloseTo(8, 5);
    expect(p.frames).toBe(300);
  });

  it('follows a slow-down instead of averaging it away', () => {
    const m = new ProgressMeter(1000, 2000);
    m.update(0, 0, 0);
    m.update(600, 0, 10_000); // fast start: 60 fps
    const p = m.update(620, 0, 12_000); // then 10 fps for 2 s
    expect(p.fps).toBeLessThan(15);
  });

  it('has no estimate before there is a speed, and none at the end', () => {
    const m = new ProgressMeter(10);
    expect(m.update(0, 0, 0).etaSec).toBe(0);
    m.update(5, 0, 100);
    expect(m.update(10, 0, 200).etaSec).toBe(0);
  });
});
