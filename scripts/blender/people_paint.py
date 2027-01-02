# Paints the people's atlas (scripts/blender/people.py), per texel from where it is on the person: skin,
# hair, cloth, shells and seams. What is painted is how a thing differs from its own plain colour: each
# person's colours (skin, hair, jacket, trousers, skis ...) multiply it when drawn, so one atlas dresses
# everybody. A mask says where a part's second colour goes (brows in the skin, panels in a jacket).
# Every painter returns the colour (sRGB; PLAIN is the part's plain colour), the mask, a relief height
# that becomes the normal map, and the roughness. Deterministic; no photo pixels.
import numpy as np

import people_body as body
import people_wear as wear
from cervid_paint import mix, smoothstep, srgb

# The grey that stands for a part's plain colour: what is redder or lighter than plain has room above it.
PLAIN = 0.80
SKIN = srgb("#d9a283")
RED = srgb("#c4745c")


def linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((np.maximum(c, 0) + 0.055) / 1.055) ** 2.4)


def coded(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 0) ** (1 / 2.4) - 0.055)


def relative(c, base):
    """Colour c as it differs from `base`, round PLAIN."""
    return coded(np.clip(linear(c) / linear(base) * linear(np.array(PLAIN)), 0, 1))


def lattice(ix, iy, iz, seed):
    h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 1274126177) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((h ^ (h >> 16)) & 0xFFFFFFFF) / 4294967295.0


def noise(p, cell, seed=0, octaves=3):
    """Smooth noise in space, -1..1, for points (N, 3)."""
    out, amp, total = np.zeros(len(p)), 1.0, 0.0
    for o in range(octaves):
        q = p / (cell / 2 ** o)
        i = np.floor(q).astype(np.int64)
        f = q - i
        f = f * f * (3 - 2 * f)
        v = 0
        for dx in (0, 1):
            for dy in (0, 1):
                for dz in (0, 1):
                    w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                    v = v + w * lattice(i[:, 0] + dx, i[:, 1] + dy, i[:, 2] + dz, seed + o * 17)
        out += amp * (v * 2 - 1)
        total += amp
        amp *= 0.5
    return out / total


def band(x, at, half, soft):
    return 1 - smoothstep(half, half + soft, np.abs(x - at))


def weave(u, v, pitch):
    return np.sin(2 * np.pi * u / pitch) * np.sin(2 * np.pi * v / pitch)


def plain(c, v):
    return c * np.asarray(v, dtype=float).reshape(-1, 1)


def grey(P, v=1.0):
    return plain(np.full((len(P), 3), PLAIN), np.broadcast_to(v, len(P)))


def ellipse(x, y, cx, cy, rx, ry):
    return (np.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2) - 1) * np.minimum(rx, ry)


def limb(P, j, chain):
    """Where a texel is on the nearer arm or leg: metres along, angle round it, and how near the limb is."""
    best, out, turn = np.full(len(P), 9.0), np.zeros(len(P)), np.zeros(len(P))
    for n in "LR":
        pts, off = [j[f"{b}_{n}"] for b in chain], 0.0
        for a, b in zip(pts, pts[1:]):
            s, th, r = body.along(P[:, 0], P[:, 1], P[:, 2], a, b)
            L = np.linalg.norm(b - a)
            d = np.sqrt(r * r + np.maximum(np.maximum(-s, s - L), 0) ** 2)
            hit = d < best
            best[hit], out[hit], turn[hit] = d[hit], (off + s)[hit], th[hit]
            off += L
    return out, turn, best


def flesh(P):
    """Skin's own soft variation, and its pores."""
    c = mix(np.tile(SKIN, (len(P), 1)), RED, np.clip(0.06 + 0.13 * noise(P, 0.03, 3) + 0.05 * noise(P, 0.11, 6), 0, 1))
    return c * (1 + 0.025 * noise(P, 0.006, 8, 2))[:, None], 0.30 * noise(P, 0.0035, 5, 2)


