import { t, type CopyKey } from './copy';
import { parseBackendError } from './convert/spec';
import { asSetupErrorCode } from './model/setup';

/** The sentence for a code the shell rejected with (a `setup-` prefix, set by the picker, is dropped). */
export function setupErrorText(raw: unknown): string {
  const e = parseBackendError(raw);
  const code = asSetupErrorCode(e.code.replace(/^setup-/, ''));
  return t(`setup.err.${code}` as CopyKey);
}
