# The wilds' cervids (and the rabbit), built from nothing in Blender and exported as skinned GLBs: a
# red deer and a European rabbit for the forest and a moose for the ski mountain, from one script
# and one rig.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/cervid.py -- \
#       --species deer|moose|rabbit [--out file.glb] [--render DIR] [--preview DIR]
#
# Headless only. Deterministic: the same Blender build gives the same GLB (a fixed seed, numpy
# only, no sampling). Everything is made here:
# - the body is a smooth union of ellipsoids and round cones (cervid_anatomy.py), sampled as a
#   signed distance field and meshed with OpenVDB (cervid_sdf.py), then decimated;
# - the ears are cupped shells, the eyes spheres, the antlers their own distance field;
# - the fur is painted per texel by cervid_paint.py: base colour, a normal map from strands
#   combed along the coat's flow, and roughness (wet nose, glossy eyes, dull fur, dark hooves).
# Two LODs share the atlas and the skeleton. Antlers are skinned to their own bones only, so the
# runtime gives a hind or a cow none by collapsing those bones (wilds/herd.ts).
# The rabbit's near model also carries its fur as shells: SHELLS copies of a coarser body, each
# marked with how far out it lies (_SHELL), the fur's length there (_FUR) and the way it is combed
# (_COMB); herd.ts pushes them out and cuts them into hairs, so the coat is soft and deep.
#
# Coordinates in this file are the game's (three.js): X to the animal's right, Y up, Z forward (it
# faces +Z), metres, origin on the ground under its middle. `B()` turns them into Blender's.
# src/ui/world/wilds/cervidRig.ts drives the bones named here; test/cervid-model.test.ts checks them.
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import kdtree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cervid_anatomy as anatomy  # noqa: E402
import cervid_coat as coat  # noqa: E402
import cervid_paint as paint  # noqa: E402
import cervid_sdf as sdf  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, default=None):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


SPECIES = arg("--species", "deer")
OUT = os.path.abspath(arg("--out", os.path.join(ROOT, f"src/ui/world/models/{SPECIES}.glb")))
RENDER = arg("--render")
PREVIEW = arg("--preview")
# Painted at this size and stored at half of it (paint.halved): nobody comes nearer than 4 m (a moose under
# the chairlift; the others flee at 5 to 10), and there the two cannot be told apart.
ATLAS = 2048
SEED = {"deer": 0xDEE2, "moose": 0x300E, "rabbit": 0x2AB1}[SPECIES]
# Triangles: the near model (fur shells included) and the far one.
LOD0 = {"deer": 9000, "moose": 9000, "rabbit": 10600}[SPECIES]
LOD1 = {"deer": 1400, "moose": 1400, "rabbit": 1000}[SPECIES]
ANTLER_TRIS = {"deer": 1800, "moose": 1800, "rabbit": 0}[SPECIES]
# Fur shells (the rabbit's): how many, and the triangles of each.
SHELLS = {"rabbit": 4}.get(SPECIES, 0)
SHELL_TRIS = 1300
# The ears' share of each shell (both ears, coarser than the ears themselves): a short velvet.
SHELL_EAR_TRIS = {"rabbit": 400}.get(SPECIES, 0)
# How big the animal is against a red deer: the rig's skin reach, renders and previews scale by it.
SIZE = {"deer": 1.0, "moose": 1.55, "rabbit": 0.36}[SPECIES]
# Parts, as a face attribute while building (for painting and weights).
BODY, EAR, EYE, ANTLER = 0, 1, 2, 3
MANE_MAX = 0.09


def B(p):
    return (p[0], -p[2], p[1])


def norm(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v)
    return v / n if n > 1e-12 else v


# ------------------------------------------------------------------ geometry

class Part:
    """Vertices (game coordinates) and faces of one part, before joining."""

    def __init__(self, verts, faces, part):
        self.verts = np.asarray(verts, dtype=float)
        self.faces = [list(f) for f in faces]
        self.part = part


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


def apply(obj, kind, **props):
    mod = obj.modifiers.new(kind, kind)
    for k, v in props.items():
        setattr(mod, k, v)
    bpy.context.view_layer.objects.active = obj
    for o in bpy.context.scene.objects:
        o.select_set(o == obj)
    bpy.ops.object.modifier_apply(modifier=mod.name)


