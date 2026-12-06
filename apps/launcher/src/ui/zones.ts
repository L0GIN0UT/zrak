import { t, type CopyKey } from '../copy';
import type { AppState } from '../model/state';
import {
  ZONE_PRESETS,
  dividers,
  zoneRects,
  SNAP_POINTS,
  SPLIT_MAX,
  SPLIT_MIN,
  snapPointOf,
  type Divider,
  type ZonePreset,
  type ZoneConfig,
} from '../model/zones';
import { themeOnMonitor } from '../model/run-state';
import { el, setAttr, setText } from './dom';
import { icon } from './icons';
import { ZoneDrag } from './zone-drag';

export interface ZonesActions {
  open(open: boolean): void;
  selectZone(zone: number): void;
  setPreset(preset: ZonePreset): void;
  moveDivider(index: number, value: number): void;
  clearZone(zone: number): void;
  /** Puts a theme into a zone and selects the zone. */
  assign(zone: number, themeId: string): void;
}

/** A theme the picker can offer. */
export interface PickItem {
  id: string;
  name: string;
  /** An object URL of the card's still, when it exists. */
  thumb: string | null;
}

/** Arrow-key step of a focused divider: coarser than the snap distance, so it never sticks. */
const KEY_STEP = 0.05;
const KEY_STEP_BIG = 0.1;

/** Pictograms of the presets: each rectangle is a zone, on a 20 x 14 screen. */
const PICTO: Readonly<Record<ZonePreset, readonly (readonly [number, number, number, number])[]>> =
  {
    one: [[0, 0, 20, 14]],
    cols: [
      [0, 0, 9, 14],
      [11, 0, 9, 14],
    ],
    rows: [
      [0, 0, 20, 6],
      [0, 8, 20, 6],
    ],
    'main-side': [
      [0, 0, 11, 14],
      [13, 0, 7, 6],
      [13, 8, 7, 6],
    ],
    grid: [
      [0, 0, 9, 6],
      [11, 0, 9, 6],
      [0, 8, 9, 6],
      [11, 8, 9, 6],
    ],
  };

const SVG_NS = 'http://www.w3.org/2000/svg';

function pictogram(preset: ZonePreset): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 14');
  svg.setAttribute('class', 'zpic');
  svg.setAttribute('aria-hidden', 'true');
  for (const [x, y, w, h] of PICTO[preset]) {
    const r = document.createElementNS(SVG_NS, 'rect');
    r.setAttribute('x', String(x));
    r.setAttribute('y', String(y));
    r.setAttribute('width', String(w));
    r.setAttribute('height', String(h));
    r.setAttribute('rx', '1.2');
    svg.append(r);
  }
  return svg;
}

/** Where another divider meets `d`, as a fraction of `d`'s own length; null when none does. */
function crossAt(cfg: ZoneConfig, d: Divider): number | null {
  const [a = 0.5, b = 0.5] = cfg.splits;
  if (cfg.preset === 'grid') return d.axis === 'x' ? b : a;
  if (cfg.preset === 'main-side' && d.axis === 'x') return b;
  return null;
}

const pct = (v: number): string => `${(v * 100).toFixed(3)}%`;

interface Cell {
  root: HTMLElement;
  pick: HTMLButtonElement;
  name: HTMLElement;
  clear: HTMLButtonElement;
  change: HTMLButtonElement;
  prompt: HTMLElement;
  choose: HTMLButtonElement;
}

const PICKER_GAP = 6;

/**
 * The zones of the selected monitor: a layout picker, a miniature of the monitor with draggable
 * dividers, and a clickable cell per zone. The toggle button sits next to the monitor select; with
 * the default single zone the panel stays closed and nothing else shows.
 */
export class ZonesPanel {
  /** The button that opens the panel (placed by the library next to the monitor select). */
  readonly toggle = el('button', {
    type: 'button',
    class: 'btn zones-toggle',
    'aria-expanded': 'false',
    title: t('zones.toggle.title'),
  });
  readonly root = el('div', { class: 'collapse zones' });
  private readonly picker = el('div', {
    class: 'zpick',
    role: 'radiogroup',
    'aria-label': t('zones.preset.group'),
  });
  private readonly pickButtons = new Map<ZonePreset, HTMLButtonElement>();
  private readonly mini = el('div', { class: 'zmini' });
  private readonly cells: Cell[] = [];
  private readonly lines: HTMLElement[] = [];
  private readonly hint = el('p', { class: 'zhint' });
  private readonly toggleBadge = el('span', { class: 'zbadge' });
  private dragging: { index: number; axis: 'x' | 'y'; divider: Divider } | null = null;
  private snaps: HTMLElement[] = [];
  private lastShape = '';
  /** The panel is open with a split layout: zones can be filled. */
  private interactive = false;
  private selected = 0;
  private themes: (string | null)[] = [];
  private themePicker: { root: HTMLElement; anchor: HTMLElement; off: () => void } | null = null;

