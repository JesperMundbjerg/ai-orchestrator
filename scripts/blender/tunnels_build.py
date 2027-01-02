# How the tunnels' dressing is made (scripts/blender/tunnels.py): triangles from paths, profiles and distances, in the
# game's own axes (x right, y up, z towards the viewer, metres), each vertex with its texture place, tint, stuff, what it
# gives of light, how much it sways and how open it lies. Pure numpy but for Blender's ray casting and decimation.
import math

import bmesh
import bpy
import numpy as np
import openvdb as vdb
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from tunnels_paint import ACROSS, LAYER

TAU = math.tau
WHITE = (1.0, 1.0, 1.0)
UP = np.array([0.0, 1.0, 0.0])


def v3(*a):
    return np.array(a, dtype=float)


def unit(v):
    v = np.asarray(v, dtype=float)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def spline(points, n):
    """A smooth line through points, n + 1 places on it."""
    p = np.asarray(points, dtype=float)
    q = np.concatenate([[2 * p[0] - p[1]], p, [2 * p[-1] - p[-2]]])
    out = []
    for t in np.linspace(0, len(p) - 1, n + 1):
        i = min(int(t), len(p) - 2)
        f = t - i
        a, b, c, d = q[i:i + 4]
        out.append(0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f ** 3))
    return np.array(out)


def frames(path):
    """Unit tangents and two sides that turn as little as they can along the path."""
    t = unit(np.gradient(path, axis=0))
    u = np.zeros_like(t)
    a = np.cross(t[0], UP if abs(t[0][1]) < 0.9 else (1, 0, 0))
    u[0] = unit(a)
    for i in range(1, len(t)):
        u[i] = unit(u[i - 1] - t[i] * np.dot(u[i - 1], t[i]))
    return t, u, np.cross(t, u)


def turn(x=0.0, y=0.0, z=0.0):
    cx, sx, cy, sy, cz, sz = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return ry @ rx @ rz


