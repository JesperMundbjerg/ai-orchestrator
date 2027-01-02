# What lies and lives round the trench (scripts/blender/thedeep.py): the whale's bones, anchors, a chain's link, the
# smoking chimneys, tube worms, crabs, boulders and the squid's crag; and the anglerfish, the viperfish, the lanternfish,
# the squid and the whale. Each about its own middle, x ahead, y up, z to the right, metres. Animals are smooth unions of
# ellipsoids and cones (cervid_sdf.py), thinned to what their distance needs; fins are thin sheets with rays.
import math

import bmesh
import bpy
import numpy as np

import cervid_sdf as sdf
from thedeep_mesh import Mesh, curve, lerp, norm, rot, smooth, v3
from thedeep_ship import anchor, stuff, wood

RNG = np.random.default_rng(404)


def Ell(c, r, k=0.03, sub=False):
    """An ellipsoid in the deep's axes (cervid_sdf has x across and z ahead)."""
    return sdf.Ell((c[2], c[1], c[0]), (r[2], r[1], r[0]), k, sub)


def Cone(a, b, ra, rb, k=0.03, sx=1.0, sub=False):
    return sdf.Cone((a[2], a[1], a[0]), (b[2], b[1], b[0]), ra, rb, k, sx, sub)


def grow(m, prims, voxel, target, tint, stuffed=(0, 0, 0, 1), rough=None, both=True):
    """The prims' smooth union into `m`: about `target` triangles, coloured by tint(points, normals)."""
    prims = sdf.mirror(prims) if both else prims
    v, q = sdf.mesh(prims, voxel)
    if rough is not None:
        v = v + rough(v)
    me = bpy.data.meshes.new("grown")
    me.from_pydata(v.tolist(), [], q.tolist())
    b = bmesh.new()
    b.from_mesh(me)
    bmesh.ops.triangulate(b, faces=b.faces[:])
    b.to_mesh(me)
    b.free()
    o = bpy.data.objects.new("grown", me)
    bpy.context.scene.collection.objects.link(o)
    d = o.modifiers.new("thin", "DECIMATE")
    d.ratio = min(1, target / len(me.polygons))
    d.use_symmetry = False
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    p = np.array([x.co[:] for x in e.vertices])
    n = np.array([x.normal[:] for x in e.vertices])
    t = np.array([f.vertices[:] for f in e.polygons])
    bpy.data.objects.remove(o)
    p, n = p[:, ::-1], n[:, ::-1]
    f = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    if np.sum(f * n[t[:, 0]]) < 0:
        t = t[:, ::-1]
    s = stuffed(p, n) if callable(stuffed) else stuffed
    m.add(p, n, t, None, tint(p, n) if callable(tint) else tint, s)


def fin(m, root, rays, tint, edge=None, st=(0, 0, 0, 1), thick=0.0):
    """A fin: rays (each a list of points) from a root, joined by skin; both sides drawn."""
    R = np.array([curve(r, 4) for r in rays])
    T = np.asarray(tint, float)
    shade = np.linspace(1, 1.35 if edge is None else edge, 5)[None, :, None] * np.where(np.arange(len(R)) % 2, 1.0, 0.72)[:, None, None]
    for o in (1, -1):
        n = np.cross(R[-1, 2] - R[0, 2], R[0, -1] - R[0, 0]) * o
        m.grid(R + norm(n) * thick * o, np.zeros((*R.shape[:2], 2)), T * shade * np.ones_like(R), st, out=n)


def lump(v, size, amount, seed=0):
    """Rocky unevenness: a few waves of different lengths, as an offset along each axis."""
    r = np.random.default_rng(seed)
    out = np.zeros_like(v)
    for o in range(5):
        k = 2 * math.pi / (size / 1.9 ** o)
        for _ in range(3):
            d, ph = norm(r.normal(size=3)), r.uniform(0, 7)
            out += norm(r.normal(size=3)) * (amount / 1.75 ** o) * np.sin(v @ d * k + ph)[:, None]
    return out


# --- Bones, iron, stone

