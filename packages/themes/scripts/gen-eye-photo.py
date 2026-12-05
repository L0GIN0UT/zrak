"""Builds the embedded layers of the `eye-photo` theme from a macro photo of an eye.

Usage (Python 3.12 via uv, nothing is installed globally):

    uv run --with pillow --with numpy python -I packages/themes/scripts/gen-eye-photo.py \
        <source.jpg> [out.ts] [--preview DIR]

The source is "A human male brown eye.jpg" (CC0, see src/eye-photo/ASSETS.md). The script is
deterministic: the same source gives byte-identical output. Layers written to the TypeScript module:

  skin    SKIN_W x SKIN_H greyscale "xerox ink" picture of everything around the eye (lids, lashes,
          brow, skin), framed like the reference: the eye opening spans design columns 12..155 and
          rows 13.5..59.4 of the 168 x 74 grid. Resolution is 2.5 texels per cell.
  edge    one row of bars repeated above the picture while the lids are shut (top-left patch)
  open    per layer column the upper and lower lid margin (rows * 16, 0 = no opening there)
  iris    the iris unwrapped to polar (IRIS_A angles x IRIS_R radii: 0 = pupil rim, 1 = limbus),
          highlights and the lid shadow inpainted, tone-stretched
"""

from __future__ import annotations

import base64
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

# ----- geometry of the 1920 px wide working copy of the photo (hand-fitted on overlays) -----------
WORK_W = 1920
UPPER = [(300, 1000), (330, 830), (420, 675), (560, 565), (700, 500), (850, 465), (1000, 452),
         (1150, 468), (1300, 495), (1450, 520), (1600, 570), (1720, 640), (1800, 700), (1880, 760)]
LOWER = [(300, 1000), (340, 1100), (450, 1150), (650, 1175), (900, 1180), (1100, 1160), (1300, 1110),
         (1500, 1030), (1700, 935), (1800, 850), (1880, 760)]
PUPIL_C = (1007.0, 790.0)
PUPIL_R = 128.0
IRIS_OUT = 385.0

# ----- framing: photo pixels <-> design cells ------------------------------------------------------
PX_PER_COL = 11.05  # horizontal photo px per grid column
PX_PER_ROW = 15.8  # vertical photo px per grid row (cell aspect 0.7)
X0, COL0 = 300.0, 12.0  # photo x of the left corner <-> design column
Y0, ROW0 = 452.0, 13.5  # photo y of the upper margin at the middle <-> design row
GRID_COLS, GRID_ROWS = 168, 74
TEXELS = 2.5
INK_LO, INK_HI = 62.0, 90.0  # percentiles of the skin that map to black and to full ink
BAND_NEAR, BAND_FAR = 1.5, 5.5  # rows: black band hugging the opening, full ink beyond
SKIN_W, SKIN_H = round(GRID_COLS * TEXELS), round(GRID_ROWS * TEXELS)
IRIS_A, IRIS_R = 256, 48


def to_cell(x: float, y: float) -> tuple[float, float]:
    return COL0 + (x - X0) / PX_PER_COL, ROW0 + (y - Y0) / PX_PER_ROW


def lum(rgb: np.ndarray) -> np.ndarray:
    return (0.30 * rgb[..., 0] + 0.59 * rgb[..., 1] + 0.11 * rgb[..., 2]) / 255.0


