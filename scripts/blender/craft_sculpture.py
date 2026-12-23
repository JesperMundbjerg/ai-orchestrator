# The sculptor's station (scripts/blender/craft.py): a banker (a heavy timber stand with a turntable), a crate of offcuts,
# a roll of chisels and dust on the floor; and the bust in it, cut from a block. The finished head is modelled as a signed
# distance field; every stage before it is that field grown outwards and cut by the block, in ever fewer and larger planes the
# earlier it is: the block, its corners off, head and shoulders found, features roughed out, features worked with the
# claw chisel, polished.
import math

import bpy
import numpy as np
import openvdb as vdb

from cervid_sdf import Cone, Ell, mirror, smax, smin
from craft_build import WHITE, srgb

FOOT = 0.98  # where the stone stands
VOXEL = 0.0042
BLOCK = (0.156, 0.255, 0.142)  # half its width, height and depth
DUST = srgb("#ece6da")


def head():
    """The portrait, its foot at y = 0, facing -z (towards its maker). Metres; the head a little under life size."""
    e, c = Ell, Cone
    return [
        # The bust's cut: a rounded base, chest and shoulders, collarbones.
        e((0, 0.03, 0.0), (0.075, 0.05, 0.068), 0.02), e((0, 0.10, 0.012), (0.142, 0.062, 0.078), 0.035),
        c((0.05, 0.142, 0.012), (0.112, 0.112, 0.016), 0.032, 0.036, 0.03), c((0.012, 0.142, -0.048), (0.085, 0.152, -0.012), 0.009, 0.007, 0.016),
        # The neck, its two cords and the throat.
        c((0, 0.13, 0.018), (0, 0.232, 0.012), 0.048, 0.043, 0.03), c((0.014, 0.146, -0.042), (0.048, 0.236, 0.018), 0.009, 0.011, 0.018), e((0, 0.196, -0.028), (0.011, 0.014, 0.012), 0.014),
        # Skull, face, jaw and chin.
        e((0, 0.374, 0.014), (0.074, 0.083, 0.090), 0.02), e((0, 0.322, -0.022), (0.061, 0.082, 0.064), 0.03),
        c((0.044, 0.285, 0.006), (0.013, 0.252, -0.062), 0.022, 0.014, 0.024), e((0, 0.250, -0.069), (0.018, 0.013, 0.013), 0.014),
        # Cheekbones, brow, the eyes' hollows, eyes and lids.
        e((0.042, 0.318, -0.056), (0.021, 0.014, 0.020), 0.020), c((0.008, 0.3575, -0.080), (0.046, 0.3565, -0.060), 0.0095, 0.008, 0.012),
        e((0.0285, 0.3385, -0.0865), (0.0185, 0.0115, 0.014), 0.012, sub=True), e((0.0285, 0.3385, -0.0665), (0.0135, 0.0115, 0.0125), 0.003),
        c((0.0165, 0.3435, -0.0785), (0.0405, 0.3425, -0.0715), 0.0036, 0.0034, 0.003), c((0.018, 0.3300, -0.0770), (0.039, 0.3305, -0.0715), 0.0026, 0.0024, 0.003),
        # Nose, its tip and wings; lips, the groove between them and the corners.
        c((0, 0.352, -0.080), (0, 0.3075, -0.1035), 0.0085, 0.0098, 0.009), e((0, 0.3035, -0.1035), (0.0095, 0.0085, 0.0095), 0.006), e((0.0115, 0.3015, -0.0925), (0.0065, 0.0062, 0.0085), 0.005),
        c((0, 0.2835, -0.0870), (0.0165, 0.2795, -0.0775), 0.0056, 0.0030, 0.005), c((0, 0.2715, -0.0860), (0.0135, 0.2745, -0.0775), 0.0062, 0.0034, 0.004),
        c((0, 0.2775, -0.0945), (0.0205, 0.2775, -0.0800), 0.0014, 0.0016, 0.002, sub=True),
        # Ears.
        e((0.0735, 0.327, 0.010), (0.0085, 0.0250, 0.0150), 0.006), e((0.0815, 0.330, 0.006), (0.0050, 0.0140, 0.0075), 0.004, sub=True),
        # Hair: a cap parted in the middle, waves drawn back over the ears, and a knot at the back.
        e((0.0, 0.395, 0.028), (0.083, 0.080, 0.090), 0.006),
        c((0.010, 0.441, -0.048), (0.070, 0.372, -0.026), 0.017, 0.019, 0.006), c((0.070, 0.372, -0.026), (0.070, 0.330, 0.042), 0.018, 0.020, 0.008),
        c((0.012, 0.458, -0.022), (0.077, 0.386, 0.008), 0.015, 0.018, 0.005), c((0.013, 0.466, 0.008), (0.078, 0.390, 0.042), 0.014, 0.018, 0.005), c((0.012, 0.464, 0.040), (0.066, 0.392, 0.078), 0.014, 0.019, 0.005),
        c((0.070, 0.330, 0.042), (0.024, 0.312, 0.092), 0.021, 0.019, 0.010), e((0, 0.336, 0.110), (0.037, 0.033, 0.026), 0.007),
        c((0.0, 0.474, -0.045), (0.0, 0.482, 0.045), 0.0022, 0.0022, 0.006, sub=True),
    ]


