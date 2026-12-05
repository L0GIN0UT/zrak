"""Builds the embedded layers of the `statue` and `skull` themes from one museum photograph each.

Usage (Python 3.12 via uv, nothing is installed globally):

    uv run --with opencv-python-headless==5.1.0.95 --with pillow==13.0.0 --with numpy==2.5.5 \
        python -I packages/themes/scripts/gen-face.py <statue|skull> <source.jpg> [out.ts] [--preview DIR]

The sources are listed in src/statue/ASSETS.md and src/skull/ASSETS.md (CC0 museum photographs).
The output is deterministic for the pinned versions (GrabCut is seeded). Layers, all 168 x 74
bytes (one texel per cell of the design grid), row-major, written base64 to the TypeScript module:

  tone   the picture as an "ink" tone: illumination partly flattened, local contrast, black and
         white points, highlight shoulder; the head fills ~85 % of the frame height, the
         background and the shoulders fall to black.
  body   albedo / occupancy: 255 on lit material, 0 on the background and in deep cavities (the
         sockets, the nasal opening), so that relighting can never fill a cavity with light.
  jaw    soft mask of the part that moves: the lower jaw (skull) or the chin below the lips (statue).

The module also carries the geometry the theme needs (eye centres and socket size in cells, the
direction of the light in the photograph).
"""

from __future__ import annotations

import base64
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

COLS, ROWS, ASPECT = 168, 74, 0.7
GRID_ASPECT = COLS * ASPECT / ROWS  # width / height of the grid in pixels
WORK = 4  # working texels per cell
cv2.setRNGSeed(1)
cv2.setNumThreads(1)

# Geometry is in pixels of the source photograph. `top`, `height`, `cx` place the frame (aspect of
# the grid); the head ends up at `height` of the frame.
CONFIGS = {
    "statue": dict(
        top=-130, height=3450, cx=2150, rect=(100, 0, 3300, 3400),
        inpaint=[], cut=[[(0, 3380), (3888, 3380), (3888, 5184), (0, 5184)]],
        fg=[[(1500, 1200), (3000, 1200), (3050, 2700), (2300, 3050), (1700, 2700)], [(1000, 600), (3000, 600), (3100, 1500), (900, 1500)]],
        eyes=[(1786, 1527), (2707, 1613)], eye_r=(6.5, 3.2),
        jaw=[[(1500, 2330), (3100, 2330), (3300, 3500), (1300, 3500)]],
        light=(-0.4, -0.3, 0.85),
        lo=6.0, hi=99.7, gamma=1.05, local=1.0, clahe=2.6, flat=0.45, toe=0.06,
        fade=(2960, 3200), detail=1.4, cavity=0.0,
    ),
    "skull": dict(
        top=-30, height=1900, cx=1130, rect=(60, 20, 1750, 1900),
        inpaint=[[(0, 1380), (560, 1330), (735, 1330), (760, 1420), (560, 1590), (330, 1700), (0, 1720)]],
        cut=[[(700, 1790), (1833, 1790), (1833, 2500), (700, 2500)], [(0, 1500), (720, 1500), (800, 1640), (800, 2500), (0, 2500)]],
        fg=[[(920, 220), (1350, 280), (1600, 640), (1450, 1100), (1250, 1500), (1000, 1700), (850, 1600), (780, 1350), (600, 1000), (560, 700), (700, 380)]],
        eyes=[(655, 800), (1140, 810)], eye_r=(5.0, 3.6),
        jaw=[[(560, 1350), (1000, 1340), (1300, 1280), (1470, 1150), (1520, 1000), (1900, 1000), (1900, 1900), (400, 1900)]],
        light=(-0.25, -0.65, 0.7),
        lo=3.0, hi=99.6, gamma=0.8, local=1.0, clahe=2.6, flat=0.7, toe=0.14,
        fade=(1790, 1860), detail=0.5, cavity=0.12,
    ),
}


