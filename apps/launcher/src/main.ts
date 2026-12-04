import '@fontsource/jetbrains-mono/500.css';
import { CHARSETS, PRESETS, createRenderer, loadFont, type Renderer } from '@asci/engine';
import { launchInfo, probeCommands, reportProbe, reportStats } from './ipc';
import { fillEye, fillMarker } from './scene';
import { FrameWindow } from './stats';

const COLS = 168;
const ROWS = 74;
const FONT = { family: '"JetBrains Mono"', weight: 500 } as const;
const REPORT_EVERY_MS = 250;
const WINDOW_MS = 2000;

declare global {
  interface Window {
    /** Called by the Rust side only: stop or resume the frame loop. */
    __asciPause?: (paused: boolean) => void;
    /** Called by the Rust side only: show a message (text from the launcher process). */
    __asciNotice?: (text: string) => void;
  }
}

const canvas = document.querySelector<HTMLCanvasElement>('#view');
if (!canvas) throw new Error('Launcher markup is missing');

/** Shows a message from the shell in the notice bar (plain text, never markup). */
function showNotice(text: string): void {
  const bar = document.querySelector<HTMLElement>('#notice');
  if (!bar) return;
  bar.textContent = text;
  bar.hidden = text === '';
}

// Defined before the first IPC call: a notice that arrives later is delivered here, one that arrived
// earlier is part of `launch_info`.
window.__asciNotice = showNotice;

/** Which GPU the webview got (hybrid graphics): read once from a throwaway context. */
function gpuName(): string {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return 'no webgl2';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = info
    ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
    : String(gl.getParameter(gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
}

async function start(view: HTMLCanvasElement): Promise<void> {
  const info = await launchInfo(); // fails fast when IPC is not available (plain browser)
  if (info.notice) showNotice(info.notice);
  await loadFont({ ...FONT }, CHARSETS.ascii);
  const renderer: Renderer = createRenderer(view, {
    cols: COLS,
    rows: ROWS,
    font: { ...FONT },
    style: { ...PRESETS.crimson, charset: CHARSETS.symbols },
    fit: 'cover',
    onError: (err) => console.error(err),
  });

  const fit = (w: number, h: number): void =>
    renderer.resize(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  fit(window.innerWidth * devicePixelRatio, window.innerHeight * devicePixelRatio);
  new ResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry) return;
    const px = entry.devicePixelContentBoxSize?.[0];
    if (px) fit(px.inlineSize, px.blockSize);
    else
      fit(entry.contentRect.width * devicePixelRatio, entry.contentRect.height * devicePixelRatio);
  }).observe(view, { box: 'device-pixel-content-box' });

  const gpu = gpuName();
  const win = new FrameWindow(WINDOW_MS);
  const t0 = performance.now();
  let frames = 0;
  let firstFrameEpochMs: number | null = null;

  // No frame cap: the loop runs at the display refresh rate. It only stops while nobody can see
  // the window (minimised, or the desktop covered by a full-screen app in wallpaper mode).
  let paused = false;
  let rafId = 0;
  const frame = (nowMs: number): void => {
    const t = (nowMs - t0) / 1000;
    const grid = renderer.cells;
    if (info.debugMarker)
      fillMarker(grid.glyphs, grid.colors, grid.cols, grid.rows, renderer.ramp.lut);
    else fillEye(grid.glyphs, grid.colors, grid.cols, grid.rows, t, renderer.ramp.lut);
    renderer.draw(t);
    frames++;
    firstFrameEpochMs ??= performance.timeOrigin + performance.now();
    win.push(nowMs);

    rafId = requestAnimationFrame(frame);
  };
  rafId = requestAnimationFrame(frame);

  // WebView2 keeps `visibilityState` at "visible" for a minimised or covered window, so Rust (which
  // knows) calls this. Resuming schedules a frame at once; the idle gap is not a slow frame.
  window.__asciPause = (next: boolean): void => {
    if (next === paused) return;
    paused = next;
    if (paused) {
      cancelAnimationFrame(rafId);
    } else {
      win.reset();
      rafId = requestAnimationFrame(frame);
    }
  };

  // A timer, not the frame loop, reports: when the webview stops calling rAF (hidden, minimised) the
  // numbers must fall to zero instead of freezing at the last value.
  setInterval(() => {
    win.prune(performance.now());
    const s = win.summary();
    const grid = renderer.cells;
    void reportStats({
      frames,
      fps: s.fps,
      low1: s.low1,
      avgMs: s.avgMs,
      worstMs: s.worstMs,
      windowMs: WINDOW_MS,
      visibility: document.visibilityState,
      paused,
      canvasWidth: view.width,
      canvasHeight: view.height,
      cols: grid.cols,
      rows: grid.rows,
      devicePixelRatio,
      gpu,
      firstFrameEpochMs,
    }).catch((err: unknown) => console.error(err));
  }, REPORT_EVERY_MS);

  if (info.selftest) {
    setTimeout(() => {
      void probeCommands()
        .then(reportProbe)
        .catch((err: unknown) => console.error(err));
    }, 1000);
  }
}

start(canvas).catch((err: unknown) => console.error(err));
