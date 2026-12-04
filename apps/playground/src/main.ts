import '@fontsource/jetbrains-mono/400.css';
import {
  DEFAULT_CHARSET,
  PRESETS,
  createRenderer,
  loadFont,
  type FitMode,
  type PresetName,
  type Renderer,
} from '@asci/engine';
import { fillTestPattern } from './pattern';
import { FrameStats } from './stats';

const COLS = 168;
const ROWS = 74;
const FONT = { family: '"JetBrains Mono"', weight: 400 } as const;

const PRESET_KEYS: readonly PresetName[] = ['crimson', 'mono', 'amber', 'source'];
const TEST_IMAGES = ['eye', 'gradient', 'object'] as const;

const canvas = document.querySelector<HTMLCanvasElement>('#view');
const hud = document.querySelector<HTMLElement>('#hud');
const openButton = document.querySelector<HTMLButtonElement>('#open');
const fileInput = document.querySelector<HTMLInputElement>('#file');
if (!canvas || !hud || !openButton || !fileInput) throw new Error('Playground markup is missing');

const isPreset = (v: string | null): v is PresetName =>
  v !== null && (PRESET_KEYS as readonly string[]).includes(v);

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
  await loadFont(FONT, DEFAULT_CHARSET);

  const params = new URLSearchParams(location.search);
  let preset: PresetName = isPreset(params.get('preset'))
    ? (params.get('preset') as PresetName)
    : 'crimson';
  const fit: FitMode = params.get('fit') === 'contain' ? 'contain' : 'cover';

  const renderer: Renderer = createRenderer(canvas, {
    cols: COLS,
    rows: ROWS,
    charset: DEFAULT_CHARSET,
    font: FONT,
    style: PRESETS[preset],
    fit,
  });

  let sourceName = 'test pattern';
  let bitmap: ImageBitmap | null = null;
  const useSource = (src: HTMLImageElement | ImageBitmap | null, name: string): void => {
    bitmap?.close();
    bitmap = src instanceof ImageBitmap ? src : null;
    renderer.setSource(src);
    sourceName = name;
  };
  const setPreset = (name: PresetName): void => {
    preset = name;
    renderer.setStyle(PRESETS[name]);
  };

  const requested = params.get('image');
  if (requested && (TEST_IMAGES as readonly string[]).includes(requested)) {
    useSource(await loadUrl(`${import.meta.env.BASE_URL}test-images/${requested}.png`), requested);
  }

  const openFile = async (file: File): Promise<void> => {
    if (!file.type.startsWith('image/')) return;
    useSource(await createImageBitmap(file), file.name);
  };
  openButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) void openFile(file).catch(reportError);
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (file) void openFile(file).catch(reportError);
  });
  window.addEventListener('keydown', (e) => {
    const index = Number(e.key) - 1;
    const name = PRESET_KEYS[index];
    if (name) setPreset(name);
    else if (e.key === '0') useSource(null, 'test pattern');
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
    renderer.draw();

    if (now - lastHud > 250) {
      lastHud = now;
      const s = stats.summary(now);
      hud.textContent =
        `preset ${preset} (keys 1-4)  source ${sourceName}\n` +
        `grid ${COLS}x${ROWS}  ramp ${renderer.ramp.chars.length} glyphs\n` +
        `${s.fps.toFixed(1)} FPS  frame avg ${s.avgMs.toFixed(2)} ms  worst ${s.worstMs.toFixed(2)} ms`;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function reportError(err: unknown): void {
  if (hud) hud.textContent = `error: ${err instanceof Error ? err.message : String(err)}`;
}

start(canvas, hud, openButton, fileInput).catch(reportError);
