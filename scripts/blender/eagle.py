# The founder's bald eagle, built from nothing in Blender and exported as a skinned GLB.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/eagle.py -- \
#       [--out src/ui/world/models/eagle.glb] [--render DIR]
#
# Headless only. Deterministic: the same Blender build gives the same GLB. Everything is made here:
# the anatomy (a lofted body, neck and head with a heavy brow; a hooked beak with a cere; glossy
# yellow eyes; scaled yellow feet with black talons), alpha-card feathers (fingered primaries,
# secondaries, tertials, coverts, a wedge tail of twelve white rectrices, hackles, scapulars,
# feathered trousers) and the textures, painted procedurally by eagle_paint.py into one atlas.
# Proportions follow the Wikimedia Commons references in the handoff (never shipped).
#
# Coordinates in this file are the game's (three.js): X to the eagle's right, Y up, Z back (it
# faces -Z), in the bird's own units, origin at its middle. `B()` turns them into Blender's.
# The rest pose is the spread-winged glide, legs hanging. src/ui/world/eagleRig.ts drives the
# bones named here; test/eagle-model.test.ts checks the GLB against owlPose.ts's joints.
import math
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cervid_paint import halved  # noqa: E402
import eagle_paint as paint  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.join(ROOT, "src/ui/world/models/eagle.glb")
RENDER = None
for i, a in enumerate(ARGS):
    if a == "--out":
        OUT = os.path.abspath(ARGS[i + 1])
    if a == "--render":
        RENDER = os.path.abspath(ARGS[i + 1])
ATLAS = 2048
SEED = 0xEA61E


def B(p):
    return (p[0], -p[2], p[1])


def v3(*a):
    return np.array(a, dtype=float)


def norm(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v)
    return v / n if n > 1e-12 else v


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def ry(angle, v):
    """Rotate about +Y (positive turns +Z towards +X)."""
    c, s = math.cos(angle), math.sin(angle)
    return np.array([v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c])


# ------------------------------------------------------------------ joints (owlPose.ts mirrors these)

HEAD_PIVOT = v3(0, 0.13, -0.37)
NECK_BASE = v3(0, 0.05, -0.25)
TAIL_BASE = v3(0, 0.03, 0.25)
SHOULDER = v3(0.12, 0.075, -0.115)
ELBOW = v3(0.35, 0.075, -0.11)
WRIST = v3(0.61, 0.075, -0.12)
HAND_TIP = v3(0.80, 0.075, -0.075)
HIP = v3(0.07, -0.085, 0.03)
KNEE = v3(0.075, -0.25, -0.01)
ANKLE = v3(0.075, -0.40, 0.02)

# ------------------------------------------------------------------ the atlas

SLOT_LONG = ["primary_a", "primary_b", "primary_plain", "secondary_a", "secondary_b", "tertial", "rectrix_a", "rectrix_b"]
SLOT_SHORT = [
    ["covert_a", "contour_a", "white_a", "trouser_a"],
    ["covert_b", "contour_b", "hackle", "trouser_b"],
    ["primary_covert", "scapular", "undertail", "underwing"],
    ["alula", "flank", "uppertail", "contour_small"],
]
SLOTS = {}
for i, name in enumerate(SLOT_LONG):
    SLOTS[name] = (i / 16 + 0.002, 0.002, (i + 1) / 16 - 0.002, 0.498)
for c, column in enumerate(SLOT_SHORT):
    for r, name in enumerate(column):
        SLOTS[name] = (0.5 + c / 16 + 0.002, r / 8 + 0.002, 0.5 + (c + 1) / 16 - 0.002, (r + 1) / 8 - 0.002)
RECT_SHELL = (0.0, 0.5, 1.0, 1.0)
RECT_WING = (0.75, 0.25, 1.0, 0.5)
RECT_SCALES = (0.75, 0.0, 0.875, 0.25)
RECT_BEAK = (0.875, 0.125, 1.0, 0.25)
RECT_EYE = (0.875, 0.0, 0.9375, 0.0625)
RECT_TALON = (0.9375, 0.0, 1.0, 0.0625)
RECT_SKIN = (0.875, 0.0625, 0.9375, 0.125)


def in_rect(rect, u, v):
    x0, y0, x1, y1 = rect
    return (x0 + (x1 - x0) * u, y0 + (y1 - y0) * v)


# ------------------------------------------------------------------ mesh building

OPAQUE, CARDS, EYE = 0, 1, 2


class Builder:
    def __init__(self):
        self.verts, self.uvs, self.weights = [], [], []
        self.faces, self.mats = [], []

    def vert(self, p, uv, weights):
        self.verts.append(tuple(float(x) for x in p))
        self.uvs.append((float(uv[0]), float(uv[1])))
        self.weights.append(weights)
        return len(self.verts) - 1

    def face(self, idx, outward, mat):
        """A triangle or quad, wound so its normal points along `outward`."""
        p = [np.array(self.verts[i]) for i in idx]
        n = np.cross(p[1] - p[0], p[2] - p[0])
        if len(idx) == 4:
            n = n + np.cross(p[2] - p[0], p[3] - p[0])
        if np.dot(n, outward) < 0:
            idx = list(reversed(idx))
        self.faces.append(tuple(idx))
        self.mats.append(mat)

    def grid(self, rows, closed, outward_of, mat):
        """Quads between consecutive rows of vertex indices; `outward_of(i, j)` gives the normal."""
        for i in range(len(rows) - 1):
            a, b = rows[i], rows[i + 1]
            n = len(a) if closed else len(a) - 1
            for j in range(n):
                k = (j + 1) % len(a)
                self.face([a[j], a[k], b[k], b[j]], outward_of(i, j), mat)


def merge(*weights):
    out = {}
    for w, scale in weights:
        for k, x in w.items():
            out[k] = out.get(k, 0) + x * scale
    total = sum(out.values())
    out = {k: x / total for k, x in out.items() if x / total > 0.004}
    total = sum(out.values())
    return {k: x / total for k, x in out.items()}


# ------------------------------------------------------------------ the shell: body, neck and head

