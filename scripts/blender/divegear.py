# The founder's dive gear: a scuba mask, a tank with its valve and first stage, a hose to a
# regulator at the mouth, and a BCD harness, fitted to each avatar animal (the bald eagle and the
# peacock butterfly) and worn under the beach sea (src/ui/world/avatars/diveGear*.ts).
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/divegear.py -- \
#       [--out src/ui/world/models/divegear.glb] [--render DIR]
#
# Headless only. Deterministic (fixed seed DIVE_SEED, no clock, no randomness Blender picks): the
# same Blender build gives the same GLB, byte for byte. Nothing in the GLB is edited by hand.
#
# How it fits: the script loads the avatars' own models (src/ui/world/models/eagle.glb and
# butterfly.glb, read only) and fits every piece to their rest surfaces with a BVH: the mask's skirt
# is drawn back from its lens frame until it seals on the face round each eye, the strap is laid on
# the head, the harness bands run round the body's real cross-sections, and every vertex that would
# be inside the animal is pushed back out past its skin. Each piece is exported in its animal's model
# frame (X to its right, Y up, Z back: it faces -Z, the avatars' own units), so the runtime carries it
# by a bone the way the beach's sunglasses are carried: bone · inverse bind · point.
#
#   <animal>_mask   head bone: twin tempered-glass lenses (material divegear_glass) in a moulded
#                   frame, a black silicone skirt round each eye, the bridge, a split strap with
#                   buckles, and the regulator's second stage at the mouth (material divegear_gear).
#   <animal>_tank   body bone: an aluminium cylinder (bare, brushed), its rubber boot, the K-valve
#                   and handwheel, the first stage with its hose fittings, the inflator hose to the
#                   left shoulder, cam bands and the BCD's back panel and harness bands.
#   empties         <animal>_hose_0..3 (0 and 1 on the head, 2 and 3 on the body: the live hose's
#                   path from the second stage to the first stage, drawn by the runtime so it bends
#                   with the neck), <animal>_exhaust_0 and _1 (head: the tee's two ports, where
#                   the bubbles leave, one each side), <animal>_mouthpiece_0 and _1 (head: the
#                   mouthpiece from the housing to its bite at the mouth), <animal>_mask_pivot and
#                   <animal>_tank_pivot (where each piece grows from as it goes on).
#
# Two materials, one draw call each per piece: the glass, and everything else on a 32 px palette
# (colour, roughness, metalness per swatch), so aluminium, chrome, silicone, webbing and the yellow
# plastic share one material. Coordinates in this file are the game's; B() turns them into Blender's.
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.join(ROOT, "src/ui/world/models/divegear.glb")
RENDER = None
for i, a in enumerate(ARGS):
    if a == "--out":
        OUT = os.path.abspath(ARGS[i + 1])
    if a == "--render":
        RENDER = os.path.abspath(ARGS[i + 1])
DIVE_SEED = 0xD17E
MODELS = os.path.join(ROOT, "src/ui/world/models")


def B(p):
    return (float(p[0]), float(-p[2]), float(p[1]))


def G(v):
    return np.array((v[0], v[2], -v[1]), dtype=float)


def v3(*a):
    return np.array(a, dtype=float)


def norm(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v)
    return v / n if n > 1e-12 else v


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3 - 2 * t)


# ------------------------------------------------------------------ palette (one material for everything but the glass)

# name: (sRGB colour, roughness, metalness). Each swatch is a 4 x 4 cell of an 8 x 8 grid (32 px).
SWATCHES = {
    "aluminium": ((0.80, 0.82, 0.84), 0.34, 0.85),
    "chrome": ((0.93, 0.93, 0.95), 0.12, 1.0),
    "rubber": ((0.035, 0.035, 0.04), 0.62, 0.0),
    "silicone": ((0.045, 0.047, 0.052), 0.32, 0.0),
    "frame": ((0.96, 0.74, 0.06), 0.34, 0.0),
    "plastic": ((0.10, 0.10, 0.11), 0.42, 0.0),
    "webbing": ((0.055, 0.058, 0.066), 0.85, 0.0),
    "buckle": ((0.30, 0.31, 0.33), 0.38, 0.0),
    "gauge": ((0.94, 0.94, 0.91), 0.28, 0.0),
    "bladder": ((0.07, 0.075, 0.085), 0.55, 0.0),
    "accent": ((0.96, 0.74, 0.06), 0.4, 0.0),
    "brass": ((0.86, 0.70, 0.40), 0.25, 1.0),
    "label": ((0.97, 0.97, 0.95), 0.4, 0.0),
    "glasslip": ((0.55, 0.72, 0.66), 0.08, 0.0),
}
SWATCH_INDEX = {name: i for i, name in enumerate(SWATCHES)}
GRID, CELL = 8, 4


def swatch_uv(name):
    i = SWATCH_INDEX[name]
    cx, cy = i % GRID, i // GRID
    return ((cx + 0.5) / GRID, 1 - (cy + 0.5) / GRID)


def palette_images():
    size = GRID * CELL
    base = np.zeros((size, size, 4), dtype=np.float32)
    orm = np.zeros((size, size, 4), dtype=np.float32)
    base[..., 3] = 1
    orm[..., 3] = 1
    for name, (rgb, rough, metal) in SWATCHES.items():
        i = SWATCH_INDEX[name]
        cx, cy = i % GRID, i // GRID
        # Blender images are stored bottom row first; UVs above put cell row 0 at the top.
        y0 = size - (cy + 1) * CELL
        base[y0:y0 + CELL, cx * CELL:(cx + 1) * CELL, :3] = rgb
        orm[y0:y0 + CELL, cx * CELL:(cx + 1) * CELL, :3] = (1.0, rough, metal)
    images = []
    for name, px, colour in (("divegear_palette", base, "sRGB"), ("divegear_orm", orm, "Non-Color")):
        img = bpy.data.images.new(name, size, size, alpha=False)
        img.colorspace_settings.name = colour
        img.pixels.foreach_set(px.ravel())
        img.update()
        img.pack()
        images.append(img)
    return images


# ------------------------------------------------------------------ mesh building

GLASS, GEAR = 0, 1


