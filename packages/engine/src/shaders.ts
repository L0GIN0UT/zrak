import { DETAIL_COARSE_LOD, DETAIL_LOCAL, DETAIL_THIN, MAX_PALETTE_STOPS } from './style';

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

/** Taps per axis inside a cell; the shader's TAPS constant is generated from it. */
export const CONVERT_TAPS = 4;

/**
 * Convert pass: renders a cols x rows target, one fragment per cell, into two attachments
 * (glyph index R16UI, colour RGBA8). The source is an sRGB8_ALPHA8 mipmapped texture, so
 * every tap returns linear light already filtered in linear space; alpha is applied per tap in
 * linear light (composite over black). Each cell averages TAPS x TAPS trilinear taps spread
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

uniform sampler2D uSrc;      // SRGB8_ALPHA8 + mipmaps: sampled rgb is linear, straight alpha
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
uniform int uInvert;
uniform int uColorMode;      // 0 palette, 1 source
uniform vec3 uPalColor[${MAX_PALETTE_STOPS}];
uniform float uPalAt[${MAX_PALETTE_STOPS}];
uniform int uPalCount;
uniform float uPalBlend;

layout(location = 0) out uvec4 outGlyph;
layout(location = 1) out vec4 outColor;

const int TAPS = ${CONVERT_TAPS};
const float DETAIL_THIN = ${DETAIL_THIN.toFixed(4)};
const float DETAIL_LOCAL = ${DETAIL_LOCAL.toFixed(4)};
const float COARSE_LOD = ${DETAIL_COARSE_LOD.toFixed(1)};
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 encode(vec3 x) {
  x = clamp(x, 0.0, 1.0);
  return mix(12.92 * x, 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, x));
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
      float s = (t - a) / max(uPalAt[i] - a, 1e-5);
      s = clamp((s - 0.5) / max(uPalBlend, 1e-4) + 0.5, 0.0, 1.0);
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
        vec3 c = t.rgb * t.a;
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
    float eCoarse = encode1(dot(ct.rgb * ct.a, LUMA) * uGain);
    v = clamp(
      eMean + DETAIL_THIN * uDetail * (eMax - eMean) + DETAIL_LOCAL * uDetail * (eMean - eCoarse),
      0.0, 1.0);
  }
  v = clamp((v - 0.5) * uContrast + 0.5, 0.0, 1.0);
  v = pow(v, uInvGamma);
  if (uInvert != 0) v = 1.0 - v;
  if (v <= uThreshold) return; // black is empty

  float q = (v - uThreshold) / (1.0 - uThreshold);
  int k = int(q * 255.0 + 0.5);
  outGlyph = uvec4(texelFetch(uLut, ivec2(k, 0), 0).r, 0u, 0u, 0u);

  vec3 col;
  if (uColorMode == 0) {
    col = palette(q);
  } else {
    // Hue only: the brightest channel is 1, glyph density carries the brightness.
    col = encode(lin);
    col /= max(max(col.r, max(col.g, col.b)), 1e-4);
  }
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