#  centreline z, y; half-width; height above and depth below the centreline
KNOTS = np.array([
    (0.300, 0.034, 0.000, 0.000, 0.000),
    (0.288, 0.034, 0.040, 0.026, 0.030),
    (0.245, 0.028, 0.082, 0.050, 0.070),
    (0.165, 0.016, 0.128, 0.080, 0.120),
    (0.065, 0.008, 0.158, 0.104, 0.150),
    (-0.045, 0.010, 0.170, 0.116, 0.156),
    (-0.145, 0.020, 0.158, 0.110, 0.148),
    (-0.230, 0.044, 0.124, 0.094, 0.120),
    (-0.295, 0.084, 0.094, 0.080, 0.090),
    (-0.342, 0.124, 0.081, 0.072, 0.076),
    (-0.383, 0.158, 0.079, 0.070, 0.066),
    (-0.423, 0.174, 0.077, 0.064, 0.060),
    (-0.462, 0.174, 0.067, 0.055, 0.052),
    (-0.492, 0.168, 0.048, 0.041, 0.040),
    (-0.511, 0.163, 0.027, 0.025, 0.026),
    (-0.518, 0.161, 0.000, 0.000, 0.000),
])


def catmull(points, samples):
    pts = np.vstack([points[0] * 2 - points[1], points, points[-1] * 2 - points[-2]])
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        for t in np.linspace(0, 1, samples, endpoint=False):
            t2, t3 = t * t, t * t * t
            out.append(0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(points[-1])
    return np.array(out)


# Bumps on the shell, along its outward direction: (centre, sigma, amount). Mirrored in x.
BUMPS = [
    (v3(0.057, 0.203, -0.470), 0.014, 0.024),   # the brow ridge over each eye
    (v3(0.044, 0.199, -0.490), 0.012, 0.012),   # running forward over the lores
    (v3(0.062, 0.180, -0.462), 0.011, -0.006),  # the eye's socket under it
    (v3(0.056, 0.146, -0.452), 0.020, 0.006),   # full cheeks
    (v3(0.000, 0.238, -0.440), 0.030, -0.005),  # a flat crown
    (v3(0.150, 0.065, -0.120), 0.050, 0.014),   # shoulders where the wings join
    (v3(0.000, -0.135, -0.140), 0.080, 0.014),  # the deep breast
]


class Shell:
    """The loft from the rump (along 0) to the face (along L); `around` is arc length round each
    ring from the back's midline, negative to the left."""

    def __init__(self):
        dense = catmull(KNOTS, 24)
        self.z, self.y = dense[:, 0], dense[:, 1]
        self.w, self.ht, self.hb = np.clip(dense[:, 2], 0, None), np.clip(dense[:, 3], 0, None), np.clip(dense[:, 4], 0, None)
        seg = np.hypot(np.diff(self.z), np.diff(self.y))
        self.s = np.concatenate([[0], np.cumsum(seg)])
        self.L = float(self.s[-1])
        self.n_around = 64
        self.thetas = np.linspace(-math.pi, math.pi, self.n_around + 1)

    def at(self, s):
        """Centre, tangent (towards the head), up, and the section's measures at arc length s."""
        f = lambda a: float(np.interp(s, self.s, a))
        c = v3(0, f(self.y), f(self.z))
        e = 1e-3
        a = v3(0, float(np.interp(s - e, self.s, self.y)), float(np.interp(s - e, self.s, self.z)))
        b = v3(0, float(np.interp(s + e, self.s, self.y)), float(np.interp(s + e, self.s, self.z)))
        t = norm(b - a)
        up = norm(np.cross(v3(1, 0, 0), t))
        return c, t, up, f(self.w), f(self.ht), f(self.hb)

    def point(self, s, theta, bumps=True):
        c, t, up, w, ht, hb = self.at(s)
        headness = smooth(-0.36, -0.42, c[2])
        n_side, n_top = 2.3, 2.3 + 0.9 * headness
        st, ct = math.sin(theta), math.cos(theta)
        x = w * math.copysign(abs(st) ** (2 / n_side), st)
        h = ht if ct >= 0 else hb
        y = h * math.copysign(abs(ct) ** (2 / (n_top if ct >= 0 else n_side)), ct)
        p = c + v3(x, 0, 0) + up * y
        out = norm(p - c) if np.linalg.norm(p - c) > 1e-9 else -t
        if bumps:
            for centre, sigma, amount in BUMPS:
                for sx in ((1, -1) if centre[0] else (1,)):
                    q = centre * v3(sx, 1, 1)
                    d2 = float(np.sum((p - q) ** 2))
                    p = p + out * amount * math.exp(-d2 / (sigma * sigma))
        return p, out, t

    def girth(self, s):
        pts = [self.point(s, th, bumps=False)[0] for th in self.thetas]
        return float(sum(np.linalg.norm(pts[i + 1] - pts[i]) for i in range(len(pts) - 1)))

    def s_of_z(self, z):
        i = int(np.argmin(np.abs(self.z - z)))
        return float(self.s[i])


SHELL = Shell()
S_NECK = SHELL.s_of_z(-0.25)
S_PIVOT = SHELL.s_of_z(-0.37)
S_HOOD = SHELL.s_of_z(-0.288)


def shell_weights(s, theta):
    head = smooth(S_PIVOT - 0.02, S_PIVOT + 0.03, s)
    neck = smooth(S_NECK - 0.05, S_NECK + 0.03, s) * (1 - head)
    tail = 0.6 * (1 - smooth(0.0, 0.06, s))
    body = max(0.0, 1 - head - neck - tail)
    return merge(({"body": body, "neck": neck, "head": head, "tail": tail}, 1))


def build_shell(b):
    # Rings spaced by arc length, closer on the head.
    density = lambda s: 1 + 1.7 * smooth(S_NECK, S_PIVOT + 0.04, s)
    grid = np.linspace(0, SHELL.L, 2000)
    cum = np.concatenate([[0], np.cumsum([density(s) for s in grid[1:]])])
    rings_s = np.interp(np.linspace(0, cum[-1], 92)[1:-1], cum, grid)
    girths = [SHELL.girth(s) for s in np.linspace(0, SHELL.L, 60)]
    G = max(girths) * 1.03
    SHELL.G = G
    rows = []
    for s in rings_s:
        pts = [SHELL.point(s, th) for th in SHELL.thetas]
        arcs = np.concatenate([[0], np.cumsum([np.linalg.norm(pts[i + 1][0] - pts[i][0]) for i in range(len(pts) - 1)])])
        top = float(np.interp(0, SHELL.thetas, arcs))
        row = []
        for (p, out, t), th, arc in zip(pts, SHELL.thetas, arcs):
            around = arc - top
            row.append(b.vert(p, in_rect(RECT_SHELL, s / SHELL.L, 0.5 + around / G), shell_weights(s, th)))
        rows.append(row)
    centres = [SHELL.at(s)[0] for s in rings_s]
    b.grid(rows, False, lambda i, j: np.array(b.verts[rows[i][j]]) - centres[i], OPAQUE)
    # Poles at both ends.
    for end, s, ring in ((0, 0.0, rows[0]), (1, SHELL.L, rows[-1])):
        c = SHELL.at(s)[0]
        pole = b.vert(c, in_rect(RECT_SHELL, s / SHELL.L, 0.5), shell_weights(s, 0))
        direction = c - SHELL.at(rings_s[0] if end == 0 else rings_s[-1])[0]
        for j in range(len(ring) - 1):
            b.face([ring[j], ring[j + 1], pole], direction, OPAQUE)


def shell_paint_info():
    L, G = SHELL.L, SHELL.G
    s_tab = np.linspace(0, L, 200)
    g_tab = np.array([SHELL.girth(s) for s in s_tab])
    girth = lambda a: float(np.interp(a, s_tab, g_tab))

    def hood(along, around):
        g = np.interp(along, s_tab, g_tab)
        side = np.clip(np.abs(around) / (g / 2), 0, 1)
        rag = 0.006 * np.sin(around * 41 + 0.4) + 0.005 * np.sin(around * 97 + 2.1) + 0.004 * np.sin(around * 173 + 4.2)
        boundary = S_HOOD - 0.055 * side ** 1.4 + rag
        return paint.smoothstep(boundary - 0.004, boundary + 0.004, along)

    def undertail(along, around):
        g = np.interp(along, s_tab, g_tab)
        side = np.clip(np.abs(around) / (g / 2), 0, 1)
        return paint.smoothstep(0.62, 0.75, side) * (1 - paint.smoothstep(0.055, 0.085, along))

    def size(a):
        return float(np.interp(a, [0, 0.1, 0.35 * L, S_NECK, S_HOOD + 0.03, S_PIVOT, L - 0.05, L],
                               [0.034, 0.042, 0.046, 0.04, 0.026, 0.018, 0.014, 0.009]))

    return {
        "L": L, "G": G, "girth": girth, "hood": hood, "undertail": undertail, "feather_size": size,
        "back": lambda a: 0.12 * L < a < 0.62 * L,
        "fringed": lambda a, r: 0.2 * L < a < S_NECK and abs(r) < girth(a) * 0.36,
        "slant": lambda a, r: 0.25 * r / max(1e-3, girth(a) / 2),
        "lores": lambda along, around: np.zeros_like(along),
    }


# ------------------------------------------------------------------ cards

def card(b, base, d, n, length, width, slot, weights, *, segs=2, bend=0.0, cup=0.002, outer=None, twist=0.0):
    """A feather card: quill at `base`, along unit `d`, its upper side facing `n`. `outer` is the
    side its outer vane is on (the slot's left edge). `bend` curls the tip along n."""
    d = norm(d)
    n = norm(np.asarray(n) - d * np.dot(n, d))
    o = norm(outer if outer is not None else np.cross(n, d))
    o = norm(o - d * np.dot(o, d) - n * np.dot(o, n))
    rows = []
    for k in range(segs + 1):
        t = k / segs
        tw = twist * t
        oo = o * math.cos(tw) + n * math.sin(tw)
        nn = n * math.cos(tw) - o * math.sin(tw)
        centre = base + d * length * t + nn * bend * t * t
        row = []
        for c in (-1, 0, 1):
            p = centre - oo * c * width / 2 + nn * cup * (1 - abs(c)) * math.sin(math.pi * min(1, t * 1.2))
            row.append(b.vert(p, in_rect(slot, (c + 1) / 2, t), weights))
        rows.append(row)
    b.grid(rows, False, lambda i, j: n, CARDS)


def side_of(s, v):
    return v * v3(s, 1, 1)


# Primary feathers, inner (P1) to outer (P10): direction from +Z towards +X, length, width.
PRIMARY_ANGLE = [0.62 + i * 1.12 / 9 for i in range(10)]
PRIMARY_LENGTH = [0.30, 0.32, 0.34, 0.37, 0.40, 0.43, 0.45, 0.45, 0.43, 0.37]
PRIMARY_WIDTH = [0.070, 0.070, 0.068, 0.066, 0.062, 0.058, 0.055, 0.052, 0.050, 0.046]
SECONDARIES, TERTIALS, RECTRICES = 13, 4, 6


def primary_base(i):
    t = i / 9
    return v3(lerp(0.62, 0.79, t), 0.073 - i * 0.0012, lerp(-0.095, -0.062, t))


def secondary_base(i):
    t = i / (SECONDARIES - 1)
    x = lerp(0.37, 0.60, t)
    return v3(x, 0.0735 + (SECONDARIES - 1 - i) * 0.0011, -0.11 + 0.035 + (x - 0.35) * -0.04)


def tertial_base(j):
    t = j / (TERTIALS - 1)
    return v3(lerp(0.15, 0.33, t), 0.0795 - j * 0.0009, -0.082)


def rectrix(j):
    """The j-th rectrix out from the middle (0 central) on the right: base, direction, length."""
    base = TAIL_BASE + v3(0.006 + j * 0.0105, -j * 0.0016, 0.004 - j * 0.004)
    return base, ry(0.03 + j * 0.075, v3(0, 0, 1)), 0.335 - j * 0.009


def build_wing(b, s):
    """One wing in its spread rest pose; s = 1 right, -1 left."""
    name = "R" if s > 0 else "L"
    up = v3(0, 1, 0)
    # Leading-edge loft of coverts: from inside the body out to the hand's tip.
    le = np.array([(0.08, 0.072, -0.10), (0.13, 0.077, -0.138), (0.35, 0.079, -0.134), (0.61, 0.081, -0.146), (0.80, 0.080, -0.094), (0.845, 0.079, -0.07)])
    chord = [0.17, 0.17, 0.15, 0.12, 0.06, 0.03]
    thick = [0.05, 0.044, 0.03, 0.026, 0.015, 0.008]
    path = catmull(le, 8)
    along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))])
    knots_at = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(le, axis=0), axis=1))])
    knots_at *= along[-1] / knots_at[-1]
    p_el = float(np.interp(0.35, le[:, 0], knots_at)) / along[-1]
    p_wr = float(np.interp(0.61, le[:, 0], knots_at)) / along[-1]
    p_sh = float(np.interp(0.13, le[:, 0], knots_at)) / along[-1]
    sections = 30
    cs = (1 - np.cos(np.linspace(0, math.pi, 9))) / 2
    rows = []
    for k in range(sections + 1):
        p = k / sections
        a = p * along[-1]
        pt = np.array([np.interp(a, along, path[:, i]) for i in range(3)])
        tangent = norm(np.array([np.interp(a + 1e-3, along, path[:, i]) for i in range(3)]) - np.array([np.interp(a - 1e-3, along, path[:, i]) for i in range(3)]))
        back = norm(v3(-tangent[2], 0, tangent[0]))
        c = float(np.interp(a, knots_at, chord))
        th = float(np.interp(a, knots_at, thick))
        if p < p_sh:
            wts = {"body": 1 - smooth(0.0, p_sh + 0.02, p), f"upperarm_{name}": smooth(0.0, p_sh + 0.02, p)}
        elif p < p_el - 0.02:
            wts = {f"upperarm_{name}": 1}
        elif p < p_el + 0.02:
            m = smooth(p_el - 0.02, p_el + 0.02, p)
            wts = {f"upperarm_{name}": 1 - m, f"forearm_{name}": m}
        elif p < p_wr - 0.02:
            wts = {f"forearm_{name}": 1}
        elif p < p_wr + 0.02:
            m = smooth(p_wr - 0.02, p_wr + 0.02, p)
            wts = {f"forearm_{name}": 1 - m, f"hand_{name}": m}
        else:
            wts = {f"hand_{name}": 1}
        wts = merge((wts, 1))
        loop = []
        for side in (1, -1):
            for q in (cs if side == 1 else cs[::-1][1:-1]):
                half = th * 1.25 * math.sqrt(q) * (1 - q) ** 1.1
                camber = th * 0.35 * math.sin(math.pi * q)
                y = camber + side * half
                pos = side_of(s, pt + back * c * q + up * y)
                loop.append(b.vert(pos, in_rect(RECT_WING, p, 1 - q), wts))
        rows.append(loop)
    centres = [side_of(s, np.array([np.interp(k / sections * along[-1], along, path[:, i]) for i in range(3)])) for k in range(sections + 1)]
    b.grid(rows, True, lambda i, j: np.array(b.verts[rows[i][j]]) - (centres[i] + side_of(s, v3(0, 0, 0.04))), OPAQUE)

    # The outer vane faces the wing's leading edge or tip: d turned a quarter towards it.
    outer_of = lambda d: side_of(s, ry(math.pi / 2, d))
    # Tertials over the inner wing, and their underwing axillaries.
    for j in range(TERTIALS):
        base = tertial_base(j)
        d = ry(-0.06 + j * 0.02, v3(0, 0, 1))
        bone = {f"tertial_{name}_{j + 1}": 1}
        card(b, side_of(s, base), side_of(s, d), up, lerp(0.27, 0.30, j / 3), 0.078, SLOTS["tertial"], bone, segs=4, bend=-0.01, outer=outer_of(d))
        card(b, side_of(s, base + v3(0, -0.016, 0.004)), side_of(s, d), up, 0.14, 0.07, SLOTS["underwing"], bone, segs=2, outer=outer_of(d))
    # Secondaries with their greater, median and underwing coverts.
    for i in range(SECONDARIES):
        base = secondary_base(i)
        d = ry(0.02 + 0.1 * i / (SECONDARIES - 1), v3(0, 0, 1))
        bone = {f"secondary_{name}_{i + 1:02d}": 1}
        slot = SLOTS["secondary_a" if i % 2 else "secondary_b"]
        card(b, side_of(s, base), side_of(s, d), up, 0.30, 0.066, slot, bone, segs=5, bend=-0.012, outer=outer_of(d))
        card(b, side_of(s, base + v3(0, 0.009, -0.012)), side_of(s, d), up, 0.125, 0.07, SLOTS["covert_a" if i % 2 else "covert_b"], bone, segs=2, bend=-0.004, outer=outer_of(d))
        card(b, side_of(s, base + v3(0, 0.0135, -0.038)), side_of(s, d), up, 0.085, 0.06, SLOTS["contour_a" if i % 2 else "contour_b"], bone, segs=2, outer=outer_of(d))
        card(b, side_of(s, base + v3(0, -0.012, -0.01)), side_of(s, d), up, 0.13, 0.072, SLOTS["underwing"], bone, segs=2, outer=outer_of(d))
    # Primaries, fingered past P5, tips curling up; their coverts above and below.
    for i in range(10):
        base = primary_base(i)
        d = ry(PRIMARY_ANGLE[i], v3(0, 0, 1))
        bone = {f"primary_{name}_{i + 1:02d}": 1}
        slot = SLOTS["primary_plain"] if i < 4 else SLOTS["primary_a" if i % 2 else "primary_b"]
        card(b, side_of(s, base), side_of(s, d), up, PRIMARY_LENGTH[i], PRIMARY_WIDTH[i], slot, bone, segs=6, bend=0.012 + 0.04 * i / 9, outer=outer_of(d), twist=0.1 * i / 9)
        card(b, side_of(s, base + v3(0, 0.008, 0) - d * 0.02), side_of(s, d), up, 0.13, 0.062, SLOTS["primary_covert"], bone, segs=2, outer=outer_of(d))
        card(b, side_of(s, base + v3(0, -0.008, 0) - d * 0.02), side_of(s, d), up, 0.11, 0.06, SLOTS["underwing"], bone, segs=2, outer=outer_of(d))
    # The alula on the wrist's leading edge.
    for k in range(3):
        base = WRIST + v3(-0.01 + k * 0.012, 0.012 - k * 0.001, -0.03)
        d = ry(1.95 - k * 0.12, v3(0, 0, 1))
        card(b, side_of(s, base), side_of(s, d), up, 0.07 + k * 0.012, 0.03, SLOTS["alula"], {f"hand_{name}": 1}, segs=2, outer=outer_of(d))


