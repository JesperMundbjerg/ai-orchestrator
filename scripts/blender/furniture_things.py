# The office's tables, kitchen, reception and garden benches, and the small things lying about on them
# (scripts/blender/furniture.py). Each stands where its plain box stood, as large and as high.
import math

import numpy as np

from craft_build import turn
from furniture_build import WHITE, padded

INK, PAPER, BRASS, STEEL, BLACK = "#3d4a55", "#f4ecdc", "#c9a25a", "#a9adb0", "#4a4c4f"


# -------------------------------------------------------------------- small things

def mug(b, x, y, z, tint="#e9dfcd", turned=0.0, r=0.041, h=0.095, full="#5a3a26"):
    """A stoneware mug, with coffee in it."""
    keep, b.m = b.m, b.m @ turn(y=turned, at=(x, y, z))
    b.lathe([(0.0, 0.0), (r * 0.82, 0.0), (r * 0.96, 0.010), (r, 0.035), (r, h), (r, h), (r - 0.005, h), (r - 0.005, h), (r - 0.006, h * 0.72)], 14, "speckle", tint, rough=0.3)
    b.lathe([(r - 0.006, h * 0.72), (0.0, h * 0.721)], 14, "plaster", full or "#cfc6b4", rough=0.15)
    b.tube([(r - 0.003, h * 0.82, 0), (r + 0.024, h * 0.80, 0), (r + 0.030, h * 0.5, 0), (r + 0.018, h * 0.26, 0), (r - 0.003, h * 0.22, 0)], 0.0055, sides=5, stuff="speckle", tint=tint, rough=0.3, caps=False)
    b.m = keep


def book(b, x, y, z, w, d, h, tint, turned=0.0, pages=PAPER):
    """A hardback lying down: boards, pages a little inside them, a round spine."""
    keep, b.m = b.m, b.m @ turn(y=turned, at=(x, y, z))
    b.bar((w, 0.003, d), at=(0, 0.0015, 0), stuff="weave", tint=tint, chamfer=0.001, bump=0.3)
    b.bar((w - 0.010, h - 0.006, d - 0.012), at=(0.002, h / 2, 0), stuff="plaster", tint=pages, chamfer=0.0005)
    b.bar((w, 0.003, d), at=(0, h - 0.0015, 0), stuff="weave", tint=tint, chamfer=0.001, bump=0.3)
    b.tube([(-w / 2 + 0.001, h / 2, -d / 2), (-w / 2 + 0.001, h / 2, d / 2)], h / 2, sides=8, stuff="weave", tint=tint, squash=0.55, bump=0.3)
    b.m = keep


def open_book(b, x, y, z, turned=0.0):
    """A notebook left open, its pages arched from the fold, lines written on them."""
    keep, b.m = b.m, b.m @ turn(y=turned, at=(x, y, z))
    b.bar((0.30, 0.004, 0.21), at=(0, 0.002, 0), stuff="leather", tint="#7a4a30", chamfer=0.001)
    for s in (-1, 1):
        u = np.linspace(0, 1, 7)
        rise = 0.004 + 0.013 * np.sin(np.clip(u * 1.25, 0, 1) * math.pi) ** 0.7 * (1 - u * 0.5)
        # From left to right, so that it is seen from above.
        b.grid([[(s * (0.002 + 0.14 * k), h, far) for k, h in zip(u, rise)][::-s] for far in (-0.098, 0.098)], "plaster", PAPER)
        for i in range(6):
            zz = -0.07 + i * 0.022
            b.bar((0.085 - 0.012 * (i % 3), 0.0006, 0.0022), at=(s * (0.068 - 0.004 * (i % 2)), 0.0155, zz), stuff="plaster", tint=INK, chamfer=0)
    b.tube([(0.07, 0.022, 0.03), (0.135, 0.021, -0.07)], [0.0045, 0.0035], sides=6, stuff="metal", tint=BRASS, rough=0.3)
    b.m = keep


