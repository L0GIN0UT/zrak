/* global process, console, Buffer, setTimeout, fetch, WebSocket */
// Browser check of exported setup pages: builds the player, lets the Rust writer make one page for
// a built-in theme and one for a picture, opens both from file:// in ONE headless browser (Chrome
// or Edge, driven over the DevTools protocol) and checks: no console errors, no network requests,
// a picture that is not black, and a picture that changes when a pointer event arrives inside the
// page. Everything lives in the system temp folder and is removed at the end. It never touches the
// screen or the user's windows.
//
//   node scripts/check-html.mjs [chrome|edge] [--keep-shots <folder>]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { buildPlayer } from '../vite-player.ts';
import { fillTemplate } from '../src/model/setup-html.ts';

const here = dirname(fileURLToPath(import.meta.url));
const browserName = process.argv[2] === 'edge' ? 'edge' : 'chrome';
const keepAt = process.argv.includes('--keep-shots')
  ? process.argv[process.argv.indexOf('--keep-shots') + 1]
  : null;
const EXE = {
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
}[browserName];
if (!existsSync(EXE)) throw new Error(`${browserName} is not installed`);

const work = mkdtempSync(join(tmpdir(), 'zrak-check-'));
let browser = null;
const failures = [];
const fail = (m) => {
  failures.push(m);
  console.log(`  FAIL ${m}`);
};

function png(w, h) {
  // A busy picture: a gradient with a bright disc and a dark band, so the ASCII has something to show.
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - w * 0.6, y - h * 0.45) / (h * 0.3);
      const v = d < 1 ? 255 - d * 90 : 40 + (x / w) * 80;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = Math.min(255, v + 20);
      raw[o + 1] = v * 0.8;
      raw[o + 2] = v * 0.7;
    }
  }
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, 'latin1');
    data.copy(b, 8);
    b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** RGBA pixels of an 8-bit non-interlaced PNG (what the browser's screenshots are). */
function decodePng(buf) {
  let p = 8;
  let w = 0,
    h = 0,
    ct = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      ct = data[9];
    }
    if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const cur = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let v = cur;
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const pa = Math.abs(b - c),
          pb = Math.abs(a - c),
          pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 255;
    }
  }
  return { w, h, bpp, px: out };
}

const litPixels = (img) => {
  let n = 0;
  for (let i = 0; i < img.px.length; i += img.bpp) {
    if (Math.max(img.px[i], img.px[i + 1], img.px[i + 2]) > 40) n++;
  }
  return n;
};
const changedPixels = (a, b) => {
  let n = 0;
  for (let i = 0; i < a.px.length; i += a.bpp) {
    if (
      Math.abs(a.px[i] - b.px[i]) +
        Math.abs(a.px[i + 1] - b.px[i + 1]) +
        Math.abs(a.px[i + 2] - b.px[i + 2]) >
      60
    )
      n++;
  }
  return n;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiting = new Map();
    this.handlers = [];
    ws.addEventListener('message', (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.waiting.has(msg.id)) {
        const { resolve: ok, reject } = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else ok(msg.result);
      } else if (msg.method) for (const h of this.handlers) h(msg);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject }));
  }
  on(h) {
    this.handlers.push(h);
  }
}

async function startBrowser() {
  const profile = join(work, 'profile');
  browser = spawn(
    EXE,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--metrics-recording-only',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--window-size=1280,720',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  return { cdp: new Cdp(ws), version: version.Browser };
}

async function shot(cdp) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  return Buffer.from(data, 'base64');
}

