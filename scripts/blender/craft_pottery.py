# The potter's station (scripts/blender/craft.py): a kick wheel in a timber frame with its splash tray, a shelf of finished
# pots at the maker's left, a bucket and a cut block of clay at the right; and the pot at every stage, from a lump to
# a glazed vase. The wheel (head, shaft and flywheel) and the pot are models of their own, which turn round x = z = 0.
import math

import numpy as np

from craft_build import WHITE, srgb

HEAD = 0.805  # the wheel head's top, where a pot stands
CLAY, SLIP = srgb("#b8794f"), srgb("#c9a283")
SPLASH = srgb("#d2b196")


def vessel(b, outer, wall, at, tile="glaze", tint=WHITE, segs=20, inside=None, mask=0.0, rough=None, wobble=None, depth=None, fine=True):
    """A hollow pot: `outer` [(r, y)] from the foot up, a rounded lip, and down inside to `depth`."""
    (rf, yf), (rt, yt) = outer[0], outer[-1]
    if b.far and not fine:
        b.lathe(outer[::2] + ([outer[-1]] if len(outer) % 2 == 0 else []) + [(0, yt - 0.02)], 6, tile, tint, at, mask=mask, rough=rough, far_segs=6)
        return
    b.lathe(([] if not fine else [(0, yf), (rf * 0.8, yf), (rf * 0.8, yf)]) + outer, segs, tile, tint, at, mask=mask, rough=rough, wobble=wobble)
    down = [(max(0.004, r - wall), y) for r, y in outer if y > (yf + 0.02 if depth is None else yt - depth)][::-1]
    down = down[:1] + down[1::3] + ([down[-1]] if len(down) % 3 != 2 else [])
    lip = [(rt, yt), (rt - wall * 0.25, yt + wall * 0.45), (rt - wall * 0.75, yt + wall * 0.45), (rt - wall, yt)]
    if not fine:
        lip, down = [(rt, yt), (rt - wall * 0.5, yt + wall * 0.4), (rt - wall, yt)], [down[0], down[-1]]
    if b.far:
        b.lathe([(rt, yt), (rt - wall, yt), (max(0, rt - wall - 0.02), yt - 0.03), (0, yt - 0.03)], segs, tile, inside or tint, at, mask=mask, rough=rough, wobble=wobble)
    else:
        b.lathe(lip + down[1:] + [(0, down[-1][1])], segs, tile, inside or tint, at, mask=mask, rough=rough, wobble=wobble)