def bowl(b, x, y, z, r, h, tint, fruit=(), stuff="speckle", rough=0.35):
    b.lathe([(0.0, 0.0), (r * 0.42, 0.0), (r * 0.46, 0.008), (r * 0.78, h * 0.42), (r, h), (r, h), (r - 0.006, h + 0.001), (r * 0.74, h * 0.46), (r * 0.40, 0.016), (0, 0.013)], 20, stuff, tint, at=(x, y, z), rough=rough)
    rng = np.random.default_rng(len(fruit) + 3)
    for k, t in enumerate(fruit):
        a, out = k * 2.4, (0.0 if k == 0 else r * 0.45)
        size = rng.uniform(0.030, 0.037)
        ball(b, x + math.cos(a) * out, y + h * 0.55 + size * 0.7 + (0.03 if k == 0 else 0), z + math.sin(a) * out, size, t)


def ball(b, x, y, z, r, tint, stuff="leather", segs=12, rows=8, rough=0.45):
    """A piece of fruit, dimpled where its stalk was."""
    t = np.linspace(0, math.pi, rows)
    b.lathe([(r * math.sin(k), -r * 0.93 * math.cos(k) - (0.18 * r * math.exp(-((math.pi - k) / 0.45) ** 2))) for k in t], segs, stuff, tint, at=(x, y, z), rough=rough, bump=0.2)


def candle(b, x, y, z, r=0.032, h=0.07, tint="#efe3cb"):
    b.lathe([(0, 0), (r + 0.006, 0), (r + 0.008, 0.006), (r + 0.008, 0.012), (r, 0.012), (r, 0.012), (r, h), (r, h), (r * 0.6, h - 0.004), (0, h - 0.006)], 14, "plaster", tint, at=(x, y, z), rough=0.5)
    b.tube([(x, y + h - 0.006, z), (x + 0.002, y + h + 0.010, z)], 0.0012, sides=4, stuff="plaster", tint="#3a3430")


def bottle(b, x, y, z, r, h, tint, rough=0.12):
    b.lathe([(0, 0), (r * 0.95, 0), (r, 0.006), (r, h * 0.58), (r * 0.9, h * 0.66), (r * 0.36, h * 0.78), (r * 0.33, h * 0.97), (r * 0.40, h * 0.97), (r * 0.40, h), (0, h)], 14, "plaster", tint, at=(x, y, z), rough=rough, bump=0.1)


# -------------------------------------------------------------------- tables

def outline(w, d, r, per=5):
    """A rectangle with round corners, counter-clockwise seen from above (z towards you)."""
    out = []
    for cx, cz, start in ((w / 2 - r, -(d / 2 - r), 0), (-(w / 2 - r), -(d / 2 - r), 1), (-(w / 2 - r), d / 2 - r, 2), (w / 2 - r, d / 2 - r, 3)):
        for k in range(per + 1):
            a = (start + k / per) * math.pi / 2
            out.append((cx + r * math.cos(a), cz - r * math.sin(a)))
    return np.array(out)


