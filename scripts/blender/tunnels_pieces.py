# The pieces that dress the tunnels (scripts/blender/tunnels.py), each a function that fills a Build. How each is set
# (regions/tunnels/plan.ts): "hang" from its origin downwards; "grow" out of a wall along +y; "stand" on a floor, y up;
# "ring" round a tunnel 4 m in radius, its middle the origin and z along the way; "swim" nose to -z.
import math

import numpy as np

from tunnels_build import TAU, UP, spline, turn, unit, v3

# What a vertex gives of light (regions/tunnels/stuff.ts reads the same numbers).
CRYSTAL, LAMP, MARK, TIP = 1, 2, 3, 4


def tone(rng, base, spread=0.12):
    return np.clip(np.array(base) * (1 + (rng.random() - 0.5) * 2 * spread), 0, 2)


# ------------------------------------------------------------------ roots and lake weed


def root(b, start, way, length, r, depth=0, hang=1.0, sway0=0.0):
    """One root that wanders, thins and lets smaller ones go."""
    rng, n = b.rng, max(4, int(length * (4.2 if r > 0.045 else 3.2)))
    p, d, pts = np.array(start, dtype=float), unit(way), []
    for i in range(n + 1):
        pts.append(p.copy())
        d = unit(d + (rng.random(3) - 0.5) * 0.62 + v3(0, -0.16 * hang, 0))
        p = p + d * length / n
    k = np.linspace(0, 1, n + 1)
    radii = r * (1 - k) ** 0.75 * (1 + 0.16 * np.sin(k * 23 + rng.random() * 6)) + 0.003
    sway = sway0 + k ** 1.6 * 0.10 * length / 3
    b.tube(np.array(pts), radii, 8 if r > 0.08 else 6 if r > 0.045 else 4 if r > 0.016 else 3, "bark", lumps=0.22, sway=sway, tint=tone(rng, (1, 1, 1), 0.2), phase=rng.random())
    if depth < 2:
        for _ in range({0: 5, 1: 2}[depth]):
            j = int(n * (0.15 + rng.random() * 0.7))
            a = rng.random() * TAU
            root(b, pts[j], v3(math.cos(a), -0.5 - rng.random(), math.sin(a)), length * (0.28 + rng.random() * 0.3), radii[j] * 0.5, depth + 1, hang, sway[j])


def roots(seed_len, many, wide):
    def make(b):
        rng = b.rng
        for i in range(many):
            a, o = rng.random() * TAU, rng.random() ** 0.6 * wide
            root(b, (math.cos(a) * o, 0.35, math.sin(a) * o), v3(math.cos(a) * 0.25, -1, math.sin(a) * 0.25), seed_len * (0.55 + rng.random() * 0.6), 0.05 + rng.random() * 0.075)
    return make


def knot(b):
    """A thick root that comes out of the rock, runs along it and goes in again, with its thin ones."""
    rng = b.rng
    for k in range(3):
        x0 = -2.1 + rng.random() * 0.5
        pts = spline([(x0, -0.35, (k - 1) * 0.5), (x0 + 0.9, 0.10 + rng.random() * 0.15, (k - 1) * 0.35 + rng.random() * 0.4), (0.2, 0.18, (k - 1) * 0.3 - rng.random() * 0.4), (1.3, 0.08 + rng.random() * 0.15, (1 - k) * 0.4), (2.4, -0.4, (1 - k) * 0.8)], 22)
        r = 0.17 - k * 0.035
        b.tube(pts, r * (1 + 0.14 * np.sin(np.arange(23) * 1.3 + k)), 9, "bark", lumps=0.25, tint=tone(rng, (1, 1, 1), 0.2))
        for _ in range(4):
            p = pts[rng.integers(4, 19)]
            root(b, p, v3(rng.random() - 0.5, -0.3, rng.random() - 0.5), 0.7 + rng.random() * 0.6, 0.035, 1, 0.8)


def moss(b):
    """A curtain of weed that hangs from a ledge."""
    rng = b.rng
    for i in range(13):
        x, z, long = (rng.random() - 0.5) * 1.5, (rng.random() - 0.5) * 0.5, 0.6 + rng.random() ** 1.5 * 1.7
        n = 7
        k = np.linspace(0, 1, n)
        path = np.stack([x + np.sin(k * 3 + i) * 0.08, 0.15 - k * long, z + np.cos(k * 2.6 + i) * 0.08], 1)
        a = rng.random() * TAU
        b.leaf(path, 0.055 * np.sin(np.clip(k * 1.05 + 0.12, 0, 1) * math.pi) ** 0.6 + 0.006, (math.cos(a), 0.1, math.sin(a)), curl=0.3, sway=k ** 1.4 * 0.16 * long, tint=tone(rng, (0.8, 1.0, 0.75), 0.25), phase=rng.random())


def grass(b):
    """A tuft of ribbon weed."""
    rng = b.rng
    for i in range(18):
        a, long, o = rng.random() * TAU, 0.45 + rng.random() * 0.95, rng.random() * 0.24
        k = np.linspace(0, 1, 5)
        out = o + k ** 2 * long * (0.15 + rng.random() * 0.4)
        path = np.stack([np.cos(a) * out, k * long - 0.08, np.sin(a) * out], 1)
        b.leaf(path, 0.034 * (1 - k ** 2.2) + 0.003, (math.cos(a), 0.3, math.sin(a)), curl=0.25, thin=True, sway=k ** 1.5 * 0.13 * long, tint=tone(rng, (0.85, 1.05, 0.7), 0.3), phase=rng.random())


def kelp(tall, blades, stems):
    """Tall weed: bent stems thick with long blades to the very top, little floats at their feet."""
    def make(b):
        rng = b.rng
        for s in range(stems):
            high = tall * (1 - s * 0.14 - rng.random() * 0.08)
            a0, lean = s / stems * TAU + rng.random(), 0.35 + rng.random() * 0.6
            k = np.linspace(0, 1, 12)
            stem = np.stack([np.cos(a0) * (0.10 + k ** 1.6 * lean) + np.sin(k * 6 + s * 2) * 0.16 * k, k * high - 0.1, np.sin(a0) * (0.10 + k ** 1.6 * lean) + np.cos(k * 5 + s * 2) * 0.16 * k], 1)
            sway = k ** 1.5 * 0.75 * high / 6
            b.tube(stem, 0.024 * (1 - k * 0.6), 4, "leaf", sway=sway, tint=(0.75, 0.7, 0.4), phase=s * 0.31)
            for i in range(blades):
                u = 0.05 + 0.95 * ((i + rng.random() * 0.6) / blades) ** 0.85
                j = min(10, int(u * 11))
                f = u * 11 - j
                p, sw = stem[j] * (1 - f) + stem[j + 1] * f, sway[j] * (1 - f) + sway[j + 1] * f
                a, long = i * 2.4 + rng.random() * 0.9, (0.9 + rng.random() * 0.8) * (1 - 0.25 * u) * min(1, tall / 4.5)
                q = np.linspace(0, 1, 5)
                out, side = v3(math.cos(a), 0, math.sin(a)), v3(-math.sin(a), 0, math.cos(a))
                reach = 0.34 + rng.random() * 0.3
                # The water carries the blades: out from the stem, then up, a slow wave along them.
                path = p + out * (np.sin(q * 1.9) * long * reach)[:, None] + UP * ((q ** 1.35 * 0.86 - 0.05 * np.sin(q * 5)) * long)[:, None] + side * (np.sin(q * 5 + i) * 0.07 * long)[:, None]
                b.leaf(path, 0.062 * np.sin(np.clip(q * 0.9 + 0.14, 0, 1) * math.pi) ** 0.55 * min(1, tall / 5) + 0.003, out + UP * 0.2, curl=0.55, cup=0.3, thin=i % 2 == 1, sway=sw + q ** 1.5 * 0.2, tint=tone(rng, (1.05, 0.78, 0.50) if i % 3 else (0.62, 0.78, 0.5), 0.25), phase=s * 0.31)
                if i % 3 == 0:
                    with b.at(p + out * 0.06, size=0.034):
                        b.lathe([(0, -1.3), (1, -0.1), (0, 1.3)], 5, "leaf", sharp=180, sway=sw, tint=(1.25, 1.15, 0.6), phase=s * 0.31)
    return make


