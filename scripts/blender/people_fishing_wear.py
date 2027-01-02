# The fishermen's clothes as shapes (scripts/blender/people_fishing.py), cut from the shared body
# (people_wear.py, people_body.py) so cloth lies on whoever wears it: a shirt, a fishing vest with
# pockets, trousers, chest waders on their straps, a knitted jersey, leather and rubber boots.
# Same coordinates: facing +Z, Y up, left is +X, metres, arms 40 degrees out.
import numpy as np

import people_body as body
import people_wear as wear
from cervid_sdf import Cone, Ell, smax, smin
from people_body import Shape, box, folds, v3
from people_wear import Field, opening, side

# Each of the vest's pockets: middle (x, y), half its width and height, how far it stands out. Painted with the same numbers.
POCKETS = ((0.094, 1.050, 0.052, 0.064, 0.019), (0.086, 1.235, 0.040, 0.044, 0.014))
BELT = 1.045


def tall(p):
    return p["h"] / 1.76


def body_under(p, j, g, belly=True):
    """The dressed body, `g` metres out from the skin: the bare one, rounded off as cloth rounds it, and the belly."""
    under, soft = wear.under_cloth(p, j), Shape(body.torso({**p, "bust": p["bust"] * 0.6}, j, g - 0.008)) if belly else None

    def sample(x, y, z):
        f = under.sample(x, y, z) - g
        return smin(f, soft.sample(x, y, z), 0.03) if soft else f

    return sample


def roomy_arms(p, j, r):
    out = []
    for n in "LR":
        s = side(n)
        u, e, w = j[f"upper_{n}"], j[f"fore_{n}"], j[f"hand_{n}"]
        a = (w - u) / np.linalg.norm(w - u)
        out += [Cone(u + v3(-0.020 * s, -0.016, 0) + a * 0.05, e, 0.051 * r, 0.048 * r, 0.03), Cone(e, w - a * 0.034, 0.050 * r, 0.038 * r, 0.02)]
    return Shape(out)


def sleeved(p, j, seed, g, r, hem, ends, soft=1.0):
    """A long-sleeved garment: cloth gathers at the elbows, over the cuffs and round the waist."""
    h, trunk, arms = tall(p), body_under(p, j, g), roomy_arms(p, j, r)
    hips = Shape([Ell((0, 0.955 * h, -0.004), (p["hips"] + 0.014 + g, 0.125 * h, 0.122 + 0.4 * p["belly"] + g * 0.5), 0.05)])

    def sample(x, y, z):
        f = smin(smin(trunk(x, y, z), arms.sample(x, y, z), 0.024), hips.sample(x, y, z), 0.04)
        for i, n in enumerate("LR"):
            s = side(n)
            u, e, w = j[f"upper_{n}"], j[f"fore_{n}"], j[f"hand_{n}"]
            L, W = np.linalg.norm(e - u), np.linalg.norm(w - u)
            own = x * s > 0.10
            q = folds(f, x, y, z, u, w, L, 0.075, 0.044, 0.0095 * soft, seed + i * 2.1, 0.12)
            q = folds(q, x, y, z, u, w, W - 0.095, 0.036, 0.027, 0.0075 * soft, seed + i * 1.3 + 4, 0.12)
            q = folds(q, x, y, z, u, w, 0.075, 0.055, 0.050, 0.0060 * soft, seed + i + 8, 0.12)
            t, _, _ = body.along(x, y, z, u, w)
            # The cuff, a little snugger, and the sleeve's end.
            q = np.maximum(q + 0.0035 * smooth(t, W - 0.072, W - 0.064), t - (W - ends))
            f = np.where(own, q, f)
        th = np.arctan2(x, z)
        mid = (np.abs(x) < p["shoulder"]) * 1.0
        f = f - soft * mid * 0.0055 * np.exp(-((y - 1.03 * h) / 0.11) ** 2) * np.sin(th * 8 + 2.3 * np.sin(y * 20 + seed))
        f = f - soft * mid * 0.0035 * np.exp(-((y - 1.33 * h) / 0.07) ** 2) * np.sin(38 * (y + 0.6 * np.abs(x)) + seed)
        return np.maximum(f, hem * h + 0.004 * np.sin(th * 5 + seed) - y)

    return sample


def smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def bounds(p, low, high=1.56, arms=True):
    h = tall(p)
    x = 0.64 if arms else 0.26
    return (-x, low * h, -0.22), (x, high * h, 0.26)


