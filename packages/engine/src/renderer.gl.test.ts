import { describe, it } from 'vitest';
import { GL_CASES, hasWebGL2, type GlCaseEnv } from './gl-cases';

// These cases need WebGL2, a canvas and fonts: a browser. In plain Node there is no GL context, so
// the whole suite is SKIPPED here; the same cases run in a real browser from the playground's
// self-test page (apps/playground/selftest.html).
const env: GlCaseEnv | null =
  typeof OffscreenCanvas !== 'undefined' && typeof document !== 'undefined'
    ? {
        makeCanvas: (w, h) => {
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          return c;
        },
        font: { family: 'monospace', weight: 400 },
      }
    : null;

describe.skipIf(!env || !hasWebGL2(env))('renderer on a real WebGL2 context', () => {
  for (const c of GL_CASES) {
    it(c.name, async () => {
      if (env) await c.run(env);
    });
  }
});