# ------------------------------------------------------------------ crystals and living lights


def prism(b, foot, way, long, r, tint, sides=6):
    """A crystal: six uneven faces and a point a little off its middle."""
    rng = b.rng
    way = unit(way)
    u = unit(np.cross(way, UP if abs(way[1]) < 0.9 else (1, 0, 0)))
    w = np.cross(way, u)
    a = np.arange(sides) / sides * TAU + (rng.random(sides) - 0.5) * 0.35
    rr = r * (0.82 + rng.random(sides) * 0.36)
    ring = lambda at, k: [foot + way * at + (u * math.cos(a[i]) + w * math.sin(a[i])) * rr[i] * k for i in range(sides)]
    low, mid = ring(-0.15 * long, 0.8), ring(long * 0.74, 1.0)
    mid = [p + way * (rng.random() - 0.5) * r * 0.9 for p in mid]
    tip = foot + way * long + (u * (rng.random() - 0.5) + w * (rng.random() - 0.5)) * r * 0.7
    for i in range(sides):
        j = (i + 1) % sides
        shade = tint * (0.85 + rng.random() * 0.3)
        b.flat([low[i], low[j], mid[j], mid[i]], "crystal", tint=shade * np.array([0.35, 0.35, 1.0, 1.0])[:, None], glow=CRYSTAL)
        b.flat([mid[i], mid[j], tip], "crystal", tint=shade * np.array([1.0, 1.0, 1.35])[:, None], glow=CRYSTAL)


def crystals(many, tall, wide, spread):
    def make(b):
        rng = b.rng
        for i in range(many):
            k = i / max(1, many - 1)
            a, o = i * 2.4 + rng.random(), wide * k ** 0.7
            way = v3(math.cos(a) * spread * (0.25 + k), 1, math.sin(a) * spread * (0.25 + k))
            long = tall * (1 - 0.72 * k) * (0.8 + rng.random() * 0.4)
            prism(b, v3(math.cos(a) * o, 0, math.sin(a) * o), way, long, long * (0.10 + rng.random() * 0.06) + 0.012, np.ones(3) * (0.9 + rng.random() * 0.2))
    return make


def anemone(b):
    """A tube anemone: a soft foot and a crown of fine arms with lit ends."""
    rng = b.rng
    b.lathe([(0.10, -0.05), (0.075, 0.05), (0.07, 0.16), (0.10, 0.25), (0.115, 0.28), (0.05, 0.275), (0, 0.26)], 12, "sponge", sharp=180, tint=(0.42, 0.30, 0.46))
    for i in range(30):
        ring, a = i % 2, i / 30 * TAU + rng.random() * 0.1
        long, out = 0.30 + rng.random() * 0.16, 0.5 + ring * 0.45
        k = np.linspace(0, 1, 6)
        o = 0.085 + k * long * out * (1 - 0.25 * k)
        path = np.stack([np.cos(a) * o, 0.27 + np.sin(k * 1.9) * long * (0.75 - ring * 0.3), np.sin(a) * o], 1)
        glow = np.where(np.linspace(0, 1, 6) > 0.7, TIP, 0)
        b.tube(path, 0.0085 * (1 - 0.45 * k), 3, "plain", sway=k ** 1.4 * 0.05, tint=(0.55, 0.5, 0.72), phase=i * 0.37 % 1, glow=np.broadcast_to(glow[:, None], (6, 4)))


def lights(b):
    """A spray of little stalks, a lit bead on each."""
    rng = b.rng
    for i in range(15):
        a, long, lean = i * 2.4, 0.16 + rng.random() * 0.42, 0.25 + rng.random() * 0.5
        k = np.linspace(0, 1, 5)
        o = 0.03 + 0.14 * (i / 15) + k ** 1.5 * long * lean
        path = np.stack([np.cos(a) * o, k * long - 0.03, np.sin(a) * o], 1)
        b.tube(path, 0.008 * (1 - 0.4 * k), 3, "plain", sway=k * 0.045, tint=(0.25, 0.42, 0.45), phase=i * 0.37 % 1)
        with b.at(path[-1], size=0.021 + rng.random() * 0.018):
            b.lathe([(0, -1), (0.9, -0.4), (0.85, 0.6), (0, 1.15)], 6, "plain", sharp=180, glow=TIP, sway=0.045, phase=i * 0.37 % 1)


# ------------------------------------------------------------------ coral


def branch(b, p, d, r, long, left, tint):
    rng = b.rng
    n = 3
    pts, q = [p.copy()], p.copy()
    for _ in range(n - 1):
        d = unit(d + (rng.random(3) - 0.5) * 0.35 + v3(0, 0.12, 0))
        q = q + d * long / (n - 1)
        pts.append(q.copy())
    tip = left == 0
    k = np.linspace(0, 1, n)
    b.tube(np.array(pts), r * (1 - k * (0.55 if tip else 0.22)), 5, "coral", lumps=0.12, tint=np.outer(1 + k * (0.7 if tip else 0.1), tint))
    if tip:
        with b.at(pts[-1], size=r * 0.45):
            b.lathe([(0.98, -0.3), (0, 0.9)], 5, "coral", sharp=180, tint=np.array(tint) * 1.7)
        return
    u = unit(np.cross(d, (rng.random(3) - 0.5)))
    for s in range(2 + (rng.random() < 0.35)):
        a = s * 2.2 + rng.random()
        side = u * math.cos(a) + np.cross(d, u) * math.sin(a)
        branch(b, q, unit(d + side * 0.85), r * 0.76, long * 0.85, left - 1, tint)


