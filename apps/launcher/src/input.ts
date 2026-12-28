import { AUDIO_BANDS } from '@asci/themes';
import type { InputSample } from './ipc';
import {
  createPointerEase,
  resumePointerEase,
  stepPointerEase,
  type PointerEase,
} from './pointer-ease';

/** The theme surface (letterboxed grid rectangle) inside the canvas, in canvas pixels. */
export interface GridRect {
  originX: number;
  originY: number;
  width: number;
  height: number;
}

/** Where the canvas sits inside the window's client area, in physical pixels. */
export interface CanvasOrigin {
  left: number;
  top: number;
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
 * `origin` is the canvas rectangle inside the client area when the canvas does not fill it.
 * Pure.
 */
export function mapPointer(
  sample: Pick<InputSample, 'x' | 'y' | 'client'>,
  canvas: { width: number; height: number },
  grid: GridRect,
  origin?: CanvasOrigin | null,
  wide = false,
): SurfacePointer | null {
  const client = sample.client;
  if (!client || client.width <= 0 || client.height <= 0) return null;
  if (canvas.width <= 0 || canvas.height <= 0 || grid.width <= 0 || grid.height <= 0) return null;
  // Without an origin the canvas fills the client area (theme windows). With one, the canvas is a
  // part of it (the launcher's preview): the cursor is made relative to that part.
  const box = origin ?? { left: 0, top: 0, width: client.width, height: client.height };
  if (box.width <= 0 || box.height <= 0) return null;
  const px = (sample.x - client.x - box.left) * (canvas.width / box.width);
  const py = (sample.y - client.y - box.top) * (canvas.height / box.height);
  const halfW = grid.width / 2;
  const halfH = grid.height / 2;
  // The span the gaze is spread over, in canvas pixels: the canvas itself, or (`wide`, a zone of a
  // wallpaper) the whole window, so the zone keeps following the cursor over its neighbours.
  const sx = canvas.width / box.width;
  const sy = canvas.height / box.height;
  const left = wide ? -box.left * sx : 0;
  const right = wide ? (client.width - box.left) * sx : canvas.width;
  const top = wide ? -box.top * sy : 0;
  const bottom = wide ? (client.height - box.top) * sy : canvas.height;
  return {
    x: reach(
      (px - grid.originX - halfW) / halfW,
      (left - grid.originX - halfW) / halfW,
      (right - grid.originX - halfW) / halfW,
    ),
    y: reach(
      (py - grid.originY - halfH) / halfH,
      (top - grid.originY - halfH) / halfH,
      (bottom - grid.originY - halfH) / halfH,
    ),
  };
}

/**
 * Spreads the gaze evenly over the whole window on one axis, whatever the monitor's shape. `u` is
 * the pointer in picture units (+-1 = the drawn picture's edge); `lo` and `hi` are where the
 * window's own edges fall in the same units. When the picture fills the window nothing changes.
 * When the window reaches farther (a tall monitor under a wide picture: bars above and below), the
 * value is scaled so that the window edge is exactly 1: the full turn of every theme (the eyes stop
 * at 1), reached at the very edge of the screen and not somewhere inside it. Past the window
 * (another monitor) it keeps growing; themes that can turn farther use that. Each side is scaled
 * by its own edge, so a picture that is not in the middle of the window (a wallpaper zone) turns
 * fully towards the near edge and towards the far one alike. Pure.
 */
export function reach(u: number, lo: number, hi: number): number {
  const edge = Math.abs(u < 0 ? lo : hi);
  if (!(edge > 1) || !Number.isFinite(edge)) return u;
  return u / edge;
}

/** How far past the picture's edge a far-away cursor can pull (picture units beyond 1). */
const SOFT_BEYOND = 0.25;
/** Distance (picture units past the edge) over which most of that pull is reached. */
const SOFT_SCALE = 1.5;

/**
 * Maps a coordinate of a bounded picture: unchanged inside (+-1), and past the edge it approaches
 * +-(1 + SOFT_BEYOND) smoothly instead of running away or stopping. Continuous, monotonic. Pure.
 */
export function softBeyond(u: number): number {
  const a = Math.abs(u);
  if (!(a > 1)) return u;
  return Math.sign(u) * (1 + SOFT_BEYOND * (1 - Math.exp(-(a - 1) / SOFT_SCALE)));
}

/**
 * Whether the cursor is over the canvas rectangle `origin` (physical pixels inside the window's
 * client area). A press only counts for the launcher's preview when this holds. Pure.
 */
export function pointerInside(
  sample: Pick<InputSample, 'x' | 'y' | 'client'>,
  origin: CanvasOrigin,
): boolean {
  const client = sample.client;
  if (!client || origin.width <= 0 || origin.height <= 0) return false;
  const x = sample.x - client.x - origin.left;
  const y = sample.y - client.y - origin.top;
  return x >= 0 && y >= 0 && x < origin.width && y < origin.height;
}

/**
 * Whether the cursor is inside the window's client area. A wallpaper's window is its monitor, so
 * this tells the cursor on that monitor from the cursor on another one. Pure.
 */
export function pointerInClient(sample: Pick<InputSample, 'x' | 'y' | 'client'>): boolean {
  const client = sample.client;
  if (!client || client.width <= 0 || client.height <= 0) return false;
  const x = sample.x - client.x;
  const y = sample.y - client.y;
  return x >= 0 && y >= 0 && x < client.width && y < client.height;
}

/**
 * Counts presses of the primary button: one per rising edge, however long it is held. A press can
 * be refused (`onPress` false: it began outside the picture); the held button then never counts.
 */
export class ClickCounter {
  private wasDown = false;
  private counted = false;
  private presses = 0;

