# The world's human bodies, modelled as signed-distance shapes (cervid_sdf.py): joints, skull and face,
# hands, hair, hats and cloth, one shape per garment, so cloth, skin, hair and rubber meet at real
# edges. Every person in the 3D world is made from these (docs/PEOPLE.md): the fishermen's set is
# fishing_people.py's, the volleyball players', sunbathers' and skiers' people.py's.
# Coordinates are the game's: a person stands facing +Z with Y up, so their LEFT is +X; metres; the
# soles are on y 0. Arms hang 40 degrees out from the body (the rest pose the skin is bound in).
import math

import numpy as np
import openvdb as vdb

import cervid_sdf as sdf
from cervid_sdf import Cone, Ell, smax, smin

ARM = math.radians(40)
# What a part is made of, for the paint.
SKIN, HAIR, EYE, SHIRT, VEST, TROUSERS, BOOT, HAT, HAND, WADERS, COAT, LENS, BAND = range(13)


def v3(*a):
    return np.array(a, dtype=float)


def joints(p):
    """The rest joints of a person: p holds their measures."""
    h = p["h"] / 1.76
    sx, hx = p["shoulder"], p["hip"]
    j = {
        "pelvis": v3(0, 0.96, 0) * h, "spine": v3(0, 1.08, -0.01) * h, "chest": v3(0, 1.24, -0.015) * h,
        "neck": v3(0, 1.475, -0.02) * h, "head": v3(0, 1.545, -0.005) * h,
    }
    along = v3(math.sin(ARM), -math.cos(ARM), 0)
    for s, n in ((1, "L"), (-1, "R")):
        a = v3(along[0] * s, along[1], 0)
        up = v3(sx * s, 1.415 * h - p.get("slope", 0.0), -0.02)
        el = up + a * 0.285 * h
        wr = el + a * 0.255 * h
        j[f"upper_{n}"], j[f"fore_{n}"], j[f"hand_{n}"] = up, el, wr
        # Across the knuckles; the palm faces the thigh, the thumb forward.
        palm = v3(-math.cos(ARM) * s, -math.sin(ARM), 0)
        k = p["hand"]
        j[f"fingers_{n}"] = wr + a * 0.088 * k
        j[f"tips_{n}"] = wr + a * 0.131 * k
        j[f"thumb_{n}"] = wr + a * 0.030 * k + v3(0, 0, 0.024) * k + palm * 0.008
        j[f"thigh_{n}"] = v3(hx * s, 0.915 * h, 0)
        j[f"shin_{n}"] = v3(hx * 1.06 * s, 0.49 * h, 0.012)
        j[f"foot_{n}"] = v3(hx * 1.1 * s, 0.085 * h, -0.012)
    return j


class Shape:
    """Smoothly joined primitives, then `post(f, x, y, z)` to cut, fold or hollow the field."""

    def __init__(self, prims, post=None, pad=0.03):
        self.prims, self.post, self.pad = prims, post, pad

    def sample(self, x, y, z):
        f = np.full(x.shape, 1.0)
        for p in self.prims:
            d = p.sdf(x, y, z)
            f = smax(f, -d, p.k) if p.sub else smin(f, d, p.k)
        return self.post(f, x, y, z) if self.post else f

    def mesh(self, voxel):
        solid = [p for p in self.prims if not p.sub]
        lo = np.min([p.bounds()[0] for p in solid], axis=0) - self.pad
        hi = np.max([p.bounds()[1] for p in solid], axis=0) + self.pad
        n = np.ceil((hi - lo) / voxel).astype(int) + 1
        X, Y, Z = np.meshgrid(*[lo[i] + np.arange(n[i]) * voxel for i in range(3)], indexing="ij")
        band = 4 * voxel
        f = np.clip(self.sample(X, Y, Z), -band, band)
        # Closed at the grid's faces.
        for ax in range(3):
            for e in (0, -1):
                s = [slice(None)] * 3
                s[ax] = e
                f[tuple(s)] = band
        g = vdb.FloatGrid(band)
        g.copyFromArray(f.astype(np.float32))
        pts, quads = g.convertToQuads(0.0)
        return lo + np.asarray(pts, dtype=float) * voxel, np.asarray(quads, dtype=np.int64)