def staghorn(b):
    for i in range(4):
        a = i / 4 * TAU
        branch(b, v3(math.cos(a) * 0.1, -0.05, math.sin(a) * 0.1), v3(math.cos(a) * 0.7, 1, math.sin(a) * 0.7), 0.05, 0.26, 2, (0.95, 0.52, 0.34))


def fan(b):
    """A sea fan: a flat tree that forks again and again, across the current."""
    rng = b.rng
    def grow(p, a, r, left, long):
        q = [p + 0, p + v3(math.cos(a + 0.1), math.sin(a + 0.1), (rng.random() - 0.5) * 0.2) * long * 0.5, p + v3(math.cos(a), math.sin(a), (rng.random() - 0.5) * 0.14) * long]
        h = np.array([x[1] for x in q])
        b.tube(np.array(q), [r, r * 0.9, r * 0.78], 3 if left < 4 else 5, "coral", tint=np.array((0.62, 0.20, 0.42)) * (1.25 - left * 0.06), sway=np.clip(h, 0, 2) ** 1.5 * 0.05, phase=0.2)
        if left:
            for s in (-1, 1):
                grow(q[2], a + s * (0.26 + rng.random() * 0.2) + (math.pi / 2 - a) * 0.05, r * 0.74, left - 1, long * (0.80 + rng.random() * 0.14))
    grow(v3(0, -0.06, 0), math.pi / 2, 0.034, 5, 0.31)


def tubes(b):
    """Tube sponges, open at the top."""
    rng = b.rng
    for i in range(6):
        a, high, r = i * 2.4, 0.35 + rng.random() * 0.55, 0.055 + rng.random() * 0.045
        o = 0.05 + 0.17 * (i / 7) ** 0.6
        tint = tone(rng, (0.95, 0.68, 0.22), 0.15)
        with b.at((math.cos(a) * o, -0.05, math.sin(a) * o), turn(x=(rng.random() - 0.5) * 0.5, z=(rng.random() - 0.5) * 0.5)):
            b.lathe([(r * 0.7, 0), (r * 0.95, high * 0.35), (r * 1.1, high), (r * 0.8, high * 1.01), (r * 0.55, high * 0.7), (0, high * 0.6)], 9, "sponge", sharp=70, tint=tint)


def plates(b):
    """Table coral: a few thin plates on one foot."""
    rng = b.rng
    for i in range(3):
        r, y = 0.52 - i * 0.09 + rng.random() * 0.08, 0.16 + i * 0.15
        a = rng.random() * TAU
        with b.at((math.cos(a) * 0.11 * i, 0, math.sin(a) * 0.11 * i), turn(x=(rng.random() - 0.5) * 0.35, z=(rng.random() - 0.5) * 0.35)):
            c = 17
            t = np.linspace(0, TAU, c)
            edge = 1 + 0.10 * np.sin(t * 3 + i) + 0.06 * np.sin(t * 7 + i * 2)
            rows = [(0.05, -0.06), (0.06, y * 0.7), (0.35 * r, y - 0.02), (0.96 * r, y + 0.03), (1.0 * r, y + 0.045), (0.96 * r, y + 0.06), (0.4 * r, y + 0.02), (0.001, y + 0.01)]
            P = np.array([[(q * (edge[j] if q > 0.1 else 1) * math.cos(t[j]), h, -q * (edge[j] if q > 0.1 else 1) * math.sin(t[j])) for j in range(c)] for q, h in rows])
            b.grid(P, np.stack([P[..., 0], P[..., 2]], -1) / 0.34, "coral", around=True, tint=np.broadcast_to(np.array([[1, 1, 1], [1, 1, 1], [1, 1, 1], [1.5, 1.5, 1.4], [1.9, 1.9, 1.8], [1.5, 1.5, 1.4], [1, 1, 1], [1, 1, 1]])[:, None] * np.array((0.36, 0.48, 0.62)), (8, c, 3)))


def brain(b):
    rng = np.random.default_rng(5)
    dirs = unit(rng.random((26, 3)) - 0.5)
    def field(x, y, z):
        r = np.sqrt(x * x + (y * 1.25) ** 2 + z * z)
        n = np.stack([x, y, z], -1) / np.maximum(r, 1e-6)[..., None]
        fold = np.zeros(np.shape(x))
        for i, d in enumerate(dirs):
            fold = fold + np.sin(n @ d * (11 + i % 5) + i)
        return r - 0.36 - 0.018 * np.sin(fold * 1.35)
    b.carved(field, (-0.45, -0.12, -0.45), (0.45, 0.4, 0.45), 0.016, "coral", 620, tint=lambda v: np.array((0.74, 0.62, 0.30)) * (0.45 + 0.9 * np.clip((np.linalg.norm(v * (1, 1.25, 1), axis=1) - 0.34) / 0.036, 0, 1))[:, None])


# ------------------------------------------------------------------ Atlantis's road


def voussoir(b, a0, a1, r0, r1, deep, layer="marble", **kw):
    """One wedge of an arch: between two angles and two radii, `deep` along z."""
    e = 0.02
    c = lambda a, r, z: v3(math.cos(a) * r, math.sin(a) * r, z)
    a0, a1, n = a0 + 0.006, a1 - 0.006, 2
    z = deep / 2
    A = np.linspace(a0, a1, n + 1)
    for i in range(n):
        p, q = A[i], A[i + 1]
        b.flat([c(p, r0 + e, z), c(p, r1, z), c(q, r1, z), c(q, r0 + e, z)], layer, **kw)
        b.flat([c(q, r0 + e, -z), c(q, r1, -z), c(p, r1, -z), c(p, r0 + e, -z)], layer, **kw)
        b.flat([c(p, r0, z - e), c(q, r0, z - e), c(q, r0, -z + e), c(p, r0, -z + e)][::-1], layer, **kw)
        b.flat([c(p, r0, z - e), c(p, r0 + e, z), c(q, r0 + e, z), c(q, r0, z - e)], layer, **kw)
        b.flat([c(q, r0, -z + e), c(q, r0 + e, -z), c(p, r0 + e, -z), c(p, r0, -z + e)], layer, **kw)
    for a in (a0, a1):
        b.flat([c(a, r0, z - e), c(a, r0, -z + e), c(a, r1, -z), c(a, r1, z)], layer, **kw)


