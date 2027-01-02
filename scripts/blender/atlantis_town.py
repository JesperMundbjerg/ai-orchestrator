# Atlantis's town (scripts/blender/atlantis.py): houses, towers, the gate, bridges, colonnades, lamps and what has
# fallen. Each maker fills a Build; with b.far the simple form. A piece's front is towards -z, its foot at y 0.
# The sea people's own way of building: walls that lean in, round windows of thin shell plates in bronze nets, scallops
# over the doors, roofs of glazed fish-scale tiles, towers wound like turret shells, columns that narrow downwards.
import math

import numpy as np

from atlantis_build import TAU, curve

CREAM, WARM, COOL = (1, 1, 1), (1.05, 0.96, 0.86), (0.9, 0.98, 1.0)
GILT = (1.5, 1.22, 0.72)


def porthole(b, x, y, z, r, yaw=0.0):
    """A round window in a wall at z (its face towards -z): the lit plates a little in, a bronze ring round them."""
    with b.at(y=yaw):
        n = 8 if b.far else 14
        a = np.linspace(0, TAU, n + 1)[:-1]
        ring = np.column_stack([x + np.cos(a) * r, y + np.sin(a) * r, np.full(n, z - 0.02)])
        uv = np.column_stack([np.cos(a), np.sin(a)]) * r / 0.9 + 0.5
        b.add(ring, [(0, 0, -1)] * n, uv, [(0, k + 1, k) for k in range(1, n - 1)], "lattice", glow=b.window())
        if not b.far:
            with b.at(x=-math.pi / 2, at=(x, y, z)):
                b.lathe([(r * 1.3, -0.02), (r * 1.26, 0.09), (r * 1.1, 0.13), (r * 0.98, 0.1), (r * 0.96, 0.0)], n, "bronze", sharp=70)


def slit(b, x, y, z, w, h, yaw=0.0):
    """A tall window, wider at its foot."""
    with b.at(y=yaw):
        t = w * 0.78
        b.face([(x + w / 2, y, z - 0.02), (x - w / 2, y, z - 0.02), (x - t / 2, y + h, z - 0.02), (x + t / 2, y + h, z - 0.02)], "lattice", glow=b.window())
        if not b.far:
            for s in (-1, 1):
                b.box(0.12, h + 0.1, 0.16, (x + s * (w / 2 + 0.02), y - 0.05, z - 0.02), z=s * 0.0, layer="carved", skip="bk")
            b.box(w + 0.42, 0.16, 0.24, (x, y + h, z - 0.03), layer="carved", skip="k")
            b.box(w + 0.36, 0.1, 0.28, (x, y - 0.14, z - 0.03), layer="carved", skip="k")


def scallop(b, x, y, z, r, yaw=0.0, layer="nacre", ribs=7, tint=(1, 1, 1), deep=0.14):
    """Half a scallop shell on a wall, standing on its hinge."""
    with b.at(y=yaw):
        n = ribs * (2 if b.far else 4)
        rows = 2 if b.far else 4
        P, UV = [], []
        for j in range(rows + 1):
            v = j / rows
            row, uv = [], []
            for i in range(n + 1):
                t = i / n
                a = math.pi * t
                w = abs(math.cos(t * math.pi * ribs))
                q = r * v * (0.93 + 0.07 * (1 - w))
                row.append((x - math.cos(a) * q, y + math.sin(a) * q, z - deep * (math.sin(v * 2.2) * (1.15 - 0.55 * w)) - 0.01))
                uv.append((t * 2, v * r / 2.6))
            P.append(row)
            UV.append(uv)
        b.grid(np.array(P), UV, layer, tint)


def door(b, x, z, w=1.15, h=2.1, yaw=0.0, lit=False):
    with b.at(y=yaw):
        t = w * 0.84
        b.face([(x + w / 2, 0, z - 0.03), (x - w / 2, 0, z - 0.03), (x - t / 2, h, z - 0.03), (x + t / 2, h, z - 0.03)], "lattice" if lit else "painted", (1, 1, 1) if lit else (0.55, 0.62, 0.7), glow=b.window() if lit else 0)
        if b.far:
            return
        for s in (-1, 1):
            b.box(0.24, h + 0.06, 0.26, (x + s * (w / 2 + 0.07), 0, z - 0.02), layer="carved", skip="bk", bevel=0.03)
        b.box(w + 0.9, 0.24, 0.36, (x, h + 0.04, z - 0.02), layer="carved", skip="k", bevel=0.04)
        b.box(w + 0.8, 0.16, 0.6, (x, 0, z - 0.3), layer="paving", skip="bk")
    scallop(b, x, h + 0.27, z - 0.04, w * 0.62, yaw)


def coping(b, w, d, y, high=0.3, out=0.14, layer="carved"):
    b.box(w + out * 2, high, d + out * 2, (0, y, 0), layer=layer, top="paving", bevel=0 if b.far else 0.06, skip="" if not b.far else "b")


