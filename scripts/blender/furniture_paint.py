# The furniture's stuffs (scripts/blender/furniture.py), painted by numpy: twelve squares of 512 px that each repeat without a
# seam, as one sheet of colours and one of slopes and heights. The office puts them in a texture array, so each repeats at its
# own size in metres. Deterministic: seeded noise, no photographs, nothing downloaded. Cloth, leather, metal and plaster are
# near-neutral: a mesh's own tint colours them.
import math

import numpy as np

N = 512
COLS, ROWS = 4, 3
# In the sheet's order: how many metres one square covers (along, across), roughness, metalness, how deep its relief reads.
LAYERS = {
    "weave": ((0.30, 0.30), 0.95, 0, 1.0), "boucle": ((0.34, 0.34), 1.0, 0, 1.0), "velvet": ((0.40, 0.40), 0.85, 0, 0.6), "leather": ((0.36, 0.36), 0.46, 0, 1.0),
    "knit": ((0.36, 0.36), 1.0, 0, 1.0), "oak": ((1.30, 0.42), 0.55, 0, 0.8), "walnut": ((1.30, 0.42), 0.48, 0, 0.8), "plaster": ((2.0, 2.0), 0.95, 0, 0.7),
    "carpet": ((0.50, 0.50), 1.0, 0, 1.0), "metal": ((0.40, 0.40), 0.45, 1, 0.4), "speckle": ((0.60, 0.60), 0.35, 0, 0.3), "rubber": ((0.60, 0.60), 0.9, 0, 0.8),
}
INDEX = {name: i for i, name in enumerate(LAYERS)}


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def noise(fx, fy, seed, n=N):
    """Value noise 0..1, fx by fy cells over the square, the same at opposite edges."""
    grid = np.random.default_rng(seed).random((fy, fx))
    x, y = np.arange(n) * fx / n, np.arange(n) * fy / n
    xi, yi = x.astype(int), y.astype(int)
    xf, yf = smooth(x - xi)[None, :], smooth(y - yi)[:, None]
    X, Y = (xi + 1) % fx, (yi + 1) % fy
    return (grid[yi][:, xi] * (1 - xf) + grid[yi][:, X] * xf) * (1 - yf) + (grid[Y][:, xi] * (1 - xf) + grid[Y][:, X] * xf) * yf


def fbm(fx, fy, seed, octaves=4):
    out, amp, total = np.zeros((N, N)), 1.0, 0.0
    for o in range(octaves):
        out += amp * noise(fx * 2 ** o, fy * 2 ** o, seed + o * 101)
        total += amp
        amp *= 0.5
    return out / total


def mix(a, b, t):
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    return a + (b - a) * np.asarray(t)[..., None]


def grey(t, warm=(1.0, 0.985, 0.96)):
    return np.repeat(np.asarray(t)[..., None], 3, 2) * np.array(warm)


Y, X = np.mgrid[0:N, 0:N].astype(float)


def cells(count, seed):
    """The distance to the nearest and the second nearest of `count` points scattered over the repeating square, and which is nearest."""
    rng = np.random.default_rng(seed)
    side = int(round(count ** 0.5))
    px = (np.arange(side) + rng.uniform(0.1, 0.9, (side, side))) * N / side
    py = (np.arange(side)[:, None] + rng.uniform(0.1, 0.9, (side, side))) * N / side
    first, second, which = np.full((N, N), 1e9), np.full((N, N), 1e9), np.zeros((N, N), dtype=int)
    gx, gy = (X * side / N).astype(int), (Y * side / N).astype(int)
    for dy in range(-2, 3):
        for dx in range(-2, 3):
            ix, iy = (gx + dx) % side, (gy + dy) % side
            ex = (X - px[iy, ix] + N / 2) % N - N / 2
            ey = (Y - py[iy, ix] + N / 2) % N - N / 2
            d = np.hypot(ex, ey)
            near = d < first
            second = np.where(near, first, np.minimum(second, d))
            which = np.where(near, iy * side + ix, which)
            first = np.where(near, d, first)
    return first, second, which


def weave():
    """A chunky plain weave: two-ply yarns over and under, every yarn its own shade."""
    pitch, rng = 12.8, np.random.default_rng(3)
    wob = (fbm(6, 6, 5, 3) - 0.5) * 5
    u, v = (X + wob) / pitch, (Y + wob.T) / pitch
    k = N / pitch
    iu, iv = np.floor(u).astype(int), np.floor(v).astype(int)
    fu, fv = u - iu - 0.5, v - iv - 0.5
    over = (iu + iv) % 2 == 0
    warp = np.sqrt(np.clip(1 - (fu * 2.05) ** 2, 0, 1)) * (0.55 + 0.45 * np.cos(fv * np.pi))
    weft = np.sqrt(np.clip(1 - (fv * 2.05) ** 2, 0, 1)) * (0.55 + 0.45 * np.cos(fu * np.pi))
    height = np.where(over, warp, weft)
    shade = np.clip(rng.normal(0, 0.8, (2, int(k) + 2)), -1.2, 1.2)
    tone = np.where(over, shade[0][iu % int(k)], shade[1][iv % int(k)])
    ply = np.where(over, np.sin((fu * 2 + v * 2) * np.pi * 2), np.sin((fv * 2 + u * 2) * np.pi * 2))
    fuzz = noise(256, 256, 9) - 0.5
    return grey(0.55 + 0.33 * height + 0.045 * tone + 0.04 * ply + 0.1 * fuzz), height + 0.12 * ply + 0.25 * fuzz


