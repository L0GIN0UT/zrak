import type { PointerSample } from './ipc';

/** The theme surface (letterboxed grid rectangle) inside the canvas, in canvas pixels. */
export interface GridRect {
  originX: number;
  originY: number;
  width: number;
  height: number;
}

/** Pointer in theme units; `null` when it cannot be placed (no client area, window minimised). */
export interface SurfacePointer {
  x: number;
  y: number;
}

/**
 * Maps the global cursor (physical pixels on the virtual screen) to theme surface units:
 * (0, 0) is the grid centre, +-1 its edges, +Y down, values beyond +-1 are outside the grid.
 *
 * The cursor is first made relative to the window's client area, then scaled from client pixels to
 * canvas pixels (the canvas backing store is `devicePixelRatio` times its CSS size, and the client
 * area is already physical, so the ratio is 1 in the usual case and absorbs any rounding).
 * Pure.
 */
export function mapPointer(
  sample: Pick<PointerSample, 'x' | 'y' | 'client'>,
  canvas: { width: number; height: number },
  grid: GridRect,
): SurfacePointer | null {
  const client = sample.client;
  if (!client || client.width <= 0 || client.height <= 0) return null;
  if (canvas.width <= 0 || canvas.height <= 0 || grid.width <= 0 || grid.height <= 0) return null;
  const px = (sample.x - client.x) * (canvas.width / client.width);
  const py = (sample.y - client.y) * (canvas.height / client.height);
  return {
    x: (px - grid.originX - grid.width / 2) / (grid.width / 2),
    y: (py - grid.originY - grid.height / 2) / (grid.height / 2),
  };
}

/** Counts presses of the primary button: one per rising edge, however long it is held. */
export class ClickCounter {
  private wasDown = false;
  private presses = 0;

  /** Feeds the current button state; returns the monotonic press count. */
  update(down: boolean): number {
    if (down && !this.wasDown) this.presses++;
    this.wasDown = down;
    return this.presses;
  }

  get clicks(): number {
    return this.presses;
  }

  get down(): boolean {
    return this.wasDown;
  }
}

/** The values a theme receives, mutable so the host reuses one object. */
export interface LiveInput {
  pointerX: number;
  pointerY: number;
  pointerDown: boolean;
  clicks: number;
  audioLevel: number;
  typingRate: number;
}

/**
 * Turns pointer samples into theme input. A failed or unplaceable sample leaves the previous values
 * (the theme smooths the gaze itself); nothing about the samples is kept beyond these numbers.
 */
export class PointerInput {
  readonly input: LiveInput;
  private readonly counter = new ClickCounter();

  constructor(parked: { pointerX: number; pointerY: number }) {
    this.input = {
      pointerX: parked.pointerX,
      pointerY: parked.pointerY,
      pointerDown: false,
      clicks: 0,
      audioLevel: 0,
      typingRate: 0,
    };
  }

  apply(sample: PointerSample, canvas: { width: number; height: number }, grid: GridRect): void {
    const p = mapPointer(sample, canvas, grid);
    if (p) {
      this.input.pointerX = p.x;
      this.input.pointerY = p.y;
    }
    this.input.clicks = this.counter.update(sample.left);
    this.input.pointerDown = this.counter.down;
  }
}

/** The theme clock: seconds of running time. A pause never adds time, so resuming does not jump. */
export class ThemeClock {
  private last: number | null = null;
  private seconds = 0;
  /** A single frame never advances more than this (a stall is skipped, not replayed). */
  constructor(private readonly maxDeltaSeconds = 0.25) {}

  /** Advances to the frame timestamp `nowMs` and returns the theme time. */
  tick(nowMs: number): number {
    if (this.last !== null) {
      const dt = (nowMs - this.last) / 1000;
      if (dt > 0) this.seconds += Math.min(dt, this.maxDeltaSeconds);
    }
    this.last = nowMs;
    return this.seconds;
  }

  /** Call when the frame loop stops: the next tick continues from where the clock stood. */
  suspend(): void {
    this.last = null;
  }

  get time(): number {
    return this.seconds;
  }
}

/**
 * Asks for the next sample only after the previous one has been answered (at most one request in
 * flight) and no sooner than `minIntervalMs` after the previous request started.
 */
export class PollLoop {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private startedAt = 0;

  constructor(
    private readonly request: () => Promise<void>,
    private readonly minIntervalMs: number,
    private readonly now: () => number = () => performance.now(),
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.running) return;
      this.startedAt = this.now();
      void this.request()
        .catch(() => undefined) // a failed sample (locked desktop) keeps the last values
        .then(() => {
          if (!this.running) return;
          this.schedule(Math.max(0, this.minIntervalMs - (this.now() - this.startedAt)));
        });
    }, delayMs);
  }
}
