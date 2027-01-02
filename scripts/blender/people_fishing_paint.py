# Paints the fishermen's clothes (scripts/blender/people_fishing.py), per texel from where it is on the
# person, in their own colours (the instance's "fixed" colour leaves them as they are). Every painter
# returns what people_paint.py's do: colour (sRGB), the second colour's mask, relief, roughness.
import numpy as np

import people_fishing_wear as wear
from cervid_paint import mix, smoothstep, srgb
from people_paint import band, limb, noise, weave


def base(P, colour, much=0.06, cell=0.06, seed=23):
    return np.tile(srgb(colour), (len(P), 1)) * (1 + much * noise(P, cell, seed) + 0.03 * noise(P, 0.006, seed + 1))[:, None]


def done(c, h, rough):
    return np.clip(c, 0, 1), np.zeros(len(c)), h, np.broadcast_to(rough, len(c)).astype(float)


def arms(P, p, j):
    """Along the sleeve, round it, whether it is the sleeve, and the sleeve's length."""
    s, turn, d = limb(P, j, ("upper", "fore", "hand"))
    L = np.linalg.norm(j["fore_L"] - j["upper_L"]) + np.linalg.norm(j["hand_L"] - j["fore_L"])
    x, y = np.abs(P[:, 0]), P[:, 1]
    return s, turn, x > p["shoulder"] * 0.94 + 0.36 * np.clip(1.40 * wear.tall(p) - y, 0, 0.3), L


def shirt(P, N, p, j, kind):
    h0 = wear.tall(p)
    s, turn, arm, L = arms(P, p, j)
    u, v = np.where(arm, turn * 0.055, np.arctan2(P[:, 0], P[:, 2]) * 0.145), np.where(arm, s, P[:, 1])
    h = 0.30 * weave(u, v, 0.0022) + 0.8 * noise(P, 0.02, 21)
    if kind == "check":
        # Brushed cotton: brick red, cream and a dark line.
        c = base(P, "#93332a")
        for w in (u, v):
            c = mix(c, srgb("#dccdb2"), 0.40 * smoothstep(-0.15, 0.15, np.sin(2 * np.pi * w / 0.052)))
        for w in (u, v):
            c = mix(c, srgb("#2a2420"), 0.55 * band(np.mod(w, 0.052), 0.0130, 0.0017, 0.0012))
    else:
        c = base(P, "#93aebb")
    front = (P[:, 2] > 0) & ~arm
    seam = band(s, L - 0.068, 0.0014, 0.0012) * arm + band(P[:, 0], 0.016, 0.0014, 0.0012) * front * (P[:, 1] < j["neck"][1] - 0.01)
    c = mix(c, c * 0.62, 0.7 * np.clip(seam, 0, 1))
    button = (np.hypot(P[:, 0], np.mod(P[:, 1], 0.082) - 0.04) < 0.0052) & front & (P[:, 1] < j["neck"][1] - 0.02)
    return done(np.where(button[:, None], srgb("#e5dfd0"), c), h - 2.2 * seam + 2 * button, 0.92)