class Build:
    def __init__(self, seed):
        self.rng = np.random.default_rng(seed)
        self.parts = []
        self.m, self.o = np.eye(3), np.zeros(3)

    # ------------------------------------------------------------ where the next things stand
    def at(self, o=(0, 0, 0), m=None, size=1.0):
        return _At(self, np.asarray(o, dtype=float), (np.eye(3) if m is None else m) * size)

    def add(self, pos, nrm, uv, tris, layer, tint=WHITE, glow=0, sway=0.0, phase=0.0):
        pos = np.asarray(pos, dtype=float)
        n = len(pos)
        full = lambda v, w: np.broadcast_to(np.asarray(v, dtype=float), (n, w) if w else (n,)).copy()
        turned = unit(np.asarray(nrm, dtype=float) @ np.linalg.inv(self.m))
        uv = np.asarray(uv, dtype=float)
        uv = uv - np.floor(uv.min(0))
        self.parts.append((pos @ self.m.T + self.o, turned, uv, full(tint, 3), full(LAYER[layer], 0), full(glow, 0), full(sway, 0), full(phase, 0), np.asarray(tris, dtype=int)))

    # ------------------------------------------------------------ shapes
    def grid(self, P, uv, layer, around=False, **kw):
        """A net of rows × columns. `around`: the last column meets the first (P repeats it)."""
        P = np.asarray(P, dtype=float)
        r, c = P.shape[:2]
        du, dv = np.gradient(P, axis=1), np.gradient(P, axis=0)
        if around:
            du[:, 0] = du[:, -1] = (P[:, 1] - P[:, -2]) / 2
        n = np.cross(du, dv)
        bad = np.linalg.norm(n, axis=-1) < 1e-10
        if bad.any():
            mean = P.mean((0, 1))
            n[bad] = (P - mean)[bad]
        i = np.arange((r - 1) * c).reshape(r - 1, c)[:, :-1].ravel()
        tris = np.concatenate([np.stack([i, i + 1, i + c + 1], 1), np.stack([i, i + c + 1, i + c], 1)])
        flat = {k: (np.broadcast_to(v, (r, c) + np.shape(v)[2:]).reshape((r * c,) + np.shape(v)[2:]) if np.ndim(v) >= 2 else v) for k, v in kw.items()}
        self.add(P.reshape(-1, 3), unit(n).reshape(-1, 3), np.asarray(uv, dtype=float).reshape(-1, 2), tris, layer, **flat)

    def tube(self, path, radii, sides, layer, flat=1.0, lumps=0.0, sway=None, tint=WHITE, **kw):
        """A tube along a path; `flat` squeezes it, `lumps` makes it uneven. `sway`: one number a place on the path."""
        path = np.asarray(path, dtype=float)
        n = len(path)
        r = np.broadcast_to(np.asarray(radii, dtype=float), (n,)).copy()
        t, u, w = frames(path)
        a = np.linspace(0, TAU, sides + 1)
        across = ACROSS[layer]
        along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]) / across
        turns = max(1, round(TAU * r.max() / across))
        ph = self.rng.random(3) * TAU
        bump = 1 + lumps * (np.sin(3 * a[None, :] + ph[0] + along[:, None] * 2.3) + np.sin(2 * a[None, :] + ph[1] - along[:, None] * 5.1)) * 0.5
        bump[:, -1] = bump[:, 0]
        P = path[:, None, :] + (r[:, None] * bump)[..., None] * (np.cos(a)[None, :, None] * u[:, None, :] * flat + np.sin(a)[None, :, None] * w[:, None, :])
        uv = np.stack([np.broadcast_to(a / TAU * turns, (n, sides + 1)), np.broadcast_to(along[:, None], (n, sides + 1))], -1)
        if sway is not None:
            kw["sway"] = np.broadcast_to(np.broadcast_to(np.asarray(sway, dtype=float), (n,))[:, None], (n, sides + 1))
        if np.ndim(tint) == 2:
            tint = np.broadcast_to(np.asarray(tint)[:, None, :], (n, sides + 1, 3))
        self.grid(P, uv, layer, around=True, tint=tint, **kw)

    def leaf(self, path, widths, face, layer="leaf", cup=0.15, curl=0.0, sway=None, tint=WHITE, thin=False, **kw):
        """A strip along a path, three places across (two if `thin`), seen from both sides (the material is double sided). `face`: the way its front looks."""
        path, widths = np.asarray(path, dtype=float), np.asarray(widths, dtype=float)
        n = len(path)
        t = unit(np.gradient(path, axis=0))
        f = np.broadcast_to(np.asarray(face, dtype=float), (n, 3))
        side = unit(np.cross(t, f))
        front = np.cross(side, t)
        ph = self.rng.random() * TAU
        wave = np.sin(np.arange(n) * 1.9 + ph)[:, None] * curl * widths[:, None]
        across = [0.02, 0.5, 0.98]
        P = np.stack([path - side * widths[:, None] + front * (cup * widths[:, None] + wave), path, path + side * widths[:, None] + front * (cup * widths[:, None] - wave)], 1)
        if thin:
            P, across = P[:, [0, 2]], [0.02, 0.98]
        c = len(across)
        v = np.linspace(0, max(1, round(np.linalg.norm(np.diff(path, axis=0), axis=1).sum() / ACROSS[layer])), n)
        uv = np.stack([np.broadcast_to(across, (n, c)), np.broadcast_to(v[:, None], (n, c))], -1)
        if sway is not None:
            kw["sway"] = np.broadcast_to(np.asarray(sway, dtype=float)[:, None], (n, c))
        if np.ndim(tint) == 2:
            tint = np.broadcast_to(np.asarray(tint)[:, None, :], (n, c, 3))
        self.grid(P, uv, layer, tint=tint, **kw)

    def lathe(self, profile, sides, layer, sharp=35, arc=TAU, **kw):
        """A profile of (radius, height) turned round y; edges sharper than `sharp` degrees stay edges."""
        p = np.asarray(profile, dtype=float)
        a = np.linspace(0, arc, sides + 1)
        runs, start = [], 0
        for i in range(1, len(p) - 1):
            d0, d1 = unit(p[i] - p[i - 1]), unit(p[i + 1] - p[i])
            if np.dot(d0, d1) < math.cos(math.radians(sharp)):
                runs.append(p[start:i + 1])
                start = i
        runs.append(p[start:])
        across, v0 = ACROSS[layer], 0.0
        turns = max(1, round(arc * p[:, 0].max() / across))
        for q in runs:
            step = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))]) / across
            P = np.stack([q[:, 0:1] * np.cos(a), np.broadcast_to(q[:, 1:2], (len(q), sides + 1)), -q[:, 0:1] * np.sin(a)], -1)
            # The normal from the profile itself, so a point at the axis has one too.
            d = unit(np.gradient(q, axis=0))
            nr = np.stack([d[:, 1:2] * np.cos(a), np.broadcast_to(-d[:, 0:1], (len(q), sides + 1)), -d[:, 1:2] * np.sin(a)], -1)
            uv = np.stack([np.broadcast_to(a / arc * turns, (len(q), sides + 1)), np.broadcast_to((v0 + step)[:, None], (len(q), sides + 1))], -1)
            c, r = sides + 1, len(q)
            i = np.arange((r - 1) * c).reshape(r - 1, c)[:, :-1].ravel()
            tris = np.concatenate([np.stack([i, i + 1, i + c + 1], 1), np.stack([i, i + c + 1, i + c], 1)])
            self.add(P.reshape(-1, 3), nr.reshape(-1, 3), uv.reshape(-1, 2), tris, layer, **kw)
            v0 += step[-1]

    def flat(self, corners, layer, **kw):
        """One flat face, its corners in order."""
        c = np.asarray(corners, dtype=float)
        n = unit(np.cross(c[1] - c[0], c[2] - c[0]))
        u = unit(c[1] - c[0])
        w = np.cross(n, u)
        uv = np.stack([(c - c[0]) @ u, (c - c[0]) @ w], 1) / ACROSS[layer]
        self.add(c, np.broadcast_to(n, c.shape), uv, [(0, i, i + 1) for i in range(1, len(c) - 1)], layer, **kw)

    def box(self, size, layer, bevel=0.02, worn=0.0, **kw):
        """A block on the origin's floor (y from 0), its edges cut; `worn` moves its corners a little."""
        w, h, d = (s / 2 for s in size)
        off = (self.rng.random((2, 2, 2, 3)) - 0.5) * 2 * worn
        b = min(bevel, w * 0.9, h * 0.9, d * 0.9)
        key = lambda i, j, k: v3((2 * i - 1) * w, (2 * j) * h, (2 * k - 1) * d) + off[i, j, k]
        face = {}
        for ax in range(3):
            for s in (0, 1):
                o = [a for a in range(3) if a != ax]
                loop = []
                for p, q in ((0, 0), (1, 0), (1, 1), (0, 1)):
                    c = [0, 0, 0]
                    c[ax], c[o[0]], c[o[1]] = s, p, q
                    at = key(*c)
                    at[o[0]] += b * (1 - 2 * p)
                    at[o[1]] += b * (1 - 2 * q)
                    loop.append((tuple(c), at))
                out = np.zeros(3)
                out[ax] = 2 * s - 1
                pts = [x for _, x in loop]
                if np.dot(np.cross(pts[1] - pts[0], pts[2] - pts[0]), out) < 0:
                    pts = pts[::-1]
                self.flat(pts, layer, **kw)
                for c, x in loop:
                    face[(ax, s, c)] = x
        mid = v3(0, h, 0)
        def quad(pts):
            pts = [np.asarray(p) for p in pts]
            if np.dot(np.cross(pts[1] - pts[0], pts[2] - pts[0]), np.mean(pts, 0) - mid) < 0:
                pts = pts[::-1]
            self.flat(pts, layer, **kw)
        for ax in range(3):
            o = [a for a in range(3) if a != ax]
            for p in (0, 1):
                for q in (0, 1):
                    c0, c1 = [0, 0, 0], [0, 0, 0]
                    c0[ax], c1[ax] = 0, 1
                    for c in (c0, c1):
                        c[o[0]], c[o[1]] = p, q
                    c0, c1 = tuple(c0), tuple(c1)
                    quad([face[(o[0], p, c0)], face[(o[0], p, c1)], face[(o[1], q, c1)], face[(o[1], q, c0)]])
        for i in (0, 1):
            for j in (0, 1):
                for k in (0, 1):
                    quad([face[(0, i, (i, j, k))], face[(1, j, (i, j, k))], face[(2, k, (i, j, k))]])

    def solid(self, verts, tris, layer, normals=None, **kw):
        """Any triangles, textured from the side each faces most."""
        v, t = np.asarray(verts, dtype=float), np.asarray(tris, dtype=int)
        g = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
        if normals is None:
            normals = np.zeros_like(v)
            for k in range(3):
                np.add.at(normals, t[:, k], g)
            normals = unit(normals)
        side = np.argmax(np.abs(g), axis=1)
        for k, (i, j) in enumerate(((2, 1), (0, 2), (0, 1))):
            mine = t[side == k]
            if not len(mine):
                continue
            used, back = np.unique(mine, return_inverse=True)
            own = {n: (np.asarray(a)[used] if np.ndim(a) >= 1 and len(np.asarray(a)) == len(v) else a) for n, a in kw.items()}
            self.add(v[used], normals[used], v[used][:, [i, j]] / ACROSS[layer], back.reshape(-1, 3), layer, **own)

    def carved(self, field, low, high, cell, layer, triangles, tint=None, **kw):
        """A shape given by its distance (negative inside), as about `triangles` triangles."""
        low, high = np.asarray(low, dtype=float), np.asarray(high, dtype=float)
        n = np.ceil((high - low) / cell).astype(int) + 1
        x, y, z = np.meshgrid(*(low[i] + np.arange(n[i]) * cell for i in range(3)), indexing="ij")
        d = field(x, y, z)
        g = vdb.FloatGrid(background=float(cell * 3))
        g.copyFromArray(np.clip(d, -cell * 3, cell * 3).astype(np.float32))
        pts, quads = g.convertToQuads(isovalue=0.0)
        v = np.asarray(pts, dtype=float) * cell + low
        bm = bmesh.new()
        made = [bm.verts.new(p) for p in v]
        for q in quads:
            bm.faces.new([made[i] for i in q])
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        me = bpy.data.meshes.new("carved")
        bm.to_mesh(me)
        bm.free()
        ob = bpy.data.objects.new("carved", me)
        bpy.context.scene.collection.objects.link(ob)
        mod = ob.modifiers.new("fewer", "DECIMATE")
        mod.ratio = min(1.0, triangles / max(1, len(me.polygons)))
        done = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
        co, tr = np.zeros(len(done.vertices) * 3), np.zeros(len(done.polygons) * 3, dtype=np.int32)
        done.vertices.foreach_get("co", co)
        done.polygons.foreach_get("vertices", tr)
        v, t = co.reshape(-1, 3).copy(), tr.reshape(-1, 3).copy()
        bpy.data.objects.remove(ob)
        # Outwards, by the distance's own slope.
        e = cell * 0.7
        nn = np.stack([field(v[:, 0] + (e if k == 0 else 0), v[:, 1] + (e if k == 1 else 0), v[:, 2] + (e if k == 2 else 0)) - field(v[:, 0] - (e if k == 0 else 0), v[:, 1] - (e if k == 1 else 0), v[:, 2] - (e if k == 2 else 0)) for k in range(3)], 1)
        nn = unit(nn)
        if tint is not None:
            kw["tint"] = tint(v)
        self.solid(v, t, layer, normals=nn, **kw)

    # ------------------------------------------------------------ the end
    def finish(self, ground=None, rays=32, reach=1.6):
        pos, nrm, uv, tint, layer, glow, sway, phase = (np.concatenate([p[i] for p in self.parts]) for i in range(8))
        tris, n = [], 0
        for p in self.parts:
            tris.append(p[8] + n)
            n += len(p[0])
        tris = np.concatenate(tris)
        key = np.round(np.column_stack([pos * 3000, nrm * 60, uv * 2000, tint * 200, layer, glow, sway * 200, phase * 100])).astype(np.int64)
        _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
        back = back.reshape(-1)
        pos, nrm, uv, tint, layer, glow, sway, phase, tris = pos[first], nrm[first], uv[first], tint[first], layer[first], glow[first], sway[first], phase[first], back[tris]
        g = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        # Faces look the way their normals do.
        wrong = np.einsum("ij,ij->i", g, nrm[tris].sum(1)) < 0
        tris[wrong] = tris[wrong][:, ::-1]
        tris = tris[np.linalg.norm(g, axis=1) > 1e-9]
        return {"pos": pos, "nrm": nrm, "uv": uv, "tint": tint, "open": openness(pos, nrm, tris, ground, rays, reach), "layer": layer, "glow": glow, "sway": sway, "phase": phase % 1.0, "index": tris}