def boucle():
    """Looped yarn: curls of all sizes lying over one another, each only partly seen."""
    rng, height, tone = np.random.default_rng(24), np.zeros((N, N)), np.zeros((N, N))
    wx, wy = (fbm(9, 9, 26, 3) - 0.5) * 16, (fbm(9, 9, 27, 3) - 0.5) * 16
    for _ in range(2600):
        cx, cy, r, squash, a, wide = rng.uniform(0, N), rng.uniform(0, N), rng.uniform(4.5, 9.5), rng.uniform(0.55, 1), rng.uniform(0, math.pi), rng.uniform(1.9, 2.9)
        start, lift, own = rng.uniform(0, 2 * math.pi), rng.uniform(0, 0.35), rng.normal(0, 1)
        m = int(r + wide + 2)
        ix, iy = np.meshgrid(np.arange(int(cx) - m, int(cx) + m + 1), np.arange(int(cy) - m, int(cy) + m + 1))
        X1, Y1 = ix % N, iy % N
        ex, ey = ix - cx + wx[Y1, X1] * 0.35, iy - cy + wy[Y1, X1] * 0.35
        px, py = ex * math.cos(a) + ey * math.sin(a), (-ex * math.sin(a) + ey * math.cos(a)) / squash
        cord = np.sqrt(np.clip(1 - ((np.hypot(px, py) - r) / wide) ** 2, 0, 1))
        # It dives under its neighbours on one side.
        z = cord * (0.62 + lift) * (0.55 + 0.45 * np.cos(np.arctan2(py, px) - start))
        over = z > height[Y1, X1]
        height[Y1[over], X1[over]] = z[over]
        tone[Y1[over], X1[over]] = own
    fuzz = noise(256, 256, 23) - 0.5
    return grey(0.66 + 0.27 * height + 0.025 * tone + 0.12 * fuzz + 0.05 * (fbm(4, 4, 25) - 0.5)), height + 0.25 * fuzz


def velvet():
    """Short pile, brushed one way and another."""
    nap = fbm(5, 4, 31, 3)
    fine = noise(256, 64, 32)
    return grey(0.84 + 0.13 * (nap - 0.5) + 0.1 * (fine - 0.5), (1, 1, 1)), 0.5 * fine + 0.25 * noise(256, 256, 33)


def leather():
    """Full-grain hide: pebbles between fine creases, a few longer wrinkles, colour worn lighter on what stands proud."""
    a, b, _ = cells(2600, 41)
    edge = smooth((b - a) / 3.4)
    c, d, _ = cells(180, 42)
    wrinkle = smooth((d - c + 5 * (fbm(12, 12, 43) - 0.5)) / 3.0)
    cloud = fbm(3, 3, 44)
    height = 0.55 * edge * (0.8 + 0.3 * noise(40, 40, 45)) + 0.3 * wrinkle
    tone = 0.8 + 0.1 * (edge - 0.7) + 0.05 * (wrinkle - 0.8) + 0.16 * (cloud - 0.5)
    return grey(tone, (1, 0.99, 0.97)), height


def knit():
    """Stocking stitch in thick wool: columns of V's."""
    pu, pv = N / 20, N / 24
    u, v = X / pu, Y / pv
    side = np.where((u % 1) < 0.5, -1.0, 1.0)
    fu = np.abs((u % 1) - 0.5) * 2
    s = (v + 0.55 * fu) % 1
    leg = np.sqrt(np.clip(1 - ((fu - 0.5) * 2.05) ** 2, 0, 1)) * np.sqrt(np.clip(1 - (2 * s - 1) ** 2, 0, 1)) ** 0.7
    strand = np.sin((s * 2.5 + side * fu * 1.5) * np.pi * 2)
    fuzz = noise(256, 256, 51) - 0.5
    return grey(0.48 + 0.42 * leg + 0.04 * strand * leg + 0.12 * fuzz), leg + 0.1 * strand + 0.2 * fuzz


