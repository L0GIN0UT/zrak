import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const cyrillic = /[\u0400-\u04FF]/;
const here = fileURLToPath(new URL('.', import.meta.url));
const rustDir = join(here, '..', 'src-tauri', 'src');

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path, ext) : ext.test(name) ? [path] : [];
  });
}

/** Lines of code (comment-only lines dropped) that contain Cyrillic. */
function offending(path: string, text: string): string[] {
  return text
    .split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => !/^\s*(\/\/|\/\*|\*)/.test(line) && cyrillic.test(line))
    .map(({ n }) => `${path}:${n}`);
}

// Deliberate exceptions, each with its reason:
// - copy.ts: the Russian dictionary; copy-en.ts: only the native names of the two languages.
// - dev-backend.ts: stress-test file names for the development converter (never in a release).
const TS_EXCEPTIONS = ['copy.ts', 'copy-en.ts', 'dev-backend.ts'];

describe('no Russian text outside the dictionaries', () => {
  it('TypeScript sources of the launcher', () => {
    const found = files(here, /\.ts$/)
      .filter((p) => !/\.test\.ts$/.test(p) && !TS_EXCEPTIONS.some((e) => p.endsWith(e)))
      .flatMap((p) => offending(p, readFileSync(p, 'utf8')));
    expect(found).toEqual([]);
  });

  it('Rust sources, outside locale.rs and the test modules', () => {
    const found = files(rustDir, /\.rs$/)
      .filter((p) => !p.endsWith('locale.rs'))
      .flatMap((p) => {
        const text = readFileSync(p, 'utf8');
        const cut = text.indexOf('#[cfg(test)]');
        return offending(p, cut === -1 ? text : text.slice(0, cut));
      });
    expect(found).toEqual([]);
  });

  it('index.html has no Russian text', () => {
    expect(cyrillic.test(readFileSync(join(here, '..', 'index.html'), 'utf8'))).toBe(false);
  });
});
