# The joiner's station (scripts/blender/craft.py): a workbench with a front vice, a shelf of planks, tools and shavings; and
# what is made on it, from boards: a crew member's chair or stool, a lead's table. Its seat or top lies face down while the
# legs go in one by one, the rest of them beside it; then it stands finished and oiled.
import math

import numpy as np

from craft_build import WHITE, srgb

TOP = 0.87  # the bench's top
OILED, RAW = srgb("#efc89a"), WHITE
STEEL = srgb("#e8eaee")


def station(b, lead):
    hw = 1.0 if lead else 0.7
    wide = hw * 2 - 0.1
    for i in range(3):
        b.bar((wide, 0.06, 0.153), (0, 0.84, -0.222 + i * 0.1555), tile="wornwood", chamfer=0.003)
    # The well at the back, where tools lie, and its rail.
    b.bar((wide, 0.02, 0.12), (0, 0.82, 0.215), tile="wood", tint=srgb("#d8c4aa"))
    b.bar((wide, 0.085, 0.026), (0, 0.8275, 0.287), tile="wornwood")
    for sx in (-1, 1):
        b.bar((0.03, 0.06, 0.12), (sx * (wide / 2 - 0.015), 0.84, 0.215), tile="wornwood", small=True)
        for sz in (-1, 1):
            b.bar((0.085, 0.81, 0.075), (sx * (hw - 0.14), 0.405, sz * 0.23), tile="wood", chamfer=0.006)
        b.bar((0.05, 0.08, 0.4), (sx * (hw - 0.14), 0.16, 0), tile="wood")
        b.bar((0.05, 0.08, 0.4), (sx * (hw - 0.14), 0.75, 0), tile="wood")
    for sz in (-1, 1):
        b.bar((wide - 0.3, 0.09, 0.035), (0, 0.16, sz * 0.23), tile="wood")
    for i in range(3):
        b.bar((wide - 0.27, 0.018, 0.13), (0, 0.21, -0.15 + i * 0.15), tile="palewood", tint=srgb("#e6d6c2"))
    # Planks waiting on the shelf, no two alike.
    for i, (w, h, d, x, y, z, r) in enumerate(((wide - 0.42, 0.028, 0.15, 0, 0.234, -0.1, 0.02), (wide - 0.52, 0.028, 0.12, 0.05, 0.262, -0.09, -0.04), (wide - 0.6, 0.022, 0.1, -0.06, 0.287, -0.1, 0.05), (wide - 0.5, 0.05, 0.05, 0.02, 0.245, 0.1, -0.03))):
        b.bar((w, h, d), (x, y, z), y=r, tile=("palewood", "wood", "palewood", "darkwood")[i])
    vice(b, -(hw - 0.2))
    # A board in the vice, half sawn through, and its end.
    x = -(hw - 0.3)
    b.bar((0.4, 0.024, 0.1), (x, 0.888, -0.2), tile="palewood")
    b.bar((0.0025, 0.0265, 0.06), (x - 0.09, 0.8885, -0.222), tile="iron", end="iron", small=True, tint=srgb("#5a4a3c"))
    x = 0.55 if not lead else 0.83
    plane(b, x - 0.02, TOP, -0.12)
    chisels(b, x - 0.03, 0.02)
    if not b.far:
        # A try square, a pencil, a glue pot, a mallet in the well.
        b.bar((0.1, 0.012, 0.022), (x - 0.02, 0.876, -0.255), y=0.3, tile="darkwood")
        b.bar((0.018, 0.003, 0.15), (x + 0.022, 0.8725, -0.19), y=0.3, tile="steel", end=None)
        b.tube([(x - 0.13, 0.874, -0.26), (x - 0.05, 0.874, -0.285)], 0.004, 5, "plain", srgb("#e5b23a"), caps=True)
        b.lathe([(0.03, 0), (0.031, 0.07), (0.012, 0.085), (0.008, 0.105), (0, 0.108)], 9, "plain", srgb("#e9e2cf"), (-0.12, 0.83, 0.215))
        b.tube([(0.02, 0.845, 0.215), (0.2, 0.845, 0.205)], 0.012, 6, "wood", caps=True)
        b.bar((0.07, 0.07, 0.1), (0.23, 0.866, 0.204), tile="darkwood", chamfer=0.008)
    shavings(b, hw)


