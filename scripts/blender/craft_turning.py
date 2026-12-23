# The wood turner's station (scripts/blender/craft.py): a cast-iron lathe, its headstock at +x with the spindle, the tailstock
# facing it, the tool rest on the bed between, a rack of turning tools behind and shavings all over; and what is turned on
# it, at every stage from a square blank between the centres to an oiled candlestick, vase or bowl, or a lead's column. The
# spindle (handwheel, chuck) and the piece are models of their own, which turn round the lathe's axis: along x, at AXIS_Y, AXIS_Z.
import math

import numpy as np

from craft_build import WHITE, srgb, turn
from craft_woodwork import curl

AXIS_Y, AXIS_Z = 1.06, 0.03  # the same in src/ui/world/crafts.ts (LATHE)
BED = 0.86  # the bed's top
ENAMEL, ENAMEL_DARK = srgb("#7fa596"), srgb("#64877a")
STEEL = srgb("#e8eaee")
HANDLE = srgb("#d9a066")


def nose(lead):
    """Where the piece begins, at the chuck; and how long it is, to the tailstock's centre."""
    return (0.59, 0.92) if lead else (0.29, 0.44)


def along(b, x, y=AXIS_Y, z=AXIS_Z):
    """The builder's own frame laid down: its y runs from x towards the tailstock (-x)."""
    keep = b.m
    b.m = keep @ turn(z=math.pi / 2, at=(x, y, z))
    return keep


# ---------------------------------------------------------------- the lathe

def station(b, lead):
    hw = 1.0 if lead else 0.7
    x0, length = nose(lead)
    tail = x0 - length
    left, right = -(hw - 0.05), hw - 0.09
    mid, long = (left + right) / 2, right - left
    # The bed: two ways of ground steel on a cast body.
    for z in (-0.055, 0.115):
        b.bar((long, 0.022, 0.05), (mid, BED - 0.011, z), tile="steel", end="steel", tint=STEEL, chamfer=0.003)
        b.bar((long - 0.01, 0.085, 0.036), (mid, BED - 0.064, z), tile="enamel", end="enamel", tint=ENAMEL, chamfer=0.006)
    for x in np.linspace(left + 0.03, right - 0.03, 3 if b.far else 4):
        b.bar((0.03, 0.06, 0.14), (x, BED - 0.07, AXIS_Z), tile="enamel", end="enamel", tint=ENAMEL_DARK, small=True)
    legs(b, left + 0.14, right - 0.14)
    headstock(b, x0)
    tailstock(b, tail)
    rest(b, x0 - length * 0.5, 0.42 if lead else 0.25)
    shelf(b, left + 0.14, right - 0.14, lead)
    rack(b, left + 0.0, left + (0.44 if lead else 0.36), 6 if lead else 5)
    shavings(b, hw, x0, tail)


def legs(b, left, right):
    """Two cast pedestals, splayed to their feet, and the motor on the one under the headstock."""
    for x in (left, right):
        for sz in (-1, 1):
            b.stick((x, 0.05, AXIS_Z + sz * 0.255), (x, BED - 0.1, AXIS_Z + sz * 0.085), 0.13, 0.05, tile="enamel", end="enamel", tint=ENAMEL, chamfer=0.01)
            b.bar((0.16, 0.05, 0.1), (x, 0.025, AXIS_Z + sz * 0.262), tile="enamel", end="enamel", tint=ENAMEL_DARK, chamfer=0.01)
        b.bar((0.12, 0.05, 0.36), (x, 0.3, AXIS_Z), tile="enamel", end="enamel", tint=ENAMEL_DARK, chamfer=0.008)
        b.bar((0.15, 0.05, 0.25), (x, BED - 0.125, AXIS_Z), tile="enamel", end="enamel", tint=ENAMEL, chamfer=0.01)
    keep = along(b, right + 0.09, 0.56, 0.06)
    b.lathe([(0, 0), (0.05, 0.0), (0.075, 0.014), (0.075, 0.014), (0.075, 0.17), (0.075, 0.17), (0.05, 0.19), (0, 0.19)], 10, "iron", srgb("#c9ced2"), far_segs=7)
    b.m = keep
    b.bar((0.1, 0.03, 0.14), (right, 0.475, 0.06), tile="iron", end="iron", small=True)


