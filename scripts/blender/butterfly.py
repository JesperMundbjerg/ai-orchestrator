# The founder's peacock butterfly (Aglais io), built from nothing in Blender and exported as a
# skinned GLB: the second avatar the founder can choose (src/ui/world/avatars/).
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/butterfly.py -- \
#       [--out src/ui/world/models/butterfly.glb] [--render DIR] [--atlas FILE.png]
#
# Headless only. Deterministic: the same Blender build gives the same GLB. Everything is made here:
# four wings cut from their painted texture (butterfly_wings.py has their outlines and veins,
# butterfly_paint.py paints every scale), a lofted, hairy body (head, thorax, ringed abdomen) with
# fur cards, two glossy compound eyes, ringed antennae ending in clubs, a coiled proboscis between
# hairy palps, four walking legs and the reduced, brush-like forelegs a nymphalid holds up against
# its chest. Each wing is two single-sided layers: the bright upperside above and the dark, bark-like
# underside below, so a closed butterfly shows its underside, as it does at rest.
#
# Coordinates in this file are the game's (three.js): X to its right, Y up, Z back (it faces -Z), in
# its own units, origin at the middle of the thorax. `B()` turns them into Blender's. The rest pose
# is wings spread flat, standing on its four legs. src/ui/world/avatars/butterflyRig.ts drives the
# bones named here; test/butterfly-model.test.ts checks the GLB against butterflyPose.ts's joints.
import math
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import butterfly_paint as paint  # noqa: E402
import butterfly_wings as W  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.join(ROOT, "src/ui/world/models/butterfly.glb")
RENDER = None
ATLAS_PNG = None
for i, a in enumerate(ARGS):
    if a == "--out":
        OUT = os.path.abspath(ARGS[i + 1])
    if a == "--render":
        RENDER = os.path.abspath(ARGS[i + 1])
    if a == "--atlas":
        ATLAS_PNG = os.path.abspath(ARGS[i + 1])
SEED = 0xB077E


def B(p):
    return (p[0], -p[2], p[1])


def v3(*a):
    return np.array(a, dtype=float)


def norm(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v)
    return v / n if n > 1e-12 else v


def side_of(s, p):
    return v3(s * p[0], p[1], p[2])


# ------------------------------------------------------------------ joints (butterflyPose.ts mirrors these)

HEAD_PIVOT = v3(0, 0.006, -0.112)
ABDOMEN_BASE = v3(0, -0.002, 0.07)
ANTENNA_BASE = v3(0.016, 0.042, -0.168)
FORE_HINGE = v3(*W.FORE_HINGE)
HIND_HINGE = v3(*W.HIND_HINGE)
# The walking legs (mid and hind; the forelegs are reduced): root, femur's end, tibia's end, foot.
LEGS = {
    2: [v3(0.03, -0.03, -0.04), v3(0.105, -0.005, -0.075), v3(0.155, -0.085, -0.098), v3(0.172, -0.115, -0.13)],
    3: [v3(0.028, -0.03, 0.015), v3(0.105, -0.01, 0.04), v3(0.155, -0.09, 0.095), v3(0.168, -0.115, 0.135)],
}
ANTENNA_DIR = norm(v3(0.28, 0.5, -1.0))
ANTENNA_LEN = 0.36
CLUB_FROM = 0.84

# ------------------------------------------------------------------ mesh building

WINGS, BODY, FUR = 0, 1, 2


class Builder:
    def __init__(self):
        self.verts, self.uvs, self.weights = [], [], []
        self.faces, self.mats = [], []

    def vert(self, p, uv, weights):
        self.verts.append(tuple(float(x) for x in p))
        self.uvs.append((float(uv[0]), float(uv[1])))
        self.weights.append(weights)
        return len(self.verts) - 1

    def face(self, idx, outward, mat):
        p = [np.array(self.verts[i]) for i in idx]
        n = np.cross(p[1] - p[0], p[2] - p[0])
        if len(idx) == 4:
            n = n + np.cross(p[2] - p[0], p[3] - p[0])
        if np.dot(n, outward) < 0:
            idx = list(reversed(idx))
        self.faces.append(tuple(idx))
        self.mats.append(mat)


def in_rect(rect, u, v):
    x0, y0, x1, y1 = rect
    return (x0 + (x1 - x0) * u, y0 + (y1 - y0) * v)