def top(b, shape, y0, y1, stuff="oak", edge=0.006, boards=0, along=0, tint=WHITE, under=0.0, rough=None):
    """A table top of this outline between y0 and y1, its edge eased, its underside drawn in by `under`; `boards`: glued up from this many, each its own piece of wood, its grain along x (0) or z (2)."""
    o = np.concatenate([shape, shape[:1]])
    mid = shape.mean(0)
    out = np.stack([np.gradient(o[:, 1]), -np.gradient(o[:, 0])], 1)
    out[0] = out[-1] = (out[0] + out[-1])
    out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    if ((o - mid) * out).sum() < 0:
        out = -out
    lay = lambda q: b.squares(stuff, q[:, 1] if along else q[:, 0], q[:, 0] if along else q[:, 1])
    rows = [(under, y0), (0.0, y0 + min(under, (y1 - y0) * 0.6)), (0.0, y1 - edge), (edge * 0.3, y1 - edge * 0.3), (edge, y1)]
    P = np.array([np.stack([(o - out * i)[:, 0], np.full(len(o), y), (o - out * i)[:, 1]], 1) for i, y in rows])
    ran = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(o, axis=0), axis=1))])
    uv = np.array([b.squares(stuff, ran, np.full(len(o), y)) for _, y in rows])
    b.grid(P, stuff, tint, closed=True, uv=uv, rough=rough)
    inner = shape - out[:-1] * edge
    n = len(shape)
    b.add(np.stack([(shape - out[:-1] * under)[:, 0], np.full(n, y0), (shape - out[:-1] * under)[:, 1]], 1), [(0, -1, 0)] * n, lay(shape), [(0, k, k + 1) for k in range(1, n - 1)], stuff, tint, rough=rough)
    if not boards:
        b.add(np.stack([inner[:, 0], np.full(n, y1), inner[:, 1]], 1), [(0, 1, 0)] * n, lay(inner) + b.rng.random(2), [(0, k, k + 1) for k in range(1, n - 1)], stuff, tint, rough=rough)
        return
    # The face, cut into boards across the other way.
    across = 0 if along else 1
    low, high = inner[:, across].min(), inner[:, across].max()
    for k in range(boards):
        a, c = low + (high - low) * k / boards, low + (high - low) * (k + 1) / boards
        cut = clip(clip(inner, across, a, 1), across, c, -1)
        shade = 1 - b.rng.uniform(0, 0.17)
        b.add(np.stack([cut[:, 0], np.full(len(cut), y1), cut[:, 1]], 1), [(0, 1, 0)] * len(cut), lay(cut) + b.rng.random(2) * 4, [(0, j, j + 1) for j in range(1, len(cut) - 1)], stuff, tuple(np.array(WHITE) * shade), rough=rough)


def clip(poly, axis, at, side):
    """The part of a convex polygon where its `axis` is over (side 1) or under (-1) `at`."""
    out = []
    for p, q in zip(poly, np.roll(poly, -1, 0)):
        a, c = (p[axis] - at) * side, (q[axis] - at) * side
        if a >= 0:
            out.append(p)
        if (a > 1e-12) != (c > 1e-12) and abs(a - c) > 1e-12:
            out.append(p + (q - p) * a / (a - c))
    return np.array(out)


def round_outline(r, n=40, squash=1.0):
    a = np.linspace(0, 2 * math.pi, n + 1)[:-1]
    return np.stack([np.cos(a) * r, -np.sin(a) * r * squash], 1)


def table_coffee(b):
    """The lounge's low table: a round walnut top on three legs, books and a mug on it."""
    top(b, round_outline(0.31), 0.295, 0.325, "walnut", edge=0.010, under=0.02, boards=4)
    for k in range(3):
        a = k * 2 * math.pi / 3 + 0.5
        b.tube([(0.17 * math.cos(a), 0.30, 0.17 * math.sin(a)), (0.265 * math.cos(a), 0.0, 0.265 * math.sin(a))], [0.021, 0.012], sides=10, stuff="walnut")
    y = 0.325
    book(b, -0.09, y, -0.06, 0.20, 0.27, 0.026, "#8d9a86", 0.35)
    book(b, -0.085, y + 0.026, -0.055, 0.17, 0.23, 0.020, "#c07a50", 0.18)
    mug(b, 0.14, y, 0.06, "#dfe3dc", 2.4)
    candle(b, 0.05, y, 0.20)


