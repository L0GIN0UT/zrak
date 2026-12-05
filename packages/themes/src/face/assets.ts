/** Layers of a head picture as the theme reads them (decoded once from the generated module). */
export interface FaceAssets {
  readonly cols: number;
  readonly rows: number;
  /** Ink tone of the photograph, 0..1 per cell (the picture at the light it was shot in). */
  readonly tone: Float32Array;
  /** Albedo / occupancy: 1 on lit material, 0 on the background and in deep cavities. */
  readonly body: Float32Array;
  /** Soft mask of the moving part (lower jaw / chin), 0..1. */
  readonly jaw: Float32Array;
  /** Coarse surface normal of the head (a smoothed dome from the body mask), unit vectors. */
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  /** Eye or socket centres and half size, in layer cells. */
  readonly eyes: readonly (readonly [number, number])[];
  readonly eyeR: readonly [number, number];
  /** Unit direction (x right, y down, z toward the viewer) of the light in the photograph. */
  readonly light: readonly [number, number, number];
}

/** Metadata block of a generated module. */
export interface FaceMeta {
  readonly eyes: readonly (readonly [number, number])[];
  readonly eyeR: readonly [number, number];
  readonly light: readonly [number, number, number];
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 to bytes (pure: no `atob`, which hosts may not provide). */
export function decodeBase64(text: string): Uint8Array {
  const lookup = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) lookup[ALPHABET.charCodeAt(i)] = i;
  let pad = 0;
  if (text.endsWith('==')) pad = 2;
  else if (text.endsWith('=')) pad = 1;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const a = lookup[text.charCodeAt(i)] as number;
    const b = lookup[text.charCodeAt(i + 1)] as number;
    const c = lookup[text.charCodeAt(i + 2)] as number;
    const d = lookup[text.charCodeAt(i + 3)] as number;
    const n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

function toUnit(b64: string, n: number): Float32Array {
  const bytes = decodeBase64(b64);
  if (bytes.length !== n) throw new Error(`face layer has ${bytes.length} bytes, expected ${n}`);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (bytes[i] as number) / 255;
  return out;
}

/** Normal strength of the dome (how steep the smoothed mask is read). */
const DOME_GAIN = 11;
/** Box radius (cells) and passes of the smoothing that turns the mask into a dome. */
const DOME_RADIUS = 5;
const DOME_PASSES = 3;

/** Separable box blur, in place, edges clamped. */
function boxBlur(a: Float32Array, cols: number, rows: number, radius: number): void {
  const tmp = new Float32Array(Math.max(cols, rows));
  const win = 2 * radius + 1;
  for (let r = 0; r < rows; r++) {
    const o = r * cols;
    for (let c = 0; c < cols; c++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        const cc = c + k < 0 ? 0 : c + k >= cols ? cols - 1 : c + k;
        sum += a[o + cc] as number;
      }
      tmp[c] = sum / win;
    }
    for (let c = 0; c < cols; c++) a[o + c] = tmp[c] as number;
  }
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        const rr = r + k < 0 ? 0 : r + k >= rows ? rows - 1 : r + k;
        sum += a[rr * cols + c] as number;
      }
      tmp[r] = sum / win;
    }
    for (let r = 0; r < rows; r++) a[r * cols + c] = tmp[r] as number;
  }
}

/** Decodes the three layers and derives the coarse normals. */
export function decodeFace(
  cols: number,
  rows: number,
  meta: FaceMeta,
  toneB64: string,
  bodyB64: string,
  jawB64: string,
): FaceAssets {
  const n = cols * rows;
  const body = toUnit(bodyB64, n);
  const h = Float32Array.from(body);
  for (let p = 0; p < DOME_PASSES; p++) boxBlur(h, cols, rows, DOME_RADIUS);
  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  const nz = new Float32Array(n);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const gx =
        ((h[r * cols + Math.min(cols - 1, c + 1)] as number) -
          (h[r * cols + Math.max(0, c - 1)] as number)) /
        2;
      const gy =
        ((h[Math.min(rows - 1, r + 1) * cols + c] as number) -
          (h[Math.max(0, r - 1) * cols + c] as number)) /
        2;
      const x = -gx * DOME_GAIN;
      const y = -gy * DOME_GAIN;
      const inv = 1 / Math.sqrt(x * x + y * y + 1);
      nx[i] = x * inv;
      ny[i] = y * inv;
      nz[i] = inv;
    }
  }
  const [lx, ly, lz] = meta.light;
  const ln = 1 / Math.hypot(lx, ly, lz);
  return {
    cols,
    rows,
    tone: toUnit(toneB64, n),
    body,
    jaw: toUnit(jawB64, n),
    nx,
    ny,
    nz,
    eyes: meta.eyes,
    eyeR: meta.eyeR,
    light: [lx * ln, ly * ln, lz * ln],
  };
}
