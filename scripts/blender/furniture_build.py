# Building blocks of the office's furniture (scripts/blender/furniture.py): hard parts as triangles with their own normals, and
# soft ones as cloth that Blender blows up, drapes and settles. Coordinates are a piece's own: x across, y up, +z the way it
# faces, metres, the floor at 0. Texture coordinates count squares of a stuff's layer (furniture_paint.py).
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

from craft_build import openness, turn
from furniture_paint import INDEX, LAYERS

WHITE = (1.0, 1.0, 1.0)


def srgb(hexed):
    """A colour as the tint's stored value: the shader squares it, close to sRGB's curve."""
    return tuple(int(hexed[i:i + 2], 16) / 255 for i in (1, 3, 5))


class Build:
    """One piece. `mask` says how far an instance's own colour tints what is added (metal never)."""

    def __init__(self, seed=1):
        self.rng = np.random.default_rng(seed)
        self.parts = []
        self.m = Matrix.Identity(4)

    def add(self, pos, nrm, uv, tris, stuff, tint=WHITE, mask=0.0, rough=None, bump=None, lit=np.nan):
        """`lit`: how open all of it is to the light, where working it out at each corner would only blotch a flat thing."""
        m = np.array(self.m)
        n = len(pos)
        pos = np.asarray(pos, dtype=float) @ m[:3, :3].T + m[:3, 3]
        nrm = np.asarray(nrm, dtype=float) @ np.linalg.inv(m[:3, :3])
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
        _, r, metal, deep = LAYERS[stuff]
        row = (INDEX[stuff] / 255, r if rough is None else rough, 1.0 if metal else min(0.49, mask * 0.49), deep if bump is None else bump)
        tint = srgb(tint) if isinstance(tint, str) else tint
        # A square repeats, so a part may be moved by whole ones: kept near 0, a long part still fits the file's range.
        uv = np.asarray(uv, dtype=float)
        uv = uv - np.floor(uv.mean(0))
        self.parts.append((pos, nrm, uv, np.broadcast_to(np.asarray(tint, dtype=float), (n, 3)), np.broadcast_to(np.array(row), (n, 4)), np.asarray(tris, dtype=np.int64).reshape(-1, 3), np.full((n, 1), lit)))

    def squares(self, stuff, along, across):
        """Metres along and across a stuff as its layer's squares."""
        (u, v) = LAYERS[stuff][0]
        return np.stack([np.asarray(along, dtype=float) / u, np.asarray(across, dtype=float) / v], -1)

    # ---------------------------------------------------------------- hard parts

    def bar(self, size, at=(0, 0, 0), x=0.0, y=0.0, z=0.0, stuff="oak", tint=WHITE, chamfer=0.004, **kw):
        """A bar, board or block, its grain along its longest side, its long edges worn round; with no chamfer, twelve triangles."""
        keep, self.m = self.m, self.m @ turn(x, y, z, at)
        size = np.asarray(size, dtype=float)
        g = int(np.argmax(size))
        a, b = [(1, 2), (2, 0), (0, 1)][g]
        half, ha, hb = size[g] / 2, size[a] / 2, size[b] / 2
        c = min(chamfer, ha * 0.6, hb * 0.6)
        if not c:
            shift = self.rng.random(2) * 3
            P, N, uv = [], [], []
            for o in range(3):
                for s in (-1, 1):
                    u, v = (o + 1) % 3, (o + 2) % 3
                    for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                        p, n = np.zeros(3), np.zeros(3)
                        p[o], p[u], p[v], n[o] = s * size[o] / 2, su * size[u] / 2, sv * size[v] / 2, s
                        P.append(p)
                        N.append(n)
                        uv.append((p[a] * 0.2, p[b]) if o == g else (p[g], p[b] if o == a else p[a]))
            uv = np.array(uv)
            self.add(P, N, self.squares(stuff, uv[:, 0], uv[:, 1]) + shift, [t for f in range(6) for t in ((f * 4, f * 4 + 1, f * 4 + 2), (f * 4, f * 4 + 2, f * 4 + 3))], stuff, tint, **kw)
            self.m = keep
            return
        pts, nor = [], []
        for (sa, sb), (na, nb) in (((1, 1), (1, 0)), ((1, 1), (0, 1)), ((-1, 1), (0, 1)), ((-1, 1), (-1, 0)), ((-1, -1), (-1, 0)), ((-1, -1), (0, -1)), ((1, -1), (0, -1)), ((1, -1), (1, 0))):
            pts.append((sa * (ha - c * abs(nb)), sb * (hb - c * abs(na))))
            nor.append((na, nb))
        pts, nor = pts[-1:] + pts, nor[-1:] + nor
        run = np.concatenate([[0], np.cumsum([math.dist(p, q) for p, q in zip(pts, pts[1:])])])
        shift = self.rng.random(2) * 3
        # The ends' corners are worn too: each end is drawn in by the same chamfer.
        rows = [(-half, c), (-half + c, 0), (half - c, 0), (half, c)]
        P, N, along, across = [], [], [], []
        for h, inset in rows:
            for k in range(9):
                p, n = np.zeros(3), np.zeros(3)
                p[g] = h
                p[a], p[b] = pts[k][0] - np.sign(pts[k][0]) * inset * abs(nor[k][0]), pts[k][1] - np.sign(pts[k][1]) * inset * abs(nor[k][1])
                n[a], n[b] = nor[k]
                if inset:
                    n[g] = np.sign(h)
                P.append(p)
                N.append(n)
                along.append(h + half)
                across.append(run[k])
        T = []
        for r in range(3):
            for k in range(8):
                i = r * 9 + k
                T += [(i, i + 9, i + 1), (i + 1, i + 9, i + 10)]
        uv = self.squares(stuff, along, across) + shift
        self.add(P, N, uv, T, stuff, tint, **kw)
        for s, r in ((-1, 0), (1, 27)):
            ring = np.array(P[r:r + 8])
            n = np.zeros(3)
            n[g] = s
            # An end shows the ends of its fibres: squeezed along the grain, so no long grain runs across it.
            self.add(ring, [n] * 8, self.squares(stuff, ring[:, a] * 0.2, ring[:, b]) + shift, [(0, k, k + 1) for k in range(1, 7)], stuff, tint, **kw)
        self.m = keep

    def stick(self, a, b, wide, deep=None, **kw):
        a, b = Vector(a), Vector(b)
        keep = self.m
        self.m = keep @ Matrix.Translation((a + b) / 2) @ (b - a).to_track_quat("Y", "Z").to_matrix().to_4x4()
        self.bar((wide, (b - a).length, deep or wide), **kw)
        self.m = keep

    def grid(self, P, stuff, tint=WHITE, closed=False, uv=None, **kw):
        """A smooth surface through P (rows, cols, 3): along a row, then down the rows, seen with the cross of the two towards you."""
        P = np.asarray(P, dtype=float)
        rows, cols = P.shape[:2]
        down = np.gradient(P, axis=0)
        if closed:
            loop = P[:, :-1]
            along = np.roll(loop, -1, 1) - np.roll(loop, 1, 1)
            along = np.concatenate([along, along[:, :1]], 1)
        else:
            along = np.gradient(P, axis=1)
        N = np.cross(along, down)
        size = np.linalg.norm(N, axis=2, keepdims=True)
        for r in np.nonzero(size[:, :, 0].max(1) < 1e-10)[0]:
            N[r] = N[r + 1 if r == 0 else r - 1].mean(0)
        if uv is None:
            across = np.concatenate([np.zeros((1, cols)), np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=2).mean(1))[:, None] * np.ones((1, cols))])
            widest = np.linalg.norm(np.diff(P, axis=1), axis=2).sum(1).argmax()
            ran = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P[widest], axis=0), axis=1))])
            uv = self.squares(stuff, across, np.broadcast_to(ran, (rows, cols))) + self.rng.random(2)
        i = (np.arange(rows - 1)[:, None] * cols + np.arange(cols - 1)).reshape(-1)
        T = np.stack([i, i + 1, i + cols, i + 1, i + cols + 1, i + cols], 1).reshape(-1, 3)
        p = P.reshape(-1, 3)[T]
        T = T[np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) > 1e-10]
        self.add(P.reshape(-1, 3), N.reshape(-1, 3), np.asarray(uv).reshape(-1, 2), T, stuff, tint, **kw)

    def lathe(self, profile, segs, stuff, tint=WHITE, at=(0, 0, 0), **kw):
        """A turned part: profile [(r, y)] from the bottom outside up, facing out; a point given twice makes a sharp edge."""
        a = np.linspace(0, 2 * math.pi, segs + 1)
        parts, start = [], 0
        for i in range(1, len(profile)):
            if math.dist(profile[i], profile[i - 1]) < 1e-9:
                parts.append((start, i))
                start = i
        parts.append((start, len(profile)))
        keep, self.m = self.m, self.m @ Matrix.Translation(at)
        for s, e in parts:
            if e - s > 1:
                self.grid([np.stack([np.cos(a) * r, np.full(segs + 1, y), -np.sin(a) * r], 1) for r, y in profile[s:e]], stuff, tint, closed=True, **kw)
        self.m = keep

    def tube(self, path, r, sides=6, stuff="metal", tint=WHITE, loop=False, caps=True, squash=1.0, **kw):
        """A round rod, pipe or piping along a path."""
        path = np.asarray(path, dtype=float)
        rs = np.broadcast_to(np.asarray(r, dtype=float), (len(path),)).copy()
        if loop:
            path, rs = np.concatenate([path, path[:1]]), np.concatenate([rs, rs[:1]])
            tang = np.roll(path[:-1], -1, 0) - np.roll(path[:-1], 1, 0)
            tang = np.concatenate([tang, tang[:1]])
        else:
            tang = np.gradient(path, axis=0)
            if caps:
                path, rs, tang = np.concatenate([path[:1], path, path[-1:]]), np.concatenate([[0], rs, [0]]), np.concatenate([tang[:1], tang, tang[-1:]])
        ref, P = None, []
        for p, t, q in zip(path, tang, rs):
            t = t / max(np.linalg.norm(t), 1e-12)
            if ref is None:
                ref = np.array([0, 1.0, 0]) if abs(t[1]) < 0.9 else np.array([1.0, 0, 0])
            ref = ref - t * (ref @ t)
            ref /= np.linalg.norm(ref)
            side = np.cross(t, ref)
            a = np.linspace(0, 2 * math.pi, sides + 1)
            P.append(p + q * (np.cos(a)[:, None] * ref + np.sin(a)[:, None] * side * squash))
        self.grid(P, stuff, tint, closed=True, **kw)

    def soft(self, cloth, stuff, tint=WHITE, **kw):
        """A cloth part that has settled (Cloth.part)."""
        pos, nrm, uv, tris = cloth
        self.add(pos, nrm, self.squares(stuff, uv[:, 0], uv[:, 1]), tris, stuff, tint, **kw)

    # ---------------------------------------------------------------- done

    def finish(self):
        """The piece welded, with how open each vertex is to the light."""
        pos, nrm, uv, tint, stuff, lit = (np.concatenate([p[i] for p in self.parts]) for i in (0, 1, 2, 3, 4, 6))
        assert np.isfinite(pos).all() and np.isfinite(nrm).all(), "a vertex or its normal came to nothing"
        counts = np.cumsum([0] + [len(p[0]) for p in self.parts])
        tris = np.concatenate([p[5] + c for p, c in zip(self.parts, counts)])
        key = np.concatenate([np.round(pos * 10000), np.round(nrm * 60), np.round(uv * 2048), np.round(tint * 255), np.round(stuff * 255), np.round(np.nan_to_num(lit, nan=-1.0) * 255)], 1).astype(np.int64)
        _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
        tris = first[back.reshape(-1)][tris]
        flat = tris.reshape(-1)
        used, at = np.unique(flat, return_index=True)
        order = used[np.argsort(at)]
        to = np.empty(len(pos), dtype=np.int64)
        to[order] = np.arange(len(order))
        tris = to[tris]
        tris = tris[(tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])]
        pos, nrm, uv, tint, stuff, lit = (a[order] for a in (pos, nrm, uv, tint, stuff, lit))
        face = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        wrong = (face * nrm[tris].sum(1)).sum(1) < 0
        tris[wrong] = tris[wrong][:, ::-1]
        return {"pos": pos, "nrm": nrm, "uv": uv, "colour": np.concatenate([tint, np.where(np.isnan(lit), openness(pos, nrm, tris, True)[:, None], lit)], 1), "stuff": stuff, "index": tris}


