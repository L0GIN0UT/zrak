/**
 * Renderer checks that need a real WebGL2 context and a browser (canvas, fonts). They are shared by
 * `renderer.gl.test.ts` (runs where WebGL2 exists, skipped in plain Node) and by the playground's
 * self-test page, which is how they run in a real browser. Not part of the library build.
 *
 * Each case throws on failure. Pure logic is covered by the ordinary unit tests.
 */
import type { FontSpec } from './atlas';
import { createRenderer, type Renderer, type RendererOptions } from './renderer';
import type { RawFrame } from './source';
import { PRESETS, customPalette, shiftColor, type ColorMode } from './style';

export interface GlCaseEnv {
  makeCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas;
  /** A loaded font (see `loadFont`). */
  font: FontSpec;
}

export interface GlCase {
  readonly name: string;
  run(env: GlCaseEnv): Promise<void> | void;
}

export interface BenchRow {
  size: string;
  opaque: boolean;
  /** Milliseconds per frame: new frame uploaded, converted, drawn and synchronised. */
  frameMs: number;
  /** Milliseconds per frame without a new upload (the shared synchronisation and raster cost). */
  baselineMs: number;
}

const COLS = 84;
const ROWS = 37;

export function hasWebGL2(env: GlCaseEnv): boolean {
  try {
    return env.makeCanvas(2, 2).getContext('webgl2') !== null;
  } catch {
    return false;
  }
}

function assert(cond: boolean, message: string): void {
  if (!cond) throw new Error(message);
}

function diff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

function assertSame(a: ArrayLike<number>, b: ArrayLike<number>, what: string): void {
  const n = diff(a, b);
  assert(n === 0, `${what}: ${n} of ${a.length} values differ`);
}

