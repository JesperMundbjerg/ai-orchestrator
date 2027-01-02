# The back of a team's bay (scripts/blender/furniture.py): a sideboard of two kinds, a tool board of two kinds, the corkboard's
# frame, and the small table the usage jars stand on. What the corkboard says is painted by CorkBoard.tsx, the jars are Jars.tsx's.
import math

import numpy as np

from craft_build import turn
from furniture_things import BLACK, BRASS, PAPER, STEEL, book, candle, mug, outline, top

WORN = "#c9cccf"
SPINES = ("#8d9a86", "#c07a50", "#55707a", "#c9a25a", "#7a4a3c", "#dccfb6", "#47696e", "#a04f34", "#a3ad98")


def books(b, x, y, z, n, depth=0.17, high=0.24, lean=True):
    """A row of books standing, their spines towards you, the last one leaning; where it ends."""
    for k in range(n):
        w, h = b.rng.uniform(0.018, 0.042), high * b.rng.uniform(0.78, 1.0)
        tint = SPINES[int(b.rng.integers(len(SPINES)))]
        last = lean and k == n - 1
        tilt = 0.20 if last else 0.0
        x += w / 2 + (0.028 if last else 0.0)
        b.bar((w, h, depth), at=(x, y + h / 2 + (0.002 if last else 0), z), z=tilt, stuff="weave", tint=tint, chamfer=0, bump=0.2)
        if k % 2 == 0 and not last:
            b.bar((w * 0.7, h * 0.16, 0.001), at=(x, y + h * 0.72, z + depth / 2 + 0.0004), stuff="plaster", tint=PAPER, chamfer=0)
        x += w / 2 + 0.001
    return x


def pot(b, x, z, y, shape, tint, stuff="speckle", segs=14, rough=0.4):
    """Something thrown: its outline from the foot up, and a dark inside under its rim."""
    r, h = shape[-1]
    b.lathe([(0.0, 0.0)] + shape + [(r - 0.005, h + 0.001), (r - 0.008, h - 0.03)], segs, stuff, tint, at=(x, y, z), rough=rough)
    b.lathe([(r - 0.007, h - 0.028), (0.0, h - 0.028)], segs, "plaster", "#4a3c32", at=(x, y, z))


def carcass(b):
    """An oak case on short walnut legs, 2.6 m by 0.45 m, 0.72 m high, under a 2.64 m top."""
    b.bar((2.60, 0.022, 0.43), at=(0, 0.13, 0), chamfer=0)
    b.bar((2.56, 0.56, 0.014), at=(0, 0.42, -0.205), chamfer=0)
    for s in (-1, 1):
        b.bar((0.024, 0.58, 0.43), at=(s * 1.288, 0.42, 0))
    top(b, outline(2.64, 0.48, 0.012, per=2), 0.710, 0.750, "oak", edge=0.005, boards=4)
    for x in (-1.18, 1.18):
        for z in (-0.16, 0.16):
            b.tube([(x, 0.125, z), (x + 0.02 * np.sign(x), 0.0, z + 0.015 * np.sign(z))], [0.022, 0.014], sides=8, stuff="walnut")