def face(P, N, p, j, woman):
    """Skin with its reds, lips, lashes and brows (the brows in the mask: they take the hair's colour)."""
    c, h = flesh(P)
    q = (P - j["head"]) / p.get("head", 1.0)
    x, y, z = np.abs(q[:, 0]), q[:, 1], q[:, 2]

    def spot(cx, cy, cz, r):
        return np.exp(-(((x - cx) / r[0]) ** 2 + ((y - cy) / r[1]) ** 2 + ((z - cz) / r[2]) ** 2))

    c = mix(c, RED, np.clip(0.50 * spot(0, 0.054, 0.11, (0.018, 0.014, 0.022)) + 0.50 * spot(0.045, 0.056, 0.07, (0.022, 0.018, 0.03)) + 0.4 * spot(0.082, 0.08, 0, (0.01, 0.03, 0.02)), 0, 0.75))
    if not woman:
        # A shaven jaw.
        c = mix(c, c * srgb("#b7aeb0"), 0.35 * spot(0.03, 0.012, 0.06, (0.05, 0.026, 0.06)) * (y < 0.045))
    # The lips, full in the middle and closing at the corners, with a dip under the nose.
    full = np.clip(1 - (x / 0.0245) ** 2, 0, 1)
    upper = (0.0066 if woman else 0.0052) * full * (1 - 0.22 * np.exp(-(x / 0.0035) ** 2))
    lower = (0.0084 if woman else 0.0072) * full
    kind = p.get("smile", 0.0)
    seam = y - 0.0229 - (7.0 + 8.5 * kind) * x * x
    d = np.where(seam > 0, seam - upper, -seam - lower)
    lips = smoothstep(0.0011, -0.0011, d) * (z > 0.08) * (full > 0)
    c = mix(c, srgb("#b9655b" if woman else "#b0705c"), (0.74 if woman else 0.55) * lips)
    line = np.exp(-((x / 0.025) ** 4 + (seam / 0.0009) ** 2)) * (z > 0.08)
    c = mix(c, srgb("#6b332a"), 0.75 * line)
    c = mix(c, c * 0.66, (0.5 - 0.22 * kind) * spot(0.031, 0.088, 0.09, (0.022, 0.013, 0.03)))
    ring = np.exp(-((np.sqrt(((x - 0.031) / 0.0142) ** 2 + ((y - 0.0838) / 0.0062) ** 2) - 1) / 0.17) ** 2) * (z > 0.07) * np.where(y > 0.0838, 1, 0.4)
    c = mix(c, srgb("#2b1813"), ring * (0.82 if woman else 0.5))
    c = mix(c, srgb("#4a2018"), np.clip(1.1 * spot(0.0062, 0.0462, 0.1045, (0.004, 0.0035, 0.006)), 0, 0.9))
    brow = np.exp(-(((x - 0.031) / 0.0185) ** 4 + ((y - 0.1100 + 9.0 * (x - 0.029) ** 2 - kind * (0.0028 - 0.07 * (x - 0.031))) / ((0.0032 if woman else 0.0046) - 0.0006 * kind)) ** 2)) * (z > 0.06)
    mask = np.clip(brow * (0.85 + 0.25 * noise(P, 0.002, 9, 1)), 0, 1)
    # The scalp darkens into the hair.
    line = wear.hairline((q[:, 0], y, z))
    root = smoothstep(line - 0.004, line + 0.006, y) * np.clip(0.75 + 0.5 * noise(P, 0.0022, 11, 1), 0, 1) * (np.hypot((z + 0.004) / 0.72, y - 0.078) > 0.030)
    mask = np.maximum(mask, root * (not p.get("bald")))
    c = mix(relative(c, SKIN), np.full(3, PLAIN * 0.85), mask)
    return c, mask, h + 1.2 * brow * noise(P, 0.0015, 10, 1), 0.60 - 0.12 * lips