def tube(b, points, radii, rect, weights, sides=6, u0=0.0, u1=1.0):
    """A tube along a polyline, closed at its tip, UVs u along (u0..u1), v round."""
    pts = [np.asarray(p, dtype=float) for p in points]
    rows = []
    prev_side = None
    for i, p in enumerate(pts):
        t = norm(pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)])
        ref = prev_side if prev_side is not None else (v3(0, 1, 0) if abs(t[1]) < 0.9 else v3(1, 0, 0))
        side = norm(np.cross(t, ref))
        side = norm(ref - t * np.dot(ref, t)) if prev_side is not None else norm(np.cross(side, t))
        prev_side = side
        other = np.cross(t, side)
        u = u0 + (u1 - u0) * i / (len(pts) - 1)
        w = weights(i) if callable(weights) else weights
        row = []
        for k in range(sides + 1):
            a = k / sides * 2 * math.pi
            d = side * math.cos(a) + other * math.sin(a)
            row.append(b.vert(p + d * radii[i], in_rect(rect, u, k / sides), w))
        rows.append((row, p))
    for i in range(len(rows) - 1):
        (ra, pa), (rb, pb) = rows[i], rows[i + 1]
        for k in range(sides):
            mid = (np.array(b.verts[ra[k]]) + np.array(b.verts[rb[k + 1]])) / 2
            b.face([ra[k], ra[k + 1], rb[k + 1], rb[k]], mid - (pa + pb) / 2, BODY)
    # Close the tip with a fan.
    last, pl = rows[-1]
    w = weights(len(pts) - 1) if callable(weights) else weights
    tip = b.vert(pl + norm(pts[-1] - pts[-2]) * radii[-1] * 0.6, in_rect(rect, u1, 0.5), w)
    for k in range(sides):
        b.face([last[k], last[k + 1], tip], norm(pts[-1] - pts[-2]), BODY)


# ------------------------------------------------------------------ the body: a loft from the face to the abdomen's tip

#  centreline z, y; half-width; half-height
KNOTS = np.array([
    (-0.194, 0.000, 0.000, 0.000),
    (-0.188, 0.000, 0.020, 0.022),
    (-0.174, 0.002, 0.034, 0.038),
    (-0.152, 0.004, 0.040, 0.044),
    (-0.132, 0.004, 0.036, 0.040),
    (-0.116, 0.004, 0.028, 0.032),
    (-0.102, 0.006, 0.040, 0.044),
    (-0.082, 0.010, 0.054, 0.056),
    (-0.042, 0.012, 0.064, 0.064),
    (0.000, 0.010, 0.064, 0.062),
    (0.038, 0.006, 0.056, 0.054),
    (0.064, 0.000, 0.040, 0.042),
    (0.084, -0.004, 0.043, 0.045),
    (0.140, -0.010, 0.045, 0.045),
    (0.220, -0.016, 0.039, 0.039),
    (0.300, -0.020, 0.029, 0.029),
    (0.356, -0.022, 0.018, 0.018),
    (0.388, -0.022, 0.007, 0.007),
    (0.396, -0.022, 0.000, 0.000),
])
HEAD_END, THORAX_END = 0.2, 0.44  # of the loft's length, for the paint