def arch(broken):
    def make(b):
        rng = b.rng
        n, low = 19, math.radians(-38)
        high = math.pi - low
        for i in range(n):
            a0, a1 = low + (high - low) * i / n, low + (high - low) * (i + 1) / n
            key = i == n // 2
            if broken and i in (7, 8, 9, 10, 12):
                continue
            slip = (rng.random() - 0.5) * (0.14 if broken and i in (6, 11, 13) else 0.03)
            with b.at((0, 0, 0), turn(z=slip * 0.3)):
                tint = tone(rng, (1, 1, 1), 0.10)
                voussoir(b, a0, a1, 3.42 - (0.16 if key else 0) + slip, 5.0, 0.95 + (0.16 if key else 0), tint=tint)
        # The carved band along both faces, proud of the blocks.
        for s in (-1, 1):
            a = np.linspace(low + 0.02, high - 0.02, 46)
            if broken:
                a = a[:16]
            for r0, r1, z0, z1, layer in ((3.60, 4.05, 0.53, 0.53, "frieze"),):
                P = np.array([[(math.cos(t) * r, math.sin(t) * r, s * 0.53) for t in a] for r in (r0, r1)])
                uv = np.array([[(t * 3.8 / 0.55 / 2.2, v) for t in a] for v in (0, 1)])
                b.grid(P if s > 0 else P[::-1], uv if s > 0 else uv[::-1], layer)
                for r, out in ((r0, -1), (r1, 1)):
                    b.grid(np.array([[(math.cos(t) * r, math.sin(t) * r, s * d) for t in a] for d in (0.46, 0.53)]), np.array([[(t * 2.4, v) for t in a] for v in (0, 0.06)]), "marble")
        # Plinths, and the sill the road crosses on.
        for s in (-1, 1):
            with b.at((s * 3.02, -3.35, 0)):
                b.box((0.95, 0.30, 1.35), "marble", 0.03, 0.02)
                with b.at((0, 0.30, 0)):
                    b.box((0.72, 0.60, 1.12), "marble", 0.03, 0.02)
        for i in range(5):
            with b.at((-2.0 + i * 1.0, -3.62 + (rng.random() - 0.5) * 0.05, 0), turn(y=(rng.random() - 0.5) * 0.06, z=(rng.random() - 0.5) * 0.06)):
                b.box((0.95, 0.34, 1.25), "marble", 0.03, 0.02, tint=tone(rng, (0.95, 0.95, 0.95)))
        # The keystone's shell.
        if not broken:
            for s in (-1, 1):
                for k in range(9):
                    a = math.radians(20 + k * 17.5)
                    tip = v3(math.cos(a) * 0.36, 3.42 + math.sin(a) * 0.36, s * 0.66)
                    b.tube([v3(0, 3.36, s * 0.63), (v3(0, 3.36, s * 0.63) + tip) / 2 + v3(0, 0, s * 0.03), tip], [0.012, 0.05, 0.062], 6, "marble", tint=(1.12, 1.08, 1))
    return make


def lamp(b):
    """A bronze arm out of the wall (+y) with a globe in a ring of leaves, upright towards -x … (its own up is +x)."""
    b.lathe([(0.0, 0.0), (0.17, 0.0), (0.17, 0.03), (0.10, 0.05), (0.06, 0.075), (0, 0.08)], 12, "bronze")
    b.tube(spline([(0, 0.04, 0), (-0.14, 0.17, 0), (-0.13, 0.36, 0), (0.0, 0.42, 0)], 12), np.linspace(0.034, 0.024, 13), 7, "bronze")
    b.tube(spline([(-0.12, 0.2, 0), (-0.25, 0.27, 0), (-0.24, 0.36, 0), (-0.17, 0.34, 0), (-0.19, 0.3, 0)], 12), np.linspace(0.02, 0.008, 13), 5, "bronze")
    with b.at((0, 0.42, 0), turn(z=-math.pi / 2)):
        b.lathe([(0, -0.05), (0.05, -0.04), (0.06, 0.0), (0.13, 0.05), (0.155, 0.1), (0.14, 0.105), (0.05, 0.05), (0, 0.045)], 14, "bronze")
        for k in range(6):
            a = k / 6 * TAU
            p = [(0.13, 0.08), (0.185, 0.2), (0.15, 0.34), (0.05, 0.43)]
            b.tube(spline([(math.cos(a) * r, y, math.sin(a) * r) for r, y in p], 7), 0.011, 4, "bronze")
        b.lathe([(0.055, 0.41), (0.06, 0.44), (0.03, 0.47), (0.012, 0.53), (0, 0.55)], 10, "bronze")
        with b.at((0, 0.225, 0)):
            b.lathe([(math.sin(t) * 0.135, -math.cos(t) * 0.15) for t in np.linspace(0, math.pi, 9)], 14, "plain", sharp=180, glow=LAMP, tint=(1, 1, 1))


def paving(b):
    """A stretch of the old road: slabs, some sunk, some gone."""
    rng = b.rng
    for j in range(4):
        x = -1.25
        while x < 1.2:
            w = 0.5 + rng.random() * 0.45
            if rng.random() > 0.17:
                with b.at((x + w / 2, -0.17 + (rng.random() - 0.5) * 0.10, -1.35 + j * 0.9 + (rng.random() - 0.5) * 0.05), turn((rng.random() - 0.5) * 0.10, (rng.random() - 0.5) * 0.08, (rng.random() - 0.5) * 0.10)):
                    b.box((w - 0.04, 0.24, 0.84), "marble", 0.025, 0.015, tint=tone(rng, (0.9, 0.9, 0.9), 0.16))
            x += w


def column(b):
    """A fallen column: three fluted drums that rolled apart, and its capital."""
    rng = b.rng
    flutes, x = 14, -1.55
    for k in range(3):
        long, c = 0.95, flutes * 2 + 1
        a = np.linspace(0, TAU, c)
        r = np.where(np.arange(c) % 2 == 0, 0.36, 0.315) * (1 - k * 0.04)
        with b.at((x + long / 2, 0.31, (rng.random() - 0.5) * 0.5), turn(y=(rng.random() - 0.5) * 0.5) @ turn(z=-math.pi / 2)):
            P = np.array([[(math.cos(t) * q, y, -math.sin(t) * q) for t, q in zip(a, r)] for y in (-long / 2, long / 2)])
            tint = tone(rng, (1, 1, 1))
            b.grid(P, np.array([[(t / TAU * 2, y) for t in a] for y in (0, 0.6)]), "marble", around=True, tint=tint)
            for s, y in ((1, long / 2), (-1, -long / 2)):
                for i in range(c - 1):
                    b.flat([(0, y, 0), P[0 if s < 0 else 1][i], P[0 if s < 0 else 1][i + 1]][::s], "marble", tint=tint)
        x += long + 0.15
    with b.at((x + 0.2, 0.22, 0.25), turn(0.3, 0.5, 1.2)):
        b.lathe([(0, -0.1), (0.30, -0.1), (0.32, -0.02), (0.36, 0.0), (0.46, 0.14), (0.47, 0.17)], 18, "marble")
        with b.at((0, 0.17, 0)):
            b.box((0.98, 0.14, 0.98), "marble", 0.02, 0.02)


# ------------------------------------------------------------------ bones


def ribs(b):
    """Two ribs of something very large, standing in the silt and meeting near overhead."""
    for s in (-1, 1):
        a = np.linspace(math.radians(-58), math.radians(84), 24)
        r = 3.62 + 0.10 * np.sin(a * 2.3) + 0.3 * (np.linspace(1, 0, 24) ** 4)
        path = np.stack([s * np.cos(a) * r, np.sin(a) * r, 0.25 * np.sin(np.linspace(0, 2.6, 24)) * s], 1)
        k = np.linspace(0, 1, 24)
        b.tube(path, 0.20 * (1 - 0.72 * k ** 1.6) * (1 + 0.45 * np.exp(-((k - 0.03) / 0.05) ** 2)), 10, "bone", flat=0.62, lumps=0.07)


