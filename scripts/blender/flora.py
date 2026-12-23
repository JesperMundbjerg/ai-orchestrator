# The world's trees and rocks, grown from nothing and written as one GLB (models/flora.glb): every
# kind in a near, a mid and a far version, all on one painted atlas and one alpha-cut material.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/flora.py -- [--out f.glb] [--atlas DIR]
#
# Headless only. Deterministic: the same Blender build gives the same bytes (fixed seeds, numpy).
# - flora_paint.py paints the atlas: leaf clusters, a spruce bough, a frond, bark, rock.
# - Here the trunks, limbs and boughs are grown as tubes and the leaves put on as cards, their
#   normals turned out from the crown so it is lit as one round thing; `_FLORA` holds, per vertex,
#   how open to the sky it is (occlusion), how much it takes a tree's own tint (leaves, not bark),
#   how far it moves in the wind, and how much moss may grow on it (on a card of leaves: when,
#   0 to 1, it goes as one version hands over to the next).
# - The far cards are pictures of the near models, taken here by a small rasteriser.
# - flora_glb.py writes the file. Blender itself decimates the rocks and encodes the textures.
#
# Game axes throughout: Y up, metres, at size 1 in the wilds. src/ui/world/flora/ draws them.
import math
import os
import sys
import tempfile

import bmesh
import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import flora_glb as glb  # noqa: E402
import flora_paint as paint  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, default=None):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


OUT = arg("--out", os.path.join(ROOT, "src/ui/world/models/flora.glb"))
UP = np.array([0.0, 1.0, 0.0])
INSET = 5


def v3(*a):
    return np.array(a, dtype=float)


def norm(v):
    v = np.asarray(v, dtype=float)
    return v / max(1e-9, np.linalg.norm(v))


def smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def round_(a):
    """A direction in plan, as three.js turns: 0 is +z, a quarter turn +x."""
    return v3(math.sin(a), 0, math.cos(a))


class Shape:
    def __init__(self):
        self.p, self.n, self.uv, self.f, self.t = [], [], [], [], []
        # What casts its shadow in the garden: a few triangles, never drawn themselves.
        self.shade = []

    def vert(self, p, n, uv, flora):
        self.p.append(np.asarray(p, dtype=float))
        self.n.append(norm(n))
        self.uv.append(uv)
        self.f.append(flora)
        return len(self.p) - 1

    def arrays(self):
        return tuple(np.array(a, dtype=float) for a in (self.p, self.n, self.uv, self.f)) + (np.array(self.t, dtype=int),)


def cell_uv(name, u, v, inset=INSET):
    x, y, w, h = paint.CELLS[name]
    return ((x + inset + u * (w - 2 * inset)) / paint.SIZE, (y + inset + v * (h - 2 * inset)) / paint.SIZE)


def tube(s, points, radii, sides, cell, turn=0.0, ao=(1.0, 1.0), sway=(0.0, 0.0), moss=(0.0, 0.0), metres=1.6, flute=0.0, wrap=1.0):
    """Bark round a line of points. The bark runs up the cell and back down it, so it has no seam upwards."""
    points = [np.asarray(p, dtype=float) for p in points]
    side, rings, run = None, [], 0.0
    for i, p in enumerate(points):
        along = norm(points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)])
        side = norm(np.cross(along, v3(0.31, 0, 1)) if side is None else side - along * (side @ along))
        other = np.cross(along, side)
        if i:
            run += np.linalg.norm(p - points[i - 1])
        k = i / (len(points) - 1)
        m = run / metres % 2
        v = m if m <= 1 else 2 - m
        ring = []
        for j in range(sides + 1):
            a = 2 * math.pi * (j % sides) / sides + turn
            out = side * math.cos(a) + other * math.sin(a)
            r = radii[i] * (1 + (flute * math.cos(a * 4 + 1) * (1 - k) ** 4 if flute else 0))
            ring.append(s.vert(p + out * r, out, cell_uv(cell, j / sides * wrap, v),
                               (ao[0] + (ao[1] - ao[0]) * k, 0, sway[0] + (sway[1] - sway[0]) * k, moss[0] + (moss[1] - moss[0]) * k)))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for j in range(sides):
            s.t += [(a[j], a[j + 1], b[j + 1]), (a[j], b[j + 1], b[j])]


def curve(a, b, c, n):
    """A quadratic curve from a, drawn towards b, to c."""
    return [(1 - t) ** 2 * a + 2 * t * (1 - t) * b + t * t * c for t in np.linspace(0, 1, n)]


# ------------------------------------------------------------------ the spruce

# The wilds' pine: rims 1.7, 1.35 and 1 m out at 1.4, 2.45 and 3.5 m, seven tips to each. The small
# birds perch on exactly these tips (wilds/avianWilds.ts), so a bough ends at every one of them.
PERCHES = [(1.4, 1.7), (2.45, 1.35), (3.5, 1.0)]
PINE_TOP = 6.3


def pine_reach(y):
    """How far the boughs reach at a height."""
    return 1.7 - (y - 1.4) * (0.35 / 1.05) if y < 3.5 else 1.0 * max(0.0, (PINE_TOP - y) / (PINE_TOP - 3.5)) ** 0.85


