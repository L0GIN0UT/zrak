/** Pure formatting of the numbers and names the converter shows (units come from `copy.ts`). */
import { decimalSeparator, plural, t } from '../../copy';

/** A fixed-point number with the language's decimal separator: `0,6` or `0.6`. */
export const formatDecimal = (n: number, digits: number): string =>
  n.toFixed(digits).replace('.', decimalSeparator());
const nf = formatDecimal;

/** A value and its unit never part at a line break: the space between them does not break. */
const NB = ' ';

/** `0:04`, `1:02:14`; anything that is not a finite non-negative number is `0:00`. */
export function formatDuration(sec: number): string {
  const total = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Decimal megabytes (comma in Russian, point in English): `0,6 МБ`, `24 МБ`, `6,0 ГБ`. Unknown sizes are an empty string. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const mb = bytes / 1e6;
  if (mb >= 1000) return `${nf(mb / 1000, 1)}${NB}${t('unit.gb')}`;
  if (mb >= 10) return `${Math.round(mb)}${NB}${t('unit.mb')}`;
  return `${nf(Math.max(0.1, mb), 1)}${NB}${t('unit.mb')}`;
}

/** `≈ 24 МБ` from `24 МБ`; an unknown (empty) size stays empty. */
export function withApprox(text: string): string {
  return text ? `≈${NB}${text}` : '';
}

/** The estimate's low and high size differ this much or more: a range is the honest answer. */
export const RANGE_RATIO = 1.5;

/**
 * `30–80 МБ` (one unit for both ends) when the low and high estimate are far apart, otherwise the
 * single figure `24 МБ`. The caller adds the `≈`. Unknown sizes are an empty string.
 */
export function formatBytesRange(mid: number, low: number, high: number): string {
  if (!(Number.isFinite(low) && Number.isFinite(high)) || low <= 0 || high < low) {
    return formatBytes(mid);
  }
  if (high / low < RANGE_RATIO) return formatBytes(mid);
  const big = high >= 1e9;
  const unit = big ? t('unit.gb') : t('unit.mb');
  const scale = big ? 1e9 : 1e6;
  const num = (v: number): string => {
    const x = v / scale;
    return x >= 10 ? String(Math.round(x)) : nf(Math.max(0.1, x), 1);
  };
  const a = num(low);
  const b = num(high);
  return a === b ? formatBytes(mid) : `${a}–${b}${NB}${unit}`;
}

/** `≈ 8 с`, `≈ 3 мин`, `≈ 1 ч 12 мин` (without the sign when `approx` is false). */
export function formatEta(seconds: number, approx = true): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const sign = approx ? `≈${NB}` : '';
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${sign}${s}${NB}${t('unit.sec')}`;
  if (s < 3600) return `${sign}${Math.round(s / 60)}${NB}${t('unit.min')}`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m === 60
    ? `${sign}${h + 1}${NB}${t('unit.hour')}`
    : `${sign}${h}${NB}${t('unit.hour')} ${m}${NB}${t('unit.min')}`;
}

/** Frame size: `1920×1080` on buttons, `1920 × 1080` in labels. */
export function formatDims(width: number, height: number, spaced = false): string {
  return spaced ? `${width} × ${height}` : `${width}×${height}`;
}

/** `30 к/с`, `29,97 к/с`, `1 к/с`. */
export function formatFps(fps: number): string {
  if (!Number.isFinite(fps) || fps <= 0) return '';
  const rounded = Math.round(fps * 100) / 100;
  const text = Number.isInteger(rounded) ? String(rounded) : nf(rounded, 2).replace(/0$/, '');
  return `${text}${NB}${t('unit.fps')}`;
}

/** `1 кадр`, `450 кадров` (Intl.PluralRules through `plural`). */
export function formatFrames(n: number): string {
  return plural(n, 'frame');
}

/** Whole percent 0..100 of a progress report; never above 100, 0 for an unknown total. */
export function percentOf(frame: number, frames: number): number {
  if (!(frames > 0) || !(frame > 0)) return 0;
  return Math.min(100, Math.floor((frame / frames) * 100));
}

/**
 * Splits a file name into the part that may be cut with an ellipsis and a tail that always stays
 * (the last characters and the extension), so a 300-character name still shows how it ends.
 */
export function splitName(name: string, keep = 14): { head: string; tail: string } {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 8 ? name.slice(dot) : '';
  const stem = ext ? name.slice(0, dot) : name;
  if (stem.length <= keep + 10) return { head: stem, tail: ext };
  return { head: stem.slice(0, stem.length - keep), tail: stem.slice(-keep) + ext };
}

/** A file name without its extension (for suggesting an output name). */
export function stemOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && name.length - dot <= 8 ? name.slice(0, dot) : name;
}

/** Characters Windows does not allow in a file name, replaced; trailing dots and spaces dropped. */
export function safeFileName(name: string, max = 120): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  return cleaned.slice(0, max) || 'ascii';
}