def vertebra(b):
    def field(x, y, z):
        r = np.sqrt(x * x + y * y)
        body = np.maximum(r - (0.34 + 0.32 * z * z * 4 * 0.5), np.abs(z) - 0.25)
        dish = 0.16 - np.sqrt(x * x + y * y + (np.abs(z) - 0.33) ** 2)
        body = np.maximum(body, dish) - 0.02
        spine = np.maximum(np.maximum(np.abs(x) - 0.055 - 0.03 * (1 - np.clip(y, 0, 1)), np.abs(z + 0.05 + (y - 0.3) * 0.22) - 0.17), np.maximum(0.25 - y, y - 1.05)) - 0.02
        wing = np.maximum(np.maximum(np.abs(y + 0.02 + 0.12 * np.abs(x)) - 0.065, np.abs(z) - 0.15 * (1.3 - np.abs(x) * 0.5)), np.abs(x) - 0.95) - 0.02
        arch = np.maximum(np.abs(np.sqrt(x * x + (y - 0.42) ** 2) - 0.15) - 0.055, np.abs(z) - 0.17) - 0.01
        k = 0.09
        d = body
        for o in (spine, wing, arch):
            h = np.clip(0.5 + 0.5 * (o - d) / k, 0, 1)
            d = o + (d - o) * h - k * h * (1 - h)
        return d + 0.008 * np.sin(x * 31 + y * 17) * np.sin(z * 29 + y * 11)
    with b.at((0, 0.3, 0)):
        b.carved(field, (-1.1, -0.55, -0.5), (1.1, 1.2, 0.5), 0.03, "bone", 900)


def skull(b):
    """A long-jawed swimmer's skull, its teeth still in it: nose to +z, 2.6 m."""
    def capsule(p, a, c, ra, rc):
        a, c = np.array(a), np.array(c)
        d = c - a
        t = np.clip(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / (d @ d), 0, 1)
        return np.sqrt((p[0] - a[0] - d[0] * t) ** 2 + (p[1] - a[1] - d[1] * t) ** 2 + (p[2] - a[2] - d[2] * t) ** 2) - (ra + (rc - ra) * t)
    def ell(p, c, r):
        q = [(p[i] - c[i]) / r[i] for i in range(3)]
        k0 = np.sqrt(q[0] ** 2 + q[1] ** 2 + q[2] ** 2)
        k1 = np.sqrt((q[0] / r[0]) ** 2 + (q[1] / r[1]) ** 2 + (q[2] / r[2]) ** 2)
        return k0 * (k0 - 1) / np.maximum(k1, 1e-9)
    def both(d, o, k):
        h = np.clip(0.5 + 0.5 * (o - d) / k, 0, 1)
        return o + (d - o) * h - k * h * (1 - h)
    def field(x, y, z):
        p = (np.abs(x), y, z)
        d = ell(p, (0, 0.52, -0.55), (0.40, 0.36, 0.48))
        d = both(d, ell(p, (0, 0.44, 0.15), (0.25, 0.22, 0.65)), 0.2)
        d = both(d, capsule(p, (0.09, 0.36, 0.3), (0.03, 0.30, 1.55), 0.13, 0.06), 0.14)
        d = both(d, capsule(p, (0.30, 0.50, -0.2), (0.40, 0.33, -0.72), 0.075, 0.09), 0.06)
        d = both(d, capsule(p, (0.38, 0.12, -0.72), (0.05, 0.06, 1.42), 0.085, 0.05), 0.04)
        d = both(d, capsule(p, (0.40, 0.33, -0.75), (0.38, 0.10, -0.72), 0.08, 0.08), 0.05)
        hole = np.minimum(ell(p, (0.34, 0.60, -0.22), (0.19, 0.15, 0.19)), ell(p, (0.27, 0.66, -0.72), (0.13, 0.16, 0.22)))
        hole = np.minimum(hole, ell(p, (0.11, 0.52, 0.52), (0.05, 0.07, 0.16)))
        return -both(-d, hole, 0.03) + 0.006 * np.sin(x * 37 + y * 23) * np.sin(z * 31)
    b.carved(field, (-0.62, -0.1, -1.2), (0.62, 1.0, 1.75), 0.026, "bone", 2200)
    for s in (-1, 1):
        for i in range(17):
            z = 0.1 + i * 0.084
            t = (z - 0.3) / 1.25
            x = s * (0.15 - 0.075 * max(0, t))
            for y, long, up in ((0.265 - 0.03 * t, 0.10, -1), (0.115 - 0.012 * t, 0.085, 1)):
                zz = z + (0.04 if up > 0 else 0)
                b.tube([(x, y - up * 0.02, zz), (x + s * 0.008, y + up * long * 0.55, zz), (x, y + up * long, zz - 0.012)], [0.021, 0.015, 0.002], 5, "bone", tint=(1.2, 1.18, 1.1))


def bones(b):
    """Small bones in the silt."""
    rng = b.rng
    for i in range(9):
        a, o, long = rng.random() * TAU, rng.random() * 0.8, 0.25 + rng.random() * 0.5
        d = rng.random() * TAU
        p, q = v3(math.cos(a) * o, 0.03, math.sin(a) * o), v3(math.cos(d), (rng.random() - 0.3) * 0.25, math.sin(d)) * long
        r = 0.022 + rng.random() * 0.015
        b.tube(spline([p, p + q * 0.5 + v3(0, 0.03, 0), p + q], 8), r * np.array([1.7, 1.5, 1.05, 0.9, 0.88, 0.95, 1.2, 1.7, 1.5]), 7, "bone", lumps=0.1)


# ------------------------------------------------------------------ iron


def frame_iron(b):
    """One frame of a ship's hull, bent round the tunnel, with plates still riveted to it."""
    rng = b.rng
    low, high = math.radians(-60), math.radians(196)
    a = np.linspace(low, high, 40)
    def strip(r0, r1, z0, z1):
        p0 = np.array([(math.cos(t) * r0, math.sin(t) * r0, z0) for t in a])
        p1 = np.array([(math.cos(t) * r1, math.sin(t) * r1, z1) for t in a])
        b.grid(np.array([p0, p1]), np.array([[(t * 3.8, 0) for t in a], [(t * 3.8, math.hypot(r1 - r0, z1 - z0)) for t in a]]), "rust")
    # An I beam.
    for z in (-0.15, 0.15):
        strip(3.34, 3.34, z * 1.5, 0)
        strip(3.38, 3.38, z * 1.5, 0)
    for z in (-0.014, 0.014):
        strip(3.34, 4.3, z, z)
    for t in np.linspace(low + 0.05, high - 0.05, 34):
        for z in (-0.13, 0.13):
            with b.at((math.cos(t) * 3.34, math.sin(t) * 3.34, z), turn(z=t + math.pi / 2), 0.021):
                b.lathe([(1, 0), (0.75, 0.55), (0, 0.8)], 6, "rust", sharp=180, tint=(1.2, 1.1, 1))
    # Torn plates between it and the next.
    for i in range(6):
        t0, dt = low + 0.15 + i * 0.72 + rng.random() * 0.2, 0.42 + rng.random() * 0.3
        long, s = 0.8 + rng.random() * 1.1, 1 if rng.random() > 0.5 else -1
        T, Z = np.linspace(t0, t0 + dt, 7), np.linspace(0, 1, 6)
        torn = rng.random(7) * 0.45
        P = np.array([[(math.cos(t) * (3.58 - 0.3 * z * z * (0.3 + torn[j])), math.sin(t) * (3.58 - 0.3 * z * z * (0.3 + torn[j])), s * z * long * (1 - torn[j])) for j, t in enumerate(T)] for z in Z])
        b.grid(P, np.array([[(t * 3.7, z * long) for t in T] for z in Z]), "rust", tint=tone(rng, (1, 1, 1), 0.2))