/** Deterministic opaque test picture: gradients, a bright disc, a dark rim, stripes. */
function makeFrame(width: number, height: number, phase = 0): RawFrame {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const v = y / height;
      const d = Math.hypot(u - 0.5 - 0.1 * Math.sin(phase), v - 0.5);
      let r = 255 * u;
      let g = 255 * v;
      let b = 128 + 127 * Math.sin((u + v) * 20 + phase);
      if (d < 0.22) [r, g, b] = [255, 210, 190];
      if (d > 0.42) [r, g, b] = [r * 0.08, g * 0.08, b * 0.08];
      if (Math.floor(y / 6) % 7 === 0 && d > 0.3) [r, g, b] = [r * 0.5, g * 0.5, b * 0.5];
      const i = (y * width + x) * 4;
      data[i] = Math.round(Math.max(0, Math.min(255, r)));
      data[i + 1] = Math.round(Math.max(0, Math.min(255, g)));
      data[i + 2] = Math.round(Math.max(0, Math.min(255, b)));
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

function make(
  env: GlCaseEnv,
  width: number,
  height: number,
  options: Partial<RendererOptions> = {},
): { renderer: Renderer; canvas: HTMLCanvasElement | OffscreenCanvas } {
  const canvas = env.makeCanvas(width, height);
  const renderer = createRenderer(canvas, {
    cols: COLS,
    rows: ROWS,
    font: env.font,
    style: PRESETS.crimson,
    ...options,
  });
  return { renderer, canvas };
}

/** Draws and reads the frame in one task, as `readPixels` requires. */
function shot(r: Renderer, time: number): Uint8Array {
  r.draw(time);
  return r.readPixels();
}

function gl2(canvas: HTMLCanvasElement | OffscreenCanvas): WebGL2RenderingContext {
  const gl = canvas.getContext('webgl2');
  if (!gl) throw new Error('no WebGL2');
  return gl;
}

function countCalls(gl: WebGL2RenderingContext): { count(): number } {
  let n = 0;
  const original = gl.texStorage2D.bind(gl);
  gl.texStorage2D = (...args: Parameters<WebGL2RenderingContext['texStorage2D']>): void => {
    n++;
    original(...args);
  };
  return { count: () => n };
}

/** Cells of the test picture converted with the source preset and the given colour mode. */
function cellsWith(env: GlCaseEnv, color: ColorMode): { glyphs: Uint16Array; colors: Uint8Array } {
  const { renderer } = make(env, 640, 360, { style: { ...PRESETS.source, color } });
  renderer.setSource(makeFrame(640, 360), { opaque: true });
  renderer.draw(0);
  const cells = renderer.readCells();
  renderer.dispose();
  return cells;
}

/**
 * Same glyphs as the plain source mode, and every lit cell's colour equals the CPU `shiftColor` of
 * the plain colour (3/255: the CPU side starts from the 8-bit rounded colour, and hue rotation
 * with saturation 2 amplifies that half step, plus the rounding of the result).
 */
function checkShift(env: GlCaseEnv, hue: number, saturation: number): void {
  const plain = cellsWith(env, { mode: 'source' });
  const shifted = cellsWith(env, { mode: 'source', hue, saturation });
  assertSame(shifted.glyphs, plain.glyphs, 'glyphs');
  let lit = 0;
  let changed = 0;
  let worst = 0;
  for (let i = 0; i < plain.glyphs.length; i++) {
    if (plain.glyphs[i] === 0) continue;
    lit++;
    const [r, g, b] = [0, 1, 2].map((k) => (plain.colors[i * 3 + k] as number) / 255);
    const expected = shiftColor(r as number, g as number, b as number, hue, saturation);
    for (let k = 0; k < 3; k++) {
      const actual = shifted.colors[i * 3 + k] as number;
      worst = Math.max(worst, Math.abs(actual - (expected[k] as number) * 255));
      if (actual !== plain.colors[i * 3 + k]) changed++;
    }
  }
  assert(lit > 500, 'the frame is nearly empty');
  assert(changed > lit / 2, 'the colours did not change');
  assert(worst <= 3, `colour differs from shiftColor by ${worst.toFixed(2)}/255`);
}

const FX = { tear: 0.45, split: 0.6, scan: 0.35, seed: 3 } as const;

const pause = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

function waitFor(register: (resolve: () => void) => void, what: string, ms = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
    register(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** A short animated clip as a playing <video>, or null where MediaRecorder cannot make one. */
async function makeVideo(): Promise<HTMLVideoElement | null> {
  if (typeof MediaRecorder === 'undefined' || typeof document === 'undefined') return null;
  const source = document.createElement('canvas');
  source.width = 320;
  source.height = 180;
  const ctx = source.getContext('2d');
  if (!ctx || typeof source.captureStream !== 'function') return null;
  const stream = source.captureStream(30);
  const type = ['video/webm;codecs=vp8', 'video/webm'].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );
  if (!type) return null;
  const recorder = new MediaRecorder(stream, { mimeType: type });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e): void => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  let frame = 0;
  const paint = (): void => {
    const f = makeFrame(320, 180, frame++ * 0.3);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(f.data), 320, 180), 0, 0);
  };
  paint();
  recorder.start();
  const timer = setInterval(paint, 33);
  await new Promise((r) => setTimeout(r, 700));
  clearInterval(timer);
  const stopped = new Promise<void>((r) => {
    recorder.onstop = (): void => r();
  });
  recorder.stop();
  await stopped;
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.src = URL.createObjectURL(new Blob(chunks, { type }));
  await waitFor(
    (done) => video.addEventListener('loadeddata', () => done(), { once: true }),
    'video',
  );
  await video.play();
  return video;
}