def cabinet_doors(b):
    """Four painted doors with brass pulls; on top a stack of drawings, two pots somebody made, and books."""
    carcass(b)
    for k in range(4):
        x = (k - 1.5) * 0.635
        b.bar((0.627, 0.555, 0.020), at=(x, 0.424, 0.208), stuff="plaster", mask=1.0, chamfer=0, rough=0.6, lit=0.9)
        # A panel set in each: a frame round it standing a little proud.
        for s in (-1, 1):
            b.bar((0.050, 0.555, 0.008), at=(x + s * 0.2885, 0.424, 0.220), stuff="plaster", mask=1.0, chamfer=0.002, rough=0.6)
            b.bar((0.527, 0.050, 0.008), at=(x, 0.424 + s * 0.2525, 0.220), stuff="plaster", mask=1.0, chamfer=0.002, rough=0.6)
        px = x + (0.288 if k % 2 == 0 else -0.288)
        b.tube([(px, 0.43, 0.222), (px, 0.43, 0.243)], [0.007, 0.013], sides=7, tint=BRASS, rough=0.3)
    y = 0.75
    pot(b, 0.72, 0.0, y, [(0.055, 0.0), (0.095, 0.05), (0.105, 0.12), (0.080, 0.19), (0.045, 0.225), (0.052, 0.245)], "#c98f76")
    pot(b, 1.00, 0.03, y, [(0.045, 0.0), (0.085, 0.03), (0.098, 0.08), (0.092, 0.115)], "#7f958f")
    # Drawings, rolled and flat.
    for k, t in enumerate((PAPER, "#dfe6e2", PAPER, "#eadcc0", PAPER)):
        b.bar((0.46, 0.003, 0.32), at=(-0.80 + 0.006 * (k % 3), y + 0.0015 + k * 0.0034, 0.0), y=0.05 * (k - 2), stuff="plaster", tint=t, chamfer=0)
    for k, (z, yy) in enumerate(((-0.05, 0.032), (0.012, 0.034), (-0.02, 0.079))):
        b.tube([(-1.02, y + 0.017 + yy - 0.008, z), (-0.58, y + 0.017 + yy - 0.008, z + 0.01)], 0.026, sides=7, stuff="plaster", tint=(PAPER, "#dfe6e2", "#eadcc0")[k])
    end = books(b, 0.02, y, -0.06, 7)
    b.bar((0.07, 0.12, 0.10), at=(-0.022, y + 0.06, -0.06), stuff="walnut", chamfer=0.008)
    mug(b, end + 0.13, y, 0.08, "#e9dfcd", 0.7)