def station(b):
    pine, dark = srgb("#f4e6d2"), srgb("#d9c6ae")
    # The frame: four posts, rails low and high.
    for sx in (-1, 1):
        for sz in (-1, 1):
            b.bar((0.066, 0.7, 0.066), (sx * 0.305, 0.35, sz * 0.275), tile="darkwood", tint=pine, chamfer=0.006)
        b.bar((0.04, 0.075, 0.49), (sx * 0.305, 0.655, 0), tile="darkwood", tint=pine)
        b.bar((0.04, 0.06, 0.49), (sx * 0.305, 0.28, 0), tile="darkwood", tint=dark)
    b.bar((0.55, 0.075, 0.04), (0, 0.655, 0.275), tile="darkwood", tint=pine)
    b.bar((0.55, 0.075, 0.04), (0, 0.655, -0.275), tile="darkwood", tint=pine)
    b.bar((0.55, 0.06, 0.04), (0, 0.28, 0.275), tile="darkwood", tint=dark)
    b.bar((0.6, 0.05, 0.05), (0, 0.045, 0.0), tile="darkwood", tint=dark)
    # The treadle the maker kicks, from the back rail to the front.
    b.bar((0.09, 0.022, 0.6), (0.2, 0.085, -0.02), x=0.06, tile="wornwood", small=True)
    # The splash tray: boards, with a low front to reach over.
    for i in range(4):
        b.bar((0.7, 0.02, 0.158), (0, 0.704, -0.24 + i * 0.16), tile="wornwood", tint=srgb("#efe2d2"))
    b.bar((0.7, 0.1, 0.02), (0, 0.764, 0.325), tile="wornwood")
    b.bar((0.7, 0.05, 0.02), (0, 0.739, -0.325), tile="wornwood")
    for sx in (-1, 1):
        b.bar((0.02, 0.1, 0.63), (sx * 0.345, 0.764, 0), tile="wornwood")
    # Slip in the tray and thrown over it: wet, so it shines.
    b.blob(0.25, (0.01, 0.7145, 0.0), "plain", SPLASH, rise=0.004, segs=18, seed=3, rough=0.22, stretch=1.15)
    for i, (x, z, r) in enumerate([(-0.27, -0.24, 0.035), (0.26, 0.22, 0.045), (-0.22, 0.25, 0.03), (0.29, -0.2, 0.025), (0.05, -0.29, 0.03)]):
        b.blob(r, (x, 0.7145, z), "plain", SPLASH, rise=0.003, segs=8, seed=20 + i, rough=0.3)
    rng = np.random.default_rng(8)
    for i in range(9):
        a, r = rng.uniform(0, 2 * math.pi), rng.uniform(0.25, 0.33)
        b.blob(rng.uniform(0.01, 0.022), (math.cos(a) * r, 0.012, math.sin(a) * r * 0.95), "plain", srgb("#c7a88f"), rise=0.002, segs=6, seed=40 + i, rough=0.7)
    # A bowl of water and a sponge on a board across the tray's right side; a rib, a needle and a cutting wire.
    b.bar((0.13, 0.018, 0.66), (0.285, 0.823, 0), tile="wood")
    vessel(b, [(0.034, 0.0), (0.05, 0.012), (0.058, 0.035), (0.06, 0.055)], 0.006, (0.285, 0.832, 0.13), tint=srgb("#7f97a0"), segs=14, fine=False)
    b.lathe([(0.055, 0.0), (0.0, 0.0005)], 16, "plain", srgb("#b99c84"), (0.285, 0.873, 0.13), rough=0.05)
    if not b.far:
        b.ball(0.036, (0.288, 0.853, -0.005), "concrete", srgb("#f0c987"), segs=10, rows=6, squash=0.62, rough=1.0)
    b.bar((0.03, 0.006, 0.1), (0.262, 0.835, -0.12), y=0.35, tile="palewood", small=True)
    b.tube([(0.305, 0.837, -0.22), (0.3, 0.837, -0.13)], 0.006, 6, "wood", caps=True)
    b.tube([(0.3, 0.837, -0.13), (0.297, 0.838, -0.075)], 0.0016, 4, "steel")
    b.tube([(0.25, 0.838, -0.28), (0.29, 0.838, -0.3), (0.32, 0.838, -0.26)], 0.0013, 4, "steel")
    for p in ((0.25, 0.838, -0.28), (0.32, 0.838, -0.26)):
        b.bar((0.012, 0.012, 0.036), p, y=0.7, tile="darkwood", small=True, chamfer=0.003)
    shelf(b)
    supplies(b)


def shelf(b):
    x = -0.555
    for sz in (-1, 1):
        b.bar((0.235, 0.8, 0.022), (x, 0.4, sz * 0.265 + 0.03), tile="wood")
    for y in (0.09, 0.42, 0.74):
        b.bar((0.225, 0.022, 0.51), (x, y, 0.03), tile="wood")
    if not b.far:
        b.stick((x + 0.11, 0.12, -0.24), (x + 0.11, 0.7, 0.28), 0.022, 0.01, tile="palewood")
    # Finished work: bowls, a jug, a tall bottle, bare biscuit ware below.
    pots = [
        ([(0.036, 0), (0.05, 0.02), (0.078, 0.085), (0.076, 0.125), (0.05, 0.17), (0.034, 0.2), (0.04, 0.225)], (x, 0.751, -0.1), "glaze", srgb("#5f8ba0"), 0.0),
        ([(0.032, 0), (0.044, 0.015), (0.048, 0.09), (0.034, 0.14), (0.018, 0.17), (0.016, 0.21), (0.024, 0.228)], (x + 0.02, 0.751, 0.17), "glaze", srgb("#e9dfc8"), 0.0),
        ([(0.036, 0), (0.05, 0.012), (0.084, 0.05), (0.095, 0.085)], (x, 0.431, -0.09), "glaze", srgb("#6e8f6b"), 0.0),
        ([(0.036, 0), (0.05, 0.012), (0.084, 0.05), (0.095, 0.085)], (x, 0.466, -0.09), "glaze", srgb("#8fa98a"), 0.0),
        ([(0.044, 0), (0.06, 0.02), (0.07, 0.07), (0.058, 0.125), (0.05, 0.15), (0.057, 0.168)], (x, 0.431, 0.14), "glaze", srgb("#c49a55"), 0.0),
        ([(0.05, 0), (0.066, 0.02), (0.074, 0.1), (0.066, 0.16), (0.07, 0.18)], (x, 0.101, -0.1), "clay", srgb("#d08a62"), 0.0),
        ([(0.04, 0), (0.05, 0.015), (0.056, 0.08), (0.06, 0.12)], (x, 0.101, 0.13), "clay", srgb("#d7a582"), 0.0),
    ]
    for outer, at, tile, tint, mask in pots:
        vessel(b, outer, 0.006, at, tile, tint, segs=11, mask=mask, depth=0.05, fine=False)


