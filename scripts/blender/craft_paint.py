# The crafts' shared atlas (scripts/blender/craft.py): every stuff the five stations and their pieces are made of, painted
# by numpy into one colour image (1024 px) and one normal map (512 px, from the same heights). Deterministic: seeded noise,
# no photographs, nothing downloaded. Tiles are near-neutral where a mesh's own colours tint them (clay, glaze, stone, turned wood, enamel).
import os

import bpy
import numpy as np


SIZE = 1024
# name: (x, y, w, h) in pixels from the top left.
TILES = {
    "canvas": (0, 0, 1024, 208),
    "wood": (0, 208, 512, 112), "darkwood": (0, 320, 512, 112), "palewood": (0, 432, 512, 112), "wornwood": (0, 544, 512, 112),
    "turnwood": (512, 208, 512, 128), "enamel": (512, 336, 256, 128),
    "clay": (0, 656, 256, 128), "glaze": (256, 656, 128, 128), "endgrain": (384, 656, 64, 64), "steel": (448, 656, 64, 64),
    "iron": (384, 720, 64, 64), "linen": (448, 720, 64, 64),
    "roughstone": (512, 464, 256, 256), "stone": (768, 464, 256, 256),
    "bristle": (512, 720, 128, 64), "plain": (640, 720, 64, 64), "concrete": (704, 720, 128, 64), "paint": (832, 720, 192, 64),
}


def uv_of(tile, u, v):
    """A tile's own 0..1 (v up) as the atlas's glTF coordinates (v down), a little inside its edges."""
    x, y, w, h = TILES[tile]
    pad = 3
    return (x + pad + np.clip(u, 0, 1) * (w - 2 * pad)) / SIZE, (y + pad + (1 - np.clip(v, 0, 1)) * (h - 2 * pad)) / SIZE


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def noise(w, h, fx, fy, seed):
    """Value noise, fx by fy cells over the tile, 0..1."""
    rng = np.random.default_rng(seed)
    grid = rng.random((int(np.ceil(fy)) + 2, int(np.ceil(fx)) + 2))
    x, y = np.linspace(0, fx, w, endpoint=False), np.linspace(0, fy, h, endpoint=False)
    xi, yi = x.astype(int), y.astype(int)
    xf, yf = smooth(x - xi)[None, :], smooth(y - yi)[:, None]
    a, b = grid[yi][:, xi], grid[yi][:, xi + 1]
    c, d = grid[yi + 1][:, xi], grid[yi + 1][:, xi + 1]
    return (a * (1 - xf) + b * xf) * (1 - yf) + (c * (1 - xf) + d * xf) * yf


def fbm(w, h, fx, fy, seed, octaves=4):
    out, amp, total = np.zeros((h, w)), 1.0, 0.0
    for o in range(octaves):
        out += amp * noise(w, h, fx * 2 ** o, fy * 2 ** o, seed + o * 101)
        total += amp
        amp *= 0.5
    return out / total


def mix(a, b, t):
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    return a + (b - a) * np.asarray(t)[..., None]


