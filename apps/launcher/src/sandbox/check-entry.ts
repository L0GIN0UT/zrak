/**
 * Entry of the browser check (`scripts/check-sandbox.mjs`): runs one scene through the same
 * `SandboxScene` the app uses and reports what happened. Built only for that check; the app does
 * not include it.
 */
import { SandboxScene, type SceneFailure } from './host';

export interface RunOptions {
  url: string;
  reacts?: string[];
  /** How long to keep asking for frames, in milliseconds. */
  ms?: number;
}

export interface Outcome {
  started: boolean;
  failure: SceneFailure | null;
  frames: number;
  /** Glyph of the first cell of the newest frame: the scene's own report (see the scenes). */
  cell0: number | null;
  /** Animation frames of THIS page while the scene ran: proof the launcher stayed responsive. */
  raf: number;
  elapsed: number;
}

async function run(source: string, opts: RunOptions): Promise<Outcome> {
  let raf = 0;
  let alive = true;
  const loop = (): void => {
    raf++;
    if (alive) requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  const t0 = performance.now();
  const out: Outcome = {
    started: false,
    failure: null,
    frames: 0,
    cell0: null,
    raf: 0,
    elapsed: 0,
  };
  const scene = new SandboxScene({
    parent: document.body,
    reacts: (opts.reacts ?? []) as never,
    url: opts.url,
    onFail: (f) => {
      out.failure = f;
    },
  });
  try {
    await scene.start(source, 1);
    out.started = true;
    scene.setSurface([' ', '.', '#', '@'], [0, 0.3, 0.6, 1]);
    const input = {
      pointerX: 0,
      pointerY: 0,
      pointerDown: false,
      clicks: 0,
      audioLevel: 0,
      typingRate: 0,
    };
    const until = t0 + (opts.ms ?? 900);
    while (performance.now() < until && !out.failure) {
      const f = scene.takeFrame();
      if (f) {
        out.frames++;
        out.cell0 = f.glyphs[0] ?? null;
      }
      scene.request((performance.now() - t0) / 1000, input);
      await new Promise((r) => setTimeout(r, 16));
    }
  } catch {
    // the failure is in `out.failure`
  }
  alive = false;
  scene.dispose();
  out.raf = raf;
  out.elapsed = Math.round(performance.now() - t0);
  return out;
}

(window as unknown as { zrakCheck: { run: typeof run } }).zrakCheck = { run };