class Builder:
    def __init__(self):
        self.verts, self.uvs, self.faces, self.mats = [], [], [], []
        self.lift = []  # per vertex: how far outside the animal's skin it must stay (None: free)

    def vert(self, p, swatch, lift=None):
        self.verts.append(np.asarray(p, dtype=float).copy())
        self.uvs.append(swatch_uv(swatch))
        self.lift.append(lift)
        return len(self.verts) - 1

    def face(self, idx, outward, mat=GEAR):
        p = [self.verts[i] for i in idx]
        n = np.cross(p[1] - p[0], p[2] - p[0])
        if len(idx) == 4:
            n = n + np.cross(p[2] - p[0], p[3] - p[0])
        if np.linalg.norm(n) < 1e-14:
            return
        if np.dot(n, outward) < 0:
            idx = list(reversed(idx))
        self.faces.append(tuple(idx))
        self.mats.append(mat)

    def transform(self, start, m):
        """Applies the 4x4 m to every vertex added since index `start`."""
        for i in range(start, len(self.verts)):
            p = self.verts[i]
            self.verts[i] = (m @ np.append(p, 1.0))[:3]

    def mirror_x(self, start):
        """Adds a mirrored copy (x -> -x) of everything built since vertex `start` (faces too)."""
        end = len(self.verts)
        fstart = next((k for k, f in enumerate(self.faces) if min(f) >= start), len(self.faces))
        offset = end - start
        for i in range(start, end):
            p = self.verts[i].copy()
            p[0] = -p[0]
            self.verts.append(p)
            self.uvs.append(self.uvs[i])
            self.lift.append(self.lift[i])
        for k in range(fstart, len(self.faces)):
            f = self.faces[k]
            if min(f) < start:
                continue
            self.faces.append(tuple(reversed([i + offset for i in f])))
            self.mats.append(self.mats[k])

    def tris(self):
        return sum(len(f) - 2 for f in self.faces)


def frame_basis(axis, hint=v3(1, 0, 0)):
    """Two unit vectors at right angles to `axis` (and to each other), the first near `hint`."""
    a = norm(axis)
    s = norm(hint - a * np.dot(hint, a))
    if np.linalg.norm(hint - a * np.dot(hint, a)) < 1e-6:
        s = norm(np.cross(a, v3(0, 0, 1)))
    return s, np.cross(a, s)


def lathe(b, profile, swatch, segs, origin=v3(0, 0, 0), axis=v3(0, 1, 0), hint=v3(1, 0, 0), lift=None, a0=0.0, a1=2 * math.pi):
    """
    A surface of revolution: profile is [(r, y)] from one end to the other (a closed solid runs from
    r = 0 at one end, out, along and back in); a repeated point makes a hard edge there. `swatch` is a
    name or a list per profile segment. Returns nothing; faces face outwards.
    """
    a = norm(axis)
    s, t = frame_basis(a, hint)
    full = abs(a1 - a0 - 2 * math.pi) < 1e-9
    count = segs if full else segs + 1
    rows = []
    for k, (r, y) in enumerate(profile):
        sw = swatch[min(k, len(swatch) - 1)] if isinstance(swatch, list) else swatch
        # A row's swatch is that of the segment it starts; its hard-edge twin takes the next one.
        row = []
        for j in range(count):
            ang = a0 + (a1 - a0) * j / segs
            d = s * math.cos(ang) + t * math.sin(ang)
            row.append(b.vert(origin + a * y + d * r, sw, lift))
        rows.append(row)
    for k in range(len(profile) - 1):
        (r0, y0), (r1, y1) = profile[k], profile[k + 1]
        if abs(r0 - r1) < 1e-12 and abs(y0 - y1) < 1e-12:
            continue
        sw = swatch[min(k, len(swatch) - 1)] if isinstance(swatch, list) else swatch
        dr, dy = r1 - r0, y1 - y0
        for j in range(segs):
            j1 = (j + 1) % count if full else j + 1
            ang = a0 + (a1 - a0) * (j + 0.5) / segs
            d = s * math.cos(ang) + t * math.sin(ang)
            outward = d * dy - a * dr
            idx = [rows[k][j], rows[k][j1], rows[k + 1][j1], rows[k + 1][j]]
            # Re-colour by segment (the row was made with its own swatch).
            for vi in idx[:2]:
                b.uvs[vi] = swatch_uv(sw) if k == 0 or b.uvs[vi] == swatch_uv(sw) else b.uvs[vi]
            if r0 < 1e-12:
                b.face([rows[k][j], rows[k + 1][j1], rows[k + 1][j]], outward)
            elif r1 < 1e-12:
                b.face([rows[k][j], rows[k][j1], rows[k + 1][j]], outward)
            else:
                b.face(idx, outward)


def sweep(b, path, section, swatch, closed_section=True, up=None, lift=None, caps=True):
    """
    Sweeps a 2D section [(x, y)] (x across, y along the up vector) along a 3D path, with parallel
    transport (or a given up vector per point). Caps both ends flat. Faces face outwards for a
    counter-clockwise section.
    """
    pts = [np.asarray(p, dtype=float) for p in path]
    n = len(pts)
    rows, frames = [], []
    prev = None
    for i, p in enumerate(pts):
        tan = norm(pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)])
        if up is not None:
            u = up[i] if isinstance(up, list) else up
            u = norm(u - tan * np.dot(u, tan))
        elif prev is None:
            ref = v3(0, 1, 0) if abs(tan[1]) < 0.9 else v3(1, 0, 0)
            u = norm(ref - tan * np.dot(ref, tan))
        else:
            u = norm(prev - tan * np.dot(prev, tan))
        prev = u
        side = np.cross(u, tan)
        frames.append((side, u, tan))
        rows.append([b.vert(p + side * x + u * y, swatch, lift) for (x, y) in section])
    m = len(section)
    loop = m if closed_section else m - 1
    for i in range(n - 1):
        for k in range(loop):
            k1 = (k + 1) % m
            mid = (b.verts[rows[i][k]] + b.verts[rows[i + 1][k1]]) / 2
            centre = (pts[i] + pts[i + 1]) / 2
            b.face([rows[i][k], rows[i][k1], rows[i + 1][k1], rows[i + 1][k]], mid - centre)
    if caps and closed_section:
        for i, sign in ((0, -1), (n - 1, 1)):
            c = b.vert(pts[i], swatch, lift)
            tan = frames[i][2] * sign
            for k in range(m):
                b.face([rows[i][k], rows[i][(k + 1) % m], c], tan)
    return rows


def circle(r, sides, squash=1.0):
    return [(r * math.cos(2 * math.pi * k / sides), r * squash * math.sin(2 * math.pi * k / sides)) for k in range(sides)]


def rounded_rect(w, h, r, per=3):
    """A rounded rectangle, w x h, corner radius r, counter-clockwise from the right middle."""
    out = []
    for cx, cy, a0 in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for k in range(per + 1):
            a = math.radians(a0 + 90 * k / per)
            out.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return out