def spruce_bough(s, y, a, reach, rise, width, rng, segments, curtain, height=PINE_TOP):
    """A bough: up a little from the trunk, then drooping, folded along its middle like a roof, with twigs hanging under it."""
    out, tip = round_(a), None
    across = np.cross(UP, out)
    base = v3(0, y + rise, 0) + out * 0.05
    tip = v3(0, y, 0) + out * reach
    middle = (base + tip) / 2 + UP * (0.10 * reach)
    line = curve(base, middle, tip, segments + 1)
    flip = rng.random() < 0.5
    ao_in, ao_out = 0.42, 0.80 + 0.2 * (y / height)
    turn = rng.random()
    rows = []
    for i, p in enumerate(line):
        t = i / segments
        w = width * (0.62 + 0.38 * math.sin(math.pi * min(1, t * 1.25 + 0.15)))
        ao = ao_in + (ao_out - ao_in) * t ** 0.8
        sway = 0.25 * (y / height) + 0.35 * t
        row = []
        for side in (-1, 0, 1):
            q = p + across * side * w * 0.5 - UP * abs(side) * w * 0.27
            n = out * 0.75 + UP * 0.75 + across * side * 0.55
            row.append(s.vert(q, n, cell_uv("bough", t, 0.5 + side * (0.5 if not flip else -0.5)), (ao, 1, sway, turn)))
        rows.append(row)
    for r, q in zip(rows, rows[1:]):
        for j in range(2):
            s.t += [(r[j], r[j + 1], q[j + 1]), (r[j], q[j + 1], q[j])]
    if curtain:
        # The twigs hanging from it: half a bough, on edge, so a tree at eye height is not seen as slats.
        i0, i1 = line[0] + (tip - base) * 0.18, tip - out * 0.04
        lean = across * (rng.random() - 0.5) * 0.3
        drop = curtain * reach ** 0.5
        ids = [s.vert(p, out + UP * 0.25 + lean, cell_uv("bough", u, v), (ao, 1, 0.3, turn))
               for p, u, v, ao in ((i0, 0.1, 0.5, 0.30), (i1, 1.0, 0.5, 0.78), (i1 - UP * drop * 0.55 + lean * drop, 1.0, 0.98, 0.62), (i0 - UP * drop + lean * drop, 0.1, 0.98, 0.26))]
        s.t += [(ids[0], ids[1], ids[2]), (ids[0], ids[2], ids[3])]


def pine(variant, lod):
    s = Shape()
    rng = np.random.default_rng(100 + variant)
    lean = [v3(math.sin(variant * 2 + y) * 0.03 * y / 3, y, math.cos(variant * 3 + y * 1.3) * 0.03 * y / 3) for y in (-0.25, 0.12, 0.7, 2.2, 4.2, 6.0)]
    if lod == 0:
        tube(s, lean, [0.27, 0.19, 0.15, 0.115, 0.07, 0.02], 7, "bark_pine", ao=(0.8, 0.4), moss=(0.5, 0), flute=0.15)
    else:
        tube(s, [lean[0], lean[2], lean[4]], [0.2, 0.15, 0.07], 4, "bark_pine", ao=(0.75, 0.4))
    if lod == 0:
        ys = [1.02, 1.4, 1.75, 2.1, 2.45, 2.8, 3.15, 3.5, 3.85, 4.2, 4.55, 4.88, 5.2, 5.5, 5.76]
        for i, y in enumerate(ys):
            perch = any(abs(y - p) < 1e-6 for p, _ in PERCHES)
            n = 7 if y < 4.3 else 6 if y < 5 else 5
            for k in range(n):
                a = 2 * math.pi * k / n + (0 if perch else math.pi / n * (1 + 0.6 * math.sin(i * 1.7 + variant)) + (rng.random() - 0.5) * 0.28)
                r = pine_reach(y) * (1 if perch else 0.80 + 0.26 * rng.random() - (0.16 * variant if y < 3 else 0))
                if y < 1.2:
                    r *= 0.72
                dy = 0 if perch else (rng.random() - 0.5) * 0.16
                spruce_bough(s, y + dy, a, r, 0.16 + 0.26 * r, 0.42 + 0.50 * r, rng, 2, 0.34)
    else:
        for i, y in enumerate([1.3, 2.15, 3.0, 3.85, 4.7, 5.4]):
            n = 5 if y < 5 else 4
            for k in range(n):
                a = 2 * math.pi * (k + 0.5 * (i % 2)) / n
                r = pine_reach(y) * (0.93 + 0.12 * rng.random())
                spruce_bough(s, y, a, r, 0.25 + 0.42 * r, 0.62 + 0.92 * r, rng, 1, 0.62)
    # The leader: two crossed sprays standing up.
    for k in range(2):
        a = k * math.pi / 2 + 0.4
        across = round_(a) * (0.24 if lod == 0 else 0.3)
        lo, hi = v3(0, 5.35, 0), v3(0, PINE_TOP, 0)
        ids = [s.vert(p, UP + across * j, cell_uv("bough", u, 0.5 + j * 0.5), (0.95, 1, 0.5, 0.5)) for p, u, j in ((lo - across, 0.35, -1), (lo + across, 0.35, 1), (hi + across, 1, 1), (hi - across, 1, -1))]
        s.t += [(ids[0], ids[1], ids[2]), (ids[0], ids[2], ids[3])]
    n = 7
    low(s, [round_(2 * math.pi * k / n) * 1.5 + UP * 1.15 for k in range(n)] + [UP * 6.1], [(k, (k + 1) % n, n) for k in range(n)] + [(0, k + 1, k) for k in range(1, n - 1)])
    low_trunk(s, 0.16, 1.4)
    return s