def decimated(name, verts, faces, target):
    """A mesh cleaned (normals outward), triangulated and collapsed to about `target` triangles."""
    obj = to_object(name, verts, faces)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    tris = len(obj.data.polygons)
    if tris > target:
        apply(obj, "DECIMATE", decimate_type="COLLAPSE", ratio=target / tris, use_collapse_triangulate=True)
    out = from_object(obj)
    bpy.data.objects.remove(obj)
    return out


def loft(centres, frames, section, ring):
    """A closed tube: at each centre a ring of `ring` points from section(i, θ) -> (x, y) in the
    frame (side, up); capped at both ends with a point."""
    verts, faces = [], []
    n = len(centres)
    for i in range(n):
        side, up = frames[i]
        for k in range(ring):
            th = 2 * math.pi * k / ring
            x, y = section(i, th)
            verts.append(centres[i] + side * x + up * y)
    for i in range(n - 1):
        for k in range(ring):
            a, b = i * ring + k, i * ring + (k + 1) % ring
            faces.append([a, b, b + ring, a + ring])
    start, end = len(verts), len(verts) + 1
    verts.append(centres[0])
    verts.append(centres[-1])
    for k in range(ring):
        faces.append([start, (k + 1) % ring, k])
        faces.append([end, (n - 1) * ring + k, (n - 1) * ring + (k + 1) % ring])
    return np.array(verts), faces


def build_ear(a, side):
    """A cupped, pointed ear: a thin closed shell along `dir`, its hollow facing `face`."""
    e, s = a.ear, side
    base = a.j["ear"] * np.array([s, 1, 1])
    d = norm(e["dir"] * np.array([s, 1, 1]))
    face = norm(e["face"] * np.array([s, 1, 1]))
    face = norm(face - d * (face @ d))
    wide = norm(np.cross(d, face))
    n = 14
    centres, frames = [], []
    for i in range(n):
        t = i / (n - 1)
        # The ear curves a little back along its length.
        centres.append(base + d * e["length"] * t - face * e["cup"] * 0.6 * t * t)
        frames.append((wide, face))

    def section(i, th):
        t = i / (n - 1)
        if e.get("round"):
            # A rabbit's: narrow at the root, broad along the middle, round at the tip.
            w = e["width"] * 0.5 * (0.6 + 0.4 * math.sin(math.pi * min(1.0, t * 1.1))) * math.sqrt(max(0.0, 1 - t ** 4)) + 0.0006
        else:
            w = e["width"] * 0.5 * (0.55 + 0.45 * math.sin(math.pi * min(1.0, t * 1.15))) * (1 - t ** 3) + 0.002
        if t < 0.12:
            w *= 0.7 + 0.3 * t / 0.12  # pinched at its root
        x = w * math.cos(th)
        y = e["thick"] * 0.5 * math.sin(th) + e["cup"] * (1 - (x / w) ** 2) * (1 - t * 0.6) * min(1.0, t * 4)
        return x, y

    v, f = loft(centres, frames, section, 14)
    return Part(v, f, EAR)


def build_eye(a, side, u=14, v=9):
    """A UV sphere, built here: bmesh's create_uvsphere gave its faces in a different order each run."""
    r = a.eye["radius"]
    c = a.j["eye"] * np.array([side, 1, 1])
    verts = [np.array([0.0, 0.0, r])]
    for i in range(1, v):
        th = math.pi * i / v
        for k in range(u):
            ph = 2 * math.pi * k / u
            verts.append(np.array([r * math.sin(th) * math.cos(ph), r * math.sin(th) * math.sin(ph), r * math.cos(th)]))
    verts.append(np.array([0.0, 0.0, -r]))
    ring = lambda i, k: 1 + (i - 1) * u + k % u
    bottom = len(verts) - 1
    faces = [[0, ring(1, k), ring(1, k + 1)] for k in range(u)]
    for i in range(1, v - 1):
        faces += [[ring(i, k), ring(i + 1, k), ring(i + 1, k + 1), ring(i, k + 1)] for k in range(u)]
    faces += [[bottom, ring(v - 1, k + 1), ring(v - 1, k)] for k in range(u)]
    # Blender's sphere axes (z up) to the game's, squashed a little as an eye is.
    verts = [c + np.array([p[0], p[2], -p[1]]) * np.array([1.0, 0.9, 1.1]) for p in verts]
    return Part(verts, faces, EYE)