def catmull(points, samples):
    pts = [np.asarray(p, dtype=float) for p in points]
    pts = [pts[0] * 2 - pts[1]] + pts + [pts[-1] * 2 - pts[-2]]
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        for t in np.linspace(0, 1, samples, endpoint=False):
            t2, t3 = t * t, t * t * t
            out.append(0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(pts[-2])
    return out


# ------------------------------------------------------------------ the animal's skin

class Skin:
    """The avatar's rest surface (its opaque shell and eyes), for fitting: nearest points and rays."""

    def __init__(self, path, keep):
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=path)
        new = [o for o in bpy.data.objects if o not in before]
        mesh = next(o for o in new if o.type == "MESH" and o.data.materials and o.data.materials[0].name in keep | {o.data.materials[0].name} and len(o.data.polygons) > 100)
        bm = bmesh.new()
        bm.from_mesh(mesh.data)
        bm.transform(mesh.matrix_world)
        drop = [f for f in bm.faces if mesh.data.materials[f.material_index].name not in keep]
        for f in drop:
            bm.faces.remove(f)
        bm.normal_update()
        self.bvh = BVHTree.FromBMesh(bm)
        bm.free()
        for o in new:
            bpy.data.objects.remove(o, do_unlink=True)

    def nearest(self, p):
        loc, nrm, _, _ = self.bvh.find_nearest(Vector(B(p)))
        return G(loc), norm(G(nrm))

    def on(self, p, lift):
        """The skin's point nearest p, lifted `lift` out along its normal."""
        q, n = self.nearest(p)
        return q + n * lift, n

    def ray(self, p, d, far=1.0):
        loc, nrm, _, dist = self.bvh.ray_cast(Vector(B(p)), Vector(B(norm(d))), far)
        return (G(loc), norm(G(nrm))) if loc is not None else (None, None)

    def push_out(self, b, start=0, least=0.0):
        """Every vertex closer to the skin than its `lift` (or `least`, for one without), or inside it, goes out past it."""
        moved = 0
        for i in range(start, len(b.verts)):
            lift = b.lift[i] if b.lift[i] is not None else least
            p = b.verts[i]
            q, n = self.nearest(p)
            out = np.dot(p - q, n)
            if out < lift:
                b.verts[i] = p + n * (lift - out)
                moved += 1
        return moved


# ------------------------------------------------------------------ the mask

def superellipse(a, e=3.4, squash=1.0, fwd=1.0):
    """A unit outline point at angle a (0 forward along u, pi/2 up), a little fuller forward and flatter on top."""
    c, s = math.cos(a), math.sin(a)
    x = math.copysign(abs(c) ** (2 / e), c) * (fwd if c > 0 else 1.0)
    y = math.copysign(abs(s) ** (2 / e), s) * (squash if s > 0 else 1.0)
    return x, y


