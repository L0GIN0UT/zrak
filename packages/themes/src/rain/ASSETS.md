# Assets of the `rain` theme

`assets.generated.ts` holds three small layers and three numbers derived from one photograph. The module
is generated; do not edit it by hand.

## Source

- Work: "Trees around Brastad soccer arena in fog (12).jpg" (a street lamp glowing in fog between tree
  trunks, at night)
- Author: W.carter
- Page: https://commons.wikimedia.org/wiki/File:Trees_around_Brastad_soccer_arena_in_fog_(12).jpg
- Retrieved: 2026-12-05
- SHA-1 of the source file: `0fb778a052af8f3c67e89395274beb69ea403af8`
- Licence: CC0 1.0 Universal (public domain dedication), https://creativecommons.org/publicdomain/zero/1.0/;
  the derived layers carry no obligations. Attribution is given anyway.

The original (4925 x 2770 px) is **not** stored in the repository. Download it from the page above and
pass the path to `scripts/gen-rain-scene.py`; the script checks the SHA-1 above and stops on a mismatch.
From the repository root (the versions are pinned, the output is byte-identical for the same source):

```
uv run --with pillow==13.0.0 --with numpy==2.5.5 python -I packages/themes/scripts/gen-rain-scene.py <source.jpg>
```

## Derived layers (framed for the 168 x 74 grid, cell aspect 0.7)

| Layer / constant   | Size            | What it is                                                                                |
| ------------------ | --------------- | ----------------------------------------------------------------------------------------- |
| `base`             | 336 x 148 bytes | The scene as ink (2 texels per cell): the lit fog as a graded body, trunks as true black. |
| `trunk`            | 336 x 148 bytes | Occluders (trunks, branches, undergrowth) found by local log-contrast: 255 = solid.       |
| `glow`             | 84 x 37 bytes   | The blurred light: where the fog scatters (rain, mist and splashes show there).           |
| `LAMP_U`, `LAMP_V` | numbers         | The hidden light source behind the grove as shares of the width / height (chosen).        |
| `GROUND_V`         | number          | Where the wet ground starts, share of the height.                                         |

The rest (the radial halo shaping, the rim light on the trunks, the lamp's reflection pool, the flash
backdrop) is computed from these in `tables.ts`. The module is about 137 KB of source text.
