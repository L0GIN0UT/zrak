import type { MutableEffects } from '@asci/engine';

/** What a theme listens to; shown on its card before it is launched. */
export type ThemeReaction = 'pointer' | 'click' | 'audio' | 'typing' | 'time' | 'load';

/** Number of spectrum bands in `ThemeInput.audioBands`. */
export const AUDIO_BANDS = 32;

/**
 * Smoothed input VALUES, never raw events. A theme sees nothing else of the user's machine.
 */
export interface ThemeInput {
  /**
   * Pointer in surface units: (0, 0) is the centre of the theme surface, +-1 is its left/right edge
   * horizontally and its top/bottom edge vertically (+Y is down). Values beyond +-1 mean the cursor
   * is outside the surface (the launcher feeds the global cursor).
   */
  readonly pointerX: number;
  readonly pointerY: number;
  readonly pointerDown: boolean;
  /** Monotonically increasing count of primary-button presses; themes detect edges from it. */
  readonly clicks: number;
  /** 0..1, 0 when unavailable. */
  readonly audioLevel: number;
  /**
   * Spectrum of the system sound: `AUDIO_BANDS` log-spaced bands from low to high, each 0..1.
   * Absent or empty when unavailable; a theme must then fall back to `audioLevel`.
   * The host reuses one array: read it during `update`, never keep a reference.
   */
  readonly audioBands?: ArrayLike<number>;
  /** 0..1, 0 when unavailable. Only a derived rate, never what was typed. */
  readonly typingRate: number;
  /**
   * Local time of day as a fraction of the day: 0 = midnight, 0.25 = 06:00, 0.5 = noon, 0.75 = 18:00.
   * Eased by the host so it never jumps. Themes are pure and have no clock: the host supplies this
   * value, and it is absent when the "time of day" reaction is off (see `daylight`).
   */
  readonly dayPhase?: number;
  /**
   * Overall load of the PC, 0..1, smoothed by the host (CPU, or the busier of CPU and GPU).
   * Absent when the "PC load" reaction is off or the load cannot be read. Never per-process data.
   */
  readonly load?: number;
}

/** The engine cell buffers plus the characters, so a theme can pick glyphs by character. */
export interface ThemeSurface {
  readonly cols: number;
  readonly rows: number;
  /** Cell width / height. */
  readonly cellAspect: number;
  /** Glyph index per cell, row-major; 0 is an empty cell. */
  readonly glyphs: Uint16Array;
  /** RGB per cell, 3 bytes each. */
  readonly colors: Uint8Array;
  /**
   * Frozen characters of the glyph indices (`chars[0]` is the empty cell). The host passes the
   * SAME array object while the charset is unchanged, so a theme may cache lookups by identity.
   */
  readonly chars: readonly string[];
  /**
   * Frozen ink coverage per character, parallel to `chars` (`coverage[0]` is 0 for the empty cell,
   * the rest ascending), so a theme can map brightness to a glyph linearly in coverage like the
   * engine does. Same identity rules as `chars`.
   */
  readonly coverage: readonly number[];
}

/** A surface whose fields a host reuses between frames. */
export type MutableThemeSurface = { -readonly [K in keyof ThemeSurface]: ThemeSurface[K] };

/**
 * A theme is plain data plus pure functions: it receives input values and draws cells. It never
 * touches the DOM, timers, network, storage, `Math.random`, `Date` or `performance`.
 */
export interface ThemeDefinition<S> {
  readonly id: string;
  readonly name: string;
  readonly reacts: readonly ThemeReaction[];
  readonly grid: { readonly cols: number; readonly rows: number };
  /** The theme owns its charset (a ramp is built from it by measured ink coverage). */
  readonly charset: string;
  readonly fontWeight: number;
  /** Colour of everything that is not glyph ink (engine `Style.background`); default black. */
  readonly background?: readonly [number, number, number];
  /** Cell width / height the art is drawn for; the host should lay the grid out with it. */
  readonly cellAspect?: number;
  /** Fixed simulation step in seconds: `update` is always called with `dt === step`. */
  readonly step: number;
  create(seed: number): S;
  update(state: S, input: ThemeInput, dt: number): void;
  /**
   * Fills the surface and sets EVERY effect level (the host reuses the object, so a field the
   * theme does not set keeps a stale value); allocates nothing on the steady path.
   */
  render(state: S, surface: ThemeSurface, effects: MutableEffects): void;
  /** One-line debug read-out of the live values. */
  describe?(state: S): string;
}

/** Input as a pure function of time (deterministic scripts for tests and judged screenshots). */
export type InputScript = (t: number) => ThemeInput;

export const NEUTRAL_INPUT: ThemeInput = Object.freeze({
  pointerX: 0,
  pointerY: 0,
  pointerDown: false,
  clicks: 0,
  audioLevel: 0,
  typingRate: 0,
});