# ------------------------------------------------------------------ the oak

# The wilds' oak: a crown round (0, 4, 0), 2.1, 1.9 and 2 m out. The small birds sit on its top.
OAK_AT, OAK_R = v3(0, 4.0, 0), v3(2.1, 1.9, 2.0)


def leaf_card(s, at, facing, spin, size, cell, normal, ao, sway, turn, bend=0.18):
    """A card of leaves, its corners bent back a little: four triangles round its middle."""
    facing = norm(facing)
    right = norm(np.cross(UP if abs(facing[1]) < 0.95 else v3(1, 0, 0), facing))
    up = np.cross(facing, right)
    c, d = math.cos(spin), math.sin(spin)
    right, up = right * c + up * d, up * c - right * d
    mid = s.vert(at, normal, cell_uv(cell, 0.5, 0.5), (ao, 1, sway, turn))
    ring = []
    for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        off = (right * x + up * y) * size * 0.5
        ring.append(s.vert(at + off - facing * size * bend, norm(normal) + off / size * 0.55, cell_uv(cell, 0.5 + x * 0.5, 0.5 - y * 0.5), (ao, 1, sway, turn)))
    for j in range(4):
        s.t.append((mid, ring[j], ring[(j + 1) % 4]))


def flat_card(s, at, facing, spin, size, cell, normal, ao, sway, turn):
    facing = norm(facing)
    right = norm(np.cross(UP if abs(facing[1]) < 0.95 else v3(1, 0, 0), facing))
    up = np.cross(facing, right)
    c, d = math.cos(spin), math.sin(spin)
    right, up = right * c + up * d, up * c - right * d
    ids = []
    for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        off = (right * x + up * y) * size * 0.5
        ids.append(s.vert(at + off, norm(normal) + off / size * 0.55, cell_uv(cell, 0.5 + x * 0.5, 0.5 - y * 0.5), (ao, 1, sway, turn)))
    s.t += [(ids[0], ids[1], ids[2]), (ids[0], ids[2], ids[3])]


def sphere(n, turn):
    """n directions spread evenly over a ball."""
    out = []
    for i in range(n):
        y = 1 - 2 * (i + 0.5) / n
        a = i * 2.399963 + turn
        out.append(v3(math.sin(a) * math.sqrt(1 - y * y), y, math.cos(a) * math.sqrt(1 - y * y)))
    return out


def oak_lobes(variant):
    """The crown as heaps of leaves at the ends of its limbs: centre and radius of each."""
    rng = np.random.default_rng(200 + variant)
    # First the crown's own middle, which closes the gaps between the heaps, then the top one.
    lobes = [(OAK_AT + UP * 0.1, 1.5), (OAK_AT + v3(0.1, 0.92, -0.05), 0.96)]
    for n, y, reach, r, turn in ((6, 0.36, 1.16, 0.82, 0.3), (7, -0.55, 1.24, 0.80, 0.9)):
        for k in range(n):
            a = 2 * math.pi * k / n + turn + variant * 1.1 + (rng.random() - 0.5) * 0.35
            d = reach * (0.9 + 0.2 * rng.random())
            lobes.append((OAK_AT + round_(a) * d + UP * (y + (rng.random() - 0.5) * 0.4), r * (0.88 + 0.26 * rng.random())))
    return lobes


def oak(variant, lod):
    s = Shape()
    rng = np.random.default_rng(300 + variant)
    lobes = oak_lobes(variant)
    bend = v3(0.12 * math.cos(variant * 2.2), 0, 0.12 * math.sin(variant * 2.2))
    fork = v3(0, 2.0, 0) + bend
    if lod == 0:
        tube(s, [v3(0, -0.3, 0), v3(0, 0.1, 0), v3(0, 0.55, 0) + bend * 0.3, v3(0, 1.3, 0) + bend, fork, v3(0, 3.0, 0) + bend * 0.4, v3(0, 4.3, 0)],
             [0.44, 0.31, 0.225, 0.19, 0.18, 0.12, 0.04], 8, "bark_oak", ao=(0.85, 0.35), moss=(0.62, -0.6), flute=0.16)
        for i, (c, r) in enumerate(lobes[2:]):
            low = i >= 6
            start = v3(0, 1.75 + 0.09 * (i % 5) if low else 2.3 + 0.13 * i, 0) + bend * (1 if low else 0.7)
            knee = start + (c - start) * v3(0.62, 0.28, 0.62)
            tube(s, curve(start, knee, c + (c - start) * 0.1, 4), [0.095, 0.07, 0.045, 0.015], 4, "bark_oak", ao=(0.62, 0.35), sway=(0, 0.3), metres=1.1, wrap=0.6)
        per, size = 24, 0.95
    else:
        tube(s, [v3(0, -0.3, 0), v3(0, 0.6, 0), fork, v3(0, 3.6, 0)], [0.36, 0.22, 0.18, 0.08], 5, "bark_oak", ao=(0.8, 0.35), moss=(0.45, 0))
        per, size = 7, 1.4
    crown(s, lobes, OAK_AT, OAK_R, per, size, ("leaf_a", "leaf_b"), rng, lod)
    low_ball(s, OAK_AT, OAK_R * 0.86)
    low_trunk(s, 0.2, 3.4)
    return s


