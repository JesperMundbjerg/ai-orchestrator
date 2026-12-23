# The garden's low plants as meshes, each in a unit space: its foot at the origin, a unit tall and a
# unit across (radius 0.5), to be scaled to the size planting.ts gives it. Few triangles: the leaves
# are cards cut out by the atlas (garden_leaves.py). Normals are bent outwards and up, so a plant
# is lit as one soft thing and not as a pack of cards.
import math

import numpy as np

import garden_leaves as leaves

SIZE = 1024


def v3(x, y, z):
    return np.array([x, y, z], dtype=float)


def norm(v):
    n = np.linalg.norm(v)
    return v / n if n > 1e-9 else v3(0, 1, 0)


class Plant:
    def __init__(self):
        self.verts, self.uvs, self.normals, self.faces = [], [], [], []

    def vert(self, p, uv, n):
        self.verts.append(tuple(float(x) for x in p))
        self.uvs.append(uv)
        self.normals.append(tuple(float(x) for x in norm(np.asarray(n, dtype=float))))
        return len(self.verts) - 1

    def tris(self):
        return sum(len(f) - 2 for f in self.faces)


def spot(name, u, v, inset=2):
    """A point in a painted place, u across and v down it, kept off its very edge."""
    x, y, w, h = leaves.PLACES[name]
    return ((x + inset + (w - 2 * inset) * u) / SIZE, (y + inset + (h - 2 * inset) * v) / SIZE)


def strip(p, name, line, widths, sides, normals):
    """A card along a line of points, from the painting's bottom to its top."""
    rows = []
    n = len(line) - 1
    for i, at in enumerate(line):
        v = 1 - i / n
        rows.append([p.vert(at - sides[i] * widths[i] / 2, spot(name, 0, v), normals[i]), p.vert(at + sides[i] * widths[i] / 2, spot(name, 1, v), normals[i])])
    for a, b in zip(rows[:-1], rows[1:]):
        p.faces.append((a[0], a[1], b[1], b[0]))