class _At:
    def __init__(self, b, o, m):
        self.b, self.o, self.m = b, o, m

    def __enter__(self):
        self.keep = (self.b.m, self.b.o)
        self.b.o = self.b.m @ self.o + self.b.o
        self.b.m = self.b.m @ self.m

    def __exit__(self, *_):
        self.b.m, self.b.o = self.keep


def openness(pos, nrm, tris, ground, rays, reach):
    """How open each vertex lies, 0 to 1: the share of what it faces that is free of its own piece (and of a floor at `ground`)."""
    if not rays:
        return np.ones(len(pos))
    tree = BVHTree.FromPolygons([tuple(p) for p in pos], [tuple(t) for t in tris.tolist()], epsilon=0.0)
    k = np.arange(rays) + 0.5
    a, flat = k * math.pi * (3 - math.sqrt(5)), np.sqrt(k / rays)
    local = np.column_stack([np.cos(a) * flat, np.sin(a) * flat, np.sqrt(1 - k / rays)])
    out = np.zeros(len(pos))
    for i, n in enumerate(nrm):
        t = unit(np.cross(n, UP if abs(n[1]) < 0.9 else (1, 0, 0)))
        o, hit = Vector(pos[i] + n * 0.015), 0.0
        for q in local @ np.stack([t, np.cross(n, t), n]):
            far = tree.ray_cast(o, Vector(q), reach)[3]
            if ground is not None and q[1] < -1e-3:
                g = max(0.0, (o[1] - ground) / -q[1])
                if g < reach and (far is None or g < far):
                    far = g
            if far is not None:
                hit += 1 - far / reach
        out[i] = max(0.0, 1 - hit / rays * 1.1)
    return out
