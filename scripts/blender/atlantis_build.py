# Building blocks of Atlantis (scripts/blender/atlantis.py): triangles with their own normals, texture coordinates in
# repeats of a painted layer (atlantis_paint.py), tint, openness and glow. Coordinates are the world's own way round:
# x across, y up, a piece's front towards -z, metres.
import math

import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import tessellate_polygon

from atlantis_paint import LAYERS

WHITE = (1.0, 1.0, 1.0)
INDEX = {name: i for i, (name, _, _) in enumerate(LAYERS)}
ACROSS = {name: metres for name, metres, _ in LAYERS}
TAU = 2 * math.pi


def place(x=0.0, y=0.0, z=0.0, at=(0, 0, 0), size=(1, 1, 1)):
    """Turned about x, then y (then z first of all), scaled, moved."""
    return Matrix.Translation(at) @ Matrix.Rotation(y, 4, "Y") @ Matrix.Rotation(x, 4, "X") @ Matrix.Rotation(z, 4, "Z") @ Matrix.Diagonal((*size, 1))


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


class Build:
    def __init__(self, seed=1, far=False):
        # far: the simple form, drawn beyond some 50 m: fewer sides, no small parts.
        self.far = far
        self.rng = np.random.default_rng(seed)
        self.pos, self.nrm, self.uv, self.tint, self.layer, self.glow, self.swing, self.tris = [], [], [], [], [], [], [], []
        # Faces whose way round is known to be right, whatever their normals say.
        self.sure = []
        # How far the current moves a point (0 to 1), by its place in the piece; None: nothing moves.
        self.sway = None
        self.count = 0
        self.m = Matrix.Identity(4)
        self.windows = 0

    # ---------------------------------------------------------------- the frame

    def at(self, *args, **kw):
        """`with b.at(...)`: everything inside stands in this frame."""
        return _Frame(self, place(*args, **kw))

    def add(self, pos, nrm, uv, tris, layer, tint=WHITE, glow=0.0, sure=False):
        """glow: 0 none; otherwise a window's own number (1 to 250): which are lit is the instance's affair. 255: always lit."""
        m = np.array(self.m)
        pos = np.asarray(pos, dtype=float) @ m[:3, :3].T + m[:3, 3]
        nrm = unit(np.asarray(nrm, dtype=float) @ np.linalg.inv(m[:3, :3]))
        tris = np.asarray(tris, dtype=np.int64).reshape(-1, 3)
        self.sure.append(sure)
        if np.linalg.det(m[:3, :3]) < 0:
            tris = tris[:, ::-1]
        n = len(pos)
        uv = np.asarray(uv, dtype=float).reshape(n, 2)
        self.pos.append(pos)
        self.nrm.append(nrm)
        self.swing.append(np.zeros(n) if self.sway is None else self.sway(pos))
        # Whole repeats off, so sixteen bits hold it finely.
        self.uv.append(uv - np.floor(uv.min(0) + 1e-6))
        self.tint.append(np.broadcast_to(np.asarray(tint, dtype=float), (n, 3)))
        self.layer.append(np.full(n, INDEX[layer]))
        self.glow.append(np.broadcast_to(np.asarray(glow, dtype=float), (n,)))
        self.tris.append(tris + self.count)
        self.count += n

    def window(self):
        """The next window's number."""
        self.windows = self.windows % 250 + 1
        return self.windows

    # ---------------------------------------------------------------- flat things

    def face(self, corners, layer, tint=WHITE, glow=0.0, shift=None, fit=False):
        """A flat face, its corners counter-clockwise from outside; the texture runs along its first side. fit: the picture once over it."""
        p = np.asarray(corners, dtype=float)
        u = unit(p[1] - p[0])
        n = unit(np.cross(p[1] - p[0], p[-1] - p[0]))
        v = np.cross(n, u)
        q = p - p[0]
        uv = np.stack([q @ u, q @ v], 1)
        if fit:
            uv = (uv - uv.min(0)) / np.maximum(np.ptp(uv, axis=0), 1e-9)
        else:
            uv = uv / ACROSS[layer] + (self.rng.random(2) if shift is None else np.asarray(shift))
        self.add(p, np.repeat(n[None], len(p), 0), uv, [(0, i, i + 1) for i in range(1, len(p) - 1)], layer, tint, glow)

    def box(self, w, h, d, at=(0, 0, 0), x=0.0, y=0.0, z=0.0, layer="ashlar", tint=WHITE, batter=0.0, skip="b", bevel=0.0, top=None, shift=None):
        """A block standing on `at`, its walls leaning in by `batter` metres at the top. skip: faces left out (b bottom, t top, f front, k back, l, r). top: another layer for its top."""
        with self.at(x, y, z, at):
            a, c, e, g = w / 2, d / 2, w / 2 - batter, d / 2 - batter
            lo = [(-a, 0, -c), (a, 0, -c), (a, 0, c), (-a, 0, c)]
            hi = [(-e, h, -g), (e, h, -g), (e, h, g), (-e, h, g)]
            s = self.rng.random(2) if shift is None else shift
            if bevel:
                # Worn edges: the top's rim rounded off, its light caught.
                k = bevel
                hi = [(px, h - k, pz) for px, _, pz in hi]
                lid = [(px - math.copysign(k, px), h, pz - math.copysign(k, pz)) for px, _, pz in hi]
            for name, i, j in (("f", 1, 0), ("r", 2, 1), ("k", 3, 2), ("l", 0, 3)):
                if name in skip:
                    continue
                self.face([lo[i], lo[j], hi[j], hi[i]], layer, tint, shift=s)
                if bevel:
                    self.face([hi[i], hi[j], lid[j], lid[i]], layer, tint, shift=s)
            if "t" not in skip:
                t = lid if bevel else hi
                self.face([t[3], t[2], t[1], t[0]], top or layer, tint, shift=s)
            if "b" not in skip:
                self.face([lo[0], lo[1], lo[2], lo[3]], layer, tint, shift=s)

    def prism(self, outline, z0, z1, layer="ashlar", tint=WHITE, sides=None, holes=(), front=True, back=True, smooth=40, side_tint=None, skip_side=None):
        """
        An outline in x and y (counter-clockwise seen from +z), holes cut in it, drawn from z0 to z1 (z0 < z1): the
        front at z0, the back at z1, the sides in the layer `sides`, smooth round curves.
        """
        loops = [np.asarray(outline, dtype=float)] + [np.asarray(h, dtype=float) for h in holes]
        flat = np.concatenate(loops)
        tri = np.array(tessellate_polygon([[Vector((x, y, 0)) for x, y in loop] for loop in loops]), dtype=int).reshape(-1, 3)
        a, b, c = (flat[tri[:, i]] for i in range(3))
        area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
        tri = np.where(area[:, None] > 0, tri, tri[:, ::-1])
        s = self.rng.random(2)
        for on, z, n, t in ((front, z0, -1, tri[:, ::-1]), (back, z1, 1, tri)):
            if on:
                p = np.column_stack([flat, np.full(len(flat), z)])
                self.add(p, np.tile([0, 0, n], (len(p), 1)), flat / ACROSS[layer] + s, t, layer, tint)
        sides = sides or layer
        for k, loop in enumerate(loops):
            area = np.sum(loop[:, 0] * np.roll(loop[:, 1], -1) - np.roll(loop[:, 0], -1) * loop[:, 1])
            if (area > 0) != (k == 0):
                loop = loop[::-1]
            self._wall(loop, z0, z1, sides, side_tint or tint, smooth, skip_side)

    def _wall(self, loop, z0, z1, layer, tint, smooth, skip):
        n = len(loop)
        d = np.roll(loop, -1, 0) - loop
        ln = np.linalg.norm(d, axis=1)
        nor = np.column_stack([d[:, 1], -d[:, 0]]) / np.maximum(ln, 1e-9)[:, None]
        run = np.concatenate([[0], np.cumsum(ln)])
        limit = math.cos(math.radians(smooth))
        P, N, UV, T = [], [], [], []
        for i in range(n):
            j = (i + 1) % n
            if ln[i] < 1e-7 or (skip and skip(loop[i], loop[j])):
                continue
            na = unit(nor[i] + nor[i - 1]) if nor[i] @ nor[i - 1] > limit else nor[i]
            nb = unit(nor[i] + nor[j]) if nor[i] @ nor[j] > limit else nor[i]
            k = len(P)
            for p, q, r in ((loop[i], na, run[i]), (loop[j], nb, run[i + 1])):
                for z in (z0, z1):
                    P.append((p[0], p[1], z))
                    N.append((q[0], q[1], 0))
                    UV.append((r / ACROSS[layer], z / ACROSS[layer]))
            T += [(k, k + 2, k + 3), (k, k + 3, k + 1)]
        if T:
            T = np.array(T)[:, ::-1]
            p = np.array(P)
            # Whichever way round, a side faces along its normal.
            g = np.cross(p[T[:, 1]] - p[T[:, 0]], p[T[:, 2]] - p[T[:, 0]])
            flip = np.einsum("ij,ij->i", g, np.array(N)[T[:, 0]]) < 0
            T[flip] = T[flip][:, ::-1]
            self.add(P, N, UV, T, layer, tint)

    # ---------------------------------------------------------------- round things

    def grid(self, P, UV, layer, tint=WHITE, glow=0.0, closed=False, flip=False, N=None):
        """A smooth surface through P (rows, cols, 3). closed: its last column stands where its first does."""
        P = np.asarray(P, dtype=float)
        rows, cols = P.shape[:2]
        if N is None:
            down = np.gradient(P, axis=0)
            if closed:
                loop = P[:, :-1]
                along = np.roll(loop, -1, 1) - np.roll(loop, 1, 1)
                along = np.concatenate([along, along[:, :1]], 1)
            else:
                along = np.gradient(P, axis=1)
            N = np.cross(along, down)
            for r in np.nonzero(np.linalg.norm(N, axis=2).max(1) < 1e-10)[0]:
                N[r] = N[r + 1 if r == 0 else r - 1].mean(0)
            N = unit(N)
        i = (np.arange(rows - 1)[:, None] * cols + np.arange(cols - 1)).reshape(-1)
        T = np.stack([i, i + 1, i + cols, i + 1, i + cols + 1, i + cols], 1).reshape(-1, 3)
        q = P.reshape(-1, 3)[T]
        g = np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0])
        keep = np.linalg.norm(g, axis=1) > 1e-9
        T = T[keep]
        if flip:
            N, T = -N, T[:, ::-1]
        tint = np.asarray(tint, dtype=float)
        self.add(P.reshape(-1, 3), N.reshape(-1, 3), np.asarray(UV, dtype=float).reshape(-1, 2), T, layer, tint.reshape(-1, 3) if tint.ndim == 3 else tint, np.asarray(glow, dtype=float).reshape(-1) if np.ndim(glow) else glow)

    def lathe(self, profile, segs, layer, tint=WHITE, at=(0, 0, 0), arc=(0.0, TAU), sharp=32, glow=0.0, radius=None, turns=None, rows=None, inside=False):
        """
        A turned surface: profile [(r, y)] from the bottom outside up, facing out; corners sharper than `sharp` degrees
        stay sharp. arc: part of the way round, by atan2(z, x). radius(angle, y): a factor on r. turns: whole repeats of the texture round it.
        """
        prof = [tuple(map(float, p)) for p in profile]
        if rows:
            # More rows between, for a radius that changes up it.
            ys = np.linspace(0, 1, rows + 1)
            run = np.concatenate([[0], np.cumsum([math.dist(p, q) for p, q in zip(prof, prof[1:])])]) / max(1e-9, sum(math.dist(p, q) for p, q in zip(prof, prof[1:])))
            prof = [(np.interp(t, run, [p[0] for p in prof]), np.interp(t, run, [p[1] for p in prof])) for t in ys]
        whole = abs(arc[1] - arc[0] - TAU) < 1e-6
        a = np.linspace(arc[0], arc[1], segs + 1)
        run = np.concatenate([[0], np.cumsum([math.dist(p, q) for p, q in zip(prof, prof[1:])])])
        widest = max(p[0] for p in prof)
        reps = turns or max(1, round(widest * (arc[1] - arc[0]) / ACROSS[layer]))
        u0, v0 = (0, self.rng.random()) if whole else (self.rng.random(), self.rng.random())
        # Cut into smooth stretches at the sharp corners.
        parts, start = [], 0
        for i in range(1, len(prof) - 1):
            d0, d1 = np.subtract(prof[i], prof[i - 1]), np.subtract(prof[i + 1], prof[i])
            if unit(d0) @ unit(d1) < math.cos(math.radians(sharp)):
                parts.append((start, i))
                start = i
        parts.append((start, len(prof) - 1))
        with self.at(at=at):
            for s, e in parts:
                P, UV = [], []
                for i in range(s, e + 1):
                    r, y = prof[i]
                    k = np.array([radius(t, y) for t in a]) if radius else 1.0
                    P.append(np.stack([np.cos(a) * r * k, np.full(segs + 1, y), np.sin(a) * r * k], 1))
                    UV.append(np.stack([u0 - (a - arc[0]) / (arc[1] - arc[0]) * reps, np.full(segs + 1, v0 + run[i] / ACROSS[layer])], 1))
                P = np.array(P)[:, ::-1]
                UV = np.array(UV)[:, ::-1]
                self.grid(P, UV, layer, tint, glow, closed=whole, flip=inside)

    def tube(self, path, radii, sides, layer, tint=WHITE, glow=0.0, caps=True):
        """A round bar along a path, its thickness along it."""
        p = np.asarray(path, dtype=float)
        r = np.broadcast_to(np.asarray(radii, dtype=float), (len(p),))
        t = unit(np.gradient(p, axis=0))
        side = np.cross(t[0], (0, 1, 0) if abs(t[0][1]) < 0.9 else (1, 0, 0))
        rows = []
        for i in range(len(p)):
            side = unit(side - t[i] * (side @ t[i]))
            over = np.cross(t[i], side)
            a = np.linspace(0, TAU, sides + 1)
            rows.append(p[i] + (np.outer(np.cos(a), side) + np.outer(np.sin(a), over)) * r[i])
        run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
        around = max(1, round(r.max() * TAU / ACROSS[layer]))
        UV = np.stack(np.meshgrid(np.linspace(0, around, sides + 1), run / ACROSS[layer]), 2)
        self.grid(np.array(rows), UV, layer, tint, glow, closed=True, flip=True)
        if caps:
            for i, n in ((0, -t[0]), (-1, t[-1])):
                if r[i] < 1e-3:
                    continue
                ring = rows[i][:-1]
                tri = [(0, k, k + 1) for k in range(1, sides - 1)]
                q = np.array(ring)
                g = np.cross(q[1] - q[0], q[2] - q[0])
                if g @ n < 0:
                    tri = [t_[::-1] for t_ in tri]
                self.add(ring, np.tile(n, (sides, 1)), (q - q[0])[:, :2] / ACROSS[layer], tri, layer, tint, glow)

    def swept(self, prof, segs, a0, a1, layer, tint=WHITE, inside=False, band=None, drift=None, glow=0.0):
        """
        A wall, floor or roof turned round the city's middle from angle a0 to a1 (functions of the radius), its profile
        [(r, y)] from the bottom outside up. inside: it faces the middle. band: the frieze's band over its whole height.
        drift(angle, r, y): a change to y. Each stretch between two points stands for itself (sharp corners).
        """
        for (r0, y0), (r1, y1) in zip(prof, prof[1:]):
            P, UV = [], []
            mid, high = (r0 + r1) / 2, math.hypot(r1 - r0, y1 - y0)
            for r, y, v in ((r1, y1, 1), (r0, y0, 0)):
                a = np.linspace(a0(r), a1(r), segs + 1)
                yy = np.full(segs + 1, y) if drift is None else y + np.array([drift(t, r, y) for t in a])
                P.append(np.stack([np.cos(a) * r, yy, np.sin(a) * r], 1))
                along = -a * mid
                if band is None:
                    UV.append(np.stack([along / ACROSS[layer], np.full(segs + 1, v * high / ACROSS[layer])], 1))
                else:
                    UV.append(np.stack([along / (high * 4), np.full(segs + 1, 1 - (band + 1 - v) * 0.25)], 1))
            a = np.linspace(a0(mid), a1(mid), segs + 1)
            n = np.array([y1 - y0, -(r1 - r0)]) / max(high, 1e-9)
            N = None if drift else np.repeat(np.stack([np.cos(a) * n[0], np.full(segs + 1, n[1]), np.sin(a) * n[0]], 1)[None], 2, 0)
            self.grid(np.array(P), np.array(UV), layer, tint, glow, flip=inside and drift is not None, N=N)
            if inside and N is not None:
                self.tris[-1] = self.tris[-1][:, ::-1]
                self.nrm[-1] = -self.nrm[-1]

    def frieze(self, line, high, band=0, tint=WHITE, closed=False, layer="frieze"):
        """A carved band along a line of points at its foot, facing to the right of its run seen from above."""
        p = [np.asarray(q, dtype=float) for q in line]
        if closed:
            p = p + [p[0]]
        run = 0.0
        for a, c in zip(p, p[1:]):
            d = np.linalg.norm(c - a)
            up = np.array([0, high, 0])
            n = unit(np.cross(c - a, up))
            v0, v1 = 1 - (band + 1) * 0.25, 1 - band * 0.25
            u0, u1 = run / (high * 4), (run + d) / (high * 4)
            self.add([a, c, c + up, a + up], [n] * 4, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], [(0, 1, 2), (0, 2, 3)], layer, tint)
            run += d

    def ball(self, r, at, layer, tint=WHITE, glow=0.0, size=(1, 1, 1), segs=12, rows=8):
        with self.at(at=at, size=size):
            self.lathe([(math.sin(k / rows * math.pi) * r, -math.cos(k / rows * math.pi) * r) for k in range(rows + 1)], segs, layer, tint, glow=glow, sharp=180)

    def solid(self, verts, tris, layer, tint=WHITE, normals=None, glow=0.0):
        """Any triangles; textured from the side each faces most."""
        v, t = np.asarray(verts, dtype=float), np.asarray(tris, dtype=int)
        g = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
        own = np.zeros_like(v)
        for k in range(3):
            np.add.at(own, t[:, k], g)
        own = unit(own)
        # (given ones, unless they look away from their own faces, as in a fold too fine for the triangles)
        normals = own if normals is None else np.where((np.einsum("ij,ij->i", normals, own) < 0.35)[:, None], own, normals)
        # Each vertex by its own side; those on a border are given twice.
        g = np.abs(np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]]))
        side = np.argmax(g, axis=1)
        for k, (i, j) in enumerate(((2, 1), (0, 2), (0, 1))):
            mine = t[side == k]
            if not len(mine):
                continue
            used, back = np.unique(mine, return_inverse=True)
            self.add(v[used], normals[used], v[used][:, [i, j]] / ACROSS[layer], back.reshape(-1, 3), layer, tint, glow, sure=True)

    def rubble(self, at, size, layer="core", tint=WHITE, seed=0, rough=0.16, sharp=True):
        """A broken block: a box of cut corners, each its own."""
        rng = np.random.default_rng(seed + 17)
        s = np.asarray(size, dtype=float) / 2
        c = np.array([(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)], dtype=float)
        pts = np.concatenate([c * (1, 0.72, 0.72), c * (0.72, 1, 0.72), c * (0.72, 0.72, 1)]) * s
        pts += (rng.random(pts.shape) - 0.5) * 2 * rough * s
        import bmesh
        bm = bmesh.new()
        for p in pts:
            bm.verts.new(p)
        bmesh.ops.convex_hull(bm, input=bm.verts[:])
        bm.verts.ensure_lookup_table()
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bm.normal_update()
        with self.at(y=rng.random() * TAU, at=at):
            # The hull of a box with its corners cut: 26 faces at most, each flat.
            for f in bm.faces:
                q = np.array([v.co for v in f.verts])
                self.face(q, layer, tint)
        bm.free()

    # ---------------------------------------------------------------- the end

    def finish(self, ground=None, rays=40, reach=2.6, ambient=True):
        """One mesh, its equal vertices joined, with how open each lies (0 to 1)."""
        pos, nrm, uv = (np.concatenate(k) for k in (self.pos, self.nrm, self.uv))
        tint, layer, glow, swing, tris = (np.concatenate(k) for k in (self.tint, self.layer, self.glow, self.swing, self.tris))
        # The texture repeats: bring every island near nothing so sixteen bits hold it.
        key = np.round(np.column_stack([pos * 2000, nrm * 60, uv * 2000, tint * 200, layer, glow])).astype(np.int64)
        _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
        back = back.reshape(-1)
        pos, nrm, uv, tint, layer, glow, swing, tris = pos[first], nrm[first], uv[first], tint[first], layer[first], glow[first], swing[first], back[tris]
        g = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        wrong = (np.einsum("ij,ij->i", g, nrm[tris].sum(1)) < 0) & ~np.repeat(self.sure, [len(t) for t in self.tris])
        self.wrong = int(wrong.sum())
        tris[wrong] = tris[wrong][:, ::-1]
        tris = tris[(tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])]
        open_ = occlusion(pos, nrm, tris, ground, rays, reach) if ambient else np.ones(len(pos))
        return {"pos": pos, "nrm": nrm, "uv": uv, "tint": tint, "open": open_, "layer": layer, "glow": glow, "sway": swing, "index": tris}


