// Export transport spike page (spike builds only, see export-spike.html and vite.config.ts).
// Runs one scenario from the spec the Rust side read: transport micro-benchmarks, or the
// end-to-end loop decode -> WebGL render -> readPixels -> encode, and posts the result back.
import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';

type OutFmt = 'rgba' | 'nv12';
type SrcFmt = 'rgba' | 'rgb24';
type Bytes = Uint8Array<ArrayBuffer>;

interface ExportParams {
  outFmt: OutFmt;
  width: number;
  height: number;
  srcFmt: SrcFmt;
  srcWidth: number;
  srcHeight: number;
  fps: number;
  frames: number;
  preset: string;
  crf: number;
}

interface Spec {
  mode: 'transport' | 'export';
  export?: ExportParams;
  /** How frames travel: invoke bodies, loopback HTTP, or WebView2 shared-memory buffers. */
  transport?: 'ipc' | 'http' | 'shm';
  readback?: 'sync' | 'pbo';
  /** Call gl.finish() before the readback so GPU time and copy time are reported apart. */
  finishBeforeRead?: boolean;
  /** Cancel after this many frames have been pushed. */
  cancelAfterFrames?: number;
  /** Cancel after this many milliseconds of the loop. */
  cancelAfterMs?: number;
  /** Quit the app (no cancel) after this many frames, in the middle of the export. */
  exitAfterFrames?: number;
  transportFrames?: number;
  [key: string]: unknown;
}