def b64(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode("ascii")


def load_gray(path: Path, inpaint) -> tuple[np.ndarray, np.ndarray]:
    im = cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_COLOR)
    if inpaint:
        hole = np.zeros(im.shape[:2], np.uint8)
        for poly in inpaint:
            cv2.fillPoly(hole, [np.array(poly, np.int32)], 255)
        hole = cv2.dilate(hole, np.ones((9, 9), np.uint8))
        small = cv2.resize(im, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
        hs = cv2.resize(hole, (small.shape[1], small.shape[0]), interpolation=cv2.INTER_NEAREST)
        small = cv2.inpaint(small, hs, 12, cv2.INPAINT_TELEA)
        up = cv2.resize(small, (im.shape[1], im.shape[0]), interpolation=cv2.INTER_CUBIC)
        im = np.where(hole[..., None] > 0, up, im)
    return im, cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255


def subject_mask(im: np.ndarray, cfg) -> np.ndarray:
    h0, w0 = im.shape[:2]
    sc = 0.25
    small = cv2.resize(im, None, fx=sc, fy=sc, interpolation=cv2.INTER_AREA)
    r = tuple(int(v * sc) for v in cfg["rect"])
    rect = (r[0], r[1], r[2] - r[0], r[3] - r[1])
    gm = np.zeros(small.shape[:2], np.uint8)
    gm[rect[1]:rect[1] + rect[3], rect[0]:rect[0] + rect[2]] = cv2.GC_PR_FGD
    for poly in cfg.get("fg", []):  # polygons that are certainly the subject
        cv2.fillPoly(gm, [np.array([(int(x * sc), int(y * sc)) for x, y in poly], np.int32)], cv2.GC_FGD)
    cv2.grabCut(small, gm, None, np.zeros((1, 65)), np.zeros((1, 65)), 8, cv2.GC_INIT_WITH_MASK)
    m = np.where((gm == 1) | (gm == 3), 255, 0).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    m = cv2.GaussianBlur(m, (0, 0), 2.0)
    m = cv2.resize(m, (w0, h0), interpolation=cv2.INTER_LINEAR)
    for poly in cfg["cut"]:
        cv2.fillPoly(m, [np.array(poly, np.int32)], 0)
    return m.astype(np.float32) / 255


def frame(src: np.ndarray, cfg, fill=0.0) -> np.ndarray:
    """The 16:9-ish frame of the design grid cut out of `src` (black padding outside the photo)."""
    h = cfg["height"]
    w = int(round(h * GRID_ASPECT))
    x0, y0 = int(cfg["cx"] - w / 2), cfg["top"]
    out = np.full((h, w), fill, np.float32)
    h0, w0 = src.shape[:2]
    sx0, sy0, sx1, sy1 = max(0, x0), max(0, y0), min(w0, x0 + w), min(h0, y0 + h)
    out[sy0 - y0:sy1 - y0, sx0 - x0:sx1 - x0] = src[sy0:sy1, sx0:sx1]
    return out


def poly_layer(polys, cfg) -> np.ndarray:
    h = cfg["height"]
    w = int(round(h * GRID_ASPECT))
    x0, y0 = int(cfg["cx"] - w / 2), cfg["top"]
    m = np.zeros((h, w), np.uint8)
    for poly in polys:
        cv2.fillPoly(m, [np.array([(x - x0, y - y0) for x, y in poly], np.int32)], 255)
    return m.astype(np.float32) / 255


def to_cells(a: np.ndarray, size=(COLS, ROWS)) -> np.ndarray:
    return cv2.resize(a, size, interpolation=cv2.INTER_AREA)


def build(cfg, src_path: Path):
    im, gray = load_gray(src_path, cfg["inpaint"])
    mask = subject_mask(im, cfg)
    g = frame(gray, cfg)
    m = frame(mask, cfg)
    h = cfg["height"]
    work = (COLS * WORK, ROWS * WORK)
    g = cv2.resize(g, work, interpolation=cv2.INTER_AREA)
    m = np.clip(cv2.resize(m, work, interpolation=cv2.INTER_AREA), 0, 1)

    yy = np.arange(work[1]) / work[1] * h + cfg["top"]
    f0, f1 = cfg["fade"]
    fade = np.clip(1 - (yy - f0) / (f1 - f0), 0, 1)[:, None]
    fade = fade * fade * (3 - 2 * fade)

    fl = cfg["flat"]
    if fl:
        sig = 11 * WORK
        den = cv2.GaussianBlur(m, (0, 0), sig) + 1e-3
        b = np.clip(cv2.GaussianBlur(g * m, (0, 0), sig) / den, 0.12, 1)
        g = np.clip(g / (b ** fl) * (0.55 ** fl), 0, 1.6) / 1.2
    g8 = np.clip(g * 255, 0, 255).astype(np.uint8)
    clahe = cv2.createCLAHE(clipLimit=cfg["clahe"], tileGridSize=(10, 6)).apply(g8).astype(np.float32) / 255
    blur = cv2.GaussianBlur(g, (0, 0), 3.5 * WORK)
    mix = g * (1 - 0.6 * cfg["local"]) + clahe * 0.6 * cfg["local"]
    l2 = mix + cfg["detail"] * (g - blur)
    sel = m > 0.6
    lo, hi = np.percentile(l2[sel], [cfg["lo"], cfg["hi"]])
    v = np.clip((l2 - lo) / (hi - lo), 0, 1) ** cfg["gamma"]
    toe = cfg["toe"]
    v = np.clip((v - toe) / (1 - toe), 0, 1)
    # highlight shoulder: a bright plane keeps its modelling instead of clipping to a flat lattice
    v = np.where(v > 0.8, 0.8 + (v - 0.8) * 0.75, v)
    tone = v * m * fade

    tone_c = np.clip(to_cells(tone), 0, 1)
    body = np.clip(to_cells(m * fade), 0, 1)
    if cfg["cavity"] > 0:
        soft = cv2.GaussianBlur(tone_c, (0, 0), 1.6)
        cav = 1 - np.clip((soft - cfg["cavity"]) / 0.1, 0, 1)
        # only cavities inside the head, not its outline (a cell ring around the body stays as is)
        inner = cv2.erode((body > 0.9).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32)
        body = body * (1 - cav * inner)
    jaw = np.clip(cv2.GaussianBlur(to_cells(poly_layer(cfg["jaw"], cfg)), (0, 0), 0.7), 0, 1)

    w = int(round(h * GRID_ASPECT))
    x0, y0 = int(cfg["cx"] - w / 2), cfg["top"]
    eyes = [((ex - x0) / w * COLS, (ey - y0) / h * ROWS) for ex, ey in cfg["eyes"]]
    return tone_c, body, jaw, eyes


def u8(a: np.ndarray) -> np.ndarray:
    return np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8)


