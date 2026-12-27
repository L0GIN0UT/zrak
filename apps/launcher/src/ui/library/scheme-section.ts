/** "Scheme colour" of a built-in theme: the swatch, the ready sets and the four tones. */
import type { SchemePresetId } from '@asci/themes';
import { t } from '../../copy';
import {
  matchingPreset,
  presetChoice,
  schemeSupported,
  shownColors,
  withTone,
  type SchemeChoice,
  type SchemeChoices,
  type SchemeTone,
} from '../../model/scheme';
import type { AppState } from '../../model/state';
import { Disclosure } from '../converter/controls';
import { el, setAttr } from '../dom';
import { icon } from '../icons';
import type { ColorPopover, PickerRequest } from './color-popover';
import { SchemeSets } from './scheme-sets';

/** The order of the four swatches: dark to light, the background last. */
const SHOWN_TONES: readonly SchemeTone[] = ['shadows', 'main', 'highlights', 'background'];

export interface SchemeActions {
  /** Null returns the theme to its own colours. */
  setScheme(id: string, choice: SchemeChoice | null): void;
}

export class SchemeSection {
  readonly root = el('section', { class: 'sec scheme' });
  private readonly swatch = el('button', { type: 'button', class: 'swatch' }, icon('pencil'));
  private readonly sets = new SchemeSets((id) => this.pickSet(id));
  private readonly tones = new Map<SchemeTone, HTMLButtonElement>();
  private readonly reset = el(
    'button',
    { type: 'button', class: 'btn small quiet' },
    icon('refresh'),
    t('sch.designed'),
  );
  private itemId: string | null = null;
  private choices: SchemeChoices = {};

  constructor(
    private readonly actions: SchemeActions,
    private readonly picker: ColorPopover,
  ) {
    const four = el('div', { class: 'four' });
    for (const tone of SHOWN_TONES) {
      const b = el('button', { type: 'button', class: 'sw4' });
      b.append(el('i', { 'aria-hidden': 'true' }), el('span', {}, t(`sch.tone.${tone}`)));
      picker.attach(b, () => this.request(tone));
      this.tones.set(tone, b);
      four.append(b);
    }
    picker.attach(this.swatch, () => this.request('main'));
    const more = new Disclosure(t('sch.more'), t('sch.more'));
    this.reset.addEventListener('click', () => this.write(null));
    more.body.append(four, this.reset);
    this.root.append(
      el('header', {}, el('h2', {}, t('sch.title')), el('span', { class: 'num' }, t('sch.note'))),
      el('div', { class: 'scheme-row' }, this.swatch, this.sets.root),
      more.button,
      more.region,
    );
  }

  private write(choice: SchemeChoice | null): void {
    if (this.itemId) this.actions.setScheme(this.itemId, choice);
  }

  private pickSet(id: SchemePresetId): void {
    this.write(presetChoice(id));
  }

  private request(tone: SchemeTone): PickerRequest | null {
    const id = this.itemId;
    if (!id) return null;
    const before = this.choices[id] ?? null;
    const set = (value: string | null): void =>
      this.actions.setScheme(id, withTone(this.choices[id], tone, value));
    const main = tone === 'main';
    return {
      owner: id,
      title: t(main ? 'sch.title' : `sch.tone.${tone}`),
      value: shownColors(this.choices, id)[tone],
      set,
      reset: main
        ? { label: t('sch.designed'), run: () => this.actions.setScheme(id, null) }
        : { label: t('common.reset'), run: () => set(null) },
      restore: () => this.actions.setScheme(id, before),
      ...(main
        ? {
            presets: {
              active: matchingPreset(this.choices[id]),
              pick: (preset: SchemePresetId) => this.actions.setScheme(id, presetChoice(preset)),
            },
          }
        : {}),
    };
  }

  render(s: AppState): void {
    const id = s.selectedId;
    this.itemId = id !== null && schemeSupported(id) ? id : null;
    this.root.hidden = this.itemId === null;
    if (this.itemId === null) return;
    this.choices = s.settings.themeSchemes;
    const shown = shownColors(this.choices, this.itemId);
    this.swatch.style.background = shown.main;
    setAttr(this.swatch, 'aria-label', t('sch.swatch', { hex: shown.main.toUpperCase() }));
    this.swatch.title = t('sch.swatch', { hex: shown.main.toUpperCase() });
    this.sets.set(matchingPreset(this.choices[this.itemId]));
    this.reset.disabled = this.choices[this.itemId] === undefined;
    for (const [tone, b] of this.tones) {
      (b.firstElementChild as HTMLElement).style.background = shown[tone];
      b.title = `${t(`sch.tone.${tone}`)} ${shown[tone].toUpperCase()}`;
    }
    for (const [tone, b] of [['main', this.swatch] as const, ...this.tones]) {
      const request = this.request(tone);
      if (request) this.picker.refresh(b, request);
    }
  }
}