def headstock(b, x0):
    """A casting over the bed with the spindle's housing on top, the belt's cover at its outer side, the switch in front."""
    a, w = x0 + 0.06, 0.2
    x = a + w / 2
    b.bar((w, 0.2, 0.17), (x, BED + 0.1, AXIS_Z), tile="enamel", end="enamel", tint=ENAMEL, chamfer=0.016)
    keep = along(b, a + w + 0.004)
    b.lathe([(0, 0), (0.088, 0), (0.1, 0.012), (0.1, 0.012), (0.1, w - 0.004), (0.1, w - 0.004), (0.088, w + 0.008), (0.055, w + 0.012), (0.055, w + 0.012), (0.05, w + 0.03), (0.03, w + 0.031)], 14, "enamel", ENAMEL, far_segs=8)
    b.m = keep
    b.bar((0.03, 0.29, 0.215), (a + w + 0.012, BED + 0.135, AXIS_Z), tile="enamel", end="enamel", tint=ENAMEL_DARK, chamfer=0.01)
    # A name plate, the switch with its red stop button, the speed lever.
    b.bar((0.09, 0.034, 0.004), (x + 0.02, BED + 0.115, AXIS_Z - 0.0865), tile="steel", end="steel", tint=srgb("#f0d9a0"), small=True, chamfer=0.001)
    b.bar((0.06, 0.05, 0.02), (x - 0.04, BED + 0.045, AXIS_Z - 0.092), tile="iron", end="iron", small=True)
    for sx, c in ((-0.014, "#e0483a"), (0.014, "#63b06a")):
        b.tube([(x - 0.04 + sx, BED + 0.046, AXIS_Z - 0.1), (x - 0.04 + sx, BED + 0.046, AXIS_Z - 0.11)], 0.0095, 8, "plain", srgb(c), rough=0.3, caps=True)
    b.tube([(x + 0.05, BED + 0.045, AXIS_Z - 0.085), (x + 0.05, BED + 0.052, AXIS_Z - 0.12), (x + 0.05, BED + 0.09, AXIS_Z - 0.135)], [0.006, 0.006, 0.01], 6, "steel", caps=True)


def tailstock(b, tail):
    """The casting that slides on the bed, its quill and live centre holding the piece's end, the wheel that winds it out."""
    x = tail - 0.135
    b.bar((0.13, 0.03, 0.2), (x, BED + 0.015, AXIS_Z), tile="enamel", end="enamel", tint=ENAMEL_DARK, chamfer=0.006)
    b.bar((0.1, 0.16, 0.1), (x, BED + 0.1, AXIS_Z), tile="enamel", end="enamel", tint=ENAMEL, chamfer=0.014)
    keep = along(b, tail)
    b.lathe([(0.0, -0.004), (0.004, 0), (0.017, 0.018), (0.017, 0.018), (0.02, 0.02), (0.02, 0.036), (0.02, 0.036), (0.013, 0.038), (0.013, 0.07)], 8, "steel", STEEL, far_segs=6)
    b.lathe([(0.012, 0.062), (0.034, 0.064), (0.046, 0.074), (0.046, 0.074), (0.046, 0.196), (0.046, 0.196), (0.034, 0.206), (0, 0.206)], 11, "enamel", ENAMEL, far_segs=6)
    b.lathe([(0.01, 0.205), (0.01, 0.222), (0.05, 0.222), (0.058, 0.228), (0.058, 0.238), (0.05, 0.244), (0, 0.24)], 11, "steel", STEEL, far_segs=6)
    b.m = keep
    b.tube([(tail - 0.233, AXIS_Y + 0.04, AXIS_Z), (tail - 0.265, AXIS_Y + 0.042, AXIS_Z)], [0.007, 0.01], 6, "darkwood", caps=True)
    b.tube([(x + 0.02, BED + 0.13, AXIS_Z - 0.045), (x + 0.03, BED + 0.15, AXIS_Z - 0.09), (x + 0.045, BED + 0.19, AXIS_Z - 0.105)], [0.007, 0.006, 0.01], 6, "steel", caps=True)


