# What stands in one place only in Atlantis (scripts/blender/atlantis.py), in the city's own metres round its middle:
# the rings of land and the cliff quarter's terraces (in sectors, so the unseen ones are not drawn), the temple hill with
# its stairs, the temple with its shell and pearl, the passage and the treasure room under it, the viaduct, the court.
# The measures are the plan's (src/ui/world/regions/atlantis/plan.ts), read by atlantis.py into `P`.
import math

import numpy as np

from atlantis_build import ACROSS, TAU, curve
from atlantis_town import GILT, scallop

RAD = math.pi / 180
SECTORS = 8


def wave(a, k, s):
    return math.sin(a * k + s)


def drift(a, r, y):
    """How the sand lies against a wall: higher and lower along it."""
    return 0.35 * wave(a, 9, 1.0) + 0.3 * wave(a, 23, 2.0) + 0.18 * wave(a, 41, 0.4)


def sunk(a, r):
    """Where the rings are cut by the grand canal the drifts run out under its bed."""
    return -2.0 * max(0.0, 1 - (abs(r * math.sin(a)) - 5.5) / 2.6) ** 2 if math.cos(a) < 0 else 0.0


def land(b, inner, outer, top, a0, a1, segs, coping=True, out_wall=True):
    """A stretch of ring: quay walls, their copings, the paving, and sand drifted against both feet."""
    f = lambda r: a0(r)
    g = lambda r: a1(r)
    k = 0.28
    b.swept([(inner, -2), (inner, top - 0.55)], segs, f, g, "ashlar", inside=True)
    b.swept([(inner - 0.12, top - 0.55), (inner - 0.12, top)], segs, f, g, "carved", inside=True)
    b.swept([(inner, top - 0.55), (inner - 0.12, top - 0.55)][::-1], segs, f, g, "carved", inside=True)
    b.swept([(inner + 0.7, top), (inner - 0.12, top)], segs, f, g, "carved")
    if out_wall:
        b.swept([(outer, -2), (outer, top - 0.55), (outer + 0.12, top - 0.55), (outer + 0.12, top)], segs, f, g, "ashlar")
        b.swept([(outer + 0.12, top), (outer - 0.7, top)], segs, f, g, "carved")
        b.swept([(outer - 0.7, top), (inner + 0.7, top)], segs, f, g, "paving")
        b.swept([(outer + 2.4, -0.75), (outer + 0.9, 0.25), (outer - 0.02, 0.95)], segs, f, g, "sand", drift=lambda a, r, y: drift(a, r, y) * (1.3 if r < outer + 1 else 0.3) + sunk(a, r))
    else:
        b.swept([(outer, top), (inner + 0.7, top)], segs, f, g, "paving")
    b.swept([(inner + 0.02, 0.95), (inner - 0.9, 0.25), (inner - 2.2, -0.75)], segs, f, g, "sand", drift=lambda a, r, y: drift(a + 1, r, y) * (1.3 if r > inner - 1 else 0.3) + sunk(a, r))


def steps_down(b, angle, r, top, inwards):
    """A landing stair from the quay down to the canal's bed, along the wall."""
    n = 10
    with b.at(y=-angle):
        # (x now runs outwards, z along the quay)
        s = -1 if inwards else 1
        for i in range(n):
            h = top * (1 - (i + 1) / (n + 1))
            b.box(1.5, h + 1.2, 0.52, (r + s * 0.72, -1.2, -2.6 + i * 0.52), layer="ashlar", top="paving", skip="b")


def sector_angles(i, gaps=()):
    return i * TAU / SECTORS, (i + 1) * TAU / SECTORS


