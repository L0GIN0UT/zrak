/** The "Стиль" panel: the look of the ASCII picture. Every change reaches the preview at once. */
import { plural, t } from '../../copy';
import { formatDecimal } from './format';
import { el } from '../dom';
import {
  Disclosure,
  Segmented,
  Slider,
  Swatches,
  nextId,
  resetButton,
  type SegItem,
} from './controls';
import {
  CHARSET_IDS,
  COLS_MAX,
  COLS_MIN,
  DENSITIES,
  PALETTES,
  WEIGHTS,
  densityOf,
  effectiveCols,
  effectiveFine,
  gridFor,
  groupChanged,
  isHex,
  swatchGradient,
  type ResetGroup,
  type StyleSettings,
} from './style-model';
import type { Dims } from './targets';

export interface StylePanelModel {
  settings: StyleSettings;
  /** The output frame the grid is shaped for. */
  frame: Dims;
  /** Nothing can be changed (no file yet, or an export is running). */
  locked: boolean;
}

export interface StylePanelActions {
  change(patch: Partial<StyleSettings>): void;
  reset(group: ResetGroup): void;
}

function titleRow(text: string, reset?: HTMLElement): HTMLElement {
  return el('div', { class: 'h3row' }, el('h3', {}, text), reset);
}

export class StylePanel {
  readonly root = el('section', { class: 'sec', 'aria-labelledby': 'st-title' });
  /** The part that is locked as one (dimmed and inert). */
  readonly scroll = el('div', { class: 'style-scroll' });
  private frame: Dims = { width: 16, height: 9 };
  private readonly palette: Swatches<StyleSettings['palette']>;
  private readonly density: Segmented<'low' | 'medium' | 'high'>;
  private readonly cols: Slider;
  private readonly charset: Segmented<StyleSettings['charset']>;
  private readonly weight: Segmented<number>;
  private readonly fx: Slider;
  private readonly detail: Slider;
  private readonly shoulder: Slider;
  private readonly dither: Slider;
  private readonly gamma: Slider;
  private readonly tear: Slider;
  private readonly split: Slider;
  private readonly scan: Slider;
  private readonly colour: HTMLInputElement;
  private readonly hex: HTMLInputElement;
  private readonly resets = new Map<ResetGroup, HTMLButtonElement>();
  private readonly more: Disclosure;