def rest(b, x, wide):
    """The banjo clamped on the bed, its post, and the rest's worn edge just in front of the piece."""
    b.bar((0.075, 0.034, 0.27), (x, BED + 0.017, -0.055), tile="iron", end="iron", tint=srgb("#d5dade"), chamfer=0.008)
    keep, z = b.m, -0.128
    b.lathe([(0.03, BED + 0.02), (0.027, BED + 0.085), (0.027, BED + 0.085), (0.0, BED + 0.086)], 10, "iron", srgb("#d5dade"), (x, 0, z), far_segs=5)
    b.lathe([(0.0125, BED + 0.08), (0.0125, AXIS_Y - 0.04)], 8, "steel", STEEL, (x, 0, z), far_segs=4)
    b.bar((wide, 0.034, 0.014), (x, AXIS_Y - 0.035, z + 0.004), x=0.25, tile="iron", end="iron", tint=srgb("#d5dade"), chamfer=0.004)
    b.bar((wide, 0.009, 0.026), (x, AXIS_Y - 0.0165, z + 0.004), x=0.12, tile="steel", end="steel", tint=STEEL, chamfer=0.003)
    b.tube([(x + 0.028, BED + 0.06, z), (x + 0.06, BED + 0.064, z - 0.015), (x + 0.085, BED + 0.085, z - 0.022)], [0.006, 0.005, 0.009], 6, "steel", caps=True)
    b.m = keep


def shelf(b, left, right, lead):
    """A board between the pedestals: blanks waiting, squared and rough, and what has been finished."""
    mid, y = (left + right) / 2, 0.334
    b.bar((right - left - 0.02, 0.022, 0.24), (mid, y, AXIS_Z), tile="wood", tint=srgb("#e6d0b4"))
    top = y + 0.011
    for i, (l, s, x, z, h, r) in enumerate(((0.36, 0.07, left + 0.29, -0.03, 0, 0.03), (0.36, 0.07, left + 0.29, 0.055, 0, -0.04), (0.32, 0.066, left + 0.28, 0.01, 0.071, 0.1), (0.3, 0.05, left + 0.3, 0.115, 0, 0.0))):
        b.bar((l, s, s), (x, top + h + s / 2, z), y=r, tile=("palewood", "wood", "darkwood", "wood")[i], tint=srgb("#f3e4cf"), small=i > 1)
    if b.far:
        return
    x = right - 0.2
    outer = [(0.03, 0), (0.034, 0.008), (0.062, 0.028), (0.078, 0.06), (0.08, 0.072)]
    b.lathe(outer + [(0.076, 0.074), (0.072, 0.066), (0.05, 0.022), (0, 0.016)], 14, "turnwood", srgb("#d9a06c"), (x, top, 0.0), rough=0.28)
    if lead:
        b.lathe([(0.04, 0), (0.05, 0.01), (0.07, 0.06), (0.05, 0.13), (0.024, 0.17), (0.034, 0.19), (0, 0.185)], 12, "turnwood", srgb("#a8703f"), (x - 0.3, top, 0.03), rough=0.28)


def tool(b, x, y, z, long, wide, i):
    """A turning tool standing in the rack: its long handle down, a brass ferrule, the blade up."""
    b.lathe([(0.012, 0.0), (0.0155, 0.03), (0.012, 0.09), (0.0165, 0.16), (0.011, 0.215)], 6, "wood", (HANDLE, srgb("#b9784a"), srgb("#efc58c"))[i % 3], (x, y, z), rough=0.3)
    b.lathe([(0.0115, 0.213), (0.0115, 0.235), (0, 0.236)], 6, "steel", srgb("#f0cf86"), (x, y, z))
    b.bar((wide, long, 0.006), (x, y + 0.232 + long / 2, z), tile="steel", end="steel", tint=STEEL, chamfer=0)


