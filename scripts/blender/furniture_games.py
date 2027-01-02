# What the lounge is played with (scripts/blender/furniture.py): the pool table and the dart board on its stand. The balls, the
# cue, the darts and the score are the game's own (src/ui/world/Games.tsx), and go by these: the cloth is 0.965 m up, the
# pockets and the board's middle where the game's plays end (games.ts).
import math

import numpy as np
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

from craft_build import turn
from furniture_build import WHITE
from furniture_things import BRASS, outline

CLOTH, RAIL = 0.965, 1.018
BAIZE, CUSHION, LINED = "#2f8570", "#27705e", "#6b4a38"
W, D = 0.675, 1.325                       # the cloth, from its middle to the rails
CORNER, SIDE = (0.655, 1.295, 0.105), (0.690, 0.0, 0.095)


def pockets():
    """Each pocket: its middle, its radius and where round it the rails' inner edge meets it, from and to, counter-clockwise from above."""
    x, z, r = CORNER
    a = math.atan2(math.sqrt(r * r - (W - x) ** 2), W - x)
    c = math.atan2(D - z, math.sqrt(r * r - (D - z) ** 2))
    first = (x, z, r, -a, math.pi - c)
    sx, _, sr = SIDE
    s = math.pi - math.acos((sx - W) / sr)
    return first, (sx, 0.0, sr, -s, s)


def edge(inside):
    """The line where cloth and rail meet, round all six pockets: outside them, for the rail, or `inside`, for the cloth. (x, z), counter-clockwise with z up the page."""
    (x, z, r, a0, a1), (sx, _, sr, s0, s1) = pockets()

    def arc(cx, cz, rr, a, b, n):
        if inside:
            b -= 2 * math.pi
        t = np.linspace(a, b, n)
        return np.stack([cx + rr * np.cos(t), cz + rr * np.sin(t)], 1)
    side, corner = arc(sx, 0.0, sr, s0, s1, 11), arc(x, z, r, a0, a1, 15)
    flip = lambda q, fx, fz: (q * (fx, fz))[:: fx * fz]
    return [side, corner, flip(corner, -1, 1), flip(side, -1, 1), flip(corner, -1, -1), flip(corner, 1, -1)]


def sheet(b, loops, y, stuff, tint, **kw):
    """A flat surface seen from above between these outlines: the first round it, the others holes in it."""
    flat = np.concatenate(loops)
    tris = tessellate_polygon([[Vector((p[0], p[1], 0)) for p in q] for q in loops])
    # Grain and weave along the table.
    b.add(np.stack([flat[:, 0], np.full(len(flat), y), flat[:, 1]], 1), [(0, 1, 0)] * len(flat), b.squares(stuff, flat[:, 1], flat[:, 0]), tris, stuff, tint, **kw)


def wall(b, line, y0, y1, stuff, tint, out=1, **kw):
    """Upright from y0 to y1 along a line, facing its left (out=1) or right."""
    line = np.asarray(line)
    rows = [y1, y0] if out > 0 else [y0, y1]
    b.grid([np.stack([line[:, 0], np.full(len(line), y), line[:, 1]], 1) for y in rows], stuff, tint, **kw)


