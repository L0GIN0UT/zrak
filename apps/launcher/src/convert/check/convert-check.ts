// End-to-end check of the converter backend (spike builds only, see convert-check.html and
// vite.config.ts). Runs the scenarios of the spec the Rust side read through the REAL backend
// (`createTauriBackend`) and writes the results; a script verifies the files with ffprobe.
// The screen scenario mounts the real converter screen, so it needs the launcher's own styles.
import '@fontsource/jetbrains-mono/cyrillic-400.css';
import '@fontsource/jetbrains-mono/cyrillic-500.css';
import '@fontsource/jetbrains-mono/cyrillic-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '../../styles/tokens.css';
import '../../styles/app.css';
import '../../styles/motion.css';
import '../../styles/converter.css';
import { invoke } from '@tauri-apps/api/core';
import type {
  ConverterBackend,
  ExportFormat,
  ExportOutcome,
  ExportProgress,
  FrameRenderer,
  SourceInfo,
} from '../backend';
import { installSprite } from '../../ui/icons';
import { createExportRenderer } from '../../ui/converter/frame-renderer';
import { DEFAULT_STYLE_SETTINGS, renderConfig } from '../../ui/converter/style-model';
import { ConverterView } from '../../ui/converter/view';
import { createTauriBackend } from '../tauri-backend';
import { formatHasAlpha, normalizeSize, parseBackendError } from '../spec';
import { createProxyRenderer } from './proxy-renderer';

type RendererKind = 'copy' | 'copy-nv12' | 'engine';

interface Scenario {
  id: string;
  kind: 'export' | 'probe' | 'preview' | 'second-start' | 'screen';
  /** `screen`: what to click before exporting. */
  palette?: string;
  target?: string;
  /** `screen`: media time (seconds) of the frame compared with the preview. */
  seekSec?: number;
  source: string;
  output?: string;
  format?: ExportFormat;
  renderer?: RendererKind;
  width?: number;
  height?: number;
  fps?: number;
  startSec?: number;
  endSec?: number;
  keepAudio?: boolean;
  /** Cancel (through the backend) once this many frames have been rendered. */
  cancelAfterFrames?: number;
  /** Write a "running" note to the result file at this frame (the driving script reacts to it). */
  noteAtFrame?: number;
  /** End the app in the middle of the export (clean-up on exit). */
  exitAtFrame?: number;
  /** Seeks to try in the preview scenario. */
  seeks?: number[];
}

const logEl = document.getElementById('log');
const log = (t: string): void => {
  if (logEl) logEl.textContent = t;
};
const now = (): number => performance.now();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const results: unknown[] = [];
const report = (extra: Record<string, unknown>, exit = false): Promise<void> =>
  invoke('convcheck_report', { result: { results, ...extra }, exit });

const backend = createTauriBackend();

async function makeRenderer(
  s: Scenario,
  alpha: boolean,
): Promise<FrameRenderer & { dispose(): void }> {
  // The renderer must be sized like the frames the backend will take (an odd MP4 side is cut).
  const format = s.format ?? 'mp4';
  const { width, height } = normalizeSize(format, s.width ?? 1920, s.height ?? 1080);
  const kind = s.renderer ?? 'copy';
  if (kind === 'engine') {
    // The screen's own renderer with its default look: the one implementation of `FrameRenderer`.
    const cfg = renderConfig(DEFAULT_STYLE_SETTINGS, { width, height }, 'cover');
    const r = await createExportRenderer(cfg, { format, width, height, alpha });
    return {
      outputLayout: r.renderer.outputLayout,
      render: (rgba, w, h, t, out) => r.renderer.render(rgba, w, h, t, out),
      dispose: () => r.dispose(),
    };
  }
  return Promise.resolve(
    createProxyRenderer({
      width,
      height,
      fps: s.fps ?? 30,
      layout: kind === 'copy-nv12' ? 'nv12' : 'rgba',
      alpha,
    }),
  );
}

async function registerSource(path: string): Promise<SourceInfo> {
  try {
    return await invoke<SourceInfo>('convcheck_source', { path });
  } catch (e) {
    throw parseBackendError(e);
  }
}