def catmull(points, samples):
    pts = np.vstack([points[0] * 2 - points[1], points, points[-1] * 2 - points[-2]])
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        for t in np.linspace(0, 1, samples, endpoint=False):
            t2, t3 = t * t, t * t * t
            out.append(0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(points[-1])
    return np.array(out)


def body_weights(z):
    def blend(a, b, x):
        t = min(1.0, max(0.0, (x - a) / (b - a)))
        return t * t * (3 - 2 * t)
    h = 1 - blend(-0.12, -0.104, z)
    a = blend(0.06, 0.084, z)
    w = {}
    if h > 0.004:
        w["head"] = h
    if a > 0.004:
        w["abdomen"] = a
    rest = 1 - sum(w.values())
    if rest > 0.004:
        w["body"] = rest
    total = sum(w.values())
    return {k: x / total for k, x in w.items()}


class Loft:
    def __init__(self):
        dense = catmull(KNOTS, 6)
        self.z, self.y, self.w, self.h = dense[:, 0], dense[:, 1], np.clip(dense[:, 2], 0, None), np.clip(dense[:, 3], 0, None)
        seg = np.hypot(np.diff(self.z), np.diff(self.y))
        self.s = np.concatenate([[0], np.cumsum(seg)]) / np.sum(seg)
        self.around = 20

    def point(self, i, th):
        """A point of ring i at angle th (0 the back's midline, increasing to its right), and its outward normal."""
        p = v3(self.w[i] * math.sin(th), self.y[i] + self.h[i] * math.cos(th), self.z[i])
        n = norm(v3(math.sin(th) / max(self.w[i], 1e-4), math.cos(th) / max(self.h[i], 1e-4), 0))
        return p, n


def build_body(b, loft):
    rows = []
    for i in range(len(loft.z)):
        row = []
        for k in range(loft.around + 1):
            th = k / loft.around * 2 * math.pi
            p, _ = loft.point(i, th)
            row.append(b.vert(p, in_rect(paint.RECT_BODY, loft.s[i], k / loft.around), body_weights(p[2])))
        rows.append(row)
    for i in range(len(rows) - 1):
        for k in range(loft.around):
            th = (k + 0.5) / loft.around * 2 * math.pi
            _, n = loft.point(i, th)
            dz = loft.z[i + 1] - loft.z[i]
            outward = n if (loft.w[i] + loft.w[i + 1]) > 1e-6 else v3(0, 0, math.copysign(1, dz) * (1 if i else -1))
            if loft.w[i] < 1e-6:
                outward = v3(0, 0, -1)
            if loft.w[i + 1] < 1e-6:
                outward = v3(0, 0, 1)
            b.face([rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k]], outward, BODY)


def build_eyes(b):
    for s in (1, -1):
        c = side_of(s, v3(0.024, 0.01, -0.153))
        r = 0.031
        rows = []
        lat, lon = 10, 16
        for i in range(lat + 1):
            phi = i / lat * math.pi
            row = []
            for k in range(lon + 1):
                th = k / lon * 2 * math.pi
                d = v3(math.cos(phi) * s, math.sin(phi) * math.cos(th), math.sin(phi) * math.sin(th))
                row.append(b.vert(c + d * r, in_rect(paint.RECT_EYE, 0.5 + 0.45 * d[1], 0.5 + 0.45 * d[2]), {"head": 1}))
            rows.append(row)
        for i in range(lat):
            for k in range(lon):
                mid = (np.array(b.verts[rows[i][k]]) + np.array(b.verts[rows[i + 1][k + 1]])) / 2
                b.face([rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k]], mid - c, BODY)


def antenna_points(s):
    base = side_of(s, ANTENNA_BASE)
    d = side_of(s, ANTENNA_DIR)
    up = norm(np.cross(np.cross(d, v3(0, 1, 0)), d))
    n = 30
    pts, radii = [], []
    for i in range(n + 1):
        t = i / n
        p = base + d * ANTENNA_LEN * t + up * 0.035 * math.sin(math.pi * t * 0.8) - side_of(s, v3(1, 0, 0)) * 0.0 * t
        pts.append(p)
        club = max(0.0, (t - CLUB_FROM) / (1 - CLUB_FROM))
        radii.append(0.0042 - 0.0008 * t + 0.0085 * math.sin(min(1.0, club * 1.25) * math.pi * 0.75) * (1 - max(0.0, club - 0.8) * 3))
    return pts, radii


def build_antennae(b):
    for s in (1, -1):
        n = "R" if s > 0 else "L"
        pts, radii = antenna_points(s)
        tube(b, pts, radii, paint.RECT_ANTENNA, {f"antenna_{n}": 1}, sides=6)


def build_proboscis(b):
    """Coiled under the head, between the palps: a spiral watch-spring of a tube."""
    centre = v3(0, -0.036, -0.17)
    pts, radii = [v3(0, -0.02, -0.168)], [0.0028]
    turns = 2.4
    for i in range(1, 49):
        t = i / 48
        a = t * turns * 2 * math.pi
        r = 0.014 * (1 - 0.75 * t)
        pts.append(centre + v3(0, -r * math.cos(a) + 0.0, -r * math.sin(a)))
        radii.append(0.0026 - 0.001 * t)
    tube(b, pts, radii, paint.RECT_LEG, {"head": 1}, sides=5)


def leg_points(joints):
    """A leg's centreline: femur, tibia and the jointed tarsus, densified."""
    out = []
    for a, b in zip(joints[:-1], joints[1:]):
        for t in np.linspace(0, 1, 6, endpoint=False):
            out.append(a + (b - a) * t)
    out.append(joints[-1])
    return out