def supplies(b):
    # A galvanised bucket of slip, and a block of clay on a stool, cut with the wire, its bag folded down.
    x, z = 0.545, -0.14
    b.lathe([(0, 0.012), (0.085, 0.012), (0.085, 0.012), (0.115, 0.23), (0.121, 0.235), (0.118, 0.241), (0.11, 0.232), (0.103, 0.175)], 18, "steel", at=(x, 0, z), u=(0, 1))
    b.lathe([(0.104, 0.18), (0, 0.182)], 18, "plain", SPLASH, at=(x, 0, z), rough=0.12)
    t = np.linspace(0, math.pi, 9)
    b.tube(np.stack([x + 0.118 * np.cos(t), 0.22 + 0.03 * np.sin(t), z - 0.1 * np.sin(t)], 1), 0.003, 5, "steel")
    z = 0.17
    b.bar((0.25, 0.026, 0.27), (x, 0.36, z), tile="wornwood")
    for sx in (-1, 1):
        for sz in (-1, 1):
            b.stick((x + sx * 0.1, 0, z + sz * 0.11), (x + sx * 0.085, 0.35, z + sz * 0.09), 0.03, tile="darkwood", tint=srgb("#f4e6d2"))
    # The bag: an uneven sleeve round the block's foot.
    a = np.linspace(0, 2 * math.pi, 5 if b.far else 17)
    rng = np.random.default_rng(12)
    k = 1 + (rng.random((4, len(a))) - 0.5) * 0.16
    k[:, -1] = k[:, 0]
    square = np.maximum(np.abs(np.cos(a)), np.abs(np.sin(a)))
    P = [np.stack([x + np.cos(a) / square ** 0.8 * r * k[i], np.full(len(a), y) + (k[i] - 1) * 0.12, z - np.sin(a) / square ** 0.8 * r * k[i]], 1) for i, (r, y) in enumerate(((0.082, 0.374), (0.094, 0.41), (0.098, 0.455), (0.086, 0.47)))]
    b.grid(P, [np.stack([a / 7, np.full(len(a), i / 3)], 1) for i in range(4)], "plain", srgb("#cfdade"), closed=True, rough=0.3)
    b.bar((0.145, 0.17, 0.15), (x, 0.46, z), y=0.08, tile="plain", tint=CLAY, end="plain", chamfer=0.014, rough=0.42)


def wheel(b):
    """What turns: the head with its rings and a smear of clay, the shaft, and the heavy flywheel below."""
    b.lathe([(0.16, 0.776), (0.17, 0.781), (0.17, HEAD), (0.17, HEAD), (0, HEAD)], 28, "steel", srgb("#e6e6e4"), v=(0, 1), rough=0.36, far_segs=12)
    b.lathe([(0.045, 0.74), (0.045, 0.776)], 12, "iron")
    b.lathe([(0.017, 0.02), (0.017, 0.745)], 8, "steel", far_segs=5)
    b.lathe([(0.27, 0.13), (0.27, 0.202), (0.262, 0.208), (0.262, 0.208), (0, 0.208)], 28, "concrete", srgb("#d6cfc4"), far_segs=12)
    b.lathe([(0.06, 0.208), (0.055, 0.222), (0.02, 0.226)], 12, "iron")
    if b.far:
        return
    # Marks that show it turning: slip flung out on the head, dried drips and a painted stripe on the flywheel.
    for i, (a, r, s) in enumerate(((0.3, 0.135, 0.022), (1.9, 0.142, 0.014), (3.4, 0.128, 0.026), (5.0, 0.145, 0.012))):
        b.blob(s, (math.cos(a) * r, HEAD + 0.0004, math.sin(a) * r), "plain", SPLASH, rise=0.0025, segs=8, seed=60 + i, rough=0.3)
    b.bar((0.05, 0.002, 0.18), (0, 0.209, 0.16), tile="plain", tint=srgb("#c9685a"), end=None)
    b.blob(0.05, (-0.15, 0.2085, -0.1), "plain", SPLASH, rise=0.003, segs=9, seed=71, rough=0.6)


def rings(points, per, deep):
    """An outline [(r, y)] drawn as a smooth curve, `per` steps between its points, with the throwing rings left in it."""
    pts = [np.array(points[0]) * 2 - points[1]] + [np.array(p, dtype=float) for p in points] + [np.array(points[-1]) * 2 - points[-2]]
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1:i + 3]
        for t in np.linspace(0, 1, per, endpoint=False):
            out.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    out.append(pts[-2])
    return [(max(0.002, float(r) + deep * math.sin(i * math.pi * 0.95)), float(y)) for i, (r, y) in enumerate(out)]


