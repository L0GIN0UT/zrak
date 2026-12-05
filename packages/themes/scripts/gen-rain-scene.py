"""Builds the embedded layers of the `rain` theme from a night photograph of a skyline across water.

Usage (Python 3.12 via uv, nothing is installed globally):

    uv run --with pillow==13.0.0 --with numpy==2.5.5 python -I packages/themes/scripts/gen-rain-scene.py \
        <source.jpg> [out.ts] [--preview DIR]

The source is "Bright skyline over water (Unsplash).jpg" (CC0, see src/rain/ASSETS.md). The script is
deterministic: the same source gives byte-identical output (Pillow 13.0.0, numpy 2.5.5). Layers written
to the TypeScript module, all framed for the 168 x 74 reference grid (cell aspect 0.7):

  base    BASE_W x BASE_H greyscale "ink" picture of the scene (2 texels per cell): deep blacks, the lit
          windows and their reflections preserved, the sky flat.
  lights  LIGHTS_W x LIGHTS_H (1 texel per cell): the bright sources and reflections (a soft threshold of
          the max-pooled luminance); used for flicker, bloom and the shimmer of the reflections.
  warm    same size: how orange/red a light is (hue mask x brightness) - the crimson accents.
  glow    GLOW_W x GLOW_H: the heavily blurred light, i.e. where the city lights the air (rain shows there).
  sky     per base column the first row (x 16) of the skyline against the sky.
  water   per base column the first row (x 16) of the water surface.
"""

from __future__ import annotations

import base64
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

# ----- framing: the crop of the photo that becomes the 168 x 74 grid (cell aspect 0.7) -------------------
CROP = (950, 644, 3850, 2469)  # x0, y0, x1, y1 of the original (4547 x 3031): 2900 x 1825, aspect 1.589
GRID_COLS, GRID_ROWS = 168, 74
TEXELS = 2
BASE_W, BASE_H = GRID_COLS * TEXELS, GRID_ROWS * TEXELS
LIGHTS_W, LIGHTS_H = GRID_COLS, GRID_ROWS
GLOW_W, GLOW_H = GRID_COLS // 2, GRID_ROWS // 2
SUPER = 4  # supersampling of the working copy per base texel

# ----- tone ------------------------------------------------------------------------------------------------
Y_FLOOR, Y_TOP, INK_GAMMA = 0.036, 0.42, 0.55
WATER_STRETCH = 0.78  # the reflections are stretched down: source row = water + (row - water) * this
WATER_FADE = 0.45  # share of the ink the lowest water rows lose  # linear luminance -> ink: black below the floor
LIGHT_LO, LIGHT_HI = 0.10, 0.55
SKY_BLD = 0.075  # linear luminance that marks a lit building against the sky
SKY_FLOOR, SKY_RANGE, SKY_INK_MAX = 0.019, 0.05, 0.24
MIN_BUILDING_ROWS = 3.2  # the skyline is never lower than this above the water (trees, shore)