def box(x, y, z, c, h, r=0.006):
    """A rounded box's distance."""
    qx, qy, qz = np.abs(x - c[0]) - h[0] + r, np.abs(y - c[1]) - h[1] + r, np.abs(z - c[2]) - h[2] + r
    return np.sqrt(np.maximum(qx, 0) ** 2 + np.maximum(qy, 0) ** 2 + np.maximum(qz, 0) ** 2) + np.minimum(np.maximum(qx, np.maximum(qy, qz)), 0) - r


def along(x, y, z, a, b):
    """Metres along a->b, and the angle round it."""
    d = b - a
    L = np.linalg.norm(d)
    d = d / L
    s = (x - a[0]) * d[0] + (y - a[1]) * d[1] + (z - a[2]) * d[2]
    side = np.cross(d, v3(0, 0, 1))
    side /= np.linalg.norm(side)
    up = np.cross(side, d)
    u = (x - a[0]) * side[0] + (y - a[1]) * side[1] + (z - a[2]) * side[2]
    w = (x - a[0]) * up[0] + (y - a[1]) * up[1] + (z - a[2]) * up[2]
    return s, np.arctan2(w, u), np.sqrt(u * u + w * w)


def folds(f, x, y, z, a, b, at, spread, wave, depth, seed, reach=0.14):
    """Cloth gathered across a limb round `at` metres along it: slanting, broken rings."""
    s, th, r = along(x, y, z, a, b)
    near = np.exp(-((s - at) / spread) ** 2) * (r < reach)
    ph = 2 * np.pi * s / wave + 1.5 * np.sin(th + seed) + 0.9 * np.sin(2 * th + seed * 1.7)
    return f - depth * near * (np.abs(np.sin(ph * 0.5)) ** 0.7 - 0.5) * (0.65 + 0.35 * np.sin(th * 1.0 + seed * 2.3))


def torso(p, j, grow=0.0):
    """Chest, belly and hips, `grow` metres thicker than the body."""
    h, b, belly = p["h"] / 1.76, p["build"], p["belly"]
    g = grow
    sx = p["shoulder"]
    return [
        Ell((0, 1.30 * h, -0.012), (0.158 * b + g, 0.175 * h + g, 0.108 * b + g), 0.06),
        Ell((0, 1.39 * h - 1.2 * p.get("slope", 0.0), -0.02), (sx * 0.93 + g, 0.072 * h + g, 0.085 * b + g), 0.06),
        Ell((0, 1.13 * h, 0.0), (0.142 * b + g, 0.15 * h + g, 0.102 * b + g), 0.06),
        Ell((0, 1.08 * h, 0.03 + belly * 0.5), (0.125 * b + g, 0.12 * h + g, 0.085 + belly + g), 0.06),
        Ell((0, 0.965 * h, -0.005), (p["hips"] + g, 0.12 * h + g, 0.112 * b + g), 0.06),
        Ell((p["shoulder"] * 0.55, 1.29 * h, 0.055), (0.07 * b + g, 0.07 + g, 0.045 + p["bust"] + g), 0.045),
        Ell((-p["shoulder"] * 0.55, 1.29 * h, 0.055), (0.07 * b + g, 0.07 + g, 0.045 + p["bust"] + g), 0.045),
    ]


def sleeves(p, j, r=1.0):
    out = []
    for n in "LR":
        u, e, w = j[f"upper_{n}"], j[f"fore_{n}"], j[f"hand_{n}"]
        q = 1 if n == "L" else -1
        out += [Ell(u + v3(-0.012 * q, -0.014, 0), (0.060 * r, 0.054 * r, 0.062 * r), 0.03),
                Cone(j["neck"] + v3(0.045 * q, -0.022, -0.012), u + v3(-0.02 * q, 0.004, -0.004), 0.046 * r, 0.046 * r, 0.03),
                Cone(u + v3(0, -0.01, 0), e, 0.060 * r, 0.050 * r, 0.02), Cone(e, e + (w - e) * 0.9, 0.050 * r, 0.041 * r, 0.02)]
    return out


