import { describe, expect, it } from 'vitest';
import { cellDigest, frameDigest, type GoldenFrame } from '../common/golden.testing';
import { runScript } from '../runner';
import { makeEffects, makeSurface } from '../testing';
import { EYE_SCRIPTS, eyeTheme } from './index';

/**
 * Golden frames recorded before the performance rework: the crimson eye draws exactly these cells (glyphs,
 * colours and effect levels) for every script, on two grids and several seeds, at times that include
 * blinks, click bursts, the hard click and (where it applies) the ambient glitch and the sound and
 * typing reactions. A change that is only meant to be faster must not touch a single digest.
 */
const GOLDEN: readonly GoldenFrame[] = [
  ['rest', 0.4, 168, 74, 1, 'aecbcecb6a0c9629'],
  ['rest', 1.3, 168, 74, 1, 'ff36747b1e4a1eae'],
  ['rest', 2.2, 168, 74, 1, '21fb2f667029b95d'],
  ['rest', 3.4, 168, 74, 1, 'ce454d5ae3405a14'],
  ['rest', 5.2, 168, 74, 1, '6c24482e957a3261'],
  ['rest', 6, 168, 74, 1, 'f84560e043b354a2'],
  ['rest', 6.05, 168, 74, 1, '774ff04c7b5f9a35'],
  ['rest', 0.4, 84, 37, 2, '671c078db3808e2d'],
  ['rest', 1.3, 84, 37, 2, '671c078db3808e2d'],
  ['rest', 2.2, 84, 37, 2, '2ba579e5b14e0494'],
  ['rest', 3.4, 84, 37, 2, 'db9e2f2f9d7aa6d3'],
  ['rest', 5.2, 84, 37, 2, '45e60d077154b191'],
  ['rest', 6, 84, 37, 2, '02f03231eca0084e'],
  ['rest', 6.05, 84, 37, 2, '62d688cbfc179f41'],
  ['rest', 0.4, 168, 74, 7, 'cc42c56e01c24298'],
  ['rest', 1.3, 168, 74, 7, 'aac2703bf4100771'],
  ['rest', 2.2, 168, 74, 7, '68d0622d87b83356'],
  ['rest', 6, 168, 74, 7, '5f073f33769ad009'],
  ['sweep', 0.4, 168, 74, 1, '9dcab4e74bddc2ae'],
  ['sweep', 1.3, 168, 74, 1, '0a99143e8f13a2c1'],
  ['sweep', 2.2, 168, 74, 1, 'dae9100cce4545d0'],
  ['sweep', 3.4, 168, 74, 1, 'd89310ab4f1237f2'],
  ['sweep', 5.2, 168, 74, 1, 'f47a55f9349b4d32'],
  ['sweep', 6, 168, 74, 1, '7ef67e8d83d27242'],
  ['sweep', 6.05, 168, 74, 1, '0db4b4dc73571350'],
  ['sweep', 0.4, 84, 37, 2, '5df70d6f34c49ad5'],
  ['sweep', 1.3, 84, 37, 2, 'ea0438d0ac52e94b'],
  ['sweep', 2.2, 84, 37, 2, '48734c5cc8a2e7d0'],
  ['sweep', 3.4, 84, 37, 2, 'e12bd858a8ba1fa9'],
  ['sweep', 5.2, 84, 37, 2, '306fa6b7f864e30e'],
  ['sweep', 6, 84, 37, 2, '438531bbfb815456'],
  ['sweep', 6.05, 84, 37, 2, '72eb7d524273c0fc'],
  ['sweep', 0.4, 168, 74, 7, 'b2b23c63d7520279'],
  ['sweep', 1.3, 168, 74, 7, 'af09b8aa6cf9e7e6'],
  ['sweep', 2.2, 168, 74, 7, '42629f0c77741310'],
  ['sweep', 6, 168, 74, 7, '355ea23322851663'],
  ['approach', 0.4, 168, 74, 1, 'aecbcecb6a0c9629'],
  ['approach', 1.3, 168, 74, 1, 'a88f4a29793194e0'],
  ['approach', 2.2, 168, 74, 1, '4f580494e451d20f'],
  ['approach', 3.4, 168, 74, 1, '0b8994a08e899e58'],
  ['approach', 5.2, 168, 74, 1, 'a4cabd944b075cfa'],
  ['approach', 0.4, 84, 37, 2, '671c078db3808e2d'],
  ['approach', 1.3, 84, 37, 2, 'ed23230fb7c5efc4'],
  ['approach', 2.2, 84, 37, 2, '543a222bb8035579'],
  ['approach', 3.4, 84, 37, 2, 'c5f647a2010d550b'],
  ['approach', 5.2, 84, 37, 2, '768513dafae36856'],
  ['approach', 0.4, 168, 74, 7, 'cc42c56e01c24298'],
  ['approach', 1.3, 168, 74, 7, '4dd8e73014b8adef'],
  ['approach', 2.2, 168, 74, 7, '5dc33e6b664ccbc9'],
  ['click-far', 0.4, 168, 74, 1, 'aecbcecb6a0c9629'],
  ['click-far', 1.05, 168, 74, 1, '41d54f8c945e4f92'],
  ['click-far', 1.1, 168, 74, 1, '68aa522315196786'],
  ['click-far', 1.15, 168, 74, 1, '5568990d510e0f7b'],
  ['click-far', 1.2, 168, 74, 1, '286382db51005949'],
  ['click-far', 1.3, 168, 74, 1, '3b761eda3fbc5bc2'],
  ['click-far', 2.2, 168, 74, 1, 'd35f891c2d25f657'],
  ['click-far', 3.4, 168, 74, 1, 'ce454d5ae3405a14'],
  ['click-far', 5.2, 168, 74, 1, '6c24482e957a3261'],
  ['click-far', 0.4, 84, 37, 2, '671c078db3808e2d'],
  ['click-far', 1.05, 84, 37, 2, 'be82ce98320098f5'],
  ['click-far', 1.1, 84, 37, 2, 'bc683fcc2af228a3'],
  ['click-far', 1.15, 84, 37, 2, '0df452fb8663c233'],
  ['click-far', 1.2, 84, 37, 2, 'aec49c411e60ea7a'],
  ['click-far', 1.3, 84, 37, 2, 'dfba4ff000e7e161'],
  ['click-far', 2.2, 84, 37, 2, '2ba579e5b14e0494'],
  ['click-far', 3.4, 84, 37, 2, 'db9e2f2f9d7aa6d3'],
  ['click-far', 5.2, 84, 37, 2, '45e60d077154b191'],
  ['click-far', 0.4, 168, 74, 7, 'cc42c56e01c24298'],
  ['click-far', 1.05, 168, 74, 7, '37f1bb5b08a29a04'],
  ['click-far', 1.1, 168, 74, 7, '71c3c4525c2afd3a'],
  ['click-far', 1.05, 168, 74, 7, '37f1bb5b08a29a04'],
  ['click-eye', 0.4, 168, 74, 1, 'aecbcecb6a0c9629'],
  ['click-eye', 1.3, 168, 74, 1, 'a88f4a29793194e0'],
  ['click-eye', 2.05, 168, 74, 1, '79ae601cf756396d'],
  ['click-eye', 2.15, 168, 74, 1, 'b0e9f2b5957ab3c2'],
  ['click-eye', 2.2, 168, 74, 1, '1e60eab6d335e330'],
  ['click-eye', 2.25, 168, 74, 1, 'f0980e10905d1f58'],
  ['click-eye', 3.4, 168, 74, 1, '0b8994a08e899e58'],
  ['click-eye', 5.2, 168, 74, 1, 'a4cabd944b075cfa'],
  ['click-eye', 0.4, 84, 37, 2, '671c078db3808e2d'],
  ['click-eye', 1.3, 84, 37, 2, 'ed23230fb7c5efc4'],
  ['click-eye', 2.05, 84, 37, 2, '0fea52bae5c092cb'],
  ['click-eye', 2.15, 84, 37, 2, '2c9aebe9742089b2'],
  ['click-eye', 2.2, 84, 37, 2, 'e2661554982185f9'],
  ['click-eye', 2.25, 84, 37, 2, '3954e2f1701f86b1'],
  ['click-eye', 3.4, 84, 37, 2, 'c5f647a2010d550b'],
  ['click-eye', 5.2, 84, 37, 2, '768513dafae36856'],
  ['click-eye', 0.4, 168, 74, 7, 'cc42c56e01c24298'],
  ['click-eye', 1.3, 168, 74, 7, '4dd8e73014b8adef'],
  ['click-eye', 2.05, 168, 74, 7, '6fac0e536aee42a0'],
  ['click-eye', 2.05, 168, 74, 7, '6fac0e536aee42a0'],
  ['pose-calm', 0.4, 168, 74, 1, '3b719f5ceef9b16a'],
  ['pose-calm', 1.3, 168, 74, 1, 'e518ce901d97030f'],
  ['pose-calm', 2.2, 168, 74, 1, '48ae5eb74b1e2e29'],
  ['pose-calm', 3.4, 168, 74, 1, '7ef046b985862183'],
  ['pose-calm', 5.2, 168, 74, 1, '2a8e16a163827d82'],
  ['pose-calm', 6, 168, 74, 1, '9b0a595ce120257c'],
  ['pose-calm', 6.05, 168, 74, 1, '1fea7464a551ddc8'],
  ['pose-calm', 0.4, 84, 37, 2, '92d30e66eacdf1c7'],
  ['pose-calm', 1.3, 84, 37, 2, '92d30e66eacdf1c7'],
  ['pose-calm', 2.2, 84, 37, 2, 'ff2d35c3fbe2518d'],
  ['pose-calm', 3.4, 84, 37, 2, '3c9164d043660ae7'],
  ['pose-calm', 5.2, 84, 37, 2, '5fa2298941878f98'],
  ['pose-calm', 6, 84, 37, 2, 'bb8bd9a665e9340d'],
  ['pose-calm', 6.05, 84, 37, 2, '56c2be155bf59dbf'],
  ['pose-calm', 0.4, 168, 74, 7, '03444071629137b7'],
  ['pose-calm', 1.3, 168, 74, 7, 'd9a674159bfdcca8'],
  ['pose-calm', 2.2, 168, 74, 7, '1081fcf50e949d79'],
  ['pose-calm', 6, 168, 74, 7, 'b926bf35ca82a528'],
  ['pose-up', 0.4, 168, 74, 1, 'f14d3c226d014bc8'],
  ['pose-up', 1.3, 168, 74, 1, '71edbfb4e5f3ebc1'],
  ['pose-up', 2.2, 168, 74, 1, '3f9faf1b037033b4'],
  ['pose-up', 3.4, 168, 74, 1, 'b20c433defe45bab'],
  ['pose-up', 5.2, 168, 74, 1, '700c9d36ccd36148'],
  ['pose-up', 6, 168, 74, 1, '61cc075d2dd7173b'],
  ['pose-up', 6.05, 168, 74, 1, '3cc09cc8dbf9c77e'],
  ['pose-up', 0.4, 84, 37, 2, 'dc9e9479a34c4b72'],
  ['pose-up', 1.3, 84, 37, 2, 'dc9e9479a34c4b72'],
  ['pose-up', 2.2, 84, 37, 2, '1c92e5ba65a952f1'],
  ['pose-up', 3.4, 84, 37, 2, 'c9028da56cbdf999'],
  ['pose-up', 5.2, 84, 37, 2, 'c5a8cdffa4c1ada5'],
  ['pose-up', 6, 84, 37, 2, 'a414f260559e6f41'],
  ['pose-up', 6.05, 84, 37, 2, '47c6cc33cbf7968a'],
  ['pose-up', 0.4, 168, 74, 7, '956197bcbb2ac5cd'],
  ['pose-up', 1.3, 168, 74, 7, '0d8e3fe2f8108761'],
  ['pose-up', 2.2, 168, 74, 7, '038569fdeca423c6'],
  ['pose-up', 6, 168, 74, 7, 'f79f8332c038a858'],
  ['pose-threat', 0.4, 168, 74, 1, '37810e69f9b75678'],
  ['pose-threat', 1.3, 168, 74, 1, '7b159ab0ced32f49'],
  ['pose-threat', 2.2, 168, 74, 1, '5ace1a173dea0fb0'],
  ['pose-threat', 3.4, 168, 74, 1, 'db52de2904d96c70'],
  ['pose-threat', 5.2, 168, 74, 1, '6dea641b850523c3'],
  ['pose-threat', 0.4, 84, 37, 2, '9b240adb6fa086ad'],
  ['pose-threat', 1.3, 84, 37, 2, '9b240adb6fa086ad'],
  ['pose-threat', 2.2, 84, 37, 2, 'd71df28bd60790bc'],
  ['pose-threat', 3.4, 84, 37, 2, '79ddf457e9b059f1'],
  ['pose-threat', 5.2, 84, 37, 2, '32556822518bcddf'],
  ['pose-threat', 0.4, 168, 74, 7, 'aadddb9e80ca2e5c'],
  ['pose-threat', 1.3, 168, 74, 7, 'ffc379add98b14a6'],
  ['pose-threat', 2.2, 168, 74, 7, 'dd77e7b1897c30d7'],
  ['poke', 0.4, 168, 74, 1, 'aecbcecb6a0c9629'],
  ['poke', 1.3, 168, 74, 1, 'a88f4a29793194e0'],
  ['poke', 2.2, 168, 74, 1, '4f580494e451d20f'],
  ['poke', 3.4, 168, 74, 1, '0b8994a08e899e58'],
  ['poke', 5.2, 168, 74, 1, 'a4cabd944b075cfa'],
  ['poke', 0.4, 84, 37, 2, '671c078db3808e2d'],
  ['poke', 1.3, 84, 37, 2, 'ed23230fb7c5efc4'],
  ['poke', 2.2, 84, 37, 2, '543a222bb8035579'],
  ['poke', 3.4, 84, 37, 2, 'c5f647a2010d550b'],
  ['poke', 5.2, 84, 37, 2, '768513dafae36856'],
  ['poke', 0.4, 168, 74, 7, 'cc42c56e01c24298'],
  ['poke', 1.3, 168, 74, 7, '4dd8e73014b8adef'],
  ['poke', 2.2, 168, 74, 7, '5dc33e6b664ccbc9'],
];

