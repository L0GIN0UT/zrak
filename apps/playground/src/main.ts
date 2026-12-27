import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';
import {
  CHARSETS,
  DEFAULT_EFFECTS,
  PRESETS,
  createRenderer,
  customPalette,
  glitchBurstInto,
  loadFont,
  type CharsetName,
  type ColorMode,
  type Effects,
  type FitMode,
  type GlitchBurst,
  type MutableEffects,
  type PresetName,
  type PresetStyle,
  type RGB,
  type Renderer,
} from '@asci/engine';
import {
  AUDIO_BANDS,
  MAX_CATCH_UP_STEPS,
  SCHEME_PRESETS,
  THEMES,
  bandsLevel,
  normalizeScheme,
  songBands,
  type ColorScheme,
  type MutableThemeSurface,
  type SchemePresetId,
  type ThemeInput,
  type ThemeEntry,
  type ThemeRunner,
} from '@asci/themes';
import { createAudioFile } from './sound-bands';
import { fillTestPattern } from './pattern';
import { FrameStats } from './stats';

/** `audioBands` when there is no spectrum (an empty array means unavailable). */
const NO_BANDS = new Float32Array(0);
const COLS = 168;
const ROWS = 74;
/** Grid densities at the reference 168:74 ratio, stepped with the [ and ] keys. */
const GRIDS: ReadonlyArray<readonly [number, number]> = [
  [84, 37],
  [126, 56],
  [168, 74],
  [210, 93],
];
const BURST_SECONDS = 0.6;
const FONT_FAMILY = '"JetBrains Mono"';
const WEIGHTS = [400, 500, 600, 700] as const;
type Weight = (typeof WEIGHTS)[number];
// 700 slabs out at 100 % zoom (open counters close up and the dotted texture of the references
// is lost) and 400 is thin on a phone; 500 keeps the counters open with a little more ink.
const DEFAULT_WEIGHT: Weight = 500;
/**
 * Straight alpha: what Renderer.setSource expects from a bitmap (the UNPACK_* pixel-store flags
 * are ignored for ImageBitmap, these options decide). Colour conversion stays at the default so
 * Display-P3 or AdobeRGB photos are converted to sRGB instead of shifting.
 */
const BITMAP_OPTIONS = { premultiplyAlpha: 'none', colorSpaceConversion: 'default' } as const;
/** Largest side a dropped file is decoded at (the GPU limit is often 8192-16384). */
const MAX_SOURCE_SIDE = 4096;

const CHARSET_KEYS = Object.keys(CHARSETS) as CharsetName[];

const PRESET_KEYS: readonly PresetName[] = ['crimson', 'mono', 'amber', 'source'];
const TEST_IMAGES = ['eye', 'gradient', 'object', 'alpha'] as const;

const canvas = document.querySelector<HTMLCanvasElement>('#view');
const hud = document.querySelector<HTMLElement>('#hud');
const openButton = document.querySelector<HTMLButtonElement>('#open');
const fileInput = document.querySelector<HTMLInputElement>('#file');
if (!canvas || !hud || !openButton || !fileInput) throw new Error('Playground markup is missing');

const isPreset = (v: string | null): v is PresetName =>
  v !== null && (PRESET_KEYS as readonly string[]).includes(v);

const isCharset = (v: string | null): v is CharsetName =>
  v !== null && (CHARSET_KEYS as readonly string[]).includes(v);

/** Decodes a file; anything larger than MAX_SOURCE_SIDE is decoded downscaled. */
async function decodeFile(file: File): Promise<ImageBitmap> {
  const full = await createImageBitmap(file, BITMAP_OPTIONS);
  const longest = Math.max(full.width, full.height);
  if (longest <= MAX_SOURCE_SIDE) return full;
  const k = MAX_SOURCE_SIDE / longest;
  try {
    return await createImageBitmap(full, {
      ...BITMAP_OPTIONS,
      resizeWidth: Math.max(1, Math.round(full.width * k)),
      resizeHeight: Math.max(1, Math.round(full.height * k)),
      resizeQuality: 'high',
    });
  } finally {
    full.close();
  }
}

const hexRgb = (text: string): RGB | null =>
  /^[0-9a-f]{6}$/i.test(text)
    ? ([0, 2, 4].map((i) => Number.parseInt(text.slice(i, i + 2), 16)) as unknown as RGB)
    : null;

