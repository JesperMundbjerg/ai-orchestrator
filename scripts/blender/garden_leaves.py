# The garden's leaves and petals, painted into the atlas's upper three quarters (garden_paint.py):
# each in a place of its own, cut out by its alpha, with a height that becomes its normal map.
# Petals are painted near white and grey: the shader dyes whatever has no colour of its own with the
# plant's flower colour, so one painting serves every colour of a species.
import math

import numpy as np

SS = 3
# name: (x, y, width, height) in the atlas's pixels, from its top left.
PLACES = {
    "hydrangea-sprig": (0, 0, 256, 256),
    "frond": (0, 256, 144, 400),
    "hydrangea-head": (144, 256, 192, 192),
    "coneflower": (336, 256, 144, 144),
    "coneflower-leaves": (144, 448, 128, 208),
    "boxwood-sprig": (256, 0, 256, 256),
    "clover-mat": (512, 0, 256, 256),
    "thyme-mat": (768, 0, 256, 256),
    "lily-pad": (480, 256, 192, 192),
    "lily-petal": (672, 256, 64, 128),
    "grass": (736, 256, 128, 256),
    "plume": (864, 256, 64, 192),
    "bulrush": (864, 448, 32, 64),
    "reed": (928, 256, 96, 384),
    "lavender": (272, 448, 64, 208),
    "foxglove": (336, 448, 112, 304),
    "poppy": (480, 448, 128, 128),
    "daisy": (608, 448, 96, 96),
    "copper-sprig": (480, 576, 160, 160),
    "herb": (640, 544, 128, 128),
    "lavender-leaves": (768, 512, 96, 160),
}


def rgb(h):
    return np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Sheet:
    """One place in the atlas while it is painted: colour, height and cover, larger than life. Units are atlas pixels."""

    def __init__(self, name):
        _, _, self.w, self.h = PLACES[name]
        shape = (self.h * SS, self.w * SS)
        self.c, self.z, self.a = np.zeros(shape + (3,)), np.zeros(shape), np.zeros(shape, bool)

    def window(self, x, y, reach):
        x0, x1 = max(0, int((x - reach) * SS)), min(self.w * SS, int((x + reach) * SS) + 1)
        y0, y1 = max(0, int((y - reach) * SS)), min(self.h * SS, int((y + reach) * SS) + 1)
        dx, dy = np.meshgrid((np.arange(x0, x1) + 0.5) / SS - x, (np.arange(y0, y1) + 0.5) / SS - y)
        return (slice(y0, y1), slice(x0, x1)), dx, dy

    def lay(self, at, inside, colour, z):
        on = inside & (~self.a[at] | (z > self.z[at]))
        self.c[at] = np.where(on[..., None], colour, self.c[at])
        self.z[at] = np.where(on, z, self.z[at])
        self.a[at] |= on

    def leaf(self, x, y, angle, length, width, colour, z=0.0, widest=0.4, teeth=0, tooth=0.0, lobes=0, veins=7, bend=0.0, rib=0.25, light=1.0):
        """A leaf from its stalk at (x, y), growing towards `angle` (0 up, positive clockwise)."""
        at, dx, dy = self.window(x, y, length * 1.1 + width)
        if dx.size == 0:
            return
        s, c = math.sin(angle), math.cos(angle)
        u = (dx * s - dy * c) / length
        v = (dx * c + dy * s) - bend * length * u * u
        k = math.log(0.5) / math.log(widest)
        t = np.clip(u, 0, 1)
        half = width / 2 * np.sin(math.pi * t ** k) ** 0.85
        if lobes:
            half = half * (0.42 + 0.58 * np.abs(np.sin(math.pi * t * lobes)) ** 0.55)
        if teeth:
            half = half * (1 - tooth * ((t * teeth - np.abs(v) / width * 1.2) % 1))
        across = np.abs(v) / np.maximum(half, 1e-3)
        inside = (u > 0) & (u < 1) & (np.abs(v) < half)
        side = np.abs(((t - 0.55 * np.abs(v) / length) * veins) % 1 - 0.5) * 2
        vein = smooth(0.8, 1.0, side) * (across < 0.93)
        mid = np.abs(v) < max(0.45, width * 0.022)
        shade = light * (0.8 + 0.26 * t + 0.09 * np.sign(v) - 0.1 * across ** 2 + 0.13 * vein + rib * mid)
        height = z + 0.9 * width / 20 * (0.5 * across - 0.35 * vein - 0.5 * mid)
        self.lay(at, inside, colour * shade[..., None], height)

    def stem(self, points, width, colour, z=0.0):
        for (x0, y0), (x1, y1) in zip(points[:-1], points[1:]):
            n = max(2, int(math.hypot(x1 - x0, y1 - y0) * 2))
            for i in range(n):
                t = i / n
                at, dx, dy = self.window(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, width)
                d = np.hypot(dx, dy) / (width / 2)
                self.lay(at, d < 1, colour * (1.1 - 0.35 * (dx / width + 0.5))[..., None], z + 0.3 * (1 - d))