  /** Feeds the current button state; returns the monotonic press count. */
  update(down: boolean, onPress = true): number {
    if (down && !this.wasDown) {
      this.counted = onPress;
      if (onPress) this.presses++;
    }
    this.wasDown = down;
    return this.presses;
  }

  get clicks(): number {
    return this.presses;
  }

  /** The button is held and the press began on the picture. */
  get down(): boolean {
    return this.wasDown && this.counted;
  }
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/**
 * One step of an attack/release follower: moves `current` towards `target` with time constant
 * `attackMs` when rising and `releaseMs` when falling (exponential, so it does not depend on the
 * sample rate). Pure. Non-finite input is treated as 0; the result is always in 0..1.
 */
export function followLevel(
  current: number,
  target: number,
  dtMs: number,
  attackMs: number,
  releaseMs: number,
): number {
  const from = clamp01(current);
  const to = clamp01(target);
  if (!(dtMs > 0)) return from;
  const tau = to > from ? attackMs : releaseMs;
  if (!(tau > 0)) return to;
  return from + (to - from) * (1 - Math.exp(-dtMs / tau));
}

/** Attack / release of the audio level seen by themes: quick to rise, slow to fall. */
export const AUDIO_ATTACK_MS = 20;
export const AUDIO_RELEASE_MS = 250;

/** Smooths a stream of timestamped 0..1 readings with [`followLevel`]. */
export class LevelFollower {
  private value = 0;
  private last: number | null = null;

  constructor(
    private readonly attackMs: number,
    private readonly releaseMs: number,
  ) {}

  /** Feeds a reading taken at `nowMs`; returns the smoothed level. */
  update(target: number, nowMs: number): number {
    // The first reading is taken as is; later ones follow with attack / release.
    this.value =
      this.last === null
        ? clamp01(target)
        : followLevel(this.value, target, nowMs - this.last, this.attackMs, this.releaseMs);
    this.last = nowMs;
    return this.value;
  }

  /** Forgets the history (the frame loop stopped): the next reading is taken as is. */
  reset(): void {
    this.value = 0;
    this.last = null;
  }

  get level(): number {
    return this.value;
  }
}

/** The shell already smooths the load (about 1.5 s up, 4 s down); this only removes the 1 Hz steps. */
export const LOAD_EASE_MS = 700;

/** The foreground flag is a 0/1 step; this eases it so a theme never sees a jump. */
export const FOCUS_EASE_MS = 400;

/** Attack / release of each spectrum band: quick to rise, about 180 ms to fall. */
export const BAND_ATTACK_MS = 15;
export const BAND_RELEASE_MS = 180;
/** Below this every band counts as silent and an unavailable spectrum is dropped. */
const BAND_GONE = 0.004;

/**
 * Smooths the spectrum (bytes 0..255 from Rust) into one reused `Float32Array(AUDIO_BANDS)` with
 * [`followLevel`] per band. `null` = no spectrum in this sample: the bands decay and, once silent,
 * the spectrum becomes unavailable (`update` returns `undefined`) so themes use the level instead.
 */
export class BandFollower {
  private readonly values = new Float32Array(AUDIO_BANDS);
  private last: number | null = null;