def skin(P, N, p, j, woman):
    """The body's skin: warmer at the joints and shoulders, a navel, a man's chest, toenails."""
    c, h = flesh(P)
    h0 = p["h"] / 1.76

    def near(at, off, r):
        return np.exp(-np.sum(((P - at - body.v3(*off)) / r) ** 2, axis=1))

    warm = np.zeros(len(P))
    for n in "LR":
        f = j[f"foot_{n}"]
        warm += 0.22 * near(j[f"fore_{n}"], (0, 0, -0.03), 0.035) + 0.20 * near(j[f"shin_{n}"], (0, 0, 0.045), 0.045)
        warm += 0.16 * near(j[f"upper_{n}"], (0, 0.05, 0), 0.07) + 0.25 * near(f, (0, -0.07, 0.16), 0.045) + 0.2 * near(f, (0, -0.06, -0.06), 0.04)
    c = mix(c, RED, np.clip(warm, 0, 1))
    navel = np.exp(-((P[:, 0] / 0.006) ** 2 + ((P[:, 1] - 1.06 * h0) / 0.008) ** 2)) * (P[:, 2] > 0)
    c = mix(c, srgb("#7a3f30"), 0.6 * navel)
    if not woman:
        ring = np.exp(-(((np.abs(P[:, 0]) - 0.090) / 0.0115) ** 4 + ((P[:, 1] - 1.298 * h0) / 0.0095) ** 4)) * (P[:, 2] > 0)
        c = mix(c, srgb("#9a5a48"), 0.75 * ring)
        h += 1.5 * ring
    for n in "LR":
        s, f = (1 if n == "L" else -1), j[f"foot_{n}"]
        for x, z in ((-0.024, 0.176), (-0.004, 0.179), (0.011, 0.172), (0.025, 0.163), (0.037, 0.152)):
            nail = np.exp(-(((P[:, 0] - f[0] - (x + 0.004) * s) / (0.0085 if x < -0.02 else 0.0050)) ** 4 + ((P[:, 2] - f[2] - z) / 0.0065) ** 4)) * (P[:, 1] > 0.016)
            c = mix(c, srgb("#efcdb8"), 0.6 * nail)
    return relative(c, SKIN), np.zeros(len(P)), h, np.full(len(P), 0.60)


def hand(P, N, p, j, woman):
    c, h = flesh(P)
    k, d = p["hand"], P - j["hand_L"]
    s = d @ body.v3(np.sin(body.ARM), -np.cos(body.ARM), 0) / k
    palm = d @ body.v3(-np.cos(body.ARM), -np.sin(body.ARM), 0) / k
    near = smoothstep(-0.02, 0.01, s)
    c = mix(c, RED, near * 0.30 * np.clip(band(s, 0.086, 0.006, 0.014) + band(s, 0.128, 0.004, 0.010) + smoothstep(0.15, 0.17, s), 0, 1))
    c = mix(c, srgb("#e8b79d"), 0.35 * near * smoothstep(0.004, 0.014, palm))
    h = h + 0.5 * np.abs(np.sin(s * 900)) * band(s, 0.128, 0.004, 0.006)
    for z, L in ((-0.0305, 0.80), (-0.0103, 0.95), (0.0102, 1.0), (0.0302, 0.92)):
        nail = np.exp(-(((d[:, 2] / k - z) / 0.0052) ** 4 + ((s - 0.084 - 0.077 * L) / 0.0060) ** 4)) * (palm < 0.0268)
        c = mix(c, srgb("#f2cfbd"), 0.65 * nail)
        h += 1.2 * nail
    return relative(c, SKIN), np.zeros(len(P)), h, np.full(len(P), 0.58)


def eye(P, N, p, j, woman):
    q = (P - j["head"]) / p.get("head", 1.0)
    c, r = body.EYES
    x, y, z = np.abs(q[:, 0]) - c[0], q[:, 1] - c[1], q[:, 2] - c[2]
    d = np.where(z > 0, np.sqrt(x * x + y * y) / r, 2)
    iris = 1 - smoothstep(0.50, 0.56, d)
    col = mix(np.tile(srgb("#e9e2d8"), (len(P), 1)), np.full(3, PLAIN), iris)
    col = mix(col, col * 0.45, band(d, 0.52, 0.02, 0.05))
    col = mix(col, srgb("#0a0a0c"), 1 - smoothstep(0.24, 0.29, d))
    glint = np.exp(-(((x - 0.0025) / 0.0016) ** 2 + ((y - 0.0030) / 0.0016) ** 2)) * (z > 0)
    return mix(col, np.ones(3), np.clip(1.4 * glint, 0, 1)), iris, np.zeros(len(P)), np.full(len(P), 0.16)


