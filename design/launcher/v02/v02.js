// Mockup harness only: builds the screens from URL parameters. Not production code.
// sel=<index> state=idle|running|failed|loading|export  view=grid|expanded  q=<search>  f=all|builtin|own
// pop=1|own  adv=1  links=1  snd=0  pal=file|custom  priv=1  lang=en
'use strict';

const P = new URLSearchParams(location.search);
const B = document.body;
const EN = P.get('lang') === 'en';
const L = (ru, en) => (EN ? en : ru);
const kind = B.dataset.screen;
const view = (P.get('view') || kind) === 'expanded' ? 'expanded' : 'grid';
const state = P.get('state') || 'idle';
// URL text ends up in markup: strip what could open a tag or close an attribute
const q = (P.get('q') || '').replace(/[<>&"']/g, '');
const filter = P.get('f') || 'all';
document.documentElement.lang = EN ? 'en' : 'ru';

const ICONS = {
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9M10.5 10.5 14 14',
  plus: 'M8 3v10M3 8h10',
  x: 'M4 4l8 8M12 4l-8 8',
  expand: 'M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9',
  grid: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z',
  clean: 'M2.5 6v-3.500h3.500M10 2.5h3.500V6M13.5 10v3.500H10M6 13.5H2.5V10',
  share:
    'M4 8a1.7 1.7 0 1 0 .01 0M12 3a1.7 1.7 0 1 0 .01 0M12 13a1.7 1.7 0 1 0 .01 0M5.500 7.2 10.5 4M5.500 9 10.5 12',
  lock: 'M3.5 7.5h9v6h-9zM5.500 7.5V5a2.5 2.5 0 0 1 5 0v2.5',
  zones: 'M2.5 2.5h11v11h-11zM8 2.5v11M8 8h5.5',
  chev: 'M6 3.500 10.5 8 6 12.5',
  cursor: 'M4 2.5 12.5 8.500 8.500 9 6.500 13z',
  click: 'M6 6l7 3-3 1-1 3zM5 1.5v2M1.5 5h2M2.5 2.500 4 4',
  sound: 'M2.5 6h2.500L8.500 3v10L5 10H2.5zM11 6a3 3 0 0 1 0 4',
  keys: 'M1.500 4.500h13v7h-13zM4 7h1M7 7h1M10 7h1M5 9.500h6',
  clock: 'M8 2.5a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11M8 5v3l2 1.500',
  gauge: 'M2.5 12a5.500 5.500 0 1 1 11 0M8 12l3-4',
  file: 'M4 2h5l3 3v9H4zM9 2v3h3',
  info: 'M8 2.5a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11M8 7v4M8 5v.5',
  film: 'M2.5 3h11v10h-11zM5 3v10M11 3v10',
  sliders: 'M2 5h7M12 5h2M10.5 3.500v3M2 11h2M7 11h7M5.500 9.500v3',
  min: 'M3 8h10',
  max: 'M3.500 3.500h9v9h-9z',
};
const icon = (n) =>
  `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;

/* ---------- worst-case library: 8 built-in + 32 own ---------- */
const builtin = [
  ['Око', 'Oko', 'eye', '#c02038'],
  ['Зрак', 'Zrak', 'eye', '#d02a44'],
  ['Сигнал', 'Signal', 'bars', '#e0405a'],
  ['Дождь', 'Rain', 'rain', '#7f96b0'],
  ['Рой', 'Swarm', 'swarm', '#d0508a'],
  ['Статуя', 'Statue', 'head', '#b9b2a4'],
  ['Череп', 'Skull', 'skull', '#d8d0c0'],
  ['Паук', 'Spider', 'spider', '#e03030'],
].map(([ru, en, shape, color]) => ({ name: L(ru, en), shape, color, own: false }));
const ownNames = [
  'Прогулка у моря.mp4',
  'отпуск_алтай_2025_день_третий_перевал_в_тумане_финал_v7.mp4',
  'IMG_20250814_193355_HDR_edited.jpg',
  'Концерт на крыше — вся запись 1 час 42 минуты.mkv',
  'кот.gif',
  'DJI_0042_4K60_Dlog_M_ungraded_master.MOV',
  'свадьба Марины и Павла (черновой монтаж) копия 2.mp4',
  'neon-street.png',
  'a.png',
  'ночной_город.mp4',
  'Screenshot 2026-03-11 221804.png',
  'бабушкина фотография 1958 скан 2400dpi.tif',
  'VID-20241231-WA0007.mp4',
  'костёр.mp4',
  'portrait_b&w_final_FINAL.jpg',
  'timelapse-clouds-8k-7680x4320.webm',
  'Old file.png',
  'горы.jpg',
  'танец.mp4',
  'Безымянный.png',
  'vertical_reel_1080x1920.mp4',
  'океан_шторм.mp4',
  'логотип группы.png',
  'метель за окном.mov',
  'Лес после дождя, раннее утро.jpg',
  'glitch_test_07.mp4',
  'рыбки в аквариуме.mp4',
  'закат_порт.mp4',
  'самолёт.jpg',
  'ChatExport_photo_2024-05-02_17-48-09.jpg',
  'огни трассы.mp4',
  'снег.jpg',
];
const hues = [
  '#c9b79a',
  '#8fb6c9',
  '#d98a5c',
  '#a7c48a',
  '#c58fb0',
  '#d8d8d8',
  '#e0a63c',
  '#7aa0e0',
];
const items = builtin.concat(
  ownNames.map((name, i) => ({
    name,
    own: true,
    color: hues[i % hues.length],
    shape: ['blob', 'hills', 'waves', 'blob'][i % 4],
    missing: name === 'Old file.png',
  })),
);
const WALL = 2,
  WIN = 8;
const sel = Number(P.get('sel') ?? (kind === 'own' ? 9 : 1));
const cur = items[sel];

/* ---------- glyph pictures (stand-ins for theme frames) ---------- */
function rnd(seed) {
  let s = (seed * 2654435761) >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}
function field(shape, x, y, r) {
  const d = Math.hypot(x, y * 1.5);
  switch (shape) {
    case 'eye': {
      const lid = 0.52 * (1 - (x * x) / 0.85);
      if (Math.abs(y) > lid) return Math.abs(Math.abs(y) - lid) < 0.07 ? 0.5 : 0.05;
      const ir = Math.hypot(x, y);
      return ir < 0.13 ? 0 : ir < 0.36 ? 0.95 - r() * 0.2 : 0.42;
    }
    case 'bars': {
      const h = 0.2 + 0.7 * Math.abs(Math.sin(x * 9) * Math.cos(x * 4.3));
      return (0.7 - y) / 1.4 < h && y > -0.8 ? 0.35 + (y < 0.7 - h * 1.4 + 0.2 ? 0.6 : 0.2) : 0;
    }
    case 'rain':
      return y > 0.25
        ? r() < 0.45
          ? 0.5 - (y - 0.25) / 2
          : 0
        : r() < 0.12
          ? 0.7
          : y > -0.1 && Math.sin(x * 17) > 0.3
            ? 0.55
            : 0.04;
    case 'swarm': {
      const a = Math.atan2(y, x),
        rr = Math.hypot(x, y);
      return Math.abs(Math.sin(a * 2 + rr * 8)) * Math.max(0, 1 - rr * 1.3);
    }
    case 'head':
      return Math.hypot(x * 1.9, (y + 0.1) * 1.25) < 0.85 || (y > 0.45 && Math.abs(x) < 0.55)
        ? 0.25 + Math.max(0, 0.6 - x) * 0.6
        : 0;
    case 'skull': {
      if (Math.hypot(Math.abs(x) - 0.17, y + 0.02) < 0.12 || Math.hypot(x, y - 0.25) < 0.06)
        return 0;
      if (Math.hypot(x * 1.7, (y + 0.15) * 1.3) < 0.75) return 0.8 - Math.abs(x) * 0.4;
      return Math.abs(x) < 0.25 && y > 0.3 && y < 0.7 ? (Math.sin(x * 60) > 0 ? 0.7 : 0.2) : 0;
    }
    case 'spider': {
      const rr = Math.hypot(x * 1.3, y);
      const leg = Math.abs(Math.sin(Math.atan2(y, x) * 4 + rr * 5)) > 0.93 && rr < 0.75;
      return rr < 0.18 || leg ? 0.95 : rr < 0.5 ? 0.18 + r() * 0.1 : r() * 0.16;
    }
    case 'hills':
      return y > Math.sin(x * 3.1) * 0.25 + 0.05
        ? 0.3 + r() * 0.35
        : Math.hypot(x - 0.4, y + 0.45) < 0.16
          ? 0.95
          : r() * 0.08;
    case 'waves':
      return Math.max(0, Math.sin(y * 14 + Math.sin(x * 6) * 2)) * (0.9 - Math.abs(x) * 0.5);
    default:
      return Math.max(0, 1 - d * 1.5) * 0.9 + (r() < 0.05 ? 0.3 : 0);
  }
}
function paint(canvas, item, color) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w) return;
  const dpr = devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const c = canvas.getContext('2d');
  c.scale(dpr, dpr);
  const cw = Math.max(3, w / 92),
    ch = cw * 1.45,
    ramp = ' .,-:=+*#$@';
  c.font = `600 ${ch}px 'JetBrains Mono'`;
  const r = rnd(item.name.length * 31 + item.name.charCodeAt(0));
  for (let j = 0; j * ch < h; j++)
    for (let i = 0; i * cw < w; i++) {
      const x = ((i * cw) / w) * 2 - 1,
        y = (((j * ch) / h) * 2 - 1) * (h / w) * 1.6;
      const v = Math.min(1, field(item.shape, x, y, r) * (0.85 + r() * 0.3));
      const g = ramp[Math.round(v * (ramp.length - 1))];
      if (g === ' ') continue;
      c.fillStyle = v > 0.86 ? '#f4eeee' : color || item.color;
      c.globalAlpha = 0.35 + v * 0.65;
      c.fillText(g, i * cw, (j + 1) * ch);
    }
}

/* ---------- pieces ---------- */
const midName = (n) => {
  const tail = n.length > 14 ? 8 : 0;
  return tail
    ? `<span class="mid-trunc"><span>${n.slice(0, -tail)}</span><span>${n.slice(-tail)}</span></span>`
    : `<span class="mid-trunc"><span>${n}</span></span>`;
};
function card(it, i) {
  const run =
    i === WALL
      ? `<span class="mark"><span class="dot"></span><span class="tt">${L('на обоях', 'wallpaper')}</span></span>`
      : i === WIN
        ? `<span class="mark"><span class="dot"></span><span class="tt">${L('в окне', 'in window')}</span></span>`
        : '';
  const miss = it.missing
    ? `<span class="mark miss"><span class="tri"></span><span class="tt">${L('нет файла', 'file missing')}</span></span>`
    : '';
  const busy = state === 'loading' && it.own && i > 10 && i < 15;
  const live =
    P.get('hover') === String(i)
      ? `<span class="mark live">${L('живое · 12 к/с', 'live · 12 fps')}</span>`
      : '';
  return `<button class="card${it.missing ? ' missing' : ''}${busy ? ' busy' : ''}" role="option" data-i="${i}" aria-selected="${i === sel}" tabindex="${i === sel ? 0 : -1}" title="${it.name}" ${busy ? `data-busy="${L('читаю файл…', 'reading file…')}"` : ''}>
    <span class="th"><canvas data-i="${i}"></canvas>${run}${miss}${live}</span>
    <span class="nm">${it.own ? `<span title="${L('Ваш файл', 'Your file')}">${icon('file')}</span>` : ''}${midName(it.name)}</span></button>`;
}
const shown = items
  .map((it, i) => [it, i])
  .filter(
    ([it]) =>
      (filter === 'all' || (filter === 'own') === it.own) &&
      it.name.toLowerCase().includes(q.toLowerCase()),
  );

function titlebar() {
  return `<header class="titlebar"><div class="brand"><i>▌</i>Zrak</div>
  <button class="tab" aria-current="page">${icon('grid')}${L('Библиотека', 'Library')}</button><button class="tab">${icon('film')}${L('Конвертер', 'Converter')}</button><button class="tab">${icon('sliders')}${L('Настройки', 'Settings')}</button>
  <div class="sp"></div><button class="stopcell">${L('Остановить обои', 'Stop wallpaper')} <kbd>Ctrl Shift W</kbd></button>
  <div class="wincontrols"><button aria-label="${L('Свернуть', 'Minimise')}">${icon('min')}</button><button aria-label="${L('Развернуть окно', 'Maximise')}">${icon('max')}</button><button class="close" aria-label="${L('Закрыть', 'Close')}">${icon('x')}</button></div></header>`;
}
function statusbar() {
  return `<footer class="statusbar"><span class="live"><span class="dot"></span><span>${L('Обои', 'Wallpaper')}: ${items[WALL].name} · ${L('монитор', 'monitor')} 1</span></span>
  ${state === 'export' ? `<span class="chip num">${L('Экспорт 37 % · Esc', 'Export 37% · Esc')}</span>` : ''}<span class="sp"></span>
  <span class="hints"><span>Enter ${L('выбрать', 'select')}</span><span>Shift Enter ${L('на обои', 'to wallpaper')}</span><span>Ctrl ] ${view === 'grid' ? L('развернуть', 'expand') : L('сетка', 'grid')}</span></span></footer>`;
}
function toolbar() {
  const nOwn = items.filter((i) => i.own).length;
  const seg = [
    ['all', L('Все', 'All'), items.length],
    ['builtin', L('Встроенные', 'Built-in'), items.length - nOwn],
    ['own', L('Свои', 'Mine'), nOwn],
  ];
  return `<div class="toolbar"><div class="search">${icon('search')}<input type="search" value="${q}" placeholder="${L('Найти', 'Search')}" aria-label="${L('Найти в библиотеке', 'Search the library')}">${q ? `<button class="x" aria-label="${L('Очистить поиск', 'Clear search')}">${icon('x')}</button>` : '<kbd>Ctrl F</kbd>'}</div>
  <div class="seg filters" role="radiogroup" aria-label="${L('Фильтр', 'Filter')}">${seg.map(([id, t, n]) => `<button role="radio" aria-checked="${id === filter}">${t} <span class="num">${n}</span></button>`).join('')}</div>
  <select aria-label="${L('Сортировка', 'Sort')}"><option>${L('Сначала недавние', 'Recent first')}</option><option>${L('По имени', 'By name')}</option><option>${L('Сначала идущие', 'Running first')}</option></select>
  <button class="btn sm" title="Ctrl Shift O">${icon('plus')}${L('Добавить своё…', 'Add your own…')}</button></div>`;
}
function gridcol() {
  const body = shown.length
    ? `<div class="grid" role="listbox" aria-label="${L('Темы', 'Themes')}">${shown.map(([it, i]) => card(it, i)).join('')}</div>`
    : `<div class="empty"><pre aria-hidden="true">  .:-=+*#\n  :      ?\n  #*+=-:. </pre><h2>${L('Ничего не найдено', 'Nothing found')}</h2><p>${L(`В библиотеке нет «${q}».`, `No “${q}” in the library.`)}</p><button class="btn">${L('Сбросить поиск', 'Clear search')}</button></div>`;
  return `<section class="gridcol">${toolbar()}<div class="gridscroll">${body}</div></section>`;
}
function strip() {
  return `<nav class="strip" aria-label="${L('Темы', 'Themes')}"><button class="btn sm" title="${L('Вернуться к сетке (Ctrl ])', 'Back to the grid (Ctrl ])')}">${icon('grid')}<span>${L('Сетка', 'Grid')}</span></button><div class="scroll" role="listbox">${items.map(card).join('')}</div></nav>`;
}

