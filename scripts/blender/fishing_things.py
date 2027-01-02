# The fishermen's things (scripts/blender/fishing.py): the jetty and what stands on it, the rowing
# boat, rods with their reels, floats, hooks, the landing net, the two kinds of fish and the reeds.
# Built from planks, tubes, turned profiles and lofts on one small atlas of painted tiles, each
# corner shaded by a vertex colour. Coordinates are the game's (Y up), metres, y 0 on the water.
import math

import bpy
import numpy as np

from cervid_paint import mix, normal_map, smoothstep, srgb, value_noise

SIZE = 1024
# Tiles as (u0, v0, u1, v1) of the atlas; grain and length run along v.
TILES = {
    "grey": (0.0, 0.0, 0.25, 0.5), "paint": (0.25, 0.0, 0.5, 0.5), "varnish": (0.5, 0.0, 0.625, 0.5), "canvas": (0.625, 0.0, 0.75, 0.25),
    "cork": (0.625, 0.25, 0.75, 0.375), "metal": (0.625, 0.375, 0.75, 0.5), "trout": (0.0, 0.5, 0.5, 0.75), "perch": (0.0, 0.75, 0.5, 1.0),
    "net": (0.5, 0.5, 0.75, 0.75), "fin": (0.5, 0.75, 0.625, 0.875), "plain": (0.75, 0.0, 0.875, 0.125), "reed": (0.75, 0.125, 0.875, 0.5), "rope": (0.875, 0.0, 1.0, 0.25),
}
rng = np.random.RandomState(0xF15B)


def v3(*a):
    return np.array(a, dtype=float)


def unit(v):
    return v / max(np.linalg.norm(v), 1e-12)


# ------------------------------------------------------------------ paint

def tile(name):
    u0, v0, u1, v1 = TILES[name]
    return round((u1 - u0) * SIZE), round((v1 - v0) * SIZE)


def streaks(w, h, across, along, r, octaves=4):
    """Noise drawn out along v: wood grain."""
    n = value_noise((max(4, int(h / along)), w), across, r, octaves)
    y = np.linspace(0, n.shape[0] - 1.001, h)
    i = y.astype(int)
    f = (y - i)[:, None]
    return n[i] * (1 - f) + n[i + 1] * f


def paint():
    col, hgt, rough, alpha = np.full((SIZE, SIZE, 3), 0.5), np.zeros((SIZE, SIZE)), np.full((SIZE, SIZE), 0.8), np.ones((SIZE, SIZE))
    metal = np.zeros((SIZE, SIZE))
    r = np.random.RandomState(0x3A11)

    def put(name, c, h, rr, a=None, m=0.0):
        u0, v0, u1, v1 = [round(x * SIZE) for x in TILES[name]]
        col[v0:v1, u0:u1], hgt[v0:v1, u0:u1], rough[v0:v1, u0:u1], metal[v0:v1, u0:u1] = np.clip(c, 0, 1), h, rr, m
        if a is not None:
            alpha[v0:v1, u0:u1] = a

    def wood(name, dark, light, worn=None, gloss=0.85):
        w, h = tile(name)
        g = streaks(w, h, 9, 26, r)
        fine = streaks(w, h, 2.4, 40, r, 2)
        t = np.clip(0.5 + 0.55 * g + 0.25 * fine, 0, 1)
        c = mix(np.tile(srgb(dark), (h, w, 1)), srgb(light), t)
        # Checks: long dark cracks.
        crack = smoothstep(0.30, 0.50, streaks(w, h, 5, 90, r, 2))
        c = mix(c, c * 0.5, crack * 0.6)
        H = 3 * g + 1.2 * fine - 6 * crack
        if worn:
            # Paint over the wood, flaked where it is rubbed.
            lo = value_noise((h, w), 46, r, 5)
            on = smoothstep(-0.34, -0.26, lo + 0.25 * g)
            pc = np.tile(srgb(worn), (h, w, 1)) * (1 + 0.10 * value_noise((h, w), 60, r, 3) + 0.04 * fine)[..., None]
            c = mix(c, pc, on)
            H = H * (1 - on * 0.75) + 4 * on
        put(name, c, H, np.full((h, w), gloss))

    wood("grey", "#857c6d", "#cbc2b0")
    wood("paint", "#6b5a44", "#a08a68", "#e9e6dc", 0.6)
    wood("varnish", "#8a5a2e", "#cf9c5c", None, 0.45)
    w, h = tile("canvas")
    Y, X = np.mgrid[0:h, 0:w]
    wv = np.sin(X * np.pi / 2) * np.sin(Y * np.pi / 2)
    put("canvas", np.tile(srgb("#ffffff"), (h, w, 1)) * (0.88 + 0.05 * wv + 0.08 * value_noise((h, w), 30, r))[..., None], 1.6 * wv, 0.95)
    w, h = tile("cork")
    n = value_noise((h, w), 7, r, 3)
    put("cork", mix(np.tile(srgb("#c29a68"), (h, w, 1)), srgb("#7d5a35"), smoothstep(0.1, 0.5, n)), -4 * smoothstep(0.2, 0.5, n), 0.9)
    w, h = tile("metal")
    n = streaks(w, h, 1.6, 30, r, 2)
    put("metal", np.tile(srgb("#c9ccd0"), (h, w, 1)) * (0.9 + 0.1 * n)[..., None], n * 0.4, 0.38, None, 0.55)
    put("plain", np.ones((*tile("plain")[::-1], 3)), 0, 0.5)
    w, h = tile("rope")
    Y, X = np.mgrid[0:h, 0:w]
    tw = np.sin((X / w * 2 + Y / h * 16) * 2 * np.pi)
    put("rope", mix(np.tile(srgb("#7d6a4a"), (h, w, 1)), srgb("#cdb98f"), 0.5 + 0.45 * tw), 5 * tw, 0.95)
    w, h = tile("reed")
    g = streaks(w, h, 4, 60, r, 3)
    v = np.linspace(0, 1, h)[:, None]
    c = mix(mix(np.tile(srgb("#8a8850"), (h, w, 1)), srgb("#7f9a4a"), smoothstep(0.0, 0.3, v) * np.ones((h, w))), srgb("#c4bf78"), 0.45 * smoothstep(0.65, 1.0, v) + 0.25 * np.clip(g, 0, 1))
    put("reed", c, 2 * g, 0.85)
    # The net: knotted diamonds, the holes cut out.
    w, h = tile("net")
    Y, X = np.mgrid[0:h, 0:w] / 256.0
    a, b = np.abs(np.mod(X * 14 + Y * 14, 1) - 0.5), np.abs(np.mod(X * 14 - Y * 14, 1) - 0.5)
    line = np.maximum(smoothstep(0.36, 0.42, a), smoothstep(0.36, 0.42, b))
    put("net", np.tile(srgb("#39443c"), (h, w, 1)), 2 * line, 0.9, line)
    w, h = tile("fin")
    Y, X = np.mgrid[0:h, 0:w] / float(w)
    ray = np.sin(X * 2 * np.pi * 11)
    put("fin", np.ones((h, w, 3)) * (0.80 + 0.16 * ray)[..., None], 2 * ray, 0.45)
    # The fish, side on: u from the tail (0) to the nose (1), v from the belly to the back.
    w, h = tile("trout")
    V, U = np.mgrid[0:h, 0:w].astype(float)
    U, V = U / w, V / h
    sc = np.sin(U * w * 0.55 + np.pi * (np.floor(V * h * 0.22) % 2)) * np.sin(V * h * 0.22 * np.pi)
    c = mix(np.tile(srgb("#e9e4d3"), (h, w, 1)), srgb("#a9a777"), smoothstep(0.28, 0.58, V))
    c = mix(c, srgb("#4f5a35"), smoothstep(0.60, 0.88, V))
    pink = np.exp(-((V - 0.52) / 0.085) ** 2) * smoothstep(0.02, 0.15, U)
    c = mix(c, srgb("#d0706a"), 0.62 * pink)
    spots = np.zeros((h, w))
    for _ in range(260):
        x, y, q = r.uniform(0.0, 0.93), 0.44 + 0.55 * r.uniform() ** 0.7, r.uniform(1.7, 3.5)
        spots = np.maximum(spots, 1 - smoothstep(q - 1, q + 0.6, np.hypot(U * w - x * w, V * h - y * h)))
    c = mix(c, srgb("#23281a"), 0.85 * spots)
    c = face(c, U, V, w, h, "#c9a24a", "#7c5a50")
    put("trout", c * (1 + 0.05 * sc)[..., None], 2.2 * sc * (U < 0.79), 0.30, None, 0.0)
    w, h = tile("perch")
    c = mix(np.tile(srgb("#efe7cc"), (h, w, 1)), srgb("#b3a548"), smoothstep(0.22, 0.52, V))
    c = mix(c, srgb("#4d5a28"), smoothstep(0.62, 0.92, V))
    bars = sum(np.exp(-((U - x + 0.02 * np.sin(V * 9 + k)) / 0.021) ** 2) for k, x in enumerate((0.13, 0.25, 0.37, 0.49, 0.61, 0.72)))
    c = mix(c, srgb("#262c17"), 0.80 * bars * smoothstep(0.24, 0.50, V))
    c = face(c, U, V, w, h, "#d6a437", "#5f5a2e")
    put("perch", c * (1 + 0.07 * sc)[..., None], 2.6 * sc * (U < 0.79), 0.34)
    return col, hgt, rough, alpha, metal