class Field:
    """The portrait's distance field on a grid that holds the block."""

    def __init__(self):
        lo, hi = np.array([-BLOCK[0], 0, -BLOCK[2]]) - 0.03, np.array([BLOCK[0], 2 * BLOCK[1], BLOCK[2]]) + 0.03
        self.lo = lo
        n = np.ceil((hi - lo) / VOXEL).astype(int)
        self.X, self.Y, self.Z = np.meshgrid(*[lo[i] + np.arange(n[i]) * VOXEL for i in range(3)], indexing="ij")
        f = np.full(self.X.shape, 1.0)
        for p in mirror(head()):
            d = p.sdf(self.X, self.Y, self.Z)
            f = smax(f, -d, p.k) if p.sub else smin(f, d, p.k)
        # Strands combed through the hair's surface.
        self.hair = np.clip((self.Y - 0.352 + 0.25 * np.clip(self.Z, -0.05, 0.1)) / 0.02, 0, 1) * np.clip((self.Z + 0.068 + np.clip(self.Y - 0.40, 0, 1) * 0.4) / 0.012, 0, 1)
        comb = np.sin((np.abs(self.X) * 0.9 + self.Y * 0.55 + 0.012 * np.sin(self.Z * 45)) * 420)
        self.full = np.maximum(f + 0.0011 * comb * self.hair, -self.Y)
        self.block = np.maximum(np.maximum(np.abs(self.X) - BLOCK[0], np.abs(self.Y - BLOCK[1]) - BLOCK[1]), np.abs(self.Z) - BLOCK[2])

    def surface(self, field, triangles):
        """Its zero surface, brought down to about this many triangles: vertices, triangles."""
        grid = vdb.FloatGrid(4 * VOXEL)
        grid.copyFromArray(np.clip(field, -4 * VOXEL, 4 * VOXEL).astype(np.float32))
        points, quads = grid.convertToQuads(0.0)
        me = bpy.data.meshes.new("bust")
        me.from_pydata([tuple(p) for p in self.lo + np.asarray(points, dtype=float) * VOXEL], [], [tuple(int(i) for i in q) for q in quads])
        obj = bpy.data.objects.new("bust", me)
        bpy.context.scene.collection.objects.link(obj)
        cut = obj.modifiers.new("fewer", "DECIMATE")
        cut.ratio = min(1.0, triangles / (2 * len(quads)))
        done = obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
        done.calc_loop_triangles()
        verts = np.array([v.co for v in done.vertices])
        tris = np.array([t.vertices for t in done.loop_triangles], dtype=np.int64)
        bpy.data.objects.remove(obj, do_unlink=True)
        return verts, tris


FIELD = None