def pool_table(b):
    outer = outline(1.65, 2.95, 0.07, per=5)
    rails, cloth = edge(False), edge(True)
    hole = np.concatenate(rails)
    # The cloth, and the rails' wood round it with its outer edge rolled.
    sheet(b, [np.concatenate(cloth)], CLOTH, "weave", BAIZE, rough=0.95, bump=0.25, lit=0.96)
    drawn = lambda by: outline(1.65 - 2 * by, 2.95 - 2 * by, 0.07 - by, per=5) * (1, -1)
    sheet(b, [drawn(0.012), hole], RAIL, "walnut", WHITE, rough=0.3, lit=1.0)
    close = lambda q: np.concatenate([q, q[:1]])
    round_ = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(close(outer), axis=0), axis=1))])
    roll = [(0.012, RAIL), (0.004, RAIL - 0.003), (0.0, RAIL - 0.012), (0.0, RAIL - 0.040), (0.006, RAIL - 0.046), (0.03, RAIL - 0.046)]
    b.grid([np.stack([close(drawn(i))[:, 0], np.full(len(outer) + 1, y), close(drawn(i))[:, 1]], 1)[::-1] for i, y in roll], "walnut", closed=True, rough=0.3, uv=np.array([b.squares("walnut", round_, np.full(len(round_), k * 0.014)) for k in range(len(roll))]))
    # Pockets: lined with leather down to a net's depth, a bead of leather round the mouth.
    for line in rails:
        b.tube(np.stack([line[:, 0], np.full(len(line), RAIL + 0.001), line[:, 1]], 1), 0.008, sides=5, stuff="leather", tint="#4a3429")
        wall(b, line, CLOTH - 0.004, RAIL, "leather", LINED)
    (x, z, r, *_), (sx, _, sr, *_) = pockets()
    for cx, cz, rr in [(x * i, z * k, r) for i in (-1, 1) for k in (-1, 1)] + [(-sx, 0, sr), (sx, 0, sr)]:
        b.lathe([(rr, CLOTH + 0.001), (rr * 0.98, 0.90), (rr * 0.86, 0.79), (rr * 0.5, 0.757), (0.0, 0.752)], 16, "leather", LINED, at=(cx, 0, cz))
    # Cushions: rubber under the same cloth, cut slanting at the pockets.
    def cushion(p, q, into):
        p, q, into = np.array(p), np.array(q), np.array(into)
        along = (q - p) / np.linalg.norm(q - p)
        rows = [(0.0, RAIL - 0.001, 0.0), (0.020, RAIL - 0.003, 0.014), (0.034, RAIL - 0.014, 0.026), (0.032, RAIL - 0.024, 0.026), (0.012, CLOTH, 0.012)]
        P = [[((p + along * cut + into * d)[0], y, (p + along * cut + into * d)[1]), ((q - along * cut + into * d)[0], y, (q - along * cut + into * d)[1])] for d, y, cut in rows]
        P = np.array(P)
        n = np.cross(P[0, 1] - P[0, 0], P[2, 0] - P[0, 0])
        b.grid(P if n[1] > 0 else P[:, ::-1], "weave", CUSHION, rough=0.95, bump=0.25)
        for end, s in ((P[:, 0], -1), (P[:, 1], 1)):
            b.add(end, [(along[0] * s, 0, along[1] * s)] * len(end), b.squares("weave", end[:, 0] + end[:, 2], end[:, 1]), [(0, k, k + 1) for k in range(1, len(end) - 1)], "weave", CUSHION, rough=0.95, bump=0.25, lit=0.95)
    gap, cz, cx = 0.100, rails[1][0][1] - 0.004, rails[1][-1][0] - 0.004
    for s in (-1, 1):
        for k in (-1, 1):
            cushion((s * W, k * gap), (s * W, k * cz), (-s, 0))
        cushion((-cx, s * D), (cx, s * D), (0, -s))
    # Sights let into the rails.
    for s in (-1, 1):
        for zz in (-0.99, -0.66, -0.33, 0.33, 0.66, 0.99):
            b.lathe([(0.008, RAIL), (0.007, RAIL + 0.0008), (0.0, RAIL + 0.0008)], 8, "plaster", "#f1e8d4", at=(s * 0.755, 0, zz), rough=0.2)
        for xx in (-0.33, 0.0, 0.33):
            b.lathe([(0.008, RAIL), (0.007, RAIL + 0.0008), (0.0, RAIL + 0.0008)], 8, "plaster", "#f1e8d4", at=(xx, 0, s * 1.405), rough=0.2)
    # The body under it: a walnut apron with a bead along its foot, closed below.
    for s in (-1, 1):
        b.bar((0.035, 0.30, 2.84), at=(s * 0.782, 0.823, 0), stuff="walnut", chamfer=0.006)
        b.bar((1.56, 0.30, 0.035), at=(0, 0.823, s * 1.420), stuff="walnut", chamfer=0.006)
        b.bar((0.050, 0.030, 2.87), at=(s * 0.782, 0.675, 0), stuff="walnut", chamfer=0.010)
        b.bar((1.60, 0.030, 0.050), at=(0, 0.675, s * 1.420), stuff="walnut", chamfer=0.010)
    b.bar((1.54, 0.02, 2.82), at=(0, 0.69, 0), stuff="walnut", chamfer=0)
    b.bar((0.004, 0.045, 0.20), at=(0.801, 0.83, 0), stuff="metal", tint=BRASS, chamfer=0.001, rough=0.3)
    # Turned legs on brass feet.
    for s in (-1, 1):
        for k in (-1, 1):
            at = (s * 0.60, 0, k * 1.15)
            b.lathe([(0.0, 0.0), (0.050, 0.0), (0.054, 0.008), (0.054, 0.045), (0.048, 0.055)], 14, "metal", BRASS, at=at, rough=0.3)
            b.lathe([(0.046, 0.055), (0.058, 0.20), (0.074, 0.38), (0.080, 0.46), (0.070, 0.505), (0.056, 0.52), (0.060, 0.535), (0.078, 0.545), (0.078, 0.57), (0.064, 0.585)], 14, "walnut", at=at)
            b.bar((0.17, 0.115, 0.17), at=(at[0], 0.64, at[2]), stuff="walnut", chamfer=0.008)
    # Chalk, left on the rails.
    b.bar((0.024, 0.022, 0.024), at=(0.772, RAIL + 0.011, 0.48), y=0.4, stuff="plaster", tint="#3f7fa6", chamfer=0.002)
    b.bar((0.024, 0.022, 0.024), at=(-0.768, RAIL + 0.011, -0.80), y=-0.2, stuff="plaster", tint="#3f7fa6", chamfer=0.002)


