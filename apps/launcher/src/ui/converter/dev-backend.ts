/**
 * DEVELOPMENT ONLY (`?mock=ui`, behind `import.meta.env.DEV`). A converter backend that needs no
 * Rust and no files, so every screen state and the worst-case data can be looked at in a browser tab
 * and the export renderer can be exercised end to end.
 *
 * Query options: `case=` (default | portrait | photo | worst | noaudio | ultrawide | fps1 | long),
 * `cv=badfile` (picking fails), `hold=0.37` (the export stops at that share until cancelled),
 * `cv=failed` (the export fails at 37 %), `free=<GB>` (free space of the target drive, default 180), `speed=` (seconds a whole export takes, default 6).
 * Every call after the first to `pickSource` returns the next case, so "Другой файл" shows variety.
 */
import type {
  ConverterBackend,
  ExportProgress,
  ExportSpec,
  FrameRenderer,
  SourceInfo,
} from '../../convert/backend';
import { estimateExport } from '../../convert/estimate';
import { frameCount } from '../../convert/spec';
import { devFrameRgba } from './dev-source';

const LONG_NAME = `${'очень_длинное_имя_файла_'.repeat(11)}финал.mov`.slice(0, 300);

function video(
  name: string,
  w: number,
  h: number,
  fps: number,
  dur: number,
  audio = true,
): SourceInfo {
  return {
    token: `dev-${name}`,
    name,
    kind: 'video',
    width: w,
    height: h,
    fps,
    frames: Math.round(dur * fps),
    durationSec: dur,
    hasAudio: audio,
    previewUrl: `dev:video?w=${w}&h=${h}&dur=${dur}`,
  };
}

const CASES: Readonly<Record<string, SourceInfo>> = {
  default: video('закат_порт.mp4', 1920, 1080, 30, 15),
  portrait: video('IMG_4521.mov', 2160, 3840, 30, 8),
  photo: {
    token: 'dev-photo',
    name: 'Закат_порт.jpg',
    kind: 'image',
    width: 4032,
    height: 3024,
    fps: 0,
    frames: 1,
    durationSec: 0,
    hasAudio: false,
    previewUrl: 'dev:image?w=4032&h=3024',
  },
  worst: video(LONG_NAME, 7680, 4320, 24, 3 * 3600),
  noaudio: video('запись_экрана.mp4', 1920, 1080, 30, 42, false),
  ultrawide: video('панорама_32x9.mp4', 5120, 1440, 60, 20),
  fps1: video('таймлапс.mp4', 1920, 1080, 1, 120),
  long: video('лекция_целиком.mp4', 1920, 1080, 25, 3 * 3600),
};
const ORDER = ['default', 'portrait', 'photo', 'worst', 'noaudio', 'ultrawide', 'fps1', 'long'];

export function createDevBackend(): ConverterBackend {
  const q = new URLSearchParams(location.search);
  let next = Math.max(0, ORDER.indexOf(q.get('case') ?? 'default'));
  let cancelled = false;
  let running = false;
  let outName = 'out.mp4';

  const take = (): SourceInfo => {
    const info = CASES[ORDER[next % ORDER.length] ?? 'default'] as SourceInfo;
    next += 1;
    return info;
  };
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  return {
    async pickSource() {
      await wait(250);
      if (
        q.get('cv') === 'badfile' &&
        next === Math.max(0, ORDER.indexOf(q.get('case') ?? 'default'))
      ) {
        next += 1;
        throw new Error('ffprobe: Invalid data found when processing input');
      }
      return take();
    },
    onDrop(handler) {
      const over = (e: DragEvent): void => e.preventDefault();
      const drop = (e: DragEvent): void => {
        e.preventDefault();
        handler(take());
      };
      window.addEventListener('dragover', over);
      window.addEventListener('drop', drop);
      return () => {
        window.removeEventListener('dragover', over);
        window.removeEventListener('drop', drop);
      };
    },
    pickOutput(suggestedName) {
      outName = suggestedName;
      return Promise.resolve({
        token: 'dev-out',
        name: suggestedName,
        folder: 'C:\\Users\\user\\Videos\\asci',
      });
    },
    estimate(spec) {
      // The real model, so that the screen's ranges and warnings can be looked at in a browser.
      return estimateExport(spec);
    },
    freeSpace() {
      const free = Number(q.get('free') ?? 180);
      return Promise.resolve(Number.isFinite(free) && free >= 0 ? free * 1e9 : null);
    },
    async start(
      spec: ExportSpec,
      renderer: FrameRenderer,
      onProgress: (p: ExportProgress) => void,
    ) {
      if (running) return { kind: 'failed', message: 'busy', code: 'busy' };
      running = true;
      cancelled = false;
      try {
        const frames = frameCount(spec.startSec, spec.endSec, spec.fps);
        const out = new Uint8Array(
          spec.width * spec.height * (renderer.outputLayout === 'nv12' ? 1.5 : 4),
        );
        const hold = Number(q.get('hold') ?? (q.get('cv') === 'exporting' ? 0.37 : 'NaN'));
        const failAt = q.get('cv') === 'failed' ? 0.37 : Number.NaN;
        const total = Math.max(1, Number(q.get('speed') ?? 6)) * 1000;
        const tick = 80;
        const started = performance.now();
        let rendered = 0;
        for (let done = 0; ;) {
          await wait(tick);
          if (cancelled) return { kind: 'cancelled' };
          const share = Math.min(1, (performance.now() - started) / total);
          let frame = Math.floor(share * frames);
          if (Number.isFinite(hold)) frame = Math.min(frame, Math.floor(hold * frames));
          if (Number.isFinite(failAt) && frame >= Math.floor(failAt * frames)) {
            return {
              kind: 'failed',
              message: 'dev: encoder exited with code 1',
              code: 'encoder-failed',
            };
          }
          // Draw a few real frames through the renderer: the preview and the export share it.
          if (rendered < 3 && frame >= done) {
            const t = spec.startSec + frame / spec.fps;
            renderer.render(devFrameRgba(320, 180, t), 320, 180, t, out);
            rendered += 1;
          }
          done = frame;
          const speed = frame / Math.max(0.001, (performance.now() - started) / 1000);
          onProgress({
            frame,
            frames,
            fps: speed,
            etaSec: speed > 0 ? (frames - frame) / speed : 0,
            bytes: Math.round(share * 1e6),
          });
          if (frame >= frames) break;
        }
        return { kind: 'done', name: outName, bytes: frames * 4000, frames, tookSec: total / 1000 };
      } catch (e) {
        return {
          kind: 'failed',
          message: e instanceof Error ? e.message : String(e),
          code: 'renderer-failed',
        };
      } finally {
        running = false;
      }
    },
    cancel() {
      cancelled = true;
      return Promise.resolve();
    },
    reveal() {
      return Promise.resolve();
    },
    release() {
      return Promise.resolve();
    },
  };
}