def vest(P, N, p, j, _):
    h0 = wear.tall(p)
    x, y, front = np.abs(P[:, 0]), P[:, 1], P[:, 2] > 0
    c = base(P, "#8f8459", 0.09, 0.05, 31)
    h = 0.5 * weave(np.arctan2(P[:, 0], P[:, 2]) * 0.15, y, 0.0026) + 0.7 * noise(P, 0.018, 33)
    g = wear.gape(y, h0)
    dark, seam = front * band(x, g + 0.002, 0.0065, 0.0010), front * band(x, g + 0.0135, 0.0014, 0.0012)
    hem = band(y, 0.962 * h0, 0.0014, 0.0012) + band(y, 1.345 * h0, 0.0014, 0.0012) * ~front
    light = np.zeros(len(P))
    snap = np.zeros(len(P), dtype=bool)
    for cx, cy, hx, hy, _out in wear.POCKETS:
        near = front & (np.abs(x - cx) < hx + 0.005) & (np.abs(y - cy * h0) < hy + 0.006)
        seam = seam + near * band(y, cy * h0 + 0.30 * hy, 0.0016, 0.0010) * 1.0
        stitch = (band(np.abs(x - cx), hx - 0.006, 0.0005, 0.0006) + band(y, cy * h0 + 0.40 * hy, 0.0005, 0.0006)) * near
        light = np.maximum(light, stitch * (np.sin((y + x) * 1300) > -0.3))
        snap |= near & (np.hypot(x - cx, y - cy * h0 - 0.55 * hy) < 0.0058)
    seam = np.clip(seam + hem, 0, 1)
    c = mix(mix(c, srgb("#4b442e"), 0.88 * dark), c * 0.42, 0.85 * seam)
    c = mix(c, srgb("#cfc59c"), 0.65 * np.clip(light, 0, 1))
    c = np.where(snap[:, None], srgb("#3b3a36"), c)
    # A wool patch with two flies on the left breast.
    patch = (np.hypot((P[:, 0] - 0.092) / 0.027, (y - 1.338 * h0) / 0.018) < 1) & front
    c = np.where(patch[:, None], mix(np.tile(srgb("#e2d9c2"), (len(P), 1)), srgb("#b9ac8c"), 0.5 + 0.5 * noise(P, 0.004, 34)), c)
    for fx, fy, col in ((0.083, 1.341, "#b5402c"), (0.101, 1.334, "#2d5a4a")):
        fly = np.hypot((P[:, 0] - fx) / 0.0085, (y - fy * h0) / 0.0040) < 1
        c = np.where((fly & patch)[:, None], srgb(col), c)
    return done(c, h + 2.0 * dark - 3.0 * seam + 3 * patch * noise(P, 0.003, 35, 1) + 2 * snap, 0.94)


def trousers(P, N, p, j, kind):
    s, turn, d = limb(P, j, ("thigh", "shin", "foot"))
    h0, y = wear.tall(p), P[:, 1]
    dark, light = {"blue": ("#39424f", "#6d7986"), "brown": ("#4a3f31", "#7d6d55")}[kind]
    knee = np.linalg.norm(j["shin_L"] - j["thigh_L"])
    worn = np.clip(0.28 + 0.32 * noise(P, 0.07, 41) + 0.50 * np.exp(-((s - knee) / 0.10) ** 2) * (P[:, 2] > 0.02) + 0.28 * np.exp(-((s - 0.18) / 0.15) ** 2) * (P[:, 2] > 0.03), 0, 1)
    c = mix(np.tile(srgb(dark), (len(P), 1)), srgb(light), worn)
    h = 0.45 * np.sin(2 * np.pi * (turn * 0.06 + s) / 0.0024) + 0.8 * noise(P, 0.014, 42)
    seam = band(y, 0.114 * h0, 0.0014, 0.0012) + band(P[:, 2] + 0.006, 0, 0.0014, 0.0012) * (np.abs(P[:, 0]) > 0.125)
    c = mix(c, c * 0.62, 0.7 * np.clip(seam, 0, 1))
    belt = band(y, 0.999 * h0, 0.0165, 0.0010)
    buckle = (np.abs(P[:, 0]) < 0.021) & (np.abs(y - 0.999 * h0) < 0.0165) & (P[:, 2] > 0)
    c = np.where(buckle[:, None], srgb("#b9b2a0"), mix(c, srgb("#3a2415"), belt))
    h = h + 2 * belt
    mud = np.clip((0.26 * h0 - y) / 0.2, 0, 1) * np.clip(0.45 + 0.9 * noise(P, 0.03, 43), 0, 1)
    return done(mix(c, srgb("#54462f"), 0.45 * mud), h - 2 * seam, 0.93)


