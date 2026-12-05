import { describe, expect, it } from 'vitest';
import { DEADLINES_MS, Watchdog } from './watchdog';

describe('the watchdog', () => {
  it('says nothing while nothing is awaited', () => {
    expect(new Watchdog().expired(1e9)).toBeNull();
  });
  it('lets a frame take its 250 ms and not a moment more', () => {
    const w = new Watchdog();
    w.arm('frame', 1000);
    expect(w.expired(1000 + DEADLINES_MS.frame)).toBeNull();
    expect(w.expired(1000 + DEADLINES_MS.frame + 1)).toBe('frame');
  });
  it('gives the start three seconds', () => {
    const w = new Watchdog();
    w.arm('create', 0);
    expect(w.expired(2999)).toBeNull();
    expect(w.expired(3001)).toBe('create');
  });
  it('is quiet again once the answer came, and re-arms from the new time', () => {
    const w = new Watchdog();
    w.arm('frame', 0);
    w.disarm();
    expect(w.expired(10_000)).toBeNull();
    expect(w.waiting).toBeNull();
    w.arm('frame', 10_000);
    expect(w.waiting).toBe('frame');
    expect(w.expired(10_100)).toBeNull();
  });
});