def hydrangea_sprig(s, rng):
    """The end of a branch from in front: broad toothed leaves in crossed pairs, the small ones on top."""
    greens = [rgb(c) for c in ("#4d7a33", "#5a8a3b", "#446e30", "#679645")]
    cx, cy = 128, 132
    at, dx, dy = s.window(cx, cy, 30)
    s.lay(at, np.hypot(dx, dy) < 26, rgb("#3f6a2c"), 1.0 + 0 * dx)
    rings = [(9, 116, 74, 0.0, 0.55), (8, 100, 66, 4.0, 0.74), (6, 76, 54, 8.0, 0.92), (4, 46, 34, 12.0, 1.1)]
    for n, length, width, z, light in rings:
        off = rng.uniform(0, 6.28)
        for k in range(n):
            a = off + k / n * 2 * math.pi + rng.uniform(-0.18, 0.18)
            l = length * rng.uniform(0.86, 1.04)
            s.leaf(cx + 6 * math.sin(a), cy - 6 * math.cos(a), a, l, width * rng.uniform(0.85, 1.1), greens[rng.integers(4)] * rng.uniform(0.9, 1.1),
                   z + rng.uniform(0, 2), widest=0.46, teeth=17, tooth=0.09, veins=7, bend=rng.uniform(-0.12, 0.12), light=light)


def hydrangea_head(s, rng):
    """A mophead from above: four-petalled florets crowding over a dome, near white."""
    c = 96
    at, dx, dy = s.window(c, c, 84)
    d = np.hypot(dx, dy) / (76 + 4 * np.sin(np.arctan2(dy, dx) * 11))
    s.lay(at, d < 1, np.repeat((0.5 - 0.14 * d)[..., None], 3, -1), -20 + 0 * d)
    laid = []
    for k in range(900):
        r, a = 82 * math.sqrt(rng.uniform()), rng.uniform(0, 6.28)
        x, y = c + r * math.cos(a), c + r * math.sin(a)
        if all(math.hypot(x - px, y - py) > 11.5 for px, py in laid):
            laid.append((x, y))
    for x, y in laid:
        out = math.hypot(x - c, y - c) / 86
        z, turn, size = 30 * math.sqrt(max(0, 1 - out * out)), rng.uniform(0, 1.57), rng.uniform(11.5, 14)
        light = (0.62 + 0.36 * math.sqrt(max(0, 1 - out * out))) * rng.uniform(0.92, 1.06)
        for q in range(4):
            a = turn + q * math.pi / 2
            at, dx, dy = s.window(x + math.sin(a) * size * 0.42, y - math.cos(a) * size * 0.42, size * 0.62)
            u, v = dx * math.sin(a) - dy * math.cos(a), dx * math.cos(a) + dy * math.sin(a)
            d = np.hypot(u / (size * 0.44), v / (size * 0.47))
            tone = light * (0.98 - 0.16 * smooth(0.3, -0.45, u / size) - 0.12 * d ** 4 + 0.03 * np.sin(v * 2.2))
            s.lay(at, d < 1, np.repeat(tone[..., None], 3, -1), z + 1.6 * (1 - d * d) + 0.4 * (q % 2))
        at, dx, dy = s.window(x, y, 2.2)
        s.lay(at, np.hypot(dx, dy) < 1.5, rgb("#c9cf8e") * light, z + 6.0 + 0 * dx)