describe('eye: golden frames', () => {
  it('draws every recorded frame cell for cell', () => {
    const bad: string[] = [];
    for (const [name, t, cols, rows, seed, digest] of GOLDEN) {
      const script = EYE_SCRIPTS[name];
      if (script === undefined) {
        bad.push(`${name}: no such script`);
        continue;
      }
      const got = frameDigest(eyeTheme, script, seed, t, { cols, rows });
      if (got !== digest)
        bad.push(`${name} t=${t} ${cols}x${rows} seed ${seed}: ${got} != ${digest}`);
    }
    expect(bad).toEqual([]);
  }, 60_000);

  it('covers every script of the theme that does not read the time of day or the load', () => {
    const covered = new Set(GOLDEN.map((f) => f[0]));
    for (const name of Object.keys(EYE_SCRIPTS)) {
      if (/^(night|dusk|load-high)$/.test(name)) continue;
      expect(covered.has(name), `script ${name} has no golden frame`).toBe(true);
    }
  });

  it('a second render of the same state is identical to the first', () => {
    const runner = runScript(eyeTheme, 3, EYE_SCRIPTS.idle ?? EYE_SCRIPTS.rest!, 2.5);
    const surface = makeSurface(eyeTheme);
    const fx = makeEffects();
    runner.render(surface, fx);
    const first = cellDigest(surface.glyphs, surface.colors, fx);
    runner.render(surface, fx);
    expect(cellDigest(surface.glyphs, surface.colors, fx)).toBe(first);
  });
});