def shirt(p, j, seed, hem=0.985):
    """A cotton shirt with a turned-down collar."""
    h, c = tall(p), j["neck"]
    base = sleeved(p, j, seed, 0.0095, 1.0, hem, 0.022)
    stand = Shape([Cone(c + v3(0, -0.035, -0.006), c + v3(0, 0.026, 0.006), 0.079, 0.069, 0.0)])

    def sample(x, y, z):
        f = base(x, y, z)
        # The collar leans out over its own stand, and its points lie on the chest.
        r = np.sqrt(x * x + ((z + 0.010 - 0.20 * (y - c[1])) / 1.02) ** 2)
        lean = 0.0735 - 0.34 * (y - c[1])
        drop = -0.012 - 0.030 * smooth(z, 0.02, 0.07) * smooth(np.abs(x), 0.0, 0.05)
        leaf = np.maximum(np.maximum(np.abs(r - lean) - 0.0042, y - c[1] - 0.030), c[1] + drop - y)
        leaf = np.maximum(leaf, np.where(z > 0, 0.010 + 0.42 * (c[1] + 0.030 - y) - np.abs(x), -1))
        f = smin(f, np.maximum(stand.sample(x, y, z), y - c[1] - 0.026), 0.006)
        f = np.where(y > 1.40 * h, np.maximum(f, 0.0605 - np.sqrt(x * x + (z + 0.010 - 0.20 * (y - c[1])) ** 2)), f)
        return np.minimum(f, leaf)

    return Field(sample, *bounds(p, hem - 0.02))


def jersey(p, j, seed):
    """A heavy knitted jersey: round ribbed neck, ribbed cuffs and hem."""
    h, c = tall(p), j["neck"]
    base = sleeved(p, j, seed, 0.0105, 1.03, 0.885, 0.026, 1.1)
    stand = Shape([Cone(c + v3(0, -0.050, -0.010), c + v3(0, 0.004, 0.002), 0.090, 0.0745, 0.0)])

    def sample(x, y, z):
        f = base(x, y, z)
        # It hangs clear of the trousers at the hem.
        f = f - 0.014 * smooth(y, 1.00 * h, 0.92 * h) * (np.abs(x) < 0.24)
        # Closed up to its collar, all the way round.
        f = smin(f, np.maximum(stand.sample(x, y, z), y - c[1] - 0.004), 0.012)
        r = np.sqrt(x * x + ((z + 0.008 - 0.22 * (y - c[1])) / 1.03) ** 2)
        ring = np.sqrt((r - 0.0715) ** 2 * 1.3 + ((y - c[1] - 0.006) / 1.7) ** 2) - 0.0088
        f = np.where(y > 1.40 * h, np.maximum(f, 0.066 - r), f)
        return smin(f, ring, 0.005)

    return Field(sample, *bounds(p, 0.86))


def armhole(x, y, z, p):
    h = tall(p)
    return np.minimum(opening(np.abs(x), y, p["shoulder"] + 0.014, 1.372 * h, 0.050, 0.112 * h), p["shoulder"] - 0.002 - np.abs(x) + 0.5 * np.maximum(1.22 * h - y, 0))


def gape(y, h):
    """How far the open vest's edges stand from the middle."""
    return 0.014 + 0.046 * np.clip((y - 1.18 * h) / (0.25 * h), 0, 1) ** 1.4 + 0.024 * np.clip((1.06 * h - y) / (0.12 * h), 0, 1)


def vest(p, j, seed):
    """A fishing vest over the shirt: open in front, no sleeves, four pockets with flaps, a yoke at the back."""
    h = tall(p)
    under = body_under(p, j, 0.0210)

    def sample(x, y, z):
        th = np.arctan2(x, z)
        f = under(x, y, z) - 0.010 * smooth(y, 1.12 * h, 0.97 * h)
        f = f - 0.0035 * np.sin(th * 7 + 2 * np.sin(y * 17 + seed)) * (y < 1.3 * h)
        ax = np.abs(x)
        skin = f
        for cx, cy, hx, hy, out in POCKETS:
            q = np.maximum(np.abs(ax - cx) - hx, np.abs(y - cy * h) - hy)
            # Full at the bottom, flat at the top, under its flap.
            full = out * (0.55 + 0.45 * smooth(y, (cy * h) + hy, (cy * h) - 0.3 * hy))
            bag = smax(skin - full, q, 0.010)
            lid = np.maximum(np.abs(ax - cx) - hx - 0.003, np.abs(y - cy * h - 0.66 * hy) - 0.36 * hy)
            flap = smax(skin - full - 0.0045, lid, 0.004)
            f = np.where(z > 0.01, np.minimum(f, np.minimum(bag, flap)), f)
        f = np.maximum(f, np.where(z > 0, gape(y, h) - ax, -1))
        # Cut at the arms, the neck and the hem.
        f = np.maximum(f, -np.minimum(armhole(x, y, z, p), 1))
        f = np.maximum(f, ax - p["shoulder"] - 0.004 + 0.0 * y)
        f = np.where(y > 1.36 * h, np.maximum(f, 0.086 - np.sqrt(x * x + (z + 0.012) ** 2)), f)
        return np.maximum(f, 0.950 * h + 0.004 * np.sin(th * 4 + seed) - y)

    return Field(sample, *bounds(p, 0.93, 1.52, False))


