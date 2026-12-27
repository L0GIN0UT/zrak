import { LUT_SIZE } from './ramp';
import {
  BAYER_4X4,
  COLOR_EPS,
  DETAIL_COARSE_LOD,
  DETAIL_LOCAL,
  DETAIL_THIN,
  HUE_SECTOR_DEGREES,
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
uniform vec3 uBackground;    // colour of every pixel without glyph ink (0..1)

out vec4 outColor;

void main() {
  ivec2 p = ivec2(int(gl_FragCoord.x), uViewport.y - 1 - int(gl_FragCoord.y));
  ivec2 l = p - uOrigin;
  outColor = vec4(uBackground, 1.0);
  if (l.x < 0 || l.y < 0) return;
  ivec2 c = l / uCell;
  if (c.x >= uGrid.x || c.y >= uGrid.y) return;
  int g = min(int(texelFetch(uGlyphs, c, 0).r), uGlyphCount - 1);
  if (g <= 0) return; // empty cell: background
  ivec2 inCell = l - c * uCell;
  ivec2 t = ivec2(g % uAtlasCols, g / uAtlasCols) * uCell + inCell;
  float coverage = texelFetch(uAtlas, t, 0).a;
  outColor = vec4(texelFetch(uColors, c, 0).rgb * coverage + uBackground * (1.0 - coverage), 1.0);
}
`;

/**
 * Raster pass with effects: same pixel -> cell -> glyph path as FRAGMENT_SHADER, but a row can be
 * shifted by whole cells (tear), the red and green+blue channels are shaded at opposite pixel
 * offsets (split) and cell rows are brightened or dimmed (scan). The tear shift and scan gain of
 * every cell row come from a 1 x rows RG32F table filled on the CPU (`fillRowTable` in
 * effects.ts), so this shader contains no hash or band maths. Used only while an effect level is
 * above 0; the plain shader stays the zero-effect path.
 */
export const FRAGMENT_SHADER_FX = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

uniform usampler2D uGlyphs;
uniform sampler2D uColors;
uniform sampler2D uAtlas;
uniform sampler2D uRows;     // RG32F, 1 x rows: r = tear shift in cells (signed integer), g = scan gain
uniform ivec2 uViewport;
uniform ivec2 uOrigin;
uniform ivec2 uCell;
uniform ivec2 uGrid;
uniform int uAtlasCols;
uniform int uGlyphCount;
uniform int uSplitRed;       // pixels the red image moves right
uniform int uSplitBlue;      // pixels green+blue move left
uniform vec3 uBackground;    // colour of every pixel without glyph ink (0..1)

out vec4 outColor;

// Colour of one device pixel with the row's tear and scan applied: glyph ink blended over the
// background by coverage; the background alone outside the grid, in vacated and in empty cells.
// Any offset works: the cell, row shift and glyph are looked up under the shifted pixel.
vec3 shade(ivec2 p) {
  ivec2 l = p - uOrigin;
  if (l.x < 0 || l.y < 0) return uBackground;
  ivec2 c = l / uCell;
  if (c.x >= uGrid.x || c.y >= uGrid.y) return uBackground;
  vec2 row = texelFetch(uRows, ivec2(0, c.y), 0).rg;
  ivec2 s = ivec2(c.x - int(row.x), c.y);
  if (s.x < 0 || s.x >= uGrid.x) return uBackground; // vacated by the shift: empty
  int g = min(int(texelFetch(uGlyphs, s, 0).r), uGlyphCount - 1);
  if (g <= 0) return uBackground;
  ivec2 inCell = l - c * uCell;
  ivec2 t = ivec2(g % uAtlasCols, g / uAtlasCols) * uCell + inCell;
  float coverage = texelFetch(uAtlas, t, 0).a;
  return texelFetch(uColors, s, 0).rgb * row.y * coverage + uBackground * (1.0 - coverage);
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
 * Transparent raster pass (alpha output): the effects shader's pixel -> cell -> row shift -> glyph
 * path, but the result is STRAIGHT alpha: colour is the glyph tint (scan gain applied) and alpha is
 * the glyph coverage, so edge pixels keep the full tint with a partial alpha and there is no dark
 * halo. There is no background: a pixel without ink is (0, 0, 0, 0). With split, red and green+blue
 * come from the two shifted images; alpha is the larger of their coverages and the colour is
 * un-premultiplied from the per-channel ink, so compositing the result over black gives exactly the
 * opaque image over a black background. Always uses the row table (neutral when no effect is on).
 */
export const FRAGMENT_SHADER_ALPHA = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

uniform usampler2D uGlyphs;
uniform sampler2D uColors;
uniform sampler2D uAtlas;
uniform sampler2D uRows;     // RG32F, 1 x rows: r = tear shift in cells, g = scan gain
uniform ivec2 uViewport;
uniform ivec2 uOrigin;
uniform ivec2 uCell;
uniform ivec2 uGrid;
uniform int uAtlasCols;
uniform int uGlyphCount;
uniform int uSplitRed;
uniform int uSplitBlue;

out vec4 outColor;

// rgb = tint with the row's scan gain, a = glyph coverage; all zero where there is no ink.
vec4 ink(ivec2 p) {
  ivec2 l = p - uOrigin;
  if (l.x < 0 || l.y < 0) return vec4(0.0);
  ivec2 c = l / uCell;
  if (c.x >= uGrid.x || c.y >= uGrid.y) return vec4(0.0);
  vec2 row = texelFetch(uRows, ivec2(0, c.y), 0).rg;
  ivec2 s = ivec2(c.x - int(row.x), c.y);
  if (s.x < 0 || s.x >= uGrid.x) return vec4(0.0);
  int g = min(int(texelFetch(uGlyphs, s, 0).r), uGlyphCount - 1);
  if (g <= 0) return vec4(0.0);
  ivec2 inCell = l - c * uCell;
  ivec2 t = ivec2(g % uAtlasCols, g / uAtlasCols) * uCell + inCell;
  float coverage = texelFetch(uAtlas, t, 0).a;
  return vec4(texelFetch(uColors, s, 0).rgb * row.y, coverage);
}

void main() {
  ivec2 p = ivec2(int(gl_FragCoord.x), uViewport.y - 1 - int(gl_FragCoord.y));
  vec3 pre;
  float alpha;
  if (uSplitRed == 0 && uSplitBlue == 0) {
    vec4 a = ink(p);
    pre = a.rgb * a.a;
    alpha = a.a;
  } else {
    vec4 ar = ink(p - ivec2(uSplitRed, 0));
    vec4 ab = ink(p + ivec2(uSplitBlue, 0));
    pre = vec3(ar.r * ar.a, ab.g * ab.a, ab.b * ab.a);
    alpha = max(ar.a, ab.a);
  }
  alpha = clamp(alpha, 0.0, 1.0);
  outColor = alpha > 0.0 ? vec4(clamp(pre / alpha, 0.0, 1.0), alpha) : vec4(0.0);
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
uniform float uHue;          // source mode: hue rotation in degrees
uniform float uSaturation;   // source mode: saturation multiplier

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
const float HUE_SECTOR_DEGREES = ${glslFloat(HUE_SECTOR_DEGREES)};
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

// Hue rotation and saturation scale with the brightest channel kept; mirrors shiftColor().
vec3 shiftColor(vec3 c, float hue, float saturation) {
  float mx = max(c.r, max(c.g, c.b));
  float chroma = mx - min(c.r, min(c.g, c.b));
  float sector = 0.0; // grey: no hue
  if (chroma > 0.0) {
    if (mx == c.r) sector = (c.g - c.b) / chroma;
    else if (mx == c.g) sector = (c.b - c.r) / chroma + 2.0;
    else sector = (c.r - c.g) / chroma + 4.0;
  }
  sector += hue / HUE_SECTOR_DEGREES;
  float amount = mx * min(chroma / max(mx, EPS_COLOR) * saturation, 1.0);
  vec3 k = mod(vec3(5.0, 3.0, 1.0) + sector, 6.0);
  return mx - amount * clamp(min(k, 4.0 - k), 0.0, 1.0);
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
    // Skipped when neutral, so the unshifted look is exact.
    if (uHue != 0.0 || uSaturation != 1.0) col = shiftColor(col, uHue, uSaturation);
  }
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
