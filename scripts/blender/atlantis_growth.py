# What has grown over Atlantis (scripts/blender/atlantis.py): corals, sea fans, sponges, weed hanging from the ledges and
# kelp standing in the canals. Pale stuffs, coloured by each instance's own tint. `b.sway` says how much the current moves
# a point (0 rooted to 1), which the shader does.
import math

import numpy as np

from atlantis_build import TAU


def ribbon(b, path, widths, side, layer="frond", tint=(1, 1, 1), u=(0.0, 1.0)):
    """A strip along a path, seen from both sides: side(t) is the way across it."""
    p = np.asarray(path, dtype=float)
    t = np.linspace(0, 1, len(p))
    across = np.array([side(k) for k in t])
    w = np.interp(t, np.linspace(0, 1, len(widths)), widths)[:, None]
    P = np.stack([p - across * w, p + across * w], 1)
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
    UV = np.stack([np.tile(u, (len(p), 1)), np.repeat(run[:, None] / 1.6, 2, 1)], 2)
    b.grid(P, UV, layer, tint)
    b.grid(P, UV, layer, tint, flip=True)


def foot(b, r, x=0.0, z=0.0):
    """The rough stone it has grown on, half sunk in the ground."""
    if b.far:
        return
    b.lathe([(r * 1.15, -0.35), (r, -0.06), (r * 0.72, 0.1), (r * 0.3, 0.16), (0, 0.15)], 9, "core", (0.8, 0.82, 0.78), at=(x, 0, z), sharp=180, radius=lambda a, y: 1 + 0.2 * math.sin(a * 2 + r * 20) + 0.13 * math.sin(a * 5 + y * 9))