def vice(b, x):
    b.bar((0.2, 0.17, 0.035), (x, 0.775, -0.3275), tile="wornwood", chamfer=0.006)
    b.bar((0.2, 0.17, 0.03), (x, 0.775, -0.284), tile="darkwood")
    keep = b.m
    from craft_build import turn
    b.m = keep @ turn(x=-math.pi / 2, at=(x, 0.755, -0.345))
    b.lathe([(0.0, 0.003), (0.017, 0.003), (0.017, -0.012)], 8, "iron", far_segs=5)
    b.m = keep
    b.tube([(x - 0.075, 0.732, -0.343), (x + 0.075, 0.778, -0.343)], 0.006, 6, "steel", caps=True)
    for sx in (-0.07, 0.07):
        b.tube([(x + sx, 0.72, -0.33), (x + sx, 0.72, -0.1)], 0.01, 6, "steel")


def plane(b, x, y, z):
    """A jack plane: its sole and cheeks, the iron, a turned knob and a handle."""
    if b.far:
        b.bar((0.06, 0.06, 0.22), (x, y + 0.03, z), tile="iron")
        return
    b.bar((0.058, 0.01, 0.235), (x, y + 0.005, z), tile="steel", end="steel")
    for sx in (-1, 1):
        b.bar((0.004, 0.032, 0.17), (x + sx * 0.027, y + 0.022, z), tile="iron", end="iron")
    b.bar((0.046, 0.004, 0.11), (x, y + 0.045, z + 0.0), x=0.8, tile="steel", end="steel")
    b.lathe([(0.016, 0), (0.009, 0.012), (0.017, 0.03), (0.012, 0.042), (0, 0.045)], 8, "darkwood", srgb("#c98d62"), (x, y + 0.01, z + 0.085), rough=0.3)
    b.tube([(x, y + 0.01, z - 0.07), (x, y + 0.04, z - 0.062), (x, y + 0.068, z - 0.08), (x, y + 0.078, z - 0.1)], [0.014, 0.011, 0.012, 0.009], 7, "darkwood", srgb("#c98d62"), rough=0.3, caps=True)


def chisels(b, x, z):
    for i, wide in enumerate((0.012, 0.018, 0.025)):
        cx = x - 0.045 + i * 0.045
        if b.far:
            continue
        b.tube([(cx, TOP + 0.013, z + 0.02), (cx, TOP + 0.013, z + 0.06), (cx, TOP + 0.013, z + 0.12)], [0.009, 0.013, 0.011], 6, "wood", srgb(("#f2c98f", "#d9a066", "#f2c98f")[i]), rough=0.35, caps=True)
        b.bar((wide, 0.004, 0.1), (cx, TOP + 0.01, z - 0.03), tile="steel", end="steel")


def curl(b, at, r, turns, wide, y, lift=0.0):
    """A shaving off the plane: a thin ribbon wound in a loose spiral."""
    n = int(9 * turns) + 2
    a = np.linspace(0, 2 * math.pi * turns, n)
    rr = r * (0.55 + 0.45 * a / a[-1])
    c, s = math.cos(y), math.sin(y)
    rows = []
    for side in (-0.5, 0.5):
        px, py, pz = rr * np.cos(a), r + rr * np.sin(a) + lift, np.full(n, side * wide) + a * 0.002
        rows.append(np.stack([at[0] + px * c + pz * s, at[1] + py, at[2] - px * s + pz * c], 1))
    uv = [np.stack([a / a[-1] * 0.3, np.full(n, v)], 1) for v in (0.2, 0.3)]
    b.grid(rows, uv, "palewood", srgb("#fff1dc"))
    b.grid(rows, uv, "palewood", srgb("#f2dfc2"), flip=True)


def shavings(b, hw):
    if b.far:
        return
    rng = np.random.default_rng(5)
    for i in range(5):
        x, z = rng.uniform(-hw + 0.62, 0.0) - 0.08, rng.uniform(-0.24, 0.05)
        curl(b, (x, TOP, z), rng.uniform(0.011, 0.018), rng.uniform(1.1, 1.7), 0.025, rng.uniform(0, 3))
    for i in range(8):
        x, z = rng.uniform(-hw + 0.1, hw - 0.1), rng.uniform(-0.3, -0.02)
        curl(b, (x, 0.012, z), rng.uniform(0.014, 0.024), rng.uniform(0.9, 1.6), 0.03, rng.uniform(0, 3))
    b.blob(0.13, (-(hw - 0.3), 0.012, -0.17), "palewood", srgb("#f6dfba"), rise=0.006, segs=12, seed=9)