  constructor(
    private readonly attackMs = BAND_ATTACK_MS,
    private readonly releaseMs = BAND_RELEASE_MS,
  ) {}

  update(raw: ArrayLike<number> | null | undefined, nowMs: number): Float32Array | undefined {
    const have = raw != null && raw.length === AUDIO_BANDS;
    if (!have && this.last === null) return undefined;
    const dt = this.last === null ? 0 : nowMs - this.last;
    let peak = 0;
    for (let i = 0; i < AUDIO_BANDS; i++) {
      const target = have ? (raw[i] as number) / 255 : 0;
      // The first reading is taken as is; later ones follow with attack / release.
      const v =
        this.last === null
          ? clamp01(target)
          : followLevel(this.values[i] as number, target, dt, this.attackMs, this.releaseMs);
      this.values[i] = v;
      if (v > peak) peak = v;
    }
    this.last = nowMs;
    if (!have && peak < BAND_GONE) {
      this.reset();
      return undefined;
    }
    return this.values;
  }

  /** Forgets the history (the frame loop stopped): the spectrum is unavailable until new data. */
  reset(): void {
    this.values.fill(0);
    this.last = null;
  }
}

/** Length of the window over which key presses are turned into a rate. */
export const TYPING_WINDOW_MS = 1500;
/** Keys per second that map to a typing rate of 1. */
export const TYPING_FULL_RATE = 10;

/**
 * Turns a monotonic key-press COUNT (never which keys) into keys per second over a sliding window,
 * then into 0..1 (`TYPING_FULL_RATE` keys/s and above = 1). Pure apart from its own history, which
 * is a handful of (time, count) pairs.
 */
export class TypingMeter {
  private readonly history: { t: number; n: number }[] = [];
  private readonly follower = new LevelFollower(120, 450);

  constructor(
    private readonly windowMs = TYPING_WINDOW_MS,
    private readonly fullRate = TYPING_FULL_RATE,
  ) {}

  /** Raw keys per second over the window ending at `nowMs`. */
  rate(count: number, nowMs: number): number {
    const h = this.history;
    h.push({ t: nowMs, n: count });
    // Keep exactly one sample at or before the window start as the baseline.
    let drop = 0;
    while (drop + 1 < h.length && (h[drop + 1] as { t: number }).t <= nowMs - this.windowMs) drop++;
    if (drop > 0) h.splice(0, drop);
    const base = h[0] as { t: number; n: number };
    const pressed = Math.max(0, count - base.n);
    return pressed / (this.windowMs / 1000);
  }

  /** Feeds the current counter value; returns the smoothed typing rate in 0..1. */
  update(count: number, nowMs: number): number {
    return this.follower.update(clamp01(this.rate(count, nowMs) / this.fullRate), nowMs);
  }

  /** No fresh count is available: the level decays towards 0, the press history stays. */
  decay(nowMs: number): number {
    return this.follower.update(0, nowMs);
  }

  /** Drops the history (the frame loop stopped), so presses before a pause never leak into after. */
  reset(): void {
    this.history.length = 0;
    this.follower.reset();
  }

  get level(): number {
    return this.follower.level;
  }
}

/** Local time of day as a fraction of the day: 0 = midnight, 0.5 = noon. Pure. */
export function dayPhaseOf(date: Date): number {
  const seconds = date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
  return (seconds + date.getMilliseconds() / 1000) / 86400;
}

let dayOverride: number | null = null;

/** Dev / test hook (`?day=<0..1>` in the mock): pins the time of day; `null` returns to the clock. */
export function overrideDayPhase(phase: number | null): void {
  dayOverride = phase === null || !Number.isFinite(phase) ? null : ((phase % 1) + 1) % 1;
}

/** Reads the local clock (the only place themes' time of day comes from); honours the override. */
export function readDayPhase(now: () => Date = () => new Date()): number {
  return dayOverride ?? dayPhaseOf(now());
}

/** The clock is read this often; in between the value is eased, not re-read. */
export const DAY_READ_MS = 1000;
/** Time constant of the easing, so a change of the clock (or an override) never jumps. */
export const DAY_EASE_MS = 1500;

/**
 * Follows the time of day: reads the source about once a second and eases towards it along the
 * shortest way round the clock (23:59 to 00:00 is a small step, not a jump). The first reading is
 * taken as is.
 */
export class DayFollower {
  private value: number | null = null;
  private target = 0;
  private lastRead = Number.NEGATIVE_INFINITY;
  private last = 0;

