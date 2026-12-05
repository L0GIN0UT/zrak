// Only the latin subsets of the two weights the themes use (SIL OFL 1.1, licence shipped next to
// the font files, see vite.config.ts). The CSP allows fonts from 'self' only.
import '@fontsource/jetbrains-mono/latin-600.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import { DEFAULT_EFFECTS, PRESETS, createRenderer, loadFont, type Renderer } from '@asci/engine';
import { THEMES, type MutableThemeSurface } from '@asci/themes';
import { PointerInput, PollLoop, ThemeClock } from './input';
import {
  launchInfo,
  type LaunchInfo,
  pointerSample,
  probeCommands,
  reportProbe,
  reportStats,
} from './ipc';
import { fillMarker } from './scene';
import { FrameWindow } from './stats';
import { resolveThemeId } from './theme-select';

const FONT_FAMILY = '"JetBrains Mono"';
const REPORT_EVERY_MS = 250;
const WINDOW_MS = 2000;
/** Pointer requests are at least this far apart (about 120 Hz); the theme smooths the gaze itself. */
const POINTER_INTERVAL_MS = 8;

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

/** Any failure while starting is shown on the notice line (and, in a selftest, reported to Rust). */
async function start(view: HTMLCanvasElement): Promise<void> {
  const info = await launchInfo(); // fails fast when IPC is not available (plain browser)
  try {
    await run(view, info);
  } catch (err) {
    console.error(err);
    const reason = err instanceof Error ? err.message : String(err);
    showNotice(`Could not start: ${reason}`);
    if (info.selftest) {
      await reportProbe({
        pointer: false,
        audio: false,
        wallpaper: false,
        ffmpegUnknownJobRejected: false,
        errors: [`start: ${reason}`],
      }).catch((e: unknown) => console.error(e));
    }
  }
}

