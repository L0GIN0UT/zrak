/**
 * The renderer handed to the export backend: a second engine renderer on an offscreen canvas that
 * draws into a fixed-size output with exactly the style, effects, grid and fit of the preview
 * (`renderConfig` feeds both), so what is exported is what was on screen.
 */
import { createRenderer, loadFont, type Renderer } from '@asci/engine';
import type { FrameRenderer } from '../../convert/backend';
import type { RenderConfig } from './style-model';

export interface ExportRenderer {
  readonly renderer: FrameRenderer;
  /** Releases the GPU resources. Call when the export has finished, whatever the outcome. */
  dispose(): void;
}

export interface OutputSize {
  width: number;
  height: number;
  /** Transparent background (straight alpha). */
  alpha: boolean;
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
  let failure: unknown = null;
  const canvas = makeCanvas();
  const engine: Renderer = createRenderer(canvas, {
    cols: cfg.cols,
    rows: cfg.rows,
    font: cfg.font,
    cellAspect: cfg.cellAspect,
    style: cfg.style,
    fit: cfg.fit,
    output: { width: out.width, height: out.height, alpha: out.alpha },
    onError: (e) => {
      failure ??= e;
    },
  });
  engine.setEffects(cfg.effects);
  const bytes = out.width * out.height * 4;
  let sw = 0;
  let sh = 0;

  const renderer: FrameRenderer = {
    outputLayout: 'rgba',
    render(rgba, w, h, t, target) {
      if (target.byteLength < bytes) throw new Error('the output buffer is too small');
      const frame = { data: rgba, width: w, height: h };
      if (w !== sw || h !== sh) {
        // Decoded video frames are opaque: the fast upload path.
        engine.setSource(frame, { opaque: true });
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
    dispose() {
      engine.dispose();
      if (canvas instanceof HTMLCanvasElement) {
        canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
      }
    },
  };
}