export const GL_CASES: readonly GlCase[] = [
  {
    name: 'opaque fast path is byte-identical to the premultiply path (raw frame, all presets)',
    run(env) {
      const frame = makeFrame(640, 360);
      for (const name of ['crimson', 'mono', 'amber', 'source'] as const) {
        const { renderer } = make(env, 640, 360, { style: { ...PRESETS[name], detail: 0.5 } });
        renderer.setSource(frame, { opaque: false });
        const pixelsA = shot(renderer, 0);
        const cellsA = renderer.readCells();
        renderer.setSource(frame, { opaque: true });
        const pixelsB = shot(renderer, 0);
        const cellsB = renderer.readCells();
        assertSame(cellsA.glyphs, cellsB.glyphs, `${name} glyphs`);
        assertSame(cellsA.colors, cellsB.colors, `${name} colours`);
        assertSame(pixelsA, pixelsB, `${name} pixels`);
        assert(
          cellsA.glyphs.some((g) => g > 0),
          `${name}: the frame is empty`,
        );
        renderer.dispose();
      }
    },
  },
  {
    name: 'source colour: hue 0 and saturation 1 are identical to the plain mode, also after a shift',
    run(env) {
      const { renderer } = make(env, 640, 360, { style: PRESETS.source });
      renderer.setSource(makeFrame(640, 360), { opaque: true });
      const plain = shot(renderer, 0);
      renderer.setStyle({ color: { mode: 'source', hue: 90, saturation: 0.5 } });
      assert(diff(shot(renderer, 0), plain) > 0, 'the shift had no effect');
      renderer.setStyle({ color: { mode: 'source', hue: 0, saturation: 1 } });
      assertSame(shot(renderer, 0), plain, 'pixels after returning to neutral');
      // The shader maths itself (not only the skipped branch) is neutral near the identity.
      renderer.setStyle({ color: { mode: 'source', saturation: 1.000001 } });
      assertSame(shot(renderer, 0), plain, 'pixels through the shift maths');
      renderer.dispose();
    },
  },
  {
    name: 'source colour: saturation 0 gives white cells with unchanged glyphs',
    run(env) {
      checkShift(env, 0, 0);
    },
  },
  {
    name: 'source colour: hue 120 matches shiftColor with unchanged glyphs',
    run(env) {
      checkShift(env, 120, 1);
    },
  },
  {
    name: 'source colour: hue -90 with saturation 2 matches shiftColor',
    run(env) {
      checkShift(env, -90, 2);
    },
  },
  {
    name: 'custom palette: cell colours stay between its three colours, glyphs as in mono',
    run(env) {
      const cells = (color: ColorMode): { glyphs: Uint16Array; colors: Uint8Array } => {
        const { renderer } = make(env, 640, 360, { style: { ...PRESETS.mono, color } });
        renderer.setSource(makeFrame(640, 360), { opaque: true });
        renderer.draw(0);
        const out = renderer.readCells();
        renderer.dispose();
        return out;
      };
      const white = cells(PRESETS.mono.color);
      // Red rises and blue falls from dark to light, green is constant.
      const custom = cells(customPalette([10, 200, 240], [130, 200, 120], [230, 200, 20]));
      assertSame(custom.glyphs, white.glyphs, 'glyphs');
      const seen = new Set<number>();
      for (let i = 0; i < custom.glyphs.length; i++) {
        if (custom.glyphs[i] === 0) continue;
        const [r, g, b] = [0, 1, 2].map((k) => custom.colors[i * 3 + k] as number);
        assert(g === 200, `green ${g} is not the palette's`);
        assert(Math.abs((r as number) + (b as number) - 250) <= 1, `off the ramp: ${r},${b}`);
        seen.add(r as number);
      }
      assert(seen.has(10) || seen.has(230), 'neither end colour appears');
      assert(seen.size > 20, 'the palette does not blend');
    },
  },
  {
    name: 'opaque fast path is byte-identical for a canvas source',
    run(env) {
      const src = document.createElement('canvas');
      src.width = 400;
      src.height = 300;
      const ctx = src.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      const f = makeFrame(400, 300, 1);
      ctx.putImageData(new ImageData(new Uint8ClampedArray(f.data), 400, 300), 0, 0);
      const { renderer } = make(env, 640, 360);
      renderer.setSource(src);
      const a = shot(renderer, 0);
      renderer.setSource(src, { opaque: true });
      const b = shot(renderer, 0);
      assertSame(a, b, 'canvas source pixels');
      renderer.dispose();
    },
  },
  {
    name: 'updateSource on an unchanged size does not reallocate textures (both paths)',
    run(env) {
      for (const opaque of [false, true]) {
        const { renderer, canvas } = make(env, 640, 360);
        const calls = countCalls(gl2(canvas));
        renderer.setSource(makeFrame(320, 180, 0), { opaque });
        renderer.draw(0);
        const base = calls.count();
        assert(base > 0, 'source textures were never allocated');
        for (let i = 1; i <= 4; i++) {
          renderer.updateSource(makeFrame(320, 180, i));
          renderer.draw(0);
        }
        renderer.updateSource(); // same object, refilled in place
        renderer.draw(0);
        assert(calls.count() === base, `opaque=${String(opaque)}: textures reallocated`);
        renderer.updateSource(makeFrame(321, 181, 0)); // a new size does reallocate
        renderer.draw(0);
        assert(calls.count() > base, 'a size change should reallocate');
        renderer.dispose();
      }
    },
  },
  {
    name: 'updateSource(next) shows the new frame; the same pixels give the same cells',
    run(env) {
      const { renderer } = make(env, 640, 360);
      renderer.setSource(makeFrame(320, 180, 0), { opaque: true });
      renderer.draw(0);
      const first = renderer.readCells();
      renderer.updateSource(makeFrame(320, 180, 0));
      renderer.draw(0);
      assertSame(renderer.readCells().glyphs, first.glyphs, 'same frame');
      renderer.updateSource(makeFrame(320, 180, 2));
      renderer.draw(0);
      assert(diff(renderer.readCells().glyphs, first.glyphs) > 0, 'new frame had no effect');
      renderer.dispose();
    },
  },
  {
    name: 'preview path equals export path, byte for byte (effects on and off, odd and vertical sizes)',
    run(env) {
      for (const [w, h] of [
        [640, 360],
        [641, 361],
        [360, 640],
      ] as const) {
        for (const effects of [{}, FX]) {
          const frame = makeFrame(480, 270, 0.7);
          const preview = make(env, w, h);
          preview.renderer.setSource(frame, { opaque: true });
          preview.renderer.setEffects(effects);
          const a = shot(preview.renderer, 1.37);
          // The export renderer lives on a canvas of a different size (CSS size and DPR are irrelevant).
          const exporter = make(env, 97, 53, { output: { width: w, height: h } });
          exporter.renderer.setSource(frame, { opaque: true });
          exporter.renderer.setEffects(effects);
          const b = shot(exporter.renderer, 1.37);
          assert(b.length === w * h * 4, 'output size');
          assertSame(a, b, `${w}x${h} fx=${String(effects === FX)}`);
          // The same renderer switched to output mode gives the same bytes too.
          preview.renderer.setOutput({ width: w, height: h });
          assertSame(a, shot(preview.renderer, 1.37), `${w}x${h} setOutput on the same renderer`);
          preview.renderer.dispose();
          exporter.renderer.dispose();
        }
      }
    },
  },
  {
    name: 'draw is deterministic, and zero effect levels equal the plain path',
    run(env) {
      const frame = makeFrame(480, 270);
      const plain = make(env, 640, 360);
      plain.renderer.setSource(frame, { opaque: true });
      const reference = shot(plain.renderer, 2.5);
      assertSame(shot(plain.renderer, 2.5), reference, 'draw twice');
      shot(plain.renderer, 9); // another time in between changes nothing
      assertSame(shot(plain.renderer, 2.5), reference, 'draw after another time');

      const fxd = make(env, 640, 360);
      fxd.renderer.setSource(frame, { opaque: true });
      fxd.renderer.setEffects(FX);
      const glitched = shot(fxd.renderer, 2.5);
      assert(diff(glitched, reference) > 0, 'effects had no visible effect');
      assertSame(shot(fxd.renderer, 2.5), glitched, 'effects draw twice');
      fxd.renderer.setEffects({ tear: 0, split: 0, scan: 0 });
      assertSame(shot(fxd.renderer, 2.5), reference, 'zero levels after effects');
      plain.renderer.dispose();
      fxd.renderer.dispose();
    },
  },
  {
    name: 'alpha output: transparent background, straight colour at glyph edges, equals opaque over black',
    run(env) {
      const W = 640;
      const H = 360;
      const white = make(env, 64, 64, {
        output: { width: W, height: H, alpha: true },
        style: { ...PRESETS.mono, background: [60, 0, 0] },
      });
      const cells = white.renderer.cells;
      const last = white.renderer.ramp.chars.length - 1;
      for (let i = 0; i < cells.cols * cells.rows; i++) {
        cells.glyphs[i] = i % 3 === 0 ? 0 : 1 + (i % last);
        cells.colors[i * 3] = 255;
        cells.colors[i * 3 + 1] = 255;
        cells.colors[i * 3 + 2] = 255;
      }
      const px = shot(white.renderer, 0);
      let transparent = 0;
      let edge = 0;
      let darkest = 255;
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3] as number;
        if (a === 0) {
          transparent++;
          assert(px[i] === 0 && px[i + 1] === 0 && px[i + 2] === 0, 'transparent pixel has colour');
        } else if (a < 255) {
          edge++;
          darkest = Math.min(darkest, px[i] as number, px[i + 1] as number, px[i + 2] as number);
        }
      }
      assert(transparent > 1000, 'no transparent pixels (background should be ignored)');
      assert(edge > 200, 'no anti-aliased edge pixels');
      assert(
        darkest >= 253,
        `edge pixels are darkened (darkest channel ${darkest}, expected ~255)`,
      );
      // The configured background does not leak into the alpha output.
      white.renderer.setStyle({ background: [0, 0, 0] });
      assertSame(shot(white.renderer, 0), px, 'background must be ignored in alpha mode');
      white.renderer.dispose();

      // Opaque over black == alpha composited over black, within 1/255, with and without tear and
      // split. (Scan gain above 1 cannot push a straight colour past the glyph tint, so it is left out.)
      for (const effects of [{}, { tear: FX.tear, split: FX.split, seed: FX.seed }]) {
        const frame = makeFrame(480, 270, 0.4);
        const a = make(env, 64, 64, { output: { width: W, height: H, alpha: true } });
        const o = make(env, 64, 64, { output: { width: W, height: H } });
        for (const r of [a.renderer, o.renderer]) {
          r.setSource(frame, { opaque: true });
          r.setEffects(effects);
        }
        const withAlpha = shot(a.renderer, 0.8);
        const opaque = shot(o.renderer, 0.8);
        let worst = 0;
        for (let i = 0; i < opaque.length; i += 4) {
          const alpha = (withAlpha[i + 3] as number) / 255;
          for (let c = 0; c < 3; c++) {
            const composite = (withAlpha[i + c] as number) * alpha;
            worst = Math.max(worst, Math.abs(composite - (opaque[i + c] as number)));
          }
          assert(opaque[i + 3] === 255, 'opaque output must have alpha 255');
        }
        assert(worst <= 1.0 + 1e-6, `composite differs from opaque by ${worst.toFixed(2)}/255`);
        a.renderer.dispose();
        o.renderer.dispose();
      }
    },
  },
  {
    name: 'export sizes: 3840x2160, 1080x1920, odd sizes; readPixelsInto reuses the buffer',
    run(env) {
      const frame = makeFrame(480, 270, 0.2);
      for (const [w, h] of [
        [3840, 2160],
        [1080, 1920],
        [1919, 1079],
        [641, 361],
      ] as const) {
        const { renderer } = make(env, 50, 50, { output: { width: w, height: h } });
        renderer.setSource(frame, { opaque: true });
        renderer.draw(0);
        const l = renderer.layout;
        assert(l.width <= w && l.height <= h, `${w}x${h}: grid exceeds the output`);
        assert(Number.isInteger(l.cellW) && Number.isInteger(l.cellH), 'cells are not integer');
        assert(
          l.width === COLS * l.cellW && l.height === ROWS * l.cellH,
          'grid is not integer-cell',
        );
        const target = new Uint8Array(w * h * 4);
        assert(renderer.readPixelsInto(target) === target, 'readPixelsInto must return its target');
        assert(
          target.some((v) => v > 0),
          `${w}x${h}: blank frame`,
        );
        let threw = false;
        try {
          renderer.readPixelsInto(new Uint8Array(16));
        } catch {
          threw = true;
        }
        assert(threw, 'a wrong target size must throw');
        renderer.dispose();
      }
      const { renderer } = make(env, 50, 50, { output: { width: 640, height: 360 } });
      let rejected = false;
      try {
        renderer.setOutput({ width: 1e7, height: 10 });
      } catch {
        rejected = true;
      }
      assert(
        rejected && renderer.output?.width === 640,
        'a bad output must throw and keep the old one',
      );
      renderer.setOutput(null);
      assert(renderer.output === null, 'setOutput(null) returns to the canvas');
      renderer.dispose();
    },
  },
  {
    name: 'context loss and restore with a raw opaque source (canvas and output mode)',
    async run(env) {
      for (const output of [undefined, { width: 640, height: 360 }]) {
        let lost = (): void => undefined;
        let restored = (): void => undefined;
        const { renderer, canvas } = make(env, 640, 360, {
          ...(output ? { output } : {}),
          onContextLost: () => lost(),
          onContextRestored: () => restored(),
        });
        const ext = gl2(canvas).getExtension('WEBGL_lose_context');
        if (!ext) return; // cannot be simulated here
        renderer.setSource(makeFrame(320, 180, 0.5), { opaque: true });
        renderer.setEffects(FX);
        const before = shot(renderer, 0.9);
        await waitFor((done) => {
          lost = done;
          ext.loseContext();
        }, 'context loss');
        await pause(); // restoreContext() is ignored while the lost event is still being dispatched
        assert(renderer.lost, 'renderer should report lost');
        await waitFor((done) => {
          restored = done;
          ext.restoreContext();
        }, 'context restore');
        assertSame(shot(renderer, 0.9), before, `after restore (output=${String(!!output)})`);
        renderer.dispose();
      }
    },
  },
  {
    name: 'video element: opaque by default, fast path identical, recovers from context loss',
    async run(env) {
      const video = await makeVideo();
      if (!video) return; // MediaRecorder is not available here
      let lost = (): void => undefined;
      let restored = (): void => undefined;
      const { renderer, canvas } = make(env, 640, 360, {
        onContextLost: () => lost(),
        onContextRestored: () => restored(),
      });
      video.pause();
      video.currentTime = 0.2;
      await waitFor(
        (done) => video.addEventListener('seeked', () => done(), { once: true }),
        'seek',
      );
      renderer.setSource(video); // default: opaque
      const fast = shot(renderer, 0);
      renderer.setSource(video, { opaque: false });
      const general = shot(renderer, 0);
      assertSame(fast, general, 'video fast path vs premultiply path');
      assert(
        renderer.readCells().glyphs.some((g) => g > 0),
        'video frame is empty',
      );
      renderer.setSource(video);
      renderer.draw(0);
      const ext = gl2(canvas).getExtension('WEBGL_lose_context');
      if (ext) {
        const before = shot(renderer, 0);
        await waitFor((done) => {
          lost = done;
          ext.loseContext();
        }, 'context loss');
        await pause(); // restoreContext() is ignored while the lost event is still being dispatched
        await waitFor((done) => {
          restored = done;
          ext.restoreContext();
        }, 'context restore');
        assertSame(shot(renderer, 0), before, 'video after context restore');
      }
      renderer.dispose();
      video.removeAttribute('src');
    },
  },
];