POT_FORMS = [
    None,
    [(0.082, 0), (0.092, 0.012), (0.094, 0.05), (0.092, 0.1), (0.094, 0.135)],
    [(0.078, 0), (0.084, 0.012), (0.082, 0.08), (0.079, 0.17), (0.08, 0.262)],
    [(0.072, 0), (0.08, 0.015), (0.11, 0.08), (0.118, 0.135), (0.104, 0.195), (0.088, 0.245)],
    [(0.066, 0), (0.074, 0.014), (0.112, 0.085), (0.128, 0.15), (0.112, 0.218), (0.064, 0.275), (0.047, 0.315), (0.052, 0.352), (0.07, 0.374)],
]


def pot(b, stage):
    """The clay on the wheel: 0 a centred lump, 1 opened, 2 drawn up, 3 bellied, 4 necked, 5 fired and glazed."""
    at = (0, HEAD, 0)
    wet = 0.3
    if stage < 5:
        # A skirt of slip where it meets the wheel head.
        b.blob(0.108, (0, HEAD + 0.0005, 0), "plain", WHITE, rise=0.004, segs=16, seed=80 + stage, rough=0.2, mask=1)
    if stage == 0:
        def lump(a, y):
            return 1 + (0.05 * math.sin(2 * a + 0.6) + 0.03 * math.sin(3 * a + 2)) * (1 - y / 0.16)
        b.lathe([(0.1, 0.0), (0.118, 0.018), (0.12, 0.045), (0.105, 0.078), (0.07, 0.106), (0.034, 0.118), (0.02, 0.113), (0, 0.11)], 26, "clay", WHITE, at, mask=1, rough=wet, wobble=lump, far_segs=10)
        return
    form = POT_FORMS[min(stage, 4)]
    if stage < 5:
        def off(a, y):
            return 1 + 0.012 * math.sin(a + 1) * (y / 0.2) + 0.006 * math.sin(3 * a)
        outer = form if b.far else rings(form, 3 if stage > 2 else 4, 0.0007)
        vessel(b, outer, 0.02 if stage == 1 else 0.013 if stage == 2 else 0.009, at, "clay", WHITE, segs=24, mask=1, rough=wet, wobble=off, depth=0.115 if stage == 1 else 0.13)
        return
    # Glazed: the foot left bare, the glaze run down to an uneven line, a band brushed round the shoulder.
    fine = form if b.far else rings(form, 3, 0.0005)
    line = 0.045
    n = 24
    drip = {k: line + 0.014 * math.sin(k * 2 * math.pi / n * 3 + 0.4) + 0.012 * max(0, math.sin(k * 2 * math.pi / n * 7 + 1)) for k in range(n)}
    foot = [p for p in fine if p[1] < line + 0.03]
    b.lathe([(0, 0), (0.05, 0), (0.05, 0)] + foot, n, "clay", srgb("#cf9a74"), at, rough=0.85, far_segs=10)
    if b.far:
        vessel(b, [p for p in fine if p[1] > 0.05], 0.009, at, "glaze", WHITE, segs=10, mask=1)
        return
    r_at = lambda y: float(np.interp(y, [p[1] for p in fine], [p[0] for p in fine]))
    a = np.linspace(0, 2 * math.pi, n + 1)
    ys = np.array([drip[k % n] for k in range(n + 1)])
    body = [y for _, y in fine if y > line + 0.032]
    P, UV = [], []
    for lift, rows in ((0.0004, [ys]), (0.0022, [ys + 0.005]), (0.0016, [np.full(n + 1, y) for y in body])):
        for row in rows:
            r = np.array([r_at(y) for y in row]) + lift
            P.append(np.stack([np.cos(a) * r, row + HEAD, -np.sin(a) * r], 1))
            UV.append(np.stack([a / (2 * math.pi), row / 0.38], 1))
    b.grid(P, UV, "glaze", WHITE, closed=True, mask=1)
    band = [(r_at(y) + 0.0022, y) for y in np.linspace(0.205, 0.226, 4)]
    b.lathe(band, n, "glaze", srgb("#efe7d6"), at)
    (rt, yt) = fine[-1]
    inner = [(max(0.004, r - 0.009), y) for r, y in fine if y > yt - 0.14][::-3]
    b.lathe([(rt + 0.0016, yt), (rt - 0.002, yt + 0.004), (rt - 0.007, yt + 0.004)] + inner[1:] + [(0, inner[-1][1])], n, "glaze", WHITE, at, mask=1)


def models():
    yield "pottery", lambda b: station(b), True
    yield "pottery-wheel", lambda b: wheel(b), False
    for stage in range(6):
        yield f"pot-{stage}", lambda b, s=stage: pot(b, s), False