def face(c, U, V, w, h, iris, cheek):
    """A fish's head: gill cover, mouth and a big round eye."""
    gill = np.abs(np.hypot((U - 0.90) / 0.115, (V - 0.50) / 0.46) - 1) * 40
    c = mix(c, c * 0.45, (1 - smoothstep(0.6, 2.4, gill)) * (U < 0.90))
    c = mix(c, srgb(cheek), 0.25 * smoothstep(0.82, 0.90, U))
    mouth = np.abs(V - 0.36 - 0.5 * (U - 0.94)) * h
    c = mix(c, srgb("#2c1d18"), (1 - smoothstep(0.8, 2.0, mouth)) * (U > 0.935))
    d = np.hypot((U - 0.922) * w, (V - 0.64) * h)
    c = mix(c, srgb("#20231a"), 1 - smoothstep(10.0, 11.0, d))
    c = mix(c, srgb(iris), 1 - smoothstep(8.6, 9.6, d))
    c = mix(c, srgb("#050505"), 1 - smoothstep(4.6, 5.6, d))
    return mix(c, srgb("#ffffff"), 1 - smoothstep(1.2, 2.2, np.hypot((U - 0.925) * w, (V - 0.67) * h)))


# ------------------------------------------------------------------ shapes

class Build:
    """Corners with a place, a tile coordinate, a tint and up to two bones."""

    def __init__(self):
        self.v, self.f, self.uv, self.c, self.b = [], [], [], [], []
        self.bone = 0

    def add(self, verts, faces, uvs, tint="#ffffff", bones=None, shade=None):
        """uvs: one (u, v) per corner of each face."""
        o = len(self.v)
        t = srgb(tint) ** 2.2
        for i, p in enumerate(verts):
            self.v.append(np.asarray(p, dtype=float))
            self.c.append(t * (1.0 if shade is None else shade[i]))
            self.b.append(bones[i] if bones else ((self.bone, 1.0),))
        for f, q in zip(faces, uvs):
            self.f.append([o + i for i in f])
            self.uv.append(q)

    def box(self, c, size, R=None, name="grey", tint="#ffffff", long=2, shade=1.0, chamfer=0.0):
        """A board: `long` is the axis its grain runs along; each takes its own stretch of the tile."""
        R = np.eye(3) if R is None else R
        h = np.array(size) / 2
        u0, v0, u1, v1 = TILES[name]
        off = rng.uniform(size=2)
        for ax in range(3):
            for s in (-1, 1):
                a, b = [i for i in range(3) if i != ax]
                # The grain along v: on the end faces there is none, take the shorter.
                if a == long:
                    a, b = b, a
                n = np.zeros(3)
                n[ax] = s
                e1, e2 = np.zeros(3), np.zeros(3)
                e1[a], e2[b] = h[a], h[b]
                if np.dot(np.cross(e1, e2), n) < 0:
                    e1 = -e1
                p = [n * h[ax] - e1 - e2, n * h[ax] + e1 - e2, n * h[ax] + e1 + e2, n * h[ax] - e1 + e2]
                w, L = min(2 * h[a] / 0.55, 0.9), min(2 * h[b] / 2.2, 0.95)
                x, y = (off[0] + 0.37 * ax) % 1 * (1 - w), (off[1] + 0.21 * s) % 1 * (1 - L)
                uv = [(u0 + (u1 - u0) * (x + i * w), v0 + (v1 - v0) * (y + k * L)) for i, k in ((0, 0), (1, 0), (1, 1), (0, 1))]
                up = (R @ n)[1]
                self.add([np.asarray(c) + R @ q for q in p], [[0, 1, 2, 3]], [uv], tint, None, [shade * (0.80 + 0.20 * up)] * 4)

    def tube(self, path, radii, sides=8, name="metal", tint="#ffffff", bones=None, caps=True, repeat=1.0, shade=1.0, squash=None):
        path = [np.asarray(p, dtype=float) for p in path]
        n = len(path)
        radii = [radii] * n if np.isscalar(radii) else radii
        u0, v0, u1, v1 = TILES[name]
        L = np.concatenate([[0], np.cumsum([np.linalg.norm(b - a) for a, b in zip(path, path[1:])])])
        side = None
        verts, faces, uvs, bb, sh = [], [], [], [], []
        for i in range(n):
            d = unit(path[min(i + 1, n - 1)] - path[max(i - 1, 0)])
            if side is None:
                side = unit(np.cross(d, v3(0, 1, 0) if abs(d[1]) < 0.9 else v3(0, 0, 1)))
            side = unit(side - d * np.dot(side, d))
            up = np.cross(d, side)
            for k in range(sides + 1):
                t = 2 * math.pi * k / sides
                q = side * math.cos(t) + up * math.sin(t) * (squash or 1)
                verts.append(path[i] + q * radii[i])
                sh.append(shade * (0.86 + 0.14 * q[1]))
                bb.append(bones[i] if bones else ((self.bone, 1.0),))
        q = L / max(L[-1], 1e-9) * min(1.0, repeat)
        for i in range(n - 1):
            for k in range(sides):
                a = i * (sides + 1) + k
                faces.append([a, a + 1, a + sides + 2, a + sides + 1][::-1])
                uvs.append([(u0 + (u1 - u0) * x / sides, v0 + (v1 - v0) * y) for x, y in ((k, q[i]), (k + 1, q[i]), (k + 1, q[i + 1]), (k, q[i + 1]))][::-1])
        if caps:
            for i, flip in ((0, False), (n - 1, True)):
                ring = [i * (sides + 1) + k for k in range(sides)]
                f = ring if not flip else ring[::-1]
                faces.append(f[::-1] if False else f)
                uvs.append([(u0 + (u1 - u0) * (0.5 + 0.4 * math.cos(2 * math.pi * k / sides)), v0 + (v1 - v0) * (0.1 + 0.05 * math.sin(2 * math.pi * k / sides))) for k in range(sides)])
        self.add(verts, faces, uvs, tint, bb, sh)

    def lathe(self, prof, at, seg=16, name="plain", tints=None, tint="#ffffff", axis=None, shade=None):
        """A profile [(r, y)] turned about y at `at`; a tint per profile step if given."""
        u0, v0, u1, v1 = TILES[name]
        R = np.eye(3) if axis is None else axis
        for i, ((r0, y0), (r1, y1)) in enumerate(zip(prof, prof[1:])):
            verts, faces, uvs, sh = [], [], [], []
            s0, s1 = (shade[i], shade[i + 1]) if shade else (1, 1)
            for k in range(seg + 1):
                t = 2 * math.pi * k / seg
                d = v3(math.sin(t), 0, math.cos(t))
                verts += [at + R @ (d * r0 + v3(0, y0, 0)), at + R @ (d * r1 + v3(0, y1, 0))]
                sh += [s0, s1]
            for k in range(seg):
                faces.append([2 * k, 2 * k + 2, 2 * k + 3, 2 * k + 1])
                f0, f1 = k / seg, (k + 1) / seg
                uvs.append([(u0 + (u1 - u0) * a, v0 + (v1 - v0) * b) for a, b in ((f0, i / len(prof)), (f1, i / len(prof)), (f1, (i + 1) / len(prof)), (f0, (i + 1) / len(prof)))])
            self.add(verts, faces, uvs, tints[i] if tints else tint, None, sh)

    def sheet(self, grid, name, tint="#ffffff", both=True, rect=(0, 0, 1, 1), bones=None, shade=None, thick=0.0):
        """A surface of rows of points, seen from both sides unless told otherwise."""
        u0, v0, u1, v1 = TILES[name]
        u0, v0, u1, v1 = u0 + (u1 - u0) * rect[0], v0 + (v1 - v0) * rect[1], u0 + (u1 - u0) * rect[2], v0 + (v1 - v0) * rect[3]
        R, C = len(grid), len(grid[0])
        verts = [p for row in grid for p in row]
        uvv = [(u0 + (u1 - u0) * c / (C - 1), v0 + (v1 - v0) * r / (R - 1)) for r in range(R) for c in range(C)]
        faces = [[r * C + c, r * C + c + 1, (r + 1) * C + c + 1, (r + 1) * C + c] for r in range(R - 1) for c in range(C - 1)]
        bb = [b for row in bones for b in row] if bones else None
        sh = [s for row in shade for s in row] if shade else None
        self.add(verts, faces, [[uvv[i] for i in f] for f in faces], tint, bb, sh)
        if both:
            self.add(verts, [f[::-1] for f in faces], [[uvv[i] for i in f[::-1]] for f in faces], tint, bb, sh)

    def object(self, host, name, flat=None):
        me = bpy.data.meshes.new(name)
        me.from_pydata([host.B(p) for p in self.v], [], self.f)
        uv = me.uv_layers.new(name="UVMap")
        uv.data.foreach_set("uv", np.array([c for q in self.uv for c in q], dtype=np.float32).ravel())
        ca = me.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
        ca.data.foreach_set("color", np.array([[*np.clip(c, 0, 1), 1] for c in self.c], dtype=np.float32).ravel())
        me.color_attributes.active_color = ca
        me.update()
        obj = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(obj)
        host.select(obj)
        bpy.ops.object.shade_auto_smooth(angle=math.radians(40)) if False else me.shade_smooth()
        me.set_sharp_from_angle(angle=math.radians(38))
        return obj