def build_mask(b, skin, fit):
    """
    One side's lens, frame, skirt, half the bridge and that side's strap, built on the right (+x)
    and mirrored. `fit` holds the animal's measures (its own units).
    """
    start = len(b.verts)
    k = fit["k"]  # the animal's scale: the eagle's head is 1
    eye, n = fit["eye"], norm(fit["normal"])
    up0 = v3(0, 1, 0)
    u = norm(np.cross(up0, n))      # along the face, forwards (for the right side, -z and in)
    if u[2] > 0:
        u = -u
    w = norm(np.cross(n, u))         # up across the lens
    if w[1] < 0:
        w = -w
    centre = eye + n * fit["gap"]
    ra, rb, seg = fit["ra"], fit["rb"], 24

    def outline(a, grow=0.0, out=0.0, dome=0.0):
        x, y = superellipse(a, fit.get("e", 3.4), fit.get("squash", 0.94), fit.get("fwd", 1.08))
        r2 = min(1.0, x * x + y * y)
        p = centre + u * x * (ra + grow) + w * y * (rb + grow) + n * (out + dome * (1 - r2))
        # The top leans out over the brow.
        p = p + n * (y * rb * fit.get("lean", 0.0))
        return p

    angles = [2 * math.pi * j / seg for j in range(seg)]
    # The lens: tempered glass, a shallow dome, its edge seated in the frame.
    rings = [0.0, 0.35, 0.62, 0.84, 1.0]
    lens_rows = []
    for t in rings:
        row = []
        for a in angles:
            x, y = superellipse(a, fit.get("e", 3.4), fit.get("squash", 0.94), fit.get("fwd", 1.08))
            p = centre + u * x * ra * t + w * y * rb * t + n * (0.0025 * k * (1 - t * t) + y * t * rb * fit.get("lean", 0.0))
            row.append(p)
        lens_rows.append(row)
    centre_v = b.vert(centre + n * 0.0025 * k, "glasslip")
    rows = [[b.vert(p, "glasslip") for p in row] for row in lens_rows[1:]]
    for j in range(seg):
        j1 = (j + 1) % seg
        b.face([centre_v, rows[0][j], rows[0][j1]], n, GLASS)
        for r in range(len(rows) - 1):
            b.face([rows[r][j], rows[r][j1], rows[r + 1][j1], rows[r + 1][j]], n, GLASS)
    # The frame: a moulded rim round the lens, its lip over the glass's edge, its body running back to the skirt.
    prof = [(-0.0016, 0.0016), (0.0, 0.0034), (0.0032, 0.0042), (0.0058, 0.0024), (0.0064, -0.002), (0.0056, -0.0065), (0.0032, -0.0078)]
    frame_rows = []
    for gi, (grow, off) in enumerate(prof):
        frame_rows.append([b.vert(outline(a, grow * k, off * k), "frame", 0.0012 * k) for a in angles])
    for r in range(len(prof) - 1):
        for j in range(seg):
            j1 = (j + 1) % seg
            mid = (b.verts[frame_rows[r][j]] + b.verts[frame_rows[r + 1][j1]]) / 2
            radial = mid - centre
            b.face([frame_rows[r][j], frame_rows[r][j1], frame_rows[r + 1][j1], frame_rows[r + 1][j]], radial + n * 0.2 * np.linalg.norm(radial))
    # The skirt: soft black silicone from the frame's back to a seal on the face, bulging a little,
    # its feathered lip lying on the skin. An outer and an inner wall, so it reads solid through the glass.
    back = [b.verts[i] for i in frame_rows[-1]]
    seals = []
    for j, a in enumerate(angles):
        p = back[j]
        q, qn = skin.ray(p + n * 0.01 * k, -n, 0.2 * k)
        if q is None:
            q, qn = skin.nearest(p - n * 0.02 * k)
        # Splay the seal a little outwards from the lens's middle, along the skin.
        radial = norm(p - centre - n * np.dot(p - centre, n))
        flare = radial - qn * np.dot(radial, qn)
        q2, qn2 = skin.on(q + flare * 0.004 * k, 0.0012 * k)
        seals.append((q2, qn2, radial))
    layers = 5
    outer_rows, inner_rows = [], []
    for li in range(layers + 1):
        t = li / layers
        orow, irow = [], []
        for j in range(seg):
            p = back[j]
            q, qn, radial = seals[j]
            bulge = math.sin(math.pi * t) * 0.0032 * k
            c = lerp(p, q, smooth(t) * 0.85 + t * 0.15) + radial * bulge
            orow.append(b.vert(c, "silicone", 0.0012 * k))
            irow.append(b.vert(c - radial * 0.0016 * k + n * 0.0003 * k, "silicone", 0.0004 * k))
        outer_rows.append(orow)
        inner_rows.append(irow)
    for li in range(layers):
        for j in range(seg):
            j1 = (j + 1) % seg
            mid = (b.verts[outer_rows[li][j]] + b.verts[outer_rows[li + 1][j1]]) / 2
            out = mid - (centre - n * 0.02 * k)
            out = out - n * np.dot(out, n) * 0.6
            b.face([outer_rows[li][j], outer_rows[li][j1], outer_rows[li + 1][j1], outer_rows[li + 1][j]], out)
            b.face([inner_rows[li][j], inner_rows[li][j1], inner_rows[li + 1][j1], inner_rows[li + 1][j]], -out)
    # Close the inner wall to the frame's inside, under the lens.
    lip = [b.verts[i] for i in frame_rows[0]]
    for j in range(seg):
        j1 = (j + 1) % seg
        b.face([inner_rows[0][j], inner_rows[0][j1], frame_rows[0][j1], frame_rows[0][j]], -(lip[j] - centre))
    # The bridge: half of it, from the frame's inner top round to the midline over the face.
    a_in = math.radians(fit.get("bridge_angle", 28))
    p0 = outline(a_in, 0.0045 * k, -0.001 * k)
    mid, _ = skin.on(fit["bridge"], fit["bridge_lift"])
    p1 = lerp(p0, mid, 0.5) + norm(n + w) * 0.002 * k
    path = catmull([p0, p1, mid * v3(0, 1, 1) + v3(0.0, 0, 0)], 6)
    br = rounded_rect(0.0055 * k, 0.0085 * k, 0.0022 * k, 2)
    sweep(b, path, br, "frame", up=[w] * len(path), lift=0.0015 * k)
    # The strap: a buckle on the frame's back end, then a silicone band laid on the head to the
    # midline at the back, split into two bands there for grip.
    a_out = math.pi + math.radians(fit.get("strap_angle", 8))
    s0 = outline(a_out, 0.0058 * k, -0.002 * k)
    buckle_axis = norm(s0 - centre)
    bk = rounded_rect(0.006 * k, 0.012 * k, 0.0018 * k, 2)
    sweep(b, [s0 - buckle_axis * 0.002 * k, s0 + buckle_axis * 0.009 * k], bk, "buckle", up=[w, w], lift=0.0015 * k)
    strap_start = s0 + buckle_axis * 0.009 * k
    for band, (dy, width) in enumerate(fit["strap_bands"]):
        ctrl = [strap_start] + [np.asarray(p, dtype=float) + v3(0, dy, 0) * (1 if i else 0.3) for i, p in enumerate(fit["strap"])]
        raw = catmull(ctrl, 7)
        path, ups = [], []
        for i, p in enumerate(raw):
            t = i / (len(raw) - 1)
            q, qn = skin.on(p, (0.0034 if t > 0.2 else lerp(0.006, 0.0034, t / 0.2)) * k)
            path.append(q if t > 0.05 else p)
            ups.append(qn if t > 0.05 else w)
        # End exactly on the midline, so the mirror closes the loop.
        path[-1] = path[-1] * v3(0, 1, 1)
        rows = []
        for i, p in enumerate(path):
            tan = norm(path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)])
            up = norm(ups[i] - tan * np.dot(ups[i], tan))
            across = norm(np.cross(up, tan))
            hw = width * k / 2
            th = 0.0016 * k
            sec = [(-hw, 0.0), (hw, 0.0), (hw * 0.96, th), (-hw * 0.96, th)]
            rows.append([b.vert(p + across * x + up * y, "silicone", 0.0015 * k) for (x, y) in sec])
        for i in range(len(rows) - 1):
            for kk in range(4):
                kk1 = (kk + 1) % 4
                mid_p = (b.verts[rows[i][kk]] + b.verts[rows[i + 1][kk1]]) / 2
                b.face([rows[i][kk], rows[i][kk1], rows[i + 1][kk1], rows[i + 1][kk]], mid_p - path[i] + ups[i] * 0.0008 * k)
    skin.push_out(b, start, 0.001 * k)
    b.mirror_x(start)


