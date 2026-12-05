"""Builds the embedded layers of the `rain` theme from a night photograph of a street lamp in fog.

Usage (Python 3.12 via uv, nothing is installed globally):

    uv run --with pillow==13.0.0 --with numpy==2.5.5 python -I packages/themes/scripts/gen-rain-scene.py \
        <source.jpg> [out.ts] [--preview DIR]

The source is "Trees around Brastad soccer arena in fog (12).jpg" (CC0, see src/rain/ASSETS.md). The
script is deterministic: the same source gives byte-identical output (Pillow 13.0.0, numpy 2.5.5).
Layers written to the TypeScript module, all framed for the 168 x 74 reference grid (cell aspect 0.7):

  base    BASE_W x BASE_H greyscale ink of the scene (2 texels per cell): the lit fog as a graded body,
          the trunks and the dark undergrowth as true black.
  trunk   same size: occluders (trunks, branches, the bush) as 0..255, found by local log-contrast and
          by being darker than the fog around them.
  glow    GLOW_W x GLOW_H: the blurred light (where the air scatters; rain and mist show there).
  LAMP_U / LAMP_V: the hidden light source behind the grove, shares of the width / height.
  GROUND_V: where the wet ground starts, share of the height.
"""

from __future__ import annotations

import base64
import hashlib
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# ----- framing: the crop of the photo that becomes the 168 x 74 grid (cell aspect 0.7) -------------------
CROP = (837, 332, 4284, 2501)  # of the original (4925 x 2770): 3447 x 2169, aspect 1.589
GRID_COLS, GRID_ROWS = 168, 74
TEXELS = 2
BASE_W, BASE_H = GRID_COLS * TEXELS, GRID_ROWS * TEXELS
GLOW_W, GLOW_H = GRID_COLS // 2, GRID_ROWS // 2
SUPER = 4  # supersampling of the working copy per base texel

# ----- tone --------------------------------------------------------------------------------------------------
Y_FLOOR, Y_TOP, INK_GAMMA = 0.003, 0.9, 0.6
GROUND_V = 0.835
LAMP_UV = (0.55, 0.62)  # the hidden light behind the grove: shares of the framed width / height
TRUNK_SIGMA = 6.0  # texels: the neighbourhood a trunk is measured against
TRUNK_LO, TRUNK_HI = 0.28, 0.75  # log-contrast (natural log of the luminance ratio) that maps to 0 .. 1


def b64(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode("ascii")


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    pad = int(sigma * 4) + 1
    k = np.exp(-0.5 * (np.arange(-pad, pad + 1) / sigma) ** 2)
    k /= k.sum()
    p = np.pad(a, pad, mode="edge")
    p = np.apply_along_axis(lambda m: np.convolve(m, k, mode="valid"), 1, p)
    p = np.apply_along_axis(lambda m: np.convolve(m, k, mode="valid"), 0, p)
    return p


def to_u8(a: np.ndarray) -> np.ndarray:
    return np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8)


def smoothstep(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def load(src: Path) -> np.ndarray:
    """The framed photo as linear RGB at base resolution, shape (BASE_H, BASE_W, 3)."""
    im = Image.open(src).convert("RGB").crop(CROP)
    im = im.resize((BASE_W * SUPER, BASE_H * SUPER), Image.LANCZOS, reducing_gap=3.0)
    a = np.asarray(im, dtype=np.float64) / 255
    lin = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    return lin.reshape(BASE_H, SUPER, BASE_W, SUPER, 3).mean(axis=(1, 3))


def build(src: Path) -> dict:
    lin = load(src)
    Y = 0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]
    # the light source: a hidden lamp / moon low in the fog behind the trees, slightly off-centre (chosen, not measured)
    lamp_u, lamp_v = LAMP_UV
    # ink: a graded body (a power curve spreads the fog across the whole ramp)
    ink = np.clip((Y - Y_FLOOR) / (Y_TOP - Y_FLOOR), 0, 1) ** INK_GAMMA
    # trunks: darker than their neighbourhood in the log domain, in lit fog and in the dark alike
    L = np.log(Y + 0.004)
    contrast = blur(L, TRUNK_SIGMA) - L
    occ = smoothstep(TRUNK_LO, TRUNK_HI, contrast)
    # the bush and the undergrowth: nothing lit in a large neighbourhood and low in the frame
    low = blur(Y, 14.0)
    bush = smoothstep(0.02, 0.006, low) * smoothstep(0.45, 0.7, np.linspace(0, 1, BASE_H))[:, None] * smoothstep(0.42, 0.28, np.linspace(0, 1, BASE_W))[None, :]
    occ = np.maximum(occ, bush)
    # trunks are black in the picture
    ink = ink * (1 - 0.95 * occ)
    glow = blur(Y, 9.0)
    glow = glow.reshape(GLOW_H, 4, GLOW_W, 4).mean(axis=(1, 3)) if False else glow[1::2, 1::2][:GLOW_H, :GLOW_W]
    glow = np.clip(glow / glow.max(), 0, 1) ** 0.6
    return {"ink": ink, "trunk": occ, "glow": glow, "lamp": (lamp_u, lamp_v)}


