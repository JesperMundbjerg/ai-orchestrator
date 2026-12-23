# What grows in the office outside its garden: the greenery along the planters and the potted plants,
# with their pots. Painted into the free places of the garden's atlas and made as garden_plants.py's
# plants are. Pots, the clipped hedge and the ivy are in metres; the potted plants are a unit tall
# from the soil and as much across for each unit of width.
import math

import numpy as np

import garden_leaves as leaves
import garden_plants as plants
from garden_plants import Plant, card, norm, spot, strip, v3

rgb, smooth = leaves.rgb, leaves.smooth

leaves.PLACES.update({
    "monstera": (0, 656, 112, 112),
    "fiddle": (112, 656, 80, 112),
    "rubber": (192, 656, 56, 112),
    "bark": (248, 656, 24, 112),
    "soil": (272, 656, 64, 64),
    "glaze": (272, 720, 64, 48),
    "snake": (640, 672, 224, 48),
    "stalk": (640, 720, 112, 24),
    "ivy": (864, 512, 64, 256),
    "olive": (928, 640, 96, 128),
    "sprout": (336, 400, 112, 48),
    "crumbs": (448, 400, 32, 32),
})


def monstera(s, rng):
    """A Swiss cheese plant's leaf: heart-shaped, cut from its edge between the veins, a few holes by its rib."""
    at, dx, dy = s.window(56, 56, 80)
    t = (100 - (dy + 56)) / 96
    v = dx
    tt = np.clip(t + 0.1, 0, 1.1) / 1.1
    half = 53 * np.sin(math.pi * tt ** 0.72) ** 0.62
    notch = (t < 0.1) & (np.abs(v) < 9 * np.clip((0.1 - t) * 10, 0, 1.4))
    across = np.abs(v) / np.maximum(half, 1e-3)
    band = (t - 0.34 * np.abs(v) / 53 + 0.04 * np.sign(v)) * 6.2
    side = np.abs((band % 1) - 0.5) * 2
    cut = (across > 0.42) & (side > 0.985 - 0.2 * smooth(0.42, 1.0, across)) & (t > 0.02) & (t < 0.86)
    hole = (np.hypot((np.abs(v) - 0.24 * half) / 3.6, ((band % 1) - 0.02) * 6) < 1) & (t > 0.2) & (t < 0.7)
    vein = smooth(0.86, 1.0, 1 - side)
    tone = 0.84 + 0.2 * t - 0.12 * across ** 2 + 0.2 * vein * (across < 0.9) + 0.28 * (np.abs(v) < 1.0) + 0.07 * np.sign(v)
    s.lay(at, (t > -0.05) & (t < 1) & (np.abs(v) < half) & ~notch & ~cut & ~hole, rgb("#466f33") * tone[..., None], -1.5 * vein - 2.0 * (np.abs(v) < 1.2) + 1.5 * (1 - across))


def fiddle(s, rng):
    """A fiddle-leaf fig's leaf: broad above, waisted below, its veins pale."""
    s.leaf(40, 110, 0, 106, 74, rgb("#4a7a34"), widest=0.62, veins=7, rib=0.4, light=1.0)


def rubber(s, rng):
    """A rubber plant's leaf: thick, plain and dark, its rib pale, the sky's shine down one half."""
    s.leaf(28, 110, 0, 107, 50, rgb("#3a5232"), widest=0.52, veins=16, rib=0.75, light=1.0)
    at, dx, dy = s.window(28, 56, 60)
    s.c[at] = s.c[at] * (1 + 0.5 * np.exp(-((dx + 11) / 6) ** 2) * smooth(48, 20, np.abs(dy)))[..., None]


def bark(s, rng):
    at, dx, dy = s.window(12, 56, 70)
    n = 0.5 * np.sin(dx * 2.1 + 1.3 * np.sin(dy * 0.16)) + 0.5 * np.sin(dy * 0.9 + 2 * np.sin(dx * 0.7))
    s.lay(at, np.ones_like(dx, bool), rgb("#7a6248") * (0.95 + 0.16 * n + rng.uniform(-0.08, 0.08, dx.shape))[..., None], n)