def bust(b, stage):
    global FIELD
    FIELD = FIELD or Field()
    f = FIELD
    grown = f.full
    if stage == 0:
        slab(b)
    else:
        # How much stone is left over the portrait, and in how many planes it is cut.
        left, planes = {1: (0.052, 110), 2: (0.027, 230), 3: (0.010, 520), 4: (0.0022, 1100), 5: (0.0, 1500)}[stage]
        if b.far:
            planes = {1: 40, 2: 70, 3: 130, 4: 230, 5: 300}[stage]
        if stage < 4:
            # Chisels leave the finer things for later: hollows are filled first.
            grown = np.minimum(grown, smin(f.full, f.full + 0.004, 0.02))
        verts, tris = f.surface(np.maximum(grown - left, f.block), planes)
        rough = stage < 5
        tile = "roughstone" if rough else "stone"
        corner = verts[tris]
        normal = np.cross(corner[:, 1] - corner[:, 0], corner[:, 2] - corner[:, 0])
        # Out of the stone: the field rises that way.
        flat = normal / np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
        mid = corner.mean(1)
        if np.mean((flat * (mid - np.array([0, 0.24, 0]))).sum(1) > 0) < 0.5:
            flat, tris = -flat, tris[:, ::-1]
        if stage < 4:
            P, N = verts[tris].reshape(-1, 3), np.repeat(flat, 3, 0)
            T = np.arange(len(P)).reshape(-1, 3)
        else:
            N = np.zeros_like(verts)
            area = np.cross(verts[tris[:, 1]] - verts[tris[:, 0]], verts[tris[:, 2]] - verts[tris[:, 0]])
            for k in range(3):
                np.add.at(N, tris[:, k], area)
            N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
            P, T = verts, tris
        UV = np.stack([(np.arctan2(P[:, 0], -P[:, 2]) / (2 * math.pi)) % 1.0, P[:, 1] / 0.51], 1)
        # Where the seam at the back would smear the tile across a triangle, that triangle's corners are its own.
        u = UV[T][:, :, 0]
        torn = u.max(1) - u.min(1) > 0.5
        if torn.any():
            extra = T[torn].reshape(-1)
            uv2 = UV[extra].copy()
            uv2[:, 0] = np.where(uv2[:, 0] < 0.5, 1.0, uv2[:, 0])
            T = T.copy()
            T[torn] = np.arange(len(extra)).reshape(-1, 3) + len(P)
            P, N, UV = np.concatenate([P, P[extra]]), np.concatenate([N, N[extra]]), np.concatenate([UV, uv2])
        b.add(P + np.array([0, FOOT, 0]), N, UV, T, tile, WHITE, 1.0, {1: 0.95, 2: 0.95, 3: 0.92, 4: 0.85, 5: 0.32}[stage])
    # Chips round the banker's foot, more of them as the work goes on.
    if not b.far:
        rng = np.random.default_rng(31)
        for i in range(stage * 4):
            a, r, s = rng.uniform(0, 2 * math.pi), rng.uniform(0.24, 0.33), rng.uniform(0.010, 0.026)
            chip(b, (math.cos(a) * r, 0.01, math.sin(a) * r), s, rng)


def slab(b):
    """The block as it came from the quarry: sawn faces, one side split, its corners knocked."""
    w, h, d = BLOCK
    n = 2 if b.far else 5
    rng = np.random.default_rng(17)
    bumps = rng.normal(0, 0.0035, (n, n, 6))
    for k, (axis, side) in enumerate(((0, 1), (0, -1), (2, 1), (2, -1), (1, 1))):
        a, c = [(2, 1), (0, 1), (0, 2)][(0, 2, 1).index(axis)] if axis != 1 else (0, 2)
        half = np.array([w, h, d])
        s, t = np.linspace(-1, 1, n), np.linspace(-1, 1, n)
        P = np.zeros((n, n, 3))
        P[:, :, a] = s[None, :] * half[a]
        P[:, :, c] = t[:, None] * half[c]
        P[:, :, axis] = side * half[axis]
        P[1:-1, 1:-1, axis] += bumps[1:-1, 1:-1, k] - 0.002 * side
        P[:, :, 1] += FOOT + h
        UV = np.stack(np.meshgrid(0.05 + 0.5 * (s + 1) / 2 + 0.07 * k, 0.03 + 0.94 * (t + 1) / 2), -1)
        # Face out whichever way the two axes run.
        out = np.zeros(3)
        out[axis] = side
        wrong = np.dot(np.cross(P[0, 1] - P[0, 0], P[1, 0] - P[0, 0]), out) < 0
        b.grid(P, UV, "roughstone", WHITE, mask=1.0, rough=0.95, flip=bool(wrong))


