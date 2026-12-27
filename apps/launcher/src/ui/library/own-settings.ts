/**
 * The settings of an own photo or video in the panel: palette, detail, symbols / weight / fit,
 * the video's sound, the reaction strength and the link editor behind "Advanced".
 */
import { plural, t } from '../../copy';
import type { ThemeItem } from '../../model/library';
import { DEFAULT_OWN_STYLE, STRENGTH_RANGE, clampVolume, type OwnStyle } from '../../model/own';
import type { ReactionLink, SourceValues } from '../../model/reactions';
import { rowState } from '../../model/settings-model';
import type { AppState } from '../../model/state';
import { readSwitches } from '../../model/switches';
import { Disclosure, Slider, resetButton } from '../converter/controls';
import { CHARSET_IDS, COLS_MAX, COLS_MIN, WEIGHTS, gridFor } from '../converter/style-model';
import { el, setText } from '../dom';
import { icon } from '../icons';
import { LinksEditor } from '../links-editor';
import type { ColorPopover } from './color-popover';
import { ColourControls } from './colour-controls';
import type { ReactionsActions } from './reactions';

export interface OwnActions {
  setOwnStyle(id: string, patch: Partial<OwnStyle>): void;
  setOwnLinks(id: string, links: ReactionLink[]): void;
}

const FITS = ['cover', 'contain'] as const;

function select<T extends string | number>(
  label: string,
  options: readonly { value: T; text: string }[],
  change: (value: T) => void,
): { root: HTMLElement; set(value: T): void } {
  const control = el('select', { 'aria-label': label });
  for (const o of options) control.append(el('option', { value: o.value }, o.text));
  control.addEventListener('change', () => {
    const picked = options.find((o) => String(o.value) === control.value);
    if (picked) change(picked.value);
  });
  return {
    root: el('label', { class: 'field' }, el('span', {}, label), control),
    set: (value) => {
      control.value = String(value);
    },
  };
}