const runState = sel === WALL ? 'wallpaper' : sel === WIN ? 'window' : 'idle';
function picture(inPanel) {
  const missing = cur.missing;
  const tools = missing
    ? ''
    : inPanel
      ? `<span class="tools"><button class="btn onpic icon" title="${L('Чистый режим: только картинка (F)', 'Clean view: picture only (F)')}" aria-label="${L('Чистый режим', 'Clean view')}">${icon('clean')}</button><button class="btn onpic expand" title="${L('Развернуть на всё окно (Ctrl ])', 'Expand (Ctrl ])')}">${icon('expand')}${L('Развернуть', 'Expand')}</button></span>`
      : '';
  const failed =
    state === 'failed'
      ? `<div class="alert" role="alert"><span class="tri"></span><span class="msg"><b>${L('Не удалось поставить на обои', 'Could not set the wallpaper')}</b><span>${L('Рабочий стол не изменён.', 'The desktop is unchanged.')}</span></span><span class="btns"><button class="btn sm">${L('Повторить', 'Retry')}</button><button class="btn sm">${L('В окне', 'In a window')}</button></span></div>`
      : '';
  const veil = missing
    ? `<div class="veil"><span class="tri"></span><b>${L('Файл не найден', 'File not found')}</b><span>${L('Его переместили или удалили.', 'It was moved or deleted.')}</span><span style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center"><button class="btn sm">${L('Найти файл…', 'Find file…')}</button><button class="btn sm">${L('Убрать', 'Remove')}</button></span></div>`
    : state === 'loading'
      ? `<div class="veil">${L('читаю файл…', 'reading file…')}</div>`
      : '';
  return `<div class="pic">${missing ? '' : '<canvas class="main"></canvas>'}${tools}${failed || missing ? '' : `<span class="lbl"><span class="dot"></span>${L('предпросмотр', 'preview')}</span>`}${failed}${veil}</div>`;
}
function runrow() {
  const dis = cur.missing ? 'aria-disabled="true"' : '';
  const b = (id, t, cls) =>
    `<button role="radio" class="${cls || ''}" aria-checked="${runState === id}" ${dis}>${id === 'idle' ? `<span class="dot off"></span>` : ''}${t}</button>`;
  return `<div class="runrow"><div class="seg run" role="radiogroup" aria-label="${L('Запуск темы', 'Run theme')}" data-run="${cur.missing ? 'off' : runState === 'idle' ? 'idle' : 'running'}">${b('idle', L('Остановлено', 'Stopped'))}${b('window', L('В окно', 'Window'))}${b('wallpaper', L('На обои', 'Wallpaper'), 'wp')}</div>
  <div class="monrow"><select aria-label="${L('Монитор для обоев', 'Wallpaper monitor')}" ${cur.missing ? 'disabled' : ''}><option>${L('Монитор 1 (основной)', 'Monitor 1 (main)')}</option></select><button class="btn" ${dis}>${icon('zones')}${L('Зоны', 'Zones')}</button></div></div>`;
}
function acts() {
  const dis = cur.missing ? 'aria-disabled="true"' : '';
  return `<div class="acts"><button class="btn sm" ${dis}>${L('Поделиться…', 'Share…')}</button><button class="btn sm" ${dis}>${L('На блокировку', 'To lock screen')}</button></div>`;
}
const sw = (on, label) =>
  `<button role="switch" aria-checked="${on}" aria-label="${label}"></button>`;
