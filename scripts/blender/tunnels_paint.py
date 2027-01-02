# The stuffs the tunnels' dressing is made of (scripts/blender/tunnels.py): square pictures that repeat without a seam,
# each a colour and a height, painted by numpy from seeded noise. Nothing downloaded, no photographs.
import os

import bpy
import numpy as np

SIZE = 512
TAU = 2 * np.pi
Y, X = np.mgrid[0:SIZE, 0:SIZE].astype(float) / SIZE


def smooth(t, a=0.0, b=1.0):
    t = np.clip((np.asarray(t, dtype=float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def noise(cx, cy, seed, x=None, y=None):
    """Smooth noise that repeats after the tile, 0 to 1."""
    x, y = X if x is None else x, Y if y is None else y
    g = np.random.default_rng(seed).random((cy, cx))
    u, v = x * cx, y * cy
    i, j = np.floor(u).astype(int), np.floor(v).astype(int)
    f, k = smooth(u - i), smooth(v - j)
    a, b, c, d = g[j % cy, i % cx], g[j % cy, (i + 1) % cx], g[(j + 1) % cy, i % cx], g[(j + 1) % cy, (i + 1) % cx]
    return (a * (1 - f) + b * f) * (1 - k) + (c * (1 - f) + d * f) * k


def fbm(cx, cy, seed, octaves=5, x=None, y=None):
    out, amp, total = 0.0, 1.0, 0.0
    for o in range(octaves):
        out, total = out + amp * noise(cx * 2 ** o, cy * 2 ** o, seed + o * 101, x, y), total + amp
        amp *= 0.55
    return out / total


def cells(n, seed, x=None, y=None, jitter=0.85, ny=None):
    """Repeating cells: nearest and second nearest distance, and the nearest's number."""
    x, y, ny = X if x is None else x, Y if y is None else y, ny or n
    rng = np.random.default_rng(seed)
    px, py = (rng.random((ny, n)) - 0.5) * jitter + 0.5, (rng.random((ny, n)) - 0.5) * jitter + 0.5
    u, v = x * n, y * ny
    i, j = np.floor(u).astype(int), np.floor(v).astype(int)
    d1, d2, who = np.full(u.shape, 9.0), np.full(u.shape, 9.0), np.zeros(u.shape, int)
    for dj in range(-2, 3):
        for di in range(-2, 3):
            a, b = (i + di) % n, (j + dj) % ny
            d = np.hypot(i + di + px[b, a] - u, j + dj + py[b, a] - v)
            near = d < d1
            d2 = np.where(near, d1, np.minimum(d2, d))
            who = np.where(near, b * n + a, who)
            d1 = np.minimum(d1, d)
    return d1, d2, who


def mix(a, b, t):
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    return a + (b - a) * np.asarray(t)[..., None]


def hexed(s):
    return np.array([int(s[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def warped(k, seed, n=4):
    return (X + (fbm(n, n, seed, 4) - 0.5) * k) % 1, (Y + (fbm(n, n, seed + 1, 4) - 0.5) * k) % 1


def rock():
    """The caves' own stone: broken faces and ledges, a few cracks, pale and dark beds."""
    x, y = warped(0.3, 1)
    d1, d2, who = cells(4, 3, x, y, ny=6)
    own = np.random.default_rng(4).random(24)[who]
    x2, y2 = warped(0.22, 9, 6)
    s1, s2, w2 = cells(9, 5, x2, y2, ny=14)
    own2 = np.random.default_rng(6).random(126)[w2]
    big, fine, bed = fbm(4, 4, 7, 6), fbm(30, 30, 8, 4), fbm(2, 11, 10, 5, x, y)
    crack = (1 - smooth(d2 - d1, 0.0, 0.05)) * smooth(big, 0.42, 0.6)
    h = 0.2 + own * 0.3 + own2 * 0.22 + (bed - 0.5) * 0.5 + (big - 0.5) * 0.3 + (fine - 0.5) * 0.28 - crack * 0.25
    c = mix(hexed("#3d3833"), hexed("#9a8e7a"), np.clip(own * 0.25 + own2 * 0.15 + bed * 0.55 + big * 0.3 - 0.1 + (fine - 0.5) * 0.9, 0, 1))
    return c * (1 - 0.4 * crack)[..., None], h


def bark():
    """Wet root bark: long ridges and splits running along v, paler where it is rubbed."""
    x, y = (X + (fbm(3, 5, 11, 4) - 0.5) * 0.14) % 1, Y
    ridge = fbm(14, 2, 12, 5, x, y)
    strand = np.abs(fbm(22, 3, 13, 3, x, y) - 0.5) * 2
    split = 1 - smooth(strand, 0.0, 0.16)
    ring = smooth(fbm(5, 40, 14, 3), 0.56, 0.72)
    fine = fbm(60, 16, 15, 3)
    c = mix(hexed("#33251a"), hexed("#8d6c49"), np.clip(ridge * 1.25 - 0.2 + (fine - 0.5) * 0.5, 0, 1))
    c = mix(c, hexed("#a98a62"), smooth(ridge, 0.6, 0.8) * 0.5)
    c = c * (1 - 0.6 * split)[..., None]
    return mix(c, hexed("#4f5a31"), smooth(fbm(4, 4, 16, 5), 0.52, 0.72) * 0.55), np.clip(0.25 + ridge * 0.6 - split * 0.45 + ring * 0.08 + (fine - 0.5) * 0.16, 0, 1)


def leaf():
    """Lake weed, one blade across: a midrib, fine veins, ragged lit edges, spots."""
    mid = np.abs(X - 0.5) * 2
    vein = np.abs(np.sin((Y * 14 + mid * 1.6) * np.pi))
    blot = fbm(6, 10, 21, 5)
    c = mix(hexed("#4c6a22"), hexed("#93a63c"), np.clip(0.15 + blot * 0.9 + (1 - vein) * 0.12, 0, 1))
    c = mix(c, hexed("#b9b863"), smooth(mid, 0.86, 1.0) * 0.5)
    c = mix(c, hexed("#6b5526"), smooth(fbm(9, 9, 23, 4), 0.58, 0.68) * 0.7)
    rib = 1 - smooth(mid, 0.03, 0.1)
    return mix(c, hexed("#a9b365"), rib * 0.7), np.clip(0.4 + rib * 0.5 + (1 - vein) * 0.12 + (blot - 0.5) * 0.25, 0, 1)


def marble():
    """Atlantis's pale stone: shelly, pitted, clouded."""
    cloud, fine = fbm(5, 5, 31, 6), fbm(28, 28, 32, 4)
    c = mix(hexed("#8f8570"), hexed("#d6cbb2"), np.clip(0.12 + cloud * 0.85 + (fine - 0.5) * 0.7, 0, 1))
    d1, _, who = cells(34, 33)
    pick = np.random.default_rng(34).random(34 * 34)[who]
    pit = smooth(np.clip((pick - 0.9) / 0.1, 0, 1) * 0.45 - d1 + 0.05 + (fine - 0.5) * 0.5, 0, 0.16) * (pick > 0.9)
    vein = 1 - smooth(np.abs(fbm(3, 3, 35, 5) - 0.5), 0.0, 0.018)
    c = mix(c * (1 - 0.45 * pit)[..., None], hexed("#7d7566"), vein * 0.5)
    return c, np.clip(0.55 + (cloud - 0.5) * 0.2 + (fine - 0.5) * 0.3 - pit * 0.4 - vein * 0.12, 0, 1)


def frieze():
    """A carved band, once in v: running waves between two fillets."""
    c, h = marble()
    k, v = 4, Y
    def curl(x):
        """A breaking wave: a spiral's arms round each middle."""
        u, w = (x * k) % 1 - 0.5, (v - 0.5) * 1.5
        r, a = np.hypot(u, w), np.arctan2(w, u)
        arm = np.cos(a - r * 15.5 + 0.6)
        inside = smooth(0.47 - r, 0, 0.05)
        foot = smooth(0.34 - v + 0.05 * np.sin(u * TAU), 0, 0.02) * smooth(v, 0.14, 0.17)
        return np.maximum(smooth(arm, -0.1, 0.35) * inside, foot)
    raised = curl(X) * smooth(v, 0.13, 0.16) * smooth(1 - v, 0.13, 0.16)
    fillet = smooth(0.05 - np.abs(v - 0.06), 0, 0.012) + smooth(0.05 - np.abs(v - 0.94), 0, 0.012)
    up = np.clip(raised + fillet, 0, 1)
    worn = smooth(fbm(5, 5, 37, 5), 0.62, 0.7)
    up = up * (1 - worn * 0.75)
    return c * (0.5 + 0.55 * up)[..., None], np.clip(0.12 + up * 0.72 + (h - 0.5) * 0.25, 0, 1)


def bronze():
    """Old bronze: brown metal under green and blue bloom, which runs."""
    run = fbm(9, 3, 41, 5)
    bloom = smooth(fbm(5, 5, 42, 6) * 0.65 + run * 0.35, 0.44, 0.58)
    fine = fbm(40, 40, 43, 3)
    c = mix(hexed("#5a4022"), hexed("#9a7136"), fine)
    green = mix(hexed("#2f6f60"), hexed("#7fb7a0"), np.clip(fbm(14, 14, 44, 4) * 1.4 - 0.25, 0, 1))
    return mix(c, green, bloom * 0.9), np.clip(0.4 + bloom * 0.25 + (fine - 0.5) * 0.35, 0, 1)


def rust():
    """Iron long in the sea: flaking plates, blisters, orange over black."""
    x, y = warped(0.1, 51)
    d1, d2, who = cells(8, 53, x, y)
    own = np.random.default_rng(54).random(64)[who]
    flake = smooth(fbm(5, 5, 55, 6) + (own - 0.5) * 0.3, 0.45, 0.55)
    fine, blister = fbm(44, 44, 56, 3), smooth(0.34 - cells(20, 57)[0], 0, 0.2)
    c = mix(hexed("#3a261c"), hexed("#8a4826"), np.clip(flake * 0.6 + (fine - 0.5) * 0.9, 0, 1))
    c = mix(c, hexed("#d07a35"), smooth(fbm(9, 9, 58, 5), 0.45, 0.75) * 0.5)
    c = mix(c, hexed("#e0a765"), blister * smooth(fbm(4, 4, 59, 3), 0.5, 0.7) * 0.5)
    return c, np.clip(0.3 + flake * 0.3 + blister * 0.18 + (fine - 0.5) * 0.35 - (1 - smooth(d2 - d1, 0, 0.06)) * 0.15, 0, 1)


def bone():
    """Old bone: ivory, grain along v, pores and hairline cracks, brown in the hollows."""
    grain = fbm(26, 4, 61, 4)
    d1, _, who = cells(30, 62)
    pore = smooth(0.24 - d1, 0, 0.14) * (np.random.default_rng(63).random(900)[who] > 0.55)
    x, y = warped(0.16, 64)
    a, b, _ = cells(4, 66, x, y * 1.0, ny=3)
    crack = 1 - smooth(b - a, 0.0, 0.03)
    stain = fbm(4, 4, 67, 5)
    c = mix(hexed("#8c7850"), hexed("#e5d9b8"), np.clip(grain * 0.5 + stain * 0.9 - 0.15, 0, 1))
    return c * (1 - 0.5 * pore - 0.45 * crack)[..., None], np.clip(0.55 + (grain - 0.5) * 0.35 - pore * 0.4 - crack * 0.3, 0, 1)


def coral():
    """Stony coral: every polyp a little cup with a pale ring. Nearly white, so its tint colours it."""
    d1, d2, who = cells(17, 71, jitter=0.6)
    cup, ring = smooth(0.2 - d1, 0, 0.1), smooth(0.14 - np.abs(d1 - 0.3), 0, 0.1)
    cloud = fbm(5, 5, 72, 4)
    c = mix(hexed("#8f8f8f"), hexed("#e6e6e6"), np.clip(0.2 + cloud * 0.6 + ring * 0.45, 0, 1))
    return c * (1 - 0.5 * cup)[..., None], np.clip(0.4 + ring * 0.4 - cup * 0.3 + (cloud - 0.5) * 0.15, 0, 1)


def crystal():
    """Inside a crystal: growth lines across it, veils and bright flaws. Nearly white, tinted."""
    line = fbm(2, 46, 81, 3)
    x, y = warped(0.2, 82)
    a, b, who = cells(5, 84, x, y)
    veil = np.random.default_rng(85).random(25)[who]
    flaw = 1 - smooth(b - a, 0, 0.05)
    c = np.clip(0.42 + veil * 0.3 + (line - 0.5) * 0.5 + flaw * 0.4, 0, 1)
    return np.repeat(c[..., None], 3, 2), np.clip(0.5 + (line - 0.5) * 0.3, 0, 1)


def plain():
    """Hardly anything: glass, flesh, eyes. White, tinted."""
    c = 0.86 + (fbm(8, 8, 91, 4) - 0.5) * 0.25
    return np.repeat(c[..., None], 3, 2), 0.5 + (fbm(20, 20, 92, 3) - 0.5) * 0.3


def scales():
    """A fish's side: rows of scales that overlap, each with a lit edge. White, tinted."""
    n, rows = 14, 20
    best, lit = np.zeros(X.shape), np.zeros(X.shape)
    for k in (1, 0):
        v = Y * rows + k
        row = np.floor(v)
        fy = v - row
        u = (X * n + (row % 2) * 0.5) % 1 - 0.5
        r = np.hypot(u * 1.05, (fy - 0.15 - 0.0) * 0.9)
        inside = r < 0.62
        best = np.where(inside, 1 - r, best)
        lit = np.where(inside, smooth(r, 0.45, 0.62), lit)
    c = np.clip(0.62 + lit * 0.42 - smooth(0.2 - best, 0, 0.2) * 0.2 + (fbm(6, 6, 95, 3) - 0.5) * 0.2, 0, 1)
    return np.repeat(c[..., None], 3, 2), np.clip(0.3 + best * 0.5, 0, 1)


def sponge():
    """Soft and full of holes. White, tinted."""
    a, b, _ = cells(20, 97)
    hole = smooth(0.34 - a, 0, 0.16)
    c = np.clip(0.9 - hole * 0.55 + (fbm(8, 8, 98, 4) - 0.5) * 0.3, 0, 1)
    return np.repeat(c[..., None], 3, 2), np.clip(0.75 - hole * 0.5, 0, 1)


# Name, metres a picture is wide, and how it is painted. Their order is the shader's (regions/tunnels/stuff.ts).
LAYERS = [
    ("rock", 2.0, rock), ("bark", 0.6, bark), ("leaf", 0.5, leaf), ("marble", 1.6, marble), ("frieze", 0.55, frieze), ("bronze", 0.8, bronze), ("rust", 1.0, rust),
    ("bone", 0.9, bone), ("coral", 0.34, coral), ("crystal", 0.9, crystal), ("plain", 1.0, plain), ("scales", 0.3, scales), ("sponge", 0.4, sponge),
]
LAYER = {name: i for i, (name, _, _) in enumerate(LAYERS)}
ACROSS = {name: across for name, across, _ in LAYERS}


def paint_all():
    """Every layer under the next: one tall picture of colour, one of height."""
    made = [make() for _, _, make in LAYERS]
    return np.concatenate([np.clip(c, 0, 1) for c, _ in made]), np.concatenate([np.clip(h, 0, 1) for _, h in made])


def webp(name, pixels, quality, folder):
    """The pixels as they are, top row first, as WebP bytes."""
    if pixels.ndim == 2:
        pixels = np.repeat(pixels[..., None], 3, 2)
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :3] = pixels[::-1]
    img.pixels.foreach_set(rgba.ravel())
    img.update()
    path = os.path.join(folder, f"{name}.webp")
    img.filepath_raw, img.file_format = path, "WEBP"
    img.save(quality=quality)
    with open(path, "rb") as f:
        return f.read()