def top(p, j, seed, cuff=True, r=1.0, hem=0.90, collar=True):
    """A shirt or coat: torso and sleeves, gathered at the elbows, a collar, cuffs and a hem."""
    h = p["h"] / 1.76

    def post(f, x, y, z):
        for k, n in enumerate("LR"):
            u, e, w = j[f"upper_{n}"], j[f"fore_{n}"], j[f"hand_{n}"]
            L = np.linalg.norm(e - u)
            f = folds(f, x, y, z, u, w, L, 0.085, 0.043, 0.010, seed + k * 2.1)
            f = folds(f, x, y, z, u, w, L + 0.19, 0.045, 0.030, 0.008, seed + k * 1.3 + 4)
            f = folds(f, x, y, z, u, w, 0.03, 0.07, 0.05, 0.007, seed + k + 8)
        # The belly of the cloth hangs in soft vertical drapes and bunches above the belt.
        th = np.arctan2(x, z)
        body = (np.abs(x) < 0.2) * np.exp(-((y - 1.0 * h) / 0.12) ** 2)
        f = f - 0.006 * body * np.sin(th * 9 + 2.2 * np.sin(y * 21 + seed))
        f = np.maximum(f, hem * h + 0.008 * np.sin(th * 5 + seed) - y)
        # Open at the neck.
        f = np.where(y > 1.40 * h, np.maximum(f, 0.058 - np.sqrt(x * x + (z + 0.012) ** 2)), f)
        return f

    prims = torso(p, j, 0.012) + sleeves(p, j, r)
    if hem < 0.87:
        prims += [Ell((0, 0.90 * h, -0.004), (p["hips"] + 0.028, 0.17 * h, 0.132 * p["build"]), 0.05)]
    if collar:
        c = j["neck"]
        prims += [Cone(c + v3(0, -0.03, -0.004), c + v3(0, 0.032, 0.008), 0.083, 0.071, 0.022)]
    return Shape(prims, post)


def vest(p, j, seed):
    """A fishing vest: a shell over the shirt, open in front, no sleeves, four pleated pockets."""
    h = p["h"] / 1.76
    belly = p["belly"]

    def post(f, x, y, z):
        th = np.arctan2(x, z)
        f = f - 0.004 * np.sin(th * 7 + 2 * np.sin(y * 17 + seed))
        # Pockets: lower big ones and chest ones with a flap.
        for s in (-1, 1):
            for cy, hy, hx, cz in ((1.045, 0.068, 0.056, 0.118 + belly * 0.95), (1.235, 0.047, 0.045, 0.108 + belly * 0.2)):
                cx = s * (0.098 if cy < 1.1 else 0.088)
                # Turned with the body's side.
                a = s * 0.42
                X = cx + (x - cx) * math.cos(a) - (z - cz) * math.sin(a)
                Z = cz + (x - cx) * math.sin(a) + (z - cz) * math.cos(a)
                q = box(X, y, Z, (cx, cy * h, cz), (hx, hy, 0.022), 0.011)
                flap = box(X, y, Z, (cx, (cy + hy * 0.62 / h) * h, cz + 0.004), (hx + 0.003, hy * 0.33, 0.023), 0.007)
                f = np.minimum(f, np.minimum(q, flap))
        # Open in front, wider towards the neck; cut at the arms, the neck and the hem.
        gape = 0.016 + 0.045 * np.clip((y - 1.16 * h) / (0.25 * h), 0, 1) ** 1.4 + 0.022 * np.clip((1.05 * h - y) / 0.1, 0, 1)
        f = np.maximum(f, np.where(z > 0, gape - np.abs(x), -1))
        for n in "LR":
            u, e = j[f"upper_{n}"], j[f"fore_{n}"]
            out = v3(1 if n == "L" else -1, 0, 0)
            c = u + out * 0.02
            d = np.sqrt(((y - c[1] + 0.022) / 0.098) ** 2 + ((z - c[2]) / 0.086) ** 2)
            cut = np.maximum((d - 1) * 0.085, (c[0] - 0.052 * out[0] - x) * out[0])
            f = np.maximum(f, -cut)
        f = np.where(y > 1.37 * h, np.maximum(f, 0.086 - np.sqrt(x * x + (z + 0.015) ** 2)), f)
        return np.maximum(f, 0.955 * h - y)

    return Shape(torso(p, j, 0.026), post)


