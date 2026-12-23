# The wilds' birds, built from nothing in Blender and exported as skinned GLBs: the lakes' mallards
# (models/duck.glb) and the woods' small birds (models/woodbirds.glb), from one builder and one rig.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/duck.py -- [--out f.glb] [--render DIR] [--preview DIR]
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/woodbird.py -- [--out f.glb] [--render DIR] [--preview DIR]
#
# Headless only. Deterministic: the same Blender build gives the same GLB (fixed seeds, numpy only).
# It is the cervids' pipeline (scripts/blender/cervid.py) for birds:
# - the body, neck, head and bill are a smooth union of ellipsoids and round cones (cervid_sdf.py),
#   meshed with OpenVDB and decimated;
# - the wings and the tail are feathered plates lofted here (their outline notched by the feather
#   tips), the legs and toes tubes, a duck's feet webbed plates, the eyes spheres;
# - the plumage is painted per texel (cervid_paint.py's rasteriser): base colour, a normal map
#   from overlapping feathers and their barbs, and roughness (glossy eyes and bill, dull feathers).
# A model holds one or more variants (woodbirds: chaffinch, great tit, blackbird), each its own
# mesh on the one skeleton, marked per vertex by `_VARIANT`; the runtime draws a bird's variant and
# collapses the others (wilds/avianFlock.ts), so every species is one draw call per level of detail.
# The atlas's left half is painted for males and the right half for females with the same layout:
# the runtime shifts a female's texture coordinates by half the atlas.
#
# Coordinates in this file are the game's (three.js): X towards the `_R` bones (the bird's own
# left: it faces +Z), Y up, Z forward, metres, at the size of the first variant. `B()` turns them into Blender's. The rest
# pose has the wings spread level and the legs hanging. src/ui/world/wilds/avianRig.ts drives the
# bones named here; test/duck-model.test.ts and test/woodbird-model.test.ts check the GLBs.
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import kdtree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cervid_paint as paint  # noqa: E402
import cervid_sdf as sdf  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []

# Parts, a face attribute while building (painting and weights).
BODY, WING, TAIL, LEG, FOOT, EYE, CURL, BILL = range(8)
SIDES = (("R", 1), ("L", -1))
BONES = ["body", "tail", "curl", "neck1", "neck2", "head"] + [f"{b}_{s}" for s, _ in SIDES for b in ("arm", "forearm", "hand", "thigh", "shank", "foot")]


def arg(name, default=None):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


def B(p):
    return (p[0], -p[2], p[1])


def v3(*a):
    return np.array(a, dtype=float)


def norm(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v)
    return v / n if n > 1e-12 else v


