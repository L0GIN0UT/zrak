/**
 * The colour controls of a picture, the same in the own-file panel and in the converter: the palette
 * swatches, hue and saturation for the file's own colours, the four tones for the user's palette.
 */
import { t } from '../../copy';
import { contrast } from '../../model/color';
import { Slider, Swatches, resetButton } from '../converter/controls';
import {
  CUSTOM_TONES,
  DEFAULT_CUSTOM_COLORS,
  DEFAULT_STYLE_SETTINGS,
  HUE_RANGE,
  PALETTE_CHOICES,
  SATURATION_RANGE,
  swatchGradient,
  type ColourSettings,
  type CustomColors,
  type CustomTone,
  type PaletteChoice,
} from '../converter/style-model';
import { el } from '../dom';
import type { ColorPopover, PickerRequest } from './color-popover';

/** Below this contrast with the background the sparse glyphs of the dark tone vanish. */
const DARK_MIN_CONTRAST = 1.5;

const customGradient = ({ dark, mid, light }: CustomColors): string =>
  `linear-gradient(90deg, ${dark}, ${mid}, ${light})`;

/** The background is called the same wherever it is set. */
const toneLabel = (tone: CustomTone): string =>
  t(tone === 'background' ? 'st.background' : `own.tone.${tone}`);

export class ColourControls {
  readonly root = el('div', { class: 'colour-controls' });
  private readonly palette: Swatches<PaletteChoice>;
  /** "File colours": hue and saturation. */
  private readonly source = el('div', { class: 'collapse' });
  private readonly hue: Slider;
  private readonly saturation: Slider;
  private readonly hueReset: HTMLButtonElement;
  private readonly saturationReset: HTMLButtonElement;
  /** "Custom": the four colour swatches. */
  private readonly custom = el('div', { class: 'collapse' });
  private readonly tones = new Map<CustomTone, HTMLButtonElement>();
  private readonly dim = el('div', { class: 'collapse' });
  private value: ColourSettings = DEFAULT_STYLE_SETTINGS;
  private owner: string | null = null;

  constructor(
    private readonly picker: ColorPopover,
    private readonly change: (owner: string, patch: Partial<ColourSettings>) => void,
  ) {
    const patch = (next: Partial<ColourSettings>): void => {
      if (this.owner !== null) change(this.owner, next);
    };
    this.palette = new Swatches(
      PALETTE_CHOICES.map((p) => ({
        value: p,
        label: t(`st.pal.${p}`),
        gradient: p === 'custom' ? customGradient(DEFAULT_CUSTOM_COLORS) : swatchGradient(p),
      })),
      t('st.palette'),
      (palette) => patch({ palette }),
    );
    const tune = (
      label: string,
      range: { min: number; max: number },
      key: 'hue' | 'saturation',
      reset: string,
    ): [Slider, HTMLButtonElement, HTMLElement] => {
      const slider = new Slider({
        label,
        ...range,
        numberLabel: label,
        onInput: (v) => patch({ [key]: v }),
      });
      const button = resetButton(reset, () => patch({ [key]: DEFAULT_STYLE_SETTINGS[key] }));
      return [slider, button, el('div', { class: 'tune' }, slider.root, button)];
    };
    const [hue, hueReset, hueRow] = tune(t('own.hue'), HUE_RANGE, 'hue', t('own.hue.reset'));
    const [sat, satReset, satRow] = tune(
      t('own.saturation'),
      SATURATION_RANGE,
      'saturation',
      t('own.saturation.reset'),
    );
    this.hue = hue;
    this.hueReset = hueReset;
    this.saturation = sat;
    this.saturationReset = satReset;
    this.source.append(el('div', { class: 'collapse-in' }, hueRow, satRow));
    const four = el('div', { class: 'four' });
    for (const tone of CUSTOM_TONES) {
      const b = el('button', { type: 'button', class: 'sw4' });
      b.append(el('i', { 'aria-hidden': 'true' }), el('span', {}, toneLabel(tone)));
      picker.attach(b, () => this.request(tone));
      this.tones.set(tone, b);
      four.append(b);
    }
    this.dim.append(
      el(
        'div',
        { class: 'collapse-in' },
        el('p', { class: 'col-bad', role: 'status' }, t('own.dark')),
      ),
    );
    this.custom.append(el('div', { class: 'collapse-in' }, four, this.dim));
    this.root.append(this.palette.root, this.source, this.custom);
  }

  private request(tone: CustomTone): PickerRequest | null {
    const owner = this.owner;
    if (owner === null) return null;
    const before = this.value.custom;
    const set = (colour: string): void =>
      this.change(owner, { custom: { ...this.value.custom, [tone]: colour } });
    return {
      owner,
      title: toneLabel(tone),
      value: this.value.custom[tone],
      set,
      reset: { label: t('common.reset'), run: () => set(DEFAULT_CUSTOM_COLORS[tone]) },
      restore: () => this.change(owner, { custom: before }),
    };
  }

  /** `owner` is what the colours belong to (null: nothing is shown to change). */
  render(owner: string | null, value: ColourSettings, disabled = false): void {
    this.owner = owner;
    this.value = value;
    for (const [open, region] of [
      [value.palette === 'source', this.source],
      [value.palette === 'custom', this.custom],
    ] as const) {
      region.toggleAttribute('data-open', open);
      region.inert = !open;
    }
    this.palette.set(value.palette, disabled);
    this.hue.set(value.hue, disabled);
    this.saturation.set(value.saturation, disabled);
    this.hueReset.disabled = disabled || value.hue === DEFAULT_STYLE_SETTINGS.hue;
    this.saturationReset.disabled =
      disabled || value.saturation === DEFAULT_STYLE_SETTINGS.saturation;
    this.palette.setGradient('custom', customGradient(value.custom));
    const dim = contrast(value.custom.dark, value.custom.background) < DARK_MIN_CONTRAST;
    this.dim.toggleAttribute('data-open', dim);
    this.dim.inert = !dim;
    for (const [tone, b] of this.tones) {
      b.disabled = disabled;
      (b.firstElementChild as HTMLElement).style.background = value.custom[tone];
      b.title = `${toneLabel(tone)} ${value.custom[tone].toUpperCase()}`;
      const request = this.request(tone);
      if (request) this.picker.refresh(b, request);
    }
  }
}
