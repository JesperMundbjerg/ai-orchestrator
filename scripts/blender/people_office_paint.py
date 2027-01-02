# Paints the office people's clothes (scripts/blender/people_office.py), as people_paint.py does the rest:
# each returns the colour round the grey that stands for a part's own, where the second colour goes, a relief
# and the roughness.
import numpy as np

import people_body as body
import people_office_wear as office
from cervid_paint import mix, smoothstep, srgb
from people_paint import PLAIN, RED, SKIN, band, grey, limb, noise, plain, relative, strands, weave


def shirt(P, N, p, j, kind):
    """A T-shirt (`tee`), a `long`-sleeved shirt or a `jacket`: seams, ribs, a badge on the chest in the second colour."""
    h0 = p["h"] / 1.76
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    s, turn, _ = limb(P, j, ("upper", "fore", "hand"))
    arm = np.abs(x) > p["shoulder"] * 1.02
    th = np.arctan2(x, z)
    neck = office.neckline(x, y, z, h0)
    L = np.linalg.norm(j["hand_L"] - j["upper_L"])
    end = office.SLEEVE if kind == "tee" else L - 0.012
    c = grey(P, 1 + 0.045 * noise(P, 0.05, 101))
    h = 0.35 * weave(np.where(arm, turn * 0.05, th * 0.15), np.where(arm, s, y), 0.0026) + 0.7 * noise(P, 0.018, 102)
    hem = (0.925 if kind != "jacket" else 0.895) * h0
    lines = band(y, hem + 0.021, 0.0016, 0.0014) * ~arm + band(s, end - (0.019 if kind == "tee" else 0.040), 0.0016, 0.0014) * arm
    if kind != "jacket":
        rib = 1 - smoothstep(0.0125, 0.0135, neck)
        lines += band(neck, 0.0142, 0.0014, 0.0014)
        h += 1.3 * rib * np.sin(th * 150)
    if kind == "long":
        h += 1.3 * ((s > end - 0.040) & arm) * np.sin(turn * 46)
    rough = 0.82
    if kind == "jacket":
        rough = 0.72
        # The zip's teeth down both edges, a pocket each side and a seam over the shoulders.
        edge = np.abs(x) - office.gape(y, h0)
        front = (z > 0) & ~arm
        teeth = band(edge, 0.0030, 0.0036, 0.0014) * front
        c = mix(c, np.full(3, 0.36), teeth)
        pocket = band(np.abs(x) - 0.128 - 0.25 * (y - 1.00 * h0), 0, 0.0030, 0.0016) * (np.abs(y - 1.005 * h0) < 0.062) * front
        c = mix(c, c * 0.42, pocket)
        lines += band(edge, 0.0160, 0.0014, 0.0014) * front + band(y, 1.395 * h0, 0.0014, 0.0014) * ~arm
        h += 2 * teeth - 2 * pocket
    lines = np.clip(lines, 0, 1)
    bx, by, br = office.BADGE
    if kind == "jacket":
        bx += 0.030
    d = np.hypot(x - bx, y - by * h0)
    badge = smoothstep(br + 0.0006, br - 0.0006, d) * (z > 0)
    c = mix(mix(c, c * 0.74, 0.55 * lines), np.full(3, PLAIN), badge)
    c = mix(c, np.full(3, 0.97), band(d, br - 0.0022, 0.0009, 0.0005) * (z > 0))
    return c, badge, h * (1 - badge) - 2.0 * lines + 2.5 * badge, rough - 0.35 * badge


def trousers(P, N, p, j, _):
    """Chinos: seams down the sides, a fly, slanting pockets in front and two behind, a belt in the second colour."""
    h0 = p["h"] / 1.76
    s, turn, _ = limb(P, j, ("thigh", "shin", "foot"))
    x, y, z = np.abs(P[:, 0]), P[:, 1], P[:, 2]
    c = grey(P, 1 + 0.06 * noise(P, 0.07, 111) + 0.03 * noise(P, 0.006, 112))
    h = 0.5 * np.sin((turn * 0.07 + s) * 2400) + 1.0 * noise(P, 0.022, 113)
    belt = band(y, 1.005 * h0, 0.0165, 0.001)
    lines = band(z + 0.006, 0, 0.0011, 0.0011) * (x > 0.10) * (y < 0.98 * h0)
    lines += band(x - 0.085 - 0.55 * (0.985 * h0 - y), 0, 0.0011, 0.0011) * (z > 0) * (y > 0.885 * h0) * (y < 0.985 * h0)
    lines += band(P[:, 0], 0, 0.0009, 0.0011) * (y > 0.84 * h0) + band(P[:, 0], 0.016, 0.0008, 0.0009) * (z > 0) * (y > 0.90 * h0)
    patch = np.maximum(np.abs(x - 0.083) - 0.036, np.abs(y - 0.920 * h0) - 0.040)
    lines += band(patch, 0, 0.0009, 0.0009) * (z < 0) + band(y, 0.082 * h0, 0.0010, 0.0010)
    lines = np.clip(lines, 0, 1) * (1 - belt)
    buckle = (np.abs(P[:, 0]) < 0.017) * belt * (z > 0)
    c = mix(mix(c, c * 0.66, 0.75 * lines), np.full(3, 0.74), buckle)
    return c, belt * (1 - buckle), (h - 2.4 * lines) * (1 - belt) + 3 * belt, 0.86 - 0.35 * belt - 0.1 * buckle