def table_nook(b):
    """A nook's: an oak slab with a shelf under it for what is being read."""
    top(b, outline(0.90, 0.60, 0.05), 0.295, 0.325, "oak", edge=0.009, under=0.012, boards=5)
    for x in (-1, 1):
        for z in (-1, 1):
            b.tube([(x * 0.37, 0.298, z * 0.23), (x * 0.405, 0.0, z * 0.265)], [0.021, 0.013], sides=10, stuff="oak")
    top(b, outline(0.70, 0.42, 0.03, per=2), 0.118, 0.132, "oak", edge=0.004)
    for k, (w, d, h, t) in enumerate(((0.28, 0.21, 0.006, "#b8c4c0"), (0.28, 0.21, 0.006, "#d9b27a"), (0.27, 0.20, 0.007, "#c98f76"))):
        b.bar((w, h, d), at=(-0.12 + 0.01 * k, 0.136 + k * 0.007, 0.01), y=0.1 * (k - 1), stuff="plaster", tint=t, chamfer=0.001, rough=0.4)
    y = 0.325
    open_book(b, 0.20, y, 0.07, -0.25)
    bowl(b, -0.22, y, -0.06, 0.105, 0.065, "#7f958f")
    mug(b, -0.02, y, -0.15, "#e9dfcd", 0.9)


def table_round(b):
    """A nook's other: a walnut tray with a raised rim, on a brass stem."""
    b.lathe([(0.0, 0.292), (0.34, 0.292), (0.372, 0.300), (0.380, 0.314), (0.380, 0.342), (0.376, 0.346), (0.370, 0.344), (0.366, 0.327), (0.366, 0.327), (0.36, 0.325)], 32, "walnut")
    top(b, round_outline(0.362), 0.300, 0.325, "walnut", edge=0.001, boards=4)
    b.lathe([(0.20, 0.0), (0.20, 0.006), (0.185, 0.012), (0.03, 0.022), (0.018, 0.04), (0.016, 0.26), (0.05, 0.285), (0.05, 0.292)], 20, "metal", BRASS, rough=0.3)
    y = 0.325
    book(b, 0.10, y, -0.10, 0.19, 0.25, 0.030, "#55707a", -0.5)
    mug(b, -0.13, y, 0.08, "#c98f76", 1.9)
    candle(b, 0.03, y, 0.19, r=0.026, h=0.05)
    bowl(b, 0.16, y + 0.0, 0.12, 0.07, 0.045, "#e6dcc8", ("#c98a3a", "#b8603a"))


def table_high(b):
    """The kitchen's high table: a thick oak top on two steel frames with a rail for the feet."""
    top(b, outline(1.60, 0.70, 0.03), 1.028, 1.070, "oak", edge=0.008, boards=6)
    for x in (-0.66, 0.66):
        b.stick((x, 0.0, -0.27), (x, 1.03, -0.20), 0.045, 0.030, stuff="metal", tint=BLACK, chamfer=0.005)
        b.stick((x, 0.0, 0.27), (x, 1.03, 0.20), 0.045, 0.030, stuff="metal", tint=BLACK, chamfer=0.005)
        b.bar((0.045, 0.030, 0.46), at=(x, 1.012, 0), stuff="metal", tint=BLACK)
    b.bar((1.30, 0.026, 0.026), at=(0, 0.24, 0), stuff="metal", tint=BLACK)
    for x in (-0.66, 0.66):
        b.bar((0.030, 0.030, 0.48), at=(x, 0.24, 0), stuff="metal", tint=BLACK)
    y = 1.07
    bowl(b, 0.02, y, 0.03, 0.155, 0.085, "#e6dcc8", ("#c4452f", "#d98a2e", "#8fa04a", "#c4452f", "#d9a23a", "#a8b04e"))
    mug(b, -0.50, y, 0.16, "#8fa39a", 0.4)
    b.bar((0.21, 0.008, 0.28), at=(0.50, y + 0.004, 0.14), y=0.2, stuff="plaster", tint=PAPER, chamfer=0.001)
    b.bar((0.08, 0.010, 0.155), at=(0.52, y + 0.013, 0.12), y=-0.3, stuff="plaster", tint="#3a4046", chamfer=0.003, rough=0.15)


