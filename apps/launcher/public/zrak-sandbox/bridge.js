/* global window, self, Worker, Blob, URL, EventTarget */
// The relay inside the sandboxed frame. It is the only script of the page; the theme's code runs in
// a worker it creates from a blob (the code is the worker's script, no eval). The frame is opaque
// (sandbox="allow-scripts"), its policy allows no network, and the worker cannot reach this window
// or the launcher. Everything the worker sends is checked again by the launcher.
//
// Host to frame:  { t: 'start', source, seed } | { t: 'surface', chars, coverage }
//                 | { t: 'step', seq, time, input } | { t: 'stop' }
// Frame to host:  { t: 'ready', meta } | { t: 'frame', seq, glyphs, colors, effects }
//                 | { t: 'error', message }
(function () {
  'use strict';

  // Second layer on or off. Only the browser check turns it off (it serves a copy of this file),
  // to show which of the two layers stops each attack.
  var HARDEN = true;

  var host = window.parent;
  var worker = null;
  var workerUrl = null;

  /**
   * Runs INSIDE the worker, before the theme's code (it is stringified and put in front of it).
   * Takes away what a scene has no use for, keeps the messaging for itself, then runs the
   * fixed-step loop the way the launcher's own theme runner does.
   */
  function prelude(getDef, harden, seed) {
    'use strict';
    var g = self;
    var post = g.postMessage.bind(g);
    var listen = g.addEventListener.bind(g);
    var define = Object.defineProperty;
    var protoOf = Object.getPrototypeOf;
    var floor = Math.floor;

    if (harden) {
      var gone = [
        // network and loading
        'fetch',
        'XMLHttpRequest',
        'WebSocket',
        'WebSocketStream',
        'EventSource',
        'WebTransport',
        'importScripts',
        'Request',
        'Response',
        'createImageBitmap',
        'Notification',
        // other contexts
        'Worker',
        'SharedWorker',
        'BroadcastChannel',
        'MessageChannel',
        'MessagePort',
        // storage and the browser's own state
        'indexedDB',
        'IDBFactory',
        'caches',
        'CacheStorage',
        'navigator',
        'localStorage',
        'sessionStorage',
        'cookieStore',
        // timers: the host drives every step, a scene has no use for waiting
        'setTimeout',
        'setInterval',
        'clearTimeout',
        'clearInterval',
        'requestAnimationFrame',
        // the channel to the frame is the prelude's alone
        'postMessage',
        'addEventListener',
        'removeEventListener',
        'dispatchEvent',
        'onmessage',
        'onmessageerror',
        'close',
      ];
      var o = g;
      var guard = 0;
      while (o && o !== EventTarget.prototype && o !== Object.prototype && guard++ < 8) {
        for (var i = 0; i < gone.length; i++) {
          try {
            define(o, gone[i], { value: undefined, writable: false, configurable: false });
          } catch {
            // already fixed by an earlier pass: nothing to do
          }
        }
        o = protoOf(o);
      }
      try {
        define(URL, 'createObjectURL', { value: undefined, writable: false, configurable: false });
      } catch {
        // the same
      }
    }

    function message(e) {
      var text = e && e.message ? String(e.message) : String(e);
      return text.slice(0, 300);
    }
    function fail(e) {
      try {
        post({ t: 'error', message: message(e) });
      } catch {
        // nothing more can be said
      }
    }

    var def;
    var state;
    var dead = false;
    try {
      def = getDef();
      if (typeof def !== 'object' || def === null)
        throw new Error('the code must evaluate to a theme object');
      if (
        typeof def.create !== 'function' ||
        typeof def.update !== 'function' ||
        typeof def.render !== 'function'
      ) {
        throw new Error('a theme needs create, update and render functions');
      }
      state = def.create(seed);
      var grid = def.grid || {};
      post({
        t: 'ready',
        meta: {
          name: def.name,
          cols: grid.cols,
          rows: grid.rows,
          charset: def.charset,
          fontWeight: def.fontWeight,
          cellAspect: def.cellAspect,
          background: def.background,
          step: def.step,
        },
      });
    } catch (e) {
      dead = true;
      fail(e);
    }

    var chars = null;
    var coverage = null;
    var steps = 0;
    var effects = { tear: 0, split: 0, scan: 0, seed: 0, splitCells: 0.75 };

    listen('message', function (ev) {
      if (dead) return;
      var m = ev.data;
      if (!m || typeof m !== 'object') return;
      if (m.t === 'surface') {
        chars = Object.freeze(Array.prototype.slice.call(m.chars));
        coverage = Object.freeze(Array.prototype.slice.call(m.coverage));
        return;
      }
      if (m.t !== 'step' || !chars) return;
      try {
        var cols = def.grid.cols;
        var rows = def.grid.rows;
        var step = def.step;
        var target = floor(m.time / step + 1e-6);
        var n = target - steps;
        if (n > 120) n = 120;
        for (var k = 0; k < n; k++) def.update(state, m.input, step);
        if (n > 0 || target > steps) steps = target;
        var glyphs = new Uint16Array(cols * rows);
        var colors = new Uint8Array(cols * rows * 3);
        var surface = Object.freeze({
          cols: cols,
          rows: rows,
          cellAspect: typeof def.cellAspect === 'number' ? def.cellAspect : 2 / 3,
          glyphs: glyphs,
          colors: colors,
          chars: chars,
          coverage: coverage,
        });
        def.render(state, surface, effects);
        post(
          {
            t: 'frame',
            seq: m.seq,
            glyphs: glyphs.buffer,
            colors: colors.buffer,
            effects: {
              tear: effects.tear,
              split: effects.split,
              scan: effects.scan,
              seed: effects.seed,
              splitCells: effects.splitCells,
            },
          },
          [glyphs.buffer, colors.buffer],
        );
      } catch (e) {
        dead = true;
        fail(e);
      }
    });
  }

  function toHost(message, transfer) {
    try {
      host.postMessage(message, '*', transfer || []);
    } catch {
      // a message that cannot be cloned is dropped; the host's deadline handles the silence
    }
  }

  function stop() {
    if (worker) worker.terminate();
    worker = null;
    if (workerUrl) URL.revokeObjectURL(workerUrl);
    workerUrl = null;
  }

  function start(m) {
    stop();
    if (typeof m.source !== 'string' || m.source.length > 600000) {
      toHost({ t: 'error', message: 'the code is not valid' });
      return;
    }
    var seed = Number.isFinite(m.seed) ? m.seed | 0 : 1;
    var text =
      '(' +
      prelude.toString() +
      ')(function () { "use strict"; return (\n' +
      m.source +
      '\n); }, ' +
      (HARDEN ? 'true' : 'false') +
      ', ' +
      seed +
      ');';
    workerUrl = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    var w;
    try {
      w = new Worker(workerUrl);
    } catch {
      toHost({ t: 'error', message: 'the sandbox could not start the code' });
      return;
    }
    worker = w;
    w.onmessage = function (ev) {
      var d = ev.data;
      if (!d || typeof d !== 'object') return;
      var transfer = [];
      if (d.t === 'frame') {
        if (d.glyphs instanceof ArrayBuffer) transfer.push(d.glyphs);
        if (d.colors instanceof ArrayBuffer && d.colors !== d.glyphs) transfer.push(d.colors);
      }
      toHost(d, transfer);
    };
    w.onerror = function (ev) {
      ev.preventDefault();
      toHost({
        t: 'error',
        message: ev.message ? String(ev.message).slice(0, 300) : 'the code failed',
      });
    };
  }

  window.addEventListener('message', function (e) {
    if (e.source !== host) return;
    var m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.t === 'start') start(m);
    else if (m.t === 'stop') stop();
    else if (worker && (m.t === 'surface' || m.t === 'step')) {
      try {
        worker.postMessage(m);
      } catch {
        // an input that cannot be cloned is dropped
      }
    }
  });
})();