def crown(s, lobes, at_, radii, per, size, cells, rng, lod, hang=0.0):
    """Cards of leaves over heaps (centre, radius), the first of them the crown's own middle."""
    for i, (c, r) in enumerate(lobes):
        for d in sphere(per if i else per * 2 // 3, rng.random() * 6.28):
            whole = norm((c + d * r - at_) / radii)
            # Nothing where a heap faces the crown's own middle: it would never be seen.
            if i and d @ norm(c - at_ + UP * 0.2) < -0.5:
                continue
            at = c + d * r * (0.74 if lod == 0 else 0.62)
            inside = np.linalg.norm((at - at_) / radii)
            ao = (0.50 + 0.50 * smooth(0.35, 0.95, inside)) * (0.70 + 0.30 * smooth(-0.9, 0.6, d[1])) * (0.84 + 0.16 * smooth(-0.8, 0.5, whole[1]))
            facing = norm(d + v3(*(rng.random(3) - 0.5)) * 0.9)
            if hang:
                facing = norm(facing * v3(1, 1 - hang, 1))
            normal = norm(d * 0.42 + whole * 0.75 + UP * 0.4)
            put = leaf_card if lod == 0 and d[1] > -0.35 else flat_card
            spin = (rng.random() - 0.5) * 0.9 if hang else rng.random() * 6.28
            put(s, at, facing, spin, size * (0.85 + 0.3 * rng.random()), cells[int(rng.random() * len(cells))], normal, ao, 0.25 + 0.35 * inside, rng.random())


# ------------------------------------------------------------------ shadows

def low(s, points, tris):
    base = len(s.p)
    for p in points:
        s.vert(p, UP, cell_uv("rock", 0.5, 0.5), (1, 0, 0, 0))
    s.shade += [tuple(base + i for i in t) for t in tris]


def low_ball(s, at, radii):
    """A coarse ball, for the shadow of a crown."""
    rings, n = (-0.72, 0.0, 0.72), 7
    points = [at - UP * radii[1]]
    for y in rings:
        points += [at + round_(2 * math.pi * k / n) * math.sqrt(1 - y * y) * radii + UP * y * radii[1] for k in range(n)]
    points.append(at + UP * radii[1])
    tris = []
    for k in range(n):
        j = (k + 1) % n
        tris += [(0, 1 + j, 1 + k), (1 + 2 * n + k, 1 + 2 * n + j, 1 + 3 * n)]
        for r in (0, n):
            tris += [(1 + r + k, 1 + r + j, 1 + r + n + j), (1 + r + k, 1 + r + n + j, 1 + r + n + k)]
    low(s, points, tris)


def low_trunk(s, r, top, foot=-0.2, over=(0, 0)):
    points = [round_(2.1 * k) * r + UP * foot for k in range(3)] + [round_(2.1 * k) * r * 0.7 + v3(over[0], top, over[1]) for k in range(3)]
    low(s, points, [t for k in range(3) for t in ((k, (k + 1) % 3, 3 + (k + 1) % 3), (k, 3 + (k + 1) % 3, 3 + k))])


# ------------------------------------------------------------------ the garden's own kinds
# Their trunks go on well below the ground: the garden sets each tree so that its crown hangs where
# the plan says (planting.ts keeps crowns over people's heads), and the trunk makes up the rest.

def broadleaf(lod):
    """A round-headed garden tree on a clear stem."""
    s, rng = Shape(), np.random.default_rng(500 + lod)
    at, radii = v3(0, 3.98, 0), v3(1.2, 1.08, 1.2)
    lobes = [(at, 0.82), (at + UP * 0.52, 0.56)]
    shape = np.random.default_rng(501)
    for n, y, reach, r, turn in ((5, 0.2, 0.66, 0.5, 0.2), (5, -0.38, 0.68, 0.48, 0.8)):
        for k in range(n):
            a = 2 * math.pi * k / n + turn + (shape.random() - 0.5) * 0.4
            lobes.append((at + round_(a) * reach + UP * (y + (shape.random() - 0.5) * 0.25), r * (0.95 + 0.3 * shape.random())))
    if lod == 0:
        tube(s, [v3(0, -1.6, 0), v3(0, 0.6, 0), v3(0.04, 2.0, 0.02), v3(0, 3.0, 0), v3(0, 4.3, 0)], [0.16, 0.135, 0.115, 0.10, 0.03], 7, "bark_oak", ao=(0.9, 0.4), metres=1.2)
        for i, (c, r) in enumerate(lobes[2:]):
            start = v3(0.03, 2.35 + 0.07 * i, 0.01)
            tube(s, curve(start, start + (c - start) * v3(0.55, 0.35, 0.55), c, 3), [0.05, 0.035, 0.01], 4, "bark_oak", ao=(0.65, 0.35), sway=(0, 0.3), metres=1.0, wrap=0.5)
        crown(s, lobes, at, radii, 21, 0.72, ("leaf_a", "leaf_b"), rng, 0)
    else:
        tube(s, [v3(0, -1.6, 0), v3(0, 4.0, 0)], [0.15, 0.08], 5, "bark_oak", ao=(0.85, 0.4))
        crown(s, lobes, at, radii, 6, 0.92, ("leaf_a", "leaf_b"), rng, 1)
    low_ball(s, at, radii * 0.88)
    low_trunk(s, 0.12, 3.4, -1.6)
    return s


def shade(lod):
    """A wide, low-domed tree: limbs from one fork carrying a spreading roof of leaves."""
    s, rng = Shape(), np.random.default_rng(520 + lod)
    at, radii = v3(0, 3.95, 0), v3(2.15, 0.95, 2.15)
    lobes = [(at + UP * 0.1, 0.95), (at + v3(0.1, 0.42, 0), 0.66)]
    shape = np.random.default_rng(521)
    for n, y, reach, r, turn in ((6, 0.12, 0.98, 0.64, 0.1), (9, -0.28, 1.56, 0.55, 0.5)):
        for k in range(n):
            a = 2 * math.pi * k / n + turn + (shape.random() - 0.5) * 0.25
            lobes.append((at + round_(a) * reach * (0.95 + 0.1 * shape.random()) + UP * (y + (shape.random() - 0.5) * 0.2), r * (0.9 + 0.2 * shape.random())))
    if lod == 0:
        tube(s, [v3(0, -1.4, 0), v3(0, 0.15, 0), v3(0.02, 0.9, 0.03), v3(0.05, 1.8, 0), v3(0, 2.5, 0), v3(0, 3.9, 0)], [0.32, 0.29, 0.235, 0.21, 0.17, 0.04], 8, "bark_oak", ao=(0.9, 0.4), moss=(0.5, -0.5), metres=1.5)
        for i, (c, r) in enumerate(lobes[2:]):
            start = v3(0.03, 1.75 + 0.06 * (i % 6) + (0.25 if i < 6 else 0), 0)
            tube(s, curve(start, start + (c - start) * v3(0.45, 0.62, 0.45), c + round_(i) * 0.05, 4), [0.085, 0.065, 0.04, 0.012], 4, "bark_oak", ao=(0.7, 0.35), sway=(0, 0.3), metres=1.1, wrap=0.6)
        crown(s, lobes, at, radii, 16, 0.86, ("leaf_a", "leaf_b"), rng, 0)
    else:
        tube(s, [v3(0, -1.4, 0), v3(0, 3.9, 0)], [0.27, 0.12], 5, "bark_oak", ao=(0.85, 0.4))
        crown(s, lobes, at, radii, 5, 1.25, ("leaf_a", "leaf_b"), rng, 1)
    low_ball(s, at, radii * 0.9)
    low_trunk(s, 0.22, 3.6, -1.4)
    return s


def birch(lod):
    """A slim white stem, thin upswept branches, and fine leaves hanging from them in a tall, open crown."""
    s, rng = Shape(), np.random.default_rng(540 + lod)
    at, radii = v3(0, 4.55, 0), v3(0.72, 1.5, 0.72)
    stem = [v3(0, -1.8, 0), v3(0, 0.0, 0), v3(0.03, 1.5, 0.02), v3(0, 3.0, 0.03), v3(0.03, 4.6, 0), v3(0, 5.9, 0)]
    if lod == 0:
        tube(s, stem, [0.095, 0.085, 0.075, 0.06, 0.035, 0.008], 7, "bark_birch", ao=(0.95, 0.6), sway=(0, 0.3), metres=1.7)
    else:
        tube(s, [stem[0], stem[3], stem[5]], [0.09, 0.06, 0.01], 4, "bark_birch", ao=(0.95, 0.6), metres=1.7)
    n = 22 if lod == 0 else 9
    for i in range(n):
        t = (i + 0.5) / n
        y = 3.15 + 2.6 * t
        a = i * 2.399963
        out = 0.62 * math.sin(math.pi * min(1, 0.22 + t * 0.78)) ** 0.8 * (0.85 + 0.25 * rng.random())
        start, end = v3(0, y - 0.25, 0), v3(0, y + 0.22 * (1 - t), 0) + round_(a) * out
        if lod == 0:
            tube(s, [start, (start + end) / 2 + UP * 0.06, end], [0.02, 0.013, 0.005], 3, "bark_birch", ao=(0.6, 0.5), sway=(0.2, 0.45), wrap=0.4)
        for k in range(5 if lod == 0 else 3):
            q = (0.35 + 0.65 * k / 4) if lod == 0 else 0.4 + 0.3 * k
            size = (0.60 if lod == 0 else 0.92) * (0.85 + 0.3 * rng.random()) * (1 - 0.35 * t)
            p = start + (end - start) * q + v3(rng.random() - 0.5, 0, rng.random() - 0.5) * 0.22 - UP * size * 0.30
            whole = norm((p - at) / radii)
            inside = np.linalg.norm((p - at) / radii)
            (leaf_card if lod == 0 and k % 2 else flat_card)(s, p, norm(round_(a + (rng.random() - 0.5) * 2.4) + UP * 0.3 * rng.random()), (rng.random() - 0.5) * 0.5, size, "leaf_birch",
                                                              norm(whole + UP * 0.5), 0.55 + 0.45 * smooth(0.2, 0.9, inside), 0.45 + 0.4 * q, rng.random())
    low_ball(s, at, radii * 0.85)
    low_trunk(s, 0.07, 4.2, -1.8)
    return s


def palm(lod):
    """A curving ringed stem and a crown of arching fronds."""
    s, rng = Shape(), np.random.default_rng(560)
    top = v3(0.5, 3.75, 0)
    stem = curve(v3(0, -0.3, 0), v3(0.02, 2.0, 0), top, 7 if lod == 0 else 4)
    radii = [0.17, 0.135, 0.12, 0.112, 0.106, 0.10, 0.09] if lod == 0 else [0.16, 0.12, 0.10, 0.09]
    tube(s, stem, radii, 8 if lod == 0 else 5, "bark_palm", ao=(0.9, 0.55), sway=(0, 0.25), metres=1.1)
    fronds, steps = (15, 5) if lod == 0 else (10, 2)
    for i in range(fronds):
        a = i * 2.399963
        up = 0.95 - 1.15 * (i / fronds)
        out = round_(a)
        across = np.cross(UP, out)
        long = 1.5 * (0.92 + 0.12 * rng.random())
        tip = top + out * long * (0.86 if up > 0.3 else 1.0) + UP * (up * 0.75 - 0.62)
        mid = top + out * long * 0.5 + UP * (up * 0.75 + 0.42)
        rows = []
        for j, p in enumerate(curve(top, mid, tip, steps + 1)):
            t = j / steps
            w = 0.27 * (0.55 + 0.45 * math.sin(math.pi * min(1, 0.2 + t)))
            rows.append([s.vert(p + across * side * w - UP * abs(side) * w * 0.42, UP + across * side * 0.5 + out * 0.35, cell_uv("frond", t, 0.5 + side * 0.5),
                                ((0.5 + 0.5 * t) * (0.8 + 0.2 * (up > 0)), 1, 0.3 + 0.6 * t, (i * 0.618) % 1)) for side in (-1, 0, 1)])
        for r, q in zip(rows, rows[1:]):
            for j in range(2):
                s.t += [(r[j], r[j + 1], q[j + 1]), (r[j], q[j + 1], q[j])]
        if i % 2 == 0:
            bow = (top + 2 * mid + tip) / 4
            low(s, [top, bow + across * 0.2, tip, bow - across * 0.2], [(0, 1, 2), (0, 2, 3)])
    low_trunk(s, 0.11, top[1], -0.3, (top[0], top[2]))
    return s


# ------------------------------------------------------------------ grass and reeds

def tuft(cell, width, height, cards, lean):
    """Cards leaning out from the middle, so a tuft shows from above as well as from the side."""
    s = Shape()
    for k in range(cards):
        a = math.pi * 2 * k / cards + 0.3
        out, right = round_(a), round_(a + math.pi / 2)
        ids = []
        for x, y in ((-1, 0), (1, 0), (1, 1), (-1, 1)):
            p = right * x * width / 2 + out * (0.05 + y * lean) + UP * (y * height - 0.09)
            # Lit as the ground is; a weak tint also marks it as no leaf of a crown (material.ts).
            ids.append(s.vert(p, UP + out * 0.25, cell_uv(cell, 0.5 + x * 0.5, 1 - y, 2), (0.72 + 0.28 * y, 0.5, y * 0.8, 0)))
        s.t += [(ids[0], ids[1], ids[2]), (ids[0], ids[2], ids[3])]
    return s


# ------------------------------------------------------------------ the rock

ROCK_AT, ROCK_R = v3(0, 0.35, 0), v3(0.85, 0.65, 0.7)


def rock(variant, lod):
    """A boulder broken along a dozen planes: a fine ball cut and roughened, then decimated, so the
    triangles lie along its edges; creased where it broke, moss on what faces up."""
    rng = np.random.default_rng(400 + variant)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=5, radius=1.0)
    planes = [(norm(d + (rng.random(3) - 0.5) * 0.7), 0.70 + 0.26 * rng.random()) for d in sphere(13 + variant * 2, variant * 1.3)]
    waves = [(norm(rng.random(3) - 0.5) * (3 + 7 * rng.random()), rng.random() * 6.28, 0.012 + 0.016 * rng.random()) for _ in range(9)]
    for v in bm.verts:
        d = v3(*v.co)
        r = min([1.0] + [h / (n @ d) for n, h in planes if n @ d > 0.05])
        r += sum(math.sin(w @ d + p) * a for w, p, a in waves)
        # A ledge where a slab came off.
        r -= 0.07 * smooth(0.02, 0.06, planes[0][0] @ d - 0.35) * (1 - smooth(0.5, 0.56, planes[2][0] @ d))
        v.co = d * r
    mesh = bpy.data.meshes.new("rock")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("rock", mesh)
    bpy.context.scene.collection.objects.link(obj)
    m = obj.modifiers.new("less", "DECIMATE")
    m.ratio = (300 if lod == 0 else 44) / len(mesh.polygons)
    done = obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    done.calc_loop_triangles()
    verts = np.array([v.co for v in done.vertices]) * ROCK_R * 1.12 + ROCK_AT
    tris = np.array([t.vertices for t in done.loop_triangles])
    bpy.data.objects.remove(obj)
    # Nothing is seen of what is well under the ground.
    tris = tris[verts[tris][:, :, 1].max(1) > -0.18]
    face = np.cross(verts[tris[:, 1]] - verts[tris[:, 0]], verts[tris[:, 2]] - verts[tris[:, 0]])
    unit = face / np.linalg.norm(face, axis=1, keepdims=True)
    s, seen = Shape(), {}
    at = [[] for _ in verts]
    for i, t in enumerate(tris):
        for v in t:
            at[v].append(i)
    crease = math.cos(math.radians(32))
    for i, t in enumerate(tris):
        axis = int(np.abs(unit[i]).argmax())
        ids = []
        for v in t:
            n = norm(sum(face[j] for j in at[v] if unit[j] @ unit[i] > crease))
            p = verts[v]
            a, b = [(p[2], p[1]), (p[0], p[2]), (p[0], p[1])][axis]
            uv = cell_uv("rock", 0.5 + a * 0.47 + 0.01 * axis, 0.5 - (b - (0 if axis == 1 else 0.35)) * 0.47)
            key = (int(v), axis, tuple(np.round(n, 2)))
            if key not in seen:
                ao = 0.66 + 0.34 * smooth(-0.1, 0.4, p[1])
                moss = smooth(0.25, 0.95, n[1]) * (0.75 + 0.25 * math.sin(p[0] * 5 + variant * 2) * math.cos(p[2] * 4))
                seen[key] = s.vert(p, n, uv, (ao, 0.35, 0, moss))
            ids.append(seen[key])
        s.t.append(tuple(ids))
    low_ball(s, ROCK_AT, ROCK_R * v3(0.95, 1.0, 0.95))
    return s


