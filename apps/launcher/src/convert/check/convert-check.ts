// End-to-end check of the converter backend (spike builds only, see convert-check.html and
// vite.config.ts). Runs the scenarios of the spec the Rust side read through the REAL backend
// (`createTauriBackend`) and writes the results; a script verifies the files with ffprobe.
import { invoke } from '@tauri-apps/api/core';
import type {
  ExportFormat,
  ExportOutcome,
  ExportProgress,
  FrameRenderer,
  SourceInfo,
} from '../backend';
import { createEngineFrameRenderer } from '../engine-frame-renderer';
import { createTauriBackend } from '../tauri-backend';
import { formatHasAlpha, normalizeSize, parseBackendError } from '../spec';
import { createProxyRenderer } from './proxy-renderer';

type RendererKind = 'copy' | 'copy-nv12' | 'engine';

interface Scenario {
  id: string;
  kind: 'export' | 'probe' | 'preview' | 'second-start';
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

function makeRenderer(s: Scenario, alpha: boolean): Promise<FrameRenderer & { dispose(): void }> {
  // The renderer must be sized like the frames the backend will take (an odd MP4 side is cut).
  const { width, height } = normalizeSize(s.format ?? 'mp4', s.width ?? 1920, s.height ?? 1080);
  const kind = s.renderer ?? 'copy';
  if (kind === 'engine') return createEngineFrameRenderer({ width, height, alpha });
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