def ring(P, name, i):
    def make(b):
        q = P["RINGS"][name]
        lo, hi = sector_angles(i)
        G = P["GRAND"]
        a0, a1 = (lambda r: lo), (lambda r: hi)
        # The grand canal cuts through at 180 degrees, the border between sectors 3 and 4.
        half = SECTORS // 2
        if i == half - 1:
            a1 = lambda r: math.pi - math.asin(G / r)
        if i == half:
            a0 = lambda r: math.pi + math.asin(G / r)
        land(b, q["inner"], q["outer"], q["top"], a0, a1, 14)
        for end, s in ((half - 1, 1), (half, -1)):
            if i != end:
                continue
            x0, x1 = -math.sqrt(q["outer"] ** 2 - G * G), -math.sqrt(q["inner"] ** 2 - G * G)
            z, t = s * G, q["top"]
            # Its walls face the canal: towards -z from the south bank, towards +z from the north.
            for y0, y1, z_, layer in ((-2, t - 0.55, z, "ashlar"), (t - 0.55, t, z - s * 0.12, "carved")):
                c = [(x1, y0, z_), (x0, y0, z_), (x0, y1, z_), (x1, y1, z_)]
                b.face(c if s > 0 else [c[1], c[0], c[3], c[2]], layer)
            c = [(x0, t, z - s * 0.12), (x1, t, z - s * 0.12), (x1, t, z + s * 0.7), (x0, t, z + s * 0.7)]
            b.face(c[::-1] if s > 0 else c, "carved")
            xs = np.linspace(x0, x1, 12)
            G_ = np.array([[(x, h + (0.3 * math.sin(x * 1.3 + s) + 0.2 * math.sin(x * 3.1)) * k, z - s * o) for x in xs] for h, o, k in ((0.8, -0.02, 1), (0.2, 0.7, 0.8), (-0.7, 1.7, 0))])
            b.grid(G_, G_[:, :, [0, 2]] / 3.4, "sand", flip=s > 0)
        if i in (1, 2, 5, 6):
            mid = (lo + hi) / 2 + 0.1
            steps_down(b, mid, q["outer"] if name == "a" else q["inner"], q["top"], name == "b")
    return make


def cliff(P, k, i):
    def make(b):
        q = P["CLIFF"][k]
        lo, hi = sector_angles(i)
        # The stretches left when the tunnels' gaps are cut out.
        parts = [(lo, hi)]
        for g in P["GAPS"]:
            for turn in (-TAU, 0, TAU):
                c0, c1 = (g["at"] - g["half"]) * RAD + turn, (g["at"] + g["half"]) * RAD + turn
                parts = [p for a, c in parts for p in ((a, min(c, c0)), (max(a, c1), c)) if p[1] - p[0] > 1e-3]
        for a, c in parts:
            land(b, q["inner"], q["outer"], q["top"], lambda r: a, lambda r: c, max(3, round((c - a) * 20)), out_wall=False)
            # Buttresses along the retaining wall, arches of shadow between them.
            n = max(1, int((c - a) * q["inner"] / 5.2))
            for j in range(n + 1):
                t = a + (c - a) * (j + 0.0) / n
                with b.at(y=-t):
                    b.box(0.7, q["top"] + 1.2, 1.1, (q["inner"] - 0.25, -1.5, 0), layer="ashlar", batter=0.12, skip="bt")
            for t, s in ((a, -1), (c, 1)):
                if min(abs(t - lo), abs(t - hi)) < 1e-6:
                    continue
                e = lambda r, y: (math.cos(t) * r, y, math.sin(t) * r)
                f = [e(q["inner"], -2), e(q["outer"], -2), e(q["outer"], q["top"]), e(q["inner"], q["top"])]
                b.face(f if s < 0 else [f[1], f[0], f[3], f[2]], "ashlar")
    return make