def build_legs(b):
    for s in (1, -1):
        n = "R" if s > 0 else "L"
        for k, joints in LEGS.items():
            js = [side_of(s, j) for j in joints]
            pts = leg_points(js)
            m = len(pts) - 1
            radii = [0.0068 - 0.0036 * (i / m) ** 0.8 for i in range(m + 1)]
            tube(b, pts, radii, paint.RECT_LEG, {f"leg_{n}_{k}": 1}, sides=6)
        # The reduced foreleg, held up against the chest: a short, hairy stub.
        tube(b, [side_of(s, v3(0.02, -0.034, -0.084)), side_of(s, v3(0.032, -0.04, -0.105)), side_of(s, v3(0.036, -0.03, -0.128))],
             [0.0055, 0.005, 0.004], paint.RECT_LEG, {"body": 1}, sides=5)


def build_wings(b):
    for s in (1, -1):
        n = "R" if s > 0 else "L"
        for outline, box, hinge_y, up_rect, dn_rect, bone, nx, nz in (
            (W.FORE_OUTLINE, W.FORE_BOX, W.FORE_HINGE[1] + W.FORE_LIFT, paint.RECT_FORE_UP, paint.RECT_FORE_DN, f"forewing_{n}", 28, 16),
            (W.HIND_OUTLINE, W.HIND_BOX, W.HIND_HINGE[1], paint.RECT_HIND_UP, paint.RECT_HIND_DN, f"hindwing_{n}", 22, 19),
        ):
            x0, z0, x1, z1 = box
            xs, zs = np.linspace(x0, x1, nx + 1), np.linspace(z0, z1, nz + 1)
            gx, gz = np.meshgrid(xs, zs, indexing="ij")
            sd = W.signed_distance(outline, gx, gz)
            cell = math.hypot(xs[1] - xs[0], zs[1] - zs[0])
            for layer, rect, normal in ((0, up_rect, 1.0), (1, dn_rect, -1.0)):
                ids = {}

                def vid(i, j):
                    if (i, j) not in ids:
                        x, z = float(gx[i, j]), float(gz[i, j])
                        # A gentle camber: the wing rises a little towards its leading edge and tip.
                        y = hinge_y + 0.004 * math.sin(min(1.0, (x - x0) / (x1 - x0)) * math.pi * 0.5)
                        ids[(i, j)] = b.vert((s * x, y + (0.0002 if normal > 0 else -0.0002), z), paint.wing_uv(rect, box, x, z), {bone: 1})
                    return ids[(i, j)]
                for i in range(nx):
                    for j in range(nz):
                        corners = [sd[i, j], sd[i + 1, j], sd[i + 1, j + 1], sd[i, j + 1]]
                        if min(corners) > W.FRINGE + cell * 0.75:
                            continue
                        b.face([vid(i, j), vid(i + 1, j), vid(i + 1, j + 1), vid(i, j + 1)], v3(0, normal, 0), WINGS)


def card(b, root, along, side, length, width, kind, weights):
    rect = paint.fur_rect(kind)
    a = root - side * width / 2
    c = root + side * width / 2
    ids = [b.vert(a, in_rect(rect, 0, 0), weights), b.vert(c, in_rect(rect, 1, 0), weights),
           b.vert(c + along * length, in_rect(rect, 1, 1), weights), b.vert(a + along * length, in_rect(rect, 0, 1), weights)]
    b.face(ids, np.cross(along, side), FUR)