const slider = (label, val, note, max = 100, cls = '', shownVal = val) =>
  `<div class="param ${cls}"><label>${label}${note ? `<span class="num">${note}</span>` : ''}</label><input type="range" max="${max}" value="${val}" style="--fill:${(val / max) * 100}%" aria-label="${label}"><input class="numfield num" value="${shownVal}" aria-label="${label}, ${L('число', 'number')}"></div>`;
const disc = (label, open) =>
  `<button class="disc" aria-expanded="${open}">${icon('chev')}${label}</button>`;
const swatch = (c, label, anchor, open) =>
  `<button class="swatch" style="--c:${c};--anchor:${anchor}" aria-label="${label}: ${c}" title="${label} ${c}" aria-haspopup="dialog" aria-expanded="${!!open}"></button>`;

const SETS = [
  [L('Кармин', 'Carmine'), '#c81e3c'],
  [L('Янтарь', 'Amber'), '#f0a020'],
  [L('Лёд', 'Ice'), '#3ec6e0'],
  [L('Кислота', 'Acid'), '#9be31c'],
  [L('Моно', 'Mono'), '#c8c8c8'],
  [L('Ультра', 'Ultra'), '#9a5cf0'],
];
const setsRow = () =>
  `<div class="sets" role="radiogroup" aria-label="${L('Готовые наборы', 'Ready sets')}">${SETS.map(([n, c], i) => `<button class="set" role="radio" aria-checked="${i === 0}" style="--c:${c}"><i></i>${n}</button>`).join('')}</div>`;