def anchor(b):
    """An admiralty anchor, 2.2 m, lying on one arm."""
    with b.at((0, 0.2, 0), turn(x=-1.25, z=0.35)):
        b.tube([(0, -0.95, 0), (0, 0, 0), (0, 1.0, 0)], [0.085, 0.07, 0.055], 8, "rust", flat=0.8)
        t = np.linspace(-1.15, 1.15, 17)
        b.tube(np.stack([np.sin(t) * 0.95, -0.95 + (1 - np.cos(t)) * 0.95, t * 0], 1), 0.085 - 0.03 * np.abs(t), 8, "rust")
        for s in (-1, 1):
            p = v3(s * math.sin(1.0) * 0.95, -0.95 + (1 - math.cos(1.0)) * 0.95, 0)
            with b.at(p, turn(z=s * 1.0)):
                for q in (1, -1):
                    b.flat([v3(s * 0.24, 0.07, 0), v3(-s * 0.02, 0.07, -0.19), v3(-s * 0.24, 0.07, 0), v3(-s * 0.02, 0.07, 0.19)][::q], "rust")
        b.tube([(0, 0.82, -0.72), (0, 0.82, 0), (0, 0.82, 0.72)], [0.03, 0.05, 0.03], 7, "rust")
        for z in (-0.74, 0.74):
            with b.at((0, 0.82, z), size=0.06):
                b.lathe([(math.sin(k) , -math.cos(k)) for k in np.linspace(0, math.pi, 6)], 8, "rust", sharp=180)
        ring = np.linspace(0, TAU, 15)
        b.tube(np.stack([np.cos(ring) * 0.13, 1.1 + np.sin(ring) * 0.13, ring * 0], 1), 0.024, 6, "rust")


def chain(b):
    """A chain hanging from the roof, 3.2 m; stud links."""
    n, y = 21, 0.15
    for i in range(n):
        t = np.linspace(0, TAU, 9)
        long, wide = 0.105, 0.062
        with b.at((math.sin(i * 0.33) * 0.02, y - i * 0.158, 0), turn(y=(i % 2) * math.pi / 2 + i * 0.05)):
            k = (i / n) ** 1.5 * 0.12
            b.tube(np.stack([np.cos(t) * wide, np.sin(t) * long, t * 0], 1), 0.021, 4, "rust", sway=np.full(9, k), phase=0.4)


def barrel(b):
    b.lathe([(0, 0), (0.24, 0), (0.25, 0.02), (0.285, 0.2), (0.3, 0.43), (0.285, 0.66), (0.25, 0.84), (0.24, 0.86), (0.235, 0.82), (0, 0.82)], 18, "bark", tint=(1.1, 1.0, 0.9))
    for y, r in ((0.06, 0.262), (0.24, 0.293), (0.62, 0.293), (0.80, 0.262)):
        b.lathe([(r, y - 0.028), (r + 0.011, y - 0.026), (r + 0.011, y + 0.026), (r, y + 0.028)], 18, "rust")


def lantern(b):
    """A ship's lantern on a hook, still lit, weakly: hangs 0.9 m."""
    b.tube([(0, 0.1, 0), (0, -0.15, 0), (0, -0.42, 0)], 0.012, 5, "rust", sway=[0, 0.01, 0.03], phase=0.1)
    with b.at((0, -0.92, 0)):
        kw = {"sway": 0.05, "phase": 0.1}
        b.lathe([(0, 0), (0.13, 0), (0.13, 0.04), (0.09, 0.07)], 12, "rust", **kw)
        b.lathe([(0.14, 0.32), (0.13, 0.35), (0.06, 0.43), (0.05, 0.47), (0.02, 0.5), (0, 0.5)], 12, "rust", **kw)
        for k in range(6):
            a = k / 6 * TAU
            b.tube([(math.cos(a) * 0.115, 0.03, math.sin(a) * 0.115), (math.cos(a) * 0.125, 0.19, math.sin(a) * 0.125), (math.cos(a) * 0.115, 0.34, math.sin(a) * 0.115)], 0.009, 4, "rust", **kw)
        b.lathe([(0.0, 0.06), (0.075, 0.07), (0.09, 0.19), (0.07, 0.31), (0, 0.33)], 12, "plain", sharp=180, glow=LAMP, **kw)


# ------------------------------------------------------------------ stones, marks


def boulder_field(seed, size):
    rng = np.random.default_rng(seed)
    n = unit(rng.random((11, 3)) - 0.5)
    at = 0.62 + rng.random(11) * 0.3
    def field(x, y, z):
        q = (x / size[0], y / size[1], z / size[2])
        d = np.sqrt(q[0] ** 2 + q[1] ** 2 + q[2] ** 2) - 1
        for i in range(11):
            p = q[0] * n[i, 0] + q[1] * n[i, 1] + q[2] * n[i, 2] - at[i]
            h = np.clip(0.5 + 0.5 * (d - p) / 0.06, 0, 1)
            d = p + (d - p) * h + 0.06 * h * (1 - h)
        rough = np.sin(x * 5.1 + y * 3.7 + seed) * np.sin(z * 4.3 - y * 2.9) * 0.05 + np.sin(y * 13 + x * 2) * 0.022
        return (d + rough) * min(size) * 0.8
    return field


def boulder(seed, size, triangles):
    field = boulder_field(seed, size)
    def make(b):
        with b.at((0, size[1] * 0.35, 0)):
            b.carved(field, -1.15 * np.array(size), 1.15 * np.array(size), min(size) * 0.075, "rock", triangles)
    return make


