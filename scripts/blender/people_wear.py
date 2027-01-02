# What the volleyball players, sunbathers and skiers are made of (scripts/blender/people.py), on the
# shared body (people_body.py): the bare body with its muscles, sportswear and swimwear cut from that
# same body, so cloth lies on skin exactly, and real ski clothes, boots, skis, poles, helmet and goggles.
# Same coordinates: facing +Z, Y up, left is +X, metres, arms 40 degrees out.
import math

import numpy as np

import people_body as body
from cervid_sdf import Cone, Ell, smax, smin
from people_body import Shape, box, folds, v3


class Field(Shape):
    """Any distance function inside a box, meshed as a Shape is."""

    def __init__(self, sample, lo, hi):
        self.sample, self.lo, self.hi = sample, np.asarray(lo, float), np.asarray(hi, float)
        self.prims, self.pad = [Ell((self.lo + self.hi) / 2, (self.hi - self.lo) / 2)], 0.0


def side(n):
    return 1 if n == "L" else -1


def bare(p, j, navel=True):
    """Everything under the head: trunk, arms and legs with the muscles that show, and bare feet."""
    h, w = p["h"] / 1.76, p.get("soft", 0.0)
    m = 1 - w
    b = p["build"]
    sx = p["shoulder"]
    out = [
        Ell((0, 1.285 * h, -0.012), ((0.150 - 0.020 * w) * b, 0.172 * h, (0.104 - 0.012 * w) * b), 0.05),
        Ell((0, 1.392 * h, -0.020), (sx * 0.90, 0.056 * h, 0.073 * b), 0.05),
        Ell((0, 1.115 * h, -0.004), ((0.126 - 0.014 * w) * b, 0.140 * h, (0.093 - 0.008 * w) * b), 0.06),
        Ell((0, 1.105 * h, 0.030), (0.078, 0.140 * h, 0.064 - 0.004 * w), 0.04),
        Ell((0, 0.970 * h, -0.006), (p["hips"], 0.100 * h, 0.104), 0.06),
        # Neck into the shoulders.
        Cone((0, 1.40 * h, -0.030), (0, 1.52 * h, -0.016), 0.058 - 0.009 * w, 0.051 - 0.008 * w, 0.03),
    ]
    for s in (1, -1):
        out += [
            Cone((0.030 * s, 1.480 * h, -0.032), (sx * 0.84 * s, 1.418 * h, -0.024), 0.030 - 0.007 * w, 0.030 - 0.006 * w, 0.035),
            Ell((0.066 * s, 0.925 * h, -0.056), (0.078 + 0.004 * w, 0.086, 0.066 + 0.008 * w), 0.03),
            Ell((0.104 * s * b, 1.235 * h, -0.036), (0.050 - 0.010 * w, 0.120, 0.060), 0.03),
            # Collarbones.
            Cone((0.022 * s, 1.424 * h, 0.046), (sx * 0.78 * s, 1.437 * h, 0.006), 0.0085, 0.0085, 0.012),
        ]
        if m > 0.5:
            # Broad back, full chest, thick neck muscles and round shoulders.
            out += [Ell((0.128 * s, 1.300 * h, -0.040), (0.062, 0.110, 0.056), 0.03), Cone((0.045 * s, 1.492 * h, -0.034), (sx * 0.80 * s, 1.436 * h, -0.026), 0.032, 0.034, 0.03),
                    Ell((sx * 1.02 * s, 1.408 * h, -0.018), (0.057, 0.064, 0.060), 0.025)]
            out += [Ell((0.078 * s, 1.318 * h, 0.061), (0.082, 0.058, 0.044), 0.018),
                    Ell((0.120 * s, 1.345 * h, 0.040), (0.050, 0.040, 0.036), 0.025)]
        else:
            out += [Ell((0.066 * s, 1.288 * h, 0.066), (0.060, 0.060, 0.052), 0.022), Ell((0.072 * s, 1.335 * h, 0.050), (0.050, 0.055, 0.036), 0.03)]
    # The back's groove and the line down the belly.
    out += [Cone((0, 1.36 * h, -0.131), (0, 1.03 * h, -0.118), 0.014, 0.014, 0.026, sub=True),
            Cone((0, 1.27 * h, 0.117 - 0.006 * w), (0, 1.07 * h, 0.108 - 0.006 * w), 0.008, 0.008, 0.016, sub=True),
            *([Ell((0, 1.060 * h, 0.101 - 0.005 * w), (0.0065, 0.009, 0.012), 0.006, True)] if navel else [])]
    r = 1 - 0.17 * w + 0.11 * m
    for n in "LR":
        s = side(n)
        u, e, wr = j[f"upper_{n}"], j[f"fore_{n}"], j[f"hand_{n}"]
        a = (e - u) / np.linalg.norm(e - u)
        up = v3(a[1] * -s, a[0] * s, 0) * (1 if s > 0 else 1)
        up = v3(abs(a[1]) * s, abs(a[0]), 0)  # the arm's outer side
        F = v3(0, 0, 1)
        out += [
            Cone(u + v3(-0.030 * s, -0.004, 0), u + up * 0.006 + a * 0.085, 0.054 * r, 0.043 * r, 0.03),
            Cone(u + up * 0.014 + a * 0.02, u + up * 0.010 + a * 0.115, 0.047 * r, 0.029 * r, 0.02),
            Cone(u + a * 0.03, e, 0.041 * r, 0.0335 * r, 0.02),
            Cone(u + a * 0.105 + F * 0.017, u + a * 0.205 + F * 0.015, (0.0300 + 0.003 * m) * r, 0.026 * r, 0.018),
            Cone(u + a * 0.080 - F * 0.019, u + a * 0.190 - F * 0.014, 0.032 * r, 0.025 * r, 0.018),
            Ell(e - F * 0.020, (0.021 * r, 0.021 * r, 0.018 * r), 0.014),
            Cone(e - a * 0.012, e + a * 0.085 + F * 0.005, 0.0345 * r, 0.0385 * r, 0.02),
            Cone(e + a * 0.02 + up * 0.012 + F * 0.010, e + a * 0.115 + up * 0.007 + F * 0.006, 0.027 * r, 0.027 * r, 0.018),
            Cone(e + a * 0.085, wr - a * 0.008, 0.0375 * r, 0.0250 * r, 0.02),
            Ell(wr - a * 0.016 + up * 0.016 - F * 0.012, (0.008, 0.009, 0.008), 0.008),
        ]
        t, k, f = j[f"thigh_{n}"], j[f"shin_{n}"], j[f"foot_{n}"]
        g = 1 + 0.03 * w
        out += [
            Cone(t + v3(0.004 * s, -0.01, -0.004), k + v3(0, 0.05, -0.002), 0.082 * g, 0.049, 0.035),
            Cone(t + v3(0.008 * s, -0.09, 0.020), k + v3(0.006 * s, 0.11, 0.018), 0.060 * g, 0.042, 0.025),
            Cone(t + v3(-0.006 * s, -0.10, -0.028), k + v3(0, 0.08, -0.018), 0.054 * g, 0.034, 0.025),
            Cone(k + v3(-0.018 * s, 0.13, 0.022), k + v3(-0.016 * s, 0.055, 0.020), 0.028, 0.024, 0.018),
            Cone(k + v3(0, 0.07, -0.002), k + v3(0, -0.06, -0.003), 0.0490 - 0.002 * w, 0.0440 - 0.002 * w, 0.04),
            Ell(k + v3(0, 0.006, 0.031), (0.026, 0.032, 0.019), 0.018),
            Cone(k + v3(0, -0.05, -0.002), f + v3(0, 0.02, 0.0), 0.0445, 0.0300, 0.025),
            Ell(k + v3(0.012 * s, -0.125, -0.021), (0.0375 - 0.002 * w, 0.105, 0.0350), 0.03),
            Ell(k + v3(-0.013 * s, -0.140, -0.023), (0.0385 - 0.002 * w, 0.112, 0.0365), 0.03),
            Cone(f + v3(0, 0.12, -0.022), f + v3(0, -0.02, -0.036), 0.0100, 0.0150, 0.028),
            Ell(f + v3(0.030 * s, 0.000, -0.004), (0.011, 0.013, 0.012), 0.009), Ell(f + v3(-0.029 * s, 0.008, 0.002), (0.011, 0.013, 0.012), 0.009),
        ]
        y0 = f[1]
        out += [
            Ell(f + v3(0, 0.032 - y0, -0.034), (0.030, 0.034, 0.034), 0.022),
            Cone(f + v3(0, -0.018, 0.004), f + v3(0.004 * s, 0.030 - y0, 0.100), 0.033, 0.0235, 0.022),
            Ell(f + v3(0.006 * s, 0.021 - y0, 0.108), (0.042, 0.021, 0.036), 0.018),
            Ell(f + v3(0.018 * s, 0.020 - y0, 0.040), (0.022, 0.019, 0.050), 0.018),
        ]
        for i, (x, z, q, tr) in enumerate(((-0.024, 0.172, 0.0140, 0.0125), (-0.004, 0.176, 0.0098, 0.0088), (0.011, 0.170, 0.0092, 0.0084), (0.025, 0.161, 0.0086, 0.0080), (0.037, 0.150, 0.0082, 0.0076))):
            out.append(Cone(f + v3((x * 0.95 + 0.004) * s, 0.016 - y0, 0.120), f + v3((x + 0.004) * s, 0.0135 - y0, z), q, tr, 0.006))
    return out