def soil(s, rng):
    at, dx, dy = s.window(32, 32, 40)
    s.lay(at, np.ones_like(dx, bool), np.broadcast_to(rgb("#3b2a1c"), dx.shape + (3,)), 0 * dx)
    for k in range(420):
        x, y, r = rng.uniform(0, 64), rng.uniform(0, 64), rng.uniform(1.0, 3.2)
        at, dx, dy = s.window(x, y, r)
        d = np.hypot(dx, dy) / r
        s.lay(at, d < 1, rgb("#4e3825") * rng.uniform(0.65, 1.3) * (1.1 - 0.35 * d)[..., None], 0.1 + 2 * (1 - d) + 0.002 * k)


def glaze(s, rng):
    """A pot's side: near grey, so that it takes the pot's own colour."""
    at, dx, dy = s.window(32, 24, 40)
    s.lay(at, np.ones_like(dx, bool), np.repeat((0.79 + 0.012 * np.sin(dy * 1.3) + rng.uniform(-0.012, 0.012, dx.shape))[..., None], 3, -1), 0 * dx)


def snake(s, rng):
    """A snake plant's blade, lying with its foot at the left: grey-green bands, yellow edges."""
    at, dx, dy = s.window(112, 24, 130)
    t, v = np.clip((dx + 108) / 214, 0, 1), dy
    half = 20 * np.clip(0.72 + 1.1 * t, 0, 1) * np.clip((1 - t) * 2.4, 0, 1) ** 0.6
    across = np.abs(v) / np.maximum(half, 1e-3)
    band = np.sin(t * 74 + 1.4 * np.sin(v * 0.5 + t * 20) + 1.1 * np.sin(v * 1.1))
    c = np.where((band > 0.15)[..., None], rgb("#7d9a5c"), rgb("#3f6636")) * (0.86 + 0.24 * t)[..., None]
    c = np.where((across > 0.76)[..., None], rgb("#cdbf5a"), c)
    s.lay(at, (dx > -109) & (t < 0.998) & (np.abs(v) < half), c, 3 * across ** 2)


def stalk(s, rng):
    at, dx, dy = s.window(56, 12, 60)
    s.lay(at, np.ones_like(dx, bool), rgb("#58813c") * (1 - 0.02 * np.abs(dy))[..., None], -np.abs(dy) * 0.2)


def ivy(s, rng):
    """A trail of ivy, from its root at the bottom to its tip: five-pointed leaves either side."""
    s.stem([(32, 254), (29, 190), (35, 120), (31, 60), (32, 16)], 2.2, rgb("#6b5a3a"), 0)
    greens = [rgb(c) for c in ("#4b6b35", "#5a7c3f", "#3f5e30")]
    n = 21
    for i in range(n):
        t = i / (n - 1)
        side, size = (-1 if i % 2 else 1), 27 * (1 - 0.5 * t) * rng.uniform(0.88, 1.1)
        x, y, a = 32 + side * 5, 240 - 222 * t, side * rng.uniform(0.75, 1.25)
        green, z = greens[rng.integers(3)] * rng.uniform(0.88, 1.12) * (0.92 + 0.3 * t), 3 + (i % 3) * 3
        for b, l in ((-1.75, 0.5), (1.75, 0.5), (-0.85, 0.72), (0.85, 0.72), (0, 1.0)):
            s.leaf(x, y, a + b, size * l, size * 0.64, green, z + l, widest=0.4, veins=2, rib=0.45)


def olive(s, rng):
    """An olive's twig: narrow grey-green leaves in pairs, some showing their paler backs."""
    s.stem([(48, 126), (46, 70), (49, 14)], 2.4, rgb("#7a6a4c"), 0)
    for i in range(15):
        t = i / 14
        for side in (-1, 1):
            pale = rng.uniform() < 0.3
            s.leaf(48, 118 - 100 * t, side * rng.uniform(0.6, 1.15) * (1 - 0.45 * t), rng.uniform(34, 46) * (1 - 0.35 * t), 8.5,
                   rgb("#a3b283" if pale else "#66834a") * rng.uniform(0.88, 1.12), 2 + rng.uniform(0, 4), widest=0.5, veins=1, rib=0.25)
    s.leaf(49, 26, 0, 22, 7, rgb("#7a975a"), 8, veins=1)


def sprout(s, rng):
    """A seedling's leaf, lying with its stalk at the left: near grey, as it is green, dry or faded by the credits it stands for."""
    s.leaf(3, 24, math.pi / 2, 106, 43, np.ones(3) * 0.8, widest=0.42, veins=6, rib=0.2)


