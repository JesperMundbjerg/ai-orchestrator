# The guardians of Atlantis (scripts/blender/atlantis.py), the faces of the city: sea people sixteen metres tall, carved
# as a signed distance in numpy, meshed by surface nets and thinned by Blender, with the fine carving kept in the
# normals. Each stands robed in pleats under a mantle of scales, long-bearded, calm, a scallop crest over the brow, one
# hand on a trident, the other holding a lamp to the breast. Its front is towards -z.
import math

import bpy
import numpy as np

from atlantis_build import TAU, curve, unit
from atlantis_town import GILT

BASE = 2.2


def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def smax(a, b, k):
    return -smin(-a, -b, k)


def capsule(p, a, b, r0, r1):
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    t = np.clip(((p - a) @ d) / (d @ d), 0, 1)
    return np.linalg.norm(p - a - t[..., None] * d, axis=-1) - (r0 + (r1 - r0) * t)


def egg(p, c, r):
    """An ellipsoid, near enough."""
    q = (p - np.asarray(c, float)) / np.asarray(r, float)
    k0 = np.linalg.norm(q, axis=-1)
    k1 = np.linalg.norm(q / np.asarray(r, float), axis=-1)
    return np.where(k1 < 1e-6, -min(r), k0 * (k0 - 1) / np.maximum(k1, 1e-6))