SIGNS = {
    # Strokes on a round stone one metre across: where each way leads.
    "day": [[(math.cos(t) * 0.16, math.sin(t) * 0.16) for t in np.linspace(0, TAU, 15)]] + [[(math.cos(t) * 0.24, math.sin(t) * 0.24), (math.cos(t) * 0.37, math.sin(t) * 0.37)] for t in np.arange(8) / 8 * TAU],
    "atlantis": [[(0, -0.36), (0, 0.38)], [(-0.24, 0.36), (-0.24, 0.16), (-0.17, 0.04), (0, 0.0), (0.17, 0.04), (0.24, 0.16), (0.24, 0.36)], [(-0.13, -0.2), (0.13, -0.2)], [(-0.07, 0.29), (0, 0.38), (0.07, 0.29)], [(-0.3, 0.27), (-0.24, 0.36), (-0.18, 0.27)], [(0.18, 0.27), (0.24, 0.36), (0.3, 0.27)]],
    "glow-cavern": [[(-0.28, 0.06), (-0.25, 0.2), (-0.14, 0.31), (0, 0.35), (0.14, 0.31), (0.25, 0.2), (0.28, 0.06), (0.14, 0.1), (0, 0.06), (-0.14, 0.1), (-0.28, 0.06)]] + [[(x, 0.0), (x + 0.05, -0.11), (x - 0.04, -0.22), (x + 0.03, -0.34 + abs(x) * 0.4)] for x in (-0.17, 0.0, 0.17)],
    "the-deep": [[(math.cos(t) * (0.06 + t * 0.021), math.sin(t) * (0.06 + t * 0.021)) for t in np.linspace(0, 4.6 * math.pi, 40)]],
}


def mark(name):
    """A rough stone with one face worn flat, a sign cut into it that glows from its grooves: the face looks along +y, the sign's top to -z."""
    strokes = [spline([(x, 0.0, -y) for x, y in line], (len(line) - 1) * 3) if 2 < len(line) < 14 else np.array([(x, 0.0, -y) for x, y in line], dtype=float) for line in SIGNS[name]]
    rough = boulder_field(40 + len(name), (0.74, 0.5, 0.78))
    def field(x, y, z):
        d = rough(x, y + 0.34, z)
        face = y + 0.012 * np.sin(x * 9 + z * 5) + 0.01 * np.sin(z * 17)
        h = np.clip(0.5 + 0.5 * (face - d) / 0.05, 0, 1)
        return d + (face - d) * h + 0.05 * h * (1 - h)
    def make(b):
        b.carved(field, (-0.9, -0.95, -0.95), (0.9, 0.12, 0.95), 0.045, "rock", 420)
        for q in strokes:
            if len(q) == 2:
                q = np.linspace(q[0], q[1], 4)
            n = len(q)
            # Hand cut: wider and thinner along a stroke, and never quite straight.
            wide = 0.019 * (0.8 + 0.45 * b.rng.random(n))
            b.tube(q + (b.rng.random((n, 3)) - 0.5) * (0.012, 0, 0.012) + v3(0, 0.004, 0), wide, 5, "plain", glow=MARK)
    return make


def bead(b):
    """One of the small lights that lead into a way: a shell with a lit middle."""
    for k in range(7):
        a = math.radians(-15 + k * 35)
        b.tube([(0, 0.0, 0), (math.cos(a) * 0.05, 0.035, -math.sin(a) * 0.05), (math.cos(a) * 0.095, 0.012, -math.sin(a) * 0.095)], [0.006, 0.02, 0.024], 3, "plain", tint=(0.62, 0.52, 0.44))
    with b.at((0, 0.032, 0), size=0.032):
        b.lathe([(1, -0.3), (0.75, 0.6), (0, 1)], 6, "plain", sharp=180, glow=MARK)


# ------------------------------------------------------------------ what swims, and who looks out of a hole


def fish(long, high, wide, back, side, belly, stripe, tall_fin):
    """Nose to -z, about 20 rings; the sway is how far along it is (the swimming bends it)."""
    def make(b):
        n, c = 13, 11
        k = np.linspace(0, 1, n)
        h = high * np.interp(k, [0, 0.06, 0.18, 0.36, 0.6, 0.82, 0.92, 1.0], [0.05, 0.34, 0.74, 1.0, 0.8, 0.36, 0.22, 0.24])
        w = wide * np.interp(k, [0, 0.06, 0.18, 0.36, 0.6, 0.82, 0.92, 1.0], [0.1, 0.5, 0.95, 1.0, 0.7, 0.3, 0.14, 0.06])
        a = np.linspace(0, TAU, c)
        P = np.array([[(math.sin(t) * w[i] / 2, math.cos(t) * h[i] / 2, (k[i] - 0.4) * long) for t in a] for i in range(n)])
        up = (np.cos(a) + 1) / 2
        col = np.where(up[:, None] > 0.62, np.array(back), np.where(up[:, None] > 0.3, np.array(side), np.array(belly)))
        col = np.broadcast_to(col, (n, c, 3)).copy()
        for s in stripe:
            col[s] *= (0.25, 0.25, 0.3)
        b.grid(P, np.array([[(t / TAU * 2, i * long / (n - 1) / 0.3 * 2) for t in a] for i in k * (n - 1)]), "scales", around=True, tint=col, sway=np.broadcast_to(k[:, None], (n, c)))
        fin = lambda pts, tint: b.solid(np.array(pts, dtype=float), [(0, i, i + 1) for i in range(1, len(pts) - 1)], "plain", tint=tint, sway=np.clip((np.array(pts)[:, 2] / long + 0.4), 0, 1.3))
        z = lambda q: (q - 0.4) * long
        fin([(0, 0, z(0.96)), (0, high * 0.10, z(0.97)), (0, high * 0.55, z(1.2)), (0, high * 0.16, z(1.1)), (0, -high * 0.16, z(1.1)), (0, -high * 0.55, z(1.2)), (0, -high * 0.10, z(0.97))], np.array(side) * 0.8)
        fin([(0, high * 0.44, z(0.3)), (0, high * (0.5 + 0.3 * tall_fin), z(0.42)), (0, high * (0.45 + 0.2 * tall_fin), z(0.62)), (0, high * 0.3, z(0.72)), (0, high * 0.3, z(0.5))], np.array(back) * 0.9)
        fin([(0, -high * 0.36, z(0.55)), (0, -high * 0.62, z(0.66)), (0, -high * 0.26, z(0.76))], np.array(side) * 0.8)
        for s in (-1, 1):
            fin([(s * wide * 0.46, -high * 0.05, z(0.27)), (s * wide * 1.05, -high * 0.22, z(0.42)), (s * wide * 0.8, -high * 0.02, z(0.43))], np.array(side) * 0.9)
            with b.at((s * wide * 0.34, high * 0.10, z(0.105)), turn(z=-s * math.pi / 2), high * 0.085):
                b.lathe([(1, -0.1), (0.8, 0.45), (0.45, 0.6), (0, 0.65)], 8, "plain", sharp=180, tint=(0.05, 0.05, 0.06), sway=0.1)
    return make