def person(p, j):
    """The whole skin as one field: the trunk and limbs, head and both hands, joined smoothly."""
    trunk = Shape(bare(p, j), lambda f, x, y, z: np.maximum(f, 0.0015 - y))
    head = Shape(body.head(p, j).prims)
    hands = {n: body.hand(p, j, n) for n in "LR"}
    c = j["head"]

    def sample(x, y, z):
        f = trunk.sample(x, y, z)
        near = (y > c[1] - 0.15) & (np.abs(x) < 0.13)
        if near.any():
            g = f.copy()
            # The head's own carvings (eye sockets, lips) are kept: the trunk joins its neck only.
            q = head.sample(x[near], y[near], z[near])
            g[near] = smin(q, f[near], 0.022)
            f = g
        for n in "LR":
            s, w = side(n), j[f"hand_{n}"]
            near = x * s > w[0] * s - 0.09
            near &= np.abs(y - w[1] + 0.06) < 0.24
            if near.any():
                f[near] = smin(hands[n].sample(x[near], y[near], z[near]), f[near], 0.010)
        return f

    return sample


NECK_CUT, WRIST_CUT = 0.064, 0.040


def skin_parts(p, j):
    """{name: (Field, caps)}: the skin cut into the head, the body and the left hand; `caps` says which points lie on a cut."""
    full = person(p, j)
    c = j["head"]
    cut = c[1] - NECK_CUT
    w = j["hand_L"]
    a = (w - j["fore_L"]) / np.linalg.norm(w - j["fore_L"])

    def wrist(x, y, z):
        """Metres past the wrist's cut, on either arm."""
        return (np.abs(x) - w[0]) * a[0] + (y - w[1]) * a[1] + WRIST_CUT

    # Flat on top where hair or a hat always is; whole for who may be bald.
    top, wide, deep = (c[1] + 0.260 * p["head"], 0.125 * p["head"], 0.135 * p["head"]) if p.get("bald") else (c[1] + 0.158 * p.get("head", 1.0), 0.125, 0.135)
    eps = 0.003
    head = Field(lambda x, y, z: np.maximum(np.maximum(full(x, y, z), cut - eps - y), y - top), (-wide, cut - 0.012, -deep), (wide, top + 0.012, deep))
    hand = Field(lambda x, y, z: np.maximum(full(x, y, z), -eps - wrist(x, y, z)), w - v3(0.095, 0.25, 0.075), w + v3(0.19, 0.055, 0.095))
    sx = j["hand_L"][0] + 0.03
    rest = Field(lambda x, y, z: np.maximum(np.maximum(full(x, y, z), y - cut - eps), np.where(np.abs(x) > 0.36, wrist(x, y, z) - eps, -1)), (-sx, -0.01, -0.17), (sx, cut + 0.012, 0.21))
    return {
        "head": (head, lambda q: (q[:, 1] < cut - eps + 0.0012) | (q[:, 1] > top - 0.0012)),
        "hand": (hand, lambda q: wrist(q[:, 0], q[:, 1], q[:, 2]) < -eps + 0.0012),
        "body": (rest, lambda q: (q[:, 1] > cut + eps - 0.0022) | ((np.abs(q[:, 0]) > 0.36) & (wrist(q[:, 0], q[:, 1], q[:, 2]) > eps - 0.0022))),
    }, full


def under_cloth(p, j):
    """The bare body, arms and all: what sportswear is cut from."""
    return Shape(bare(p, j, False))


def ellipse(x, y, cx, cy, rx, ry):
    """About the distance to an ellipse in the (x, y) plane; negative inside."""
    return (np.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2) - 1) * np.minimum(rx, ry)


def opening(x, y, cx, cy, rx, ry):
    """An armhole or a neck: an ellipse whose upper half is open, straight up."""
    return ellipse(x, np.minimum(y, cy), cx, cy, rx, ry)


