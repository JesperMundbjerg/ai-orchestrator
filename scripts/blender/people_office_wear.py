# What the office's people wear (scripts/blender/people_office.py), on the shared body (people_body.py,
# people_wear.py): a T-shirt, a long-sleeved shirt and an open jacket, trousers, shorts and a skirt, shoes,
# the hair styles the beach and the mountain lack, glasses, headphones, and the lids that blink.
# Same coordinates: facing +Z, Y up, left is +X, metres, arms 40 degrees out.
import math

import numpy as np

import people_body as body
import people_wear as wear
from cervid_sdf import Cone, Ell, smin
from people_body import Shape, folds, v3
from people_wear import Field, joined, opening

# Metres down the arm where a T-shirt's sleeve ends, and where the badge sits on the chest (times the height's scale for y).
SLEEVE = 0.155
BADGE = (0.097, 1.318, 0.0165)
# A bun's middle from the head's joint, and its radius: high enough to be seen from the front.
BUN = (v3(0, 0.236, -0.052), 0.041)
NECK = dict(rx=0.070, front=(1.492, 0.062), back=(1.500, 0.036))


def neckline(x, y, z, h, more=0.0):
    f, b = NECK["front"], NECK["back"]
    t = np.clip((z + 0.055) / 0.07, 0, 1)
    t = t * t * (3 - 2 * t)
    return opening(x, y, 0, f[0] * h, NECK["rx"] + more, f[1] * h + more) * t + opening(x, y, 0, b[0] * h, NECK["rx"] + more, b[1] * h + more) * (1 - t)


def shirt(p, j, seed, long, legs, grow=0.0):
    """A loose T-shirt, or with `long` a shirt with sleeves to the wrist: hangs from the chest over the waistband of the trousers `legs`."""
    h, b = p["h"] / 1.76, p["build"]
    under = wear.under_cloth(p, j)
    loose = Shape([Ell((0, 1.24 * h, -0.004), (0.146 * b + grow, 0.190 * h, 0.104 + grow), 0.05), Ell((0, 1.01 * h, -0.004), (p["hips"] - 0.004 + grow, 0.150 * h, 0.116 + grow), 0.06)])
    w = p.get("soft", 0.0)
    # Cloth spans the chest from side to side instead of following it.
    chest = Ell((0, (1.220 + 0.055 * w) * h, 0.002), ((0.168 - 0.010 * w) * b + grow, (0.290 - 0.120 * w) * h, 0.114 + grow), 0.045)
    arms = [q for q in body.sleeves(p, j, (0.80 if long else 0.82) + grow * 7) if not (isinstance(q, Ell) or abs(q.a[0]) < 0.06)]

    def sample(x, y, z):
        f = smin(smin(under.sample(x, y, z) - 0.010 - grow, loose.sample(x, y, z), 0.03), chest.sdf(x, y, z), 0.045)
        for q in arms:
            f = smin(f, q.sdf(x, y, z), 0.022)
        th = np.arctan2(x, z)
        low = np.clip((1.28 * h - y) / (0.30 * h), 0, 1) * (np.abs(x) < 0.21)
        f = f - 0.0058 * low * (np.abs(np.sin(th * 4.5 + 1.6 * np.sin(y * 11 + seed))) ** 0.7 - 0.45)
        # Pulled slantwise from the chest, and bunched a little over the waistband.
        f = f - 0.0034 * np.sin(44 * (y + 0.45 * np.abs(x)) + 2 * np.sin(th * 2 + seed)) * np.exp(-((y - 1.05 * h) / 0.07) ** 2) * (np.abs(x) < 0.21)
        for i, n in enumerate("LR"):
            u, e, w = j[f"upper_{n}"], j[f"fore_{n}"], j[f"hand_{n}"]
            s, _, _ = body.along(x, y, z, u, w)
            own = ((x > 0) if n == "L" else (x < 0)) & (np.abs(x) > p["shoulder"] * 0.86)
            r = body.along(x, y, z, u, w)[2]
            f = f + (folds(f, x, y, z, u, w, 0.06, 0.05, 0.05, 0.0035, seed + i + 8) - f) * np.clip((0.125 - r) / 0.045, 0, 1)
            if long:
                L, W = np.linalg.norm(e - u), np.linalg.norm(w - u)
                f = folds(f, x, y, z, u, w, L, 0.085, 0.043, 0.010, seed + i * 2.1)
                f = folds(f, x, y, z, u, w, L + 0.18, 0.045, 0.030, 0.008, seed + i * 1.3 + 4)
                f = np.where(own, np.maximum(f + 0.004 * np.exp(-((s - W + 0.030) / 0.012) ** 2), s - W + 0.012), f)
            else:
                f = np.where(own, np.maximum(f - 0.009 * np.clip((s - 0.05) / (SLEEVE - 0.05), 0, 1), s - SLEEVE), f)
        over = y < 1.10 * h
        if over.any():
            f[over] = smin(f[over], legs.sample(x[over], y[over], z[over]) - 0.008 - grow, 0.025)
        f = np.maximum(f, (0.925 if not grow else 0.895) * h + 0.005 * np.sin(th * 4 + seed) - y)
        # A jacket closes up to its collar, which stands just outside this opening.
        return np.maximum(f, -neckline(x, y, z, h, -0.014 if grow else 0.0))

    return Field(sample, (-0.62, 0.87 * h, -0.20), (0.62, 1.56 * h, 0.21)) if long else Field(sample, (-0.40, 0.90 * h, -0.20), (0.40, 1.56 * h, 0.21))