  constructor(a: StylePanelActions) {
    const slider = (
      label: string,
      min: number,
      max: number,
      onInput: (v: number) => void,
      hint?: (v: number) => string,
      step = 1,
    ): Slider =>
      new Slider({
        label,
        min,
        max,
        step,
        numberLabel: t('st.number', { label }),
        onInput,
        ...(hint ? { hint } : {}),
      });
    const reset = (group: ResetGroup, title: string): HTMLButtonElement => {
      const b = resetButton(title, () => a.reset(group));
      this.resets.set(group, b);
      return b;
    };

    this.palette = new Swatches(
      PALETTES.map((p) => ({
        value: p,
        label: t(`st.pal.${p}`),
        gradient: swatchGradient(p),
      })),
      t('st.palette'),
      (palette) => a.change({ palette }),
    );
    this.density = new Segmented(
      DENSITIES.map((d): SegItem<'low' | 'medium' | 'high'> => ({
        value: d,
        label: t(`st.density.${d}`),
      })),
      t('st.density'),
      (density) => a.change({ density }),
    );
    this.cols = slider(
      t('st.cols'),
      COLS_MIN,
      COLS_MAX,
      (density) => a.change({ density }),
      (v) => {
        const g = gridFor(v, this.frame);
        return `${g.width} × ${plural(g.height, 'symbol')}`;
      },
    );
    this.charset = new Segmented(
      CHARSET_IDS.map((c) => ({ value: c, label: t(`st.cs.${c}`) })),
      t('st.charset'),
      (charset) => a.change({ charset }),
    );
    this.weight = new Segmented<number>(
      WEIGHTS.map((w) => ({ value: w, label: t(`st.w.${w}`) })),
      t('st.weight'),
      (weight) => a.change({ weight: weight as StyleSettings['weight'] }),
    );
    this.fx = slider(
      t('st.fx.amount'),
      0,
      100,
      (fx) => a.change({ fx }),
      (v) => (v === 0 ? t('st.fx.zero') : ''),
    );
    this.detail = slider(t('st.detail'), 0, 100, (detail) => a.change({ detail }));
    this.shoulder = slider(t('st.shoulder'), 0, 100, (shoulder) => a.change({ shoulder }));
    this.dither = slider(t('st.dither'), 0, 100, (dither) => a.change({ dither }));
    this.gamma = slider(
      t('st.gamma'),
      50,
      250,
      (gamma) => a.change({ gamma }),
      (v) => formatDecimal(v / 100, 2),
      5,
    );
    this.tear = slider(t('st.tear'), 0, 100, (tear) => a.change({ tear }));
    this.split = slider(t('st.split'), 0, 100, (split) => a.change({ split }));
    this.scan = slider(t('st.scan'), 0, 100, (scan) => a.change({ scan }));

    const colourId = nextId('bg');
    this.colour = el('input', {
      id: colourId,
      type: 'color',
      'aria-label': t('st.background.title'),
    });
    this.hex = el('input', {
      type: 'text',
      class: 'hex',
      maxlength: 7,
      spellcheck: false,
      autocomplete: 'off',
      'aria-label': t('st.background'),
    });
    this.colour.addEventListener('input', () => a.change({ background: this.colour.value }));
    this.hex.addEventListener('input', () => {
      const v = this.hex.value.trim();
      const text = v.startsWith('#') ? v : `#${v}`;
      if (isHex(text)) a.change({ background: text.toLowerCase() });
    });
    this.hex.addEventListener('change', () => {
      this.hex.value = this.colour.value;
    });
    const bgRow = el(
      'div',
      { class: 'bgrow' },
      el('label', { for: colourId }, t('st.background')),
      this.colour,
      this.hex,
    );

    this.more = new Disclosure(t('st.more'), t('st.moreLess'));
    this.more.body.append(
      titleRow(t('st.reset.fine'), reset('fine', t('st.reset.fine'))),
      this.detail.root,
      this.shoulder.root,
      this.dither.root,
      this.gamma.root,
      bgRow,
      el('h3', {}, t('st.fx')),
      this.tear.root,
      this.split.root,
      this.scan.root,
    );
    // The disclosure's own title row is a heading with a reset; the first h3 row reads as the group.
    this.scroll.append(
      titleRow(t('st.palette'), reset('look', t('st.reset.look'))),
      this.palette.root,
      el('h3', {}, t('st.density')),
      this.density.root,
      this.cols.root,
      el('h3', {}, t('st.charset')),
      this.charset.root,
      el('h3', {}, t('st.weight')),
      this.weight.root,
      titleRow(t('st.fx'), reset('fx', t('st.reset.fx'))),
      this.fx.root,
      this.more.button,
      this.more.region,
    );
    this.root.append(el('h2', { id: 'st-title' }, t('st.title')), this.scroll);
  }

  render(m: StylePanelModel): void {
    const { settings: s, locked } = m;
    this.frame = m.frame;
    this.scroll.inert = locked;
    const fine = effectiveFine(s);
    this.palette.set(s.palette, locked);
    this.density.set(densityOf(s, m.frame), locked);
    this.cols.set(effectiveCols(s, m.frame), locked);
    this.charset.set(s.charset, locked);
    this.weight.set(s.weight, locked);
    this.fx.set(s.fx, locked);
    this.detail.set(fine.detail, locked);
    this.shoulder.set(fine.shoulder, locked);
    this.dither.set(fine.dither, locked);
    this.gamma.set(fine.gamma, locked);
    this.tear.set(s.tear, locked || s.fx === 0);
    this.split.set(s.split, locked || s.fx === 0);
    this.scan.set(s.scan, locked || s.fx === 0);
    if (this.colour.value !== s.background) this.colour.value = s.background;
    if (document.activeElement !== this.hex && this.hex.value !== s.background) {
      this.hex.value = s.background;
    }
    for (const [group, b] of this.resets) {
      const changed = groupChanged(s, group);
      b.disabled = !changed || locked;
    }
  }
}