def crumbs(s, rng):
    at, dx, dy = s.window(16, 16, 24)
    s.lay(at, np.ones_like(dx, bool), np.full(dx.shape + (3,), 0.6), 0 * dx)
    for k in range(150):
        r = rng.uniform(1.0, 2.8)
        at, dx, dy = s.window(rng.uniform(0, 32), rng.uniform(0, 32), r)
        d = np.hypot(dx, dy) / r
        s.lay(at, d < 1, np.repeat((rng.uniform(0.62, 0.95) * (1.05 - 0.3 * d))[..., None], 3, -1), 0.1 + 2 * (1 - d) + 0.002 * k)


leaves.PAINTERS.update({"sprout": sprout, "crumbs": crumbs, "monstera": monstera, "fiddle": fiddle, "rubber": rubber, "bark": bark, "soil": soil, "glaze": glaze, "snake": snake, "stalk": stalk, "ivy": ivy, "olive": olive})


def tube(p, name, line, radii, sides=5):
    """A stem along a line of points, its painting running up it."""
    rows = []
    for i, at in enumerate(line):
        along = norm(line[min(i + 1, len(line) - 1)] - line[max(i - 1, 0)])
        x = norm(np.cross(along, v3(0.3, 0.1, 1)))
        z = np.cross(x, along)
        v = i / (len(line) - 1)
        row = []
        for k in range(sides + 1):
            a = k / sides * 2 * math.pi
            d = x * math.cos(a) + z * math.sin(a)
            u = abs(k / sides * 2 - 1)
            row.append(p.vert(at + d * radii[i], spot(name, v, u, 4) if name == "stalk" else spot(name, u, 1 - v, 4), d + v3(0, 0.2, 0)))
        rows.append(row)
    for lo, hi in zip(rows[:-1], rows[1:]):
        for k in range(sides):
            p.faces.append((lo[k], lo[k + 1], hi[k + 1], hi[k]))


def blade(p, name, foot, a, rise, length, width, droop, fold=0.12, rows=3):
    """One leaf from its stalk, towards `a` and rising by `rise`, folded along its rib and drooping to its tip."""
    out, up = norm(around(a, rise)), norm(around(a) * -rise + v3(0, 1, 0))
    side = norm(np.cross(out, up))
    ids = []
    for i in range(rows):
        t = i / (rows - 1)
        at = foot + out * length * t + v3(0, -droop * length * t * t, 0)
        n = norm(up + out * droop * t)
        ids.append([p.vert(at + side * width * e + up * width * fold * abs(e) * 2, spot(name, 0.5 + e, 1 - t, 1), n + side * e * 0.5 + v3(0, 0.3, 0)) for e in (-0.5, 0, 0.5)])
    for a, b in zip(ids[:-1], ids[1:]):
        for k in range(2):
            p.faces.append((a[k], a[k + 1], b[k + 1], b[k]))


def around(a, y=0.0):
    return v3(math.sin(a), y, math.cos(a))


def monstera_plant(rng):
    """Long stalks from one crown, each with a great cut leaf hanging outwards."""
    p = Plant()
    for k in range(13):
        a, t = k * 2.39996, k / 12
        reach, h = 0.2 - 0.12 * t + rng.uniform(-0.02, 0.02), 0.36 + 0.56 * t + rng.uniform(-0.03, 0.03)
        out = around(a)
        top = out * reach + v3(0, h, 0)
        tube(p, "stalk", [out * 0.02, out * reach * 0.45 + v3(0, h * 0.66, 0), top], [0.011, 0.008, 0.006], 3)
        l = rng.uniform(0.25, 0.3) * (1 - 0.15 * t)
        blade(p, "monstera", top - out * 0.04, a, -0.35 + 0.6 * t, l, l * 0.95, 0.5)
    return p


def rubber_plant(rng):
    """Three upright stems, set all the way up with big dark leaves."""
    p = Plant()
    for q, (h, n) in enumerate(((0.9, 13), (0.7, 9), (0.52, 7))):
        b = q * 2.1 + 0.4
        foot, top = around(b) * 0.04, around(b) * (0.05 + 0.06 * q) + v3(0, h, 0)
        tube(p, "bark", [foot, (foot + top) / 2 + around(b + 1) * 0.012, top], [0.014, 0.011, 0.006], 4)
        for k in range(n):
            t = (k + 1) / n
            a = k * 2.39996 + q
            rise = 0.35 + 0.9 * t ** 3
            l = rng.uniform(0.25, 0.3) * (1 - 0.25 * t)
            blade(p, "rubber", foot + (top - foot) * (0.16 + 0.84 * t), a, rise, l, l * 0.5, 0.18)
    return p