def strands(P, N, p, j, kind):
    q = (P - j["head"]) / p.get("head", 1.0)
    x, y, z = q[:, 0], q[:, 1], q[:, 2]
    fine = noise(np.stack([P[:, 0] * 7, P[:, 1] * 0.8, P[:, 2] * 7], 1), 0.012, 4, 3)
    mask = np.zeros(len(P))
    if kind == "pony":
        st = 0.7 * np.sin(x * 640 + 2.5 * np.sin(y * 30)) + 0.35 * np.sin(z * 560 + 2 * np.sin(y * 24))
        fine *= 0.4
        # The elastic.
        mask = (np.hypot(x, y - 0.136) < 0.0225) * band(z, -0.120, 0.0062, 0.001)
    elif kind == "tied":
        st = np.sin(np.arctan2(y - 0.135, x + 1e-6) * 120 + 3 * noise(P, 0.03, 2))
        st = np.where(z > -0.02, np.sin(x * 620 + 3 * noise(P, 0.03, 2)) * 0.6 + st * 0.4, st)
    elif kind == "curly":
        st = noise(P, 0.010, 12, 2) * 1.8
    elif kind == "beard":
        st = noise(np.stack([P[:, 0] * 5, P[:, 1] * 1.2, P[:, 2] * 5], 1), 0.010, 14, 2) * 1.6
    else:
        st = np.sin(x * 520 + 130 * z + 4 * noise(P, 0.03, 2)) * np.clip((y - 0.09) / 0.05, 0.2, 1) + 0.5 * np.sin(np.arctan2(x, z) * 120)
    c = grey(P, np.clip(0.78 + 0.08 * st + 0.30 * fine, 0.40, 1.22))
    c = mix(c, c * np.array((1.0, 0.94, 0.86)), 0.5 * np.clip(st, 0, 1))
    return c, mask, 1.6 * st + 2.2 * fine, np.full(len(P), 0.62)


def jersey(P, N, p, j, kind):
    """Sportswear: a fine knit, seams, and the team's second colour down the sides and round the edges."""
    h0 = p["h"] / 1.76
    X, y, z = P[:, 0], P[:, 1], P[:, 2]
    x, th = np.abs(X), np.arctan2(X, z)
    a = np.abs(th)
    h = 0.35 * weave(th * 0.15, y, 0.0026) + 0.7 * noise(P, 0.018, 21)
    c = grey(P, 1 + 0.045 * noise(P, 0.05, 22))
    mask, seam = np.zeros(len(P)), np.zeros(len(P))
    if kind == "singlet":
        low, high = y < 1.30 * h0, y > 1.25 * h0
        arm = wear.opening(x, y, 0.222, 1.365 * h0, 0.066, 0.110 * h0)
        neck = np.where(z > -0.02, wear.opening(X, y, 0, 1.475 * h0, 0.080, 0.105 * h0), wear.opening(X, y, 0, 1.480 * h0, 0.080, 0.056 * h0))
        edge = (1 - smoothstep(0.0115, 0.0125, arm)) * high + (1 - smoothstep(0.0125, 0.0135, neck))
        mask = np.maximum(smoothstep(1.28, 1.34, a) * smoothstep(1.92, 1.86, a) * low, edge)
        seam = (band(a, 1.31, 0.004, 0.006) + band(a, 1.89, 0.004, 0.006)) * low + band(neck, 0.0145, 0.0008, 0.0008) + band(arm, 0.0135, 0.0008, 0.0008) * high + band(y, 0.930 * h0, 0.0008, 0.0008)
    elif kind == "croptop":
        neck = np.where(z > -0.02, wear.opening(X, y, 0, 1.475 * h0, 0.064, 0.112 * h0), wear.opening(X, y, 0, 1.495 * h0, 0.064, 0.062 * h0))
        arm = wear.opening(x, y, 0.196, 1.372 * h0, 0.080 + 0.018 * np.clip(-z / 0.06, 0, 1), 0.110 * h0)
        mask = band(y, 1.211 * h0, 0.0125, 0.0010) + (1 - smoothstep(0.0055, 0.0065, neck)) + (1 - smoothstep(0.0055, 0.0065, arm))
        seam = band(y, 1.226 * h0, 0.0008, 0.0008) + band(neck, 0.0072, 0.0007, 0.0007) + band(arm, 0.0072, 0.0007, 0.0007)
    elif kind == "tights":
        mask = np.maximum(band(y, 1.022 * h0, 0.017, 0.001), smoothstep(1.33, 1.38, a) * smoothstep(1.80, 1.75, a))
        seam = band(y, 1.003 * h0, 0.0008, 0.0008) + band(a, 1.355, 0.004, 0.005) + band(a, 1.775, 0.004, 0.005)
    elif kind == "shorts":
        mask = smoothstep(0.022, 0.018, np.abs(z + 0.004)) * (x > 0.13) * (y < 0.95 * h0)
        waist = band(y, 1.000 * h0, 0.019, 0.001)
        c = plain(c, 1 - 0.10 * waist * (0.5 + 0.5 * np.sin(th * 130)))
        cord = band(x, 0.010 + 0.20 * np.maximum(0.992 * h0 - y, 0), 0.0022, 0.0008) * (y < 0.996 * h0) * (y > 0.930 * h0) * (z > 0.05)
        c = mix(c, np.full(3, 0.97), cord)
        h += 1.6 * waist * np.sin(th * 130) + 3 * cord
        seam = band(y, 0.672 * h0, 0.0009, 0.0009) + band(y, 0.979 * h0, 0.0009, 0.0009) + band(X, 0, 0.0009, 0.0009) * (z > 0) * (y > 0.86 * h0)
    seam = np.clip(seam, 0, 1)
    return mix(c, c * 0.72, 0.75 * seam), np.clip(mask, 0, 1), h - 2.2 * seam, np.full(len(P), 0.80)