# -------------------------------------------------------------------- cloth


def box_faces(w, h, d, step):
    """A closed box of square patches, its corners shared: verts, quads, and for each corner of a quad where it lies on its panel (metres)."""
    nx, ny, nz = (max(1, int(round(s / step))) for s in (w, h, d))
    at, verts, quads, flat = {}, [], [], []

    def point(i, j, k):
        if (i, j, k) not in at:
            at[i, j, k] = len(verts)
            verts.append((w * (i / nx - 0.5), h * (j / ny - 0.5), d * (k / nz - 0.5)))
        return at[i, j, k]

    def panel(n, m, place, a, b, o):
        for s in range(n):
            for t in range(m):
                ring = [(s, t), (s + 1, t), (s + 1, t + 1), (s, t + 1)]
                quads.append([point(*place(*q)) for q in ring])
                flat.append([(o + q[0] * a / n, q[1] * b / m) for q in ring])
    panel(nx, nz, lambda s, t: (s, ny, nz - t), w, d, 0)
    panel(nx, nz, lambda s, t: (s, 0, t), w, d, 0.13)
    panel(nx, ny, lambda s, t: (s, t, nz), w, h, 0.07)
    panel(nx, ny, lambda s, t: (nx - s, t, 0), w, h, 0.21)
    panel(nz, ny, lambda s, t: (nx, t, nz - s), d, h, 0.31)
    panel(nz, ny, lambda s, t: (0, t, s), d, h, 0.37)
    seams = []
    for j in (ny, 0):
        ring = [(i, j, nz) for i in range(nx)] + [(nx, j, nz - k) for k in range(nz)] + [(nx - i, j, 0) for i in range(nx)] + [(0, j, k) for k in range(nz)]
        seams.append([at[q] for q in ring])
    return np.array(verts), quads, flat, seams