def main() -> None:
    argv = sys.argv[1:]
    preview = None
    if "--preview" in argv:
        k = argv.index("--preview")
        preview = Path(argv[k + 1])
        argv = argv[:k] + argv[k + 2:]
    if len(argv) < 2 or argv[0] not in CONFIGS:
        sys.exit(__doc__)
    name, src = argv[0], Path(argv[1])
    cfg = CONFIGS[name]
    out = Path(argv[2]) if len(argv) > 2 else Path(__file__).resolve().parents[1] / f"src/{name}/assets.generated.ts"
    tone, body, jaw, eyes = build(cfg, src)
    lx, ly, lz = cfg["light"]
    meta = "\n".join(
        [
            "{",
            "  eyes: [",
            f"    [{eyes[0][0]:.2f}, {eyes[0][1]:.2f}],",
            f"    [{eyes[1][0]:.2f}, {eyes[1][1]:.2f}],",
            "  ],",
            f"  eyeR: [{cfg['eye_r'][0]}, {cfg['eye_r'][1]}],",
            f"  light: [{lx}, {ly}, {lz}],",
            "} as const",
        ]
    )
    lines = [
        "// Generated by packages/themes/scripts/gen-face.py - do not edit.",
        "// Source: see ASSETS.md (CC0 museum photograph, converted to derived layers).",
        f"export const FACE_COLS = {COLS};",
        f"export const FACE_ROWS = {ROWS};",
        f"export const FACE_META = {meta};",
        f"export const TONE_B64 =\n  '{b64(u8(tone))}';",
        f"export const BODY_B64 =\n  '{b64(u8(body))}';",
        f"export const JAW_B64 =\n  '{b64(u8(jaw))}';",
        "",
    ]
    out.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print("wrote", out, out.stat().st_size, "bytes")
    if preview:
        preview.mkdir(parents=True, exist_ok=True)
        for key, a in (("tone", tone), ("body", body), ("jaw", jaw)):
            Image.fromarray(u8(a)).resize((COLS * 6, ROWS * 6), Image.NEAREST).save(preview / f"{name}-{key}.png")


if __name__ == "__main__":
    main()