def build_parts(a):
    print(f"{SPECIES}: meshing the body…")
    v, q = sdf.mesh(a.body + a.mane, a.voxel)
    print(f"{SPECIES}: body field {len(v)} vertices; decimating")
    body = Part(*decimated("body", v, q.tolist(), LOD0 - SHELLS * (SHELL_TRIS + SHELL_EAR_TRIS) - ANTLER_TRIS - 2 * 252 - 2 * 364), BODY)
    parts = [body, build_ear(a, 1), build_ear(a, -1), build_eye(a, 1), build_eye(a, -1)]
    if a.antler:
        v, q = sdf.mesh(a.antler, a.antler_voxel)
        parts.append(Part(*decimated("antlers", v, q.tolist(), ANTLER_TRIS), ANTLER))
    return parts


def joined(name, parts):
    verts, faces, part = [], [], []
    off = 0
    for p in parts:
        verts.extend(p.verts)
        # Fans from each face's first corner, in the parts' own order: the same triangles in the
        # same order every run (bmesh's triangulate did not keep its order from run to run).
        for f in p.faces:
            for k in range(1, len(f) - 1):
                faces.append([f[0] + off, f[k] + off, f[k + 1] + off])
                part.append(p.part)
        off += len(p.verts)
    obj = to_object(name, verts, faces)
    attr = obj.data.attributes.new("part", "INT", "FACE")
    attr.data.foreach_set("value", np.array(part, dtype=np.int32))
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


# ------------------------------------------------------------------ preview