def wood(w, h, seed, early, late, knots=2, worn=0.0):
    """Flat-sawn boards, the grain along x: cathedral rings bent round a knot or two, fine pores, a silky variation."""
    y, x = np.mgrid[0:h, 0:w].astype(float)
    rng = np.random.default_rng(seed)
    across = y / h * 5.5 + (fbm(w, h, 3, 1.5, seed) - 0.5) * 3.2
    for _ in range(knots):
        kx, ky, r = rng.uniform(0.1, 0.9) * w, rng.uniform(0.2, 0.8) * h, rng.uniform(5, 8)
        d = np.sqrt(((x - kx) / 3.0) ** 2 + (y - ky) ** 2)
        across += 2.2 * np.exp(-(d / (r * 1.8)) ** 2)
    ring = (across * 1.7) % 1.0
    line = smooth(ring) * (1 - smooth((ring - 0.86) / 0.14))
    fibre = noise(w, h, 26, h / 1.6, seed + 7)
    pores = (noise(w, h, 60, h / 1.1, seed + 9) > 0.8) * noise(w, h, 9, 5, seed + 11)
    tone = 0.62 * line + 0.3 * (fibre - 0.5) + 0.35 * (fbm(w, h, 4, 2, seed + 13) - 0.5)
    c = mix(early, late, np.clip(tone, 0, 1))
    c *= (1 - 0.16 * pores)[..., None]
    height = 0.5 - 0.25 * line - 0.5 * pores + 0.25 * fibre
    if worn:
        # Scratches, dents and old stains of a bench that is worked on.
        for _ in range(46):
            x0, y0, a, n = rng.uniform(0, w), rng.uniform(0, h), rng.normal(0, 0.5), rng.uniform(12, 90)
            t = np.linspace(0, 1, 140)
            px, py = (x0 + np.cos(a) * n * t).astype(int), (y0 + np.sin(a) * n * t).astype(int)
            ok = (px >= 0) & (px < w) & (py >= 0) & (py < h)
            c[py[ok], px[ok]] *= rng.uniform(0.62, 0.86)
            height[py[ok], px[ok]] -= 0.7
        stain = smooth((fbm(w, h, 5, 2, seed + 31) - 0.52) * 6)
        c = mix(c, c * np.array([0.7, 0.66, 0.62]), stain * worn)
    return c, height


def clay(w, h):
    """Wet thrown clay: the fingers' rings along x, streaks of slip; near-white, tinted by the mesh."""
    y = np.mgrid[0:h, 0:w][0] / h
    wob = (fbm(w, h, 3, 2, 41) - 0.5) * 0.06
    rings = 0.5 + 0.5 * np.sin((y + wob) * 2 * np.pi * 11)
    fine = noise(w, h, 5, h / 2.0, 42)
    grit = noise(w, h, w / 2, h / 2, 43)
    tone = 0.92 + 0.09 * (rings - 0.5) + 0.12 * (fine - 0.5) + 0.05 * (grit - 0.5) + 0.12 * (fbm(w, h, 4, 3, 44) - 0.5)
    return np.repeat(tone[..., None], 3, 2) * np.array([1.0, 0.985, 0.965]), 1.1 * rings + 0.35 * fine + 0.12 * grit


def glaze(w, h):
    """Stoneware glaze: pooled lighter and darker, iron speckles, a faint crackle."""
    pool = fbm(w, h, 3, 4, 51)
    specks = smooth((noise(w, h, 44, 44, 52) - 0.86) * 12)
    tone = 0.74 + 0.42 * (pool - 0.5)
    c = np.repeat(tone[..., None], 3, 2) + 0.1 * (fbm(w, h, 2, 6, 53) - 0.5)[..., None] * np.array([1.0, 0.4, -0.5])
    return mix(c, np.array([0.28, 0.2, 0.14]), specks * 0.8), 0.25 * pool


def endgrain(w, h):
    y, x = np.mgrid[0:h, 0:w].astype(float)
    r = np.hypot(x - w * 0.3, y + h * 0.7) / 5.2 + (fbm(w, h, 3, 3, 61) - 0.5) * 1.2
    ring = r % 1.0
    return mix((0.76, 0.6, 0.42), (0.52, 0.37, 0.23), smooth(ring)) * (0.9 + 0.2 * noise(w, h, 32, 32, 62))[..., None], 0.3 * ring


def metal(w, h, seed, base, spread, brushed):
    n = noise(w, h, 3, h / 1.2, seed) if brushed else fbm(w, h, 9, 9, seed)
    tone = 1 + spread * (n - 0.5) + 0.5 * spread * (fbm(w, h, 3, 3, seed + 1) - 0.5)
    return np.asarray(base)[None, None, :] * tone[..., None], (0.25 if brushed else 0.9) * n