def table_meeting(b):
    """The review rooms' long table: oak boards glued up, a slot for the cables, steel legs; notebooks, mugs and a carafe about."""
    top(b, outline(1.30, 4.20, 0.05), 0.725, 0.765, "oak", edge=0.008, boards=7, along=1, under=0.018)
    b.bar((0.10, 0.004, 0.62), at=(0, 0.766, -1.15), stuff="metal", tint=BLACK, chamfer=0.001)
    for z in (-1.70, 1.70):
        for s in (-1, 1):
            b.stick((s * 0.50, 0.0, z), (s * 0.40, 0.72, z * 0.985), 0.055, 0.055, stuff="metal", tint=BLACK, chamfer=0.006)
        b.bar((0.92, 0.035, 0.055), at=(0, 0.707, z * 0.985), stuff="metal", tint=BLACK)
    b.bar((0.05, 0.05, 3.30), at=(0, 0.698, 0), stuff="metal", tint=BLACK)
    y = 0.765
    open_book(b, 0.40, y, -0.52, -1.5)
    open_book(b, -0.41, y, -1.55, 1.62)
    book(b, 0.38, y, -1.60, 0.16, 0.22, 0.016, "#c07a50", 1.2)
    for x, z, t in ((0.33, -0.16, "#e9dfcd"), (-0.34, -0.62, "#8fa39a"), (0.36, 0.88, "#c98f76")):
        mug(b, x, y, z, t, x * 9 + z * 4)
    # Water for the table: a carafe and glasses turned over on a tray.
    b.lathe([(0.0, 0.0), (0.155, 0.0), (0.165, 0.014), (0.160, 0.014), (0.150, 0.006), (0.0, 0.006)], 24, "walnut", at=(0.0, y, -1.72))
    bottle(b, -0.03, y + 0.006, -1.74, 0.045, 0.24, "#c3d6d3", rough=0.08)
    for x, z in ((0.07, -1.68), (0.06, -1.78)):
        b.lathe([(0.033, 0.0), (0.030, 0.088), (0.0, 0.090)], 12, "plaster", "#cfe0dd", at=(x, y + 0.006, z), rough=0.06, bump=0.1)


# -------------------------------------------------------------------- reception and kitchen

def counter(b):
    """Reception: a front of oak slats under a stone top; towards the chair a desk with a screen, a keyboard and the post. The chair is at +x."""
    b.bar((0.50, 0.94, 2.10), at=(0.02, 0.53, 0), stuff="plaster", tint="#e9e0d0", chamfer=0.004)
    b.bar((0.44, 0.08, 2.04), at=(0.03, 0.04, 0), stuff="metal", tint=BLACK, chamfer=0.002)
    for k in range(37):
        b.bar((0.032, 0.95, 0.036), at=(-0.262, 0.545, -1.044 + k * 0.058), stuff="oak", chamfer=0.006)
    for z in (-1, 1):
        for k in range(9):
            b.bar((0.036, 0.95, 0.030), at=(-0.225 + k * 0.058, 0.545, z * 1.068), stuff="oak", chamfer=0.006)
    top(b, outline(0.74, 2.30, 0.03, per=3), 1.055, 1.100, "speckle", edge=0.006, tint="#efe8dc", rough=0.2)
    b.bar((0.30, 0.03, 2.05), at=(0.36, 0.74, 0), stuff="oak", chamfer=0.005)
    # A screen on its foot, turned to who sits there.
    keep, b.m = b.m, b.m @ turn(y=-0.25, at=(0.10, 1.10, 0.35))
    b.bar((0.16, 0.010, 0.22), at=(0, 0.005, 0), stuff="metal", tint=STEEL, chamfer=0.003)
    b.bar((0.018, 0.16, 0.045), at=(-0.03, 0.08, 0), stuff="metal", tint=STEEL, chamfer=0.004)
    b.bar((0.016, 0.34, 0.56), at=(-0.005, 0.30, 0), x=0.0, stuff="plaster", tint="#3b3f43", chamfer=0.005, rough=0.3)
    b.bar((0.004, 0.31, 0.535), at=(0.005, 0.302, 0), stuff="plaster", tint="#6d8a92", chamfer=0.0, rough=0.12)
    b.m = keep
    b.bar((0.13, 0.014, 0.38), at=(0.28, 1.108, 0.30), y=-0.1, stuff="plaster", tint="#dcd6ca", chamfer=0.004, rough=0.5)
    # A brass bell, a visitors' book and a tray of post.
    b.lathe([(0.045, 0.0), (0.046, 0.008), (0.040, 0.014), (0.040, 0.014), (0.036, 0.030), (0.020, 0.044), (0.004, 0.048), (0.004, 0.056), (0, 0.058)], 18, "metal", BRASS, at=(-0.14, 1.10, -0.25), rough=0.25)
    open_book(b, -0.12, 1.10, -0.60, 1.57)
    for k in range(4):
        b.bar((0.23, 0.003, 0.16), at=(0.12 + 0.004 * k, 1.103 + k * 0.0035, -0.86), y=0.07 * (k - 1.5), stuff="plaster", tint=(PAPER, "#dfe6e2", "#e9cfa6", PAPER)[k], chamfer=0.0005)
    mug(b, 0.24, 1.10, 0.02, "#c98f76", 1.0)