def frond(s, rng):
    """A male fern's frond, its stalk at the bottom: pairs of leaflets, each cut into rounded lobes."""
    x, foot, top = 72, 394, 6
    green = rgb("#5c8f3a")
    n = 27
    for i in range(n):
        t = i / (n - 1)
        y = foot - 34 - (foot - 34 - top - 12) * t ** 0.93
        reach = 68 * min(1, (0.42 + 1.7 * t)) * (1 - t ** 2.2) ** 0.8 + 3
        for side in (-1, 1):
            a = side * (1.36 - 0.55 * t + rng.uniform(-0.05, 0.05))
            s.leaf(x, y + side * 1.5, a, reach, 5.5 + 12.5 * (reach / 68) ** 0.7, green * rng.uniform(0.86, 1.12) * np.array([1 + 0.18 * t, 1 + 0.08 * t, 1]),
                   2 + 0.12 * i + 0.5 * side, widest=0.3, lobes=max(3, int(reach / 5.2)), veins=max(3, int(reach / 5.2)), bend=-side * 0.1, light=0.86 + 0.2 * t)
    s.stem([(x, foot), (x, foot - 60), (x, top + 60), (x, top + 14)], 3.4, rgb("#8a7a45"), 9)
    s.leaf(x, top + 24, 0, 22, 9, green * 1.15, 8, lobes=4, veins=4)


def coneflower(s, rng):
    """A coneflower from above: a ring of near-white rays round a bristling, coppery cone."""
    c, rays = 72, 17
    for layer in range(2):
        for k in range(rays - layer * 5):
            a = (k + 0.5 * layer + rng.uniform(-0.12, 0.12)) / (rays - layer * 5) * 2 * math.pi
            length = rng.uniform(60, 67) - layer * 4
            at, dx, dy = s.window(c, c, 71)
            u, v = (dx * math.sin(a) - dy * math.cos(a)) / length, dx * math.cos(a) + dy * math.sin(a)
            half = 8.8 * np.clip(u * 3.2, 0, 1) ** 0.5 * np.clip((1.0 - u) * 7, 0, 1) ** 0.4
            notch = u < 0.975 - 0.05 * np.cos(v * 0.95) ** 2
            tone = (0.7 + 0.25 * smooth(0.2, 0.75, u) + 0.05 * np.cos(v * 1.7) - 0.09 * (np.abs(v) / 9) ** 2) * rng.uniform(0.92, 1.03)
            s.lay(at, (u > 0.12) & (np.abs(v) < half) & notch, np.repeat(tone[..., None], 3, -1), layer * 2 + 1.5 * (1 - (v / 9) ** 2) + rng.uniform(0, 0.6))
    at, dx, dy = s.window(c, c, 27)
    d = np.hypot(dx, dy) / 24
    s.lay(at, d < 1, rgb("#5a2c12") * (1.1 - 0.4 * d)[..., None], 8 + 8 * (1 - d * d))
    for k in range(170):
        r, a = 23.5 * math.sqrt((k + 0.5) / 170), k * 2.39996
        at, dx, dy = s.window(c + r * math.cos(a), c + r * math.sin(a), 2.2)
        d = np.hypot(dx, dy) / 1.35
        s.lay(at, d < 1, (rgb("#e08a2c") * (1.12 - 0.3 * r / 24) if k > 25 else rgb("#8f9a3a")) * (1.05 - 0.3 * d)[..., None], 20 + 3 * (1 - d) - r * 0.2)