  constructor(private readonly source: () => number = () => readDayPhase()) {}

  update(nowMs: number): number {
    if (nowMs - this.lastRead >= DAY_READ_MS) {
      this.target = this.source();
      this.lastRead = nowMs;
    }
    if (this.value === null) {
      this.value = this.target;
    } else {
      let diff = this.target - this.value;
      diff -= Math.round(diff); // shortest way round, in -0.5..0.5
      const dt = Math.max(0, nowMs - this.last);
      const k = 1 - Math.exp(-dt / DAY_EASE_MS);
      this.value = (((this.value + diff * k) % 1) + 1) % 1;
    }
    this.last = nowMs;
    return this.value;
  }

  reset(): void {
    this.value = null;
    this.lastRead = Number.NEGATIVE_INFINITY;
  }
}

/** The values a theme receives, mutable so the host reuses one object. */
export interface LiveInput {
  pointerX: number;
  pointerY: number;
  pointerDown: boolean;
  clicks: number;
  audioLevel: number;
  /** Smoothed spectrum, one reused array; absent while unavailable (themes use `audioLevel`). */
  audioBands?: Float32Array;
  typingRate: number;
  /** Time of day 0..1; present only while the "time of day" reaction is on. */
  dayPhase?: number;
  /** Smoothed PC load 0..1; present only while the "PC load" reaction is on and readable. */
  load?: number;
  /** Battery charge 0..1; present only while the reaction is on and the PC has a battery. */
  battery?: number;
  /** 0 = the desktop is in front, 1 = some application (eased); present only while the reaction is on. */
  focus?: number;
}

/**
 * Which inputs the user lets themes see. A switched-off input keeps its resting value (the pointer
 * stays where it was parked, clicks stay at 0, silence, no typing); `audioGain` scales the sound.
 */
export interface InputGate {
  cursor: boolean;
  clicks: boolean;
  audio: boolean;
  typing: boolean;
  /** Time of day (a clock read, nothing else). */
  time: boolean;
  /** Overall PC load (a percentage, nothing per process). */
  load: boolean;
  /** Battery charge (a percentage, nothing else). */
  battery: boolean;
  /** Desktop or application in front (one number, never a name). */
  focus: boolean;
  /** Linear gain on the audio level and the bands; 1 = unchanged. */
  audioGain: number;
}

export const OPEN_GATE: InputGate = Object.freeze({
  cursor: true,
  clicks: true,
  audio: true,
  typing: true,
  time: true,
  load: true,
  battery: true,
  focus: true,
  audioGain: 1,
});

/** Slider 0..100 (50 = unchanged) to a gain: 0 -> 0.25, 50 -> 1, 100 -> 4 (two octaves each way). */
export function sensitivityToGain(value: number): number {
  const v = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 50;
  return 2 ** ((v - 50) / 25);
}

/**
 * Turns pointer samples into theme input. A failed or unplaceable sample leaves the previous values
 * (the theme smooths the gaze itself); nothing about the samples is kept beyond these numbers.
 */
export class PointerInput {
  readonly input: LiveInput;
  private readonly counter = new ClickCounter();
  private readonly audio = new LevelFollower(AUDIO_ATTACK_MS, AUDIO_RELEASE_MS);
  private readonly bands = new BandFollower();
  private readonly typing = new TypingMeter();
  private readonly day: DayFollower;
  private readonly loadFollower = new LevelFollower(LOAD_EASE_MS, LOAD_EASE_MS);
  private readonly focusFollower = new LevelFollower(FOCUS_EASE_MS, FOCUS_EASE_MS);
  /** Bumped by every `suspend`; a ticket from before it marks a request that is now stale. */
  private epoch = 0;
  private gate: InputGate = OPEN_GATE;
  private readonly parked: { pointerX: number; pointerY: number };
  private readonly scaled = new Float32Array(AUDIO_BANDS);
  /** The real pointer (null = absent: off, or outside a bounded picture) and its eased copy. */
  private target: { x: number; y: number } | null = null;
  private readonly ease: PointerEase;
  private easeAt: number | null = null;

