import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import {
  CHARSETS,
  PRESETS,
  createRenderer,
  loadFont,
  type CharsetName,
  type FitMode,
  type PresetName,
  type Renderer,
} from '@asci/engine';
import { fillTestPattern } from './pattern';
import { FrameStats } from './stats';

const COLS = 168;
const ROWS = 74;
const FONT_FAMILY = '"JetBrains Mono"';
const WEIGHTS = [400, 700] as const;
type Weight = (typeof WEIGHTS)[number];
// Bold gets closest to the reference density: white areas read as solid, not grey and thin.
const DEFAULT_WEIGHT: Weight = 700;
/** Largest side a dropped file is decoded at (the GPU limit is often 8192-16384). */
const MAX_SOURCE_SIDE = 4096;

const CHARSET_KEYS = Object.keys(CHARSETS) as CharsetName[];

const PRESET_KEYS: readonly PresetName[] = ['crimson', 'mono', 'amber', 'source'];
const TEST_IMAGES = ['eye', 'gradient', 'object'] as const;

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
  const full = await createImageBitmap(file);
  const longest = Math.max(full.width, full.height);
  if (longest <= MAX_SOURCE_SIDE) return full;
  const k = MAX_SOURCE_SIDE / longest;
  try {
    return await createImageBitmap(full, {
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
  const detailParam = params.get('detail');
  const detail = detailParam !== null && detailParam !== '' ? Number(detailParam) : Number.NaN;
  const detailPatch = Number.isFinite(detail) ? { detail } : {};
  let errorText = '';
  let errorAt = -Infinity;
  const fail = (err: unknown): void => {
    errorText = err instanceof Error ? err.message : String(err);
    errorAt = performance.now();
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

  const renderer: Renderer = createRenderer(canvas, {
    cols: COLS,
    rows: ROWS,
    font: { family: FONT_FAMILY, weight },
    style: { ...PRESETS[preset], ...detailPatch, charset: CHARSETS[charsetName] },
    fit,
  });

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
    renderer.setStyle({ ...PRESETS[name], ...detailPatch });
    preset = name;
  };
  const cycleCharset = (): void => {
    const next = CHARSET_KEYS[(CHARSET_KEYS.indexOf(charsetName) + 1) % CHARSET_KEYS.length];
    if (!next) return;
    renderer.setStyle({ charset: CHARSETS[next] });
    charsetName = next;
  };
  const toggleWeight = (): void => {
    const next: Weight = weight === 700 ? 400 : 700;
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

  const frame = (now: number): void => {
    stats.push(now, now - lastMs);
    lastMs = now;
    if (sourceName === 'test pattern') {
      fillTestPattern(
        renderer.cells.glyphs,
        renderer.cells.colors,
        COLS,
        ROWS,
        (now - startMs) / 1000,
        renderer.ramp.lut,
      );
    }
    try {
      renderer.draw();
    } catch (err) {
      fail(err); // a failing draw must not kill the loop
    }

    if (now - lastHud > 250) {
      lastHud = now;
      const s = stats.summary(now);
      const style = renderer.style;
      hud.textContent =
        `preset ${preset} (keys 1-4)  source ${sourceName}\n` +
        `charset ${charsetName} (c)  weight ${renderer.font.weight ?? 400} (b)  detail ${style.detail.toFixed(2)}\n` +
        `grid ${COLS}x${ROWS}  ramp ${renderer.ramp.chars.length} glyphs\n` +
        `${s.fps.toFixed(1)} FPS  frame avg ${s.avgMs.toFixed(2)} ms  worst ${s.worstMs.toFixed(2)} ms` +
        (now - errorAt < 6000 ? `\nerror: ${errorText}` : '');
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function reportError(err: unknown): void {
  if (hud) hud.textContent = `error: ${err instanceof Error ? err.message : String(err)}`;
}

start(canvas, hud, openButton, fileInput).catch(reportError);