def singlet(p, j, seed, shorts):
    """A player's loose tank top: hangs from the chest and over the `shorts`, gathers at the hips."""
    h = p["h"] / 1.76
    under = under_cloth(p, j)
    loose = Shape([Ell((0, 1.24 * h, -0.004), (0.150, 0.190 * h, 0.108), 0.05), Ell((0, 1.02 * h, -0.004), (0.158, 0.150 * h, 0.116), 0.06)])

    def sample(x, y, z):
        f = smin(under.sample(x, y, z) - 0.008, loose.sample(x, y, z), 0.03)
        th = np.arctan2(x, z)
        low = np.clip((1.30 * h - y) / (0.30 * h), 0, 1)
        f = f - 0.0062 * low * (np.abs(np.sin(th * 4.5 + 1.6 * np.sin(y * 11 + seed))) ** 0.7 - 0.45)
        slant = np.sin(44 * (y + 0.45 * np.abs(x)) + 2 * np.sin(th * 2 + seed))
        f = f - 0.0035 * slant * np.exp(-((y - 1.03 * h) / 0.07) ** 2)
        low = y < 1.10 * h
        if low.any():
            f[low] = smin(f[low], shorts.sample(x[low], y[low], z[low]) - 0.009, 0.03)
        f = np.maximum(f, 0.915 * h + 0.005 * np.sin(th * 4 + seed) - y)
        f = np.maximum(f, -opening(np.abs(x), y, 0.222, 1.365 * h, 0.066, 0.110 * h))
        f = np.maximum(f, np.abs(x) - 0.235)
        scoop = np.where(z > -0.02, opening(x, y, 0, 1.475 * h, 0.080, 0.105 * h), opening(x, y, 0, 1.480 * h, 0.080, 0.056 * h))
        return np.maximum(f, -scoop)

    return Field(sample, (-0.24, 0.89 * h, -0.20), (0.24, 1.56 * h, 0.20))


STROKES = {1: [[(-0.20, 0.30), (0.02, 0.50), (0.02, -0.50)]], 2: [[(-0.27, 0.28), (-0.20, 0.43), (0.0, 0.50), (0.20, 0.43), (0.27, 0.26), (0.20, 0.06), (-0.27, -0.44)], [(-0.30, -0.44), (0.30, -0.44)]]}


def number(top, digit, back, front):
    """A player's number, printed on the back and the chest of their shirt `top`, each at (height, size): strokes that follow the cloth."""
    parts = []
    for way, (y, size) in ((-1, back), (1, front)):
        half = 0.075 * size
        for line in STROKES[digit]:
            pts = []
            for a, b in zip(line, line[1:]):
                n = max(1, round(math.hypot(b[0] - a[0], b[1] - a[1]) * size / 0.016))
                pts += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(n)]
            pts = np.array(pts + [line[-1]]) * size
            d = np.gradient(pts, axis=0)
            d /= np.linalg.norm(d, axis=1, keepdims=True)
            flat = np.stack([pts + np.stack([-d[:, 1], d[:, 0]], axis=1) * q for q in (half, 0, -half)], axis=1).reshape(-1, 2)
            # Read from behind, its left is the wearer's left; from the front their right.
            X, Y = flat[:, 0] * way, flat[:, 1] + y
            z = np.linspace(0.26, 0.0, 521) * way
            f = top.sample(*(np.broadcast_to(v, (len(X), len(z))) for v in (X[:, None], Y[:, None], z[None])))
            Z = z[np.argmax(f < 0, axis=1)] + 0.0030 * way
            faces = [[i * 3 + q, i * 3 + q + 1, (i + 1) * 3 + q + 1, (i + 1) * 3 + q] for i in range(len(pts) - 1) for q in (0, 1)]
            parts.append((np.stack([X, Y, Z], axis=1), faces))
    return joined(*parts)


def croptop(p, j):
    """A woman player's racer-back top."""
    h = p["h"] / 1.76
    under = under_cloth(p, j)

    def sample(x, y, z):
        f = under.sample(x, y, z) - 0.0055
        ax = np.abs(x)
        band = np.exp(-((y - 1.212 * h) / 0.010) ** 2)
        f = f - 0.0022 * band
        f = np.maximum(f, 1.200 * h - y)
        f = np.maximum(f, -opening(ax, y, 0.196, 1.372 * h, 0.080 + 0.018 * np.clip(-z / 0.06, 0, 1), 0.110 * h))
        f = np.maximum(f, ax - 0.195)
        scoop = np.where(z > -0.02, opening(x, y, 0, 1.475 * h, 0.064, 0.112 * h), opening(x, y, 0, 1.495 * h, 0.064, 0.062 * h))
        return np.maximum(f, -scoop)

    return Field(sample, (-0.21, 1.18 * h, -0.17), (0.21, 1.56 * h, 0.17))


def tights(p, j):
    """Short fitted sports shorts."""
    h = p["h"] / 1.76
    under = under_cloth(p, j)

    def sample(x, y, z):
        f = under.sample(x, y, z) - 0.005 - 0.002 * np.exp(-((y - 1.015 * h) / 0.014) ** 2)
        f = np.maximum(f, np.abs(x) - 0.27)
        return np.maximum(np.maximum(f, 0.805 * h + 0.10 * np.abs(x) * 0.3 - y), y - 1.035 * h)

    return Field(sample, (-0.22, 0.78 * h, -0.18), (0.22, 1.06 * h, 0.16))


def boardshorts(p, j, seed):
    """A man's loose shorts to above the knee."""
    h = p["h"] / 1.76
    under = under_cloth(p, j)
    base = body.trousers(p, j, seed, 1.07, 0.1)
    plain = Shape(base.prims)

    def sample(x, y, z):
        f = smin(under.sample(x, y, z) - 0.007, plain.sample(x, y, z), 0.02)
        for i, n in enumerate("LR"):
            a, k = j[f"thigh_{n}"], j[f"shin_{n}"]
            s, th, r = body.along(x, y, z, a, k)
            own = (x > 0) if n == "L" else (x < 0)
            flare = np.clip(s / 0.30, 0, 1)
            g = f - 0.007 * flare - 0.0065 * flare * np.sin(th * 5 + seed + i + 2.0 * np.sin(s * 14 + i))
            g = folds(g, x, y, z, a, k, 0.05, 0.06, 0.055, 0.008, seed + i * 1.3, 0.16)
            f = np.where(own, g, f)
        gap = np.where(y < 0.855 * h, 0.006 - np.abs(x), -1)
        f = np.maximum(np.maximum(f, gap), np.abs(x) - 0.30)
        return np.maximum(np.maximum(f, 0.655 * h - y), y - 1.02 * h)

    return Field(sample, (-0.25, 0.63 * h, -0.20), (0.25, 1.04 * h, 0.19))


