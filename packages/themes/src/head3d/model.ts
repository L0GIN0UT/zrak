/** A head as a quantised point cloud (decoded once from a generated module, then read-only). */
export interface HeadModel {
  readonly n: number;
  /** Rest-pose positions in rows of the design grid, y up, z toward the viewer. */
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
  /** Unit normals. */
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  /** Baked ambient occlusion, 0 (a deep cavity) .. 1 (open). */
  readonly ao: Float32Array;
  /** 1 for the points of the moving jaw. */
  readonly jaw: Uint8Array;
  /** Radius of the bounding sphere around the origin (rows). */
  readonly radius: number;
  /** Hinge of the jaw: a point on its axis (the axis runs along x). */
  readonly hinge: readonly [number, number, number];
}

/** Metadata block of a generated module. */
export interface HeadMeta {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly radius: number;
  readonly hinge: readonly [number, number, number];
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

/** Bytes per point of the generated blob: 3 x uint16 position, 2 x uint8 octahedral normal, 1 flags. */
export const POINT_BYTES = 9;

export function decodeHead(count: number, meta: HeadMeta, b64: string): HeadModel {
  const bytes = decodeBase64(b64);
  if (bytes.length !== count * POINT_BYTES) {
    throw new Error(`head model has ${bytes.length} bytes, expected ${count * POINT_BYTES}`);
  }
  const px = new Float32Array(count);
  const py = new Float32Array(count);
  const pz = new Float32Array(count);
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const nz = new Float32Array(count);
  const ao = new Float32Array(count);
  const jaw = new Uint8Array(count);
  const o1 = count * 2;
  const o2 = count * 4;
  const o3 = count * 6;
  const o4 = count * 7;
  const o5 = count * 8;
  const u16 = (o: number): number => (bytes[o] as number) | ((bytes[o + 1] as number) << 8);
  for (let i = 0; i < count; i++) {
    px[i] = meta.min[0] + (u16(i * 2) / 65535) * (meta.max[0] - meta.min[0]);
    py[i] = meta.min[1] + (u16(o1 + i * 2) / 65535) * (meta.max[1] - meta.min[1]);
    pz[i] = meta.min[2] + (u16(o2 + i * 2) / 65535) * (meta.max[2] - meta.min[2]);
    let x = ((bytes[o3 + i] as number) / 255) * 2 - 1;
    let y = ((bytes[o4 + i] as number) / 255) * 2 - 1;
    const z = 1 - Math.abs(x) - Math.abs(y);
    if (z < 0) {
      const tx = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
      y = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
      x = tx;
    }
    const inv = 1 / Math.hypot(x, y, z);
    nx[i] = x * inv;
    ny[i] = y * inv;
    nz[i] = z * inv;
    const f = bytes[o5 + i] as number;
    ao[i] = (f & 127) / 127;
    jaw[i] = f >> 7;
  }
  return { n: count, px, py, pz, nx, ny, nz, ao, jaw, radius: meta.radius, hinge: meta.hinge };
}