def cabinet_shelves(b):
    """Open in the middle with books and boxes, a painted door either side; on top small drawers, a vase of dry grass, a bowl and books."""
    carcass(b)
    for s in (-1, 1):
        b.bar((0.018, 0.56, 0.41), at=(s * 0.64, 0.42, 0))
        b.bar((0.630, 0.555, 0.020), at=(s * 0.96, 0.424, 0.208), stuff="plaster", mask=1.0, chamfer=0, rough=0.6, lit=0.8)
        # Turned slats on the doors.
        for k in range(11):
            b.bar((0.030, 0.53, 0.012), at=(s * 0.96 + (k - 5) * 0.054, 0.424, 0.222), stuff="plaster", mask=1.0, chamfer=0, rough=0.6)
        b.tube([(s * 0.668, 0.43, 0.222), (s * 0.668, 0.43, 0.246)], [0.007, 0.013], sides=7, tint=BRASS, rough=0.3)
    b.bar((1.26, 0.018, 0.40), at=(0, 0.425, 0), chamfer=0)
    # Below: two boxes and a basket; above: books with something between them.
    for x, t in ((-0.44, "#8d9a86"), (-0.10, "#c9b08a")):
        b.bar((0.30, 0.19, 0.30), at=(x, 0.236, 0.02), stuff="weave", tint=t, chamfer=0.008)
        b.bar((0.31, 0.035, 0.31), at=(x, 0.335, 0.02), stuff="weave", tint=t, chamfer=0)
        b.bar((0.07, 0.035, 0.002), at=(x, 0.25, 0.171), stuff="plaster", tint=PAPER, chamfer=0)
    o = outline(0.38, 0.30, 0.10, per=4) + np.array((0.38, 0.0))
    o = np.concatenate([o, o[:1]])
    mid = np.array((0.38, 0.0))
    b.grid([np.stack([(mid + (o - mid) * k)[:, 0], np.full(len(o), y), (mid + (o - mid) * k)[:, 1]], 1) for k, y in ((0.86, 0.141), (0.94, 0.20), (1.0, 0.30), (1.01, 0.325), (0.96, 0.325), (0.88, 0.18), (0.0, 0.17))], "boucle", "#c8a874", closed=True)
    for k in range(3):
        b.tube([(0.30 + k * 0.07, 0.30, -0.07 + k * 0.05), (0.33 + k * 0.07, 0.315, 0.09 - k * 0.03)], 0.05, sides=6, stuff="knit", tint=("#c07a50", "#e9dfcd", "#55707a")[k])
    books(b, -0.61, 0.434, 0.03, 10, high=0.25)
    pot(b, -0.13, 0.02, 0.434, [(0.045, 0.0), (0.075, 0.04), (0.080, 0.09), (0.062, 0.13)], "#55707a", segs=12)
    books(b, 0.06, 0.434, 0.03, 8, high=0.24)
    for k in range(5):
        b.bar((0.20, 0.022, 0.16), at=(0.50, 0.445 + k * 0.0225, 0.03), y=0.06 * ((k * 3) % 4 - 1.5), stuff="weave", tint=SPINES[(k * 2 + 1) % 9], chamfer=0, bump=0.2)
    y = 0.75
    # A carpenter's box of drawers, a tall bottle vase with dry stems, a bowl.
    b.bar((0.46, 0.22, 0.28), at=(-0.82, y + 0.11, -0.02), stuff="walnut", chamfer=0.006)
    for r in range(2):
        for c in range(3):
            b.bar((0.138, 0.090, 0.008), at=(-0.82 + (c - 1) * 0.146, y + 0.060 + r * 0.100, 0.121), stuff="oak", chamfer=0)
            b.tube([(-0.82 + (c - 1) * 0.146, y + 0.060 + r * 0.100, 0.125), (-0.82 + (c - 1) * 0.146, y + 0.060 + r * 0.100, 0.139)], [0.004, 0.008], sides=6, tint=BRASS, rough=0.3)
    pot(b, 0.86, -0.03, y, [(0.050, 0.0), (0.088, 0.06), (0.090, 0.13), (0.045, 0.21), (0.026, 0.25), (0.026, 0.32), (0.034, 0.335)], "#6f8fa8", segs=13)
    for k in range(5):
        a = k * 1.3
        dx, dz = math.cos(a) * 0.09, math.sin(a) * 0.05
        tip = y + 0.56 + 0.05 * ((k * 5) % 3)
        b.tube([(0.86, y + 0.30, -0.03), (0.86 + dx * 0.4, y + 0.45, -0.03 + dz * 0.4), (0.86 + dx, tip, -0.03 + dz)], 0.0018, sides=3, stuff="oak", caps=False)
        b.tube([(0.86 + dx, tip - 0.005, -0.03 + dz), (0.86 + dx * 1.12, tip + 0.035, -0.03 + dz * 1.12), (0.86 + dx * 1.2, tip + 0.075, -0.03 + dz * 1.2)], [0.003, 0.009, 0.001], sides=5, stuff="boucle", tint="#dcc08c", caps=False)
    pot(b, 1.10, 0.06, y, [(0.040, 0.0), (0.085, 0.025), (0.100, 0.055)], "#c98f76", segs=13)
    book(b, 0.30, y, 0.02, 0.20, 0.27, 0.024, "#47696e", 0.3)
    book(b, 0.305, y + 0.024, 0.02, 0.17, 0.22, 0.018, "#dccfb6", 0.1)
    candle(b, 0.02, y, 0.05)


# -------------------------------------------------------------------- tools, hung up; each round its own hook at (x, y), on the board's face z

def hook(b, x, y, z):
    b.tube([(x, y, z), (x, y, z + 0.030), (x, y + 0.012, z + 0.034)], 0.003, sides=3, tint=STEEL, rough=0.3, caps=False)


def saw(b, x, y, z):
    """A hand saw by its handle: a tapering blade with teeth, a walnut grip with brass screws."""
    n = 24
    edge = [(x + 0.06 + 0.40 * k / n, y - 0.062 + (0.008 if k % 2 else 0)) for k in range(n + 1)]
    back = [(x + 0.46, y - 0.005), (x + 0.06, y + 0.045)]
    for zz, side in ((z + 0.014, 1), (z + 0.012, -1)):
        P = [(*p, zz) for p in edge + back]
        b.add(P, [(0, 0, side)] * len(P), [(p[0], p[1]) for p in P], [(k, k + 1, n + 1) for k in range(n)] + [(0, n + 1, n + 2)], "metal", "#e3e5e6", rough=0.3, lit=1.0)
    b.tube([(x + 0.075, y - 0.05, z + 0.013), (x + 0.02, y - 0.055, z + 0.013), (x - 0.03, y - 0.03, z + 0.013), (x - 0.02, y + 0.035, z + 0.013), (x + 0.03, y + 0.045, z + 0.013), (x + 0.08, y + 0.035, z + 0.013)], [0.014, 0.014, 0.016, 0.016, 0.013, 0.012], sides=5, stuff="walnut")
    b.bar((0.045, 0.085, 0.022), at=(x + 0.075, y - 0.007, z + 0.013), stuff="walnut", chamfer=0.006)
    for dy in (-0.025, 0.012):
        b.tube([(x + 0.075, y + dy, z + 0.022), (x + 0.075, y + dy, z + 0.0265)], 0.005, sides=5, tint=BRASS, rough=0.3)
    hook(b, x + 0.0, y + 0.018, z)