def trousers(p, j, seed, hem=0.088, room=1.0, drawn=0.0):
    """Cotton trousers, worn in at the knees and broken over the boots."""
    h = tall(p)
    under, loose = wear.under_cloth(p, j), Shape(body.trousers(p, j, seed, room, 0.1).prims)

    def sample(x, y, z):
        f = smin(under.sample(x, y, z) - 0.009, loose.sample(x, y, z), 0.02)
        for i, n in enumerate("LR"):
            a, k, t = j[f"thigh_{n}"], j[f"shin_{n}"], j[f"foot_{n}"]
            L = np.linalg.norm(k - a)
            g = folds(f, x, y, z, a, t, L - 0.01, 0.085, 0.050, 0.0100, seed + i * 1.9, 0.15)
            g = folds(g, x, y, z, a, t, L + 0.31, 0.070, 0.036, 0.0125, seed + i * 2.7 + 3, 0.15)
            g = folds(g, x, y, z, a, t, 0.06, 0.065, 0.055, 0.0085, seed + i * 1.1 + 7, 0.15)
            f = np.where(x * side(n) > 0, g, f)
        f = f + drawn * smooth(y, (hem + 0.09) * h, (hem + 0.03) * h)
        f = np.maximum(f, np.where(y < 0.845 * h, 0.004 - np.abs(x), -1))
        f = np.maximum(f, np.abs(x) - 0.27)
        return np.maximum(np.maximum(f, hem * h - y), y - 1.02 * h)

    return Field(sample, *bounds(p, hem - 0.02, 1.04, False))


def strap(y, h):
    """How far from the middle the waders' straps run, at a height: closer together towards the neck."""
    return 0.092 - 0.030 * np.clip((y - 1.22 * h) / (0.24 * h), 0, 1)


def bib(x, z, h):
    """The waders' top edge: high on the chest, low at the sides and the back."""
    return 1.315 * h - 0.125 * smooth(np.abs(x), 0.080, 0.142) - 0.060 * smooth(-z, -0.01, 0.07)


def waders(p, j, seed, over):
    """Chest waders over the shirt `over`: a bib held up by two straps, drawn in by a belt, roomy legs with feet of their own."""
    h = tall(p)
    trunk, legs = body_under(p, j, 0.0185), trousers(p, j, seed, 0.086, 1.17)

    def sample(x, y, z):
        th = np.arctan2(x, z)
        ax = np.abs(x)
        f = trunk(x, y, z) - 0.007 * smooth(y, 1.02 * h, 1.10 * h) * smooth(y, 1.19 * h, 1.12 * h)
        f = f - 0.0050 * np.sin(th * 6 + 2.4 * np.sin(y * 19 + seed)) * smooth(y, 0.95 * h, 1.10 * h)
        f = f + 0.0065 * np.exp(-((y - BELT * h) / 0.022) ** 2)
        f = np.maximum(np.maximum(f, ax - 0.20), y - bib(x, z, h))
        f = smin(np.maximum(f, 0.93 * h - y), legs.sample(x, y, z), 0.035)
        pocket = smax(trunk(x, y, z) - 0.0215, np.maximum(ax - 0.074, np.abs(y - 1.180 * h) - 0.050), 0.008)
        f = np.where(z > 0.02, np.minimum(f, pocket), f)
        # The belt stands a little proud of them.
        belt = np.maximum(f - 0.0040, np.abs(y - BELT * h) - 0.0175)
        f = np.minimum(f, np.maximum(belt, ax - 0.20))
        high = y > 1.15 * h
        if high.any():
            s = np.maximum(over.sample(x[high], y[high], z[high]) - 0.0048, np.abs(ax[high] - strap(y[high], h)) - 0.0165)
            f[high] = np.minimum(f[high], np.maximum(s, y[high] - 1.50 * h))
        return f

    return Field(sample, *bounds(p, 0.06, 1.53, False))


def boots(p, j, rubber):
    """A pair of boots as one shape: laced leather, or rubber ones to under the knee."""
    pair = body.boots(p, j, rubber)
    h = tall(p)
    return Field(lambda x, y, z: np.where(x > 0, pair[0].sample(x, y, z), pair[1].sample(x, y, z)), (-0.20, -0.008, -0.12), (0.20, (0.40 if rubber else 0.20) * h, 0.21))