def printed(P, N, p, j, _):
    """A number printed on a shirt."""
    return plain(np.full((len(P), 3), 0.94), 1 + 0.03 * noise(P, 0.01, 31)), np.zeros(len(P)), np.zeros(len(P)), np.full(len(P), 0.7)


def jacket(P, N, p, j, down):
    """A ski jacket: taped seams, a zip under its flap, pockets and cuffs; the second colour over the
    shoulders, or a `down` jacket in stitched rolls with the second colour in its collar."""
    h0 = p["h"] / 1.76
    s, turn, d = limb(P, j, ("upper", "fore", "hand"))
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    arm = np.abs(x) > p["shoulder"] * 1.02 + 0.02 * np.clip((1.40 * h0 - y) / 0.1, 0, 1)
    ax, th, front = np.abs(x), np.arctan2(x, z), (z > 0) & ~arm
    L = np.linalg.norm(j["hand_L"] - j["fore_L"]) + np.linalg.norm(j["fore_L"] - j["upper_L"])
    c = grey(P, 1 + 0.05 * noise(P, 0.07, 61) + 0.02 * noise(P, 0.008, 62))
    h = 0.20 * weave(np.where(arm, turn * 0.06, th * 0.15), np.where(arm, s, y), 0.0024) + 1.1 * noise(P, 0.022, 63)
    if down:
        mask = ((y > 1.44 * h0) & ~arm) * 1.0
        roll = np.where(arm, np.abs(np.cos(np.pi * (s - 0.02) / 0.066)), np.abs(np.cos(np.pi * (y - 0.85 * h0) / 0.082)))
        stitch = (1 - smoothstep(0.05, 0.13, roll)) * (y < 1.45 * h0)
        # Down puckers along every seam.
        h += 2.6 * np.exp(-(roll / 0.42) ** 2) * np.sin(np.where(arm, turn * 0.07, th * 0.16) * 420 + 3 * noise(P, 0.02, 64)) - 2.5 * stitch
        lines, rough = 0.75 * stitch, 0.42
        zip_ = band(x, 0.0, 0.0042, 0.0008) * front
        teeth = 0.5 + 0.5 * np.sin(y * 1500)
        c = mix(c, np.full(3, 0.20) + 0.25 * teeth[:, None], zip_)
        h += 2 * zip_ * teeth
    else:
        yoke, top = 1.325 * h0 + 0.030 * np.cos(th * 2), s + 0.012 * np.cos(turn)
        mask = np.where(arm, smoothstep(0.155, 0.150, top), smoothstep(yoke - 0.002, yoke + 0.002, y))
        lines, rough = np.where(arm, band(top, 0.1525, 0.0011, 0.0012), band(y, yoke, 0.0011, 0.0012)), 0.60
        lines = np.maximum(lines, band(np.abs(th), 1.57, 0.006, 0.006) * ~arm * (y < 1.25 * h0) * 0.7)
        lines = np.maximum(lines, np.maximum(band(x, -0.0135, 0.0010, 0.001), band(x, 0.0255, 0.0010, 0.001)) * front * (y > 0.87 * h0))
    pocket = band(ax - 0.105 - 0.28 * (y - 0.98 * h0), 0, 0.0030, 0.0008) * (np.abs(y - 0.985 * h0) < 0.072) * front
    chest = band(x - 0.085, 0.10 * (y - 1.25 * h0), 0.0030, 0.0008) * (np.abs(y - 1.240 * h0) < 0.055) * front
    dark = np.clip(pocket + chest, 0, 1)
    c = mix(c, np.full(3, 0.13), 0.9 * dark)
    if not down:
        badge = (np.maximum(np.abs(x + 0.082) / 0.022, np.abs(y - 1.262 * h0) / 0.0075) < 1) & front
        c, mask = np.where(badge[:, None], 0.93, c), np.where(badge, 0, mask)
    lines = np.maximum(lines, np.maximum(band(s, L - 0.064, 0.0010, 0.001) * arm, band(y, 0.896 * h0, 0.0010, 0.001) * ~arm))
    c = plain(c, 1 - 0.16 * band(s, L - 0.050, 0.0115, 0.001) * arm)
    return mix(c, c * 0.52, 0.72 * lines), np.clip(mask, 0, 1), h - 2.0 * dark - 2.6 * lines, np.full(len(P), rough)


