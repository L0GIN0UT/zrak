import {
  PCG_ADD,
  PCG_MUL,
  PCG_WORD,
  SCAN_AMPLITUDE,
  SCAN_BANDS,
  SCAN_HALF_HEIGHT,
  SCAN_SPEED,
  TEAR_BLOCK_ROWS,
} from './effects';
import { LUT_SIZE } from './ramp';
import {
  BAYER_4X4,
  COLOR_EPS,
  DETAIL_COARSE_LOD,
  DETAIL_LOCAL,
  DETAIL_THIN,
  LUMA_WEIGHTS,
  MAX_PALETTE_STOPS,
  PALETTE_EPS_AT,
  PALETTE_EPS_BLEND,
  SHOULDER_GAIN,
  SHOULDER_POWER,
  SRGB,
} from './style';

/** GLSL float literal with full round-trip precision (never truncated, always has a point or exponent). */
export function glslFloat(n: number): string {
  const t = String(n);
  return /[.e]/i.test(t) ? t : `${t}.0`;
}

export const VERTEX_SHADER = `#version 300 es
// Full-screen triangle generated from gl_VertexID: no vertex buffers.
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * Raster pass: pixel -> cell -> glyph tile texel -> tint. All lookups are integer
 * texelFetch calls, so there is no filtering and cells are pixel-exact.
 */
export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

uniform usampler2D uGlyphs;  // R16UI, one texel per cell: glyph index
uniform sampler2D uColors;   // RGBA8, one texel per cell: tint
uniform sampler2D uAtlas;    // RGBA8, glyph coverage in alpha
uniform ivec2 uViewport;     // drawing buffer size
uniform ivec2 uOrigin;       // grid top-left in canvas pixels (top-left origin)
uniform ivec2 uCell;         // cell size in pixels
uniform ivec2 uGrid;         // cols, rows
uniform int uAtlasCols;
uniform int uGlyphCount;     // ramp length; indices are clamped to it

out vec4 outColor;

void main() {
  ivec2 p = ivec2(int(gl_FragCoord.x), uViewport.y - 1 - int(gl_FragCoord.y));
  ivec2 l = p - uOrigin;
  outColor = vec4(0.0, 0.0, 0.0, 1.0);
  if (l.x < 0 || l.y < 0) return;
  ivec2 c = l / uCell;
  if (c.x >= uGrid.x || c.y >= uGrid.y) return;
  int g = min(int(texelFetch(uGlyphs, c, 0).r), uGlyphCount - 1);
  if (g <= 0) return; // empty cell: pure black
  ivec2 inCell = l - c * uCell;
  ivec2 t = ivec2(g % uAtlasCols, g / uAtlasCols) * uCell + inCell;
  float coverage = texelFetch(uAtlas, t, 0).a;
  outColor = vec4(texelFetch(uColors, c, 0).rgb * coverage, 1.0);
}
`;

/** GLSL float literal helper for unsigned integer constants. */
const glslUint = (n: number): string => `${n}u`;

/**
 * Raster pass with effects: same pixel -> cell -> glyph path as FRAGMENT_SHADER, but a row can be
 * shifted by whole cells (tear), the red and green+blue channels are shaded at opposite pixel
 * offsets (split) and cell rows are brightened or dimmed by travelling bands (scan). Used only
 * while an effect level is above 0; the plain shader stays the zero-effect path. `pcg`,
 * `tearShift` and `scanGain` mirror effects.ts.
 */
export const FRAGMENT_SHADER_FX = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

uniform usampler2D uGlyphs;
uniform sampler2D uColors;
uniform sampler2D uAtlas;
uniform ivec2 uViewport;
uniform ivec2 uOrigin;
uniform ivec2 uCell;
uniform ivec2 uGrid;
uniform int uAtlasCols;
uniform int uGlyphCount;
uniform uint uStep;          // tear step (floor(time * steps per second))
uniform uint uSeed;
uniform uint uTearThreshold; // 0 disables tearing
uniform int uTearMaxShift;   // cells, >= 1
uniform int uSplitRed;       // pixels the red image moves right
uniform int uSplitBlue;      // pixels green+blue move left
uniform float uScan;         // scan level, 0 disables
uniform float uTime;

out vec4 outColor;