function cursorSec() {
  return `<section class="sec"><header><h2>${L('Курсор', 'Cursor')}</h2></header><div class="cursorpick"><span class="arrow" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 16 16"><path d="M3 1.500 13 9H8.500L11 14 8.800 15 6.500 10 3 13Z" fill="#e8e4da" stroke="#06080a"/></svg></span><select aria-label="${L('Набор курсоров для этой темы', 'Cursor set for this theme')}"><option>${L('Как в настройках', 'Same as Settings')}</option><option>Pixel Crimson</option></select></div></section>`;
}
function builtinPanel() {
  const adv = P.get('adv') === '1';
  const snd = P.get('snd') === '1';
  const rows = [
    [
      'cursor',
      L('Курсор', 'Cursor'),
      L('Зрачок следит за курсором', 'The pupil follows the cursor'),
      true,
    ],
    [
      'click',
      L('Клики', 'Clicks'),
      L('Глаз моргает, помехи на весь кадр', 'Blink and a glitch over the frame'),
      true,
    ],
    [
      'sound',
      L('Звук', 'Sound'),
      L('Зрачок расширяется, акценты на удары', 'The pupil widens, accents on beats'),
      snd,
      L('Только громкость и частоты.', 'Volume and frequencies only.'),
    ],
    [
      'keys',
      L('Печать', 'Typing'),
      L('Взгляд уходит вниз, веко щурится', 'The gaze drops, the lid squints'),
      false,
      L('Только скорость, не клавиши.', 'Speed only, never the keys.'),
    ],
    [
      'clock',
      L('Время суток', 'Time of day'),
      L('Ночью холоднее и темнее', 'Colder and darker at night'),
      true,
      L('Только часы.', 'The clock only.'),
    ],
    [
      'gauge',
      L('Нагрузка ПК', 'PC load'),
      L('Помехи чаще, дрожит зрачок', 'More glitches, a trembling pupil'),
      true,
      L('Только общий процент нагрузки.', 'Overall load percentage only.'),
    ],
  ];
  return `<section class="sec"><header><h2>${L('Цвет схемы', 'Scheme colour')}</h2><span>${L('чёрное и белое остаются', 'black and white stay')}</span></header>
    <div class="scheme">${swatch('#c81e3c', L('Цвет схемы', 'Scheme colour'), '--sw-main', P.get('pop') === '1')}${setsRow()}</div>
    ${disc(L('Расширенно: четыре цвета', 'Advanced: four colours'), adv)}
    ${
      adv
        ? `<div class="four">${[
            [L('Тени', 'Shadows'), '#3a0610'],
            [L('Основной', 'Main'), '#c81e3c'],
            [L('Блики', 'Lights'), '#f4eeee'],
            [L('Фон', 'Back'), '#000000'],
          ]
            .map(([n, c], i) => `<span class="sw4">${swatch(c, n, '--sw-' + i)}${n}</span>`)
            .join(
              '',
            )}</div><button class="btn sm quiet" style="margin-top:8px">${L('Сбросить цвета', 'Reset colours')}</button>`
        : ''
    }
  </section>
  <section class="sec"><header><h2>${L('Реакции этой темы', 'Reactions')}</h2><span class="num">${snd ? 5 : 4} ${L('из', 'of')} 6</span></header>
    ${rows
      .map(
        ([
          ic,
          n,
          hint,
          on,
          priv,
        ]) => `<div class="row">${icon(ic)}<span class="lb"><span>${n}</span><small>${hint}</small></span>${priv ? `<button class="x why" aria-label="${L('Что читается', 'What is read')}: ${n}" aria-expanded="${P.get('priv') === ic}" title="${priv}">${icon('info')}</button>` : ''}${sw(on, n)}</div>
      ${P.get('priv') === ic ? `<p class="privacy">${priv}</p>` : ''}${ic === 'sound' && on ? slider(L('Чувствительность', 'Sensitivity'), 60, '', 100, 'in') : ''}`,
      )
      .join('')}
  </section>${cursorSec()}`;
}
function ownPanel() {
  const pal = P.get('pal') || 'file';
  const snd = P.get('snd') !== '0';
  const links = P.get('links') === '1';
  const pals = [
    ['file', L('Цвета файла', 'File colours'), 'linear-gradient(90deg,#2a5d74,#d9b27a,#eee)'],
    [
      'crimson',
      L('Кармин', 'Carmine'),
      'linear-gradient(90deg,#3a0610 33%,#b3122d 33% 66%,#f4eeee 66%)',
    ],
    ['mono', L('Моно', 'Mono'), 'linear-gradient(90deg,#444 33%,#aaa 33% 66%,#fff 66%)'],
    [
      'amber',
      L('Янтарь', 'Amber'),
      'linear-gradient(90deg,#3d2200 33%,#f0a020 33% 66%,#fff1d0 66%)',
    ],
    [
      'custom',
      L('Своя', 'Custom'),
      'linear-gradient(90deg,#10233a 33%,#3ec6e0 33% 66%,#eefbff 66%)',
    ],
  ];
  const rows = [
    ['cursor', L('Картинка плывёт за курсором', 'Drifts after the cursor'), true],
    ['click', L('Щелчок даёт помехи', 'A click glitches'), true],
    ['sound', L('Бас качает яркость', 'Bass pumps brightness'), true],
    ['sound', L('Высокие частоты гонят полосы', 'Treble drives scan bands'), false],
    ['keys', L('Печать рвёт строки', 'Typing tears rows'), false],
    ['clock', L('Ночью темнее и холоднее', 'Darker and colder at night'), true],
  ];
  const sel2 = (a) => `<select><option>${a}</option></select>`;
  return `<section class="sec"><header><h2>${L('Палитра', 'Palette')}</h2></header>
    <div class="pals" role="radiogroup" aria-label="${L('Палитра', 'Palette')}">${pals.map(([id, n, c]) => `<button class="pal" role="radio" aria-checked="${id === pal}" style="--c:${c}" title="${n}"><i></i><span>${n}</span></button>`).join('')}</div>
    ${pal === 'file' ? slider(L('Оттенок, °', 'Hue, °'), 180, '', 360, '', 0) + slider(L('Насыщенность, %', 'Saturation, %'), 100, '', 200) : ''}
    ${
      pal === 'custom'
        ? `<div class="four three">${[
            [L('Тёмное', 'Dark'), '#10233a'],
            [L('Среднее', 'Mid'), '#3ec6e0'],
            [L('Светлое', 'Light'), '#eefbff'],
            [L('Фон', 'Back'), '#000000'],
          ]
            .map(
              ([n, c], i) =>
                `<span class="sw4">${swatch(c, n, '--sw-' + i, P.get('pop') === 'own' && i === 1)}${n}</span>`,
            )
            .join('')}</div>`
        : ''
    }
  </section>
  <section class="sec">${slider(L('Детализация', 'Detail'), 168, '168 × 74', 224)}
    ${disc(L('Символы, насыщенность, заполнение', 'Characters, weight, fit'), P.get('adv') === '1')}
    ${P.get('adv') === '1' ? `<div class="field"><span>${L('Символы', 'Characters')}</span>${sel2(L('Символы', 'Symbols'))}</div><div class="field"><span>${L('Шрифт', 'Weight')}</span>${sel2(L('Плотные', 'Dense'))}</div><div class="field"><span>${L('Кадр', 'Fit')}</span>${sel2(L('Заполнить', 'Fill'))}</div>` : ''}
  </section>
  ${snd ? `<section class="sec"><div class="row">${icon('sound')}<span class="lb"><span>${L('Звук видео', 'Video sound')}</span><small>${L('Играть дорожку файла', 'Play the file’s track')}</small></span>${sw(true, L('Звук видео', 'Video sound'))}</div>${slider(L('Громкость, %', 'Volume, %'), 40, '', 100, 'in')}</section>` : ''}
  <section class="sec"><header><h2>${L('Реакции', 'Reactions')}</h2><span class="num">${links ? 5 : 4} ${L('вкл', 'on')}</span></header>
    ${rows.map(([ic, n, on]) => `<div class="row">${icon(ic)}<span class="lb"><span>${n}</span></span>${sw(on, n)}</div>`).join('')}
    ${slider(L('Сила реакций, %', 'Reaction strength, %'), 60, '')}
    ${disc(L('Расширенно: свои связи', 'Advanced: your own links') + (links ? '' : ''), links)}
    ${
      links
        ? `<div class="links">${[
            [L('Басы', 'Bass'), L('Яркость', 'Brightness'), 55],
            [L('Нагрузка ПК', 'PC load'), L('Разрыв строк', 'Row tear'), 30],
          ]
            .map(
              ([a, b, v]) =>
                `<div class="link-row">${sel2(a)}${sel2(b)}<button class="x" aria-label="${L('Убрать связь', 'Remove link')}">${icon('x')}</button>${slider(L('Сила, %', 'Amount, %'), v, '')}</div>`,
            )
            .join(
              '',
            )}<button class="btn sm">${icon('plus')}${L('Добавить связь', 'Add link')}</button></div>`
        : ''
    }
  </section>${cursorSec()}`;
}
function panel() {
  const desc = cur.own
    ? L(
        'Ваш файл, переведённый в символы. Видео идёт по кругу.',
        'Your file, turned into characters. Video loops.',
      )
    : L(
        'Красный глаз из фотографии: следит за курсором, рвётся помехами при щелчке.',
        'A red eye from a photograph: follows the cursor, tears into glitches on a click.',
      );
  return `<aside class="panel" aria-label="${L('Выбранная тема', 'Selected theme')}"><div class="phead">${view === 'grid' ? picture(true) : ''}
    <div class="title"><h1 title="${cur.name}">${cur.name}</h1><p title="${desc}">${desc}</p></div>${runrow()}</div>
    <div class="pbody${cur.missing ? ' off' : ''}">${acts()}${cur.own ? ownPanel() : builtinPanel()}</div></aside>`;
}
function stagecol() {
  return `<section class="stagecol"><div class="stagebar"><h1 title="${cur.name}">${cur.name}</h1><span class="size num">168 × 74</span><span class="sp"></span>
    <button class="btn sm" title="F">${icon('clean')}<span class="lbl-long">${L('Чистый режим', 'Clean view')}</span></button><button class="btn sm" title="Ctrl ]">${icon('grid')}${L('Свернуть', 'Collapse')}</button></div>
    <div class="stage">${picture(false)}</div></section>`;
}
function popover() {
  const p = P.get('pop');
  if (!p) return '';
  const own = p === 'own';
  return `<div class="pop" popover="manual" role="dialog" aria-label="${L('Выбор цвета', 'Colour')}" style="position-anchor:${own ? '--sw-1' : '--sw-main'};--hue:${own ? '#00d5ff' : '#ff0033'}">
  <header><span>${own ? L('Среднее', 'Mid tone') : L('Цвет схемы', 'Scheme colour')}</span><button class="x" aria-label="${L('Закрыть', 'Close')}">${icon('x')}</button></header>
  <div class="sv" tabindex="0" role="slider" aria-label="${L('Насыщенность и яркость', 'Saturation and brightness')}" aria-valuetext="85%, 78%" style="--x:85%;--y:22%"><i></i></div>
  <div class="hue" tabindex="0" role="slider" aria-label="${L('Оттенок', 'Hue')}" aria-valuenow="${own ? 190 : 349}" style="--x:${own ? 53 : 96}%"><i></i></div>
  <div class="hexrow"><span class="chipc" style="--c:${own ? '#3ec6e0' : '#c81e3c'}"></span><input class="hex" value="${own ? '#3EC6E0' : '#C81E3C'}" aria-label="HEX" maxlength="7" spellcheck="false"></div>
  ${own ? '' : setsRow()}
  <button class="btn sm">${L('Сбросить', 'Reset')}</button>
  <div class="keys"><span>${L('стрелки: точно', 'arrows: fine')}</span><span>Shift: ×10</span><span>Esc: ${L('отменить', 'revert')}</span></div></div>`;
}