def trousers(p, j, seed, r=1.0, hem=0.10):
    h = p["h"] / 1.76
    prims = [Ell((0, 0.955 * h, -0.005), (p["hips"] + 0.014, 0.105 * h, 0.122 * p["build"]), 0.05)]
    for n in "LR":
        a, k, f = j[f"thigh_{n}"], j[f"shin_{n}"], j[f"foot_{n}"]
        prims += [Cone(a + v3(0, 0.0, 0), k, 0.091 * r, 0.064 * r, 0.035), Ell(a + v3(0, -0.03, -0.035), (0.085 * r, 0.10, 0.085), 0.05),
                  Cone(k, f, 0.064 * r, 0.058 * r, 0.02)]

    def post(f, x, y, z):
        for i, n in enumerate("LR"):
            a, k, t = j[f"thigh_{n}"], j[f"shin_{n}"], j[f"foot_{n}"]
            L = np.linalg.norm(k - a)
            own = (x > 0) if n == "L" else (x < 0)
            g = folds(f, x, y, z, a, t, L, 0.09, 0.05, 0.010, seed + i * 1.9)
            g = folds(g, x, y, z, a, t, L + 0.32, 0.075, 0.036, 0.014, seed + i * 2.7 + 3)
            g = folds(g, x, y, z, a, t, 0.06, 0.07, 0.055, 0.008, seed + i * 1.1 + 7)
            f = np.where(own, g, f)
        return np.maximum(np.maximum(f, hem * h - y), y - 1.03 * h)

    return Shape(prims, post)


def waders(p, j, seed):
    """Chest waders: a bib up to the breast and roomy legs, drawn in by a belt; the straps are bands."""
    h = p["h"] / 1.76
    legs = trousers(p, j, seed, 1.16, 0.085)

    def post(f, x, y, z):
        g = legs.sample(x, y, z)
        bib = f
        for s in (0.0, 1.0):
            th = np.arctan2(x, z)
            bib = bib - 0.0045 * np.sin(th * 6 + s + 2.4 * np.sin(y * 19 + seed))
        # Lower at the back and under the arms.
        edge = 1.30 * h - 0.10 * np.clip(-(z) / 0.08, 0, 1) - 0.05 * np.clip(np.abs(x) / 0.14, 0, 1) ** 2
        bib = np.maximum(bib, y - edge)
        bib = np.maximum(bib, 0.9 * h - y)
        out = smin(g, bib, 0.03)
        pocket = box(x, y, z, (0, 1.17 * h, 0.125 + p["belly"]), (0.085, 0.062, 0.02), 0.01)
        return np.minimum(out, pocket)

    s = Shape(torso(p, j, 0.030) + [q for q in legs.prims], None)

    def sample(x, y, z):
        f = np.full(x.shape, 1.0)
        for q in torso(p, j, 0.030):
            f = smin(f, q.sdf(x, y, z), q.k)
        return post(f, x, y, z)

    s.sample = sample
    return s