ASSETS_MD = Path(__file__).resolve().parents[1] / "src/rain/ASSETS.md"


def verify_source(src: Path) -> None:
    """Stops unless `src` is the exact file whose SHA-1 is recorded in ASSETS.md (the layers depend on it)."""
    found = re.search(r"SHA-1 of the source file: `([0-9a-f]{40})`", ASSETS_MD.read_text(encoding="utf-8"))
    if not found:
        sys.exit(f"error: no 'SHA-1 of the source file' line in {ASSETS_MD}")
    expected = found.group(1)
    try:
        actual = hashlib.sha1(src.read_bytes()).hexdigest()
    except OSError as err:
        sys.exit(f"error: cannot read the source photograph {src}: {err}")
    if actual != expected:
        sys.exit(
            f"error: {src} is not the photograph the layers are built from.\n"
            f"  SHA-1 of the file:  {actual}\n"
            f"  SHA-1 in ASSETS.md: {expected}\n"
            "Download the original named in ASSETS.md and pass that file."
        )


def main() -> None:
    args = sys.argv[1:]
    preview: Path | None = None
    if "--preview" in args:
        k = args.index("--preview")
        preview = Path(args[k + 1])
        del args[k : k + 2]
    if not args:
        sys.exit(__doc__)
    src = Path(args[0])
    verify_source(src)
    out = Path(args[1]) if len(args) > 1 else Path(__file__).resolve().parents[1] / "src/rain/assets.generated.ts"
    L = build(src)

    base_u8 = to_u8(L["ink"])
    trunk_u8 = to_u8(L["trunk"])
    glow_u8 = to_u8(L["glow"])
    lamp_u, lamp_v = L["lamp"]

    lines = [
        "// Generated by packages/themes/scripts/gen-rain-scene.py - do not edit.",
        "// Source: see ASSETS.md (CC0 photograph of a lamp in fog, converted to derived layers).",
        f"export const BASE_W = {BASE_W};",
        f"export const BASE_H = {BASE_H};",
        f"export const GLOW_W = {GLOW_W};",
        f"export const GLOW_H = {GLOW_H};",
        f"export const LAMP_U = {lamp_u:g};",
        f"export const LAMP_V = {lamp_v:g};",
        f"export const GROUND_V = {GROUND_V};",
        f"export const BASE_B64 =\n  '{b64(base_u8)}';",
        f"export const TRUNK_B64 =\n  '{b64(trunk_u8)}';",
        f"export const GLOW_B64 =\n  '{b64(glow_u8)}';",
        "",
    ]
    out.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print("wrote", out, out.stat().st_size, "bytes; lamp", round(lamp_u, 4), round(lamp_v, 4))

    if preview:
        preview.mkdir(parents=True, exist_ok=True)
        Image.fromarray(base_u8).resize((BASE_W * 3, BASE_H * 3), Image.NEAREST).save(preview / "base.png")
        Image.fromarray(trunk_u8).resize((BASE_W * 3, BASE_H * 3), Image.NEAREST).save(preview / "trunk.png")
        Image.fromarray(glow_u8).resize((GLOW_W * 12, GLOW_H * 12), Image.BILINEAR).save(preview / "glow.png")


if __name__ == "__main__":
    main()