def hammer(b, x, y, z, long=0.30, head="#9da1a4"):
    """Hanging by its head: an ash shaft, a steel head with a face and a peen."""
    b.tube([(x, y - 0.005, z + 0.022), (x, y - long * 0.45, z + 0.022), (x, y - long * 0.8, z + 0.022), (x, y - long, z + 0.022)], [0.010, 0.0095, 0.014, 0.012], sides=5, stuff="oak")
    b.tube([(x - 0.055, y + 0.005, z + 0.022), (x - 0.035, y + 0.005, z + 0.022), (x - 0.030, y + 0.005, z + 0.022), (x + 0.018, y + 0.005, z + 0.022), (x + 0.060, y - 0.004, z + 0.022)], [0.016, 0.016, 0.011, 0.014, 0.004], sides=5, tint=head, rough=0.35)
    for s in (-1, 1):
        hook(b, x + s * 0.020, y - 0.016, z)


def driver(b, x, y, z, tint, long=0.24):
    """A screwdriver or chisel, handle up."""
    b.tube([(x, y + 0.055, z + 0.018), (x, y + 0.045, z + 0.018), (x, y + 0.005, z + 0.018), (x, y - 0.025, z + 0.018), (x, y - 0.032, z + 0.018)], [0.010, 0.014, 0.012, 0.014, 0.007], sides=5, stuff="plaster", tint=tint, rough=0.25)
    b.tube([(x, y - 0.030, z + 0.018), (x, y - 0.030 - long * 0.5, z + 0.018)], 0.0045, sides=5, tint=WORN, rough=0.25)
    b.bar((0.011, 0.022, 0.003), at=(x, y - 0.038 - long * 0.5, z + 0.018), stuff="metal", tint=WORN, chamfer=0)


def brush(b, x, y, z, wide, tint, hair="#4a3a2e"):
    """A flat paint brush hung by the hole in its handle."""
    b.tube([(x, y + 0.01, z + 0.014), (x, y - 0.05, z + 0.014), (x, y - 0.12, z + 0.014)], [0.008, 0.011, 0.018], sides=5, stuff="plaster", tint=tint, rough=0.3)
    b.bar((wide, 0.040, 0.016), at=(x, y - 0.138, z + 0.014), stuff="metal", tint=WORN, chamfer=0, rough=0.3)
    b.bar((wide * 0.96, 0.060, 0.013), at=(x, y - 0.187, z + 0.014), stuff="velvet", tint=hair, chamfer=0)
    hook(b, x, y, z)


def pliers(b, x, y, z, tint):
    for s in (-1, 1):
        b.tube([(x + s * 0.006, y + 0.045, z + 0.014), (x + s * 0.010, y + 0.015, z + 0.014), (x - s * 0.004, y, z + 0.014)], [0.004, 0.009, 0.009], sides=5, tint="#9da1a4", rough=0.35)
        b.tube([(x - s * 0.004, y, z + 0.014), (x + s * 0.022, y - 0.05, z + 0.014), (x + s * 0.016, y - 0.13, z + 0.014)], [0.007, 0.009, 0.007], sides=5, stuff="rubber", tint=tint)
    hook(b, x, y - 0.018, z)


def coil(b, x, y, z, r, tint, turns=2, stuff="knit"):
    for k in range(turns):
        t = np.linspace(0, 2 * math.pi, 13)[:-1]
        rr = r * (1 - 0.07 * k)
        b.tube([(x + rr * math.cos(a), y - r + rr * 1.12 * math.sin(a), z + 0.012 + 0.007 * k) for a in t], 0.0065, sides=4, stuff=stuff, tint=tint, loop=True)
    hook(b, x, y + 0.012, z)


