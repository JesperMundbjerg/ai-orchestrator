# Building blocks of the craft models (scripts/blender/craft.py): each adds triangles with their own normals, atlas
# coordinates, tint and stuff. Coordinates are the station's own (src/ui/world/crafts.ts): x across, y up, +z away from
# its maker, metres. A Build made with far=True gives the simple version: fewer sides, no chamfers, small things left out.
import math

import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

from craft_paint import uv_of

# tile: (roughness, metalness, how deep its normal map reads)
STUFF = {
    "wood": (0.55, 0, 1), "darkwood": (0.55, 0, 1), "palewood": (0.6, 0, 1), "wornwood": (0.62, 0, 1), "endgrain": (0.8, 0, 0.6),
    "clay": (0.9, 0, 1), "glaze": (0.14, 0, 0.6), "steel": (0.3, 0.6, 0.6), "iron": (0.5, 0.35, 1), "linen": (0.92, 0, 1),
    "bristle": (0.95, 0, 1), "plain": (0.7, 0, 0.5), "concrete": (0.9, 0, 1), "roughstone": (0.92, 0, 1), "stone": (0.6, 0, 1),
    "turnwood": (0.6, 0, 1), "enamel": (0.36, 0, 0.8), "pictures": (0.6, 0, 1), "paint": (0.35, 0, 1),
}
WHITE = (1.0, 1.0, 1.0)


def srgb(hexed):
    """A colour as the tint's stored value: the shader squares it, close to sRGB's curve."""
    return tuple(int(hexed[i:i + 2], 16) / 255 for i in (1, 3, 5))


def turn(x=0, y=0, z=0, at=(0, 0, 0)):
    """The renderer's own order: about y, then x, then z (a part's turn, tilt and roll)."""
    return Matrix.Translation(at) @ Matrix.Rotation(y, 4, "Y") @ Matrix.Rotation(x, 4, "X") @ Matrix.Rotation(z, 4, "Z")