# ---------------------------------------------------------------- what is made

CHAIR = {"w": 0.36, "d": 0.34, "leg": 0.34, "x": 0.18}
TABLE = {"w": 0.9, "d": 0.5, "leg": 0.42, "x": 0.2}
ORDER = [(-1, -1), (1, 1), (1, -1), (-1, 1)]


def rounded(w, d, r, per=4):
    out = []
    for cx, cz, a0 in ((1, 1, 0), (-1, 1, 1), (-1, -1, 2), (1, -1, 3)):
        for k in range(per):
            a = (a0 + k / (per - 1)) * math.pi / 2
            out.append((cx * (w / 2 - r) + r * math.cos(a), cz * (d / 2 - r) + r * math.sin(a)))
    return out[::-1]


def leg(b, form, top, foot, tint, rough):
    """A leg from where it meets the seat to its foot, turned (round, swelling, waisted) or squared and tapered (the table's)."""
    top, foot = np.array(top), np.array(foot)
    at = lambda t: tuple(top + (foot - top) * t)
    if form == "table":
        b.stick(at(0), at(1), 0.046, tile="palewood", tint=tint, rough=rough, chamfer=0.004)
        return
    ts = [0, 1] if b.far else [0, 0.08, 0.3, 0.55, 0.62, 0.68, 0.86, 1]
    rs = [0.016, 0.012] if b.far else [0.0115, 0.0135, 0.0185, 0.0145, 0.0175, 0.0145, 0.0165, 0.011]
    b.tube([at(t) for t in ts], rs, 8, "palewood", tint, small=False, rough=rough, caps=not b.far)