def linen(w, h):
    y, x = np.mgrid[0:h, 0:w]
    warp, weft = np.abs(np.sin(x * np.pi / 4)), np.abs(np.sin(y * np.pi / 4))
    over = ((x // 4 + y // 4) % 2) * 1.0
    height = over * warp + (1 - over) * weft
    return np.repeat((0.84 + 0.14 * height + 0.05 * (noise(w, h, 20, 20, 71) - 0.5))[..., None], 3, 2) * np.array([1.0, 0.975, 0.925]), height


def bristle(w, h):
    """A brush's hair: strands side by side, a little aslant."""
    y, x = np.mgrid[0:h, 0:w].astype(float)
    s = (y * 1.0 + x * 0.22 + 2.2 * (fbm(w, h, 4, 2, 81) - 0.5)) / 5.2
    strand = np.sqrt(np.clip(1 - (2 * (s % 1.0) - 1) ** 2, 0, 1))
    ply = 0.5 + 0.5 * np.sin((x * 0.9 + s * 3) * 1.4)
    tone = 0.42 + 0.5 * strand + 0.12 * ply * strand
    return np.repeat(tone[..., None], 3, 2), strand + 0.25 * ply


def concrete(w, h):
    n, pits = fbm(w, h, 8, 4, 91), smooth((noise(w, h, 40, 20, 92) - 0.8) * 9)
    return np.repeat((0.62 + 0.3 * (n - 0.5) - 0.2 * pits)[..., None], 3, 2) * np.array([1.0, 0.98, 0.94]), n - 0.7 * pits


def cut_stone(w, h):
    """Stone under the point and the claw: short parallel furrows, facet by facet, and pits; near-white, tinted by the mesh."""
    y, x = np.mgrid[0:h, 0:w].astype(float)
    rng = np.random.default_rng(111)
    cx, cy, way = rng.uniform(0, w, 70), rng.uniform(0, h, 70), rng.normal(1.0, 0.5, 70)
    near = np.argmin((x[..., None] - cx) ** 2 + (y[..., None] - cy) ** 2, -1)
    a = way[near]
    furrow = 0.5 + 0.5 * np.sin((x * np.sin(a) + y * np.cos(a) + 2 * fbm(w, h, 12, 12, 112)) * 0.95)
    pits = smooth((noise(w, h, 60, 60, 113) - 0.78) * 7)
    height = 0.32 * furrow - 0.35 * pits + 0.5 * fbm(w, h, 10, 10, 114)
    tone = 0.86 + 0.09 * (furrow - 0.5) - 0.12 * pits + 0.14 * (fbm(w, h, 5, 5, 115) - 0.5)
    return np.repeat(tone[..., None], 3, 2) * np.array([1.0, 0.985, 0.96]), height


def smooth_stone(w, h):
    """The same stone polished: clouds, and a few soft veins."""
    warp = fbm(w, h, 4, 4, 121)
    vein = np.abs(((fbm(w, h, 2.5, 3.5, 122) + 0.35 * warp) * 5) % 1.0 - 0.5) * 2
    tone = 0.93 + 0.1 * (warp - 0.5)
    c = np.repeat(tone[..., None], 3, 2) * np.array([1.0, 0.99, 0.97])
    return mix(c, c * np.array([0.8, 0.79, 0.79]), smooth((0.09 - vein) / 0.09) * 0.55), 0.08 * warp


def enamel(w, h):
    """Machine enamel on cast iron: the casting's slight unevenness under it, a few worn specks; near-white, tinted by the mesh."""
    n, chips = fbm(w, h, 14, 7, 131), smooth((noise(w, h, 50, 25, 132) - 0.93) * 20)
    tone = 0.9 + 0.1 * (fbm(w, h, 3, 2, 133) - 0.5) - 0.25 * chips
    return np.repeat(tone[..., None], 3, 2), 0.7 * n - 0.4 * chips


def brushwork(w, h):
    """Paint standing on a canvas: strokes across one another over the weave; the picture's own colours are drawn over it."""
    y, x = np.mgrid[0:h, 0:w].astype(float)
    rng = np.random.default_rng(141)
    thick = 0.25 * (np.sin(x * np.pi / 2) * np.sin(y * np.pi / 2))
    for px, py, a, long, wide in zip(rng.integers(0, w, 2600), rng.integers(0, h, 2600), rng.normal(0.3, 0.8, 2600), rng.uniform(9, 22, 2600), rng.uniform(2.2, 5, 2600)):
        r = int(long) + 1
        s = (slice(max(0, py - r), py + r + 1), slice(max(0, px - r), px + r + 1))
        X, Y = x[s] - px, y[s] - py
        along, across = X * np.cos(a) + Y * np.sin(a), -X * np.sin(a) + Y * np.cos(a)
        d = (along / long) ** 2 + (across / wide) ** 2
        k = np.clip((1 - d) * 2.4, 0, 1)
        thick[s] += ((0.45 + 0.55 * np.clip(1.3 - d, 0, 1)) * (0.75 + 0.25 * np.sin(across * 2.6 + px)) - thick[s]) * k
    return np.repeat((0.8 + 0.2 * thick)[..., None], 3, 2), thick


def blank(w, h):
    return np.full((h, w, 3), 0.9) + 0.06 * (fbm(w, h, 6, 6, 95) - 0.5)[..., None], 0.2 * fbm(w, h, 12, 12, 96)


def paint_all():
    tiles = {
        "wood": wood(512, 112, 11, (0.83, 0.68, 0.49), (0.67, 0.49, 0.32)),
        "darkwood": wood(512, 112, 23, (0.60, 0.45, 0.32), (0.45, 0.32, 0.22)),
        "palewood": wood(512, 112, 37, (0.92, 0.81, 0.64), (0.81, 0.66, 0.47), knots=1),
        "wornwood": wood(512, 112, 47, (0.76, 0.62, 0.46), (0.60, 0.46, 0.32), worn=0.8),
        "clay": clay(256, 128), "glaze": glaze(128, 128), "endgrain": endgrain(64, 64),
        "steel": metal(64, 64, 101, (0.76, 0.77, 0.78), 0.22, True), "iron": metal(64, 64, 103, (0.30, 0.31, 0.33), 0.5, False),
        "linen": linen(64, 64), "bristle": bristle(128, 64), "plain": blank(64, 64), "concrete": concrete(128, 64), "canvas": brushwork(1024, 208),
        "roughstone": cut_stone(256, 256), "stone": smooth_stone(256, 256), "turnwood": wood(512, 128, 59, (0.97, 0.95, 0.92), (0.74, 0.67, 0.60), knots=2), "enamel": enamel(256, 128),
    }
    colour, height, relief = np.full((SIZE, SIZE, 3), 0.5), np.zeros((SIZE, SIZE)), np.zeros((SIZE, SIZE))
    strength = {"wood": 0.9, "darkwood": 0.9, "palewood": 0.8, "wornwood": 1.0, "clay": 0.8, "glaze": 0.4, "endgrain": 0.5, "steel": 0.4, "iron": 0.8, "linen": 1.4, "bristle": 2.4, "plain": 0.6, "concrete": 1.6, "roughstone": 2.2, "stone": 1.0, "turnwood": 0.7, "enamel": 0.7, "canvas": 1.2}
    for name, (c, z) in tiles.items():
        x, y, w, h = TILES[name]
        colour[y:y + h, x:x + w] = c
        height[y:y + h, x:x + w] = z
        relief[y:y + h, x:x + w] = strength.get(name, 1.0)
    # Slopes from the heights (never across two tiles), halved in size.
    normal = np.zeros((SIZE, SIZE, 3))
    normal[..., 2] = 1
    for name in tiles:
        x, y, w, h = TILES[name]
        z = height[y:y + h, x:x + w]
        gy, gx = np.gradient(z)
        n = np.stack([-gx * relief[y, x], gy * relief[y, x], np.ones_like(z)], -1)
        normal[y:y + h, x:x + w] = n / np.linalg.norm(n, axis=-1, keepdims=True)
    small = normal.reshape(SIZE // 2, 2, SIZE // 2, 2, 3).mean((1, 3))
    small /= np.linalg.norm(small, axis=-1, keepdims=True)
    return np.clip(colour, 0, 1), small * 0.5 + 0.5


def webp(name, pixels, quality, folder):
    """The pixels (sRGB as they are, top row first) as WebP bytes."""
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :3] = pixels[::-1]
    img.pixels.foreach_set(rgba.ravel())
    img.update()
    path = os.path.join(folder, f"{name}.webp")
    img.filepath_raw = path
    img.file_format = "WEBP"
    img.save(quality=quality)
    with open(path, "rb") as f:
        return f.read()