class _Frame:
    def __init__(self, b, m):
        self.b, self.m = b, m

    def __enter__(self):
        self.keep, self.b.m = self.b.m, self.b.m @ self.m

    def __exit__(self, *_):
        self.b.m = self.keep


def occlusion(pos, nrm, tris, ground, rays, reach):
    """How open each vertex lies: the share of the sky over it, near walls counting most; `ground`: a floor at this height."""
    tree = BVHTree.FromPolygons([tuple(p) for p in pos], [tuple(t) for t in tris.tolist()], epsilon=0.0)
    golden = math.pi * (3 - math.sqrt(5))
    k = np.arange(rays) + 0.5
    up = np.sqrt(1 - k / rays)  # cosine weighted
    flat = np.sqrt(k / rays)
    local = np.column_stack([np.cos(k * golden) * flat, np.sin(k * golden) * flat, up])
    out = np.zeros(len(pos))
    seen = {}
    for i in range(len(pos)):
        n = nrm[i]
        key = (round(pos[i][0], 2), round(pos[i][1], 2), round(pos[i][2], 2), round(n[0], 1), round(n[1], 1), round(n[2], 1))
        if key in seen:
            out[i] = seen[key]
            continue
        t = unit(np.cross(n, (0, 1, 0) if abs(n[1]) < 0.9 else (1, 0, 0)))
        d = local @ np.stack([t, np.cross(n, t), n])
        o = Vector(pos[i] + n * 0.03)
        hit = 0.0
        for q in d:
            _, _, _, far = tree.ray_cast(o, Vector(q), reach)
            if ground is not None and q[1] < -1e-3:
                g = (o[1] - ground) / -q[1]
                if g < reach and (far is None or g < far):
                    far = max(g, 0.0)
            if far is not None:
                hit += 1 - far / reach
        out[i] = seen[key] = max(0.0, 1 - hit / rays * 1.15)
    return out


def curve(points, n):
    """A smooth line through points, n steps."""
    p = np.asarray(points, dtype=float)
    q = np.concatenate([[2 * p[0] - p[1]], p, [2 * p[-1] - p[-2]]])
    out = []
    for t in np.linspace(0, len(p) - 1, n + 1):
        i = min(int(t), len(p) - 2)
        f = t - i
        a, b, c, d = q[i], q[i + 1], q[i + 2], q[i + 3]
        out.append(0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f ** 3))
    return np.array(out)