B.innerHTML = `<div class="win">${titlebar()}<main class="lib" data-view="${view}">${view === 'grid' ? gridcol() : strip() + stagecol()}${panel()}</main>${statusbar()}</div>`;
B.querySelector('.lib').insertAdjacentHTML('afterend', popover());
// the popover must follow .lib as a sibling for the view-dependent placement, but not take a grid row
const pop = B.querySelector('.pop');

document.fonts.load("600 12px 'JetBrains Mono'", 'Яa').then(() => {
  B.querySelectorAll('.card canvas').forEach((c) => paint(c, items[c.dataset.i]));
  const main = B.querySelector('canvas.main');
  if (main) paint(main, cur);
  const scroll = P.get('scroll');
  if (scroll) B.querySelector('.pbody').scrollTop = Number(scroll);
  const on = B.querySelector('.strip [aria-selected="true"]');
  if (on) on.scrollIntoView({ block: 'nearest' });
  if (pop) pop.showPopover();
  if (P.get('focus'))
    B.querySelector(`.card[data-i="${P.get('focus')}"]`)?.focus({ focusVisible: true });
});

/* the one live interaction of the mockup: expand / collapse, to try both views */
B.addEventListener('dblclick', (e) => {
  const c = e.target.closest('.card');
  if (c) go({ sel: c.dataset.i, view: 'expanded' });
});
B.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (
    t.classList.contains('expand') ||
    t.closest('.stagebar')?.querySelector('.btn:last-child') === t
  )
    go({ view: t.classList.contains('expand') ? 'expanded' : 'grid' });
  else if (t.closest('.strip > .btn')) go({ view: 'grid' });
  else if (t.classList.contains('card')) go({ sel: t.dataset.i });
});
function go(patch) {
  const u = new URL(location.href);
  for (const [k, v] of Object.entries(patch)) u.searchParams.set(k, v);
  location.href = u.href;
}
