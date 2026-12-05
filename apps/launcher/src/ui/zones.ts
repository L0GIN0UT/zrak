import { t, type CopyKey } from '../copy';
import type { AppState } from '../model/state';
import {
  ZONE_PRESETS,
  dividers,
  zoneRects,
  SPLIT_MAX,
  SPLIT_MIN,
  type Divider,
  type ZonePreset,
  type ZoneConfig,
} from '../model/zones';
import { themeOnMonitor } from '../model/run-state';
import { el, setAttr, setText } from './dom';
import { icon } from './icons';

export interface ZonesActions {
  open(open: boolean): void;
  selectZone(zone: number): void;
  setPreset(preset: ZonePreset): void;
  moveDivider(index: number, value: number): void;
  clearZone(zone: number): void;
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

const pct = (v: number): string => `${(v * 100).toFixed(3)}%`;

interface Cell {
  root: HTMLElement;
  pick: HTMLButtonElement;
  name: HTMLElement;
  clear: HTMLButtonElement;
}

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
  private dragging: { index: number; axis: 'x' | 'y' } | null = null;
  private lastShape = '';

  constructor(
    private readonly actions: ZonesActions,
    private readonly nameOf: (id: string) => string,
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
    const running = themeOnMonitor(s.runs, monitor) !== null;
    rects.forEach((r, i) => {
      const c = this.cells[i];
      if (!c) return;
      const st = c.root.style;
      st.left = pct(r.x);
      st.top = pct(r.y);
      st.width = pct(r.w);
      st.height = pct(r.h);
      const id = cfg.themes[i] ?? null;
      const label = id === null ? t('zones.empty') : this.nameOf(id);
      setText(c.name, label);
      c.root.classList.toggle('empty', id === null);
      c.root.classList.toggle('on', i === selected);
      c.root.dataset['running'] = String(running && id !== null);
      setAttr(c.pick, 'aria-pressed', String(i === selected));
      setAttr(c.pick, 'aria-label', `${t('zones.zone', { n: i + 1 })}: ${label}`);
      c.clear.hidden = id === null;
      setAttr(c.clear, 'aria-label', t('zones.clear', { n: i + 1 }));
      setAttr(c.clear, 'title', t('zones.clear', { n: i + 1 }));
    });
    dividers(cfg.preset, cfg.splits).forEach((d, i) =>
      this.placeDivider(this.lines[i], d, cfg.splits[d.index] ?? 0.5),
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
      const root = el('div', { class: 'zcell' }, pick, clear);
      this.mini.append(root);
      this.cells.push({ root, pick, name, clear });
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
      line.append(el('span', { class: 'zgrip' }));
      line.addEventListener('pointerdown', (e) => this.startDrag(e, d.index, d.axis, line));
      line.addEventListener('keydown', (e) => this.onKey(e, d.index));
      this.mini.append(line);
      this.lines.push(line);
    });
  }

  private placeDivider(line: HTMLElement | undefined, d: Divider, value: number): void {
    if (!line) return;
    const st = line.style;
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
  }

  private startDrag(e: PointerEvent, index: number, axis: 'x' | 'y', line: HTMLElement): void {
    if (e.button !== 0) return;
    e.preventDefault();
    line.setPointerCapture(e.pointerId);
    line.focus();
    this.dragging = { index, axis };
    this.mini.classList.add('dragging');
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
    this.mini.classList.remove('dragging');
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
}