def build_tail(b):
    up = v3(0, 1, 0)
    for s in (1, -1):
        name = "R" if s > 0 else "L"
        for j in range(RECTRICES):
            base, d, length = rectrix(j)
            slot = SLOTS["rectrix_a" if j % 2 else "rectrix_b"]
            outer = side_of(s, v3(1, 0, 0))
            card(b, side_of(s, base), side_of(s, d), up, length, 0.064, slot, {f"rectrix_{name}_{j + 1}": 1}, segs=4, bend=-0.006, outer=outer)
    rng = np.random.RandomState(SEED + 3)
    # Upper tail coverts (brown) and the under tail coverts (white) over the rectrices' bases.
    for k in range(9):
        x = (k - 4) * 0.014
        base = v3(x, 0.052 - abs(x) * 0.3, 0.205 + rng.uniform(-0.01, 0.01))
        d = norm(v3(x * 0.8, -0.18, 1))
        card(b, base, d, up, 0.115, 0.055, SLOTS["uppertail"], merge(({"tail": 0.7, "body": 0.3}, 1)), segs=2, bend=-0.008)
    for k in range(10):
        x = (k - 4.5) * 0.013
        base = v3(x, -0.012 - abs(x) * 0.25, 0.19 + rng.uniform(-0.01, 0.01))
        d = norm(v3(x * 0.8, 0.12, 1))
        card(b, base, d, -up, 0.13, 0.058, SLOTS["undertail"], merge(({"tail": 0.65, "body": 0.35}, 1)), segs=2, bend=-0.01)