def gape(y, h):
    """Half the width of an open jacket's front at a height."""
    return 0.050 + 0.030 * np.clip((y - 1.10 * h) / (0.30 * h), 0, 1) + 0.016 * np.clip((1.06 * h - y) / (0.16 * h), 0, 1)


def jacket(p, j, seed, legs):
    """A light jacket worn open over a T-shirt, with a stand-up collar."""
    h = p["h"] / 1.76
    shell = shirt(p, j, seed, True, legs, 0.016)
    c = j["neck"]
    collar = Cone(c + v3(0, -0.040, -0.006), c + v3(0, 0.022, 0.000), 0.096, 0.080, 0.02)

    def sample(x, y, z):
        f = smin(shell.sample(x, y, z), np.maximum(collar.sdf(x, y, z), 0.066 - np.sqrt(x * x + (z - 0.006) ** 2)), 0.014)
        return np.maximum(f, np.where(z > 0, gape(y, h) - np.abs(x), -1))

    return Field(sample, (-0.62, 0.86 * h, -0.21), (0.62, 1.57 * h, 0.22))


def trousers(p, j, seed):
    h = p["h"] / 1.76
    under, cloth = wear.under_cloth(p, j), body.trousers(p, j, seed, 0.99, 0.052)

    def sample(x, y, z):
        f = smin(cloth.sample(x, y, z), under.sample(x, y, z) - 0.007, 0.02)
        return np.maximum(np.maximum(f, np.abs(x) - 0.27), np.maximum(0.052 * h - y, y - 1.03 * h))

    return Field(sample, (-0.26, 0.03 * h, -0.19), (0.26, 1.05 * h, 0.17))


def skirt(p, j, seed):
    """An A-line skirt to above the knee, in soft folds."""
    h = p["h"] / 1.76
    under = wear.under_cloth(p, j)

    def sample(x, y, z):
        t = np.clip((1.02 * h - y) / (0.40 * h), 0, 1)
        th = np.arctan2(x, z * 1.15)
        rx = np.interp(t, (0, 0.2, 0.42, 1), (0.128, 0.168, 0.196, 0.244)) + 0.004
        rz = np.interp(t, (0, 0.2, 0.42, 1), (0.104, 0.124, 0.138, 0.176)) + 0.004
        wave = 1 + 0.050 * t ** 1.5 * np.sin(th * 9 + seed + 0.8 * np.sin(th * 2))
        cone = (np.sqrt((x / (rx * wave)) ** 2 + ((z + 0.006) / (rz * wave)) ** 2) - 1) * np.minimum(rx, rz)
        f = smin(cone, np.where(y > 0.84 * h, under.sample(x, y, z) - 0.008, 1), 0.02)
        return np.maximum(np.maximum(f, np.abs(x) - 0.30), np.maximum(0.625 * h - y, y - 1.030 * h))

    return Field(sample, (-0.30, 0.61 * h, -0.23), (0.30, 1.05 * h, 0.22))