def bikini(p, j, top):
    h = p["h"] / 1.76
    under = under_cloth(p, j)
    bx, by = 0.066, 1.288 * h

    def briefs(x, y, z):
        f = under.sample(x, y, z) - 0.0042
        ax = np.abs(x)
        leg = np.where(z > 0.0, 0.868 * h + 0.66 * np.maximum(ax - 0.022, 0), 0.835 * h + 0.55 * np.maximum(ax - 0.030, 0))
        f = np.maximum(f, ax - 0.27)
        return np.maximum(np.maximum(f, leg - y), y - (0.985 * h + 0.22 * ax ** 1.5))

    def cups(x, y, z):
        f = under.sample(x, y, z) - 0.0048
        ax = np.abs(x)
        up = (y - by + 0.045) / 0.115
        half = 0.064 * (1 - 0.80 * np.clip(up, 0, 1) ** 1.3)
        cup = np.maximum(np.maximum(np.abs(ax - bx - 0.006 + 0.012 * up) - half, by - 0.046 - y), y - by - 0.070)
        cup = np.maximum(cup, -z)
        t = np.clip((y - by - 0.05) / (1.47 * h - by - 0.05), 0, 1)
        strap = np.maximum(np.maximum(np.abs(ax - (bx - 0.002) + 0.014 * t) - 0.0060, by + 0.05 - y), 0.0 - z * 0 - 1)
        strap = np.where(y > 1.478 * h, 1, strap)
        band = np.abs(y - by + 0.040) - 0.0065
        return np.maximum(np.maximum(f, ax - 0.19), np.minimum(np.minimum(cup, strap), band))

    if top:
        return Field(cups, (-0.17, 1.20 * h, -0.17), (0.17, 1.50 * h, 0.17))
    return Field(briefs, (-0.21, 0.82 * h, -0.18), (0.21, 1.04 * h, 0.16))


def hairline(q):
    """How low hair grows (Y over the head's joint, head scale 1) at a point round the head."""
    th = np.abs(np.arctan2(q[0], q[2] + 0.012))
    return np.interp(th, (0.0, 0.45, 0.80, 1.05, 1.28, 1.52, 1.75, 2.1, 3.15), (0.1490, 0.1500, 0.1420, 0.1210, 0.0800, 0.0640, 0.0980, 0.0480, 0.0150))


