/**
 * A `FrameRenderer` over the real engine: an offscreen canvas, `setOutput` at the export size,
 * `readPixelsInto` straight into the shared sink slot. The converter screen may build its own (with
 * its own style and grid); this one is the reference the end-to-end check measures, and the same
 * calls the preview makes (`setSource`, `draw`) so that preview and export share one code path.
 */
import '@fontsource/jetbrains-mono/latin-600.css';
import {
  PRESETS,
  createRenderer,
  loadFont,
  type PresetName,
  type RawFrame,
  type Renderer,
  type Style,
} from '@asci/engine';
import type { FrameRenderer } from './backend';

const FONT = { family: '"JetBrains Mono"', weight: 600 } as const;

export interface EngineRendererOptions {
  width: number;
  height: number;
  /** Straight-alpha output (ProRes 4444, PNG sequence); false bakes the background in. */
  alpha?: boolean;
  preset?: PresetName;
  /** Grid size; by default 168 x 74 for a landscape output and 74 x 168 for a portrait one. */
  cols?: number;
  rows?: number;
  style?: Partial<Style>;
}

export interface EngineFrameRenderer extends FrameRenderer {
  readonly renderer: Renderer;
  dispose(): void;
}

export async function createEngineFrameRenderer(
  opts: EngineRendererOptions,
): Promise<EngineFrameRenderer> {
  const { width, height } = opts;
  const portrait = height > width;
  const cols = opts.cols ?? (portrait ? 74 : 168);
  const rows = opts.rows ?? (portrait ? 168 : 74);
  const charset = opts.style?.charset ?? '';
  await loadFont(FONT, charset || ' .:-=+*#%@');
  const canvas = new OffscreenCanvas(16, 16);
  const renderer = createRenderer(canvas, {
    cols,
    rows,
    font: FONT,
    style: { ...PRESETS[opts.preset ?? 'crimson'], ...opts.style },
    output: { width, height, alpha: opts.alpha === true },
    fit: 'cover',
  });
  // One RawFrame wrapper per source view: the shared-memory views are stable, so the wrapper (and
  // the GPU textures behind it) are reused for every frame of a slot.
  const wrappers = new WeakMap<Uint8Array, RawFrame>();
  let current: RawFrame | null = null;
  return {
    outputLayout: 'rgba',
    renderer,
    render(rgba, w, h, t, out) {
      let frame = wrappers.get(rgba);
      if (!frame || frame.width !== w || frame.height !== h) {
        frame = { data: rgba, width: w, height: h };
        wrappers.set(rgba, frame);
      }
      if (current === null) renderer.setSource(frame, { opaque: true });
      else renderer.updateSource(frame); // same kind of frame: the textures are reused
      current = frame;
      renderer.draw(t);
      renderer.readPixelsInto(out);
    },
    dispose() {
      renderer.dispose();
    },
  };
}