def wood(seed, early, late, bands, contrast):
    """Sawn board, the grain along x: cathedral rings, fibres, pores and flecks."""
    warp = (fbm(1, 2, seed, 2) - 0.5) * 1.1 + (fbm(2, 9, seed + 1, 2) - 0.5) * 0.16
    ring = (Y / N * bands + warp * bands * 0.42 + 0.5 * (fbm(1, 3, seed + 8, 2) - 0.5)) % 1.0
    line = smooth(ring) * (1 - smooth((ring - 0.84) / 0.16))
    fibre = noise(12, 256, seed + 2)
    broad = noise(4, 64, seed + 3)
    pores = smooth((noise(40, 256, seed + 4) - 0.74) * 6) * smooth(noise(7, 12, seed + 5) * 1.6)
    t = contrast * line + 0.28 * (fibre - 0.5) + 0.25 * (broad - 0.5) + 0.3 * (fbm(2, 4, seed + 6) - 0.5) + 0.12
    c = mix(early, late, np.clip(t, 0, 1)) * (1 - 0.3 * pores)[..., None]
    return c, 0.55 - 0.18 * line - 0.55 * pores + 0.3 * fibre


def plaster():
    """Lime plaster: the trowel's broad clouds and a fine tooth."""
    cloud = fbm(3, 3, 71, 5)
    sweep = fbm(6, 18, 72, 3)
    tooth = noise(256, 256, 73)
    return grey(0.91 + 0.07 * (cloud - 0.5) + 0.04 * (sweep - 0.5) + 0.02 * (tooth - 0.5), (1, 0.99, 0.975)), 0.6 * sweep + 0.5 * cloud + 0.16 * tooth


def carpet():
    """Cut wool pile: tufts, every one its own shade."""
    a, b, which = cells(5200, 81)
    tone = np.random.default_rng(82).normal(0, 1, 6000)[which % 6000]
    tuft = smooth(1 - a / 6.2)
    sway = fbm(5, 5, 83, 3)
    return grey(0.56 + 0.3 * tuft + 0.055 * tone + 0.2 * (sway - 0.5)), tuft + 0.2 * (noise(256, 256, 84) - 0.5)


def metal():
    """Powder coat or brushed steel, as its tint and roughness say: a fine tooth, a little drawn out along x."""
    tooth, drawn = noise(256, 256, 91), noise(8, 256, 92)
    return grey(0.86 + 0.06 * (tooth - 0.5) + 0.06 * (drawn - 0.5) + 0.05 * (fbm(3, 3, 93) - 0.5), (1, 1, 1)), 0.5 * tooth + 0.3 * drawn


def speckle():
    """Stoneware and terrazzo: a pale ground with grains of other stone."""
    a, _, which = cells(900, 101)
    rng = np.random.default_rng(102)
    size, tone = rng.uniform(-3, 5.5, 1000)[which % 1000], rng.uniform(0.35, 1.05, 1000)[which % 1000]
    grain = smooth((size - a) * 0.9 + 0.5)
    return mix(grey(0.9 + 0.06 * (fbm(4, 4, 103) - 0.5)), grey(tone, (1.0, 0.93, 0.85)), grain * 0.75), 0.12 * noise(64, 64, 104)


def rubber():
    """Pressed rubber crumb with flecks of grey."""
    a, b, which = cells(6000, 111)
    fleck = np.random.default_rng(112).random(7000)[which % 7000]
    return grey(0.5 + 0.1 * smooth((b - a) / 3) + 0.42 * (fleck > 0.94), (1, 1, 1.02)), smooth((b - a) / 3)


def sheets():
    """The colours, and the slopes (x, y) and height (b) of every square, laid out in COLS by ROWS."""
    made = {
        "weave": weave(), "boucle": boucle(), "velvet": velvet(), "leather": leather(), "knit": knit(),
        "oak": wood(61, (0.80, 0.63, 0.43), (0.64, 0.46, 0.28), 15, 0.5), "walnut": wood(67, (0.50, 0.34, 0.23), (0.31, 0.19, 0.12), 17, 0.6),
        "plaster": plaster(), "carpet": carpet(), "metal": metal(), "speckle": speckle(), "rubber": rubber(),
    }
    slope = {"weave": 2.0, "boucle": 2.2, "velvet": 0.5, "leather": 1.7, "knit": 2.6, "oak": 0.55, "walnut": 0.5, "plaster": 1.0, "carpet": 2.2, "metal": 0.35, "speckle": 0.3, "rubber": 0.8}
    colours, slopes = np.zeros((ROWS * N, COLS * N, 3)), np.zeros((ROWS * N, COLS * N, 3))
    for name, i in INDEX.items():
        c, z = made[name]
        gx, gy = (np.roll(z, -1, 1) - np.roll(z, 1, 1)) / 2, (np.roll(z, -1, 0) - np.roll(z, 1, 0)) / 2
        n = np.stack([-gx * slope[name], -gy * slope[name], np.ones_like(z)], -1)
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        at = (slice(i // COLS * N, (i // COLS + 1) * N), slice(i % COLS * N, (i % COLS + 1) * N))
        colours[at] = c
        slopes[at] = np.stack([n[..., 0] * 0.5 + 0.5, n[..., 1] * 0.5 + 0.5, (z - z.min()) / (z.max() - z.min())], -1)
    return np.clip(colours, 0, 1), slopes