def b64(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode("ascii")


def smoothstep(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian blur of a float image (any range) through 16-bit-safe float resampling."""
    pad = int(sigma * 4) + 1
    k = np.exp(-0.5 * (np.arange(-pad, pad + 1) / sigma) ** 2)
    k /= k.sum()
    p = np.pad(a, pad, mode="edge")
    p = np.apply_along_axis(lambda m: np.convolve(m, k, mode="valid"), 1, p)
    p = np.apply_along_axis(lambda m: np.convolve(m, k, mode="valid"), 0, p)
    return p


def to_u8(a: np.ndarray) -> np.ndarray:
    return np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8)


def load(src: Path) -> np.ndarray:
    """The framed photo as linear RGB at base resolution, shape (BASE_H, BASE_W, 3)."""
    im = Image.open(src).convert("RGB").crop(CROP)
    im = im.resize((BASE_W * SUPER, BASE_H * SUPER), Image.LANCZOS, reducing_gap=3.0)
    a = np.asarray(im, dtype=np.float64) / 255
    lin = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    return lin.reshape(BASE_H, SUPER, BASE_W, SUPER, 3).mean(axis=(1, 3))


def luminance(lin: np.ndarray) -> np.ndarray:
    return 0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]


def pool2(a: np.ndarray, how: str) -> np.ndarray:
    h, w = a.shape
    b = a.reshape(h // 2, 2, w // 2, 2)
    return b.max(axis=(1, 3)) if how == "max" else b.mean(axis=(1, 3))


# ----- horizon profiles -------------------------------------------------------------------------------------
def water_line(Y: np.ndarray) -> np.ndarray:
    """Row (texels) of the water surface per column: the first row below the shore band with a calm reflection."""
    # the shore is the darkest thin band under the lit skyline; the water starts where reflections begin
    h, w = Y.shape
    prof = blur(Y, 1.5)
    out = np.zeros(w)
    lo, hi = int(h * 0.44), int(h * 0.58)
    for u in range(w):
        col = prof[lo:hi, u]
        # the darkest row of the band is the shore line; the water starts just below it
        out[u] = lo + int(np.argmin(col)) + 1.0
    k = np.ones(31) / 31
    out = np.convolve(np.pad(out, 15, mode="edge"), k, mode="valid")
    return out


def sky_line(Y: np.ndarray, water: np.ndarray) -> np.ndarray:
    h, w = Y.shape
    prof = blur(Y, 0.8)
    out = np.zeros(w)
    for u in range(w):
        col = prof[: int(water[u]), max(0, u - 1): u + 2].max(axis=1)
        hit = np.nonzero(col > SKY_BLD)[0]
        top = hit[0] - 1.0 if len(hit) else water[u]
        out[u] = min(top, water[u] - MIN_BUILDING_ROWS * TEXELS)
    pad = np.pad(out, 2, mode="edge")
    return np.median(np.stack([pad[k:k + len(out)] for k in range(5)]), axis=0)  # median of 5: a clean roofline


# ----- layers --------------------------------------------------------------------------------------------------
def ink_curve(Y: np.ndarray) -> np.ndarray:
    return np.clip((Y - Y_FLOOR) / (Y_TOP - Y_FLOOR), 0, 1) ** INK_GAMMA


def warm_mask(lin: np.ndarray, Y: np.ndarray) -> np.ndarray:
    """How red-orange a light is: red dominance over green and blue, weighted by its brightness."""
    r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]
    # linear-light ratios are enough here
    red = np.clip((r - 1.12 * g) / np.maximum(r, 1e-4), 0, 1)
    blue_free = 1 - np.clip(b / np.maximum(r, 1e-4) * 2.0, 0, 1)
    hue = smoothstep(0.1, 0.4, red) * blue_free
    return hue * smoothstep(0.015, 0.1, Y)


def stretch_water(lin: np.ndarray, water: np.ndarray) -> np.ndarray:
    """Stretches the picture below the water line so that the reflections reach the bottom of the frame."""
    h = lin.shape[0]
    out = lin.copy()
    for u in range(lin.shape[1]):
        w = water[u]
        rows = np.arange(int(np.ceil(w)), h)
        src = w + (rows - w) * WATER_STRETCH
        i0 = np.clip(np.floor(src).astype(int), 0, h - 1)
        i1 = np.clip(i0 + 1, 0, h - 1)
        f = (src - i0)[:, None]
        out[rows, u] = lin[i0, u] * (1 - f) + lin[i1, u] * f
    return out


def build(src: Path):
    lin = load(src)
    Y = luminance(lin)
    water = water_line(Y)
    sky = sky_line(Y, water)
    lin = stretch_water(lin, water)
    Y = luminance(lin)
    # the lowest water rows fade out
    depth = np.clip((np.arange(BASE_H)[:, None] - water[None, :]) / (BASE_H - water[None, :]), 0, 1)
    fade = 1 - WATER_FADE * depth ** 2
    Y = Y * fade
    lin = lin * fade[..., None]

    ink = ink_curve(Y)
    # the sky is flat: no noise or stars, only a faint horizon haze and the thin clouds, so that the
    # skyline reads as a silhouette (everything above the sky line stays below SKY_INK_MAX)
    rows = np.arange(BASE_H)[:, None]
    skym = (rows < (sky[None, :] - 1.0)).astype(np.float64)
    skym = blur(skym, 1.2)
    ink_sky = np.clip((blur(Y, 2.0) - SKY_FLOOR) / SKY_RANGE, 0, 1) ** 0.9 * SKY_INK_MAX
    near = np.exp(-np.clip(sky[None, :] - rows, 0, None) / (14.0 * TEXELS))  # the haze hugs the skyline
    ink_sky *= 0.25 + 0.75 * near
    ink = ink * (1 - skym) + ink_sky * skym

    cell_Y = pool2(Y, "max")
    lights = smoothstep(LIGHT_LO, LIGHT_HI, cell_Y)
    lin_c = np.stack([pool2(lin[..., k], "mean") for k in range(3)], axis=-1)
    warm = warm_mask(lin_c, pool2(Y, "mean"))
    # crimson belongs to the reflections: the lit city above the water stays cold white, apart from
    # a few of the reddest windows
    wl = pool2(np.repeat(water[None, :], BASE_H, axis=0) < np.arange(BASE_H)[:, None], "mean")
    warm = np.clip(warm * (0.3 + 0.7 * wl) * 1.25, 0, 1) ** 0.8

    glow_src = np.clip(pool2(pool2(Y, "mean"), "mean"), 0, 1) ** 0.6
    glow = blur(glow_src, 1.6)
    gmax = np.percentile(glow, 99.5)
    glow = np.clip(glow / gmax, 0, 1)

    return dict(ink=ink, lights=lights, warm=warm, glow=glow, water=water, sky=sky, Y=Y, lin=lin)


def main() -> None:
    argv = sys.argv[1:]
    preview = None
    if "--preview" in argv:
        k = argv.index("--preview")
        if k + 1 >= len(argv) or argv[k + 1].startswith("--"):
            sys.exit("error: --preview needs a directory, e.g. --preview preview-dir")
        preview = Path(argv[k + 1])
        del argv[k:k + 2]
    args = [a for a in argv if not a.startswith("--")]
    if not args:
        sys.exit(__doc__)
    src = Path(args[0])
    out = Path(args[1]) if len(args) > 1 else Path(__file__).resolve().parents[1] / "src/rain/assets.generated.ts"
    L = build(src)

    base_u8 = to_u8(L["ink"])
    lights_u8 = to_u8(L["lights"])
    warm_u8 = to_u8(L["warm"])
    glow_u8 = to_u8(L["glow"])
    water_u16 = np.round(L["water"] / TEXELS * 16).astype("<u2")
    sky_u16 = np.round(L["sky"] / TEXELS * 16).astype("<u2")

    lines = [
        "// Generated by packages/themes/scripts/gen-rain-scene.py - do not edit.",
        "// Source: see ASSETS.md (CC0 photograph of a skyline across water, converted to derived layers).",
        f"export const BASE_W = {BASE_W};",
        f"export const BASE_H = {BASE_H};",
        f"export const LIGHTS_W = {LIGHTS_W};",
        f"export const LIGHTS_H = {LIGHTS_H};",
        f"export const GLOW_W = {GLOW_W};",
        f"export const GLOW_H = {GLOW_H};",
        f"export const WATER_Y = {round(float(np.mean(L['water'])) / BASE_H, 4)};",
        f"export const BASE_B64 =\n  '{b64(base_u8)}';",
        f"export const LIGHTS_B64 =\n  '{b64(lights_u8)}';",
        f"export const WARM_B64 =\n  '{b64(warm_u8)}';",
        f"export const GLOW_B64 =\n  '{b64(glow_u8)}';",
        f"export const WATER_B64 =\n  '{b64(water_u16)}';",
        f"export const SKY_B64 =\n  '{b64(sky_u16)}';",
        "",
    ]
    out.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print("wrote", out, out.stat().st_size, "bytes")

    if preview:
        preview.mkdir(parents=True, exist_ok=True)
        Image.fromarray(base_u8).resize((BASE_W * 3, BASE_H * 3), Image.NEAREST).save(preview / "base.png")
        Image.fromarray(lights_u8).resize((LIGHTS_W * 6, LIGHTS_H * 6), Image.NEAREST).save(preview / "lights.png")
        rgb = np.stack([np.maximum(warm_u8, lights_u8 // 3), lights_u8 // 3, lights_u8 // 3], axis=-1)
        Image.fromarray(rgb.astype(np.uint8)).resize((LIGHTS_W * 6, LIGHTS_H * 6), Image.NEAREST).save(preview / "warm.png")
        Image.fromarray(glow_u8).resize((GLOW_W * 12, GLOW_H * 12), Image.BILINEAR).save(preview / "glow.png")
        over = np.stack([base_u8] * 3, axis=-1).astype(np.uint8)
        for u in range(BASE_W):
            over[int(round(L["water"][u])), u] = (0, 160, 255)
            over[int(round(L["sky"][u])), u] = (255, 80, 80)
        Image.fromarray(over).resize((BASE_W * 3, BASE_H * 3), Image.NEAREST).save(preview / "profiles.png")


if __name__ == "__main__":
    main()