def coneflower_leaves(s, rng):
    """Its foliage from the side: long pointed leaves rising from the ground."""
    greens = [rgb(c) for c in ("#4f7a35", "#5f8a40", "#44692f")]
    for k, (a, l) in enumerate(((-0.36, 140), (0.34, 150), (-0.17, 182), (0.19, 172), (0.01, 198))):
        s.leaf(64 + 7 * a, 206, a * 0.8, l, 34 - 1.5 * k, greens[k % 3] * rng.uniform(0.92, 1.1), k * 3.0, widest=0.52, teeth=11, tooth=0.07, veins=5, bend=0.3 * a, light=0.8 + 0.06 * k)


def small_sprig(s, rng, colours, count, length, width, widest):
    """A branch end thick with small leaves, the outer ones low and dark, the tips fresh."""
    c = s.w / 2
    at, dx, dy = s.window(c, c, c * 0.62)
    s.lay(at, np.hypot(dx, dy) < c * 0.6, colours[0] * 0.55, -1 + 0 * dx)
    for k in range(count):
        t = k / count
        r, a = c * 0.76 * math.sqrt(1 - t) * rng.uniform(0.8, 1.0), k * 2.39996 + rng.uniform(-0.3, 0.3)
        s.leaf(c + r * math.sin(a), c - r * math.cos(a), a + rng.uniform(-0.9, 0.9) + (rng.uniform(-3, 3) if r < c * 0.25 else 0), length * rng.uniform(0.8, 1.15), width * rng.uniform(0.85, 1.15),
               colours[rng.integers(len(colours))] * rng.uniform(0.88, 1.12), t * 24, widest=widest, veins=2, rib=0.16, light=0.5 + 0.62 * t)


def boxwood_sprig(s, rng):
    small_sprig(s, rng, [rgb(c) for c in ("#476f2f", "#537d36", "#3d6329", "#628b40")], 330, 27, 15, 0.52)


def copper_sprig(s, rng):
    small_sprig(s, rng, [rgb(c) for c in ("#7a3634", "#8c4238", "#642c30", "#9c5540")], 150, 27, 15, 0.62)


def clover_mat(s, rng):
    """Clover from above: three round leaflets to a leaf, each with its pale mark, and a few white heads."""
    greens = [rgb(c) for c in ("#4c8036", "#5a8f3f", "#437431")]
    for k in range(520):
        t = k / 520
        r, a = 116 * math.sqrt(rng.uniform()), rng.uniform(0, 6.28)
        if r > 96 + 14 * math.sin(a * 5 + 1) + 6 * math.sin(a * 11):
            continue
        x, y, turn, size = 128 + r * math.cos(a), 128 + r * math.sin(a), rng.uniform(0, 6.28), rng.uniform(6.5, 9.5)
        base = greens[rng.integers(3)] * rng.uniform(0.9, 1.1) * (0.55 + 0.5 * t)
        for q in range(3):
            b = turn + q * 2.0944
            at, dx, dy = s.window(x + math.sin(b) * size * 0.72, y - math.cos(b) * size * 0.72, size * 0.9)
            u, v = (dx * math.sin(b) - dy * math.cos(b)) / size, (dx * math.cos(b) + dy * math.sin(b)) / size
            d = np.hypot(u / 0.72, v / 0.64)
            mark = np.exp(-((u - 0.05 + 0.9 * np.abs(v)) / 0.09) ** 2) * (d < 0.85)
            s.lay(at, (d < 1) & ~((u > 0.56) & (np.abs(v) < 0.12)), base * (0.94 + 0.12 * u)[..., None] + 0.16 * mark[..., None], t * 12 + 1 - d + 0 * u)
    for k in range(11):
        r, a = 88 * math.sqrt(rng.uniform()), k * 2.39996
        x, y = 128 + r * math.cos(a), 128 + r * math.sin(a)
        for q in range(26):
            d, b = 7.5 * math.sqrt(q / 26), q * 2.39996
            at, dx, dy = s.window(x + d * math.cos(b), y + d * math.sin(b), 2.6)
            s.lay(at, np.hypot(dx, dy) < 1.9, np.repeat((0.95 - 0.028 * d - 0.05 * np.hypot(dx, dy))[..., None], 3, -1), 22 - d * 0.5 + 0 * dx)