def build_regulator(b, skin, fit):
    """
    The second stage at the mouth: a round housing with a ribbed purge cover, the exhaust tee under
    it, the mouthpiece into the mouth and the hose's swivel and nut on the right. Returns the hose's
    first two points (its end at the housing, then out along its bend restrictor), the exhaust tee's two ports and
    the mouthpiece (where it leaves the housing, and its bite flange at the mouth).
    """
    k = fit["k"]
    c, face = fit["reg"], norm(fit["reg_face"])
    # The mouthpiece's bite flange rests at the mouth, on the skin, not inside it.
    mouth, _ = skin.on(fit["mouth"], 0.0035 * k)
    r = fit["reg_r"]
    start = len(b.verts)
    s, t = frame_basis(face, v3(0, 1, 0))  # s up-ish, t across
    if s[1] < 0:
        s, t = -s, -t
    # Housing: a squat drum, its back (towards the mouth) flatter.
    lathe(b, [(0, -0.55 * r), (0.55 * r, -0.55 * r), (0.9 * r, -0.45 * r), (r, -0.2 * r), (r, 0.18 * r), (r, 0.18 * r), (0.96 * r, 0.3 * r)],
          "plastic", 20, origin=c, axis=face, hint=s)
    # The purge cover, in the yellow, domed, with a ribbed rubber button.
    lathe(b, [(0.96 * r, 0.3 * r), (0.98 * r, 0.36 * r), (0.85 * r, 0.52 * r), (0.55 * r, 0.6 * r), (0.55 * r, 0.6 * r), (0.5 * r, 0.62 * r), (0.38 * r, 0.7 * r), (0.0, 0.72 * r)],
          ["accent", "accent", "accent", "rubber", "rubber", "rubber", "rubber"], 20, origin=c, axis=face, hint=s)
    for j in range(6):
        ang = math.pi * 2 * j / 6
        d = s * math.cos(ang) + t * math.sin(ang)
        sweep(b, [c + face * 0.62 * r + d * 0.14 * r, c + face * 0.6 * r + d * 0.5 * r], circle(0.045 * r, 4), "rubber", lift=None)
    # The exhaust tee: a short, flat moustache tucked under the housing's back, right by the mouthpiece (as on a real
    # second stage, where the tee sits under the diaphragm beside the bite), its two ports at its ends: the bubbles
    # of each breath leave from them, one on each side.
    tee = [c + face * (-0.45 * r) - s * (0.72 * r) + t * (x * r) for x in (-0.55, -0.33, 0.0, 0.33, 0.55)]
    tee = [p - s * (0.08 * r) * (abs(i - 2) / 2) ** 2 for i, p in enumerate(tee)]
    sweep(b, catmull(tee, 3), [(x * r, y * r) for (x, y) in rounded_rect(0.34, 0.5, 0.12, 2)], "rubber", up=[face] * 13)
    ports = [tee[0] - face * (0.1 * r), tee[4] - face * (0.1 * r)]
    # The mouthpiece: a short silicone tube from the housing's back into the mouth, its bite flange at the end.
    back = c - face * 0.5 * r
    path = catmull([back, lerp(back, mouth, 0.55) + s * 0.02 * r, mouth], 4)
    sweep(b, path, circle(0.3 * r, 12, 0.75), "silicone", up=[s] * len(path), caps=False, lift=0.0015 * k)
    lathe(b, [(0, -0.05 * r), (0.45 * r, -0.05 * r), (0.48 * r, 0.05 * r), (0.0, 0.06 * r)], "silicone", 12, origin=mouth, axis=norm(mouth - back), hint=s, lift=0.0015 * k)
    skin.push_out(b, start, 0.001 * k)
    # The hose fitting: a swivel on the right, the chrome nut and the start of the bend restrictor.
    side = norm(fit["reg_inlet"])
    a = c + side * 0.92 * r
    lathe(b, [(0, 0), (0.28 * r, 0), (0.28 * r, 0.35 * r), (0.34 * r, 0.35 * r), (0.34 * r, 0.62 * r), (0.26 * r, 0.62 * r), (0.26 * r, 0.62 * r), (0.24 * r, 1.05 * r), (0.0, 1.05 * r)],
          ["plastic", "chrome", "chrome", "chrome", "chrome", "rubber", "rubber", "rubber"], 12, origin=a, axis=side, hint=s)
    hose0 = a + side * 1.05 * r
    return hose0, side, ports, back, mouth


# ------------------------------------------------------------------ the tank

