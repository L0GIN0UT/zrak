# Assets of the `eye-photo` theme

`assets.generated.ts` holds three small greyscale layers derived from one photograph. The module is
generated; do not edit it by hand.

## Source

- Work: "A human male brown eye.jpg"
- Author: Bobbyphotographer
- Page: https://commons.wikimedia.org/wiki/File:A_human_male_brown_eye.jpg
- Retrieved: 2026-12-04
- SHA-1 of the source file: `d25d290e0dd09b6ff2ce4108c6800fb36e52301a`
- Licence: CC0 1.0 Universal (public domain dedication), https://creativecommons.org/publicdomain/zero/1.0/;
  the derived layers carry no obligations. Attribution is given anyway.

The original (3840 x 2880 px) is **not** stored in the repository. Download it from the page above
and pass the path to the script.

## Derived layers

| Layer  | Size             | What it is                                                                                                   |
| ------ | ---------------- | ------------------------------------------------------------------------------------------------------------ |
| `skin` | 420 x 185 bytes  | Lids, lashes, brow and skin around the eye as a high-contrast "xerox ink" picture (2.5 texels per cell).     |
| `open` | 420 x 2 x 16-bit | Upper and lower lid margin per skin column, in design rows x 16. The eye opening is where the gap is > 0.4.  |
| `edge` | 420 bytes        | One row of bars that clamp-to-edge sampling repeats above the picture while the lids are shut.               |
| `iris` | 256 x 48 bytes   | The iris unwrapped to polar form (angle x radius, 0 = pupil rim, 1 = limbus); glints and lid shadow removed. |

The theme redraws the eyeball itself (sclera shading, pupil, limbal ring, red spokes) and samples the
iris layer at the current gaze, pupil size and foreshortening. Together the layers add about 120 KB of
source text (about 90 KB of data) to the package. The generated module is exactly 123 170 bytes.

## Regenerate

```
uv run --with pillow==13.0.0 --with numpy==2.5.5 python -I packages/themes/scripts/gen-eye-photo.py <path-to-source.jpg>
```

Check that the source matches (`sha1sum` of the download must equal the SHA-1 above). Versions are pinned
to Pillow 13.0.0 and numpy 2.5.5; see the header of the script for what that does and does not guarantee.

Optional second argument: output module path; `--preview <dir>` writes PNGs of the layers there. The
output is deterministic. Geometry (lid polylines, iris centre and radius, framing) and the ink curve
are constants at the top of the script.
