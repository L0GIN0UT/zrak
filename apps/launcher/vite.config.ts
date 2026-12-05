import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { playerPlugin } from './vite-player.ts';

/** Ships the font licence (SIL OFL 1.1) next to the bundled font files in `assets/`. */
function fontLicence(): Plugin {
  return {
    name: 'font-licence',
    generateBundle() {
      const pkg = createRequire(import.meta.url).resolve('@fontsource/jetbrains-mono/package.json');
      this.emitFile({
        type: 'asset',
        fileName: 'assets/JetBrainsMono-OFL.txt',
        source: readFileSync(join(dirname(pkg), 'LICENSE')),
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [fontLicence(), playerPlugin()],
  // Tauri expects a fixed port; 5173 belongs to the playground.
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  clearScreen: false,
  build: {
    // The export transport spike and converter check pages are built only when ASCI_SPIKE=1 (spike
    // builds); a default build never contains them.
    ...(process.env.ASCI_SPIKE === '1'
      ? {
          rollupOptions: {
            input: {
              main: 'index.html',
              exportSpike: 'export-spike.html',
              convertCheck: 'convert-check.html',
            },
          },
        }
      : {}),
    target: 'es2023',
    // The CSP forbids data: fonts; never inline assets.
    assetsInlineLimit: 0,
  },
});