def shoe(p, j):
    """The left of a pair of trainers."""
    f = j["foot_L"]
    x0 = f[0] + 0.006
    prims = [Cone(f + v3(0, -0.012, 0.002), f + v3(0, 0.022, 0.000), 0.046, 0.044, 0.03), Ell((x0, 0.050, 0.020), (0.043, 0.040, 0.085), 0.03),
             Ell((x0 + 0.004, 0.044, 0.105), (0.046, 0.033, 0.078), 0.03), Ell((x0, 0.050, -0.040), (0.040, 0.050, 0.044), 0.03)]

    def post(g, x, y, z):
        foot = np.maximum(np.sqrt(((x - x0 - 0.003) / 0.050) ** 2 + ((z - 0.040) / 0.146) ** 2.0) - 1, 0) * 0.05
        sole = np.maximum(foot, np.maximum(y - 0.026, -y))
        tongue = Ell((x0, 0.096, 0.050), (0.022, 0.020, 0.034), 0.0).sdf(x, y, z)
        g = smin(np.maximum(g, 0.014 - y), tongue, 0.012)
        # Higher at the heel and the tongue than at the ankle bones.
        return np.maximum(np.minimum(g, sole), y - (f[1] + 0.012 + 0.22 * np.abs(z - 0.006) * (np.abs(z) < 0.08)))

    return Shape(prims, post)


# ------------------------------------------------------------------------------------------ heads