# ------------------------------------------------------------------ the far cards

def picture(shape, atlas, cell, axes, box):
    """The model as seen from far off along an axis: colour and coverage for its cell."""
    pos, nor, uv, flora, tris = shape.arrays()
    colour, cover = atlas
    _, _, w, h = paint.CELLS[cell]
    k = 3
    W, H = (w - 2 * INSET) * k, (h - 2 * INSET) * k
    right, up, view = axes
    (x0, x1), (y0, y1) = box
    sx, sy, sz = (pos @ right - x0) / (x1 - x0) * W, (y1 - pos @ up) / (y1 - y0) * H, pos @ view
    rgb, a, depth = np.zeros((H, W, 3)), np.zeros((H, W)), np.full((H, W), -1e9)
    for t in tris:
        X, Y = sx[t], sy[t]
        area = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0])
        if abs(area) < 1e-6:
            continue
        ax, bx, ay, by = max(0, int(X.min())), min(W, int(X.max()) + 2), max(0, int(Y.min())), min(H, int(Y.max()) + 2)
        if ax >= bx or ay >= by:
            continue
        gx, gy = np.meshgrid(np.arange(ax, bx) + 0.5, np.arange(ay, by) + 0.5)
        w1 = ((gx - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (gy - Y[0])) / area
        w2 = ((X[1] - X[0]) * (gy - Y[0]) - (gx - X[0]) * (Y[1] - Y[0])) / area
        w0 = 1 - w1 - w2
        z = w0 * sz[t[0]] + w1 * sz[t[1]] + w2 * sz[t[2]]
        u = w0 * uv[t[0], 0] + w1 * uv[t[1], 0] + w2 * uv[t[2], 0]
        v = w0 * uv[t[0], 1] + w1 * uv[t[1], 1] + w2 * uv[t[2], 1]
        m = (w0 >= 0) & (w1 >= 0) & (w2 >= 0) & (z > depth[ay:by, ax:bx])
        px, py = np.clip((u * paint.SIZE).astype(int), 0, paint.SIZE - 1), np.clip((v * paint.SIZE).astype(int), 0, paint.SIZE - 1)
        m &= cover[py, px] > 0.5
        ao = w0 * flora[t[0], 0] + w1 * flora[t[1], 0] + w2 * flora[t[2], 0]
        # Occlusion multiplies light, so it is taken in linear light and kept in the sRGB picture.
        rgb[ay:by, ax:bx][m] = (colour[py, px] * np.clip(ao, 0.05, 1)[..., None] ** (1 / 2.2))[m]
        a[ay:by, ax:bx][m] = 1
        depth[ay:by, ax:bx][m] = z[m]
    c = paint.Cell(w, h)
    pad = INSET * paint.SS
    c.rgb[pad:-pad, pad:-pad], c.a[pad:-pad, pad:-pad] = rgb, a
    return c.done()


def far(side, top, half, height, level, foot=0.0):
    """Two crossed pictures from the side and one from above, for the view from the air."""
    s = Shape()
    for k in range(2):
        right = round_(math.pi / 2 - k * math.pi / 2)
        ids = [s.vert(right * x * half + UP * (y * height + foot), right * x * 0.8 + UP * (0.35 + 0.5 * y) + round_(-k * math.pi / 2) * 0.35, cell_uv(side, 0.5 + x * 0.5, 1 - y), (1, 1, 0, 0.5))
               for x, y in ((-1, 0), (1, 0), (1, 1), (-1, 1))]
        s.t += [(ids[0], ids[1], ids[2]), (ids[0], ids[2], ids[3])]
    # Only the middle of the one from above, so its rim does not stick out seen from the side.
    ids = [s.vert(v3(x * half * 0.74, level, z * half * 0.74), v3(x * 0.4, 1, z * 0.4), cell_uv(top, 0.5 + x * 0.37, 0.5 + z * 0.37), (1, 1, 0, 0.5)) for x, z in ((-1, 1), (1, 1), (1, -1), (-1, -1))]
    s.t += [(ids[0], ids[1], ids[2]), (ids[0], ids[2], ids[3])]
    return s


# ------------------------------------------------------------------ all of it

def webp(name, pixels, quality):
    """Encoded by Blender; `pixels` h×w×3 or 4, y down."""
    h, w = pixels.shape[:2]
    alpha = pixels.shape[2] == 4
    img = bpy.data.images.new(name, w, h, alpha=alpha)
    img.colorspace_settings.name = "Non-Color"
    img.alpha_mode = "CHANNEL_PACKED"
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :pixels.shape[2]] = pixels[::-1]
    img.pixels.foreach_set(rgba.ravel())
    img.file_format = "WEBP"
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, f"{name}.webp")
        img.save(filepath=path, quality=quality)
        with open(path, "rb") as f:
            return f.read()


