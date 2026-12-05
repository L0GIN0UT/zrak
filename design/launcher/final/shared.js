/* Prototype plumbing for the final launcher mockups: icon sprite, window chrome, glyph textures,
   run state per theme, list selection + filter, hover mini-preview, drawer / clean mode,
   converter fields. Not production code: app-dev re-implements this in the launcher (see SPEC.md).

   URL parameters (all optional):
     state    = idle | window | wallpaper | failed | attaching   run state at load (the theme named by `run`, default the first row)
     run      = <theme name>                                      which theme is running at load
     sel      = <row index>                                       selected row (default 0)
     lib      = default | many | empty                            library variants
     q        = <text>                                            prefilled search (use with lib=many)
     cv       = ready | empty | exporting | done | badfile | failed   converter state
     case     = worst | portrait | photo | noaudio                converter source
     collision= 1                                                 output name already exists
     export   = <percent>                                         an export is running (status-bar chip on any tab)
     monitors = 1 | 2                                             number of monitors
     drawer   = open | closed                                     right drawer of the library
     clean    = 1                                                 clean full-preview mode
     dialog   = close | close-export | cancel-export              dialogs
     tray     = 1                                                 tray menu
     peek     = <row index>                                       open the hover mini-preview on that row
     rm       = 1                                                 simulate prefers-reduced-motion for the mini-preview
     keys     = off                                               typing speed switched off in Settings        */
