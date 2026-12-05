import { describe, expect, it } from 'vitest';
import { daylight, isNight } from './daylight';

const h = (hours: number): number => hours / 24;

describe('daylight', () => {
  it('is dark at night and bright at noon', () => {
    expect(daylight(0)).toBe(0);
    expect(daylight(h(3))).toBe(0);
    expect(daylight(h(23))).toBe(0);
    expect(daylight(0.5)).toBe(1);
    expect(daylight(h(14))).toBe(1);
  });

  it('rises through dawn (6-8 h) and falls through dusk (18-21 h)', () => {
    expect(daylight(h(7))).toBeCloseTo(0.5, 6);
    expect(daylight(h(19.5))).toBeCloseTo(0.5, 6);
    expect(daylight(h(6.5))).toBeLessThan(daylight(h(7.5)));
    expect(daylight(h(18.5))).toBeGreaterThan(daylight(h(20.5)));
  });

  it('stays in 0..1, is smooth (no jumps) and wraps around the day', () => {
    let prev = daylight(0);
    for (let i = 1; i <= 2400; i += 1) {
      const v = daylight(i / 2400);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      expect(Math.abs(v - prev)).toBeLessThan(0.01);
      prev = v;
    }
    expect(daylight(1.5)).toBeCloseTo(daylight(0.5), 9);
    expect(daylight(-0.25)).toBeCloseTo(daylight(0.75), 9);
  });

  it('treats non-finite input as noon', () => {
    expect(daylight(Number.NaN)).toBe(1);
    expect(daylight(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('isNight follows daylight', () => {
    expect(isNight(0)).toBe(true);
    expect(isNight(h(5))).toBe(true);
    expect(isNight(0.5)).toBe(false);
    expect(isNight(h(19.5))).toBe(false);
    expect(isNight(h(22))).toBe(true);
  });
});