/** ?pal=<rrggbb>,<rrggbb>,<rrggbb> (dark, mid, light); null when absent or not understood. */
function paletteFromUrl(text: string | null): ColorMode | null {
  const [dark, mid, light, ...extra] = (text ?? '').split(',').map(hexRgb);
  return dark && mid && light && extra.length === 0 ? customPalette(dark, mid, light) : null;
}

/**
 * ?scheme=<preset id or rrggbb> recolours a theme; ?shadows=, ?highlights= and ?bg= (rrggbb)
 * override its tones (on the carmine scheme when ?scheme= is absent).
 */
function schemeFromUrl(params: URLSearchParams, fail: (err: unknown) => void): ColorScheme | null {
  const name = params.get('scheme');
  const extras = [
    ['shadows', 'shadows'],
    ['highlights', 'highlights'],
    ['bg', 'background'],
  ] as const;
  if (name === null && !extras.some(([param]) => params.has(param))) return null;
  const preset =
    name === null
      ? SCHEME_PRESETS.carmine
      : Object.hasOwn(SCHEME_PRESETS, name)
        ? SCHEME_PRESETS[name as SchemePresetId]
        : null;
  const raw: Record<string, unknown> = { ...(preset ?? { main: hexRgb(name ?? '') }) };
  for (const [param, key] of extras) {
    const value = params.get(param);
    if (value !== null) raw[key] = hexRgb(value);
  }
  const scheme = normalizeScheme(raw);
  if (!scheme) {
    fail(`colour scheme not understood (${Object.keys(SCHEME_PRESETS).join(', ')} or rrggbb)`);
  }
  return scheme;
}