(function () {
  'use strict';
  var MEDIA = '../../../.playwright-mcp/';
  var SPRITE = {
    cursor: '<path d="M5 3l14 7-6 2-2 6z"/>',
    click: '<path d="M4 11a7 7 0 0 1 7-7M7 11a4 4 0 0 1 4-4"/><path d="M11 11l9 3-4 2-2 4z"/>',
    sound: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>',
    keys: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    time: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    load: '<rect x="6" y="6" width="12" height="12" rx="1"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    play: '<path d="M7 4v16l13-8z"/>',
    window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
    wallpaper: '<rect x="2" y="5" width="20" height="13" rx="2"/><path d="M2 15l5-4 4 3 4-4 7 5"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    convert:
      '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    library:
      '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    settings:
      '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    battery: '<rect x="2" y="8" width="17" height="9" rx="2"/><path d="M22 11v3M6 12.5h5"/>',
    min: '<path d="M5 12h14"/>',
    max: '<rect x="5.5" y="5.5" width="13" height="13" rx="1"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/>',
    chevron: '<path d="M9 5l7 7-7 7"/>',
    expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 4v7h-7"/>',
    folder: '<path d="M3 6h6l2 2h10v11H3z"/>',
    globe:
      '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
    power: '<path d="M12 3v9"/><path d="M6.5 6.5a8 8 0 1 0 11 0"/>',
    check: '<path d="M5 12l5 5 9-10"/>',
  };
  var RX = {
    cursor: 'Курсор',
    click: 'Клики',
    sound: 'Звук',
    keys: 'Набор',
    time: 'Время суток',
    load: 'Нагрузка ПК',
  };
  var P = new URLSearchParams(location.search);
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches || P.get('rm') === '1';
  var d; /* body.dataset */
  var sel = null; /* selected library row */
  var RUN = { wall: {}, win: {}, failed: '', attaching: '' }; /* wall: monitor -> theme name */
  var curMon = '1';
  var exp = 0; /* export percent, 0 = none */

  function plural(n, f) {
    var a = Math.abs(n) % 100,
      b = a % 10;
    if (a > 10 && a < 20) return f[2];
    if (b > 1 && b < 5) return f[1];
    if (b === 1) return f[0];
    return f[2];
  }
  function sprite() {
    var s =
      '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true"><defs>';
    for (var k in SPRITE)
      s +=
        '<symbol id="i-' +
        k +
        '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        SPRITE[k] +
        '</symbol>';
    return s + '</defs></svg>';
  }
  function icons(root) {
    (root || document).querySelectorAll('[data-i]').forEach(function (n) {
      n.outerHTML =
        '<svg class="ic" aria-hidden="true" focusable="false"><use href="#i-' +
        n.getAttribute('data-i') +
        '"/></svg>';
    });
  }
  function ic(name) {
    return '<i data-i="' + name + '"></i>';
  }
  function $(id) {
    return document.getElementById(id);
  }

  /* ---------- deterministic glyph frames (decorative) ---------- */
  function lcg(seed) {
    return function () {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }
  function glyphFrame(cols, rows, tick, kind, seed) {
    var ramp = kind === 'signal' ? ' .:-=+*#%@' : " .'`,:;|!1";
    var rnd = lcg(seed || 7),
      out = '';
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var v = 0;
        if (kind === 'signal') {
          var h = (Math.sin(x * 0.35 + tick * 0.6) + Math.sin(x * 0.13 - tick * 0.4) + 2.2) / 4.4;
          var top = rows * (1 - h);
          v = y >= top ? Math.min(1, (y - top) / (rows * 0.5) + 0.25) : 0;
        } else {
          var r = rnd();
          v = r > 0.8 ? r : 0;
        }
        out += ramp[Math.min(ramp.length - 1, Math.floor(v * ramp.length))];
      }
      out += '\n';
    }
    return out;
  }
  function glyphs(el) {
    var cols = +el.dataset.cols || 40,
      rows = +el.dataset.rows || 12;
    var ramp = (el.dataset.ramp || ' .:-=+*#%@').split('');
    var rnd = lcg(+el.dataset.seed || 7),
      out = '';
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var dd = Math.hypot((x - cols / 2) / (cols / 2), (y - rows / 2) / (rows / 2));
        var v = Math.max(0, 1 - dd) * (0.5 + rnd() * 0.7);
        if (el.dataset.mode === 'noise') v = rnd() > 0.82 ? rnd() : 0;
        out += ramp[Math.min(ramp.length - 1, Math.floor(v * ramp.length))];
      }
      out += '\n';
    }
    el.textContent = out;
    el.setAttribute('aria-hidden', 'true');
  }

  /* ---------- window chrome, status bar, dialogs ---------- */
  var TABS = [
    ['library', 'library.html', 'library', 'Библиотека'],
    ['converter', 'converter.html', 'convert', 'Конвертер'],
    ['settings', 'settings.html', 'settings', 'Настройки'],
  ];
  function chrome() {
    var bar = document.querySelector('.titlebar');
    if (bar) {
      var cur = bar.dataset.tab,
        qs = location.search;
      var tabs = TABS.map(function (t) {
        return (
          '<a class="tab" href="' +
          t[1] +
          qs +
          '"' +
          (t[0] === cur ? ' aria-current="page"' : '') +
          '>' +
          ic(t[2]) +
          t[3] +
          '</a>'
        );
      }).join('');
      bar.setAttribute('data-tauri-drag-region', '');
      bar.innerHTML =
        '<div class="brand" data-tauri-drag-region><i>▌</i>asci_render</div>' +
        '<nav class="tabs" aria-label="Разделы">' +
        tabs +
        '</nav><span class="sp" data-tauri-drag-region></span>' +
        '<div class="stopcell" id="stopcell" hidden><button class="btn stop" id="stopall">' +
        ic('stop') +
        'Остановить обои <kbd>Ctrl Shift W</kbd></button></div>' +
        '<div class="wincontrols"><button tabindex="-1" aria-label="Свернуть">' +
        ic('min') +
        '</button><button tabindex="-1" aria-label="Развернуть">' +
        ic('max') +
        '</button><button class="close" tabindex="-1" aria-label="Закрыть">' +
        ic('close') +
        '</button></div>';
    }
    var sb = document.querySelector('.statusbar');
    if (sb)
      sb.insertAdjacentHTML(
        'afterbegin',
        '<span class="live-wrap" id="live"></span><a class="chip" id="expchip" hidden></a><span class="shortcut" id="stopsc" hidden>Остановить обои <kbd>Ctrl Shift W</kbd></span>',
      );
  }
  function modals() {
    var h =
      '<div class="modal" id="close-hint" hidden><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="ch-t">' +
      '<h2 id="ch-t">Закрыть окно?</h2><p>Сейчас идут обои: <b id="ch-name"></b>.</p>' +
      '<div class="choices"><button class="btn primary wide" data-close-modal>Свернуть в трей (обои продолжат работать)</button>' +
      '<button class="btn stop wide" data-close-modal data-act="stopall">Остановить обои и выйти</button>' +
      '<button class="btn wide" data-close-modal>Отмена</button></div>' +
      '<label class="check"><button role="switch" aria-checked="false" aria-label="Больше не показывать"></button>Больше не показывать</label></div></div>' +
      '<div class="modal" id="close-export" hidden><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="ce-t">' +
      '<h2 id="ce-t">Идёт экспорт</h2><p>Экспорт дошёл до <span class="num">37 %</span>. Если выйти, файл не сохранится.</p>' +
      '<div class="choices"><button class="btn primary wide" data-close-modal>Продолжить экспорт</button>' +
      '<button class="btn stop wide" data-close-modal>Остановить экспорт и выйти</button></div></div></div>' +
      '<div class="modal" id="cancel-export" hidden><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="cx-t">' +
      '<h2 id="cx-t">Отменить экспорт?</h2><p>Экспорт дошёл до <span class="num">37 %</span>. Файл не сохранится.</p>' +
      '<div class="choices"><button class="btn primary wide" data-close-modal>Продолжить</button>' +
      '<button class="btn stop wide" data-close-modal data-act="cancelexport">Отменить экспорт</button></div></div></div>' +
      '<div class="tray" id="tray" hidden role="menu"><div class="cap" id="tray-cap"></div>' +
      '<button role="menuitem">Открыть asci_render</button><button role="menuitem" data-act="stopall">Остановить обои</button>' +
      '<hr><button role="menuitem">Выйти</button></div>';
    document.body.insertAdjacentHTML('beforeend', h);
  }

  /* ---------- view state ---------- */
  function applyWhen() {
    document.querySelectorAll('[data-show]').forEach(function (n) {
      n.hidden = n.dataset.show.split(' ').indexOf(d.state) < 0;
    });
    document.querySelectorAll('[data-when]').forEach(function (n) {
      var ok = n.dataset.when.split(' ').every(function (c) {
        var neg = c.indexOf('!=') > 0,
          kv = c.split(neg ? '!=' : '='),
          vals = kv[1].split('|');
        var hit = vals.indexOf(d[kv[0]] || '') >= 0;
        return neg ? !hit : hit;
      });
      n.hidden = !ok;
    });
  }
  function wallsOf(n) {
    return Object.keys(RUN.wall).filter(function (k) {
      return RUN.wall[k] === n;
    });
  }
  function stateOf(n) {
    if (RUN.failed === n) return 'failed';
    if (RUN.attaching === n) return 'attaching';
    if (wallsOf(n).length) return 'wallpaper';
    if (RUN.win[n]) return 'window';
    return 'idle';
  }
  function monText(list) {
    return +d.monitors > 1 ? ' · монитор ' + list.join(', ') : '';
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }
  function renderStatus() {
    var live = $('live');
    if (!live) return;
    var byTheme = {};
    Object.keys(RUN.wall).forEach(function (k) {
      (byTheme[RUN.wall[k]] = byTheme[RUN.wall[k]] || []).push(k);
    });
    var names = Object.keys(byTheme),
      wins = Object.keys(RUN.win);
    var h;
    if (RUN.attaching) h = '<span class="live"><span class="dot off"></span>Ставлю на обои…</span>';
    else if (names.length)
      h = names
        .map(function (n) {
          return (
            '<span class="live"><span class="dot"></span><span class="nm">Обои идут: ' +
            esc(n) +
            monText(byTheme[n]) +
            '</span></span>'
          );
        })
        .join('');
    else if (wins.length)
      h =
        '<span class="live"><span class="dot"></span><span class="nm">В окне: ' +
        esc(wins.join(', ')) +
        '</span></span>';
    else h = '<span class="live"><span class="dot off"></span>Ничего не запущено</span>';
    if (RUN.failed)
      h += '<span class="live"><span class="dot warn"></span>Обои не поставлены</span>';
    live.innerHTML = h;
    var any = names.length > 0;
    if ($('stopcell')) $('stopcell').hidden = !any;
    if ($('stopsc')) $('stopsc').hidden = !any;
    var ch = $('expchip');
    if (ch) {
      ch.hidden = !exp;
      ch.textContent = 'Экспорт ' + exp + ' % · Esc';
      ch.href = 'converter.html' + location.search;
    }
  }
  var HINT = {
    idle: 'Остановлено. «В окне» откроет тему в отдельном окне, его можно менять в размере. «На обоях» поставит её на рабочий стол.',
    window: 'Тема идёт в отдельном окне. Лаунчер можно свернуть или закрыть, окно темы останется.',
    wallpaper: function () {
      return (
        'Тема идёт на обоях' +
        (+d.monitors > 1 ? ' монитора ' + wallsOf(sel.dataset.name).join(', ') : '') +
        '. Остановить: Ctrl Shift W или значок в трее.'
      );
    },
    failed: 'Тема не запущена.',
    attaching: 'Ставлю на обои…',
  };
  function paint() {
    var n = sel ? sel.dataset.name : '';
    d.state = n ? stateOf(n) : 'idle';
    renderStatus();
    if (sel) {
      document.querySelectorAll('.list-scroll .tag[data-dyn]').forEach(function (t) {
        t.remove();
      });
      document.querySelectorAll('.list-scroll .item[data-name]').forEach(function (it) {
        var s = stateOf(it.dataset.name),
          sub = it.querySelector('.sub');
        if (!sub || (s !== 'wallpaper' && s !== 'window')) return;
        sub.insertAdjacentHTML(
          'beforeend',
          '<span class="tag run" data-dyn><span class="dot"></span><span class="tt">' +
            (s === 'window'
              ? 'в окне'
              : 'на обоях' + (+d.monitors > 1 ? ' · ' + wallsOf(it.dataset.name).join(',') : '')) +
            '</span></span>',
        );
      });
      var ws = wallsOf(n);
      if (ws.length && $('monsel')) {
        curMon = ws.length > 1 ? 'all' : ws[0];
        $('monsel').value = curMon;
      }
      var seg = document.querySelector('.runctl .seg');
      document.querySelectorAll('.runctl [role=radio]').forEach(function (b) {
        var on =
          b.dataset.go === d.state ||
          (d.state === 'failed' && b.dataset.go === 'idle') ||
          (d.state === 'attaching' && b.dataset.go === 'wallpaper');
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
        b.setAttribute('aria-disabled', d.state === 'attaching' ? 'true' : 'false');
      });
      if ($('wp-label'))
        $('wp-label').textContent = d.state === 'attaching' ? 'Ставлю на обои…' : 'На обоях';
      var hint = HINT[d.state];
      if ($('runhint')) $('runhint').textContent = typeof hint === 'function' ? hint() : hint;
      if ($('runstate-sr'))
        $('runstate-sr').textContent = {
          idle: 'Остановлено',
          window: 'В окне',
          wallpaper: 'На обоях',
          failed: 'Не удалось поставить на обои',
          attaching: 'Ставлю на обои',
        }[d.state];
      if (seg) seg.classList.toggle('busy', d.state === 'attaching');
    }
    applyWhen();
  }
  function setRun(s) {
    if (!sel || !sel.dataset.name || d.state === 'attaching') return;
    var n = sel.dataset.name;
    RUN.failed = '';
    RUN.attaching = '';
    if (s === 'idle') {
      wallsOf(n).forEach(function (k) {
        delete RUN.wall[k];
      });
      delete RUN.win[n];
    }
    if (s === 'window') {
      wallsOf(n).forEach(function (k) {
        delete RUN.wall[k];
      });
      RUN.win[n] = 1;
    }
    if (s === 'wallpaper') {
      delete RUN.win[n];
      wallsOf(n).forEach(function (k) {
        delete RUN.wall[k];
      });
      (curMon === 'all' ? ['1', '2'] : [curMon]).forEach(function (k) {
        RUN.wall[k] = n; /* replaces the theme that ran on this monitor */
      });
    }
    paint();
  }
  function stopAll() {
    RUN.wall = {};
    paint();
  }

  /* ---------- reaction strip / names / list from data-rx ---------- */
  function parseRx(s) {
    return (s || '')
      .split(/\s+/)
      .filter(Boolean)
      .map(function (t) {
        return { id: t.slice(0, -1), st: t.slice(-1) };
      });
  }
  function slotsOf(item) {
    var list = parseRx(item.dataset.rx);
    var live = ['cursor', 'click', 'sound', 'keys'];
    var slots = live.map(function (id) {
      return (
        list.filter(function (r) {
          return r.id === id;
        })[0] || { id: id, st: '-' }
      );
    });
    list.forEach(function (r) {
      if (live.indexOf(r.id) < 0) slots.push(r);
    });
    return slots;
  }
  function renderRx(item) {
    var list = parseRx(item.dataset.rx),
      slots = slotsOf(item);
    var strip = slots
      .map(function (r) {
        return (
          '<span class="rx ' +
          (r.st === '+' ? 'on' : r.st === '~' ? 'plan' : 'off') +
          '">' +
          ic(r.id) +
          '</span>'
        );
      })
      .join('');
    var names = list
      .filter(function (r) {
        return r.st === '+';
      })
      .map(function (r) {
        return RX[r.id].toLowerCase();
      })
      .join(', ');
    var host = item.querySelector('.rxhost');
    if (host) {
      host.innerHTML =
        '<span class="reacts" aria-hidden="true">' +
        strip +
        '</span><span class="sr">Реагирует на: ' +
        (names || 'ничего') +
        '</span><span class="rxnames" aria-hidden="true">' +
        (names ? 'слушает: ' + names : 'ничего не слушает') +
        '</span>';
      icons(host);
    }
  }
  function renderInfoRx(item) {
    var slots = slotsOf(item);
    var host = $('rxlist');
    if (host) {
      host.innerHTML = slots
        .map(function (r) {
          return (
            '<span class="it' +
            (r.st === '+' ? '' : ' off') +
            '">' +
            ic(r.id) +
            RX[r.id].toLowerCase() +
            (r.st === '+' ? '' : '<span class="sr">, выключено</span>') +
            '</span>'
          );
        })
        .join('');
      icons(host);
    }
    var has = !!item.dataset.rx;
    if ($('rx-sections')) $('rx-sections').hidden = !has;
    if ($('rx-none')) $('rx-none').hidden = has;
    document.querySelectorAll('[data-rxs]').forEach(function (sw) {
      var s = slots.filter(function (r) {
        return r.id === sw.dataset.rxs;
      })[0];
      sw.setAttribute('aria-checked', String(!!s && s.st === '+'));
    });
    var kr = $('keys-row');
    if (kr && P.get('keys') === 'off') {
      kr.classList.add('na');
      var sw2 = kr.querySelector('[role=switch]');
      sw2.setAttribute('aria-checked', 'false');
      sw2.setAttribute('aria-disabled', 'true');
      $('keys-hint').textContent = 'Выключено в Настройках';
    }
  }

  /* ---------- library list ---------- */
  var MANY = [
    ['Закат над портом', 'файл · фото', 'still:eyep-calm.png'],
    ['Кот на подоконнике', 'файл · видео', 'glyph:noise'],
    ['Метро, 2 ночи', 'файл · видео', 'glyph:noise'],
    ['Титры.mp4', 'файл · видео', 'glyph:noise'],
    ['Дым', 'файл · видео', 'glyph:noise'],
    ['Лампа', 'файл · фото', 'still:eye3-pose-calm-t15.png'],
    ['Снег', 'файл · видео', 'glyph:noise'],
    ['Мост', 'файл · фото', 'still:eyep-hover.png'],
    ['Рынок', 'файл · видео', 'glyph:noise'],
  ];
  function buildMany() {
    var host = $('more-items');
    if (!host || d.lib !== 'many') return;
    host.innerHTML = MANY.map(function (m, i) {
      return (
        '<button class="item static" role="option" aria-selected="false" tabindex="-1" data-kind="file" data-name="' +
        m[0] +
        '" data-desc="Файл из Конвертера. Показывается как обои без реакций." data-peek="' +
        m[2] +
        '" data-rx="">' +
        '<span class="th"><pre class="ph" data-glyphs data-cols="32" data-rows="12" data-mode="noise" data-seed="' +
        (20 + i) +
        '"></pre></span><span class="t"><strong>' +
        m[0] +
        '</strong><span class="sub"><span class="cut">' +
        m[1] +
        '</span></span></span></button>'
      );
    }).join('');
  }
  function listItems() {
    return Array.prototype.slice.call(document.querySelectorAll('.list-scroll .item:not(.soon)'));
  }
  function visible(it) {
    return !it.hidden && it.offsetParent !== null;
  }
  function select(it, focus) {
    sel = it;
    listItems().forEach(function (n) {
      var on = n === it;
      n.setAttribute('aria-selected', String(on));
      n.tabIndex = on ? 0 : -1;
    });
    if (focus) it.focus();
    var h = $('info-name');
    if (h) {
      h.textContent = it.dataset.name;
      h.title = it.dataset.name;
    }
    if ($('info-desc')) $('info-desc').textContent = it.dataset.desc || '';
    var pk = (it.dataset.peek || '').split(':');
    var src =
      pk[0] === 'frames' ? pk[1].split(',')[0] : pk[0] === 'still' ? pk[1].replace('.png', '') : '';
    if ($('big-shot') && $('big-ph')) {
      $('big-shot').hidden = !src;
      $('big-ph').hidden = !!src;
      if (src && $('big-img')) $('big-img').src = MEDIA + src + '.png';
    }
    if ($('info-kind')) $('info-kind').textContent = it.dataset.kind === 'file' ? 'файл' : 'тема';
    if ($('rxwrap')) $('rxwrap').hidden = !it.dataset.rx;
    renderInfoRx(it);
    paint();
  }
  function updateCounts() {
    var n = 0,
      c = { all: 0, theme: 0, file: 0 };
    document.querySelectorAll('.list-scroll .item:not(.soon)').forEach(function (it) {
      c.all++;
      c[it.dataset.kind]++;
      if (!it.hidden) n++;
    });
    if ($('count')) $('count').textContent = d.lib === 'empty' ? '0' : String(n);
    ['all', 'theme', 'file'].forEach(function (k) {
      if ($('kc-' + k)) $('kc-' + k).textContent = c[k];
    });
  }
  function filterList() {
    var inp = $('q');
    var q = inp ? inp.value.trim().toLowerCase() : '';
    var kind = d.kindfilter || 'all';
    var n = 0;
    document.querySelectorAll('.list-scroll .item').forEach(function (it) {
      var name = (it.dataset.name || '').toLowerCase();
      var ok = (!q || name.indexOf(q) >= 0) && (kind === 'all' || it.dataset.kind === kind);
      it.hidden = !ok;
      if (ok && !it.classList.contains('soon')) n++;
    });
    var nr = $('noresults');
    if (nr) {
      nr.hidden = n > 0 || !(q || kind !== 'all');
      if ($('nr-q')) $('nr-q').textContent = q;
    }
    if ($('soon') && q) {
      $('soon').hidden = false;
      $('soon-btn').setAttribute('aria-expanded', 'true');
    }
    updateCounts();
  }
  function openSearch() {
    var r = $('searchrow');
    if (!r) return false;
    r.hidden = false;
    $('q').focus();
    return true;
  }

  /* ---------- hover mini-preview: ONE fixed slot, ONE reused renderer ---------- */
  var peek,
    peekT,
    peekTick,
    peekTarget,
    savedTitles = [];
  function ensurePeek() {
    if (peek) return peek;
    var stage = document.querySelector('.stage');
    if (!stage) return null;
    peek = document.createElement('div');
    peek.className = 'peek';
    peek.setAttribute('aria-hidden', 'true');
    peek.innerHTML =
      '<div class="peek-view"><div class="fr"><img alt=""><img alt=""><img alt=""><img alt=""></div><pre></pre><img class="still" alt=""></div>' +
      '<div class="peek-cap"><b></b><span></span></div>';
    stage.appendChild(peek);
    return peek;
  }
  function peekOk(it) {
    return (
      it &&
      !it.classList.contains('soon') &&
      it.getAttribute('aria-selected') !== 'true' &&
      !d.clean
    );
  }
  function showPeek(it) {
    var p = ensurePeek();
    if (!p || !peekOk(it)) return;
    var wasOn = p.classList.contains('on');
    clearInterval(peekTick);
    var spec = (it.dataset.peek || 'none').split(':'),
      kind = spec[0];
    var fr = p.querySelector('.fr'),
      pre = p.querySelector('pre'),
      still = p.querySelector('.still');
    fr.hidden = kind !== 'frames';
    pre.hidden = !(kind === 'glyph' || kind === 'none');
    still.hidden = kind !== 'still';
    if (kind === 'frames')
      fr.querySelectorAll('img').forEach(function (im, i) {
        im.src = MEDIA + spec[1].split(',')[i] + '.png';
      });
    if (kind === 'still') still.src = MEDIA + spec[1];
    var cap =
      kind === 'still'
        ? 'картинка'
        : kind === 'none'
          ? 'нет превью'
          : reduce
            ? 'кадр · анимация выключена'
            : 'живое · 12 к/с';
    p.querySelector('.peek-cap b').textContent = it.dataset.name;
    p.querySelector('.peek-cap span').textContent = cap;
    if (!pre.hidden) {
      var gk = spec[1] || 'noise',
        t = 0;
      pre.textContent = glyphFrame(84, 37, t, gk, 3);
      if (!reduce && kind === 'glyph')
        peekTick = setInterval(function () {
          t++;
          pre.textContent = glyphFrame(84, 37, t, gk, 3);
        }, 83);
    }
    p.classList.toggle('instant', wasOn);
    if (!savedTitles.length)
      document.querySelectorAll('.list-scroll [title]').forEach(function (el) {
        savedTitles.push([el, el.getAttribute('title')]);
        el.removeAttribute('title');
      });
    peekTarget = it;
    requestAnimationFrame(function () {
      p.classList.add('on');
    });
  }
  function hidePeek() {
    clearTimeout(peekT);
    clearInterval(peekTick);
    peekTarget = null;
    if (peek) peek.classList.remove('on');
    savedTitles.forEach(function (s) {
      s[0].setAttribute('title', s[1]);
    });
    savedTitles = [];
  }
  function peekVisible() {
    return peek && peek.classList.contains('on');
  }
  function wirePeek() {
    var list = document.querySelector('.list-scroll');
    if (!list) return;
    list.addEventListener('pointerover', function (e) {
      if (e.pointerType === 'touch') return;
      var it = e.target.closest('.item');
      if (!it || it === peekTarget) return;
      clearTimeout(peekT);
      if (!peekOk(it)) {
        hidePeek();
        return;
      }
      peekT = setTimeout(
        function () {
          showPeek(it);
        },
        peekVisible() ? 60 : 200,
      );
    });
    list.addEventListener('pointerleave', hidePeek);
    list.addEventListener('scroll', hidePeek);
    list.addEventListener('click', hidePeek);
    window.addEventListener('blur', hidePeek);
    document.addEventListener('keydown', function () {
      if (peekVisible()) hidePeek();
    });
    var q = P.get('peek');
    if (q !== null) {
      var it = document.querySelectorAll('.list-scroll .item')[+q];
      if (it)
        setTimeout(function () {
          showPeek(it);
        }, 60);
    }
  }

  /* ---------- converter ---------- */
  var FILES = {
    '': {
      name: 'закат_порт',
      ext: '.mp4',
      src: '1920 × 1080',
      dur: '0:15',
      durS: 15,
      kind: 'video',
      audio: true,
      size: '16/9',
      ar: 16 / 9,
      k: 0.53,
    },
    worst: {
      name: 'IMG_20240718_184203_000_8K_final_FINAL_v12 (копия 3)',
      ext: '.mov',
      src: '7680 × 4320 (8K)',
      dur: '1:02:14',
      durS: 3734,
      kind: 'video',
      audio: true,
      size: '16/9',
      ar: 16 / 9,
      k: 1.15,
    },
    portrait: {
      name: 'IMG_4521',
      ext: '.mov',
      src: '2160 × 3840',
      dur: '0:08',
      durS: 8,
      kind: 'video',
      audio: true,
      size: '9/16',
      ar: 9 / 16,
      k: 0.53,
    },
    photo: {
      name: 'Закат_порт',
      ext: '.jpg',
      src: '4032 × 3024',
      dur: '',
      durS: 0,
      kind: 'photo',
      audio: false,
      size: '16/9',
      ar: 4 / 3,
      k: 0,
    },
    noaudio: {
      name: 'запись_экрана',
      ext: '.mp4',
      src: '1920 × 1080',
      dur: '0:42',
      durS: 42,
      kind: 'video',
      audio: false,
      size: '16/9',
      ar: 16 / 9,
      k: 0.53,
    },
  };
  var file,
    preset = 0;
  function fmtSize(mb) {
    return mb < 1000
      ? Math.max(1, Math.round(mb)) + ' МБ'
      : (mb / 1000).toFixed(1).replace('.', ',') + ' ГБ';
  }
  function fmtTime(s) {
    s = Math.max(1, Math.round(s));
    if (s < 60) return s + ' с';
    if (s < 3600) return Math.round(s / 60) + ' мин';
    return Math.floor(s / 3600) + ' ч ' + Math.round((s % 3600) / 60) + ' мин';
  }
  function updateExport() {
    var f = file,
      out = $('out');
    var sz = $('size'),
      v = sz.value;
    var ar = v === 'src' ? f.ar : v === '9/16' ? 9 / 16 : 16 / 9;
    if (out) out.style.setProperty('--ar', ar);
    var dims =
      v === 'src'
        ? f.src.replace(' (8K)', '').replace(/ × /, '×')
        : sz.options[sz.selectedIndex].text;
    var fmt = f.kind === 'photo' ? (preset ? 'PNG' : 'JPG') : preset ? 'MOV' : 'MP4';
    $('exp-t').textContent = 'Экспортировать ' + fmt;
    var est = f.durS * f.k;
    if (f.kind === 'video') {
      $('exp-s').textContent = dims + ' · 30 к/с · ' + f.dur + ' · ≈' + fmtSize(f.durS * 1.6);
      if (f.name.length > 30)
        $('sumline').innerHTML =
          '<span style="color:var(--warn)">▲</span> Весь файл ' +
          f.dur +
          ': ≈ ' +
          fmtTime(est) +
          ' на экспорт. <a href="#" onclick="return false">Выбрать отрезок</a>';
      else
        $('sumline').textContent =
          'Отрезок 0:00 – ' + f.dur + ' · ≈ ' + fmtTime(est) + ' на экспорт';
    } else {
      $('exp-s').textContent = dims + ' · ≈' + (preset ? '2,4 МБ' : '0,6 МБ');
      $('sumline').textContent = 'Один кадр · ≈ 1 с на экспорт';
    }
    var outName = f.name.length > 30 ? 'IMG_…v12 (копия 3)' : f.name;
    var path = 'Видео\\asci\\' + outName + '.' + fmt.toLowerCase();
    var line =
      P.get('collision') === '1'
        ? outName +
          '.' +
          fmt.toLowerCase() +
          ' уже есть: сохраню как ' +
          outName +
          ' (2).' +
          fmt.toLowerCase()
        : 'Папка: ' + path;
    $('pathline').textContent = line;
    $('pathline').title = line;
    if ($('pathline2')) $('pathline2').textContent = fmt + ' · ' + dims + ' → ' + path;
    if ($('done-name')) $('done-name').textContent = 'Готово: ' + outName + '.' + fmt.toLowerCase();
    if ($('done-meta')) $('done-meta').textContent = $('exp-s').textContent.replace('≈', '');
    if (out) out.dataset.alpha = preset ? '1' : '';
    if ($('out-tag'))
      $('out-tag').textContent = preset ? 'предпросмотр · прозрачный фон' : 'предпросмотр';
  }
  function initConverter() {
    file = FILES[P.get('case') || ''] || FILES[''];
    var f = file;
    var head = f.name.length > 24 ? f.name.slice(0, -14) : f.name,
      tail = (f.name.length > 24 ? f.name.slice(-14) : '') + f.ext;
    $('nm-h').textContent = head;
    $('nm-t').textContent = tail;
    $('cv-name').title = f.name + f.ext;
    var meta = f.src + (f.kind === 'video' ? ' · 30 к/с · ' + f.dur : '');
    $('cv-meta').textContent = meta;
    $('cv-meta').title = meta;
    if ($('cv-dur')) $('cv-dur').textContent = f.dur;
    var labels =
      f.kind === 'photo'
        ? [
            ['Для соцсетей', 'JPG'],
            ['Для монтажа', 'PNG · с прозрачностью'],
          ]
        : [
            ['Для соцсетей', 'MP4 · H.264'],
            ['Для монтажа', 'MOV · с прозрачностью'],
          ];
    document.querySelectorAll('.preset').forEach(function (b, i) {
      b.querySelector('b').textContent = labels[i][0];
      b.querySelector('small').textContent = labels[i][1];
    });
    var ps = $('preset-sel');
    ps.options[0].textContent = labels[0][0] + ' · ' + labels[0][1];
    ps.options[1].textContent = labels[1][0] + ' · ' + labels[1][1];
    $('size').value = f.size;
    if (!f.audio) {
      $('audio-lbl').textContent = 'Звука в файле нет';
      $('audio-sw').setAttribute('aria-checked', 'false');
      $('audio-sw').setAttribute('aria-disabled', 'true');
    }
    if ($('out')) $('out').dataset.fit = 'fill';
    updateExport();
    $('size').addEventListener('change', updateExport);
    function setPreset(i) {
      preset = i;
      document.querySelectorAll('.preset').forEach(function (b, j) {
        b.setAttribute('aria-checked', String(j === i));
      });
      ps.selectedIndex = i;
      var fit = i ? 'fit' : 'fill';
      document.querySelectorAll('[data-fit]').forEach(function (b) {
        b.setAttribute('aria-checked', String(b.dataset.fit === fit));
      });
      if ($('out')) $('out').dataset.fit = fit;
      updateExport();
    }
    document.querySelectorAll('.preset').forEach(function (b) {
      b.addEventListener('click', function () {
        setPreset(+b.dataset.preset);
      });
    });
    ps.addEventListener('change', function () {
      setPreset(ps.selectedIndex);
    });
    document.querySelectorAll('[data-fit]').forEach(function (b) {
      b.addEventListener('click', function () {
        if ($('out')) $('out').dataset.fit = b.dataset.fit;
      });
    });
    /* density presets set the column count; moving the slider deselects them */
    var cols = $('cols'),
      num = cols.parentNode.querySelector('input[type=number]');
    function lbl() {
      $('cols-lbl').textContent =
        cols.value + ' × ' + Math.round((cols.value * 74) / 168) + ' символа';
    }
    document.querySelectorAll('[data-det]').forEach(function (b) {
      b.addEventListener('click', function () {
        cols.value = b.dataset.det;
        num.value = b.dataset.det;
        cols.dispatchEvent(new Event('input'));
        document.querySelectorAll('[data-det]').forEach(function (x) {
          x.setAttribute('aria-checked', String(x === b));
        });
      });
    });
    function manual() {
      lbl();
      document.querySelectorAll('[data-det]').forEach(function (x) {
        x.setAttribute('aria-checked', String(x.dataset.det === cols.value));
      });
    }
    cols.addEventListener('input', function () {
      var m = Array.prototype.some.call(document.querySelectorAll('[data-det]'), function (x) {
        return x.dataset.det === cols.value;
      });
      lbl();
      if (!m)
        document.querySelectorAll('[data-det]').forEach(function (x) {
          x.setAttribute('aria-checked', 'false');
        });
      else manual();
    });
    num.addEventListener('input', function () {
      cols.dispatchEvent(new Event('input'));
    });
  }

  /* ---------- Esc priority: dialog > menu/select > peek > search > export > clean ---------- */
  function onEscape(e) {
    var m = document.querySelector('.modal:not([hidden])');
    if (m) {
      m.hidden = true;
      return true;
    }
    if (peekVisible()) {
      hidePeek();
      return true;
    }
    var q = $('q');
    if (q && document.activeElement === q) {
      if (q.value) {
        q.value = '';
        filterList();
      } else q.blur();
      return true;
    }
    if (d.cv === 'exporting') {
      if (exp > 10) $('cancel-export').hidden = false;
      else {
        d.cv = 'ready';
        exp = 0;
        renderStatus();
        applyWhen();
      }
      return true;
    }
    if (d.clean) {
      setClean(false);
      return true;
    }
    return false;
  }
  function setClean(on) {
    if (on) d.clean = '1';
    else delete d.clean;
    if ($('clean-toggle')) $('clean-toggle').setAttribute('aria-pressed', String(!!on));
    if (on) hidePeek();
  }
  function setDrawer(v, user) {
    d.drawer = v;
    if (user) setDrawer.user = true;
    var t = $('drawer-toggle');
    if (t) {
      t.setAttribute('aria-pressed', String(v === 'open'));
      t.setAttribute('aria-expanded', String(v === 'open'));
    }
  }

  /* ---------- boot ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    d = document.body.dataset;
    ['lib', 'cv', 'case', 'monitors'].forEach(function (k) {
      if (P.get(k)) d[k] = P.get(k);
    });
    if (!d.monitors) d.monitors = '2';
    if (!d.lib) d.lib = 'default';
    document.body.insertAdjacentHTML('afterbegin', sprite());
    chrome();
    modals();
    buildMany();
    icons();
    document.querySelectorAll('[data-glyphs]').forEach(glyphs);

    var mq = window.matchMedia('(max-width: 1100px)');
    setDrawer(P.get('drawer') || (mq.matches ? 'closed' : 'open'), !!P.get('drawer'));
    mq.addEventListener('change', function () {
      if (!setDrawer.user) setDrawer(mq.matches ? 'closed' : 'open');
    });
    if (P.get('clean')) setClean(true);

    exp = d.cv === 'exporting' ? 37 : +P.get('export') || 0;

    var all = listItems();
    var runName = P.get('run') || (all[0] ? all[0].dataset.name : 'Глаз — фото');
    if (all.length && d.lib !== 'empty') {
      all.forEach(renderRx);
      document.querySelectorAll('.list-scroll .item.soon').forEach(renderRx);
      sel = P.get('sel') ? all[+P.get('sel')] : all[0];
    }
    var st = P.get('state') || 'idle';
    var target =
      st === 'failed' || st === 'attaching' ? (sel ? sel.dataset.name : runName) : runName;
    if (st === 'wallpaper') RUN.wall['1'] = runName;
    if (st === 'window') RUN.win[runName] = 1;
    if (st === 'failed') RUN.failed = target;
    if (st === 'attaching') RUN.attaching = target;

    if ($('monsel')) {
      $('monsel').addEventListener('change', function () {
        curMon = $('monsel').value;
        if (sel && wallsOf(sel.dataset.name).length) setRun('wallpaper');
      });
    }
    if (all.length) {
      if (d.lib === 'many') $('searchrow').hidden = false;
      if (sel) select(sel);
      else paint();
      updateCounts();
      wirePeek();
      var inp = $('q');
      inp.addEventListener('input', filterList);
      if (P.get('q')) {
        inp.value = P.get('q');
        $('searchrow').hidden = false;
        filterList();
      }
      $('nr-clear').addEventListener('click', function () {
        inp.value = '';
        d.kindfilter = 'all';
        document.querySelectorAll('[data-kf]').forEach(function (b) {
          b.setAttribute('aria-checked', String(b.dataset.kf === 'all'));
        });
        filterList();
        inp.focus();
      });
      document.querySelectorAll('[data-kf]').forEach(function (b) {
        b.addEventListener('click', function () {
          d.kindfilter = b.dataset.kf;
          document.querySelectorAll('[data-kf]').forEach(function (x) {
            x.setAttribute('aria-checked', String(x === b));
          });
          filterList();
        });
      });
      if (sel && d.lib !== 'empty')
        sel.focus({
          preventScroll: true,
        }); /* initial focus: the selected row, so Shift+Enter works at once */
    } else paint();
    if ($('out')) initConverter();
    $('ch-name').textContent = runName;
    $('tray-cap').textContent = 'Обои идут: ' + runName;
    if (P.get('tray') === '1') $('tray').hidden = false;
    var dlg = P.get('dialog');
    if (dlg && $(dlg === 'close' ? 'close-hint' : dlg))
      $(dlg === 'close' ? 'close-hint' : dlg).hidden = false;

    document.addEventListener('click', function (e) {
      var go = e.target.closest('.runctl [data-go], .alert [data-go]');
      if (go) setRun(go.dataset.go);
      if (e.target.closest('#stopall')) stopAll();
      var act = e.target.closest('[data-act]');
      if (act && act.dataset.act === 'stopall') stopAll();
      if (act && act.dataset.act === 'cancelexport') {
        d.cv = 'ready';
        exp = 0;
        renderStatus();
        applyWhen();
      }
      if (e.target.closest('#cancel-btn')) onEscape();
      var it = e.target.closest('.list-scroll .item');
      if (it && !it.classList.contains('soon')) select(it, false);
      var sw = e.target.closest('[role=switch]');
      if (sw && sw.getAttribute('aria-disabled') !== 'true')
        sw.setAttribute(
          'aria-checked',
          sw.getAttribute('aria-checked') === 'true' ? 'false' : 'true',
        );
      var pr = e.target.closest('[role=radio][data-group]');
      if (pr)
        document
          .querySelectorAll('[role=radio][data-group="' + pr.dataset.group + '"]')
          .forEach(function (x) {
            x.setAttribute('aria-checked', String(x === pr));
          });
      var tg = e.target.closest('[data-toggle]');
      if (tg) {
        var t = $(tg.dataset.toggle);
        if (t) {
          var open = t.hidden;
          t.hidden = !open;
          tg.setAttribute('aria-expanded', String(open));
        }
      }
      if (e.target.closest('#drawer-toggle'))
        setDrawer(d.drawer === 'open' ? 'closed' : 'open', true);
      if (e.target.closest('#clean-toggle')) setClean(!d.clean);
      if (e.target.closest('.wincontrols .close')) {
        if (exp) $('close-export').hidden = false;
        else if (Object.keys(RUN.wall).length) $('close-hint').hidden = false;
      }
      if (e.target.closest('[data-close-modal]')) {
        var mm = e.target.closest('.modal');
        if (mm) mm.hidden = true;
      }
      var cv = e.target.closest('[data-cv-go]');
      if (cv) {
        d.cv = cv.dataset.cvGo;
        exp = d.cv === 'exporting' ? 37 : 0;
        renderStatus();
        applyWhen();
      }
    });

    /* keyboard: by physical key (e.code), so it works on a Russian layout */
    document.addEventListener('keydown', function (e) {
      var tag = (e.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'select' || tag === 'textarea';
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyW') {
        stopAll();
        e.preventDefault();
        return;
      }
      if (e.code === 'Escape') {
        if (onEscape(e)) e.preventDefault();
        return;
      }
      if (e.ctrlKey && e.code === 'KeyF') {
        if (openSearch()) e.preventDefault();
        return;
      }
      if (typing) return;
      if (e.code === 'Slash' && $('q')) {
        openSearch();
        e.preventDefault();
      }
      if (e.code === 'KeyF' && !e.ctrlKey && !e.altKey && $('clean-toggle')) setClean(!d.clean);
      if (e.ctrlKey && e.code === 'BracketRight' && $('drawer-toggle'))
        setDrawer(d.drawer === 'open' ? 'closed' : 'open', true);
      var cur = e.target.closest && e.target.closest('.list-scroll .item');
      if (cur && !cur.classList.contains('soon')) {
        var vis = listItems().filter(visible),
          i = vis.indexOf(cur);
        if (e.code === 'ArrowDown' && vis[i + 1]) {
          select(vis[i + 1], true);
          e.preventDefault();
        }
        if (e.code === 'ArrowUp' && vis[i - 1]) {
          select(vis[i - 1], true);
          e.preventDefault();
        }
        if (e.code === 'Home') {
          select(vis[0], true);
          e.preventDefault();
        }
        if (e.code === 'End') {
          select(vis[vis.length - 1], true);
          e.preventDefault();
        }
        if (e.code === 'Enter' || e.code === 'NumpadEnter') {
          setRun(e.shiftKey ? 'wallpaper' : 'window');
          e.preventDefault();
        }
      }
      var rad = e.target.closest && e.target.closest('.runctl [role=radio]');
      if (rad && (e.code === 'ArrowRight' || e.code === 'ArrowLeft')) {
        var rs = Array.prototype.slice.call(document.querySelectorAll('.runctl [role=radio]'));
        var j = rs.indexOf(rad) + (e.code === 'ArrowRight' ? 1 : -1);
        if (rs[j]) {
          rs[j].focus();
          setRun(rs[j].dataset.go);
        }
        e.preventDefault();
      }
    });

    /* slider + number */
    document.querySelectorAll('.param').forEach(function (p) {
      var r = p.querySelector('input[type=range]'),
        n = p.querySelector('input[type=number]');
      if (!r || !n) return;
      function paintR() {
        r.style.setProperty('--fill', ((r.value - r.min) / (r.max - r.min)) * 100 + '%');
      }
      r.addEventListener('input', function () {
        n.value = r.value;
        paintR();
      });
      n.addEventListener('input', function () {
        r.value = n.value;
        paintR();
      });
      paintR();
    });
    window.__plural = plural;
  });
})();
