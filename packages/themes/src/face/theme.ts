import type { ThemeDefinition } from '../types';
import * as K from '../eye/constants';
import { EYE_CHARSET } from '../eye/tables';
import type { FaceConfig } from './config';
import { FACE_STEP } from './config';
import { formatFace, renderFace } from './render';
import { createFace, updateFace, type FaceState } from './state';

/** A head theme: the shared state machine and renderer with the subject's layers and tuning. */
export function createFaceTheme(
  id: string,
  name: string,
  cfg: FaceConfig,
): ThemeDefinition<FaceState> {
  return {
    id,
    name,
    reacts: ['pointer', 'click', 'audio', 'typing'],
    grid: K.GRID,
    charset: EYE_CHARSET,
    fontWeight: K.FONT_WEIGHT,
    background: K.BACKGROUND_RGB,
    cellAspect: K.CELL_ASPECT,
    step: FACE_STEP,
    create: (seed) => createFace(cfg, seed),
    update: updateFace,
    render: renderFace,
    describe: formatFace,
  };
}
