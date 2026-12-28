import { describe, expect, it, vi } from 'vitest';
import {
  BandFollower,
  ClickCounter,
  pointerInClient,
  pointerInside,
  LevelFollower,
  PointerInput,
  TypingMeter,
  followLevel,
  PollLoop,
  ThemeClock,
  mapPointer,
  OPEN_GATE,
  DayFollower,
  dayPhaseOf,
  overrideDayPhase,
  readDayPhase,
  sensitivityToGain,
  type GridRect,
} from './input';
import type { InputSample } from './ipc';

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
    expect(mapPointer(at(200, 350), canvas, grid)).toEqual({ x: -0.8, y: 0 });
    expect(mapPointer(at(1000, 350), canvas, grid)).toEqual({ x: 0.8, y: 0 });
    expect(mapPointer(at(150, 350), canvas, grid)?.x).toBeCloseTo(-0.9, 9); // inside the bar
    // a grid with bars above and below
    const tall: GridRect = { originX: 0, originY: 50, width: 1000, height: 500 };
    expect(mapPointer(at(600, 350), canvas, tall)).toEqual({ x: 0, y: 0 });
    expect(mapPointer(at(600, 100), canvas, tall)?.y).toBeCloseTo(-1 / 1.2, 9);
  });

  it('handles a device pixel ratio other than 1 (canvas backing store scaled against the client)', () => {
    // Client reported in 1000x600 units, canvas backing store 1.5x: a cursor at the centre stays 0.
    const hi = { width: 1500, height: 900 };
    const grid: GridRect = { originX: 150, originY: 0, width: 1200, height: 900 };
    expect(mapPointer(at(600, 350), hi, grid)).toEqual({ x: 0, y: 0 });
    // 100 client px right of the centre = 150 canvas px = 0.2 of the half canvas width (750)
    expect(mapPointer(at(700, 350), hi, grid)?.x).toBeCloseTo(0.2, 9);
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

describe('mapPointer on any aspect ratio', () => {
  // A wide picture (cells 6x9, 168x74 grid = 1008x666) on a landscape and on a portrait monitor.
  const grid = (w: number, h: number): GridRect => {
    // Integer cells of 0.7 aspect, as the engine lays them out: the largest grid that fits.
    const cellH = Math.floor(Math.min(h / 74, w / (168 * 0.7)));
    const cellW = Math.round(cellH * 0.7);
    return {
      originX: Math.floor((w - 168 * cellW) / 2),
      originY: Math.floor((h - 74 * cellH) / 2),
      width: 168 * cellW,
      height: 74 * cellH,
    };
  };
  const cl = (w: number, h: number) => ({ x: 0, y: 0, width: w, height: h });
  const map = (w: number, h: number, x: number, y: number) =>
    mapPointer({ x, y, client: cl(w, h) }, { width: w, height: h }, grid(w, h));

  it('landscape: the window edge is the plain linear value (nothing is reshaped)', () => {
    const g = grid(1920, 1080);
    const half = g.width / 2;
    expect(g.originX / half).toBeLessThan(0.2); // the bars are thin
    expect(map(1920, 1080, 0, 540)?.x).toBeCloseTo(-1, 9);
    expect(Math.abs(map(1920, 1080, 0, 540)?.x ?? 9)).toBeLessThan(1.5);
  });

  it('portrait: the top and the bottom of the window both still move the gaze', () => {
    const top = map(1080, 1920, 540, 0)?.y ?? 0;
    const nearTop = map(1080, 1920, 540, 400)?.y ?? 0;
    const bottom = map(1080, 1920, 540, 1920)?.y ?? 0;
    expect(top).toBeCloseTo(-POINTER_REACH, 9); // the window edge lands on the reach of the themes
    expect(bottom).toBeCloseTo(POINTER_REACH, 9);
    expect(nearTop).toBeGreaterThan(top);
    expect(map(1080, 1920, 540, 960)?.y).toBeCloseTo(0, 1);
    // the gaze is spread over the whole height: every quarter of the way moves it noticeably
    const q = [0, 240, 480, 720, 960].map((y) => map(1080, 1920, 540, y)?.y ?? 0);
    for (let i = 1; i < q.length; i++) {
      expect((q[i] as number) - (q[i - 1] as number)).toBeGreaterThan(0.12);
    }
    // past the window (another monitor) it keeps growing
    expect(map(1080, 1920, 540, -500)?.y ?? 0).toBeLessThan(top);
  });

  it('portrait: no step at the picture edge (continuous)', () => {
    const edge = grid(1080, 1920).originY;
    const a = map(1080, 1920, 540, edge - 0.001)?.y ?? 0;
    const b = map(1080, 1920, 540, edge + 0.001)?.y ?? 0;
    expect(Math.abs(a - b)).toBeLessThan(0.001);
  });

  it('a zone tile (canvas inside the window) follows over its whole height', () => {
    // A 540x960 tile at (1080, 0) of a 3000x1000-client window; the picture is a wide strip in it.
    const tile = { left: 1080, top: 0, width: 540, height: 960 };
    const strip: GridRect = { originX: 0, originY: 300, width: 540, height: 360 };
    const at2 = (y: number) =>
      mapPointer(
        { x: 1350, y, client: { x: 0, y: 0, width: 3000, height: 1000 } },
        { width: 540, height: 960 },
        strip,
        tile,
      );
    expect(at2(480)?.y).toBeCloseTo(0, 9);
    expect(at2(0)?.y).toBeCloseTo(-POINTER_REACH, 9);
    expect(at2(960)?.y).toBeCloseTo(POINTER_REACH, 9);
  });
});

/** The window edge is the full turn. */
const POINTER_REACH = 1;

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
  const sample = (
    x: number,
    y: number,
    primary: boolean,
    c: typeof client | null = client,
    extra: { audioPeak?: number; keyPresses?: number } = {},
  ) => ({
    x,
    y,
    left: primary,
    right: false,
    middle: false,
    primary,
    secondary: false,
    inVirtualScreen: true,
    client: c,
    audioPeak: extra.audioPeak ?? 0,
    keyPresses: extra.keyPresses ?? 0,
  });

  it('clicks follow the primary button, not the physical left one', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    // swapped buttons: the physical right button is the primary one
    p.apply({ ...sample(0, 0, false), right: true, primary: true }, canvas, full, 0);
    expect(p.input.clicks).toBe(1);
    // the physical left button is now the secondary one and does not click
    p.apply({ ...sample(0, 0, false), left: true, primary: false }, canvas, full, 8);
    expect(p.input.clicks).toBe(1);
  });

  it('fills audioLevel and typingRate, and zeroes them on suspend', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply(sample(0, 0, false, client, { audioPeak: 0.8, keyPresses: 0 }), canvas, full, 0);
    expect(p.input.audioLevel).toBeCloseTo(0.8, 9);
    for (let i = 1; i <= 40; i++) {
      p.apply(sample(0, 0, false, client, { keyPresses: i }), canvas, full, i * 25);
    }
    expect(p.input.typingRate).toBeGreaterThan(0.5);
    expect(p.input.audioLevel).toBeLessThan(0.05);
    p.suspend();
    expect(p.input).toMatchObject({ audioLevel: 0, typingRate: 0 });
  });

  it('lets the audio level decay when a sample fails', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply(sample(0, 0, false, client, { audioPeak: 1 }), canvas, full, 0);
    p.applyFailure(500);
    expect(p.input.audioLevel).toBeLessThan(0.2);
  });

  it('decays the typing rate too when samples keep failing', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    for (let i = 0; i <= 40; i++) {
      p.apply(sample(0, 0, false, client, { keyPresses: i }), canvas, full, i * 25);
    }
    const typing = p.input.typingRate;
    expect(typing).toBeGreaterThan(0.5);
    p.applyFailure(1000 + 500);
    p.applyFailure(1000 + 3000);
    expect(p.input.typingRate).toBeLessThan(typing);
    expect(p.input.typingRate).toBeLessThan(0.05);
  });

  it('ignores an answer to a request sent before a suspend', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    const ticket = p.ticket();
    p.suspend();
    p.apply(
      sample(0, 0, true, client, { audioPeak: 0.9, keyPresses: 500 }),
      canvas,
      full,
      10,
      ticket,
    );
    p.applyFailure(20, ticket);
    expect(p.input).toMatchObject({ audioLevel: 0, typingRate: 0, clicks: 0, pointerDown: false });
    // a request sent after the suspend is taken, and the stale count did not become a baseline
    const fresh = p.ticket();
    p.apply(
      sample(0, 0, false, client, { audioPeak: 0.5, keyPresses: 500 }),
      canvas,
      full,
      30,
      fresh,
    );
    expect(p.input.audioLevel).toBeCloseTo(0.5, 9);
    expect(p.input.typingRate).toBe(0);
  });

  it('does not turn presses counted during a pause into a burst after resume', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply(sample(0, 0, false, client, { keyPresses: 10 }), canvas, full, 0);
    p.suspend();
    // the Rust poller kept counting for up to a second after the pause: 30 presses
    p.apply(sample(0, 0, false, client, { keyPresses: 40 }), canvas, full, 5000);
    expect(p.input.typingRate).toBe(0);
    p.apply(sample(0, 0, false, client, { keyPresses: 40 }), canvas, full, 5025);
    expect(p.input.typingRate).toBe(0);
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

describe('followLevel', () => {
  it('rises with the attack time constant and falls with the release one', () => {
    // one attack time constant covers about 63 % of the gap
    expect(followLevel(0, 1, 20, 20, 250)).toBeCloseTo(1 - Math.exp(-1), 9);
    expect(followLevel(1, 0, 250, 20, 250)).toBeCloseTo(Math.exp(-1), 9);
    // attack is much faster than release for the same step
    expect(followLevel(0, 1, 20, 20, 250)).toBeGreaterThan(1 - followLevel(1, 0, 20, 20, 250));
  });

  it('does not depend on how the time is sliced', () => {
    let a = 0;
    for (let i = 0; i < 10; i++) a = followLevel(a, 1, 5, 20, 250);
    expect(a).toBeCloseTo(followLevel(0, 1, 50, 20, 250), 9);
  });

  it('is safe with bad input and stays in 0..1', () => {
    expect(followLevel(0.5, 0.9, 0, 20, 250)).toBe(0.5);
    expect(followLevel(0.5, 0.9, -5, 20, 250)).toBe(0.5);
    expect(followLevel(Number.NaN, Number.NaN, 8, 20, 250)).toBe(0);
    expect(followLevel(0, 7, 1e9, 20, 250)).toBe(1);
    expect(followLevel(0, -3, 8, 20, 250)).toBe(0);
    expect(followLevel(0.2, 0.8, 8, 0, 250)).toBe(0.8); // zero time constant = instant
  });
});

describe('LevelFollower', () => {
  it('takes the first reading as is, then follows it', () => {
    const f = new LevelFollower(20, 250);
    expect(f.update(0.6, 1000)).toBeCloseTo(0.6, 9);
    const down = f.update(0, 1008);
    expect(down).toBeLessThan(0.6);
    expect(down).toBeGreaterThan(0.55); // slow release
    const up = f.update(1, 1016);
    expect(up).toBeGreaterThan(down + 0.1); // fast attack
  });

  it('reset forgets the history', () => {
    const f = new LevelFollower(20, 250);
    f.update(1, 0);
    f.reset();
    expect(f.level).toBe(0);
    expect(f.update(0.3, 5000)).toBeCloseTo(0.3, 9);
  });
});

describe('TypingMeter', () => {
  const feed = (m: TypingMeter, perSecond: number, seconds: number, startMs = 0, base = 0) => {
    let level = 0;
    let count = base;
    const stepMs = 8;
    let carry = 0;
    for (let t = 0; t <= seconds * 1000; t += stepMs) {
      carry += (perSecond * stepMs) / 1000;
      const whole = Math.floor(carry);
      carry -= whole;
      count += whole;
      level = m.update(count, startMs + t);
    }
    return { level, count };
  };

  it('is 0 at rest', () => {
    expect(feed(new TypingMeter(), 0, 3).level).toBe(0);
  });

  it('measures keys per second over the window', () => {
    const m = new TypingMeter();
    const { count } = feed(m, 5, 4);
    expect(m.rate(count, 4000 + 8)).toBeCloseTo(5, 0);
  });

  it('maps 10 keys per second and more to 1, half of it to about 0.5', () => {
    expect(feed(new TypingMeter(), 10, 5).level).toBeGreaterThan(0.95);
    expect(feed(new TypingMeter(), 25, 5).level).toBeCloseTo(1, 9);
    const half = feed(new TypingMeter(), 5, 5).level;
    expect(half).toBeGreaterThan(0.4);
    expect(half).toBeLessThan(0.6);
  });

  it('falls back to 0 after the typing stops', () => {
    const m = new TypingMeter();
    const { count } = feed(m, 10, 3);
    let level = 1;
    for (let t = 3000; t <= 3000 + 4000; t += 8) level = m.update(count, t);
    expect(level).toBeLessThan(0.01);
  });

  it('a held-down key (counter flat) never raises it, and a counter that goes backwards is ignored', () => {
    const m = new TypingMeter();
    for (let t = 0; t < 3000; t += 8) m.update(7, t);
    expect(m.level).toBe(0);
    expect(m.rate(3, 3100)).toBe(0);
  });

  it('reset drops presses made before a pause', () => {
    const m = new TypingMeter();
    m.update(0, 0);
    m.update(15, 100);
    m.reset();
    expect(m.update(15, 60_000)).toBe(0);
    expect(m.update(15, 60_008)).toBe(0);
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

describe('PollLoop stop / start', () => {
  it('a request in flight at stop() does not start a second chain after start()', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const resolvers: (() => void)[] = [];
    const loop = new PollLoop(
      () => {
        calls++;
        return new Promise<void>((r) => resolvers.push(r));
      },
      8,
      () => 0,
    );
    loop.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(1);
    loop.stop();
    loop.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    resolvers[0]?.(); // the stale answer arrives now
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toBe(2); // still only the new chain, waiting on its own request
    resolvers[1]?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toBe(3);
    loop.stop();
    vi.useRealTimers();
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

describe('BandFollower', () => {
  const bytes = (v: number) => Array.from({ length: 32 }, () => v);

  it('is unavailable until the first spectrum arrives', () => {
    const f = new BandFollower();
    expect(f.update(undefined, 0)).toBeUndefined();
    expect(f.update(null, 10)).toBeUndefined();
  });

  it('takes the first reading as is and returns one reused Float32Array(32)', () => {
    const f = new BandFollower();
    const a = f.update(bytes(255), 0);
    expect(a).toBeInstanceOf(Float32Array);
    expect(a?.length).toBe(32);
    expect(a?.[0]).toBe(1);
    const b = f.update(bytes(0), 16);
    expect(b).toBe(a);
  });

  it('attacks fast and releases over about 180 ms', () => {
    const f = new BandFollower();
    f.update(bytes(0), 0);
    const up = f.update(bytes(255), 16)?.[5] ?? 0;
    expect(up).toBeGreaterThan(0.6);
    let v = up;
    for (let t = 32; t <= 16 + 180; t += 16) v = f.update(bytes(0), t)?.[5] ?? 0;
    // one time constant later: about 1/e of the start
    expect(v).toBeGreaterThan(0.2);
    expect(v).toBeLessThan(0.5);
  });

  it('decays when the spectrum disappears and becomes unavailable once silent', () => {
    const f = new BandFollower();
    f.update(bytes(255), 0);
    const mid = f.update(null, 100);
    expect(mid?.[0]).toBeLessThan(1);
    expect(mid?.[0]).toBeGreaterThan(0.3);
    let t = 100;
    let out: Float32Array | undefined = mid;
    while (out && t < 10_000) out = f.update(null, (t += 16));
    expect(out).toBeUndefined();
    expect(t).toBeLessThan(2_500);
  });

  it('ignores a wrong-length input and clamps garbage', () => {
    const f = new BandFollower();
    expect(f.update([1, 2, 3], 0)).toBeUndefined();
    const out = f.update(bytes(9999), 0);
    expect(out?.[3]).toBe(1);
    const nan = new BandFollower().update(bytes(Number.NaN), 0);
    expect(nan?.[0]).toBe(0);
  });

  it('forgets everything on reset', () => {
    const f = new BandFollower();
    f.update(bytes(200), 0);
    f.reset();
    expect(f.update(null, 5)).toBeUndefined();
  });
});

describe('PointerInput spectrum', () => {
  const base = {
    x: 0,
    y: 0,
    left: false,
    right: false,
    middle: false,
    primary: false,
    secondary: false,
    inVirtualScreen: true,
    client,
    audioPeak: 0,
    keyPresses: 0,
  };

  it('exposes audioBands only while the spectrum is available', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    expect(p.input.audioBands).toBeUndefined();
    p.apply(base, canvas, full, 0);
    expect('audioBands' in p.input).toBe(false);
    p.apply({ ...base, audioBands: Array.from({ length: 32 }, () => 128) }, canvas, full, 16);
    const bands = p.input.audioBands;
    expect(bands?.length).toBe(32);
    expect(bands?.[0]).toBeCloseTo(128 / 255, 5);
    // the same array is reused
    p.apply({ ...base, audioBands: Array.from({ length: 32 }, () => 255) }, canvas, full, 32);
    expect(p.input.audioBands).toBe(bands);
    // suspend drops it
    p.suspend();
    expect('audioBands' in p.input).toBe(false);
  });

  it('decays on a failed sample and drops the spectrum when silent', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply({ ...base, audioBands: Array.from({ length: 32 }, () => 255) }, canvas, full, 0);
    p.applyFailure(100);
    expect(p.input.audioBands?.[0]).toBeLessThan(1);
    for (let t = 116; t < 5_000; t += 16) p.applyFailure(t);
    expect('audioBands' in p.input).toBe(false);
  });
});

describe('mapPointer with a canvas inside the window', () => {
  const canvas = { width: 1000, height: 500 };
  const full = { originX: 0, originY: 0, width: 1000, height: 500 };
  const client = { x: 0, y: 0, width: 1600, height: 900 };
  it('makes the cursor relative to the canvas rectangle', () => {
    const origin = { left: 400, top: 200, width: 1000, height: 500 };
    expect(mapPointer({ x: 900, y: 450, client }, canvas, full, origin)).toEqual({ x: 0, y: 0 });
    expect(mapPointer({ x: 400, y: 200, client }, canvas, full, origin)).toEqual({ x: -1, y: -1 });
  });
  it('scales when the canvas backing store differs from its on-screen size', () => {
    const origin = { left: 100, top: 100, width: 500, height: 250 };
    expect(mapPointer({ x: 350, y: 225, client }, canvas, full, origin)).toEqual({ x: 0, y: 0 });
  });
  it('refuses an empty rectangle', () => {
    const origin = { left: 0, top: 0, width: 0, height: 10 };
    expect(mapPointer({ x: 1, y: 1, client }, canvas, full, origin)).toBeNull();
  });
});

describe('InputGate', () => {
  const sample = (over: Partial<InputSample> = {}): InputSample => ({
    x: 100,
    y: 100,
    left: false,
    right: false,
    middle: false,
    primary: false,
    secondary: false,
    inVirtualScreen: true,
    client: { x: 0, y: 0, width: 200, height: 200 },
    audioPeak: 0.4,
    keyPresses: 0,
    ...over,
  });
  const grid = { originX: 0, originY: 0, width: 200, height: 200 };
  const canvas = { width: 200, height: 200 };

  it('keeps the pointer parked, clicks at 0, silence and no typing when everything is off', () => {
    const p = new PointerInput({ pointerX: -1.4, pointerY: -1 });
    p.setGate({
      cursor: false,
      clicks: false,
      audio: false,
      typing: false,
      time: false,
      load: false,
      battery: false,
      focus: false,
      audioGain: 1,
    });
    p.apply(sample({ primary: true, keyPresses: 0 }), canvas, grid, 0);
    p.apply(sample({ primary: false, keyPresses: 50, audioPeak: 1 }), canvas, grid, 100);
    expect(p.input.pointerX).toBe(-1.4);
    expect(p.input.pointerY).toBe(-1);
    expect(p.input.clicks).toBe(0);
    expect(p.input.pointerDown).toBe(false);
    expect(p.input.audioLevel).toBe(0);
    expect(p.input.audioBands).toBeUndefined();
    expect(p.input.typingRate).toBe(0);
  });

  it('lets a switched-on input through and re-parks the pointer when the cursor goes off', () => {
    const p = new PointerInput({ pointerX: -1.4, pointerY: -1 });
    p.apply(sample(), canvas, grid, 0);
    expect(p.input.pointerX).toBeCloseTo(0);
    for (let ms = 0; ms <= 600; ms += 16) p.easeStep(ms);
    expect(p.input.pointerX).toBeCloseTo(0);
    p.setGate({ ...OPEN_GATE, cursor: false });
    p.apply(sample({ x: 10 }), canvas, grid, 620);
    p.easeStep(616);
    expect(p.input.pointerX).toBeGreaterThan(-0.2); // gliding, not snapped
    for (let ms = 632; ms <= 2100; ms += 16) p.easeStep(ms);
    expect(p.input.pointerX).toBe(-1.4);
    p.setGate(OPEN_GATE);
    p.apply(sample({ x: 10 }), canvas, grid, 2100);
    for (let ms = 2116; ms <= 2600; ms += 16) p.easeStep(ms);
    expect(p.input.pointerX).toBeLessThan(-0.8);
  });

  it('counts a click that happened while clicks were off as no click when they come back', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.setGate({ ...OPEN_GATE, clicks: false });
    p.apply(sample({ primary: true }), canvas, grid, 0);
    expect(p.input.clicks).toBe(0);
    p.setGate(OPEN_GATE);
    p.apply(sample({ primary: true }), canvas, grid, 20);
    expect(p.input.clicks).toBe(1); // the held press is seen as a press once the gate opens
  });

  it('scales the sound by the sensitivity and clamps it to 1', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.setGate({ ...OPEN_GATE, audioGain: 2 });
    p.apply(sample({ audioPeak: 0.3 }), canvas, grid, 0);
    expect(p.input.audioLevel).toBeCloseTo(0.6, 5);
    p.apply(sample({ audioPeak: 0.9 }), canvas, grid, 1000);
    expect(p.input.audioLevel).toBe(1);
  });

  it('does not show a burst when typing is switched on after a long time off', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.setGate({ ...OPEN_GATE, typing: false });
    // The shell keeps sending its frozen counter while typing is off.
    p.apply(sample({ keyPresses: 400 }), canvas, grid, 0);
    p.apply(sample({ keyPresses: 400 }), canvas, grid, 5000);
    p.setGate(OPEN_GATE);
    p.apply(sample({ keyPresses: 400 }), canvas, grid, 5020);
    expect(p.input.typingRate).toBe(0);
    p.apply(sample({ keyPresses: 400 }), canvas, grid, 5200);
    expect(p.input.typingRate).toBe(0);
  });

  it('maps the sensitivity slider to a gain of 0.25 / 1 / 4', () => {
    expect(sensitivityToGain(0)).toBeCloseTo(0.25);
    expect(sensitivityToGain(50)).toBe(1);
    expect(sensitivityToGain(100)).toBeCloseTo(4);
    expect(sensitivityToGain(Number.NaN)).toBe(1);
    expect(sensitivityToGain(500)).toBeCloseTo(4);
  });
});

describe('time of day and PC load in the theme input', () => {
  const sample = (over: Partial<InputSample> = {}): InputSample => ({
    x: 100,
    y: 100,
    left: false,
    right: false,
    middle: false,
    primary: false,
    secondary: false,
    inVirtualScreen: true,
    client: { x: 0, y: 0, width: 200, height: 200 },
    audioPeak: 0,
    keyPresses: 0,
    ...over,
  });
  const grid = { originX: 0, originY: 0, width: 200, height: 200 };
  const canvas = { width: 200, height: 200 };
  const parked = { pointerX: 0, pointerY: 0 };

  it('the fields are absent when the matching switch is off', () => {
    const p = new PointerInput(parked, () => 0.5);
    p.setGate({ ...OPEN_GATE, time: false, load: false });
    p.apply(sample({ load: 0.6 }), canvas, grid, 0);
    p.apply(sample({ load: 0.6 }), canvas, grid, 1000);
    expect('dayPhase' in p.input).toBe(false);
    expect('load' in p.input).toBe(false);
  });

  it('are filled when on, and removed again when switched off', () => {
    const p = new PointerInput(parked, () => 0.5);
    p.setGate({ ...OPEN_GATE, time: true, load: true });
    p.apply(sample({ load: 0.6 }), canvas, grid, 0);
    expect(p.input.dayPhase).toBeCloseTo(0.5);
    expect(p.input.load).toBeCloseTo(0.6);
    p.setGate({ ...OPEN_GATE, time: false, load: true });
    expect('dayPhase' in p.input).toBe(false);
    expect(p.input.load).toBeCloseTo(0.6);
    p.setGate({ ...OPEN_GATE, time: true, load: false });
    expect('load' in p.input).toBe(false);
    p.apply(sample({ load: 0.6 }), canvas, grid, 1000);
    expect(p.input.dayPhase).toBeCloseTo(0.5);
    expect('load' in p.input).toBe(false);
  });

  it('load stays absent while the shell has no value, even when the switch is on', () => {
    const p = new PointerInput(parked, () => 0.5);
    p.apply(sample(), canvas, grid, 0);
    expect('load' in p.input).toBe(false);
    p.apply(sample({ load: null }), canvas, grid, 100);
    expect('load' in p.input).toBe(false);
    p.apply(sample({ load: 0.3 }), canvas, grid, 200);
    expect(p.input.load).toBeCloseTo(0.3);
    p.applyFailure(300);
    expect('load' in p.input).toBe(false);
  });

  it('a suspended loop forgets the load', () => {
    const p = new PointerInput(parked, () => 0.5);
    p.apply(sample({ load: 0.9 }), canvas, grid, 0);
    p.suspend();
    expect('load' in p.input).toBe(false);
  });
});

describe('DayFollower', () => {
  it('maps a clock time to a fraction of the day', () => {
    expect(dayPhaseOf(new Date(2026, 0, 1, 0, 0, 0))).toBe(0);
    expect(dayPhaseOf(new Date(2026, 0, 1, 12, 0, 0))).toBeCloseTo(0.5);
    expect(dayPhaseOf(new Date(2026, 0, 1, 18, 0, 0))).toBeCloseTo(0.75);
  });

  it('takes the first reading as is and eases later changes', () => {
    let v = 0.2;
    const f = new DayFollower(() => v);
    expect(f.update(0)).toBeCloseTo(0.2);
    v = 0.4;
    const a = f.update(1000);
    expect(a).toBeGreaterThan(0.2);
    expect(a).toBeLessThan(0.4);
    expect(f.update(60000)).toBeCloseTo(0.4, 3);
  });

  it('reads the source about once a second', () => {
    const src = vi.fn(() => 0.3);
    const f = new DayFollower(src);
    for (let t = 0; t < 3000; t += 16) f.update(t);
    expect(src.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('goes round midnight the short way, without a jump', () => {
    let v = 0.99;
    const f = new DayFollower(() => v);
    f.update(0);
    v = 0.01;
    let prev = 0.99;
    for (let t = 1000; t < 20000; t += 100) {
      const x = f.update(t);
      const step = Math.abs(((x - prev + 1.5) % 1) - 0.5);
      expect(step).toBeLessThan(0.05);
      prev = x;
    }
    const end = f.update(60000);
    expect(Math.abs(((end - 0.01 + 1.5) % 1) - 0.5)).toBeLessThan(0.001);
  });

  it('honours the dev override and returns to the clock', () => {
    overrideDayPhase(0.25);
    expect(readDayPhase(() => new Date(2026, 0, 1, 12))).toBeCloseTo(0.25);
    overrideDayPhase(null);
    expect(readDayPhase(() => new Date(2026, 0, 1, 12))).toBeCloseTo(0.5);
  });
});

describe('click gating in the launcher', () => {
  const client = { x: 100, y: 50, width: 1600, height: 900 };
  const origin = { left: 400, top: 100, width: 800, height: 450 };
  const sample = (x: number, y: number, primary: boolean): InputSample => ({
    x,
    y,
    primary,
    secondary: false,
    left: primary,
    right: false,
    middle: false,
    inVirtualScreen: true,
    client,
    audioPeak: 0,
    keyPresses: 0,
  });
  const at = { inside: [100 + 400 + 10, 50 + 100 + 10], outside: [100 + 20, 50 + 20] } as const;

  it('pointerInside is true only over the canvas rectangle', () => {
    expect(pointerInside(sample(at.inside[0], at.inside[1], false), origin)).toBe(true);
    expect(pointerInside(sample(at.outside[0], at.outside[1], false), origin)).toBe(false);
    expect(pointerInside({ x: 0, y: 0, client: null }, origin)).toBe(false);
  });

  it('a press outside the picture does not count, a press on it does', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    const canvas = { width: 800, height: 450 };
    const grid = { originX: 0, originY: 0, width: 800, height: 450 };
    p.apply(sample(at.outside[0], at.outside[1], true), canvas, grid, 0, undefined, origin);
    p.apply(sample(at.outside[0], at.outside[1], false), canvas, grid, 10, undefined, origin);
    expect(p.input.clicks).toBe(0);
    p.apply(sample(at.inside[0], at.inside[1], true), canvas, grid, 20, undefined, origin);
    expect(p.input.clicks).toBe(1);
    expect(p.input.pointerDown).toBe(true);
  });

  it('the preview ignores the cursor and a press while another window is under the cursor', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    const canvas = { width: 800, height: 450 };
    const grid = { originX: 0, originY: 0, width: 800, height: 450 };
    const covered = { ...sample(at.inside[0], at.inside[1], true), over: false };
    p.apply(covered, canvas, grid, 0, undefined, origin);
    expect(p.input.clicks).toBe(0);
    p.easeStep(0);
    p.easeStep(2000);
    p.easeStep(4000);
    expect(Math.hypot(p.input.pointerX, p.input.pointerY)).toBeLessThan(0.05); // at rest
    // A theme window (no origin) follows wherever the cursor is.
    const w = new PointerInput({ pointerX: 0, pointerY: 0 });
    w.apply(covered, canvas, grid, 0);
    expect(w.input.clicks).toBe(1);
  });

  it('a press that began outside and is dragged onto the picture never counts', () => {
    const c = new ClickCounter();
    c.update(true, false);
    c.update(true, true);
    expect(c.clicks).toBe(0);
    expect(c.down).toBe(false);
  });

  it('a window without an origin (theme window, wallpaper) counts every press', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply(
      sample(5, 5, true),
      { width: 10, height: 10 },
      { originX: 0, originY: 0, width: 10, height: 10 },
      0,
    );
    expect(p.input.clicks).toBe(1);
  });
});

describe('a wallpaper keeps to its own monitor', () => {
  // The wallpaper's window is its monitor: 1920 x 1080 at the origin; a second one lies to the right.
  const client = { x: 0, y: 0, width: 1920, height: 1080 };
  const canvas = { width: 1920, height: 1080 };
  const grid = { originX: 0, originY: 0, width: 1920, height: 1080 };
  const sample = (x: number, y: number, primary: boolean): InputSample => ({
    x,
    y,
    primary,
    secondary: false,
    left: primary,
    right: false,
    middle: false,
    inVirtualScreen: true,
    client,
    audioPeak: 0,
    keyPresses: 0,
  });
  const settle = (p: PointerInput): void => {
    for (let t = 0; t <= 4000; t += 100) p.easeStep(t);
  };
  const wallpaper = (p: PointerInput, s: InputSample, now: number, zone = false): void =>
    p.apply(s, canvas, grid, now, undefined, null, zone, true);

  it('pointerInClient tells the monitor of the window from the others', () => {
    expect(pointerInClient(sample(0, 0, false))).toBe(true);
    expect(pointerInClient(sample(1919, 1079, false))).toBe(true);
    expect(pointerInClient(sample(1920, 500, false))).toBe(false);
    expect(pointerInClient(sample(-1, 500, false))).toBe(false);
    expect(pointerInClient({ x: 5, y: 5, client: null })).toBe(false);
  });

  it('follows the cursor on its monitor and lets go of it on another one', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    wallpaper(p, sample(1440, 540, false), 0);
    settle(p);
    expect(p.input.pointerX).toBeCloseTo(0.5, 6);
    wallpaper(p, sample(2400, 540, false), 10);
    settle(p);
    expect(Math.hypot(p.input.pointerX, p.input.pointerY)).toBeLessThan(0.01); // back at rest
    wallpaper(p, sample(480, 540, false), 20);
    settle(p);
    expect(p.input.pointerX).toBeCloseTo(-0.5, 6);
  });

  it('a press on another monitor is not a press on this wallpaper, whole or zoned', () => {
    for (const zone of [false, true]) {
      const p = new PointerInput({ pointerX: 0, pointerY: 0 });
      wallpaper(p, sample(2400, 540, true), 0, zone);
      // held and dragged onto this monitor: it began elsewhere and never counts
      wallpaper(p, sample(900, 540, true), 10, zone);
      expect(p.input.clicks).toBe(0);
      expect(p.input.pointerDown).toBe(false);
      wallpaper(p, sample(900, 540, false), 20, zone);
      wallpaper(p, sample(900, 540, true), 30, zone);
      expect(p.input.clicks).toBe(1);
    }
  });

  it('a theme window still follows the cursor wherever it is', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply(sample(2400, 540, true), canvas, grid, 0);
    settle(p);
    expect(p.input.pointerX).toBeCloseTo(1.5, 6);
    expect(p.input.clicks).toBe(1);
  });
});

describe('mapPointer on a grid that covers the canvas', () => {
  // The grid is taller than the canvas: 75 pixels of it are cut off above and below.
  const client = { x: 0, y: 0, width: 1600, height: 900 };
  const canvas = { width: 1600, height: 900 };
  const grid = { originX: 0, originY: -75, width: 1600, height: 1050 };

  it('the centre stays the centre and the screen edge is the cut edge of the picture', () => {
    expect(mapPointer({ x: 800, y: 450, client }, canvas, grid)).toEqual({ x: 0, y: 0 });
    const corner = mapPointer({ x: 1600, y: 900, client }, canvas, grid);
    expect(corner?.x).toBeCloseTo(1, 9);
    expect(corner?.y).toBeCloseTo(900 / 1050, 9);
  });
});

describe('battery and focus inputs', () => {
  const sample = (over: Partial<InputSample> = {}): InputSample => ({
    x: 100,
    y: 100,
    left: false,
    right: false,
    middle: false,
    primary: false,
    secondary: false,
    inVirtualScreen: true,
    client: { x: 0, y: 0, width: 200, height: 200 },
    audioPeak: 0,
    keyPresses: 0,
    ...over,
  });
  const grid = { originX: 0, originY: 0, width: 200, height: 200 };
  const size = { width: 200, height: 200 };

  it('are absent when the shell sends nothing (a PC without a battery, switches off)', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply(sample(), size, grid, 0);
    expect(p.input.battery).toBeUndefined();
    expect(p.input.focus).toBeUndefined();
    p.apply(sample({ battery: null, focus: null }), size, grid, 100);
    expect('battery' in p.input).toBe(false);
    expect('focus' in p.input).toBe(false);
  });

  it('pass the charge through and ease the focus flag', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply(sample({ battery: 0.42, focus: 0 }), size, grid, 0);
    expect(p.input.battery).toBe(0.42);
    expect(p.input.focus).toBe(0);
    p.apply(sample({ battery: 0.42, focus: 1 }), size, grid, 100);
    expect(p.input.focus).toBeGreaterThan(0);
    expect(p.input.focus).toBeLessThan(1);
    p.apply(sample({ battery: 0.41, focus: 1 }), size, grid, 3000);
    expect(p.input.focus).toBeGreaterThan(0.99);
  });

  it('drop the values when their switch is off, even if the shell still sends them', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.setGate({ ...OPEN_GATE, battery: false, focus: false });
    p.apply(sample({ battery: 0.9, focus: 1 }), size, grid, 0);
    expect(p.input.battery).toBeUndefined();
    expect(p.input.focus).toBeUndefined();
    p.setGate(OPEN_GATE);
    p.apply(sample({ battery: 0.9, focus: 1 }), size, grid, 10);
    expect(p.input.battery).toBe(0.9);
    p.setGate({ ...OPEN_GATE, battery: false });
    expect(p.input.battery).toBeUndefined();
  });

  it('are dropped when a sample fails or the loop stops', () => {
    const p = new PointerInput({ pointerX: 0, pointerY: 0 });
    p.apply(sample({ battery: 0.5, focus: 1 }), size, grid, 0);
    p.applyFailure(100);
    expect(p.input.battery).toBeUndefined();
    expect(p.input.focus).toBeUndefined();
    p.apply(sample({ battery: 0.5, focus: 1 }), size, grid, 200);
    p.suspend();
    expect(p.input.battery).toBeUndefined();
    expect(p.input.focus).toBeUndefined();
  });
});
