# From the people's shapes (people_body.py, people_wear.py) to meshes: decimated, unwrapped, bound to
# their bones and shaded by how open each point is to the sky. Used by people.py; the fishermen's
# fishing.py has the same steps.
import heapq
import math

import bmesh
import bpy
import numpy as np

# What a part's skin follows: each bone's line to the next joint, and how far round it reaches.
TRUNK = {"pelvis": ("spine", 0.14), "spine": ("chest", 0.13), "chest": ("neck", 0.15)}
ARMS = {"upper": ("fore", 0.072), "fore": ("hand", 0.070)}
LEGS = {"thigh": ("shin", 0.10), "shin": ("foot", 0.098)}
# Between two bones that bend against each other lies one that takes half the turn, so a raised arm
# keeps its shoulder and a bent knee its roundness (people/skeleton.ts turns them the same way).
HALVES = {"shoulder": ("chest", "upper"), "elbow": ("upper", "fore"), "hip": ("pelvis", "thigh"), "knee": ("thigh", "shin")}


def B(p):
    return (float(p[0]), float(-p[2]), float(p[1]))


def select(*objs):
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]


def to_object(name, verts, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in verts], [], faces)
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def game_verts(me):
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    return np.stack([co[:, 0], co[:, 2], -co[:, 1]], axis=1)


def triangles(me):
    return np.array([q.vertices[:] for q in me.polygons], dtype=np.int64)


def cleaned(name, verts, faces, drop=None, crumbs=True):
    """A triangulated object of the mesh without its crumbs (a voxel or two across) and without the
    faces all of whose corners `drop(points)` says nobody sees."""
    obj = to_object(name, verts, faces)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    if crumbs:
        seen, islands = set(), []
        for v in bm.verts:
            if v in seen:
                continue
            stack, isle = [v], []
            seen.add(v)
            while stack:
                q = stack.pop()
                isle.append(q)
                for e in q.link_edges:
                    o = e.other_vert(q)
                    if o not in seen:
                        seen.add(o)
                        stack.append(o)
            islands.append(isle)
        most = max(len(i) for i in islands)
        small = [v for i in islands if len(i) < most * 0.02 for v in i]
        if small:
            bmesh.ops.delete(bm, geom=small, context="VERTS")
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if drop is not None:
        bm.verts.ensure_lookup_table()
        p = np.array([v.co[:] for v in bm.verts])
        for v, o in zip(bm.verts, drop(np.stack([p[:, 0], p[:, 2], -p[:, 1]], axis=1))):
            v.tag = bool(o)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(v.tag for v in f.verts)], context="FACES")
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bm.to_mesh(obj.data)
    bm.free()
    return obj


def decimate(obj, target):
    n = len(obj.data.polygons)
    if n > target:
        mod = obj.modifiers.new("d", "DECIMATE")
        mod.ratio = target / n
        mod.use_collapse_triangulate = True
        select(obj)
        bpy.ops.object.modifier_apply(modifier="d")
    return obj


def copy_of(obj, name):
    new = obj.copy()
    new.data = obj.data.copy()
    new.name = name
    bpy.context.scene.collection.objects.link(new)
    return new


def charts(me, most=22, flat=0.30):
    """A chart's number for each triangle: few, each facing about one way (grown from seeds round their
    own mean directions, a new seed where the worst triangle is), so few vertices lie on a seam."""
    n = len(me.polygons)
    N, A = np.empty(n * 3), np.empty(n)
    me.polygons.foreach_get("normal", N)
    me.polygons.foreach_get("area", A)
    N = N.reshape(-1, 3)
    edges = {}
    for f, p in enumerate(me.polygons):
        for e in p.edge_keys:
            edges.setdefault(e, []).append(f)
    near = [[] for _ in range(n)]
    for fs in edges.values():
        for a in fs:
            for b in fs:
                if a != b:
                    near[a].append(b)
    # A seed for each loose piece.
    label, seeds = np.full(n, -1), []
    for f in range(n):
        if label[f] < 0:
            seeds.append(f)
            stack = [f]
            label[f] = 0
            while stack:
                for b in near[stack.pop()]:
                    if label[b] < 0:
                        label[b] = 0
                        stack.append(b)
    pieces = len(seeds)
    while True:
        for _ in range(4):
            mean = N[seeds].copy()
            label[:] = -1
            heap = [(0.0, f, c) for c, f in enumerate(seeds)]
            heapq.heapify(heap)
            while heap:
                _, f, c = heapq.heappop(heap)
                if label[f] >= 0:
                    continue
                label[f] = c
                for b in near[f]:
                    if label[b] < 0:
                        heapq.heappush(heap, (1 - float(N[b] @ mean[c]), b, c))
            total = np.zeros((len(seeds), 3))
            np.add.at(total, label, N * A[:, None])
            total /= np.maximum(np.linalg.norm(total, axis=1, keepdims=True), 1e-12)
            fit = (N * total[label]).sum(1)
            for c in range(len(seeds)):
                own = np.nonzero(label == c)[0]
                if len(own):
                    seeds[c] = int(own[np.argmax(fit[own])])
        # Single stray triangles are let be: what counts is a neighbourhood facing away.
        calm = np.array([(fit[f] + sum(fit[b] for b in near[f])) / (1 + len(near[f])) for f in range(n)])
        worst = int(np.argmin(calm))
        if calm[worst] > flat or len(seeds) >= most + pieces:
            return label
        seeds.append(worst)


