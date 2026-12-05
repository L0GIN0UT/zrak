import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['**/dist/**', '**/node_modules/**', 'refs/**', 'docs/**', 'design/**'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // The engine is a standalone library: it must never reach into an app.
    files: ['packages/engine/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/apps/**', '@asci/playground*'],
              message: 'Engine must not import from apps.',
            },
          ],
        },
      ],
    },
  },
  {
    // A theme is data plus pure functions: it receives input values and draws cells. No DOM, no
    // timers, no network, no storage, no clock, no randomness; the only dependency is the engine.
    // This is what lets third-party themes run sandboxed later.
    files: ['packages/themes/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...[
          'window',
          'document',
          'navigator',
          'fetch',
          'XMLHttpRequest',
          'WebSocket',
          'localStorage',
          'sessionStorage',
          'indexedDB',
          'setTimeout',
          'setInterval',
          'requestAnimationFrame',
          'performance',
          'Date',
          'globalThis',
          'self',
          'crypto',
          'queueMicrotask',
          'clearTimeout',
          'clearInterval',
          'structuredClone',
          'Worker',
          'WebAssembly',
          'SharedArrayBuffer',
          'Atomics',
          'process',
          'global',
          'Buffer',
          'setImmediate',
          'location',
          'parent',
          'top',
          'open',
          'postMessage',
          'Intl',
          'Function',
          'Reflect',
          'Proxy',
          'WeakRef',
          'OffscreenCanvas',
          'MessageChannel',
          'BroadcastChannel',
          'EventSource',
          'importScripts',
          'console',
        ].map((name) => ({ name, message: 'Themes are pure: no ambient browser or clock APIs.' })),
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Use the seeded hash in math.ts.' },
        { object: 'Date', property: 'now', message: 'Themes have no clock; use the step time.' },
        { object: 'performance', property: 'now', message: 'Themes have no clock.' },
      ],
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression', message: 'Themes cannot load code dynamically.' },
        { selector: 'MetaProperty', message: 'Themes have no module metadata (import.meta).' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/apps/**', '@asci/playground*', '@asci/launcher*'],
              message: 'Themes must not import from apps.',
            },
            {
              regex: '^(?!\\.{1,2}(/|$)|@asci/engine$).',
              message: 'A theme may only import the engine and its own files.',
            },
          ],
        },
      ],
    },
  },
  {
    // The engine is a type-only dependency of a theme (the host owns the renderer); only the test
    // helper `testing.ts` may import engine values.
    files: ['packages/themes/src/**/*.ts'],
    ignores: ['**/*.test.ts', '**/testing.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@asci/engine'],
              allowTypeImports: true,
              message: 'Themes import engine types only.',
            },
          ],
        },
      ],
    },
  },
  { files: ['**/*.{js,mjs}'], extends: [tseslint.configs.disableTypeChecked] },
);