  constructor(
    private readonly actions: ZonesActions,
    private readonly nameOf: (id: string) => string,
    private readonly catalog: () => PickItem[],
  ) {
    this.toggle.append(icon('zones'), el('span', {}, t('zones.toggle')), this.toggleBadge);
    this.toggle.addEventListener('click', () =>
      this.actions.open(this.toggle.getAttribute('aria-expanded') !== 'true'),
    );
    for (const preset of ZONE_PRESETS) {
      const b = el('button', {
        type: 'button',
        class: 'zp',
        role: 'radio',
        'aria-checked': 'false',
        'aria-label': t(`zones.preset.${preset}` as CopyKey),
        title: t(`zones.preset.${preset}` as CopyKey),
      });
      b.append(pictogram(preset));
      b.addEventListener('click', () => this.actions.setPreset(preset));
      this.pickButtons.set(preset, b);
      this.picker.append(b);
    }
    this.picker.addEventListener('keydown', (e) => {
      if (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight') return;
      const list = [...this.pickButtons.values()];
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      if (at < 0) return;
      e.preventDefault();
      list[(at + (e.code === 'ArrowRight' ? 1 : list.length - 1)) % list.length]?.focus();
    });
    this.root.append(
      el(
        'div',
        { class: 'collapse-in' },
        el('div', { class: 'zbody' }, this.picker, this.mini, this.hint),
      ),
    );
    this.mini.addEventListener('pointermove', (e) => this.onMove(e));
    this.mini.addEventListener('pointerup', (e) => this.endDrag(e));
    this.mini.addEventListener('pointercancel', (e) => this.endDrag(e));
  }

  /** True while a click on a theme card should fill the selected zone. */
  get filling(): boolean {
    return this.interactive;
  }

  get selectedZone(): number {
    return this.selected;
  }

  /** Lets theme cards in `list` be dragged onto the zones. */
  enableDrag(list: HTMLElement, onStart: () => void): void {
    new ZoneDrag({
      list,
      enabled: () => this.interactive,
      zoneAt: (x, y) => this.zoneAt(x, y),
      mark: (zone) => this.cells.forEach((c, i) => c.root.classList.toggle('zdrop', i === zone)),
      drop: (zone, id) => this.actions.assign(zone, id),
      label: (id) => this.nameOf(id),
      onStart,
    });
  }

  private zoneAt(x: number, y: number): number | null {
    if (!this.interactive) return null;
    for (let i = 0; i < this.cells.length; i++) {
      const r = this.cells[i]?.root.getBoundingClientRect();
      if (r && x >= r.left && x < r.right && y >= r.top && y < r.bottom) return i;
    }
    return null;
  }

  /** The config shown: the monitor's stored layout or the plain single zone. */
  private config(s: AppState): ZoneConfig | undefined {
    return typeof s.monitorChoice === 'number'
      ? s.settings.zones[String(s.monitorChoice)]
      : undefined;
  }

  render(s: AppState): void {
    const monitor = typeof s.monitorChoice === 'number' ? s.monitorChoice : null;
    const cfg = this.config(s);
    const multi = cfg !== undefined && cfg.preset !== 'one';
    // Zones belong to one monitor; with "all monitors" chosen there is nothing to lay out.
    this.toggle.hidden = monitor === null;
    const open = monitor !== null && s.zonesOpen;
    setAttr(this.toggle, 'aria-expanded', String(open));
    setText(this.toggleBadge, multi ? String(cfg.themes.filter((x) => x !== null).length) : '');
    this.toggleBadge.hidden = !multi;
    this.root.toggleAttribute('data-open', open);
    this.root.inert = !open;
    const preset = cfg?.preset ?? 'one';
    for (const [p, b] of this.pickButtons) {
      const on = p === preset;
      setAttr(b, 'aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    this.mini.hidden = !multi;
    this.hint.hidden = !multi;
    this.interactive = open && multi;
    if (!this.interactive) this.closePicker(false);
    if (!multi || !cfg || monitor === null) return;
    this.renderMini(s, cfg, monitor);
  }

  private renderMini(s: AppState, cfg: ZoneConfig, monitor: number): void {
    const m = s.monitors.find((x) => x.index === monitor);
    const ratio = m
      ? Math.max(0.5, Math.min(3, (m.rect[2] - m.rect[0]) / (m.rect[3] - m.rect[1])))
      : 16 / 9;
    this.mini.style.aspectRatio = String(ratio);
    const shape = `${cfg.preset}`;
    if (shape !== this.lastShape) this.rebuild(cfg);
    this.lastShape = shape;
    const rects = zoneRects(cfg.preset, cfg.splits);
    const selected = Math.min(s.zoneSelected, rects.length - 1);
    this.selected = selected;
    const running = themeOnMonitor(s.runs, monitor) !== null;
    const catalog = this.catalog();
    rects.forEach((r, i) => {
      const c = this.cells[i];
      if (!c) return;
      const st = c.root.style;
      st.left = pct(r.x);
      st.top = pct(r.y);
      st.width = pct(r.w);
      st.height = pct(r.h);
      const id = cfg.themes[i] ?? null;
      this.themes[i] = id;
      const label = id === null ? t('zones.empty') : this.nameOf(id);
      setText(c.name, id === null ? '' : label);
      // The zone shows the still of its theme, so a filled zone never looks blank.
      const thumb = id === null ? null : (catalog.find((x) => x.id === id)?.thumb ?? null);
      c.pick.style.backgroundImage =
        thumb === null
          ? ''
          : `linear-gradient(to top, rgba(0, 0, 0, 0.78), rgba(0, 0, 0, 0) 55%), url("${thumb}")`;
      c.root.classList.toggle('pictured', thumb !== null);
      c.root.classList.toggle('empty', id === null);
      c.root.classList.toggle('on', i === selected);
      c.root.dataset['running'] = String(running && id !== null);
      setAttr(c.pick, 'aria-pressed', String(i === selected));
      setAttr(c.pick, 'aria-label', `${t('zones.zone', { n: i + 1 })}: ${label}`);
      c.clear.hidden = id === null;
      setAttr(c.clear, 'aria-label', t('zones.clear', { n: i + 1 }));
      setAttr(c.clear, 'title', t('zones.clear', { n: i + 1 }));
      c.change.hidden = id === null;
      setAttr(c.change, 'aria-label', t('zones.change', { n: i + 1 }));
      setAttr(c.change, 'title', t('zones.change', { n: i + 1 }));
      c.prompt.hidden = id !== null;
      c.choose.hidden = id !== null;
      setAttr(c.choose, 'aria-label', `${t('zones.choose')}: ${t('zones.zone', { n: i + 1 })}`);
    });
    dividers(cfg.preset, cfg.splits).forEach((d, i) =>
      this.placeDivider(this.lines[i], d, cfg.splits[d.index] ?? 0.5, crossAt(cfg, d)),
    );
    setText(this.hint, t('zones.hint', { n: selected + 1 }));
  }

  /** Builds the cells and dividers of a layout (they are reused until the preset changes). */
  private rebuild(cfg: ZoneConfig): void {
    this.mini.replaceChildren();
    this.cells.length = 0;
    this.lines.length = 0;
    zoneRects(cfg.preset, cfg.splits).forEach((_, i) => {
      const pick = el('button', { type: 'button', class: 'zpick-cell' });
      const name = el('span', { class: 'zname' });
      pick.append(el('span', { class: 'znum' }, String(i + 1)), name);
      pick.addEventListener('click', () => this.actions.selectZone(i));
      const clear = el('button', { type: 'button', class: 'zx' });
      clear.append(icon('close'));
      clear.addEventListener('click', () => this.actions.clearZone(i));
      const change = el('button', { type: 'button', class: 'zx zchange' });
      change.append(icon('chevron'));
      change.addEventListener('click', () => this.togglePicker(i, change));
      const prompt = el('span', { class: 'zprompt' }, t('zones.prompt'));
      const choose = el('button', { type: 'button', class: 'btn zchoose' });
      choose.append(icon('plus'), el('span', { class: 'zchoose-t' }, t('zones.choose')));
      choose.addEventListener('click', () => this.togglePicker(i, choose));
      const empty = el('span', { class: 'zempty' }, prompt, choose);
      const root = el('div', { class: 'zcell' }, pick, empty, change, clear);
      this.mini.append(root);
      this.cells.push({ root, pick, name, clear, change, prompt, choose });
    });
    dividers(cfg.preset, cfg.splits).forEach((d, i) => {
      const line = el('div', {
        class: `zdiv ${d.axis}`,
        role: 'slider',
        tabindex: 0,
        'aria-orientation': d.axis === 'x' ? 'horizontal' : 'vertical',
        'aria-label': t('zones.divider', { n: i + 1 }),
        'aria-valuemin': Math.round(SPLIT_MIN * 100),
        'aria-valuemax': Math.round(SPLIT_MAX * 100),
      });
      line.append(
        el('span', { class: 'zgrip' }),
        el('span', { class: 'zval', 'aria-hidden': 'true' }),
      );
      line.addEventListener('pointerdown', (e) => this.startDrag(e, d, line));
      line.addEventListener('keydown', (e) => this.onKey(e, d.index));
      this.mini.append(line);
      this.lines.push(line);
    });
  }

  private placeDivider(
    line: HTMLElement | undefined,
    d: Divider,
    value: number,
    cross: number | null,
  ): void {
    if (!line) return;
    const st = line.style;
    // The grip sits in the middle of the longer stretch, away from where another divider crosses.
    st.setProperty('--grip', pct(cross === null ? 0.5 : cross < 0.5 ? (1 + cross) / 2 : cross / 2));
    if (d.axis === 'x') {
      st.left = pct(d.at);
      st.top = pct(d.from);
      st.height = pct(d.to - d.from);
      st.width = '';
    } else {
      st.top = pct(d.at);
      st.left = pct(d.from);
      st.width = pct(d.to - d.from);
      st.height = '';
    }
    setAttr(line, 'aria-valuenow', String(Math.round(value * 100)));
    setAttr(line, 'aria-valuetext', `${Math.round(value * 100)} %`);
    const label = line.querySelector('.zval');
    if (label) setText(label, `${Math.round(value * 100)} %`);
    const snapped = snapPointOf(value);
    line.classList.toggle('snapped', snapped !== null);
    if (this.dragging?.index === d.index) {
      this.snaps.forEach((n, i) => n.classList.toggle('hit', SNAP_POINTS[i] === snapped));
    }
  }

  private showSnaps(d: Divider): void {
    for (const p of SNAP_POINTS) {
      const n = el('span', { class: `zsnap ${d.axis}`, 'aria-hidden': 'true' });
      if (d.axis === 'x') {
        n.style.left = pct(p);
        n.style.top = pct(d.from);
        n.style.height = pct(d.to - d.from);
      } else {
        n.style.top = pct(p);
        n.style.left = pct(d.from);
        n.style.width = pct(d.to - d.from);
      }
      this.mini.append(n);
      this.snaps.push(n);
    }
  }

  private hideSnaps(): void {
    for (const n of this.snaps) n.remove();
    this.snaps = [];
  }

  private startDrag(e: PointerEvent, d: Divider, line: HTMLElement): void {
    if (e.button !== 0) return;
    e.preventDefault();
    line.setPointerCapture(e.pointerId);
    line.focus();
    this.dragging = { index: d.index, axis: d.axis, divider: d };
    line.classList.add('active');
    this.mini.classList.add('dragging', `dragging-${d.axis}`);
    this.showSnaps(d);
    const now = Number(line.getAttribute('aria-valuenow') ?? '50') / 100;
    const hit = snapPointOf(now);
    this.snaps.forEach((n, i) => n.classList.toggle('hit', SNAP_POINTS[i] === hit));
  }

  private onMove(e: PointerEvent): void {
    const d = this.dragging;
    if (!d) return;
    const box = this.mini.getBoundingClientRect();
    const v =
      d.axis === 'x' ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height;
    this.actions.moveDivider(d.index, v);
  }

  private endDrag(e: PointerEvent): void {
    if (!this.dragging) return;
    this.onMove(e);
    this.dragging = null;
    this.hideSnaps();
    for (const l of this.lines) l.classList.remove('active');
    this.mini.classList.remove('dragging', 'dragging-x', 'dragging-y');
  }

  private onKey(e: KeyboardEvent, index: number): void {
    const target = e.currentTarget as HTMLElement;
    const now = Number(target.getAttribute('aria-valuenow') ?? '50') / 100;
    const horizontal = target.classList.contains('x');
    const step = e.shiftKey ? KEY_STEP_BIG : KEY_STEP;
    let next: number | null = null;
    if (e.code === (horizontal ? 'ArrowLeft' : 'ArrowUp')) next = now - step;
    else if (e.code === (horizontal ? 'ArrowRight' : 'ArrowDown')) next = now + step;
    else if (e.code === 'Home') next = SPLIT_MIN;
    else if (e.code === 'End') next = SPLIT_MAX;
    if (next === null) return;
    e.preventDefault();
    this.actions.moveDivider(index, next);
  }

  // ---- the theme picker --------------------------------------------------------------------------

  private togglePicker(zone: number, anchor: HTMLElement): void {
    const was = this.themePicker?.anchor === anchor;
    this.closePicker(false);
    this.actions.selectZone(zone);
    if (!was) this.openPicker(zone, anchor);
  }

  private openPicker(zone: number, anchor: HTMLElement): void {
    const current = this.currentTheme(zone);
    const root = el('div', {
      class: 'zpicker',
      role: 'listbox',
      'aria-label': t('zones.picker', { n: zone + 1 }),
    });
    root.append(el('div', { class: 'zpicker-h' }, t('zones.picker', { n: zone + 1 })));
    const options: HTMLButtonElement[] = [];
    for (const item of this.catalog()) {
      const opt = el('button', {
        type: 'button',
        class: 'zopt',
        role: 'option',
        'aria-selected': String(item.id === current),
      });
      const th = el('span', { class: 'zopt-th', 'aria-hidden': 'true' });
      if (item.thumb) th.append(el('img', { alt: '', src: item.thumb, draggable: 'false' }));
      else th.classList.add('none');
      opt.append(th, el('span', { class: 'zopt-n' }, item.name));
      opt.addEventListener('click', () => {
        this.closePicker(true);
        this.actions.assign(zone, item.id);
      });
      options.push(opt);
      root.append(opt);
    }
    document.body.append(root);
    const place = (): void => {
      const a = anchor.getBoundingClientRect();
      const w = root.offsetWidth;
      const h = root.offsetHeight;
      const left = Math.max(8, Math.min(a.left, window.innerWidth - w - 8));
      const below = a.bottom + PICKER_GAP;
      const top = below + h <= window.innerHeight - 8 ? below : Math.max(8, a.top - PICKER_GAP - h);
      root.style.left = `${left}px`;
      root.style.top = `${top}px`;
      root.style.transformOrigin = `${Math.max(0, a.left - left)}px ${top >= below ? '0' : '100%'}`;
    };
    place();
    requestAnimationFrame(() => root.classList.add('in'));
    const onDown = (e: PointerEvent): void => {
      if (!root.contains(e.target as Node) && !anchor.contains(e.target as Node)) {
        this.closePicker(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closePicker(true);
        return;
      }
      const at = options.indexOf(document.activeElement as HTMLButtonElement);
      const step =
        e.code === 'ArrowDown'
          ? 1
          : e.code === 'ArrowUp'
            ? -1
            : e.code === 'Home'
              ? -99
              : e.code === 'End'
                ? 99
                : 0;
      if (step === 0) return;
      e.preventDefault();
      const next = Math.abs(step) === 99 ? (step < 0 ? 0 : options.length - 1) : at + step;
      options[(next + options.length) % options.length]?.focus();
    };
    const close = (): void => this.closePicker(false);
    document.addEventListener('pointerdown', onDown, true);
    root.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    this.themePicker = {
      root,
      anchor,
      off: () => {
        document.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('blur', close);
        window.removeEventListener('resize', close);
      },
    };
    (options.find((o) => o.getAttribute('aria-selected') === 'true') ?? options[0])?.focus();
  }

  private currentTheme(zone: number): string | null {
    return this.themes[zone] ?? null;
  }

  private closePicker(restoreFocus: boolean): void {
    const p = this.themePicker;
    if (!p) return;
    this.themePicker = null;
    p.off();
    p.root.classList.remove('in');
    window.setTimeout(() => p.root.remove(), 140);
    if (restoreFocus && p.anchor.isConnected) p.anchor.focus();
  }
}