def build_fur(b, loft, rng):
    """Hair: cards lying back over the head and thorax, shorter on the abdomen, tufts on the palps."""
    count = len(loft.z)
    zones = [(-0.19, -0.11, 110, (0.016, 0.026), (0, 1, 4)), (-0.11, 0.07, 520, (0.024, 0.04), (0, 1, 2, 3)), (0.07, 0.37, 260, (0.012, 0.02), (4, 5, 3))]
    for z0, z1, n, (lo, hi), kinds in zones:
        for _ in range(n):
            z = rng.uniform(z0, z1)
            th = rng.uniform(-math.pi, math.pi)
            # Fewer underneath: the hair is thickest on the back.
            if math.cos(th) < -0.3 and rng.uniform() < 0.6:
                th = rng.uniform(-1.6, 1.6)
            i = int(np.clip(np.searchsorted(loft.z, z), 1, count - 1))
            p, nrm = loft.point(i, th)
            if loft.w[i] < 0.01:
                continue
            back = v3(0, 0, 1)
            along = norm(nrm * rng.uniform(0.3, 0.7) + back * rng.uniform(0.6, 1.0) + v3(*rng.uniform(-0.3, 0.3, 3)))
            side = norm(np.cross(along, nrm))
            twist = rng.uniform(-0.7, 0.7)
            side = norm(side * math.cos(twist) + nrm * math.sin(twist))
            card(b, p - nrm * 0.003, along, side, rng.uniform(lo, hi), rng.uniform(0.009, 0.014), int(kinds[rng.randint(len(kinds))]), body_weights(p[2]))
    # The palps: two hairy beaks jutting forward and up from under the face.
    for s in (1, -1):
        base = side_of(s, v3(0.009, -0.018, -0.182))
        for _ in range(26):
            along = norm(v3(s * rng.uniform(0.0, 0.25), rng.uniform(0.25, 0.7), -1.0))
            side = norm(np.cross(along, v3(*rng.uniform(-1, 1, 3))))
            card(b, base + v3(*rng.uniform(-0.004, 0.004, 3)), along, side, rng.uniform(0.03, 0.05), rng.uniform(0.012, 0.018), int(rng.choice([4, 6, 7])), {"head": 1})
        # The forelegs' brushes.
        root = side_of(s, v3(0.03, -0.036, -0.1))
        for _ in range(10):
            along = norm(v3(s * rng.uniform(0.0, 0.4), rng.uniform(-0.6, 0.0), -1.0))
            side = norm(np.cross(along, v3(*rng.uniform(-1, 1, 3))))
            card(b, root, along, side, rng.uniform(0.02, 0.03), 0.012, int(rng.choice([6, 7])), {"body": 1})


# ------------------------------------------------------------------ armature

def bones():
    """name: (head, tail, parent), in game coordinates."""
    out = {
        "body": (v3(0, 0, 0), v3(0, 0, -0.1), None),
        "head": (HEAD_PIVOT, HEAD_PIVOT + v3(0, 0, -0.06), "body"),
        "abdomen": (ABDOMEN_BASE, ABDOMEN_BASE + v3(0, -0.01, 0.13), "body"),
    }
    for s in (1, -1):
        n = "R" if s > 0 else "L"
        out[f"antenna_{n}"] = (side_of(s, ANTENNA_BASE), side_of(s, ANTENNA_BASE + ANTENNA_DIR * 0.1), "head")
        out[f"forewing_{n}"] = (side_of(s, FORE_HINGE), side_of(s, FORE_HINGE + v3(0.3, 0, -0.1)), "body")
        out[f"hindwing_{n}"] = (side_of(s, HIND_HINGE), side_of(s, HIND_HINGE + v3(0.25, 0, 0.12)), "body")
        for k, joints in LEGS.items():
            out[f"leg_{n}_{k}"] = (side_of(s, joints[0]), side_of(s, joints[-1]), "body")
    return out


def make_armature():
    data = bpy.data.armatures.new("ButterflyRig")
    obj = bpy.data.objects.new("ButterflyRig", data)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    spec = bones()
    made = {}
    for name, (head, tail, _) in spec.items():
        eb = data.edit_bones.new(name)
        eb.head, eb.tail = B(head), B(tail)
        eb.roll = 0
        eb.use_deform = True
        made[name] = eb
    for name, (_, _, parent) in spec.items():
        if parent:
            made[name].parent = made[parent]
            made[name].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


# ------------------------------------------------------------------ materials

def image(name, pixels, colourspace):
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=True)
    img.colorspace_settings.name = colourspace
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :pixels.shape[2]] = pixels
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return img


def material(name, base, normal, orm, kind, spec=None):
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
    bsdf.inputs["IOR"].default_value = 1.5
    if kind in ("wings", "fur"):
        rnd = nt.nodes.new("ShaderNodeMath")
        rnd.operation = "ROUND"
        nt.links.new(tex.outputs["Alpha"], rnd.inputs[0])
        nt.links.new(rnd.outputs["Value"], bsdf.inputs["Alpha"])
    m.use_backface_culling = kind != "fur"
    if kind == "wings":
        # Scales are velvety: a soft sheen at grazing angles (KHR_materials_sheen).
        # The exporter writes the tint as the sheen colour (the weight is not carried): keep it dim.
        bsdf.inputs["Sheen Weight"].default_value = 1.0
        bsdf.inputs["Sheen Roughness"].default_value = 0.4
        bsdf.inputs["Sheen Tint"].default_value = (0.16, 0.13, 0.12, 1.0)
        # The blue scales are structural colour: a strong, blue specular there (the texture), a
        # dielectric's plain 4 % elsewhere. A level above 0.5 multiplies F0 by twice it; the exporter
        # writes that into specularColorFactor (SPEC_BOOST) with the texture as specularColorTexture.
        stex = nt.nodes.new("ShaderNodeTexImage")
        stex.image = spec
        nt.links.new(stex.outputs["Color"], bsdf.inputs["Specular Tint"])
        bsdf.inputs["Specular IOR Level"].default_value = paint.SPEC_BOOST / 2
    if kind == "fur":
        bsdf.inputs["Sheen Weight"].default_value = 1.0
        bsdf.inputs["Sheen Roughness"].default_value = 0.6
        bsdf.inputs["Sheen Tint"].default_value = (0.3, 0.22, 0.16, 1.0)
    return m