const uint PCG_MUL = ${glslUint(PCG_MUL)};
const uint PCG_ADD = ${glslUint(PCG_ADD)};
const uint PCG_WORD = ${glslUint(PCG_WORD)};
const int TEAR_BLOCK = ${TEAR_BLOCK_ROWS};
const int SCAN_BANDS = ${SCAN_BANDS};
const float SCAN_SPEED = ${glslFloat(SCAN_SPEED)};
const float SCAN_HALF = ${glslFloat(SCAN_HALF_HEIGHT)};
const float SCAN_AMP = ${glslFloat(SCAN_AMPLITUDE)};

uint pcg(uint v) {
  uint state = v * PCG_MUL + PCG_ADD;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * PCG_WORD;
  return (word >> 22u) ^ word;
}

uint hash3(uint a, uint b, uint c) {
  return pcg(a + pcg(b + pcg(c)));
}

// Sideways shift in cells of a row (positive = content moves right), 0 outside torn bands.
int tearShift(int row) {
  if (uTearThreshold == 0u) return 0;
  int block = row / TEAR_BLOCK;
  uint h = hash3(uint(block), uStep, uSeed);
  if ((h & 0xffffu) >= uTearThreshold) return 0;
  int height = 1 + int((h >> 25u) & 3u);
  int offset = int((h >> 27u) & 3u) % (TEAR_BLOCK + 1 - height);
  int inBlock = row - block * TEAR_BLOCK;
  if (inBlock < offset || inBlock >= offset + height) return 0;
  int magnitude = 1 + int((h >> 16u) & 0xffu) % uTearMaxShift;
  return ((h >> 24u) & 1u) == 1u ? -magnitude : magnitude;
}

float scanGain(int row) {
  if (uScan <= 0.0) return 1.0;
  float y = (float(row) + 0.5) / float(uGrid.y);
  float sum = 0.0;
  for (int i = 0; i < SCAN_BANDS; i++) {
    float phase = float(hash3(uint(i), 0u, uSeed) & 0xffffu) / 65536.0;
    float raw = uTime * SCAN_SPEED + (float(i) + phase) / float(SCAN_BANDS);
    float centre = raw - floor(raw);
    float d = abs(y - centre);
    d = min(d, 1.0 - d);
    float profile = max(0.0, 1.0 - d / SCAN_HALF);
    sum += (i & 1) == 0 ? profile : -profile;
  }
  return max(0.0, 1.0 + uScan * SCAN_AMP * sum);
}

// Colour of one device pixel with the tear and scan applied (black outside the grid).
vec3 shade(ivec2 p) {
  ivec2 l = p - uOrigin;
  if (l.x < 0 || l.y < 0) return vec3(0.0);
  ivec2 c = l / uCell;
  if (c.x >= uGrid.x || c.y >= uGrid.y) return vec3(0.0);
  ivec2 s = ivec2(c.x - tearShift(c.y), c.y);
  if (s.x < 0 || s.x >= uGrid.x) return vec3(0.0); // vacated by the shift: empty
  int g = min(int(texelFetch(uGlyphs, s, 0).r), uGlyphCount - 1);
  if (g <= 0) return vec3(0.0);
  ivec2 inCell = l - c * uCell;
  ivec2 t = ivec2(g % uAtlasCols, g / uAtlasCols) * uCell + inCell;
  float coverage = texelFetch(uAtlas, t, 0).a;
  return texelFetch(uColors, s, 0).rgb * coverage * scanGain(c.y);
}