def shell_card(b, s, theta, length, width, slot, lift=0.18, yaw=0.0, segs=2, bend=-0.004):
    p, out, t = SHELL.point(s, theta)
    d = norm(-t * math.cos(lift) + out * math.sin(lift))
    if yaw:
        axis = out
        d = norm(d * math.cos(yaw) + np.cross(axis, d) * math.sin(yaw))
    card(b, p - out * 0.004, d, out, length, width, slot, shell_weights(s, theta), segs=segs, bend=bend)


def build_body_cards(b):
    rng = np.random.RandomState(SEED + 5)
    L = SHELL.L
    # White hackles over the brown at the hood's lower edge, all round the neck.
    for row in range(3):
        n = 22 - row * 3
        for k in range(n):
            th = -math.pi + (k + rng.uniform(0.1, 0.9)) / n * 2 * math.pi
            side = abs(math.sin(th / 2))
            s = S_HOOD - 0.055 * side ** 1.4 + 0.008 + row * 0.02 + rng.uniform(-0.012, 0.012)
            shell_card(b, s, th, rng.uniform(0.032, 0.058), rng.uniform(0.022, 0.03), SLOTS["hackle" if rng.uniform() < 0.5 else "white_a"], lift=0.07, yaw=rng.uniform(-0.25, 0.25))
    # Contour feathers on the back and breast that break the silhouette.
    for k in range(26):
        s = rng.uniform(0.25 * L, S_NECK - 0.03)
        th = rng.choice([-1, 1]) * rng.uniform(0.35, 1.3)
        shell_card(b, s, th, 0.055 + rng.uniform(-0.008, 0.008), 0.05, SLOTS["contour_a" if k % 2 else "contour_b"], lift=0.06)
    for k in range(20):
        s = rng.uniform(0.38 * L, S_NECK - 0.03)
        th = rng.choice([-1, 1]) * rng.uniform(2.2, math.pi)
        shell_card(b, s, th, 0.055, 0.05, SLOTS["contour_small"], lift=0.06)
    # Scapulars over the wing's root, in two rows each side.
    for side in (1, -1):
        for row in range(2):
            for k in range(5):
                s = lerp(0.43 * L, 0.58 * L, k / 4) - row * 0.05
                th = side * (0.85 + row * 0.28)
                shell_card(b, s, th, 0.15 - row * 0.02, 0.075, SLOTS["scapular"], lift=0.1, yaw=side * -(0.35 + 0.1 * row), segs=3)
        # Flank feathers under the wing's root.
        for k in range(7):
            s = lerp(0.24 * L, 0.5 * L, k / 6)
            th = side * (1.95 + 0.12 * (k % 2))
            shell_card(b, s, th, 0.1, 0.065, SLOTS["flank"], lift=0.03, yaw=side * 0.15, segs=3)


