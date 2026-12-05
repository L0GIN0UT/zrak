"""Builds the point-cloud module of a 3D head theme from a CC0 triangle mesh (binary STL).

Usage:
    uv run --with numpy==2.5.5 --with scipy==1.17.1 --with pillow==13.0.0 python -I \
        packages/themes/scripts/gen-head.py <statue|skull> <mesh.stl> [out.ts] [--preview DIR] [--lean DEG]

The input file is checked against the SHA-1 recorded for the subject (see the ASSETS.md next to the
theme); a different file stops the run. `--lean` overrides the statue's pitch correction in degrees
(default: the value in CONFIGS); nothing is read from the environment.

The mesh is sampled by area, pooled into a uniform point set (one point per voxel: mean position and
mean normal), lit by a view based ambient occlusion pass and quantised. The theme rasterises the
points itself each frame (z-buffer in typed arrays), so the file holds no triangles and no photo.
Deterministic: seeded sampling, no clock. Units of the output are rows of the design grid.
"""
import base64
import hashlib
import sys
from pathlib import Path

import numpy as np

SAMPLES = 900_000
AO_DIRS = 40
AO_RES = 640
ROWS = 74

CONFIGS = {
    # Head and neck of Hera Barberini (cast, Statens Museum for Kunst, KAS622). Model: z up, face toward -y.
    "statue": dict(
        up=(0, 0, 1),
        front=(0.0, -1.0, 0.0),
        keep=lambda p: p[:, 2] > 52.0,
        lean=-19.0,  # degrees, head pitch correction (the cast bows forward)
        sha1="603ce42eadf3e88295ae2618b9f62e273925a6ea",
        front_share=0.72,  # only the front +-45 degrees is ever shown: spend the points there
        cut=60.0,
        points=15000,
        height=70.0,
        split=False,
        ao_gain=1.0,
    ),
    # Anatomical skull with a separate mandible and separate teeth (CC0, Blender Studio).
    "skull": dict(
        up=(0, 0, 1),
        front=(0.0, -1.0, 0.0),
        keep=None,
        sha1="ce83b44f46449ce9b8d2697af9ba865486b854ee",
        points=17000,
        height=66.0,
        split=True,
        jaw_z=0.275,
        ao_gain=1.0,
    ),
}


def check_sha1(path, expected):
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    if h.hexdigest() != expected:
        sys.exit(f"{path}: SHA-1 {h.hexdigest()} does not match the expected {expected}; wrong or damaged mesh")


def load_stl(path):
    with open(path, "rb") as f:
        f.seek(80)
        n = int(np.frombuffer(f.read(4), "<u4")[0])
        a = np.frombuffer(
            f.read(50 * n), dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]), count=n
        )
    return a["v"].astype(np.float32)


def triangle_labels(tri):
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components

    n = len(tri)
    v = tri.reshape(-1, 3)
    q = np.round((v - v.min(0)) / 1e-6).astype(np.int64)
    key = (q[:, 0] << 42) | (q[:, 1] << 21) | q[:, 2]
    _, inv = np.unique(key, return_inverse=True)
    inv = inv.reshape(n, 3)
    m = inv.max() + 1
    a = np.concatenate([inv[:, 0], inv[:, 1]])
    b = np.concatenate([inv[:, 1], inv[:, 2]])
    _, lab = connected_components(coo_matrix((np.ones(len(a)), (a, b)), shape=(m, m)), directed=False)
    return lab[inv[:, 0]]


def basis(cfg):
    up = np.array(cfg["up"], np.float64)
    up /= np.linalg.norm(up)
    fr = np.array(cfg["front"], np.float64)
    fr -= up * fr.dot(up)
    fr /= np.linalg.norm(fr)
    right = np.cross(up, fr)  # x = y cross z
    return np.stack([right, up, fr])  # rows: new x, y, z axes in model coordinates


