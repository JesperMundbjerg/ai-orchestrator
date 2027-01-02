# The wreck (scripts/blender/thedeep.py): a three-decked sailing ship, 54 m from stem to stern, broken before the main
# mast. Built as a shipwright would: keel, frames, planks laid strake by strake, beams and decks, then what stood on
# them; and then what the sea took. The ship's own axes: x ahead, y up from the keel, z to starboard, metres.
import math

import numpy as np

from thedeep_mesh import GILT, IRON, WOOD, Mesh, curve, lerp, norm, rot, smooth, v3

HALF = 27.0
BEAM = 7.2
GUN, MAIN, QUARTER, POOP, FORE = 6.2, 10.8, 15.2, 19.0, 14.6
#: Where the two parts end, and the ship's x each is set down by.
STERN_END, BOW_END = -2.0, 4.5
STERN_AT, BOW_AT = -14.0, 15.0
#: Gun ports: along the gun deck, and the main deck's.
PORTS = [-21.5, -16.5, -11.5, -6.5, 9.0, 13.6, 18.2]
PORT = (1.25, 7.15, 8.45)  # width, sill, head
#: The great hole low in the stern part, on the trench's side: middle along x and up, and its half sizes.
HOLE = (-11.5, 3.9, 3.6, 2.7)
WINDOWS = [-3.45, -2.07, -0.69, 0.69, 2.07, 3.45]

RNG = np.random.default_rng(1688)


def sheer(s):
    return 0.0034 * np.asarray(s, float) ** 2 * np.where(np.asarray(s) < 0, 1.15, 1.0)


def stem(h):
    return 20.5 + 6.5 * np.sqrt(np.clip(1 - (1 - np.clip(h / 14, 0, 1)) ** 2, 0, 1))


def post(h):
    return 23.5 + 3.3 * smooth(h, 7.5, 11.5) + 0.2 * np.clip(h - 11, 0, 20)


def half(s, h):
    """The hull's half breadth at s (-27 to 27, not yet drawn out to the stem and the post) and height h over the keel."""
    s, h = np.asarray(s, float), np.asarray(h, float)
    u = np.clip(h / 6.6, 0, 1)
    sect = np.clip(1 - (1 - u) ** 2.5, 0, 1) ** 0.6 * np.where(h > 6.6, 1 - 0.17 * (np.clip(h - 6.6, 0, 20) / 12) ** 1.25, 1)
    a, b = np.clip(-s / HALF, 0, 1), np.clip(s / HALF, 0, 1)
    low = 1 - (1 - smooth(h, 1.0, 11.0)) * smooth(a, 0.3, 1.0) * 0.95
    aft = (1 - 0.24 * a ** 2.4) * low
    full = np.clip(1 - b ** 3.6, 0, 1) ** 0.6
    fine = np.clip(1 - b ** 1.8, 0, 1)
    return BEAM * sect * aft * lerp(fine, full, smooth(h, 0, 11))


def on(s, h, side=1):
    """A point of the hull's skin."""
    s, h = np.asarray(s, float), np.asarray(h, float)
    x = np.where(s > 0, s / HALF * stem(h), s / HALF * post(h))
    return np.stack([x, h + np.zeros_like(x), side * half(s, h)], -1)


def outward(s, h, side=1, e=0.15):
    a, b = on(np.clip(s + e, -HALF, HALF - 0.01), h, side) - on(np.clip(s - e, -HALF, HALF - 0.01), h, side), on(s, h + e, side) - on(s, np.maximum(h - e, 0.01), side)
    n = norm(np.cross(a, b))
    return n * np.sign(n[..., 2:3] * side + 1e-9)


def rail(s):
    s = np.asarray(s, float)
    return np.where(s < -19, POOP + 1.2, np.where(s < -9.5, QUARTER + 1.3, np.where(s > 15, FORE + 1.1, MAIN + 1.5)))


def wood(dark=0.0, warm=0.0, v=0.07):
    b = 0.5 + RNG.uniform(-v, v) - dark
    return np.clip(v3(b * (1.04 + warm), b, b * (0.93 - warm)), 0.05, 1)


def stuff(metal=0, gilt=0, growth=0.5, bare=0):
    return (metal, gilt, growth, bare)


def runs(mask):
    """The stretches of True in a mask, as (first, last) places."""
    m = np.concatenate([[False], mask, [False]])
    d = np.flatnonzero(m[1:] != m[:-1])
    return [(a, b - 1) for a, b in zip(d[::2], d[1::2])]


