import '@fontsource/jetbrains-mono/400.css';
import { createRenderer } from '@asci/engine';
import { fillTestPattern } from './pattern';
import { FrameStats } from './stats';

const COLS = 168;
const ROWS = 74;
const FONT_FAMILY = '"JetBrains Mono"';
// Printable ASCII: the ramp order is computed from the font, not from this string.
const CHARSET = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join('');

const canvas = document.querySelector<HTMLCanvasElement>('#view');
const hud = document.querySelector<HTMLElement>('#hud');
if (!canvas || !hud) throw new Error('Playground markup is missing');

async function start(canvas: HTMLCanvasElement, hud: HTMLElement): Promise<void> {
  await document.fonts.load(`400 16px ${FONT_FAMILY}`);

  const renderer = createRenderer(canvas, {
    cols: COLS,
    rows: ROWS,
    charset: CHARSET,
    font: { family: FONT_FAMILY, weight: 400 },
  });
  const glyphCount = renderer.ramp.chars.length;

  const fit = (w: number, h: number): void => {
    renderer.resize(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  };
  fit(window.innerWidth * devicePixelRatio, window.innerHeight * devicePixelRatio);
  new ResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry) return;
    const px = entry.devicePixelContentBoxSize?.[0];
    if (px) fit(px.inlineSize, px.blockSize);
    else
      fit(entry.contentRect.width * devicePixelRatio, entry.contentRect.height * devicePixelRatio);
  }).observe(canvas, { box: 'device-pixel-content-box' });

  const stats = new FrameStats(2000);
  const startMs = performance.now();
  let lastMs = startMs;
  let lastHud = 0;

  const frame = (now: number): void => {
    stats.push(now, now - lastMs);
    lastMs = now;
    fillTestPattern(
      renderer.cells.glyphs,
      renderer.cells.colors,
      COLS,
      ROWS,
      (now - startMs) / 1000,
      glyphCount,
    );
    renderer.draw();

    if (now - lastHud > 250) {
      lastHud = now;
      const s = stats.summary(now);
      hud.textContent =
        `${s.fps.toFixed(1)} FPS\n` +
        `frame avg ${s.avgMs.toFixed(2)} ms  worst ${s.worstMs.toFixed(2)} ms (2 s)\n` +
        `grid ${COLS}x${ROWS}  ramp ${glyphCount} glyphs`;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start(canvas, hud).catch((err: unknown) => {
  hud.textContent = `error: ${err instanceof Error ? err.message : String(err)}`;
});