def sample(tri, n, seed=7):
    rng = np.random.default_rng(seed)
    e1 = tri[:, 1] - tri[:, 0]
    e2 = tri[:, 2] - tri[:, 0]
    cr = np.cross(e1, e2)
    area = np.linalg.norm(cr, axis=1) / 2
    idx = rng.choice(len(tri), size=n, p=area / area.sum())
    u = rng.random((n, 2))
    m = u.sum(1) > 1
    u[m] = 1 - u[m]
    pts = tri[idx, 0] + e1[idx] * u[:, :1] + e2[idx] * u[:, 1:]
    nrm = cr[idx] / np.maximum(np.linalg.norm(cr[idx], axis=1, keepdims=True), 1e-20)
    return pts, nrm, idx


def pool(pts, nrm, part, count):
    """One point per voxel (mean position and normal), voxel size found by bisection."""
    lo, hi = 1e-4, 1.0
    ext = pts.max(0) - pts.min(0)
    scale = ext.max()

    def run(size):
        g = np.floor((pts - pts.min(0)) / (size * scale)).astype(np.int64)
        key = (g[:, 0] << 40) | (g[:, 1] << 20) | g[:, 2]
        key = key * 2 + part
        return np.unique(key, return_inverse=True)

    for _ in range(18):
        mid = (lo * hi) ** 0.5
        k = len(run(mid)[0])
        if k > count:
            lo = mid
        else:
            hi = mid
    uniq, inv = run(hi)
    c = np.bincount(inv).astype(np.float64)
    p = np.stack([np.bincount(inv, pts[:, i]) for i in range(3)], 1) / c[:, None]
    nm = np.stack([np.bincount(inv, nrm[:, i]) for i in range(3)], 1)
    nm /= np.maximum(np.linalg.norm(nm, axis=1, keepdims=True), 1e-9)
    pt = np.zeros(len(uniq), np.int8)
    pt[inv] = part
    return p, nm, pt


def fib_dirs(n):
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * i / n)
    th = np.pi * (1 + 5**0.5) * i
    return np.stack([np.cos(th) * np.sin(phi), np.cos(phi), np.sin(th) * np.sin(phi)], 1)


def ambient_occlusion(dense, pts, nrm, radius):
    """Visibility of each point from AO_DIRS directions (cosine weighted), by depth maps of `dense`."""
    num = np.zeros(len(pts))
    den = np.zeros(len(pts))
    for d in fib_dirs(AO_DIRS):
        d = d / np.linalg.norm(d)
        a = np.cross(d, [0.0, 1.0, 0.0] if abs(d[1]) < 0.9 else [1.0, 0.0, 0.0])
        a /= np.linalg.norm(a)
        b = np.cross(d, a)
        s = (AO_RES - 2) / (2 * radius)
        def proj(p):
            return (
                np.clip(((p @ a) * s + AO_RES / 2).astype(np.int64), 0, AO_RES - 1),
                np.clip(((p @ b) * s + AO_RES / 2).astype(np.int64), 0, AO_RES - 1),
                p @ d,
            )
        ux, uy, ud = proj(dense)
        zb = np.full(AO_RES * AO_RES, -1e9)
        np.maximum.at(zb, uy * AO_RES + ux, ud)
        px, py, pd = proj(pts)
        vis = pd >= zb[py * AO_RES + px] - 2.2 / s
        w = np.maximum(0.0, nrm @ d)
        num += w * vis
        den += w
    return num / np.maximum(den, 1e-6)


def oct_encode(n):
    n = n / np.abs(n).sum(1, keepdims=True)
    x, y, z = n[:, 0], n[:, 1], n[:, 2]
    neg = z < 0
    ox = np.where(neg, (1 - np.abs(y)) * np.where(x >= 0, 1, -1), x)
    oy = np.where(neg, (1 - np.abs(x)) * np.where(y >= 0, 1, -1), y)
    return np.clip(np.round((ox * 0.5 + 0.5) * 255), 0, 255).astype(np.uint8), np.clip(
        np.round((oy * 0.5 + 0.5) * 255), 0, 255
    ).astype(np.uint8)