class Part:
    """The stern part or the bow part: what of the ship is still there."""

    def __init__(self, bow):
        self.bow = bow
        self.wood, self.inner, self.face, self.guns_, self.glass, self.sail, self.gold = (Mesh() for _ in range(7))
        self.from_, self.to = (BOW_END, HALF - 0.02) if bow else (-HALF, STERN_END)
        self.jag = np.random.default_rng(5 + bow)

    def apart(self, kind, build):
        """What `build` makes of wood goes in a mesh of its own, drawn only from where it can be seen (wreck.ts SEEN)."""
        hull, self.wood = self.wood, getattr(self, kind)
        build()
        self.wood = hull

    def end(self, h, loose=0.0):
        """Where the break runs at a height: higher up it reaches further."""
        w = 1.5 * math.sin(h * 1.7 + 2 * self.bow) + 0.9 * math.sin(h * 4.1 + 1)
        return (BOW_END + w * 0.8 + 0.12 * (h - 8) + loose) if self.bow else (STERN_END + w * 0.8 - 0.2 * max(0, h - 9) + loose)

    def there(self, s, h, side, j=0.0, loose=0.0):
        """Whether the skin is there at s (an array), h. `j`: this plank's own raggedness."""
        keep = s > self.end(h, j + loose) if self.bow else s < self.end(h, j + loose)
        if side < 0 and not self.bow:
            x, y, a, b = HOLE
            keep = keep & (((s - x) / (a + j * 0.5)) ** 2 + ((h - y) / (b + 0.2)) ** 2 > 1)
        return keep

    # --- The hull

    def planks(self):
        # Strakes an even width apart round the middle section.
        hh = np.linspace(0.25, 22, 2200)
        arc = np.concatenate([[0], np.cumsum(np.hypot(np.diff(half(0, hh)), np.diff(hh)))])
        width = 0.56
        rows = np.interp(np.arange(0, arc[-1], width), arc, hh)
        step = 0.3
        s = np.arange(self.from_, self.to + step, step)
        s = np.clip(s, -HALF, HALF - 0.02)
        for side in (-1, 1):
            for r, (a, b) in enumerate(zip(rows, rows[1:])):
                h0 = (a + b) / 2
                lift = min(1, h0 / MAIN)
                h = h0 + sheer(s) * lift
                wale = any(abs(h0 - w) < 0.3 for w in (6.3, 10.75, 14.9))
                keep = h0 < rail(s)
                keep &= self.there(s, h0, side, self.jag.uniform(-0.9, 0.9))
                if PORT[1] < h0 < PORT[2]:
                    for p in PORTS:
                        keep &= np.abs(s - p) > PORT[0] / 2
                # Butts: planks of 4 to 8 m; here and there one is gone.
                at, k = self.from_ + self.jag.uniform(1, 6), 0
                cuts = []
                while at < self.to:
                    cuts.append(at)
                    at += self.jag.uniform(4.0, 8.0)
                near = np.abs(s - self.end(h0))
                for c0, c1 in zip([self.from_ - 1] + cuts, cuts + [self.to + 1]):
                    mine = (s >= c0) & (s < c1)
                    if not wale and mine.any():
                        gap = near[mine].min()
                        if self.jag.random() < (0.26 if gap < 5 else 0.055) * (1.4 if 3 < h0 < 18 else 0.3):
                            # Gone, whole or from somewhere along it.
                            q = self.jag.uniform(c0, c1)
                            mine &= (s < q) if self.jag.random() < 0.5 else (s > q)
                            if self.jag.random() < 0.5:
                                continue
                    for i, k in runs(mine & keep):
                        if k - i < 2:
                            continue
                        # It runs on to where the next one starts.
                        idx = np.unique(np.concatenate([np.arange(i, k, 6), [min(k + 1, len(s) - 1) if s[k] + step >= c1 else k]]))
                        ss, hs = s[idx], h[idx]
                        P, N = on(ss, hs, side), outward(ss, hs, side)
                        # Sprung planks stand off the frames at their broken ends.
                        spring = np.zeros(len(ss))
                        if near[i:k + 1].min() < 1.2 and self.jag.random() < 0.6:
                            e = smooth(1 - np.abs(ss - self.end(h0)) / 3.0)
                            spring = e * self.jag.uniform(0.1, 0.55)
                        # Strakes narrow towards the ends with the hull itself.
                        up, dn = on(ss, hs + (b - a) / 2, side), on(ss, hs - (b - a) / 2, side)
                        w = np.linalg.norm(up - dn, axis=1) * 0.995
                        t = 0.3 if wale else 0.12
                        self.wood.beam(P + N * (spring[:, None] + (0.16 if wale else 0)), N, w, t, wood(0.1 if wale else 0.02 * (h0 < 5)),
                                       stuff(growth=0.62 if h0 < 9 else 0.45), (self.jag.uniform(0, 9), self.jag.uniform(0, 9)), lip=0.035, caps=True)

    def frames(self):
        for s in np.arange(self.from_ - 2.3 if self.bow else self.from_ + 0.9, self.to + (0 if self.bow else 3.6), 1.15):
            if s > 25.6:
                continue
            for side in (-1, 1):
                top = float(rail(s)) - 0.1
                hs = np.linspace(0.5, top, 13)
                bare = (s < self.end(6)) if self.bow else (s > self.end(6))
                if bare:  # past the planks the frames stand alone, broken off at their own heights
                    far = abs(s - self.end(6))
                    hs = np.linspace(0.5, max(2.5, top * (1 - 0.24 * far) + self.jag.uniform(-3.5, 1)), 9)
                y = hs + sheer(s) * np.minimum(1, hs / MAIN)
                P, N = on(np.full_like(y, s), y, side), outward(np.full_like(y, s), y, side)
                P = P - N * 0.13
                keep = np.ones(len(y), bool)
                if side < 0 and not self.bow:
                    x, c, a, b = HOLE
                    keep = ((s - x) / (a - 0.1)) ** 2 + ((hs - c) / (b - 0.1)) ** 2 > 1
                for i, k in runs(keep):
                    if k - i < 1:
                        continue
                    # A frame's broad side is fore and aft; its face to the planks is `N`.
                    self.wood.beam(P[i:k + 1], N[i:k + 1], 0.34, 0.42, wood(0.1), stuff(growth=0.5), (s * 1.7, side), back=True, caps=True)
        a, b = (self.end(1) - 4.5, 20.7) if self.bow else (-23.2, self.end(1) + 5.2)
        xs = np.linspace(a, b, 8)
        self.wood.beam(np.stack([xs, 0 * xs + 0.55, 0 * xs], -1), v3(0, 1, 0), 0.6, 1.1, wood(0.12), stuff(growth=0.7))
        self.wood.beam(np.stack([xs, 0 * xs + 1.35, 0 * xs], -1), v3(0, 1, 0), 0.7, 0.6, wood(0.12), stuff(growth=0.5))
        if self.bow:  # the stem, a great curved timber, and the knee of the head before it
            hs = np.linspace(0, 17.5, 15)
            P = np.stack([stem(hs) + 0.5, hs, 0 * hs], -1)
            self.wood.beam(P, np.stack([np.gradient(hs), -np.gradient(stem(hs)), 0 * hs], -1), 0.6, 1.0, wood(0.1), stuff(growth=0.6))
        else:
            hs = np.linspace(0, 11.3, 8)
            P = np.stack([-post(hs) - 0.35, hs, 0 * hs], -1)
            self.wood.beam(P, v3(-1, 0, 0), 0.55, 0.7, wood(0.12), stuff(growth=0.6))

    def deck(self, base, x0, x1, holes=(), ragged=1.0, edge=0.3, width=0.44, gone=0.05, beams=True):
        """A deck of planks between x0 and x1, with holes [(x, z, half length, half width)]."""
        step = 0.4
        xs = np.arange(x0, x1, step)
        y = base + sheer(xs) * min(1, base / MAIN)
        room = half(xs, y) - edge
        for z in np.arange(-8 + width / 2, 8, width):
            keep = np.abs(z) + width / 2 < room
            for hx, hz, a, b in holes:
                keep &= ~((np.abs(xs - hx) < a) & (abs(z - hz) < b))
            e = self.end(base) + self.jag.uniform(-1.8, 1.2) * ragged
            keep &= (xs > e) if self.bow else (xs < e)
            cuts = np.cumsum(self.jag.uniform(3.5, 7, 12)) + x0 - 3
            for c0, c1 in zip(np.concatenate([[x0 - 1], cuts]), cuts):
                if self.jag.random() < gone:
                    continue
                for i, k in runs(keep & (xs >= c0) & (xs < c1)):
                    if k - i < 2:
                        continue
                    idx = np.unique([i, (i + k) // 2, k])
                    P = np.stack([xs[idx], y[idx] + 0.0, np.full(len(idx), z)], -1)
                    P[-1, 0] += step * 0.9 if k < len(xs) - 1 else 0
                    self.wood.beam(P, v3(0, 1, 0), width * 0.985, 0.1, wood(0.03), stuff(growth=0.4), (self.jag.uniform(0, 9), self.jag.uniform(0, 9)), lip=0.02)
        if beams:
            for x in np.arange(x0 + 0.6, x1, 2.3):
                if (x < self.end(base) - 2) if self.bow else (x > self.end(base) + 2):
                    continue
                yy = base + float(sheer(x)) * min(1, base / MAIN) - 0.1
                w = float(half(x, yy)) - 0.25
                spans = [(-w, w)]
                for hx, hz, a, b in holes:
                    if abs(x - hx) < a:
                        spans = [(-w, hz - b), (hz + b, w)]
                for a, b in spans:
                    self.wood.beam([[x, yy, a], [x, yy, (a + b) / 2], [x, yy, b]], v3(0, 1, 0), 0.34, 0.36, wood(0.1), stuff(growth=0.35), (x, 0))

    def rails(self):
        xs = np.arange(self.from_, self.to, 0.5)
        for side in (-1, 1):
            for level, x0, x1 in ((MAIN + 1.5, -9.5, 15), (QUARTER + 1.3, -19, -9.5), (POOP + 1.2, -27, -19), (FORE + 1.1, 15, 26.2)):
                keep = (xs >= x0) & (xs <= x1) & ((xs > self.end(level) + 0.6) if self.bow else (xs < self.end(level) - 0.6))
                for i, k in runs(keep):
                    if k - i < 3:
                        continue
                    s = xs[i:k + 1:3]
                    h = level + sheer(s)
                    P = on(s, h, side) + v3(0, 0.12, 0)
                    self.wood.beam(P, v3(0, 1, 0), 0.5, 0.16, wood(0.05), stuff(growth=0.7))
                    # Balusters under the rail on the upper decks.
                    if level > MAIN + 2:
                        for q in np.arange(s[0], s[-1], 0.62):
                            if self.jag.random() < 0.16:
                                continue
                            c = on(q, level + sheer(q), side) - v3(0, 0.95, side * 0.18)
                            self.wood.lathe([(0.05, 0), (0.1, 0.25), (0.045, 0.55), (0.07, 0.9)], 5, c, tint=wood(0.02), stuff=stuff(growth=0.6))

    # --- What the decks carry

    def cannon(self, at, yaw, run=0.0, roll=0.0, carriage=True, pitch=0.0):
        R = rot((0, 1, 0), yaw) @ rot((0, 0, 1), pitch) @ rot((1, 0, 0), roll)
        keep = self.wood.frame
        self.wood.frame = (R, np.asarray(at, float), 1.0)
        iron = np.array([0.2, 0.2, 0.21])
        y = 0.95 if carriage else 0.3
        prof = [(0, -1.45), (0.07, -1.43), (0.1, -1.33), (0.05, -1.24), (0.05, -1.2), (0.2, -1.17), (0.29, -1.08), (0.31, -1.0), (0.31, -1.0), (0.27, -0.98), (0.26, -0.45), (0.26, -0.45), (0.29, -0.42), (0.29, -0.35), (0.24, -0.33), (0.24, -0.33),
                (0.19, 1.2), (0.19, 1.2), (0.215, 1.24), (0.24, 1.42), (0.23, 1.5), (0.19, 1.53), (0.11, 1.54), (0.11, 1.54), (0.1, 1.2), (0, 1.2)]
        self.wood.lathe(prof, 12, (run, y, 0), (1, 0, 0), iron, stuff(1, 0, 0.55, 0))
        self.wood.tube([[run - 0.05, y - 0.02, -0.42], [run - 0.05, y - 0.02, 0.42]], 0.075, 6, iron, stuff(1, 0, 0.5, 0))
        if carriage:
            for z in (-0.33, 0.33):
                self.wood.beam([[-1.15, 0.62, z], [-0.3, 0.9, z], [0.62, 0.98, z]], v3(0, 1, 0), 0.13, 0.52, wood(0.05), WOOD)
                for x in (-0.95, 0.42):
                    self.wood.lathe([(0, 0), (0.24, 0), (0.24, 0), (0.24, 0.13), (0.24, 0.13), (0, 0.13)], 9, (x, 0.24, z + (0.08 if z > 0 else -0.21)), (0, 0, 1), wood(0.1))
            self.wood.box(v3(-0.3, 0.42, 0), (1.5, 0.12, 0.6), tint=wood(0.08))
        self.wood.frame = keep

    def guns(self):
        for s in PORTS:
            if (s > 0) != self.bow:
                continue
            y = GUN + float(sheer(s)) * GUN / MAIN + 0.02
            for side in (-1, 1):
                if s == -6.5 and side > 0:
                    continue
                w = float(half(s, 7.8))
                out = self.jag.uniform(0.2, 0.9)
                self.cannon((float(on(s, 7.8)[0]), y, side * (w - 1.5 + out * 0.6)), -side * math.pi / 2 + self.jag.uniform(-0.06, 0.06), 0.25)
                # The port's lid, hung open or by one hinge.
                n = outward(s, PORT[2] + 0.3, side)
                top = on(s, PORT[2] + float(sheer(s)) * 0.75 + 0.08, side) + n * 0.08
                if self.jag.random() < 0.85:
                    tilt = self.jag.uniform(0.25, 1.15)
                    d = norm(n * math.sin(tilt) - v3(0, 1, 0) * math.cos(tilt) * (1 if self.jag.random() < 0.3 else -0.25))
                    u = norm(np.cross(v3(1, 0, 0), d))
                    self.wood.beam([top, top + d * 0.6, top + d * 1.2], u if u @ n > 0 else -u, 1.2, 0.12, wood(0.04, 0.05), stuff(growth=0.6))
        for s, side in ((-7.3, 1), (9.5, 1), (12.6, -1)):
            if (s > 0) == self.bow:
                self.cannon((s, MAIN + float(sheer(s)), side * (float(half(s, MAIN + 1)) - 1.6)), -side * math.pi / 2 + self.jag.uniform(-0.4, 0.4), 0.1)

    def barrel(self, at, axis, r=0.42, h=1.15, keep=None):
        p = [(0, 0.06), (r * 0.78, 0.06), (r * 0.78, 0.06), (r * 0.82, 0), (r * 0.82, 0), (r * 0.95, h * 0.25), (r, h * 0.5), (r * 0.95, h * 0.75), (r * 0.82, h), (r * 0.82, h), (r * 0.78, h - 0.06), (r * 0.78, h - 0.06), (0, h - 0.06)]
        self.wood.lathe(p, 11, at, axis, wood(0.03, 0.04), WOOD)
        a = norm(axis)
        for k in (0.16, 0.34, 0.66, 0.84):
            q = r * (0.82 + 0.18 * math.sin(math.pi * k)) + 0.012
            self.wood.lathe([(q, k * h - 0.035), (q, k * h + 0.035)], 11, at, a, (0.25, 0.2, 0.17), stuff(1, 0, 0.3, 0))

    def chest(self, at, yaw, open_=1.9, size=1.0, full=True):
        keep = self.wood.frame, self.gold.frame
        R = rot((0, 1, 0), yaw)
        self.wood.frame = self.gold.frame = (R, np.asarray(at, float), size)
        L, W, H = 1.5, 0.95, 0.68
        for z in (-W / 2, W / 2):
            self.wood.box(v3(0, H / 2, z), (L, H, 0.08), tint=wood(0.02, 0.08))
        for x in (-L / 2, L / 2):
            self.wood.box(v3(x, H / 2, 0), (0.08, H, W), tint=wood(0.02, 0.08))
        self.wood.box(v3(0, 0.05, 0), (L, 0.1, W), tint=wood(0.06))
        # The lid is half a barrel, hinged at the back.
        th = np.linspace(0, math.pi, 9)
        arc = np.stack([0 * th, 0.3 * np.sin(th), -W / 2 + W * (1 - np.cos(th)) / 2], -1)
        Rl = rot((1, 0, 0), -open_)
        hinge = v3(0, H, -W / 2)
        for inner in (0, 1):
            A = arc * (1, 0.82, 1) if inner else arc
            G = np.stack([(A - v3(0, 0, -W / 2)) @ Rl.T + hinge + v3(x, 0, 0) for x in (-L / 2, 0, L / 2)], 0)
            mid = G.mean((0, 1)) - Rl @ v3(0, 0.3, 0) * 0.5
            self.wood.grid(G, np.stack(np.broadcast_arrays(np.array([0, L / 2, L])[:, None], np.linspace(0, 1.2, 9)[None]), -1), wood(0.02, 0.08) * (0.7 if inner else 1), WOOD, out=(lambda P, m=mid, i=inner: (P - m) * (-1 if i else 1)))
        for x in (-L / 2 + 0.16, 0, L / 2 - 0.16):
            self.wood.box(v3(x, H / 2, W / 2 + 0.05), (0.1, H, 0.03), tint=(0.25, 0.2, 0.17), stuff=IRON)
            G = np.stack([(arc * 1.04 - v3(0, 0, -W / 2)) @ Rl.T + hinge + v3(x + d, 0, 0) for d in (-0.05, 0.05)], 0)
            mid = G.mean((0, 1)) - Rl @ v3(0, 0.3, 0) * 0.5
            self.wood.grid(G, np.zeros((2, 9, 2)), (0.25, 0.2, 0.17), IRON, out=lambda P, m=mid: P - m)
        if full:
            self.heap(v3(0, H * 0.55, 0), L * 0.47, W * 0.45, 0.38, 130)
        self.wood.frame, self.gold.frame = keep

    def heap(self, c, a, b, high, n):
        """Coins: a mound, and single ones lying on it every way."""
        r, th = np.linspace(0, 1, 6), np.linspace(0, 2 * math.pi, 15)
        H = lambda r, th: high * (1 - r ** 1.7) + 0.05 * np.sin(th * 3 + 1) * (1 - r) + 0.03 * np.sin(th * 7)
        G = np.stack([np.stack([c[0] + a * q * np.cos(th), c[1] + H(q, th), c[2] + b * q * np.sin(th)], -1) for q in r], 0)
        self.gold.grid(G, G[..., [0, 2]], (0.62, 0.42, 0.13), stuff(0, 1, 0, 1), out=(0, 1, 0))
        for _ in range(n):
            q, t = math.sqrt(self.jag.random()) * 1.02, self.jag.uniform(0, 2 * math.pi)
            p = v3(c[0] + a * q * math.cos(t), c[1] + float(H(min(q, 1), t)) + 0.012, c[2] + b * q * math.sin(t))
            ax = norm(v3(self.jag.normal(0, 0.45), 1, self.jag.normal(0, 0.45)))
            k = self.jag.uniform(0.75, 1.1)
            self.gold.lathe([(0.055 * k, 0), (0.055 * k, 0.014), (0.055 * k, 0.014), (0, 0.014)], 7, p, ax, np.array((0.9, 0.62, 0.2)) * self.jag.uniform(0.7, 1.1), stuff(0, 1, 0, 1))

    # --- Masts and rigging

    def rag(self, a, b, drop, belly, seed, which=0):
        """What is left of a sail between two points of its yard, hanging `drop` metres."""
        n, m = 13, 9
        u, v = np.meshgrid(np.linspace(0, 1, n), np.linspace(0, 1, m), indexing="ij")
        r = np.random.default_rng(seed)
        ph = r.uniform(0, 6, 4)
        d = np.asarray(b, float) - a
        side = norm(np.cross(d, v3(0, 1, 0)))
        P = a + d * u[..., None]
        P = P + v3(0, -1, 0) * (drop * v * (1 + 0.13 * np.sin(u * 5 + ph[0])))[..., None]
        fold = belly * np.sin(v * 2.4) * (0.6 + 0.4 * np.sin(u * 6 + ph[1])) + 0.25 * v * np.sin(u * 17 + ph[2] + v * 2)
        P = P + side * fold[..., None]
        uv = np.stack([(u + which) / 2, v], -1)
        self.sail.grid(P, uv, (0.5, 0.5, 0.5), np.stack([v * 0.9, u * 0 + r.random(), 0 * u, 0 * u], -1), out=side)

    def spar(self, a, b, r0, r1, tint=None, k=9):
        a, b = np.asarray(a, float), np.asarray(b, float)
        t = np.linspace(0, 1, 7)[:, None]
        self.wood.tube(a + (b - a) * t, lerp(r0, r1, t[:, 0]), k, wood(0.05) if tint is None else tint, stuff(growth=0.6), (self.jag.uniform(0, 9), 0))

    def yard(self, c, d, long, r, sail=None, seed=0, which=0, drop=6):
        c, d = np.asarray(c, float), norm(d)
        t = np.linspace(-1, 1, 9)
        self.wood.tube(c + d * (t * long / 2)[:, None], r * (1 - 0.5 * np.abs(t) ** 1.5), 8, wood(0.04), stuff(growth=0.6), (seed, 0))
        if sail:
            self.rag(c + d * long / 2 * sail[0] - v3(0, r, 0), c + d * long / 2 * sail[1] - v3(0, r, 0), drop, 0.9, seed, which)

    def line(self, a, b, r=0.035, sag=0.0, n=1, tint=(0.24, 0.22, 0.17)):
        a, b = np.asarray(a, float), np.asarray(b, float)
        t = np.linspace(0, 1, n + 1)
        P = a + (b - a) * t[:, None] - v3(0, 1, 0) * (4 * sag * t * (1 - t))[:, None]
        self.wood.tube(P, r, 3, tint, stuff(0, 0, 0.9, 1), caps=False)

    def weed(self, a, long, n=11):
        """A beard of weed hanging from a point: narrow bands, widest a third down, each its own length."""
        for i in range(n):
            o = self.jag.normal(0, 0.3, 3) * (1, 0.08, 1)
            L = long * self.jag.uniform(0.45, 1.35)
            t = np.linspace(0, 1, 7)
            turn, ph = self.jag.uniform(0, math.pi), self.jag.uniform(0, 6, 2)
            P = a + o + np.stack([0.12 * np.sin(t * 6 + ph[0]) * t, -L * t, 0.12 * np.sin(t * 5 + ph[1]) * t], -1)
            w = 0.055 * np.sin(np.pi * np.clip(t * 0.9 + 0.08, 0, 1)) ** 0.6 * self.jag.uniform(0.7, 1.3)
            d = np.stack([np.cos(turn + t * 2.5), 0 * t, np.sin(turn + t * 2.5)], -1)
            green = np.array((0.11, 0.13, 0.055)) * self.jag.uniform(0.6, 1.5) + np.array((0.05, 0, 0)) * (i % 3 == 0)
            self.sail.grid(np.stack([P - d * w[:, None], P + d * w[:, None]], 1), np.zeros((7, 2, 2)), green, np.stack([np.stack([t * 1.5] * 2, 1), np.full((7, 2), self.jag.random()), np.ones((7, 2)), np.zeros((7, 2))], -1), out=(1, 0, -1))

    def shrouds(self, foot_s, level, head, sides, torn=0.2, n=6, spread=3.6):
        for side in sides:
            lines = []
            for i in range(n):
                s = foot_s - 1.1 - spread * i / (n - 1)
                foot = on(s, level + float(sheer(s)), side) + v3(0, 0, side * 0.55)
                top = np.asarray(head, float) + v3(-0.1 * i, 0, side * 0.35)
                lines.append((foot, top))
                broken = self.jag.random() < torn
                if broken:
                    self.line(top, lerp(top, foot, 0.5) + self.jag.normal(0, 0.7, 3), 0.04, -0.3, 3)
                else:
                    self.line(foot, top, 0.045)
                self.wood.lathe([(0, 0), (0.17, 0.05), (0.17, 0.2), (0, 0.25)], 6, foot - v3(0, 0.1, 0), (0, 1, 0), wood(0.1), stuff(growth=0.8))
                self.line(foot, on(s, level - 2.4, side), 0.04, tint=(0.2, 0.16, 0.13))
            a, b = on(foot_s - 0.5, level + float(sheer(foot_s)), side), on(foot_s - 1.6 - spread, level + float(sheer(foot_s - spread)), side)
            self.wood.beam([a + v3(0, 0, side * 0.35), (a + b) / 2 + v3(0, 0, side * 0.35), b + v3(0, 0, side * 0.35)], v3(0, 1, 0), 0.85, 0.16, wood(0.08), stuff(growth=0.8))
            high = np.linalg.norm(lines[0][1] - lines[0][0])
            for k in range(1, int(high / 0.62)):
                f = k * 0.62 / high
                if f > 0.93 or self.jag.random() < 0.14:
                    continue
                pts = [lerp(foot, top, f) for foot, top in lines]
                i0, i1 = (0, n) if self.jag.random() < 0.7 else sorted(self.jag.choice(n, 2, replace=False))
                for p, q in zip(pts[i0:i1], pts[i0 + 1:i1]):
                    self.line(p, q, 0.022, 0.05)

    def top(self, c, lean):
        """A mast's fighting top: a round platform with its rail."""
        keep = self.wood.frame
        self.wood.frame = (rot((0, 0, 1), lean), np.asarray(c, float), 1.0)
        self.wood.lathe([(0.3, -0.5), (1.0, -0.25), (1.7, 0), (1.7, 0), (1.72, 0.14), (1.72, 0.14), (0.3, 0.14)], 14, tint=wood(0.05), stuff=stuff(growth=0.7))
        self.wood.lathe([(1.66, 0.95), (1.74, 0.95), (1.74, 0.95), (1.74, 1.06), (1.74, 1.06), (1.66, 1.06)], 14, tint=wood(0.05), stuff=stuff(growth=0.7), a0=0.5, a1=5.4)
        for a in np.linspace(0.5, 5.4, 12):
            self.wood.tube([[1.7 * math.cos(a), 0.1, 1.7 * math.sin(a)], [1.7 * math.cos(a), 1.0, 1.7 * math.sin(a)]], 0.045, 4, wood(0.05), stuff(growth=0.7), caps=False)
        self.wood.frame = keep


def transom(p):
    """The stern's face: windows in two rows between carved pilasters, a gallery, a shield, lanterns."""
    w = p.wood
    X = lambda h: -post(h) - 0.04
    lean = lambda h: norm(v3(-1, 0.2 if h > 11 else -0.6, 0))
    level = float(sheer(-27))
    rows = [(MAIN + level + 1.15, 2.2, WINDOWS, 0.92), (QUARTER + level + 1.05, 1.85, WINDOWS[1:5], 0.86)]
    # Planks across it, left open at the windows.
    for h in np.arange(8.2, POOP + level + 1.4, 0.42):
        b = float(half(-27, h)) - 0.02
        xs = np.arange(-b, b + 0.05, 0.1)
        keep = np.ones(len(xs), bool)
        for sill, tall, where, wide in rows:
            if sill - 0.1 < h < sill + tall:
                for z in where:
                    keep &= np.abs(xs - z) > wide / 2
        for i, k in runs(keep):
            if k - i < 1:
                continue
            P = np.stack([np.full(3, X(h)), np.full(3, h), np.linspace(xs[i] - (0.05 if i else 0), xs[k] + 0.05, 3)], -1)
            w.beam(P, lean(h), 0.43, 0.14, wood(0.03), stuff(growth=0.35), (p.jag.uniform(0, 9), h), lip=0.02)
    gold, paint = np.array((0.55, 0.4, 0.16)), np.array((0.3, 0.13, 0.1))
    for r, (sill, tall, where, wide) in enumerate(rows):
        for z in where:
            x0, x1 = X(sill), X(sill + tall)
            at = lambda u, v, o=0.0: v3(lerp(x0, x1, v) - o, sill + tall * v, z + u * wide)
            # Frame, bars, and what is left of the panes.
            th = np.linspace(0, 1, 5)
            for u in (-0.5, 0.5):
                w.beam([at(u, 0, 0.1), at(u, 0.5, 0.1), at(u, 0.9, 0.1)], v3(-1, 0, 0), 0.1, 0.24, gold, stuff(0, 0.7, 0.3, 0))
            arch = [at(-0.5 * math.cos(a), 0.88 + 0.12 * math.sin(a), 0.1) for a in np.linspace(0, math.pi, 7)]
            w.tube(arch, 0.07, 5, gold, stuff(0, 0.7, 0.3, 0))
            w.beam([at(-0.62, 0, 0.16), at(0, 0, 0.16), at(0.62, 0, 0.16)], v3(0, 1, 0), 0.3, 0.13, gold, stuff(0, 0.7, 0.4, 0))
            for u in (-0.17, 0.17):
                w.beam([at(u, 0, 0.03), at(u, 0.95, 0.03)], v3(-1, 0, 0), 0.035, 0.06, (0.2, 0.17, 0.13), stuff(growth=0.2), caps=False)
            for v in (0.2, 0.4, 0.6, 0.8):
                w.beam([at(-0.5, v, 0.03), at(0.5, v, 0.03)], v3(-1, 0, 0), 0.035, 0.06, (0.2, 0.17, 0.13), stuff(growth=0.2), caps=False)
            for i in range(3):
                for k in range(5):
                    if p.jag.random() < 0.3:
                        continue
                    a, b = (i - 1.5) / 3, (i - 0.5) / 3
                    c, d = k * 0.2, min(0.97, (k + 1) * 0.2)
                    G = np.array([[at(a, c), at(a, d)], [at(b, c), at(b, d)]])
                    p.glass.grid(G, G[..., [2, 1]], (0.5,) * 3, (0, 0, p.jag.random(), 0), out=(-1, 0, 0))
        # Pilasters between them: turned, with a scroll for a head.
        gaps = [where[0] - 0.69] + [(a + b) / 2 for a, b in zip(where, where[1:])] + [where[-1] + 0.69]
        for z in gaps:
            base = v3(X(sill - 0.1) - 0.16, sill - 0.15, z)
            ax = v3(X(sill + tall) - X(sill), tall, 0)
            w.lathe([(0.14, 0), (0.14, 0.12), (0.14, 0.12), (0.08, 0.2), (0.115, 0.55), (0.085, 1.0), (0.11, 1.45), (0.075, tall - 0.25), (0.15, tall - 0.1), (0.15, tall + 0.1)], 7, base, ax, gold, stuff(0, 0.8, 0.35, 0))
            a = np.linspace(0, 2.5 * math.pi, 14)
            R = 0.2 * (1 - a / (3.2 * math.pi))
            c = base + ax + v3(-0.12, 0.16, 0)
            for m in (-1, 1):
                w.tube(np.stack([c[0] + 0 * a, c[1] + R * np.cos(a) * 1.0, c[2] + m * (0.17 - R * np.sin(a))], -1), 0.045 * (1 - 0.5 * a / a[-1]), 4, gold, stuff(0, 0.9, 0.3, 0), hint=(1, 0, 0))
    # Mouldings right across.
    for h, t, d in ((MAIN + level + 0.55, 0.3, 0.42), (MAIN + level + 3.65, 0.28, 0.36), (QUARTER + level + 3.25, 0.3, 0.4), (POOP + level + 1.45, 0.36, 0.5), (9.0, 0.3, 0.3)):
        b = float(half(-27, h)) + 0.12
        z = np.linspace(-b, b, 9)
        bow_ = 0.16 * (1 - (z / b) ** 2)
        P = np.stack([X(h) - 0.05 - bow_, np.full(9, h) + bow_ * 0.9, z], -1)
        w.beam(P, v3(0, 1, 0), d, t, paint * 1.1, stuff(growth=0.45))
        w.tube(P + v3(-d / 2, -t * 0.3, 0), 0.07, 5, gold, stuff(0, 0.8, 0.35, 0))
    # The open gallery under the lower windows.
    h = MAIN + level + 0.55
    b = float(half(-27, h)) + 0.2
    zz = np.linspace(-b, b, 11)
    out = 1.5 + 0.35 * (1 - (zz / b) ** 2)
    for i in range(10):
        q = np.array([[[X(h), h, zz[i]], [X(h) - out[i], h, zz[i]]], [[X(h), h, zz[i + 1]], [X(h) - out[i + 1], h, zz[i + 1]]]])
        w.grid(q, q[..., [0, 2]], wood(0.03), WOOD, out=(0, 1, 0))
        w.grid(q - v3(0, 0.14, 0), q[..., [0, 2]], wood(0.12), WOOD, out=(0, -1, 0))
    edge = np.stack([X(h) - out, np.full(11, h), zz], -1)
    w.beam(edge + v3(0, 0.05, 0), v3(0, 1, 0), 0.22, 0.3, gold, stuff(0, 0.6, 0.4, 0))
    w.beam(edge + v3(0, 1.05, 0), v3(0, 1, 0), 0.24, 0.13, wood(0.05), stuff(growth=0.6))
    for z in np.arange(-b + 0.2, b, 0.36):
        if p.jag.random() < 0.18:
            continue
        o = float(np.interp(z, zz, out))
        w.lathe([(0.06, 0), (0.1, 0.2), (0.045, 0.45), (0.1, 0.7), (0.06, 0.92)], 6, (X(h) - o, h + 0.02, z), tint=gold * 0.9, stuff=stuff(0, 0.5, 0.5, 0))
    for z in np.linspace(-b + 0.3, b - 0.3, 6):  # brackets under it
        o = float(np.interp(z, zz, out))
        w.beam(curve([[X(h - 1.9), h - 1.9, z], [X(h) - o * 0.4, h - 1.3, z], [X(h) - o * 0.92, h - 0.2, z]], 6), v3(-1, -1, 0), 0.2, 0.3, gold * 0.85, stuff(0, 0.5, 0.5, 0))
    # The shield over the upper windows: a sun with a face of rays, and dolphins curling to it from both sides.
    h = POOP + level + 0.35
    c = v3(X(h) - 0.25, h, 0)
    w.lathe([(0, 0.34), (0.35, 0.3), (0.62, 0.14), (0.62, 0.14), (0.76, 0.16), (0.8, 0.05), (0.8, -0.1)], 18, c, (-1, 0.2, 0), gold, stuff(0, 1, 0.25, 0))
    for i in range(16):
        a = i / 16 * 2 * math.pi
        d = v3(0, math.sin(a), math.cos(a))
        long = 0.72 if i % 2 else 0.5
        w.tube([c + d * 0.72, c + d * (0.75 + long * 0.5) + v3(0, 0, 0.05 * (i % 2)), c + d * (0.75 + long)], [0.13, 0.09, 0], 4, gold, stuff(0, 1, 0.25, 0), hint=(1, 0, 0))
    for m in (-1, 1):
        t = np.linspace(0, 1, 16)
        z = m * (1.7 + 3.2 * t)
        y = h - 0.1 + 0.42 * np.sin(t * 5.2) * (1 - 0.3 * t)
        w.tube(np.stack([X(y) - 0.2, y, z], -1), 0.3 * np.sin(np.pi * (t * 0.86 + 0.1)) ** 0.8, 7, gold, stuff(0, 0.9, 0.35, 0), hint=(1, 0, 0))
        e = np.array([X(y[-1]) - 0.2, y[-1], z[-1]])
        for a in (-0.7, 0.7):
            w.tube([e, e + v3(0, 0.45 * math.sin(a + 0.4), m * 0.45), e + v3(0, 0.8 * math.sin(a + 0.4), m * 0.5)], [0.09, 0.13, 0.02], 5, gold, stuff(0, 0.9, 0.35, 0), hint=(1, 0, 0))
    # Three great lanterns along the taffrail.
    h = POOP + level + 1.5
    for z, k in ((-3.4, 1.0), (0, 1.3), (3.4, 1.0)):
        o = v3(X(h) - 0.55, h + 0.5, z)
        w.tube([[X(h) + 0.2, h - 0.1, z], [X(h) - 0.35, h, z], list(o)], 0.07, 6, (0.25, 0.22, 0.17), IRON)
        g = np.array((0.5, 0.4, 0.2))
        w.lathe([(0, 0), (0.25 * k, 0.05), (0.3 * k, 0.15 * k), (0.3 * k, 0.15 * k), (0.24 * k, 0.2 * k)], 8, o, tint=g, stuff=stuff(0.3, 0.7, 0.4, 0))
        w.lathe([(0.44 * k, 0.98 * k), (0.47 * k, 1.05 * k), (0.47 * k, 1.05 * k), (0.28 * k, 1.28 * k), (0.1 * k, 1.38 * k), (0.12 * k, 1.5 * k), (0, 1.62 * k)], 8, o, tint=g, stuff=stuff(0.3, 0.7, 0.4, 0))
        p.glass.lathe([(0.25 * k, 0.2 * k), (0.42 * k, 0.98 * k)], 8, o, tint=(0.5,) * 3, stuff=(0, 1, 0.3, 0))
        for i in range(8):
            a = i / 8 * 2 * math.pi
            d = v3(math.cos(a), 0, math.sin(a))
            w.tube([o + d * 0.25 * k + v3(0, 0.2 * k, 0), o + d * 0.44 * k + v3(0, 1.0 * k, 0)], 0.025 * k, 4, g, stuff(0.3, 0.7, 0.4, 0), caps=False)
    # The quarter galleries: a bay with windows on each side, domed above and drawn to a drop below.
    for side in (-1, 1):
        s0 = -23.6
        base = on(s0, MAIN + float(sheer(s0)) + 1.0, side)
        o = base + v3(0, 0, -side * 0.45)
        a0, a1 = (0, math.pi) if side > 0 else (math.pi, 2 * math.pi)
        ring = lambda prof, tint, st, m=w, n=6: [m.lathe(prof, n, o, (0, 1, 0), tint, st, a0=u0, a1=u1) for u0, u1 in [(-math.pi / 2 - (0 if side > 0 else math.pi), math.pi / 2 - (0 if side > 0 else math.pi))]]
        ring([(0.1, -3.2), (0.5, -2.4), (1.2, -1.2), (1.75, -0.35), (1.75, -0.35), (1.85, -0.2), (1.85, 0.0), (1.85, 0.0), (1.6, 0.02), (1.6, 0.02), (1.6, 0.5)], wood(0.02, 0.05), stuff(0, 0.15, 0.5, 0))
        ring([(1.6, 2.4), (1.6, 2.6), (1.6, 2.6), (1.9, 2.72), (1.9, 2.9), (1.9, 2.9), (1.55, 3.1), (1.3, 3.5), (0.7, 3.95), (0.2, 4.2), (0.1, 4.7), (0, 4.9)], wood(0.06, 0.05), stuff(0, 0.15, 0.6, 0))
        ring([(1.55, 0.5), (1.55, 2.4)], (0.5,) * 3, (0, 0, 0.5, 0), p.glass)
        for i in range(7):
            a = -math.pi / 2 - (0 if side > 0 else math.pi) + math.pi * i / 6
            ax, zz_ = norm(np.cross(v3(0, 1, 0), v3(0, 0, 1))), None
            b = np.cross(v3(0, 1, 0), ax)
            d = ax * math.cos(a) + b * math.sin(a)
            w.lathe([(0.1, 0.5), (0.13, 0.6), (0.07, 0.8), (0.1, 1.4), (0.07, 2.1), (0.13, 2.4)], 5, o + d * 1.6, tint=gold, stuff=stuff(0, 0.7, 0.4, 0))


def cabin(p):
    """The captain's: the front half fallen in, a table under the windows, a chair, a chest, charts' shelves, a globe."""
    w, y = p.wood, MAIN + float(sheer(-20))
    x0 = -12.2
    b = float(half(x0, MAIN + 1)) - 0.3
    for z in np.arange(-b, b, 0.42):  # the front wall, its middle open
        if abs(z - 0.4) < 2.0:
            continue
        top = QUARTER - 0.1 + (0 if abs(z - 0.4) > 2.9 else -p.jag.uniform(0.5, 2.5)) + float(sheer(x0))
        w.beam([[x0, MAIN + float(sheer(x0)), z], [x0, (MAIN + top) / 2, z], [x0, top, z]], v3(1, 0, 0), 0.41, 0.1, wood(0.03, 0.05), stuff(growth=0.3), (z * 3, 1), lip=0.02)
    t = v3(-22.6, y, 0.4)
    R = rot((0, 1, 0), 0.25) @ rot((1, 0, 0), 0.1)
    w.box(t + v3(0, 1.0, 0), (1.5, 0.12, 3.4), R, wood(0.02, 0.1), stuff(growth=0.2), (3, 2))
    for dx in (-0.6, 0.6):
        for dz in (-1.5, 1.5):
            w.lathe([(0.09, 0), (0.13, 0.25), (0.07, 0.5), (0.12, 0.8), (0.1, 0.96)], 7, t + R @ v3(dx, -0.02, dz), tint=wood(0.04, 0.1))
    w.box(t + v3(0.1, 1.12, -0.7), (0.5, 0.1, 0.36), R, (0.35, 0.22, 0.16), stuff(growth=0.1))
    w.lathe([(0.05, 0), (0.14, 0.03), (0.05, 0.08), (0.04, 0.22), (0.1, 0.25)], 8, t + v3(-0.1, 1.08, 0.5), tint=(0.5, 0.38, 0.15), stuff=stuff(0, 1, 0.1, 0))
    g = v3(-20.3, y + 0.95, 3.0)  # the globe in its stand
    w.lathe([(0.55 * math.sin(a), -0.55 * math.cos(a)) for a in np.linspace(0, math.pi, 11)], 16, g, (0.35, 1, 0), (0.42, 0.36, 0.22), stuff(growth=0.25))
    w.lathe([(0.6, -0.04), (0.72, -0.04), (0.72, -0.04), (0.72, 0.04), (0.72, 0.04), (0.6, 0.04)], 18, g, tint=wood(0.05, 0.1))
    for a in (0.4, 2.5, 4.6):
        w.lathe([(0.05, 0), (0.08, 0.3), (0.05, 0.9)], 6, g + v3(0.62 * math.cos(a), -0.95, 0.62 * math.sin(a)), tint=wood(0.05, 0.1))
    c = v3(-20.9, y, -0.4)  # the chair, fallen back from the table
    Rc = rot((0, 1, 0), 0.5) @ rot((0, 0, 1), -1.25)
    w.box(c + Rc @ v3(0, 0.55, 0) + v3(0, 0.45, 0), (0.7, 0.09, 0.75), Rc, wood(0.03, 0.1))
    w.box(c + Rc @ v3(0.34, 1.1, 0) + v3(0, 0.45, 0), (0.09, 1.1, 0.75), Rc, wood(0.03, 0.1))
    for dx, dz in ((-0.3, -0.32), (-0.3, 0.32), (0.3, -0.32), (0.3, 0.32)):
        w.box(c + Rc @ v3(dx, 0.27, dz) + v3(0, 0.45, 0), (0.08, 0.55, 0.08), Rc, wood(0.03, 0.1))
    p.chest(v3(-17.6, y - 0.08, -3.4), 0.5, 1.9, 1.15)
    for k in range(4):  # shelves against the side
        w.box(v3(-17.6, y + 0.5 + k * 0.75, 5.05), (2.6, 0.07, 0.5), None, wood(0.05, 0.08))
        for j in range(7):
            if p.jag.random() < 0.45:
                h = p.jag.uniform(0.28, 0.45)
                w.box(v3(-18.7 + j * 0.34, y + 0.54 + k * 0.75 + h / 2, 5.0), (0.16, h, 0.34), rot((0, 0, 1), p.jag.uniform(-0.25, 0.25)), np.array((0.4, 0.25, 0.18)) * p.jag.uniform(0.6, 1.2), stuff(growth=0.2))
    for x in (-18.9, -16.3):
        w.box(v3(x, y + 1.5, 5.05), (0.08, 3.0, 0.52), None, wood(0.05, 0.08))


def hold(p):
    """Cargo in both halves' holds, tumbled to the low side."""
    w, r = p.wood, p.jag
    spots = [(-18.2, 1.2), (-17.4, -0.6), (-16.0, 2.6), (-15.2, 3.6), (-7.2, 3.4), (-6.0, 2.6), (-5.0, 4.2), (-3.6, 3.0)] if not p.bow else [(8.2, 2.6), (9.4, 3.6), (10.6, -2.8), (12.4, -1.6), (13.2, 1.8), (15.0, 0.8)]
    for i, (x, z) in enumerate(spots):
        y = 1.75
        if i % 3 == 2:
            k = r.uniform(0.9, 1.3)
            w.box(v3(x, y + k / 2, z), (k, k, k), rot((0, 1, 0), r.uniform(0, 1.5)), wood(0.02, 0.05), WOOD, (i * 2, i))
            for d in (-1, 1):
                w.box(v3(x, y + k / 2 + d * (k / 2 - 0.08), z), (k * 1.06, 0.13, k * 1.06), rot((0, 1, 0), 0), wood(0.08, 0.05), WOOD)
        elif i % 2:
            p.barrel(v3(x, y, z), v3(r.normal(0, 0.1), 1, r.normal(0, 0.1)), 0.5, 1.3)
        else:
            p.barrel(v3(x, y + 0.48, z), v3(1, 0, r.uniform(-1, 1)), 0.5, 1.3)
    if p.bow:
        p.chest(v3(11.4, 1.72, 0.6), 2.2, 1.9, 1.2)
    else:
        p.chest(v3(-13.6, 1.72, 2.0), -2.6, 1.9, 1.3)
        p.chest(v3(-9.2, 1.72, 2.6), 2.9, 1.5, 1.1)


def ceiling(p):
    """The hold's floor: planks laid over the frames' feet."""
    a, b = (p.end(2) - 0.5, 17.5) if p.bow else (-18.5, p.end(2) + 0.8)
    for z in np.arange(-3.3, 3.4, 0.5):
        if p.jag.random() < 0.08:
            continue
        xs = np.linspace(a + p.jag.uniform(0, 1.5), b - p.jag.uniform(0, 1.5), 7)
        xs = xs[half(xs, 1.9) > abs(z) + 0.15]
        if len(xs) > 2:
            p.wood.beam(np.stack([xs, 0 * xs + 1.7 + 0.02 * z * z, 0 * xs + z], -1), v3(0, 1, 0), 0.49, 0.1, wood(0.06), stuff(growth=0.35), (z * 5, z), lip=0.02)


def rudder(p):
    w = p.wood
    for i, h in enumerate(np.arange(0.4, 9.2, 0.8)):
        wide = 2.1 - 0.13 * h
        w.beam([[-post(h) - 0.55, h, 0.12], [-post(h) - 0.55 - wide / 2, h, 0.35], [-post(h) - 0.55 - wide, h, 0.6]], v3(0, 0.05, 1), 0.8, 0.34, wood(0.08), stuff(growth=0.75), (i * 2, 0), lip=0.02)
    for h in (1.6, 4.2, 6.8):
        w.box(v3(-post(h) - 0.9, h, 0.15), (2.0, 0.16, 0.5), rot((0, 1, 0), -0.25), (0.24, 0.18, 0.15), IRON)


def helm(p):
    """The wheel on the quarterdeck, and a companion ladder up to it."""
    w, y = p.wood, QUARTER + float(sheer(-12.5)) + 0.05
    c = v3(-12.4, y + 1.15, 0)
    w.box(c - v3(0.25, 0.55, 0), (0.4, 1.3, 0.5), None, wood(0.05, 0.08))
    for a in np.arange(10) / 10 * 2 * math.pi:
        d = v3(0, math.sin(a), math.cos(a))
        w.lathe([(0.03, 0.1), (0.045, 0.5), (0.03, 0.85), (0.05, 1.0), (0.03, 1.2)], 5, c, d, wood(0.02, 0.1))
    a = np.linspace(0, 2 * math.pi, 21)
    for r, t in ((0.86, 0.07), (0.2, 0.1)):
        w.tube(np.stack([0 * a + c[0], c[1] + r * np.sin(a), c[2] + r * np.cos(a)], -1), t, 6, wood(0.03, 0.1), stuff(growth=0.5), hint=(1, 0, 0), caps=False)
    for side in (-3.6, 4.1):
        f, h = v3(-8.0, MAIN + float(sheer(-8)), side), v3(-9.9, QUARTER + float(sheer(-10)), side)
        for z in (-0.6, 0.6):
            w.beam([f + v3(0, 0, z), (f + h) / 2 + v3(0, 0, z), h + v3(0, 0, z)], v3(1, 0.5, 0), 0.09, 0.3, wood(0.05), WOOD)
        for k in np.linspace(0.08, 0.94, 11):
            if p.jag.random() > 0.14:
                w.box(lerp(f, h, k), (0.3, 0.06, 1.15), None, wood(0.05))


def head(p):
    """The bow's ornament: the knee, rails sweeping down to it, and an eagle with its wings laid back along the rails."""
    w = p.wood
    knee = curve([[24.0, 7.0, 0], [27.0, 9.4, 0], [30.2, 11.6, 0], [32.6, 13.4, 0]], 9)
    w.beam(knee, v3(0.6, -1, 0), 0.5, np.linspace(2.6, 0.8, 10), wood(0.05), stuff(growth=0.65))
    gold = np.array((0.52, 0.38, 0.17))
    for side in (-1, 1):
        for lift, o in ((0, 0), (1.5, 0.35)):
            s = on(24.5, 14.0 + lift, side)
            P = curve([list(s), [28.3, 12.3 + lift, side * (1.7 + o)], [30.6, 12.1 + lift * 0.8, side * (0.9 + o * 0.5)], [32.5, 13.3 + lift * 0.35, side * 0.3]], 10)
            w.beam(P, v3(0, 1, 0), 0.24, 0.3, wood(0.03, 0.04), stuff(0, 0.25, 0.6, 0))
        # Grating between them.
        for k in np.linspace(0.1, 0.85, 8):
            a = curve([list(on(24.5, 14.0, side)), [28.3, 12.3, side * 1.7], [30.6, 12.1, side * 0.9], [32.5, 13.3, side * 0.3]], 20)[int(k * 20)]
            w.beam([a, (a + [a[0], a[1], 0]) / 2, [a[0], a[1], 0]], v3(0, 1, 0), 0.14, 0.12, wood(0.05), stuff(growth=0.6), caps=False)
    # The eagle: body and neck, head with its beak, feathers as overlapping blades.
    st = stuff(0, 0.55, 0.4, 0)
    body = curve([[31.0, 11.6, 0], [32.0, 13.2, 0], [32.9, 14.8, 0], [33.3, 16.1, 0], [33.9, 16.9, 0]], 14)
    t = np.linspace(0, 1, 15)
    w.tube(body, np.interp(t, [0, 0.3, 0.55, 0.78, 0.92, 1], [0.35, 0.8, 0.78, 0.5, 0.47, 0.3]), 10, gold, st, hint=(0, 0, 1))
    w.tube(curve([[33.7, 16.95, 0], [34.4, 17.0, 0], [34.75, 16.75, 0], [34.8, 16.4, 0]], 7), [0.3, 0.27, 0.22, 0.17, 0.13, 0.09, 0.05, 0.0], 7, gold * 1.1, st, hint=(0, 0, 1))
    for side in (-1, 1):
        w.tube([[33.95, 17.08, side * 0.27], [34.02, 17.08, side * 0.33]], [0.09, 0.05], 6, (0.1, 0.08, 0.06), st)
        w.tube([[33.5, 17.25, side * 0.3], [34.15, 17.2, side * 0.36]], [0.05, 0.09], 5, gold, st)
        for row, (n, long, y0) in enumerate(((9, 3.1, 0), (8, 2.2, 0.16), (7, 1.3, 0.3))):
            for i in range(n):
                u = i / (n - 1)
                root = v3(32.9 - 0.55 * u, 15.1 - 1.5 * u, side * (0.72 + 0.05 * row))
                d = norm(v3(-1, 0.62 - 1.0 * u, side * (0.34 - 0.05 * row)))
                L = long * (1 - 0.35 * u)
                P = np.stack([root + d * L * q + v3(0, -0.25 * q * q, side * 0.25 * math.sin(q * 2.5)) for q in np.linspace(0, 1, 5)])
                w.beam(P, norm(v3(0.1, 0.45, side)), np.array([0.2, 0.34, 0.36, 0.28, 0.06]), 0.07, gold * (1 - 0.06 * i % 2), st, (i, row), lip=0.03, caps=False)


def anchor(w, c, R, size=1.0, tint=(0.24, 0.17, 0.14)):
    """An old admiralty anchor, 4.6 m at size 1, its ring at the origin and its crown down."""
    keep = w.frame
    w.frame = (R, np.asarray(c, float), size)
    st = stuff(1, 0, 0.75, 0)
    w.beam([[0, 0, 0], [0, -2, 0], [0, -4.3, 0]], v3(1, 0, 0), np.array([0.24, 0.3, 0.38]), 0.3, tint, st)
    a = np.linspace(0, 2 * math.pi, 13)
    w.tube(np.stack([0 * a, 0.42 + 0.42 * np.sin(a), 0.42 * np.cos(a)], -1), 0.075, 6, tint, st, hint=(1, 0, 0), caps=False)
    w.beam([[-0.1, -0.55, -2.0], [-0.1, -0.5, 0], [-0.1, -0.55, 2.0]], v3(0, 1, 0), np.array([0.25, 0.42, 0.25]), 0.36, wood(0.08), stuff(growth=0.8))
    for z in (-0.9, -0.3, 0.3, 0.9):
        w.box(v3(-0.1, -0.7, z), (0.5, 0.44, 0.09), None, tint, st)
    for m in (-1, 1):
        arm = curve([[m * 0.0, -4.35, 0], [m * 0.95, -4.2, 0], [m * 1.7, -3.5, 0], [m * 2.05, -2.7, 0]], 8)
        w.tube(arm, np.linspace(0.24, 0.1, 9), 7, tint, st, hint=(0, 0, 1))
        d = norm(arm[-1] - arm[-4])
        n = v3(-m * d[1], m * d[0], 0) * 1.0
        q = arm[-2]
        fl = [q - d * 0.55 + v3(0, 0, -0.42), q - d * 0.55 + v3(0, 0, 0.42), q + d * 0.5]
        for s in (-1, 1):
            o = n * 0.07 * s * m
            f = np.array([p + n * (-0.1) * 1 + o for p in fl])
            tri = [[0, 1, 2]] if np.dot(np.cross(f[1] - f[0], f[2] - f[0]), n * s) > 0 else [[0, 2, 1]]
            w.add(f, np.repeat((n * s)[None], 3, 0), tri, None, tint, st)
    w.frame = keep


def chain(w, points, link=0.62, r=0.07, tint=(0.24, 0.17, 0.13)):
    """A chain along a curve, every other link turned."""
    P = curve(points, 400)
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    step = link * 0.72
    for i, d in enumerate(np.arange(link / 2, s[-1] - link / 2, step)):
        c = np.array([np.interp(d, s, P[:, k]) for k in range(3)])
        e = np.array([np.interp(min(d + 0.2, s[-1]), s, P[:, k]) for k in range(3)])
        t = norm(e - c)
        u = norm(np.cross(t, v3(0.2, 0.1, 1)))
        v = np.cross(t, u)
        o = u if i % 2 else v
        a = np.linspace(0, 2 * math.pi, 9)
        w.tube(c + t * (np.cos(a) * link / 2)[:, None] + o * (np.sin(a) * link * 0.3)[:, None], r, 4, tint, stuff(1, 0, 0.6, 0), hint=np.cross(t, o), caps=False)


def stern_part():
    p = Part(False)
    p.planks()
    p.frames()
    p.apart("inner", lambda: p.deck(GUN, -24.5, 0, holes=[(-9.5, 0, 2.0, 1.9)], gone=0.08))
    p.deck(MAIN, -25.5, 0, holes=[(-5.9, 0.3, 1.9, 1.9)])
    p.deck(QUARTER, -26.3, -9.6, holes=[(-15.5, 0.6, 1.7, 1.7)], ragged=0)
    p.deck(POOP, -27, -19, ragged=0)
    b = float(half(-19, QUARTER + 1)) - 0.3
    for z in np.arange(-b, b, 0.42):  # the front of the poop cabin, its door gone
        if abs(z + 1.2) > 1.6:
            w = [[-19, QUARTER + float(sheer(-19)), z], [-19, 17.5, z], [-19, POOP + float(sheer(-19)) - 0.1, z]]
            p.wood.beam(w, v3(1, 0, 0), 0.41, 0.1, wood(0.03, 0.05), stuff(growth=0.4), (z * 3, 2), lip=0.02)
    p.rails()
    p.apart("face", lambda: transom(p))
    for build in (cabin, ceiling, hold):
        p.apart("inner", lambda: build(p))
    p.apart("guns_", p.guns)
    rudder(p)
    helm(p)
    # Main mast: leaning on, its topmast broken over and hanging in its own rigging.
    lean = -0.1
    up = norm(v3(math.sin(-lean) , math.cos(lean), 0.02))
    foot = v3(-4.6, 1.4, 0)
    top = foot + up * 28.5
    p.spar(foot, top, 0.52, 0.36, k=12)
    for h in (11, 14, 17, 20, 23):
        c = foot + up * h
        p.wood.lathe([(0.49 - h * 0.004, -0.12), (0.52 - h * 0.004, -0.08), (0.52 - h * 0.004, 0.08), (0.49 - h * 0.004, 0.12)], 12, c, up, (0.24, 0.18, 0.15), IRON)
    p.top(foot + up * 26.2, lean)
    p.spar(top + v3(0.3, 0.6, 0.2), top + v3(4.6, -8.5, 3.0), 0.3, 0.2)
    p.spar(top, top + v3(0.15, 1.3, 0.05), 0.34, 0.12)
    p.yard(foot + up * 21.5 + v3(0.55, 0, 0), (0.12, 0.2, 1), 17.5, 0.3, (-0.8, 0.15), 11, 0, 8.0)
    p.yard(top + v3(3.2, -5.4, 1.9), (0.5, -0.55, 0.8), 9.5, 0.2, (-0.7, 0.6), 12, 1, 4.5)
    p.shrouds(-4.6, MAIN + 1.0, foot + up * 25.6, (-1, 1), 0.2, 6, 3.4)
    # Mizzen, with the lateen's long slanting yard.
    lean = 0.05
    up = norm(v3(math.sin(-lean), math.cos(lean), -0.02))
    foot = v3(-16.2, 6.4, 0)
    top = foot + up * 27.0
    p.spar(foot, top, 0.4, 0.2, k=10)
    p.top(foot + up * 19.6, lean)
    c = foot + up * 15.5 + v3(0, 0, 0.5)
    d = norm(v3(1, -0.95, 0.12))
    p.spar(c - d * 9.0, c + d * 6.5, 0.13, 0.24)
    p.rag(c - d * 7.6, c + d * 1.5, 7.0, 0.8, 14, 1)
    p.yard(foot + up * 23.6 + v3(0.3, 0, 0), (0.05, -0.12, 1), 8.5, 0.16, (-0.2, 0.85), 15, 0, 3.6)
    p.shrouds(-16.2, QUARTER + 0.8, foot + up * 19.0, (-1, 1), 0.3, 5, 2.6)
    # Lines between the masts, and weed on whatever hangs.
    m = v3(-4.6, 1.4, 0) + norm(v3(math.sin(0.1), math.cos(0.1), 0.02)) * 26
    p.line(foot + up * 19.4, m, 0.05, 2.2, 7)
    p.line(foot + up * 26.5, m + v3(0, 2, 0), 0.04, 1.2, 6)
    p.line(m, on(-9, MAIN + 1.6, -1), 0.04, 1.5, 5)
    for a, long in ((foot + up * 15, 2.2), (m - v3(0, 4.6, 5), 2.4), (m - v3(0, 4.6, -4), 2.0), (v3(-26.9, 14.0, 4), 1.8), (v3(-28.6, 13.2, -3), 1.8), (on(-10, 16.3, 1), 1.6), (on(-13, 16.3, -1), 1.6), (m, 2.4)):
        p.weed(a, long)
    return p


def bow_part():
    p = Part(True)
    p.planks()
    p.frames()
    p.apart("inner", lambda: p.deck(GUN, 2, 23.5, holes=[(10.6, 0, 1.9, 1.9)], gone=0.08))
    p.deck(MAIN, 2, 25, holes=[(8.8, 0.2, 1.9, 1.9)])
    p.deck(FORE, 15, 25.8, ragged=0)
    b = float(half(15, MAIN + 1)) - 0.3
    for z in np.arange(-b, b, 0.42):
        if abs(z - 1.0) > 1.7:
            p.wood.beam([[15, MAIN + float(sheer(15)), z], [15, 13, z], [15, FORE + float(sheer(15)) - 0.1, z]], v3(-1, 0, 0), 0.41, 0.1, wood(0.03, 0.05), stuff(growth=0.4), (z * 3, 2), lip=0.02)
    p.rails()
    for build in (ceiling, hold):
        p.apart("inner", lambda: build(p))
    p.apart("guns_", p.guns)
    head(p)
    w = p.wood
    # Fore mast, whole to its topmast's stump.
    lean = -0.03
    up = norm(v3(math.sin(-lean), math.cos(lean), 0.03))
    foot = v3(17.2, 1.4, 0)
    top = foot + up * 27.0
    p.spar(foot, top, 0.48, 0.32, k=12)
    for h in (13, 16, 19, 22):
        w.lathe([(0.46 - h * 0.004, -0.12), (0.49 - h * 0.004, -0.08), (0.49 - h * 0.004, 0.08), (0.46 - h * 0.004, 0.12)], 12, foot + up * h, up, (0.24, 0.18, 0.15), IRON)
    p.top(foot + up * 24.8, lean)
    p.spar(top - up * 2.2 + v3(0.5, 0, 0), top + up * 5.8 + v3(0.6, 0, 0.5), 0.28, 0.12)
    p.yard(foot + up * 20.3 + v3(0.5, 0, 0), (-0.1, -0.16, 1), 16.5, 0.28, (-0.15, 0.85), 21, 1, 7.5)
    p.yard(top + up * 2.6 + v3(0.9, 0, 0), (0.15, 0.1, 1), 11.5, 0.2, (-0.85, 0.3), 22, 0, 5.5)
    p.shrouds(17.2, FORE + 0.5, foot + up * 24.2, (-1, 1), 0.15, 6, 3.2)
    # Bowsprit with its own yard.
    a, b = v3(21.5, 13.6, 0), v3(38.0, 20.4, 0)
    p.spar(a, b, 0.46, 0.18, k=10)
    p.yard(lerp(a, b, 0.72) - v3(0, 0.5, 0), (0.05, 0.1, 1), 9, 0.17, (-0.75, 0.2), 23, 1, 3.8)
    p.line(lerp(a, b, 0.95), top, 0.05, 0.6, 5)
    p.line(lerp(a, b, 0.6), foot + up * 24, 0.05, 0.8, 5)
    p.line(lerp(a, b, 0.9), [31.5, 12.3, 0], 0.045)
    p.line(top + up * 4, v3(5.5, 13.5, 3.5), 0.045, 2.6, 7)
    # Capstan, the bell in its frame, the cathead with its anchor and the chain over the side.
    y = MAIN + float(sheer(12.3))
    w.lathe([(0.7, 0), (0.7, 0.12), (0.7, 0.12), (0.42, 0.25), (0.36, 0.8), (0.46, 1.15), (0.46, 1.15), (0.62, 1.2), (0.62, 1.45), (0.62, 1.45), (0, 1.5)], 12, (12.6, y, 0), tint=wood(0.05, 0.05))
    for i in range(5):
        a_ = i / 5 * 2 * math.pi + 0.3
        w.tube([[12.6, y + 1.32, 0], [12.6 + 2.0 * math.cos(a_), y + 1.32, 2.0 * math.sin(a_)]], 0.06, 5, wood(0.05), stuff(growth=0.6))
    y = FORE + float(sheer(16))
    for z in (-0.6, 0.6):
        w.box(v3(15.9, y + 1.0, z), (0.16, 2.0, 0.16), None, wood(0.05, 0.1))
    w.box(v3(15.9, y + 2.05, 0), (0.24, 0.2, 1.6), None, wood(0.05, 0.1))
    w.lathe([(0.38, 0), (0.33, 0.06), (0.24, 0.3), (0.2, 0.5), (0.08, 0.58), (0, 0.6)], 12, (15.9, y + 1.35, 0), tint=(0.42, 0.34, 0.16), stuff=stuff(0.2, 0.8, 0.35, 0))
    for side in (-1, 1):
        r0 = on(21.5, FORE + 1.6, side)
        w.beam([r0 - v3(0.5, 0.2, side * 1.5), r0 + v3(0.3, 0.1, side * 0.8), r0 + v3(0.8, 0.3, side * 2.2)], v3(0, 1, 0), 0.42, 0.42, wood(0.06), stuff(growth=0.6))
    for a_, long in ((lerp(a, b, 0.5), 2.0), (lerp(a, b, 0.8), 1.8), (top + up * 2.6 - v3(0, 0, 4), 2.4), (foot + up * 20 + v3(0, 0, -6), 2.4), (on(18, 15.9, 1), 1.5), (on(20, 15.9, -1), 1.5), (on(8, 12.3, -1), 1.4), (v3(30.6, 12.1, 0.9), 1.6)):
        p.weed(a_, long)
    return p