def thyme_mat(s, rng):
    """Creeping thyme from above: tiny leaves in tufts, scattered over with small near-white flowers."""
    greens = [rgb(c) for c in ("#5b7f3c", "#6b8d47", "#4c6f35", "#7a9650")]
    tufts = [(116 * math.sqrt(rng.uniform()), rng.uniform(0, 6.28)) for _ in range(300)]
    for k, (r, a) in enumerate(tufts):
        if r > 98 + 12 * math.sin(a * 4) + 7 * math.sin(a * 9 + 2):
            continue
        x, y = 128 + r * math.cos(a), 128 + r * math.sin(a)
        for q in range(15):
            b = q * 2.39996
            s.leaf(x + 7 * math.sin(b) * (1 - q / 15), y - 7 * math.cos(b) * (1 - q / 15), b, rng.uniform(8, 12), rng.uniform(4, 5.6), greens[rng.integers(4)] * rng.uniform(0.9, 1.1),
                   k * 0.03 + q * 0.4, veins=1, rib=0.1, light=0.55 + 0.035 * q)
        for q in range(rng.integers(0, 4)):
            fx, fy, turn = x + rng.uniform(-11, 11), y + rng.uniform(-11, 11), rng.uniform(0, 1.57)
            at, dx, dy = s.window(fx, fy, 4)
            d = np.hypot(dx, dy) / (2.9 + 0.7 * np.cos(4 * (np.arctan2(dy, dx) + turn)))
            s.lay(at, d < 1, np.repeat((0.95 - 0.22 * (1 - d) ** 2)[..., None], 3, -1), 18 + rng.uniform(0, 2) + 0 * d)


def lily_pad(s, rng):
    """A water lily's leaf: round, notched to its stalk, its veins running out from there."""
    at, dx, dy = s.window(96, 96, 95)
    r, a = np.hypot(dx, dy), np.arctan2(dx, dy)
    edge = 89 + 1.5 * np.sin(a * 7) + 1.2 * np.sin(a * 13 + 1)
    vein = smooth(0.86, 1.0, np.abs(np.cos(a * 8.5))) * smooth(6, 30, r) * (1 - 0.5 * r / 90)
    tone = 0.86 + 0.13 * np.sin(r * 0.05 + 2 * np.sin(a * 3)) * 0.5 + 0.14 * vein - 0.2 * smooth(0.93, 1.0, r / edge)
    c = rgb("#4f8a3f") * tone[..., None] + rgb("#7a4a30") * (0.3 * smooth(0.86, 1.0, r / edge))[..., None]
    s.lay(at, (r < edge) & ~((np.abs(a) < 0.17 + 0.03 * np.sin(r * 0.2)) & (r > 5)), c, -1.5 * vein + 2 * smooth(0.9, 1, r / edge))


def lily_petal(s, rng):
    at, dx, dy = s.window(32, 64, 64)
    u = (60 - dy) / 120
    half = 25 * np.sin(math.pi * np.clip(u, 0, 1) ** 0.85) ** 0.75
    tone = 0.72 + 0.24 * smooth(0, 0.6, u) + 0.03 * np.cos(dx * 0.9)
    s.lay(at, (u > 0) & (u < 1) & (np.abs(dx) < half), np.repeat(tone[..., None], 3, -1), 2 * (1 - (dx / 26) ** 2))