def step(t, a, b):
    t = np.clip((t - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def body(p, queen=False):
    """Robe, belt, chest, mantle and arms: everything below the neck. Metres, the feet at y 0."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    a = np.arctan2(x, -z)
    # The robe: an oval that narrows to the belt at 7.1 and swells to the chest.
    ys = [0, 0.4, 3.0, 5.5, 7.0, 7.6, 9.0, 10.2, 11.0, 11.5]
    wx = np.interp(y, ys, [2.05, 1.98, 1.66, 1.5, 1.3, 1.34, 1.72, 1.95, 1.7, 0.9])
    wz = np.interp(y, ys, [1.75, 1.66, 1.36, 1.22, 0.98, 1.0, 1.2, 1.24, 1.0, 0.6])
    r = np.hypot(x / wx, z / wz)
    d = (r - 1) * np.minimum(wx, wz)
    # Pleats: deep at the hem, closing at the belt; gathered over the left knee, which comes forward.
    below = step(y, 7.0, 5.6)
    pleat = np.abs(np.sin(a * 13 + 0.5 * np.sin(y * 0.55) + 0.25 * np.sin(a * 3)))
    d += (0.5 - pleat) * 0.2 * below * (0.45 + 0.55 * step(y, 6.5, 1.0))
    knee = egg(p, (-0.62, 4.4, -0.78), (0.62, 2.3, 0.72))
    d = smin(d, knee + (0.5 - pleat) * 0.06, 0.7)
    d = np.maximum(d, -y)
    # Toes under the hem.
    for s in (-1, 1):
        for k in range(4):
            d = smin(d, capsule(p, (s * 0.62 + (k - 1.5) * 0.19, 0.16, -1.5), (s * 0.66 + (k - 1.5) * 0.22, 0.13, -2.08 + 0.07 * abs(k - 1)), 0.16, 0.11), 0.06)
    # The belt, its clasp a shell, two ends hanging.
    belt = np.maximum((r - 1) * np.minimum(wx, wz) - 0.13, np.abs(y - 7.15) - 0.26)
    belt += 0.035 * np.cos(a * 34) * (np.abs(y - 7.15) < 0.17)
    d = smin(d, belt, 0.05)
    clasp = egg(p, (0, 7.15, -1.12), (0.42, 0.42, 0.2)) + 0.03 * np.cos(np.arctan2(x, y - 6.8) * 14)
    d = np.minimum(d, clasp)
    for s in (-0.22, 0.24):
        d = smin(d, capsule(p, (s, 6.9, -1.12), (s * 1.7, 4.4 + s, -1.42), 0.13, 0.19) + 0.02 * np.cos(y * 9), 0.05)
    # Chest under the robe's folds, drawn across from the right shoulder.
    fold = np.abs(np.sin((x * 0.62 + y * 1.0) * 3.4 + 0.4 * np.sin(x * 2)))
    d += (0.5 - fold) * 0.2 * step(y, 7.5, 8.2) * step(z, 0.3, -0.5)
    # Shoulders.
    for s in (-1, 1):
        d = smin(d, egg(p, (s * 1.72, 10.45, 0.05), (0.78, 0.7, 0.74)), 0.45)
    # The mantle of scales: over the shoulders and down the back, its hem free.
    back = step(z, -0.5, 0.35)
    reach = np.where(z > 0, 1.0, step(y, 8.9, 9.8))
    mx, mz = wx + 0.2 + 0.22 * step(y, 9, 2), wz + 0.24 + 0.3 * step(y, 9, 2)
    m = (np.hypot(x / mx, z / mz) - 1) * np.minimum(mx, mz)
    m = smin(m, egg(p, (-1.74, 10.5, 0.08), (0.92, 0.82, 0.9)), 0.3)
    m = smin(m, egg(p, (1.74, 10.5, 0.08), (0.92, 0.82, 0.9)), 0.3)
    row = y / 0.5
    c = a * 6.0 + 0.5 * (np.floor(row) % 2)
    fy, fx = row - np.floor(row), c - np.floor(c) - 0.5
    lip = np.clip((fy - 0.55 + 1.9 * fx * fx), 0, 1)
    m += 0.13 * lip - 0.05
    m = smax(m, 0.9 - y + 0.12 * np.sin(a * 9), 0.1)
    m = smax(m, -(z + 0.32 + (10.2 - y) * 0.03) - (2.4 * step(y, 9.9, 10.8) if queen else 2.4 * step(y + 0.9 * np.abs(x) / 1.9, 9.7, 11.0)), 0.12)
    m = smax(m, y - 11.15, 0.2)
    d = smin(d, m, 0.06)
    # A collar of beads.
    ring = np.hypot(np.hypot(x / 1.12, (z + 0.06) / 0.92) - 1, (y - 10.98 - 0.34 * step(z, -0.9, 0.7)) / 1.0) - 0.15
    d = smin(d, ring + 0.035 * np.cos(a * 30), 0.05)
    # The right arm reaches out to the trident; the left lies over the breast with the lamp.
    for path, radii in (
        (((1.95, 10.3, -0.1), (2.55, 8.4, -0.35), (2.62, 7.9, -1.0), (2.5, 8.35, -1.78)), (0.6, 0.47, 0.42, 0.3)),
        (((-1.95, 10.3, -0.1), (-2.5, 8.5, -0.35), (-2.15, 8.0, -1.0), (-0.75, 8.75, -1.62)), (0.6, 0.47, 0.42, 0.28)),
    ):
        arm = None
        for k in range(3):
            q = capsule(p, path[k], path[k + 1], radii[k], radii[k + 1])
            arm = q if arm is None else smin(arm, q, 0.25)
        # Sleeve folds over the upper arm, a bracelet at the wrist.
        arm += 0.045 * np.sin(y * 7 + x * 3) * step(y, 8.0, 8.8)
        d = smin(d, arm, 0.22)
        w0, w1 = np.array(path[2]), np.array(path[3])
        w = w0 + (w1 - w0) * 0.72
        n = (w1 - w0) / np.linalg.norm(w1 - w0)
        t = (p - w) @ n
        rr = np.linalg.norm(p - w - t[..., None] * n, axis=-1)
        d = np.minimum(d, np.hypot(rr - 0.36, t * 0.8) - 0.1)
    # The right hand closed round the staff (x 2.5, z -2.05).
    d = smin(d, egg(p, (2.46, 8.5, -1.86), (0.3, 0.42, 0.28)), 0.15)
    for k in range(4):
        y0 = 8.8 - k * 0.2
        f = capsule(p, (2.72, y0, -1.9), (2.72, y0 - 0.02, -2.24), 0.115, 0.11)
        f = smin(f, capsule(p, (2.72, y0 - 0.02, -2.24), (2.36, y0 - 0.03, -2.3), 0.11, 0.095), 0.05)
        d = smin(d, f, 0.03)
    d = smin(d, capsule(p, (2.28, 8.75, -1.8), (2.34, 9.02, -2.18), 0.12, 0.095), 0.05)
    # The left hand open under the lamp.
    d = smin(d, egg(p, (-0.5, 8.82, -1.72), (0.38, 0.17, 0.3)), 0.12)
    for k in range(4):
        d = smin(d, capsule(p, (-0.42 + k * 0.03, 8.84, -1.56 - k * 0.15), (0.22, 8.98 + 0.03 * k, -1.58 - k * 0.14), 0.095, 0.075), 0.03)
    d = smin(d, capsule(p, (-0.7, 8.9, -1.95), (-0.35, 9.2, -2.05), 0.1, 0.08), 0.04)
    return d


def head(p, queen=False):
    """Head, beard, braids and crest, the chin at about y 11.9. Metres, in the same frame. The queen: no beard, a finer jaw, loose waves of hair."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    ax = np.abs(x)
    d = capsule(p, (0, 10.9, 0.05), (0, 12.2, -0.05), 0.62, 0.52)
    face = egg(p, (0, 13.0, -0.18), (0.9, 1.25, 0.98))
    face = smin(face, egg(p, (0, 12.3, -0.4), (0.5, 0.5, 0.62)) if queen else egg(p, (0, 12.35, -0.38), (0.62, 0.62, 0.66)), 0.35)  # jaw
    face = smax(face, -(z + 1.1 + 0.12 * (y - 12.9) ** 2), 0.3)  # a flatter front
    q = np.stack([ax, y, z], -1)
    face = smin(face, egg(q, (0.46, 12.72, -0.82), (0.3, 0.26, 0.26)), 0.22)  # cheekbones
    # Brows: one long ridge, arched, over deep-set eyes.
    for k in range(5):
        t0, t1 = k / 5, (k + 1) / 5
        b0 = (0.1 + 0.62 * t0, 13.2 + 0.16 * math.sin(t0 * 2.6), -1.1 + 0.34 * t0 ** 2)
        b1 = (0.1 + 0.62 * t1, 13.2 + 0.16 * math.sin(t1 * 2.6), -1.1 + 0.34 * t1 ** 2)
        face = smin(face, capsule(q, b0, b1, 0.065 if queen else 0.1, 0.05 if queen else 0.09), 0.09)
    face = smax(face, -egg(q, (0.39, 13.0, -1.14), (0.3, 0.2, 0.27)), 0.1)
    ball = egg(q, (0.39, 12.98, -0.92), (0.235, 0.17, 0.17))
    lid = np.maximum(egg(q, (0.39, 12.98, -0.92), (0.285, 0.225, 0.225)), -(y - 12.99 - 0.05 * np.cos((ax - 0.39) * 6)))
    under = np.maximum(egg(q, (0.39, 12.98, -0.92), (0.27, 0.215, 0.21)), (y - 12.885 + 0.03 * np.cos((ax - 0.39) * 6)))
    face = np.minimum(face, np.minimum(ball, np.minimum(lid, under)))
    # The nose, straight from the brow; its wings.
    nose = capsule(p, (0, 13.2, -1.1), (0, 12.62, -1.36), 0.1, 0.145)
    nose = smin(nose, egg(q, (0.13, 12.57, -1.2), (0.11, 0.1, 0.14)), 0.06)
    face = smin(face, nose, 0.09)
    # The mouth: two lips, still.
    full = 0.025 if queen else 0.0
    face = smin(face, capsule(q, (0, 12.335, -1.16), (0.26, 12.31, -1.03), 0.065 + full, 0.03), 0.05)
    face = smin(face, capsule(q, (0, 12.22, -1.14), (0.2, 12.235, -1.05), 0.075 + full, 0.035), 0.05)
    face = smax(face, -capsule(q, (0, 12.28, -1.24), (0.27, 12.285, -1.08), 0.022, 0.012), 0.03)
    d = smin(d, face, 0.25)
    # The moustache and the beard: waves of water running down to the breast.
    for s in () if queen else (-1, 1):
        for k in range(4):
            t0, t1 = k / 4, (k + 1) / 4
            f = lambda t: (s * (0.07 + 0.52 * t), 12.46 - 0.3 * t ** 1.4, -1.22 + 0.3 * t * t)
            d = smin(d, capsule(p, f(t0), f(t1), 0.1 * (1 - 0.5 * t0), 0.1 * (1 - 0.5 * t1)), 0.05)
    lock = None
    for k in range(0 if queen else 7):
        u = (k - 3) / 3
        pts = [(u * 0.62, 12.12 + 0.28 * abs(u), -0.94 + 0.34 * u * u), (u * 0.74, 11.5, -1.2 + 0.3 * u * u), (u * 0.6, 10.8, -1.38 + 0.2 * u * u), (u * 0.34 + 0.07 * math.sin(k * 2.1), 10.0 + 0.5 * abs(u), -1.4)]
        c = curve(pts, 9)
        for j in range(9):
            off0, off1 = 0.06 * math.sin(j * 1.25 + k), 0.06 * math.sin((j + 1) * 1.25 + k)
            e = capsule(p, c[j] + (off0, 0, 0), c[j + 1] + (off1, 0, 0), 0.2 * (1 - 0.07 * j), 0.2 * (1 - 0.07 * (j + 1)))
            lock = e if lock is None else smin(lock, e, 0.045)
    if queen:
        # Earrings of pearl, and a necklace lying on the breast.
        for s in (-1, 1):
            d = np.minimum(d, egg(p, (s * 0.9, 12.3, -0.42), (0.13, 0.17, 0.13)))
        for k in range(15):
            t = (k - 7) / 7
            d = np.minimum(d, egg(p, (t * 0.8, 10.62 - 0.5 * (1 - t * t), -1.16 - 0.12 * (1 - t * t)), (0.13, 0.13, 0.13)))
    else:
        d = smin(d, lock, 0.08)
    # Long braids before the shoulders, hair at the back.
    for s in (-1, 1):
        c = curve([(s * 0.86, 13.0, -0.28), (s * 1.02, 12.1, -0.42), (s * 1.06, 11.3, -0.86), (s * 0.98, 10.3, -1.3), (s * 0.94, 9.5, -1.34)], 15)
        if queen:
            for o in (0.24, -0.2):
                e = curve([(s * 0.9, 13.0, 0.0), (s * (1.12 + o), 12.1, -0.2), (s * (1.3 + o * 1.3), 11.2, -0.72), (s * (1.05 + o * 1.4), 10.3, -1.2), (s * (1.0 + o), 9.45, -1.2)], 14)
                for j in range(14):
                    w = np.array((0.09 * math.sin(j * 1.1 + o * 9), 0, 0)), np.array((0.09 * math.sin((j + 1) * 1.1 + o * 9), 0, 0))
                    d = smin(d, capsule(p, e[j] + w[0], e[j + 1] + w[1], 0.2, 0.19), 0.13)
        for j in range(15):
            swell = 0.17 + 0.045 * math.sin(j * 2.1)
            d = smin(d, capsule(p, c[j], c[j + 1], swell, 0.17 + 0.045 * math.sin((j + 1) * 2.1)), 0.05)
    a = np.arctan2(x, z)
    hair = egg(p, (0, 12.75, 0.38), (1.02, 1.5, 0.92)) + 0.05 * np.cos(a * 15 + 0.8 * np.sin(y * 3))
    hair = smin(hair, egg(p, (0, 11.4, 0.66), (0.95, 1.2, 0.6)) + 0.05 * np.cos(a * 15 + 0.8 * np.sin(y * 3)), 0.3)
    d = smin(d, smax(hair, -(z + 0.12), 0.1), 0.06)
    # The helm: a band over the brow and a great scallop standing on it like a halo.
    helm = np.maximum(egg(p, (0, 13.25, -0.08), (1.06, 1.2, 1.12)), 13.5 - 0.1 * np.cos(x * 2.4) - y)
    band = np.maximum(egg(p, (0, 13.25, -0.08), (1.14, 1.3, 1.2)), np.abs(y - 13.6 + 0.1 * np.cos(x * 2.4)) - 0.13) + 0.02 * np.cos(np.arctan2(x, -z) * 26)
    d = np.minimum(d, np.minimum(helm, band))
    u, v = x, y - 13.35
    r, t = np.hypot(u, v), np.arctan2(u, v)
    rib = np.abs(np.cos(t * 5.2))
    edge = 2.25 * (1 + 0.05 * rib) * (1 - 0.1 * (t / 1.7) ** 2)
    bend = z - 0.25 - 0.14 * r + 0.085 * (rib - 0.5) * np.clip(r, 0, 1.4)
    fan = smax(np.abs(bend) - 0.13, r - edge, 0.1)
    fan = smax(fan, np.abs(t) * 1.0 - 1.72, 0.1)
    return smin(d, fan, 0.1)


def nets(field, lo, hi, cell):
    """The surface of a distance as triangles, with the field's own slope for normals."""
    n = np.ceil((np.asarray(hi) - lo) / cell).astype(int) + 1
    axes = [lo[k] + np.arange(n[k]) * cell for k in range(3)]
    f = np.empty(n)
    for i in range(0, n[1], 24):
        g = np.stack(np.meshgrid(axes[0], axes[1][i:i + 24], axes[2], indexing="ij"), -1)
        f[:, i:i + 24] = field(g)
    inside = f < 0
    c = np.stack([inside[i:n[0] - 1 + i, j:n[1] - 1 + j, k:n[2] - 1 + k] for i in (0, 1) for j in (0, 1) for k in (0, 1)])
    mixed = c.any(0) & ~c.all(0)
    where = np.argwhere(mixed)
    total, count = np.zeros((len(where), 3)), np.zeros(len(where))
    for axis in range(3):
        o1, o2 = [k for k in range(3) if k != axis]
        for u in (0, 1):
            for v in (0, 1):
                s = where.copy()
                s[:, o1] += u
                s[:, o2] += v
                e = s.copy()
                e[:, axis] += 1
                a, b = f[tuple(s.T)], f[tuple(e.T)]
                cross = (a < 0) != (b < 0)
                t = np.where(cross, a / np.where(cross, a - b, 1), 0)
                q = (s - where).astype(float)
                q[:, axis] += t
                total += q * cross[:, None]
                count += cross
    verts = np.asarray(lo) + (where + total / count[:, None]) * cell
    slot = np.full(mixed.shape, -1)
    slot[tuple(where.T)] = np.arange(len(where))
    tris = []
    for axis in range(3):
        o1, o2 = (axis + 1) % 3, (axis + 2) % 3
        a = inside[tuple(slice(0, -1) if k == axis else slice(1, -1) for k in range(3))]
        b = inside[tuple(slice(1, None) if k == axis else slice(1, -1) for k in range(3))]
        for way in (True, False):
            e = np.argwhere((a != b) & (a == way))
            e[:, o1] += 1
            e[:, o2] += 1
            quad = []
            for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
                s = e.copy()
                s[:, o1] -= u
                s[:, o2] -= v
                quad.append(slot[tuple(s.T)])
            q = np.stack(quad, 1)
            q = q[(q >= 0).all(1)]
            if not way:
                q = q[:, ::-1]
            tris += [q[:, [0, 1, 2]], q[:, [0, 2, 3]]]
    return verts, np.concatenate(tris)


def slope(field, p, e=0.02):
    g = np.stack([field(p + d) - field(p - d) for d in np.eye(3) * e], -1)
    return unit(g)


def thin(verts, tris, target):
    me = bpy.data.meshes.new("s")
    me.from_pydata(verts.tolist(), [], tris.tolist())
    me.validate()
    o = bpy.data.objects.new("s", me)
    bpy.context.scene.collection.objects.link(o)
    m = o.modifiers.new("d", "DECIMATE")
    m.ratio = min(1.0, target / len(tris))
    m.use_collapse_triangulate = True
    done = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    v = np.array([q.co for q in done.vertices])
    done.calc_loop_triangles()
    t = np.array([q.vertices for q in done.loop_triangles])
    bpy.data.objects.remove(o)
    return v, t


_made = {}


def figure(queen=False):
    """The stone of one, made once: fine enough to see the eyelids, the head finer than the robe. The queen stands the other way round."""
    mine = _made.setdefault(queen, {})
    if not mine:
        turn = np.array((-1.0, 1, 1)) if queen else np.ones(3)
        body_ = lambda p: body(p * turn, queen)
        head_ = lambda p: head(p, queen)
        bv, bt = nets(body_, np.array([-3.3, -0.3, -2.7]), np.array([3.3, 11.6, 2.3]), 0.062)
        hv, ht = nets(head_, np.array([-2.6, 8.9, -1.9]), np.array([2.6, 16.0, 1.5]), 0.04)
        print(f"atlantis: a guardian before thinning, {len(bt)} and {len(ht)} triangles")
        for far, nb, nh in ((False, 9500, 10500), (True, 900, 800)):
            parts = []
            for (v, t), f, n in (((bv, bt), body_, nb), ((hv, ht), head_, nh)):
                v, t = thin(v, t, n)
                parts.append((v, t, slope(f, v, 0.03 if not far else 0.08)))
            mine[far] = parts
    return mine


def statue(b, queen=False):
    """One guardian on its base, sixteen metres with its crest."""
    b.box(5.6, 0.7, 5.6, (0, -0.3, 0), layer="ashlar", top="paving", bevel=0.1)
    b.box(5.0, 1.5, 5.0, (0, 0.4, 0), layer="carved", batter=0.12, bevel=0.08)
    b.box(5.3, 0.3, 5.3, (0, 1.9, 0), layer="carved", bevel=0.07)
    if not b.far:
        q = 2.5
        b.frieze([(-q, 0.75, -q), (-q, 0.75, q), (q, 0.75, q), (q, 0.75, -q)], 0.8, 0, closed=True)
    stone(b, BASE, queen)


def stone(b, up, queen):
    with b.at(at=(0, up, 0)):
        side = -1 if queen else 1
        for v, t, n in figure(queen)[b.far]:
            b.solid(v, t, "carved", normals=n)
        x, z = 2.5 * side, -2.05
        b.tube([(x, 0.02, z), (x, 15.4, z)], 0.115, 5 if b.far else 9, "bronze", GILT)
        b.tube([(x - 0.95, 14.2, z), (x + 0.95, 14.2, z)], 0.13, 5 if b.far else 8, "bronze", GILT)
        for s in (-1, 0, 1):
            y = 14.2 if s else 15.2
            b.tube([(x + s * 0.95, y, z), (x + s * 1.02, y + 1.1, z), (x + s * 0.9, y + 1.7, z)], [0.12, 0.11, 0.09], 5 if b.far else 7, "bronze", GILT)
            b.tube([(x + s * 0.9, y + 1.6, z), (x + s * 0.9, y + 1.75, z), (x + s * 0.9, y + 2.4, z)], [0.1, 0.27, 0.01], 4, "bronze", GILT, caps=False)
        b.ball(0.36, (-0.28 * side, 9.42, -1.75), "nacre", glow=255, segs=8 if b.far else 14, rows=5 if b.far else 9)
        b.lathe([(0.12, 8.94), (0.34, 9.1), (0.4, 9.28), (0.3, 9.2)], 8 if b.far else 14, "bronze", GILT, at=(-0.28 * side, 0, -1.75))


def fallen(b):
    """The third guardian: broken at the belt, the legs on their side, the upper half face up in the sand, its staff snapped."""
    cut = 6.5
    rng = np.random.default_rng(5)
    def half(v, t, n, keep, f):
        m = v[t].mean(1)
        rough = 0.35 * np.sin(m[:, 0] * 3.1 + 1) + 0.25 * np.sin(m[:, 2] * 4.3)
        k = (m[:, 1] + rough < cut) if keep else (m[:, 1] + rough >= cut)
        t = t[k]
        b.solid(v, t, "carved", normals=n)
    (bv, bt, bn), (hv, ht, hn) = figure()[b.far]
    a = np.linspace(0, TAU, 9 if b.far else 17)
    def cap(y, way):
        G = np.array([[(math.cos(q) * 1.28 * k, y + way * (0.5 * (1 - k) + 0.12 * math.sin(q * 3 + k * 5)), math.sin(q) * 1.0 * k) for q in a] for k in (1, 0.55, 0.0)])
        b.grid(G, G[:, :, [0, 2]] / 2.2, "core", closed=True, flip=way < 0)
    with b.at(x=math.pi / 2 + 0.06, y=math.pi / 2 - 0.3, z=0.5, at=(-1.9, 1.0, -0.7)):
        with b.at(at=(0, -cut, 0)):
            half(bv, bt, bn, True, body)
            cap(cut - 0.1, 1)
    with b.at(x=math.pi / 2 - 0.2, y=math.pi / 2 + 0.16, z=-0.28, at=(0.6, 0.75, 0.5)):
        with b.at(at=(0, -cut, 0)):
            half(bv, bt, bn, False, body)
            b.solid(hv, ht, "carved", normals=hn)
            cap(cut + 0.25, -1)
    for k in range(4 if b.far else 9):
        b.rubble((rng.uniform(-3, 2), 0.2, rng.uniform(-2.6, 2.6)), rng.uniform(0.5, 1.6, 3), "core" if k % 2 else "carved", seed=k + 200)
    with b.at(z=math.pi / 2 - 0.05, y=-0.5, at=(6.5, 0.15, -2.6)):
        b.tube([(0, 0, 0), (0, 8.5, 0)], 0.115, 5 if b.far else 9, "bronze", GILT)
        b.tube([(-0.95, 8.2, 0), (0.95, 8.2, 0)], 0.13, 5 if b.far else 8, "bronze", GILT)
        for s in (-1, 0, 1):
            b.tube([(s * 0.95, 8.2, 0), (s * 1.0, 9.4, 0), (s * 0.9, 10.0, 0), (s * 0.9, 10.7, 0)], [0.12, 0.11, 0.22, 0.01], 5, "bronze", GILT)


def models():
    return [("statue", statue, 0), ("statue-queen", lambda b: statue(b, True), 0), ("statue-fallen", fallen, 0)]