def pants(P, N, p, j, _):
    s, turn, d = limb(P, j, ("thigh", "shin", "foot"))
    h0 = p["h"] / 1.76
    x, y, z = np.abs(P[:, 0]), P[:, 1], P[:, 2]
    c = grey(P, 1 + 0.05 * noise(P, 0.08, 41) + 0.02 * noise(P, 0.008, 42))
    h = 0.20 * weave(turn * 0.08, s, 0.0024) + 1.2 * noise(P, 0.022, 43)
    knee = np.linalg.norm(j["shin_L"] - j["thigh_L"])
    lines = np.maximum(band(np.abs(s - knee), 0.105, 0.0011, 0.0011) * (z > 0.045), band(y, 0.185 * h0, 0.001, 0.001))
    # Dark vents down the sides.
    vent = band(np.abs(z + 0.012), 0, 0.0030, 0.0008) * (x > 0.13) * (np.abs(y - 0.76 * h0) < 0.10)
    c = mix(c, np.full(3, 0.13), 0.9 * vent)
    c = plain(c, 1 - 0.05 * (np.abs(s - knee) < 0.105) * (z > 0.045))
    c = mix(c, c * 0.52, 0.72 * lines)
    # Damp, and a little snow, at the bottoms.
    wet = np.clip((0.34 * h0 - y) / 0.25, 0, 1) * np.clip(noise(P, 0.03, 44) + 0.1, 0, 1)
    snow = 0.55 * np.clip((0.235 * h0 - y) / 0.06, 0, 1) * (noise(P, 0.014, 45) > 0.22)
    return mix(plain(c, 1 - 0.15 * wet), np.ones(3), snow), np.zeros(len(P)), h - 2.6 * lines - 2 * vent, np.full(len(P), 0.70)


def boot(P, N, p, j, _):
    f = j["foot_L"]
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    c = grey(P, 1 + 0.03 * noise(P, 0.03, 71))
    t = (y - f[1]) / 0.245
    zz = z - f[2] - 0.052 * t
    # The sole black, the cuff in the second colour, the buckles bare metal.
    c = mix(c, np.full(3, 0.14), smoothstep(0.0235, 0.0215, y))
    mask = (y > f[1] + 0.030 + 0.25 * zz) & (np.hypot(x - f[0] - 0.004, zz + 0.002) > 0.0615 + 0.009 * t)
    metal = np.zeros(len(P), dtype=bool)
    for by, bz in ((0.088, 0.118), (0.118, 0.078)):
        metal |= (np.abs(y + 0.55 * (z - bz) - by) < 0.0095) & (np.abs(z - bz) < 0.016) & (N[:, 1] > 0.1) & (x > f[0] - 0.02)
    for dy in (0.085, 0.165):
        metal |= (np.abs(y - f[1] - dy) < 0.0112) & (z > f[2] + 0.052 * (dy / 0.245) + 0.052)
    c = mix(c, np.full(3, 0.76), metal * 1.0)
    return c, (mask & ~metal) * 1.0, 0.3 * noise(P, 0.02, 72) + metal, 0.34 - 0.08 * metal