def grass_tuft(s, rng):
    """Fine arching blades from one foot, near grey: each grass dyes them its own green, blue or straw."""
    for k in range(46):
        a = rng.uniform(-0.3, 0.3)
        s.leaf(64 + 26 * a, 253, a * 0.75, rng.uniform(150, 246) * (1 - abs(a) * 0.7), rng.uniform(3.6, 5.4), np.ones(3) * rng.uniform(0.62, 0.86), k * 0.5, widest=0.3, veins=1, bend=a * rng.uniform(0.1, 0.45), rib=0.1, light=0.72 + 0.006 * k)


def plume(s, rng):
    """A feather grass's flower: a soft, narrow head on a fine stalk."""
    straw = rgb("#c9ab72")
    s.stem([(32, 190), (32, 20)], 2.4, rgb("#a8945a"), 0)
    for k in range(260):
        t = rng.uniform()
        y = 150 - 128 * t
        side = rng.choice([-1, 1])
        s.leaf(32, y, side * rng.uniform(0.15, 0.6), rng.uniform(14, 26) * (1 - 0.45 * t) * min(1, 0.4 + 3 * t), 2.8, straw * rng.uniform(0.8, 1.2), t * 6 + rng.uniform(0, 2), veins=1, rib=0.0)


def bulrush(s, rng):
    at, dx, dy = s.window(16, 32, 34)
    n = rng.uniform(0.85, 1.12, dx.shape)
    s.lay(at, np.ones_like(dx, bool), rgb("#6a4226") * n[..., None], n)


def reed(s, rng):
    """A bulrush's strap leaves, tall and nearly upright."""
    greens = [rgb(c) for c in ("#5f8440", "#6f934b", "#4f7437")]
    for k in range(13):
        a = rng.uniform(-0.085, 0.085)
        s.leaf(48 + 130 * a, 381, a * 0.9, rng.uniform(250, 372), rng.uniform(8, 11), greens[k % 3] * rng.uniform(0.9, 1.1), k * 1.2, widest=0.3, veins=1, bend=a * 0.4, rib=0.2, light=0.76 + 0.025 * k)


def lavender(s, rng):
    """A lavender spike: whorls of near-white buds up a thin grey-green stalk."""
    s.stem([(32, 206), (32, 30)], 3.0, rgb("#7d9160"), 0)
    for i, y in enumerate([112, 100, 89, 78, 67, 57, 47, 38, 30, 22]):
        w = 15 * (1 - 0.055 * i)
        for q in range(9):
            a = (q / 8 - 0.5) * 2.5
            s.leaf(32 + 4 * math.sin(a), y + 5, a, w * rng.uniform(0.9, 1.15), 7.5, np.ones(3) * rng.uniform(0.62, 0.95), 3 + i * 0.3 + 3 * math.cos(a), widest=0.6, veins=1, rib=0.05)
    for a in (-0.6, 0.6):
        s.leaf(32, 138, a, 14, 6, np.ones(3) * 0.8, 3, widest=0.6, veins=1)


def foxglove(s, rng):
    """A foxglove's spire: bells hanging outwards, large below and budding at the tip."""
    s.stem([(56, 302), (56, 12)], 5, rgb("#6d8a45"), 0)
    for i in range(17):
        t = i / 16
        y, size = 236 - 214 * t ** 0.93, 41 * (1 - 0.74 * t)
        for side in (-1, 0, 1) if t < 0.85 else (0,):
            a = side * 2.0 + math.pi * (side == 0) + rng.uniform(-0.12, 0.12)
            tone = np.ones(3) * rng.uniform(0.84, 0.97)
            x0 = 56 + side * 3
            s.leaf(x0, y - (8 if side == 0 else 0), a, size, size * 0.62, tone, 4 + 3 * (side == 0) + (1 - t) * 2, widest=0.72, veins=1, rib=0.0)
            # The mouth, its spotted throat in shade.
            mx, my = x0 + math.sin(a) * size * 0.84, y - (8 if side == 0 else 0) - math.cos(a) * size * 0.84
            at, dx, dy = s.window(mx, my, size * 0.3)
            d = np.hypot(dx / (size * 0.23), dy / (size * 0.13))
            spots = 0.62 - 0.3 * (np.sin(dx * 2.1) * np.sin(dy * 2.6) > 0.4)
            s.lay(at, d < 1, np.repeat((spots * (0.7 + 0.4 * d))[..., None], 3, -1), 9 + 3 * (side == 0) + (1 - t) * 2 + 0 * d)