export class OwnSettings {
  /** Palette and detail. */
  readonly look = el('div', { class: 'own-look' });
  /** Only for a video that really has sound. */
  readonly sound = el('section', { class: 'sec own-sound' });
  /** Strength and "Advanced: your own links", for the end of the reactions section. */
  readonly links = el('div', { class: 'own-advanced' });
  private itemId: string | null = null;
  private readonly colours: ColourControls;
  private readonly density: Slider;
  private readonly charset;
  private readonly weight;
  private readonly fit;
  private readonly more: Disclosure;
  private readonly soundSwitch = el('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': 'false',
    'aria-label': t('own.sound'),
  });
  private readonly volume: Slider;
  private readonly volumeWrap = el('div', { class: 'collapse' });
  private readonly strength: Slider;
  private readonly strengthReset: HTMLButtonElement;
  /** How many links no switch owns: said while the editor is closed. */
  private readonly customCount = el('p', { class: 'hint disc-note', hidden: true });
  private custom = 0;
  private readonly linksDisclosure: Disclosure;
  private readonly editor: LinksEditor;
  private frame = 0;
  private watching = false;
  private paused = false;

  constructor(
    actions: OwnActions & Pick<ReactionsActions, 'toggleReaction'>,
    private readonly sources: () => Readonly<SourceValues> | null,
    picker: ColorPopover,
  ) {
    const change = (patch: Partial<OwnStyle>): void => {
      if (this.itemId) actions.setOwnStyle(this.itemId, patch);
    };
    this.colours = new ColourControls(picker, (id, patch) => actions.setOwnStyle(id, patch));

    this.density = new Slider({
      label: t('st.density'),
      min: COLS_MIN,
      max: COLS_MAX,
      step: 4,
      hint: (cols) => {
        const g = gridFor(cols, { width: 16, height: 9 });
        return `${g.width} × ${g.height}`;
      },
      numberLabel: t('st.density'),
      onInput: (cols) => change({ cols }),
    });
    this.charset = select(
      t('st.charset'),
      CHARSET_IDS.map((c) => ({ value: c, text: t(`st.cs.${c}`) })),
      (charset) => change({ charset }),
    );
    this.weight = select(
      t('st.weight'),
      WEIGHTS.map((w) => ({ value: w, text: t(`st.w.${w}`) })),
      (weight) => change({ weight }),
    );
    this.fit = select(
      t('own.fit'),
      FITS.map((f) => ({ value: f, text: t(`own.fit.${f}`) })),
      (fit) => change({ fit }),
    );
    this.more = new Disclosure(t('own.more'), t('own.more'));
    this.more.body.append(this.charset.root, this.weight.root, this.fit.root);
    this.look.append(
      el(
        'section',
        { class: 'sec' },
        el('header', {}, el('h2', {}, t('st.palette'))),
        this.colours.root,
      ),
      el('section', { class: 'sec' }, this.density.root, this.more.button, this.more.region),
    );

    this.soundSwitch.addEventListener('click', () =>
      change({ sound: this.soundSwitch.getAttribute('aria-checked') !== 'true' }),
    );
    this.volume = new Slider({
      label: t('own.volume'),
      min: 0,
      max: 100,
      numberLabel: t('own.volume.number'),
      onInput: (v) => change({ volume: clampVolume(v) }),
    });
    this.volume.root.classList.add('indent');
    this.volumeWrap.append(el('div', { class: 'collapse-in' }, this.volume.root));
    this.sound.append(
      el(
        'div',
        { class: 'row' },
        icon('play'),
        el(
          'div',
          { class: 'lbl' },
          el('span', {}, t('own.sound')),
          el('small', {}, t('own.sound.hint')),
        ),
        this.soundSwitch,
      ),
      this.volumeWrap,
    );

    this.strength = new Slider({
      label: t('rs.strength'),
      ...STRENGTH_RANGE,
      numberLabel: t('rs.strength'),
      onInput: (strength) => change({ strength }),
    });
    this.strengthReset = resetButton(t('rs.strength.reset'), () =>
      change({ strength: DEFAULT_OWN_STYLE.strength }),
    );
    this.editor = new LinksEditor({
      change: (links) => {
        if (this.itemId) actions.setOwnLinks(this.itemId, links);
      },
      enable: (row) => actions.toggleReaction(row),
    });
    this.linksDisclosure = new Disclosure(t('lk.advanced'), t('lk.advanced'), () => {
      this.renderCustom();
      this.meters();
    });
    this.linksDisclosure.body.append(this.editor.root);
    this.links.append(
      el('div', { class: 'tune' }, this.strength.root, this.strengthReset),
      this.linksDisclosure.button,
      this.customCount,
      this.linksDisclosure.region,
    );
  }

  private get editorOpen(): boolean {
    return this.linksDisclosure.button.getAttribute('aria-expanded') === 'true';
  }

  private renderCustom(): void {
    this.customCount.hidden = this.editorOpen || this.custom === 0;
    setText(this.customCount, t('rs.more', { links: plural(this.custom, 'customLink') }));
  }

  render(s: AppState, item: ThemeItem | null): void {
    // A code theme has no picture to restyle and no links.
    const own = item?.own?.code === undefined ? item?.own : undefined;
    this.look.hidden = !own;
    this.links.hidden = !own;
    this.sound.hidden = !own || !own.hasAudio;
    if (!item || !own) {
      this.itemId = null;
      this.watching = false;
      this.meters();
      return;
    }
    this.itemId = item.id;
    const st = own.style;
    this.colours.render(item.id, st);
    this.density.set(st.cols);
    this.charset.set(st.charset);
    this.weight.set(st.weight);
    this.fit.set(st.fit);
    this.soundSwitch.setAttribute('aria-checked', String(st.sound));
    this.volume.set(st.volume);
    this.volumeWrap.toggleAttribute('data-open', st.sound);
    this.volumeWrap.inert = !st.sound;
    this.strength.set(st.strength);
    this.strengthReset.disabled = st.strength === DEFAULT_OWN_STYLE.strength;
    this.custom = readSwitches(own.links).custom.length;
    this.renderCustom();
    this.editor.render(item.id, own.links, (row) => rowState(s.settings, row, item.id).checked);
    this.watching = !own.missing && !s.clean && s.tab === 'library';
    this.meters();
  }

  /** The panel is not looked at (the page is paused): the meters stop. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    this.meters();
  }

  /** One requestAnimationFrame loop while the links are open on screen; stopped otherwise. */
  private meters(): void {
    const on = this.watching && !this.paused && this.editorOpen;
    if (!on) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      return;
    }
    if (this.frame) return;
    const tick = (): void => {
      this.editor.meter(this.sources());
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
}