def rot(x=0.0, y=0.0, z=0.0):
    cx, sx, cy, sy, cz, sz = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    return np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]) @ np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]]) @ np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])


# ------------------------------------------------------------------ the jetty and what is on it

# The jetty runs from the land (z 0) out over the lake (+z); its deck's top is at DECK. These and the
# places below are repeated in src/ui/world/regions/fishing/region.ts (a test holds them together).
DECK, LENGTH, WIDTH = 0.55, 9.6, 1.7
CRATE = 0.24
CHAIR, BUCKET, BOX = v3(0.0, DECK, 8.35), v3(0.53, DECK + CRATE, 8.72), v3(-0.56, DECK, 8.15)


def jetty(b):
    z = 0.0
    while z < LENGTH:
        w = rng.uniform(0.135, 0.165)
        if z + w > LENGTH:
            break
        L = WIDTH + rng.uniform(-0.05, 0.07)
        b.box((rng.uniform(-0.03, 0.03), DECK - 0.0175 + rng.uniform(-0.004, 0.003), z + w / 2), (L, 0.035, w - rng.uniform(0.007, 0.016)),
              rot(rng.uniform(-0.008, 0.008), rng.uniform(-0.012, 0.012), rng.uniform(-0.004, 0.004)), "grey", ("#ffffff", "#e8e2d6", "#d6d0c4", "#f4efe6")[rng.randint(4)], 0)
        for s in (-1, 1):
            b.box((s * (WIDTH / 2 - 0.16), DECK + 0.001, z + w / 2), (0.011, 0.003, 0.011), None, "metal", "#6d5a48")
        z += w
    for s in (-1, 1):
        b.box((s * (WIDTH / 2 - 0.17), DECK - 0.11, LENGTH / 2), (0.085, 0.15, LENGTH - 0.06), None, "grey", "#cbc3b4", 2, 0.85)
    for i, z in enumerate((0.9, 3.1, 5.3, 7.4, 9.3)):
        b.box((0, DECK - 0.235, z), (WIDTH + 0.10, 0.10, 0.10), None, "grey", "#c6beb0", 0, 0.8)
        for s in (-1, 1):
            tall = DECK + (0.42 if (i, s) in ((4, 1), (2, -1)) else 0.10 if i % 2 == 0 else -0.05)
            x = s * (WIDTH / 2 + 0.035)
            lean = v3(rng.uniform(-0.02, 0.02), 0, rng.uniform(-0.02, 0.02))
            # Dark and green where the water is, pale above.
            pts = [v3(x, -3.2, z) - lean * 3, v3(x, -0.25, z), v3(x, 0.02, z), v3(x, 0.16, z), v3(x, tall - 0.02, z) + lean, v3(x, tall, z) + lean]
            for k in range(len(pts) - 1):
                b.tube(pts[k:k + 2], [0.085 if k < 4 else 0.083, 0.083 if k < 4 else 0.062], 10, "grey", ("#5e5f48", "#626748", "#85826b", "#cfc7b8", "#e6dfd1")[k], None, k == 4, 0.4)
    # A turn of rope on the tall post by the land and a coil on the deck.
    pts = [v3(-(WIDTH / 2 + 0.035) + 0.097 * math.cos(t), DECK + 0.20 + 0.016 * t / 6.283, 5.3 + 0.097 * math.sin(t)) for t in np.linspace(0, 6.283 * 3, 40)]
    b.tube(pts, 0.011, 6, "rope", "#ffffff", None, True, 1)
    pts = [v3(-0.62 + (0.13 - 0.008 * t / 6.283) * math.cos(t), DECK + 0.012 + 0.010 * (t / 6.283 % 2), 5.0 + (0.13 - 0.008 * t / 6.283) * math.sin(t)) for t in np.linspace(0, 6.283 * 4, 56)]
    b.tube(pts, 0.011, 6, "rope", "#e9dfc9", None, True, 1)