def poppy(s, rng):
    """A poppy from above: four broad crumpled petals, dark at their foot, round a dark crown."""
    for q in range(4):
        a = q * math.pi / 2 + 0.3
        at, dx, dy = s.window(64, 64, 63)
        u, v = (dx * math.sin(a) - dy * math.cos(a)) / 58, (dx * math.cos(a) + dy * math.sin(a)) / 58
        d = np.hypot((u - 0.48) / 0.52, v / 0.72) + 0.03 * np.sin(np.arctan2(v, u) * 23) + 0.03 * np.sin(v * 21 + q)
        folds = 0.05 * np.sin(np.arctan2(v, u + 0.12) * 26 + 2 * np.sin(u * 7)) * smooth(0.15, 0.6, u)
        tone = (0.9 + folds - 0.1 * v ** 2) * (0.25 + 0.75 * smooth(0.14, 0.32, np.hypot(u, v)))
        s.lay(at, d < 1, np.repeat(tone[..., None], 3, -1), 3 * (q % 2) + 6 * folds * 5 + 0 * d)
    for k in range(60):
        r, a = 11 + rng.uniform(-3, 4), rng.uniform(0, 6.28)
        at, dx, dy = s.window(64 + r * math.cos(a), 64 + r * math.sin(a), 2.4)
        s.lay(at, np.hypot(dx, dy) < 1.5, np.ones(3) * 0.1, 14 + 0 * dx)
    at, dx, dy = s.window(64, 64, 8)
    s.lay(at, np.hypot(dx, dy) < 7, rgb("#5f7a3c") * (0.75 + 0.35 * (np.cos(np.arctan2(dy, dx) * 9) > 0))[..., None], 16 + 0 * dx)


def daisy(s, rng):
    for layer in range(2):
        for k in range(17):
            s.leaf(48, 48, (k + layer * 0.5) / 17 * 2 * math.pi + rng.uniform(-0.06, 0.06), rng.uniform(41, 45), 9.5, np.ones(3) * rng.uniform(0.9, 1.0), layer * 2, widest=0.68, veins=1, rib=-0.05)
    at, dx, dy = s.window(48, 48, 13)
    d = np.hypot(dx, dy) / 11.5
    s.lay(at, d < 1, rgb("#eab52c") * (1.08 - 0.3 * d + 0.12 * np.sin(dx * 3) * np.sin(dy * 3))[..., None], 8 - 4 * d * d)


def herb(s, rng):
    """Low, deeply cut leaves from one foot, as poppies and daisies have."""
    greens = [rgb(c) for c in ("#56803a", "#648f45", "#497033")]
    for k, a in enumerate((-0.95, 0.9, -0.55, 0.5, -0.2, 0.22, 0.0)):
        s.leaf(64 + 8 * a, 125, a, 112 - 34 * abs(a), 27, greens[k % 3] * rng.uniform(0.9, 1.1), k * 2.5, widest=0.6, lobes=8, veins=8, bend=0.25 * a, light=0.78 + 0.05 * k)


def lavender_leaves(s, rng):
    greens = [rgb(c) for c in ("#7f9468", "#8ba075", "#6f855a")]
    for k in range(40):
        a = rng.uniform(-0.55, 0.55)
        s.leaf(48 + 22 * a, 158 - rng.uniform(0, 30), a * 0.9, rng.uniform(70, 122) * (1 - 0.35 * abs(a)), rng.uniform(5, 7), greens[k % 3] * rng.uniform(0.88, 1.1), k * 0.5, veins=1, rib=0.12, light=0.72 + 0.008 * k)