def render_preview(pts, nrm, jaw, path, rot):
    from PIL import Image

    W, H = 360, 440
    tiles = []
    for deg in rot:
        a = np.radians(deg)
        R = np.array([[np.cos(a), 0, np.sin(a)], [0, 1, 0], [-np.sin(a), 0, np.cos(a)]])
        p = pts @ R.T
        n = nrm @ R.T
        s = H * 0.5 / 40
        x = (p[:, 0] * s / 0.7 * 0.7 + W / 2).astype(int)
        y = (H / 2 - p[:, 1] * s).astype(int)
        img = np.zeros((H, W))
        order = np.argsort(p[:, 2])
        L = np.array([-0.5, 0.5, 0.7])
        L /= np.linalg.norm(L)
        sh = np.clip(n @ L, 0, 1)
        for dx in (0, 1, 2):
            for dy in (0, 1):
                xx = np.clip(x[order] + dx - 1, 0, W - 1)
                yy = np.clip(y[order] + dy, 0, H - 1)
                img[yy, xx] = sh[order]
        tiles.append(img)
    Image.fromarray((np.hstack(tiles) * 255).astype(np.uint8)).save(path)


def main():
    argv = sys.argv[1:]
    preview = None
    if "--preview" in argv:
        i = argv.index("--preview")
        preview = Path(argv[i + 1])
        del argv[i : i + 2]
    lean = None
    if "--lean" in argv:
        i = argv.index("--lean")
        lean = float(argv[i + 1])
        del argv[i : i + 2]
    if len(argv) < 2 or argv[0] not in CONFIGS:
        sys.exit(__doc__)
    name = argv[0]
    cfg = dict(CONFIGS[name])
    if lean is not None:
        cfg["lean"] = lean
    check_sha1(argv[1], cfg["sha1"])
    out = Path(argv[2]) if len(argv) > 2 else Path(__file__).resolve().parents[1] / f"src/{name}/assets.generated.ts"
    tri = load_stl(argv[1])
    part_of_tri = np.zeros(len(tri), np.int8)
    if cfg["split"]:
        lab = triangle_labels(tri)
        cnt = np.bincount(lab)
        order = np.argsort(-cnt)
        cran = order[0]
        cen_z = np.bincount(lab, tri[:, :, 2].mean(1)) / np.maximum(cnt, 1)
        jaw_labels = {int(order[1])} | {int(l) for l in order[2:] if cnt[l] > 0 and cen_z[l] < cfg["jaw_z"]}
        part_of_tri = np.isin(lab, list(jaw_labels)).astype(np.int8)
        print("components", len(cnt), "jaw triangles", int(part_of_tri.sum()), "of", len(tri))
    B = basis(cfg)
    pts, nrm, idx = sample(tri, SAMPLES)
    part = part_of_tri[idx]
    if cfg["keep"] is not None:  # the crop is decided in model coordinates
        mask = cfg["keep"](pts)
        pts, nrm, part = pts[mask], nrm[mask], part[mask]
    pts = pts.astype(np.float64) @ B.T
    nrm = nrm.astype(np.float64) @ B.T
    if cfg.get("lean"):
        # the cast bows forward: pitch it upright about the neck, then cut the neck level
        ycut = cfg["cut"]
        near = pts[(pts[:, 1] > ycut) & (pts[:, 1] < ycut + 12)]
        piv = np.array([0.0, ycut, near[:, 2].mean()])
        a = np.radians(cfg["lean"])
        ca, sa = np.cos(a), np.sin(a)
        R = np.array([[1, 0, 0], [0, ca, -sa], [0, sa, ca]])
        pts = (pts - piv) @ R.T + piv
        nrm = nrm @ R.T
        m = pts[:, 1] > ycut
        pts, nrm, part = pts[m], nrm[m], part[m]
    # rotation axis through the middle of the point cloud (x, z of the view frame), base at the bottom
    lo, hi = pts.min(0), pts.max(0)
    centre = np.array([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2])
    if name == "statue":
        # the axis goes through the head, not through the (wider) shoulders: use the upper third
        top = pts[pts[:, 1] > lo[1] + (hi[1] - lo[1]) * 0.45]
        centre[0] = (top[:, 0].min() + top[:, 0].max()) / 2
        centre[2] = (top[:, 2].min() + top[:, 2].max()) / 2
    k = cfg["height"] / (hi[1] - lo[1])
    pts = (pts - centre) * k
    pts_d = pts.copy()
    nrm_d = nrm.copy()
    radius = float(np.linalg.norm(pts, axis=1).max()) * 1.02
    if cfg.get("front_share"):
        front = nrm[:, 2] > 0.35
        n_front = int(cfg["points"] * cfg["front_share"])
        pf, nf, tf = pool(pts[front], nrm[front], part[front], n_front)
        pb, nb, tb = pool(pts[~front], nrm[~front], part[~front], cfg["points"] - n_front)
        p, nm, pt = np.concatenate([pf, pb]), np.concatenate([nf, nb]), np.concatenate([tf, tb])
    else:
        p, nm, pt = pool(pts, nrm, part, cfg["points"])
    ao = ambient_occlusion(pts_d, p, nm, radius)
    ao = np.clip(ao ** (1.4 * cfg["ao_gain"]), 0, 1)
    print("points", len(p), "radius", round(radius, 1))

    meta = {}

    def fmt(v):
        v = round(float(v), 4)
        return str(int(v)) if v == int(v) else repr(v)

    if name == "skull":
        # mandible hinge: the top of the condyles; the axis runs along x
        jp = p[pt == 1]
        top = jp[jp[:, 1] > np.percentile(jp[:, 1], 88)]
        topz = top[top[:, 2] < np.percentile(top[:, 2], 40)]  # the condyles are the rear-most peaks
        h = topz.mean(0)
        meta["hinge"] = [0.0, float(h[1]), float(h[2])]
    mn, mx = p.min(0), p.max(0)
    q = np.round((p - mn) / (mx - mn) * 65535).astype(np.uint16)
    ox, oy = oct_encode(nm)
    fl = (np.clip(np.round(ao * 127), 0, 127).astype(np.uint8)) | (pt.astype(np.uint8) << 7)
    n = len(p)
    blob = (
        q[:, 0].astype("<u2").tobytes()
        + q[:, 1].astype("<u2").tobytes()
        + q[:, 2].astype("<u2").tobytes()
        + ox.tobytes()
        + oy.tobytes()
        + fl.tobytes()
    )
    b64 = base64.b64encode(blob).decode()
    lines = [
        "// Generated by packages/themes/scripts/gen-head.py - do not edit.",
        "// Source: see ASSETS.md (CC0 3D mesh, converted to a quantised point cloud).",
        f"export const HEAD_COUNT = {n};",
        "export const HEAD_META = {",
        f"  min: [{fmt(mn[0])}, {fmt(mn[1])}, {fmt(mn[2])}],",
        f"  max: [{fmt(mx[0])}, {fmt(mx[1])}, {fmt(mx[2])}],",
        f"  radius: {fmt(radius)},",
    ]
    if "hinge" in meta:
        hh = meta["hinge"]
        lines.append(f"  hinge: [{fmt(hh[0])}, {fmt(hh[1])}, {fmt(hh[2])}],")
    else:
        lines.append("  hinge: [0, 0, 0],")
    lines += ["} as const;", f"export const HEAD_B64 =\n  '{b64}';", ""]
    out.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print("wrote", out, out.stat().st_size, "bytes")
    if preview:
        preview.mkdir(parents=True, exist_ok=True)
        shade = nm * 1.0
        render_preview(p, nm, pt, preview / f"{name}-pts.png", (0, 90, 180, 270))
        np.save(preview / f"{name}-pts.npy", np.concatenate([p, nm, ao[:, None], pt[:, None]], axis=1))


if __name__ == "__main__":
    main()