def bones():
    """A great whale's skeleton, 19 m, settled in the sand: skull and jaws ahead, the back's long row, the ribs over it."""
    m = Mesh()
    c = lambda d=0.0: np.array((0.55, 0.52, 0.44)) * (1 + RNG.uniform(-0.08, 0.08) - d)
    st = stuff(growth=0.34)
    line = lambda x: v3(x, 1.55 + 0.45 * math.sin((x + 9) / 15 * math.pi) - 0.02 * max(0, -x - 3) ** 1.7, 0.25 * math.sin(x * 0.45))
    for i, x in enumerate(np.arange(4.6, -9.6, -0.46)):
        o, k = line(x), 1 - 0.055 * max(0, -x - 1)
        if k < 0.3:
            k = 0.3
        t = norm(line(x - 0.1) - line(x + 0.1))
        r = 0.27 * k
        m.lathe([(0, -0.17 * k), (r * 0.9, -0.17 * k), (r, -0.13 * k), (r * 0.78, 0), (r, 0.13 * k), (r * 0.9, 0.17 * k), (0, 0.17 * k)], 7, o, t, c(), st)
        if x > -7.5 and RNG.random() > 0.07:
            up = norm(v3(-0.3, 1, 0.1 * math.sin(i)))
            m.beam([o + up * r * 0.7, o + up * (r + 0.35 * k), o + up * (r + 0.78 * k)], t, np.array([0.2, 0.26, 0.3]) * k, 0.09 * k, c(0.03), st)
            for s in (-1, 1):
                d = norm(v3(-0.25, -0.12, s))
                m.beam([o + d * r * 0.7, o + d * (r + 0.3 * k), o + d * (r + 0.62 * k)], v3(0, 1, 0), np.array([0.2, 0.17, 0.24]) * k, 0.08 * k, c(0.03), st)
    for i in range(13):
        x = 4.3 - i * 0.56
        o, u = line(x), i / 12
        size = 2.25 * math.sin(math.pi * (0.24 + 0.62 * u)) + 0.5
        for s in (-1, 1):
            if (i, s) in ((3, 1), (8, -1)):  # fallen, on the sand
                P = curve([[x - 0.5, 0.12, s * 2.2], [x + 0.3, 0.2, s * 3.1], [x + 1.4, 0.1, s * 3.6]], 9)
            else:
                P = curve([o + v3(0, 0.05, s * 0.2), o + v3(-0.15, 0.3 * size * 0.35, s * size * 0.52), o + v3(-0.35, -0.45, s * size * 0.92), o + v3(-0.5, -1.25, s * size * 0.86), o + v3(-0.55, -2.1, s * size * 0.62)], 10)
            if i % 5 == 4 and s > 0:
                P = P[:7]  # broken short
            t = np.linspace(0, 1, len(P))
            m.tube(P, 0.085 + 0.05 * np.sin(math.pi * np.clip(t * 1.1, 0, 1)), 6, c(0.02), st, squash=0.62, hint=(1, 0, 0))
    # Shoulder blades and the hand's bones.
    for s in (-1, 1):
        b = v3(3.6, 0.75, s * 1.75)
        fin(m, b, [[b, b + v3(-0.5 + 0.28 * i, 0.9 + 0.12 * math.sin(i), s * 0.12)] for i in range(5)], c(), st=st, thick=0.05, edge=1)
        m.tube([[3.7, 0.5, s * 1.95], [3.75, 0.3, s * 2.25], [3.75, 0.17, s * 2.5]], [0.15, 0.09, 0.14], 7, c(), st)
        for z in (-0.09, 0.1):
            m.tube([[3.78 + z, 0.15, s * 2.62], [3.8 + z * 1.6, 0.13, s * 3.25]], [0.08, 0.06], 6, c(), st)
        for f in range(4):  # the fingers, spread, some joints strayed
            a = -0.42 + 0.3 * f
            d, q, L = v3(math.sin(a), 0, s * math.cos(a)), v3(3.68 + 0.1 * f, 0.1, s * 3.42), 0.36
            for j in range(6 if f in (1, 2) else 4):
                e = d + v3(RNG.normal(0, 0.1), 0, RNG.normal(0, 0.1))
                m.tube([q, q + e * L * 0.5, q + e * L], [0.06 - 0.006 * j, 0.034 - 0.003 * j, 0.055 - 0.006 * j], 5, c(), st)
                q = q + d * (L + 0.05) + v3(RNG.normal(0, 0.03), 0, 0)
                L *= 0.84
    # The skull: a broad brain case, the long arched beak, and the jaws bowed wide.
    sk = []
    sk += [Ell((5.9, 1.35, 0), (0.95, 0.72, 0.95), 0.2), Ell((6.4, 1.15, 0.85), (0.5, 0.34, 0.5), 0.2), Ell((6.45, 1.2, 1.15), (0.28, 0.26, 0.2), 0.08, True)]
    for a, b, r0, r1 in (((6.5, 1.45, 0.34), (8.4, 1.75, 0.3), 0.34, 0.26), ((8.4, 1.75, 0.3), (10.4, 1.35, 0.17), 0.26, 0.16), ((10.4, 1.35, 0.17), (11.4, 0.85, 0.07), 0.16, 0.08)):
        sk.append(Cone(a, b, r0, r1, 0.12))
    sk.append(Cone((6.7, 1.75, 0), (8.6, 2.0, 0), 0.14, 0.07, 0.1, sub=True))
    grow(m, sk, 0.075, 2600, lambda p, n: np.array((0.55, 0.52, 0.44)) * (0.92 + 0.12 * np.sin(p[:, :1] * 9 + p[:, 2:] * 7)), st)
    for s in (-1, 1):
        m.tube(curve([[5.9, 0.55, s * 1.0], [7.6, 0.3, s * 1.75], [9.6, 0.25, s * 1.5], [11.2, 0.3, s * 0.45]], 14), np.interp(np.linspace(0, 1, 15), [0, 0.12, 0.5, 1], [0.2, 0.26, 0.2, 0.1]), 8, c(0.03), st, squash=0.7)
    return {"bones": m}