def bank(b):
    """The sand drifted up round a garden of corals, seven metres across, running out flat under the bed: pebbles, broken coral and short growth on it. Its height: plan.ts bankAt."""
    n, rows = (12, 3) if b.far else (26, 6)
    rng = np.random.default_rng(31)
    edge = lambda a: 1 + 0.16 * math.sin(a * 2 + 1) + 0.1 * math.sin(a * 5 + 2) + 0.05 * math.sin(a * 9)
    high = lambda v, a: 0.36 * (1 - v * v) ** 1.2 - 0.3 * v ** 3 + (0 if b.far else 0.035 * math.sin(a * 7 + v * 9) * v)
    P = np.array([[(math.cos(a) * 3.5 * v * edge(a), high(v, a), math.sin(a) * 3.5 * v * edge(a)) for a in np.linspace(0, TAU, n + 1)] for v in np.linspace(0, 1, rows + 1)])
    # Thin at its edge, where the bed's own grey shows through.
    thin = np.array([[1 - 0.72 * float(np.clip((v + 0.06 * math.sin(a * 5 + 1) - 0.52) / 0.36, 0, 1)) for a in np.linspace(0, TAU, n + 1)] for v in np.linspace(0, 1, rows + 1)])
    b.grid(P, P[:, :, [0, 2]] / 3.4, "sand", thin[..., None] * (1, 1, 1) + (1 - thin[..., None]) * (-0.02, 0.02, 0.03), closed=True)
    if b.far:
        return
    for k in range(13):
        a, v = rng.uniform(0, TAU), rng.uniform(0.2, 0.86)
        at = (math.cos(a) * 3.5 * v, high(v, a) + 0.02, math.sin(a) * 3.5 * v)
        b.rubble(at, rng.uniform(0.1, 0.42, 3) * (1, 0.7, 1), "core" if k % 3 else "ashlar", seed=k + 400)
    b.sway = lambda p: np.clip((p[:, 1] - 0.2) / 0.7, 0, 1) * 0.3
    for k in range(24):
        # Tufts of short weed, three or four blades each.
        c, v = (k // 4) * 2.4 + 0.5, 0.3 + 0.55 * ((k // 4) * 0.618 % 1)
        x, z, turn = math.cos(c) * 3.5 * v + rng.uniform(-0.2, 0.2), math.sin(c) * 3.5 * v + rng.uniform(-0.2, 0.2), rng.uniform(0, TAU)
        y, tall, d = high(v, c) - 0.04, rng.uniform(0.3, 0.8), np.array((math.cos(turn), 0, math.sin(turn)))
        q = rng.uniform(0.75, 1.15)
        ribbon(b, [(x, y, z), np.array((x, y + tall * 0.6, z)) + d * 0.08, np.array((x, y + tall, z)) + d * 0.3], (0.035, 0.05, 0.005), lambda _: (-math.sin(turn), 0, math.cos(turn)), tint=(q, q, q * 0.9))


def weed(b):
    """Weed hanging over a ledge: its root on the edge at 0, falling 2.6 m, standing off towards -z."""
    rng = np.random.default_rng(3)
    b.sway = lambda p: np.clip(-p[:, 1] / 2.6, 0, 1) ** 1.4
    for k in range(4 if b.far else 12):
        x, long = ((k + 0.5) / (4 if b.far else 12) - 0.5) * 2.2 + rng.uniform(-0.1, 0.1), rng.uniform(1.0, 2.7)
        # Over the edge first, clear of the coping, then down.
        t = (0, 0.15, 1) if b.far else (0, 0.1, 0.145, 0.2, 0.3, 0.45, 0.62, 0.8, 1)
        bend, phase = rng.uniform(-0.25, 0.25), rng.uniform(0, 6)
        path = [(x + bend * q + 0.07 * math.sin(q * 7 + phase), 0.07 - long * max(0, (q - 0.1) / 0.9) ** 1.35, 0.35 - 0.68 * float(np.clip(q / 0.17, 0, 1)) ** 0.8 - 0.14 * math.sin(q * 3 + phase) * q) for q in t]
        turn = rng.uniform(-0.6, 0.6)
        wide = rng.uniform(0.035, 0.08) * (3.2 if b.far else 1)
        v = rng.uniform(0.7, 1.15)
        ribbon(b, path, (wide * 0.6, wide, wide * 0.8, 0.01), lambda q: (math.cos(turn + q * 1.5), 0, math.sin(turn + q * 1.5)), tint=(v, v, v * 0.95))


def kelp(b):
    """Kelp on a canal's bed, six metres to the tips, its blades off the stalks."""
    rng = np.random.default_rng(8)
    b.sway = lambda p: np.clip(p[:, 1] / 6, 0, 1.0) ** 1.3
    for k in range(3 if b.far else 6):
        a = k * 2.4
        x, z, tall, phase = math.cos(a) * 0.5 * (k > 0), math.sin(a) * 0.5 * (k > 0), rng.uniform(3.6, 6.0), rng.uniform(0, 6)
        at = lambda q: np.array((x * (1 + q * 1.2) + 0.28 * math.sin(q * 4 + phase), tall * q - 0.1, z * (1 + q * 1.2) + 0.28 * math.cos(q * 3.4 + phase)))
        n = 4 if b.far else 12
        ribbon(b, [at(q) for q in np.linspace(0, 1, n)], (0.05, 0.05, 0.03) if not b.far else (0.14, 0.24, 0.02), lambda q: (math.cos(phase + q * 2), 0, math.sin(phase + q * 2)), tint=(0.75, 0.75, 0.6))
        if b.far:
            continue
        for i in range(9):
            q = 0.14 + 0.84 * i / 9
            o, h = at(q), phase + i * 2.3
            d = np.array((math.cos(h), 0.45, math.sin(h)))
            long = rng.uniform(0.7, 1.15) * (1.1 - 0.5 * q)
            ribbon(b, [o, o + d * long * 0.5 + (0, 0.05, 0), o + d * long + (0, -0.12, 0)], (0.03, 0.13, 0.01), lambda _: (-math.sin(h), 0.2, math.cos(h)), tint=(1, 1, 0.9))


def staghorn(b):
    """A branching coral, a metre and a half across."""
    rng = np.random.default_rng(21)

    def branch(at, way, r, long, deep):
        end = at + way * long
        mid = (at + end) / 2 + rng.uniform(-1, 1, 3) * long * 0.07
        last = deep == 0
        b.tube([at, end] if b.far else [at, mid, end], [r, r * 0.72] if b.far else [r, r * 0.86, r * 0.62 if not last else r * 0.3], 3 if b.far else 4, "polyp", (1.0, 1.0, 1.0) if not last else (1.35, 1.35, 1.3), caps=last and not b.far)
        if last:
            return
        for k in range(2 if deep < 2 else 3):
            a = rng.uniform(0, TAU)
            q = way + 0.75 * np.array((math.cos(a), 0.15, math.sin(a)))
            q[1] = max(q[1], 0.25)
            branch(end, q / np.linalg.norm(q), r * 0.68, long * rng.uniform(0.66, 0.9), deep - 1)

    foot(b, 0.4)
    for k in range(3 if b.far else 4):
        a = k * TAU / (3 if b.far else 4) + 0.4
        q = np.array((math.cos(a) * 0.75, 0.8, math.sin(a) * 0.75))
        branch(np.array((math.cos(a) * 0.12, -0.1, math.sin(a) * 0.12)), q / np.linalg.norm(q), 0.1 if not b.far else 0.13, 0.42, 1 if b.far else 2)


def fan(b):
    """Sea fans: two lace sheets standing across the current, a stalk under each. The shader cuts the lace."""
    b.sway = lambda p: np.clip(p[:, 1] / 1.8, 0, 1) * 0.35
    foot(b, 0.34)
    foot(b, 0.24, 0.55, 0.28)
    for s, turn, size in ((0, 0.15, 1.0), (0.55, -0.5, 0.62)):
        with b.at(y=turn, at=(s, 0, s * 0.5), size=(size, size, size)):
            n = 4 if b.far else 9
            rows = []
            for r in np.linspace(0.06, 1, 2 if b.far else 5):
                rows.append([(math.sin(a) * r * 1.15, 0.22 + math.cos(a) * r * 1.5 * (1 + 0.07 * math.sin(a * 7)) + 0.1 * r, 0.16 * math.sin(a * 2) * r + 0.2 * r * r) for a in np.linspace(-1.5, 1.5, n)])
            P = np.array(rows)
            UV = P[..., [0, 1]] / 1.6
            b.grid(P, UV, "lace")
            b.grid(P, UV, "lace", flip=True)
            b.tube([(0, -0.1, 0), (0, 0.5, 0.02)], [0.07, 0.03], 3 if b.far else 5, "polyp", caps=False)


def brain(b):
    """Round corals, one big and two small."""
    foot(b, 0.8, 0.1, 0.15)
    for r, x, z in ((0.62, 0, 0), (0.34, 0.72, 0.2), (0.27, -0.45, 0.62))[:2 if b.far else 3]:
        b.lathe([(r * 1.02, -0.1), (r, r * 0.35), (r * 0.72, r * 0.72), (r * 0.36, r * 0.9), (0, r * 0.96)] if not b.far else [(r, 0), (r * 0.72, r * 0.72), (0, r * 0.96)], 6 if b.far else 12, "polyp", at=(x, 0, z), sharp=180, radius=None if b.far else (lambda a, y: 1 + 0.05 * math.sin(a * 3 + x * 9) + 0.03 * math.sin(a * 7)))


def table(b):
    """Plates of coral, one over another."""
    foot(b, 0.5, -0.1)
    for k, (r, y, x, z) in enumerate(((0.95, 0.72, 0.1, 0), (0.72, 0.42, -0.5, 0.3), (0.6, 1.02, -0.2, -0.3))[:2 if b.far else 3]):
        wave = (lambda a, _: 1 + 0.12 * math.sin(a * 5 + 1)) if b.far else (lambda a, _, k=k: 1 + 0.09 * math.sin(a * 5 + k) + 0.05 * math.sin(a * 11 + k * 2))
        with b.at(x=0.1 * (k - 1), z=0.12 * math.sin(k * 3 + 1), at=(x, 0, z)):
            b.lathe([(0.1, -0.1), (0.12, y * 0.7), (r * 0.6, y * 0.92), (r, y), (r * 0.98, y + 0.05), (r * 0.5, y + 0.02), (0, y - 0.03)] if not b.far else [(0.12, 0), (r, y), (0, y + 0.03)], 10 if b.far else 15, "polyp", radius=wave, sharp=70)


def sponge(b):
    """Tube sponges, open at the top."""
    foot(b, 0.46)
    for k in range(3 if b.far else 6):
        a, h, r = k * 2.4, 1.3 - 0.15 * k, 0.17 - 0.012 * k
        with b.at(x=0.16 * math.cos(a), z=0.16 * math.sin(a), at=(0.3 * math.cos(a) * (k > 0), -0.08, 0.3 * math.sin(a) * (k > 0))):
            b.lathe([(r * 0.7, 0), (r, h * 0.6), (r * 1.08, h), (r * 0.72, h + 0.01), (r * 0.55, h * 0.72)] if not b.far else [(r, 0), (r, h), (0, h - 0.1)], 5 if b.far else 9, "polyp", sharp=60)


def models():
    return [("bank", bank, None), ("weed", weed, None), ("kelp", kelp, 0), ("staghorn", staghorn, 0), ("fan", fan, 0), ("brain", brain, 0), ("table", table, 0), ("sponge", sponge, 0)]