def fiddle_plant(rng):
    """A fiddle-leaf fig kept as a small tree: a bare trunk and a round head of large leaves."""
    p = Plant()
    tube(p, "bark", [v3(0, 0, 0), v3(0.012, 0.3, 0.01), v3(0, 0.62, 0), v3(0.01, 0.86, 0)], [0.022, 0.018, 0.014, 0.006], 5)
    n = 27
    for k in range(n):
        t = k / (n - 1)
        a = k * 2.39996
        l = rng.uniform(0.23, 0.29) * (1 - 0.2 * t)
        rise = -0.15 + 1.5 * t ** 1.6
        foot = around(a) * (0.05 * math.sin(math.pi * min(1, t + 0.15))) + v3(0, 0.44 + 0.4 * t, 0)
        blade(p, "fiddle", foot, a, rise, l, l * 0.7, 0.3)
    return p


def snake_plant(rng):
    """Stiff blades standing close together, a little twisted."""
    p = Plant()
    for k in range(13):
        a = k * 2.39996
        r, h = 0.035 + 0.034 * math.sqrt(k), (0.98 - 0.045 * k) * rng.uniform(0.93, 1.0)
        out, twist = around(a), rng.uniform(-0.7, 0.7)
        ids = []
        for i in range(4):
            t = i / 3
            at = out * (r + 0.13 * r / 0.12 * t * t) + v3(0, h * t, 0)
            side, face = around(a + math.pi / 2 + twist * t), around(a + twist * t)
            ids.append([p.vert(at + side * 0.085 * e + face * abs(e) * 0.03, spot("snake", t, 0.5 + e, 1), face * 0.9 + side * e + v3(0, 0.45, 0)) for e in (-0.5, 0, 0.5)])
        for lo, hi in zip(ids[:-1], ids[1:]):
            for q in range(2):
                p.faces.append((lo[q], lo[q + 1], hi[q + 1], hi[q]))
    return p


def olive_plant(rng):
    """A young olive tree: a crooked trunk, a loose silvery head."""
    p = Plant()
    fork = v3(0.02, 0.46, 0.0)
    tube(p, "bark", [v3(0, 0, 0), v3(0.03, 0.2, 0.015), fork], [0.022, 0.018, 0.015], 5)
    for q in range(4):
        a = q * 1.6 + 0.3
        tube(p, "bark", [fork, fork + around(a) * 0.07 + v3(0, 0.12, 0), fork + around(a) * 0.12 + v3(0, 0.27, 0)], [0.01, 0.007, 0.004], 3)
    for k in range(46):
        t = (k + 0.5) / 46
        polar, a = math.acos(1 - 1.72 * t), k * 2.39996
        d = v3(math.sin(polar) * math.sin(a), math.cos(polar), math.sin(polar) * math.cos(a))
        r = rng.uniform(0.45, 1.0)
        foot = v3(0.01, 0.66, 0) + d * v3(0.17, 0.18, 0.17) * r
        out = norm(d + v3(0, 0.35, 0) + rng.uniform(-0.35, 0.35, 3))
        side = norm(np.cross(out, around(a + rng.uniform(-1.2, 1.2), 0.5)))
        strip(p, "olive", [foot, foot + out * 0.19], [0.15, 0.15], [side, side], [d + v3(0, 0.45, 0)] * 2)
    return p


def pot(profile, sides=14):
    """A turned pot with a rim and soil in it; its height and colour are the office's to choose."""
    p = Plant()
    rows = []
    for i, (r, y) in enumerate(profile):
        before, after = profile[max(i - 1, 0)], profile[min(i + 1, len(profile) - 1)]
        flat, rise = after[0] - before[0], after[1] - before[1]
        rows.append([p.vert(around(k / sides * 2 * math.pi) * r + v3(0, y, 0), spot("glaze", 0.1 + 0.8 * abs(k / sides * 2 - 1), 0.9 - 0.8 * i / len(profile), 4), around(k / sides * 2 * math.pi) * rise + v3(0, -flat, 0)) for k in range(sides)])
    for lo, hi in zip(rows[:-1], rows[1:]):
        for k in range(sides):
            p.faces.append((lo[k], lo[(k + 1) % sides], hi[(k + 1) % sides], hi[k]))
    r, y = profile[-1]
    mid = p.vert(v3(0, y + 0.02, 0), spot("soil", 0.5, 0.5, 4), v3(0, 1, 0))
    ring = [p.vert(v3(math.sin(a) * r, y, math.cos(a) * r), spot("soil", 0.5 + 0.5 * math.sin(a), 0.5 + 0.5 * math.cos(a), 4), v3(0, 1, 0)) for a in np.linspace(0, 2 * math.pi, sides, endpoint=False)]
    for k in range(sides):
        p.faces.append((mid, ring[k], ring[(k + 1) % sides]))
    return p