def card(p, name, middle, across, up, n):
    ids = [p.vert(middle + across * (sx / 2) + up * (sy / 2), spot(name, (sx + 1) / 2, (1 - sy) / 2), n + 0.35 * (across * sx + up * sy))
           for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    p.faces.append(tuple(ids))


def fern(rng):
    """Fronds rising from one crown and arching over, a few young ones steep in the middle."""
    p = Plant()
    for k in range(9):
        inner = k >= 7
        a = k * 2.39996 + rng.uniform(-0.15, 0.15)
        reach, top = (0.24, 0.98) if inner else (rng.uniform(0.42, 0.5), rng.uniform(0.62, 0.88))
        droop = 0.05 if inner else rng.uniform(0.34, 0.5)
        out, side = v3(math.sin(a), 0, math.cos(a)), v3(math.cos(a), 0, -math.sin(a))
        line = [out * (0.02 + reach * (t ** 1.15)) + v3(0, top * (1 - (1 - t) ** 2.1) - droop * t ** 3, 0) for t in np.linspace(0, 1, 5)]
        ups = [norm(np.cross(side, line[min(i + 1, 4)] - line[max(i - 1, 0)])) for i in range(5)]
        ups = [u if u[1] > 0 else -u for u in ups]
        roll = rng.uniform(-0.3, 0.3)
        sides = [norm(side + u * roll) for u in ups]
        strip(p, "frond", line, [0.3 if not inner else 0.22] * 5, sides, [u + v3(0, 0.5, 0) for u in ups])
    return p


def dome(p, name, c, r, h, tilt, around=7, n_up=0.6):
    """A shallow cap showing a painting made from straight above."""
    axis = norm(tilt)
    x = norm(np.cross(v3(0, 0, 1), axis) if abs(axis[2]) < 0.9 else np.cross(v3(0, 1, 0), axis))
    z = np.cross(x, axis)
    top = p.vert(c + axis * h, spot(name, 0.5, 0.5), axis)
    rings = []
    for share, fall in ((0.6, 0.72), (1.0, 0.0)):
        ring = []
        for k in range(around):
            a = k / around * 2 * math.pi
            d = x * math.cos(a) + z * math.sin(a)
            ring.append(p.vert(c + d * r * share + axis * h * fall, spot(name, 0.5 + 0.5 * share * math.cos(a), 0.5 + 0.5 * share * math.sin(a)), d * share + axis * n_up))
        rings.append(ring)
    for k in range(around):
        q = (k + 1) % around
        p.faces += [(top, rings[0][q], rings[0][k]), (rings[0][k], rings[0][q], rings[1][q], rings[1][k])]


def hydrangea(rng):
    """A rounded bush of leafy branch ends turned outwards, mopheads over its top and shoulders."""
    p = Plant()
    for ring, (n, polar) in enumerate(((1, 0.0), (6, 0.62), (9, 1.12), (9, 1.52))):
        for k in range(n):
            a = (k + 0.5 * (ring % 2) + rng.uniform(-0.15, 0.15)) / n * 2 * math.pi
            th = polar + rng.uniform(-0.08, 0.08)
            d = v3(math.sin(th) * math.sin(a), math.cos(th), math.sin(th) * math.cos(a))
            middle = v3(d[0] * 0.36, 0.42 + d[1] * 0.4 - (0.12 if ring == 3 else 0), d[2] * 0.36)
            face = norm(d + v3(0, 0.35, 0) + rng.uniform(-0.22, 0.22, 3))
            across = norm(np.cross(face, v3(math.sin(a + 2), 0.2, math.cos(a + 2))))
            size = rng.uniform(0.46, 0.56)
            card(p, "hydrangea-sprig", middle, across * size, np.cross(across, face) * size, d + v3(0, 0.45, 0))
    for k in range(8):
        a, th = k * 2.39996 + 0.4, 0.15 + 0.13 * k
        d = v3(math.sin(th) * math.sin(a), math.cos(th), math.sin(th) * math.cos(a))
        dome(p, "hydrangea-head", v3(d[0] * 0.4, 0.4 + d[1] * 0.46, d[2] * 0.4), rng.uniform(0.12, 0.155), 0.1, d + v3(0, 0.3, 0))
    return p


def stalk(p, a, b, r):
    """A thin stem in the green of a leaf: a sliver turned to be seen from most sides."""
    uv = spot("coneflower-leaves", 0.5, 0.55)
    side = norm(np.cross(b - a, v3(a[2] + 0.01, 0, -a[0]) + v3(0.3, 0, 0.2))) * r
    n = v3(a[0], 0.6, a[2])
    p.faces.append(tuple(p.vert(at, uv, n) for at in (a - side, a + side, b + side, b - side)))


def cone_bloom(p, c, r, tilt, around=7):
    """A coneflower's head: the cone standing up, the rays falling away round it."""
    axis = norm(tilt)
    x = norm(np.cross(axis, v3(0, 0, 1)))
    z = np.cross(x, axis)
    top = p.vert(c + axis * r * 0.52, spot("coneflower", 0.5, 0.5), axis)
    rings = []
    for share, rise in ((0.33, 0.12), (1.0, -0.34)):
        rings.append([p.vert(c + (x * math.cos(a) + z * math.sin(a)) * r * share + axis * r * rise, spot("coneflower", 0.5 + 0.5 * share * math.cos(a), 0.5 + 0.5 * share * math.sin(a)),
                             (x * math.cos(a) + z * math.sin(a)) * 0.5 + axis) for a in np.linspace(0, 2 * math.pi, around, endpoint=False)])
    for k in range(around):
        q = (k + 1) % around
        p.faces += [(top, rings[0][q], rings[0][k]), (rings[0][k], rings[0][q], rings[1][q], rings[1][k])]


def coneflowers(rng):
    """A clump: leaves round the foot, five flowers over them at their own heights."""
    p = Plant()
    for k in range(7):
        a = k * 2.39996
        out, side = v3(math.sin(a), 0, math.cos(a)), v3(math.cos(a), 0, -math.sin(a))
        h, lean = rng.uniform(0.42, 0.62), rng.uniform(0.16, 0.34)
        line = [out * 0.03, out * (0.05 + lean * 0.45) + v3(0, h * 0.62, 0), out * (0.08 + lean) + v3(0, h, 0)]
        strip(p, "coneflower-leaves", line, [0.42] * 3, [side] * 3, [out * 0.7 + v3(0, 0.8, 0)] * 3)
    for k in range(5):
        a = k * 2.39996 + 1
        d = 0.08 + 0.075 * k
        out = v3(math.sin(a), 0, math.cos(a))
        head = out * d + v3(0, 0.93 - 0.075 * k, 0)
        stalk(p, out * 0.05, head, 0.012)
        cone_bloom(p, head, 0.155, v3(0, 1, 0) + out * 0.35 + rng.uniform(-0.12, 0.12, 3))
    return p


def bush(rng, name, rings, size):
    """A close, rounded bush of small-leaved branch ends."""
    p = Plant()
    for ring, (n, polar) in enumerate(rings):
        for k in range(n):
            a = (k + 0.5 * (ring % 2) + rng.uniform(-0.15, 0.15)) / n * 2 * math.pi
            d = v3(math.sin(polar) * math.sin(a), math.cos(polar), math.sin(polar) * math.cos(a))
            face = norm(d + v3(0, 0.15, 0) + rng.uniform(-0.2, 0.2, 3))
            across = norm(np.cross(face, v3(math.sin(a + 2), 0.2, math.cos(a + 2))))
            w = size * rng.uniform(0.92, 1.1)
            card(p, name, v3(d[0] * 0.35, max(0.2, 0.46 + d[1] * 0.42), d[2] * 0.35), across * w, np.cross(across, face) * w, d + v3(0, 0.4, 0))
    return p


def boxwood(rng):
    return bush(rng, "boxwood-sprig", ((1, 0.0), (6, 0.6), (9, 1.1), (9, 1.6)), 0.52)


def copper(rng):
    return bush(rng, "copper-sprig", ((1, 0.0), (6, 0.55), (9, 1.0), (10, 1.5)), 0.46)


def upright(p, name, n, reach, tall, width, foot=0.03, turn=0.0, bends=1):
    """Cards standing round a foot, leaning outwards."""
    for k in range(n):
        a = k * 2.39996 + turn
        out, side = v3(math.sin(a), 0, math.cos(a)), v3(math.cos(a), 0, -math.sin(a))
        h = tall * (1 - 0.12 * (k % 3))
        line = [out * (foot + reach * t ** 1.6) + v3(0, h * t, 0) for t in np.linspace(0, 1, bends + 1)]
        strip(p, name, line, [width] * (bends + 1), [side] * (bends + 1), [out * 0.6 + v3(0, 0.9, 0)] * (bends + 1))


def feathergrass(rng):
    p = Plant()
    upright(p, "grass", 6, 0.3, 0.78, 0.5, bends=2)
    upright(p, "plume", 5, 0.26, 1.0, 0.17, foot=0.05, turn=1.0, bends=2)
    return p


def fescue(rng):
    p = Plant()
    upright(p, "grass", 9, 0.42, 0.9, 0.62, bends=2)
    return p


def bulrushes(rng):
    p = Plant()
    upright(p, "reed", 7, 0.24, 0.92, 0.46, foot=0.08, bends=2)
    for k in range(3):
        a = k * 2.2 + 0.5
        foot, top = v3(math.sin(a) * 0.12, 0, math.cos(a) * 0.12), v3(math.sin(a) * 0.24, 0.98 - 0.07 * k, math.cos(a) * 0.24)
        stalk(p, foot, top, 0.014)
        rows = []
        for h, r in ((0.72, 0.03), (0.75, 0.05), (0.9, 0.05), (0.93, 0.015)):
            c = foot + (top - foot) * (h / (0.98 - 0.07 * k) - 0.02)
            rows.append([p.vert(c + r * v3(math.sin(q * 1.2566), 0, math.cos(q * 1.2566)), spot("bulrush", q / 5, 1 - (h - 0.72) / 0.21), v3(math.sin(q * 1.2566), 0.2, math.cos(q * 1.2566))) for q in range(5)])
        for lo, hi in zip(rows[:-1], rows[1:]):
            for q in range(5):
                p.faces.append((lo[q], lo[(q + 1) % 5], hi[(q + 1) % 5], hi[q]))
    return p


def lavenders(rng):
    p = Plant()
    upright(p, "lavender-leaves", 6, 0.28, 0.6, 0.55)
    upright(p, "lavender", 13, 0.32, 1.0, 0.17, foot=0.06, turn=0.7)
    return p


def foxgloves(rng):
    p = Plant()
    upright(p, "coneflower-leaves", 6, 0.36, 0.34, 0.42, turn=0.4)
    for k in range(3):
        a = k * 2.2
        c, h = v3(math.sin(a) * 0.17, 0, math.cos(a) * 0.17), 1.0 - 0.14 * k
        for q in range(2):
            side = v3(math.cos(a + q * 1.57), 0, -math.sin(a + q * 1.57))
            front = v3(side[2], 0.5, -side[0])
            strip(p, "foxglove", [c, c * 1.2 + v3(0, h, 0)], [0.36, 0.36], [side, side], [front, front])
    return p


def bloom(p, name, c, r, tilt, rise, around=6):
    """An open flower: its painting on a shallow cup."""
    axis = norm(tilt)
    x = norm(np.cross(axis, v3(0, 0, 1)))
    z = np.cross(x, axis)
    mid = p.vert(c, spot(name, 0.5, 0.5), axis)
    rim = [p.vert(c + (x * math.cos(a) + z * math.sin(a)) * r * 1.08 + axis * r * rise, spot(name, 0.5 + 0.54 * math.cos(a), 0.5 + 0.54 * math.sin(a), 6), axis + (x * math.cos(a) + z * math.sin(a)) * 0.35)
           for a in np.linspace(0, 2 * math.pi, around, endpoint=False)]
    for k in range(around):
        p.faces.append((mid, rim[(k + 1) % around], rim[k]))


def blooming(rng, name, n, r, rise, leafy, lean):
    p = Plant()
    upright(p, "herb", 6, 0.3, leafy, 0.5)
    for k in range(n):
        a = k * 2.39996 + 1
        out = v3(math.sin(a), 0, math.cos(a))
        head = out * (0.08 + 0.32 * math.sqrt(k / n)) + v3(0, 0.96 - 0.4 * (k % 3) / 3 - 0.02 * k, 0)
        stalk(p, out * 0.05, head, 0.008)
        bloom(p, name, head, r, v3(0, 1, 0) + out * lean + rng.uniform(-0.15, 0.15, 3), rise)
    return p


def poppies(rng):
    return blooming(rng, "poppy", 6, 0.15, 0.4, 0.5, 0.45)


def daisies(rng):
    return blooming(rng, "daisy", 8, 0.1, 0.05, 0.45, 0.4)


def mat(name):
    """Ground cover: its painting on a low cushion, highest in the middle, its rim on the ground."""
    p = Plant()
    around = 8
    mid = p.vert(v3(0, 1, 0), spot(name, 0.5, 0.5), v3(0, 1, 0))
    rings = [[p.vert(v3(math.cos(a) * r, h, math.sin(a) * r), spot(name, 0.5 + math.cos(a) * r, 0.5 + math.sin(a) * r), v3(math.cos(a) * r, 1, math.sin(a) * r)) for a in np.linspace(0, 2 * math.pi, around, endpoint=False)]
             for r, h in ((0.3, 0.9), (0.5, 0.0))]
    for k in range(around):
        q = (k + 1) % around
        p.faces += [(mid, rings[0][q], rings[0][k]), (rings[0][k], rings[0][q], rings[1][q], rings[1][k])]
    return p


def lily(rng, flower):
    """A pad flat on the water (a unit across; heights here are widths too), some with a flower open on them."""
    p = Plant()
    ids = [p.vert(v3(sx * 0.5, 0, sz * 0.5), spot("lily-pad", (sx + 1) / 2, (sz + 1) / 2), v3(sx * 0.1, 1, sz * 0.1)) for sx, sz in ((-1, -1), (-1, 1), (1, 1), (1, -1))]
    p.faces.append(tuple(ids))
    for ring, (n, open_, length) in enumerate(((8, 0.95, 0.24), (6, 0.45, 0.2)) if flower else ()):
        for k in range(n):
            a = (k + ring * 0.5) / n * 2 * math.pi
            out, side = v3(math.sin(a), 0, math.cos(a)), v3(math.cos(a), 0, -math.sin(a))
            c = v3(0.06, 0.02, -0.05)
            strip(p, "lily-petal", [c, c + (out * math.sin(open_) + v3(0, math.cos(open_), 0)) * length], [0.13, 0.13], [side, side], [v3(0, 1, 0) + out * 0.3] * 2)
    return p


PLANTS = {
    "boxwood": boxwood, "copper": copper, "feathergrass": feathergrass, "fescue": fescue, "bulrush": bulrushes, "lavender": lavenders, "foxglove": foxgloves, "poppy": poppies, "daisy": daisies,
    "thyme": lambda rng: mat("thyme-mat"), "clover": lambda rng: mat("clover-mat"), "lily": lambda rng: lily(rng, False), "lilyflower": lambda rng: lily(rng, True),
    "fern": fern, "hydrangea": hydrangea, "coneflower": coneflowers,
}


def build(mesh, mat):
    for i, (name, make) in enumerate(PLANTS.items()):
        p = make(np.random.default_rng(0x9EA + i))
        ob = mesh(name, p.verts, p.uvs, p.faces, mat)
        ob.data.normals_split_custom_set_from_vertices([(n[0], -n[2], n[1]) for n in p.normals])
        print(f"garden: {name} {p.tris()} triangles")
