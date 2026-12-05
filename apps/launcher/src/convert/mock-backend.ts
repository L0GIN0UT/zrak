/**
 * DEVELOPMENT ONLY (reached only through `import.meta.env.DEV`): a converter backend for a browser
 * tab opened with `?mock`, so the screen can be built without the shell. It plays a small generated
 * clip (`mock-assets/clip.webm`: 640x360, 4 s, 30 fps, with sound), runs the real export loop over
 * simulated pull / push calls and calls the screen's own `FrameRenderer` for every frame.
 *
 * Query options: `free=<GB>` (free space reported for the target drive, default 180), `source=image` (a generated picture instead of the clip), `fail=export` (the
 * export fails half way), `slow=1` (a quarter of the speed), `fail=pick` (the pick is refused).
 * `window.__asciMockDrop()` simulates dropping a file.
 */
import type {
  ConverterBackend,
  ExportOutcome,
  ExportProgress,
  ExportSpec,
  FrameRenderer,
  SourceInfo,
} from './backend';
import clipUrl from './mock-assets/clip.webm?url';
import { estimateExport } from './estimate';
import { runExportLoop, type LoopIo } from './export-loop';
import { ProgressMeter } from './progress';
import { BackendError, exactFps, extensionOf, frameCount, normalizeSize } from './spec';

const CLIP = { width: 640, height: 360, fps: 30, frames: 120, durationSec: 4 };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function makeImageUrl(): Promise<string> {
  const c = document.createElement('canvas');
  c.width = 800;
  c.height = 500;
  const g = c.getContext('2d');
  if (!g) return Promise.reject(new Error('mock: no 2d canvas'));
  const grad = g.createLinearGradient(0, 0, 800, 500);
  grad.addColorStop(0, '#102030');
  grad.addColorStop(1, '#e04050');
  g.fillStyle = grad;
  g.fillRect(0, 0, 800, 500);
  g.fillStyle = '#fff';
  g.beginPath();
  g.arc(400, 250, 140, 0, Math.PI * 2);
  g.fill();
  return new Promise((resolve, reject) => {
    c.toBlob(
      (b) => (b ? resolve(URL.createObjectURL(b)) : reject(new Error('mock: toBlob'))),
      'image/png',
    );
  });
}