def build_tank(b, skin, fit):
    """
    The cylinder on its back with valve, first stage, cam bands, BCD panel and harness, in the
    body frame. Returns the hose's last two points (its end at the first stage's port, then the
    first point out of it) and the tank's pivot.
    """
    k = fit["k"]
    R = fit["tank_r"]
    bottom, top = fit["tank_bottom"], fit["tank_top"]
    axis = norm(top - bottom)
    L = np.linalg.norm(top - bottom)
    up_hint = fit["tank_up"]
    side, upv = frame_basis(axis, up_hint)  # side near "up" (away from the back)
    if np.dot(side, up_hint) < 0:
        side = -side
    upv = np.cross(axis, side)
    if upv[0] < 0:  # keep "right" pointing +x
        upv = -upv
    right = upv
    awayv = side  # away from the back
    segs = 24
    # The cylinder: flat bottom with a rounded chine, a straight wall, a domed shoulder into the neck.
    ly = lambda f: f * L
    prof = [(0, 0.0), (0.82 * R, 0.0), (0.95 * R, 0.03 * L), (R, 0.08 * L), (R, 0.86 * L), (0.93 * R, 0.92 * L), (0.7 * R, 0.965 * L), (0.38 * R, 0.995 * L), (0.34 * R, 1.0 * L)]
    lathe(b, prof, "aluminium", segs, origin=bottom, axis=axis, hint=awayv)
    # A painted band below the shoulder: the white hydrostatic-test label.
    lathe(b, [(R * 1.002, 0.72 * L), (R * 1.002, 0.72 * L), (R * 1.003, 0.79 * L), (R * 1.003, 0.79 * L)], ["label", "label", "label"], segs, origin=bottom, axis=axis, hint=awayv, a0=-0.9, a1=0.9)
    # The rubber boot, with ridges.
    boot = [(0.0, -0.02 * L), (0.86 * R, -0.02 * L), (1.04 * R, 0.0), (1.045 * R, 0.03 * L), (1.03 * R, 0.035 * L), (1.045 * R, 0.04 * L), (1.045 * R, 0.07 * L), (1.03 * R, 0.075 * L), (1.045 * R, 0.08 * L), (1.04 * R, 0.13 * L), (1.0 * R, 0.14 * L)]
    lathe(b, boot, "rubber", segs, origin=bottom, axis=axis, hint=awayv)
    # The neck ring and the K-valve: a chrome body on the neck, its outlet to the right with the
    # first stage on it, the black handwheel on the left, the burst disc plug facing away.
    vbase = bottom + axis * L
    lathe(b, [(0.36 * R, -0.005 * L), (0.36 * R, 0.02 * L), (0.36 * R, 0.02 * L), (0.3 * R, 0.025 * L), (0.3 * R, 0.1 * L), (0.3 * R, 0.1 * L), (0.22 * R, 0.12 * L), (0.0, 0.122 * L)],
          ["brass", "brass", "chrome", "chrome", "chrome", "chrome", "chrome"], 20, origin=vbase, axis=axis, hint=awayv)
    vmid = vbase + axis * 0.07 * L
    lathe(b, [(0, 0), (0.2 * R, 0), (0.2 * R, 0.42 * R), (0.24 * R, 0.42 * R), (0.24 * R, 0.5 * R), (0.0, 0.5 * R)], "chrome", 16, origin=vmid, axis=-right, hint=axis)
    knob_c = vmid - right * 0.5 * R
    knob = [(0.0, 0.0), (0.5 * R, 0.0), (0.56 * R, 0.04 * R), (0.56 * R, 0.24 * R), (0.5 * R, 0.28 * R), (0.0, 0.3 * R)]
    lathe(b, knob, "rubber", 24, origin=knob_c, axis=-right, hint=axis)
    for j in range(12):
        ang = 2 * math.pi * j / 12
        d = axis * math.cos(ang) + awayv * math.sin(ang)
        sweep(b, [knob_c - right * 0.03 * R + d * 0.54 * R, knob_c - right * 0.25 * R + d * 0.54 * R], circle(0.06 * R, 5), "rubber")
    lathe(b, [(0, 0), (0.1 * R, 0), (0.1 * R, 0.3 * R), (0.12 * R, 0.3 * R), (0.12 * R, 0.4 * R), (0.0, 0.4 * R)], "chrome", 6, origin=vmid, axis=awayv, hint=axis)
    # The outlet (DIN wheel) and the first stage, standing along the tank's axis to its right.
    lathe(b, [(0, 0), (0.17 * R, 0), (0.17 * R, 0.4 * R), (0.32 * R, 0.4 * R), (0.32 * R, 0.62 * R), (0.0, 0.62 * R)], "chrome", 16, origin=vmid, axis=right, hint=axis)
    fs = vmid + right * 0.9 * R
    fs_axis = axis
    fsr = 0.3 * R
    lathe(b, [(0.0, -0.9 * fsr), (0.85 * fsr, -0.9 * fsr), (fsr, -0.75 * fsr), (fsr, 0.7 * fsr), (fsr, 0.7 * fsr), (1.05 * fsr, 0.75 * fsr), (1.05 * fsr, 1.25 * fsr), (0.9 * fsr, 1.4 * fsr), (0.0, 1.45 * fsr)],
          ["chrome", "chrome", "chrome", "chrome", "rubber", "rubber", "rubber", "rubber"], 20, origin=fs, axis=fs_axis, hint=awayv)
    # Port bosses round the first stage: the primary hose's on the right, pointing on up the tank
    # (towards the head), the inflator's on the left, the gauge's down.
    def port(direction, at_y, length=0.42):
        d = norm(direction)
        o = fs + fs_axis * at_y * fsr + d * 0.9 * fsr
        tip = length * R
        lathe(b, [(0, 0), (0.32 * fsr, 0), (0.32 * fsr, 0.3 * fsr), (0.38 * fsr, 0.3 * fsr), (0.38 * fsr, 0.6 * fsr), (0.28 * fsr, 0.6 * fsr), (0.28 * fsr, 0.6 * fsr), (0.26 * fsr, tip), (0.0, tip)],
              ["chrome", "chrome", "chrome", "chrome", "chrome", "rubber", "rubber", "rubber"], 12, origin=o, axis=d, hint=fs_axis)
        return o + d * tip
    p_primary_dir = norm(right * 0.6 + axis * 0.8)
    hose_end = port(p_primary_dir, 0.2, 0.42)
    inflator_dir = norm(awayv * 0.9 + axis * 0.4)
    inflator_start = port(inflator_dir, -0.2, 0.36)
    gauge_dir = norm(right * 0.5 - axis * 0.85)
    gauge_start = port(gauge_dir, -0.5, 0.36)
    # The BCD's back panel: a padded pad between the tank and the back, laid on the back's surface.
    panel_rows = []
    nz, nx = 9, 7
    pz0, pz1 = fit["panel_z"]
    pw = fit["panel_w"]
    panel_top = []
    for iz in range(nz):
        tz = iz / (nz - 1)
        row = []
        for ix in range(nx):
            tx = ix / (nx - 1) * 2 - 1
            z = lerp(pz0, pz1, tz)
            width = pw * (1 - 0.18 * (2 * tz - 1) ** 4)
            x = tx * width
            hit, hn = skin.ray(v3(x + 0.0007, 1.0 * k, z), v3(0, -1, 0), 2.0 * k)
            if hit is None:
                hit, hn = skin.nearest(v3(x, 0.1 * k, z))
            row.append((hit, hn))
        panel_top.append(row)
    thick = fit["panel_t"]
    top_rows, bot_rows = [], []
    for iz in range(nz):
        tr, br = [], []
        for ix in range(nx):
            hit, hn = panel_top[iz][ix]
            edge = max(abs(ix / (nx - 1) * 2 - 1), abs(iz / (nz - 1) * 2 - 1))
            puff = thick * (1 - 0.6 * edge ** 3)
            tr.append(b.vert(hit + hn * (0.002 * k + puff), "bladder", 0.002 * k))
            br.append(b.vert(hit + hn * 0.0015 * k, "bladder", 0.0012 * k))
        top_rows.append(tr)
        bot_rows.append(br)
    for iz in range(nz - 1):
        for ix in range(nx - 1):
            q = [top_rows[iz][ix], top_rows[iz][ix + 1], top_rows[iz + 1][ix + 1], top_rows[iz + 1][ix]]
            b.face(q, panel_top[iz][ix][1])
    ring = [(0, ix) for ix in range(nx)] + [(iz, nx - 1) for iz in range(1, nz)] + [(nz - 1, ix) for ix in range(nx - 2, -1, -1)] + [(iz, 0) for iz in range(nz - 2, 0, -1)]
    cen = sum(panel_top[iz][ix][0] for iz in range(nz) for ix in range(nx)) / (nz * nx)
    for j in range(len(ring)):
        a0, a1 = ring[j], ring[(j + 1) % len(ring)]
        q = [top_rows[a0[0]][a0[1]], top_rows[a1[0]][a1[1]], bot_rows[a1[0]][a1[1]], bot_rows[a0[0]][a0[1]]]
        mid = (b.verts[q[0]] + b.verts[q[1]]) / 2
        b.face(q, mid - cen)
    # The cam bands: two webbing loops round the tank, each with its cam buckle on the right.
    for f in fit["cam_at"]:
        c = bottom + axis * f * L
        prof = [(1.012 * R, -0.035 * L), (1.03 * R, -0.03 * L), (1.03 * R, 0.03 * L), (1.012 * R, 0.035 * L)]
        lathe(b, prof, "webbing", segs, origin=c, axis=axis, hint=awayv)
        cb = c + right * 1.05 * R
        sweep(b, [cb - axis * 0.05 * L, cb + axis * 0.05 * L], [(x, y) for (x, y) in rounded_rect(0.42 * R, 0.24 * R, 0.08 * R, 2)], "plastic", up=[right, right])
        # The strap from the band down to the panel each side.
        for sx in ((-1, 1) if fit.get("struts", True) else ()):
            p_top = c + right * sx * 0.98 * R - awayv * 0.25 * R
            hit, hn = skin.ray(p_top + v3(0, 0.5 * k, 0), v3(0, -1, 0), 2 * k)
            if hit is None:
                continue
            p_bot = hit + hn * (0.002 * k + thick)
            sweep(b, [p_top, p_bot], [(x, y) for (x, y) in rounded_rect(0.1 * L, 0.012 * k, 0.004 * k, 1)], "webbing", up=[axis, axis])
    # The harness: webbing bands round the body's real cross-sections (front of the wings and behind them).
    for (pz, tilt, width) in fit["bands"]:
        centre = v3(0, fit["band_y"], pz)
        plane_n = norm(v3(0, math.sin(tilt), math.cos(tilt)))
        e1 = v3(1, 0, 0)
        e2 = norm(np.cross(plane_n, e1))
        pts, nrms = [], []
        nb = 40
        for j in range(nb):
            ang = 2 * math.pi * j / nb
            d = e1 * math.cos(ang) + e2 * math.sin(ang)
            hit, hn = skin.ray(centre, d, 2 * k)
            if hit is None:
                continue
            pts.append(hit + d * 0.0035 * k)
            nrms.append(d)
        rows = []
        for j, p in enumerate(pts):
            d = nrms[j]
            hw = width * k / 2
            rows.append([b.vert(p + plane_n * x + d * y, "webbing", 0.0025 * k) for (x, y) in [(-hw, 0.0), (hw, 0.0), (hw * 0.95, 0.0022 * k), (-hw * 0.95, 0.0022 * k)]])
        for j in range(len(rows)):
            j1 = (j + 1) % len(rows)
            for kk in range(4):
                kk1 = (kk + 1) % 4
                mid = (b.verts[rows[j][kk]] + b.verts[rows[j1][kk1]]) / 2
                b.face([rows[j][kk], rows[j][kk1], rows[j1][kk1], rows[j1][kk]], mid - centre)
        # A buckle under the chest (the lowest point).
        low = min(range(len(pts)), key=lambda j: pts[j][1])
        bp = pts[low] + nrms[low] * 0.004 * k
        sweep(b, [bp - e1 * 0.012 * k, bp + e1 * 0.012 * k], [(x, y) for (x, y) in rounded_rect(width * k * 1.3, 0.005 * k, 0.0015 * k, 1)], "accent", up=[nrms[low]] * 2)
    # The inflator hose: corrugated, from the first stage over the top of the valve to the left
    # shoulder, ending in the power inflator.
    inf = fit["inflator"]
    path = catmull([inflator_start, inflator_start + inflator_dir * 0.6 * R, inf[0], inf[1]], 6)
    corr = []
    for i, p in enumerate(path):
        corr.append(p)
    hr = fit["hose_r"]
    rows = sweep(b, corr, circle(hr * 1.1, 8), "rubber")
    for i in range(1, len(corr) - 1, 2):
        for vi in rows[i]:
            b.verts[vi] = corr[i] + (b.verts[vi] - corr[i]) * 0.86
    ia = norm(inf[1] - inf[0])
    lathe(b, [(0, 0), (hr * 1.6, 0), (hr * 1.8, hr * 1.5), (hr * 1.8, hr * 4), (hr * 1.4, hr * 4.6), (0, hr * 4.6)], ["accent", "plastic", "plastic", "plastic", "plastic"], 14, origin=inf[1], axis=ia, hint=v3(0, 1, 0))
    # The pressure gauge's hose and the gauge clipped to the harness's side.
    gz = fit["gauge"]
    path = catmull([gauge_start, gauge_start + gauge_dir * 0.8 * R, gz[0], gz[1]], 6)
    sweep(b, path, circle(hr, 8), "rubber")
    ga = norm(gz[2])
    gr = fit["gauge_r"]
    lathe(b, [(0, -0.4 * gr), (0.9 * gr, -0.4 * gr), (gr, -0.2 * gr), (gr, 0.3 * gr), (gr, 0.3 * gr), (0.92 * gr, 0.34 * gr), (0.92 * gr, 0.34 * gr), (0.0, 0.34 * gr)],
          ["rubber", "rubber", "rubber", "rubber", "chrome", "chrome", "gauge"], 20, origin=gz[1] + ga * 0.4 * gr, axis=ga, hint=v3(0, 1, 0))
    # The needle.
    nd = norm(np.cross(ga, v3(0, 0, 1)))
    sweep(b, [gz[1] + ga * 0.76 * gr, gz[1] + ga * 0.76 * gr + nd * 0.7 * gr], circle(0.04 * gr, 4), "frame")
    skin.push_out(b, 0, 0.001 * k)
    pivot = (bottom + top) / 2
    return hose_end, p_primary_dir, pivot


