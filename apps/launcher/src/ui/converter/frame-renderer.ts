/**
 * The renderer handed to the export backend: a second engine renderer on an offscreen canvas that
 * draws into a fixed-size output with exactly the style, effects, grid and fit of the preview
 * (`renderConfig` feeds both), so what is exported is what was on screen.
 */
import { createRenderer, loadFont, type Renderer } from '@asci/engine';
import type { ExportFormat, FrameRenderer } from '../../convert/backend';
import { normalizeSize } from '../../convert/spec';
import type { RenderConfig } from './style-model';

export interface ExportRenderer {
  readonly renderer: FrameRenderer;
  /** The size the frames really have (what the backend will expect). */
  readonly size: { width: number; height: number };
  /** Releases the GPU resources. Call when the export has finished, whatever the outcome. */
  dispose(): void;
}

export interface OutputSize {
  /** The format decides the real size (`normalizeSize`: an odd MP4 side is cut by one pixel). */
  format: ExportFormat;
  width: number;
  height: number;
  /** Transparent background (straight alpha). */
  alpha: boolean;
  /**
   * The source is a still picture, which may carry transparency of its own (straight alpha).
   * Decoded video frames are opaque and take the fast upload path.
   */
  still?: boolean;
}

function makeCanvas(): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(16, 16);
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 16;
  return c;
}

export async function createExportRenderer(
  cfg: RenderConfig,
  out: OutputSize,
): Promise<ExportRenderer> {
  await loadFont(cfg.font, cfg.charsetText);
  const { width, height } = normalizeSize(out.format, out.width, out.height);
  let failure: unknown = null;
  const canvas = makeCanvas();
  const engine: Renderer = createRenderer(canvas, {
    cols: cfg.cols,
    rows: cfg.rows,
    font: cfg.font,
    cellAspect: cfg.cellAspect,
    style: cfg.style,
    fit: cfg.fit,
    output: { width, height, alpha: out.alpha },
    onError: (e) => {
      failure ??= e;
    },
  });
  engine.setEffects(cfg.effects);
  const bytes = width * height * 4;
  let sw = 0;
  let sh = 0;

  const renderer: FrameRenderer = {
    outputLayout: 'rgba',
    render(rgba, w, h, t, target) {
      if (target.byteLength < bytes) throw new Error('the output buffer is too small');
      const frame = { data: rgba, width: w, height: h };
      if (w !== sw || h !== sh) {
        // Decoded video frames are opaque (the fast upload path); a still keeps its alpha.
        engine.setSource(frame, { opaque: out.still !== true });
        sw = w;
        sh = h;
      } else {
        engine.updateSource(frame);
      }
      engine.draw(t);
      if (failure) {
        throw failure instanceof Error ? failure : new Error('the renderer reported an error');
      }
      engine.readPixelsInto(target.byteLength === bytes ? target : target.subarray(0, bytes));
    },
  };

  return {
    renderer,
    size: { width, height },
    dispose() {
      engine.dispose();
      if (canvas instanceof HTMLCanvasElement) {
        canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
      }
    },
  };
}