export function createMockBackend(): ConverterBackend {
  const q = new URLSearchParams(location.search);
  const dropHandlers = new Set<(info: SourceInfo | { error: string }) => void>();
  let cancelRequested = false;
  let running = false;
  let counter = 0;
  const sources = new Map<string, SourceInfo>();

  const makeSource = async (): Promise<SourceInfo> => {
    const image = q.get('source') === 'image';
    const token = `mock-src-${++counter}`;
    const info: SourceInfo = image
      ? {
          token,
          name: 'mock-picture.png',
          kind: 'image',
          width: 800,
          height: 500,
          fps: 0,
          frames: 1,
          durationSec: 0,
          hasAudio: false,
          previewUrl: await makeImageUrl(),
          codec: 'png',
          previewPlayable: true,
        }
      : {
          token,
          name: 'mock-clip.webm',
          kind: 'video',
          ...CLIP,
          hasAudio: true,
          previewUrl: new URL(clipUrl, location.href).href,
          codec: 'vp9',
          previewPlayable: true,
        };
    sources.set(token, info);
    return info;
  };
  (window as unknown as { __asciMockDrop?: () => void }).__asciMockDrop = () => {
    void makeSource().then((info) => dropHandlers.forEach((h) => h(info)));
  };

  return {
    async pickSource() {
      await sleep(150);
      if (q.get('fail') === 'pick')
        throw new BackendError('unreadable', 'the file could not be read (mock)');
      return makeSource();
    },
    onDrop(handler) {
      dropHandlers.add(handler);
      return () => dropHandlers.delete(handler);
    },
    async pickOutput(suggestedName, format) {
      await sleep(100);
      const ext = extensionOf(format);
      const stem = suggestedName.replace(/\.[^.]+$/, '');
      return {
        token: `mock-out-${++counter}`,
        name: ext ? `${stem}.${ext}` : stem,
        folder: 'C:\\Users\\mock\\Videos',
      };
    },
    estimate: (spec) => estimateExport(spec),
    freeSpace() {
      const free = Number(q.get('free') ?? 180);
      return Promise.resolve(Number.isFinite(free) && free >= 0 ? free * 1e9 : null);
    },
    async start(
      spec: ExportSpec,
      renderer: FrameRenderer,
      onProgress: (p: ExportProgress) => void,
    ) {
      if (running)
        return {
          kind: 'failed',
          code: 'busy',
          message: 'an export is already running',
        };
      running = true;
      cancelRequested = false;
      try {
        const { width, height } = normalizeSize(spec.format, spec.width, spec.height);
        const frames = frameCount(spec.startSec, spec.endSec, spec.fps);
        const { num, den } = exactFps(spec.fps);
        const srcW = 320;
        const srcH = 180;
        const srcBytes = srcW * srcH * 4;
        const outBytes =
          renderer.outputLayout === 'nv12' ? (width * height * 3) / 2 : width * height * 4;
        const src = Array.from({ length: 4 }, () => new Uint8Array(srcBytes));
        const sink = Array.from({ length: 2 }, () => new Uint8Array(outBytes));
        const meter = new ProgressMeter(frames);
        const speed = q.get('slow') === '1' ? 15 : 60; // frames per second of the simulated encoder
        let nextSlot = 0;
        let pushed = 0;
        const t0 = performance.now();
        let lastNote = 0;
        const io: LoopIo = {
          async pull(seq) {
            await sleep(2);
            const slot = nextSlot++ % src.length;
            const px = src[slot];
            if (px) {
              for (let i = 0; i < px.length; i += 4) {
                const x = (i / 4) % srcW;
                px[i] = (x + seq * 3) & 255;
                px[i + 1] = ((i / 4 / srcW) | 0) & 255;
                px[i + 2] = 96;
                px[i + 3] = 255;
              }
            }
            return slot;
          },
          async push() {
            await sleep(1000 / speed);
            if (cancelRequested) throw new Error('cancelled');
            pushed++;
            if (q.get('fail') === 'export' && pushed > frames / 2) {
              throw new Error('encoder-failed: the disk is full (mock)');
            }
            const now = performance.now();
            if (now - lastNote > 250 || pushed === frames) {
              lastNote = now;
              const bytes = Math.round(
                (estimateExport({ ...spec, width, height }).bytes * pushed) / frames,
              );
              onProgress(meter.update(pushed, bytes, now));
            }
          },
        };
        const result = await runExportLoop(
          io,
          {
            frames,
            fpsNum: num,
            fpsDen: den,
            startSec: spec.startSec,
            srcWidth: srcW,
            srcHeight: srcH,
            srcBytes,
            outBytes,
            src,
            sink,
          },
          renderer,
          { isCancelled: () => cancelRequested },
        );
        switch (result.kind) {
          case 'complete':
            return {
              kind: 'done',
              name: 'mock-export',
              bytes: estimateExport({ ...spec, width, height }).bytes,
              frames,
              tookSec: (performance.now() - t0) / 1000,
            } satisfies ExportOutcome;
          case 'cancelled':
            return { kind: 'cancelled' } satisfies ExportOutcome;
          case 'renderer-failed':
            return {
              kind: 'failed',
              code: 'renderer-failed',
              message: String(result.error),
            };
          default:
            return {
              kind: 'failed',
              code: 'encoder-failed',
              message: 'the disk is full (mock)',
            };
        }
      } finally {
        running = false;
      }
    },
    cancel() {
      cancelRequested = true;
      return Promise.resolve();
    },
    async reveal() {
      await sleep(50);
    },
    release(token) {
      sources.delete(token);
      return Promise.resolve();
    },
  };
}