# Strokes of the board's numbers, in a cell 2 wide and 4 high.
DIGITS = {
    "0": [(0, 0, 2, 0), (2, 0, 2, 4), (2, 4, 0, 4), (0, 4, 0, 0)], "1": [(1, 0, 1, 4), (1, 4, 0.3, 3.2)], "2": [(0, 4, 2, 4), (2, 4, 2, 2.2), (2, 2.2, 0, 0), (0, 0, 2, 0)],
    "3": [(0, 4, 2, 4), (2, 4, 2, 0), (2, 0, 0, 0), (0.5, 2, 2, 2)], "4": [(1.5, 0, 1.5, 4), (1.5, 4, 0, 1.3), (0, 1.3, 2.2, 1.3)], "5": [(2, 4, 0, 4), (0, 4, 0, 2.2), (0, 2.2, 2, 2.2), (2, 2.2, 2, 0), (2, 0, 0, 0)],
    "6": [(2, 4, 0, 4), (0, 4, 0, 0), (0, 0, 2, 0), (2, 0, 2, 2), (2, 2, 0, 2)], "7": [(0, 4, 2, 4), (2, 4, 0.7, 0)], "8": [(0, 0, 2, 0), (2, 0, 2, 4), (2, 4, 0, 4), (0, 4, 0, 0), (0, 2, 2, 2)],
    "9": [(2, 2, 0, 2), (0, 2, 0, 4), (0, 4, 2, 4), (2, 4, 2, 0), (2, 0, 0, 0)],
}
ROUND = (20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5)


def stroke(b, p, q, z, wide, stuff, tint, **kw):
    """A flat line from p to q on an upright board facing +z."""
    p, q = np.array(p), np.array(q)
    t = (q - p) / max(np.linalg.norm(q - p), 1e-9)
    n = np.array((-t[1], t[0])) * wide / 2
    P = [(*(p - t * wide / 2 - n), z), (*(q + t * wide / 2 - n), z), (*(q + t * wide / 2 + n), z), (*(p - t * wide / 2 + n), z)]
    b.add(P, [(0, 0, 1)] * 4, [(0, 0), (0.2, 0), (0.2, 0.02), (0, 0.02)], [(0, 1, 2), (0, 2, 3)], stuff, tint, lit=1.0, **kw)