class Cloth:
    """
    A piece of sewn or loose cloth. `settle` runs Blender's cloth on it; `part` gives what came of it as a light mesh that keeps
    the heavy one's normals, so that folds finer than its triangles still catch the light.
    """

    def __init__(self, verts, quads, flat, seams=()):
        self.verts, self.quads, self.flat, self.seams = np.asarray(verts, dtype=float), quads, flat, seams

    def settle(self, frames=40, pressure=0.0, grow=0.0, stiff=15.0, bend=0.5, hold=None, gravity=1.0, solids=(), crowd=False, mass=0.3):
        """`hold`: how firmly each vertex stays where it was, 0 to 1; `solids`: (verts, faces) it lands on; `grow`: how much larger it is cut than what it covers."""
        scene = bpy.context.scene
        made = []

        def put(name, verts, faces):
            mesh = bpy.data.meshes.new(name)
            # Blender's up is z.
            mesh.from_pydata([(p[0], -p[2], p[1]) for p in verts], [], [list(map(int, f)) for f in faces])
            mesh.update()
            o = bpy.data.objects.new(name, mesh)
            scene.collection.objects.link(o)
            made.append(o)
            return o
        for verts, faces in solids:
            o = put("solid", verts, faces)
            o.modifiers.new("Collision", "COLLISION")
            o.collision.thickness_outer = 0.006
            o.collision.cloth_friction = 12
        cloth = put("cloth", self.verts, self.quads)
        m = cloth.modifiers.new("Cloth", "CLOTH")
        s = m.settings
        s.quality = 8
        s.mass = mass
        s.tension_stiffness = s.compression_stiffness = stiff
        s.shear_stiffness = stiff * 0.5
        s.bending_stiffness = bend
        s.tension_damping = s.compression_damping = s.shear_damping = 8
        s.bending_damping = 0.6
        s.air_damping = 2
        s.shrink_min = s.shrink_max = -grow
        s.effector_weights.gravity = gravity
        if pressure:
            s.use_pressure = True
            s.uniform_pressure_force = pressure
        if hold is not None:
            group = cloth.vertex_groups.new(name="hold")
            for i, w in enumerate(hold):
                if w > 0:
                    group.add([i], float(w), "REPLACE")
            s.vertex_group_mass = "hold"
            s.pin_stiffness = 12
        c = m.collision_settings
        c.use_collision = bool(solids)
        c.distance_min = 0.006
        c.collision_quality = 4
        c.use_self_collision = crowd
        c.self_distance_min = 0.006
        m.point_cache.frame_start, m.point_cache.frame_end = 1, frames
        scene.frame_start, scene.frame_end = 1, frames
        for f in range(1, frames + 1):
            scene.frame_set(f)
        seen = cloth.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        out = np.empty(len(seen.vertices) * 3)
        seen.vertices.foreach_get("co", out)
        out = out.reshape(-1, 3)
        self.verts = np.stack([out[:, 0], out[:, 2], -out[:, 1]], 1)
        for o in made:
            mesh = o.data
            bpy.data.objects.remove(o)
            bpy.data.meshes.remove(mesh)
        scene.frame_set(1)
        return self

    def faces(self):
        q = np.array(self.quads)
        return np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])

    def normals(self, rounds=1):
        t = self.faces()
        f = np.cross(self.verts[t[:, 1]] - self.verts[t[:, 0]], self.verts[t[:, 2]] - self.verts[t[:, 0]])
        n = np.zeros_like(self.verts)
        for k in range(3):
            np.add.at(n, t[:, k], f)
        return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)

    def moved(self, matrix):
        m = np.array(matrix)
        return Cloth(self.verts @ m[:3, :3].T + m[:3, 3], self.quads, self.flat, self.seams)

    def bent(self, f):
        return Cloth(np.array([f(p) for p in self.verts]), self.quads, self.flat, self.seams)

    def part(self, triangles, without=None, closed=True):
        """About this many triangles. `without(middle, normal)`: patches nobody can see, left out. A closed thing must face outwards."""
        full = self.normals()
        if closed:
            t = self.verts[self.faces()] - self.verts.mean(0)
            assert np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum() > 0, "a cloth part is inside out"
        mesh = bpy.data.meshes.new("part")
        mesh.from_pydata([tuple(p) for p in self.verts], [], [list(map(int, q)) for q in self.quads])
        layer = mesh.uv_layers.new(name="uv")
        layer.data.foreach_set("uv", np.array(self.flat, dtype=float).reshape(-1))
        mesh.update()
        o = bpy.data.objects.new("part", mesh)
        bpy.context.scene.collection.objects.link(o)
        d = o.modifiers.new("Decimate", "DECIMATE")
        d.ratio = min(1.0, triangles / (2 * len(self.quads)))
        d.use_collapse_triangulate = True
        seen = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
        seen.calc_loop_triangles()
        pos = np.array([v.co[:] for v in seen.vertices])
        uv = np.empty(len(seen.loops) * 2)
        seen.uv_layers[0].data.foreach_get("uv", uv)
        uv = uv.reshape(-1, 2)
        loops = np.array([t.loops[:] for t in seen.loop_triangles])
        corner = np.array([l.vertex_index for l in seen.loops])
        bpy.data.objects.remove(o)
        bpy.data.meshes.remove(mesh)
        # Each corner's normal is the heavy cloth's where it lies.
        tris = self.faces()
        tree = BVHTree.FromPolygons([tuple(p) for p in self.verts], [tuple(map(int, t)) for t in tris], all_triangles=True)
        nrm = np.empty_like(pos)
        for i, p in enumerate(pos):
            hit, _, face, _ = tree.find_nearest(Vector(p))
            a, b, c = (Vector(self.verts[k]) for k in tris[face])
            v0, v1, v2 = b - a, c - a, hit - a
            d00, d01, d11, d20, d21 = v0 @ v0, v0 @ v1, v1 @ v1, v2 @ v0, v2 @ v1
            det = d00 * d11 - d01 * d01 or 1e-12
            v, w = (d11 * d20 - d01 * d21) / det, (d00 * d21 - d01 * d20) / det
            nrm[i] = full[tris[face]].T @ np.array([1 - v - w, v, w])
        if without is not None:
            p = pos[corner[loops]]
            f = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
            f /= np.maximum(np.linalg.norm(f, axis=1, keepdims=True), 1e-12)
            loops = loops[~np.array([without(m, n) for m, n in zip(p.mean(1), f)])]
        flat = loops.reshape(-1)
        return pos[corner[flat]], nrm[corner[flat]], uv[flat], np.arange(len(flat)).reshape(-1, 3)