async function loadUrl(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

async function start(
  canvas: HTMLCanvasElement,
  hud: HTMLElement,
  openButton: HTMLButtonElement,
  fileInput: HTMLInputElement,
): Promise<void> {
  const params = new URLSearchParams(location.search);
  if (params.get('hud') === '0') hud.style.display = 'none';
  // ?theme=eye runs an interactive theme instead of an image; ?script=<name>&t=<seconds> renders
  // its deterministic state for a scripted input (same pixels on every load).
  const themeParam = params.get('theme');
  // An explicit ?image= wins over ?theme=: the page then starts in image mode.
  const requested = params.get('image');
  const wantsImage = requested !== null && (TEST_IMAGES as readonly string[]).includes(requested);
  // ?video= starts in video mode: a URL value is loaded, an empty value waits for a dropped or opened
  // file. Like an image, it wins over ?theme=.
  const videoParam = params.get('video');
  const wantsVideo = videoParam !== null;
  const themeEntry: ThemeEntry | null =
    !wantsImage && !wantsVideo && themeParam !== null && Object.hasOwn(THEMES, themeParam)
      ? (THEMES[themeParam] ?? null)
      : null;
  const weightParam = Number(params.get('weight'));
  /** The weight of image mode: restored when a theme is left. */
  const plainWeight: Weight = (WEIGHTS as readonly number[]).includes(weightParam)
    ? (weightParam as Weight)
    : DEFAULT_WEIGHT;
  let weight: Weight = plainWeight;
  if (themeEntry && (WEIGHTS as readonly number[]).includes(themeEntry.theme.fontWeight)) {
    weight = themeEntry.theme.fontWeight as Weight;
  }
  const requestedCharset = params.get('charset');
  let charsetName: CharsetName = isCharset(requestedCharset) ? requestedCharset : 'symbols';
  // Optional numeric overrides on top of every preset: ?detail=&shoulder=&dither=
  const overrides: { detail?: number; shoulder?: number; dither?: number } = {};
  for (const key of ['detail', 'shoulder', 'dither'] as const) {
    const raw = params.get(key);
    const value = raw !== null && raw !== '' ? Number(raw) : Number.NaN;
    if (Number.isFinite(value)) overrides[key] = value;
  }
  const num = (key: string): number | null => {
    const raw = params.get(key);
    const value = raw !== null && raw !== '' ? Number(raw) : Number.NaN;
    return Number.isFinite(value) ? value : null;
  };
  const gridCols = num('cols');
  const gridRows = num('rows');
  const plainCols = gridCols !== null && gridCols >= 1 ? Math.round(gridCols) : COLS;
  const plainRows = gridRows !== null && gridRows >= 1 ? Math.round(gridRows) : ROWS;
  const startCols = themeEntry ? themeEntry.theme.grid.cols : plainCols;
  const startRows = themeEntry ? themeEntry.theme.grid.rows : plainRows;
  const frozenTime = num('t');
  const staticEffects: Effects = {
    tear: num('tear') ?? 0,
    split: num('split') ?? 0,
    scan: num('scan') ?? 0,
    seed: num('seed') ?? 0,
    splitCells: num('splitCells') ?? DEFAULT_EFFECTS.splitCells,
  };
  /** An explicit ?splitCells= is never overridden by a burst or a theme (even below the default). */
  const urlSplitCells = num('splitCells') !== null;
  const urlBurstStart = num('burst');
  const urlBurstDur = num('burstDur') ?? BURST_SECONDS;
  const urlBurstStrength = num('burstStrength') ?? 1;
  // Fixed pool of live bursts (clicks and the g key) and one reusable URL burst: the frame loop
  // never allocates. Levels combine by maximum, so a new click can never lower a running burst.
  const NEVER = -1e9;
  const urlBurst: GlitchBurst | null =
    urlBurstStart !== null
      ? {
          start: urlBurstStart,
          duration: urlBurstDur,
          strength: urlBurstStrength,
          seed: staticEffects.seed,
        }
      : null;
  const liveBursts: GlitchBurst[] = Array.from({ length: 4 }, () => ({
    start: NEVER,
    duration: BURST_SECONDS,
    strength: 1,
    seed: 0,
  }));
  const merged: MutableEffects = { ...staticEffects };
  const scratch: MutableEffects = { ...DEFAULT_EFFECTS };
  let burstCount = 0;
  let errorText = '';
  let errorAt = -Infinity;
  const fail = (err: unknown, sticky = false): void => {
    errorText = err instanceof Error ? err.message : String(err);
    errorAt = sticky ? Infinity : performance.now(); // Infinity keeps it in the HUD
    console.error(err); // the HUD may be hidden (?hud=0)
  };
  // An explicit ?image= wins over ?theme=, so an unknown theme name is only an error without it.
  if (themeParam !== null && !themeEntry && !wantsImage) {
    fail(`theme "${themeParam}" is not available (try: ${Object.keys(THEMES).join(', ')})`);
  }
  if (requestedCharset !== null && !isCharset(requestedCharset)) {
    // e.g. ?charset=blocks: the bundled font has no block elements, so it is not offered.
    fail(`charset "${requestedCharset}" is not available; using symbols`);
  }

  // Both weights must be registered before the renderer measures and rasterises glyphs.
  await Promise.all(
    WEIGHTS.map((w) => loadFont({ family: FONT_FAMILY, weight: w }, CHARSETS.ascii)),
  );
  // ?pal= recolours the mono preset (and starts on it); ?hue= and ?sat= shift the source preset.
  const palParam = params.get('pal');
  const palette = paletteFromUrl(palParam);
  if (palParam !== null && !palette) fail('pal needs three colours: rrggbb,rrggbb,rrggbb');
  const sourceColor: ColorMode = {
    mode: 'source',
    hue: num('hue') ?? 0,
    saturation: num('sat') ?? 1,
  };
  const presetStyle = (name: PresetName): PresetStyle => {
    if (name === 'source') return { ...PRESETS.source, color: sourceColor };
    if (name === 'mono' && palette) return { ...PRESETS.mono, color: palette };
    return PRESETS[name];
  };
  const requestedPreset = params.get('preset');
  let preset: PresetName = palette
    ? 'mono'
    : isPreset(requestedPreset)
      ? requestedPreset
      : 'crimson';
  const fit: FitMode = params.get('fit') === 'contain' ? 'contain' : 'cover';

  const themeAspect = themeEntry?.theme.cellAspect;
  const themeBackground = themeEntry?.theme.background;
  /** `themed` builds the renderer for the running theme (its charset, aspect, weight, background). */
  const makeRenderer = (cols: number, rows: number, themed: boolean): Renderer =>
    createRenderer(canvas, {
      cols,
      rows,
      font: { family: FONT_FAMILY, weight },
      style: {
        ...presetStyle(preset),
        ...overrides,
        charset: themed && themeEntry ? themeEntry.theme.charset : CHARSETS[charsetName],
        ...(themed && themeBackground ? { background: [...themeBackground] } : {}),
      },
      fit,
      ...(themed && themeAspect !== undefined ? { cellAspect: themeAspect } : {}),
      onError: fail,
    });
  let renderer: Renderer;
  /** True when the theme-mode renderer could not be built and the image-mode one took over. */
  let themeFellBack = false;
  try {
    renderer = makeRenderer(startCols, startRows, themeEntry !== null);
  } catch (err) {
    // e.g. a huge ?cols=/?rows=: show why and keep the page alive on the default grid, in image
    // mode: the theme is left (its charset, aspect, background and weight no longer apply).
    fail(new Error(`grid ${startCols}x${startRows} rejected: ${errMessage(err)}`), true);
    themeFellBack = themeEntry !== null;
    weight = plainWeight;
    renderer = makeRenderer(COLS, ROWS, false);
  }

  /** Leaves theme mode; true when a theme was running (and the renderer was rebuilt). */
  let leaveTheme = (): boolean => false;
  let sourceName = 'test pattern';
  let bitmap: ImageBitmap | null = null;
  // Video playback: the element is the source; every decoded frame marks it for re-upload.
  let video: HTMLVideoElement | null = null;
  let videoFrameReady = false;
  let videoCallback = 0;
  const hasFrameCallback = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  const stopVideo = (): void => {
    const v = video;
    if (!v) return;
    video = null;
    if (videoCallback && hasFrameCallback) v.cancelVideoFrameCallback(videoCallback);
    videoCallback = 0;
    v.pause();
    const url = v.dataset.objectUrl;
    v.removeAttribute('src');
    v.load();
    if (url) URL.revokeObjectURL(url);
  };
  const startVideo = (v: HTMLVideoElement): void => {
    stopVideo();
    video = v;
    videoFrameReady = true;
    if (hasFrameCallback && frozenTime === null) {
      const tick = (): void => {
        videoFrameReady = true;
        videoCallback = v.requestVideoFrameCallback(tick);
      };
      videoCallback = v.requestVideoFrameCallback(tick);
    }
  };
  const useSource = (
    src: HTMLImageElement | ImageBitmap | HTMLVideoElement | null,
    name: string,
  ): void => {
    try {
      renderer.setSource(src); // throws for an unusable source and then keeps the previous one
    } catch (err) {
      if (src instanceof ImageBitmap) src.close();
      throw err;
    }
    // Only a usable source leaves theme mode (a no-op in image mode); the renderer is rebuilt with
    // the image-mode charset, grid, cell aspect, background and weight, so it takes the source again.
    if (leaveTheme() && src) renderer.setSource(src);
    bitmap?.close();
    bitmap = src instanceof ImageBitmap ? src : null;
    if (src instanceof HTMLVideoElement) startVideo(src);
    else stopVideo();
    sourceName = name;
  };
  /** Loads a video, seeks to ?t= when it is frozen, then shows it as the source. */
  const openVideo = async (url: string, name: string, owned: boolean): Promise<void> => {
    const v = document.createElement('video');
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = 'auto';
    if (owned) v.dataset.objectUrl = url;
    v.src = url;
    try {
      await new Promise<void>((resolve, reject) => {
        v.addEventListener('loadeddata', () => resolve(), { once: true });
        v.addEventListener('error', () => reject(new Error(`cannot decode "${name}"`)), {
          once: true,
        });
      });
      if (frozenTime !== null) {
        v.pause();
        const end = Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.001) : frozenTime;
        const target = Math.min(Math.max(0, frozenTime), end);
        if (Math.abs(v.currentTime - target) > 1e-3) {
          const seeked = new Promise<void>((resolve) =>
            v.addEventListener('seeked', () => resolve(), { once: true }),
          );
          v.currentTime = target;
          await seeked;
        }
      } else {
        await v.play();
      }
      useSource(v, name);
    } catch (err) {
      if (owned) URL.revokeObjectURL(url);
      throw err;
    }
  };
  const guarded = (action: () => void): void => {
    try {
      action();
    } catch (err) {
      fail(err);
    }
  };
  const setPreset = (name: PresetName): void => {
    renderer.setStyle({ ...presetStyle(name), ...overrides });
    preset = name;
  };
  const cycleCharset = (): void => {
    const next = CHARSET_KEYS[(CHARSET_KEYS.indexOf(charsetName) + 1) % CHARSET_KEYS.length];
    if (!next) return;
    renderer.setStyle({ charset: CHARSETS[next] });
    charsetName = next;
  };
  let gridIndex = GRIDS.reduce(
    (best, g, i) =>
      Math.abs(g[0] - startCols) < Math.abs((GRIDS[best] ?? g)[0] - startCols) ? i : best,
    0,
  );
  const stepGrid = (delta: number): void => {
    if (runner) return; // a theme owns its grid
    const next = GRIDS[Math.min(GRIDS.length - 1, Math.max(0, gridIndex + delta))];
    if (!next) return;
    renderer.setGrid(next[0], next[1]);
    gridIndex = GRIDS.indexOf(next);
  };
  let now = 0; // seconds on the page clock, updated by the frame loop
  const fireBurst = (): void => {
    // Reuse an expired slot, else replace the oldest one (the others are then newer and stronger).
    let slot = liveBursts[0] as GlitchBurst;
    for (const b of liveBursts) {
      if (now - b.start >= b.duration) {
        slot = b;
        break;
      }
      if (b.start < slot.start) slot = b;
    }
    slot.start = now;
    slot.seed = ++burstCount;
  };
  const mergeBurst = (b: GlitchBurst): void => {
    glitchBurstInto(scratch, now, b);
    if (scratch.tear <= 0 && scratch.split <= 0 && scratch.scan <= 0) return;
    merged.tear = Math.max(merged.tear, scratch.tear);
    merged.split = Math.max(merged.split, scratch.split);
    merged.scan = Math.max(merged.scan, scratch.scan);
    if (!urlSplitCells) merged.splitCells = Math.max(merged.splitCells, scratch.splitCells);
    merged.seed = scratch.seed;
  };
  const toggleWeight = (): void => {
    const next: Weight = WEIGHTS[(WEIGHTS.indexOf(weight) + 1) % WEIGHTS.length] ?? DEFAULT_WEIGHT;
    renderer.setFont({ family: FONT_FAMILY, weight: next });
    weight = next;
  };

  // ?day=<0..1> (0 = midnight, 0.5 = noon) and ?load=<0..1> feed FIXED values for themes that react
  // to the time of day / the PC load; nothing is read from the machine.
  const fixed01 = (key: string): number | null => {
    const raw = params.get(key);
    const v = raw === null || raw === '' ? Number.NaN : Number(raw);
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
  };
  const fixedDay = fixed01('day');
  const fixedLoad = fixed01('load');
  const liveFixed: { dayPhase?: number; load?: number } = {};
  if (fixedDay !== null) liveFixed.dayPhase = fixedDay;
  if (fixedLoad !== null) liveFixed.load = fixedLoad;
  /** A scripted input with the fixed day / load added (scripts know nothing about them). */
  const withFixed = (input: ThemeInput): ThemeInput =>
    fixedDay === null && fixedLoad === null ? input : { ...input, ...liveFixed };
  // --- interactive theme ----------------------------------------------------------------------
  const themeSeed = num('seed') ?? 1;
  const requestedScript = params.get('script');
  const activeEntry = themeFellBack ? null : themeEntry;
  const scriptName = requestedScript ?? (activeEntry && frozenTime !== null ? 'rest' : null);
  const script =
    activeEntry && scriptName !== null && Object.hasOwn(activeEntry.scripts, scriptName)
      ? (activeEntry.scripts[scriptName] ?? null)
      : null;
  if (activeEntry && scriptName !== null && !script) {
    fail(
      `script "${scriptName}" is not available (try: ${Object.keys(activeEntry.scripts).join(', ')})`,
    );
  }
  // A scripted theme with ?t= is rendered once, at that time: no live stepping.
  const deterministic = activeEntry !== null && script !== null && frozenTime !== null;
  let runner: ThemeRunner<unknown> | null = null;
  if (activeEntry) {
    runner =
      deterministic && script
        ? activeEntry.runScript(themeSeed, (t) => withFixed(script(t)), frozenTime ?? 0)
        : activeEntry.createRunner(themeSeed);
    sourceName = `theme ${activeEntry.theme.id}`;
    runner.setScheme(schemeFromUrl(params, fail));
    const background = runner.background;
    if (background) renderer.setStyle({ background: [...background] });
  }
  // The surface a theme draws on: the live engine buffers plus a frozen copy of the characters
  // (the theme never sees the engine's ramp), refreshed only when the ramp object changes.
  let surfaceRamp = renderer.ramp;
  const themeSurface: MutableThemeSurface = {
    cols: renderer.cells.cols,
    rows: renderer.cells.rows,
    cellAspect: themeAspect ?? 2 / 3,
    glyphs: renderer.cells.glyphs,
    colors: renderer.cells.colors,
    chars: Object.freeze([...surfaceRamp.chars]),
    coverage: Object.freeze(Array.from(surfaceRamp.coverage)),
  };
  const themeFx: MutableEffects = { ...DEFAULT_EFFECTS };
  let themeBroken = false;
  // Live input: the mouse in surface units (+-1 is the edge of the letterboxed grid rectangle);
  // parked far away (where the theme's own "rest" script parks it) until the mouse has moved.
  const parked = themeEntry?.scripts.rest?.(0);
  const liveInput = {
    pointerX: parked?.pointerX ?? -1.4,
    pointerY: parked?.pointerY ?? -1,
    pointerDown: false,
    clicks: 0,
    audioLevel: 0,
    audioBands: NO_BANDS as ArrayLike<number>,
    typingRate: 0,
  };
  Object.assign(liveInput, liveFixed);
  const updatePointer = (e: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const grid = renderer.layout; // device pixels, with the letterbox offset
    if (grid.width <= 0 || grid.height <= 0) return;
    const px = (e.clientX - rect.left) * (canvas.width / rect.width);
    const py = (e.clientY - rect.top) * (canvas.height / rect.height);
    liveInput.pointerX = (px - grid.originX - grid.width / 2) / (grid.width / 2);
    liveInput.pointerY = (py - grid.originY - grid.height / 2) / (grid.height / 2);
  };
  if (runner) {
    window.addEventListener('pointermove', (e) => {
      if (runner) updatePointer(e);
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (!runner || e.button !== 0) return;
      updatePointer(e); // the press carries its own position (touch has no preceding move)
      liveInput.pointerDown = true;
      liveInput.clicks++;
    });
    window.addEventListener('pointerup', () => {
      liveInput.pointerDown = false;
    });
  }
  // Typing rate for a human trying a theme without the launcher: only the TIMES of keydown events
  // on this page are kept (never which key), in a small ring, and reduced to 0..1 (10 keys/s = 1)
  // over a 1.5 s window. Nothing is stored or sent.
  const TYPING_WINDOW_MS = 1500;
  const TYPING_FULL_KEYS_PER_S = 10;
  const keyTimes = new Float64Array(64).fill(-Infinity);
  let keyHead = 0;
  if (runner) {
    window.addEventListener('keydown', (e) => {
      if (!runner || e.repeat) return;
      keyTimes[keyHead] = performance.now();
      keyHead = (keyHead + 1) % keyTimes.length;
    });
  }
  const typingRate = (nowMs: number): number => {
    let n = 0;
    for (const t of keyTimes) if (nowMs - t <= TYPING_WINDOW_MS) n++;
    return Math.min(1, n / (TYPING_WINDOW_MS / 1000) / TYPING_FULL_KEYS_PER_S);
  };
  // ?audio=<0..1> holds a constant sound level, ?audio=beat is a synthetic 120 BPM pulse over a quiet
  // bed (the microphone is never opened).
  const audioParam = params.get('audio');
  // ?audio=beat now feeds the 32 bands of a synthetic song (kick, snare, hats, bass, melody) and the
  // level derived from them; ?audio=file adds a button that plays a local audio file through
  // WebAudio and reduces its spectrum to the same 32 bands.
  const audioConst =
    audioParam !== null && audioParam !== 'beat' && audioParam !== 'file' ? Number(audioParam) : 0;
  const songScratch = new Float32Array(AUDIO_BANDS);
  const audioFile =
    audioParam === 'file' && runner ? createAudioFile(document.body, AUDIO_BANDS) : null;
  /** Fills the audio fields of the live input for theme time `time`. */
  const feedAudio = (time: number): void => {
    if (audioParam === 'beat') {
      songBands(time, songScratch);
      liveInput.audioBands = songScratch;
      liveInput.audioLevel = bandsLevel(songScratch);
    } else if (audioFile) {
      audioFile.update();
      liveInput.audioBands = audioFile.active() ? audioFile.bands : NO_BANDS;
      liveInput.audioLevel = audioFile.active() ? bandsLevel(audioFile.bands) : 0;
    } else {
      liveInput.audioBands = NO_BANDS;
      liveInput.audioLevel = Number.isFinite(audioConst) ? Math.min(1, Math.max(0, audioConst)) : 0;
    }
  };
  leaveTheme = (): boolean => {
    if (!runner) return false;
    // Back to the image-mode renderer: charset, grid, cell aspect, background and weight. The new
    // renderer is built before the old one is disposed, so a failure never leaves a dead renderer.
    const themeWeight = weight;
    weight = plainWeight;
    let next: Renderer;
    try {
      next = makeRenderer(plainCols, plainRows, false);
    } catch (err) {
      fail(new Error(`grid ${plainCols}x${plainRows} rejected: ${errMessage(err)}`), true);
      try {
        next = makeRenderer(COLS, ROWS, false);
      } catch (err2) {
        weight = themeWeight; // keep the theme running on its own renderer
        fail(err2);
        return false;
      }
    }
    runner = null;
    renderer.dispose();
    renderer = next;
    gridIndex = GRIDS.reduce(
      (best, g, i) =>
        Math.abs(g[0] - plainCols) < Math.abs((GRIDS[best] ?? g)[0] - plainCols) ? i : best,
      0,
    );
    fitCanvas(canvas.width, canvas.height);
    return true;
  };

  if (requested && wantsImage) {
    try {
      useSource(
        await loadUrl(`${import.meta.env.BASE_URL}test-images/${requested}.png`),
        requested,
      );
    } catch (err) {
      fail(err);
    }
  }

  if (wantsVideo && videoParam !== '' && videoParam !== '1') {
    try {
      await openVideo(videoParam, videoParam, false);
    } catch (err) {
      fail(err);
    }
  }

  const openFile = async (file: File): Promise<void> => {
    if (file.type.startsWith('video/')) {
      await openVideo(URL.createObjectURL(file), file.name, true);
      return;
    }
    if (!file.type.startsWith('image/')) return;
    useSource(await decodeFile(file), file.name);
  };
  openButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) void openFile(file).catch(fail);
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (file) void openFile(file).catch(fail);
  });
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // A theme owns its look (palette, weight, charset): the preset and weight keys do not apply.
    if (runner && (PRESET_KEYS[Number(e.key) - 1] || e.key === 'b')) return;
    const index = Number(e.key) - 1;
    const name = PRESET_KEYS[index];
    if (name) guarded(() => setPreset(name));
    else if (e.key === '0') guarded(() => useSource(null, 'test pattern'));
    else if (e.key === 'c') guarded(() => (runner ? undefined : cycleCharset()));
    else if (e.key === 'b') guarded(toggleWeight);
    else if (e.key === 'g') {
      if (!runner) fireBurst();
    } else if (e.key === '[') guarded(() => stepGrid(-1));
    else if (e.key === ']') guarded(() => stepGrid(1));
  });

  canvas.addEventListener('pointerdown', () => {
    if (!runner) fireBurst();
  });

  const fitCanvas = (w: number, h: number): void => {
    renderer.resize(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  };
  fitCanvas(window.innerWidth * devicePixelRatio, window.innerHeight * devicePixelRatio);
  new ResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry) return;
    const px = entry.devicePixelContentBoxSize?.[0];
    if (px) fitCanvas(px.inlineSize, px.blockSize);
    else
      fitCanvas(
        entry.contentRect.width * devicePixelRatio,
        entry.contentRect.height * devicePixelRatio,
      );
  }).observe(canvas, { box: 'device-pixel-content-box' });

  const stats = new FrameStats(2000);
  const startMs = performance.now();
  let lastMs = startMs;
  let lastHud = 0;

  /**
   * Live stepping: a script is sampled at the start of every fixed step (like `runScript`), the
   * pointer input is held for the whole call. A long stall is skipped, not replayed.
   */
  const advanceTheme = (r: ThemeRunner<unknown>, toTime: number): void => {
    if (!script) {
      liveInput.typingRate = typingRate(performance.now());
      feedAudio(toTime);
      r.advance(toTime, liveInput);
      return;
    }
    const step = themeEntry?.theme.step ?? 1 / 120;
    if (toTime - r.time > MAX_CATCH_UP_STEPS * step) {
      r.advance(toTime - MAX_CATCH_UP_STEPS * step, withFixed(script(r.time)));
    }
    for (let n = 0; n < MAX_CATCH_UP_STEPS && r.time + step <= toTime + 1e-6; n++) {
      r.advance(r.time + step, withFixed(script(r.time)));
    }
  };

  const frame = (nowMs: number): void => {
    stats.push(nowMs, nowMs - lastMs);
    lastMs = nowMs;
    now = frozenTime ?? (nowMs - startMs) / 1000;
    if (runner && !themeBroken) {
      try {
        if (!deterministic) advanceTheme(runner, now);
        const grid = renderer.cells; // replaced by setGrid: re-read every frame
        themeSurface.cols = grid.cols;
        themeSurface.rows = grid.rows;
        themeSurface.glyphs = grid.glyphs;
        themeSurface.colors = grid.colors;
        if (renderer.ramp !== surfaceRamp) {
          surfaceRamp = renderer.ramp;
          themeSurface.chars = Object.freeze([...surfaceRamp.chars]);
          themeSurface.coverage = Object.freeze(Array.from(surfaceRamp.coverage));
        }
        runner.render(themeSurface, themeFx);
      } catch (err) {
        // A throwing theme must not kill the frame loop: report once, keep the last picture.
        themeBroken = true;
        fail(err, true);
      }
    } else if (!runner && sourceName === 'test pattern') {
      const grid = renderer.cells;
      fillTestPattern(grid.glyphs, grid.colors, grid.cols, grid.rows, now, renderer.ramp.lut);
    }
    try {
      // A new video frame (or, without requestVideoFrameCallback, every frame) is re-uploaded.
      if (video && frozenTime === null && (videoFrameReady || !hasFrameCallback)) {
        renderer.updateSource();
        videoFrameReady = false;
      }
      // Static levels and the bursts combine by maximum; the host owns the clock.
      merged.tear = staticEffects.tear;
      merged.split = staticEffects.split;
      merged.scan = staticEffects.scan;
      merged.seed = staticEffects.seed;
      merged.splitCells = staticEffects.splitCells;
      if (urlBurst) mergeBurst(urlBurst);
      for (const b of liveBursts) mergeBurst(b);
      if (runner && !themeBroken && (themeFx.tear > 0 || themeFx.split > 0 || themeFx.scan > 0)) {
        merged.tear = Math.max(merged.tear, themeFx.tear);
        merged.split = Math.max(merged.split, themeFx.split);
        merged.scan = Math.max(merged.scan, themeFx.scan);
        if (!urlSplitCells) merged.splitCells = Math.max(merged.splitCells, themeFx.splitCells);
        merged.seed = themeFx.seed;
      }
      renderer.setEffects(merged);
      renderer.draw(now);
    } catch (err) {
      fail(err); // a failing draw must not kill the loop
    }

    if (nowMs - lastHud > 250) {
      lastHud = nowMs;
      const s = stats.summary(nowMs);
      const style = renderer.style;
      const themeLine = runner
        ? `${runner.describe()}\n` +
          `theme ${themeEntry?.theme.id ?? ''}${scriptName ? ` script ${scriptName}` : ''}  t ${now.toFixed(2)}${deterministic ? ' (fixed)' : ''}\n`
        : '';
      hud.textContent =
        themeLine +
        `preset ${preset} (keys 1-4)  source ${sourceName}\n` +
        `charset ${charsetName} (c)  weight ${renderer.font.weight ?? 400} (b)\n` +
        `detail ${style.detail.toFixed(2)}  shoulder ${style.shoulder.toFixed(2)}  dither ${style.dither.toFixed(2)}\n` +
        `grid ${renderer.cells.cols}x${renderer.cells.rows} ([ ])  glitch g/click  ramp ${renderer.ramp.chars.length} glyphs\n` +
        `${s.fps.toFixed(1)} FPS  frame avg ${s.avgMs.toFixed(2)} ms  worst ${s.worstMs.toFixed(2)} ms` +
        (nowMs - errorAt < 6000 ? `\nerror: ${errorText}` : '');
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function reportError(err: unknown): void {
  console.error(err);
  if (hud) hud.textContent = `error: ${errMessage(err)}`;
}

start(canvas, hud, openButton, fileInput).catch(reportError);