  constructor(
    parked: { pointerX: number; pointerY: number },
    dayPhase: () => number = () => readDayPhase(),
  ) {
    this.day = new DayFollower(dayPhase);
    this.parked = { ...parked };
    this.ease = createPointerEase(parked.pointerX, parked.pointerY);
    this.input = {
      pointerX: parked.pointerX,
      pointerY: parked.pointerY,
      pointerDown: false,
      clicks: 0,
      audioLevel: 0,
      typingRate: 0,
    };
  }

  /** Changes what themes may see; takes effect on the next sample (and now for what is held). */
  setGate(gate: InputGate): void {
    const was = this.gate;
    this.gate = gate;
    // A switched-off cursor is "absent": `easeStep` glides the gaze to rest instead of snapping.
    if (!gate.cursor && was.cursor) this.target = null;
    if (!gate.clicks) this.input.pointerDown = false;
    if (!gate.audio) {
      this.input.audioLevel = 0;
      delete this.input.audioBands;
    }
    if (!gate.typing) this.input.typingRate = 0;
    if (!gate.time) delete this.input.dayPhase;
    if (!gate.load) {
      delete this.input.load;
      this.loadFollower.reset();
    }
    if (!gate.battery) delete this.input.battery;
    if (!gate.focus) {
      delete this.input.focus;
      this.focusFollower.reset();
    }
    // Presses counted before typing was switched on belong to the past: start from a clean slate.
    if (gate.typing && !was.typing) this.typing.reset();
  }

  /** Take before sending a request; pass to `apply` / `applyFailure` with its answer. */
  ticket(): number {
    return this.epoch;
  }

  /**
   * Applies one sample. With a `ticket` taken before the request was sent, an answer that arrives
   * after a `suspend` is ignored: it would carry a stale audio level and a press count from before
   * the pause.
   */
  apply(
    sample: InputSample,
    canvas: { width: number; height: number },
    grid: GridRect,
    nowMs: number = performance.now(),
    ticket: number = this.epoch,
    origin: CanvasOrigin | null = null,
    anyClick = false,
    ownScreen = false,
  ): void {
    if (ticket !== this.epoch) return;
    const gate = this.gate;
    const p = gate.cursor ? mapPointer(sample, canvas, grid, origin, anyClick) : null;
    // A wallpaper belongs to its monitor: on another monitor the cursor is as good as gone.
    const elsewhere = ownScreen && !pointerInClient(sample);
    // The launcher's preview follows the cursor only while it is over the preview itself: over the
    // rest of the launcher, another window (or one covering the launcher) the gaze glides to rest
    // and a press is not ours.
    const away =
      elsewhere ||
      (origin !== null && !anyClick && (sample.over === false || !pointerInside(sample, origin)));
    if (!gate.cursor || away) this.target = null;
    else if (p) {
      this.input.pointerX = p.x;
      this.input.pointerY = p.y;
      this.target = { x: p.x, y: p.y };
    }
    // Followers always see the sample (their smoothing stays continuous); the gate decides what
    // reaches the theme. `primary` follows the user's "swap mouse buttons" setting.
    // In the launcher the picture is a part of the window: only a press on it counts.
    // A zone of a wallpaper counts every press, as a whole wallpaper does (`anyClick`), except one
    // made on another monitor.
    const clicks = this.counter.update(
      sample.primary,
      !elsewhere && (anyClick || !origin || (!away && pointerInside(sample, origin))),
    );
    this.input.clicks = gate.clicks ? clicks : 0;
    this.input.pointerDown = gate.clicks && this.counter.down;
    const level = this.audio.update(sample.audioPeak, nowMs);
    const bands = this.bands.update(sample.audioBands, nowMs);
    this.input.audioLevel = gate.audio ? Math.min(1, level * gate.audioGain) : 0;
    this.setBands(gate.audio ? this.scale(bands, gate.audioGain) : undefined);
    const typing = this.typing.update(sample.keyPresses, nowMs);
    this.input.typingRate = gate.typing ? typing : 0;
    this.applyDay(gate, nowMs);
    this.applyLoad(gate, sample.load, nowMs);
    this.applyBattery(gate, sample.battery);
    this.applyFocus(gate, sample.focus, nowMs);
  }

  private applyBattery(gate: InputGate, raw: number | null | undefined): void {
    // Off, or no battery / unknown charge: absent, never a made-up number.
    if (gate.battery && raw != null && Number.isFinite(raw)) this.input.battery = clamp01(raw);
    else delete this.input.battery;
  }