def cushion(w, h, d, step=0.016, rise=0.03, frames=40, pressure=7.0, grow=0.05, seed=0, bend=0.6, flat_below=False):
    """A boxed cushion, cut a little larger than its filling and blown up by it, its seams held and its corners creased; its middle stands `rise` over its seams."""
    verts, quads, flat, seams = box_faces(w, h, d, step)
    rng = np.random.default_rng(seed)
    hold = np.zeros(len(verts))
    for ring in seams:
        hold[ring] = 0.35
    # Uneven filling, so no two come out the same.
    lumps = sum(rng.uniform(-1, 1) * np.sin(verts[:, 0] * rng.uniform(4, 11) + verts[:, 2] * rng.uniform(4, 11) + rng.uniform(0, 6)) for _ in range(5))
    verts[:, 1] += np.sign(verts[:, 1]) * 0.0015 * lumps
    c = Cloth(verts, quads, flat, seams).settle(frames, pressure, grow, hold=hold, gravity=0.3, bend=bend)
    y = c.verts[:, 1]
    over = np.maximum(np.abs(y) - h / 2, 0)
    for side in (1, -1):
        mine = (y > 0) == (side > 0)
        k = rise / max(over[mine].max(), 1e-6) * (0.15 if flat_below and side < 0 else 1)
        y[mine] = side * (np.minimum(np.abs(y[mine]), h / 2) + over[mine] * k)
    return c