def base(p, j, kind):
    """The close part of a head of hair, which its locks lie on."""
    if kind in ("short", "curly"):
        return wear.hair(p, j, kind)
    if kind == "spiky":
        return wear.hair(p, j, "short")
    c, k = j["head"], p["head"]
    if kind in ("bun", "mohawk"):
        close = wear.hair(p, j, "tied", knot=False)
        if kind == "mohawk":
            return close
        knot = Ell(c + BUN[0] * k, (BUN[1] * 0.97 * k,) * 3)
        return Field(lambda x, y, z: smin(close.sample(x, y, z), knot.sdf(x, y, z), 0.008), c + v3(-0.125, -0.06, -0.150) * k, c + v3(0.125, 0.300, 0.125) * k)
    low = {"long": -0.098, "bob": 0.004}[kind]

    def sample(x, y, z):
        X, Y, Z = (x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        th = np.abs(np.arctan2(X, Z + 0.012))
        f = Ell((0, 0.123, -0.014), (0.0880, 0.1010, 0.1080)).sdf(X, Y, Z)
        # From the temples it falls straight, turning in under the chin (bob) or thinning down the back (long).
        t = np.clip((0.11 - Y) / (0.11 - low), 0, 1)
        rx = 0.0880 + (0.006 * np.sin(math.pi * t) if kind == "bob" else -0.008 * t)
        rz = 0.0960 - 0.014 * t
        fall = (np.sqrt((X / rx) ** 2 + ((Z + 0.018 + 0.010 * t) / rz) ** 2) - 1) * rz
        f = np.where(Y < 0.123, np.maximum(smin(f, fall, 0.012), low - Y), f)
        f = f - 0.0012 * np.sin(np.arctan2(X, Z + 0.02) * 34 + 1.5 * np.sin(Y * 30))
        # Open at the face: wide at the brow, the sides' front edge falling from the temples past the cheeks.
        line = wear.hairline((X, Y, Z))
        keep = np.where(Y > 0.088, (line - 0.004 - Y) * 0.8, np.where(Z > -0.030, Z - 0.030 - 0.10 * np.clip(0.06 - Y, 0, 0.1), -1))
        keep = np.maximum(keep, np.where((Y <= 0.088) & (th < 0.95), 0.01, -1))
        # Hollow where the neck is, so nothing is drawn inside.
        inner = (np.sqrt((X / (rx - 0.013)) ** 2 + ((Z + 0.014) / (rz - 0.012)) ** 2) - 1) * rz
        f = np.maximum(f, np.where(Y < 0.050, -inner, -1))
        return np.maximum(f, keep) * k

    return Field(sample, c + v3(-0.125, low - 0.010, -0.150) * k, c + v3(0.125, 0.25, 0.120) * k)


def strip(pts, outs, half, ridge=0.5):
    """A lock: an open ridged strip along pts, `half` wide at each, its middle raised outwards."""
    d = np.gradient(pts, axis=0)
    across = np.cross(d, outs)
    across /= np.maximum(np.linalg.norm(across, axis=1, keepdims=True), 1e-9)
    half = np.asarray(half).reshape(-1, 1)
    verts = np.stack([pts + across * half, pts + outs * half * ridge, pts - across * half], axis=1).reshape(-1, 3)
    faces = [[a * 3 + b, a * 3 + b + 1, a * 3 + b + 4, a * 3 + b + 3] for a in range(len(pts) - 1) for b in (0, 1)]
    A, B, C = verts[faces[0][0]], verts[faces[0][1]], verts[faces[0][2]]
    return verts, [f[::-1] for f in faces] if np.cross(B - A, C - A) @ outs[0] < 0 else faces


def spike(at, way, long, wide):
    """A tuft: a three-sided spike."""
    way = way / np.linalg.norm(way)
    a = np.cross(way, v3(0.3, 0.2, 1))
    a /= np.linalg.norm(a)
    b = np.cross(way, a)
    ring = [at - way * 0.006 + (a * math.cos(t) + b * math.sin(t)) * wide for t in (0, 2.094, 4.189)]
    mid = [at + way * long * 0.55 + (a * math.cos(t) + b * math.sin(t)) * wide * 0.72 for t in (0, 2.094, 4.189)]
    faces = [[i, (i + 1) % 3, 3 + (i + 1) % 3, 3 + i] for i in range(3)] + [[3 + i, 3 + (i + 1) % 3, 6] for i in range(3)]
    return np.array([*ring, *mid, at + way * long]), faces


def locks(p, j, kind, field):
    """The locks over `base`: strands, spikes, a crest or a bun."""
    if kind in ("short", "curly"):
        return wear.locks(p, j, kind)
    rnd = np.random.default_rng({"spiky": 51, "mohawk": 52, "bun": 53, "long": 54, "bob": 55}[kind])
    (c, r), c0, k = wear.SKULL, j["head"], p["head"]
    parts = []
    if kind in ("spiky", "mohawk"):
        if kind == "mohawk":
            for i in range(46):
                t = math.pi * (0.10 + 0.84 * (i + 0.5) / 46)
                u = v3(rnd.uniform(-0.13, 0.13), math.sin(t), math.cos(t))
                at = c + u / np.linalg.norm(u) * r
                parts.append(spike(at, v3(u[0] * 0.5, math.sin(t) + 0.25, math.cos(t) * 0.8 - 0.10), 0.030 + 0.034 * math.sin(t), 0.0125))
        else:
            for i in range(96):
                y = 1 - 1.15 * (i + 0.5) / 96
                t = i * 2.39996 + rnd.uniform(-0.3, 0.3)
                u = v3(math.sin(t) * math.sqrt(max(0, 1 - y * y)), y, math.cos(t) * math.sqrt(max(0, 1 - y * y)))
                at = c + u * r
                if at[1] < float(wear.hairline(at.reshape(3, 1))[0]) + 0.010:
                    continue
                top = min(1, max(0, (at[1] - 0.140) / 0.05))
                parts.append(spike(at, u + v3(rnd.uniform(-0.25, 0.25), 0.55 * top - 0.5 * (1 - top), rnd.uniform(-0.1, 0.35)), 0.019 + 0.031 * top * rnd.uniform(0.75, 1.2), 0.0125 + 0.0035 * top))
        verts, faces = joined(*parts)
        return c0 + verts * k, faces
    if kind == "bun":
        flat, faces = wear.locks(p, j, "tied")
        parts.append(((flat - c0) / k, faces))
        o, R = BUN
        for i in range(34):
            # Strands wound round a knot.
            tip, turn = rnd.uniform(-0.9, 0.9), rnd.uniform(0, 6.28)
            a = np.array([turn + q * 0.52 for q in range(5)])
            s = np.linspace(-0.25, 0.25, 5) + tip
            n = np.stack([np.cos(a) * np.cos(s), np.sin(s), np.sin(a) * np.cos(s)], axis=1)
            parts.append(strip(o + n * (R + rnd.uniform(-0.002, 0.003)), n, np.array((0.35, 1, 1, 1, 0.3)) * 0.0102, 0.6))
        verts, faces = joined(*parts)
        return c0 + verts * k, faces
    # Strands from the parting down over the shape's outside.
    low = {"long": -0.118, "bob": -0.002}[kind]
    for i in range(160 if kind == "long" else 140):
        th = (i * 2.39996) % (2 * math.pi) - math.pi
        fringe = abs(th) < 1.12
        end, steps = low + rnd.uniform(-0.012, 0.022), 7
        start = rnd.uniform(0.0, 0.75)
        if fringe:
            # Uneven, to the brow.
            brow = v3(math.sin(th) * 0.088, 0.14, math.cos(th) * 0.094)
            end, start = float(wear.hairline(brow.reshape(3, 1))[0]) - rnd.uniform(0.002, 0.016), start * 0.7
        pts, outs, d = [], [], 0.02
        for q in range(steps):
            s = start + (1 - start) * q / (steps - 1)
            # Over the crown to the widest place, then straight down.
            high = math.cos(min(1, s / 0.45) * math.pi / 2)
            y = 0.123 + 0.100 * high if s < 0.45 else 0.123 + (end - 0.123) * (s - 0.45) / 0.55
            wide = math.sin(min(1, s / 0.45) * math.pi / 2)
            if fringe:
                high, wide = math.cos(s * math.pi / 2), math.sin(s * math.pi / 2)
                y = end + (0.223 - end) * high
            turn = th + 0.05 * math.sin(s * 7 + i)
            way = v3(math.sin(turn), 0, math.cos(turn))
            # Outwards until the shape ends.
            far = np.linspace(0.0, 0.14, 141)
            line = c0 + (v3(0, y, -0.014) + way * far[:, None]) * k
            f = field.sample(line[:, 0], line[:, 1], line[:, 2])
            within = np.nonzero(f < 0)[0]
            d = far[within[-1]] if len(within) else d + 0.0005 if fringe else 0.088 * wide
            out = way * max(wide, 0.25) + v3(0, high, 0)
            out /= np.linalg.norm(out)
            pts.append(v3(0, y, -0.014) + way * d + out * 0.0016)
            outs.append(out)
        width = rnd.uniform(0.0080, 0.0115)
        parts.append(strip(np.array(pts), np.array(outs), width * np.interp(np.linspace(0, 1, steps), (0, 0.15, 0.8, 1), (0.4, 1, 1, 0.25)), 0.45))
    verts, faces = joined(*parts)
    return c0 + verts * k, faces


def specs(p, j):
    """Round glasses: a thin frame and the arms over the ears."""
    c, k = j["head"], p["head"]

    def sample(x, y, z):
        X, Y, Z = np.abs(x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        front = 0.1085 - 3.6 * X * X
        ring = np.hypot(np.sqrt(((X - 0.0330) / 1.10) ** 2 + (Y - 0.0835) ** 2) - 0.0198, Z - front) - 0.0019
        bridge = np.maximum(np.hypot(Y - 0.0905 - 0.004 * np.cos(X * 110), Z - front - 0.0005) - 0.0018, X - 0.0135)
        arm = np.maximum(np.maximum(np.abs(X - np.interp(Z, (-0.02, 0.03, 0.084), (0.0835, 0.0795, 0.0640))) - 0.0016, np.abs(Y - 0.0915 - 0.25 * np.minimum(Z + 0.004, 0)) - 0.0021), np.maximum(Z - 0.086, -0.024 - Z))
        return np.minimum(np.minimum(ring, bridge), arm) * k

    return Field(sample, c + v3(-0.095, 0.050, -0.035) * k, c + v3(0.095, 0.115, 0.118) * k)


def headphones(p, j):
    """A band over the hair and a cup on each ear."""
    c, k = j["head"], p["head"]

    def sample(x, y, z):
        X, Y, Z = np.abs(x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k + 0.004
        r = np.sqrt((X / 0.1015) ** 2 + ((Y - 0.095) / 0.1390) ** 2)
        band = np.maximum(np.maximum(np.abs(r - 1) * 0.105 - 0.0042, np.abs(Z) - 0.0125 - 0.006 * np.clip((Y - 0.15) / 0.08, 0, 1)), 0.088 - Y)
        cup = np.maximum(np.hypot(Y - 0.080, Z) - 0.0330 + 0.25 * np.maximum(X - 0.103, 0), np.abs(X - 0.0975) - 0.0145)
        return smin(band, cup, 0.006) * k

    return Field(sample, c + v3(-0.130, 0.035, -0.050) * k, c + v3(0.130, 0.255, 0.045) * k)


def lids(p, j):
    """Both eyes' lids, closed: caps just over the eyeballs. They wait inside the head and come forward to blink."""
    (x, y, z), r = body.EYES
    parts = []
    for s in (1, -1):
        rows, cols = 6, 10
        verts = []
        for a in range(rows + 1):
            for b in range(cols):
                t, q = a / rows * 1.15, 2 * math.pi * b / cols
                verts.append(v3(x * s + math.sin(t) * math.cos(q) * r * 1.07, y + math.sin(t) * math.sin(q) * r * 1.07, z + math.cos(t) * r * 1.07))
        faces = [[a * cols + b, (a + 1) * cols + b, (a + 1) * cols + (b + 1) % cols, a * cols + (b + 1) % cols] for a in range(rows) for b in range(cols)]
        parts.append((j["head"] + np.array(verts) * p["head"], faces))
    return joined(*parts)