async function runExport(s: Scenario): Promise<Record<string, unknown>> {
  const format = s.format ?? 'mp4';
  const info = await registerSource(s.source);
  const output = await invoke<string>('convcheck_output', { path: s.output, format });
  const inner = await makeRenderer(s, formatHasAlpha(format));
  let frames = 0;
  let renderMs = 0;
  const progress: ExportProgress[] = [];
  const renderer: FrameRenderer = {
    outputLayout: inner.outputLayout,
    render(rgba, w, h, t, out) {
      const t0 = now();
      inner.render(rgba, w, h, t, out);
      renderMs += now() - t0;
      frames++;
      if (s.cancelAfterFrames !== undefined && frames === s.cancelAfterFrames) {
        cancelledAt = now();
        void backend.cancel();
      }
      if (s.noteAtFrame !== undefined && frames === s.noteAtFrame) {
        void report({ running: s.id, frames });
      }
      if (s.exitAtFrame !== undefined && frames === s.exitAtFrame) {
        void report({ exiting: s.id, frames }, true);
      }
    },
  };
  let cancelledAt = 0;
  const t0 = now();
  const outcome: ExportOutcome = await backend.start(
    {
      source: info.token,
      output,
      format,
      width: s.width ?? 1920,
      height: s.height ?? 1080,
      fps: s.fps ?? 30,
      startSec: s.startSec ?? 0,
      endSec: s.endSec ?? info.durationSec,
      keepAudio: s.keepAudio ?? true,
    },
    renderer,
    (p) => progress.push(p),
  );
  const wallMs = now() - t0;
  inner.dispose();
  await backend.release(info.token);
  return {
    outcome,
    wallMs,
    framesRendered: frames,
    fps: frames / (wallMs / 1000),
    renderMs,
    cancelToDoneMs: cancelledAt ? now() - cancelledAt : null,
    progressNotes: progress.length,
    lastProgress: progress[progress.length - 1] ?? null,
    sourceInfo: {
      width: info.width,
      height: info.height,
      fps: info.fps,
      frames: info.frames,
      hasAudio: info.hasAudio,
    },
  };
}

async function runSecondStart(s: Scenario): Promise<Record<string, unknown>> {
  const info = await registerSource(s.source);
  const output = await invoke<string>('convcheck_output', { path: s.output, format: 'mp4' });
  const output2 = await invoke<string>('convcheck_output', {
    path: `${s.output}.second.mp4`,
    format: 'mp4',
  });
  const inner = createProxyRenderer({
    width: 1280,
    height: 720,
    fps: 30,
    layout: 'rgba',
    alpha: false,
  });
  const spec = {
    source: info.token,
    format: 'mp4' as const,
    width: 1280,
    height: 720,
    fps: 30,
    startSec: 0,
    endSec: info.durationSec,
    keepAudio: false,
  };
  const first = backend.start({ ...spec, output }, inner, () => undefined);
  await sleep(500);
  const second = await backend.start({ ...spec, output: output2 }, inner, () => undefined);
  await backend.cancel();
  const firstOutcome = await first;
  inner.dispose();
  await backend.release(info.token);
  return { secondOutcome: second, firstOutcome };
}

async function runProbe(s: Scenario): Promise<Record<string, unknown>> {
  try {
    const info = await registerSource(s.source);
    await backend.release(info.token);
    return { ok: true, info };
  } catch (e) {
    const err = parseBackendError(e);
    return { ok: false, code: err.code, message: err.message };
  }
}

