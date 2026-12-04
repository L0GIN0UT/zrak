import { describe, expect, it, vi } from 'vitest';
import {
  ClickCounter,
  PointerInput,
  PollLoop,
  ThemeClock,
  mapPointer,
  type GridRect,
} from './input';

const client = { x: 100, y: 50, width: 1000, height: 600 };
const full: GridRect = { originX: 0, originY: 0, width: 1000, height: 600 };
const canvas = { width: 1000, height: 600 };
const at = (x: number, y: number, c: typeof client | null = client) => ({ x, y, client: c });

describe('mapPointer', () => {
  it('maps the grid centre to (0, 0)', () => {
    expect(mapPointer(at(600, 350), canvas, full)).toEqual({ x: 0, y: 0 });
  });

  it('maps the corners to +-1', () => {
    expect(mapPointer(at(100, 50), canvas, full)).toEqual({ x: -1, y: -1 });
    expect(mapPointer(at(1100, 650), canvas, full)).toEqual({ x: 1, y: 1 });
  });

  it('keeps going beyond +-1 outside the window, also on a monitor to the left (negative coords)', () => {
    expect(mapPointer(at(1600, 350), canvas, full)?.x).toBeCloseTo(2, 9);
    expect(mapPointer(at(-900, 350), canvas, full)?.x).toBeCloseTo(-3, 9);
    expect(mapPointer(at(600, -250), canvas, full)?.y).toBeCloseTo(-2, 9);
  });

  it('measures against the letterboxed grid rectangle, not the canvas', () => {
    // 1000x600 canvas, grid 800x600 centred: 100 px bars left and right.
    const grid: GridRect = { originX: 100, originY: 0, width: 800, height: 600 };
    expect(mapPointer(at(200, 350), canvas, grid)).toEqual({ x: -1, y: 0 });
    expect(mapPointer(at(1000, 350), canvas, grid)).toEqual({ x: 1, y: 0 });
    expect(mapPointer(at(150, 350), canvas, grid)?.x).toBeCloseTo(-1.125, 9); // inside the bar
    // a grid with bars above and below
    const tall: GridRect = { originX: 0, originY: 100, width: 1000, height: 400 };
    expect(mapPointer(at(600, 350), canvas, tall)).toEqual({ x: 0, y: 0 });
    expect(mapPointer(at(600, 150), canvas, tall)).toEqual({ x: 0, y: -1 });
  });

  it('handles a device pixel ratio other than 1 (canvas backing store scaled against the client)', () => {
    // Client reported in 1000x600 units, canvas backing store 1.5x: a cursor at the centre stays 0.
    const hi = { width: 1500, height: 900 };
    const grid: GridRect = { originX: 150, originY: 0, width: 1200, height: 900 };
    expect(mapPointer(at(600, 350), hi, grid)).toEqual({ x: 0, y: 0 });
    // 100 client px right of the centre = 150 canvas px = 0.25 of the half grid width (600)
    expect(mapPointer(at(700, 350), hi, grid)?.x).toBeCloseTo(0.25, 9);
    // And a 150 % DPI window: client area is physical (1500 wide), canvas is 1500 wide: ratio 1.
    const phys = { x: 0, y: 0, width: 1500, height: 900 };
    expect(
      mapPointer(at(1500, 900, phys), hi, { originX: 0, originY: 0, width: 1500, height: 900 }),
    ).toEqual({ x: 1, y: 1 });
  });

  it('returns null when the window cannot be placed', () => {
    expect(mapPointer(at(1, 1, null), canvas, full)).toBeNull();
    expect(mapPointer(at(1, 1, { ...client, width: 0 }), canvas, full)).toBeNull(); // minimised
    expect(mapPointer(at(1, 1), { width: 0, height: 0 }, full)).toBeNull();
    expect(mapPointer(at(1, 1), canvas, { ...full, width: 0 })).toBeNull();
  });
});

describe('ClickCounter', () => {
  it('counts one press per rising edge', () => {
    const c = new ClickCounter();
    expect([false, true, true, true, false, true, false].map((d) => c.update(d))).toEqual([
      0, 1, 1, 1, 1, 2, 2,
    ]);
    expect(c.clicks).toBe(2);
    expect(c.down).toBe(false);
  });

  it('does not count a button already held when counting starts as a release', () => {
    const c = new ClickCounter();
    expect(c.update(false)).toBe(0);
    expect(c.update(true)).toBe(1);
    expect(c.down).toBe(true);
  });
});

describe('PointerInput', () => {
  const sample = (x: number, y: number, left: boolean, c: typeof client | null = client) => ({
    x,
    y,
    left,
    right: false,
    middle: false,
    inVirtualScreen: true,
    client: c,
  });

  it('starts parked, follows the cursor and counts presses', () => {
    const p = new PointerInput({ pointerX: -1.4, pointerY: -1 });
    expect(p.input.pointerX).toBe(-1.4);
    p.apply(sample(1100, 650, true), canvas, full);
    expect(p.input).toMatchObject({ pointerX: 1, pointerY: 1, pointerDown: true, clicks: 1 });
    p.apply(sample(1100, 650, true), canvas, full);
    expect(p.input.clicks).toBe(1);
  });

  it('keeps the last position when the window cannot be placed but still counts clicks', () => {
    const p = new PointerInput({ pointerX: 0.5, pointerY: 0.5 });
    p.apply(sample(5, 5, true, null), canvas, full);
    expect(p.input).toMatchObject({ pointerX: 0.5, pointerY: 0.5, clicks: 1 });
  });
});

describe('ThemeClock', () => {
  it('follows frame time and starts at zero', () => {
    const c = new ThemeClock();
    expect(c.tick(5000)).toBe(0);
    expect(c.tick(5016)).toBeCloseTo(0.016, 9);
  });

  it('does not jump after a pause', () => {
    const c = new ThemeClock();
    c.tick(0);
    c.tick(100);
    c.suspend();
    expect(c.tick(60_000)).toBeCloseTo(0.1, 9); // first frame after the pause adds nothing
    expect(c.tick(60_016)).toBeCloseTo(0.116, 9);
  });

  it('skips a long stall instead of replaying it', () => {
    const c = new ThemeClock(0.25);
    c.tick(0);
    expect(c.tick(10_000)).toBe(0.25);
  });
});

describe('PollLoop', () => {
  it('never has two requests in flight and waits out the minimum interval', async () => {
    vi.useFakeTimers();
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    let t = 0;
    const loop = new PollLoop(
      async () => {
        calls++;
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 20)); // slower than the interval
        inFlight--;
      },
      8,
      () => t,
    );
    loop.start();
    for (let i = 0; i < 10; i++) {
      t += 10;
      await vi.advanceTimersByTimeAsync(10);
    }
    loop.stop();
    expect(maxInFlight).toBe(1);
    expect(calls).toBeGreaterThan(1);
    const after = calls;
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toBe(after);
    vi.useRealTimers();
  });

  it('survives a failing request', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const loop = new PollLoop(() => {
      calls++;
      return Promise.reject(new Error('locked'));
    }, 5);
    loop.start();
    await vi.advanceTimersByTimeAsync(100);
    loop.stop();
    expect(calls).toBeGreaterThan(3);
    vi.useRealTimers();
  });
});
