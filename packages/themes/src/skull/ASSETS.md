# Assets of the `skull` theme

`assets.generated.ts` holds three small greyscale layers (168 x 74 bytes, one texel per cell of the
design grid) derived from one photograph. The module is generated; do not edit it by hand.

## Source

- Work: "Schedel met stenen pijp tussen de tanden" (a human skull with a clay pipe between the teeth,
  exhibition "Walvisvaart in de Gouden Eeuw", 1988), photograph HA-0011476
- Author: Rijksmuseum, Afdeling Beeld (photographer)
- Page: https://commons.wikimedia.org/wiki/File:Schedel_met_stenen_pijp_tussen_de_tanden,_HA-0011476.jpg
- Retrieved: 2026-12-05
- SHA-1 of the source file: `b28244d1082dd8e7b34c2549d620724362912e1c` (1833 x 2500 px)
- Licence: CC0 1.0 Universal (public domain dedication), https://creativecommons.org/publicdomain/zero/1.0/;
  the derived layers carry no obligations. Attribution is given anyway.

The original is **not** stored in the repository. Download it from the page above and pass the path
to the script. The script paints out the pipe (inpainting) and cuts away the stand under the jaw.

## Derived layers

| Layer  | What it is                                                                                                 |
| ------ | ---------------------------------------------------------------------------------------------------------- |
| `tone` | The photograph as an ink tone: illumination flattened (the jaw and teeth are lifted), local contrast.      |
| `body` | Occupancy of the skull (GrabCut cut-out): 1 on bone, 0 on the background, in the orbits and nasal opening. |
| `jaw`  | Soft mask of the mandible (it drops 1 to 3 rows when the jaw opens).                                       |

The module also carries the socket centres and size in cells and the direction of the light in the
photograph. The theme derives the coarse surface normals from `body` and relights `tone` with them.

## Regenerate

```
uv run --with opencv-python-headless==5.1.0.95 --with pillow==13.0.0 --with numpy==2.5.5 python -I packages/themes/scripts/gen-face.py skull <path-to-source.jpg>
```

Check that the source matches (`sha1sum` of the download must equal the SHA-1 above). The geometry
(frame, sockets, polygons, light) and the ink curve are constants of the `skull` entry at the top of
the script. Optional: `--preview <dir>` writes PNGs of the layers.