def fridge(b):
    """A tall fridge in cream enamel, its two doors rounded, chrome handles, a shopping list and a photo held by magnets."""
    b.bar((0.70, 1.94, 0.62), at=(0, 1.03, -0.03), stuff="plaster", tint="#dcd2be", chamfer=0.02, rough=0.35, bump=0.3)
    b.bar((0.62, 0.07, 0.56), at=(0, 0.035, -0.03), stuff="metal", tint=BLACK)
    for y, h in ((0.66, 1.16), (1.63, 0.74)):
        door = padded(0.70, h, 0.075, 0.032, step=0.035, puff=0.006).moved(turn(at=(0, y, 0.315)))
        b.soft(door.part(260, lambda m, n: n[2] < -0.8), "plaster", "#e6dcc8", rough=0.28, bump=0.25)
    for y0, y1 in ((0.72, 1.14), (1.32, 1.62)):
        b.tube([(-0.285, y0, 0.35), (-0.285, y0, 0.392), (-0.285, y0 + 0.02, 0.400), (-0.285, y1 - 0.02, 0.400), (-0.285, y1, 0.392), (-0.285, y1, 0.35)], 0.011, sides=8, tint="#c9cccf", rough=0.2)
    for x, y, w, h, t, lean in ((0.08, 1.72, 0.14, 0.19, PAPER, 0.06), (-0.07, 1.60, 0.11, 0.09, "#d9b27a", -0.09), (0.16, 1.47, 0.10, 0.13, "#8fb0b8", 0.04)):
        b.bar((w, h, 0.0015), at=(x, y, 0.3605), z=lean, stuff="plaster", tint=t, chamfer=0)
        b.tube([(x, y + h * 0.38, 0.361), (x, y + h * 0.38, 0.368)], 0.011, sides=8, stuff="plaster", tint="#b9563c", rough=0.3)
    for k in range(4):
        b.bar((0.07, 0.0016, 0.0006), at=(0.085 - 0.006 * (k % 2), 1.755 - k * 0.022, 0.3615), z=0.06, stuff="plaster", tint=INK, chamfer=0)