def shrimp(b):
    """A cleaner shrimp, 9 cm, red and white, on thin legs; nose to -z."""
    k = np.linspace(0, 1, 9)
    path = np.stack([k * 0, 0.030 + np.sin(k * 2.6) * 0.016, -0.03 + k * 0.085], 1)
    path[-2:, 1] -= [0.006, 0.014]
    tint = np.array([(0.95, 0.20, 0.10) if i % 2 else (1.5, 1.35, 1.2) for i in range(9)])
    b.tube(path, 0.011 * np.array([0.25, 0.8, 1, 1, 0.95, 0.85, 0.7, 0.5, 0.3]), 7, "plain", tint=tint)
    b.leaf(np.array([path[-1], path[-1] + (0, -0.004, 0.013), path[-1] + (0, -0.004, 0.024)]), np.array([0.003, 0.012, 0.009]), (0, 1, 0.2), layer="plain", tint=(1.3, 0.4, 0.25))
    for s in (-1, 1):
        for i in range(4):
            z = -0.018 + i * 0.011
            b.tube([(s * 0.006, 0.030, z), (s * 0.026, 0.028, z + (i - 1.5) * 0.006), (s * 0.034, 0.0, z + (i - 1.5) * 0.012)], [0.0016, 0.0014, 0.0009], 3, "plain", tint=(1.3, 0.6, 0.45))
        for i in range(2):
            b.tube(spline([(s * 0.003, 0.034, -0.032), (s * (0.02 + i * 0.02), 0.055, -0.075), (s * (0.05 + i * 0.03), 0.05 - i * 0.02, -0.12)], 6), np.linspace(0.0012, 0.0004, 7), 3, "plain", tint=(1.7, 1.6, 1.5), sway=np.linspace(0, 0.012, 7), phase=i * 0.3)
        with b.at((s * 0.008, 0.041, -0.031), size=0.0042):
            b.lathe([(0, -1), (0.9, 0), (0, 1)], 6, "plain", sharp=180, tint=(0.05, 0.05, 0.05))


def eel(b):
    """A moray out of its hole along +y, its head turned to +z: 1.1 m of it, mouth a little open."""
    n, c = 20, 13
    k = np.linspace(0, 1, n)
    line = spline([(0, -0.35, 0), (0.02, 0.1, 0.0), (0.0, 0.40, 0.05), (-0.02, 0.60, 0.20), (0, 0.68, 0.42)], n - 1)
    r = np.interp(k, [0, 0.5, 0.72, 0.82, 0.9, 0.97, 1.0], [0.105, 0.10, 0.098, 0.092, 0.07, 0.045, 0.012])
    rng = np.random.default_rng(8)
    t, u, w = __import__("tunnels_build").frames(line)
    a = np.linspace(0, TAU, c)
    P = line[:, None] + r[:, None, None] * (np.cos(a)[None, :, None] * u[:, None] * 0.8 + np.sin(a)[None, :, None] * w[:, None])
    spots = rng.random((n, c)) > 0.66
    spots[:, -1] = spots[:, 0]
    col = np.where(spots[..., None], np.array((0.16, 0.11, 0.06)), np.array((0.82, 0.62, 0.22)))
    b.grid(P, np.array([[(q / TAU * 2, v * 4) for q in a] for v in k]), "sponge", around=True, tint=col, sway=np.broadcast_to((k ** 1.5 * 0.12)[:, None], (n, c)))
    # The lower jaw, the eyes, and a fin down its back.
    b.tube(spline([(0, 0.585, 0.30), (0, 0.565, 0.40), (0, 0.585, 0.475)], 6), np.array([0.05, 0.05, 0.045, 0.04, 0.032, 0.022, 0.006]), 8, "sponge", tint=(0.8, 0.62, 0.3), flat=0.9, sway=0.11)
    for s in (-1, 1):
        with b.at((s * 0.052, 0.735, 0.385), turn(z=-s * 1.3), 0.017):
            b.lathe([(1, -0.3), (0.75, 0.5), (0, 0.8)], 8, "plain", sharp=180, tint=(1.5, 1.4, 1.1), sway=0.11)
            with b.at((0, 0.35, 0), size=0.6):
                b.lathe([(1, 0), (0.7, 0.6), (0, 0.85)], 7, "plain", sharp=180, tint=(0.02, 0.02, 0.02), sway=0.11)
        for i in range(5):
            b.tube([(s * 0.022, 0.625, 0.36 + i * 0.024), (s * 0.022, 0.600, 0.362 + i * 0.024)], [0.0045, 0.0008], 4, "plain", tint=(1.6, 1.6, 1.5), sway=0.11)


def bubble(b):
    b.lathe([(math.sin(t), -math.cos(t) * 0.82) for t in np.linspace(0, math.pi, 7)], 10, "plain", sharp=180)


# name: (how it is made, a floor under it for its shade or None)
PIECES = {
    "roots-a": (roots(3.0, 5, 0.5), None), "roots-b": (roots(2.1, 6, 0.8), None), "roots-c": (roots(3.9, 4, 0.35), None), "knot": (knot, 0.0),
    "moss": (moss, None), "grass": (grass, 0.0), "kelp-a": (kelp(5.6, 30, 3), None), "kelp-b": (kelp(3.0, 20, 2), None),
    "crystal-a": (crystals(15, 1.75, 0.42, 0.75), 0.0), "crystal-b": (crystals(11, 0.85, 0.28, 0.9), 0.0), "crystal-c": (crystals(8, 0.34, 0.22, 1.2), 0.0),
    "anemone": (anemone, 0.0), "lights": (lights, 0.0),
    "staghorn": (staghorn, 0.0), "fan": (fan, None), "tubes": (tubes, 0.0), "plates": (plates, 0.0), "brain": (brain, 0.0),
    "arch": (arch(False), None), "arch-broken": (arch(True), None), "lamp": (lamp, None), "paving": (paving, -0.12), "column": (column, 0.0),
    "ribs": (ribs, None), "vertebra": (vertebra, 0.0), "skull": (skull, 0.0), "bones": (bones, 0.0),
    "frame": (frame_iron, None), "anchor": (anchor, 0.0), "chain": (chain, None), "barrel": (barrel, 0.0), "lantern": (lantern, None),
    "stone-a": (boulder(3, (1.0, 0.75, 0.85), 340), 0.0), "stone-b": (boulder(8, (0.8, 0.95, 0.7), 300), 0.0), "stone-c": (boulder(21, (0.45, 0.3, 0.4), 110), 0.0),
    "mark-day": (mark("day"), None), "mark-atlantis": (mark("atlantis"), None), "mark-glow-cavern": (mark("glow-cavern"), None), "mark-the-deep": (mark("the-deep"), None), "bead": (bead, None),
    "fish-a": (fish(0.24, 0.085, 0.035, (0.12, 0.28, 0.42), (0.85, 0.95, 1.05), (1.1, 1.1, 1.05), (), 0.4), None),
    "fish-b": (fish(0.17, 0.105, 0.032, (1.0, 0.62, 0.12), (1.15, 0.78, 0.16), (1.2, 1.0, 0.5), (2, 5, 8), 1.0), None),
    "shrimp": (shrimp, 0.0), "eel": (eel, 0.0), "bubble": (bubble, None),
}
