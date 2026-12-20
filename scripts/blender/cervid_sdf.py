# Signed-distance modelling for the wilds' cervids (scripts/blender/cervid.py): anatomy as smooth
# unions of ellipsoids and round cones, sampled on a voxel grid with numpy and turned into a mesh
# with OpenVDB (bundled with Blender). Pure numpy apart from that one call; deterministic.
#
# Coordinates are the game's: X to the animal's right, Y up, Z forward (it faces +Z), metres.
import numpy as np
import openvdb as vdb


def v3(*a):
    return np.array(a, dtype=np.float64)


class Ell:
    """An ellipsoid at c with semi-axes r (world axes), blended in with smoothness k."""

    def __init__(self, c, r, k=0.03, sub=False):
        self.c, self.r, self.k, self.sub = v3(*c), v3(*r), k, sub

    def bounds(self):
        return self.c - self.r, self.c + self.r

    def sdf(self, x, y, z):
        px, py, pz = (x - self.c[0]) / self.r[0], (y - self.c[1]) / self.r[1], (z - self.c[2]) / self.r[2]
        k0 = np.sqrt(px * px + py * py + pz * pz)
        k1 = np.sqrt((px / self.r[0]) ** 2 + (py / self.r[1]) ** 2 + (pz / self.r[2]) ** 2)
        return k0 * (k0 - 1.0) / np.maximum(k1, 1e-9)


class Cone:
    """A round cone from a (radius ra) to b (radius rb); `sx` squeezes it across (X) about its axis."""

    def __init__(self, a, b, ra, rb, k=0.03, sx=1.0, sub=False):
        self.a, self.b, self.ra, self.rb, self.k, self.sx, self.sub = v3(*a), v3(*b), ra, rb, k, sx, sub

    def bounds(self):
        r = max(self.ra, self.rb)
        lo, hi = np.minimum(self.a, self.b) - r, np.maximum(self.a, self.b) + r
        return lo, hi

    def sdf(self, x, y, z):
        # Iñigo Quilez's exact round cone, in a space squeezed along X about the axis's middle.
        cx = 0.5 * (self.a[0] + self.b[0])
        x = (x - cx) / self.sx + cx
        ba = self.b - self.a
        l2 = float(ba @ ba)
        rr = self.ra - self.rb
        a2 = l2 - rr * rr
        il2 = 1.0 / l2
        pax, pay, paz = x - self.a[0], y - self.a[1], z - self.a[2]
        yv = pax * ba[0] + pay * ba[1] + paz * ba[2]
        zv = yv - l2
        qx = pax * l2 - ba[0] * yv
        qy = pay * l2 - ba[1] * yv
        qz = paz * l2 - ba[2] * yv
        x2 = qx * qx + qy * qy + qz * qz
        y2 = yv * yv * l2
        z2 = zv * zv * l2
        k = np.sign(rr) * rr * rr * x2
        out = (np.sqrt(x2 * a2 * il2) + yv * rr) * il2 - self.ra
        lo = np.sign(zv) * a2 * z2 > k
        out = np.where(lo, np.sqrt(x2 + z2) * il2 - self.rb, out)
        hi = np.sign(yv) * a2 * y2 < k
        out = np.where(hi, np.sqrt(x2 + y2) * il2 - self.ra, out)
        return out * min(1.0, self.sx)


def smin(a, b, k):
    if k <= 0:
        return np.minimum(a, b)
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0.0, 1.0)
    return b + (a - b) * h - k * h * (1.0 - h)


def smax(a, b, k):
    return -smin(-a, -b, k)


def mirror(prims):
    """Each primitive with x > 0 also on the left."""
    out = []
    for p in prims:
        out.append(p)
        if isinstance(p, Ell) and abs(p.c[0]) > 1e-6:
            out.append(Ell((-p.c[0], p.c[1], p.c[2]), p.r, p.k, p.sub))
        elif isinstance(p, Cone) and (abs(p.a[0]) > 1e-6 or abs(p.b[0]) > 1e-6):
            out.append(Cone((-p.a[0], p.a[1], p.a[2]), (-p.b[0], p.b[1], p.b[2]), p.ra, p.rb, p.k, p.sx, p.sub))
    return out


def mesh(prims, voxel):
    """The smooth union of `prims` as (vertices, quads) in game coordinates, via OpenVDB."""
    lo = np.min([p.bounds()[0] for p in prims], axis=0) - 0.05
    hi = np.max([p.bounds()[1] for p in prims], axis=0) + 0.05
    n = np.ceil((hi - lo) / voxel).astype(int) + 1
    band = 4 * voxel
    field = np.full(tuple(n), band, dtype=np.float64)
    for p in prims:
        plo, phi = p.bounds()
        pad = p.k + 3 * voxel + (0.02 if p.sub else 0)
        i0 = np.maximum(np.floor((plo - pad - lo) / voxel).astype(int), 0)
        i1 = np.minimum(np.ceil((phi + pad - lo) / voxel).astype(int) + 1, n)
        xs = lo[0] + np.arange(i0[0], i1[0]) * voxel
        ys = lo[1] + np.arange(i0[1], i1[1]) * voxel
        zs = lo[2] + np.arange(i0[2], i1[2]) * voxel
        X, Y, Z = np.meshgrid(xs, ys, zs, indexing="ij")
        d = p.sdf(X, Y, Z)
        sl = (slice(i0[0], i1[0]), slice(i0[1], i1[1]), slice(i0[2], i1[2]))
        field[sl] = smax(field[sl], -d, p.k) if p.sub else smin(field[sl], d, p.k)
    grid = vdb.FloatGrid(band)
    grid.copyFromArray(np.clip(field, -band, band).astype(np.float32))
    points, quads = grid.convertToQuads(0.0)
    verts = lo + np.asarray(points, dtype=np.float64) * voxel
    return verts, np.asarray(quads, dtype=np.int64)


def field(prims, pts):
    """The smooth union's signed distance at points (N, 3), combined exactly as mesh() does."""
    pts = np.asarray(pts, dtype=np.float64)
    x, y, z = pts[:, 0], pts[:, 1], pts[:, 2]
    f = np.full(len(pts), 1.0)
    for p in prims:
        d = p.sdf(x, y, z)
        f = smax(f, -d, p.k) if p.sub else smin(f, d, p.k)
    return f