class Build:
    def __init__(self, far=False, seed=1):
        self.far = far
        self.rng = np.random.default_rng(seed)
        self.pos, self.nrm, self.uv, self.tint, self.stuff, self.tris = [], [], [], [], [], []
        self.count = 0
        self.m = Matrix.Identity(4)

    def add(self, pos, nrm, uv, tris, tile, tint=WHITE, mask=0.0, rough=None):
        """pos and nrm (n, 3); uv the tile's own (n, 2); tint one colour or one a vertex; mask how far the instance's colour tints it."""
        n = len(pos)
        m = np.array(self.m)
        pos = np.asarray(pos, dtype=float) @ m[:3, :3].T + m[:3, 3]
        nrm = np.asarray(nrm, dtype=float) @ np.linalg.inv(m[:3, :3])
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
        uv = np.asarray(uv, dtype=float)
        u, v = uv_of(tile, uv[:, 0], uv[:, 1])
        r, metal, bump = STUFF[tile]
        self.pos.append(pos)
        self.nrm.append(nrm)
        self.uv.append(np.stack([u, v], 1))
        self.tint.append(np.broadcast_to(np.asarray(tint, dtype=float), (n, 3)))
        stuff = np.empty((n, 4))
        stuff[:] = (0, r if rough is None else rough, metal, bump)
        stuff[:, 0] = mask
        self.stuff.append(stuff)
        self.tris.append(np.asarray(tris, dtype=np.int64).reshape(-1, 3) + self.count)
        self.count += n

    # ---------------------------------------------------------------- wood and other bars

    def bar(self, size, at=(0, 0, 0), x=0.0, y=0.0, z=0.0, tile="wood", tint=WHITE, chamfer=0.004, end="endgrain", small=False, rough=None):
        """
        A bar or plank, its grain along its longest side, that way's long edges chamfered (shaded round) and its ends
        in end grain. `small` ones are left out of the far version.
        """
        if small and self.far:
            return
        keep, self.m = self.m, self.m @ turn(x, y, z, at)
        size = np.asarray(size, dtype=float)
        g = int(np.argmax(size))
        a, b = [(1, 2), (2, 0), (0, 1)][g]  # g, a, b a right-handed frame
        half, ha, hb = size[g] / 2, size[a] / 2, size[b] / 2
        c = 0.0 if self.far else min(chamfer, ha * 0.6, hb * 0.6)
        pts, nor = [], []
        for (sa, sb), (na, nb) in (((1, 1), (1, 0)), ((1, 1), (0, 1)), ((-1, 1), (0, 1)), ((-1, 1), (-1, 0)), ((-1, -1), (-1, 0)), ((-1, -1), (0, -1)), ((1, -1), (0, -1)), ((1, -1), (1, 0))):
            pts.append((sa * (ha - c * abs(nb)), sb * (hb - c * abs(na))))
            nor.append((na, nb))
        pts, nor = pts[-1:] + pts, nor[-1:] + nor  # from the +a face's near edge, all the way round
        run = np.concatenate([[0], np.cumsum([math.dist(p, q) for p, q in zip(pts, pts[1:])])])
        if run[-1] > 0.3:
            # Too far round for the tile: up over two sides and mirrored down the other two, so a wide plank's grain is no coarser than a post's.
            run = np.minimum(run, run[-1] - run)
        shift = self.rng.random(2)
        us = min(1.0, size[g] / 1.28)
        vs = min(1.0, run.max() / 0.3)
        P, N, UV, T = [], [], [], []
        for k in range(9):
            for s in (-1, 1):
                p, n = np.zeros(3), np.zeros(3)
                p[g], p[a], p[b] = s * half, *pts[k]
                n[a], n[b] = nor[k]
                P.append(p)
                N.append(n)
                UV.append((shift[0] * (1 - us) + us * (s + 1) / 2, shift[1] * (1 - vs) + vs * run[k] / run.max()))
        for k in range(8):
            if c == 0 and k % 2:
                continue  # nothing between two faces that meet
            i = 2 * k
            T += [(i, i + 2, i + 1), (i + 1, i + 2, i + 3)]
        self.add(P, N, UV, T, tile, tint, rough=rough)
        ring = [pts[k] for k in range(8)] if c else [pts[k] for k in (0, 2, 4, 6)]
        for s in (-1, 1):
            P, UV = [], []
            for (pa, pb) in ring:
                p = np.zeros(3)
                p[g], p[a], p[b] = s * half, pa, pb
                P.append(p)
                UV.append((0.5 + pa / 0.24, 0.5 + pb / 0.24))
            n = np.zeros(3)
            n[g] = s
            m = len(ring)
            T = [(0, k, k + 1) if s > 0 else (0, k + 1, k) for k in range(1, m - 1)]
            self.add(P, [n] * m, UV, T, end or tile, tint, rough=rough)
        self.m = keep

    def stick(self, a, b, wide, deep=None, **kw):
        """A bar from one point to another."""
        a, b = Vector(a), Vector(b)
        keep = self.m
        self.m = keep @ Matrix.Translation((a + b) / 2) @ (b - a).to_track_quat("Y", "Z").to_matrix().to_4x4()
        self.bar((wide, (b - a).length, deep or wide), **kw)
        self.m = keep

    # ---------------------------------------------------------------- surfaces

    def grid(self, P, UV, tile, tint=WHITE, closed=False, mask=0.0, rough=None, flip=False):
        """A surface through P (rows, cols, 3), smooth; `closed`: its last column stands where its first does."""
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
        ln = np.linalg.norm(N, axis=2, keepdims=True)
        # A pole (a row drawn to a point) takes its neighbours' normal.
        for r in np.nonzero(ln[:, :, 0].max(1) < 1e-10)[0]:
            N[r] = N[r + 1 if r == 0 else r - 1].mean(0)
        N /= np.maximum(np.linalg.norm(N, axis=2, keepdims=True), 1e-12)
        i = (np.arange(rows - 1)[:, None] * cols + np.arange(cols - 1)).reshape(-1)
        T = np.stack([i, i + 1, i + cols, i + 1, i + cols + 1, i + cols], 1).reshape(-1, 3)
        p = P.reshape(-1, 3)[T]
        T = T[np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) > 1e-10]
        if flip:
            N, T = -N, T[:, ::-1]
        tint = np.asarray(tint, dtype=float)
        self.add(P.reshape(-1, 3), N.reshape(-1, 3), np.asarray(UV, dtype=float).reshape(-1, 2), T, tile, tint.reshape(-1, 3) if tint.ndim == 3 else tint, np.asarray(mask).reshape(-1) if np.ndim(mask) else mask, rough)

    def lathe(self, profile, segs, tile, tint=WHITE, at=(0, 0, 0), mask=0.0, rough=None, u=(0, 1), v=(0, 1), wobble=None, far_segs=8):
        """
        A turned surface: profile [(r, y)] from the bottom outside up (or on, over a rim and down inside), facing out.
        A point given twice makes a sharp edge there. wobble(angle, y) scales the radius.
        """
        if self.far:
            segs = min(segs, far_segs)
        run = [0.0]
        for p, q in zip(profile, profile[1:]):
            run.append(run[-1] + math.dist(p, q))
        a = np.linspace(0, 2 * math.pi, segs + 1)
        parts, start = [], 0
        for i in range(1, len(profile)):
            if run[i] - run[i - 1] < 1e-9:
                parts.append((start, i))
                start = i
        parts.append((start, len(profile)))
        for s, e in parts:
            if e - s < 2:
                continue
            P, UV = [], []
            for i in range(s, e):
                r, y = profile[i]
                k = np.array([wobble(t % (2 * math.pi), y) for t in a]) if wobble else 1.0
                # Clockwise from above, so that along x down (up the profile) points out.
                P.append(np.stack([np.cos(a) * r * k, np.full(segs + 1, y), -np.sin(a) * r * k], 1))
                UV.append(np.stack([u[0] + (u[1] - u[0]) * a / (2 * math.pi), np.full(segs + 1, v[0] + (v[1] - v[0]) * run[i] / max(run[-1], 1e-9))], 1))
            keep, self.m = self.m, self.m @ Matrix.Translation(at)
            self.grid(P, UV, tile, tint, closed=True, mask=mask, rough=rough)
            self.m = keep

    def plate(self, outline, y0, y1, tile, tint=WHITE, edge=0.005, dip=0.0, rough=None, mask=0.0, at=(0, 0, 0), y=0.0, under=True):
        """A flat piece of any outline [(x, z)], counter-clockwise seen from above, its grain along x, its edge eased; dip hollows its top."""
        o = np.asarray(outline, dtype=float)
        o = np.concatenate([o, o[:1]])
        mid = o[:-1].mean(0)
        away = (o - mid) / np.linalg.norm(o - mid, axis=1, keepdims=True)
        rows = [(1.0, 0, y0), (1.0, 0, y1 - edge), (1.0, edge * 0.7, y1)] + ([(0.6, 0, y1 - dip)] if dip and not self.far else [])
        if self.far:
            rows = [(1.0, 0, y0), (1.0, 0, y1)]
        ring = lambda k, inset: mid + (o - mid) * k - away * inset
        shift = self.rng.random(2) * 0.3
        flat = lambda q: np.stack([shift[0] + (q[:, 0] - o[:, 0].min()) / 1.28, shift[1] + (q[:, 1] - o[:, 1].min()) / 0.75], 1)
        keep, self.m = self.m, self.m @ turn(y=y, at=at)
        P, UV = [], []
        for k, inset, h in rows:
            q = ring(k, inset)
            P.append(np.stack([q[:, 0], np.full(len(q), h), q[:, 1]], 1))
            UV.append(flat(q) + np.array([0, (y1 - h) / 0.75]))
        if rows[-1][0] == 1.0 or self.far:
            side, top = P, P[-1]
        else:
            side, top = P[:3], P[-1]
            self.grid([P[2], P[3]], [UV[2], UV[3]], tile, tint, closed=True, rough=rough, mask=mask)
        self.grid(side, UV[:len(side)], tile, tint, closed=True, rough=rough, mask=mask)
        n = len(o) - 1
        for face, up, uv in ((top, 1, UV[-1]), (P[0], -1, UV[0])):
            if up < 0 and not under:
                continue
            T = [(0, i, i + 1) for i in range(1, n - 1)]
            self.add(face[:-1], [(0, up, 0)] * n, uv[:-1], T, tile, tint, mask, rough)
        self.m = keep

    def ball(self, r, at, tile, tint=WHITE, segs=12, rows=8, squash=1.0, **kw):
        rows = 5 if self.far else rows
        self.lathe([(r * math.sin(t), -r * squash * math.cos(t)) for t in np.linspace(0, math.pi, rows)], segs, tile, tint, at, **kw)

    def tube(self, path, r, sides=6, tile="plain", tint=WHITE, small=True, rough=None, caps=False):
        """A round rod or cord along a path; r one radius or one a point."""
        if self.far:
            if small:
                return
            sides, path = 4, path
        path = np.asarray(path, dtype=float)
        rs = np.broadcast_to(np.asarray(r, dtype=float), (len(path),))
        if caps:
            path, rs = np.concatenate([path[:1], path, path[-1:]]), np.concatenate([[0], rs, [0]])
        tang = np.gradient(path[1:-1] if caps else path, axis=0)
        if caps:
            tang = np.concatenate([tang[:1], tang, tang[-1:]])
        ref, P, UV, run = None, [], [], 0.0
        for i, p in enumerate(path):
            t = tang[i] / max(np.linalg.norm(tang[i]), 1e-12)
            if ref is None:
                ref = np.array([0, 1.0, 0]) if abs(t[1]) < 0.9 else np.array([1.0, 0, 0])
            ref = ref - t * (ref @ t)
            ref /= np.linalg.norm(ref)
            side = np.cross(t, ref)
            a = np.linspace(0, 2 * math.pi, sides + 1)
            P.append(p + rs[i] * (np.cos(a)[:, None] * ref + np.sin(a)[:, None] * side))
            run += np.linalg.norm(p - path[i - 1]) if i else 0
            UV.append(np.stack([a / (2 * math.pi), np.full(sides + 1, min(1.0, run / 0.4))], 1))
        self.grid(P, UV, tile, tint, closed=True, rough=rough, flip=False)

    def blob(self, r, at, tile, tint=WHITE, rise=0.004, segs=10, seed=0, rough=None, stretch=1.0, mask=0.0):
        """A splash or a smear lying flat: an uneven round edge, a little raised."""
        if self.far:
            return
        rng = np.random.default_rng(seed)
        a = np.linspace(0, 2 * math.pi, segs + 1)
        k = 1 + sum(amp * np.sin(n * a + rng.uniform(0, 6.3)) for n, amp in ((2, 0.13), (3, 0.1), (5, 0.05)))
        P = [np.stack([np.cos(a) * r * k * q * stretch, np.full(segs + 1, h), -np.sin(a) * r * k * q], 1) for q, h in ((1.0, 0.0), (0.8, rise), (0.0, rise))]
        UV = [np.stack([0.5 + np.cos(a) * q * 0.3, 0.5 + np.sin(a) * q * 0.3], 1) for q in (1.0, 0.8, 0.0)]
        keep, self.m = self.m, self.m @ Matrix.Translation(at)
        self.grid(P, UV, tile, tint, closed=True, rough=rough, mask=mask)
        self.m = keep

    # ---------------------------------------------------------------- done

    def finish(self, floor=True):
        """The model welded, with how open each vertex is to the light: {pos, nrm, uv, colour (tint, openness), stuff, index}."""
        pos, nrm, uv = np.concatenate(self.pos), np.concatenate(self.nrm), np.concatenate(self.uv)
        assert np.isfinite(pos).all() and np.isfinite(nrm).all(), "a vertex or its normal came to nothing"
        tint, stuff, tris = np.concatenate(self.tint), np.concatenate(self.stuff), np.concatenate(self.tris)
        key = np.concatenate([np.round(pos * 20000), np.round(nrm * 100), np.round(uv * 8192), np.round(tint * 255), np.round(stuff * 255)], 1).astype(np.int64)
        _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
        back = back.reshape(-1)
        tris = first[back][tris]
        # In the order the triangles first use them.
        flat = tris.reshape(-1)
        used, at = np.unique(flat, return_index=True)
        order = used[np.argsort(at)]
        to = np.empty(len(pos), dtype=np.int64)
        to[order] = np.arange(len(order))
        tris = to[tris]
        tris = tris[(tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])]
        pos, nrm, uv, tint, stuff = pos[order], nrm[order], uv[order], tint[order], stuff[order]
        # Every triangle faces the way its corners' normals do.
        face = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        back = (face * nrm[tris].sum(1)).sum(1) < 0
        if back.mean() > 0.02:
            print(f"crafts: {back.sum()} of {len(tris)} triangles were turned to face their normals")
        tris[back] = tris[back][:, ::-1]
        return {"pos": pos, "nrm": nrm, "uv": uv, "colour": np.concatenate([tint, openness(pos, nrm, tris, floor)[:, None]], 1), "stuff": stuff, "index": tris}