def square(b, x, y, z):
    """A steel square, graduated along its blade."""
    b.bar((0.030, 0.26, 0.003), at=(x, y - 0.12, z + 0.010), stuff="metal", tint="#e3e5e6", chamfer=0, rough=0.3)
    b.bar((0.15, 0.026, 0.014), at=(x + 0.060, y, z + 0.012), stuff="walnut", chamfer=0)
    for k in range(9):
        b.bar((0.012 if k % 2 else 0.018, 0.0016, 0.0006), at=(x - 0.008, y - 0.045 - k * 0.022, z + 0.0118), stuff="plaster", tint="#2b2d2c", chamfer=0)


def board(b):
    """The board both stand with: birch on steel legs, 1.6 m by 1 m with its middle 1.45 m up, rows of holes, a shelf along its foot. Gives its face."""
    face = 0.022
    b.bar((1.60, 1.00, 0.040), at=(0, 1.45, 0), stuff="oak", chamfer=0, lit=0.97)
    for s in (-1, 1):
        b.bar((0.030, 1.97, 0.045), at=(s * 0.815, 0.985, 0), stuff="metal", tint=BLACK, chamfer=0)
        b.bar((0.045, 0.030, 0.40), at=(s * 0.815, 0.015, 0), stuff="metal", tint=BLACK, chamfer=0)
        b.bar((1.60, 0.030, 0.045), at=(0, 1.45 + s * 0.515, 0), stuff="metal", tint=BLACK, chamfer=0)
    xs, ys = np.linspace(-0.74, 0.74, 15), np.linspace(1.06, 1.88, 9)
    P, T = [], []
    for x in xs:
        for y in ys:
            i = len(P)
            P += [(x + 0.0065 * math.cos(a), y + 0.0065 * math.sin(a), face - 0.0005) for a in (0, math.pi / 2, math.pi, 3 * math.pi / 2)]
            T += [(i, i + 1, i + 2), (i, i + 2, i + 3)]
    b.add(P, [(0, 0, 1)] * len(P), np.zeros((len(P), 2)), T, "plaster", "#54402e", lit=1.0)
    b.bar((1.50, 0.016, 0.13), at=(0, 1.000, 0.085), chamfer=0)
    b.bar((1.50, 0.030, 0.010), at=(0, 1.010, 0.150), chamfer=0)
    return face - 0.002


def jar(b, x, y, z, r, h, tint, lid=BLACK):
    b.lathe([(0.0, 0.0), (r * 0.92, 0.0), (r, 0.006), (r, h * 0.84), (r * 0.9, h * 0.9)], 9, "plaster", tint, at=(x, y, z), rough=0.12, bump=0.1)
    b.lathe([(r * 0.94, h * 0.86), (r * 0.94, h), (r * 0.94, h), (0.0, h)], 9, "metal", lid, at=(x, y, z), rough=0.4)


def tools_wood(b):
    """For who works in wood: saw, hammers, chisels, a square, cord; jars of screws on the shelf."""
    z = board(b)
    saw(b, -0.68, 1.78, z)
    hammer(b, -0.04, 1.84, z)
    hammer(b, 0.14, 1.84, z, 0.25, "#5f6366")
    for k, t in enumerate(("#b9563c", "#4f7f96", "#d3a94e", "#7c8f6a", "#b9563c")):
        driver(b, 0.33 + k * 0.075, 1.82, z, t, 0.26 - 0.025 * k)
    b.bar((0.40, 0.014, 0.040), at=(0.48, 1.795, z + 0.020), chamfer=0)
    square(b, -0.62, 1.58, z)
    coil(b, -0.28, 1.58, z, 0.085, "#c8a874")
    pliers(b, 0.02, 1.44, z, "#a04f34")
    pliers(b, 0.16, 1.44, z, "#47696e")
    brush(b, 0.36, 1.50, z, 0.055, "#d3a94e")
    brush(b, 0.48, 1.50, z, 0.038, "#8d9a86")
    b.lathe([(0.030, 0.0), (0.052, 0.0), (0.055, 0.004), (0.055, 0.026), (0.052, 0.030), (0.030, 0.030), (0.030, 0.030), (0.030, 0.0)], 12, "plaster", "#dcc89a", at=(0.66, 1.008, 0.08), rough=0.4)
    for k, (x, t) in enumerate(((-0.66, "#b7a68c"), (-0.56, "#8f9a9c"), (-0.46, "#a8825a"))):
        jar(b, x, 1.008, 0.08, 0.036, 0.095, t)
    b.bar((0.24, 0.030, 0.045), at=(-0.12, 1.023, 0.085), y=0.12, stuff="walnut", chamfer=0)
    b.bar((0.050, 0.055, 0.030), at=(0.30, 1.036, 0.085), stuff="plaster", tint="#55707a", chamfer=0)