def smooth(a, b, x):
    t = np.clip((np.asarray(x, dtype=float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


# ------------------------------------------------------------------ parts

class Part:
    """Vertices (game coordinates), faces, the part, and per vertex: fixed bone weights (or None
    for the body's distance weights) and the plate parameters the painter reads (u, c, top)."""

    def __init__(self, verts, faces, part, weights=None, param=None):
        self.verts = np.asarray(verts, dtype=float)
        self.faces = [list(f) for f in faces]
        self.part = part
        self.weights = weights
        self.param = np.zeros((len(self.verts), 3)) if param is None else np.asarray(param, dtype=float)


def plate(nu, nc, at, part, weight_of, param_of=None):
    """A thin plate: `at(u, c)` -> (mid point, up, half thickness above, below) over u, c in
    0..1, its top and bottom surfaces meeting at the rim, where the thickness is 0."""
    verts, weights, params, faces = [], [], [], []
    top = np.zeros((nu, nc), dtype=int)
    bot = np.zeros((nu, nc), dtype=int)
    for i in range(nu):
        for j in range(nc):
            u, c = i / (nu - 1), j / (nc - 1)
            mid, up, ha, hb = at(u, c)
            # The rim has no thickness: there the top and bottom meet (their own vertices, so each
            # side keeps its own normal).
            edge = i in (0, nu - 1) or j in (0, nc - 1)
            top[i, j] = len(verts)
            verts.append(mid + up * (0 if edge else ha))
            weights.append(weight_of(u, c))
            params.append((u, c, 1.0) if param_of is None else param_of(u, c, 1.0))
            bot[i, j] = len(verts)
            verts.append(mid - up * (0 if edge else hb))
            weights.append(weight_of(u, c))
            params.append((u, c, 0.0) if param_of is None else param_of(u, c, 0.0))
    ups = []
    for i in range(nu - 1):
        for j in range(nc - 1):
            up = at((i + 0.5) / (nu - 1), (j + 0.5) / (nc - 1))[1]
            faces.append([top[i, j], top[i + 1, j], top[i + 1, j + 1], top[i, j + 1]])
            ups.append(up)
            faces.append([bot[i, j], bot[i, j + 1], bot[i + 1, j + 1], bot[i + 1, j]])
            ups.append(-up)
    return Part(verts, oriented(verts, faces, lambda k, c: ups[k]), part, weights, params)


def tube(points, radii, ring, part, weight_of, cap=True):
    """A tube along `points` (N, 3) with `radii` (N,) or (N, 2) (side, up), a ring of `ring`."""
    points = np.asarray(points, dtype=float)
    radii = np.asarray(radii, dtype=float)
    if radii.ndim == 1:
        radii = np.stack([radii, radii], 1)
    n = len(points)
    verts, weights, faces = [], [], []
    prev_side = None
    for i in range(n):
        t = norm(points[min(i + 1, n - 1)] - points[max(i - 1, 0)])
        side = norm(np.cross(t, v3(0, 1, 0))) if prev_side is None else norm(prev_side - t * (prev_side @ t))
        if np.linalg.norm(side) < 1e-6:
            side = norm(np.cross(t, v3(0, 0, 1)))
        prev_side = side
        up = norm(np.cross(side, t))
        for k in range(ring):
            th = 2 * math.pi * k / ring
            verts.append(points[i] + side * radii[i, 0] * math.cos(th) + up * radii[i, 1] * math.sin(th))
            weights.append(weight_of(i / (n - 1)))
    for i in range(n - 1):
        for k in range(ring):
            a, b = i * ring + k, i * ring + (k + 1) % ring
            faces.append([a, a + ring, b + ring, b])
    if cap:
        s, e = len(verts), len(verts) + 1
        verts += [points[0], points[-1]]
        weights += [weight_of(0.0), weight_of(1.0)]
        for k in range(ring):
            faces.append([s, (k + 1) % ring, k])
            faces.append([e, (n - 1) * ring + k, (n - 1) * ring + (k + 1) % ring])
    verts = np.asarray(verts)

    def away(k, c):
        f = faces[k]
        # A side quad: away from its ring's centre; an end cap: along the tube's end.
        if len(f) == 4:
            return c - (points[f[0] // ring] + points[f[1] // ring]) / 2
        return points[0] - points[1] if f[0] == len(verts) - 2 else points[-1] - points[-2]
    return Part(verts, oriented(verts, faces, away), part, weights)


def sphere(c, r, part, weights, u=12, v=8, squash=(1.0, 1.0, 1.0)):
    """A UV sphere built here (bmesh's own changed its face order between runs)."""
    verts = [v3(0, 0, r)]
    for i in range(1, v):
        th = math.pi * i / v
        for k in range(u):
            ph = 2 * math.pi * k / u
            verts.append(v3(r * math.sin(th) * math.cos(ph), r * math.sin(th) * math.sin(ph), r * math.cos(th)))
    verts.append(v3(0, 0, -r))
    ring = lambda i, k: 1 + (i - 1) * u + k % u
    bottom = len(verts) - 1
    faces = [[0, ring(1, k), ring(1, k + 1)] for k in range(u)]
    for i in range(1, v - 1):
        faces += [[ring(i, k), ring(i + 1, k), ring(i + 1, k + 1), ring(i, k + 1)] for k in range(u)]
    faces += [[bottom, ring(v - 1, k + 1), ring(v - 1, k)] for k in range(u)]
    verts = [np.asarray(c) + v3(p[0], p[2], -p[1]) * np.asarray(squash) for p in verts]
    return Part(verts, faces, part, [weights] * len(verts))


def oriented(verts, faces, want):
    """Each face wound so its normal points along want(face index, face centre)."""
    verts = np.asarray(verts, dtype=float)
    out = []
    for k, f in enumerate(faces):
        p = verts[f]
        n = np.cross(p[1] - p[0], p[2] - p[0])
        if len(f) == 4:
            n = n + np.cross(p[2] - p[0], p[3] - p[0])
        out.append(list(f) if n @ want(k, p.mean(axis=0)) >= 0 else list(reversed(f)))
    return out


def polyline(points):
    """Arc-length parametrised polyline: returns f(u) -> (point, tangent)."""
    points = [np.asarray(p, dtype=float) for p in points]
    seg = [np.linalg.norm(points[i + 1] - points[i]) for i in range(len(points) - 1)]
    cum = np.concatenate([[0], np.cumsum(seg)])
    total = cum[-1]

    def at(u):
        s = min(max(u, 0.0), 1.0) * total
        i = min(int(np.searchsorted(cum, s, side="right")) - 1, len(seg) - 1)
        t = (s - cum[i]) / seg[i]
        return points[i] + (points[i + 1] - points[i]) * t, norm(points[i + 1] - points[i])

    return at, cum / total


def wing(bird, s):
    """One wing, spread level in the rest pose: a feathered plate along the bones from the shoulder
    to the longest primary's tip, its leading edge rounded and its trailing edge notched by the
    feather tips. Weights: arm, forearm and hand by how far out along the wing, blended at the
    joints, the root into the body."""
    w = bird.wing
    m = v3(s, 1, 1)
    J = [bird.j["shoulder"] * m, bird.j["elbow"] * m, bird.j["wrist"] * m, bird.j["wing_tip"] * m]
    along, knots = polyline(J)
    ue, uw = knots[1], knots[2]
    name = "R" if s > 0 else "L"

    def chord(u):
        return float(np.interp(u, w["u"], w["le"])), float(np.interp(u, w["u"], w["te"]))

    def at(u, c):
        p, t = along(u)
        fwd = norm(np.cross(v3(0, 1, 0), t) * s)  # in the wing's plane, towards the leading edge
        if fwd[2] < 0:
            fwd = -fwd
        le, te = chord(u)
        # The primaries' tips: each a rounded lobe, the notches between them deepest at the tip.
        hand = smooth(uw, 1.0, u)
        k = (u - uw) / max(1e-6, 1 - uw) * w["primaries"]
        notch = w["notch"] * hand * (1 - abs(math.cos(math.pi * k))) ** 0.6
        # The secondaries' tips: shallow scallops along the forearm.
        k2 = (u - ue) / max(1e-6, uw - ue) * w["secondaries"]
        notch += w["notch"] * 0.25 * smooth(ue, ue + 0.05, u) * (1 - smooth(uw - 0.02, uw + 0.02, u)) * (1 - abs(math.cos(math.pi * k2))) ** 0.6
        te = te * (1 - notch)
        cc = c if c > 0 else 0.0
        mid = p + fwd * (le - (le + te) * cc)
        span = le + te
        th = w["thick"] * (1 - 0.65 * u) * span
        ha = th * (1 - cc) ** 1.6 * min(1.0, math.sqrt(cc * 12)) + 0.0003
        hb = 0.55 * ha
        # Camber: the wing arches over its chord, and droops a little towards the tip.
        mid = mid + v3(0, 1, 0) * (w["camber"] * span * math.sin(math.pi * min(1.0, cc * 1.3)) - w["droop"] * u * u)
        return mid, v3(0, 1, 0), ha, hb

    def weight_of(u, c):
        root = 1 - smooth(0.0, 0.08, u)
        a = 1 - smooth(ue - 0.06, ue + 0.06, u)
        f = smooth(ue - 0.06, ue + 0.06, u) * (1 - smooth(uw - 0.05, uw + 0.05, u))
        h = smooth(uw - 0.05, uw + 0.05, u)
        out = {f"arm_{name}": a * (1 - root), f"forearm_{name}": f, f"hand_{name}": h, "body": a * root}
        return {k: v for k, v in out.items() if v > 1e-4}

    return plate(w["nu"], w["nc"], at, WING, weight_of)


def tail(bird):
    """The tail: a fan of rectrices as one plate, its tip notched by each feather's end."""
    t = bird.tail
    base, tip = bird.j["tail"], bird.j["tail_tip"]
    axis = norm(tip - base)
    side = v3(1, 0, 0)
    up = norm(np.cross(axis, side)) * -1
    if up[1] < 0:
        up = -up
    length = np.linalg.norm(tip - base)

    def at(u, c):
        b = c * 2 - 1
        w = t["root"] + (t["spread"] - t["root"]) * u ** 0.8
        k = (b + 1) / 2 * t["feathers"]
        tip_len = 1 - t["fork"] * (1 - abs(b)) - t["round"] * abs(b) ** 2 - t["notch"] * (1 - abs(math.cos(math.pi * k))) ** 0.6
        a = u * length * tip_len
        mid = base + axis * a + side * b * w - up * t["arch"] * b * b * u
        th = t["thick"] * (1 - 0.7 * u) * (1 - b * b) + 0.0002
        return mid, up, th, th * 0.6

    def weight_of(u, c):
        r = smooth(0.0, 0.15, u)
        return {"tail": r, "body": 1 - r} if r < 1 else {"tail": 1.0}

    return plate(t["nu"], t["nc"], at, TAIL, weight_of, lambda u, c, top: (u, c, top))


def legs(bird, s):
    """The visible leg (tarsus) and the toes: three forward, one back; a duck's webbed between."""
    j, L = bird.j, bird.leg
    m = v3(s, 1, 1)
    name = "R" if s > 0 else "L"
    ankle, base = j["ankle"] * m, j["toe_base"] * m
    parts = []
    # The thigh's feathered top is in the body; the tarsus from the ankle joint to the toes.
    knee_in = j["hip"] * m
    pts = [knee_in + (ankle - knee_in) * t for t in np.linspace(0, 1, 3)] + [ankle + (base - ankle) * t for t in np.linspace(0.25, 1, 4)]
    rad = [L["thigh"] * (1 - 0.5 * i / 2) for i in range(3)] + [L["tarsus"] * (1.1 - 0.25 * t) for t in np.linspace(0.25, 1, 4)]

    def wt(u):
        i = u * (len(pts) - 1)
        sh = smooth(1.5, 3.0, i)
        return {f"thigh_{name}": 1 - sh, f"shank_{name}": sh}

    parts.append(tube(pts, rad, 6, LEG, wt))
    tip_dirs = L["toes"]
    for d, length in tip_dirs:
        d = norm(np.asarray(d, dtype=float) * m)
        n = 4
        tp = [base + d * length * t + v3(0, -L["toe"] * 0.3, 0) * t for t in np.linspace(0, 1, n)]
        rr = [L["toe"] * (1 - 0.6 * t) for t in np.linspace(0, 1, n)]
        back = d[2] < 0
        parts.append(tube(tp, rr, 4, FOOT, lambda u, back=back: {f"foot_{name}": 1.0} if not back else {f"shank_{name}": 0.6, f"foot_{name}": 0.4}))
    if L.get("web"):
        fwd = [norm(np.asarray(d, dtype=float) * m) * ln for d, ln in tip_dirs if d[2] > 0]
        fwd.sort(key=lambda v: v[0] * s)
        a, c = fwd[0], fwd[-1]

        def at(u, cc):
            # From the inner toe round to the outer, out from the toes' base to their tips; the web's
            # free edge curves in between the toes.
            toe = a + (c - a) * cc if len(fwd) < 3 else (a + (fwd[1] - a) * (cc * 2) if cc < 0.5 else fwd[1] + (c - fwd[1]) * (cc * 2 - 1))
            reach = u * (1 - 0.18 * math.sin(math.pi * ((cc * 2) % 1.0)) if len(fwd) >= 3 else 1)
            mid = base + toe * reach + v3(0, -L["toe"] * 0.3, 0) * u
            return mid, v3(0, 1, 0), L["toe"] * 0.25, L["toe"] * 0.25

        parts.append(plate(4, 7, at, FOOT, lambda u, cc: {f"foot_{name}": 1.0}))
    return parts


def curl(bird):
    """A drake's curl: the two central tail coverts curled up and forward."""
    c = bird.curl
    if not c:
        return []
    base = bird.j["curl"]
    pts = []
    for t in np.linspace(0, 1, 12):
        a = t * c["turn"]
        pts.append(base + v3(0, c["radius"] * (1 - math.cos(a)) + 0.004 * t, -c["radius"] * math.sin(a) * 0.9 + c["back"] * t))
    rad = [(c["width"] * (1 - 0.6 * t), c["width"] * 0.35) for t in np.linspace(0, 1, 12)]
    return [tube(pts, rad, 6, CURL, lambda u: {"curl": 1.0})]


def eyes(bird):
    e = bird.eye
    return [sphere(bird.j["eye"] * v3(s, 1, 1), e["radius"], EYE, {"head": 1.0}, squash=(0.8, 1.0, 1.0)) for _, s in SIDES]


# ------------------------------------------------------------------ meshes

def to_object(name, verts, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in verts], [], faces)
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def from_object(obj):
    me = obj.data
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    verts = np.stack([co[:, 0], co[:, 2], -co[:, 1]], axis=1)
    faces = [list(p.vertices) for p in me.polygons]
    return verts, faces


def modifier(obj, kind, **props):
    mod = obj.modifiers.new(kind, kind)
    for k, v in props.items():
        setattr(mod, k, v)
    bpy.context.view_layer.objects.active = obj
    for o in bpy.context.scene.objects:
        o.select_set(o == obj)
    bpy.ops.object.modifier_apply(modifier=mod.name)


def decimated(name, verts, faces, target):
    obj = to_object(name, verts, faces)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    tris = len(obj.data.polygons)
    if tris > target:
        modifier(obj, "DECIMATE", decimate_type="COLLAPSE", ratio=target / tris, use_collapse_triangulate=True)
    out = from_object(obj)
    bpy.data.objects.remove(obj)
    return out


def body_part(bird, target):
    print(f"{bird.name}: meshing the body…")
    v, q = sdf.mesh(bird.body, bird.voxel)
    print(f"{bird.name}: body field {len(v)} vertices; decimating to {target}")
    verts, faces = decimated(f"{bird.name}_body", v, q.tolist(), target)
    return Part(verts, faces, BODY)


def parts_of(bird, lod):
    if lod == 0:
        body = body_part(bird, bird.body_tris)
        out = [body] + [wing(bird, s) for _, s in SIDES] + [tail(bird)]
        for _, s in SIDES:
            out += legs(bird, s)
        out += curl(bird) + eyes(bird)
        return out
    raise ValueError(lod)


def joined(name, parts):
    """One object of the parts, in the parts' own order: fans from each face's first corner (the
    same triangles in the same order every run), a part per face, and per vertex the plate
    parameters and fixed weights carried along."""
    verts, faces, fpart, params, fixed = [], [], [], [], []
    off = 0
    for p in parts:
        verts.extend(p.verts)
        params.extend(p.param)
        fixed.extend(p.weights if p.weights is not None else [None] * len(p.verts))
        for f in p.faces:
            for k in range(1, len(f) - 1):
                faces.append([f[0] + off, f[k] + off, f[k + 1] + off])
                fpart.append(p.part)
        off += len(p.verts)
    obj = to_object(name, verts, faces)
    attr = obj.data.attributes.new("part", "INT", "FACE")
    attr.data.foreach_set("value", np.array(fpart, dtype=np.int32))
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj, np.array(params), fixed


# ------------------------------------------------------------------ rig

def bone_spec(bird):
    """name: (head, tail, parent, reach), game coordinates; `reach` carries the body's distance
    weights (about the trunk's radius there); 0: the bone weighs only parts given fixed weights."""
    j, r = bird.j, bird.reach
    out = {
        "body": (j["body"], j["body"] + v3(0, 0, 0.3 * r["body"]), None, r["body"]),
        "tail": (j["rump"], j["tail_tip"], "body", r["tail"]),
        "curl": (j["curl"], j["curl"] + v3(0, 0.02, 0) * r["body"] / 0.1, "tail", 0),
        "neck1": (j["neck1"], j["neck2"], "body", r["neck1"]),
        "neck2": (j["neck2"], j["head"], "neck1", r["neck2"]),
        "head": (j["head"], j["bill_tip"], "neck2", r["head"]),
    }
    for n, s in SIDES:
        m = v3(s, 1, 1)
        out[f"arm_{n}"] = (j["shoulder"] * m, j["elbow"] * m, "body", 0)
        out[f"forearm_{n}"] = (j["elbow"] * m, j["wrist"] * m, f"arm_{n}", 0)
        out[f"hand_{n}"] = (j["wrist"] * m, j["wing_tip"] * m, f"forearm_{n}", 0)
        out[f"thigh_{n}"] = (j["hip"] * m, j["ankle"] * m, "body", r["thigh"])
        out[f"shank_{n}"] = (j["ankle"] * m, j["toe_base"] * m, f"thigh_{n}", 0)
        out[f"foot_{n}"] = (j["toe_base"] * m, j["toe_tip"] * m, f"shank_{n}", 0)
    return out


def segment_distance(p, a, b):
    ab = b - a
    t = np.clip(((p - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    return np.linalg.norm(p - (a + t[:, None] * ab), axis=1)


def skin(verts, fixed, spec, power=6):
    """Four joints and weights per vertex: parts with fixed weights keep them; the body's vertices
    weigh each bone with a reach by (reach / distance)^power to its segment."""
    names = list(spec)
    W = np.zeros((len(verts), len(names)))
    body = np.array([f is None for f in fixed])
    for i, n in enumerate(names):
        head, tail_, _, reach = spec[n]
        if reach <= 0:
            continue
        d = np.maximum(segment_distance(verts, head, tail_), 1e-4)
        w = (reach / d) ** power
        if n.endswith("_R"):
            w = np.where(verts[:, 0] > 0.0, w, 0)
        elif n.endswith("_L"):
            w = np.where(verts[:, 0] < 0.0, w, 0)
        W[:, i] = np.where(body, w, 0)
    for v, f in enumerate(fixed):
        if f is not None:
            for k, x in f.items():
                W[v, names.index(k)] = x
    idx = np.argsort(-W, axis=1, kind="stable")[:, :4]
    w4 = np.take_along_axis(W, idx, axis=1)
    w4 = np.where(w4 < 0.01 * w4[:, :1], 0, w4)
    w4 /= w4.sum(axis=1, keepdims=True)
    return names, idx, w4


def make_armature(name, spec):
    data = bpy.data.armatures.new(f"{name}_rig")
    obj = bpy.data.objects.new(f"{name}_rig", data)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    made = {}
    for n, (head, tail_, _, _) in spec.items():
        eb = data.edit_bones.new(n)
        eb.head, eb.tail = B(head), B(tail_)
        eb.roll = 0
        made[n] = eb
    for n, (_, _, parent, _) in spec.items():
        if parent:
            made[n].parent = made[parent]
            made[n].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


def bind(obj, rig, names, idx, w4):
    groups = {n: obj.vertex_groups.new(name=n) for n in names}
    by = {}
    for v in range(len(idx)):
        for k in range(4):
            if w4[v, k] > 0:
                by.setdefault((int(idx[v, k]), round(float(w4[v, k]), 4)), []).append(v)
    for (b, w), vs in sorted(by.items()):
        groups[names[b]].add(vs, w, "REPLACE")
    obj.parent = rig
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = rig


# ------------------------------------------------------------------ surface data

def unwrap(obj, box):
    """Smart-project UVs packed into `box` (u0, v0, u1, v1) of the half atlas."""
    bpy.context.view_layer.objects.active = obj
    for o in bpy.context.scene.objects:
        o.select_set(o == obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(55), island_margin=0.006, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin=0.006, shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")
    me = obj.data
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    u0, v0, u1, v1 = box
    uv[:, 0] = u0 + uv[:, 0] * (u1 - u0)
    uv[:, 1] = v0 + uv[:, 1] * (v1 - v0)
    me.uv_layers.active.data.foreach_set("uv", uv.ravel())


def arrays(obj):
    me = obj.data
    verts, _ = from_object(obj)
    nb = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("normal", nb)
    nb = nb.reshape(-1, 3)
    normals = np.stack([nb[:, 0], nb[:, 2], -nb[:, 1]], axis=1)
    tris = np.array([list(p.vertices) for p in me.polygons], dtype=np.int64)
    loops = np.array([list(p.loop_indices) for p in me.polygons], dtype=np.int64)
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)[loops]
    part = np.empty(len(me.polygons), dtype=np.int32)
    me.attributes["part"].data.foreach_get("value", part)
    return verts, normals, tris, uv, part


def occlusion(verts, normals, tris, fpart, reach, rays=96):
    """Ambient occlusion per vertex: the cosine-weighted share of fixed directions over the
    normal that leave within `reach` without hitting the bird. The wings, spread in the rest
    pose, are left out of what occludes: folded they lie elsewhere."""
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    keep = tris[fpart != WING]
    tree = BVHTree.FromPolygons([B(p) for p in verts], keep.tolist())
    k = np.arange(rays) + 0.5
    phi = np.arccos(1 - 2 * k / rays)
    th = math.pi * (1 + 5 ** 0.5) * k
    dirs = np.stack([np.cos(th) * np.sin(phi), np.sin(th) * np.sin(phi), np.cos(phi)], axis=1)
    ao = np.ones(len(verts))
    for i, (p, n) in enumerate(zip(verts, normals)):
        nb = np.array(B(n))
        pb = np.array(B(p)) + nb * reach * 0.004
        cos = dirs @ nb
        use = cos > 0.05
        hit, total = 0.0, 0.0
        for d, c in zip(dirs[use], cos[use]):
            loc, _, _, dist = tree.ray_cast(Vector(pb), Vector(d), reach)
            total += c
            if loc is not None:
                hit += c * (1 - dist / reach) ** 0.5
        ao[i] = 1 - hit / max(total, 1e-9)
    return ao


def image(name, pixels, colourspace):
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.colorspace_settings.name = colourspace
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :pixels.shape[2]] = pixels
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return img


def material(name, base, normal, orm):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = base
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    ntex = nt.nodes.new("ShaderNodeTexImage")
    ntex.image = normal
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    otex = nt.nodes.new("ShaderNodeTexImage")
    otex.image = orm
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(otex.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    bsdf.inputs["IOR"].default_value = 1.45
    m.use_backface_culling = True
    return m


def flows(verts, normals, tris, uv, flow3, size):
    """Each face's feather direction as a unit vector in texel space."""
    p0, p1, p2 = verts[tris[:, 0]], verts[tris[:, 1]], verts[tris[:, 2]]
    t = uv * size
    dP = np.stack([p1 - p0, p2 - p0], axis=2)
    dT = np.stack([t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]], axis=2)
    out = np.zeros((len(tris), 2))
    det = dT[:, 0, 0] * dT[:, 1, 1] - dT[:, 0, 1] * dT[:, 1, 0]
    ok = np.abs(det) > 1e-9
    inv = np.zeros_like(dT)
    inv[ok, 0, 0], inv[ok, 1, 1] = dT[ok, 1, 1] / det[ok], dT[ok, 0, 0] / det[ok]
    inv[ok, 0, 1], inv[ok, 1, 0] = -dT[ok, 0, 1] / det[ok], -dT[ok, 1, 0] / det[ok]
    J = dP @ inv
    g = np.linalg.pinv(J) @ flow3[:, :, None]
    g = g[:, :, 0]
    n = np.linalg.norm(g, axis=1, keepdims=True)
    out[ok] = (g / np.maximum(n, 1e-12))[ok]
    return out


# ------------------------------------------------------------------ preview

def preview(objs, folder, name, size, h):
    from mathutils import Vector
    os.makedirs(folder, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "OBJECT"
    scene.render.resolution_x, scene.render.resolution_y = 900, 700
    cam = bpy.data.objects.new("pcam", bpy.data.cameras.new("pcam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = size
    views = {"side": (3, 0.0, h), "front": (0, 3, h), "three": (2.2, 1.8, h + 1.2), "top": (0, 0.01, 3), "back": (0.3, -3, h + 0.4)}
    for view, (x, z, y) in views.items():
        loc = np.array([x, y, z], dtype=float) * size / 1.2
        cam.location = B(loc)
        cam.rotation_euler = Vector(B(np.array([0, h, 0]) - loc)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(folder, f"{name}-{view}.png")
        bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)


# ------------------------------------------------------------------ build

def build(model):
    """`model`: a module with NAME, SEED, ATLAS (width, height), LOD1 (triangles per variant),
    variants() -> birds, paint(T, birds, rng, female) -> colour, height, rough, flow(...)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    out_path = os.path.abspath(arg("--out", os.path.join(ROOT, f"src/ui/world/models/{model.NAME}.glb")))
    birds = model.variants()
    spec = bone_spec(birds[0])
    rng = np.random.RandomState(model.SEED)
    W, H = model.ATLAS
    half = W // 2
    boxes = model.boxes(len(birds))
    nears, fars, data = [], [], []
    for vi, bird in enumerate(birds):
        parts = parts_of(bird, 0)
        obj, params, fixed = joined(f"{bird.name}_near", parts)
        unwrap(obj, boxes[vi])
        verts, normals, tris, uv, fpart = arrays(obj)
        vpart = np.zeros(len(verts), dtype=np.int32)
        vpart[tris.ravel()] = np.repeat(fpart, 3)
        bspec = bone_spec(bird)
        names, idx, w4 = skin(verts, fixed, bspec)
        print(f"{bird.name}: near {len(verts)} vertices, {len(tris)} triangles; occlusion…")
        ao = occlusion(verts, normals, tris, fpart, bird.ao_reach)
        data.append(dict(obj=obj, verts=verts, normals=normals, tris=tris, uv=uv, fpart=fpart, vpart=vpart, params=params, names=names, idx=idx, w4=w4, ao=ao, bird=bird))
        nears.append(obj)
    # Painting: every variant's triangles into one half-atlas of texels, painted twice.
    T = paint.Texels(half) if half == H else None
    if T is None:
        raise ValueError("each half of the atlas is square")
    for vi, d in enumerate(data):
        bird = d["bird"]
        vflow = model.flow(bird, d["verts"], d["normals"], d["vpart"], d["params"])
        f3 = vflow[d["tris"]].mean(axis=1)
        uvh = d["uv"].copy()
        uvh[..., 0] *= 2  # the male half's 0..0.5 to the texel grid's 0..1
        variant = np.full((len(d["verts"]), 1), float(vi))
        sub = paint.Texels(half)
        sub.rasterise(uvh, d["tris"], d["fpart"], {"pos": d["verts"], "nrm": d["normals"], "ao": d["ao"][:, None], "param": d["params"], "variant": variant, "flow3": vflow}, flows(d["verts"], d["normals"], d["tris"], uvh, f3, half))
        if not T.attrs:
            T.attrs = {k: np.zeros_like(v) for k, v in sub.attrs.items()}
        m = sub.mask & ~T.mask
        for k in T.attrs:
            T.attrs[k][m] = sub.attrs[k][m]
        T.flow[m] = sub.flow[m]
        T.part[m] = sub.part[m]
        T.mask |= m
    T.attrs["nrm"] /= np.maximum(np.linalg.norm(T.attrs["nrm"], axis=2, keepdims=True), 1e-9)
    T.bleed([T.flow] + list(T.attrs.values()), steps=6)
    T.part = np.where(T.mask, T.part, -1)
    print(f"{model.NAME}: painting…")
    halves = []
    height = rough = None
    for female in (False, True):
        colour, height_f, rough_f = model.paint(T, birds, np.random.RandomState(model.SEED + (7 if female else 0)), female)
        colour, height_f, rough_f = T.bleed([colour, height_f, rough_f], steps=10)
        halves.append(colour)
        if not female:
            height, rough = height_f, rough_f
        else:
            height2, rough2 = height_f, rough_f
    colour = np.concatenate(halves, axis=1)
    height = np.concatenate([height, height2], axis=1)
    rough = np.concatenate([rough, rough2], axis=1)
    # Stored at half the painted size: these birds fly off before anyone is near enough to see the difference.
    normal = paint.normal_map(height, model.RELIEF)
    orm = np.dstack([np.ones_like(rough), rough, np.zeros_like(rough)])
    mat = material(f"{model.NAME}_plumage", image(f"{model.NAME}_colour", paint.halved(colour, "colour"), "sRGB"), image(f"{model.NAME}_normal", paint.halved(normal, "normal"), "Non-Color"), image(f"{model.NAME}_orm", paint.halved(orm, "orm"), "Non-Color"))

    # The near and far meshes: each variant's near mesh and a decimated copy, joined per level.
    rig = make_armature(model.NAME, spec)
    lod_objs = []
    for lod in (0, 1):
        objs = []
        for vi, d in enumerate(data):
            src = d["obj"]
            obj = src.copy()
            obj.data = src.data.copy()
            obj.name = obj.data.name = f"{d['bird'].name}_lod{lod}"
            bpy.context.scene.collection.objects.link(obj)
            idx, w4 = d["idx"], d["w4"]
            if lod == 1:
                modifier(obj, "DECIMATE", decimate_type="COLLAPSE", ratio=model.LOD1 / len(d["tris"]), use_collapse_triangulate=True)
                fverts, _ = from_object(obj)
                tree = kdtree.KDTree(len(d["verts"]))
                for i, p in enumerate(d["verts"]):
                    tree.insert(p, i)
                tree.balance()
                nearest = np.array([tree.find(p)[1] for p in fverts], dtype=np.int64)
                idx, w4 = idx[nearest], w4[nearest]
            n = len(obj.data.vertices)
            obj.data.attributes.new("_VARIANT", "FLOAT", "POINT").data.foreach_set("value", np.full(n, float(vi), dtype=np.float32))
            obj.data.attributes.remove(obj.data.attributes["part"])
            obj.data.materials.clear()
            obj.data.materials.append(mat)
            bind(obj, rig, d["names"], idx, w4)
            objs.append(obj)
            print(f"{d['bird'].name}: lod{lod} {n} vertices, {len(obj.data.polygons)} triangles")
        # Join the variants (in order) into one mesh per level of detail.
        bpy.context.view_layer.objects.active = objs[0]
        for o in bpy.context.scene.objects:
            o.select_set(o in objs)
        bpy.ops.object.join()
        joined_obj = bpy.context.view_layer.objects.active
        joined_obj.name = joined_obj.data.name = f"{model.NAME}_lod{lod}"
        lod_objs.append(joined_obj)
    for o in nears:
        bpy.data.objects.remove(o)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=out_path, export_format="GLB", export_image_format="WEBP", export_image_quality=model.QUALITY,
        export_animations=False, export_skins=True, export_influence_nb=4, export_def_bones=False,
        export_yup=True, export_apply=False, export_texcoords=True, export_normals=True,
        export_tangents=False, export_materials="EXPORT", export_rest_position_armature=True,
        export_leaf_bone=False, export_attributes=True)
    print(f"{model.NAME}: wrote {out_path} ({os.path.getsize(out_path)} bytes)")
    if arg("--preview"):
        preview([lod_objs[0]], arg("--preview"), model.NAME, model.PREVIEW_SIZE, model.PREVIEW_H)
    if arg("--render"):
        import avian_render
        avian_render.render(model, birds, rig, lod_objs[0], lod_objs[1], arg("--render"))