def rack(b, left, right, n):
    """A rack on posts behind the bed's tail end, the tools side by side in it."""
    z = 0.312
    for x in (left + 0.012, right - 0.012):
        b.bar((0.03, 1.2, 0.03), (x, 0.6, z), tile="wood", tint=srgb("#e6d0b4"))
    b.bar((right - left, 0.022, 0.06), (0.5 * (left + right), 0.93, z - 0.008), tile="wood")
    b.bar((right - left, 0.05, 0.014), (0.5 * (left + right), 1.14, z + 0.012), tile="wood")
    b.bar((right - left, 0.018, 0.045), (0.5 * (left + right), 1.12, z - 0.012), tile="wood", small=True)
    if b.far:
        b.bar((right - left - 0.08, 0.3, 0.012), (0.5 * (left + right), 1.13, z - 0.012), tile="wood", tint=HANDLE)
        return
    for i in range(n):
        x = left + 0.05 + (right - left - 0.1) * i / (n - 1)
        tool(b, x, 0.942, z - 0.014, (0.17, 0.2, 0.15, 0.19, 0.16, 0.21, 0.18)[i], (0.011, 0.018, 0.022, 0.013, 0.007, 0.02, 0.015)[i], i)


def shavings(b, hw, x0, tail):
    if b.far:
        return
    rng = np.random.default_rng(17)
    mid = (x0 + tail) / 2
    for i, (x, z, r) in enumerate(((mid, -0.18, 0.17), (mid + 0.16, -0.21, 0.11), (mid - 0.2, -0.17, 0.12), (mid - 0.02, 0.2, 0.12))):
        b.blob(r, (x, 0.004 + i * 0.002, z), "concrete", srgb("#ffe0ae"), rise=0.014, segs=9, seed=60 + i, stretch=1.0)
    for i in range(9):
        curl(b, (rng.normal(mid, 0.17), 0.02, rng.uniform(-0.3, -0.07)), rng.uniform(0.022, 0.036), rng.uniform(0.8, 1.15), rng.uniform(0.018, 0.034), rng.uniform(0, 3))
    for i in range(3):
        curl(b, (rng.uniform(tail + 0.02, x0 - 0.02), BED, (-0.055, 0.115)[i % 2]), rng.uniform(0.009, 0.015), rng.uniform(0.9, 1.2), 0.018, rng.uniform(0, 3))


def spindle(b, lead):
    """What turns with the piece: the handwheel at the headstock's far side, and the chuck with its four jaws and the drive."""
    x0, _ = nose(lead)
    keep = along(b, x0 + 0.345)
    b.lathe([(0, 0), (0.022, 0.0), (0.026, 0.008), (0.055, 0.012), (0.066, 0.004), (0.078, 0.008), (0.08, 0.02), (0.07, 0.028), (0.03, 0.028), (0.02, 0.05)], 14, "steel", STEEL, far_segs=8)
    for k in range(3):
        a = k * 2 * math.pi / 3
        b.tube([(math.cos(a) * 0.044, 0.008, math.sin(a) * 0.044), (math.cos(a) * 0.044, 0.0125, math.sin(a) * 0.044)], 0.0115, 6, "iron", srgb("#8a8f94"), caps=True)
    b.m = keep
    keep = along(b, x0 + 0.055)
    b.lathe([(0.03, 0), (0.042, 0.003), (0.045, 0.008), (0.045, 0.03), (0.045, 0.03), (0.036, 0.034), (0.0, 0.034)], 12, "steel", STEEL, far_segs=7)
    for k in range(4):
        a = k * math.pi / 2
        inner = b.m
        b.m = inner @ turn(y=a)
        b.bar((0.02, 0.022, 0.017), (0.024, 0.044, 0), tile="iron", end="iron", tint=srgb("#d5dade"), small=True, chamfer=0)
        b.m = inner
    b.m = keep


