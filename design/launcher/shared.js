/* Prototype helpers shared by the three mockups: icon sprite, glyph textures,
   state switching (?state=...), switches and slider/number sync.
   Not production code; app-dev re-implements these in the launcher. */
(function () {
  var SPRITE = {
    cursor: '<path d="M5 3l14 7-6 2-2 6z"/>',
    click: '<path d="M4 11a7 7 0 0 1 7-7M7 11a4 4 0 0 1 4-4"/><path d="M11 11l9 3-4 2-2 4z"/>',
    sound: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>',
    keys: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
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
    back: '<path d="M15 5l-7 7 7 7"/>',
    panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  };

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

  /* deterministic glyph texture (decorative, aria-hidden) */
  function glyphs(el) {
    var cols = +el.dataset.cols || 40,
      rows = +el.dataset.rows || 12;
    var ramp = (el.dataset.ramp || ' .:-=+*#%@').split('');
    var seed = +el.dataset.seed || 7,
      out = '';
    function rnd() {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var d = Math.hypot((x - cols / 2) / (cols / 2), (y - rows / 2) / (rows / 2));
        var v = Math.max(0, 1 - d) * (0.5 + rnd() * 0.7);
        if (el.dataset.mode === 'noise') v = rnd() > 0.82 ? rnd() : 0;
        out += ramp[Math.min(ramp.length - 1, Math.floor(v * ramp.length))];
      }
      out += '\n';
    }
    el.textContent = out;
    el.setAttribute('aria-hidden', 'true');
  }

  function icons(root) {
    (root || document).querySelectorAll('[data-i]').forEach(function (n) {
      var name = n.getAttribute('data-i');
      n.outerHTML =
        '<svg class="ic" aria-hidden="true" focusable="false"><use href="#i-' + name + '"/></svg>';
    });
  }

  function setState(s) {
    document.body.dataset.state = s;
    document.querySelectorAll('[data-show]').forEach(function (n) {
      n.hidden = n.dataset.show.split(' ').indexOf(s) < 0;
    });
    document.querySelectorAll('[data-hide]').forEach(function (n) {
      n.hidden = n.dataset.hide.split(' ').indexOf(s) >= 0;
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.body.insertAdjacentHTML('afterbegin', sprite());
    icons();
    document.querySelectorAll('[data-glyphs]').forEach(glyphs);
    var q = new URLSearchParams(location.search).get('state');
    setState(q || document.body.dataset.state || 'idle');

    document.addEventListener('click', function (e) {
      var go = e.target.closest('[data-go]');
      if (go) setState(go.dataset.go);
      var sw = e.target.closest('[role=switch]');
      if (sw)
        sw.setAttribute(
          'aria-checked',
          sw.getAttribute('aria-checked') === 'true' ? 'false' : 'true',
        );
      var tg = e.target.closest('[data-toggle]');
      if (tg) {
        var t = document.getElementById(tg.dataset.toggle);
        if (t) {
          var open = t.hasAttribute('data-collapsed');
          if (open) t.removeAttribute('data-collapsed');
          else t.setAttribute('data-collapsed', '');
          tg.setAttribute('aria-expanded', String(open));
        }
      }
    });
    document.querySelectorAll('.param').forEach(function (p) {
      var r = p.querySelector('input[type=range]'),
        n = p.querySelector('input[type=number]');
      if (!r || !n) return;
      function paint() {
        r.style.setProperty('--fill', ((r.value - r.min) / (r.max - r.min)) * 100 + '%');
      }
      r.addEventListener('input', function () {
        n.value = r.value;
        paint();
      });
      n.addEventListener('input', function () {
        r.value = n.value;
        paint();
      });
      paint();
    });
  });
})();
