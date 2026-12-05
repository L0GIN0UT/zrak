# Assets of the `statue` theme

`assets.generated.ts` holds three small greyscale layers (168 x 74 bytes, one texel per cell of the
design grid) derived from one photograph. The module is generated; do not edit it by hand.

## Source

- Work: "Colossal Head of a Goddess" (plaster cast, Real Academia de Bellas Artes de San Fernando,
  Madrid, inv. V-749), photographed in the museum
- File: "Cabeza colosal de una diosa - RABASF.jpg"
- Author: Laci3 (own work, 2023-10-21)
- Page: https://commons.wikimedia.org/wiki/File:Cabeza_colosal_de_una_diosa_-_RABASF.jpg
- Retrieved: 2026-12-05
- SHA-1 of the source file: `5fa60e6d69ba9cd7c5daee4e2484f487ab6b88d2` (3888 x 5184 px)
- Licence: CC0 1.0 Universal (public domain dedication), https://creativecommons.org/publicdomain/zero/1.0/;
  the derived layers carry no obligations. Attribution is given anyway.

The original is **not** stored in the repository. Download it from the page above and pass the path
to the script.

## Derived layers

| Layer  | What it is                                                                                     |
| ------ | ---------------------------------------------------------------------------------------------- |
| `tone` | The photograph as an ink tone: flattened illumination, local contrast, black and white points. |
| `body` | Occupancy of the head (GrabCut cut-out): 1 on the sculpture, 0 on the background and the bust. |
| `jaw`  | Soft mask of the chin below the lips (it moves a fraction of a row when the statue "speaks").  |

The module also carries the eye centres and socket size in cells and the direction of the light in
the photograph. The theme derives the coarse surface normals from `body` and relights `tone` with
them (and with the mirrored picture for light from the far side).

## Regenerate

```
uv run --with opencv-python-headless==5.1.0.95 --with pillow==13.0.0 --with numpy==2.5.5 python -I packages/themes/scripts/gen-face.py statue <path-to-source.jpg>
```

Check that the source matches (`sha1sum` of the download must equal the SHA-1 above). The geometry
(frame, eyes, jaw polygon, light) and the ink curve are constants of the `statue` entry at the top of
the script. Optional: `--preview <dir>` writes PNGs of the layers.