HALF, DEEP, TALL = 0.31, 0.15, 0.25


def hedge(rng):
    """0.6 m of clipped box, a hand's breadth over the planter's edge: a solid core of leaves, its faces and corners broken by leafy ends."""
    p = Plant()

    def face(a, b, c, d, n):
        ids = [p.vert(v, spot("boxwood-sprig", *uv), n) for v, uv in zip((a, b, c, d), ((0.3, 0.7), (0.7, 0.7), (0.7, 0.3), (0.3, 0.3)))]
        p.faces.append(tuple(ids))
    x, z, y = HALF - 0.02, DEEP - 0.035, TALL - 0.035
    for half in (-1, 1):
        l, r = (-x, 0) if half < 0 else (0, x)
        face(v3(l, y, z), v3(r, y, z), v3(r, y, -z), v3(l, y, -z), v3(0, 1, 0))
        for s in (-1, 1):
            e = (l, r) if s > 0 else (r, l)
            face(v3(e[0], 0, s * z), v3(e[1], 0, s * z), v3(e[1], y, s * z), v3(e[0], y, s * z), v3(0, 0.35, s))
        face(v3(half * x, 0, half * z), v3(half * x, 0, -half * z), v3(half * x, y, -half * z), v3(half * x, y, half * z), v3(half, 0.35, 0))

    def end(at, n, size):
        n = norm(n + rng.uniform(-0.16, 0.16, 3))
        across = norm(np.cross(n, around(rng.uniform(0, 6.28), 0.4)))
        card(p, "boxwood-sprig", at, across * size, np.cross(across, n) * size, n + v3(0, 0.3, 0))
    for k in range(5):
        end(v3(-HALF + 0.06 + 0.125 * k, TALL - 0.02, 0.05 * (-1) ** k), v3(0, 1, 0), 0.24)
    for s in (-1, 1):
        for k in range(4):
            end(v3(-HALF + 0.08 + 0.155 * k, TALL - 0.055, s * (DEEP - 0.03)), v3(0, 0.8, s), 0.2)
            end(v3(-HALF + 0.05 + 0.165 * k, 0.09, s * (DEEP - 0.012)), v3(0, 0.12, s), 0.21)
    return p


def ivy_trails(rng):
    """Ivy out of the planter, over its edge (towards +z) and down its side; y is up from the edge."""
    p = Plant()
    for k, (x, fall) in enumerate(((-0.2, 0.3), (-0.06, 0.42), (0.08, 0.24), (0.21, 0.36))):
        lean = rng.uniform(-0.05, 0.05)
        line = [v3(x * 0.7, 0.0, 0.04), v3(x * 0.85, 0.075, 0.13), v3(x, 0.03, 0.212), v3(x + lean * 0.5, -fall * 0.5, 0.215), v3(x + lean, -fall, 0.2)]
        n = [v3(0, 1, 0.1), v3(0, 1, 0.5), v3(0, 0.7, 1), v3(0, 0.35, 1), v3(0, 0.3, 1)]
        strip(p, "ivy", line, [0.12, 0.13, 0.13, 0.13, 0.11], [v3(1, 0, 0.12 * (-1) ** k)] * 5, n)
    for x in (-0.12, 0.14):
        strip(p, "ivy", [v3(x, 0.02, -0.08), v3(x * 1.6, 0.1, 0.0), v3(x * 2.1, 0.05, 0.1)], [0.13] * 3, [v3(0.6, 0, -0.8)] * 3, [v3(0, 1, 0)] * 3)
    return p


def bed():
    """0.6 m of soil, as deep as a planter."""
    p = Plant()
    ids = [p.vert(v3(sx * 0.3, 0, sz * 0.152), spot("soil", (sx + 1) / 2, 0.35 + 0.3 * (sz + 1) / 2, 4), v3(0, 1, 0)) for sx, sz in ((-1, -1), (-1, 1), (1, 1), (1, -1))]
    p.faces.append(tuple(ids))
    return p