def padded(w, h, d, r, step=0.03, puff=0.0):
    """A block covered in cloth drawn tight: its edges rounded to r, its faces a little full."""
    verts, quads, flat, seams = box_faces(w, h, d, step)
    half = np.array([w, h, d]) / 2
    inner = np.clip(verts, -(half - r), half - r)
    out = verts - inner
    out *= (r / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9))
    u = np.clip(verts / half, -1, 1)
    full = (1 - u[:, [1, 2, 0]] ** 2) * (1 - u[:, [2, 0, 1]] ** 2)
    on = np.abs(u) > 0.999
    return Cloth(inner + out + np.sign(u) * on * full * puff, quads, flat, seams)


def pillow(w, d, step=0.016, full=1.0, frames=45, seed=0):
    """A throw pillow: two squares sewn round their edge and stuffed, its corners pointed and its seam gathered."""
    nx, nz = int(round(w / step)), int(round(d / step))
    verts, quads, flat, at = [], [], [], {}
    rng = np.random.default_rng(seed)
    for side in (1, -1):
        for i in range(nx + 1):
            for k in range(nz + 1):
                rim = i in (0, nx) or k in (0, nz)
                if rim and side < 0:
                    at[side, i, k] = at[1, i, k]
                    continue
                at[side, i, k] = len(verts)
                u, v = i / nx * 2 - 1, k / nz * 2 - 1
                # Cut a little full along its edges, which stuffing draws in.
                sx, sz = 1 + 0.05 * (1 - v * v), 1 + 0.05 * (1 - u * u)
                verts.append((u * w / 2 * sx, 0 if rim else side * 0.012 * (1 + rng.uniform(-0.2, 0.2)), v * d / 2 * sz))
        for i in range(nx):
            for k in range(nz):
                ring = [(i, k), (i, k + 1), (i + 1, k + 1), (i + 1, k)]
                ring = ring if side > 0 else ring[::-1]
                quads.append([at[side, a, b] for a, b in ring])
                flat.append([(a * w / nx, b * d / nz) for a, b in ring])
    rim = [(i, 0) for i in range(nx)] + [(nx, k) for k in range(nz)] + [(nx - i, nz) for i in range(nx)] + [(0, nz - k) for k in range(nz)]
    c = Cloth(verts, quads, flat, [[at[1, i, k] for i, k in rim]])
    return c.settle(frames, 4.5 * full, 0.0, stiff=12, bend=0.25, gravity=0.0)