def glove(P, N, p, j, _):
    k, d = p["hand"], P - j["hand_L"]
    s = d @ body.v3(np.sin(body.ARM), -np.cos(body.ARM), 0) / k
    palm = d @ body.v3(-np.cos(body.ARM), -np.sin(body.ARM), 0) / k
    c = grey(P, 1 + 0.08 * noise(P, 0.012, 75))
    c = mix(c, c * 0.62, smoothstep(0.004, 0.010, palm) * (s > 0.0))
    line = np.clip(band(s, -0.014, 0.0030, 0.001) + band(s, 0.060, 0.0010, 0.001) + band(s, 0.072, 0.0010, 0.001) + band(s, 0.130, 0.0010, 0.001) * (palm < 0.01), 0, 1)
    mask = (s < -0.018) | ((np.abs(s - 0.066) < 0.006) & (palm < 0.0))
    return mix(c, c * 0.45, 0.8 * line), mask * 1.0, 1.4 * noise(P, 0.008, 76) - 2.2 * line, np.full(len(P), 0.66)


def hat(P, N, p, j, kind):
    q = (P - j["head"]) / p.get("head", 1.0)
    x, y, z = q[:, 0], q[:, 1], q[:, 2]
    th = np.arctan2(x, z)
    if kind == "helmet":
        line = wear.helmet_line(x, y, z)
        soft = smoothstep(line + 0.001, line - 0.001, y)
        c = mix(grey(P, 1 + 0.02 * noise(P, 0.02, 81)), plain(np.full((len(P), 3), 0.15), 1 + 0.2 * noise(P, 0.006, 82)), soft)
        hole = np.zeros(len(P), dtype=bool)
        for zc in (-0.055, -0.010, 0.035):
            hole |= (np.hypot((np.abs(x) - 0.030) / 0.0078, (z - zc) / 0.0175) < 1) & (y > 0.18)
        c = mix(c, np.full(3, 0.08), hole * 1.0)
        return c, np.clip(band(y, line + 0.006, 0.0062, 0.0008) - hole, 0, 1), 1.2 * soft * noise(P, 0.006, 83), 0.30 + 0.5 * soft
    if kind in ("cap", "visor"):
        c = grey(P, 1 + 0.05 * noise(P, 0.03, 83))
        bill = (((x / 0.099) ** 2 + ((z + 0.006) / 0.124) ** 2) > 1.0) & (y < 0.146) & (z > 0.03)
        panel = band(np.mod(th + np.pi / 6, np.pi / 3), np.pi / 6, 0.010, 0.010) * ~bill
        stitch = bill * band(np.mod(np.hypot(x, z - 0.03), 0.010), 0.005, 0.0004, 0.0007)
        return mix(c, c * 0.72, 0.7 * panel), bill * 1.0, 0.4 * weave(th * 0.09, y, 0.0024) - 2 * panel - 1.5 * stitch, np.full(len(P), 0.86)
    # Straw, plaited in rings; its band in the second colour.
    r = np.hypot(x, z)
    ring, plait = np.sin(2 * np.pi * (r + y) / 0.0085), np.sin(th * 130 + np.pi * np.floor((r + y) / 0.0085))
    c = plain(np.tile(srgb("#dcc088"), (len(P), 1)), 1 + 0.10 * ring * plait + 0.08 * noise(P, 0.03, 85))
    ribbon = band(y, 0.1465, 0.0110, 0.001) * (r < 0.118)
    return np.clip(mix(c, np.full(3, PLAIN), ribbon), 0, 1), ribbon, (1.5 * ring + 1.5 * plait) * (1 - ribbon), np.full(len(P), 0.9)