def chair(b, at):
    """A folding chair of steel tube and canvas: crossed legs at each side, a sling seat and back."""
    T = "#5b6168"
    for s in (-1, 1):
        x = s * 0.235
        b.tube([at + v3(x, 0.012, 0.20), at + v3(x, 0.42, -0.19), at + v3(x, 0.86, -0.29)], 0.0115, 8, "metal", T)
        b.tube([at + v3(x * 0.90, 0.012, -0.20), at + v3(x * 0.90, 0.425, 0.215)], 0.0115, 8, "metal", T)
        b.tube([at + v3(x * 0.95 - 0.02 * s, 0.215, 0.006), at + v3(x * 0.95 + 0.025 * s, 0.215, 0.006)], 0.009, 6, "metal", "#c5c9cd")
    for y, z, w in ((0.03, 0.185, 0.235), (0.03, -0.185, 0.2115), (0.425, 0.215, 0.2115), (0.42, -0.19, 0.235)):
        b.tube([at + v3(-w, y, z), at + v3(w, y, z)], 0.0105, 8, "metal", T)
    seat = [[at + v3(0.225 * (c / 6 * 2 - 1), 0.432 - 0.030 * math.sin(math.pi * r / 6) * (1 - 0.25 * (c / 3 - 1) ** 2), 0.215 - 0.405 * r / 6) for c in range(7)] for r in range(7)]
    b.sheet(seat, "canvas", "#3e6a52", True)
    b.sheet([[p - v3(0, 0.004, 0) for p in row] for row in seat], "canvas", "#35594a", True)
    back = [[at + v3(0.235 * (c / 6 * 2 - 1), 0.60 + 0.25 * r / 4, -0.231 - 0.058 * r / 4 - 0.030 * (1 - (c / 3 - 1) ** 2)) for c in range(7)] for r in range(5)]
    b.sheet(back, "canvas", "#3e6a52", True)


def bucket(b, at, tint="#e6e4dc", water=True):
    b.lathe([(0.0005, 0.004), (0.112, 0.004), (0.116, 0.010), (0.142, 0.262), (0.150, 0.264), (0.151, 0.280), (0.143, 0.283), (0.139, 0.270), (0.128, 0.170), (0.0005, 0.170 if water else 0.02)],
            at, 24, "plain", [tint] * 8 + ["#2e3f3e" if water else "#8b8a84"], shade=[0.6, 0.65, 0.75, 1, 1, 1, 1, 0.8, 0.45, 0.6])
    # Graduations and the wire handle, folded down on one side.
    pts = [at + v3(0.153 * math.cos(t), 0.262 - 0.10 * math.sin(t), 0.153 * math.sin(t) * 1.02) for t in np.linspace(0.02, math.pi - 0.02, 18)]
    b.tube(pts, 0.0028, 6, "metal", "#9aa0a6")
    b.tube([pts[8], pts[9]], 0.010, 8, "plain", "#3b3f42")


def tackle_box(b, at, yaw):
    """An open tackle box: a green case, its lid back, two trays stepped out with lures in them."""
    R = rot(y=yaw)

    def put(c, s, tint, name="plain", r=None, shade=1.0):
        b.box(at + R @ v3(*c), s, R @ (np.eye(3) if r is None else r), name, tint, 0, shade)

    G, D = "#2f5b46", "#25483a"
    w, h, d, t = 0.40, 0.17, 0.22, 0.008
    put((0, t / 2, 0), (w, t, d), G)
    for s in (-1, 1):
        put((0, h / 2, s * d / 2), (w, h, t), G)
        put((s * w / 2, h / 2, 0), (t, h, d), G)
    put((0, h + 0.05, -d / 2 - 0.055), (w, 0.012, 0.15), D, r=rot(x=-1.25))
    for s in (-1, 1):
        put((s * w / 2, h + 0.045, -d / 2 - 0.045), (t, 0.05, 0.14), D, r=rot(x=-1.25))
    put((0, h * 0.35, 0), (w - 0.02, 0.004, d - 0.02), "#1d2a24")
    for k, (y, z) in enumerate(((h + 0.012, 0.045), (h + 0.050, -0.055))):
        put((0, y, z), (w - 0.03, 0.006, 0.10), "#d8d3c4")
        for s in (-1, 1):
            put((0, y + 0.012, z + s * 0.05), (w - 0.03, 0.024, 0.004), "#d8d3c4")
        for i in range(6):
            put((-(w - 0.03) / 2 + i * (w - 0.03) / 5, y + 0.012, z), (0.004, 0.022, 0.10), "#cfc9b8")
        for i in range(5):
            x = -(w - 0.03) / 2 + (i + 0.5) * (w - 0.03) / 5
            col = ("#d6452f", "#e7b93a", "#3f7fb0", "#e8e4d8", "#54a05a", "#e07a2c", "#b9c2c8", "#c43c62")[(i * 3 + k * 5) % 8]
            c = at + R @ v3(x, y + 0.014, z)
            a = R @ v3(0.012 * math.cos(i * 2), 0, 0.030)
            b.tube([c - a, c - a * 0.3, c + a * 0.6, c + a], [0.002, 0.009, 0.007, 0.002], 7, "plain", col)
    b.tube([at + R @ v3(-0.05, h + 0.16, -d / 2 - 0.10), at + R @ v3(-0.05, h + 0.18, -d / 2 - 0.12), at + R @ v3(0.05, h + 0.18, -d / 2 - 0.12), at + R @ v3(0.05, h + 0.16, -d / 2 - 0.10)], 0.006, 7, "plain", "#1c2420")


def crate(b, at, w=0.34, h=CRATE, d=0.34):
    """A slatted fish crate standing under a bucket."""
    for s in (-1, 1):
        for q in (0.16, 0.5, 0.84):
            b.box(at + v3(s * (w / 2 - 0.006), h * q, 0), (0.012, h * 0.27, d), None, "grey", "#d9c6a2", 2, 0.9)
            b.box(at + v3(0, h * q, s * (d / 2 - 0.006)), (w - 0.026, h * 0.27, 0.012), None, "grey", "#d9c6a2", 0, 0.9)
        for t in (-1, 1):
            b.box(at + v3(s * (w / 2 - 0.026), h / 2, t * (d / 2 - 0.026)), (0.028, h, 0.028), None, "grey", "#c9b690", 1, 0.7)
    for i in range(4):
        b.box(at + v3(0, h - 0.006, (i - 1.5) * d / 4), (w, 0.012, d / 4 - 0.012), None, "grey", "#d9c6a2", 0)