/** Per-frame cost of feeding raw 1280x720 and 1920x1080 frames, general vs opaque path. */
export function benchSources(env: GlCaseEnv, frames = 60): BenchRow[] {
  const rows: BenchRow[] = [];
  for (const [w, h] of [
    [1280, 720],
    [1920, 1080],
  ] as const) {
    const a = makeFrame(w, h, 0);
    const b = makeFrame(w, h, 1);
    for (const opaque of [false, true]) {
      const { renderer } = make(env, 1280, 720, { cols: 168, rows: 74 });
      renderer.setSource(a, { opaque });
      const run = (upload: boolean): number => {
        renderer.draw(0);
        renderer.readCells(); // GPU synchronisation
        const start = performance.now();
        for (let i = 0; i < frames; i++) {
          if (upload) renderer.updateSource(i % 2 ? a : b);
          renderer.draw(0);
          renderer.readCells();
        }
        return (performance.now() - start) / frames;
      };
      run(true); // warm-up: shaders, textures, JIT
      // Best of five runs: the minimum is the least disturbed by other work on the machine.
      let frameMs = Infinity;
      let baselineMs = Infinity;
      for (let k = 0; k < 5; k++) {
        frameMs = Math.min(frameMs, run(true));
        baselineMs = Math.min(baselineMs, run(false));
      }
      rows.push({ size: `${w}x${h}`, opaque, frameMs, baselineMs });
      renderer.dispose();
    }
  }
  return rows;
}