def waders(P, N, p, j, _):
    h0, x, y, front = wear.tall(p), np.abs(P[:, 0]), P[:, 1], P[:, 2] > 0
    s, turn, d = limb(P, j, ("thigh", "shin", "foot"))
    c = mix(base(P, "#676c50", 0.08, 0.06, 51), srgb("#4b503e"), 0.9 * smoothstep(0.66 * h0, 0.62 * h0, y))
    h = 0.28 * weave(turn * 0.06 + P[:, 0], y, 0.0022) + 0.8 * noise(P, 0.02, 53)
    knee = np.linalg.norm(j["shin_L"] - j["thigh_L"])
    pad = band(s, knee, 0.10, 0.002) * (P[:, 2] > 0.035)
    c = mix(c, srgb("#3d4134"), 0.75 * pad)
    top = wear.bib(P[:, 0], P[:, 2], h0)
    seam = band(y, top - 0.018, 0.0014, 0.0012) + band(y, 0.655 * h0, 0.0014, 0.0012) + band(P[:, 2], 0, 0.0014, 0.0012) * (x > 0.12) * (y < 0.95 * h0)
    edge = smoothstep(top - 0.0075, top - 0.0065, y)
    belt = band(y, wear.BELT * h0, 0.0175, 0.0010)
    buckle = (x < 0.024) & (np.abs(y - wear.BELT * h0) < 0.0180) & front
    zip_ = band(y, 1.212 * h0, 0.0030, 0.0008) * (x < 0.066) * front * (P[:, 2] > 0.05)
    c = mix(c, c * 0.5, 0.75 * np.clip(seam, 0, 1))
    c = mix(mix(c, srgb("#2b2d28"), np.clip(edge + belt, 0, 1)), srgb("#1b1c1a"), zip_)
    c = np.where(buckle[:, None], srgb("#101113"), c)
    # The straps' clips on the bib.
    clip = (np.abs(x - wear.strap(y, h0)) < 0.0135) & (np.abs(y - top + 0.006) < 0.013) & front
    c = np.where(clip[:, None], srgb("#8f9290"), c)
    wet = smoothstep(0.60 * h0, 0.47 * h0, y + 0.02 * noise(P, 0.05, 54))
    return done(mix(c, c * 0.62, wet), h + 1.4 * pad - 2 * seam - 2 * zip_ + 1.5 * buckle, 0.88 - 0.42 * wet)


def jersey(P, N, p, j, _):
    """Dark blue wool with two light stripes round the chest and the sleeves."""
    h0 = wear.tall(p)
    s, turn, arm, L = arms(P, p, j)
    th, y = np.arctan2(P[:, 0], P[:, 2]), P[:, 1]
    u, v = np.where(arm, turn * 0.060, th * 0.155), np.where(arm, s, y)
    c = base(P, "#2c4363", 0.07, 0.05, 61)
    cream = srgb("#e3dbc6")
    where = np.where(arm, s - 0.155, 1.300 * h0 - y)
    for at, half in ((0.0, 0.0165), (0.050, 0.0085)):
        c = mix(c, cream * (1 + 0.04 * noise(P, 0.02, 62))[:, None], band(where, at, half, 0.0012))
    neck = np.hypot(P[:, 0], P[:, 2] + 0.008) < 0.084
    rib = (arm & (s > L - 0.092)) | (~arm & (y < 0.938 * h0)) | (~arm & neck & (y > j["neck"][1] - 0.014))
    # Knit: small V's in columns; ribs run along the cloth.
    col = u / 0.0066
    knit = np.sin(2 * np.pi * (v / 0.0060 + np.abs(np.mod(col, 1) - 0.5)))
    ribs = np.sin(2 * np.pi * np.where(neck & ~arm, th * 15, u / 0.0095))
    relief = np.where(rib, 1.6 * ribs, 0.75 * knit - 0.9 * band(np.mod(col, 1), 0.0, 0.07, 0.06))
    c = c * (1 + np.where(rib, 0.13 * ribs, 0.07 * knit))[:, None]
    line = np.maximum(band(s, L - 0.092, 0.0010, 0.0014) * arm, band(y, 0.938 * h0, 0.0010, 0.0014) * ~arm)
    return done(mix(c, c * 0.6, 0.6 * line), relief + 1.0 * noise(P, 0.02, 63) - 1.5 * line, 0.96)