def coffee_machine(b):
    """An espresso machine in cream enamel and steel: group head and portafilter, a steam wand, a drip tray, cups warming on top. Its display is the office's own."""
    b.bar((0.34, 0.36, 0.22), at=(0, 0.20, -0.06), stuff="plaster", tint="#d8cfbd", chamfer=0.012, rough=0.3)
    b.bar((0.34, 0.11, 0.17), at=(0, 0.325, 0.095), stuff="plaster", tint="#d8cfbd", chamfer=0.012, rough=0.3)
    b.bar((0.34, 0.045, 0.21), at=(0, 0.032, 0.10), stuff="metal", tint="#d5d8da", chamfer=0.008, rough=0.35)
    for k in range(9):
        b.bar((0.30, 0.004, 0.008), at=(0, 0.057, 0.022 + k * 0.019), stuff="metal", tint=BLACK, chamfer=0)
    for x in (-0.13, 0.13):
        b.tube([(x, 0.0, 0.14), (x, 0.012, 0.14)], 0.016, sides=8, stuff="rubber")
    b.lathe([(0.032, 0.215), (0.036, 0.222), (0.036, 0.272)], 16, "metal", "#d5d8da", at=(-0.05, 0, 0.11), rough=0.3)
    b.lathe([(0.0, 0.192), (0.018, 0.192), (0.030, 0.200), (0.031, 0.216)], 14, "metal", "#c9cccf", at=(-0.05, 0, 0.11), rough=0.25)
    b.tube([(-0.05, 0.208, 0.14), (-0.05, 0.204, 0.20), (-0.05, 0.196, 0.265)], [0.007, 0.012, 0.014], sides=8, stuff="walnut")
    b.tube([(0.115, 0.275, 0.13), (0.125, 0.235, 0.155), (0.130, 0.11, 0.165)], 0.0055, sides=6, tint="#c9cccf", rough=0.2)
    b.tube([(0.172, 0.30, 0.07), (0.192, 0.30, 0.07)], 0.020, sides=10, stuff="walnut")
    mug(b, -0.05, 0.060, 0.11, "#efe6d6", 2.0, r=0.030, h=0.058)
    for k, (x, z) in enumerate(((-0.11, -0.08), (-0.03, -0.10), (0.05, -0.07), (-0.07, -0.01), (0.02, 0.0))):
        b.lathe([(0.030, 0.0), (0.029, 0.045), (0.020, 0.054), (0.0, 0.054)], 10, "speckle", ("#efe6d6", "#8fa39a", "#efe6d6", "#c98f76", "#efe6d6")[k], at=(x, 0.381, z), rough=0.3)


def kitchen_things(b):
    """On the worktop: a stoneware basin with a brass tap, a board with a loaf, oil and a jar of spoons. The worktop is at 0."""
    w, d, h = 0.50, 0.38, 0.12
    o = outline(w, d, 0.09, per=4)
    o = np.concatenate([o, o[:1]])
    rows = [(0.88, 0.0), (0.96, 0.02), (1.0, h - 0.004), (0.99, h), (0.955, h), (0.94, h - 0.006), (0.88, 0.03), (0.70, 0.018), (0.0, 0.014)]
    b.grid([np.stack([o[:, 0] * k, np.full(len(o), y), o[:, 1] * k], 1) for k, y in rows], "speckle", "#f0e9dc", closed=True, rough=0.25)
    b.lathe([(0.018, 0.015), (0.018, 0.019), (0.0, 0.019)], 12, "metal", BRASS, rough=0.3)
    b.lathe([(0.026, 0.0), (0.026, 0.012), (0.014, 0.020), (0.012, 0.25)], 12, "metal", BRASS, at=(0, 0, -0.245), rough=0.25)
    b.tube([(0, 0.24, -0.245), (0, 0.30, -0.235), (0, 0.325, -0.19), (0, 0.315, -0.14), (0, 0.27, -0.12)], 0.011, sides=8, tint=BRASS, rough=0.25)
    b.tube([(0.02, 0.10, -0.245), (0.075, 0.115, -0.235)], [0.008, 0.005], sides=6, tint=BRASS, rough=0.25)
    # Left of it, towards the coffee: the board and the bread, a knife.
    top(b, outline(0.40, 0.26, 0.04, per=3) + np.array((-0.60, 0.06)), 0.0, 0.022, "walnut", edge=0.006)
    loaf = padded(0.24, 0.10, 0.12, 0.048, step=0.02, puff=0.02)
    v = loaf.verts
    v[:, 1] += 0.010 * np.cos(v[:, 0] * 75 + v[:, 2] * 25) * (v[:, 1] > 0.02)
    b.soft(loaf.moved(turn(y=0.3, at=(-0.63, 0.075, 0.05))).part(360), "plaster", "#b97a42", rough=0.85, bump=1.0)
    b.bar((0.17, 0.002, 0.022), at=(-0.50, 0.024, 0.15), y=0.15, stuff="metal", tint="#c9cccf", chamfer=0, rough=0.2)
    b.bar((0.10, 0.014, 0.020), at=(-0.365, 0.029, 0.13), y=0.15, stuff="walnut", chamfer=0.004)
    bottle(b, -0.45, 0, -0.16, 0.032, 0.27, "#77803c")
    b.lathe([(0.0, 0.0), (0.050, 0.0), (0.056, 0.01), (0.056, 0.13), (0.056, 0.13), (0.050, 0.13), (0.050, 0.13), (0.048, 0.06)], 16, "speckle", "#c9bfae", at=(-0.74, 0, -0.17), rough=0.35)
    for k, (dx, dz, l) in enumerate(((0.03, 0.01, 0.27), (-0.025, 0.02, 0.25), (0.0, -0.03, 0.29), (-0.02, -0.02, 0.24))):
        p, q = (-0.74 + dx * 0.4, 0.05, -0.17 + dz * 0.4), (-0.74 + dx * 1.6, l, -0.17 + dz * 1.6)
        b.tube([p, q], 0.005, sides=5, stuff="oak")
        b.tube([q, (q[0] + dx * 0.15, l + 0.03, q[2] + dz * 0.15), (q[0] + dx * 0.3, l + 0.055, q[2] + dz * 0.3)], [0.008, 0.019, 0.006], sides=6, stuff="oak", squash=0.4)