def folded(obj, label):
    """The triangles that lie over another of their own island, of each two the one turned further from the island's own way."""
    me = obj.data
    loops = np.array([p.loop_indices[:] for p in me.polygons])
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    uv = (uv - uv.min(0)) / np.ptp(uv, axis=0).max() * 2400
    N = np.array([p.normal[:] for p in me.polygons]) * np.array([p.area for p in me.polygons])[:, None]
    ways = np.zeros((label.max() + 1, 3))
    np.add.at(ways, label, N)
    off = -np.einsum("ij,ij->i", N, ways[label]) / np.maximum(np.linalg.norm(N, axis=1) * np.linalg.norm(ways[label], axis=1), 1e-12)
    first, out = {}, set()
    for f, (a, b, c) in enumerate(uv[loops]):
        d = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        if abs(d) < 1e-9:
            continue
        low, high = np.ceil(np.min((a, b, c), axis=0) - 0.5).astype(int), np.floor(np.max((a, b, c), axis=0) - 0.5).astype(int)
        x, y = np.meshgrid(np.arange(low[0], high[0] + 1), np.arange(low[1], high[1] + 1))
        px, py = x + 0.5 - a[0], y + 0.5 - a[1]
        u, w = (px * (c[1] - a[1]) - py * (c[0] - a[0])) / d, ((b[0] - a[0]) * py - (b[1] - a[1]) * px) / d
        for at in zip(x[(u > 0.01) & (w > 0.01) & (u + w < 0.99)].tolist(), y[(u > 0.01) & (w > 0.01) & (u + w < 0.99)].tolist()):
            at = (*at, int(label[f]))
            other = first.setdefault(at, f)
            if other != f:
                out.add(f if off[f] > off[other] else other)
    return out


def unwrap(obj, density):
    """Islands laid out at `density` times their real size, so a face gets more texels than a sleeve; whatever
    of one folds over itself is cut out as an island of its own, so no two places share their paint (locks may)."""
    label = charts(obj.data)
    laid(obj, density, label)
    for _ in range(0 if obj.name.startswith("locks") else 6):
        out = folded(obj, label)
        if not out:
            break
        at = {}
        for f in out:
            for v in obj.data.polygons[f].vertices:
                at.setdefault(v, []).append(f)
        fresh = int(label.max()) + 1
        while out:
            # Those that touch and came from one island stay together.
            stack = [out.pop()]
            was = label[stack[0]]
            while stack:
                f = stack.pop()
                label[f] = fresh
                for v in obj.data.polygons[f].vertices:
                    for g in at[v]:
                        if g in out and label[g] == was:
                            out.discard(g)
                            stack.append(g)
            fresh += 1
        laid(obj, density, label)
    return len(set(label))


