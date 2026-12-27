/** The "Стиль" panel: the look of the ASCII picture. Every change reaches the preview at once. */
import { t, type CopyKey } from '../../copy';
import { el, setAttr } from '../dom';
import { ColorPopover, type PickerRequest } from '../library/color-popover';
import { ColourControls } from '../library/colour-controls';
import { Disclosure, Segmented, Slider, nextId, resetButton, type SegItem } from './controls';
import {
  CHARSET_IDS,
  COLS_MAX,
  COLS_MIN,
  DEFAULT_STYLE_SETTINGS,
  DENSITIES,
  WEIGHTS,
  densityOf,
  effectiveCols,
  effectiveFine,
  gridFor,
  groupChanged,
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

const hint = (key: CopyKey): HTMLElement => el('p', { class: 'hint' }, t(key));

/** A group of options under its name, with the line that says what it does. */
function group(title: CopyKey, note: CopyKey, control: HTMLElement): HTMLElement[] {
  const line = hint(note);
  line.id = nextId('st-hint');
  setAttr(control, 'aria-describedby', line.id);
  return [el('h3', {}, t(title)), line, control];
}

/** The one thing the converter's colours belong to: the file on show. */
const OWNER = 'converter';

export class StylePanel {
  readonly root = el('section', { class: 'sec', 'aria-labelledby': 'st-title' });
  /** The part that is locked as one (dimmed and inert). */
  readonly scroll = el('div', { class: 'style-scroll' });
  private frame: Dims = { width: 16, height: 9 };
  private readonly picker = new ColorPopover((anchor) =>
    // The swatch row goes to the top, so the popover hangs under it with the picture uncovered.
    (anchor.closest('.four, .bgrow') ?? anchor).scrollIntoView({ block: 'start' }),
  );
  private readonly colours: ColourControls;
  /** The background of every palette but the user's own, which has it among its tones. */
  private readonly background = el('div', { class: 'collapse' });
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
  private readonly swatch = el('button', { type: 'button', class: 'swatch' });
  private backgroundValue = DEFAULT_STYLE_SETTINGS.background;
  /** Why the three glitch sliders are dimmed. */
  private readonly fxOff = el('div', { class: 'collapse' });
  private readonly resets = new Map<ResetGroup, HTMLButtonElement>();
  private readonly more: Disclosure;

  constructor(private readonly a: StylePanelActions) {
    const slider = (
      name: CopyKey,
      min: number,
      max: number,
      onInput: (v: number) => void,
      value?: (v: number) => string,
      step = 1,
    ): Slider => {
      const label = t(name);
      return new Slider({
        label,
        min,
        max,
        step,
        numberLabel: t('st.number', { label }),
        onInput,
        ...(value ? { hint: value } : {}),
      });
    };
    const described = (name: CopyKey, onInput: (v: number) => void, max = 100): Slider =>
      new Slider({
        label: t(name),
        min: 0,
        max,
        numberLabel: t('st.number', { label: t(name) }),
        note: t(`${name}.hint` as CopyKey),
        onInput,
      });
    const reset = (group: ResetGroup, title: string): HTMLButtonElement => {
      const b = resetButton(title, () => a.reset(group));
      this.resets.set(group, b);
      return b;
    };

    this.colours = new ColourControls(this.picker, (_, patch) => a.change(patch));
    this.density = new Segmented(
      DENSITIES.map((d): SegItem<'low' | 'medium' | 'high'> => ({
        value: d,
        label: t(`st.density.${d}`),
      })),
      t('st.density'),
      (density) => a.change({ density }),
    );
    this.cols = slider(
      'st.cols',
      COLS_MIN,
      COLS_MAX,
      (density) => a.change({ density }),
      (v) => {
        const g = gridFor(v, this.frame);
        return t('st.grid', { cols: g.width, rows: g.height });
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
    this.fx = new Slider({
      label: t('st.fx.amount'),
      min: 0,
      max: 100,
      numberLabel: t('st.number', { label: t('st.fx.amount') }),
      note: t('st.fx.hint'),
      hint: (v) => (v === 0 ? t('st.fx.zero') : ''),
      onInput: (fx) => a.change({ fx }),
    });
    this.detail = described('st.detail', (detail) => a.change({ detail }));
    this.shoulder = described('st.shoulder', (shoulder) => a.change({ shoulder }));
    this.dither = described('st.dither', (dither) => a.change({ dither }));
    this.gamma = new Slider({
      label: t('st.gamma'),
      min: 50,
      max: 250,
      step: 5,
      numberLabel: t('st.number', { label: t('st.gamma') }),
      note: t('st.gamma.hint'),
      onInput: (gamma) => a.change({ gamma }),
    });
    this.tear = described('st.tear', (tear) => a.change({ tear }));
    this.split = described('st.split', (split) => a.change({ split }));
    this.scan = described('st.scan', (scan) => a.change({ scan }));

    this.picker.attach(this.swatch, () => this.backgroundRequest());
    const bgRow = el(
      'div',
      { class: 'bgrow' },
      el(
        'div',
        { class: 'bgname' },
        el('span', {}, t('st.background')),
        hint('st.background.hint'),
      ),
      this.swatch,
    );
    this.background.append(el('div', { class: 'collapse-in' }, bgRow));

    this.more = new Disclosure(t('st.more'), t('st.moreLess'));
    this.more.body.append(
      titleRow(t('st.more'), reset('fine', t('st.reset.fine'))),
      this.detail.root,
      this.shoulder.root,
      this.dither.root,
      this.gamma.root,
      this.background,
      el('h3', {}, t('st.fx')),
      this.fxOff,
      this.tear.root,
      this.split.root,
      this.scan.root,
    );
    this.fxOff.append(el('div', { class: 'collapse-in' }, hint('st.fx.needed')));
    // The disclosure's own title row is a heading with a reset; the first h3 row reads as the group.
    this.scroll.append(
      titleRow(t('st.palette'), reset('look', t('st.reset.look'))),
      this.colours.root,
      ...group('st.density', 'st.density.hint', this.density.root),
      this.cols.root,
      ...group('st.charset', 'st.charset.hint', this.charset.root),
      ...group('st.weight', 'st.weight.hint', this.weight.root),
      titleRow(t('st.fx'), reset('fx', t('st.reset.fx'))),
      this.fx.root,
      this.more.button,
      this.more.region,
    );
    // The picker stays outside the part that locks, in the top layer when it is open.
    this.root.append(el('h2', { id: 'st-title' }, t('st.title')), this.scroll, this.picker.root);
  }

  private backgroundRequest(): PickerRequest {
    const before = this.backgroundValue;
    const set = (background: string): void => this.a.change({ background });
    return {
      owner: OWNER,
      title: t('st.background'),
      value: before,
      set,
      reset: { label: t('common.reset'), run: () => set(DEFAULT_STYLE_SETTINGS.background) },
      restore: () => set(before),
    };
  }

  render(m: StylePanelModel): void {
    const { settings: s, locked } = m;
    this.frame = m.frame;
    this.scroll.inert = locked;
    const fine = effectiveFine(s);
    this.picker.keepFor(locked ? null : OWNER);
    this.colours.render(OWNER, s, locked);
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
    const ownBackground = s.palette === 'custom';
    this.background.toggleAttribute('data-open', !ownBackground);
    this.background.inert = ownBackground;
    this.fxOff.toggleAttribute('data-open', s.fx === 0);
    this.fxOff.inert = s.fx !== 0;
    this.backgroundValue = s.background;
    this.swatch.disabled = locked;
    this.swatch.style.background = s.background;
    const name = `${t('st.background.title')} · ${s.background.toUpperCase()}`;
    this.swatch.title = name;
    setAttr(this.swatch, 'aria-label', name);
    this.picker.refresh(this.swatch, this.backgroundRequest());
    for (const [group, b] of this.resets) {
      const changed = groupChanged(s, group);
      b.disabled = !changed || locked;
    }
  }
}