def flask(b, at):
    b.lathe([(0.0005, 0.0), (0.036, 0.0), (0.037, 0.19), (0.030, 0.205), (0.030, 0.255), (0.0005, 0.258)], at, 16, "metal", ["#7a8085", "#a3a9ae", "#a3a9ae", "#a8372b", "#a8372b"])
    b.lathe([(0.0005, 0.001), (0.030, 0.0), (0.034, 0.055), (0.031, 0.055), (0.027, 0.03), (0.0005, 0.03)], at + v3(0.10, 0, 0.05), 14, "plain", ["#a8372b"] * 4 + ["#2a1710"])


# ------------------------------------------------------------------ the boat

BOAT = dict(half=1.85, beam=0.68, draft=0.16, sheer=0.38, thwart=0.30, floor=0.035)


def hull_at(t, k):
    """A point of the hull's outside: t from the transom (-1) to the stem (1), k from the keel (0) to the rail (1)."""
    B = BOAT
    full = (1 - max(0.0, t) ** 2.3) ** 0.85 * (1 - 0.30 * max(0.0, -t) ** 2.0)
    rail = B["sheer"] + 0.17 * max(0.0, t) ** 2 + 0.05 * max(0.0, -t) ** 2
    keel = -B["draft"] + 0.22 * max(0.0, t) ** 4 + 0.07 * max(0.0, -t) ** 2
    x = B["beam"] * full * math.sin(min(1.0, k * 1.06) * math.pi / 2) ** (0.72 + 0.5 * max(0.0, t) ** 2)
    y = keel + (rail - keel) * (k ** 1.55 if k > 0 else 0)
    z = B["half"] * t + 0.13 * max(0.0, t) ** 3 * k - 0.07 * max(0.0, -t) ** 3 * (1 - k) * -1
    return v3(x, y, z)


def boat(b):
    n, strakes = 26, 6
    T = [-1 + 2 * i / n for i in range(n + 1)]
    # Lapped planks outside (each stands 9 mm over the one below), a smooth painted inside.
    for s in (-1, 1):
        for q in range(strakes):
            k0, k1 = q / strakes, (q + 1) / strakes
            low, high, inn0, inn1 = [], [], [], []
            for t in T:
                p0, p1 = hull_at(t, k0), hull_at(t, k1)
                tuck = min(1.0, (1 - t) * 8)
                low.append(p0 + v3(0.010 * tuck, -0.004, 0))
                high.append(p1 + v3(0.001, 0.004, 0))
                inn0.append(p0 - v3(min(p0[0], 0.014), 0.006, 0))
                inn1.append(p1 - v3(min(p1[0], 0.014), 0, 0))
            F = v3(s, 1, 1)
            rows = [[p * F for p in low], [p * F for p in high]]
            tint = ("#6ba3a9", "#6ba3a9", "#6fa7ad", "#72abb0", "#76aeb4", "#f2eee2")[q]
            lit = [[0.62 + 0.3 * k0] * (n + 1), [0.8 + 0.2 * k1] * (n + 1)]
            # Grain along the planks: the tile's v follows the boat's length.
            b.sheet([[rows[0][i], rows[1][i]] for i in range(n + 1)], "paint", tint, False, (0.15 * q % 0.8, 0, 0.15 * q % 0.8 + 0.18, 1), None, [[lit[0][i], lit[1][i]] for i in range(n + 1)]) if s > 0 else \
                b.sheet([[rows[1][i], rows[0][i]] for i in range(n + 1)], "paint", tint, False, (0.15 * q % 0.8, 0, 0.15 * q % 0.8 + 0.18, 1), None, [[lit[1][i], lit[0][i]] for i in range(n + 1)])
            # The lap's under edge.
            edge = [[p * F for p in low], [(hull_at(t, k0) + v3(0.0, 0.001, 0)) * F for t in T]]
            a, c = (edge[1], edge[0]) if s > 0 else (edge[0], edge[1])
            b.sheet([[a[i], c[i]] for i in range(n + 1)], "paint", "#35565d", False, (0, 0, 0.05, 1))
            inside = [[p * F for p in inn0], [p * F for p in inn1]]
            a, c = (inside[1], inside[0]) if s > 0 else (inside[0], inside[1])
            b.sheet([[a[i], c[i]] for i in range(n + 1)], "varnish", "#d8c6a8", False, (0.1 * q % 0.7, 0, 0.1 * q % 0.7 + 0.2, 1), None, [[0.45 + 0.35 * k0] * 2 for _ in T])
        # The rail, with the rowlock and its block.
        rail = [(hull_at(t, 1.0) + v3(0.0, 0.006, 0)) * v3(s, 1, 1) for t in T]
        b.tube(rail, 0.021, 8, "varnish", "#e0b98a", None, True, 1)
        lock = (hull_at(-0.10, 1.0)) * v3(s, 1, 1)
        b.box(lock + v3(-0.01 * s, 0.032, 0), (0.05, 0.03, 0.20), None, "varnish", "#c89a66", 2)
        pts = [lock + v3(0, 0.05 + 0.055 * abs(math.cos(a)) ** 0.8, 0.045 * math.sin(a) * 1.0) for a in np.linspace(-math.pi / 2 + 1.5, math.pi / 2 - 1.5, 3)]
        b.tube([lock + v3(0, 0.03, 0), lock + v3(0, 0.060, 0)], 0.008, 7, "metal", "#8d8f8f")
        b.tube([lock + v3(0, 0.115, -0.042), lock + v3(0, 0.075, -0.036), lock + v3(0, 0.058, 0), lock + v3(0, 0.075, 0.036), lock + v3(0, 0.115, 0.042)], 0.007, 7, "metal", "#8d8f8f")
        # Ribs inside.
        for t in np.linspace(-0.85, 0.80, 11):
            pts = [(hull_at(t, k) - v3(min(hull_at(t, k)[0], 0.022), -0.010, 0)) * v3(s, 1, 1) for k in np.linspace(0.12, 0.97, 8)]
            b.tube(pts, 0.011, 6, "varnish", "#a88458", None, False, 0.3, 0.75)
    # Transom, stem, keel.
    ks = np.linspace(0, 1, 9)
    back = [hull_at(-1, k) for k in ks]
    for dz, flip in ((0.0, False), (0.030, True)):
        grid = [[p * v3(-1, 1, 1) + v3(0, 0, dz), p * v3(0, 1, 1) + v3(0, 0, dz), p + v3(0, 0, dz)] for p in back]
        if not flip:
            grid = [row[::-1] for row in grid]
        b.sheet(grid, "paint" if not flip else "varnish", "#e9e4d6" if not flip else "#d8c6a8", False, (0, 0, 0.9, 0.3))
    b.box(back[-1] * v3(0, 1, 1) + v3(0, 0.008, 0.015), (back[-1][0] * 2 + 0.03, 0.030, 0.055), None, "varnish", "#e0b98a", 0)
    b.tube([hull_at(1, k) + v3(0, 0.02 if k == 1 else 0, 0.008) for k in np.linspace(0, 1.0, 8)], 0.024, 8, "varnish", "#c89a66")
    b.tube([hull_at(t, 0) + v3(0, -0.014, 0) for t in np.linspace(-1, 1, 14)], 0.022, 6, "paint", "#4d858c")
    # Floorboards over the water line, so the lake never shows through the bottom.
    f = BOAT["floor"]
    for i in range(-3, 4):
        x = i * 0.118
        zs = [z for z in np.linspace(-1.72, 1.45, 60) if inner(z, f) > abs(x) + 0.055]
        if zs:
            b.box((x, f - 0.009, (zs[0] + zs[-1]) / 2), (0.108, 0.018, zs[-1] - zs[0]), None, "grey", "#cdb694", 2, 0.72)
    # Closed beneath them: a dark sheet from side to side.
    zs = np.linspace(-1.80, 1.62, 24)
    b.sheet([[v3(-inner(z, f - 0.02), f - 0.02, z), v3(inner(z, f - 0.02), f - 0.02, z)][::-1] for z in zs], "grey", "#8a7c62", False, (0, 0, 0.9, 1), None, [[0.6, 0.6]] * 24)
    # Thwarts: bow, middle (the rower's), stern sheets.
    for z, d in ((0.95, 0.22), (0.0, 0.26), (-1.45, 0.42)):
        y = BOAT["thwart"]
        b.box((0, y - 0.014, z), (2 * inner(z, y) + 0.01, 0.028, d), None, "varnish", "#e6c79b", 0)
        if z == 0.0:
            b.box((0, (y + f) / 2 - 0.014, z), (0.05, y - f - 0.028, 0.05), None, "varnish", "#a88458", 1)
    # The oars, shipped: lying on the thwarts with their blades forward.
    for s in (-1, 1):
        y = BOAT["thwart"] + 0.024
        a, c = v3(0.33 * s, y, -1.35), v3(0.20 * s, y + 0.055, 1.30)
        d = unit(c - a)
        L = np.linalg.norm(c - a)
        b.tube([a, a + d * 0.11, a + d * 0.13, a + d * 0.5, a + d * (L - 0.42)], [0.015, 0.016, 0.022, 0.0235, 0.019], 8, "varnish", "#f0d2a2")
        side = unit(np.cross(d, v3(0, 1, 0)))
        rows = []
        for q in np.linspace(0, 1, 7):
            w = 0.020 + 0.050 * math.sin(min(1.0, q * 1.35) * math.pi / 2)
            p = a + d * (L - 0.44 + 0.44 * q)
            rows.append([p - side * w, p + v3(0, 0.006, 0), p + side * w])
        b.sheet(rows, "varnish", "#f0d2a2", True)
        b.tube([a + d * 0.60, a + d * 0.74], 0.0255, 8, "plain", "#4a3020")
    # A coil of anchor rope in the bow and its fairlead.
    pts = [v3(0.02 + (0.12 - 0.007 * t / 6.283) * math.cos(t), f + 0.02 + 0.012 * (t / 6.283), 1.22 + (0.12 - 0.007 * t / 6.283) * math.sin(t)) for t in np.linspace(0, 6.283 * 4, 52)]
    b.tube(pts, 0.010, 6, "rope", "#e9dfc9", None, True, 1)
    crate(b, v3(-0.425, f, -0.3), 0.235, 0.20, 0.30)
    bucket(b, v3(-0.425, f + 0.20, -0.3), "#c9582f")
    R = rot(y=0.25)
    b.box(v3(0.30, f + 0.07, 0.50), (0.24, 0.14, 0.34), R, "plain", "#38546b", 2, 0.9)
    b.box(v3(0.30, f + 0.148, 0.50), (0.25, 0.02, 0.35), R, "plain", "#dfe3e2", 2)


