import type { ThemeDefinition, ThemeReaction } from '../types';
import * as K from '../eye/constants';
import { EYE_CHARSET } from '../eye/tables';
import { HEAD_STEP, type HeadConfig } from './config';
import { formatHead, renderHead, warmUp } from './render';
import { createHead, updateHead, type HeadState } from './state';

/** A 3D head theme: the shared state machine and point-cloud renderer with the subject's model. */
export function createHeadTheme(
  id: string,
  name: string,
  reacts: readonly ThemeReaction[],
  cfg: HeadConfig,
): ThemeDefinition<HeadState> {
  return {
    id,
    name,
    reacts,
    grid: K.GRID,
    charset: EYE_CHARSET,
    fontWeight: K.FONT_WEIGHT,
    background: K.BACKGROUND_RGB,
    cellAspect: K.CELL_ASPECT,
    step: HEAD_STEP,
    create: (seed) => {
      const s = createHead(cfg, seed);
      warmUp(s);
      return s;
    },
    update: updateHead,
    render: renderHead,
    describe: formatHead,
  };
}