# ---------------------------------------------------------------- what is turned

class Shape:
    """A turned outline from the chuck on, cut after cut: [(how far along, radius)], a point twice where an edge is sharp."""

    def __init__(self):
        self.t, self.pts, self.burnt = 0.0, [], []

    def cut(self, length, radii):
        n = len(radii)
        new = [(self.t + length * i / (n - 1), r) for i, r in enumerate(radii)]
        if self.pts:
            self.pts.append(self.pts[-1])
            if math.dist(self.pts[-1], new[0]) > 1e-6:
                self.pts += [new[0]]
        self.pts += new
        self.t += length
        return self

    def flat(self, length, r):
        return self.cut(length, [r, r])

    def bead(self, length, r, h, n=4):
        return self.cut(length, [r + h * math.sin(math.pi * i / n) ** 0.7 for i in range(n + 1)])

    def cove(self, length, r0, r1, deep, n=3):
        return self.cut(length, [r0 + (r1 - r0) * i / n - deep * math.sin(math.pi * i / n) for i in range(n + 1)])

    def ogee(self, length, r0, r1, n=4):
        return self.cut(length, [r0 + (r1 - r0) * (0.5 - 0.5 * math.cos(math.pi * i / n)) for i in range(n + 1)])

    def burn(self, r):
        """A line burnt in with a wire while it spins."""
        self.burnt.append((self.t, self.t + 0.005))
        return self.cut(0.005, [r - 0.0012, r - 0.0022, r - 0.0012])


def candlestick():
    s = Shape().flat(0.022, 0.02).flat(0.014, 0.062).bead(0.02, 0.052, 0.009).ogee(0.05, 0.056, 0.026).burn(0.026).bead(0.022, 0.022, 0.015)
    s.cove(0.03, 0.022, 0.018, 0.003).cut(0.1, [0.018, 0.0245, 0.026, 0.0235, 0.0165]).bead(0.014, 0.0165, 0.009).burn(0.018)
    s.ogee(0.05, 0.017, 0.037).bead(0.014, 0.036, 0.006).flat(0.012, 0.03)
    return s.flat(0.44 - s.t, 0.017)


def vase():
    s = Shape().flat(0.03, 0.022).flat(0.012, 0.04).cove(0.022, 0.036, 0.034, 0.005).cut(0.19, [0.034, 0.053, 0.067, 0.0735, 0.0725, 0.0645, 0.0515, 0.039, 0.031])
    s.burn(0.031).cove(0.06, 0.03, 0.034, 0.007).bead(0.014, 0.036, 0.006).ogee(0.02, 0.036, 0.02)
    return s.flat(0.44 - s.t, 0.018)


def column():
    s = Shape().flat(0.03, 0.026).flat(0.03, 0.082).bead(0.03, 0.068, 0.012).ogee(0.05, 0.072, 0.044).bead(0.03, 0.04, 0.02).cove(0.03, 0.042, 0.04, 0.008)
    s.cut(0.3, [0.044, 0.062, 0.0725, 0.0735, 0.067, 0.0565, 0.047, 0.041]).burn(0.041).bead(0.024, 0.036, 0.017).cove(0.04, 0.038, 0.04, 0.009).bead(0.02, 0.038, 0.012)
    s.cut(0.19, [0.037, 0.0425, 0.0425, 0.0375, 0.032]).ogee(0.06, 0.034, 0.06, 3).flat(0.024, 0.066)
    return s.flat(0.92 - s.t, 0.024)


def bowl():
    s = Shape().flat(0.09, 0.03).flat(0.014, 0.052).cove(0.012, 0.048, 0.05, 0.004).cut(0.115, [0.05, 0.072, 0.087, 0.098, 0.105, 0.1095, 0.112]).burn(0.112).cut(0.01, [0.112, 0.1125, 0.109])
    # Over the rim and down inside, to the pad the tailstock holds it with.
    s.cut(-0.118, [0.1045, 0.102, 0.097, 0.089, 0.077, 0.058, 0.019])
    return s.flat(0.44 - s.t, 0.018)