# ------------------------------------------------------------------ the animals' measures

def eagle_fit():
    k = 1.0
    return {
        "name": "eagle", "k": k,
        # The mask (head frame): each eye's middle, the lens's normal (out and forward), how far out.
        "eye": v3(0.053, 0.182, -0.466), "normal": v3(0.84, 0.1, -0.53), "gap": 0.032,
        "ra": 0.032, "rb": 0.0275, "e": 3.2, "squash": 0.92, "fwd": 1.12, "lean": 0.18,
        "bridge": v3(0.0, 0.215, -0.497), "bridge_lift": 0.006, "bridge_angle": 34,
        "strap_angle": 6,
        "strap": [v3(0.074, 0.205, -0.43), v3(0.064, 0.225, -0.405), v3(0.03, 0.238, -0.392), v3(0.0, 0.24, -0.389)],
        "strap_bands": [(-0.004, 0.012), (0.012, 0.009)],
        # The regulator: on the right of the beak, its mouthpiece into the gape's corner.
        "reg": v3(0.045, 0.132, -0.52), "reg_face": v3(0.72, -0.25, -0.65), "reg_r": 0.02,
        "mouth": v3(0.02, 0.148, -0.505), "reg_inlet": v3(0.25, -0.35, 0.9),
        "hose_mid_head": v3(0.072, 0.1, -0.45),
        "hose_mid_body": v3(0.11, 0.12, -0.26),
        # The tank (body frame): its bottom and top (the valve end, towards the head), radius.
        "tank_r": 0.046, "tank_bottom": v3(0.0, 0.152, 0.18), "tank_top": v3(0.0, 0.19, -0.17), "tank_up": v3(0, 1, 0),
        "panel_z": (-0.17, 0.17), "panel_w": 0.07, "panel_t": 0.012,
        "cam_at": (0.3, 0.66),
        "band_y": -0.01,
        "bands": [(-0.18, 0.25, 0.022), (0.16, -0.12, 0.022)],
        "hose_r": 0.0055,
        "inflator": [v3(-0.06, 0.2, -0.24), v3(-0.13, 0.08, -0.25)],
        "gauge": [v3(0.13, 0.08, -0.04), v3(0.17, -0.02, -0.02), v3(1.0, -0.2, 0.15)],
        "gauge_r": 0.018,
    }