def parapet(b, w, d, y, high=0.55, thick=0.28, at=(0, 0)):
    """A low wall round a flat roof, a horn of shell at each corner."""
    for (cx, cz, lw, ld) in ((0, -d / 2 + thick / 2, w, thick), (0, d / 2 - thick / 2, w, thick), (-w / 2 + thick / 2, 0, thick, d - thick * 2), (w / 2 - thick / 2, 0, thick, d - thick * 2)):
        b.box(lw, high, ld, (at[0] + cx, y, at[1] + cz), layer="plaster", top="carved")
    if b.far:
        return
    for sx in (-1, 1):
        for sz in (-1, 1):
            o = (at[0] + sx * (w / 2 - 0.16), y + high, at[1] + sz * (d / 2 - 0.16))
            b.tube([o, (o[0] + sx * 0.1, o[1] + 0.3, o[2] + sz * 0.1), (o[0] + sx * 0.32, o[1] + 0.62, o[2] + sz * 0.3)], [0.17, 0.12, 0.015], 5, "carved", caps=False)


def barrel(b, w, d, y, rise, over=0.25):
    """A vault of scales along x; its ends walled."""
    n = 7 if b.far else 14
    a = np.linspace(0, math.pi, n + 1)
    half = d / 2 + over
    line = np.column_stack([-np.cos(a) * half, np.sin(a) * (rise + 0.14)])
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
    up = np.minimum(run, run[-1] - run)
    P = np.array([[(x, y + q[1], q[0]) for x in (-w / 2 - over, w / 2 + over)] for q in line])
    b.grid(P, [[(x / 1.8, u / 1.8) for x in (0, w + 2 * over)] for u in up], "scales", flip=True)
    for s in (-1, 1):
        with b.at(y=s * math.pi / 2):
            # (x of this frame runs along the world's z)
            pts = [(-half * math.cos(t), y + math.sin(t) * (rise + 0.13)) for t in a[::-1]]
            m = len(pts)
            p = [(px, py, -w / 2 - over + 0.02) for px, py in pts]
            b.add(p, [(0, 0, -1)] * m, np.array(pts) / 3.0, [(0, k, k + 1) for k in range(1, m - 1)], "plaster")
            porthole(b, 0, y + rise * 0.48, -w / 2 - over, rise * 0.24)
    if not b.far:
        b.tube([(-w / 2 - over, y + rise + 0.16, 0), (w / 2 + over, y + rise + 0.16, 0)], 0.11, 6, "carved")


def dome(b, r, y, rise, at=(0, 0), finial=True):
    n, rows = (10, 4) if b.far else (20, 7)
    prof = [(r * math.cos(t) ** 0.9 if t < math.pi / 2 - 1e-6 else 0.0, y + rise * math.sin(t)) for t in np.linspace(0, math.pi / 2, rows + 1)]
    b.lathe(prof, n, "scales", at=(at[0], 0, at[1]), sharp=180)
    if finial and not b.far:
        o = (at[0], y + rise, at[1])
        b.tube([(o[0], o[1] - 0.05, o[2]), (o[0], o[1] + 0.35, o[2]), (o[0], o[1] + 0.9, o[2])], [0.16, 0.07, 0.01], 6, "bronze", GILT)
        b.ball(0.15, (o[0], o[1] + 0.38, o[2]), "bronze", GILT, segs=8, rows=5)


def walls(b, w, h, d, at=(0, 0, 0), batter=0.16, foot=0.75, tint=CREAM):
    """Limewashed walls over a foot of cut stone."""
    with b.at(at=at):
        k = batter * foot / h
        b.box(w, foot, d, layer="ashlar", batter=k * 0.5, skip="bt")
        b.box(w - 0.12, h - foot, d - 0.12, (0, foot, 0), layer="plaster", tint=tint, batter=batter - k, skip="bt")


def house_a(b):
    """Two blocks, the upper set back behind a terrace, a stair up its side."""
    walls(b, 5, 3.3, 4.4, tint=WARM)
    coping(b, 4.7, 4.1, 3.3)
    with b.at(at=(-0.85, 3.6, 0.5)):
        walls(b, 3.0, 2.5, 3.0, foot=0.3, batter=0.1)
        coping(b, 2.8, 2.8, 2.5, 0.22, 0.12)
        parapet(b, 2.9, 2.9, 2.72, 0.35, 0.22)
        slit(b, 0.1, 0.7, -1.44, 0.7, 1.25)
        porthole(b, 0, 1.4, -1.42, 0.38, math.pi / 2)
    b.box(0.25, 0.6, 1.2, (2.25, 3.6, -1.4), layer="plaster", top="carved")
    b.box(2.4, 0.6, 0.25, (1.1, 3.6, -1.95), layer="plaster", top="carved")
    door(b, 1.0, -2.16)
    porthole(b, -1.2, 1.85, -2.14, 0.46)
    porthole(b, 0.3, 1.9, -2.42, 0.4, -math.pi / 2)
    if not b.far:
        b.frieze([(2.37, 2.72, -2.12), (-2.37, 2.72, -2.12)], 0.5, 1)
        for k in range(6):
            b.box(0.85, 0.55 * (k + 1), 0.62, (2.9, 0, 1.9 - k * 0.62), layer="ashlar", top="paving", skip="bl")