def bench(b):
    """A garden bench: weathered oak slats on two cast-iron frames that run up into its back."""
    worn = (0.95, 0.93, 0.90)
    for k, z in enumerate((-0.155, -0.065, 0.025, 0.115, 0.205)):
        b.bar((1.70, 0.030, 0.078), at=(0, 0.460 - 0.010 * math.sin((k / 4) * math.pi), z), x=(k - 2) * -0.03, chamfer=0.008, tint=worn)
    for k, y in enumerate((0.60, 0.70, 0.80)):
        b.bar((1.70, 0.078, 0.026), at=(0, y, -0.212 - k * 0.018), x=-0.18, chamfer=0.008, tint=worn)
    for x in (-0.72, 0.72):
        b.tube([(x, 0.0, 0.225), (x, 0.10, 0.205), (x, 0.28, 0.195), (x, 0.40, 0.215), (x, 0.438, 0.16), (x, 0.430, 0.0), (x, 0.438, -0.15), (x, 0.50, -0.205), (x, 0.68, -0.245), (x, 0.86, -0.280)], [0.022, 0.016, 0.015, 0.018, 0.018, 0.017, 0.019, 0.018, 0.016, 0.012], sides=6, tint=BLACK, rough=0.6)
        b.tube([(x, 0.43, -0.13), (x, 0.28, -0.16), (x, 0.10, -0.19), (x, 0.0, -0.225)], [0.018, 0.015, 0.016, 0.022], sides=6, tint=BLACK, rough=0.6)
        b.tube([(x, 0.22, 0.19), (x, 0.17, 0.08), (x, 0.17, -0.07), (x, 0.22, -0.17)], 0.010, sides=5, tint=BLACK, rough=0.6)
    b.tube([(-0.72, 0.17, 0.0), (0.72, 0.17, 0.0)], 0.009, sides=5, tint=BLACK, rough=0.6)


def models():
    yield "table-coffee", table_coffee, 200
    yield "table-nook", table_nook, 220
    yield "table-round", table_round, 200
    yield "table-high", table_high, 200
    yield "table-meeting", table_meeting, 260
    yield "counter", counter, 400
    yield "fridge", fridge, 120
    yield "coffee-machine", coffee_machine, 200
    yield "kitchen-things", kitchen_things, 240
    yield "bench", bench, 260