# ------------------------------------------------------------------ tubes: legs, toes, talons, beak

def tube(b, path, radii, sides, rect, weights_of, mat=OPAQUE, flatten=1.0, up_hint=v3(0, 1, 0), cap_end=True):
    """A tube along `path` (points) with per-point radii; u round (0.5 on the top), v along."""
    path = [np.asarray(p, dtype=float) for p in path]
    total = sum(np.linalg.norm(path[i + 1] - path[i]) for i in range(len(path) - 1))
    rows, acc = [], 0.0
    for i, p in enumerate(path):
        if i:
            acc += np.linalg.norm(p - path[i - 1])
        t = norm(path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)])
        side = norm(np.cross(t, up_hint)) if abs(np.dot(t, up_hint)) < 0.99 else norm(np.cross(t, v3(0, 0, 1)))
        upv = norm(np.cross(side, t))
        row = []
        for k in range(sides + 1):
            a = k / sides * 2 * math.pi
            q = p + (upv * math.cos(a) + side * math.sin(a) * flatten) * radii[i]
            row.append(b.vert(q, in_rect(rect, (0.5 + k / sides) % 1.0 if k < sides else 0.5 + 1e-4, acc / total), weights_of(i, acc / total)))
        rows.append(row)
    b.grid(rows, False, lambda i, j: np.array(b.verts[rows[i][j]]) - path[i], mat)
    if cap_end:
        end = b.vert(path[-1] + norm(path[-1] - path[-2]) * radii[-1] * 0.6, in_rect(rect, 0.5, 1.0), weights_of(len(path) - 1, 1.0))
        for j in range(sides):
            b.face([rows[-1][j], rows[-1][j + 1], end], norm(path[-1] - path[-2]), mat)