def tools_paint(b):
    """For who paints and cuts: brushes in their sizes, rolls of tape, a level, swatches pinned up; tins on the shelf."""
    z = board(b)
    for k, (w, t) in enumerate(((0.080, "#c98f76"), (0.062, "#8d9a86"), (0.050, "#d3a94e"), (0.038, "#4f7f96"), (0.028, "#c98f76"))):
        brush(b, -0.68 + k * 0.115, 1.86, z, w, t, ("#4a3a2e", "#d9c7a0", "#4a3a2e", "#b98a5a", "#4a3a2e")[k])
    # Paint samples, pinned in a fan of rows.
    for r in range(3):
        for c in range(4):
            t = ("#a3ad98", "#8d9a86", "#76815f", "#5f7a77", "#dcc08c", "#c8a874", "#c9a25a", "#a8825a", "#e0b8a4", "#c98f76", "#a04f34", "#7a4a3c")[r * 4 + c]
            b.bar((0.095, 0.070, 0.0016), at=(0.20 + c * 0.108, 1.84 - r * 0.084, z + 0.002), z=0.03 * ((r * 5 + c * 3) % 5 - 2), stuff="plaster", tint=t, chamfer=0, lit=1.0)
    for k, (x, t) in enumerate(((-0.66, "#e9dfcd"), (-0.50, "#4f7f96"), (-0.34, "#d3a94e"))):
        keep, b.m = b.m, b.m @ turn(x=math.pi / 2, at=(x, 1.46, z + 0.002))
        b.lathe([(0.036, 0.0), (0.060, 0.0), (0.062, 0.003), (0.062, 0.030), (0.060, 0.033), (0.036, 0.033), (0.036, 0.033), (0.036, 0.0)], 12, "plaster", t, rough=0.4)
        b.m = keep
        b.tube([(x, 1.495, z), (x, 1.495, z + 0.048)], 0.004, sides=5, tint=STEEL)
    # A spirit level, its glass green, and a steel rule.
    b.bar((0.62, 0.055, 0.022), at=(0.38, 1.50, z + 0.014), stuff="metal", tint="#e0b65a", chamfer=0, rough=0.4)
    b.bar((0.060, 0.022, 0.024), at=(0.38, 1.507, z + 0.015), stuff="plaster", tint="#cfe07a", chamfer=0, rough=0.1)
    b.bar((0.70, 0.030, 0.0016), at=(0.38, 1.40, z + 0.004), stuff="metal", tint="#e3e5e6", chamfer=0, rough=0.3)
    hammer(b, -0.10, 1.84, z, 0.27)
    pliers(b, -0.16, 1.44, z, "#a04f34")
    coil(b, -0.50, 1.30, z, 0.075, "#a04f34", stuff="rubber")
    for x, r, h, t, drip in ((0.60, 0.058, 0.120, "#e9dfcd", "#c98f76"), (0.46, 0.058, 0.120, "#e9dfcd", "#5f7a77"), (0.33, 0.045, 0.085, "#dfe3dc", "#c9a25a")):
        b.lathe([(0.0, 0.0), (r, 0.0), (r, 0.0), (r, h * 0.38), (r, h * 0.38), (r, h * 0.94), (r * 1.04, h * 0.96), (r * 1.04, h), (r * 0.90, h), (r * 0.88, h * 0.95), (0.0, h * 0.95)], 11, "metal", "#d9dbdc", at=(x, 1.008, 0.085), rough=0.4)
        b.lathe([(r * 1.006, h * 0.30), (r * 1.006, h * 0.80)], 11, "plaster", drip, at=(x, 1.008, 0.085), rough=0.5)
    pot(b, -0.56, 0.085, 1.008, [(0.040, 0.0), (0.048, 0.01), (0.048, 0.10)], "#8d9a86", segs=10)
    for k in range(6):
        a = k * 1.05
        x, zz = -0.56 + 0.022 * math.cos(a), 0.085 + 0.022 * math.sin(a)
        b.tube([(x, 1.05, zz), (x + 0.02 * math.cos(a), 1.20 + 0.012 * (k % 3), zz + 0.02 * math.sin(a))], 0.0035, sides=5, stuff="plaster", tint=("#d3a94e", "#b9563c", "#4f7f96")[k % 3], rough=0.3)
    b.bar((0.16, 0.030, 0.10), at=(-0.28, 1.023, 0.085), y=0.15, stuff="weave", tint="#c9b08a", chamfer=0)