SHAPES = {"candlestick": candlestick, "vase": vase, "bowl": bowl, "column": column}
# The part of a bowl's length its block fills; the others are cut from a blank as long as the lathe holds.
BLOCK = {"bowl": (0.085, 0.24)}


def turned(b, points, segs, tint=WHITE, burnt=(), rough=None, seed=0):
    """A surface of wood turned about the axis, the grain running along it and bent round where the cut goes deeper."""
    if b.far:
        segs = 7
        lean, kept = [], None
        for i, p in enumerate(points):
            if kept is None or i == len(points) - 1 or math.dist(p, kept) > 0.028:
                lean.append(p)
                kept = p
        points, burnt = lean, ()
    widest = max(r for _, r in points)
    shift = (seed * 0.37) % 0.6
    a = np.linspace(0, 2 * math.pi, segs + 1)
    round_ = np.abs(((a / math.pi) + 1) % 2 - 1)  # up one side and mirrored down the other: no seam
    reach = min(0.62, math.pi * widest / 0.3)
    parts, start = [], 0
    for i in range(1, len(points)):
        if math.dist(points[i], points[i - 1]) < 1e-9:
            parts.append((start, i))
            start = i
    parts.append((start, len(points)))
    for s, e in parts:
        if e - s < 2:
            continue
        P, UV, T = [], [], []
        for t, r in points[s:e]:
            P.append(np.stack([np.cos(a) * r, np.full(segs + 1, t), -np.sin(a) * r], 1))
            UV.append(np.stack([np.full(segs + 1, shift * 0.5 + min(t / 1.28, 0.7)), 0.04 + reach * round_ + (widest - r) * 3.0 * (0.6 + 0.4 * np.cos(a))], 1))
            # The point is on a burnt line when it lies inside one, ends and all.
            dark = any(u - 1e-6 <= t <= v + 1e-6 for u, v in burnt) and e - s == 3
            T.append(np.broadcast_to(np.asarray(tint) * (0.42 if dark else 1.0), (segs + 1, 3)))
        b.grid(P, UV, "turnwood", np.stack(T), closed=True, mask=1.0, rough=rough)


def face(b, t, r, up, sides=16, around=0.0):
    """The end of a block, in end grain."""
    a = np.linspace(0, 2 * math.pi, (7 if b.far else sides) + 1)[:-1] + around
    P = np.stack([np.cos(a) * r, np.full(len(a), t), -np.sin(a) * r], 1)
    UV = np.stack([0.5 + np.cos(a) * r * 3.6, 0.5 + np.sin(a) * r * 3.6], 1)
    b.add(P, [(0, up, 0)] * len(a), UV, [(0, i, i + 1) for i in range(1, len(a) - 1)], "endgrain", WHITE, 1.0)


def prism(b, t0, t1, r, sides, end=True):
    """A sawn block, `sides` flat faces round the axis, r to a face's middle."""
    far = r / math.cos(math.pi / sides)
    for k in range(sides):
        a = [(2 * k + s) * math.pi / sides for s in (-1, 1)]
        n = 2 * k * math.pi / sides
        P = [(math.cos(q) * far, t, -math.sin(q) * far) for t in (t0, t1) for q in a]
        v = [0.05 + 0.5 * ((k * 0.37) % 1), 0]
        v[1] = v[0] + min(0.4, 2 * far * math.sin(math.pi / sides) / 0.3)
        b.add(P, [(math.cos(n), 0, -math.sin(n))] * 4, [(0.05 + 0.11 * (k % 3) + t / 1.28, q) for t in (t0, t1) for q in v], [(0, 1, 2), (1, 3, 2)], "turnwood", WHITE, 1.0)
    if end:
        for t, up in ((t0, -1), (t1, 1)):
            a = np.array([(2 * k + 1) * math.pi / sides for k in range(sides)])
            P = np.stack([np.cos(a) * far, np.full(sides, t), -np.sin(a) * far], 1)
            b.add(P, [(0, up, 0)] * sides, np.stack([0.5 + P[:, 0] * 3.6, 0.5 + P[:, 2] * 3.6], 1), [(0, i, i + 1) for i in range(1, sides - 1)], "endgrain", WHITE, 1.0)


