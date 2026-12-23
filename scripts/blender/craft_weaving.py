# The weaver's station (scripts/blender/craft.py): an upright tapestry loom, its warp stretched between two round beams, a
# heddle rod lifting every other thread, bobbins hanging where the work is, a basket of yarn at its foot; and the cloth, which
# grows from the lower beam up, a band a stage. The cloth's patterns stand side by side in the atlas (craft_patterns.py); the
# shader picks one. Its height in the tile is its height on the loom, so the pattern stays where it is as more is woven.
import math

import numpy as np

from craft_build import WHITE, srgb

FELL, FULL, BANDS = 0.46, 1.1, 7  # where the cloth starts, how high it gets, in how many bands
YARN = [srgb(c) for c in ("#c0504d", "#e2a93b", "#3f6f8f", "#efe6d2")]
WARP = srgb("#f3ead6")
Z = 0.03  # the warp's plane


def wide(lead):
    return 1.7 if lead else 1.1


def station(b, lead):
    hw = 1.0 if lead else 0.7
    lw = wide(lead)
    oak, dark = srgb("#eed9bd"), srgb("#f2e2cd")
    for sx in (-1, 1):
        x = sx * lw / 2
        b.bar((0.06, 1.7, 0.085), (x, 0.85, 0.06), tile="wood", tint=oak, chamfer=0.007)
        b.bar((0.075, 0.065, 0.56), (x, 0.0325, 0.03), tile="wood", tint=oak, chamfer=0.008)
        b.stick((x, 0.06, -0.19), (x, 0.36, 0.03), 0.035, tile="wood", tint=oak)
        b.stick((x, 0.06, 0.27), (x, 0.36, 0.08), 0.035, tile="wood", tint=oak)
        # Pegs that lock the beams, and the arms the heddle rod rests on.
        for y in (1.6, 0.4):
            b.tube([(x + sx * 0.03, y, 0.03), (x + sx * 0.052, y, 0.03)], 0.03, 8, "darkwood", dark, caps=True)
        b.bar((0.024, 0.03, 0.12), (x, 1.36, -0.02), tile="darkwood", tint=dark)
    b.bar((lw + 0.02, 0.075, 0.04), (0, 0.22, 0.075), tile="wood", tint=oak)
    b.bar((lw + 0.08, 0.06, 0.05), (0, 1.69, 0.06), tile="wood", tint=oak, chamfer=0.006)
    n = 5 if b.far else 12
    for y in (1.6, 0.4):
        beam(b, lw / 2 - 0.03, y, 0.03 + 0.035, 0.036, n)
    warp(b, lw, lead)
    basket(b, hw)


def beam(b, half, y, z, r, sides):
    b.tube([(-half, y, z), (0, y, z), (half, y, z)], r, sides, "wood", srgb("#e7cda8"), small=False)
    if not b.far:
        # Warp wound on it.
        for sx in (-1, 1):
            b.tube([(sx * 0.02, y, z), (sx * (half - 0.05), y, z)], r + 0.004, 10, "linen", WARP)


def warp(b, lw, lead):
    n = (46 if lead else 30) if not b.far else (15 if lead else 9)
    half = lw / 2 - 0.08
    for i in range(n):
        x = -half + 2 * half * i / (n - 1)
        r = 0.0021 if not b.far else 0.003
        if b.far:
            b.add([(x - r, 0.42, Z), (x + r, 0.42, Z), (x + r, 1.62, Z), (x - r, 1.62, Z)], [(0, 0, -1)] * 4, [(0.2, 0), (0.3, 0), (0.3, 1), (0.2, 1)], [(0, 1, 2), (0, 2, 3)], "plain", WARP)
            continue
        # Every other thread is drawn forward at the heddle rod.
        z = Z - (0.007 if i % 2 else 0)
        ring = np.array([(0, -1.15), (1, 0.6), (-1, 0.6), (0, -1.15)]) * r
        P = [[(x + dx, y, zz + dz) for dx, dz in ring[::-1]] for y, zz in ((0.42, Z), (1.36, z), (1.62, Z))]
        b.grid(P, [[(0.2 + 0.1 * k, h) for k in range(4)] for h in (0, 0.8, 1)], "plain", WARP, closed=True, rough=0.9)
        if i % 2:
            b.tube([(x, 1.36, z), (x, 1.362, -0.048)], 0.0022, 3, "plain", srgb("#d9c39a"))
    if b.far:
        return
    b.tube([(-lw / 2 - 0.03, 1.375, -0.052), (lw / 2 + 0.03, 1.375, -0.052)], 0.0115, 8, "darkwood", srgb("#f2e2cd"), caps=True)
    b.tube([(-lw / 2 + 0.03, 1.47, Z + 0.012), (lw / 2 - 0.03, 1.47, Z + 0.012)], 0.008, 6, "palewood", caps=True)