  private applyFocus(gate: InputGate, raw: number | null | undefined, nowMs: number): void {
    if (gate.focus && raw != null && Number.isFinite(raw)) {
      this.input.focus = this.focusFollower.update(raw, nowMs);
    } else {
      delete this.input.focus;
      this.focusFollower.reset();
    }
  }

  private applyDay(gate: InputGate, nowMs: number): void {
    if (gate.time) this.input.dayPhase = this.day.update(nowMs);
    else delete this.input.dayPhase;
  }

  private applyLoad(gate: InputGate, raw: number | null | undefined, nowMs: number): void {
    if (gate.load && raw != null && Number.isFinite(raw)) {
      this.input.load = this.loadFollower.update(raw, nowMs);
    } else {
      // Off, or the shell has no value (yet): absent, never a made-up number.
      delete this.input.load;
      this.loadFollower.reset();
    }
  }

  private scale(bands: Float32Array | undefined, gain: number): Float32Array | undefined {
    if (!bands || gain === 1) return bands;
    for (let i = 0; i < AUDIO_BANDS; i++) {
      this.scaled[i] = Math.min(1, (bands[i] as number) * gain);
    }
    return this.scaled;
  }

  /**
   * A sample could not be taken: the audio level and the typing rate decay towards silence, the
   * pointer and the click state stay.
   */
  applyFailure(nowMs: number = performance.now(), ticket: number = this.epoch): void {
    if (ticket !== this.epoch) return;
    const gate = this.gate;
    const level = this.audio.update(0, nowMs);
    this.input.audioLevel = gate.audio ? Math.min(1, level * gate.audioGain) : 0;
    const bands = this.bands.update(null, nowMs);
    this.setBands(gate.audio ? this.scale(bands, gate.audioGain) : undefined);
    const typing = this.typing.decay(nowMs);
    this.input.typingRate = gate.typing ? typing : 0;
    // The clock needs no shell; the load is not known now, so it is dropped until a sample works.
    this.applyDay(gate, nowMs);
    this.applyLoad(gate, null, nowMs);
    this.applyBattery(gate, null);
    this.applyFocus(gate, null, nowMs);
  }

  private setBands(bands: Float32Array | undefined): void {
    if (bands) this.input.audioBands = bands;
    else delete this.input.audioBands;
  }

  /**
   * Once per frame, before the theme reads `input`: replaces the pointer by its eased copy (it glides
   * to rest when the pointer is absent and eases back to it, see `pointer-ease.ts`). `nowMs` is any
   * steady clock; a host that never calls this keeps the raw value.
   */
  easeStep(nowMs: number): void {
    const dt = this.easeAt === null ? 0 : (nowMs - this.easeAt) / 1000;
    this.easeAt = nowMs;
    stepPointerEase(this.ease, this.target, this.parked.pointerX, this.parked.pointerY, dt);
    this.input.pointerX = this.ease.x;
    this.input.pointerY = this.ease.y;
  }

  /** The frame loop stopped: forget smoothing and press history so resuming starts clean. */
  suspend(): void {
    this.epoch++;
    this.easeAt = null;
    resumePointerEase(this.ease);
    this.audio.reset();
    this.bands.reset();
    delete this.input.audioBands;
    this.typing.reset();
    this.input.audioLevel = 0;
    this.input.typingRate = 0;
    this.day.reset();
    this.loadFollower.reset();
    delete this.input.load;
    delete this.input.battery;
    this.focusFollower.reset();
    delete this.input.focus;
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
  /** Bumped by `stop`: an answer to a request sent before it must not restart the loop. */
  private epoch = 0;

  constructor(
    private readonly request: () => Promise<void>,
    private minIntervalMs: number,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The shortest time between two requests from now on. */
  setMinInterval(ms: number): void {
    this.minIntervalMs = ms;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    this.epoch++;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.running) return;
      this.startedAt = this.now();
      const epoch = this.epoch;
      void this.request()
        .catch(() => undefined) // a failed sample (locked desktop) keeps the last values
        .then(() => {
          // After stop() (even if start() ran again) the restarted loop owns the schedule.
          if (!this.running || epoch !== this.epoch) return;
          this.schedule(Math.max(0, this.minIntervalMs - (this.now() - this.startedAt)));
        });
    }, delayMs);
  }
}