def hair(p, j, kind, knot=True):
    """A whole head of hair: `short` (a man's, longer on top), `curly`, or `tied` back smoothly (to a `knot`)."""
    c, k = j["head"], p.get("head", 1.0)

    def sample(x, y, z):
        X, Y, Z = (x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        th = np.arctan2(X, Z)
        grow = {"short": 0.0075, "curly": 0.0140, "tied": 0.0060}[kind]
        top = np.clip((Y - 0.10) / 0.09, 0, 1)
        # Thin where it grows out of the skin, full a finger's breadth further in.
        thin = 1 - np.clip((Y - hairline((X, Y, Z))) / 0.020, 0, 1)
        r = [0.0775 + grow, 0.0925 + grow, 0.0985 + grow]
        if kind != "tied":
            r = [r[0], r[1] + 0.008, r[2]]
        f = Ell((0, 0.121, -0.013), r).sdf(X, Y, Z)
        if kind == "short":
            # Swept over from a parting: overlapping locks on top, close at the sides.
            lock = np.sin(X * 150 + 30 * Z + 2.4 * np.sin(Z * 46)) * 0.6 + np.sin(X * 83 - 42 * Z + 1.3) * 0.4
            f = f - top * (0.0055 + 0.0042 * lock) * np.clip((Z + 0.10) / 0.1, 0.35, 1)
            f = f - 0.0008 * np.sin(th * 46 + 3 * np.sin(Y * 60))
            edge = 0.0026 * np.sin(th * 23)
        elif kind == "curly":
            f = f - 0.0046 * (np.sin(X * 175 + 2 * np.sin(Y * 90)) * np.sin(Y * 165 + 2 * np.sin(Z * 80)) * np.sin(Z * 170 + 2 * np.sin(X * 85)) * 1.7 + 0.2) - 0.003 * top
            edge = 0.0030 * np.sin(th * 19) + 0.0016 * np.sin(th * 41)
        else:
            # Drawn back to the tie: long shallow strands.
            f = f - 0.0011 * np.sin(np.arctan2(Y - 0.135, X + 1e-6) * 26 + 1.2 * np.sin(Z * 60)) * (Z > -0.09) + 0.0005
            if knot:
                f = np.minimum(f, Ell((0, 0.137, -0.108), (0.022, 0.022, 0.017)).sdf(X, Y, Z))
            edge = 0.0012 * np.sin(th * 15)
        f = f + thin * (grow + (0.006 if kind != "tied" else 0.0)) * 0.72
        line = hairline((X, Y, Z)) + edge
        if kind == "tied":
            line = np.where(np.abs(th) > 2.0, 0.034 + 0.02 * np.abs(np.sin(th)), line - 0.002)
        keep = (line - Y) * 0.8
        ear = 0.031 - np.sqrt(((Z + 0.004) / 0.72) ** 2 + (Y - 0.078) ** 2)
        keep = np.maximum(keep, np.where(np.abs(X) > 0.05, ear, -1))
        # Hollow over the skull, so its edge is thin.
        return np.maximum(f, keep) * k

    return Field(sample, c + v3(-0.118, 0.0, -0.145) * k, c + v3(0.118, 0.25, 0.125) * k)


SKULL = (v3(0, 0.121, -0.013), v3(0.0775, 0.0925, 0.0985))


def locks(p, j, kind):
    """The locks lying over a head of hair, as open ridged strips that overlap like feathers: combed over from a parting
    (`short`), sprung in rings (`curly`), or drawn back to the tie with a few loose at the temples (`tied`)."""
    rnd = np.random.default_rng({"short": 11, "curly": 23, "tied": 37}[kind])
    (c, r), parts = SKULL, []
    n = {"short": 370, "curly": 260, "tied": 240}[kind]
    out_of = lambda q: (q - c) / r / np.linalg.norm((q - c) / r)

    def on(q, high):
        """The place over the skull `high` metres above the nearest way to q, and the way out there."""
        u = out_of(q)
        w = u / r
        w /= np.linalg.norm(w)
        return c + u * r + w * high, w

    golden = math.pi * (3 - math.sqrt(5))
    for i in range(n):
        y = 1 - 2 * (i + 0.5) / n
        t = i * golden + rnd.uniform(-0.25, 0.25)
        u = v3(math.sin(t) * math.sqrt(1 - y * y), y, math.cos(t) * math.sqrt(1 - y * y))
        q = c + u * r
        low = float(hairline(q.reshape(3, 1))[0])
        if kind == "tied" and abs(math.atan2(q[0], q[2])) > 2.0:
            low = 0.045
        if q[1] < low + 0.002 or (abs(q[0]) > 0.05 and math.hypot((q[2] + 0.004) / 0.72, q[1] - 0.078) < 0.036):
            continue
        top = min(1, max(0, (q[1] - 0.150) / 0.045))
        front = min(1, max(0, (q[2] - 0.02) / 0.05)) * top
        if kind == "short":
            # Swept over from a parting on the left and up off the forehead; short and down at the sides.
            over = v3(-0.75, 0.0, 0.45 - 1.1 * front) if q[0] < 0.034 else v3(0.45, -0.5, 0.25)
            top *= 1 if q[0] < 0.034 else 0.35
            way = over * top + v3(0, -1, -0.35) * (1 - top)
            long, high, lift, wide = 0.036 + 0.030 * top, 0.0080 + 0.0060 * top, 0.002 + 0.008 * top + 0.010 * front, 0.0058 + 0.0034 * top
        elif kind == "curly":
            way, long, high, lift, wide = rnd.normal(size=3), 0.030, 0.0140 + 0.006 * top, 0.0, 0.0062
        else:
            way = v3(0, 0.137, -0.112) - q
            long, high, lift, wide = min(0.080, 0.9 * np.linalg.norm(way)), 0.0062, 0.0030, 0.0095
            if np.linalg.norm(way) < 0.026:
                continue
        way = way + rnd.normal(size=3) * {"short": 0.22, "curly": 0.0, "tied": 0.03 * np.linalg.norm(way)}[kind]
        long, lift, wide = long * rnd.uniform(0.8, 1.2), lift * rnd.uniform(0.6, 1.3), wide * rnd.uniform(0.8, 1.2)
        line = []
        if kind == "curly":
            at, w = on(q, high)
            way = way - w * (way @ w)
            way /= np.linalg.norm(way)
            side, turn, size = np.cross(w, way), rnd.uniform(0, 6.28), rnd.uniform(0.0068, 0.0100)
            for k in range(6):
                a = turn + k * 1.15
                line.append((at + (way * math.cos(a) + w * math.sin(a)) * size + side * (k - 2.5) * 0.0020, way * math.cos(a) + w * math.sin(a)))
        else:
            steps = 3 if kind == "short" else 5
            for k in range(steps + 1):
                s = k / steps
                at, w = on(q, high * (0.35 + 0.65 * min(1, 3 * s)) + lift * math.sin(math.pi * min(1, 0.15 + 0.95 * s)) - (0.004 * s * s if kind == "short" else 0))
                line.append((at, w))
                d = way - w * (way @ w)
                q = q + d / max(np.linalg.norm(d), 1e-6) * long / steps
        pts, outs = np.array([a for a, _ in line]), np.array([b for _, b in line])
        d = np.gradient(pts, axis=0)
        across = np.cross(d, outs)
        across /= np.maximum(np.linalg.norm(across, axis=1, keepdims=True), 1e-9)
        s = np.linspace(0, 1, len(pts))[:, None]
        half = wide * np.interp(s, (0, 0.2, 0.6, 0.85, 1), (0.65, 1.0, 0.95, 0.6, 0.12) if kind != "curly" else (0.5, 1, 1, 1, 0.4))
        ridge = half * (0.55 if kind != "curly" else 0.75)
        rows = np.stack([pts + across * half, pts + outs * ridge, pts - across * half], axis=1)
        m = len(pts)
        faces = [[a * 3 + b, a * 3 + b + 1, a * 3 + b + 4, a * 3 + b + 3] for a in range(m - 1) for b in (0, 1)]
        if kind == "curly":
            # A ring is seen from every side: closed underneath.
            faces += [[a * 3 + 2, a * 3, a * 3 + 3, a * 3 + 5] for a in range(m - 1)]
        verts = rows.reshape(-1, 3)
        # Wound to face outward.
        A, B, C = verts[faces[0][0]], verts[faces[0][1]], verts[faces[0][2]]
        if np.cross(B - A, C - A) @ outs[0] < 0:
            faces = [f[::-1] for f in faces]
        parts.append((j["head"] + verts * p.get("head", 1.0), faces))
    return joined(*parts)


PONY = v3(0, 0.137, -0.122)


def ponytail(p, j):
    c, k = j["head"], p.get("head", 1.0)
    at = lambda *q: c + v3(*q) * k
    pts = [at(0, 0.137, -0.112), at(0, 0.128, -0.150), at(0.002, 0.070, -0.176), at(0.006, -0.010, -0.172), at(0.004, -0.085, -0.158), at(0.002, -0.140, -0.150)]
    rr = [0.0150, 0.0230, 0.0300, 0.0280, 0.0190, 0.0040]
    prims = [Cone(a, b, ra * k, rb * k, 0.014, 1.15) for a, b, ra, rb in zip(pts, pts[1:], rr, rr[1:])]

    def post(f, x, y, z):
        X, Y, Z = (x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        g = f + 0.0022 * np.sin(np.arctan2(X, Z + 0.168) * 7 + Y * 26 + 1.5 * np.sin(Y * 40))
        # The elastic round its root.
        tie = np.maximum(np.sqrt((X / 1.0) ** 2 + (Y - 0.136) ** 2) - 0.0200, np.abs(Z + 0.120) - 0.0065)
        return np.minimum(g, tie)

    return Shape(prims, post)


def visor(p, j):
    c, k = j["head"], p.get("head", 1.0) * 1.035
    whole = body.cap({**p, "head": k}, j)

    def post(f, x, y, z):
        Y, Z = (y - c[1]) / k, (z - c[2]) / k
        return np.maximum(f, np.where(Z < 0.066, Y - (0.158 + 0.04 * Z), Y - 0.162))

    return Shape(whole.prims, lambda f, x, y, z: post(whole.post(f, x, y, z), x, y, z), whole.pad)


def sunglasses(p, j):
    """Sports glasses: two curved lenses in a frame, and the arms back over the ears."""
    c, k = j["head"], p.get("head", 1.0)

    def sample(x, y, z):
        X, Y, Z = np.abs(x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        front = 0.1075 - 4.2 * X * X
        sheet = np.abs(Z - front) - 0.0017
        lens = ellipse(X, Y, 0.0335, 0.0840, 0.0285, 0.0190)
        bridge = np.maximum(np.abs(Y - 0.0915) - 0.0032, X - 0.014)
        bridge = np.maximum(bridge, np.abs(Z - front - 0.001) - 0.0026)
        rim = np.maximum(np.abs(lens + 0.0006) - 0.0016, np.abs(Z - front) - 0.0030)
        arm = np.maximum(np.maximum(np.abs(X - np.interp(Z, (-0.02, 0.03, 0.082), (0.0835, 0.0790, 0.0640))) - 0.0019, np.abs(Y - 0.0935 - 0.25 * np.minimum(Z + 0.004, 0)) - 0.0030), np.maximum(Z - 0.083, -0.024 - Z))
        return np.minimum(np.minimum(np.maximum(sheet, lens), np.minimum(bridge, rim)), arm) * k

    return Field(sample, c + v3(-0.095, 0.050, -0.035) * k, c + v3(0.095, 0.115, 0.118) * k)


# ------------------------------------------------------------------------------------------ skiing


def coat_hem(p, x, z, seed):
    return 0.852 * p["h"] / 1.76 + 0.005 * np.sin(np.arctan2(x, z) * 5 + seed) + 0.012 * np.exp(-(x / 0.055) ** 2)


def skijacket(p, j, seed, down):
    """An insulated ski jacket: a smooth shell with a hood, or a `down` jacket stitched in rolls."""
    h = p["h"] / 1.76
    b = p["build"]
    g = 0.026
    prims = body.torso(p, j, g)
    r = 1.24 if not down else 1.22
    prims += body.sleeves(p, j, r)
    prims += [Ell((0, 0.915 * h, -0.004), (p["hips"] + 0.046, 0.150 * h, 0.150 * b), 0.05)]
    c = j["neck"]
    prims += [Cone(c + v3(0, -0.035, -0.002), c + v3(0, 0.040, 0.014), 0.094, 0.083, 0.025)]
    if not down:
        prims += [Ell((0, 1.452 * h, -0.098), (0.105, 0.046, 0.048), 0.03), Ell((0, 1.405 * h, -0.122), (0.070, 0.055, 0.030), 0.03)]

    def post(f, x, y, z):
        arm = np.zeros(x.shape)
        for i, n in enumerate("LR"):
            u, e, w = j[f"upper_{n}"], j[f"fore_{n}"], j[f"hand_{n}"]
            L, W = np.linalg.norm(e - u), np.linalg.norm(w - u)
            s, th, rr = body.along(x, y, z, u, w)
            on = ((x > 0) if n == "L" else (x < 0)) & (np.abs(x) > p["shoulder"] * 0.98)
            arm = np.maximum(arm, on)
            if down:
                f = f - np.where(on, 0.0085 * (np.abs(np.cos(np.pi * (s - 0.02) / 0.066)) ** 0.55 - 0.6), 0)
            k = 0.45 if down else 1.0
            f = folds(f, x, y, z, u, w, L, 0.09, 0.050, 0.013 * k, seed + i * 2.1, 0.16)
            f = folds(f, x, y, z, u, w, L + 0.17, 0.05, 0.036, 0.011 * k, seed + i * 1.3 + 4, 0.16)
            f = folds(f, x, y, z, u, w, 0.05, 0.08, 0.06, 0.010 * k, seed + i + 8, 0.16)
            # The cuff, drawn in and closed by its tab.
            f = f + np.where(on, 0.006 * np.exp(-((s - W + 0.052) / 0.011) ** 2), 0)
        th = np.arctan2(x, z)
        trunk = 1 - arm
        if down:
            f = f - trunk * 0.0115 * (np.abs(np.cos(np.pi * (y - 0.85 * h) / 0.082)) ** 0.55 - 0.6) * (y < 1.47 * h)
        else:
            f = f - trunk * 0.0085 * np.exp(-((y - 1.02 * h) / 0.13) ** 2) * np.sin(th * 7 + 2.4 * np.sin(y * 19 + seed))
            f = f - trunk * 0.0060 * np.exp(-((y - 1.06 * h) / 0.07) ** 2) * np.sin(y * 105 + 2.5 * np.sin(th * 3 + seed))
            # The flap over the zip.
            flap = np.maximum(np.abs(x - 0.006) - 0.019, np.maximum(0.84 * h - y, y - 1.50 * h))
            f = np.where((z > 0) & (flap < 0), f - 0.0034, f)
        # Drawn in at the hem.
        f = f + 0.012 * np.exp(-((y - 0.880 * h) / 0.018) ** 2)
        f = np.maximum(f, coat_hem(p, x, z, seed) - y)
        f = np.where(y > 1.40 * h, np.maximum(f, 0.066 - np.sqrt(x * x + (z - 0.004) ** 2)), f)
        return f

    return Shape(prims, post)


def skipants(p, j, seed):
    """Insulated ski trousers, roomy, bunched at the knees and over the boots."""
    h = p["h"] / 1.76
    prims = [Ell((0, 0.955 * h, -0.005), (p["hips"] + 0.020, 0.105 * h, 0.130 * p["build"]), 0.05)]
    for n in "LR":
        s = side(n)
        a, k, f = j[f"thigh_{n}"], j[f"shin_{n}"], j[f"foot_{n}"]
        prims += [Cone(a, k, 0.100, 0.079, 0.035), Ell(a + v3(0, -0.03, -0.040), (0.090, 0.10, 0.088), 0.05), Cone(k, f + v3(0, 0.05, 0.016), 0.079, 0.086, 0.025),
                  Ell(k + v3(0, 0.0, 0.018), (0.070, 0.085, 0.068), 0.03)]

    def post(f, x, y, z):
        for i, n in enumerate("LR"):
            a, k, t = j[f"thigh_{n}"], j[f"shin_{n}"], j[f"foot_{n}"]
            L = np.linalg.norm(k - a)
            own = (x > 0) if n == "L" else (x < 0)
            g = folds(f, x, y, z, a, t, L - 0.02, 0.11, 0.060, 0.013, seed + i * 1.9, 0.19)
            g = folds(g, x, y, z, a, t, L + 0.24, 0.085, 0.044, 0.016, seed + i * 2.7 + 3, 0.19)
            g = folds(g, x, y, z, a, t, 0.07, 0.08, 0.06, 0.011, seed + i * 1.1 + 7, 0.19)
            f = np.where(own, g, f)
        f = np.maximum(f, np.where(y < 0.84 * h, 0.004 - np.abs(x), -1))
        return np.maximum(np.maximum(f, 0.158 * h - y), y - 1.03 * h)

    return Shape(prims, post)


def skiboot(p, j):
    """The left ski boot: a hard shell and a cuff leaning forward, a square sole and four buckles."""
    h = p["h"] / 1.76
    f = j["foot_L"]
    x0 = f[0] + 0.004
    lean = v3(0, 0.245, 0.052)
    prims = [
        Ell((x0, 0.070, 0.012), (0.048, 0.056, 0.082), 0.03), Ell((x0 + 0.003, 0.055, 0.110), (0.050, 0.040, 0.070), 0.03),
        Ell((x0, 0.062, -0.052), (0.043, 0.054, 0.048), 0.03), Cone(f + v3(0.002, 0.0, -0.006), f + lean, 0.058, 0.069, 0.02),
    ]

    def post(g, x, y, z):
        # The cuff overlaps the lower shell.
        t = (y - f[1]) / 0.245
        zz = z - f[2] - 0.052 * t
        cuff = np.maximum(np.sqrt((x - x0) ** 2 + (zz + 0.002) ** 2) - (0.0645 + 0.009 * t), np.maximum(f[1] + 0.030 + 0.25 * zz - y, y - f[1] - 0.235))
        g = np.minimum(np.maximum(g, 0.014 - y), cuff)
        sole = np.minimum(box(x, y, z, (x0, 0.011, 0.128), (0.034, 0.011, 0.060), 0.006), box(x, y, z, (x0, 0.011, -0.055), (0.034, 0.011, 0.050), 0.006))
        g = np.minimum(g, np.minimum(sole, box(x, y, z, (x0, 0.020, 0.035), (0.036, 0.008, 0.140), 0.006)))
        for by, bz, hw in ((0.088, 0.118, 0.040), (0.118, 0.078, 0.044)):
            g = np.minimum(g, box(x, y + 0.55 * (z - bz), z, (x0 + 0.008, by, bz), (hw, 0.0085, 0.014), 0.004))
        for dy in (0.085, 0.165):
            bz = f[2] + 0.052 * (dy / 0.245) + 0.064
            g = np.minimum(g, box(x, y, z, (x0 + 0.014, f[1] + dy, bz), (0.036, 0.0100, 0.016), 0.005))
        return np.maximum(np.maximum(g, -y), y - f[1] - 0.235)

    return Shape(prims, post)


def glove(p, j):
    """The left hand in an insulated glove with a gauntlet."""
    k, w = p["hand"], j["hand_L"]
    a, palm, fwd = v3(math.sin(body.ARM), -math.cos(body.ARM), 0), v3(-math.cos(body.ARM), -math.sin(body.ARM), 0), v3(0, 0, 1)
    at = lambda al, pa, fo: w + (a * al + palm * pa + fwd * fo) * k
    prims = [Cone(at(-0.085, 0, 0), at(-0.020, 0, 0), 0.047 * k, 0.043 * k, 0.012), Cone(at(-0.02, 0, 0), at(0.016, 0, 0), 0.036 * k, 0.034 * k, 0.014)]
    for fo, r in ((-0.030, 0.0210), (-0.010, 0.0225), (0.011, 0.0230), (0.030, 0.0215)):
        prims.append(Cone(at(0.022, -0.002, fo * 0.72), at(0.088, 0.000, fo), 0.0225 * k, r * k * 0.88, 0.010))
    prims.append(Ell(at(0.036, 0.012, 0.021), (0.024 * k, 0.028 * k, 0.022 * k), 0.014))
    for fo, r, L in ((-0.0325, 0.0120, 0.84), (-0.0110, 0.0132, 0.97), (0.0112, 0.0136, 1.0), (0.0325, 0.0128, 0.94)):
        q0, q1 = at(0.086, 0.0, fo), at(0.086 + 0.045 * L, 0.006, fo * 1.03)
        q2, q3 = at(0.086 + 0.069 * L, 0.017, fo * 1.02), at(0.086 + 0.086 * L, 0.031, fo)
        prims += [Cone(q0, q1, r * 1.08 * k, r * k, 0.003), Cone(q1, q2, r * k, r * 0.98 * k, 0.003), Cone(q2, q3, r * 0.98 * k, r * 0.9 * k, 0.003)]
    t0, t1, t2, t3 = at(0.020, 0.008, 0.024), at(0.050, 0.014, 0.052), at(0.077, 0.023, 0.064), at(0.098, 0.031, 0.065)
    prims += [Cone(t0, t1, 0.0195 * k, 0.0165 * k, 0.008), Cone(t1, t2, 0.0160 * k, 0.0148 * k, 0.004), Cone(t2, t3, 0.0148 * k, 0.0128 * k, 0.003)]

    def post(f, x, y, z):
        s = (x - w[0]) * a[0] + (y - w[1]) * a[1]
        f = f + 0.0045 * np.exp(-((s + 0.014 * k) / 0.007) ** 2)
        return np.maximum(f, -0.083 * k - s)

    return Shape(prims, post)


def cap_line(z):
    """A cap's rim: lower at the back."""
    return 0.118 + 0.05 * z


def helmet_line(x, y, z):
    """How low a helmet comes, all round the head."""
    return np.interp(np.abs(np.arctan2(x, z + 0.012)), (0, 0.75, 1.15, 1.5, 2.1, 3.15), (0.1360, 0.1330, 0.1120, 0.0960, 0.0760, 0.0560))


def helmet(p, j):
    """A ski helmet: a shell with vents and a rim, and soft ear pads."""
    c, k = j["head"], p.get("head", 1.0)

    def sample(x, y, z):
        X, Y, Z = (x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        shell = Ell((0, 0.126, -0.012), (0.1015, 0.1080, 0.1220)).sdf(X, Y, Z)
        ridge = np.exp(-((np.abs(X) - 0.050 - 0.10 * np.maximum(0.10 - np.abs(Z), 0)) / 0.007) ** 2) * np.clip((Y - 0.17) / 0.03, 0, 1)
        shell = shell - 0.0024 * ridge
        for zc in (-0.055, -0.010, 0.035):
            shell = np.maximum(shell, -Ell((0.030, 0.232 - 1.4 * (zc + 0.012) ** 2, zc), (0.0070, 0.016, 0.0165)).sdf(np.abs(X), Y, Z))
        line = helmet_line(X, Y, Z)
        shell = np.maximum(shell, (line - Y) * 0.9)
        rim = np.maximum(Ell((0, 0.126, -0.012), (0.1040, 0.1105, 0.1245)).sdf(X, Y, Z), np.abs(Y - line - 0.006) - 0.0065)
        pad = Ell((0.0835, 0.066, -0.004), (0.0160, 0.046, 0.036)).sdf(np.abs(X), Y, Z)
        strap = np.maximum(np.maximum(np.abs(np.abs(X) - np.interp(Y, (-0.022, 0.0, 0.03), (0.018, 0.050, 0.071))) - 0.0035, np.abs(Z - np.interp(Y, (-0.02, 0.03), (0.052, 0.020))) - 0.008), np.maximum(-0.020 - Y, Y - 0.05))
        return np.minimum(np.minimum(smin(shell, pad, 0.008), rim), strap) * k

    return Field(sample, c + v3(-0.118, -0.030, -0.148) * k, c + v3(0.118, 0.248, 0.126) * k)


def goggles(p, j):
    """Ski goggles over the helmet's front: a curved mirror lens in a padded frame, its strap round the shell."""
    c, k = j["head"], p.get("head", 1.0)

    def sample(x, y, z):
        X, Y, Z = (x - c[0]) / k, (y - c[1]) / k, (z - c[2]) / k
        ax = np.abs(X)
        front = 0.1300 - 5.0 * X * X
        nose = ellipse(X, Y, 0, 0.0480, 0.0210, 0.0240)
        outline = np.maximum(ellipse(ax, Y, 0.030, 0.0925, 0.0530, 0.0385), -nose)
        outline = np.minimum(outline, np.maximum(np.maximum(np.abs(Y - 0.0960) - 0.0340, ax - 0.045), -nose))
        frame = np.maximum(outline, np.maximum(Z - front + 0.0035, (0.0700 - 5.0 * X * X) - Z))
        lens = np.maximum(outline + 0.0058, np.abs(Z - front) - 0.0045)
        q = Ell((0, 0.126, -0.012), (0.1052, 0.1120, 0.1262)).sdf(X, Y, Z)
        at = np.interp(Z, (-0.12, 0.05), (0.1320, 0.1020))
        strap = np.maximum(np.maximum(q, np.abs(Y - at) - 0.0170), Z - 0.066)
        link = np.maximum(np.maximum(np.abs(ax - np.interp(Z, (0.04, 0.100), (0.0925, 0.0760))) - 0.0045, np.abs(Y - 0.0985) - 0.0150), np.maximum(Z - 0.100, 0.035 - Z))
        return np.minimum(np.minimum(frame, lens), np.minimum(strap, link)) * k

    return Field(sample, c + v3(-0.118, 0.045, -0.148) * k, c + v3(0.118, 0.160, 0.140) * k)


def loft(rings):
    """Closed rings of equal length, joined and capped."""
    n = len(rings[0])
    verts = np.concatenate(rings)
    faces = [[i * n + q, i * n + (q + 1) % n, (i + 1) * n + (q + 1) % n, (i + 1) * n + q] for i in range(len(rings) - 1) for q in range(n)]
    faces += [list(range(n))[::-1], [(len(rings) - 1) * n + q for q in range(n)]]
    return verts, faces


def joined(*meshes):
    verts, faces, at = [], [], 0
    for v, f in meshes:
        verts.append(np.asarray(v, float))
        faces += [[i + at for i in q] for q in f]
        at += len(v)
    return np.concatenate(verts), faces


def block(c, half, top=1.0):
    """A box, its upper face `top` times as large."""
    x, y, z = c
    a, b, d = half
    low = [v3(x - a, y - b, z - d), v3(x + a, y - b, z - d), v3(x + a, y - b, z + d), v3(x - a, y - b, z + d)]
    return loft([low, [v3(x + (q[0] - x) * top, y + b, z + (q[2] - z) * top) for q in low]])


SKI_BASE = -0.052


def ski(p, j):
    """The left carving ski under the boot, with its binding; the boot's sole is at y 0."""
    f = j["foot_L"]
    x0, rings = f[0] + 0.004, []
    for z in (-0.755, -0.745, -0.715, -0.60, -0.42, -0.20, 0.02, 0.24, 0.45, 0.63, 0.76, 0.83, 0.885, 0.925, 0.950, 0.962):
        w = np.interp(z, (-0.755, -0.740, -0.66, -0.02, 0.04, 0.76, 0.86, 0.925, 0.950, 0.962), (0.030, 0.052, 0.0555, 0.0365, 0.0365, 0.0620, 0.0570, 0.038, 0.022, 0.006))
        up = 0.085 * (max(0, z - 0.72) / 0.24) ** 2 + 0.014 * (max(0, -0.66 - z) / 0.095) ** 2
        t = np.interp(z, (-0.755, -0.2, 0.15, 0.76, 0.962), (0.006, 0.0125, 0.0125, 0.007, 0.005))
        y = SKI_BASE + up
        rings.append([v3(x0 + sx * w * e, y + yy, z) for sx, e, yy in ((-1, 1, 0), (1, 1, 0), (1, 1, t * 0.45), (1, 0.86, t), (-1, 0.86, t), (-1, 1, t * 0.45))])
    top = SKI_BASE + 0.0125
    parts = [loft(rings)]
    for c, half, tp in (((x0, top + 0.010, 0.045), (0.030, 0.010, 0.205), 0.92), ((x0, top + 0.024, 0.215), (0.031, 0.016, 0.034), 0.9), ((x0, top + 0.050, 0.212), (0.026, 0.012, 0.026), 0.72),
                        ((x0, top + 0.022, -0.130), (0.030, 0.014, 0.046), 0.9), ((x0, top + 0.052, -0.132), (0.022, 0.018, 0.026), 0.75), ((x0, top + 0.072, -0.158), (0.013, 0.005, 0.030), 0.8)):
        parts.append(block(c, half, tp))
    return joined(*parts)


def turned(profile, seg, c=(0, 0, 0)):
    """An open profile [(r, y)] from top to bottom turned about the vertical, closed at both ends."""
    rings = [[v3(c[0] + math.sin(2 * math.pi * i / seg) * r, c[1] + y, c[2] + math.cos(2 * math.pi * i / seg) * r) for i in range(seg)][::-1] for r, y in profile]
    return loft(rings)


def pole():
    """A ski pole from its grip (the origin, in the fist) down to its tip: the strap, basket and steel point."""
    grip = [(0.006, 0.072), (0.0165, 0.066), (0.0175, 0.056), (0.0145, 0.044), (0.0150, 0.020), (0.0135, 0.0), (0.0150, -0.022), (0.0135, -0.044), (0.0160, -0.058), (0.0095, -0.064)]
    shaft = [(0.0088, -0.064), (0.0080, -0.50), (0.0064, -0.95), (0.0078, -0.955), (0.0078, -0.985)]
    basket = [(0.0085, -0.972), (0.0400, -0.984), (0.0420, -0.988), (0.0090, -0.984)]
    tip = [(0.0055, -0.985), (0.0045, -1.030), (0.0010, -1.050)]
    band = []
    for i in range(13):
        t = 2 * math.pi * i / 13
        q = v3(0.0, 0.030 + 0.045 * math.cos(t), 0.040 - 0.030 * math.sin(t) * 1.0)
        band.append([q + v3(sx * 0.0075, 0, dz * 0.0012) for sx, dz in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    n = len(band)
    v = np.concatenate(band)
    strap = (v, [[i * 4 + q, i * 4 + (q + 1) % 4, ((i + 1) % n) * 4 + (q + 1) % 4, ((i + 1) % n) * 4 + q] for i in range(n) for q in range(4)])
    return joined(turned(grip, 10), turned(shaft, 7), turned(basket, 12), turned(tip, 6), strap)


def straw_hat(p, j):
    c, k = j["head"] + v3(0, 0.128, -0.006), p.get("head", 1.0)
    prof = [(0.0005, 0.098), (0.040, 0.097), (0.066, 0.090), (0.080, 0.074), (0.087, 0.040), (0.0935, 0.008), (0.100, 0.0), (0.135, -0.008), (0.175, -0.018), (0.212, -0.024),
            (0.212, -0.028), (0.170, -0.023), (0.120, -0.011), (0.0905, -0.005), (0.083, 0.030), (0.074, 0.070), (0.0005, 0.086)]
    return body.revolve([(r * k, y * k) for r, y in prof], c, 1.0, 1.16, 34, 0.010)


def book():
    """An open book in its own frame: the spine along y, the pages facing +z; its cover and its block of pages."""
    parts = []
    for s in (1, -1):
        c, n = math.cos(0.22), math.sin(0.22)
        for w, hh, z0, z1 in ((0.130, 0.100, -0.003, 0.003), (0.123, 0.095, 0.003, 0.014)):
            v, f = block((s * w / 2, 0, (z0 + z1) / 2), (w / 2, hh, (z1 - z0) / 2))
            v = np.asarray(v)
            v = np.stack([v[:, 0] * c - v[:, 2] * n * s, v[:, 1], v[:, 0] * n * s + v[:, 2] * c], axis=1)
            parts.append((v, f))
    return joined(*parts)


def page():
    v, f = block((-0.061, 0, 0.0165), (0.060, 0.094, 0.0009))
    c, n = math.cos(0.22), math.sin(0.22)
    v = np.asarray(v)
    return np.stack([v[:, 0] * c + v[:, 2] * n, v[:, 1], -v[:, 0] * n + v[:, 2] * c], axis=1), f
