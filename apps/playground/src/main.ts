import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';
import {
  CHARSETS,
  PRESETS,
  createRenderer,
  glitchBurstInto,
  loadFont,
  type CharsetName,
  type Effects,
  type FitMode,
  type GlitchBurst,
  type MutableEffects,
  type PresetName,
  type Renderer,
} from '@asci/engine';
import { fillTestPattern } from './pattern';
import { FrameStats } from './stats';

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
  const weightParam = Number(params.get('weight'));
  let weight: Weight = (WEIGHTS as readonly number[]).includes(weightParam)
    ? (weightParam as Weight)
    : DEFAULT_WEIGHT;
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
  const startCols = gridCols !== null && gridCols >= 1 ? Math.round(gridCols) : COLS;
  const startRows = gridRows !== null && gridRows >= 1 ? Math.round(gridRows) : ROWS;
  const frozenTime = num('t');
  const staticEffects: Effects = {
    tear: num('tear') ?? 0,
    split: num('split') ?? 0,
    scan: num('scan') ?? 0,
    seed: num('seed') ?? 0,
  };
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
  const scratch: MutableEffects = { tear: 0, split: 0, scan: 0, seed: 0 };
  let burstCount = 0;
  let errorText = '';
  let errorAt = -Infinity;
  const fail = (err: unknown, sticky = false): void => {
    errorText = err instanceof Error ? err.message : String(err);
    errorAt = sticky ? Infinity : performance.now(); // Infinity keeps it in the HUD
    console.error(err); // the HUD may be hidden (?hud=0)
  };
  if (requestedCharset !== null && !isCharset(requestedCharset)) {
    // e.g. ?charset=blocks: the bundled font has no block elements, so it is not offered.
    fail(`charset "${requestedCharset}" is not available; using symbols`);
  }

  // Both weights must be registered before the renderer measures and rasterises glyphs.
  await Promise.all(
    WEIGHTS.map((w) => loadFont({ family: FONT_FAMILY, weight: w }, CHARSETS.ascii)),
  );
  let preset: PresetName = isPreset(params.get('preset'))
    ? (params.get('preset') as PresetName)
    : 'crimson';
  const fit: FitMode = params.get('fit') === 'contain' ? 'contain' : 'cover';

  const makeRenderer = (cols: number, rows: number): Renderer =>
    createRenderer(canvas, {
      cols,
      rows,
      font: { family: FONT_FAMILY, weight },
      style: { ...PRESETS[preset], ...overrides, charset: CHARSETS[charsetName] },
      fit,
      onError: fail,
    });
  let renderer: Renderer;
  try {
    renderer = makeRenderer(startCols, startRows);
  } catch (err) {
    // e.g. a huge ?cols=/?rows=: show why and keep the page alive on the default grid.
    fail(new Error(`grid ${startCols}x${startRows} rejected: ${errMessage(err)}`), true);
    renderer = makeRenderer(COLS, ROWS);
  }

  let sourceName = 'test pattern';
  let bitmap: ImageBitmap | null = null;
  const useSource = (src: HTMLImageElement | ImageBitmap | null, name: string): void => {
    try {
      renderer.setSource(src); // throws for an unusable source and then keeps the previous one
    } catch (err) {
      if (src instanceof ImageBitmap) src.close();
      throw err;
    }
    bitmap?.close();
    bitmap = src instanceof ImageBitmap ? src : null;
    sourceName = name;
  };
  const guarded = (action: () => void): void => {
    try {
      action();
    } catch (err) {
      fail(err);
    }
  };
  const setPreset = (name: PresetName): void => {
    renderer.setStyle({ ...PRESETS[name], ...overrides });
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
    merged.seed = scratch.seed;
  };
  const toggleWeight = (): void => {
    const next: Weight = WEIGHTS[(WEIGHTS.indexOf(weight) + 1) % WEIGHTS.length] ?? DEFAULT_WEIGHT;
    renderer.setFont({ family: FONT_FAMILY, weight: next });
    weight = next;
  };

  const requested = params.get('image');
  if (requested && (TEST_IMAGES as readonly string[]).includes(requested)) {
    try {
      useSource(
        await loadUrl(`${import.meta.env.BASE_URL}test-images/${requested}.png`),
        requested,
      );
    } catch (err) {
      fail(err);
    }
  }

  const openFile = async (file: File): Promise<void> => {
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
    const index = Number(e.key) - 1;
    const name = PRESET_KEYS[index];
    if (name) guarded(() => setPreset(name));
    else if (e.key === '0') guarded(() => useSource(null, 'test pattern'));
    else if (e.key === 'c') guarded(cycleCharset);
    else if (e.key === 'b') guarded(toggleWeight);
    else if (e.key === 'g') fireBurst();
    else if (e.key === '[') guarded(() => stepGrid(-1));
    else if (e.key === ']') guarded(() => stepGrid(1));
  });

  canvas.addEventListener('pointerdown', fireBurst);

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

  const frame = (nowMs: number): void => {
    stats.push(nowMs, nowMs - lastMs);
    lastMs = nowMs;
    now = frozenTime ?? (nowMs - startMs) / 1000;
    if (sourceName === 'test pattern') {
      const grid = renderer.cells;
      fillTestPattern(grid.glyphs, grid.colors, grid.cols, grid.rows, now, renderer.ramp.lut);
    }
    try {
      // Static levels and the bursts combine by maximum; the host owns the clock.
      merged.tear = staticEffects.tear;
      merged.split = staticEffects.split;
      merged.scan = staticEffects.scan;
      merged.seed = staticEffects.seed;
      if (urlBurst) mergeBurst(urlBurst);
      for (const b of liveBursts) mergeBurst(b);
      renderer.setEffects(merged);
      renderer.draw(now);
    } catch (err) {
      fail(err); // a failing draw must not kill the loop
    }

    if (nowMs - lastHud > 250) {
      lastHud = nowMs;
      const s = stats.summary(nowMs);
      const style = renderer.style;
      hud.textContent =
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