def butterfly_fit():
    k = 0.42
    return {
        "name": "butterfly", "k": k,
        "eye": v3(0.024, 0.01, -0.153), "normal": v3(0.72, 0.12, -0.68), "gap": 0.039,
        "ra": 0.024, "rb": 0.022, "e": 3.0, "squash": 0.95, "fwd": 1.04, "lean": 0.05,
        "bridge": v3(0.0, 0.03, -0.19), "bridge_lift": 0.004, "bridge_angle": 40,
        "strap_angle": 10,
        "strap": [v3(0.058, 0.03, -0.14), v3(0.04, 0.045, -0.132), v3(0.02, 0.05, -0.13), v3(0.0, 0.05, -0.13)],
        "strap_bands": [(-0.002, 0.009), (0.007, 0.007)],
        "reg": v3(0.0, -0.046, -0.206), "reg_face": v3(0.0, -0.2, -1.0), "reg_r": 0.013,
        "mouth": v3(0.0, -0.036, -0.191), "reg_inlet": v3(1.0, 0.3, 0.2),
        "hose_mid_head": v3(0.055, -0.03, -0.17),
        "hose_mid_body": v3(0.04, 0.07, -0.12),
        "tank_r": 0.022, "tank_bottom": v3(0.0, 0.094, 0.13), "tank_top": v3(0.0, 0.109, -0.085), "struts": False, "tank_up": v3(0, 1, 0),
        "panel_z": (-0.08, 0.1), "panel_w": 0.03, "panel_t": 0.006,
        "cam_at": (0.32, 0.7),
        "band_y": 0.008,
        "bands": [(-0.094, 0.0, 0.012), (0.082, 0.0, 0.012)],
        "hose_r": 0.003,
        "inflator": [v3(-0.022, 0.1, -0.122), v3(-0.026, 0.07, -0.116)],
        "gauge": [v3(0.03, 0.088, -0.04), v3(0.026, 0.078, 0.12), v3(0.3, 1.0, 0.1)],
        "gauge_r": 0.01,
    }


# ------------------------------------------------------------------ export

def make_object(name, b, mats):
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in b.verts], [], b.faces)
    me.update()
    uv = me.uv_layers.new(name="UVMap")
    loop_vi = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get("vertex_index", loop_vi)
    uv.data.foreach_set("uv", np.array(b.uvs, dtype=np.float32)[loop_vi].ravel())
    for m in mats:
        me.materials.append(m)
    me.polygons.foreach_set("material_index", np.array(b.mats, dtype=np.int32))
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def empty(name, p, extras=None):
    o = bpy.data.objects.new(name, None)
    o.location = B(p)
    for key, value in (extras or {}).items():
        o[key] = value
    bpy.context.scene.collection.objects.link(o)
    return o


def materials():
    base, orm = palette_images()
    gear = bpy.data.materials.new("divegear_gear")
    gear.use_nodes = True
    nt = gear.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = base
    tex.interpolation = "Closest"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    otex = nt.nodes.new("ShaderNodeTexImage")
    otex.image = orm
    otex.interpolation = "Closest"
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(otex.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    glass = bpy.data.materials.new("divegear_glass")
    glass.use_nodes = True
    g = glass.node_tree.nodes["Principled BSDF"]
    g.inputs["Base Color"].default_value = (0.82, 0.93, 0.9, 1)
    g.inputs["Roughness"].default_value = 0.03
    g.inputs["Alpha"].default_value = 0.2
    g.inputs["IOR"].default_value = 1.52
    glass.surface_render_method = "BLENDED"
    glass.use_backface_culling = True
    return glass, gear


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    np.random.seed(DIVE_SEED)
    glass, gear = materials()
    made = {}
    for fit, model, keep in ((eagle_fit(), "eagle.glb", {"eagle_feathers", "eagle_eyes"}), (butterfly_fit(), "butterfly.glb", {"butterfly_body"})):
        skin = Skin(os.path.join(MODELS, model), keep)
        name = fit["name"]
        mask = Builder()
        build_mask(mask, skin, fit)
        hose0, inlet_dir, ports, bite_back, bite = build_regulator(mask, skin, fit)
        tank = Builder()
        hose3, port_dir, pivot = build_tank(tank, skin, fit)
        mo = make_object(f"{name}_mask", mask, [glass, gear])
        to = make_object(f"{name}_tank", tank, [gear])
        r = fit["hose_r"]
        k = fit["k"]
        # The live hose's path: out of the second stage's swivel along its bend, past the side of
        # the head, past the side of the neck's base, into the first stage's port.
        empty(f"{name}_hose_0", hose0, {"hose_radius": round(float(r), 5)})
        empty(f"{name}_hose_1", fit["hose_mid_head"])
        empty(f"{name}_hose_2", fit["hose_mid_body"])
        empty(f"{name}_hose_3", hose3)
        # Where the bubbles leave (the tee's two ports, one each side of the mouthpiece) and the mouthpiece they leave beside.
        empty(f"{name}_exhaust_0", ports[0])
        empty(f"{name}_exhaust_1", ports[1])
        empty(f"{name}_mouthpiece_0", bite_back)
        empty(f"{name}_mouthpiece_1", bite)
        lens_centre = fit["eye"] + norm(fit["normal"]) * fit["gap"]
        empty(f"{name}_mask_pivot", v3(0.0, lens_centre[1], lens_centre[2]))
        empty(f"{name}_tank_pivot", pivot)
        made[name] = (mask.tris(), tank.tris())
        print(f"divegear: {name}: mask {mask.tris()} triangles, tank {tank.tris()} triangles")
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB", export_image_format="AUTO",
        export_animations=False, export_skins=False, export_yup=True, export_apply=False,
        export_texcoords=True, export_normals=True, export_tangents=False, export_materials="EXPORT",
        export_extras=True, export_cameras=False, export_lights=False)
    print(f"divegear: wrote {OUT} ({os.path.getsize(OUT)} bytes)")
    if RENDER:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import divegear_render
        divegear_render.render(OUT, RENDER)


# torch.py uses this file's tools without building the gear.
if __name__ == "__main__":
    main()
