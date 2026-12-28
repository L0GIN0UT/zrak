import { createThemeRunner, runScript, type ThemeRunner } from './runner';
import { BLACKHOLE_SCRIPTS, blackholeTheme } from './blackhole';
import { EYE_SCRIPTS, eyeTheme } from './eye';
import { EYE_PHOTO_SCRIPTS, eyePhotoTheme } from './eye-photo';
import { EYEWALL_SCRIPTS, eyewallTheme } from './eyewall';
import { RAIN_SCRIPTS, rainTheme } from './rain';
import { SIGNAL_SCRIPTS, signalTheme } from './signal';
import { SKULL_SCRIPTS, skullTheme } from './skull';
import { STATUE_SCRIPTS, statueTheme } from './statue';
import { SERPENT_SCRIPTS, serpentTheme } from './serpent';
import { SWARM_SCRIPTS, swarmTheme } from './swarm';
import type { InputScript, ThemeDefinition } from './types';

/** A theme with its named scripts and a state-erased runner factory, for hosts that list themes. */
export interface ThemeEntry {
  readonly theme: Omit<ThemeDefinition<unknown>, 'create' | 'update' | 'render' | 'describe'>;
  readonly scripts: Readonly<Record<string, InputScript>>;
  createRunner(seed: number): ThemeRunner<unknown>;
  /** Deterministic mode: the state at `untilTime` for a scripted input (see `runScript`). */
  runScript(seed: number, script: InputScript, untilTime: number): ThemeRunner<unknown>;
}

function entry<S>(
  theme: ThemeDefinition<S>,
  scripts: Readonly<Record<string, InputScript>>,
): ThemeEntry {
  return {
    theme,
    scripts,
    createRunner: (seed) => createThemeRunner(theme, seed),
    runScript: (seed, script, untilTime) => runScript(theme, seed, script, untilTime),
  };
}

export const THEMES: Readonly<Record<string, ThemeEntry>> = Object.freeze({
  eye: entry(eyeTheme, EYE_SCRIPTS),
  'eye-photo': entry(eyePhotoTheme, EYE_PHOTO_SCRIPTS),
  signal: entry(signalTheme, SIGNAL_SCRIPTS),
  rain: entry(rainTheme, RAIN_SCRIPTS),
  swarm: entry(swarmTheme, SWARM_SCRIPTS),
  statue: entry(statueTheme, STATUE_SCRIPTS),
  skull: entry(skullTheme, SKULL_SCRIPTS),
  blackhole: entry(blackholeTheme, BLACKHOLE_SCRIPTS),
  serpent: entry(serpentTheme, SERPENT_SCRIPTS),
  eyewall: entry(eyewallTheme, EYEWALL_SCRIPTS),
});