def house_b(b):
    """A tall narrow house with a balcony."""
    walls(b, 4.5, 6.3, 4.1, batter=0.26, foot=1.0, tint=COOL)
    coping(b, 4.1, 3.7, 6.3)
    parapet(b, 4.1, 3.7, 6.6, 0.5)
    door(b, -0.9, -2.0, 1.05, 2.0)
    porthole(b, 1.05, 1.7, -2.0, 0.42)
    slit(b, -1.0, 3.55, -1.9, 0.75, 1.5)
    slit(b, 0.75, 3.55, -1.9, 0.75, 1.5)
    b.box(3.7, 0.2, 1.2, (-0.1, 3.0, -2.4), layer="carved", top="paving", skip="k", bevel=0 if b.far else 0.05)
    porthole(b, 0.2, 4.2, -2.12, 0.45, math.pi / 2)
    porthole(b, -0.4, 4.4, -2.12, 0.45, -math.pi / 2)
    if b.far:
        return
    for x in np.linspace(-1.85, 1.65, 8):
        b.lathe([(0.05, 3.2), (0.1, 3.45), (0.05, 3.75)], 5, "carved", at=(x, 0, -2.92), sharp=90)
    b.box(3.7, 0.12, 0.2, (-0.1, 3.75, -2.92), layer="carved")
    for x in (-1.5, 1.3):
        b.tube([(x, 2.25, -2.0), (x, 2.5, -2.45), (x, 3.0, -2.75)], [0.1, 0.14, 0.16], 5, "carved", caps=False)
    b.frieze([(2.06, 5.7, -1.86), (-2.06, 5.7, -1.86)], 0.52, 0)


def house_c(b):
    """A long house under a vault of scales."""
    walls(b, 5.1, 3.0, 4.1, tint=CREAM)
    b.box(5.1, 0.28, 4.2, (0, 2.95, 0), layer="carved", bevel=0 if b.far else 0.05)
    barrel(b, 4.9, 3.9, 3.2, 1.75)
    door(b, 0, -2.0, 1.25, 2.1)
    porthole(b, -1.65, 1.8, -1.99, 0.44)
    porthole(b, 1.65, 1.8, -1.99, 0.44)
    porthole(b, 0, 1.9, -2.49, 0.4, math.pi / 2)


def house_d(b):
    """A house round a domed room."""
    walls(b, 4.8, 4.1, 4.4, batter=0.2, tint=WARM)
    coping(b, 4.5, 4.1, 4.1)
    b.lathe([(1.95, 4.4), (1.8, 5.35), (1.98, 5.4), (1.98, 5.6)], 10 if b.far else 20, "plaster")
    dome(b, 1.95, 5.6, 1.45)
    for a in (-0.5, 0.5, math.pi):
        porthole(b, 0, 4.9, -1.86, 0.26, a)
    door(b, 0.9, -2.14, 1.2, 2.2)
    slit(b, -1.1, 1.2, -2.16, 0.85, 1.6)
    porthole(b, 0, 2.2, -2.34, 0.46, math.pi / 2)
    porthole(b, 0, 2.2, -2.34, 0.46, -math.pi / 2)
    if not b.far:
        b.frieze([(2.24, 3.52, -2.07), (-2.24, 3.52, -2.07)], 0.5, 2)


def jagged(rng, w, high, low, step=0.45):
    """The top edge of a broken wall, right to left."""
    xs = np.arange(w / 2, -w / 2 - 1e-6, -step)
    t = (xs + w / 2) / w
    y = low + (high - low) * np.clip(np.sin(t * 5.1 + rng.random() * 6) * 0.5 + 0.5, 0, 1)
    y += (rng.random(len(xs)) - 0.5) * 0.5
    return [(x, max(0.35, v)) for x, v in zip(xs, y)]


def house_ruin(b):
    """Four broken walls, sand inside."""
    step = 1.3 if b.far else 0.5
    for yaw, w, off, hi, lo, hole in ((0, 5, 2.1, 3.0, 1.2, True), (math.pi, 5, 2.1, 4.6, 2.0, False), (math.pi / 2, 4.2, 2.35, 4.0, 0.8, False), (-math.pi / 2, 4.2, 2.35, 2.6, 0.5, False)):
        with b.at(y=yaw):
            top = jagged(b.rng, w, hi, lo, step)
            line = [(-w / 2, -0.4), (w / 2, -0.4)] + top
            b.prism(line, -off, -off + 0.42, "plaster", sides="core", smooth=5, holes=[[(0.9 + 0.36 * math.cos(t), 1.25 * lo / 1.2 * 0.6 + 0.3 * math.sin(t)) for t in np.linspace(0, TAU, 9)[:-1]]] if hole and not b.far and lo > 1.1 else ())
    n = 3 if b.far else 6
    g = np.linspace(-1, 1, n + 1)
    P = np.array([[(x * 2.2, 0.55 + 0.35 * math.sin(x * 2.1 + 1) * math.cos(z * 1.7) + 0.3 * x, z * 1.95) for x in g] for z in g])
    b.grid(P, P[:, :, [0, 2]] / 3.4, "sand", flip=True)
    if not b.far:
        for k in range(4):
            b.rubble((b.rng.uniform(-1.6, 1.6), 0.75, b.rng.uniform(-1.4, 1.4)), b.rng.uniform(0.5, 1.1, 3), seed=k)