def chip(b, at, s, rng):
    """A flake of stone: four corners."""
    p = np.array([(-1, 0, -0.7), (1, 0, -0.5), (0.1, 0, 0.9), (0.1, 0.75, 0.05)]) * s * (1 + rng.uniform(-0.3, 0.3, (4, 1))) + np.array(at)
    for t in ((0, 3, 1), (1, 3, 2), (2, 3, 0)):
        q = p[list(t)]
        n = np.cross(q[1] - q[0], q[2] - q[0])
        n = n if n[1] > 0 else -n
        b.add(q, [n] * 3, [(0.4, 0.4), (0.45, 0.4), (0.42, 0.46)], [(0, 1, 2)], "stone", WHITE, 1.0, 0.95)


def station(b):
    oak, dark = srgb("#efdcc2"), srgb("#d3bfa6")
    # The banker: four heavy legs, two tiers of rails, a thick top of three boards, and the turntable.
    for sx in (-1, 1):
        for sz in (-1, 1):
            b.stick((sx * 0.2, 0, sz * 0.2), (sx * 0.165, 0.85, sz * 0.165), 0.075, tile="darkwood", tint=oak, chamfer=0.007)
    for y, r in ((0.22, 0.19), (0.72, 0.17)):
        for s in (-1, 1):
            b.bar((2 * r, 0.075, 0.035), (0, y, s * r), tile="darkwood", tint=dark)
            b.bar((0.035, 0.075, 2 * r), (s * r, y + 0.0, 0), tile="darkwood", tint=dark)
    for i in range(3):
        b.bar((0.36, 0.025, 0.115), (0, 0.27, -0.12 + i * 0.12), tile="wornwood", small=True)
    for i in range(3):
        b.bar((0.45, 0.06, 0.148), (0, 0.88, -0.15 + i * 0.15), tile="wornwood", tint=srgb("#f3eadc"), chamfer=0.005)
    b.lathe([(0.15, 0.91), (0.15, 0.926), (0.19, 0.932), (0.198, 0.938), (0.198, 0.974), (0.198, 0.974), (0.194, FOOT), (0.194, FOOT), (0, FOOT)], 24, "iron", srgb("#e0e0e2"), far_segs=10)
    # A boulder and offcuts under it, holding it down.
    if not b.far:
        rng = np.random.default_rng(23)
        for x, z, r in ((-0.06, 0.03, 0.075), (0.085, -0.04, 0.055)):
            k = 1 + rng.uniform(-0.16, 0.16, (6, 8))
            k = np.concatenate([k, k[:, :1]], 1)
            a, t = np.linspace(0, 2 * math.pi, 9), np.linspace(0.12, math.pi - 0.1, 6)
            P = np.stack([np.cos(a)[None] * np.sin(t)[:, None] * r * k + x, -np.cos(t)[:, None] * r * 0.8 * k + 0.285 + r * 0.72, -np.sin(a)[None] * np.sin(t)[:, None] * r * k + z], -1)
            b.grid(P, np.stack(np.meshgrid(a / 7, t / 3.2), -1), "roughstone", srgb("#e9e2d6"), closed=True)
    side(b)
    if not b.far:
        b.blob(0.27, (0.02, 0.011, -0.03), "plain", DUST, rise=0.0015, segs=18, seed=33, rough=1.0)
        b.blob(0.12, (-0.05, 0.9105, -0.16), "plain", DUST, rise=0.001, segs=12, seed=35, rough=1.0, stretch=1.5) if False else None