async function checkPage(cdp, name, file, expectGaze) {
  console.log(`\n${name}  (${(readFileSync(file).length / 1048576).toFixed(2)} MB)`);
  const errors = [];
  const requests = [];
  cdp.handlers.length = 0;
  cdp.on((m) => {
    if (m.method === 'Runtime.exceptionThrown')
      errors.push(
        m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text,
      );
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type))
      errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error')
      errors.push(m.params.entry.text + ' ' + (m.params.entry.url ?? ''));
    if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    if (m.method === 'Network.loadingFailed') errors.push(`request failed ${m.params.errorText}`);
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  const url = pathToFileURL(file).href;
  await cdp.send('Page.navigate', { url });
  await sleep(4500);
  const evalIn = (expression) => cdp.send('Runtime.evaluate', { expression, returnByValue: true });
  const dispatch = (type, x, y) =>
    evalIn(
      `window.dispatchEvent(new PointerEvent('${type}', {clientX:${x}, clientY:${y}, button:0, bubbles:true}))`,
    );

  const a = decodePng(await shot(cdp));
  await dispatch('pointermove', 160, 120);
  await sleep(1200);
  const b = decodePng(await shot(cdp));
  await dispatch('pointermove', 1120, 600);
  await sleep(1500);
  const bytesC = await shot(cdp);
  const c = decodePng(bytesC);
  await dispatch('pointerdown', 1120, 600);
  await dispatch('pointerup', 1120, 600);
  await sleep(250);
  const d = decodePng(await shot(cdp));

  const state = (
    await evalIn(
      `JSON.stringify({canvas: document.querySelectorAll('canvas').length, title: document.title, text: document.body.innerText.slice(0,200)})`,
    )
  ).result.value;
  const lit = litPixels(c);
  const moved = changedPixels(a, c);
  const clicked = changedPixels(c, d);
  console.log(`  page state ${state}`);
  console.log(
    `  lit pixels ${lit} of ${c.w * c.h}; changed by moving the pointer ${moved}; by a click ${clicked}`,
  );
  const external = requests.filter(
    (u) => !u.startsWith('file:') && !u.startsWith('data:') && !u.startsWith('blob:'),
  );
  console.log(
    `  requests ${requests.length} (outside the page: ${external.length}); console errors ${errors.length}`,
  );
  if (!JSON.parse(state).canvas) fail(`${name}: no canvas`);
  if (lit < c.w * c.h * 0.003) fail(`${name}: the picture is black`);
  if (moved < 300) fail(`${name}: the pointer changed nothing (${moved} px)`);
  if (external.length) fail(`${name}: network requests ${external.slice(0, 3).join(', ')}`);
  if (errors.length) fail(`${name}: console errors ${errors.slice(0, 3).join(' | ')}`);
  void b;
  void expectGaze;
  if (keepAt) {
    mkdirSync(keepAt, { recursive: true });
    writeFileSync(join(keepAt, `setup-${name}.png`), bytesC);
  }
  // No external URLs in the file either, except inside the licence comment.
  const text = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const urls = text.match(/https?:\/\/[^\s"'<>)]+/g) ?? [];
  console.log(
    `  http(s) URLs outside the licence comment: ${urls.length}${urls.length ? ' ' + urls.slice(0, 3).join(' ') : ''}`,
  );
  if (urls.length) fail(`${name}: URLs in the page ${urls.slice(0, 3).join(' ')}`);
}

try {
  const parts = await buildPlayer();
  const sample = (weight, themeId) => {
    const t = fillTemplate(parts, { weight, themeId });
    return t;
  };
  writeFileSync(join(work, 'builtin-template.html'), sample(600, 'eye-photo'));
  writeFileSync(join(work, 'media-template.html'), sample(500));
  writeFileSync(join(work, 'photo.png'), png(640, 360));
  const out = join(work, 'out');
  mkdirSync(out);
  // One Rust run per template: the page is written by the same function the app uses.
  for (const [kind, template] of [
    ['builtin', 'builtin-template.html'],
    ['media', 'media-template.html'],
  ]) {
    const dir = join(work, `out-${kind}`);
    mkdirSync(dir);
    const r = spawnSync(
      'cargo',
      [
        'test',
        '--manifest-path',
        resolve(here, '../src-tauri/Cargo.toml'),
        '--lib',
        'write_html_samples',
        '--',
        '--ignored',
      ],
      {
        env: {
          ...process.env,
          ZRAK_TEMPLATE: join(work, template),
          ZRAK_MEDIA: join(work, 'photo.png'),
          ZRAK_OUT: dir,
        },
        encoding: 'utf8',
      },
    );
    if (r.status !== 0) throw new Error(`the Rust writer failed:\n${r.stdout}\n${r.stderr}`);
  }
  const { cdp, version } = await startBrowser();
  console.log(`browser: ${version}`);
  await checkPage(cdp, 'builtin-eye-photo', join(work, 'out-builtin', 'builtin.html'), true);
  await checkPage(cdp, 'media-picture', join(work, 'out-media', 'media.html'), false);
} catch (e) {
  fail(String(e?.stack ?? e));
} finally {
  if (browser) {
    spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
    // Helper processes the browser detached from its tree: only those started with our profile.
    spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${work}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: 'ignore' },
    );
  }
  await sleep(1500);
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (e) {
    console.log(`could not remove ${work}: ${e.code}`);
  }
}
console.log(failures.length ? `\nFAILED (${failures.length})` : '\nOK');
process.exit(failures.length ? 1 : 0);