def lens(P, N, p, j, kind):
    """Glasses: the frame (and a goggle's strap) in the first colour, a goggle's mirror in the second; glass shines."""
    q = (P - j["head"]) / p.get("head", 1.0)
    x, y, z = np.abs(q[:, 0]), q[:, 1], q[:, 2]
    if kind == "sun":
        glass = (ellipse(x, y, 0.0335, 0.0840, 0.0285, 0.0190) < -0.0012) & (z > 0.07)
        c = mix(grey(P), np.full(3, 0.10) + 0.10 * np.clip((y - 0.07) / 0.03, 0, 1)[:, None], glass * 1.0)
        return c, np.zeros(len(P)), np.zeros(len(P)), np.where(glass, 0.08, 0.35)
    outline = np.minimum(ellipse(x, y, 0.030, 0.0925, 0.0530, 0.0385), np.maximum(np.abs(y - 0.0960) - 0.0340, x - 0.045))
    outline = np.maximum(outline, -ellipse(x, y, 0, 0.0480, 0.0210, 0.0240))
    glass = (outline < -0.0062) & (z > 0.1280 - 5.0 * x * x)
    strap = z < 0.066
    # The mirror is brighter towards its top, where it holds the sky.
    c = mix(grey(P, 1 + 0.05 * noise(P, 0.01, 86)), (0.48 + 0.48 * np.clip((y - 0.062) / 0.062, 0, 1) ** 1.5)[:, None] * np.ones(3), glass * 1.0)
    c = mix(c, np.full(3, 0.92), strap * band(y, np.interp(z, (-0.12, 0.05), (0.1320, 0.1020)), 0.0055, 0.0008))
    return c, glass * 1.0, strap * 0.6 * np.sin(y * 2200), np.where(glass, 0.07, 0.62)


def gear(P, N, p, j, kind):
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    none = np.zeros(len(P))
    if kind == "ski":
        u = x - j["foot_L"][0] - 0.004
        t = y - np.where(z > 0.72, 0.085 * (np.maximum(0, z - 0.72) / 0.24) ** 2, 0)
        low, bind, wave = t < -0.046, t > -0.0385, 0.030 * np.sin(z * 4.2 + 0.6)
        # The top sheet: a slanting blade of the second colour and a fine light line; a black base with steel edges.
        blade = smoothstep(-0.0008, 0.0008, u - wave) * (z > -0.55)
        c = mix(grey(P, 1 + 0.02 * noise(P, 0.05, 91)), np.full(3, 0.95), band(u, wave - 0.006, 0.0016, 0.0006) * ~bind)
        c = mix(c, np.full(3, 0.13), low * 1.0)
        c = mix(c, np.full(3, 0.72), 0.8 * band(t, -0.0505, 0.0012, 0.0006) * (N[:, 1] < 0.5))
        c = mix(c, np.full(3, 0.17) + 0.05 * (np.sin(z * 260) > 0.6)[:, None], bind * 1.0)
        steel = bind & (((np.abs(z - 0.212) < 0.027) & (t > 0.004)) | ((z < -0.132) & (t > 0.022)))
        return mix(c, np.full(3, 0.70), steel * 1.0), blade * ~bind * ~low, none, np.where(bind, 0.45, 0.26)
    if kind == "pole":
        grip = y > -0.066
        c = mix(grey(P), np.full(3, 0.14), (grip | ((y < -0.955) & (y > -0.992))) * 1.0)
        c = mix(c, np.full(3, 0.74), (y < -0.992) * 1.0)
        rings = band(np.mod(y, 0.30), 0.15, 0.032, 0.001) * ~grip * (y > -0.95)
        return c, rings, grip * np.sin(y * 700) * (np.hypot(x, z) < 0.019), np.where(grip, 0.8, 0.35)
    if kind == "book":
        cover = z - np.abs(x) * np.tan(0.22) < 0.0030
        lines = (np.mod(y, 0.0095) < 0.0035) & (np.abs(np.abs(x) - 0.064) < 0.048) & (np.abs(y) < 0.078) & (N[:, 2] > 0.5)
        words = noise(np.stack([x, np.floor(y / 0.0095) * 0.05, none], 1), 0.006, 93, 1) > -0.35
        c = mix(np.tile(srgb("#efe8d6"), (len(P), 1)), np.full(3, 0.42), 0.75 * (lines & words))
        return mix(c, np.full(3, PLAIN), cover * 1.0), cover * 1.0, none, np.full(len(P), 0.85)
    return np.tile(srgb("#efe8d6"), (len(P), 1)), none, none, np.full(len(P), 0.85)
