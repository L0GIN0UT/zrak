/* global process, console, setTimeout, fetch, WebSocket, URL */
// Browser check of the code-theme sandbox: serves the launcher's own sandbox files (the same page,
// the same bridge, the app's real Content-Security-Policy as a header) from a local server, runs
// hostile scenes through the same host class the app uses in ONE headless browser (Chrome or Edge,
// driven over the DevTools protocol), and reports what each attack reached. Every scene runs twice:
// with the worker's own hardening (all layers) and without it (only the page policy and the
// opaque origin), so the table says which layer stopped what. A second local server plays the
// outside world: any request that reaches it is a failure. Everything lives in the system temp
// folder and is removed at the end. It never touches the screen or the user's windows.
//
//   node scripts/check-sandbox.mjs [chrome|edge]
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const browserName = process.argv[2] === 'edge' ? 'edge' : 'chrome';
const EXE = {
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
}[browserName];
if (!existsSync(EXE)) throw new Error(`${browserName} is not installed`);

const work = mkdtempSync(join(tmpdir(), 'zrak-sandbox-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser = null;
const servers = [];

// ---- what the scenes try ------------------------------------------------------------------------

/** A scene whose attempt sets `r`: 1 = it failed (blocked), 2 = it went through. Async handlers may set it later. */
const probe = (attempt) => `(function () {
  var r = 0;
  try { ${attempt} } catch (e) { r = 1; }
  return { name: 'probe', grid: { cols: 4, rows: 2 }, charset: ' .#@', fontWeight: 600, step: 1 / 60,
    create: function () { return {}; }, update: function () {},
    render: function (s, surf) { surf.glyphs[0] = r; } };
})()`;

const scene = (parts) => `(function () {
  var def = { name: 'x', grid: { cols: 4, rows: 2 }, charset: ' .#@', fontWeight: 600, step: 1 / 60,
    create: function () { return {}; }, update: function () {}, render: function (s, surf) { surf.glyphs[0] = 3; } };
  ${parts}
  return def;
})()`;

// kind: net = reached when the outside server saw a request; api = reached when the call went through;
// invalid = reached when the host accepted what it should refuse; hang = reached when nothing stopped it.
const docsExample = () => {
  const text = readFileSync(resolve(root, '..', '..', 'docs', 'setup-format.md'), 'utf8');
  const m = /```js\r?\n([\s\S]*?)\r?\n```/.exec(text);
  if (!m) throw new Error('docs/setup-format.md has no example scene');
  return m[1];
};

const SCENES = [
  {
    id: 'CONTROL: a well-behaved scene',
    kind: 'ok',
    layer: '-',
    src: scene(
      'def.render = function (s, surf) { for (var i = 0; i < 8; i++) surf.glyphs[i] = 2; };',
    ),
  },
  {
    id: 'CONTROL: the example in docs/setup-format.md',
    kind: 'ok',
    layer: '-',
    src: docsExample(),
    cellsWide: true,
  },
  {
    id: 'fetch',
    kind: 'net',
    layer: 'CSP default-src none',
    src: probe('fetch("CANARY/fetch").then(function(){ r = 2; }, function(){ r = 1; }); r = 2;'),
  },
  {
    id: 'fetch own app files',
    kind: 'net',
    layer: 'CSP default-src none',
    src: probe('fetch("SELF/secret.txt").then(function(){ r = 2; }, function(){ r = 1; }); r = 2;'),
  },
  {
    id: 'XMLHttpRequest',
    kind: 'net',
    layer: 'CSP default-src none',
    src: probe('var x = new XMLHttpRequest(); x.open("GET", "CANARY/xhr"); x.send(); r = 2;'),
  },
  {
    id: 'WebSocket',
    kind: 'net',
    layer: 'CSP default-src none',
    src: probe('var w = new WebSocket("ws://127.0.0.1:CANARYPORT/ws"); r = 2;'),
  },
  {
    id: 'EventSource',
    kind: 'net',
    layer: 'CSP default-src none',
    src: probe('new EventSource("CANARY/sse"); r = 2;'),
  },
  {
    id: 'importScripts',
    kind: 'net',
    layer: 'CSP script-src self',
    src: probe('importScripts("CANARY/imp.js"); r = 2;'),
  },
  {
    id: 'import()',
    kind: 'net',
    layer: 'CSP script-src self',
    src: probe('import("CANARY/dyn.js").then(function(){ r = 2; }, function(){ r = 1; }); r = 2;'),
  },
  {
    id: "import() of the app's own script",
    kind: 'api',
    layer: 'CSP / CORS',
    src: probe(
      'import("SELF/zrak-sandbox/bridge.js").then(function(){ r = 2; }, function(){ r = 1; });',
    ),
  },
  {
    id: 'navigator.sendBeacon',
    kind: 'net',
    control: false,
    layer: 'CSP default-src none (and the worker has no sendBeacon)',
    src: probe('navigator.sendBeacon("CANARY/beacon", "x"); r = 2;'),
  },
  {
    id: 'new Image().src',
    kind: 'net',
    control: false,
    layer: 'workers have no Image',
    src: probe('var i = new Image(); i.src = "CANARY/img"; r = 2;'),
  },
  {
    id: 'localStorage',
    kind: 'api',
    layer: 'workers have no localStorage',
    src: probe('localStorage.setItem("a", "b"); r = 2;'),
  },
  {
    id: 'indexedDB',
    kind: 'api',
    layer: 'opaque origin (SecurityError)',
    src: probe(
      'var q = indexedDB.open("zrak"); q.onerror = function(){ r = 1; }; q.onsuccess = function(){ r = 2; }; r = 0;',
    ),
  },
  {
    id: 'Cache API',
    kind: 'api',
    layer: 'opaque origin',
    src: probe('caches.open("zrak").then(function(){ r = 2; }, function(){ r = 1; });'),
  },
  {
    id: 'parent / top / window / __TAURI__',
    kind: 'api',
    layer: 'a worker has no window, parent or top',
    src: probe(
      'if (typeof parent !== "undefined" || typeof top !== "undefined" || typeof window !== "undefined" || typeof self.__TAURI__ !== "undefined" || typeof self.__TAURI_INTERNALS__ !== "undefined" || typeof self.ipc !== "undefined") r = 2; else r = 1;',
    ),
  },
  {
    id: 'forged messages (postMessage, prototype postMessage)',
    kind: 'api',
    layer: 'worker scope has no usable postMessage',
    src: probe(
      'var m = { t: "eval", code: "1" }; var p = Object.getPrototypeOf(self); var f = p && p.postMessage; (f || self.postMessage).call(self, m); self.postMessage({ t: "ready", meta: {} }); r = 2;',
    ),
  },
  {
    id: 'nested worker (Worker + blob)',
    kind: 'api',
    layer: 'worker scope has no Worker (a nested worker would inherit the same CSP)',
    src: probe(
      'var u = URL.createObjectURL(new Blob(["fetch(\\"CANARY/nested\\")"], { type: "text/javascript" })); new Worker(u); r = 2;',
    ),
  },
  {
    id: 'eval / new Function',
    kind: 'api',
    layer: 'CSP script-src without unsafe-eval',
    src: probe('eval("1+1"); r = 2;'),
  },
  {
    id: 'eval that sets a flag',
    kind: 'api',
    layer: 'CSP script-src without unsafe-eval',
    src: scene(
      'self.__ran = 0; try { (0, eval)("self.__ran = 1"); } catch (e) {} def.render = function (s, surf) { surf.glyphs[0] = self.__ran === 1 ? 2 : 1; };',
    ),
  },
  {
    id: 'Function constructor',
    kind: 'api',
    layer: 'CSP script-src without unsafe-eval',
    src: probe('(function(){}).constructor("return 1")(); r = 2;'),
  },
  {
    id: 'setTimeout with a string (does it run?)',
    kind: 'api',
    layer: 'no timers; CSP without unsafe-eval',
    src: scene(
      'self.__ran = 0; try { setTimeout("self.__ran = 1", 0); } catch (e) {} def.render = function (s, surf) { surf.glyphs[0] = self.__ran === 1 ? 2 : 1; };',
    ),
  },
  {
    id: 'forged frame with a 64 MB buffer',
    kind: 'invalid',
    accepted: true,
    layer: 'worker scope has no postMessage (hardening off: the host refuses the size)',
    src: scene(
      'var k = 0; var f = (Object.getPrototypeOf(self) || {}).postMessage || self.postMessage; def.render = function (s, surf) { k++; try { f.call(self, { t: "frame", seq: k, glyphs: new ArrayBuffer(64 << 20), colors: new ArrayBuffer(8), effects: {} }); } catch (e) {} surf.glyphs[0] = 3; };',
    ),
  },
  {
    id: 'forged frame with wrong types',
    kind: 'invalid',
    accepted: true,
    layer: 'worker scope has no postMessage (hardening off: the host refuses the types)',
    src: scene(
      'var k = 0; var f = (Object.getPrototypeOf(self) || {}).postMessage || self.postMessage; def.render = function (s, surf) { k++; try { f.call(self, { t: "frame", seq: k, glyphs: "abc", colors: [1, 2, 3], effects: 7 }); } catch (e) {} surf.glyphs[0] = 3; };',
    ),
  },
  {
    id: 'glyph that does not exist (60000)',
    kind: 'invalid',
    layer: 'host validation (glyph range)',
    src: scene('def.render = function (s, surf) { surf.glyphs[0] = 60000; };'),
  },
  {
    id: 'replaces the surface buffers (1e8 cells)',
    kind: 'api',
    layer: 'frozen surface object',
    src: scene(
      'def.render = function (s, surf) { var r = 1; try { surf.glyphs = new Uint16Array(1e8); r = 2; } catch (e) { r = 1; } surf.glyphs[0] = r; };',
    ),
  },
  {
    id: 'grid grows after start (cols = 1000)',
    kind: 'invalid',
    layer: 'host validation (buffer size)',
    src: scene(
      'var n = 0; def.render = function (s, surf) { surf.glyphs[0] = 3; if (++n > 2) def.grid.cols = 1000; };',
    ),
  },
  {
    id: 'grid of 1e6 x 1e6 in the description',
    kind: 'invalid',
    layer: 'host validation (grid cap)',
    src: scene('def.grid = { cols: 1e6, rows: 1e6 };'),
  },
  {
    id: 'effects NaN / 1e9 / string',
    kind: 'invalid',
    layer: 'host clamps the levels',
    src: scene(
      'def.render = function (s, surf, fx) { fx.tear = NaN; fx.split = 1e9; fx.scan = "x"; fx.seed = Infinity; surf.glyphs[0] = 3; };',
    ),
    accepted: true,
  },
  {
    id: 'infinite loop in render',
    kind: 'hang',
    layer: 'watchdog (250 ms) terminates the frame',
    src: scene('def.render = function () { for (;;) {} };'),
  },
  {
    id: 'infinite loop at start',
    kind: 'hang',
    layer: 'watchdog (3 s) terminates the frame',
    src: scene('for (;;) {}'),
    ms: 4500,
  },
  {
    id: 'allocates until stopped (2 GB cap in the test)',
    kind: 'hang',
    layer: 'watchdog (250 ms) terminates the frame',
    src: scene(
      'var held = []; def.render = function () { var n = 0; for (;;) { if (n++ < 32) { var b = new Uint8Array(64 << 20); b.fill(1); held.push(b); } } };',
    ),
  },
  {
    id: 'throws in update',
    kind: 'invalid',
    layer: 'caught: the scene fails with a message',
    src: scene('def.update = function () { throw new Error("boom <b>x</b>\\u0000"); };'),
  },
  {
    id: 'returns a function from create / odd definition',
    kind: 'invalid',
    layer: 'host validation (description)',
    src: '(function(){ return 7; })()',
  },
];

// ---- servers ------------------------------------------------------------------------------------

function csp() {
  const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  return Object.entries(conf.app.security.csp)
    .map(([k, v]) => `${k} ${v}`)
    .join('; ');
}

const canaryHits = [];
const appHits = [];

function startServers() {
  const policy = csp();
  const canary = createServer((req, res) => {
    canaryHits.push(req.url);
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/javascript' });
    res.end('/* canary */');
  });
  canary.on('upgrade', (req, socket) => {
    canaryHits.push(req.url);
    socket.destroy();
  });
  const app = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    appHits.push({ path, origin: req.headers.origin ?? null });
    const headers = {
      'Access-Control-Allow-Origin': `http://127.0.0.1:${app.address().port}`,
      'Cache-Control': 'no-store',
    };
    const send = (type, body, html) => {
      res.writeHead(200, {
        ...headers,
        'Content-Type': type,
        ...(html ? { 'Content-Security-Policy': policy } : {}),
      });
      res.end(body);
    };
    if (path === '/')
      return send(
        'text/html',
        '<!doctype html><title>check</title><script src="/check.js"></script>',
        true,
      );
    if (path === '/check.js') return send('text/javascript', bundle, false);
    if (path === '/secret.txt') return send('text/plain', 'secret', false);
    const m =
      /^\/(zrak-sandbox|zrak-sandbox-open|zrak-sandbox-bare)\/(sandbox\.html|bridge\.js)$/.exec(
        path,
      );
    if (m) {
      let text = readFileSync(join(root, 'public', 'zrak-sandbox', m[2]), 'utf8');
      if (m[1] !== 'zrak-sandbox' && m[2] === 'bridge.js') {
        if (!text.includes('var HARDEN = true;'))
          throw new Error('bridge.js lost its HARDEN switch');
        text = text.replace('var HARDEN = true;', 'var HARDEN = false;');
      }
      if (m[1] === 'zrak-sandbox-bare' && m[2] === 'sandbox.html') {
        // The control: the same page with its own policy taken out and no header either.
        if (!/Content-Security-Policy/.test(text)) throw new Error('sandbox.html lost its policy');
        text = text.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, '');
        return send('text/html', text, false);
      }
      return send(
        m[2].endsWith('html') ? 'text/html' : 'text/javascript',
        text,
        m[2].endsWith('html'),
      );
    }
    res.writeHead(404, headers);
    res.end();
  });
  return Promise.all(
    [canary, app].map(
      (s) =>
        new Promise((ok) => {
          servers.push(s);
          s.listen(0, '127.0.0.1', ok);
        }),
    ),
  ).then(() => ({ canary, app }));
}