def dart_stand(b):
    cy, face = 1.75, 0.024

    def band(r0, r1, a0, a1, z, stuff, tint, n=3, **kw):
        t = np.linspace(a0, a1, n + 1)
        ring = lambda r: np.stack([r * np.sin(t), cy + r * np.cos(t), np.full(n + 1, z)], 1)
        P = np.concatenate([ring(r0), ring(r1)])
        b.add(P, [(0, 0, 1)] * len(P), P[:, :2] * 3, [q for k in range(n) for q in ((k, k + 1, k + n + 2), (k, k + n + 2, k + n + 1))], stuff, tint, lit=1.0, **kw)
    # Sisal in twenty wedges: cream and black, the doubles and trebles red and green.
    step = math.pi / 10
    for i in range(20):
        a0, a1 = (i - 0.5) * step, (i + 0.5) * step
        plain, hot = ("#2b2d2c", "#b0402f") if i % 2 == 0 else ("#e6d9bb", "#2f7d57")
        shade = 1 - b.rng.uniform(0, 0.06)
        plain, hot = (tuple(int(c[j:j + 2], 16) / 255 * shade for j in (1, 3, 5)) for c in (plain, hot))
        for r0, r1, t in ((0.050, 0.275, plain), (0.275, 0.300, hot), (0.300, 0.445, plain), (0.445, 0.470, hot)):
            band(r0, r1, a0, a1, face, "plaster", t, rough=0.95)
        band(0.470, 0.530, a0, a1, face, "plaster", "#2b2d2c", rough=0.95)
        s, c = math.sin(a0), math.cos(a0)
        stroke(b, (0.05 * s, cy + 0.05 * c), (0.472 * s, cy + 0.472 * c), face + 0.0015, 0.0022, "metal", "#c9cccf", rough=0.3)
        word, mid = str(ROUND[i]), (0.500 * math.sin(i * step), cy + 0.500 * math.cos(i * step))
        size = 0.0080
        for k, d in enumerate(word):
            left = (k - (len(word) - 1) / 2) * 3.1 - 1
            for x0, y0, x1, y1 in DIGITS[d]:
                stroke(b, (mid[0] + (left + x0) * size, mid[1] + (y0 - 2) * size), (mid[0] + (left + x1) * size, mid[1] + (y1 - 2) * size), face + 0.002, 0.0042, "plaster", "#ece6d8", rough=0.5)
    band(0.020, 0.050, 0, 2 * math.pi, face, "plaster", "#2f7d57", n=20, rough=0.95)
    band(0.0, 0.020, 0, 2 * math.pi, face + 0.0005, "plaster", "#b0402f", n=14, rough=0.95)
    for r in (0.020, 0.050, 0.275, 0.300, 0.445, 0.470):
        band(r - 0.0011, r + 0.0011, 0, 2 * math.pi, face + 0.0016, "metal", "#c9cccf", n=40, rough=0.3)
    keep, b.m = b.m, b.m @ turn(x=math.pi / 2, at=(0, cy, 0))
    # Its steel band, and round it a ring of cork-brown felt for the darts that miss.
    b.lathe([(0.534, -0.040), (0.534, face + 0.003), (0.534, face + 0.003), (0.528, face + 0.003), (0.528, face + 0.003), (0.528, face - 0.002)], 40, "metal", "#8d9093", rough=0.4)
    b.lathe([(0.625, -0.040), (0.625, 0.000), (0.619, 0.008), (0.540, 0.008), (0.534, 0.004)], 40, "boucle", "#7c5a43")
    b.m = keep
    # The stand: oak boards between two walnut posts, on feet.
    for k in range(9):
        b.bar((0.1385, 2.50, 0.024), at=((k - 4) * 0.1385, 1.43, -0.062), stuff="oak", chamfer=0.004, lit=0.96, tint=tuple(np.array(WHITE) * (1 - b.rng.uniform(0, 0.14))))
    for s in (-1, 1):
        b.bar((0.055, 2.66, 0.10), at=(s * 0.6475, 1.37, -0.095), stuff="walnut", chamfer=0.008)
        b.bar((0.07, 0.05, 0.50), at=(s * 0.6475, 0.025, -0.12), stuff="walnut", chamfer=0.010)
    for y in (0.20, 2.60):
        b.bar((1.25, 0.07, 0.05), at=(0, y, -0.098), stuff="walnut", chamfer=0.006)
    b.bar((1.35, 0.035, 0.13), at=(0, 2.7175 - 0.035, -0.095), stuff="walnut", chamfer=0.008)
    # A slate for the score, with a shelf for the chalk.
    b.bar((0.66, 0.34, 0.014), at=(0, 0.87, -0.043), stuff="plaster", tint="#58635e", chamfer=0.002, rough=0.9, lit=1.0)
    for y in (0.69, 1.05):
        b.bar((0.72, 0.030, 0.026), at=(0, y, -0.038), stuff="walnut")
    for s in (-1, 1):
        b.bar((0.030, 0.39, 0.026), at=(s * 0.345, 0.87, -0.038), stuff="walnut")
    b.bar((0.72, 0.014, 0.07), at=(0, 0.678, -0.005), stuff="walnut")
    b.tube([(0.05, 0.692, 0.005), (0.12, 0.692, 0.012)], 0.006, sides=6, stuff="plaster", tint="#f3efe6")
    b.bar((0.10, 0.030, 0.045), at=(-0.18, 0.700, 0.0), y=0.15, stuff="weave", tint="#8a7a6a", chamfer=0.006)
    chalk = dict(stuff="plaster", tint="#dfe3dc", rough=1.0)
    stroke(b, (0.0, 0.74), (0.0, 1.0), -0.0352, 0.005, **chalk)
    for side, rows in ((-1, (5, 3)), (1, (5, 5, 2))):
        for r, n in enumerate(rows):
            x, y = side * 0.165 - 0.06, 0.945 - r * 0.075
            for k in range(min(n, 4)):
                stroke(b, (x + k * 0.026, y), (x + k * 0.026 + 0.004 * ((k + r) % 2), y + 0.045), -0.0352, 0.0055, **chalk)
            if n == 5:
                stroke(b, (x - 0.018, y + 0.004), (x + 0.096, y + 0.040), -0.0352, 0.0055, **chalk)
    # Where to stand: a brass strip on the floor.
    b.bar((1.10, 0.012, 0.045), at=(0, 0.016, 2.35), stuff="metal", tint=BRASS, chamfer=0.003, rough=0.35)


def models():
    yield "pool-table", pool_table, 420
    yield "dart-stand", dart_stand, 300