def sheet(w, d, step, place):
    """A flat cloth w by d; `place(u, v)` puts it in the air (metres from its middle)."""
    nx, nz = int(round(w / step)), int(round(d / step))
    uv = [[(w * i / nx, d * k / nz) for k in range(nz + 1)] for i in range(nx + 1)]
    verts = [place(u - w / 2, v - d / 2) for row in uv for u, v in row]
    quads, flat = [], []
    for i in range(nx):
        for k in range(nz):
            ring = [(i, k), (i, k + 1), (i + 1, k + 1), (i + 1, k)]
            quads.append([a * (nz + 1) + b for a, b in ring])
            flat.append([uv[a][b] for a, b in ring])
    edge = [(i, 0) for i in range(nx)] + [(nx, k) for k in range(nz)] + [(nx - i, nz) for i in range(nx)] + [(0, nz - k) for k in range(nz)]
    return Cloth(verts, quads, flat, [[a * (nz + 1) + b for a, b in edge]])


def simple(model, triangles):
    """A model's stand-in for casting its shadow: far fewer triangles, drawn in a little so that it never shades the model itself."""
    key = np.round(model["pos"] * 2000).astype(np.int64)
    _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
    mesh = bpy.data.meshes.new("cast")
    faces = back.reshape(-1)[model["index"]]
    faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    mesh.from_pydata([tuple(p) for p in model["pos"][first]], [], [tuple(map(int, f)) for f in faces])
    mesh.validate()
    mesh.update()
    o = bpy.data.objects.new("cast", mesh)
    bpy.context.scene.collection.objects.link(o)
    d = o.modifiers.new("Decimate", "DECIMATE")
    d.ratio = min(1.0, triangles / len(faces))
    seen = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    seen.calc_loop_triangles()
    pos, nrm = np.array([v.co[:] for v in seen.vertices]), np.array([v.normal[:] for v in seen.vertices])
    tris = np.array([t.vertices[:] for t in seen.loop_triangles])
    bpy.data.objects.remove(o)
    bpy.data.meshes.remove(mesh)
    n = len(pos)
    return {"pos": pos - nrm * 0.01, "nrm": nrm, "uv": np.zeros((n, 2)), "colour": np.ones((n, 4)), "stuff": np.zeros((n, 4)), "index": tris}


def block(w, h, d, at, round_=0.0):
    """A plain box for cloth to land on."""
    verts, quads, _, _ = box_faces(w, h, d, max(w, h, d))
    return verts + np.array(at), quads