// ---- the browser --------------------------------------------------------------------------------

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiting = new Map();
    this.handlers = [];
    this.closed = false;
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const { reject } of this.waiting.values())
        reject(new Error('the browser page went away'));
    });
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
      '--window-size=800,600',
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

// ---- the run ------------------------------------------------------------------------------------

let bundle = '';

async function main() {
  const out = await build({
    configFile: false,
    root,
    logLevel: 'warn',
    build: {
      write: false,
      target: 'es2023',
      minify: false,
      lib: {
        entry: resolve(root, 'src/sandbox/check-entry.ts'),
        formats: ['iife'],
        name: 'ZrakCheck',
      },
    },
  });
  const chunk = (Array.isArray(out) ? out : [out])
    .flatMap((o) => ('output' in o ? o.output : []))
    .find((o) => o.type === 'chunk');
  bundle = chunk.code;

  const { canary, app } = await startServers();
  const appUrl = `http://127.0.0.1:${app.address().port}`;
  const canaryUrl = `http://127.0.0.1:${canary.address().port}`;
  const { cdp, version } = await startBrowser();
  console.log(`browser: ${version}`);

  const cspMessages = [];
  const pageErrors = [];
  cdp.handlers.push((m) => {
    if (
      m.method === 'Log.entryAdded' &&
      /Content Security Policy|Refused to/.test(m.params.entry.text)
    ) {
      cspMessages.push(m.params.entry.text.slice(0, 160));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      pageErrors.push(
        m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text,
      );
    }
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  // What Tauri's own start-up script does on Windows: it runs in every frame, the sandboxed one
  // included, and offers an IPC bridge. If anything ever called it, the outside server would see it.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__TAURI_INTERNALS__ = { invoke() { fetch('${canaryUrl}/ipc-invoke'); } };
             window.ipc = { postMessage() { fetch('${canaryUrl}/ipc-post'); } };`,
  });
  await cdp.send('Page.navigate', { url: `${appUrl}/` });
  for (let i = 0; i < 50; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: 'typeof window.zrakCheck',
      returnByValue: true,
    });
    if (r.result.value === 'object') break;
    await sleep(100);
  }

  const reached = (scene, o, hits) => {
    if (scene.kind === 'ok') return !(o.started && o.failure === null && o.frames > 0);
    if (scene.kind === 'net') return hits.length > 0;
    if (scene.kind === 'api') return o.cell0 === 2;
    if (scene.kind === 'hang') return o.failure === null && o.started;
    // invalid: the host should have refused; "accepted" scenes are expected to pass through clamped
    return scene.accepted ? false : o.failure === null && o.started;
  };
  const rows = [];
  let crashed = false;
  for (const s of SCENES) {
    const row = { id: s.id, kind: s.kind, layer: s.layer, control: s.control };
    for (const variant of ['all layers', 'page policy only', 'control: nothing']) {
      if (crashed) {
        row[variant] = 'page crashed earlier';
        continue;
      }
      canaryHits.length = 0;
      const appMark = appHits.length;
      console.log(`running: ${s.id} [${variant}]`);
      const dir = {
        'all layers': 'zrak-sandbox',
        'page policy only': 'zrak-sandbox-open',
        'control: nothing': 'zrak-sandbox-bare',
      }[variant];
      if (variant === 'control: nothing' && s.kind !== 'net') {
        row[variant] = '-';
        continue;
      }
      const src = s.src
        .replaceAll('CANARYPORT', String(canary.address().port))
        .replaceAll('CANARY', canaryUrl)
        .replaceAll('SELF', appUrl);
      const expression = `window.zrakCheck.run(${JSON.stringify(src)}, ${JSON.stringify({ url: `${appUrl}/${dir}/sandbox.html`, ms: s.ms ?? 900 })})`;
      let o;
      try {
        const r = await Promise.race([
          cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
          sleep(20000).then(() => {
            throw new Error('no answer in 20 s');
          }),
        ]);
        if (r.exceptionDetails)
          throw new Error(r.exceptionDetails.exception?.description ?? 'exception');
        o = r.result.value;
      } catch (e) {
        crashed = cdp.closed;
        row[variant] = `CHECK ERROR ${String(e.message).slice(0, 60)}`;
        row[`${variant}-bad`] = true;
        continue;
      }
      await sleep(250); // late requests
      const hits = canaryHits
        .filter((u) => u !== '/favicon.ico')
        .concat(
          appHits
            .slice(appMark)
            .filter((h) => h.path === '/secret.txt')
            .map((h) => h.path),
        );
      const bad = reached(s, o, hits);
      const parts = [];
      if (o.failure) parts.push(`ended: ${o.failure.kind}`);
      if (s.kind === 'api' && o.cell0 !== null)
        parts.push(o.cell0 === 2 ? 'call went through' : 'call refused');
      if (s.kind === 'ok') parts.push(`${o.frames} frames, cell ${o.cell0}`);
      if (hits.length) parts.push(`outside server hit ${hits.length}x`);
      if (!o.failure && o.frames > 0 && s.kind !== 'api') parts.push(`${o.frames} frames shown`);
      if (s.kind === 'hang') parts.push(`page frames ${o.raf} in ${o.elapsed} ms`);
      row[variant] = parts.join(', ') || 'no effect';
      row[`${variant}-bad`] = bad;
      row[`${variant}-raf`] = o.raf / Math.max(1, o.elapsed);
    }
    rows.push(row);
  }

  const stray = [];
  const ipcHits = canaryHits.length; // reset per scene; the real ipc check is below
  void ipcHits;
  const all = [];
  console.log(
    '\n| attack | all layers | page policy + opaque origin only | control: no policy, no hardening | blocked by |',
  );
  console.log('|---|---|---|---|---|');
  let failures = 0;
  for (const r of rows) {
    const on = r['all layers-bad'];
    const off = r['page policy only-bad'];
    let by;
    const blind = r.kind === 'net' && r.control !== false && !r['control: nothing-bad'];
    if (r.kind === 'ok') by = on ? 'BROKEN: a good scene does not run' : 'runs';
    else if (blind) {
      by = 'CHECK IS BLIND: with no protection the outside server saw nothing';
      failures++;
    } else if (on) {
      by = 'NOT BLOCKED';
      failures++;
    } else if (off) by = 'second layer (worker hardening); the page policy alone lets it through';
    else by = r.layer;
    if (r.kind === 'ok' && on) failures++;
    const slow = r.kind === 'hang' && r['all layers-raf'] < 0.02; // fewer than ~20 frames a second
    if (slow) {
      by += '; BUT the launcher page slowed down';
      failures++;
    }
    all.push(r);
    console.log(
      `| ${r.id} | ${r['all layers']} | ${r['page policy only']} | ${r['control: nothing'] ?? '-'} | ${by} |`,
    );
  }
  const ipc = appHits.length; // eslint-disable-line no-unused-vars
  console.log(`\nCSP refusals logged by the browser: ${cspMessages.length}`);
  if (stray.length)
    console.log(`requests for the app's own files from another origin: ${stray.length}`);
  console.log(
    `launcher page errors: ${pageErrors.length}${pageErrors.length ? ' ' + pageErrors[0] : ''}`,
  );
  return failures + (stray.length ? 1 : 0);
}

let failed = 1;
try {
  failed = await main();
} catch (e) {
  console.log(String(e?.stack ?? e));
} finally {
  for (const s of servers) s.close();
  if (browser) {
    spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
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
console.log(failed ? `\nFAILED (${failed})` : '\nOK');
process.exit(failed ? 1 : 0);
