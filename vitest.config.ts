import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'scripts/**/*.test.mjs'],
    // Theme tests render thousands of frames; the default 5 s is too tight on a busy machine.
    testTimeout: 30_000,
  },
});