def hill(P):
    T, V = P["TERRACES"], P["VAULT"]
    def make(b):
        y = -2
        door = math.asin((V["passage"] + 0.3) / T[0]["r"])
        for k, t in enumerate(T):
            r, top = t["r"], t["top"]
            spans = [(math.pi / 2 + door, math.pi / 2 - door + TAU)] if k == 0 else [(0, TAU)]
            for a, c in spans:
                for part in range(4):
                    lo, hi = a + (c - a) * part / 4, a + (c - a) * (part + 1) / 4
                    f, g = (lambda _, lo=lo: lo), (lambda _, hi=hi: hi)
                    b.swept([(r + 0.35, y), (r, top - 0.75)], 18, f, g, "ashlar")
                    b.swept([(r + 0.02, top - 0.75), (r + 0.02, top - 0.25)], 18, f, g, "frieze", band=[0, 1, 2][k])
                    b.swept([(r, top - 0.25), (r + 0.22, top - 0.25), (r + 0.22, top)], 18, f, g, "carved")
            inner = T[k + 1]["r"] if k < 2 else 14.0
            for part in range(4):
                f, g = (lambda _, p=part: p * TAU / 4), (lambda _, p=part: (p + 1) * TAU / 4)
                b.swept([(r + 0.22, top), (r - 0.6, top)], 18, f, g, "carved")
                b.swept([(r - 0.6, top), (inner, top)], 18, f, g, "paving")
                if k == 0:
                    b.swept([(r + 2.6, -0.75), (r + 1.2, 0.2), (r + 0.3, 1.0)], 18, f, g, "sand", drift=lambda a, q, h: drift(a, q, h) * (1.3 if q < r + 1.3 else 0.3) * (0 if abs(a - math.pi / 2) < 0.13 else 1))
            # Buttresses, and a shell in every other bay.
            n = (28, 24, 20)[k]
            for j in range(n):
                t_ = (j + 0.5) * TAU / n
                if abs(t_ - math.pi) * r < 6.2 or (k == 0 and abs(t_ - math.pi / 2) * r < 4.2):
                    continue
                with b.at(y=-t_ - math.pi / 2, at=(math.cos(t_) * r, 0, math.sin(t_) * r)):
                    b.box(0.9, top - y - 0.75 if k else top + 1.25, 0.9, (0, y, -0.05 if k else -0.15), layer="ashlar", batter=0.1, skip="bk")
                    if j % 2 == 0:
                        m = math.pi * r / n * 2 * 0.5
                        scallop(b, m, top - 2.6 + (0.5 if k == 2 else 0), -0.2 + 0.0, 1.15, ribs=7, deep=0.3)
            y = top
        # The passage's own door in the south: an arch with a great shell over it.
        w = V["passage"]
        a = np.linspace(0, math.pi, 11)
        arch = [(-w, -1.2), (w, -1.2)] + [(math.cos(t) * w, 1.9 + math.sin(t) * w) for t in a]
        with b.at(y=math.pi, at=(0, 0, T[0]["r"] + 0.1)):
            b.prism([(-3.3, -1.2), (3.3, -1.2), (3.1, 4.9), (-3.1, 4.9)], -0.75, 0.3, "ashlar", holes=[arch], back=False)
            b.box(6.8, 0.35, 1.4, (0, 4.85, -0.3), layer="carved", bevel=0.06)
            scallop(b, 0, 5.2, -0.3, 1.7, ribs=9, deep=0.5)
            scallop(b, 0, 5.2, -0.3, 1.7, math.pi, ribs=9, deep=0.3)
    return make


def stairs(P):
    S, top = P["STAIRS"], P["TEMPLE_FLOOR"]
    def make(b):
        n = 52
        run, rise = (S["to"] - S["from"]) / n, top / n
        h = S["half"]
        pr = b.rng.random(n)
        u = h * 2 / ACROSS["carved"]
        for i in range(n):
            x, y = S["from"] + run * i, rise * i
            b.face([(x, y, -h), (x, y, h), (x, y + rise, h), (x, y + rise, -h)], "carved", (0.72, 0.72, 0.72), shift=(pr[i], pr[i]))
            b.face([(x, y + rise, -h), (x, y + rise, h), (x + run + 0.02, y + rise, h), (x + run + 0.02, y + rise, -h)], "carved", (0.84, 0.83, 0.79), shift=(pr[i], pr[i] * 3))
        # Cheek walls in four great steps, a carved band along each, a scroll of shell at the foot.
        for s in (-1, 1):
            for k in range(4):
                x0, x1 = S["from"] - 0.4 + k * 5.2, S["from"] - 0.4 + (k + 1) * 5.2
                t = 1.6 + k * 3.9
                x1 = min(x1, -13.4)
                b.box(x1 - x0, t + 2, 1.9, ((x0 + x1) / 2, -2, s * (h + 0.95)), layer="ashlar", bevel=0.1, skip="b")
                z = s * (h + 0.95)
                b.frieze([(x0 - 0.02, t - 0.85, z - 0.97), (x0 - 0.02, t - 0.85, z + 0.97)], 0.62, 0)
                zo = s * (h + 1.92)
                c = [(x1, t - 0.85, zo), (x0, t - 0.85, zo)]
                b.frieze(c if s < 0 else c[::-1], 0.62, 0)
            with b.at(y=math.pi / 2, at=(S["from"] - 0.45, 0, s * (h + 0.95))):
                scallop(b, 0, -0.1, 0, 0.95, ribs=7, deep=0.35)
    return make