def sprout_stem():
    """A seedling's stem, a unit tall and a little crooked; its thickness in metres."""
    p = Plant()
    tube(p, "glaze", [v3(0, 0, 0), v3(0.005, 0.35, 0.003), v3(-0.004, 0.7, 0.002), v3(0, 1, 0)], [0.012, 0.01, 0.0085, 0.006], 5)
    return p


def sprout_leaf(length=0.13, width=0.07, rise=0.55):
    """A seedling's leaf in metres, out along +z from its stem. Cut to its shape, so that its shadow is a leaf's."""
    p = Plant()
    rows = []
    for t, w in ((0.0, 0.06), (0.22, 0.8), (0.45, 1.0), (0.72, 0.72), (1.0, 0.05)):
        at, n = v3(0, length * (rise * t - 0.38 * t * t), length * t), v3(0, 1, -rise + 0.8 * t)
        rows.append([p.vert(at + v3(width / 2 * w * e, 0.09 * width * w * abs(e), 0), spot("sprout", t, 0.5 + 0.46 * w * e, 1), n + v3(0.4 * e, 0, 0)) for e in (-1, 0, 1)])
    for lo, hi in zip(rows[:-1], rows[1:]):
        for k in range(2):
            p.faces.append((lo[k], lo[k + 1], hi[k + 1], hi[k]))
    return p


def sprout_tip():
    """Its growing tip: three leaves still folded together."""
    p = Plant()
    one = sprout_leaf(0.05, 0.026, 1.9)
    for k in range(3):
        s, c, first = math.sin(k * 2.0944), math.cos(k * 2.0944), len(p.verts)
        for (x, y, z), uv, (nx, ny, nz) in zip(one.verts, one.uvs, one.normals):
            p.vert(v3(x * c + z * s, y - 0.012, z * c - x * s) * 0.9, uv, v3(nx * c + nz * s, ny, nz * c - nx * s))
        p.faces += [tuple(first + i for i in f) for f in one.faces]
    return p


def sprout_bloom():
    """Its flower, 0.1 m across, turned a little to one side."""
    p = Plant()
    plants.bloom(p, "daisy", v3(0, 0, 0), 0.05, v3(0.25, 1, 0.35), 0.18, 8)
    return p


def sprout_mound():
    """The heap of earth it grows in: 0.18 m across, 0.04 high."""
    p = Plant()
    mid = p.vert(v3(0, 0.04, 0), spot("crumbs", 0.5, 0.5, 4), v3(0, 1, 0))
    rings = [[p.vert(v3(math.sin(a) * r, y, math.cos(a) * r), spot("crumbs", 0.5 + 5 * r * math.sin(a), 0.5 + 5 * r * math.cos(a), 4), v3(math.sin(a) * n, 1, math.cos(a) * n)) for a in np.linspace(0, 2 * math.pi, 9, endpoint=False)]
             for r, y, n in ((0.05, 0.032, 0.5), (0.09, -0.005, 1.2))]
    for k in range(9):
        q = (k + 1) % 9
        p.faces += [(mid, rings[0][k], rings[0][q]), (rings[0][k], rings[1][k], rings[1][q], rings[0][q])]
    return p


plants.PLANTS.update({
    "monstera": monstera_plant, "rubber": rubber_plant, "fiddle": fiddle_plant, "snake": snake_plant, "olive": olive_plant,
    "pottapered": lambda rng: pot([(0.135, 0.0), (0.142, 0.012), (0.196, 0.36), (0.212, 0.365), (0.215, 0.43), (0.207, 0.44), (0.19, 0.435), (0.186, 0.39)]),
    "potround": lambda rng: pot([(0.12, 0.0), (0.165, 0.05), (0.2, 0.15), (0.21, 0.25), (0.198, 0.36), (0.18, 0.425), (0.176, 0.44), (0.162, 0.435), (0.16, 0.39)]),
    "hedge": hedge, "ivy": ivy_trails, "bed": lambda rng: bed(),
    "sproutstem": lambda rng: sprout_stem(), "sproutleaf": lambda rng: sprout_leaf(), "sprouttip": lambda rng: sprout_tip(), "sproutbloom": lambda rng: sprout_bloom(), "sproutmound": lambda rng: sprout_mound(),
})
