/**
 * A trivial WebGL2 `FrameRenderer` for the end-to-end check: draws the source frame scaled to the
 * output size, stamps the frame number as 16 blocks of 24 px (top-left, bit i = block i) so that the
 * verifier can prove every frame arrived once and in order, and for alpha formats writes a
 * horizontal alpha ramp. Adapted from the export spike's render proxy.
 */
import type { FrameRenderer } from '../backend';

const VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS_SCENE = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uOut;
uniform int uFrame;
uniform float uAlpha;
out vec4 o;
void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 uv = px / uOut;
  vec3 c = texture(uSrc, uv).rgb;
  float a = 1.0;
  if (uAlpha > 0.5) a = 0.25 + 0.75 * uv.x;
  if (px.y < 24.0 && px.x < 384.0) {
    int bit = int(px.x / 24.0);
    c = vec3(float((uFrame >> bit) & 1));
    a = 1.0;
  }
  o = vec4(c, a);
}`;

// RGBA scene -> NV12 packed four bytes per texel (BT.709 limited range).
const FS_NV12 = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform vec2 uOut;
out vec4 o;
const vec3 K = vec3(0.2126, 0.7152, 0.0722);
void main() {
  ivec2 t = ivec2(gl_FragCoord.xy);
  int H = int(uOut.y);
  vec4 r = vec4(0.0);
  if (t.y < H) {
    for (int i = 0; i < 4; i++) {
      vec3 c = texelFetch(uScene, ivec2(t.x * 4 + i, t.y), 0).rgb;
      r[i] = 16.0 / 255.0 + (219.0 / 255.0) * dot(c, K);
    }
  } else {
    int cy = t.y - H;
    for (int j = 0; j < 2; j++) {
      int cx = t.x * 2 + j;
      vec2 uv = vec2(float(cx * 2 + 1), float(cy * 2 + 1)) / uOut;
      vec3 c = texture(uScene, uv).rgb;
      float y = dot(c, K);
      r[2 * j] = 128.0 / 255.0 + (224.0 / 255.0) * (c.b - y) / 1.8556;
      r[2 * j + 1] = 128.0 / 255.0 + (224.0 / 255.0) * (c.r - y) / 1.5748;
    }
  }
  o = r;
}`;

function program(gl: WebGL2RenderingContext, fs: string): WebGLProgram {
  const make = (type: number, src: string): WebGLShader => {
    const s = gl.createShader(type);
    if (!s) throw new Error('createShader');
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, make(gl.VERTEX_SHADER, VS));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(p) ?? 'link');
  return p;
}

function target(gl: WebGL2RenderingContext, w: number, h: number, filter: number) {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('fbo');
  return { tex, fbo };
}

export interface ProxyOptions {
  width: number;
  height: number;
  fps: number;
  layout: 'rgba' | 'nv12';
  alpha: boolean;
}

export function createProxyRenderer(o: ProxyOptions): FrameRenderer & { dispose(): void } {
  const canvas = new OffscreenCanvas(16, 16);
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
  });
  if (!gl) throw new Error('no webgl2');
  const { width: W, height: H } = o;
  const nv12 = o.layout === 'nv12';
  const sceneProg = program(gl, FS_SCENE);
  const nvProg = program(gl, FS_NV12);
  gl.bindVertexArray(gl.createVertexArray());
  const srcTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, srcTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  let srcW = 0;
  let srcH = 0;
  const scene = target(gl, W, H, gl.LINEAR);
  const packed = nv12 ? target(gl, W / 4, (H * 3) / 2, gl.NEAREST) : null;
  const readW = nv12 ? W / 4 : W;
  const readH = nv12 ? (H * 3) / 2 : H;
  const u = {
    src: gl.getUniformLocation(sceneProg, 'uSrc'),
    out: gl.getUniformLocation(sceneProg, 'uOut'),
    frame: gl.getUniformLocation(sceneProg, 'uFrame'),
    alpha: gl.getUniformLocation(sceneProg, 'uAlpha'),
    scene: gl.getUniformLocation(nvProg, 'uScene'),
    nvOut: gl.getUniformLocation(nvProg, 'uOut'),
  };
  return {
    outputLayout: o.layout,
    render(rgba, w, h, t, out) {
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      if (w !== srcW || h !== srcH) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        srcW = w;
        srcH = h;
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
      gl.viewport(0, 0, W, H);
      gl.useProgram(sceneProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.uniform1i(u.src, 0);
      gl.uniform2f(u.out, W, H);
      gl.uniform1i(u.frame, Math.round(t * o.fps));
      gl.uniform1f(u.alpha, o.alpha ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (packed) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, packed.fbo);
        gl.viewport(0, 0, readW, readH);
        gl.useProgram(nvProg);
        gl.bindTexture(gl.TEXTURE_2D, scene.tex);
        gl.uniform1i(u.scene, 0);
        gl.uniform2f(u.nvOut, W, H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, packed ? packed.fbo : scene.fbo);
      gl.readPixels(0, 0, readW, readH, gl.RGBA, gl.UNSIGNED_BYTE, out, 0);
    },
    dispose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
