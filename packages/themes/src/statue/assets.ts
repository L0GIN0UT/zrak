import { decodeHead, type HeadModel } from '../head3d/model';
import { HEAD_B64, HEAD_COUNT, HEAD_META } from './assets.generated';

let cached: HeadModel | null = null;

/** The decoded point cloud of the statue (built on first use and shared; never written to). */
export function statueModel(): HeadModel {
  cached ??= decodeHead(HEAD_COUNT, HEAD_META, HEAD_B64);
  return cached;
}
