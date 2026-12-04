// Generates the four synthetic test images used by the playground (no third-party
// material, no network): an eye, a gradient/detail scene, a bright object on black and a
// bright shape with a soft edge on a fully transparent (loud magenta) background.
// Run: pnpm --filter @asci/playground gen:images
// `--if-missing` skips generation when all the files already exist.
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const W = 1800;
const H = 1200;
const DESIGN_W = 1536; // scene coordinates are authored for 1536 x 1024
const K = W / DESIGN_W;

const clamp = (x, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const rgb = (r, g, b) => [r / 255, g / 255, b / 255];

function crc(buf) {
  return crc32(buf) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/** 8-bit PNG; `channels` is 3 (RGB) or 4 (RGBA, straight alpha). */
function encodePng(width, height, pixels, channels = 3) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 4 ? 6 : 2; // RGBA : RGB
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Renders `shade(x, y)` (design coordinates, sRGB 0..1) with 2x2 supersampling. */
function render(shade) {
  const out = Buffer.alloc(W * H * 3);
  const offs = [0.25, 0.75];
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (const oy of offs) {
        for (const ox of offs) {
          const c = shade((px + ox) / K, (py + oy) / K);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const o = (py * W + px) * 3;
      out[o] = Math.round(clamp(r / 4) * 255);
      out[o + 1] = Math.round(clamp(g / 4) * 255);
      out[o + 2] = Math.round(clamp(b / 4) * 255);
    }
  }
  return out;
}

/**
 * Like render(), for `shade(x, y) -> [r, g, b, a]` with straight alpha. Supersamples in
 * premultiplied form; where the covered alpha is 0 the colour of the first sample is kept, so
 * the hidden colour under a transparent pixel survives in the file.
 */
function renderRGBA(shade) {
  const out = Buffer.alloc(W * H * 4);
  const offs = [0.25, 0.75];
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let first = null;
      for (const oy of offs) {
        for (const ox of offs) {
          const c = shade((px + ox) / K, (py + oy) / K);
          first ??= c;
          r += c[0] * c[3];
          g += c[1] * c[3];
          b += c[2] * c[3];
          a += c[3];
        }
      }
      const o = (py * W + px) * 4;
      const col = a > 0 ? [r / a, g / a, b / a] : first;
      out[o] = Math.round(clamp(col[0]) * 255);
      out[o + 1] = Math.round(clamp(col[1]) * 255);
      out[o + 2] = Math.round(clamp(col[2]) * 255);
      out[o + 3] = Math.round(clamp(a / 4) * 255);
    }
  }
  return out;
}

// --- (a) eye -----------------------------------------------------------------
const EYE = { cx: 768, cy: 520, a: 600, up: 330, lo: 200 };
const IRIS = { x: EYE.cx + 40, y: EYE.cy - 20, r: 235, pupil: 92 };

function lidUpper(x) {
  const t = (x - EYE.cx) / EYE.a;
  return EYE.cy - EYE.up * Math.pow(Math.max(0, 1 - t * t), 0.9);
}
function lidLower(x) {
  const t = (x - EYE.cx) / EYE.a;
  return EYE.cy + EYE.lo * Math.pow(Math.max(0, 1 - t * t), 0.9);
}