def temple(P):
    F, V, Q = P["TEMPLE_FLOOR"], P["VAULT"], P["PEARL"]
    def make(b):
        # Three steps round the floor.
        for k, (r, y) in enumerate(((15.3, 12.33), (14.95, 12.66), (14.6, 13.0))):
            for part in range(4):
                f, g = (lambda _, p=part: p * TAU / 4), (lambda _, p=part: (p + 1) * TAU / 4)
                b.swept([(r, y - 0.34), (r, y), (r - 0.4, y)], 20, f, g, "carved")
        # The floor: paving, a ring of mosaic, the hole of the shaft behind the pearl.
        s = V["shaft"]
        circle = lambda r, n, x=0, z=0: [(x + math.cos(t) * r, z + math.sin(t) * r) for t in np.linspace(0, TAU, n + 1)[:-1]]
        def disc(outer, inner, layer):
            """A flat ring of floor between two outlines."""
            from mathutils import Vector
            from mathutils.geometry import tessellate_polygon
            loops = [outer] + inner
            flat = np.array([p for l in loops for p in l])
            tri = np.array(tessellate_polygon([[Vector((x, z, 0)) for x, z in l] for l in loops])).reshape(-1, 3)
            b.add(np.column_stack([flat[:, 0], np.full(len(flat), F), flat[:, 1]]), np.tile((0, 1, 0), (len(flat), 1)), flat / ACROSS[layer], tri, layer)
        disc(circle(14.3, 56), [circle(11.0, 48)], "paving")
        disc(circle(11.0, 48), [circle(8.6, 40)], "mosaic")
        disc(circle(8.6, 40), [circle(s["r"], 18, s["x"], s["z"])], "paving")
        # A lip of bronze round the shaft.
        b.lathe([(s["r"] + 0.45, F), (s["r"] + 0.4, F + 0.22), (s["r"] + 0.05, F + 0.26), (s["r"] - 0.02, F - 0.1)], 24, "bronze", GILT, at=(s["x"], 0, s["z"]), sharp=50)
        # The ring beam over the columns, fallen in the south-east and open over the stairs.
        for lo, hi in ((-2.72, -1.22), (-0.28 + 0.0, 0.25), (1.05, 2.72)):
            n = max(4, round((hi - lo) * 14))
            f, g = (lambda _: lo), (lambda _: hi)
            y = F + 8
            b.swept([(14.0, y), (14.0, y + 0.55)], n, f, g, "carved")
            b.swept([(14.05, y + 0.55), (14.05, y + 1.5)], n, f, g, "frieze", band=0)
            b.swept([(14.05, y + 1.5), (14.45, y + 1.6), (14.5, y + 1.95)], n, f, g, "carved")
            b.swept([(14.5, y + 1.95), (11.5, y + 2.5)], n, f, g, "scales")
            b.swept([(11.95, y), (11.95, y + 1.6), (11.5, y + 1.7), (11.5, y + 2.5)], n, f, g, "carved", inside=True)
            b.swept([(11.95, y), (14.0, y)], n, f, g, "carved", inside=False)
            for t, way in ((lo, -1), (hi, 1)):
                e = lambda r, h: (math.cos(t) * r, h, math.sin(t) * r)
                c = [e(11.95, y), e(14.0, y), e(14.45, y + 1.95), e(11.5, y + 2.5)]
                b.face(c if way < 0 else [c[1], c[0], c[3], c[2]], "core")
            # Horns of gilded bronze along its crest.
            for t in np.arange(lo + 0.12, hi - 0.05, 0.3):
                o, d = np.array((math.cos(t) * 13.9, y + 1.95, math.sin(t) * 13.9)), np.array((math.cos(t), 0, math.sin(t)))
                b.tube([o, o + d * 0.25 + (0, 0.55, 0), o + d * 0.1 + (0, 1.15, 0), o - d * 0.3 + (0, 1.6, 0)], [0.2, 0.17, 0.1, 0.01], 6, "bronze", GILT, caps=False)
        for k in range(9):
            t = 0.3 + k * 0.08
            r = 11.5 + (k * 1.7 % 4.5)
            b.rubble((math.cos(t) * r, F + 0.35, math.sin(t) * r), (1.5 - 0.06 * k, 0.9, 1.1), "carved" if k % 2 else "core", seed=k + 90)
        # The pearl's stand: a round altar, and arms of bronze curling up to hold it.
        x, z = Q["x"], Q["z"]
        b.lathe([(2.5, F), (2.5, F + 0.3), (2.2, F + 0.34), (1.5, F + 0.6), (1.25, F + 1.5), (1.7, F + 2.3), (1.95, F + 2.5), (1.95, F + 2.75), (0, F + 2.8)], 28, "carved", at=(x, 0, z))
        b.frieze([(x + math.cos(t) * 2.53, F + 0.0, z + math.sin(t) * 2.53) for t in np.linspace(TAU, 0, 29)[:-1]], 0.3, 0, closed=True)
        for k in range(8):
            t = k * TAU / 8
            d, side = np.array((math.cos(t), 0, math.sin(t))), np.array((-math.sin(t), 0, math.cos(t)))
            o = np.array((x, F + 2.6, z))
            pts = [o + d * 1.1, o + d * 1.75 + (0, 0.35, 0), o + d * 2.0 + (0, 1.3, 0) + side * 0.2, o + d * 1.86 + (0, 2.5, 0) + side * 0.5, o + d * 1.5 + (0, 3.5, 0) + side * 0.95, o + d * 1.7 + (0, 4.15, 0) + side * 1.25, o + d * 2.15 + (0, 4.0, 0) + side * 1.3]
            b.tube(curve(pts, 11), np.linspace(0.34, 0.045, 12), 7, "bronze", GILT)
        b.ball(Q["r"], (x, Q["y"], z), "nacre", glow=253, segs=32, rows=18)
    return make