def b64(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode("ascii")


def smoothstep(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    im = Image.fromarray(np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8), "L")
    return np.asarray(im.filter(ImageFilter.GaussianBlur(sigma)), dtype=np.float64) / 255.0


# ----- opening curves --------------------------------------------------------------------------------
def margin_curves() -> tuple[np.ndarray, np.ndarray]:
    """Upper and lower margin in design rows for each skin column (0 where there is no opening)."""
    up = np.zeros(SKIN_W)
    lo = np.zeros(SKIN_W)
    ux, uy = zip(*UPPER)
    lx, ly = zip(*LOWER)
    for u in range(SKIN_W):
        col = (u + 0.5) / TEXELS
        x = X0 + (col - COL0) * PX_PER_COL
        if x <= X0 or x >= UPPER[-1][0]:
            continue
        yu = np.interp(x, ux, uy)
        yl = np.interp(x, lx, ly)
        up[u] = ROW0 + (yu - Y0) / PX_PER_ROW
        lo[u] = ROW0 + (yl - Y0) / PX_PER_ROW
    # soften the polyline kinks
    k = np.ones(9) / 9
    for arr in (up, lo):
        nz = arr > 0
        sm = np.convolve(np.pad(arr, 4, mode="edge"), k, mode="valid")
        arr[nz] = sm[nz]
    # outside the eye the margins collapse onto the corner rows (zero gap = no opening)
    valid = np.nonzero(up > 0)[0]
    first, last = valid[0], valid[-1]
    for arr in (up, lo):
        arr[:first] = ROW0 + (UPPER[0][1] - Y0) / PX_PER_ROW
        arr[last + 1:] = ROW0 + (UPPER[-1][1] - Y0) / PX_PER_ROW
    # the two margins meet at both corners
    up[:first] = lo[:first]
    up[last + 1:] = lo[last + 1:]
    return up, lo


def margin_distance(up: np.ndarray, lo: np.ndarray) -> np.ndarray:
    """Distance (in rows, columns weigh 0.7) of every skin texel to the nearest lid-margin point."""
    cols = (np.arange(SKIN_W) + 0.5) / TEXELS
    rows_ = (np.arange(SKIN_H) + 0.5) / TEXELS
    valid = lo - up > 0.3
    # margin points: both margins of the opening columns plus the two corners
    pts = [(cols[valid], up[valid]), (cols[valid], lo[valid])]
    px = np.concatenate([p[0] for p in pts]) * 0.7
    py = np.concatenate([p[1] for p in pts])
    best = np.full((SKIN_H, SKIN_W), 1e9)
    for j in range(0, len(px), 40):
        dx = (cols[None, None, :] * 0.7 - px[j:j + 40, None, None])
        dy = rows_[None, :, None] - py[j:j + 40, None, None]
        best = np.minimum(best, np.sqrt(dx * dx + dy * dy).min(axis=0))
    # inside the opening the distance is zero (nothing is drawn there anyway)
    inside = (rows_[:, None] > up[None, :]) & (rows_[:, None] < lo[None, :]) & valid[None, :]
    best[inside] = 0
    return best


def top_bars() -> np.ndarray:
    """The row that clamp-to-edge sampling repeats above the picture: groups of 1-4 texels, mostly lit."""
    rng = np.random.RandomState(20260512)
    row = np.zeros(SKIN_W)
    u = 0
    while u < SKIN_W:
        w = int(rng.randint(1, 5))
        row[u:u + w] = 0.0 if rng.rand() < 0.32 else 0.55 + 0.4 * rng.rand()
        u += w
    return row


# ----- skin layer ------------------------------------------------------------------------------------
def skin_layer(photo: np.ndarray, up: np.ndarray, lo: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Greyscale xerox picture of the framed photo.

    Returns (ink, raw luminance, top bars): the first two at skin size, the bars one row of SKIN_W.
    """
    w = photo.shape[1]
    x_a = X0 + (0 - COL0) * PX_PER_COL
    x_b = X0 + (GRID_COLS - COL0) * PX_PER_COL
    y_a = Y0 + (0 - ROW0) * PX_PER_ROW
    y_b = Y0 + (GRID_ROWS - ROW0) * PX_PER_ROW
    pad = int(max(0, x_b - w)) + 8
    padded = np.pad(photo, ((0, 0), (0, pad), (0, 0)), mode="reflect")
    img = Image.fromarray(padded).resize(
        (SKIN_W, SKIN_H), Image.LANCZOS, box=(x_a, y_a, x_b, y_b), reducing_gap=3.0
    )
    L = lum(np.asarray(img, dtype=np.float64))
    # xerox ink: local contrast plus the absolute level; only the brightest skin keeps ink, picked by
    # percentile of the skin outside the opening so that the share of lit cells is fixed
    base = blur(L, 10)
    hp = L - base
    v = 0.8 * (L - 0.25) + 2.2 * hp
    rows_ = (np.arange(SKIN_H) + 0.5) / TEXELS
    outside = ~((rows_[:, None] > up[None, :] - 1) & (rows_[:, None] < lo[None, :] + 1) & (lo[None, :] - up[None, :] > 0.3))
    lo_p, hi_p = np.percentile(v[outside], [INK_LO, INK_HI])
    ink = smoothstep(lo_p, hi_p, v)
    # black band around the opening (the lid crease and lash shadow of the reference)
    dist = margin_distance(up, lo)
    ink *= smoothstep(BAND_NEAR, BAND_FAR, dist)
    # keep the top rows near-empty (negative space at the frame edge)
    ink *= (0.03 + 0.97 * smoothstep(2.5, 8.0, (np.arange(SKIN_H) + 0.5) / TEXELS))[:, None]
    # The edge rows are what clamp-to-edge sampling repeats while the lids are shut: make them the
    # bright-ish column profile of the neighbouring rows so the repeated bars carry skin tone.
    ink[-1] = np.percentile(ink[-16:], 82, axis=0)
    # opening interior: dark seam (never sampled except by the bilinear bleed at the margin)
    rows = (np.arange(SKIN_H) + 0.5) / TEXELS
    inside = (rows[:, None] > up[None, :] - 0.15) & (rows[:, None] < lo[None, :] + 0.15) & (lo[None, :] - up[None, :] > 0.3)
    ink[inside] = 0.0
    return ink, L, top_bars()


# ----- iris layer ------------------------------------------------------------------------------------
def bilinear(img: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    h, w = img.shape
    x = np.clip(x, 0, w - 1.001)
    y = np.clip(y, 0, h - 1.001)
    x0 = np.floor(x).astype(int)
    y0 = np.floor(y).astype(int)
    fx, fy = x - x0, y - y0
    a = img[y0, x0] * (1 - fx) + img[y0, x0 + 1] * fx
    b = img[y0 + 1, x0] * (1 - fx) + img[y0 + 1, x0 + 1] * fx
    return a * (1 - fy) + b * fy


def iris_layer(photo: np.ndarray) -> np.ndarray:
    L = lum(photo.astype(np.float64))
    # slight de-spike so that glints do not survive
    ang = (np.arange(IRIS_A) + 0.5) / IRIS_A * 2 * np.pi - np.pi  # -pi..pi, 0 = right, +pi/2 = down
    rho = (np.arange(IRIS_R) + 0.5) / IRIS_R
    rad = PUPIL_R * 0.92 + rho * (IRIS_OUT - PUPIL_R * 0.92)
    xs = PUPIL_C[0] + np.cos(ang)[None, :] * rad[:, None]
    ys = PUPIL_C[1] + np.sin(ang)[None, :] * rad[:, None]
    tex = bilinear(L, xs, ys)  # (IRIS_R, IRIS_A)
    # inpaint the top sector (window reflection, lashes, lid shadow) from the clean bottom sector
    a_deg = np.degrees(ang)
    top = np.clip(1 - (np.abs(a_deg + 90) - 62) / 22, 0, 1)  # 1 inside +-62 deg of straight up
    top = top * top * (3 - 2 * top)
    mirror = tex[:, ::-1]  # angle -> -angle: top <- bottom
    tex = tex * (1 - top[None, :]) + mirror * 0.9 * top[None, :]
    # the horizontal grey streak of the reflection on the right
    # tone: stretch so that fibres read; keep a floor so that the iris is a lit lattice
    lo_, hi_ = np.percentile(tex, 4), np.percentile(tex, 96)
    t = np.clip((tex - lo_) / (hi_ - lo_), 0, 1)
    return 0.12 + 0.76 * (t * t * (3 - 2 * t))  # soft shoulder: no clipped patches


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
    out = Path(args[1]) if len(args) > 1 else Path(__file__).resolve().parents[1] / "src/eye-photo/assets.generated.ts"
    im = Image.open(src).convert("RGB")
    im = im.resize((WORK_W, round(im.height * WORK_W / im.width)), Image.LANCZOS)
    photo = np.asarray(im)

    up, lo = margin_curves()
    ink, raw, edge = skin_layer(photo, up, lo)
    iris = iris_layer(photo)

    edge_u8 = np.clip(edge * 255 + 0.5, 0, 255).astype(np.uint8)
    skin_u8 = np.clip(ink * 255 + 0.5, 0, 255).astype(np.uint8)
    iris_u8 = np.clip(iris * 255 + 0.5, 0, 255).astype(np.uint8)
    open_u16 = np.stack([np.round(up * 16), np.round(lo * 16)]).astype("<u2")

    lines = [
        "// Generated by packages/themes/scripts/gen-eye-photo.py - do not edit.",
        "// Source: see ASSETS.md (CC0 photograph of a human eye, converted to derived layers).",
        f"export const SKIN_W = {SKIN_W};",
        f"export const SKIN_H = {SKIN_H};",
        f"export const IRIS_A = {IRIS_A};",
        f"export const IRIS_R = {IRIS_R};",
        f"export const SKIN_B64 =\n  '{b64(skin_u8)}';",
        f"export const OPEN_B64 =\n  '{b64(open_u16)}';",
        f"export const EDGE_B64 =\n  '{b64(edge_u8)}';",
        f"export const IRIS_B64 =\n  '{b64(iris_u8)}';",
        "",
    ]
    out.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print("wrote", out, out.stat().st_size, "bytes")

    if preview:
        preview.mkdir(parents=True, exist_ok=True)
        Image.fromarray(skin_u8).resize((SKIN_W * 3, SKIN_H * 3), Image.NEAREST).save(preview / "skin.png")
        Image.fromarray(iris_u8).resize((IRIS_A * 3, IRIS_R * 6), Image.NEAREST).save(preview / "iris.png")
        Image.fromarray(np.clip(raw * 255, 0, 255).astype(np.uint8)).resize((SKIN_W * 3, SKIN_H * 3)).save(preview / "skin_raw.png")


if __name__ == "__main__":
    main()