/** Seeking in a long file through the preview protocol: no whole-file read, CORS-clean for WebGL. */
async function runPreview(s: Scenario): Promise<Record<string, unknown>> {
  const info = await registerSource(s.source);
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.preload = 'metadata';
  video.src = info.previewUrl;
  const once = (type: string, ms = 20000): Promise<void> =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), ms);
      video.addEventListener(
        type,
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
      video.addEventListener('error', () => reject(new Error(`video error ${video.error?.code}`)), {
        once: true,
      });
    });
  const out: Record<string, unknown> = { info };
  try {
    const t0 = now();
    await once('loadedmetadata');
    out.metadataMs = now() - t0;
    out.duration = video.duration;
    const seeks: Array<{ to: number; ms: number; at: number; ready: number }> = [];
    for (const to of s.seeks ?? [300, 30, 590]) {
      const t1 = now();
      const done = once('seeked');
      video.currentTime = to;
      await done;
      seeks.push({ to, ms: now() - t1, at: video.currentTime, ready: video.readyState });
    }
    out.seeks = seeks;
    // The frame must be uploadable to WebGL (a tainted source throws SecurityError).
    const gl = new OffscreenCanvas(16, 16).getContext('webgl2');
    if (gl) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        out.webglUpload = 'ok';
      } catch (e) {
        out.webglUpload = String(e);
      }
    }
    await sleep(2500); // hold, so that the driving script can sample the memory of the process tree
  } catch (e) {
    out.error = String(e);
  }
  video.removeAttribute('src');
  video.load();
  // A fresh <video> on the same URL plus a throw-away query: the page's media cache is keyed by URL,
  // so the query forces a real request to the protocol handler.
  let probeNo = 0;
  const probe = (): Promise<string> =>
    new Promise<string>((resolve) => {
      const v = document.createElement('video');
      v.crossOrigin = 'anonymous';
      v.preload = 'metadata';
      const t = setTimeout(() => resolve('timeout'), 5000);
      v.addEventListener('error', () => {
        clearTimeout(t);
        resolve('refused');
      });
      v.addEventListener('loadedmetadata', () => {
        clearTimeout(t);
        resolve('served');
      });
      v.src = `${info.previewUrl}?probe=${++probeNo}`;
    });
  const before = await probe();
  await backend.release(info.token);
  // A released token must stop working. A second <video> would be answered from the page's own media
  // cache, so ask the protocol directly.
  out.afterRelease = `before ${before}, after ${await probe()}`;
  return out;
}

/** Mean and max absolute difference between two RGBA buffers, and how many bytes differ. */
function compareBytes(a: Uint8Array, b: Uint8Array): { equal: boolean; differing: number } {
  let differing = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) differing++;
  return { equal: differing === 0 && a.length === b.length, differing };
}

/** Share of pixels that are not black, and the number of distinct colours (a flat grey is not ASCII). */
function inkStats(rgba: Uint8Array): { ink: number; colours: number } {
  let ink = 0;
  const seen = new Set<number>();
  for (let i = 0; i < rgba.length; i += 4) {
    const px = ((rgba[i] ?? 0) << 16) | ((rgba[i + 1] ?? 0) << 8) | (rgba[i + 2] ?? 0);
    if (px !== 0) ink++;
    if (seen.size < 4096) seen.add(px);
  }
  return { ink: ink / (rgba.length / 4), colours: seen.size };
}

const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));

/**
 * Drives the REAL converter screen (`ConverterView`) as far as dialogs allow: the source and the
 * output come from the check command instead of the native dialogs, everything else is the screen's
 * own code path: the preview over the `asciprev` URL, a click on a palette and a target, the Export
 * key path, the real backend, free-space query, shared memory, ffmpeg. The preview's pixels at the
 * export size are written to the temp folder so that the driving script can compare them with the
 * exported file.
 */