def made(b, form, stage):
    s = TABLE if form == "table" else CHAIR
    w, d, h, x0 = s["w"], s["d"], s["leg"], s["x"]
    done = stage == 5
    tint, rough = (OILED, 0.34) if done else (RAW, 0.62)
    splay = 0.0 if form == "table" else 0.016
    inset = 0.045 if form == "table" else 0.062
    y0 = TOP + 0.001
    if form == "stool":
        n = 10 if b.far else 20
        outline = [(math.cos(a) * w * 0.47, -math.sin(a) * w * 0.47) for a in np.linspace(0, 2 * math.pi, n, endpoint=False)]
        inset = 0.085
    else:
        outline = rounded(w, d, 0.012 if form == "table" else 0.05, 2 if b.far or form == "table" else 5)
    corner = lambda sx, sz, k: (x0 + sx * (w / 2 - inset + k), sz * (d / 2 - inset + k))
    if not done:
        # Face down: the seat's flat underside up, with the holes its legs will go in.
        b.plate(outline, y0, y0 + 0.03, "palewood", tint, rough=rough, at=(x0, 0, 0), under=False)
        up = y0 + 0.03
        for i, (sx, sz) in enumerate(ORDER):
            (tx, tz), (fx, fz) = corner(sx, sz, 0), corner(sx, sz, splay)
            if i < stage:
                leg(b, form, (tx, up - 0.004, tz), (fx, up + h, fz), tint, rough)
            elif not b.far:
                a = np.linspace(0, 2 * math.pi, 9)
                if form == "table":
                    b.bar((0.03, 0.002, 0.03), (tx, up + 0.0004, tz), tile="darkwood", end=None, tint=srgb("#6a5038"))
                else:
                    b.lathe([(0.0125, 0.001), (0, 0.001)], 8, "darkwood", srgb("#6a5038"), (tx, up, tz))
        for i in range(stage, 4):
            # Those still to fit lie beside it, one on another.
            k = i - stage
            x = x0 - w / 2 - 0.06 - (k % 2) * 0.05
            y = y0 + 0.02 + (k // 2) * 0.036
            if form == "table":
                x -= 0.03
            leg(b, form, (x, y + 0.003, -h / 2 + 0.02), (x + 0.012, y + 0.003, h / 2 + 0.02), tint, rough)
        if form == "table":
            aprons(b, w, d, x0, up + 0.03, tint, rough)
        elif stage == 4:
            rails(b, form, corner, splay, lambda t: up + h * t, tint, rough)
        return
    seat = y0 + h
    for sx, sz in ORDER:
        (tx, tz), (fx, fz) = corner(sx, sz, 0), corner(sx, sz, splay)
        leg(b, form, (tx, seat + 0.004, tz), (fx, y0, fz), tint, rough)
    b.plate(outline, seat, seat + 0.03, "palewood", tint, rough=rough, dip=0 if form == "table" else 0.006, at=(x0, 0, 0))
    if form == "table":
        aprons(b, w, d, x0, seat - 0.03, tint, rough)
        # Pegs through the top where the legs come up.
        for sx, sz in ORDER:
            tx, tz = corner(sx, sz, 0)
            b.bar((0.022, 0.002, 0.022), (tx, seat + 0.0305, tz), tile="darkwood", end=None, small=True)
        return
    rails(b, form, corner, splay, lambda t: seat - h * t, tint, rough)
    if form == "chair":
        back(b, x0, w, d, seat + 0.03, tint, rough)


def aprons(b, w, d, x0, y, tint, rough):
    for sz in (-1, 1):
        b.bar((w - 0.13, 0.058, 0.02), (x0, y, sz * (d / 2 - 0.045)), tile="palewood", tint=tint, rough=rough)
    for sx in (-1, 1):
        b.bar((0.02, 0.058, d - 0.13), (x0 + sx * (w / 2 - 0.045), y, 0), tile="palewood", tint=tint, rough=rough)


def rails(b, form, corner, splay, y, tint, rough):
    """Stretchers between the legs."""
    at = lambda sx, sz, t: (corner(sx, sz, splay * t)[0], y(t), corner(sx, sz, splay * t)[1])
    for sx in (-1, 1):
        b.tube([at(sx, -1, 0.6), tuple((np.array(at(sx, -1, 0.6)) + at(sx, 1, 0.6)) / 2), at(sx, 1, 0.6)], [0.007, 0.0105, 0.007], 6, "palewood", tint, small=False, rough=rough)
    l, r = [(np.array(at(sx, -1, 0.6)) + at(sx, 1, 0.6)) / 2 for sx in (-1, 1)]
    b.tube([l, (l + r) / 2, r], [0.007, 0.0105, 0.007], 6, "palewood", tint, rough=rough)


def back(b, x0, w, d, seat, tint, rough):
    """Spindles fanning up to a bowed crest rail."""
    top = seat + 0.33
    n = 3 if b.far else 6
    for i in range(n):
        k = -1 + 2 * i / (n - 1)
        thick = 0.0105 if abs(k) == 1 else 0.0068
        z0, z1 = d / 2 - 0.035 - 0.012 * k * k, d / 2 - 0.006 - 0.028 * k * k
        b.tube([(x0 + k * (w / 2 - 0.05), seat - 0.004, z0), (x0 + k * (w / 2 - 0.042), (seat + top) / 2, (z0 + z1) / 2), (x0 + k * (w / 2 - 0.03), top - 0.01, z1)], [thick, thick * 1.25, thick * 0.9], 6, "palewood", tint, small=False, rough=rough)
    ks = np.linspace(-1.08, 1.08, 3 if b.far else 9)
    ring = [(-0.008, -0.03), (0.008, -0.03), (0.01, 0.0), (0.007, 0.03), (0, 0.036), (-0.007, 0.03), (-0.01, 0.0), (-0.008, -0.03)]
    P = [[(x0 + k * (w / 2 - 0.03), top + dy * (1 - 0.35 * k * k) + 0.008 * (1 - k * k), d / 2 - 0.012 - 0.028 * k * k + dz) for dz, dy in ring] for k in ks]
    b.grid(P, [[(0.1 + 0.3 * (k + 1), 0.2 + 0.5 * j / 7) for j in range(8)] for k in ks], "palewood", tint, closed=True, rough=rough)
    for k, side in ((0, -1), (-1, 1)):
        P0 = np.array(P[k])
        b.add(P0[:-1], [(side, 0, 0)] * 7, [(0.5, 0.5)] * 7, [(0, i, i + 1) for i in range(1, 6)], "endgrain", tint)


def models():
    yield "woodwork", lambda b: station(b, False), True
    yield "woodwork-lead", lambda b: station(b, True), True
    for form in ("chair", "stool", "table"):
        for stage in range(6):
            yield f"{form}-{stage}", lambda b, f=form, s=stage: made(b, f, s), False