def iron():
    """A fallen anchor and gun, a pile of shot, loose planks, one link of chain."""
    out = {}
    a = Mesh()
    anchor(a, v3(0, 0, 0), np.eye(3), 1.15)
    out["anchor"] = a
    from thedeep_ship import Part
    p = Part(False)
    p.wood = Mesh()
    p.cannon((0, -0.02, 0), 0.0, 0, 0.5, False, 0.06)
    for i, (x, y, z) in enumerate([(0, 0, 0), (0.25, 0, 0.02), (0.12, 0, 0.23), (0.13, 0.2, 0.09), (0.5, 0, 0.3), (-0.35, 0, 0.4), (0.75, 0, -0.2)]):
        h = np.linspace(-math.pi / 2, math.pi / 2, 6)
        p.wood.lathe([(0.125 * math.cos(q), 0.125 * math.sin(q)) for q in h], 8, (x - 1.2, 0.1 + y, z + 1.0), tint=(0.2, 0.19, 0.19), stuff=stuff(1, 0, 0.5, 0))
    out["gun"] = p.wood
    b = Mesh()
    r = np.random.default_rng(12)
    for i in range(13):
        L, yaw = r.uniform(1.8, 5.2), r.uniform(-0.6, 0.6) + (1.4 if i % 4 == 0 else 0)
        c, d = v3(r.uniform(-2, 2), 0.05 + 0.1 * (i // 3) + r.uniform(0, 0.05), r.uniform(-1.3, 1.3)), v3(math.cos(yaw), r.uniform(-0.05, 0.1), math.sin(yaw))
        t = np.linspace(-0.5, 0.5, 4)[:, None]
        b.beam(c + d * L * t + v3(0, 0.1, 0) * (t * 2) ** 2, v3(0, 1, r.uniform(-0.3, 0.3)), 0.5, 0.11, wood(0.04), stuff(growth=0.65), (i * 1.7, i), lip=0.02)
    for i in range(2):
        b.beam(curve([[-1.5 + i * 2.2, -0.2, 1.4], [-1.2 + i * 2.2, 1.4, 1.9], [-1.3 + i * 2.4, 2.9, 1.5]], 7), v3(0.1, 0, 1), 0.34, 0.4, wood(0.1), stuff(growth=0.6))
    p2 = Part(False)
    p2.wood = b
    p2.barrel(v3(2.4, 0.4, 0.8), v3(1, 0.1, 0.5), 0.46, 1.2)
    out["planks"] = b
    l = Mesh()
    h = np.linspace(0, 2 * math.pi, 11)
    q = np.stack([np.sign(np.cos(h)) * 0.14 + 0.2 * np.cos(h), 0.19 * np.sin(h), 0 * h], -1)
    q = np.concatenate([q[:-1], q[:1]])
    l.tube(q, 0.065, 4, (0.24, 0.17, 0.13), stuff(1, 0, 0.5, 0), hint=(0, 0, 1), caps=False)
    l.tube([[0, -0.17, 0], [0, 0.17, 0]], 0.05, 3, (0.24, 0.17, 0.13), stuff(1, 0, 0.5, 0), caps=False)
    out["link"] = l
    return out


def rocks():
    out = {}
    for i, (s, seed) in enumerate((((1.5, 0.95, 1.1), 3), ((1.0, 1.25, 0.9), 8), ((2.2, 0.8, 1.3), 15))):
        m = Mesh()
        grow(m, [Ell((0, 0.25, 0), s, 0.1), Ell((s[0] * 0.5, 0.1, s[2] * 0.4), np.array(s) * 0.6, 0.15), Ell((-s[0] * 0.4, 0.3, -s[2] * 0.3), np.array(s) * 0.55, 0.15)], 0.09, 520, (0.5,) * 3, rough=lambda v, k=seed: lump(v, 2.2, 0.16, k), both=False)
        out[f"rock{i}"] = m
    # The squid's crag: two leaning slabs and a brow, a gap between.
    m = Mesh()
    pr = [Cone((-0.5, -2.5, -3.4), (0.3, 4.2, -2.3), 2.0, 1.35, 0.5), Cone((-0.3, -2.5, 3.5), (-0.2, 3.4, 2.5), 2.2, 1.25, 0.5), Cone((-1.2, 4.1, -2.6), (-1.0, 3.9, 2.8), 1.5, 1.3, 0.8), Ell((1.4, -2.2, -3.9), (1.7, 1.3, 1.5), 0.4), Ell((1.6, -2.4, 3.6), (1.5, 1.1, 1.3), 0.4)]
    grow(m, pr, 0.19, 4200, (0.5,) * 3, rough=lambda v: lump(v, 4.5, 0.42, 21), both=False)
    out["crag"] = m
    return out


def vents():
    """Chimneys: knobbed spires grown together, open at the top. Stuff x is how hot, y how pale the crust."""
    out = {}
    for i, (tall, seed) in enumerate(((7.2, 1), (5.0, 2), (4.2, 3), (2.8, 4))):
        r = np.random.default_rng(seed)
        m, pr = Mesh(), []
        spires = [(0, 0, tall, 0.95)] + [(r.uniform(0.6, 1.25) * math.cos(a), r.uniform(0.6, 1.25) * math.sin(a), tall * r.uniform(0.3, 0.72), r.uniform(0.5, 0.75)) for a in r.uniform(0, 6.3, 3 if i < 3 else 1)]
        for x, z, h, w in spires:
            lean = r.normal(0, 0.05, 2)
            k = max(3, int(h / 0.85))
            last = v3(x, -0.6, z)
            for j in range(k):
                u = (j + 1) / k
                q = v3(x + lean[0] * h * u + 0.16 * math.sin(u * 7 + seed), h * u, z + lean[1] * h * u + 0.16 * math.cos(u * 6 + seed))
                w0, w1 = w * (1 - 0.72 * (j / k) ** 0.7), w * (1 - 0.72 * u ** 0.7)
                pr.append(Cone(last, q, w0, w1, 0.12))
                if j and r.random() < 0.75:  # ledges, like stacked plates
                    a = r.uniform(0, 6.3)
                    pr.append(Ell(q + v3(math.cos(a), 0, math.sin(a)) * w1 * 0.55, (w1 * 0.95, 0.13, w1 * 0.95), 0.12))
                last = q
            pr.append(Cone(last - v3(0, 0.35, 0), last + v3(0, 0.6, 0), w * 0.16, w * 0.2, 0.03, sub=True))
        for a in r.uniform(0, 6.3, 5):
            d = r.uniform(0.9, 1.7)
            pr.append(Ell((d * math.cos(a), -0.1, d * math.sin(a)), (r.uniform(0.4, 0.8), r.uniform(0.3, 0.6), r.uniform(0.4, 0.8)), 0.25))
        tops = np.array([(s[0], s[2], s[1]) for s in spires])

        def heat(p, n, tops=tops, tall=tall):
            low = 1 - smooth(p[:, 1], 0.1, tall * 0.42)
            near = np.zeros(len(p))
            for x, h, z in tops:
                near = np.maximum(near, (1 - smooth(np.abs(p[:, 1] - h), 0.1, 0.5)) * (1 - smooth(np.hypot(p[:, 0] - x, p[:, 2] - z), 0.25, 0.9)))
            return np.stack([np.maximum(low * 0.85, near), smooth(p[:, 1], tall * 0.3, tall), 0 * low, 0 * low], -1)
        grow(m, pr, 0.07, [3200, 2400, 2000, 1100][i], (0.5,) * 3, heat, lambda v, k=seed: lump(v, 0.9, 0.055, k), both=False)
        out[f"vent{i}"] = m
    return out


def worms():
    """A clump of giant tube worms: white tubes, blood-red plumes; clams at their feet. Stuff x: how far up, for the sway."""
    m, r = Mesh(), np.random.default_rng(6)
    for i in range(14):
        a, d = r.uniform(0, 6.3), 0.62 * math.sqrt(r.random())
        h, lean = r.uniform(0.55, 1.7) * (1.15 - d * 0.6), 0.34 * d
        b = v3(d * math.cos(a), -0.08, d * math.sin(a))
        P = curve([b, b + v3(math.cos(a) * lean * 0.3, h * 0.5, math.sin(a) * lean * 0.3) + r.normal(0, 0.05, 3), b + v3(math.cos(a) * lean, h, math.sin(a) * lean)], 5)
        w = r.uniform(0.032, 0.05)
        m.tube(P[::2] if len(P) > 6 else P, np.linspace(w * 0.95, w * 1.35, 6), 4, np.linspace(0.16, 0.42, 6)[:, None] * np.array((0.95, 0.92, 0.82)), (0, 0, 0, 1), caps=False)
        d3 = norm(P[-1] - P[-2])
        e = P[-1]
        red = np.array((0.3, 0.014, 0.01)) * r.uniform(0.75, 1.25)
        L, b2 = r.uniform(0.3, 0.5), r.normal(0, 0.05, 3)
        m.tube([e - d3 * 0.02, e + d3 * L * 0.2, e + d3 * L * 0.5 + b2 * 0.5, e + d3 * L * 0.8 + b2, e + d3 * L + b2 * 1.6], [w * 1.0, w * 1.7, w * 2.1, w * 1.3, 0.0], 6, np.array([red * 0.35, red * 0.8, red, red * 1.3, red * 2.0]), (0, 0, 0, 1), caps=False, squash=0.5)
    # How far up each point is, for the sway.
    for p, s in zip(m.p, m.stuff):
        s[:, 0] = np.clip(p[:, 1] / 1.9, 0, 1) ** 2
    for i in range(9):
        a, d = r.uniform(0, 6.3), r.uniform(0.5, 1.15)
        k = r.uniform(0.09, 0.16)
        m.frame = (rot((0, 1, 0), r.uniform(0, 6)) @ rot((1, 0, 0), r.uniform(-0.6, 0.6)), v3(d * math.cos(a), 0.03, d * math.sin(a)), k)
        for s in (-1, 1):
            m.lathe([(0, 0.42), (0.7, 0.3), (1, 0.0)], 7, (0, 0, 0.05 * s), (0, 0.15, s), (0.33, 0.32, 0.27), (0, 0, 0, 1))
        m.frame = None
    return {"worms": m}


def crab():
    """A pale vent crab, 30 cm over the shell. Stuff x: the leg's own phase, y: how far out on a leg."""
    m = Mesh()
    pale = np.array((0.34, 0.31, 0.26))
    grow(m, [Ell((0, 0.13, 0), (0.12, 0.06, 0.155), 0.03), Ell((0.07, 0.12, 0), (0.06, 0.045, 0.1), 0.03), Ell((-0.06, 0.12, 0), (0.06, 0.05, 0.1), 0.03)], 0.012, 150, lambda p, n: pale * (0.85 + 0.25 * n[:, 1:2]), (0, 0, 0, 1))
    for s in (-1, 1):
        for i in range(4):
            a = lerp(0.75, -0.95, i / 3)
            d = v3(math.sin(a) * 0.9, 0, s * math.cos(a) if abs(a) < 1.5 else 0)
            b = v3(0.05 - 0.045 * i, 0.12, s * 0.12)
            k0 = len(m.p)
            m.tube([b, b + d * 0.13 + v3(0, 0.09, 0), b + d * 0.27 + v3(0, 0.0, 0), b + d * 0.35 + v3(0, -0.12, 0)], [0.02, 0.017, 0.013, 0.003], 4, pale * 0.95, (0, 0, 0, 1), caps=False)
            m.stuff[k0][:, 0] = ((i + (s > 0) * 0.5) % 2) / 2 + 0.01
            m.stuff[k0][:, 1] = np.clip(np.linalg.norm(m.p[k0] - b, axis=1) / 0.37, 0, 1)
        m.tube([[0.08, 0.12, s * 0.1], [0.17, 0.14, s * 0.19], [0.25, 0.11, s * 0.13]], [0.018, 0.02, 0.03], 6, pale, (0, 0, 0, 1))
        for o in (-1, 1):
            m.tube([[0.25, 0.11, s * 0.13 + o * 0.012], [0.3, 0.11, s * 0.12 + o * 0.035], [0.35, 0.11, s * 0.1 + o * 0.01]], [0.02, 0.016, 0.002], 5, pale * 1.1, (0, 0, 0, 1))
        m.tube([[0.11, 0.15, s * 0.04], [0.135, 0.19, s * 0.045]], [0.006, 0.01], 4, (0.1, 0.06, 0.05), (0, 0, 0, 1))
    return {"crab": m}


# --- Animals. Stuff for skins: x how much of the swimming stroke a point takes, y own light, z wet gleam (eyes, teeth), w 1.

def stroke(m, head, tail):
    for p, s in zip(m.p, m.stuff):
        s[:, 0] = smooth(p[:, 0], head, tail)


def angler():
    """The anglerfish, 2.3 m: a great gape full of needles, a small blind eye, and the lure on its rod. Its own light is the lure's."""
    m = Mesh()
    dark = np.array((0.05, 0.032, 0.028))

    def skin(p, n):
        blot = np.sin(p[:, 0] * 11 + np.sin(p[:, 1] * 9) * 2) * np.sin(p[:, 1] * 13 + p[:, 2] * 8)
        inside = smooth(p[:, 0], 0.25, 0.55) * (np.abs(p[:, 1] + 0.1) < 0.26) * (np.abs(p[:, 2]) < 0.34) * (n[:, 0] > -0.3) * (np.linalg.norm(p - v3(0.5, -0.1, 0), axis=1) < 0.5)
        c = dark * (0.95 + 0.3 * blot[:, None] + 0.25 * n[:, 1:2])
        return lerp(c, np.array((0.11, 0.014, 0.012)), inside[:, None] * 0.8)
    pr = [Ell((0.0, 0.05, 0), (0.78, 0.6, 0.48), 0.1), Cone((-0.3, 0.02, 0), (-1.1, 0.02, 0), 0.42, 0.1, 0.18, 0.8), Ell((0.42, 0.34, 0), (0.42, 0.27, 0.4), 0.12),
          Cone((0.1, -0.42, 0.24), (0.86, -0.36, 0.17), 0.14, 0.09, 0.1), Cone((0.86, -0.36, 0.17), (0.94, -0.33, 0.0), 0.09, 0.09, 0.05), Ell((0.35, -0.42, 0), (0.5, 0.14, 0.26), 0.1),
          Cone((0.45, 0.24, 0.3), (0.86, 0.16, 0.12), 0.12, 0.09, 0.08), Ell((0.6, -0.1, 0), (0.55, 0.25, 0.33), 0.06, True), Ell((0.5, 0.42, 0.31), (0.11, 0.1, 0.08), 0.05), Ell((0.02, -0.02, 0.45), (0.2, 0.18, 0.09), 0.1)]
    grow(m, pr, 0.026, 3600, skin)
    r = np.random.default_rng(3)
    for s in (-1, 1):
        for up in (0, 1):
            for i in range(11):
                a = i / 10
                root = (v3(0.9 - 0.62 * a ** 1.4, -0.31 - 0.03 * a, s * (0.03 + 0.28 * a ** 0.6)) if not up else v3(0.87 - 0.5 * a ** 1.3, 0.1 + 0.05 * a, s * (0.03 + 0.34 * a ** 0.6)))
                long = r.uniform(0.09, 0.3) * (1 - 0.45 * a)
                tip = root + v3(-0.25, 1 if not up else -1, -0.12 * s) * long
                m.tube([root, lerp(root, tip, 0.5) + v3(0.02, 0, 0), tip], [0.02, 0.013, 0.0], 4, (0.4, 0.4, 0.33), (0, 0.04, 0.6, 1), caps=False)
        h = np.linspace(-math.pi / 2, math.pi / 2, 6)
        m.lathe([(0.058 * math.cos(q), 0.058 * math.sin(q)) for q in h], 9, (0.545, 0.45, s * 0.345), (0.3, 0.1, s), (0.16, 0.19, 0.15), (0, 0.06, 1, 1))
        b = v3(-0.12, -0.12, s * 0.46)
        fin(m, b, [[b + v3(0, -0.05 + 0.03 * i, 0), b + v3(-0.2 - 0.02 * i, -0.18 + 0.09 * i, s * 0.16), b + v3(-0.38 - 0.02 * i, -0.26 + 0.14 * i, s * 0.24)] for i in range(6)], dark * 1.2)
    fin(m, None, [[[-1.02, 0.1 - 0.035 * i, 0], [-1.3, 0.24 - 0.075 * i, 0], [-1.62 + 0.03 * abs(i - 3.5), 0.42 - 0.12 * i, 0]] for i in range(8)], dark * 1.3, 1.5)
    fin(m, None, [[[-0.35 - 0.08 * i, 0.5 - 0.07 * i, 0], [-0.5 - 0.09 * i, 0.72 - 0.09 * i, 0], [-0.68 - 0.1 * i, 0.86 - 0.1 * i, 0]] for i in range(7)], dark * 1.3, 1.5)
    fin(m, None, [[[-0.5 - 0.08 * i, -0.36 + 0.05 * i, 0], [-0.62 - 0.09 * i, -0.52 + 0.06 * i, 0], [-0.8 - 0.09 * i, -0.6 + 0.07 * i, 0]] for i in range(5)], dark * 1.3, 1.5)
    for i in range(16):  # skin tags and prickles
        a = r.uniform(-1, 1), r.uniform(0, 6.3)
        q = v3(-0.1 + 0.7 * a[0], 0.05 + 0.56 * math.sqrt(1 - a[0] ** 2 * 0.8) * math.sin(a[1]), 0.45 * math.sqrt(1 - a[0] ** 2 * 0.8) * math.cos(a[1]))
        d = norm(q * (0.3, 1, 1))
        m.tube([q - d * 0.02, q + d * 0.07], [0.015, 0], 4, dark * 1.5, (0, 0, 0, 1), caps=False)
    rod = curve([[0.42, 0.58, 0], [0.55, 1.0, 0], [0.95, 1.22, 0], [1.32, 1.02, 0], [1.4, 0.86, 0]], 14)
    m.tube(rod, np.linspace(0.032, 0.012, 15), 6, dark * 1.3, (0, 0, 0, 1), caps=False)
    L = v3(1.4, 0.78, 0)
    h = np.linspace(-math.pi / 2, math.pi / 2, 8)
    m.lathe([(0.085 * math.cos(q), 0.1 * math.sin(q)) for q in h], 11, L, tint=(0.75, 1.0, 0.85), stuff=(0, 1, 0, 1))
    for i in range(6):
        a = i / 6 * 6.28
        d = v3(math.cos(a) * 0.5, -1, math.sin(a) * 0.5)
        m.tube([L + d * 0.07, L + d * 0.17 + v3(0.02, 0, 0), L + d * 0.26], [0.012, 0.008, 0.0], 4, (0.5, 0.8, 0.7), (0, 0.5, 0, 1), caps=False)
    stroke(m, -0.1, -1.5)
    return {"angler": m}


def viper():
    """A viperfish, 1.1 m: thin, fanged, a row of small lights along its belly."""
    m = Mesh()
    c = np.array((0.1, 0.13, 0.15))
    grow(m, [Cone((0.4, 0, 0), (0.0, 0.02, 0), 0.07, 0.085, 0.05, 0.7), Cone((0, 0.02, 0), (-0.62, 0, 0), 0.085, 0.018, 0.05, 0.7), Ell((0.45, 0.03, 0), (0.1, 0.06, 0.05), 0.03), Cone((0.38, -0.06, 0), (0.56, -0.09, 0), 0.03, 0.018, 0.02)], 0.011, 700, lambda p, n: c * (1 + 0.8 * np.clip(-n[:, 1:2], 0, 1)))
    for s in (-1, 1):
        h = np.linspace(-math.pi / 2, math.pi / 2, 5)
        m.lathe([(0.026 * math.cos(q), 0.026 * math.sin(q)) for q in h], 7, (0.45, 0.045, s * 0.045), (0, 0, s), (0.5, 0.8, 0.8), (0, 0.35, 1, 1))
        for i in range(4):
            m.tube([[0.54 - 0.035 * i, -0.08, s * 0.02], [0.55 - 0.035 * i, 0.0 - 0.01 * i, s * 0.024]], [0.006, 0], 3, (0.8, 0.85, 0.8), (0, 0.1, 1, 1), caps=False)
        for i in range(13):
            x = 0.34 - 0.07 * i
            y = -0.075 * math.sqrt(max(0.05, 1 - ((x - 0.05) / 0.72) ** 2))
            m.lathe([(0, 0.012), (0.011, 0), (0, -0.012)], 5, (x, y, s * 0.032), (0, 0, s), (0.35, 0.75, 1.0), (0, 1, 0, 1))
    fin(m, None, [[[-0.58, 0.02 - 0.008 * i, 0], [-0.68, 0.06 - 0.024 * i, 0], [-0.8 + 0.02 * abs(i - 2.5), 0.11 - 0.044 * i, 0]] for i in range(6)], c * 1.3)
    fin(m, None, [[[0.2 - 0.03 * i, 0.08, 0], [0.16 - 0.04 * i, 0.15, 0], [0.1 - 0.05 * i, 0.2 - 0.02 * i, 0]] for i in range(5)], c * 1.3)
    m.tube(curve([[0.2, 0.08, 0], [0.24, 0.28, 0], [0.42, 0.34, 0], [0.5, 0.27, 0]], 8), 0.004, 3, c * 1.5, (0, 0, 0, 1), caps=False)
    m.lathe([(0, 0.014), (0.014, 0), (0, -0.014)], 6, (0.5, 0.265, 0), tint=(0.5, 0.85, 1.0), stuff=(0, 1, 0, 1))
    stroke(m, 0.35, -0.75)
    return {"viper": m}


def lantern():
    """A lanternfish, 14 cm, for a shoal: few faces, a big eye and a line of lights."""
    m = Mesh()
    c = np.array((0.22, 0.27, 0.3))
    x = np.array([0.075, 0.055, 0.02, -0.02, -0.05, -0.065])
    m.tube(np.stack([x, 0 * x, 0 * x], -1), [0.0, 0.014, 0.019, 0.015, 0.006, 0.0035], 6, c, (0, 0, 0.3, 1), squash=0.55, hint=(0, 0, 1), caps=False)
    for o in (1, -1):
        m.add([[-0.062, 0, 0], [-0.088, 0.02, 0], [-0.08, 0, 0], [-0.088, -0.02, 0]], [[0, 0, o]] * 4, [[0, 1, 2], [0, 2, 3]] if o < 0 else [[0, 2, 1], [0, 3, 2]], None, c * 1.2, (0, 0, 0, 1))
    for s in (-1, 1):
        m.lathe([(0, 0.004), (0.0065, 0)], 5, (0.058, 0.004, s * 0.007), (0, 0, s), (0.5, 0.7, 0.75), (0, 0.3, 1, 1))
        for i in range(4):
            m.lathe([(0, 0.002), (0.0032, 0)], 4, (0.035 - 0.022 * i, -0.011 + 0.002 * i, s * 0.008), (0, -0.4, s), (0.35, 0.85, 1.0), (0, 1, 0, 1))
    stroke(m, 0.04, -0.085)
    return {"lantern": m}


def whale():
    """A humpback, 15 m: made to be read against faint light, and to bear being lit by a torch from below."""
    m = Mesh()

    def skin(p, n):
        pale = smooth(-n[:, 1], 0.15, 0.7) * smooth(p[:, 0], -2.5, 1.0)
        groove = 1 - 0.5 * (np.abs(np.sin(p[:, 2] * 13)) < 0.3) * pale
        return lerp(np.array((0.13, 0.17, 0.21)), np.array((0.42, 0.46, 0.46)), pale[:, None] * 0.85) * groove[:, None]
    pr = [Ell((1.6, 0, 0), (4.6, 1.55, 1.5), 0.5), Cone((0.5, 0.1, 0), (-4.6, 0.15, 0), 1.35, 0.42, 0.6), Cone((-4.6, 0.15, 0), (-6.9, 0.1, 0), 0.42, 0.16, 0.3, 0.6), Cone((3.5, 0.25, 0), (7.0, 0.25, 0), 1.05, 0.42, 0.5, 1.15),
          Ell((4.0, -0.75, 0), (2.7, 0.75, 0.95), 0.4), Cone((-1.9, 1.15, 0), (-2.7, 1.45, 0), 0.34, 0.08, 0.3, 0.5), Cone((3.1, -0.55, 1.3), (1.6, -1.2, 3.4), 0.42, 0.3, 0.2), Cone((1.6, -1.2, 3.4), (0.2, -1.55, 5.0), 0.3, 0.1, 0.15)]
    grow(m, pr, 0.13, 3000, skin)
    for s in (-1, 1):
        for o in (1, -1):
            P = np.array([[[-6.5, 0.1, 0], [-7.3, 0.1, 0]], [[-6.75, 0.12, s * 0.9], [-7.55, 0.1, s * 0.8]], [[-7.2, 0.14, s * 1.8], [-7.8, 0.12, s * 1.75]], [[-7.85, 0.16, s * 2.5], [-8.05, 0.16, s * 2.5]]])
            m.grid(P + v3(0, 0.05 * o, 0), np.zeros((4, 2, 2)), (0.15, 0.18, 0.21), (0, 0, 0, 1), out=(0, o, 0))
        h = np.linspace(-math.pi / 2, math.pi / 2, 5)
        m.lathe([(0.1 * math.cos(q), 0.1 * math.sin(q)) for q in h], 7, (4.3, -0.15, s * 1.18), (0, 0, s), (0.06, 0.06, 0.06), (0, 0, 1, 1))
        r = np.random.default_rng(9)
        for i in range(9):  # knobs on the jaw and barnacles
            q = v3(r.uniform(4.5, 7.0), 0, s * 0.4)
            m.lathe([(0, 0.07), (0.07, 0.03), (0.1, 0)], 5, (q[0], 0.62 - 0.1 * (q[0] - 4.5), s * r.uniform(0.2, 0.62)), (0, 1, 0.3 * s), (0.4, 0.41, 0.4), (0, 0, 0, 1))
    stroke(m, 2.5, -7.5)
    return {"whale": m}


def squid():
    """The giant in the cleft, lying across it: its long body behind the one stone, the side of its head with the great
    lidded eye in the gap, and its arms reaching out round the other and down over the floor. Stuff x: how far out on an arm."""
    m = Mesh()
    red = np.array((0.034, 0.0125, 0.011))

    def skin(p, n):
        # Dark rust above, paler and worn in streaks along the body, as their thin skin flakes.
        q = np.sin(p[:, 2] * 2.3 + 3 * np.sin(p[:, 1] * 4.1 + p[:, 0])) * np.sin(p[:, 1] * 13 + 2.2 * np.sin(p[:, 2] * 3.1) + p[:, 0] * 5)
        worn = smooth(q, 0.45, 0.95)[:, None]
        return (red * (0.75 + 0.35 * n[:, 1:2])) * (1 - 0.65 * worn) + np.array((0.06, 0.046, 0.04)) * 0.65 * worn
    grow(m, [Cone((-0.25, 0.3, -0.75), (-0.7, 0.7, -2.4), 0.78, 0.95, 0.2), Cone((-0.7, 0.7, -2.4), (-1.3, 1.3, -5.6), 0.95, 0.2, 0.3),
             Ell((-0.1, 0.2, 0.0), (0.6, 0.58, 0.95), 0.22), Ell((0.0, 0.08, 0.85), (0.5, 0.5, 0.5), 0.3),
             Ell((0.34, 0.27, -0.05), (0.3, 0.44, 0.5), 0.12)], 0.065, 3000, skin, both=False)
    # The eye lies flush in its socket, a heavy lid over its upper third; nearly all of it is pupil.
    eye, d = v3(0.34, 0.27, -0.05), norm(v3(0.97, 0.03, 0.14))
    cap = lambda q, r=0.385: (r * math.sin(q), r * math.cos(q))
    m.lathe([cap(q) for q in np.radians([86, 74, 64, 56, 51])], 24, eye, d, (0.03, 0.022, 0.011), (0, 0.03, 0.35, 1))
    m.lathe([cap(q) for q in np.radians([51, 36, 19])] + [(0, 0.385)], 24, eye, d, (0.004, 0.004, 0.006), (0, 0, 0.5, 1))
    R = np.stack([d, norm(np.cross(np.cross(d, (0, 1, 0)), d)), norm(np.cross(d, (0, 1, 0)))], 1)
    for lo, hi, out in ((0.66, 1.3, 0.05), (-1.35, -0.92, 0.04)):  # the lids: an upper and a lower fold
        th, ph = np.meshgrid(np.linspace(lo, hi, 5), np.linspace(-1.25, 1.25, 11), indexing="ij")
        th = th - 0.3 * ph ** 2 * np.sign(lo)
        n = np.stack([np.cos(th) * np.cos(ph), np.sin(th), np.cos(th) * np.sin(ph)], -1)
        m.grid(eye + n @ R.T * (0.39 + out), np.zeros((5, 11, 2)), red * 1.1 * np.ones((5, 11, 1)), (0, 0, 0.15, 1), out=n @ R.T)
    arms = [[(0.1, 0.0, 1.0), (0.9, -0.5, 1.5), (2.3, -1.3, 1.9), (4.2, -2.35, 1.6), (6.0, -2.3, 2.0), (6.7, -1.6, 2.6)],
            [(0.2, -0.15, 0.9), (1.0, -1.1, 0.8), (2.6, -2.1, 0.3), (5.2, -2.6, 0.6), (7.4, -2.5, -0.2), (8.1, -2.0, -1.0)],
            [(0.2, -0.25, 0.8), (0.75, -0.75, 0.0), (1.4, -1.5, -0.9), (3.0, -2.4, -1.7), (5.0, -2.45, -1.5), (5.9, -1.9, -2.4)],
            [(0.1, 0.35, 0.9), (0.9, 0.9, 1.5), (2.2, 1.3, 2.5), (3.2, 2.2, 2.5), (3.0, 3.3, 2.9), (2.4, 3.6, 3.5)],
            [(0.15, -0.2, 0.9), (1.2, -0.9, 1.3), (2.6, -2.1, 1.1), (3.6, -2.5, 2.7), (2.8, -2.3, 4.0), (1.9, -1.9, 4.3)],
            [(0.0, 0.5, 0.75), (0.5, 1.0, 0.55), (0.9, 1.75, -0.2), (1.2, 2.3, -1.1), (2.3, 2.0, -2.1), (3.0, 1.1, -2.6)]]
    for k, a in enumerate(arms):
        P = curve(a, 30)
        t = np.linspace(0, 1, 31)
        r = 0.23 * (1 - t) ** 0.8 + 0.018
        i0 = len(m.p)
        m.tube(P, r, 9, red * (1.05 + 0.25 * np.sin(t * 40))[:, None], (0, 0, 0.2, 1), caps=False)
        al = norm(np.gradient(P, axis=0))
        side = norm(np.cross(al, v3(0, 1, 0)))
        under = norm(np.cross(al, side))
        under = under * np.sign(under[:, 1:2] + 1e-6) * (1 if k in (3, 4) else 1)
        for j in np.arange(2.5, 27, 1.05):
            c = lambda q: np.array([np.interp(j, np.arange(31), q[:, x]) for x in range(3)])
            rr = float(np.interp(j, np.arange(31), r))
            for s in (-1, 1):
                n = norm(c(under) * 0.55 + c(side) * s * 0.8)
                m.lathe([(rr * 0.2, 0), (rr * 0.26, rr * 0.14), (0.0, rr * 0.06)], 6, c(P) + n * rr * 0.93, n, (0.05, 0.034, 0.03), (0, 0, 0.1, 1))
        for p, s in zip(m.p[i0:], m.stuff[i0:]):
            j = np.argmin(np.linalg.norm(p[:, None] - P[None], axis=2), axis=1)
            s[:, 0] = t[j]
    return {"squid": m}


def everything():
    out = {}
    for f in (bones, iron, rocks, vents, worms, crab, angler, viper, lantern, whale, squid):
        out.update(f())
    return out
