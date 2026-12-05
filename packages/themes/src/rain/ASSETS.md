# Assets of the `rain` theme

`assets.generated.ts` holds six small layers derived from one photograph. The module is generated; do
not edit it by hand.

## Source

- Work: "Bright skyline over water (Unsplash).jpg" (the Back Bay skyline of Boston across the Charles River at night)
- Author: Osman Rana (Unsplash, photo 2017-03-02)
- Page: https://commons.wikimedia.org/wiki/File:Bright_skyline_over_water_(Unsplash).jpg
- Retrieved: 2026-12-05
- SHA-1 of the source file: `bc354e31391824ae4198fa7b5832a7301397839e`
- Licence: CC0 1.0 Universal (public domain dedication), https://creativecommons.org/publicdomain/zero/1.0/;
  the derived layers carry no obligations. Attribution is given anyway.

The original (4547 x 3031 px) is **not** stored in the repository. Download it from the page above and
pass the path to the script.

## Derived layers (framed for the 168 x 74 grid, cell aspect 0.7)

| Layer    | Size            | What it is                                                                                    |
| -------- | --------------- | --------------------------------------------------------------------------------------------- |
| `base`   | 336 x 148 bytes | The scene as ink (2 texels per cell): deep blacks, windows and reflections, a faint sky haze. |
| `lights` | 168 x 74 bytes  | Bright sources and their reflections (soft threshold of the max-pooled luminance).            |
| `warm`   | 168 x 74 bytes  | How orange/red a light is, mostly in the reflections: the crimson accents.                    |
| `glow`   | 84 x 37 bytes   | The blurred light: where the city lights the air (drizzle and halo follow it).                |
| `sky`    | 336 x 16-bit    | Skyline row per column (rows x 16): sky above, buildings below.                               |
| `water`  | 336 x 16-bit    | Water-surface row per column (rows x 16).                                                     |

`WATER_Y` is the mean water line as a share of the height. The module is about 106 KB of source text.

## Regenerate

```
uv run --with pillow==13.0.0 --with numpy==2.5.5 python -I packages/themes/scripts/gen-rain-scene.py <path-to-source.jpg>
```

Check that the source matches (`sha1sum` of the download must equal the SHA-1 above). Optional second
argument: output module path; `--preview <dir>` writes PNGs of the layers and the detected profiles.
The output is deterministic. The crop, the ink curve and the detection thresholds are constants at the
top of the script.
