export const VERTEX_SHADER = `#version 300 es
// Full-screen triangle generated from gl_VertexID: no vertex buffers.
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * One pass: pixel -> cell -> glyph tile texel -> tint. All lookups are integer
 * texelFetch calls, so there is no filtering and cells are pixel-exact.
 */
export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

uniform usampler2D uGlyphs;  // R16UI, one texel per cell: glyph index
uniform sampler2D uColors;   // RGB8, one texel per cell: tint
uniform sampler2D uAtlas;    // RGBA8, glyph coverage in alpha
uniform ivec2 uViewport;     // drawing buffer size
uniform ivec2 uOrigin;       // grid top-left in canvas pixels (top-left origin)
uniform ivec2 uCell;         // cell size in pixels
uniform ivec2 uGrid;         // cols, rows
uniform int uAtlasCols;

out vec4 outColor;

void main() {
  ivec2 p = ivec2(int(gl_FragCoord.x), uViewport.y - 1 - int(gl_FragCoord.y));
  ivec2 l = p - uOrigin;
  outColor = vec4(0.0, 0.0, 0.0, 1.0);
  if (l.x < 0 || l.y < 0) return;
  ivec2 c = l / uCell;
  if (c.x >= uGrid.x || c.y >= uGrid.y) return;
  int g = int(texelFetch(uGlyphs, c, 0).r);
  if (g == 0) return; // empty cell: pure black
  ivec2 inCell = l - c * uCell;
  ivec2 t = ivec2(g % uAtlasCols, g / uAtlasCols) * uCell + inCell;
  float coverage = texelFetch(uAtlas, t, 0).a;
  outColor = vec4(texelFetch(uColors, c, 0).rgb * coverage, 1.0);
}
`;