async function run(view: HTMLCanvasElement, info: LaunchInfo): Promise<void> {
  const choice = resolveThemeId(info.theme, new Set(Object.keys(THEMES)));
  const notices = [choice.notice, info.notice].filter((n): n is string => !!n);
  if (notices.length > 0) showNotice(notices.join(' · '));
  /** A broken theme or renderer is reported once on the notice line; the app keeps running. */
  let reported = false;
  const fail = (err: unknown): void => {
    if (reported) return;
    reported = true;
    console.error(err);
    showNotice(`Theme problem: ${err instanceof Error ? err.message : String(err)}`);
  };

  const entry = THEMES[choice.id];
  if (!entry) throw new Error(`theme "${choice.id}" is not registered`);
  const def = entry.theme;
  const font = { family: FONT_FAMILY, weight: def.fontWeight };
  await loadFont(font, def.charset);
  const renderer: Renderer = createRenderer(view, {
    cols: def.grid.cols,
    rows: def.grid.rows,
    font,
    // The bars around a letterboxed grid are the theme's background, not black.
    style: {
      ...PRESETS.crimson,
      charset: def.charset,
      ...(def.background ? { background: [...def.background] } : {}),
    },
    ...(def.cellAspect !== undefined ? { cellAspect: def.cellAspect } : {}),
    onError: (err) => fail(err),
  });
  if (def.background) document.body.style.background = `rgb(${def.background.join(' ')})`;

  const fit = (w: number, h: number): void =>
    renderer.resize(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  fit(window.innerWidth * devicePixelRatio, window.innerHeight * devicePixelRatio);
  new ResizeObserver((entries) => {
    const box = entries[0];
    if (!box) return;
    const px = box.devicePixelContentBoxSize?.[0];
    if (px) fit(px.inlineSize, px.blockSize);
    else fit(box.contentRect.width * devicePixelRatio, box.contentRect.height * devicePixelRatio);
  }).observe(view, { box: 'device-pixel-content-box' });

  // --- theme, input, clock ---------------------------------------------------------------------
  const runner = entry.createRunner(1);
  const parked = entry.scripts.rest?.(0); // where the theme parks the gaze until the cursor moves
  const pointer = new PointerInput({
    pointerX: parked?.pointerX ?? -1.4,
    pointerY: parked?.pointerY ?? -1,
  });
  const clock = new ThemeClock();
  const surface: MutableThemeSurface = {
    cols: renderer.cells.cols,
    rows: renderer.cells.rows,
    cellAspect: def.cellAspect ?? 2 / 3,
    glyphs: renderer.cells.glyphs,
    colors: renderer.cells.colors,
    chars: Object.freeze([...renderer.ramp.chars]),
    coverage: Object.freeze(Array.from(renderer.ramp.coverage)),
  };
  const fx = { ...DEFAULT_EFFECTS };
  let surfaceRamp = renderer.ramp;
  let themeBroken = false;

  // The global cursor, the primary button, the output level and a key-press COUNT come from Rust by
  // polling (no hooks; never which keys), one request in flight at most. The loop runs only while
  // frames are drawn, and so does the key counting on the Rust side.
  const poll = new PollLoop(async () => {
    // An answer that arrives after a pause belongs to the past: the ticket makes it ignored.
    const ticket = pointer.ticket();
    try {
      const sample = await pointerSample();
      const grid = renderer.layout;
      pointer.apply(
        sample,
        { width: view.width, height: view.height },
        grid,
        performance.now(),
        ticket,
      );
    } catch (err) {
      pointer.applyFailure(performance.now(), ticket); // audio and typing decay to silence; the pointer keeps its last place
      throw err;
    }
  }, POINTER_INTERVAL_MS);

  const gpu = gpuName();
  const win = new FrameWindow(WINDOW_MS);
  let frames = 0;
  let firstFrameEpochMs: number | null = null;

  // No frame cap: the loop runs at the display refresh rate. It only stops while nobody can see
  // the window (minimised, or the desktop covered by a full-screen app in wallpaper mode).
  let paused = false;
  let rafId = 0;
  const frame = (nowMs: number): void => {
    const t = clock.tick(nowMs);
    try {
      const grid = renderer.cells;
      if (info.debugMarker) {
        fillMarker(grid.glyphs, grid.colors, grid.cols, grid.rows, renderer.ramp.lut);
      } else if (!themeBroken) {
        runner.advance(t, pointer.input);
        surface.cols = grid.cols;
        surface.rows = grid.rows;
        surface.glyphs = grid.glyphs;
        surface.colors = grid.colors;
        if (renderer.ramp !== surfaceRamp) {
          surfaceRamp = renderer.ramp;
          surface.chars = Object.freeze([...surfaceRamp.chars]);
          surface.coverage = Object.freeze(Array.from(surfaceRamp.coverage));
        }
        runner.render(surface, fx);
        renderer.setEffects(fx);
      }
    } catch (err) {
      themeBroken = true; // keep the loop and the last picture
      fail(err);
    }
    try {
      renderer.draw(t);
    } catch (err) {
      fail(err);
    }
    frames++;
    firstFrameEpochMs ??= performance.timeOrigin + performance.now();
    win.push(nowMs);

    rafId = requestAnimationFrame(frame);
  };
  rafId = requestAnimationFrame(frame);
  poll.start();

  // WebView2 keeps `visibilityState` at "visible" for a minimised or covered window, so Rust (which
  // knows) calls this. Resuming schedules a frame at once; the idle gap is not a slow frame.
  window.__asciPause = (next: boolean): void => {
    if (next === paused) return;
    paused = next;
    if (paused) {
      cancelAnimationFrame(rafId);
      poll.stop();
      pointer.suspend();
      clock.suspend(); // the theme continues from where it stopped
    } else {
      win.reset();
      poll.start();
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

start(canvas).catch((err: unknown) => {
  console.error(err);
  showNotice(`Could not start: ${err instanceof Error ? err.message : String(err)}`);
});