def skirt(P, N, p, j, _):
    h0 = p["h"] / 1.76
    th = np.arctan2(P[:, 0], P[:, 2])
    y = P[:, 1]
    lines = np.clip(band(y, 0.645 * h0, 0.0009, 0.0009) + band(y, 0.992 * h0, 0.0009, 0.0009), 0, 1)
    c = grey(P, 1 + 0.05 * noise(P, 0.06, 121) + 0.03 * np.sin(th * 9))
    return mix(c, c * 0.72, 0.7 * lines), np.zeros(len(P)), 0.35 * weave(th * 0.18, y, 0.0026) + 0.8 * noise(P, 0.02, 122) - 2 * lines, np.full(len(P), 0.84)


def shoe(P, N, p, j, _):
    """A trainer: a white sole, laces over the tongue, a stitched toe."""
    f = j["foot_L"]
    x, y, z = P[:, 0] - f[0] - 0.006, P[:, 1], P[:, 2]
    c = grey(P, 1 + 0.04 * noise(P, 0.02, 131))
    sole = smoothstep(0.0275, 0.0260, y)
    c = mix(c, np.full(3, 0.95) * (1 - 0.5 * (y < 0.004))[:, None], sole)
    lace = (np.abs(x) < 0.021) * (z > 0.035) * (z < 0.100) * (N[:, 1] > 0.25) * band(np.mod(z, 0.0135), 0.00675, 0.0026, 0.0008)
    c = mix(c, np.full(3, 0.93), lace)
    toe = band(np.hypot(x * 1.15, z - 0.095), 0.050, 0.0009, 0.0009) * (z > 0.10) * (1 - sole)
    c = mix(c, c * 0.6, 0.8 * toe)
    return c, np.zeros(len(P)), 2.5 * lace - 2 * toe + 0.5 * noise(P, 0.006, 132), 0.55 + 0.1 * sole


def hair(P, N, p, j, kind):
    """Strands run the way each style falls."""
    if kind in ("short", "curly"):
        c, _, h, r = strands(P, N, p, j, kind)
        return c, np.zeros(len(P)), h, r
    if kind in ("bun", "mohawk"):
        c, _, h, r = strands(P, N, p, j, "tied")
        return c, np.zeros(len(P)), h, r
    if kind == "spiky":
        c, _, h, r = strands(P, N, p, j, "short")
        return c, np.zeros(len(P)), h, r
    q = (P - j["head"]) / p["head"]
    th = np.arctan2(q[:, 0], q[:, 2] + 0.02)
    fine = noise(np.stack([np.sin(th) * 0.6, P[:, 1] * 0.7, np.cos(th) * 0.6], 1), 0.012, 141, 3)
    st = np.sin(th * 78 + 2.5 * np.sin(q[:, 1] * 26)) * 0.7 + 0.4 * np.sin(th * 131 + 2 * np.sin(q[:, 1] * 19))
    c = grey(P, np.clip(0.80 + 0.09 * st + 0.28 * fine, 0.42, 1.22))
    c = mix(c, c * np.array((1.0, 0.94, 0.86)), 0.5 * np.clip(st, 0, 1))
    return c, np.zeros(len(P)), 1.5 * st + 2.0 * fine, np.full(len(P), 0.56)


def plastic(P, N, p, j, kind):
    """Glasses' frames; headphones, their cups' outsides in the second colour; a knitted hat."""
    q = (P - j["head"]) / p["head"]
    if kind == "specs":
        return grey(P), np.zeros(len(P)), np.zeros(len(P)), np.full(len(P), 0.30)
    if kind == "headphones":
        x = np.abs(q[:, 0])
        cup = (x > 0.1005) & (q[:, 1] < 0.118)
        soft = (x < 0.0930) & (q[:, 1] < 0.118)
        return mix(grey(P, 1 + 0.03 * noise(P, 0.01, 151)), np.full(3, 0.5), soft * 0.5), cup * 1.0, soft * noise(P, 0.004, 152), np.where(soft, 0.85, 0.42)
    th = np.arctan2(q[:, 0], q[:, 2])
    knit = np.sin(th * 66) * np.where(q[:, 1] < 0.160, 1, 0.7) + 0.5 * np.sin(q[:, 1] * 1500 + 1.6 * np.abs(np.sin(th * 33)))
    return grey(P, 1 + 0.07 * knit + 0.05 * noise(P, 0.02, 153)), np.zeros(len(P)), 2.6 * knit, np.full(len(P), 0.94)


def lid(P, N, p, j, _):
    """A closed eye's skin, with lashes along its lower edge."""
    q = (P - j["head"]) / p["head"]
    x0, y0 = body.EYES[0][:2]
    c = mix(np.tile(SKIN, (len(P), 1)), RED, 0.22)
    lash = band(q[:, 1] - y0 + 0.0062 - 9 * (np.abs(q[:, 0]) - x0) ** 2, 0, 0.0010, 0.0006)
    return relative(mix(c, srgb("#2b1813"), 0.85 * lash), SKIN), np.zeros(len(P)), np.zeros(len(P)), np.full(len(P), 0.6)
