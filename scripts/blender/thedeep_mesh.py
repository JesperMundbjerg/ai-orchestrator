# The deep's modelling tools (scripts/blender/thedeep.py): a mesh gathered piece by piece as numpy arrays, and the few
# shapes everything there is made of. Game axes: x ahead, y up, z to the right, metres. Each vertex carries a uv in
# metres of the wood's picture, a tint, and what it is made of: (metal, gilt, growth, bareness), 0 to 1 each.
import math

import numpy as np

WOOD, IRON, GILT = (0, 0, 0.5, 0), (1, 0, 0.6, 0), (0, 1, 0.3, 0)


def v3(*a):
    return np.array(a, dtype=float)


def norm(v):
    v = np.asarray(v, dtype=float)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(t, a=0.0, b=1.0):
    t = np.clip((np.asarray(t, dtype=float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def rot(axis, angle):
    x, y, z = norm(axis)
    c, s = math.cos(angle), math.sin(angle)
    return np.array([[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
                     [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
                     [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]])


class Mesh:
    def __init__(self):
        self.p, self.n, self.uv, self.tint, self.stuff, self.tri, self.count = [], [], [], [], [], [], 0
        self.frame = None  # (R, t, scale) put on everything added

    def add(self, p, n, tri, uv=None, tint=(0.5, 0.5, 0.5), stuff=WOOD):
        p, n, tri = np.asarray(p, float).reshape(-1, 3), np.asarray(n, float).reshape(-1, 3), np.asarray(tri, int).reshape(-1, 3)
        if self.frame:
            R, t, s = self.frame
            p, n = p @ R.T * s + t, n @ R.T
        k = len(p)
        self.p.append(p)
        self.n.append(norm(n))
        self.uv.append(np.zeros((k, 2)) if uv is None else np.asarray(uv, float).reshape(-1, 2))
        self.tint.append(np.broadcast_to(np.asarray(tint, float), (k, 3)).copy())
        self.stuff.append(np.broadcast_to(np.asarray(stuff, float), (k, 4)).copy())
        self.tri.append(tri + self.count)
        self.count += k

    def done(self):
        return [np.concatenate(a) for a in (self.p, self.n, self.uv, self.tint, self.stuff, self.tri)]

    @property
    def triangles(self):
        return sum(len(t) for t in self.tri)

    # --- Shapes

    def grid(self, P, uv, tint=(0.5,) * 3, stuff=WOOD, out=None, keep=None):
        """A sheet of points (a, b, 3) with smooth normals, facing `out` (a direction, or a point's function)."""
        P = np.asarray(P, float)
        a, b = P.shape[:2]
        du, dv = np.gradient(P, axis=0) if a > 1 else None, np.gradient(P, axis=1)
        N = norm(np.cross(du, dv))
        i = np.arange(a * b).reshape(a, b)
        q = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1)
        q = q[keep] if keep is not None else q.reshape(-1, 4)
        flip = False
        if out is not None:
            o = np.asarray(out(P) if callable(out) else np.broadcast_to(out, P.shape))
            flip = float(np.sum(N * o)) < 0
        t = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
        if flip:
            N, t = -N, t[:, ::-1]
        T = np.asarray(tint, float)
        S = np.asarray(stuff, float)
        self.add(P, N, t, uv, T.reshape(-1, 3) if T.ndim > 1 else T, S.reshape(-1, 4) if S.ndim > 1 else S)

    def beam(self, path, up, w, t, tint=(0.5,) * 3, stuff=WOOD, uv0=(0, 0), worn=0.25, caps=True, lip=0.0, back=True):
        """A squared timber along `path` (k, 3): its broad face `up` (k, 3 or one), `w` wide and `t` thick, hung below the
        path. `lip` sinks the broad face's edges, dark, so that planks side by side show their seams."""
        P = np.asarray(path, float)
        k = len(P)
        along = norm(np.gradient(P, axis=0))
        up = np.broadcast_to(np.asarray(up, float), P.shape)
        side = norm(np.cross(along, up))
        up = norm(np.cross(side, along))
        w, t = np.broadcast_to(w, (k,))[:, None], np.broadcast_to(t, (k,))[:, None]
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]) + uv0[0]
        T = np.asarray(tint, float)
        faces = []
        if lip:
            m = 0.07
            rows = [(-0.5 * w, -lip, 0.35), (-0.5 * w + m, 0, 1), (0.5 * w - m, 0, 1), (0.5 * w, -lip, 0.35)]
            faces.append((np.stack([P + side * x + up * y for x, y, _ in rows], 1), up, [0, m, float(w.mean()) - m, float(w.mean())], [r[2] for r in rows]))
        else:
            faces.append((np.stack([P - side * w / 2, P + side * w / 2], 1), up, [0, float(w.mean())], [1, 1]))
        d = float(t.mean())
        W = float(w.mean())
        faces.append((np.stack([P + side * w / 2 - up * lip, P + side * w / 2 - up * t], 1), side, [W, W + d], [0.8, 0.7]))
        faces.append((np.stack([P - side * w / 2 - up * lip, P - side * w / 2 - up * t], 1), -side, [W, W + d], [0.8, 0.7]))
        if back:
            faces.append((np.stack([P - side * w / 2 - up * t, P + side * w / 2 - up * t], 1), -up, [0, W], [0.75, 0.75]))
        for Q, o, v, shade in faces:
            b = Q.shape[1]
            uv = np.stack([np.repeat(s[:, None], b, 1), np.repeat((np.array(v) + uv0[1])[None], k, 0)], -1)
            self.grid(Q, uv, np.array(shade)[None, :, None] * T[None, None] * np.ones((k, b, 1)), stuff, out=np.repeat(o[:, None], b, 1))
        if caps:
            for e, o in ((0, -1), (-1, 1)):
                c = [P[e] - side[e] * w[e] / 2, P[e] + side[e] * w[e] / 2, P[e] + side[e] * w[e] / 2 - up[e] * t[e], P[e] - side[e] * w[e] / 2 - up[e] * t[e]]
                n = along[e] * o
                q = [[0, 1, 2], [0, 2, 3]] if np.dot(np.cross(c[1] - c[0], c[2] - c[0]), n) > 0 else [[0, 2, 1], [0, 3, 2]]
                self.add(c, np.repeat(n[None], 4, 0), q, np.array([[0, 0], [W, 0], [W, d], [0, d]]) * 0.5 + uv0, T * 0.9, stuff)

    def box(self, c, size, R=None, tint=(0.5,) * 3, stuff=WOOD, uv0=(0, 0)):
        h = np.asarray(size, float) / 2
        R = np.eye(3) if R is None else R
        for ax in range(3):
            u, v = (ax + 1) % 3, (ax + 2) % 3
            # The grain runs along the longer side.
            if h[u] < h[v]:
                u, v = v, u
            for sg in (-1, 1):
                C = np.zeros((4, 3))
                C[:, ax] = sg * h[ax]
                C[:, u] = np.array([-1, 1, 1, -1]) * h[u]
                C[:, v] = np.array([-1, -1, 1, 1]) * h[v]
                n = np.zeros(3)
                n[ax] = sg
                q = [[0, 1, 2], [0, 2, 3]] if np.dot(np.cross(C[1] - C[0], C[2] - C[0]), n) > 0 else [[0, 2, 1], [0, 3, 2]]
                uv = np.stack([C[:, u], C[:, v]], -1) + uv0 + ax * 0.37
                self.add(C @ R.T + c, np.repeat((R @ n)[None], 4, 0), q, uv, tint, stuff)

    def tube(self, path, r, sides=6, tint=(0.5,) * 3, stuff=WOOD, uv0=(0, 0), squash=1.0, hint=(0, 1, 0.01), caps=True):
        """A round stick along `path`, `r` its radius there (0 closes it)."""
        P = np.asarray(path, float)
        k = len(P)
        r = np.broadcast_to(np.asarray(r, float), (k,))
        along = norm(np.gradient(P, axis=0))
        h = np.asarray(hint, float)
        a = np.cross(along, h)
        bad = np.linalg.norm(a, axis=1) < 0.05
        a[bad] = np.cross(along[bad], v3(1, 0.01, 0))
        a = norm(a)
        b = norm(np.cross(along, a))
        th = np.linspace(0, 2 * math.pi, sides + 1)
        ring = a[:, None] * np.cos(th)[None, :, None] + b[:, None] * np.sin(th)[None, :, None] * squash
        Q = P[:, None] + ring * r[:, None, None]
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
        uv = np.stack([np.repeat(s[:, None], sides + 1, 1) + uv0[0], np.repeat((th / (2 * math.pi) * max(0.25, round(2 * math.pi * float(r.max()) * 2) / 2))[None], k, 0) + uv0[1]], -1)
        T = np.asarray(tint, float)
        T = T[:, None] * np.ones((1, sides + 1, 1)) if T.ndim == 2 else T
        n = norm(ring)
        # A taper leans the normals.
        slope = np.gradient(r) / np.maximum(np.gradient(s), 1e-6)
        n = norm(n - along[:, None] * slope[:, None, None])
        i = np.arange(k * (sides + 1)).reshape(k, sides + 1)
        q = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
        t = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
        p0, p1, p2 = (Q.reshape(-1, 3)[t[0, j]] for j in range(3))
        if np.dot(np.cross(p1 - p0, p2 - p0), n.reshape(-1, 3)[t[0, 0]]) < 0:
            t = t[:, ::-1]
        self.add(Q, n, t, uv, T.reshape(-1, 3) if T.ndim == 3 else T, stuff)
        if caps:
            for e, o in ((0, -1), (k - 1, 1)):
                if r[e] < 1e-4:
                    continue
                c, nn = Q[e, :-1], along[e] * o
                f = np.array([[0, j, j + 1] for j in range(1, sides - 1)])
                if np.dot(np.cross(c[1] - c[0], c[2] - c[0]), nn) < 0:
                    f = f[:, ::-1]
                self.add(c, np.repeat(nn[None], sides, 0), f, (c - P[e]) @ np.stack([a[e], b[e]], 1), (T.reshape(-1, 3)[0] if T.ndim > 1 else T) * 0.85, stuff)

    def lathe(self, profile, sides, origin=(0, 0, 0), axis=(0, 1, 0), tint=(0.5,) * 3, stuff=WOOD, uv0=(0, 0), a0=0.0, a1=2 * math.pi):
        """`profile` [(radius, along)] turned round an axis; a point written twice is a hard edge."""
        pts = np.asarray(profile, float)
        axis = norm(axis)
        a = norm(np.cross(axis, v3(0, 0, 1) if abs(axis[2]) < 0.9 else v3(1, 0, 0)))
        b = np.cross(axis, a)
        th = np.linspace(a0, a1, sides + 1)
        ring = a[None] * np.cos(th)[:, None] + b[None] * np.sin(th)[:, None]
        cut = [0] + [i for i in range(1, len(pts)) if np.allclose(pts[i], pts[i - 1])] + [len(pts)]
        # Outward is away from the profile's own middle, whichever way it was written.
        D, M = np.diff(pts, axis=0), (pts[1:] + pts[:-1]) / 2
        side = np.sum((D[:, 1] * (M[:, 0] - M[:, 0].mean() * 0.5) - D[:, 0] * (M[:, 1] - M[:, 1].mean())) * (M[:, 0] + 1e-3))
        side = -1.0 if side < 0 else 1.0
        for i0, i1 in zip(cut, cut[1:]):
            q = pts[i0:i1]
            if len(q) < 2:
                continue
            Q = np.asarray(origin, float) + ring[None] * q[:, 0][:, None, None] + axis[None, None] * q[:, 1][:, None, None]
            d = norm(np.gradient(q, axis=0))
            n = ring[None] * d[:, 1][:, None, None] - axis[None, None] * d[:, 0][:, None, None]
            n = n * side
            s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))])
            uv = np.stack([np.repeat(s[:, None], sides + 1, 1) + uv0[0], np.repeat((th / (2 * math.pi) * max(0.5, round(4 * math.pi * float(q[:, 0].max())) / 2))[None], len(q), 0) + uv0[1]], -1)
            i = np.arange(len(q) * (sides + 1)).reshape(len(q), sides + 1)
            f = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
            t = np.concatenate([f[:, [0, 1, 2]], f[:, [0, 2, 3]]])
            V, N = Q.reshape(-1, 3), n.reshape(-1, 3)
            g = np.cross(V[t[:, 1]] - V[t[:, 0]], V[t[:, 2]] - V[t[:, 0]])
            big = np.linalg.norm(g, axis=1) > 1e-10
            if np.sum(g[big] * N[t[big, 0]]) < 0:
                t = t[:, ::-1]
            T = np.asarray(tint, float)
            self.add(Q, n, t[big], uv, T, stuff)


def curve(points, n):
    """A Catmull-Rom curve through points, n + 1 samples."""
    p = np.asarray(points, float)
    k = len(p)
    out = []
    for t in np.linspace(0, k - 1, n + 1):
        i = min(k - 2, int(t))
        u = t - i
        a, b, c, d = p[max(0, i - 1)], p[i], p[i + 1], p[min(k - 1, i + 2)]
        out.append(0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u ** 3))
    return np.array(out)