def shell(P):
    S = P["SHELL"]
    def make(b):
        ribs, n, rows = 17, 17 * 7, 13
        cracked = {12: 0.66, 13: 0.5, 3: 0.86}
        def at(i, j, back=0.0, rows=rows):
            t, v = i / n, j / rows
            u = t * 2 - 1
            a = u * 1.66
            k = t * ribs
            w = abs(math.cos(k * math.pi))  # 1 in the furrows, 0 on the ribs
            rib = min(ribs - 1, int(k))
            edge = cracked.get(rib, 1.0)
            if edge < 1:
                edge += 0.05 * math.sin(k * 23) + 0.03 * math.sin(k * 57)
            # Taller than wide, its edge scalloped.
            reach = math.sqrt((math.cos(a) * S["reach"]) ** 2 + (math.sin(a) * S["side"]) ** 2)
            r = reach * v * edge * (1 + 0.045 * (1 - w) * v)
            f = v * edge
            cup = math.sin(f * 1.9) * 4.4 - f * f * 5.6
            x = S["x"] + 1.2 + cup + (w - 0.5) * 1.05 * f ** 0.8 + back * (0.5 + 0.35 * f)
            return x, S["y"] + math.cos(a) * r, math.sin(a) * r
        # (its back, plain stone, in longer pieces)
        for back, rows in ((0.0, rows), (1.0, 6)):
            G = np.array([[at(i, j, back, rows) for i in range(n + 1)] for j in range(rows + 1)])
            UV = np.array([[(i / n * ribs * 0.5, j / rows * S["reach"] / 2.6) for i in range(n + 1)] for j in range(rows + 1)])
            b.grid(G, UV, "nacre" if not back else "carved", (1, 1, 1) if not back else (0.92, 0.88, 0.84), flip=bool(back))
            b.edge = G[-1] if not back else (b.edge, G[-1])
        # Its rim, gilded where whole.
        f, k = b.edge
        rim = np.array([k, f + (f - k) * 0.06, f])
        L = np.array([[(i * 0.12, j * 0.3) for i in range(n + 1)] for j in range(3)])
        b.grid(rim, L, "bronze", GILT, flip=False)
        # The hinge: two wings of stone and a knot of scrolls.
        for s in (-1, 1):
            b.box(2.4, 1.9, 5.2, (S["x"] + 1.3, S["y"] - 0.5, s * 4.3), layer="carved", batter=0.25, bevel=0.15)
            b.frieze([(S["x"] + 0.18, S["y"] + 0.35, s * 4.3 - 2.4), (S["x"] + 0.18, S["y"] + 0.35, s * 4.3 + 2.4)], 0.7, 3)
        b.ball(1.5, (S["x"] + 1.2, S["y"] + 0.3, 0), "bronze", GILT, size=(1, 0.8, 1.5), segs=18, rows=10)
    return make