def board_frame(b):
    """The corkboard's frame: 4.4 by 2.2 m of cork inside a moulding 0.12 m wide, mitred, its inner lip under the cork's face (CorkBoard.tsx). It hangs; its foot is at 0."""
    w, h, rim, mid = 4.4, 2.2, 0.12, 1.22
    b.bar((w + 0.1, h + 0.1, 0.030), at=(0, mid, -0.020), stuff="oak", chamfer=0)
    # Its section, from the cork outwards and round to the wall.
    section = [(-0.004, 0.030), (-0.004, 0.0500), (0.006, 0.060), (0.020, 0.062), (0.032, 0.054), (0.050, 0.056), (0.095, 0.070), (0.112, 0.068), (0.120, 0.056), (0.120, -0.040)]
    corners = [(1, 1), (-1, 1), (-1, -1), (1, -1)]
    for k in range(4):
        (ax, ay), (bx, by) = corners[k], corners[(k + 1) % 4]
        P = np.array([[(ax * (w / 2 + o), mid + ay * (h / 2 + o), z), (bx * (w / 2 + o), mid + by * (h / 2 + o), z)] for o, z in section])
        run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(np.array(section), axis=0), axis=1))])
        length = w if k % 2 == 0 else h
        uv = np.array([b.squares("walnut", np.array((-o, length + o)) + k * 0.7, np.full(2, run[i])) for i, (o, _) in enumerate(section)])
        n = np.cross(P[2, 1] - P[2, 0], P[4, 0] - P[1, 0])
        flip = n[2] < 0
        b.grid(P[:, ::-1] if flip else P, "walnut", "#f3dcc4", uv=uv[:, ::-1] if flip else uv, rough=0.4, lit=0.97)


def jar_table(b):
    """The usage jars' table: an oak top with round corners, 0.78 by 0.36 m, its top 0.88 m up, on a turned walnut stem with three feet."""
    top(b, outline(0.78, 0.36, 0.06, per=4), 0.845, 0.880, "oak", edge=0.007, boards=3, under=0.012)
    b.lathe([(0.030, 0.16), (0.034, 0.20), (0.046, 0.24), (0.040, 0.30), (0.022, 0.35), (0.019, 0.46), (0.024, 0.60), (0.034, 0.68), (0.030, 0.72), (0.022, 0.74), (0.030, 0.765), (0.055, 0.815), (0.075, 0.835), (0.075, 0.847)], 12, "walnut")
    b.lathe([(0.0, 0.118), (0.020, 0.120), (0.030, 0.135), (0.030, 0.165)], 16, "walnut")
    for k in range(3):
        a = k * 2 * math.pi / 3 + math.pi / 2
        c, s = math.cos(a), math.sin(a)
        b.tube([(0.015 * c, 0.200, 0.015 * s), (0.09 * c, 0.185, 0.09 * s), (0.17 * c, 0.095, 0.17 * s), (0.225 * c, 0.020, 0.225 * s), (0.245 * c, 0.015, 0.245 * s)], [0.022, 0.021, 0.017, 0.015, 0.014], sides=6, stuff="walnut")


def models():
    yield "cabinet-doors", cabinet_doors, 200
    yield "cabinet-shelves", cabinet_shelves, 220
    yield "tools-wood", tools_wood, 160
    yield "tools-paint", tools_paint, 160
    yield "board-frame", board_frame, 24
    yield "jar-table", jar_table, 120