async function runScreen(s: Scenario): Promise<Record<string, unknown>> {
  const info = await registerSource(s.source);
  const real = createTauriBackend();
  const fmtOf = (target: string): ExportFormat =>
    target === 'stillJpg'
      ? 'jpg'
      : target === 'still' || target === 'stillAlpha'
        ? 'png'
        : target === 'overlay'
          ? 'prores4444'
          : target === 'gif'
            ? 'gif'
            : 'mp4';
  let pickedFormat: ExportFormat = 'mp4';
  const backend: ConverterBackend = {
    pickSource: () => Promise.resolve(info),
    onDrop: (h) => real.onDrop(h),
    async pickOutput(_name, format) {
      pickedFormat = format;
      const token = await invoke<string>('convcheck_output', { path: s.output, format });
      const name = (s.output ?? '').split(/[\\/]/).pop() ?? 'out';
      return { token, name, folder: '' };
    },
    estimate: (spec) => real.estimate(spec),
    freeSpace: (format, token) => real.freeSpace(format, token),
    start: (spec, renderer, onProgress) => real.start(spec, renderer, onProgress),
    cancel: () => real.cancel(),
    reveal: (token) => real.reveal(token),
    release: (token) => real.release(token),
  };

  installSprite();
  document.body.dataset['state'] = 'idle';
  const stage = document.createElement('div');
  stage.id = 'app';
  stage.style.cssText = 'position:fixed;inset:0;z-index:20;background:#06080a';
  const win = document.createElement('div');
  win.className = 'win';
  const bar = document.createElement('header');
  bar.className = 'titlebar';
  const foot = document.createElement('footer');
  foot.className = 'statusbar';
  const view = new ConverterView(backend, { showConverter: () => undefined });
  win.append(bar, view.root, foot);
  stage.append(win);
  document.body.append(stage);
  view.setActive(true);
  const out: Record<string, unknown> = { fileKind: info.kind };
  const waitFor = async (what: string, ok: () => boolean, ms = 30000): Promise<void> => {
    const t0 = now();
    while (!ok()) {
      if (now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
      await sleep(40);
    }
  };
  try {
    // 1. open: the screen's own load path (previewUrl over `asciprev`, crossOrigin, WebGL upload).
    await view.openFile();
    await waitFor('the file to open', () => document.body.dataset['cv'] === 'ready');
    out.openedAs = document.body.dataset['cv'];
    await sleep(400);
    await nextFrame();
    // 2. a click on a palette and on a target, like the user.
    if (s.palette) {
      document.querySelector<HTMLElement>(`[data-palette="${s.palette}"]`)?.click();
    }
    if (s.target) {
      document.querySelector<HTMLElement>(`.preset[data-id="${s.target}"]`)?.click();
    }
    await sleep(500); // the look is applied asynchronously (font loading)
    await nextFrame();
    if (s.seekSec !== undefined && info.kind === 'video') await view.seekPreview(s.seekSec);
    await sleep(300);
    // 3. what the preview shows, at the export size.
    const seen = view.previewPixels(s.seekSec ?? 0);
    if (!seen) throw new Error('the preview has no renderer');
    const stats = inkStats(seen.rgba);
    out.preview = { width: seen.width, height: seen.height, ...stats };
    out.previewDump = await invoke<string>('convcheck_dump', seen.rgba, {
      headers: { 'x-name': s.id.replace(/[^A-Za-z0-9_-]/g, '-') },
    });
    // 4. the export key path (Ctrl E), the real backend, to the output the check command named.
    out.targetFormat = fmtOf(s.target ?? '');
    const t0 = now();
    await view.startExport();
    await waitFor(
      'the export to end',
      () => {
        const k = document.body.dataset['cv'];
        return k === 'done' || k === 'failed' || k === 'ready';
      },
      180000,
    );
    out.endedAs = document.body.dataset['cv'];
    out.exportMs = now() - t0;
    out.pickedFormat = pickedFormat;
    out.doneText = document.querySelector('.alert.done .msg')?.textContent ?? null;
    out.failText = document.querySelector('.alert.float .msg')?.textContent ?? null;
    // Same pixels again after the export: the preview must not have been disturbed.
    const again = view.previewPixels(s.seekSec ?? 0);
    out.previewStable = again ? compareBytes(seen.rgba, again.rgba) : null;
  } catch (e) {
    out.error = String(e instanceof Error ? (e.stack ?? e.message) : e);
  }
  view.dispose();
  stage.remove();
  await backend.release(info.token);
  return out;
}

async function main(): Promise<void> {
  const spec = await invoke<{ scenarios: Scenario[] | null }>('convcheck_spec');
  for (const s of spec.scenarios ?? []) {
    log(`${s.id}`);
    let r: Record<string, unknown>;
    try {
      r =
        s.kind === 'probe'
          ? await runProbe(s)
          : s.kind === 'preview'
            ? await runPreview(s)
            : s.kind === 'second-start'
              ? await runSecondStart(s)
              : s.kind === 'screen'
                ? await runScreen(s)
                : await runExport(s);
    } catch (e) {
      r = { error: String(e instanceof Error ? (e.stack ?? e.message) : e) };
    }
    results.push({ id: s.id, ...r });
    await report({ progress: s.id });
  }
  await report({ done: true }, true);
}

main().catch((e: unknown) => {
  void report({ fatal: String(e) }, true);
});
