import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // Tauri expects a fixed port; 5173 belongs to the playground.
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  clearScreen: false,
  build: {
    target: 'es2023',
    // The CSP forbids data: fonts; never inline assets.
    assetsInlineLimit: 0,
  },
});