def basket(b, hw):
    """A willow basket with balls of yarn, one rolled away, and a comb to beat the rows down."""
    x, z = hw - 0.16, -0.2
    n = 8 if b.far else 16
    rows = [(0.088, 0.0), (0.105, 0.03), (0.118, 0.07), (0.122, 0.11), (0.118, 0.14)]
    weave = (lambda a, y: 1 + 0.018 * math.cos(a * 8 + (math.pi if int(y / 0.03) % 2 else 0)))
    b.lathe(rows + [(0.124, 0.147), (0.116, 0.152), (0.108, 0.142), (0.106, 0.09)], n, "yarn", srgb("#d2a468"), (x, 0.01, z), wobble=None if b.far else weave, v=(0, 1))
    if b.far:
        b.lathe([(0.11, 0.1), (0.07, 0.17), (0, 0.19)], 6, "yarn", YARN[0], (x, 0.01, z), far_segs=6)
    else:
        for i, (dx, dy, dz, r) in enumerate(((-0.045, 0.125, -0.035, 0.052), (0.05, 0.12, -0.02, 0.048), (0.0, 0.13, 0.05, 0.053), (0.005, 0.185, -0.002, 0.045))):
            b.ball(r, (x + dx, 0.01 + dy, z + dz), "yarn", YARN[i], segs=11, rows=8)
    b.ball(0.05, (-(hw - 0.14), 0.058, -0.19), "yarn", YARN[1], segs=12, rows=8)
    b.ball(0.042, (-(hw - 0.24), 0.05, -0.1), "yarn", YARN[2], segs=11, rows=7)
    if b.far:
        return
    t = np.linspace(0, 1, 12)
    b.tube(np.stack([-(hw - 0.14) + 0.05 + 0.3 * t, np.full(12, 0.013), -0.21 + 0.03 * np.sin(t * 9) - 0.05 * t], 1), 0.0026, 4, "plain", YARN[1])
    # The comb, on the foot rail.
    b.bar((0.09, 0.05, 0.014), (-0.18, 0.282, 0.075), tile="darkwood", small=True)
    for i in range(7):
        b.bar((0.006, 0.05, 0.006), (-0.216 + i * 0.012, 0.325, 0.075), tile="palewood", chamfer=0.001, end=None)


def cloth(b, lead, stage):
    """What is woven at a stage: its bands, and the first rows of the next, up to the fell's uneven edge."""
    half = wide(lead) / 2 - 0.06
    top = 1.0 if stage >= BANDS else (stage + 0.3) / BANDS
    cols = 2 if b.far else (17 if lead else 11)
    xs = np.linspace(-half, half, cols)
    rng = np.random.default_rng(stage * 7 + 3)
    ragged = np.zeros(cols) if b.far or stage >= BANDS else rng.uniform(-0.009, 0.011, cols)
    ts = [0.0, 0.5, 1.0] if b.far else np.linspace(0, 1, max(3, int(top * 9) + 2))
    # A lead's cloth is wider: the pattern is mirrored about its middle.
    fold = (lambda x: 1 - abs(x) / half) if lead else (lambda x: 0.5 - 0.5 * x / half)
    if lead and b.far:
        xs = np.array([-half, 0, half])
        ragged = np.zeros(3)
    P, UV = [], []
    for t in ts:
        y = np.minimum(1.0, top * t + ragged * t ** 3)
        # It draws in a little at its edges, and bellies between the beams.
        P.append([(x * (1 - 0.012 * math.sin(math.pi * t)), FELL + FULL * h, Z - 0.0075 - 0.004 * math.sin(math.pi * t) * math.cos(x / half * 1.5)) for x, h in zip(xs, y)])
        UV.append([((0.02 + (0.925 if lead else 0.96) * fold(x)) / 3, h) for x, h in zip(xs, y)])
    P, UV = np.array(P), np.array(UV)
    b.grid(P[:, ::-1], UV[:, ::-1], "cloth", mask=0.5)
    b.grid(P + np.array([0, 0, 0.015]), UV, "cloth", srgb("#e2e2e2"), mask=0.5)
    # Its thickness along the fell and the two edges.
    front, behind = P[-1], P[-1] + np.array([0, 0, 0.015])
    b.grid([front[::-1], behind[::-1]], [UV[-1][::-1], UV[-1][::-1] - np.array([0, 0.01])], "cloth", mask=0.5)
    for c, flip in ((0, False), (-1, True)):
        b.grid([P[:, c], P[:, c] + np.array([0, 0, 0.015])], [UV[:, c], UV[:, c]], "cloth", mask=0.5, flip=flip)
    if b.far or stage >= BANDS:
        return
    # Bobbins hanging from the last row, each in its colour, and the thread being laid.
    y = FELL + FULL * top
    n = 5 if lead else 3
    for i in range(n):
        x = -half * 0.7 + half * 1.4 * i / (n - 1) + 0.03 * math.sin(i * 5 + stage)
        long = 0.09 + 0.04 * ((i * 3 + stage) % 3)
        b.tube([(x, y, Z - 0.012), (x + 0.004, y - long * 0.5, Z - 0.024), (x, y - long, Z - 0.026)], 0.0018, 3, "plain", YARN[(i + stage) % 4])
        b.tube([(x, y - long - 0.062, Z - 0.026), (x, y - long - 0.05, Z - 0.026), (x, y - long - 0.03, Z - 0.026), (x, y - long - 0.01, Z - 0.026), (x, y - long + 0.008, Z - 0.026)], [0.003, 0.0045, 0.0105, 0.0045, 0.003], 6, "yarn", YARN[(i + stage) % 4], caps=True)


def models():
    yield "weaving", lambda b: station(b, False), True
    yield "weaving-lead", lambda b: station(b, True), True
    for lead in (False, True):
        for stage in range(BANDS + 1):
            yield f"cloth{'-lead' if lead else ''}-{stage}", lambda b, l=lead, s=stage: cloth(b, l, s), False
