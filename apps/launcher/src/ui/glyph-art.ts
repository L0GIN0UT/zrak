const RAMP = ' .:-=+*#%@';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A stable hash of an id (the placeholder of a theme looks the same every time). */
export function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/** A small decorative glyph picture: a soft blob of noise. Not a preview of the theme. */
export function glyphArt(seed: number, cols: number, rows: number): string {
  const rnd = lcg(seed);
  let out = '';
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const d = Math.hypot((x - cols / 2) / (cols / 2), (y - rows / 2) / (rows / 2));
      const v = Math.max(0, 1 - d) * (0.5 + rnd() * 0.7);
      out += RAMP[Math.min(RAMP.length - 1, Math.floor(v * RAMP.length))];
    }
    out += '\n';
  }
  return out;
}

/** The same quiet dotted field for every theme: a placeholder that does not pretend to be a preview. */
export function neutralArt(cols: number, rows: number): string {
  const line = Array.from({ length: cols }, (_, x) => (x % 4 === 0 ? ':' : '.')).join('');
  const shifted = Array.from({ length: cols }, (_, x) => (x % 4 === 2 ? ':' : '.')).join('');
  return Array.from({ length: rows }, (_, y) => (y % 2 === 0 ? line : shifted)).join('\n');
}