def inner(z, y):
    """The boat's inner half width at this length and height."""
    t = z / BOAT["half"]
    lo, hi = 0.0, 1.0
    for _ in range(24):
        k = (lo + hi) / 2
        if hull_at(t, k)[1] < y:
            lo = k
        else:
            hi = k
    return max(0.0, hull_at(t, lo)[0] - 0.014)


# ------------------------------------------------------------------ tackle

# A rod along +Y from its butt: its length, where the hands go and where its bending bones sit
# (repeated in fishing/tackle.ts; a test holds them together). Its guides and reel are on -Z.
RODS = {"jetty": 3.1, "wader": 2.7, "rower": 2.4}
GRIP, FORE, BEND_FROM, JOINTS = 0.24, 0.43, 0.54, 10
CRANK = v3(-0.032, 0.28, -0.075)


def rod(b, L, first, crank):
    def at(y):
        """The bones a place on the rod follows: between two joints it is shared."""
        if y <= BEND_FROM:
            return ((first, 1.0),)
        s = (y - BEND_FROM) / (L - BEND_FROM) * JOINTS
        i = min(int(s), JOINTS - 1)
        f = s - i
        a, c = first + max(i, 0), first + min(i + 1, JOINTS - 1)
        # Joint i turns what lies past it; blend over the half before the next.
        w = max(0.0, f - 0.5)
        return ((a, 1.0 - w), (c, w)) if c != a and w > 0 else ((a, 1.0),)

    b.tube([(0, 0, 0), (0, 0.012, 0), (0, 0.130, 0), (0, 0.135, 0)], [0.013, 0.0145, 0.0135, 0.0125], 10, "cork", "#ffffff", [((first, 1.0),)] * 4)
    b.tube([(0, 0.135, 0), (0, 0.340, 0)], [0.0118, 0.0118], 10, "plain", "#22262a", [((first, 1.0),)] * 2)
    for y in (0.195, 0.335):
        b.tube([(0, y - 0.008, 0), (0, y + 0.008, 0)], 0.0135, 10, "metal", "#d7d9db", [((first, 1.0),)] * 2)
    b.tube([(0, 0.345, 0), (0, 0.355, 0), (0, 0.510, 0), (0, 0.540, 0)], [0.011, 0.0132, 0.0118, 0.006], 10, "cork", "#ffffff", [((first, 1.0),)] * 4)
    ys = [0.52] + [BEND_FROM + (L - BEND_FROM) * i / 20 for i in range(21)]
    b.tube([(0, y, 0) for y in ys], [0.0058 - 0.0044 * max(0.0, (y - 0.52) / (L - 0.52)) for y in ys], 7, "plain", "#2c3b33", [at(y) for y in ys])
    for i in range(7):
        y = BEND_FROM + 0.14 + (L - 0.145 - BEND_FROM) * (i / 6) ** 0.85
        r = 0.016 - 0.0115 * (i / 6) ** 0.7
        c = v3(0, y, -r - 0.006)
        ring = [c + v3(r * math.cos(t), 0, r * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 11)]
        b.tube(ring, 0.0013, 4, "metal", "#c9ccd0", [at(y)] * 11, False)
        b.tube([(0, y - 0.018, -0.004), c + v3(0, 0, r)], 0.0016, 4, "metal", "#9a9ea2", [at(y)] * 2, False)
        b.tube([(0, y - 0.020, 0), (0, y + 0.010, 0)], 0.0052 - 0.0036 * i / 6, 6, "plain", "#8c2f22", [at(y)] * 2, False)
    # The reel: a foot, a body, a spool of line and the bail's wire.
    b.bone = first
    b.tube([(0, 0.265, -0.012), (0, 0.265, -0.052)], [0.007, 0.010], 8, "plain", "#2b2f33", None, False)
    b.tube([(0, 0.225, -0.075), (0, 0.245, -0.075), (0, 0.295, -0.075), (0, 0.305, -0.075)], [0.014, 0.024, 0.026, 0.018], 12, "plain", "#33393e")
    b.tube([(0, 0.305, -0.075), (0, 0.312, -0.075), (0, 0.313, -0.075), (0, 0.342, -0.075), (0, 0.343, -0.075), (0, 0.350, -0.075)], [0.027, 0.027, 0.0215, 0.0215, 0.026, 0.024], 14, "metal", "#c8a552")
    pts = [v3(0.033 * math.cos(t), 0.318 + 0.018 * math.sin(t), -0.075 - 0.033 * math.sin(t) * 0.9) for t in np.linspace(0, math.pi, 9)]
    b.tube(pts, 0.0014, 5, "metal", "#dfe2e4")
    # The crank turns about X at the reel's left; its knob is 52 mm out.
    b.bone = crank
    c = CRANK
    b.tube([c + v3(0.012, 0, 0), c + v3(-0.014, 0, 0)], 0.006, 7, "metal", "#9a9ea2")
    b.tube([c + v3(-0.012, 0, 0), c + v3(-0.016, 0.052, 0)], [0.0055, 0.0045], 6, "metal", "#9a9ea2")
    b.tube([c + v3(-0.014, 0.052, 0), c + v3(-0.020, 0.052, 0), c + v3(-0.040, 0.052, 0), c + v3(-0.044, 0.052, 0)], [0.005, 0.011, 0.012, 0.007], 9, "plain", "#1f2326")