def side(b):
    """A slatted crate beside it: a roll of chisels, a rasp and a mallet on top, blocks and a bucket of water by it."""
    x, z = 0.53, 0.06
    for y in (0.07, 0.2, 0.33):
        for s in (-1, 1):
            b.bar((0.3, 0.09, 0.016), (x, y, z + s * 0.16), tile="palewood", tint=srgb("#e3d2ba"))
            b.bar((0.016, 0.09, 0.31), (x + s * 0.145, y, z), tile="palewood", tint=srgb("#e3d2ba"))
    for i in range(3):
        b.bar((0.31, 0.018, 0.108), (x, 0.386, z - 0.112 + i * 0.112), tile="wornwood")
    top = 0.396
    # The canvas roll, laid open, its pockets of steel.
    b.plate([(-0.115, 0.075), (0.112, 0.08), (0.118, -0.07), (-0.11, -0.076)], 0, 0.005, "linen", srgb("#cbb592"), edge=0.002, at=(x - 0.005, top, z - 0.06), y=0.06, under=False)
    if b.far:
        b.bar((0.09, 0.07, 0.08), (x + 0.05, top + 0.035, z + 0.09), tile="roughstone", tint=DUST, end="roughstone")
        return
    for i in range(6):
        cx = x - 0.092 + i * 0.036
        long = (0.155, 0.17, 0.15, 0.165, 0.158, 0.172)[i]
        b.tube([(cx, top + 0.011, z - 0.125), (cx + 0.008, top + 0.011, z - 0.125 + long)], 0.0055, 5, "steel", srgb("#cfd2d6"), caps=True)
        b.bar((0.013 + 0.002 * (i % 3), 0.003, 0.03), (cx + 0.009, top + 0.011, z - 0.115 + long), tile="steel", end=None)
    b.plate([(-0.112, 0.02), (0.112, 0.022), (0.112, -0.02), (-0.112, -0.022)], 0.012, 0.018, "linen", srgb("#b9a27e"), edge=0.002, at=(x - 0.003, top, z - 0.075), y=0.06, under=False)
    b.bar((0.092, 0.07, 0.075), (x + 0.06, top + 0.036, z + 0.095), y=0.5, tile="roughstone", tint=DUST, end="roughstone", chamfer=0.009)
    b.bar((0.06, 0.04, 0.05), (x - 0.02, top + 0.021, z + 0.11), y=-0.4, tile="roughstone", tint=srgb("#d9a184"), end="roughstone", chamfer=0.008)
    b.tube([(x - 0.115, top + 0.012, z + 0.05), (x - 0.1, top + 0.012, z + 0.14)], [0.007, 0.011], 6, "wood", srgb("#ffd9a0"), caps=True)
    b.tube([(x - 0.115, top + 0.012, z + 0.05), (x - 0.125, top + 0.012, z - 0.005)], 0.0055, 5, "iron", caps=True)
    # Water, for the polishing, at its other side.
    bx, bz = -0.5, 0.02
    b.lathe([(0.085, 0.0), (0.115, 0.215), (0.121, 0.22), (0.118, 0.226), (0.11, 0.217), (0.104, 0.165)], 16, "steel", at=(bx, 0.01, bz))
    b.lathe([(0.105, 0.17), (0, 0.171)], 16, "plain", srgb("#a9b4b2"), at=(bx, 0.01, bz), rough=0.06)
    t = np.linspace(0, math.pi, 8)
    b.tube(np.stack([bx + 0.118 * np.cos(t), 0.22 + 0.02 * np.sin(t), bz - 0.108 * np.sin(t)], 1), 0.003, 5, "steel")
    b.plate([(-0.07, 0.04), (0.06, 0.05), (0.07, -0.04), (-0.05, -0.05)], 0, 0.012, "linen", srgb("#d6d2c8"), edge=0.005, at=(bx - 0.03, 0.012, bz - 0.2), y=0.5, under=False)


def models():
    yield "sculpture", lambda b: station(b), True
    for stage in range(6):
        yield f"bust-{stage}", lambda b, s=stage: bust(b, s), False