def arc_path(start, d, down, length, bend, n):
    """Points from start along d, curling towards `down` through `bend` radians over `length`."""
    pts, p = [], np.asarray(start, dtype=float)
    d = norm(d)
    axis = norm(np.cross(d, down))
    for k in range(n + 1):
        pts.append(p.copy())
        ang = bend / n
        # Rodrigues: turn d about axis.
        d = d * math.cos(ang) + np.cross(axis, d) * math.sin(ang) + axis * np.dot(axis, d) * (1 - math.cos(ang))
        p = p + d * length / n
    return pts


def build_leg(b, s):
    name = "R" if s > 0 else "L"
    thigh, shin, foot = f"thigh_{name}", f"shin_{name}", f"foot_{name}"
    hip, knee, ankle = side_of(s, HIP), side_of(s, KNEE), side_of(s, ANKLE)
    # Feathered trousers: a core, then shaggy cards all round hanging towards the ankle.
    path = [side_of(s, v3(0.066, -0.05, 0.035)), hip, side_of(s, v3(0.074, -0.17, 0.012)), knee, side_of(s, v3(0.075, -0.3, 0.0)), side_of(s, v3(0.075, -0.33, 0.008))]
    radii = [0.048, 0.056, 0.058, 0.05, 0.034, 0.018]

    def leg_weights(y):
        top = smooth(-0.12, -0.07, y)
        low = smooth(-0.24, -0.29, y)
        return merge(({"body": top * 0.6, thigh: (1 - low) * (1 - top * 0.6), shin: low}, 1))

    tube(b, path, radii, 10, SLOTS["trouser_a"], lambda i, t: leg_weights(path[i][1]), cap_end=False)
    rng = np.random.RandomState(SEED + (11 if s > 0 else 13))
    for row in range(5):
        y = lerp(-0.1, -0.29, row / 4)
        for k in range(9):
            a = (k + 0.5 * (row % 2)) / 9 * 2 * math.pi
            centre = np.array([np.interp(-y, [-p[1] for p in path], [p[i] for p in path]) for i in range(3)])
            r = float(np.interp(-y, [-p[1] for p in path], radii))
            out = v3(math.sin(a) * s, 0, math.cos(a))
            base = centre + out * r * 0.85
            d = norm(v3(0, -1, 0.1) + out * 0.12)
            card(b, base, d, out, 0.062 + rng.uniform(-0.008, 0.008), 0.05, SLOTS["trouser_a" if (k + row) % 2 else "trouser_b"], leg_weights(y), segs=2, bend=0.01)
    # The bare yellow tarsus.
    tpath = [side_of(s, v3(0.075, -0.285, -0.004)), side_of(s, v3(0.075, -0.33, 0.004)), side_of(s, v3(0.075, -0.37, 0.013)), ankle + v3(0, -0.012, 0)]
    tube(b, tpath, [0.019, 0.017, 0.016, 0.016], 10, RECT_SCALES, lambda i, t: merge(({shin: 1 - 0.35 * smooth(0.7, 1.0, t), foot: 0.35 * smooth(0.7, 1.0, t)}, 1)), cap_end=False, up_hint=v3(0, 0, -1))
    # Toes: three forward, the hallux back; each a scaled tube with knuckles and a black talon.
    root = ankle + v3(0, -0.02, 0)
    ground = -0.44
    toes = [(v3(0, 0, -1), 0.078, 0.0115), (v3(-0.5 * s, 0, -0.86), 0.062, 0.011), (v3(0.52 * s, 0, -0.85), 0.06, 0.0105), (v3(0.08 * s, 0, 1), 0.052, 0.0125)]
    for d, length, r0 in toes:
        d = norm(d)
        n = 7
        pts = []
        for k in range(n + 1):
            t = k / n
            p = root + d * length * t
            p[1] = lerp(root[1], ground + r0 * 0.9, smooth(0, 0.45, t))
            pts.append(p)
        radii = [r0 * (1.15 - 0.35 * t + 0.08 * math.sin(t * math.pi * 3)) for t in np.linspace(0, 1, n + 1)]
        tube(b, pts, radii, 8, RECT_SCALES, lambda i, t: {foot: 1}, cap_end=False, flatten=1.1)
        tip = pts[-1]
        tal = arc_path(tip, d + v3(0, 0.15, 0), v3(0, -1, 0), 0.05 if d[2] > 0 else 0.044, 1.9, 8)
        tube(b, tal, [radii[-1] * 0.85 * (1 - k / 8) ** 0.9 + 0.0004 for k in range(9)], 8, RECT_TALON, lambda i, t: {foot: 1}, flatten=0.75)


def loft_sections(b, centre_path, sections, rect, weights, mat=OPAQUE, v_range=(0.0, 1.0)):
    """Closed rings (lists of points) along a path; u round, v along. Caps the end with a point."""
    rows = []
    n = len(sections)
    for i, ring in enumerate(sections):
        row = []
        for k, p in enumerate(ring + [ring[0]]):
            row.append(b.vert(p, in_rect(rect, k / len(ring), lerp(v_range[0], v_range[1], i / (n - 1))), weights))
        rows.append(row)
    b.grid(rows, False, lambda i, j: np.array(b.verts[rows[i][j]]) - centre_path[i], mat)
    end = b.vert(centre_path[-1], in_rect(rect, 0.5, v_range[1]), weights)
    for j in range(len(rows[-1]) - 1):
        b.face([rows[-1][j], rows[-1][j + 1], end], centre_path[-1] - centre_path[-2], mat)