def float_(b):
    """A stick float, its water line at y 0, a little bigger than life to be seen from the shore."""
    prof = [(0.0005, -0.120), (0.0028, -0.118), (0.0036, -0.082), (0.012, -0.050), (0.0165, -0.022), (0.0150, 0.000), (0.0090, 0.018), (0.0050, 0.026), (0.0048, 0.052), (0.0048, 0.074), (0.0062, 0.078), (0.0062, 0.098), (0.0005, 0.103)]
    b.lathe(prof, v3(0, 0, 0), 12, "plain", ["#2a2d2c", "#2a2d2c", "#3c4a34", "#3c4a34", "#e9e4d3", "#e9e4d3", "#f04a20", "#f04a20", "#f2efe4", "#f04a20", "#f04a20", "#f04a20"])


def hook(b):
    """Split shot, a hook and the worm on it, hanging from y 0 (the line's end is the hook's eye)."""
    b.lathe([(0.0005, 0.075), (0.0042, 0.071), (0.0042, 0.065), (0.0005, 0.061)], v3(0, 0, 0), 8, "metal", tint="#6d7276")
    pts = [v3(0, 0.0, 0), v3(0, -0.018, 0), v3(0, -0.026, 0.004), v3(0, -0.028, 0.010), v3(0, -0.022, 0.014), v3(0, -0.015, 0.014)]
    b.tube(pts, 0.0011, 5, "metal", "#b9bdc1")
    pts = [v3(0.003 * math.sin(i * 1.3), -0.012 - 0.008 * i, 0.006 + 0.006 * math.sin(i * 0.9)) for i in range(8)]
    b.tube(pts, [0.0015, 0.0034, 0.0038, 0.0040, 0.0038, 0.0036, 0.0030, 0.0012], 6, "plain", "#9a4a42")


def net(b):
    """A landing net held at y 0, its hoop up along +Y and its bag hanging to -Z."""
    b.tube([(0, -0.14, 0), (0, -0.13, 0), (0, 0.10, 0), (0, 0.262, 0)], [0.013, 0.016, 0.015, 0.012], 9, "varnish", "#f0c890")
    c, a, r = v3(0, 0.50, 0), 0.19, 0.26
    hoop = [c + v3(a * math.sin(t), -r * math.cos(t), 0) for t in np.linspace(0, 2 * math.pi, 29)]
    b.tube(hoop, 0.0095, 7, "varnish", "#f0c890", None, False)
    rows = []
    for q in range(8):
        f = q / 7
        k = (1 - 0.35 * f) * math.sqrt(max(0.0, 1 - f ** 3.2)) if q < 7 else 0.02
        rows.append([c + v3(a * 0.98 * k * math.sin(t), -r * 0.98 * k * math.cos(t) - 0.03 * f, -0.33 * f) for t in np.linspace(0, 2 * math.pi, 23)])
    b.sheet(rows, "net", "#ffffff", True, (0, 0, 1, 0.55))


# Fish: nose at the origin, tail back along -Z, 1 m long here and scaled by its bones. Joints along it.
FISH_JOINTS = (0.0, -0.30, -0.52, -0.70, -0.84)


def fish(b, kind, first):
    deep = 0.118 if kind == "trout" else 0.150
    prof = [(0.0, 0.012, 0.010), (0.02, 0.034, 0.024), (0.06, 0.066, 0.042), (0.12, 0.096, 0.056), (0.20, 0.124, 0.064), (0.32, 0.146, 0.066), (0.45, 0.140, 0.060), (0.58, 0.112, 0.046), (0.70, 0.078, 0.031), (0.80, 0.052, 0.019), (0.87, 0.046, 0.011), (0.90, 0.050, 0.006)]
    k = deep / 0.146
    ring = 14
    u0, v0, u1, v1 = TILES[kind]

    def bones(z):
        for i in range(len(FISH_JOINTS) - 1, -1, -1):
            if -z >= -FISH_JOINTS[i] - 1e-9:
                nxt = -FISH_JOINTS[i + 1] if i + 1 < len(FISH_JOINTS) else 1.2
                f = (-z + FISH_JOINTS[i]) / (nxt + FISH_JOINTS[i])
                w = max(0.0, (f - 0.45) / 0.55) * 0.5
                wb = max(0.0, (0.45 - f) / 0.45) * 0.5
                if w > 0 and i + 1 < len(FISH_JOINTS):
                    return ((first + i, 1 - w), (first + i + 1, w))
                if wb > 0 and i > 0:
                    return ((first + i, 1 - wb), (first + i - 1, wb))
                return ((first + i, 1.0),)
        return ((first, 1.0),)

    verts, faces, uvs, bb, sh = [], [], [], [], []
    for z, h, w in prof:
        h *= k
        lift = 0.010 * math.sin(z * 3)
        for q in range(ring):
            t = 2 * math.pi * q / ring
            c, s = math.cos(t), math.sin(t)
            verts.append(v3(w * abs(s) ** 0.9 * np.sign(s), h * c * (1.0 if c > 0 else 0.92) + lift, -z))
            bb.append(bones(-z))
            sh.append(0.94 + 0.06 * c)
    full = max(p[1] for p in prof) * k
    for i in range(len(prof) - 1):
        for q in range(ring):
            a, c = i * ring + q, i * ring + (q + 1) % ring
            f = [a, a + ring, c + ring, c]
            faces.append(f)
            uvs.append([(u0 + (u1 - u0) * np.clip(1 + verts[n][2] / 0.91, 0.005, 0.995), v0 + (v1 - v0) * np.clip(0.5 + 0.49 * (verts[n][1] - 0.01) / full, 0.01, 0.99)) for n in f])
    faces.append(list(range(ring)))
    uvs.append([(u0 + (u1 - u0) * 0.99, v0 + (v1 - v0) * 0.45)] * ring)
    b.add(verts, faces, uvs, "#ffffff", bb, sh)
    red = "#c9634a" if kind == "trout" else "#d8482a"
    dark = "#7d7c55" if kind == "trout" else "#77753a"

    def fin(pts, tint):
        """A fin of pairs (root, edge)."""
        rows = [[v3(*r), v3(*e)] for r, e in pts]
        b.sheet(rows, "fin", tint, True, (0, 0, 1, 1), [[bones(p[2]) for p in row] for row in rows])

    fin([((0, 0.046 * k, -0.865), (0, 0.118 * k, -1.0)), ((0, 0.024 * k, -0.885), (0, 0.060 * k, -0.985)), ((0, 0, -0.89), (0, 0, -0.955)), ((0, -0.024 * k, -0.885), (0, -0.060 * k, -0.985)), ((0, -0.046 * k, -0.865), (0, -0.118 * k, -1.0))], dark if kind == "trout" else red)
    top = lambda z: np.interp(-z, [p[0] for p in prof], [p[1] * k for p in prof]) + 0.010 * math.sin(-z * 3) - 0.006
    bot = lambda z: -0.92 * np.interp(-z, [p[0] for p in prof], [p[1] * k for p in prof]) + 0.010 * math.sin(-z * 3) + 0.006
    if kind == "trout":
        fin([((0, top(-0.40), -0.40), (0, top(-0.40) + 0.075, -0.445)), ((0, top(-0.46), -0.46), (0, top(-0.46) + 0.066, -0.505)), ((0, top(-0.53), -0.53), (0, top(-0.53) + 0.030, -0.565))], dark)
        fin([((0, top(-0.70), -0.70), (0, top(-0.70) + 0.026, -0.735)), ((0, top(-0.72), -0.72), (0, top(-0.72) + 0.020, -0.745))], dark)
    else:
        fin([((0, top(-z), -z), (0, top(-z) + d, -z - 0.03)) for z, d in ((0.27, 0.050), (0.31, 0.092), (0.37, 0.094), (0.43, 0.070), (0.48, 0.030))], "#5f6234")
        fin([((0, top(-0.53), -0.53), (0, top(-0.53) + 0.066, -0.56)), ((0, top(-0.60), -0.60), (0, top(-0.60) + 0.050, -0.635)), ((0, top(-0.66), -0.66), (0, top(-0.66) + 0.022, -0.69))], "#8a863f")
    fin([((0, bot(-0.62), -0.62), (0, bot(-0.62) - 0.060, -0.665)), ((0, bot(-0.67), -0.67), (0, bot(-0.67) - 0.044, -0.715)), ((0, bot(-0.71), -0.71), (0, bot(-0.71) - 0.016, -0.74))], red)
    for s in (-1, 1):
        fin([((0.018 * s, bot(-0.43), -0.43), (0.040 * s, bot(-0.43) - 0.050, -0.49)), ((0.014 * s, bot(-0.47), -0.47), (0.030 * s, bot(-0.47) - 0.030, -0.525))], red)
        fin([((0.060 * s, -0.030, -0.205), (0.105 * s, -0.062, -0.30)), ((0.061 * s, -0.050, -0.215), (0.092 * s, -0.088, -0.285))], red if kind == "perch" else "#a8a070")