def vault(P):
    V, T, F = P["VAULT"], P["TERRACES"], P["TEMPLE_FLOOR"]
    def make(b):
        w, R, H = V["passage"], V["r"], V["height"]
        s = V["shaft"]
        # The passage, seen from inside: floor, walls and a round vault, ribs of stone across it.
        z0, z1 = R - 0.35, T[0]["r"] + 0.3
        a = np.linspace(0, math.pi, 13)
        line = [(w, 0.15), (w, 1.9)] + [(math.cos(t) * w, 1.9 + math.sin(t) * w) for t in a[1:-1]] + [(-w, 1.9), (-w, 0.15)]
        zs = np.linspace(z0, z1, 9)
        G = np.array([[(x, y, z) for z in zs] for x, y in line])
        run = np.concatenate([[0], np.cumsum([math.dist(p, q) for p, q in zip(line, line[1:])])])
        b.grid(G, [[(z / 2.6, u / 2.6) for z in zs] for u in run], "ashlar", flip=False)
        inside = b.nrm[-1]
        if (inside[len(inside) // 2] @ np.array([0, -1, 0])) < 0:
            b.nrm[-1], b.tris[-1] = -inside, b.tris[-1][:, ::-1]
        b.face([(w, 0.15, z0), (-w, 0.15, z0), (-w, 0.15, z1 + 1.5), (w, 0.15, z1 + 1.5)], "sand")
        for z in np.linspace(z0 + 1.2, z1 - 1.5, 6):
            pts = [(x * 0.97, y, z) for x, y in line]
            b.tube(pts, 0.17, 6, "carved", caps=False)
        # The room: a round wall, a dome of mosaic, the shaft going up out of it.
        cut = math.asin(w / R)
        f, g = (lambda _: math.pi / 2 + cut), (lambda _: math.pi / 2 - cut + TAU)
        b.swept([(R, 0), (R, 2.6)], 44, f, g, "ashlar", inside=True)
        b.swept([(R, 2.6), (R, 3.3)], 44, f, g, "frieze", inside=True, band=2)
        rows, segs = 12, 48
        D, UV = [], []
        for j in range(rows + 1):
            t = j / rows * math.pi / 2
            D.append([(math.cos(q) * R * math.cos(t), 3.3 + math.sin(t) * (H - 3.3), math.sin(q) * R * math.cos(t)) for q in np.linspace(0, TAU, segs + 1)])
            UV.append([(i / segs * 20, j / rows * 4) for i in range(segs + 1)])
        b.grid(np.array(D), np.array(UV), "mosaic")
        n, p = b.nrm[-1], b.pos[-1]
        if n[len(n) // 2] @ (np.array([0, 2.0, 0]) - p[len(n) // 2]) < 0:
            b.nrm[-1], b.tris[-1] = -n, b.tris[-1][:, ::-1]
        # Open where the shaft goes up: what lies within it goes, and what reaches in is drawn back to its edge.
        first = b.count - len(p)
        t3 = b.tris[-1] - first
        off = p[:, [0, 2]] - (s["x"], s["z"])
        d, edge = np.hypot(off[:, 0], off[:, 1]), s["r"] + 0.1
        b.tris[-1] = b.tris[-1][(d[t3] >= edge).any(1)]
        for k in np.nonzero(d < edge)[0]:
            x, z = (s["x"], s["z"]) + off[k] / max(d[k], 1e-6) * edge
            q, t = math.atan2(z, x) % TAU, math.acos(min(1, math.hypot(x, z) / R))
            if abs(q - math.atan2(p[k, 2], p[k, 0]) % TAU) < 3:
                b.uv[-1][k] = (q / TAU * 20, t / (math.pi / 2) * 4)
            p[k] = (x, 3.3 + math.sin(t) * (H - 3.3), z)
        b.prism([(-w - 0.5, 1.9), (w + 0.5, 1.9), (w + 0.5, 4.1), (-w - 0.5, 4.1)], R * math.cos(cut) - 0.1, R + 0.5, "ashlar", holes=[[(math.cos(t) * w * 0.999, 1.91 + math.sin(t) * w * 0.99) for t in a]])
        b.lathe([(s["r"], F - 0.1), (s["r"], 5.8)][::-1], 32, "ashlar", at=(s["x"], 0, s["z"]), inside=True)
        # Its collar of carved stone, a hand below the ceiling where that is lowest.
        b.lathe([(s["r"], 5.8), (s["r"] + 0.28, 5.8), (s["r"] + 0.28, 6.15), (s["r"] + 0.16, 6.25), (s["r"] + 0.16, 7.5)], 32, "carved", at=(s["x"], 0, s["z"]))
        b.lathe([(R + 0.1, 0.12), (0, 0.12)], 40, "mosaic")
        for k in range(8):
            t = k * TAU / 8 + TAU / 16
            b.lathe([(0.34, 0.1), (0.34, 0.5), (0.24, 0.55), (0.3, 2.6), (0.48, 2.95), (0.48, 3.25)], 10, "painted", at=(math.cos(t) * (R - 0.4), 0, math.sin(t) * (R - 0.4)))
        # The treasure: heaps of coins, jars, chests, a great crown of a shell on a pillar.
        for k, (x, z, r, h) in enumerate(((-3.6, -2.2, 2.3, 1.5), (-1.0, -4.2, 2.0, 1.2), (3.6, -3.0, 2.0, 1.3), (-4.2, 1.6, 1.5, 0.9), (4.4, 2.0, 1.3, 0.7))):
            q = np.linspace(0, TAU, 25)
            G = np.array([[(x + math.cos(t) * r * v * (1 + 0.14 * math.sin(3 * t + k)), 0.1 + h * (1 - v ** 1.3) + 0.05 * math.sin(t * 7 + v * 9), z + math.sin(t) * r * v * (1 + 0.14 * math.sin(3 * t + k))) for t in q] for v in np.linspace(0, 1, 7)])
            b.grid(G, G[:, :, [0, 2]] / 0.7, "gold", (1.25, 1.15, 0.95), closed=True)
        for k, (x, z, t) in enumerate(((-2.2, -3.0, 0.4), (2.0, -4.3, -0.5), (-4.7, -0.3, 1.5))):
            with b.at(y=t, at=(x, 0.55 + 0.3 * (k == 0), z)):
                b.box(1.3, 0.7, 0.8, layer="painted", tint=(0.5, 0.42, 0.36), skip="b")
                b.box(1.36, 0.1, 0.86, (0, 0.28, 0), layer="bronze", tint=GILT, skip="bt")
                b.box(1.2, 0.12, 0.7, (0, 0.66, 0), layer="gold", tint=(1.3, 1.2, 1), skip="b")
                with b.at(x=-1.05, at=(0, 0.72, 0.4)):
                    b.box(1.32, 0.16, 0.8, (0, 0, 0.0 - 0.4), layer="painted", tint=(0.5, 0.42, 0.36), skip="")
        jar = [(0.13, 0), (0.3, 0.35), (0.38, 0.75), (0.28, 1.1), (0.12, 1.28), (0.13, 1.45), (0.2, 1.52)]
        for k, (x, z, lean) in enumerate(((5.2, -0.9, 0), (4.9, -0.1, 0), (-5.3, 2.9, 0), (-2.9, 4.6, 0), (2.7, 4.7, 0), (1.3, -3.2, 1.45), (-1.2, -2.2, 1.5))):
            with b.at(x=lean, y=k * 1.3, at=(x, 0.15 + (0.35 if lean else 0), z)):
                b.lathe(jar, 12, "painted", (1.1, 0.9, 0.75), sharp=180)
        b.lathe([(0.9, 0.1), (0.9, 0.4), (0.5, 0.5), (0.42, 1.5), (0.7, 1.7), (0.7, 1.85), (0, 1.85)], 36, "carved", at=(-1.4, 0, 0.3))
        b.ball(0.5, (-1.4, 2.35, 0.3), "nacre", glow=254, segs=40, rows=24)
        for t in (0.9, 2.3, 3.9, 5.5):
            b.ball(0.16, (math.cos(t) * (R - 0.75), 2.5, math.sin(t) * (R - 0.75)), "nacre", glow=255, segs=20, rows=12)
    return make


def viaduct(P):
    Q = P["VIADUCT"]
    def make(b):
        h, top, half = Q["span"] / 2, Q["top"], Q["half"]
        r, i = Q["from"], 0
        arch = [(math.cos(t) * (h - 0.85), top - 4.0 + math.sin(t) * (h - 0.85)) for t in np.linspace(0, math.pi, 15)]
        while r > Q["to"] - 1:
            b.box(half * 2, top - 3.6, 1.7, (0, -1.2, -r), layer="ashlar", batter=0.0, skip="bt")
            b.box(half * 2 + 0.3, 0.35, 2.0, (0, top - 4.5, -r), layer="carved", bevel=0.06, skip="")
            if i == 3:
                # The fallen span: its two stumps, its stones below.
                for k in range(9):
                    b.rubble((b.rng.uniform(-2, 2), 0.3 + 0.4 * (k % 3), -r + h + b.rng.uniform(-2.3, 2.3)), b.rng.uniform(0.9, 2.1, 3), "ashlar" if k % 2 else "core", seed=k + 30)
            elif r - Q["span"] > Q["to"] - 1:
                with b.at(y=math.pi / 2, at=(0, 0, -r + h)):
                    line = [(-h, top - 4.0), (-h + 0.85, top - 4.0)] + arch[::-1][1:-1] + [(h - 0.85, top - 4.0), (h, top - 4.0), (h, top - 0.3), (-h, top - 0.3)]
                    b.prism(line, -half, half, "ashlar", smooth=25, skip_side=lambda p, q: p[1] > top - 0.4 and q[1] > top - 0.4)
                b.box(half * 2 + 0.4, 0.3, Q["span"], (0, top - 0.3, -r + h), layer="carved", top="paving", skip="fk")
                for s in (-1, 1):
                    b.box(0.3, 0.75, Q["span"], (s * (half - 0.05), top, -r + h), layer="carved", skip="bfk")
                    c = [(s * (half + 0.11), top + 0.08, -r), (s * (half + 0.11), top + 0.08, -r + Q["span"])]
                    b.frieze(c[::-1] if s > 0 else c, 0.55, 0)
            r -= Q["span"]
            i += 1
    return make


def court(P):
    C, top = P["COURT"], P["RINGS"]["b"]["top"]
    def make(b):
        t = C["angle"] * RAD
        x, z = math.cos(t) * C["r"], math.sin(t) * C["r"]
        out, wide = C["reach"] + 0.8, C["reach"] - 0.55
        b.lathe([(out, top - 0.1), (out, top + 0.16), (wide, top + 0.17)], 44, "carved", at=(x, 0, z))
        b.lathe([(wide, top + 0.17), (wide, top + 0.09)], 44, "carved", at=(x, 0, z), inside=True)
        rows = 3
        q = np.linspace(0, TAU, 45)
        G = np.array([[(x + math.cos(a) * r, top + 0.09, z + math.sin(a) * r) for a in q] for r in np.linspace(0, wide, rows)])
        b.grid(G, [[(0.5 + math.cos(a) * r * 0.5, 0.5 + math.sin(a) * r * 0.5) for a in q] for r in np.linspace(0, 0.985, rows)], "medal", N=np.tile((0, 1, 0), (rows, 45, 1)))
    return make


def models(P):
    out = []
    for i in range(SECTORS):
        for name in ("a", "b"):
            out.append((f"at-ring-{name}-{i}", ring(P, name, i), None))
        for k in range(3):
            out.append((f"at-cliff-{k}-{i}", cliff(P, k, i), None))
    return out + [("at-hill", hill(P), None), ("at-stairs", stairs(P), None), ("at-temple", temple(P), None), ("at-shell", shell(P), None), ("at-vault", vault(P), None), ("at-viaduct", viaduct(P), None), ("at-court", court(P), None)]