def boots(p, j, rubber):
    """A pair of boots: a sole with a heel, a rounded toe, and a shaft (high for rubber boots)."""
    out = []
    h = p["h"] / 1.76
    for n in "LR":
        f = j[f"foot_{n}"]
        s = 1 if n == "L" else -1
        x0 = f[0] + 0.006 * s
        shaft = f + v3(0, 0.27 * h if rubber else 0.075, 0.004)
        r = 0.064 if rubber else 0.054
        prims = [
            Cone(f + v3(0, -0.01, 0), shaft, 0.050, r, 0.03),
            Ell((x0, 0.050, 0.020), (0.046, 0.042, 0.085), 0.03),
            Ell((x0 + 0.004 * s, 0.045, 0.105), (0.049, 0.036, 0.075), 0.03),
            Ell((x0, 0.048, -0.040), (0.042, 0.048, 0.045), 0.03),
        ]

        def post(g, x, y, z, x0=x0, s=s, shaft=shaft, r=r):
            # The welt and the sole: wider by 4 mm under 24 mm, with the heel's step.
            foot = np.maximum(np.sqrt(((x - x0 - 0.003 * s) / 0.052) ** 2 + ((z - 0.04) / 0.142) ** 2.0) - 1, 0) * 0.05
            sole = np.maximum(foot, np.maximum(y - 0.022, -y))
            g = np.minimum(np.maximum(g, 0.012 - y), sole)
            g = np.maximum(g, -np.maximum(np.abs(z - 0.022) - 0.02, y - 0.006))
            if rubber:
                g = np.minimum(g, np.maximum(np.abs(y - shaft[1] + 0.012) - 0.010, np.sqrt((x - shaft[0]) ** 2 + (z - shaft[2]) ** 2) - r - 0.004))
            return np.maximum(g, y - shaft[1])

        out.append(Shape(prims, post))
    return out


def head(p, j):
    """Skull, face, ears and neck. The features are a little strong, as they are seen from metres off."""
    c = j["head"]
    k = p.get("head", 1.0)
    fem = p.get("soft", 0.0)
    nose = p.get("nose", 1.0)

    def at(x, y, z):
        return c + v3(x, y, z) * k

    def E(c0, r, kk=0.012, sub=False):
        return Ell(at(*c0), tuple(v * k for v in r), kk, sub)

    def both(c0, r, kk=0.012, sub=False):
        return [E(c0, r, kk, sub), E((-c0[0], c0[1], c0[2]), r, kk, sub)]

    prims = [
        E((0, 0.122, -0.012), (0.077, 0.092, 0.098), 0.03),
        E((0, 0.088, 0.032), (0.066, 0.078, 0.062), 0.03),
        E((0, 0.030, 0.034), (0.0555 - 0.0080 * fem, 0.050 - 0.003 * fem, 0.054), 0.03),
        E((0, -0.006, 0.066), (0.027 - 0.005 * fem, 0.021, 0.022), 0.022),
    ]
    prims += both((0.037 - 0.005 * fem, 0.011 + 0.005 * fem, 0.022), (0.020 - 0.005 * fem, 0.026, 0.036), 0.028)
    prims += both((0.040, 0.060, 0.060), (0.0255, 0.0210, 0.0225), 0.024)
    prims += both((0.034, 0.036, 0.054), (0.018, 0.024, 0.021), 0.024)
    soft = max(fem, p.get("smile", 0.0))
    prims += both((0.025, 0.1045, 0.0765), (0.025, 0.0100 - 0.002 * soft, 0.0140 - 0.002 * soft), 0.020)
    prims += both((0.031, 0.0855, 0.1015), (0.0205, 0.0135, 0.0195), 0.012, True)
    # Lids round the eyeballs, which sit at (0.031, 0.084, 0.0755).
    prims += both((0.031, 0.0950, 0.0773), (0.0180, 0.0080, 0.0138), 0.004)
    prims += both((0.031, 0.0746, 0.0762), (0.0165, 0.0055, 0.0120), 0.006)
    prims += [
        Cone(at(0, 0.096, 0.086), at(0, 0.060, 0.106 * (0.96 + 0.04 * nose)), 0.0078 * k, 0.0105 * nose * k, 0.010),
        E((0, 0.055, 0.1085), (0.0122 * nose, 0.0105 * nose, 0.0118 * nose), 0.007),
    ]
    prims += both((0.0115 * nose, 0.052, 0.0995), (0.0070 * nose, 0.0072, 0.0095), 0.006)
    prims += both((0.0062, 0.0455, 0.1045), (0.0034, 0.0030, 0.0050), 0.002, True)
    prims += [
        E((0, 0.026, 0.0800), (0.0270, 0.0190, 0.0150), 0.020),
        E((0, 0.0283, 0.0925), (0.0205, 0.0048, 0.0070), 0.007),
        E((0, 0.0180, 0.0910), (0.0165, 0.0054, 0.0078), 0.007),
        E((0, 0.0231, 0.1030), (0.0215, 0.0019, 0.0062), 0.003, True),
    ]
    prims += both((0.0180, 0.0251, 0.0950), (0.0070, 0.0014, 0.0045), 0.003, True)
    if p.get("smile"):
        # The mouth's corners up, and the cheeks with them.
        prims += both((0.0238, 0.0300, 0.0905), (0.0060, 0.0017, 0.0050), 0.003, True)
        prims += both((0.0430, 0.0520, 0.0650), (0.0205, 0.0155, 0.0215), 0.020)
    prims += both((0.0775, 0.080, -0.006), (0.0085, 0.0310, 0.0185), 0.006)
    prims += both((0.0745, 0.056, 0.000), (0.0080, 0.0110, 0.0100), 0.006)
    prims += both((0.0865, 0.084, 0.001), (0.0050, 0.0190, 0.0100), 0.003, True)
    prims += [Cone(c + v3(0, -0.115, -0.022), at(0, 0.035, -0.018), 0.056 - 0.010 * fem, 0.052 - 0.008 * fem, 0.03)]
    return Shape(prims, lambda f, x, y, z: np.maximum(np.maximum(f, c[1] - 0.115 - y), y - c[1] - 0.158 * k))