def build_beak(b):
    head = {"head": 1}
    # The upper mandible: sections across a medial curve from the cere down into the hook's tip,
    # deep and narrow, the culmen rounded, the cutting edges sharp.
    medial = catmull(np.array([(-0.493, 0.172), (-0.522, 0.169), (-0.546, 0.162), (-0.563, 0.150),
                               (-0.573, 0.135), (-0.575, 0.119), (-0.570, 0.105)]), 5)
    n = len(medial)
    depth = np.interp(np.linspace(0, 1, n), [0, 0.35, 0.6, 0.8, 1], [0.047, 0.038, 0.027, 0.014, 0.0015])
    width = np.interp(np.linspace(0, 1, n), [0, 0.2, 0.5, 0.8, 1], [0.0215, 0.0165, 0.0115, 0.0065, 0.0012])
    sections, centres = [], []
    for i, (z, y) in enumerate(medial):
        a, c = medial[max(i - 1, 0)], medial[min(i + 1, n - 1)]
        tz, ty = c[0] - a[0], c[1] - a[1]
        tl = math.hypot(tz, ty)
        tz, ty = tz / tl, ty / tl
        uz, uy = -ty, tz            # "up" across the curve: towards the culmen
        if uy < 0:
            uz, uy = -uz, -uy
        ring = []
        for k in range(18):
            a2 = k / 18 * 2 * math.pi
            ca, sa = math.cos(a2), math.sin(a2)
            # Rounded above, keeled to a cutting edge below.
            h = depth[i] * (0.5 * ca if ca > 0 else 0.5 * ca)
            wx = width[i] * sa * (1 - 0.45 * max(0.0, -ca) ** 1.5) * (0.55 + 0.45 * (ca + 1) / 2) ** 0.4
            ring.append(v3(wx, y + uy * h, z + uz * h))
        sections.append(ring)
        centres.append(v3(0, y, z))
    loft_sections(b, centres, sections, RECT_BEAK, head)
    # The lower mandible, under the upper's cutting edges and stopping short of the hook.
    lower = [(-0.495, 0.151), (-0.515, 0.147), (-0.535, 0.142), (-0.552, 0.137)]
    sections, centres = [], []
    for i, (z, y) in enumerate(lower):
        t = i / (len(lower) - 1)
        w = lerp(0.018, 0.006, t)
        d = lerp(0.016, 0.006, t)
        ring = []
        for k in range(12):
            a2 = k / 12 * 2 * math.pi
            ring.append(v3(w * math.sin(a2), y + d * 0.5 * math.cos(a2) - d * 0.5, z))
        sections.append(ring)
        centres.append(v3(0, y - d * 0.5, z))
    loft_sections(b, centres, sections, RECT_BEAK, head, v_range=(0.3, 0.75))
    # The yellow gape, running back under each eye.
    for s in (1, -1):
        path = [side_of(s, v3(0.017, 0.152, -0.500)), side_of(s, v3(0.032, 0.155, -0.486)), side_of(s, v3(0.043, 0.159, -0.47))]
        tube(b, path, [0.0055, 0.0045, 0.003], 6, RECT_SKIN, lambda i, t: head)


EYE_CENTRE = v3(0.053, 0.182, -0.466)
EYE_RADIUS = 0.0165


def build_eyes(b):
    head = {"head": 1}
    for s in (1, -1):
        c = side_of(s, EYE_CENTRE)
        f = norm(side_of(s, v3(0.78, 0.05, -0.62)))
        right = norm(np.cross(v3(0, 1, 0), f))
        up = norm(np.cross(f, right))
        rows = []
        lat, lon = 10, 16
        for i in range(lat + 1):
            phi = i / lat * math.pi
            row = []
            for k in range(lon + 1):
                th = k / lon * 2 * math.pi
                d = f * math.cos(phi) + (right * math.cos(th) + up * math.sin(th)) * math.sin(phi)
                lx, ly = np.dot(d, right), np.dot(d, up)
                row.append(b.vert(c + d * EYE_RADIUS, in_rect(RECT_EYE, 0.5 + 0.5 * lx, 0.5 + 0.5 * ly), head))
            rows.append(row)
        b.grid(rows, False, lambda i, j: np.array(b.verts[rows[i][j]]) - c, EYE)
        # The eyelid's rim, a fine ring of pale skin round the eye's front.
        ring = []
        for k in range(17):
            a = k / 16 * 2 * math.pi
            ring.append(c + f * EYE_RADIUS * 0.45 + (right * math.cos(a) + up * math.sin(a)) * EYE_RADIUS * 0.93)
        rows = []
        for m in range(6):
            a2 = m / 5 * 2 * math.pi
            row = []
            for k, p in enumerate(ring):
                radial = norm(p - (c + f * EYE_RADIUS * 0.45))
                q = p + (radial * math.cos(a2) + f * math.sin(a2)) * 0.0017
                row.append(b.vert(q, in_rect(RECT_SKIN, k / 16, m / 5), head))
            rows.append(row)
        b.grid(rows, False, lambda i, j: np.array(b.verts[rows[i][j]]) - ring[min(j, 15)], OPAQUE)


# ------------------------------------------------------------------ armature

def bones():
    """name: (head, tail, parent), in game coordinates."""
    out = {
        "body": (v3(0, 0, 0), v3(0, 0, -0.12), None),
        "neck": (NECK_BASE, HEAD_PIVOT, "body"),
        "head": (HEAD_PIVOT, HEAD_PIVOT + v3(0, 0.02, -0.1), "neck"),
        "tail": (TAIL_BASE, TAIL_BASE + v3(0, 0, 0.15), "body"),
    }
    for s in (1, -1):
        n = "R" if s > 0 else "L"
        out[f"upperarm_{n}"] = (side_of(s, SHOULDER), side_of(s, ELBOW), "body")
        out[f"forearm_{n}"] = (side_of(s, ELBOW), side_of(s, WRIST), f"upperarm_{n}")
        out[f"hand_{n}"] = (side_of(s, WRIST), side_of(s, HAND_TIP), f"forearm_{n}")
        for i in range(10):
            p = primary_base(i)
            out[f"primary_{n}_{i + 1:02d}"] = (side_of(s, p), side_of(s, p + ry(PRIMARY_ANGLE[i], v3(0, 0, 0.12))), f"hand_{n}")
        for i in range(SECONDARIES):
            p = secondary_base(i)
            out[f"secondary_{n}_{i + 1:02d}"] = (side_of(s, p), side_of(s, p + v3(0, 0, 0.12)), f"forearm_{n}")
        for j in range(TERTIALS):
            p = tertial_base(j)
            out[f"tertial_{n}_{j + 1}"] = (side_of(s, p), side_of(s, p + v3(0, 0, 0.12)), f"upperarm_{n}")
        for j in range(RECTRICES):
            base, d, _ = rectrix(j)
            out[f"rectrix_{n}_{j + 1}"] = (side_of(s, base), side_of(s, base + d * 0.12), "tail")
        out[f"thigh_{n}"] = (side_of(s, HIP), side_of(s, KNEE), None)
        out[f"shin_{n}"] = (side_of(s, KNEE), side_of(s, ANKLE), None)
        out[f"foot_{n}"] = (side_of(s, ANKLE), side_of(s, ANKLE + v3(0, -0.02, -0.06)), None)
    return out