def make_object(name, b, materials, rig):
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in b.verts], [], b.faces)
    me.update()
    uv = me.uv_layers.new(name="UVMap")
    loop_vi = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get("vertex_index", loop_vi)
    uv.data.foreach_set("uv", np.array(b.uvs, dtype=np.float32)[loop_vi].ravel())
    for m in materials:
        me.materials.append(m)
    me.polygons.foreach_set("material_index", np.array(b.mats, dtype=np.int32))
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    groups = {}
    for vi, wd in enumerate(b.weights):
        for bone, w in wd.items():
            groups.setdefault(bone, {}).setdefault(round(w, 5), []).append(vi)
    for bone, by_weight in sorted(groups.items()):
        vg = obj.vertex_groups.new(name=bone)
        for w, idx in by_weight.items():
            vg.add(idx, w, "REPLACE")
    obj.parent = rig
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = rig
    return obj


# ------------------------------------------------------------------ build

def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rng = np.random.RandomState(SEED)
    b = Builder()
    loft = Loft()
    build_wings(b)
    build_body(b, loft)
    build_eyes(b)
    build_antennae(b)
    build_proboscis(b)
    build_legs(b)
    build_fur(b, loft, rng)
    tris = sum(len(f) - 2 for f in b.faces)
    print(f"butterfly: {len(b.verts)} vertices, {tris} triangles")

    atlas = paint.Atlas()
    paint.paint_wings(atlas, SEED)
    paint.paint_body(atlas, SEED + 20, HEAD_END, THORAX_END)
    paint.paint_fur(atlas, SEED + 21)
    paint.paint_eye(atlas, SEED + 22)
    paint.paint_leg(atlas, SEED + 23)
    paint.paint_antenna(atlas, SEED + 24, CLUB_FROM)
    paint.bleed(atlas)
    colour = np.dstack([np.clip(atlas.colour, 0, 1), atlas.alpha])
    normal = paint.normal_map(paint.blur(atlas.height, 1), 5.0)
    # The ORM image: no occlusion (red), green roughness, blue metalness (none).
    orm = np.dstack([np.zeros_like(atlas.rough), np.clip(atlas.rough, 0, 1), np.zeros_like(atlas.rough)])
    # The wings' specular colour: the structural blue scales flash blue (KHR_materials_specular).
    spec_img = image("butterfly_specular", paint.specular(atlas), "sRGB")
    base_img = image("butterfly_colour", colour, "sRGB")
    normal_img = image("butterfly_normal", normal, "Non-Color")
    orm_img = image("butterfly_orm", orm, "Non-Color")
    if ATLAS_PNG:
        base_img.filepath_raw = ATLAS_PNG
        base_img.file_format = "PNG"
        base_img.save()
    mats = [material("butterfly_wings", base_img, normal_img, orm_img, "wings", spec_img),
            material("butterfly_body", base_img, normal_img, orm_img, "body"),
            material("butterfly_fur", base_img, normal_img, orm_img, "fur")]

    rig = make_armature()
    obj = make_object("butterfly", b, mats, rig)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB", export_image_format="WEBP", export_image_quality=84,
        export_animations=False, export_skins=True, export_influence_nb=4, export_def_bones=False,
        export_yup=True, export_apply=False, export_texcoords=True, export_normals=True,
        export_tangents=False, export_materials="EXPORT", export_rest_position_armature=True,
        export_leaf_bone=False)
    print(f"butterfly: wrote {OUT} ({os.path.getsize(OUT)} bytes)")
    if RENDER:
        import butterfly_render
        butterfly_render.render(rig, obj, RENDER)


main()