def reeds(b):
    """One clump of reeds, standing in the water: bent leaves on stems, some with a brown mace."""
    r = np.random.RandomState(0x4EED)
    u0, v0, u1, v1 = TILES["reed"]
    for i in range(15):
        a, d = r.uniform(0, 6.283), 0.20 * math.sqrt(r.uniform())
        root = v3(d * math.cos(a), 0, d * math.sin(a))
        H, lean, w = r.uniform(0.95, 1.75), r.uniform(0.10, 0.55), r.uniform(0.007, 0.012)
        out = v3(math.cos(a + r.uniform(-0.8, 0.8)), 0, math.sin(a + r.uniform(-0.8, 0.8)))
        side = v3(-out[2], 0, out[0])
        rows = []
        for f in (0, 0.3, 0.58, 0.82, 1.0):
            p = root + v3(0, H * (f - 0.10 * lean * f ** 3), 0) + out * lean * H * 0.5 * f ** 2.3
            ww = w * (1 - f ** 2.6) + 0.0006
            rows.append([p - side * ww, p + side * ww])
        b.sheet(rows, "reed", ("#ffffff", "#e6f0d0", "#f4eccb")[i % 3], True, ((i % 5) * 0.2, 0, (i % 5) * 0.2 + 0.2, 1), None, [[0.62 + 0.38 * f] * 2 for f in (0, 0.3, 0.58, 0.82, 1.0)])
        if i % 5 == 0:
            h = H * 0.98
            b.tube([root, root + v3(0, h, 0) + out * 0.05], [0.0045, 0.0032], 5, "reed", "#c6cf9a", None, False)
            top = root + v3(0, h, 0) + out * 0.05
            b.tube([top - v3(0, 0.20, 0), top - v3(0, 0.185, 0), top - v3(0, 0.05, 0), top - v3(0, 0.035, 0), top + v3(0, 0.09, 0)], [0.004, 0.013, 0.013, 0.004, 0.001], 7, "plain", "#5a3a20", None, False)


def build(host, root):
    col, hgt, rough, alpha, metal = paint()
    rgba = np.dstack([col, alpha])
    orm = np.dstack([np.ones_like(rough), np.clip(rough, 0.05, 1), metal])
    mat = host.material("fishing_things", host.image("fishing_things_colour", rgba, "sRGB"), host.image("fishing_things_normal", normal_map(hgt, 0.35), "Non-Color"), host.image("fishing_things_orm", orm[::2, ::2], "Non-Color"))
    nt = mat.node_tree
    tex = next(n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image.name.startswith("fishing_things_colour"))
    nt.links.new(tex.outputs["Alpha"], next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED").inputs["Alpha"])

    def made(name, b):
        obj = b.object(host, name)
        obj.data.materials.append(mat)
        print(f"{name}: {len(obj.data.vertices)} vertices, {sum(len(f) - 2 for f in b.f)} triangles")
        return obj

    still = Build()
    jetty(still)
    chair(still, CHAIR)
    crate(still, BUCKET - v3(0, CRATE, 0))
    bucket(still, BUCKET)
    tackle_box(still, BOX, 0.5)
    flask(still, v3(-0.64, DECK, 7.55))
    made("still", still)

    m, names, where = Build(), [], {}

    def bone(name, p=(0, 0, 0)):
        names.append(name)
        where[name] = v3(*p)
        m.bone = len(names) - 1
        return m.bone

    bone("boat")
    boat(m)
    bone("net")
    net(m)
    for w in RODS:
        L = RODS[w]
        first = bone(f"rod_{w}_0")
        for i in range(1, JOINTS):
            bone(f"rod_{w}_{i}", (0, BEND_FROM + (L - BEND_FROM) * i / JOINTS, 0))
        crank = bone(f"crank_{w}", CRANK)
        rod(m, L, first, crank)
        bone(f"float_{w}")
        float_(m)
        bone(f"hook_{w}")
        hook(m)
    for kind in ("trout", "perch"):
        first = bone(f"{kind}_0")
        for i in range(1, len(FISH_JOINTS)):
            bone(f"{kind}_{i}", (0, 0, FISH_JOINTS[i]))
        fish(m, kind, first)
    obj = made("movers", m)
    idx = np.array([[q[k][0] if k < len(q) else 0 for k in range(2)] for q in m.b])
    w = np.array([[q[k][1] if k < len(q) else 0 for k in range(2)] for q in m.b])
    host.skin(obj, host.armature("movers_rig", names, where), names, idx, w)
    b = Build()
    reeds(b)
    made("reeds", b)