const logEl = document.getElementById('log');
const log = (text: string): void => {
  if (logEl) logEl.textContent = text;
};
const now = (): number => performance.now();
/** Diagnostics through the custom protocol: works even when IPC is refused. */
const diag = (text: string): void => {
  void fetch(convertFileSrc('log', 'exportspike'), {
    method: 'POST',
    body: text,
    headers: { 'content-type': 'text/plain' },
  }).catch(() => {});
};
window.addEventListener('error', (e) => diag(`error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => diag(`rejection: ${String(e.reason)}`));
diag('page loaded');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function stats(values: number[]): { mean: number; p50: number; p95: number; max: number } {
  const s = [...values].sort((a, b) => a - b);
  const at = (q: number): number => s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0;
  const mean = s.length === 0 ? 0 : s.reduce((a, b) => a + b, 0) / s.length;
  return { mean, p50: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? 0 };
}

/** Page event-loop lag: how late a 4 ms timer fires. */
function startLagMonitor(): () => { n: number; meanMs: number; p99Ms: number; maxMs: number } {
  const gaps: number[] = [];
  let last = now();
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    const t = now();
    gaps.push(Math.max(0, t - last - 4));
    last = t;
    setTimeout(tick, 4);
  };
  setTimeout(tick, 4);
  return () => {
    stopped = true;
    const s = [...gaps].sort((a, b) => a - b);
    const p99 = s[Math.min(s.length - 1, Math.floor(s.length * 0.99))] ?? 0;
    const mean = s.length === 0 ? 0 : s.reduce((a, b) => a + b, 0) / s.length;
    return { n: s.length, meanMs: mean, p99Ms: p99, maxMs: s[s.length - 1] ?? 0 };
  };
}

interface SharedBufferEvent {
  additionalData: { kind: 'src' | 'sink'; slot: number };
  getBuffer(): ArrayBuffer;
}
interface ChromeWebview {
  addEventListener(type: 'sharedbufferreceived', cb: (e: SharedBufferEvent) => void): void;
}

/** Asks Rust for shared-memory slots and waits until the page has received all of them. */
async function initShm(
  srcSlots: number,
  srcBytes: number,
  sinkSlots: number,
  sinkBytes: number,
): Promise<{ src: Bytes[]; sink: Bytes[] }> {
  const wv = (window as unknown as { chrome?: { webview?: ChromeWebview } }).chrome?.webview;
  if (!wv) throw new Error('chrome.webview is not available');
  const src: Bytes[] = [];
  const sink: Bytes[] = [];
  const received = new Promise<void>((resolve) => {
    wv.addEventListener('sharedbufferreceived', (e) => {
      const view = new Uint8Array(e.getBuffer());
      (e.additionalData.kind === 'src' ? src : sink)[e.additionalData.slot] = view;
      if (src.filter(Boolean).length === srcSlots && sink.filter(Boolean).length === sinkSlots) {
        resolve();
      }
    });
  });
  await invoke('espike_shm_init', { srcSlots, srcBytes, sinkSlots, sinkBytes });
  await Promise.race([
    received,
    sleep(10000).then(() => {
      throw new Error('shared buffers were not received');
    }),
  ]);
  return { src, sink };
}

async function startHttp(): Promise<{ base: string; token: string }> {
  const h = await invoke<{ port: number; token: string }>('espike_http_start');
  return { base: `http://127.0.0.1:${h.port}`, token: h.token };
}

// ---------------------------------------------------------------------------------------------
// Transport micro-benchmarks
// ---------------------------------------------------------------------------------------------

interface Bench {
  name: string;
  bytes: number;
  frames: number;
  msPerFrame: number;
  p95Ms: number;
  mbPerS: number;
  pageLag: { meanMs: number; p99Ms: number; maxMs: number };
  hostLag: unknown;
}

async function bench(
  name: string,
  bytes: number,
  frames: number,
  one: (i: number) => Promise<void>,
  pipelined = false,
): Promise<Bench> {
  const warm = 3;
  for (let i = 0; i < warm; i++) await one(i);
  await invoke('espike_main_lag_start');
  const stopLag = startLagMonitor();
  const per: number[] = [];
  const t0 = now();
  if (pipelined) {
    // Two requests in flight at a time.
    let pending: Promise<void> | null = null;
    for (let i = 0; i < frames; i++) {
      const s = now();
      const p = one(i).then(() => {
        per.push(now() - s);
      });
      if (pending) await pending;
      pending = p;
    }
    if (pending) await pending;
  } else {
    for (let i = 0; i < frames; i++) {
      const s = now();
      await one(i);
      per.push(now() - s);
    }
  }
  const total = now() - t0;
  const pageLag = stopLag();
  const hostLag = await invoke('espike_main_lag_stop');
  const st = stats(per);
  return {
    name,
    bytes,
    frames,
    msPerFrame: total / frames,
    p95Ms: st.p95,
    mbPerS: (bytes * frames) / 1e6 / (total / 1000),
    pageLag,
    hostLag,
  };
}

async function runTransport(spec: Spec): Promise<unknown> {
  const n = spec.transportFrames ?? 40;
  const results: Bench[] = [];
  // Baseline lag with nothing running.
  await invoke('espike_main_lag_start');
  const stopLag = startLagMonitor();
  await sleep(1500);
  const baseline = { page: stopLag(), host: await invoke('espike_main_lag_stop') };

  const sizes: Array<[string, number]> = [
    ['1080p NV12 3.1MB', 1920 * 1080 * 1.5],
    ['1080p RGBA 8.3MB', 1920 * 1080 * 4],
    ['4K NV12 12.4MB', 3840 * 2160 * 1.5],
    ['4K RGBA 33.2MB', 3840 * 2160 * 4],
  ];
  const postUrl = convertFileSrc('sink', 'exportspike');
  const http = await startHttp();
  const shm = await initShm(1, 33_177_600, 1, 33_177_600);
  const shmSink = shm.sink[0];
  const shmSrc = shm.src[0];
  if (!shmSink || !shmSrc) throw new Error('shm slots');
  for (const [label, bytes] of sizes) {
    const buf = new Uint8Array(bytes);
    for (let i = 0; i < buf.length; i += 4096) buf[i] = i & 255;
    const frames = bytes > 20e6 ? Math.ceil(n / 2) : n;
    log(`up ${label}`);
    results.push(
      await bench(`up invoke raw (${label})`, bytes, frames, async () => {
        await invoke('espike_sink_raw', buf);
      }),
    );
    results.push(
      await bench(
        `up invoke raw x2 in flight (${label})`,
        bytes,
        frames,
        async () => {
          await invoke('espike_sink_raw', buf);
        },
        true,
      ),
    );
    results.push(
      await bench(`up protocol POST (${label})`, bytes, frames, async () => {
        const r = await fetch(postUrl, {
          method: 'POST',
          body: buf,
          headers: { 'content-type': 'text/plain' },
        });
        await r.text();
      }),
    );
    results.push(
      await bench(`up loopback HTTP POST (${label})`, bytes, frames, async () => {
        const r = await fetch(`${http.base}/sink?t=${http.token}`, {
          method: 'POST',
          body: buf,
          headers: { 'content-type': 'text/plain' },
        });
        await r.text();
      }),
    );
    results.push(
      await bench(`up shared memory: page memcpy + signal (${label})`, bytes, frames, async () => {
        shmSink.set(buf);
        await invoke('espike_shm_sink', { slot: 0, bytes });
      }),
    );
  }
  const down: Array<[string, number]> = [
    ['720p RGB24 2.8MB', 1280 * 720 * 3],
    ['720p RGBA 3.7MB', 1280 * 720 * 4],
    ['1080p RGBA 8.3MB', 1920 * 1080 * 4],
  ];
  for (const [label, bytes] of down) {
    log(`down ${label}`);
    results.push(
      await bench(`down invoke Response (${label})`, bytes, n, async () => {
        const ab = await invoke<ArrayBuffer>('espike_source', { bytes });
        if (ab.byteLength !== bytes) throw new Error(`short response ${ab.byteLength}`);
      }),
    );
    results.push(
      await bench(
        `down invoke Response x2 in flight (${label})`,
        bytes,
        n,
        async () => {
          const ab = await invoke<ArrayBuffer>('espike_source', { bytes });
          if (ab.byteLength !== bytes) throw new Error(`short response ${ab.byteLength}`);
        },
        true,
      ),
    );
    const srcUrl = `${convertFileSrc('src', 'exportspike')}/${bytes}`;
    results.push(
      await bench(`down protocol GET (${label})`, bytes, n, async () => {
        const r = await fetch(srcUrl);
        const ab = await r.arrayBuffer();
        if (ab.byteLength !== bytes) throw new Error(`short GET ${ab.byteLength}`);
      }),
    );
    results.push(
      await bench(`down loopback HTTP GET (${label})`, bytes, n, async () => {
        const r = await fetch(`${http.base}/src/${bytes}?t=${http.token}`);
        const ab = await r.arrayBuffer();
        if (ab.byteLength !== bytes) throw new Error(`short HTTP GET ${ab.byteLength}`);
      }),
    );
    results.push(
      await bench(`down shared memory: Rust memcpy + signal (${label})`, bytes, n, async () => {
        await invoke('espike_shm_fill', { slot: 0, bytes });
        if (shmSrc[bytes - 1] === undefined) throw new Error('shm read');
      }),
    );
    // Channel: one command call streams `count` frames; time per frame over the whole stream.
    {
      const count = n;
      await invoke('espike_main_lag_start');
      const stopChLag = startLagMonitor();
      let got = 0;
      let gotBytes = 0;
      let resolve: () => void = () => {};
      const done = new Promise<void>((r) => {
        resolve = r;
      });
      const ch = new Channel<ArrayBuffer>();
      ch.onmessage = (data) => {
        got++;
        gotBytes += data.byteLength;
        if (got === count) resolve();
      };
      const t0 = now();
      await invoke('espike_source_channel', { bytes, count, onFrame: ch });
      await Promise.race([done, sleep(20000)]);
      const total = now() - t0;
      const pageLag = stopChLag();
      const hostLag = await invoke('espike_main_lag_stop');
      results.push({
        name: `down Channel raw (${label})${got === count ? '' : ` INCOMPLETE ${got}/${count}`}`,
        bytes,
        frames: got,
        msPerFrame: got > 0 ? total / got : 0,
        p95Ms: 0,
        mbPerS: gotBytes / 1e6 / (total / 1000),
        pageLag,
        hostLag,
      });
    }
  }
  return { baseline, results };
}

// ---------------------------------------------------------------------------------------------
// WebGL render proxy
// ---------------------------------------------------------------------------------------------

const VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// Draws the decoded frame scaled to the output size, a moving tint and a 16-bit frame counter
// (24 px blocks, top-left) that the verifier reads back from the encoded file. Framebuffer row 0
// is the TOP of the image, so readPixels returns rows top-down.
const FS_SCENE = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uOut;
uniform int uFrame;
uniform float uT;
out vec4 o;
void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 uv = px / uOut;
  vec3 c = texture(uSrc, uv).rgb;
  c = mix(c, vec3(uv.x, uv.y, 0.5 + 0.5 * sin(uT)), 0.18);
  if (px.y < 24.0 && px.x < 384.0) {
    int bit = int(px.x / 24.0);
    c = vec3(float((uFrame >> bit) & 1));
  }
  o = vec4(c, 1.0);
}`;

// RGBA scene -> NV12 packed four bytes per texel (BT.709 limited range): rows 0..H-1 are luma,
// rows H..1.5H-1 are interleaved U,V pairs of 2x2 blocks. Output texture is (W/4) x (1.5 H).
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

function target(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
  filter: number,
): { tex: WebGLTexture; fbo: WebGLFramebuffer } {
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
  if (!tex || !fbo) throw new Error('target');
  return { tex, fbo };
}

interface Renderer {
  /** Accumulated CPU time (ms): GL calls for upload+draw, gl.finish (GPU wait), readback. */
  timing: { draw: number; finish: number; read: number };
  /** Uploads the source frame, renders, and starts reading back. Resolves buffers in order. */
  render(src: Uint8Array, frame: number, out: Uint8Array): Promise<boolean>;
  /** Frames still in the readback ring (PBO mode). */
  flush(out: Uint8Array): Promise<boolean>;
  glInfo: string;
}

function createRenderer(
  p: ExportParams,
  mode: 'sync' | 'pbo',
  canvas: HTMLCanvasElement,
  finishBeforeRead: boolean,
): Renderer {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error('no webgl2');
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const glInfo = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  const { width: W, height: H } = p;
  const nv12 = p.outFmt === 'nv12';
  const sceneProg = program(gl, FS_SCENE);
  const nv12Prog = program(gl, FS_NV12);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const srcTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, srcTex);
  const rgb = p.srcFmt === 'rgb24';
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    rgb ? gl.RGB8 : gl.RGBA8,
    p.srcWidth,
    p.srcHeight,
    0,
    rgb ? gl.RGB : gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  const scene = target(gl, W, H, gl.LINEAR);
  const packed = nv12 ? target(gl, W / 4, (H * 3) / 2, gl.NEAREST) : null;
  const readW = nv12 ? W / 4 : W;
  const readH = nv12 ? (H * 3) / 2 : H;
  const readBytes = readW * readH * 4;

  const uScene = {
    src: gl.getUniformLocation(sceneProg, 'uSrc'),
    out: gl.getUniformLocation(sceneProg, 'uOut'),
    frame: gl.getUniformLocation(sceneProg, 'uFrame'),
    t: gl.getUniformLocation(sceneProg, 'uT'),
  };
  const uNv = {
    scene: gl.getUniformLocation(nv12Prog, 'uScene'),
    out: gl.getUniformLocation(nv12Prog, 'uOut'),
  };

  const ring: Array<{ pbo: WebGLBuffer; fence: WebGLSync | null }> = [];
  const pending: number[] = [];
  if (mode === 'pbo') {
    for (let i = 0; i < 3; i++) {
      const pbo = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, readBytes, gl.STREAM_READ);
      ring.push({ pbo, fence: null });
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }
  let issued = 0;
  const timing = { draw: 0, finish: 0, read: 0 };

  const drawAll = (src: Uint8Array, frame: number): void => {
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      p.srcWidth,
      p.srcHeight,
      rgb ? gl.RGB : gl.RGBA,
      gl.UNSIGNED_BYTE,
      src,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
    gl.viewport(0, 0, W, H);
    gl.useProgram(sceneProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(uScene.src, 0);
    gl.uniform2f(uScene.out, W, H);
    gl.uniform1i(uScene.frame, frame);
    gl.uniform1f(uScene.t, frame / 30);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (packed) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, packed.fbo);
      gl.viewport(0, 0, readW, readH);
      gl.useProgram(nv12Prog);
      gl.bindTexture(gl.TEXTURE_2D, scene.tex);
      gl.uniform1i(uNv.scene, 0);
      gl.uniform2f(uNv.out, W, H);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  };

  const takeOldest = async (out: Uint8Array): Promise<void> => {
    const idx = pending.shift();
    if (idx === undefined) return;
    const slot = ring[idx];
    if (!slot?.fence) return;
    for (;;) {
      const r = gl.clientWaitSync(slot.fence, 0, 0);
      if (r === gl.ALREADY_SIGNALED || r === gl.CONDITION_SATISFIED) break;
      if (r === gl.WAIT_FAILED) throw new Error('fence wait failed');
      await sleep(0);
    }
    gl.deleteSync(slot.fence);
    slot.fence = null;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out, 0, readBytes);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  };

  return {
    glInfo,
    timing,
    async render(src, frame, out) {
      let m = now();
      drawAll(src, frame);
      timing.draw += now() - m;
      if (finishBeforeRead) {
        m = now();
        gl.finish();
        timing.finish += now() - m;
      }
      m = now();
      const readFbo = packed ? packed.fbo : scene.fbo;
      gl.bindFramebuffer(gl.FRAMEBUFFER, readFbo);
      if (mode === 'sync') {
        gl.readPixels(0, 0, readW, readH, gl.RGBA, gl.UNSIGNED_BYTE, out, 0);
        timing.read += now() - m;
        return true;
      }
      const idx = issued % ring.length;
      issued++;
      const slot = ring[idx];
      if (!slot) throw new Error('ring');
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
      gl.readPixels(0, 0, readW, readH, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      slot.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      pending.push(idx);
      // One frame of latency: collect the older read, if there is one.
      if (pending.length >= 2) {
        await takeOldest(out);
        timing.read += now() - m;
        return true;
      }
      timing.read += now() - m;
      return false;
    },
    async flush(out) {
      if (pending.length === 0) return false;
      await takeOldest(out);
      return true;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The export loop
// ---------------------------------------------------------------------------------------------

async function runExport(spec: Spec): Promise<unknown> {
  const p = spec.export;
  if (!p) throw new Error('spec.export missing');
  const mode = spec.readback ?? 'sync';
  const canvas = document.getElementById('c');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const renderer = createRenderer(p, mode, canvas, spec.finishBeforeRead === true);
  const outBytes = p.outFmt === 'nv12' ? (p.width * p.height * 3) / 2 : p.width * p.height * 4;
  const srcBytes = p.srcWidth * p.srcHeight * (p.srcFmt === 'rgb24' ? 3 : 4);
  const transport = spec.transport ?? 'ipc';
  let srcViews: Bytes[] = [];
  let pool = [new Uint8Array(outBytes), new Uint8Array(outBytes)];
  let http = { base: '', token: '' };
  if (transport === 'shm') {
    const shm = await initShm(4, srcBytes, 2, outBytes);
    srcViews = shm.src;
    pool = shm.sink;
  } else if (transport === 'http') {
    http = await startHttp();
  }

  const started = await invoke<{ decoderPid: number; encoderPid: number }>('espike_start', {
    args: { ...p, shm: transport === 'shm' },
  });
  const stopPageLag = startLagMonitor();
  await invoke('espike_main_lag_start');

  const t = { pullWait: 0, render: 0, read: 0, pushWait: 0 };
  const jsHeap: Array<{ atS: number; mb: number }> = [];
  let exited = false;
  const t0 = now();
  let lastHeap = -1e9;

  let pullSeq = 0;
  const toRelease: number[] = [];
  type Pulled = { data: Bytes; slot: number } | null;
  const pull = async (): Promise<Pulled> => {
    const seq = pullSeq++;
    if (transport === 'shm') {
      const slot = await invoke<number>('espike_shm_pull', {
        seq,
        release: toRelease.shift() ?? null,
      });
      const data = slot >= 0 ? srcViews[slot] : undefined;
      return data ? { data, slot } : null;
    }
    const ab =
      transport === 'http'
        ? await (await fetch(`${http.base}/pull?t=${http.token}&seq=${seq}`)).arrayBuffer()
        : await invoke<ArrayBuffer>('espike_pull', { seq });
    return ab.byteLength === 0 ? null : { data: new Uint8Array(ab), slot: -1 };
  };
  let nextPull = pull();
  let pushSeq = 0;
  let pushP: Promise<unknown> = Promise.resolve();
  let slot = 0;
  let framesIn = 0;
  let pushedFrames = 0;

  const pushFrame = async (buf: Bytes): Promise<void> => {
    const w = now();
    await pushP; // at most one push in flight; also frees the buffer used two frames ago
    t.pushWait += now() - w;
    const seq = pushSeq++;
    if (transport === 'shm') {
      pushP = invoke('espike_shm_push', { seq, slot: pool.indexOf(buf) });
    } else if (transport === 'http') {
      pushP = fetch(`${http.base}/push?t=${http.token}&seq=${seq}`, {
        method: 'POST',
        body: buf,
        headers: { 'content-type': 'text/plain' },
      }).then((r) => {
        if (!r.ok) throw new Error(`push failed: ${r.status}`);
      });
    } else {
      pushP = invoke('espike_push', buf, { headers: { 'x-seq': String(seq) } });
    }
    pushedFrames++;
  };

  const heapSample = (): void => {
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    if (mem && now() - lastHeap > 5000) {
      lastHeap = now();
      jsHeap.push({ atS: (now() - t0) / 1000, mb: mem.usedJSHeapSize / 1e6 });
    }
  };

  for (;;) {
    let w = now();
    const pulled = await nextPull;
    t.pullWait += now() - w;
    if (!pulled) break;
    if (pulled.data.byteLength < srcBytes) {
      throw new Error(`source frame is ${pulled.data.byteLength}, want ${srcBytes}`);
    }
    nextPull = pull();
    const frameIndex = framesIn++;

    // pool[slot % 2] was last pushed two pushes ago and pushFrame awaits every push before the
    // next one, so it is free here while push i-1 may still be in flight.
    const buf = pool[slot % 2];
    if (!buf) throw new Error('pool');
    w = now();
    const src = pulled.data.subarray(0, srcBytes);
    const ready = await renderer.render(src, frameIndex, buf);
    const dt = now() - w;
    if (pulled.slot >= 0) toRelease.push(pulled.slot); // uploaded: the slot can be reused
    // Sync mode: time is dominated by readPixels (GPU wait); split is not observable per call,
    // so everything between upload and readback is reported as "render+read".
    t.read += dt;
    if (ready) {
      await pushFrame(buf);
      slot++;
    }
    heapSample();
    log(`frame ${frameIndex + 1}/${p.frames}  ${((now() - t0) / 1000).toFixed(1)} s`);
    if (spec.exitAfterFrames !== undefined && frameIndex + 1 >= spec.exitAfterFrames) {
      exited = true;
      break;
    }
    if (
      (spec.cancelAfterFrames !== undefined && frameIndex + 1 >= spec.cancelAfterFrames) ||
      (spec.cancelAfterMs !== undefined && now() - t0 >= spec.cancelAfterMs)
    ) {
      break;
    }
  }

  const wantsCancel = spec.cancelAfterFrames !== undefined || spec.cancelAfterMs !== undefined;
  if (exited) {
    const facts = await invoke('espike_session_facts');
    await invoke('espike_report', {
      result: { mode: 'exit-mid-export', started, facts, framesIn, pushedFrames },
      exit: false,
    });
    await invoke('espike_exit_now');
    await sleep(60000);
    return null;
  }
  if (wantsCancel) {
    const before = await invoke('espike_session_facts');
    const c0 = now();
    const cancelled = await invoke('espike_cancel');
    const cancelRoundTripMs = now() - c0;
    pushP.catch(() => {});
    const pageLag = stopPageLag();
    const hostLag = await invoke('espike_main_lag_stop');
    return {
      mode: 'cancel',
      started,
      framesIn,
      pushedFrames,
      before,
      cancelled,
      cancelRoundTripMs,
      elapsedMs: now() - t0,
      jsHeap,
      pageLag,
      hostLag,
      glInfo: renderer.glInfo,
    };
  }

  // Drain the PBO ring, then close the encoder.
  for (;;) {
    const b = pool[slot % 2];
    if (!b) break;
    if (pushedFrames > 0) {
      const w = now();
      await pushP;
      t.pushWait += now() - w;
    }
    const ready = await renderer.flush(b);
    if (!ready) break;
    await pushFrame(b);
    slot++;
  }
  await pushP;
  const elapsedMs = now() - t0;
  const finish = await invoke('espike_finish');
  const totalMs = now() - t0;
  const pageLag = stopPageLag();
  const hostLag = await invoke('espike_main_lag_stop');
  return {
    mode: 'export',
    started,
    params: p,
    transport,
    readback: mode,
    glInfo: renderer.glInfo,
    framesIn,
    pushedFrames,
    loopMs: elapsedMs,
    totalMsIncludingEncoderFlush: totalMs,
    fps: framesIn / (elapsedMs / 1000),
    fpsIncludingFlush: framesIn / (totalMs / 1000),
    pageStagesMs: {
      pullWait: t.pullWait,
      uploadRenderRead: t.read,
      renderer: renderer.timing,
      pushWait: t.pushWait,
    },
    finish,
    jsHeap,
    pageLag,
    hostLag,
  };
}

async function main(): Promise<void> {
  const spec = await invoke<Spec>('espike_spec');
  let result: unknown;
  try {
    result = spec.mode === 'transport' ? await runTransport(spec) : await runExport(spec);
  } catch (e) {
    result = { error: String(e instanceof Error ? e.stack : e) };
  }
  if (result === null) return;
  await invoke('espike_report', { result, exit: true });
}

void main();