def make_armature():
    data = bpy.data.armatures.new("EagleRig")
    obj = bpy.data.objects.new("EagleRig", data)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    spec = bones()
    made = {}
    for name, (head, tail, _) in spec.items():
        eb = data.edit_bones.new(name)
        eb.head, eb.tail = B(head), B(tail)
        eb.roll = 0
        eb.use_deform = True
        made[name] = eb
    for name, (_, _, parent) in spec.items():
        if parent:
            made[name].parent = made[parent]
            made[name].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


# ------------------------------------------------------------------ materials

def image(name, pixels, colourspace):
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=True)
    img.colorspace_settings.name = colourspace
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :pixels.shape[2]] = pixels
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return img


def material(name, base, normal, orm, kind):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = base
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    ntex = nt.nodes.new("ShaderNodeTexImage")
    ntex.image = normal
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    otex = nt.nodes.new("ShaderNodeTexImage")
    otex.image = orm
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(otex.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    bsdf.inputs["IOR"].default_value = 1.5
    if kind == "cards":
        rnd = nt.nodes.new("ShaderNodeMath")
        rnd.operation = "ROUND"
        nt.links.new(tex.outputs["Alpha"], rnd.inputs[0])
        nt.links.new(rnd.outputs["Value"], bsdf.inputs["Alpha"])
        m.use_backface_culling = False
    else:
        m.use_backface_culling = True
    if kind == "eye":
        bsdf.inputs["Coat Weight"].default_value = 1.0
        bsdf.inputs["Coat Roughness"].default_value = 0.03
    return m


def make_object(name, b, materials, rig):
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in b.verts], [], b.faces)
    me.update()
    uv = me.uv_layers.new(name="UVMap")
    loop_vi = np.empty(len(me.loops), dtype=np.int64)
    me.loops.foreach_get("vertex_index", loop_vi)
    uv.data.foreach_set("uv", np.array(b.uvs, dtype=np.float32)[loop_vi].ravel())
    for m in materials:
        me.materials.append(m)
    me.polygons.foreach_set("material_index", np.array(b.mats, dtype=np.int32))
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    groups = {}
    for vi, wd in enumerate(b.weights):
        for bone, w in wd.items():
            groups.setdefault(bone, {}).setdefault(round(w, 5), []).append(vi)
    for bone, by_weight in sorted(groups.items()):
        vg = obj.vertex_groups.new(name=bone)
        for w, idx in by_weight.items():
            vg.add(idx, w, "REPLACE")
    obj.parent = rig
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = rig
    return obj


# ------------------------------------------------------------------ build

def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    b = Builder()
    build_shell(b)
    build_body_cards(b)
    for s in (1, -1):
        build_wing(b, s)
        build_leg(b, s)
    build_tail(b)
    build_beak(b)
    build_eyes(b)
    tris = sum(len(f) - 2 for f in b.faces)
    print(f"eagle: {len(b.verts)} vertices, {tris} triangles")

    atlas = paint.Atlas(ATLAS, SEED)
    paint.paint_cards(atlas, SLOTS)
    paint.paint_shell(atlas, RECT_SHELL, shell_paint_info())
    paint.paint_wingbase(atlas, RECT_WING)
    paint.paint_scales(atlas, RECT_SCALES)
    paint.paint_beak(atlas, RECT_BEAK)
    paint.paint_eye(atlas, RECT_EYE)
    paint.paint_flat(atlas, RECT_TALON, paint.TALON, 0.28, tip=paint.srgb("#3a3a3a"))
    paint.paint_flat(atlas, RECT_SKIN, paint.srgb("#e8c24a"), 0.45)
    paint.bleed(atlas)
    colour = np.dstack([np.clip(atlas.colour, 0, 1), atlas.alpha])
    normal = paint.normal_map(paint.blur(atlas.height, 1), 6.0)
    orm = np.dstack([np.ones_like(atlas.rough), np.clip(atlas.rough, 0, 1), np.zeros_like(atlas.rough)])
    # A byte image's pixels are its stored (sRGB-encoded) values: what we painted goes in as is.
    base_img = image("eagle_colour", colour, "sRGB")
    normal_img = image("eagle_normal", normal, "Non-Color")
    # Roughness at half the size: up close, the eagle looks the same. Its colour and normals keep theirs.
    orm_img = image("eagle_orm", halved(orm, "orm"), "Non-Color")
    mats = [material("eagle_feathers", base_img, normal_img, orm_img, "opaque"),
            material("eagle_feather_cards", base_img, normal_img, orm_img, "cards"),
            material("eagle_eyes", base_img, normal_img, orm_img, "eye")]

    rig = make_armature()
    obj = make_object("eagle", b, mats, rig)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB", export_image_format="WEBP", export_image_quality=82,
        export_animations=False, export_skins=True, export_influence_nb=4, export_def_bones=False,
        export_yup=True, export_apply=False, export_texcoords=True, export_normals=True,
        export_tangents=False, export_materials="EXPORT", export_rest_position_armature=True,
        export_leaf_bone=False)
    print(f"eagle: wrote {OUT} ({os.path.getsize(OUT)} bytes)")
    if RENDER:
        import eagle_render
        eagle_render.render(rig, obj, RENDER)


main()
