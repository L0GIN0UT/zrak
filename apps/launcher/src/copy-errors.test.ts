import { describe, expect, it } from 'vitest';
import { t, type CopyKey } from './copy';
import { ERROR_CODES } from './convert/spec';
import { failureText } from './ui/converter/view';

const cyrillic = /[\u0400-\u04FF]/;

describe('backend error codes in Russian', () => {
  it('every code has its own sentence in copy.ts', () => {
    for (const code of ERROR_CODES) {
      const text = t(`ex.err.${code}` as CopyKey);
      expect(text, code).toBeTruthy();
      expect(text, code).toMatch(cyrillic);
      expect(text, code).not.toMatch(/^ex\./);
    }
  });

  it('failureText uses it, and never shows the raw code', () => {
    for (const code of ERROR_CODES) {
      const text = failureText(code, 'raw english detail');
      expect(text).toMatch(cyrillic);
      expect(text).not.toContain('raw english detail');
    }
  });
});