def mound(b):
    """Sand that has drifted up, a few stones in it."""
    n, rows = (8, 3) if b.far else (18, 6)
    P, UV = [], []
    for j in range(rows + 1):
        v = j / rows
        row = []
        for i in range(n + 1):
            a = i / n * TAU
            r = v * (3.5 + 0.7 * math.sin(a * 2 + 0.7) + 0.35 * math.sin(a * 5))
            row.append((math.cos(a) * r, 1.15 * (1 - v * v) ** 1.4 * (1 + 0.25 * math.sin(a * 3 + 2) * v) - 0.14 * v, math.sin(a) * r))
        P.append(row)
    P = np.array(P)
    b.grid(P, P[:, :, [0, 2]] / 3.4, "sand", closed=True)
    if not b.far:
        for k in range(5):
            a = k * 2.4
            b.rubble((math.cos(a) * (1.2 + 0.4 * k), 0.55 - 0.1 * k, math.sin(a) * (1.2 + 0.4 * k)), (0.9 - 0.1 * k, 0.6, 0.7), seed=40 + k)


def facade(b):
    """A front carved out of the cliff: pilasters, a great scallop over the door, the rock left rough round it."""
    w, h = 6.6, 7.4
    rim = [(-3.9, -0.5), (3.9, -0.5)] + [(x, y) for x, y in ((3.95, 2.0), (3.6, 4.4), (3.75, 6.4), (2.9, 8.2), (1.2, 9.0), (-0.9, 8.7), (-2.8, 8.3), (-3.6, 6.1), (-3.45, 3.9), (-3.85, 1.9))]
    a = np.linspace(0, math.pi, 7 if b.far else 13)
    hole = [(-2.75, 0.0), (2.75, 0.0)] + [(math.cos(t) * 2.75, 4.6 + math.sin(t) * 2.75) for t in a]
    b.prism(rim, -0.9, 3.4, "core", holes=[hole], back=False, sides="core", smooth=60)
    # The worked wall at the back of the recess.
    wall = [(-2.8, -0.02), (2.8, -0.02)] + [(math.cos(t) * 2.8, 4.6 + math.sin(t) * 2.8) for t in a]
    b.prism(wall, 0.45, 0.5, "carved", back=False)
    scallop(b, 0, 4.75, 0.44, 2.35, ribs=11, deep=0.5)
    door(b, 0, 0.44, 1.5, 2.9, lit=True)
    b.box(5.4, 0.35, 0.5, (0, 4.2, 0.3), layer="carved", skip="k", bevel=0 if b.far else 0.06)
    if not b.far:
        b.frieze([(2.7, 3.66, 0.2), (-2.7, 3.66, 0.2)], 0.55, 0)
    for s in (-1, 1):
        for x in (2.35, 1.35):
            b.lathe([(0.24, 0.0), (0.24, 0.3), (0.19, 0.32), (0.27, 3.25), (0.42, 3.5), (0.42, 3.66)], 6 if b.far else 12, "painted", at=(s * x, 0, 0.3))
        slit(b, s * 1.85, 1.1, 0.44, 0.5, 1.5)


def whorl(pitch, deep, twist=1):
    """The turn of a turret shell up a tower: each whorl swells and is cut back at its seam."""
    def k(a, y):
        t = (y / pitch - twist * a / TAU) % 1.0
        return 1 + deep * (math.sin(math.pi * t) ** 0.55 - 0.55)
    return k