def ridged(t0, t1, radius, step):
    """Points along a cut as a roughing gouge leaves it: shallow furrows, one a pass."""
    n = max(2, round((t1 - t0) / step))
    return [(t0 + (t1 - t0) * i / n, radius(t0 + (t1 - t0) * i / n) - (0.0014 if i % 2 else 0)) for i in range(n + 1)]


def piece(b, shape, lead, stage):
    x0, length = nose(lead)
    s = SHAPES[shape]()
    segs = {"bowl": 20, "column": 14}.get(shape, 16)
    keep = along(b, x0)
    if stage == 4:
        turned(b, s.pts, segs, WHITE, s.burnt, 0.7, seed=3)
        b.m = keep
        return
    t0, t1 = BLOCK.get(shape, (0.012, length - 0.012))
    widest = max(r for _, r in s.pts) + 0.004
    step = 0.05 if lead else 0.028
    sides = 8 if shape == "bowl" else 4
    # What holds it: the stub in the chuck, and at the tail the centre, or a bowl's pad.
    turned(b, [(0, 0.03 if shape == "bowl" else 0.022), (t0, 0.03 if shape == "bowl" else 0.022)], 12, rough=0.75)
    turned(b, [(t1, 0.018), (length, 0.018)], 12, rough=0.75)
    if stage == 0:
        prism(b, t0, t1, widest, sides)
    elif stage == 1:
        # Round from the tail as far as the gouge has come; the corners still on beyond.
        half = t0 + (t1 - t0) * 0.45
        prism(b, t0, half, widest, sides)
        turned(b, ridged(half - 0.001, t1, lambda t: widest * (1.0 if t > half + 0.02 else 1.05), step), segs, rough=0.75, seed=3)
        face(b, t1, widest, 1, segs)
    else:
        if stage == 2:
            cut = ridged(t0, t1, lambda t: widest, step)
        else:
            # The outline found, a little proud of where it will end, its details still to come.
            ts, rs = [], []
            for t, r in s.pts:
                if ts and t < ts[-1] - 1e-6:
                    break  # over a bowl's rim: only its outside
                ts.append(max(t, ts[-1] + 1e-9) if ts else t)
                rs.append(r)
            near = lambda t: max(np.interp(np.linspace(t - 0.012, t + 0.012, 5), ts, rs)) * 0.55 + np.mean(np.interp(np.linspace(t - 0.03, t + 0.03, 9), ts, rs)) * 0.45 + 0.003
            cut = ridged(t0, t1, near, 0.026 if lead else 0.0165)
        turned(b, cut, segs, rough=0.72, seed=3)
        face(b, t0, cut[0][1], -1, segs)
        face(b, t1, cut[-1][1], 1, segs)
    b.m = keep


def models():
    for lead in (False, True):
        end = "-lead" if lead else ""
        yield f"woodturning{end}", (lambda b, lead=lead: station(b, lead)), True
        yield f"woodturning-spindle{end}", (lambda b, lead=lead: spindle(b, lead)), False
    # A candlestick and a vase come from the same blank; oiled (stage 5) is the finished shape with a shine (crafts/batch.ts).
    for shape in SHAPES:
        for stage in range(5):
            if stage < 3 and shape == "candlestick":
                continue
            name = "blank" if stage < 3 and shape == "vase" else shape
            yield f"{name}-{stage}", (lambda b, shape=shape, stage=stage: piece(b, shape, shape == "column", stage)), False