def laid(obj, density, label):
    """The islands `label` gives, flattened and packed, at their size."""
    me, borders = obj.data, {}
    for f, p in enumerate(me.polygons):
        for e in p.edge_keys:
            borders.setdefault(e, set()).add(int(label[f]))
    for e in me.edges:
        e.use_seam = len(borders.get(tuple(sorted(e.vertices)), ())) > 1
    select(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.unwrap(method="ANGLE_BASED", margin=0.002)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    loops = np.array([p.loop_indices[:] for p in me.polygons])
    a, b, c = (uv[loops[:, i]] for i in range(3))
    flat = np.abs((b - a)[:, 0] * (c - a)[:, 1] - (b - a)[:, 1] * (c - a)[:, 0]).sum() / 2
    real = sum(p.area for p in me.polygons)
    uv *= math.sqrt(real / max(flat, 1e-12)) * density * 0.2
    me.uv_layers.active.data.foreach_set("uv", uv.ravel())


def whole(verts, tris, gone):
    """Which triangles are of a piece with any corner that is `gone` (a flag for each corner of each)."""
    at = np.unique(np.round(verts * 1e5).astype(np.int64), axis=0, return_inverse=True)[1].reshape(-1)[tris]
    piece = np.arange(at.max() + 1)
    while True:
        low = piece[at].min(axis=1)
        was = piece.copy()
        for q in range(3):
            np.minimum.at(piece, at[:, q], low)
        if (piece == was).all():
            break
    bad = np.zeros(len(piece), dtype=bool)
    bad[piece[at[gone.any(axis=1), 0]]] = True
    return bad[piece[at[:, 0]]]


def strip(tris):
    """The triangles in an order that goes from each to a neighbour: they pack to half the size and draw from the GPU's vertex cache."""
    if not len(tris):
        return tris
    own = [[] for _ in range(int(tris.max()) + 1)]
    for f, t in enumerate(tris.tolist()):
        for v in t:
            own[v].append(f)
    done, out, recent, start = np.zeros(len(tris), dtype=bool), [], [], 0
    left = [len(o) for o in own]
    rows = tris.tolist()
    while len(out) < len(tris):
        # The vertex drawn lately with the fewest triangles left, else the next one never drawn.
        v = min((q for q in recent[-14:] if left[q]), key=lambda q: left[q], default=None)
        if v is None:
            while done[start]:
                start += 1
            v = rows[start][0]
        for f in own[v]:
            if not done[f]:
                done[f] = True
                out.append(f)
                for q in rows[f]:
                    left[q] -= 1
                    recent.append(q)
        del recent[:-40]
    return tris[out]


def segments(j, rides):
    """{bone: (a, b, reach)} that a part's skin follows."""
    out = {}
    if rides in ("top", "trunk", "coat", "skin"):
        for b, (t, r) in TRUNK.items():
            out[b] = (j[b], j[t], r)
    if rides == "legs":
        out["pelvis"] = (j["pelvis"], j["spine"], 0.13)
    if rides in ("top", "coat", "skin"):
        for n in "LR":
            for b, (t, r) in ARMS.items():
                out[f"{b}_{n}"] = (j[f"{b}_{n}"], j[f"{t}_{n}"], r)
    if rides in ("legs", "skin", "trunk"):
        for n in "LR":
            for b, (t, r) in LEGS.items():
                out[f"{b}_{n}"] = (j[f"{b}_{n}"], j[f"{t}_{n}"], r)
    if rides == "coat":
        for n in "LR":
            out[f"thigh_{n}"] = (j[f"thigh_{n}"], j[f"shin_{n}"], 0.096)
    if rides == "skin":
        out["neck"] = (j["neck"], j["head"], 0.07)
        for n in "LR":
            f = j[f"foot_{n}"]
            out[f"foot_{n}"] = (f + np.array((0, -0.045, -0.01)), f + np.array((0, -0.06, 0.13)), 0.062)
    if rides == "head":
        out["neck"] = (j["neck"] - np.array((0, 0.06, 0)), j["neck"] + np.array((0, 0.035, 0)), 0.06)
        out["head"] = (j["head"] + np.array((0, 0.03, 0.02)), j["head"] + np.array((0, 0.15, 0)), 0.09)
    if rides.startswith("hand"):
        n = rides[-1]
        a = j[f"fingers_{n}"] - j[f"hand_{n}"]
        a = a / np.linalg.norm(a)
        out[f"fore_{n}"] = (j[f"hand_{n}"] - a * 0.06, j[f"hand_{n}"] - a * 0.018, 0.025)
        out[f"hand_{n}"] = (j[f"hand_{n}"] + a * 0.012, j[f"fingers_{n}"] - a * 0.008, 0.045)
        out[f"fingers_{n}"] = (j[f"fingers_{n}"] + a * 0.008, j[f"tips_{n}"] - a * 0.004, 0.022)
        out[f"tips_{n}"] = (j[f"tips_{n}"] + a * 0.005, j[f"tips_{n}"] + a * 0.045, 0.022)
        out[f"thumb_{n}"] = (j[f"thumb_{n}"] + a * 0.014 + np.array((0, 0, 0.012)), j[f"thumb_{n}"] + a * 0.07 + np.array((0, 0, 0.034)), 0.021)
    if not out:
        # Rigid, on one bone.
        b = {"skull": "head"}.get(rides, rides)
        out[b] = (j[b], j[b] + np.array((0, 0.1, 0)), 1.0)
    return out


def borrowed(verts, skin):
    """The bone shares of the nearest places on the bare body, `skin` (vertices, triangles, bones,
    shares): what lies on skin moves exactly with it, at every size."""
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    V, T, idx, share = skin
    W = np.zeros((len(V), int(idx.max()) + 1))
    np.add.at(W, (np.arange(len(V))[:, None], idx), share)
    tree = BVHTree.FromPolygons([Vector(v) for v in V], T.tolist())
    out = np.zeros((len(verts), W.shape[1]))
    for i, p in enumerate(verts):
        q, _, f, _ = tree.find_nearest(Vector(p))
        a, b, c = V[T[f]]
        q = np.array(q)
        # Barycentric.
        e0, e1, e2 = b - a, c - a, q - a
        d00, d01, d11, d20, d21 = e0 @ e0, e0 @ e1, e1 @ e1, e2 @ e0, e2 @ e1
        det = max(d00 * d11 - d01 * d01, 1e-18)
        u, v = (d11 * d20 - d01 * d21) / det, (d00 * d21 - d01 * d20) / det
        k = np.clip((1 - u - v, u, v), 0, 1)
        out[i] = k @ W[T[f]] / k.sum()
    return four(out)


def wristed(verts, idx, share, skin, j):
    """A hand's shares, passing into the arm's own towards the wrist's cut: the two edges there bend as one."""
    w, a = j["hand_L"], j["hand_L"] - j["fore_L"]
    along = (verts - w) @ (a / np.linalg.norm(a))
    t = np.clip((along - along.min() - 0.006) / 0.030, 0, 1)
    t = (t * t * (3 - 2 * t))[:, None]
    arm, arms = borrowed(verts, skin)
    W = np.zeros((len(verts), int(max(idx.max(), arm.max())) + 1))
    rows = np.arange(len(verts))[:, None]
    np.add.at(W, (rows, idx), share * t)
    np.add.at(W, (rows, arm), arms * (1 - t))
    return four(W)


def four(W):
    """The four largest shares of each row: (bones, shares)."""
    idx = np.argsort(-W, axis=1, kind="stable")[:, :4]
    w4 = np.take_along_axis(W, idx, axis=1)
    w4 = np.where(w4 < 0.02, 0, w4)
    return np.where(w4 > 0, idx, 0), w4 / w4.sum(axis=1, keepdims=True)


def of_thumb(verts, j, n):
    """Which points of hand `n` are nearer to its thumb than to its first finger (people_body.hand has where they run)."""
    wrist, along = j[f"hand_{n}"], j[f"fingers_{n}"] - j[f"hand_{n}"]
    k = np.linalg.norm(along) / 0.088
    along = along / np.linalg.norm(along)
    palm = np.cross(along, (0, 0, 1)) * (1 if n == "L" else -1)
    q = np.stack([(verts - wrist) @ along, (verts - wrist) @ palm, verts[:, 2] - wrist[2]], axis=1) / k

    def to(*line):
        out = np.full(len(q), 1.0)
        for a, b in zip(np.array(line), np.array(line[1:])):
            t = np.clip((q - a) @ (b - a) / ((b - a) @ (b - a)), 0, 1)
            out = np.minimum(out, np.linalg.norm(q - a - t[:, None] * (b - a), axis=1))
        return out
    return to((0.022, 0.008, 0.022), (0.050, 0.014, 0.046), (0.076, 0.022, 0.057), (0.097, 0.030, 0.058)) < to((0.022, 0.0, 0.016), (0.086, 0.001, 0.029), (0.127, 0.006, 0.030), (0.150, 0.016, 0.030), (0.166, 0.029, 0.030))


def weights(verts, tris, j, rides, names):
    """Each vertex's share of each bone: (reach / distance)^5, limbs only on their own side, smoothed
    along the surface so cloth bends over a joint instead of breaking, and the overlap of two
    neighbours given to the half-turning bone between them. Four a vertex: (bones, shares)."""
    follows = segments(j, rides)
    rigid = len(follows) == 1
    W = np.zeros((len(verts), len(names)))
    for b, (a0, a1, reach) in follows.items():
        ab = a1 - a0
        # Four fingers bend as one: each as the middle of the hand does, however far to the side it is.
        at = verts * (1, 1, 0) + a0 * (0, 0, 1) if b.startswith(("fingers", "tips")) else verts
        t = np.clip(((at - a0) @ ab) / max(ab @ ab, 1e-12), 0, 1)
        d = np.maximum(np.linalg.norm(at - (a0 + t[:, None] * ab), axis=1), 0.003)
        w = (reach / d) ** 5
        if b.endswith("_L") and not rigid:
            w = np.where(verts[:, 0] > -0.004, w, 0)
        elif b.endswith("_R") and not rigid:
            w = np.where(verts[:, 0] < 0.004, w, 0)
        W[:, names.index(b)] = w
    if rides == "coat":
        # Between the legs and behind a coat hangs from the hips; only its front rides up on a raised thigh.
        for n in "LR":
            W[:, names.index(f"thigh_{n}")] *= np.clip((np.abs(verts[:, 0]) - 0.015) / 0.075, 0, 1) * np.clip((verts[:, 2] + 0.05) / 0.10, 0.06, 1)
    if rides.startswith("hand"):
        # Fingers and thumb never pull on each other.
        n = rides[-1]
        th, fi, ti = (names.index(f"{b}_{n}") for b in ("thumb", "fingers", "tips"))
        far = of_thumb(verts, j, n)
        W[:, th] *= np.where(far, 1, 0.02)
        W[far, fi] *= 0.02
        W[far, ti] *= 0.02
    W /= np.maximum(W.sum(axis=1, keepdims=True), 1e-12)
    if not rigid:
        # By place, not by vertex: a seam's two sides are smoothed as one.
        _, key = np.unique(np.round(verts, 5), axis=0, return_inverse=True)
        key = key.reshape(-1)
        P = np.zeros((key.max() + 1, W.shape[1]))
        np.add.at(P, key, W)
        P /= np.bincount(key)[:, None]
        t = key[tris]
        e = np.unique(np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), axis=1), axis=0)
        e = e[e[:, 0] != e[:, 1]]
        # As far along the cloth whatever the triangles' size.
        length = np.linalg.norm(verts[tris[:, 0]] - verts[tris[:, 1]], axis=1).mean()
        rounds = max(1, round((0.006 if rides.startswith("hand") else 0.045 if rides == "skin" else 0.030) / max(length, 1e-4)) + 1)
        for _ in range(min(rounds, 9)):
            acc, cnt = P.copy(), np.ones(len(P))
            for a, b in ((0, 1), (1, 0)):
                np.add.at(acc, e[:, a], P[e[:, b]])
                np.add.at(cnt, e[:, a], 1)
            P = acc / cnt[:, None]
        W = P[key]
        for half, (a, b) in HALVES.items():
            for n in "LR":
                at = names.index(f"{half}_{n}")
                one, two = names.index(a if a in names else f"{a}_{n}"), names.index(f"{b}_{n}")
                m = np.minimum(W[:, one], W[:, two])
                W[:, at] += 2 * m
                W[:, one] -= m
                W[:, two] -= m
    return four(W)