def boots(P, N, p, j, kind):
    y, z = P[:, 1], P[:, 2]
    dx = np.minimum(np.abs(P[:, 0] - j["foot_L"][0]), np.abs(P[:, 0] - j["foot_R"][0]))
    sole = smoothstep(0.0245, 0.0225, y)
    if kind == "rubber":
        c, h, rough = base(P, "#3a4a36", 0.05, 0.05, 71), 0.4 * noise(P, 0.02, 72), np.full(len(P), 0.36)
        top = j["foot_L"][1] + 0.27 * wear.tall(p)
        c = mix(c, srgb("#a97c3e"), sole)
        c = mix(c, srgb("#25301f"), band(y, top - 0.012, 0.0105, 0.001))
        seam = band(z, 0.010, 0.0012, 0.0012) * (y > 0.10)
    else:
        c, h, rough = base(P, "#6a4529" if kind == "leather" else "#55574b", 0.10, 0.03, 73), 0.8 * noise(P, 0.008, 74), np.full(len(P), 0.66)
        tongue = (z > 0.018) & (y > 0.068) & (dx < 0.0215)
        c = mix(c, c * 0.66, tongue * 0.8)
        lace = band(np.mod(y + 0.5 * z, 0.0165), 0.008, 0.0021, 0.0008) * tongue
        c = mix(c, srgb("#d2ba8c"), lace)
        h += 2.6 * lace
        c = mix(c, srgb("#211d19"), sole)
        seam = band(z - 0.062, 0.25 * dx, 0.0014, 0.0012) * (y < 0.085) * (y > 0.03)
    c = mix(c, c * 0.55, 0.7 * np.clip(seam, 0, 1))
    mud = np.clip((0.075 - y) / 0.07, 0, 1) * np.clip(0.25 + 0.9 * noise(P, 0.02, 75), 0, 1)
    return done(mix(c, srgb("#5f4f39"), 0.5 * mud), h - 2 * seam, np.clip(rough + 0.3 * mud, 0, 1))


def hat(P, N, p, j, kind):
    q = (P - j["head"]) / p["head"] / 1.045
    th, y = np.arctan2(q[:, 0], q[:, 2] / 1.24), q[:, 1]
    r = np.hypot(q[:, 0], (q[:, 2] - 0.002) / 1.24)
    if kind == "knit":
        # Rust wool, ribbed, with a turned-up cuff.
        c = base(P, "#a8502c", 0.07, 0.03, 81)
        ribs = np.sin(np.arctan2(q[:, 0], q[:, 2]) * 46)
        rows = np.sin(2 * np.pi * y / 0.0058)
        edge = band(y, 0.1595, 0.0012, 0.0016)
        return done(mix(c * (1 + 0.11 * ribs + 0.03 * rows)[:, None], c * 0.5, 0.6 * edge), 1.8 * ribs + 0.5 * rows - 2 * edge, 0.96)
    c = base(P, "#77724f", 0.09, 0.04, 82)
    h = 0.45 * weave(th * 0.1, r + y, 0.0024) + 0.5 * noise(P, 0.015, 83)
    ribbon = band(y, 0.1500, 0.0100, 0.0008) * (r < 0.0935)
    brim = (r > 0.0955) & (y < 0.1290)
    rings = brim * band(np.mod(r, 0.0085), 0.004, 0.0005, 0.0008)
    c = mix(mix(c, srgb("#3a3626"), ribbon), c * 0.72, 0.6 * rings)
    for t, col in ((0.75, "#cf4a30"), (1.10, "#e6c84e"), (-0.85, "#3f749a")):
        fly = np.hypot((th - t) * 0.088 / 0.0095, (y - 0.1510) / 0.0050) < 1
        c = np.where((fly & (ribbon > 0.5))[:, None], srgb(col), c)
    return done(c, h + 1.5 * ribbon - 1.6 * rings, 0.95)