function eye(x, y) {
  const t = (x - EYE.cx) / EYE.a;
  // signed distance (px, approximate) to the lid outline: > 0 inside the eye opening
  let s = Math.min(y - lidUpper(x), lidLower(x) - y);
  s = Math.min(s, (EYE.a - Math.abs(x - EYE.cx)) * 0.5);

  // dark surround with two faint crease lines
  let col = rgb(23, 10, 12);
  const crease = Math.abs(y - (lidUpper(x) - 105 * (1 - 0.4 * t * t))) - 5;
  col = mix3(
    col,
    rgb(124, 72, 66),
    (1 - smoothstep(0, 5, crease)) * (1 - smoothstep(0.55, 0.95, Math.abs(t))),
  );
  const lowerCrease = Math.abs(y - (lidLower(x) + 62)) - 3.5;
  col = mix3(
    col,
    rgb(88, 48, 44),
    (1 - smoothstep(0, 4, lowerCrease)) * (1 - smoothstep(0.4, 0.85, Math.abs(t))),
  );

  // lid rim: a bright continuous contour hugging the opening
  const rim = 1 - smoothstep(10, 17, Math.abs(s - -8));
  if (s < 2) col = mix3(col, rgb(168, 98, 88), rim * (1 - smoothstep(0.85, 1, Math.abs(t))));

  if (s > 0) {
    // sclera, shaded by the lids and towards the corners
    const shade = smoothstep(0, 110, s) * (1 - 0.4 * t * t);
    const sclera = mix3(rgb(120, 66, 64), rgb(238, 232, 228), shade);
    col = mix3(col, sclera, smoothstep(0, 3, s));

    const dx = x - IRIS.x;
    const dy = y - IRIS.y;
    const r = Math.hypot(dx, dy);
    if (r < IRIS.r + 2) {
      const rho = r / IRIS.r;
      const th = Math.atan2(dy, dx);
      const n = 0.6 * Math.sin(th * 53) + 0.4 * Math.sin(th * 131 + r * 0.05);
      const f = 0.5 + 0.5 * n;
      let iris = mix3(
        rgb(96, 20, 24),
        rgb(238, 156, 98),
        f * (0.35 + 0.65 * smoothstep(0.28, 0.75, rho)),
      );
      iris = mix3(iris, rgb(255, 214, 160), (1 - smoothstep(0, 0.05, Math.abs(rho - 0.52))) * 0.5);
      const limbal = smoothstep(0.8, 0.97, rho);
      iris = mix3(iris, rgb(14, 5, 6), limbal * 0.92);
      // the lids shade the iris too
      iris = mix3(rgb(8, 3, 4), iris, 0.35 + 0.65 * smoothstep(0, 70, s));
      iris = mix3(rgb(2, 1, 1), iris, smoothstep(IRIS.pupil - 1.5, IRIS.pupil + 1.5, r));
      col = mix3(col, iris, 1 - smoothstep(IRIS.r - 1.5, IRIS.r + 1.5, r));
    }
    // catch-light
    const hx = (x - (IRIS.x - 72)) / 30;
    const hy = (y - (IRIS.y - 68)) / 22;
    col = mix3(col, rgb(255, 255, 255), 1 - smoothstep(0.85, 1.1, Math.hypot(hx, hy)));
  }
  return col;
}

// --- (b) gradients and fine detail ----------------------------------------------
function gradient(x, y) {
  const g = x / DESIGN_W;
  if (y < 300) return [g, g, g]; // smooth full-range ramp
  if (y < 340) {
    const v = mix(0, 1, y < 320 ? g : 1 - g); // two opposing ramps: banding shows as steps
    return [v * 0.95, v * 0.8, v];
  }
  if (y < 640) {
    if (x < 768) {
      // zone plate: spatial frequency grows with radius (aliasing test)
      const r2 = (x - 384) ** 2 + (y - 490) ** 2;
      const v = 0.5 + 0.5 * Math.cos(r2 * 0.0042);
      return [v, v, v];
    }
    // diagonal fine grating with a soft envelope
    const v = 0.5 + 0.5 * Math.sin(((x + y) * Math.PI * 2) / 6);
    const env = 0.25 + 0.75 * smoothstep(768, 1536, x);
    const m = 0.5 + (v - 0.5) * env;
    return [m, m * 0.92, m * 0.85];
  }
  // bottom: radial disc, ring detail disc and a diagonal ramp carrying hairlines
  const d1 = Math.hypot(x - 280, y - 835);
  if (d1 < 200) {
    const v = Math.pow(Math.cos((d1 / 200) * Math.PI * 0.5), 1.4);
    return [v, v * 0.85, v * 0.7];
  }
  const d2 = Math.hypot(x - 768, y - 835);
  if (d2 < 190) {
    const v = 0.5 + 0.5 * Math.cos(d2 * 1.6);
    return [0.2 + 0.7 * v, 0.2 + 0.7 * v, 0.2 + 0.7 * v];
  }
  const ramp = clamp(((x - 1000) / 536) * 0.7 + ((y - 640) / 384) * 0.3);
  const line = Math.abs(((x * 0.6 - y * 0.8) % 19) - 9.5) < 0.75 ? 1 : 0;
  const v = mix(ramp, 1, line * 0.9);
  return [v * 0.7, v * 0.9, v];
}