def preview(objs, folder):
    os.makedirs(folder, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "OBJECT"
    scene.render.resolution_x, scene.render.resolution_y = 1000, 800
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.type = "ORTHO"
    size = {"deer": 3.0, "moose": 4.4, "rabbit": 0.55}[SPECIES]
    cam.data.ortho_scale = size
    h = {"deer": 1.1, "moose": 1.6, "rabbit": 0.12}[SPECIES]
    far = {"deer": 8, "moose": 8, "rabbit": 2}[SPECIES]
    views = {"side": (8, 0.5, h, 0), "front": (0, 8, h, 0), "three": (6, 5, h + 1.5, 0), "top": (0, 0.3, 8, 0), "back": (0, -8, h, 0)}
    for name, (x, z, y, _) in views.items():
        loc = np.array([x * far / 8, h + (y - h) * far / 8, z * far / 8], dtype=float)
        cam.location = B(loc)
        look = np.array([0, h, 0.2 * size / 3.0]) - loc
        d = B(look)
        from mathutils import Vector
        cam.rotation_euler = Vector(d).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(folder, f"{SPECIES}-{name}.png")
        bpy.ops.render.render(write_still=True)


# ------------------------------------------------------------------ rig

SIDES = (("R", 1), ("L", -1))
# Skin regions for painting, in cervid_coat.py's order: head, neck, upper leg, lower leg, tail.
REGION_BONES = [("head",), ("neck1", "neck2"), ("scapula", "humerus", "femur", "radius", "tibia"), ("cannon_f", "hoof_f", "cannon_h", "hoof_h", "radius", "tibia"), ("tail",)]
REGION_SHARE = {"radius": (0.5, 0.5), "tibia": (0.5, 0.5)}


def bones(a):
    """name: (head, tail, parent, reach), in game coordinates. `reach` scales how far a bone's skin
    weight carries (about the limb's or trunk's radius there)."""
    j, s = a.j, SIZE
    mid = j["spine1"]
    out = {
        "body": (mid, mid + np.array([0, 0, 0.1]), None, 0),
        "hips": (mid, j["hips"], "body", 0.2 * s),
        "chest": (mid, j["spine2"], "body", 0.2 * s),
        "neck1": (j["neck1"], j["neck2"], "chest", 0.11 * s),
        "neck2": (j["neck2"], j["head"], "neck1", 0.085 * s),
        "head": (j["head"], j["nose"], "neck2", 0.075 * s),
        "tail": (j["tail"], j["tail_tip"], "hips", 0.035 * s),
    }
    for n, sd in SIDES:
        m = np.array([sd, 1.0, 1.0])
        ear_tip = j["ear"] + a.ear["dir"] / np.linalg.norm(a.ear["dir"]) * a.ear["length"]
        out[f"ear_{n}"] = (j["ear"] * m, ear_tip * m, "head", 0)
        out[f"antler_{n}"] = (j["antler"] * m, (j["antler"] + np.array([0.05, 0.2, -0.05]) * s) * m, "head", 0)
        out[f"scapula_{n}"] = (j["scapula"] * m, j["shoulder"] * m, "chest", 0.075 * s)
        out[f"humerus_{n}"] = (j["shoulder"] * m, j["elbow"] * m, f"scapula_{n}", 0.07 * s)
        out[f"radius_{n}"] = (j["elbow"] * m, j["carpus"] * m, f"humerus_{n}", 0.04 * s)
        out[f"cannon_f_{n}"] = (j["carpus"] * m, j["fetlock_f"] * m, f"radius_{n}", 0.024 * s)
        out[f"hoof_f_{n}"] = (j["fetlock_f"] * m, j["toe_f"] * m, f"cannon_f_{n}", 0.024 * s)
        out[f"femur_{n}"] = (j["hip"] * m, j["stifle"] * m, "hips", 0.1 * s)
        out[f"tibia_{n}"] = (j["stifle"] * m, j["hock"] * m, f"femur_{n}", 0.055 * s)
        out[f"cannon_h_{n}"] = (j["hock"] * m, j["fetlock_h"] * m, f"tibia_{n}", 0.024 * s)
        out[f"hoof_h_{n}"] = (j["fetlock_h"] * m, j["toe_h"] * m, f"cannon_h_{n}", 0.024 * s)
    return out


def segment_distance(p, a, b):
    ab = b - a
    t = np.clip(((p - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    return np.linalg.norm(p - (a + t[:, None] * ab), axis=1)


def skin_weights(verts, vpart, spec, power=6):
    """Four joints and weights per vertex. The body: each bone weighs (reach / distance)^6 to its
    segment, legs only on their own side; ears, eyes and antlers ride their own bones whole."""
    names = list(spec)
    V = len(verts)
    W = np.zeros((V, len(names)))
    x = verts[:, 0]
    for i, n in enumerate(names):
        head, tail, _, reach = spec[n]
        if reach <= 0:
            continue
        d = np.maximum(segment_distance(verts, head, tail), 0.002)
        w = (reach / d) ** power
        if n.endswith("_R"):
            w = np.where(x > -0.005, w, 0)
        elif n.endswith("_L"):
            w = np.where(x < 0.005, w, 0)
        if n == "tail":
            w = np.where(verts[:, 2] < spec["tail"][0][2] + 0.05 * min(1.0, SIZE), w, 0)
        W[:, i] = w
    head = names.index("head")
    for side in ("R", "L"):
        sel = (x > 0) if side == "R" else (x <= 0)
        ear = names.index(f"ear_{side}")
        h0, h1 = spec[f"ear_{side}"][:2]
        t = np.clip(((verts - h0) @ (h1 - h0)) / ((h1 - h0) @ (h1 - h0)), 0, 1)
        m = (vpart == EAR) & sel
        W[m] = 0
        W[m, ear] = np.clip(t[m] / 0.12, 0, 1)
        W[m, head] = 1 - W[m, ear]
        m = (vpart == ANTLER) & sel
        W[m] = 0
        W[m, names.index(f"antler_{side}")] = 1
    W[vpart == EYE] = 0
    W[vpart == EYE, head] = 1
    idx = np.argsort(-W, axis=1)[:, :4]
    w4 = np.take_along_axis(W, idx, axis=1)
    w4 = np.where(w4 < 0.01 * w4[:, :1], 0, w4)
    w4 /= w4.sum(axis=1, keepdims=True)
    return names, idx, w4


def regions(names, idx, w4):
    R = np.zeros((len(idx), len(REGION_BONES)))
    for r, group in enumerate(REGION_BONES):
        for k in range(4):
            name = np.array(names)[idx[:, k]]
            for g in group:
                hit = np.char.startswith(name, g + "_") | (name == g)
                share = REGION_SHARE.get(g, (1, 1))[0 if r == 2 else 1] if g in REGION_SHARE else 1
                R[:, r] += np.where(hit, w4[:, k] * share, 0)
    return np.clip(R, 0, 1)


def make_armature(spec):
    data = bpy.data.armatures.new(f"{SPECIES}_rig")
    obj = bpy.data.objects.new(f"{SPECIES}_rig", data)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    made = {}
    for name, (head, tail, _, _) in spec.items():
        eb = data.edit_bones.new(name)
        eb.head, eb.tail = B(head), B(tail)
        eb.roll = 0
        made[name] = eb
    for name, (_, _, parent, _) in spec.items():
        if parent:
            made[name].parent = made[parent]
            made[name].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


def bind(obj, rig, names, idx, w4):
    groups = {n: obj.vertex_groups.new(name=n) for n in names}
    by = {}
    for v in range(len(idx)):
        for k in range(4):
            if w4[v, k] > 0:
                by.setdefault((idx[v, k], round(float(w4[v, k]), 4)), []).append(v)
    for (b, w), vs in sorted(by.items()):
        groups[names[b]].add(vs, w, "REPLACE")
    obj.parent = rig
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = rig


# ------------------------------------------------------------------ surface data

def unwrap(obj):
    bpy.context.view_layer.objects.active = obj
    for o in bpy.context.scene.objects:
        o.select_set(o == obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.004, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin=0.003, shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")


def arrays(obj):
    """Vertices and normals (game coordinates), triangles, per-corner UVs and the part per face."""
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


def occlusion(obj, verts, normals, reach):
    """Ambient occlusion per vertex: the share of 64 fixed directions over the normal that leave
    within `reach` without hitting the animal (cosine weighted)."""
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    deps = bpy.context.evaluated_depsgraph_get()
    tree = BVHTree.FromObject(obj, deps)
    k = np.arange(128) + 0.5
    phi = np.arccos(1 - 2 * k / 128)
    th = math.pi * (1 + 5 ** 0.5) * k
    dirs = np.stack([np.cos(th) * np.sin(phi), np.sin(th) * np.sin(phi), np.cos(phi)], axis=1)
    ao = np.ones(len(verts))
    for i, (p, n) in enumerate(zip(verts, normals)):
        nb = np.array(B(n))
        pb = np.array(B(p)) + nb * 0.002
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


def tine_radius(verts, prims):
    """Near each antler vertex, how thick the antler is: the distance to the nearest cone's axis."""
    best = np.full(len(verts), 1.0)
    for p in prims:
        if isinstance(p, sdf.Cone):
            best = np.minimum(best, segment_distance(verts, p.a, p.b))
        else:
            d = np.linalg.norm((verts - p.c) / p.r, axis=1)
            best = np.minimum(best, np.where(d < 1.3, p.r.min() * 1.6, 1.0))
    return best


def face_flows(verts, tris, uv, flow, size):
    """Each face's hair direction as a unit vector in texel space."""
    p0, p1, p2 = verts[tris[:, 0]], verts[tris[:, 1]], verts[tris[:, 2]]
    t = uv * size
    dP = np.stack([p1 - p0, p2 - p0], axis=2)  # (F, 3, 2)
    dT = np.stack([t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]], axis=2)  # (F, 2, 2)
    out = np.zeros((len(tris), 2))
    det = dT[:, 0, 0] * dT[:, 1, 1] - dT[:, 0, 1] * dT[:, 1, 0]
    ok = np.abs(det) > 1e-9
    inv = np.zeros_like(dT)
    inv[ok, 0, 0], inv[ok, 1, 1] = dT[ok, 1, 1] / det[ok], dT[ok, 0, 0] / det[ok]
    inv[ok, 0, 1], inv[ok, 1, 0] = -dT[ok, 0, 1] / det[ok], -dT[ok, 1, 0] / det[ok]
    J = dP @ inv  # 3D per texel step: (F, 3, 2)
    g = np.linalg.pinv(J) @ flow[:, :, None]
    g = g[:, :, 0]
    n = np.linalg.norm(g, axis=1, keepdims=True)
    out[ok] = (g / np.maximum(n, 1e-12))[ok]
    return out


# ------------------------------------------------------------------ materials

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


# ------------------------------------------------------------------ build

def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    a = anatomy.SPECIES[SPECIES]()
    a.j["ear_face"], a.j["ear_len"] = a.ear["face"], a.ear["length"]
    parts = build_parts(a)
    near = joined(f"{SPECIES}_lod0", parts)
    unwrap(near)
    verts, normals, tris, uv, fpart = arrays(near)
    vpart = np.zeros(len(verts), dtype=np.int32)
    vpart[tris.ravel()] = np.repeat(fpart, 3)
    spec = bones(a)
    names, idx, w4 = skin_weights(verts, vpart, spec)
    print(f"{SPECIES}: near {len(verts)} vertices, {len(tris)} triangles; occlusion…")
    # The mane: how far each body vertex stands outside the female's body (her distance less the
    # male's, so exactly 0 away from the mane whatever the decimation moved). herd.ts pulls it back
    # in along the normal for hinds and cows, so one mesh draws both.
    mane = np.zeros(len(verts))
    if a.mane:
        bv = vpart == BODY
        mane[bv] = np.clip(sdf.field(a.body, verts[bv]) - sdf.field(a.body + a.mane, verts[bv]), 0.0, MANE_MAX)
        print(f"{SPECIES}: mane on {int(np.sum(mane > 0.002))} vertices, up to {mane.max():.3f} m")
    reach = {"deer": 0.35, "moose": 0.5, "rabbit": 0.07}[SPECIES]
    ao = occlusion(near, verts, normals, reach)
    # Colour regions from softer weights than the skin's, so the coat shades from one to the next.
    reg = regions(*skin_weights(verts, vpart, spec, power=2.5))
    tip = np.zeros(len(verts))
    av = vpart == ANTLER
    thin = (0.014, 0.0055) if SPECIES == "deer" else (0.02, 0.008)
    tip[av] = np.clip((thin[0] - tine_radius(verts[av], a.antler)) / (thin[0] - thin[1]), 0, 1)

    print(f"{SPECIES}: painting…")
    rng = np.random.RandomState(SEED)
    T = paint.Texels(ATLAS)
    centroid = verts[tris].mean(axis=1)
    fn = normals[tris].mean(axis=1)
    freg = reg[tris].mean(axis=1)
    flow = coat.flow3d(centroid, fn / np.linalg.norm(fn, axis=1, keepdims=True), freg, fpart, a.j)
    T.rasterise(uv, tris, fpart, {"pos": verts, "nrm": normals, "reg": reg, "ao": ao[:, None], "tip": tip[:, None]}, face_flows(verts, tris, uv, flow, ATLAS))
    T.attrs["nrm"] /= np.maximum(np.linalg.norm(T.attrs["nrm"], axis=2, keepdims=True), 1e-9)
    T.bleed([T.flow] + list(T.attrs.values()), steps=6)
    T.part = np.where(T.mask, T.part, -1)
    colour, height, rough = coat.COATS[SPECIES](T, a.j, rng)
    colour, height, rough = T.bleed([colour, height, rough], steps=10)
    normal = paint.normal_map(paint.blur(height, 0), 1.6)
    orm = np.dstack([np.ones_like(rough), rough, np.zeros_like(rough)])
    base_img = image(f"{SPECIES}_colour", paint.halved(colour, "colour"), "sRGB")
    normal_img = image(f"{SPECIES}_normal", paint.halved(normal, "normal"), "Non-Color")
    orm_img = image(f"{SPECIES}_orm", paint.halved(orm, "orm"), "Non-Color")
    mat = material(f"{SPECIES}_coat", base_img, normal_img, orm_img)

    def copied(name):
        obj = near.copy()
        obj.data = near.data.copy()
        obj.name = obj.data.name = name
        bpy.context.scene.collection.objects.link(obj)
        return obj

    tree = kdtree.KDTree(len(verts))
    for i, p in enumerate(verts):
        tree.insert(p, i)
    tree.balance()

    def nearest_of(obj):
        return np.array([tree.find(p)[1] for p in from_object(obj)[0]], dtype=np.int64)

    far = copied(f"{SPECIES}_lod1")
    apply(far, "DECIMATE", decimate_type="COLLAPSE", ratio=LOD1 / len(tris), use_collapse_triangulate=True)
    nearest = nearest_of(far)
    print(f"{SPECIES}: far {len(nearest)} vertices, {len(far.data.polygons)} triangles")
    # Fur shells: the body and the ears (no eyes), each coarser, copied once per shell; each vertex
    # takes its skin, fur length and combing from the nearest vertex of the near model.
    shells, fur, comb = [], None, None
    if SHELLS:
        fur, comb = coat.FUR[SPECIES](verts, normals, reg, vpart, a.j)

        def only(name, keep, tris):
            obj = copied(name)
            bm = bmesh.new()
            bm.from_mesh(obj.data)
            layer = bm.faces.layers.int.get("part")
            bmesh.ops.delete(bm, geom=[f for f in bm.faces if f[layer] != keep], context="FACES")
            bm.to_mesh(obj.data)
            bm.free()
            apply(obj, "DECIMATE", decimate_type="COLLAPSE", ratio=min(1.0, tris / len(obj.data.polygons)), use_collapse_triangulate=True)
            return obj

        src = only(f"{SPECIES}_fur", BODY, SHELL_TRIS)
        if SHELL_EAR_TRIS:
            ears = only(f"{SPECIES}_fur_ears", EAR, SHELL_EAR_TRIS)
            bpy.context.view_layer.objects.active = src
            for o in bpy.context.scene.objects:
                o.select_set(o == src or o == ears)
            bpy.ops.object.join()
        under = nearest_of(src)
        print(f"{SPECIES}: {SHELLS} fur shells of {len(src.data.polygons)} triangles")
        for k in range(1, SHELLS + 1):
            sh = src.copy()
            sh.data = src.data.copy()
            sh.name = sh.data.name = f"{SPECIES}_fur{k}"
            bpy.context.scene.collection.objects.link(sh)
            shells.append((sh, k / SHELLS, under))
        bpy.data.objects.remove(src)

    rig = make_armature(spec)
    layers = [(near, 0.0, np.arange(len(verts))), (far, 0.0, nearest)] + shells
    for obj, level, under in layers:
        obj.data.attributes.new("_MANE", "FLOAT", "POINT").data.foreach_set("value", mane[under].astype(np.float32))
        if SHELLS:
            obj.data.attributes.new("_SHELL", "FLOAT", "POINT").data.foreach_set("value", np.full(len(under), level, dtype=np.float32))
            obj.data.attributes.new("_FUR", "FLOAT", "POINT").data.foreach_set("value", fur[under].astype(np.float32))
            obj.data.attributes.new("_COMB", "FLOAT_VECTOR", "POINT").data.foreach_set("vector", np.array([B(v) for v in comb[under]], dtype=np.float32).ravel())
        obj.data.attributes.remove(obj.data.attributes["part"])
        obj.data.materials.clear()
        obj.data.materials.append(mat)
        bind(obj, rig, names, idx[under], w4[under])
    # The shells join the near model, in order: one mesh, one draw.
    for sh, _, _ in shells:
        bpy.context.view_layer.objects.active = near
        for o in bpy.context.scene.objects:
            o.select_set(o == near or o == sh)
        bpy.ops.object.join()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB", export_image_format="WEBP", export_image_quality=80,
        export_animations=False, export_skins=True, export_influence_nb=4, export_def_bones=False,
        export_yup=True, export_apply=False, export_texcoords=True, export_normals=True,
        export_tangents=False, export_materials="EXPORT", export_rest_position_armature=True,
        export_leaf_bone=False, export_attributes=True)
    print(f"{SPECIES}: wrote {OUT} ({os.path.getsize(OUT)} bytes)")
    if PREVIEW:
        preview([near], PREVIEW)
    if RENDER:
        import cervid_render
        cervid_render.render(SPECIES, rig, near, far, RENDER)


main()
