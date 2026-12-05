import type { ThemeDefinition } from '../types';
import * as C from './constants';
import { renderSignal } from './render';
import { createSignal, formatSignalReadout, updateSignal, type SignalState } from './state';
import { SIGNAL_CHARSET } from './tables';

export { SIGNAL_SCRIPTS } from './scripts';
export { SONG_LENGTH, songBands } from './song';
export { bandsLevel } from './audio';
export { SIGNAL_CHARSET } from './tables';
export type { SignalState } from './state';
export * as SignalConstants from './constants';

/**
 * Signal: an audio-reactive instrument panel. A real spectrum analyser (32 bars, peak caps, reflection,
 * frequency scale) whose bars emit a heat map: every column of heat is born at its bar's tip and rises
 * to the top of the frame, cooling as it goes (x = frequency, y = time). A faint fog lives only at the
 * cool end, so silence is never empty. Beats punch the low bars and send heat up; clicks send a shock line across both panels; the pointer carries a soft lens of extra brightness; typing speeds the fog up.
 */
export const signalTheme: ThemeDefinition<SignalState> = {
  id: 'signal',
  name: 'Signal',
  reacts: ['pointer', 'click', 'audio', 'typing', 'time', 'load'],
  grid: C.GRID,
  charset: SIGNAL_CHARSET,
  fontWeight: C.FONT_WEIGHT,
  background: C.BACKGROUND_RGB,
  cellAspect: C.CELL_ASPECT,
  step: C.STEP,
  create: createSignal,
  update: updateSignal,
  render: renderSignal,
  describe: formatSignalReadout,
};
