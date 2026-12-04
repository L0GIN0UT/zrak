import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the built page works from any folder or file server.
  base: './',
  build: { target: 'es2023' },
});