def main():
    size = paint.SIZE
    colour, cover = np.full((size, size, 3), 0.35), np.zeros((size, size))
    normal = np.zeros((size, size, 3))
    normal[..., 2] = 1

    def put(name, cell):
        x, y, w, h = paint.CELLS[name]
        colour[y:y + h, x:x + w], cover[y:y + h, x:x + w], normal[y:y + h, x:x + w] = cell

    for name, cell in paint.paint().items():
        put(name, cell)

    shapes = {}
    for v in range(2):
        for kind, make in (("pine", pine), ("oak", oak), ("rock", rock)):
            shapes[f"{kind}_{'ab'[v]}_near"] = make(v, 0)
            if v == 0:
                shapes[f"{kind}_mid"] = make(v, 1)
    for lod, name in ((0, "near"), (1, "mid")):
        for kind, make in (("broadleaf", broadleaf), ("birch", birch), ("shade", shade), ("palm", palm)):
            shapes[f"{kind}_{name}"] = make(lod)
    shapes["grass"], shapes["reeds"] = tuft("grass", 0.95, 0.52, 3, 0.20), tuft("reeds", 0.85, 1.35, 3, 0.16)
    X, Z = v3(1, 0, 0), v3(0, 0, 1)
    for kind, half, tall, level in (("pine", 1.75, PINE_TOP + 0.05, 1.9), ("oak", 2.55, 6.3, 4.5)):
        near = shapes[f"{kind}_a_near"]
        put(f"{kind}_side", picture(near, (colour, cover), f"{kind}_side", (X, UP, Z), ((-half, half), (0, tall))))
        put(f"{kind}_top", picture(near, (colour, cover), f"{kind}_top", (X, -Z, UP), ((-half, half), (-half, half))))
        shapes[f"{kind}_far"] = far(f"{kind}_side", f"{kind}_top", half, tall, level)

    # Never quite clear: WebP throws away the colour under a fully clear pixel, and edges would go dark.
    rgba = np.dstack([colour, 0.02 + 0.98 * cover])
    half_normal = normal.reshape(size // 2, 2, size // 2, 2, 3).mean((1, 3))
    half_normal /= np.linalg.norm(half_normal, axis=2, keepdims=True)
    images = webp("flora_colour", rgba, 82), webp("flora_normal", half_normal * 0.5 + 0.5, 82)
    if arg("--atlas"):
        os.makedirs(arg("--atlas"), exist_ok=True)
        for name, data in zip(("colour", "normal"), images):
            with open(os.path.join(arg("--atlas"), f"{name}.webp"), "wb") as f:
                f.write(data)
    meshes = []
    for name, s in shapes.items():
        pos, nor, uv, flora, tris = s.arrays()
        # Its size, for whoever sets it by a crown's reach, its lowest leaves and its top (the garden).
        leafy = np.unique(tris) if not (flora[:, 1] > 0.9).any() else np.flatnonzero(flora[:, 1] > 0.9)
        seen = np.unique(tris)
        fit = {"crown": float(np.hypot(pos[leafy, 0], pos[leafy, 2]).max()), "base": float(pos[leafy, 1].min()), "top": float(pos[seen, 1].max()), "shade": len(s.shade)}
        meshes.append((name, pos, nor, uv, flora, np.concatenate([tris, np.array(s.shade, dtype=int).reshape(-1, 3)]), {k: round(v, 4) for k, v in fit.items()}))
        print(f"flora: {name}: {len(tris)} triangles, {len(pos)} vertices, {fit}")
    glb.write(OUT, meshes, *images, {})
    print(f"flora: wrote {OUT} ({os.path.getsize(OUT)} bytes; colour {len(images[0])}, normal {len(images[1])})")


main()