void main() {
  ivec2 p = ivec2(int(gl_FragCoord.x), uViewport.y - 1 - int(gl_FragCoord.y));
  vec3 col;
  if (uSplitRed == 0 && uSplitBlue == 0) {
    col = shade(p);
  } else {
    float r = shade(p - ivec2(uSplitRed, 0)).r;
    vec2 gb = shade(p + ivec2(uSplitBlue, 0)).gb;
    col = vec3(r, gb);
  }
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

/**
 * Premultiply pass: straight-alpha source (SRGB8_ALPHA8, sampled as linear) -> linear
 * premultiplied colour, written to level 0 of the mipmapped source texture (also
 * SRGB8_ALPHA8, so the write re-encodes to sRGB and later samples decode back to linear).
 * Mips are then generated from premultiplied linear data, so a cell covering half-transparent
 * content gets mean(rgb * a), and colour hidden under alpha 0 contributes nothing.
 */
export const PREMULTIPLY_SHADER = `#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D uRaw; // SRGB8_ALPHA8, straight alpha, no mips
out vec4 outColor;

void main() {
  vec4 t = texelFetch(uRaw, ivec2(gl_FragCoord.xy), 0);
  outColor = vec4(t.rgb * t.a, t.a);
}
`;

/** Taps per axis inside a cell; the shader's TAPS constant is generated from it. */
export const CONVERT_TAPS = 4;

/**
 * Convert pass: renders a cols x rows target, one fragment per cell, into two attachments
 * (glyph index R16UI, colour RGBA8). The source is an sRGB8_ALPHA8 mipmapped texture, so
 * every tap returns linear light already filtered in linear space. The texture holds PREMULTIPLIED
 * data (see PREMULTIPLY_SHADER), i.e. the source composited over black. Each cell averages TAPS x TAPS trilinear taps spread
 * over its footprint at the mip level whose texel is 1/TAPS of the cell: an area average, no
 * aliasing on high-resolution input. The same taps give the brightest tap (thin-line
 * preservation); one more tap DETAIL_COARSE_LOD levels up gives the neighbourhood luma (local
 * contrast). `applyDetail` in style.ts is the TypeScript mirror of that block.
 */
export const CONVERT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

uniform sampler2D uSrc;      // SRGB8_ALPHA8 + mipmaps: sampled rgb is linear and premultiplied
uniform usampler2D uLut;     // R16UI 256x1: brightness -> glyph index
uniform ivec2 uGrid;
uniform vec2 uSrcOrigin;     // source UV at the grid's top-left
uniform vec2 uSrcSpan;       // source UV extent of the grid
uniform float uLod;
uniform float uGain;         // 2^exposure
uniform float uContrast;
uniform float uInvGamma;
uniform float uThreshold;
uniform float uDetail;
uniform float uShoulder;
uniform float uDither;
uniform float uRampStep;     // brightness width of one ramp step
uniform float uColorBy;      // palette coordinate: 0 luminance .. 1 luminance * (1 - saturation)
uniform int uInvert;
uniform int uColorMode;      // 0 palette, 1 source
uniform vec3 uPalColor[${MAX_PALETTE_STOPS}];
uniform float uPalAt[${MAX_PALETTE_STOPS}];
uniform int uPalCount;
uniform float uPalBlend;

layout(location = 0) out uvec4 outGlyph;
layout(location = 1) out vec4 outColor;

const int TAPS = ${CONVERT_TAPS};
const float DETAIL_THIN = ${glslFloat(DETAIL_THIN)};
const float DETAIL_LOCAL = ${glslFloat(DETAIL_LOCAL)};
const float COARSE_LOD = ${glslFloat(DETAIL_COARSE_LOD)};
const vec3 LUMA = vec3(${LUMA_WEIGHTS.map(glslFloat).join(', ')});
const float SRGB_SLOPE = ${glslFloat(SRGB.linearSlope)};
const float SRGB_SCALE = ${glslFloat(SRGB.scale)};
const float SRGB_OFFSET = ${glslFloat(SRGB.offset)};
const float SRGB_GAMMA = ${glslFloat(SRGB.gamma)};
const float SRGB_CUTOFF = ${glslFloat(SRGB.cutoff)};
const float SHOULDER_GAIN = ${glslFloat(SHOULDER_GAIN)};
const int SHOULDER_POWER = ${SHOULDER_POWER};
const float EPS_AT = ${glslFloat(PALETTE_EPS_AT)};
const float EPS_BLEND = ${glslFloat(PALETTE_EPS_BLEND)};
const float EPS_COLOR = ${glslFloat(COLOR_EPS)};
const float LUT_MAX = ${glslFloat(LUT_SIZE - 1)};
const int BAYER[16] = int[16](${BAYER_4X4.join(', ')});

vec3 encode(vec3 x) {
  x = clamp(x, 0.0, 1.0);
  return mix(
    SRGB_SLOPE * x,
    SRGB_SCALE * pow(x, vec3(1.0 / SRGB_GAMMA)) - SRGB_OFFSET,
    step(SRGB_CUTOFF, x));
}

// v - s * GAIN * v^POWER * (1 - v); mirrors applyShoulder() in style.ts.
float shoulder(float v, float s) {
  float p = v;
  for (int i = 1; i < SHOULDER_POWER; i++) p *= v;
  return v - s * SHOULDER_GAIN * p * (1.0 - v);
}

// Zero-mean static Bayer offset of a cell in ramp steps; mirrors bayerOffset().
float bayer(ivec2 cell) {
  return (float(BAYER[((cell.y & 3) << 2) | (cell.x & 3)]) + 0.5) / 16.0 - 0.5;
}

float encode1(float y) {
  return encode(vec3(y)).r;
}

vec3 palette(float t) {
  if (t <= uPalAt[0]) return uPalColor[0];
  for (int i = 1; i < ${MAX_PALETTE_STOPS}; i++) {
    if (i >= uPalCount) break;
    if (t <= uPalAt[i]) {
      float a = uPalAt[i - 1];
      float s = (t - a) / max(uPalAt[i] - a, EPS_AT);
      s = clamp((s - 0.5) / max(uPalBlend, EPS_BLEND) + 0.5, 0.0, 1.0);
      return mix(uPalColor[i - 1], uPalColor[i], s);
    }
  }
  return uPalColor[uPalCount - 1];
}

void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy); // row 0 is the top row of the cell textures
  outGlyph = uvec4(0u);
  outColor = vec4(0.0, 0.0, 0.0, 1.0);

  vec3 acc = vec3(0.0);
  float yMax = 0.0;
  float w = 0.0;
  for (int j = 0; j < TAPS; j++) {
    for (int i = 0; i < TAPS; i++) {
      vec2 g = (vec2(cell) + (vec2(float(i), float(j)) + 0.5) / float(TAPS)) / vec2(uGrid);
      vec2 uv = uSrcOrigin + g * uSrcSpan;
      if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
        vec4 t = textureLod(uSrc, uv, uLod);
        vec3 c = t.rgb; // already premultiplied
        acc += c;
        yMax = max(yMax, dot(c, LUMA));
        w += 1.0;
      }
    }
  }
  if (w < 0.5 * float(TAPS * TAPS)) return; // letterbox: empty cell

  vec3 lin = acc / w * uGain;
  float eMean = encode1(dot(lin, LUMA));
  float v = eMean;
  if (uDetail > 0.0) {
    vec2 centre = clamp(uSrcOrigin + ((vec2(cell) + 0.5) / vec2(uGrid)) * uSrcSpan, 0.0, 1.0);
    vec4 ct = textureLod(uSrc, centre, uLod + COARSE_LOD);
    float eMax = encode1(yMax * uGain);
    float eCoarse = encode1(dot(ct.rgb, LUMA) * uGain);
    v = clamp(
      eMean + DETAIL_THIN * uDetail * (eMax - eMean) + DETAIL_LOCAL * uDetail * (eMean - eCoarse),
      0.0, 1.0);
  }
  v = clamp((v - 0.5) * uContrast + 0.5, 0.0, 1.0);
  v = pow(v, uInvGamma);
  if (uInvert != 0) v = 1.0 - v;
  v = shoulder(v, uShoulder);
  if (v <= uThreshold) return; // black is empty; dither below never lifts a cell out of it

  float q = (v - uThreshold) / (1.0 - uThreshold);
  // Static ordered dither on the glyph lookup only; colour keeps the undithered q.
  float qd = clamp(q + uDither * bayer(cell) * uRampStep, 0.0, 1.0);
  int k = int(qd * LUT_MAX + 0.5);
  outGlyph = uvec4(texelFetch(uLut, ivec2(k, 0), 0).r, 0u, 0u, 0u);

  vec3 col;
  if (uColorMode == 0) {
    float sat = 0.0;
    if (uColorBy > 0.0) {
      vec3 e = encode(lin);
      sat = (max(e.r, max(e.g, e.b)) - min(e.r, min(e.g, e.b))) / max(max(e.r, max(e.g, e.b)), EPS_COLOR);
    }
    col = palette(q * (1.0 - uColorBy * sat));
  } else {
    // Hue only: the brightest channel is 1, glyph density carries the brightness.
    col = encode(lin);
    col /= max(max(col.r, max(col.g, col.b)), EPS_COLOR);
  }
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