// --- (c) bright object on pure black -----------------------------------------------
const LIGHT = (() => {
  const l = [-0.5, -0.6, 0.62];
  const n = Math.hypot(...l);
  return l.map((c) => c / n);
})();

function object(x, y) {
  const cx = 768;
  const cy = 520;
  const R = 270;
  const dx = x - cx;
  const dy = y - cy;
  const inSphere = dx * dx + dy * dy < R * R;
  let col = [0, 0, 0];

  // ring: tilted ellipse around the sphere; the back half hides behind the sphere
  const ang = -0.28;
  const xr = dx * Math.cos(ang) + dy * Math.sin(ang);
  const yr = -dx * Math.sin(ang) + dy * Math.cos(ang);
  const m = Math.hypot(xr / 460, yr / 118);
  const ringMask = 1 - smoothstep(0.022, 0.034, Math.abs(m - 1));
  const front = yr > 0;

  if (inSphere) {
    const nx = dx / R;
    const ny = dy / R;
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    const diff = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
    const hz = [LIGHT[0], LIGHT[1], LIGHT[2] + 1];
    const hl = Math.hypot(...hz);
    const spec = Math.pow(Math.max(0, (nx * hz[0] + ny * hz[1] + nz * hz[2]) / hl), 70);
    const k = 0.03 + 0.97 * diff;
    col = [
      Math.min(1, k * 1.0 + spec * 0.9),
      Math.min(1, k * 0.52 + spec * 0.9),
      Math.min(1, k * 0.14 + spec * 0.85),
    ];
    // soften the silhouette
    const edge = 1 - smoothstep(R - 1.5, R, Math.hypot(dx, dy));
    col = col.map((c) => c * edge);
  }
  if (ringMask > 0 && (front || !inSphere)) {
    col = mix3(col, [0.62, 0.92, 1.0], ringMask);
  }
  return col;
}

// --- (d) alpha: a bright shape on a fully transparent background -------------------------
// Outside the shape alpha is 0 but the hidden colour is loud magenta: anything that bleeds
// transparent-pixel colour into the image (straight-alpha mips, no premultiplication) shows up.
// The edge fades over ~70 px through partial alpha while the colour stays bright, so a correct
// pipeline shows sparser glyphs there, never a dark or magenta halo.
function alphaScene(x, y) {
  const dx = x - 768;
  const dy = y - 512;
  const d = Math.hypot(dx, dy);
  const wobble = 1 + 0.06 * Math.sin(Math.atan2(dy, dx) * 5);
  const R = 330 * wobble;
  const a = 1 - smoothstep(R - 70, R, d);
  const hidden = [1, 0, 1, 0];
  if (a <= 0) return hidden;
  // warm white core fading to orange, a darker ring and a hot highlight for structure
  const t = smoothstep(0, R, d);
  let col = mix3(rgb(255, 244, 222), rgb(255, 150, 64), t * 0.8);
  col = mix3(col, rgb(120, 54, 20), 0.55 * (1 - smoothstep(0, 9, Math.abs(d - R * 0.5))));
  const hx = (x - 668) / 70;
  const hy = (y - 410) / 50;
  col = mix3(col, [1, 1, 1], 1 - smoothstep(0.6, 1.1, Math.hypot(hx, hy)));
  return [col[0], col[1], col[2], a];
}

const outDir = fileURLToPath(new URL('../public/test-images/', import.meta.url));
const scenes = [
  ['eye', eye],
  ['gradient', gradient],
  ['object', object],
  ['alpha', alphaScene, true],
];
if (
  process.argv.includes('--if-missing') &&
  scenes.every(([name]) => existsSync(outDir + name + '.png'))
) {
  process.stdout.write('test images present, skipping generation\n');
} else {
  mkdirSync(outDir, { recursive: true });
  for (const [name, shade, hasAlpha] of scenes) {
    const png = hasAlpha ? encodePng(W, H, renderRGBA(shade), 4) : encodePng(W, H, render(shade));
    writeFileSync(outDir + name + '.png', png);
  }
}