def gradient(sample, p, e=0.0011):
    """The outward normals of a distance field at points p."""
    g = np.stack([sample(*(p + d).T) - sample(*(p - d).T) for d in np.eye(3) * e], axis=1)
    return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)


def occlusion(verts, normals, shade_verts, shade_tris, reach=0.16):
    """How open each vertex is to what is round it: 48 directions against the whole person."""
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    tree = BVHTree.FromPolygons([Vector(v) for v in shade_verts], shade_tris.tolist())
    k = np.arange(96) + 0.5
    phi, th = np.arccos(1 - 2 * k / 96), math.pi * (1 + 5 ** 0.5) * k
    dirs = np.stack([np.cos(th) * np.sin(phi), np.cos(phi), np.sin(th) * np.sin(phi)], axis=1)
    rays = [Vector(d) for d in dirs]
    out = np.ones(len(verts))
    for i, (p, n) in enumerate(zip(verts, normals)):
        cos = dirs @ n
        hit = total = 0.0
        o = Vector(p + n * 0.0025)
        for q in np.nonzero(cos > 0.08)[0]:
            c = cos[q]
            total += c
            r = tree.ray_cast(o, rays[q], reach)
            if r[0] is not None:
                hit += c * (1 - r[3] / reach) ** 0.6
        out[i] = 1 - hit / max(total, 1e-9)
    return out