PAINTERS = {
    "boxwood-sprig": boxwood_sprig, "copper-sprig": copper_sprig, "clover-mat": clover_mat, "thyme-mat": thyme_mat, "lily-pad": lily_pad, "lily-petal": lily_petal,
    "grass": grass_tuft, "plume": plume, "bulrush": bulrush, "reed": reed, "lavender": lavender, "lavender-leaves": lavender_leaves, "foxglove": foxglove, "poppy": poppy, "daisy": daisy, "herb": herb,
    "hydrangea-sprig": hydrangea_sprig, "hydrangea-head": hydrangea_head, "frond": frond, "coneflower": coneflower, "coneflower-leaves": coneflower_leaves}


def blur(a, sigma):
    """A soft blur over an array (its edges wrap, which the fill below does not mind)."""
    fy, fx = np.meshgrid(np.fft.fftfreq(a.shape[0]), np.fft.fftfreq(a.shape[1]), indexing="ij")
    k = np.exp(-2 * (math.pi * sigma) ** 2 * (fx * fx + fy * fy))
    return np.real(np.fft.ifft2(np.fft.fft2(a) * k))


def paint(name, seed):
    """A place's colour (its own bled out under the cut edge, so distant mips do not darken), alpha and normals."""
    s = Sheet(name)
    PAINTERS[name](s, np.random.default_rng(seed))
    keep = np.zeros_like(s.a)
    m = 2 * SS
    keep[m:-m, m:-m] = True
    s.a &= keep

    def down(x):
        return x.reshape(s.h, SS, s.w, SS, *x.shape[2:]).mean(axis=(1, 3))
    cover = s.a.astype(float)
    alpha, colour = down(cover), down(np.clip(s.c, 0, 1) * cover[..., None])
    colour = colour / np.maximum(alpha, 1e-6)[..., None]
    filled, mass = np.zeros_like(colour), np.zeros_like(alpha)
    for sigma in (1.5, 5, 18, 60):
        w = np.clip(blur(alpha, sigma), 0, 1)
        got = np.stack([blur(colour[..., i] * alpha, sigma) for i in range(3)], -1) / np.maximum(w, 1e-4)[..., None]
        take = (1 - mass) * np.clip(w * 20, 0, 1)
        filled, mass = filled + got * take[..., None], mass + take
    filled = np.clip(filled / np.maximum(mass, 1e-6)[..., None], 0, 1)
    solid = np.clip(alpha * 2, 0, 1)[..., None]
    colour = colour * solid + filled * (1 - solid)
    z = down(np.where(s.a, s.z, 0)) / np.maximum(alpha, 1e-6)
    z = np.where(alpha > 0.02, z, 0)
    gx, gy = np.zeros_like(z), np.zeros_like(z)
    inner = alpha > 0.98
    gx[:, 1:-1] = np.where(inner[:, 2:] & inner[:, :-2], (z[:, 2:] - z[:, :-2]) / 2, 0)
    gy[1:-1] = np.where(inner[2:] & inner[:-2], (z[2:] - z[:-2]) / 2, 0)
    n = np.stack([-np.clip(gx, -1.2, 1.2), np.clip(gy, -1.2, 1.2), np.ones_like(z)], -1)
    return np.clip(colour, 0, 1), alpha, n / np.linalg.norm(n, axis=-1, keepdims=True)


def paint_leaves(colour, normal):
    for i, (name, (x, y, w, h)) in enumerate(PLACES.items()):
        c, a, n = paint(name, 0x1EAF + i)
        colour[y:y + h, x:x + w] = np.dstack([c, a])
        normal[y:y + h, x:x + w] = n * 0.5 + 0.5
