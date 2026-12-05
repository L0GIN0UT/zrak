import '@fontsource/jetbrains-mono/500.css';
import { CHARSETS, loadFont } from '@asci/engine';
import {
  GL_CASES,
  benchSources,
  hasWebGL2,
  type BenchRow,
  type GlCaseEnv,
} from '@asci/engine/gl-cases';

/**
 * Runs the engine's WebGL cases (the same list the unit-test runner skips without a GPU) in a real
 * browser. Open /selftest.html; add ?bench=1 for the source-upload timings. The result is shown on
 * the page and published as `window.__selftest` for automation.
 */
interface CaseResult {
  name: string;
  ok: boolean;
  error?: string;
  ms: number;
}
interface Report {
  webgl2: boolean;
  done: boolean;
  results: CaseResult[];
  bench?: BenchRow[];
}

const log = document.querySelector<HTMLElement>('#log');
const report: Report = { webgl2: false, done: false, results: [] };
(window as unknown as { __selftest: Report }).__selftest = report;

const show = (): void => {
  if (!log) return;
  const lines = report.results.map(
    (r) =>
      `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms.toFixed(0)} ms)${r.error ? `\n      ${r.error}` : ''}`,
  );
  if (report.bench) {
    lines.push('', 'frame source cost per frame (ms, incl. GPU sync):');
    for (const b of report.bench) {
      lines.push(
        `  ${b.size} ${b.opaque ? 'opaque fast path' : 'premultiply path'}: ${b.frameMs.toFixed(2)}  (no-upload baseline ${b.baselineMs.toFixed(2)}, upload+convert ${(b.frameMs - b.baselineMs).toFixed(2)})`,
      );
    }
  }
  log.textContent = `webgl2: ${String(report.webgl2)}  done: ${String(report.done)}\n\n${lines.join('\n')}`;
};

async function main(): Promise<void> {
  const font = { family: '"JetBrains Mono"', weight: 500 };
  await loadFont(font, CHARSETS.ascii);
  const env: GlCaseEnv = {
    font,
    makeCanvas: (w, h) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    },
  };
  report.webgl2 = hasWebGL2(env);
  if (report.webgl2) {
    for (const c of GL_CASES) {
      const start = performance.now();
      try {
        await c.run(env);
        report.results.push({ name: c.name, ok: true, ms: performance.now() - start });
      } catch (err) {
        report.results.push({
          name: c.name,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          ms: performance.now() - start,
        });
      }
      show();
    }
    if (new URLSearchParams(location.search).get('bench') === '1') {
      report.bench = benchSources(env);
    }
  }
  report.done = true;
  show();
}

main().catch((err: unknown) => {
  report.results.push({ name: 'self-test setup', ok: false, error: String(err), ms: 0 });
  report.done = true;
  show();
});