def spire(b, r0, r1, h, pitch, deep, y0=0.0, layer="carved", tint=(1, 1, 1), segs=30, rows=44):
    if b.far:
        segs, rows = 12, max(8, rows // 4)
    b.lathe([(r0, y0), (r1, y0 + h)], segs, layer, tint, rows=rows, radius=whorl(pitch, deep), sharp=180)


def small_column(b, x, y, z, h, r=0.26, segs=8):
    b.lathe([(r * 1.25, y), (r * 1.25, y + 0.12), (r * 0.82, y + 0.16), (r, y + h - 0.42), (r * 1.5, y + h - 0.16), (r * 1.5, y + h)], 5 if b.far else segs, "painted", at=(x, 0, z))


def crown(b, y, r, h=2.6, roof=2.4):
    """A lamp room: a ring of columns, the light in the middle, a roof of scales."""
    b.lathe([(r * 0.92, y - 0.5), (r * 1.16, y - 0.1), (r * 1.2, y + 0.1), (r * 1.2, y + 0.35), (0, y + 0.36)], 12 if b.far else 24, "carved")
    for i in range(6 if b.far else 8):
        a = i / (6 if b.far else 8) * TAU
        small_column(b, math.cos(a) * r * 0.9, y + 0.35, math.sin(a) * r * 0.9, h)
    b.lathe([(0.25, y + 0.35), (0.5, y + 0.6), (0.16, y + 0.9)], 8, "bronze", GILT)
    b.ball(0.55, (0, y + 1.4, 0), "nacre", glow=255, segs=8 if b.far else 14, rows=5 if b.far else 8)
    t = y + 0.35 + h
    b.lathe([(0, t), (r * 1.12, t), (r * 1.18, t + 0.12), (r * 1.18, t + 0.42), (r * 1.08, t + 0.45)], 12 if b.far else 24, "carved")
    dome(b, r * 1.1, t + 0.44, roof)


def tower(b):
    b.lathe([(4.0, -0.3), (4.0, 0.5), (3.7, 0.9)], 12 if b.far else 24, "ashlar")
    spire(b, 3.5, 2.45, 16.4, 3.1, 0.16, 0.8)
    for i in range(6):
        t = 0.5 + i * 0.83
        a = (t % 1) * TAU
        y = 0.8 + (t + 0.18) * 3.1 - 0.9
        r = 3.5 - (y - 0.8) / 16.4 * 1.05
        porthole(b, 0, y, -r * 1.05, 0.42, math.pi * 1.5 - a)
    door(b, 0, -3.72, 1.2, 2.2)
    crown(b, 17.2, 2.35)


def tower_broken(b):
    """Broken off at half its height, its top open and toothed."""
    b.lathe([(4.0, -0.3), (4.0, 0.5), (3.7, 0.9)], 12 if b.far else 24, "ashlar")
    segs, rows = (12, 8) if b.far else (36, 26)
    k = whorl(3.1, 0.16)
    a = np.linspace(0, TAU, segs + 1)
    top = 9.5 + 2.2 * np.sin(a + 0.6) + 1.0 * np.sin(a * 3 + 1) + 0.5 * np.sin(a * 7)
    top[-1] = top[0]
    for inner in (False, True):
        P, UV = [], []
        for j in range(rows, -1, -1) if not inner else range(3, -1, -1):
            f = j / rows if not inner else 0.55 + 0.45 * j / 3
            row, uv = [], []
            for i, t in enumerate(a):
                y = 0.8 + (top[i] - 0.8) * f
                r = (3.5 - (y - 0.8) / 16.4 * 1.05) * k(t, y) if not inner else 3.5 - (y - 0.8) / 16.4 * 1.05 - 0.75
                row.append((math.cos(t) * r, y, math.sin(t) * r))
                uv.append((-t / TAU * 7, y / 3.0))
            P.append(row)
            UV.append(uv)
        b.grid(np.array(P), UV, "carved" if not inner else "core", closed=True, flip=inner)
        if not inner:
            rim = P[0]
        else:
            b.grid(np.array([P[0], rim]), [[(i / 3, 0) for i in range(segs + 1)], [(i / 3, 0.4) for i in range(segs + 1)]], "core", closed=True, flip=False)
            b.lathe([(2.6, 5.2), (0, 5.9)], 8, "sand")
    door(b, 0, -3.72, 1.2, 2.2)
    for i in range(3):
        porthole(b, 0, 3.2 + i * 1.5, -3.3 + i * 0.1, 0.42, 0.9 + i * 2.1)


def beacon(b):
    """The sea light: a turret shell thirty metres tall on a stepped base."""
    b.box(9.4, 1.5, 9.4, (0, -0.3, 0), layer="ashlar", top="paving", batter=0.1, bevel=0.1)
    b.box(8.2, 1.7, 8.2, (0, 1.2, 0), layer="ashlar", top="paving", batter=0.15, bevel=0.1)
    if not b.far:
        q = 4.02
        b.frieze([(-q, 2.2, -q), (-q, 2.2, q), (q, 2.2, q), (q, 2.2, -q)], 0.6, 0, closed=True)
    spire(b, 3.8, 2.75, 18.2, 3.6, 0.17, 2.8, rows=52, segs=34)
    for i in range(7):
        t = 0.5 + i * 0.83
        y = 2.8 + (t + 0.18) * 3.6 - 1.0
        r = 3.8 - (y - 2.8) / 18.2 * 1.05
        porthole(b, 0, y, -r * 1.05, 0.5, math.pi * 1.5 - (t % 1) * TAU)
    door(b, 0, -4.0, 1.5, 2.6)
    b.lathe([(2.6, 20.4), (3.2, 20.9), (3.4, 21.1), (3.4, 21.5), (0, 21.5)], 12 if b.far else 26, "carved")
    for i in range(8):
        a = i / 8 * TAU
        small_column(b, math.cos(a) * 2.6, 21.5, math.sin(a) * 2.6, 3.3, 0.32)
    b.ball(1.0, (0, 23.1, 0), "nacre", glow=255, segs=10 if b.far else 18, rows=6 if b.far else 10)
    b.lathe([(0.4, 21.5), (0.9, 21.8), (0.3, 22.2)], 8, "bronze", GILT)
    b.lathe([(0, 24.8), (3.1, 24.8), (3.25, 25.0), (3.25, 25.4), (2.8, 25.5)], 12 if b.far else 26, "carved")
    spire(b, 2.85, 0.06, 6.2, 1.25, 0.2, 25.4, "scales", segs=20, rows=30)


def gate(b):
    """The harbour gate: two leaning pylons, a carved beam between them, bronze doors rusted open."""
    for s in (-1, 1):
        with b.at(at=(s * 8.2, 0, 0)):
            b.box(5.6, 4.6, 6.6, (0, -1, 0), layer="ashlar", batter=0.15, bevel=0.12)
            b.box(5.0, 9.4, 6.0, (0, 3.6, 0), layer="ashlar", batter=0.45, skip="bt")
            b.box(4.9, 0.7, 5.9, (0, 13.0, 0), layer="carved", bevel=0.12)
            b.box(3.6, 2.0, 4.4, (0, 13.7, 0), layer="ashlar", batter=0.15)
            if not b.far:
                q, r = 2.5 - 0.42, 3.0 - 0.42
                b.frieze([(-q, 12.1, -r - 0.02), (-q, 12.1, r + 0.02), (q, 12.1, r + 0.02), (q, 12.1, -r - 0.02)], 0.85, 0, closed=True)
                b.frieze([(-2.55, 3.0, -3.1), (-2.55, 3.0, 3.1), (2.55, 3.0, 3.1), (2.55, 3.0, -3.1)], 0.62, 2, closed=True)
            # Crowned by an upright scallop, front and back.
            for yaw in (0, math.pi):
                scallop(b, 0, 15.6, -1.6, 2.1, yaw, ribs=9, deep=0.7, layer="carved")
                scallop(b, 0, 7.4, -2.8, 1.5, yaw, ribs=9, deep=0.35)
                slit(b, 0, 4.6, -2.98, 0.9, 2.0, yaw)
            b.box(4.0, 0.3, 3.4, (0, 15.5, 0), layer="carved")
    b.box(12.2, 0.5, 3.4, (0, 10.6, 0), layer="carved", bevel=0.08, skip="")
    b.box(12.2, 1.7, 3.0, (0, 11.1, 0), layer="ashlar", skip="b")
    b.box(12.2, 0.4, 3.5, (0, 12.8, 0), layer="carved", bevel=0.08)
    if not b.far:
        b.frieze([(5.8, 11.15, -1.53), (-5.8, 11.15, -1.53)], 1.55, 0)
        b.frieze([(-5.8, 11.15, 1.53), (5.8, 11.15, 1.53)], 1.55, 0)
    scallop(b, 0, 13.2, -0.4, 1.9, 0, ribs=11, deep=0.5, layer="bronze", tint=GILT)
    scallop(b, 0, 13.2, -0.4, 1.9, math.pi, ribs=11, deep=0.5, layer="bronze", tint=GILT)
    # The doors: bronze bars and plates on a frame, one hanging.
    for s, turn, tilt in ((-1, 1.05, 0.0), (1, 1.25, 0.05)):
        with b.at(y=-s * turn, z=tilt, at=(s * 5.5, 0.1 if s < 0 else -0.2, -1.2)):
            w, h = 5.0, 9.4
            m = -s
            for k in range(6):
                b.box(0.22, h, 0.22, (m * (0.15 + k * (w - 0.3) / 5), 0, 0), layer="bronze", skip="b")
            for y in (0.3, 3.2, 6.1, 9.0):
                b.box(w, 0.34, 0.3, (m * w / 2, y, 0), layer="bronze", skip="")
            if not b.far:
                for k in range(5):
                    for y in (1.9, 4.8, 7.7):
                        scallop(b, m * (0.62 + k * 0.94), y - 0.35, -0.06, 0.42, ribs=5, layer="bronze", tint=GILT, deep=0.12)


def bridge(b, broken=False):
    """An arched bridge ten metres long along x, its deck level with the quays at its ends."""
    n = 8 if b.far else 18
    up = lambda x: 1.15 * (1 - (x / 5) ** 2)
    xs = np.linspace(-5, 5, n + 1)
    under = [(math.cos(t) * 4.45, -2.3 + math.sin(t) * 2.75) for t in np.linspace(0, math.pi, n + 1)]
    for lo, hi in (((-5, 5),) if not broken else ((-5, -2.5), (3.1, 5))):
        x = np.linspace(lo, hi, max(2, round((hi - lo) / 10 * n)) + 1)
        top = [(q, up(q)) for q in x]
        low = [(px, py) for px, py in under if lo < px < hi]
        # Counter-clockwise: along the under side from left to right, back along the top.
        line = ([(-5, -3.2), (-4.45, -3.2)] if lo == -5 else []) + sorted(low) + ([(4.45, -3.2), (5, -3.2)] if hi == 5 else []) + top[::-1]
        b.prism(line, -1.8, 1.8, "ashlar", sides="ashlar", smooth=25, skip_side=lambda p, q: p[1] >= up(p[0]) - 1e-6 and q[1] >= up(q[0]) - 1e-6 and abs(p[0] - q[0]) > 1e-6)
        P = np.array([[(q, up(q), z) for q in x] for z in (-1.8, 1.8)])
        b.grid(P, P[:, :, [0, 2]] / 3.2, "paving", flip=True)
        for s in (-1, 1):
            # The parapet, carved outside and in.
            a, c = s * 1.8, s * 1.52
            for z, flip in ((a, s > 0), (c, s < 0)):
                P = np.array([[(q, up(q) + 0.62 + 0.02, z) for q in x], [(q, up(q) - 0.02, z) for q in x]])
                UV = np.array([[(q / 2.56, v) for q in x] for v in (1.0, 0.75)])
                b.grid(P, UV, "frieze", flip=not flip)
            P = np.array([[(q, up(q) + 0.64, z) for q in x] for z in (min(a, c) - 0.05, max(a, c) + 0.05)])
            b.grid(P, P[:, :, [0, 2]] / 3.0, "carved", flip=True)
            if not b.far:
                for q in ([-4.8, 4.8] if not broken else [lo + 0.2 if lo == -5 else 4.8]):
                    b.box(0.55, 1.5, 0.55, (q, up(q) - 0.1, s * 1.66), layer="carved", bevel=0.05)
                    b.ball(0.3, (q, up(q) + 1.62, s * 1.66), "nacre", segs=8, rows=6)
    if broken and not b.far:
        for k in range(7):
            b.rubble((-1.6 + k * 0.6, -4.9 + b.rng.random() * 0.4, b.rng.uniform(-1.6, 1.6)), b.rng.uniform(0.8, 1.9, 3), "ashlar" if k % 2 else "core", seed=k + 5)


def column(b, broken=False):
    """The temple's own column, eight metres, narrowing downwards, fluted, a cushion of bronze under its slab."""
    n = 8 if b.far else 24
    b.box(2.0, 0.3, 2.0, layer="carved", bevel=0.05)
    b.lathe([(0.86, 0.3), (0.9, 0.42), (0.86, 0.58), (0.64, 0.66)], n, "carved", sharp=60)
    flute = None if b.far else (lambda a, y: 1 - 0.045 * (0.5 + 0.5 * math.cos(a * 12)))
    top = 6.9 if not broken else 3.4
    r = lambda y: 0.6 + 0.24 * (y - 0.6) / 6.3
    b.lathe([(r(y), y) for y in np.linspace(0.62, top, 2 if b.far else 4)], n, "painted", radius=flute, sharp=180)
    if broken:
        b.lathe([(r(top), top), (r(top) * 0.7, top + 0.45), (0.0, top + 0.2)], n, "core", sharp=10)
        return
    b.lathe([(0.84, 6.9), (0.98, 7.0), (0.92, 7.08), (1.2, 7.24), (1.28, 7.42), (1.1, 7.55)], n, "bronze", GILT, sharp=70)
    b.box(2.5, 0.45, 2.5, (0, 7.55, 0), layer="carved", bevel=0.06, skip="")


def stoa(b, broken=False):
    """Six metres of colonnade along the quay under a strip of roof."""
    for x in (-2, 0, 2):
        h = 3.2 if not broken or x < 0 else (1.7 if x == 0 else 0.7)
        small_column(b, x, 0, -0.4, h, 0.3, 10)
    a, c = (-3, 3) if not broken else (-3, -0.6)
    w = c - a
    m = (a + c) / 2
    b.box(w, 0.5, 0.75, (m, 3.2, -0.4), layer="carved", skip="t")
    if not b.far:
        b.frieze([(c, 3.24, -0.79), (a, 3.24, -0.79)], 0.42, 0)
    b.box(w, 3.7, 0.3, (m, 0, 1.5), layer="plaster", skip="b")
    P = np.array([[(x, 3.72 + 0.62 * t, -0.95 + 2.75 * t) for x in (a, c)] for t in (0, 1)])
    b.grid(P, [[(x / 1.8, t * 1.55) for x in (a, c)] for t in (0, 1)], "scales", flip=True)
    b.face([(a, 3.7, -0.95), (c, 3.7, -0.95), (c, 4.32, 1.8), (a, 4.32, 1.8)][::-1], "carved")
    for s, x in ((-1, a), (1, c)):
        b.face([(x, 3.7, 1.6), (x, 3.7, -0.9), (x, 4.3, 1.75)][:: s], "carved")
    if broken and not b.far:
        for k in range(4):
            b.rubble((0.6 + k * 0.7, 0.3, 0.4 - 0.3 * k), (1.1, 0.7, 0.8), seed=k + 60)


def drum(b):
    with b.at(x=0.0):
        b.lathe([(0, -0.7), (0.72, -0.7), (0.72, 0.5), (0.5, 0.62), (0, 0.5)], 8 if b.far else 18, "painted", radius=None if b.far else (lambda a, y: 1 - 0.05 * (0.5 + 0.5 * math.cos(a * 9))), sharp=30)


def block(b):
    b.rubble((0, 0.1, 0), (1.7, 1.1, 1.2), "ashlar", seed=3)


def lamp(b):
    """A street lamp: a bronze stem, an open scallop, the light lying in it."""
    b.lathe([(0.24, 0), (0.24, 0.1), (0.07, 0.2), (0.055, 1.15), (0.16, 1.28)] if not b.far else [(0.2, 0), (0.06, 0.3), (0.08, 1.28)], 4 if b.far else 8, "bronze", sharp=60)
    b.lathe([(0.1, 1.24), (0.34, 1.42), (0.36, 1.48), (0.1, 1.34)] if not b.far else [(0.08, 1.24), (0.35, 1.46)], 6 if b.far else 12, "bronze", GILT, radius=None if b.far else (lambda a, y: 1 + 0.07 * math.cos(a * 6)), sharp=60)
    b.ball(0.21, (0, 1.56, 0), "nacre", glow=255, segs=5 if b.far else 10, rows=3 if b.far else 7)


def crystal(b):
    """A cluster of glowing crystals."""
    for k in range(3 if b.far else 6):
        a, lean = k * 2.4, 0.0 if k == 0 else 0.35 + 0.08 * k
        h, r = (1.9, 0.24) if k == 0 else (1.35 - 0.13 * k, 0.17 - 0.012 * k)
        with b.at(x=math.cos(a) * lean, z=math.sin(a) * lean, at=(math.cos(a) * 0.16 * (k > 0), -0.25, math.sin(a) * 0.16 * (k > 0))):
            b.lathe([(r * 0.8, 0), (r, h * 0.72), (0.0, h)], 6, "nacre", (0.5, 0.95, 0.9), sharp=1, glow=254)


def crack(b):
    """A rent in the cavern's roof, seen from below: a collar of broken rock, the day in it. Ten metres across; it faces down."""
    n = 11 if b.far else 26
    a = np.linspace(0, TAU, n + 1)[:-1]
    long = lambda t: 1 / math.hypot(math.cos(t), math.sin(t) * 3.4)
    hole = [(math.cos(t) * 4.2 * long(t) * (1 + 0.16 * math.sin(5 * t + 1) + 0.12 * math.sin(11 * t)), math.sin(t) * 4.2 * long(t) * (1 + 0.16 * math.sin(5 * t + 1) + 0.12 * math.sin(11 * t))) for t in a]
    with b.at(x=-math.pi / 2):
        # (-z of this frame looks down)
        rings = []
        for out, up, k in ((1.0, 1.6, 0), (1.0, -0.1, 1), (1.25, -0.6, 2), (1.8, 0.5, 3), (2.5, 5.5, 4)):
            rings.append([(x * out + (0.3 * math.sin(i * 2.3 + k) if k else 0), y * out * (1 + 0.1 * k) + (0.3 * math.cos(i * 1.7 + k) if k else 0), up + (0.3 * math.sin(i * 3.1 + k * 2) if k else 0)) for i, (x, y) in enumerate(hole)])
        P = np.array([r + [r[0]] for r in rings])
        b.grid(P, [[(i * 0.45, k * 0.8) for i in range(n + 1)] for k in range(5)], "core", (0.6, 0.62, 0.66), closed=True, flip=False)
        g = b.nrm[-1]
        if g[n + 1 + 2 * (n + 1)] @ np.array(b.m.to_3x3())[:, 2] > 0:
            b.nrm[-1], b.tris[-1] = -g, b.tris[-1][:, ::-1]
        # The day behind it, brightest along its middle and gone before the rock.
        p = [(x * k, y * k, 1.2) for k in (1.05, 0.5, 0.12) for x, y in hole]
        light = [(v, v, v) for v in (0.06, 0.62, 1.0) for _ in hole]
        tri = [t for ring in (0, n) for k in range(n) for t in ((ring + k, ring + n + k, ring + (k + 1) % n), (ring + (k + 1) % n, ring + n + k, ring + n + (k + 1) % n))]
        tri += [(2 * n, 2 * n + k + 1, 2 * n + k) for k in range(1, n - 1)]
        b.add(p, [(0, 0, -1)] * (3 * n), [(x / 5, y / 5) for x, y, _ in p], tri, "nacre", light, glow=252)


def models():
    """name, maker, where the ground lies (for how open each vertex is)."""
    return [
        ("house-a", house_a, 0), ("house-b", house_b, 0), ("house-c", house_c, 0), ("house-d", house_d, 0), ("house-ruin", house_ruin, 0), ("facade", facade, 0), ("mound", mound, None),
        ("tower", tower, 0), ("tower-broken", tower_broken, 0), ("beacon", beacon, 0), ("gate", gate, 0), ("bridge", bridge, None), ("bridge-broken", lambda b: bridge(b, True), None),
        ("stoa", stoa, 0), ("stoa-broken", lambda b: stoa(b, True), 0), ("column", column, 0), ("column-broken", lambda b: column(b, True), 0),
        ("drum", drum, None), ("block", block, None), ("lamp", lamp, None), ("crystal", crystal, None), ("crack", crack, None),
    ]