EYES = ((0.031, 0.0845, 0.0755), 0.0133)


def beard(p, j, full):
    """Hair on the jaw: `full` metres of it below the chin, tapering up to the sideburns."""
    c = j["head"]
    k = p.get("head", 1.0)

    def at(x, y, z):
        return c + v3(x, y, z) * k

    f = full
    prims = [Ell(at(0, 0.004 - f * 0.45, 0.058), (0.046 + f * 0.1, 0.030 + f * 0.62, 0.042 + f * 0.14), 0.02)]
    for s in (-1, 1):
        prims += [Cone(at(0.064 * s, 0.070, 0.008), at(0.050 * s, 0.006, 0.030), 0.014, 0.024 + f * 0.12, 0.018),
                  Cone(at(0.050 * s, 0.006, 0.030), at(0.020 * s, -0.008 - f * 0.3, 0.066), 0.024 + f * 0.12, 0.026 + f * 0.1, 0.018),
                  Cone(at(0.004 * s, 0.0385, 0.1005), at(0.030 * s, 0.022, 0.088), 0.0068 + f * 0.03, 0.0080, 0.006)]

    def post(g, x, y, z):
        # Locks: shallow furrows running down and forward; the mouth stays free.
        X, Y, Z = (x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        th = np.arctan2(X, Z + 0.01)
        g = g + (0.0016 + f * 0.022) * np.sin(th * 24 + 3 * np.sin(Y * 70) + 2 * np.sin(Y * 31 + 1)) * np.clip((0.06 - Y) / 0.05, 0, 1)
        mouth = np.sqrt((X / 0.0215) ** 2 + ((Y - 0.0205) / 0.0088) ** 2)
        return np.maximum(g, np.where(Z > 0.07, (1 - mouth) * 0.008, -1))

    return Shape(prims, post)


def hair(p, j, kind):
    """Hair showing under a hat: 'fringe' round the back and sides, or 'ponytail' with it."""
    c = j["head"]
    k = p.get("head", 1.0)

    def at(x, y, z):
        return c + v3(x, y, z) * k

    full = 0.008 if kind == "ponytail" else 0.005
    prims = [Ell(at(0, 0.118, -0.018), (0.079 + full, 0.094 + full, 0.096 + full), 0.02)]
    if kind == "ponytail":
        pts = [at(0, 0.135, -0.108), at(0, 0.105, -0.150), at(0.004, 0.030, -0.158), at(0.01, -0.055, -0.140), at(0.012, -0.12, -0.128)]
        rr = [0.017, 0.028, 0.030, 0.022, 0.006]
        for a, b, ra, rb in zip(pts, pts[1:], rr, rr[1:]):
            prims.append(Cone(a, b, ra, rb, 0.012))

    def post(g, x, y, z):
        X, Y, Z = (x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        th = np.arctan2(X, -Z)
        g = g + 0.0016 * np.sin(th * 30 + 2.5 * np.sin(Y * 45))
        # Off the face and round the ears; ends at the nape.
        front = np.where(Y > 0.07, Z - 0.035 + 0.35 * (0.14 - Y), Z + 0.012)
        keep = np.maximum(front, 0.028 - Y)
        ear = 0.036 - np.sqrt((Z + 0.002) ** 2 + (Y - 0.076) ** 2)
        keep = np.maximum(keep, ear)
        if kind == "ponytail":
            keep = np.where(Z < -0.112, -1, keep)
        return np.maximum(g, np.maximum(keep, np.where(Z < -0.112, -1, Y - 0.122 - 0.05 * Z)) * k)

    return Shape(prims, post)


def hand(p, j, n):
    """A hand, a little curled: palm, four fingers of two bends, and a thumb."""
    s = 1 if n == "L" else -1
    k = p["hand"]
    w = j[f"hand_{n}"]
    a = v3(math.sin(ARM) * s, -math.cos(ARM), 0)
    palm = v3(-math.cos(ARM) * s, -math.sin(ARM), 0)
    fwd = v3(0, 0, 1)

    def at(al, pa, fo):
        return w + (a * al + palm * pa + fwd * fo) * k

    prims = [Cone(at(-0.045, 0, 0), at(0.012, 0, 0), 0.0265 * k, 0.0235 * k, 0.012, 1.0)]
    for fo, r in ((-0.029, 0.0150), (-0.010, 0.0160), (0.010, 0.0165), (0.028, 0.0160)):
        prims.append(Cone(at(0.022, 0.0, fo * 0.72), at(0.086, 0.001, fo), 0.0165 * k, r * k * 0.86, 0.008))
    prims.append(Ell(at(0.036, 0.011, 0.019), (0.019 * k, 0.024 * k, 0.018 * k), 0.012))
    for fo, r, L in ((-0.0295, 0.0078, 0.80), (-0.0100, 0.0088, 0.95), (0.0100, 0.0092, 1.0), (0.0295, 0.0088, 0.92)):
        q0, q1 = at(0.084, 0.001, fo), at(0.084 + 0.043 * L, 0.006, fo * 1.04)
        q2, q3 = at(0.084 + 0.066 * L, 0.016, fo * 1.03), at(0.084 + 0.082 * L, 0.029, fo * 1.02)
        prims += [Cone(q0, q1, r * 1.12 * k, r * k, 0.0035), Cone(q1, q2, r * k, r * 0.94 * k, 0.003), Cone(q2, q3, r * 0.94 * k, r * 0.80 * k, 0.003)]
    t0, t1, t2, t3 = at(0.022, 0.008, 0.022), at(0.050, 0.014, 0.046), at(0.076, 0.022, 0.057), at(0.097, 0.030, 0.058)
    prims += [Cone(t0, t1, 0.0150 * k, 0.0122 * k, 0.008), Cone(t1, t2, 0.0118 * k, 0.0105 * k, 0.004), Cone(t2, t3, 0.0105 * k, 0.0088 * k, 0.003)]
    return Shape(prims)


def beanie(p, j):
    c = j["head"]
    k = p.get("head", 1.0)

    def post(g, x, y, z):
        Y = (y - c[1]) / k
        g = np.maximum(g, 0.122 - 0.10 * (z - c[2]) / k * -1 * 0 - Y)
        th = np.arctan2(x - c[0], z - c[2])
        # The turned-up cuff, ribbed; the crown slouches a little back.
        r = np.sqrt(((x - c[0]) / 0.0915) ** 2 + ((z - c[2] + 0.008) / 0.1125) ** 2) / k
        cuff = np.maximum((r - 1) * 0.1 * k, np.abs(Y - 0.139) * k - 0.021 * k)
        return smin(g, cuff, 0.004) + 0.0009 * np.sin(th * 40)

    return Shape([Ell(c + v3(0, 0.137, -0.012) * k, (0.087 * k, 0.095 * k, 0.107 * k), 0.02), Ell(c + v3(0, 0.205, -0.045) * k, (0.052 * k, 0.040 * k, 0.055 * k), 0.04)], post)


def cap(p, j):
    """A baseball cap: six panels' crown and a curved bill."""
    c = j["head"]
    k = p.get("head", 1.0)

    def post(g, x, y, z):
        X, Y, Z = (x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        line = 0.118 + 0.05 * Z
        g = np.maximum(g, (line - Y) * k)
        # The bill: a thin curved sheet forward of the brow.
        d = np.sqrt((X / 0.072) ** 2 + ((Z - 0.062) / 0.120) ** 2)
        # It leaves the crown along its rim, and curves from there.
        off = np.clip((np.sqrt((X / 0.0885) ** 2 + ((Z + 0.012) / 0.113) ** 2) - 1) / 0.30, 0, 1)
        off = off * off * (3 - 2 * off)
        sheet = np.abs(Y - (line + 0.0024) * (1 - off) - (0.127 - 0.16 * (Z - 0.08) - 7.0 * X * X) * off) - 0.0024
        bill = np.maximum(np.maximum(sheet, (d - 1) * 0.07), 0.046 - Z) * k
        return np.minimum(g, bill)

    return Shape([Ell(c + v3(0, 0.126, -0.012) * k, (0.0885 * k, 0.098 * k, 0.113 * k), 0.02), Ell(c + v3(0, 0.12, 0.17) * k, (0.01, 0.01, 0.02), 0.0)], post, 0.05)


def revolve(profile, c, sx, sz, seg, droop=0.0):
    """A closed profile [(r, y)] turned about the vertical through c; the rim waves by `droop`."""
    verts, faces = [], []
    n = len(profile)
    rmax = max(r for r, _ in profile)
    for i in range(seg):
        t = 2 * math.pi * i / seg
        for r, y in profile:
            w = (r / rmax) ** 3
            verts.append(c + v3(math.sin(t) * r * sx, y + droop * w * (math.cos(2 * t) + 0.35 * math.sin(3 * t + 1)), math.cos(t) * r * sz))
    for i in range(seg):
        for q in range(n):
            a, b = i * n + q, i * n + (q + 1) % n
            A, D = ((i + 1) % seg) * n + q, ((i + 1) % seg) * n + (q + 1) % n
            faces.append([a, A, D, b])
    return np.array(verts), faces


def bucket_hat(p, j):
    """A soft-brimmed fishing hat with a band."""
    c = j["head"] + v3(0, 0.126, 0.002)
    k = p.get("head", 1.0)
    prof = [(0.0005, 0.094), (0.030, 0.0935), (0.058, 0.090), (0.072, 0.083), (0.079, 0.068), (0.085, 0.036), (0.0885, 0.0125), (0.0915, 0.011), (0.0935, 0.000), (0.112, -0.012), (0.134, -0.027), (0.146, -0.036),
            (0.146, -0.040), (0.132, -0.032), (0.110, -0.017), (0.0895, -0.006), (0.083, 0.010), (0.076, 0.060), (0.0005, 0.080)]
    return revolve([(r * k, y * k) for r, y in prof], c, 1.0, 1.24, 30, 0.007)