# Directions over the half-sphere, evenly spread, more of them near the normal.
def _rays(n):
    out = []
    for i in range(n):
        z = math.sqrt(1 - (i + 0.5) / n)
        r, a = math.sqrt(1 - z * z), i * math.pi * (3 - math.sqrt(5))
        out.append((r * math.cos(a), r * math.sin(a), z))
    return np.array(out)


RAYS = _rays(40)


def openness(pos, nrm, tris, floor, reach=0.45):
    verts, faces = [tuple(p) for p in pos], [tuple(int(i) for i in t) for t in tris]
    if floor:
        n = len(verts)
        verts += [(-3, 0, -3), (3, 0, -3), (3, 0, 3), (-3, 0, 3)]
        faces += [(n, n + 2, n + 1), (n, n + 3, n + 2)]
    tree = BVHTree.FromPolygons(verts, faces, all_triangles=True)
    s = np.cross(nrm, np.where(np.abs(nrm[:, 1:2]) < 0.9, [[0.0, 1.0, 0.0]], [[1.0, 0.0, 0.0]]))
    s /= np.linalg.norm(s, axis=1, keepdims=True)
    t = np.cross(nrm, s)
    dirs = (RAYS[None, :, 0:1] * s[:, None] + RAYS[None, :, 1:2] * t[:, None] + RAYS[None, :, 2:] * nrm[:, None]).tolist()
    starts, cast = (pos + nrm * 0.0015).tolist(), tree.ray_cast
    out = np.empty(len(pos))
    for i, start in enumerate(starts):
        shut = 0.0
        for d in dirs[i]:
            far = cast(start, d, reach)[3]
            if far is not None:
                shut += 1 - (far / reach) ** 1.5 * 0.8
        out[i] = 1 - shut / len(RAYS)
    return out
