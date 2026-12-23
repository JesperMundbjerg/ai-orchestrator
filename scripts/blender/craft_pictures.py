# The sixteen pictures the office's painters work on (scripts/blender/craft_paint.py), 256 x 256 px each, four by four on a sheet
# of their own. Every scene is made up here: it gives the colour at a point, x and y in heights of the canvas from its lower left.
# Its style lays it down: oils and an old master's fine dabs, flat colour, ink and watercolour on paper, or an abstract's broad
# fields. The shader (src/ui/world/crafts/batch.ts) shows each unfinished in its style's own way. PICTURES says which is which, in
# the sheet's order; src/ui/world/crafts.ts has the same list.
import numpy as np

CELL, FINE = 256, 2
ASPECT = {"wide": 1.3, "tall": 1 / 1.3, "square": 1.0}


def ramp(t, stops):
    t = np.clip(t, 0, 1)
    xs = [s[0] for s in stops]
    return np.stack([np.interp(t, xs, [s[1][c] for s in stops]) for c in range(3)], -1)


def over(c, colour, a):
    a = np.clip(a, 0, 1)[..., None]
    return c * (1 - a) + np.asarray(colour) * a


def edge(d, soft=0.004):
    """1 inside (d < 0), 0 outside."""
    return np.clip(0.5 - d / (2 * soft), 0, 1)


def grain(x, y, seed):
    """Value noise, a cell a unit, 0..1."""
    xi, yi = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    h = lambda i, j: (np.sin((i * 127.1 + j * 311.7 + seed * 74.7) % 6283.0) * 43758.5453) % 1.0
    fx, fy = x - xi, y - yi
    fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    return (h(xi, yi) * (1 - fx) + h(xi + 1, yi) * fx) * (1 - fy) + (h(xi, yi + 1) * (1 - fx) + h(xi + 1, yi + 1) * fx) * fy


def cloudy(x, y, seed, octaves=4):
    out, amp = 0, 0.5
    for o in range(octaves):
        out = out + amp * grain(x * 2 ** o, y * 2 ** o, seed + o * 13)
        amp *= 0.5
    return out / (1 - 0.5 ** octaves)


def curve(pts, closed=True, n=7):
    """A smooth line through the points."""
    p = np.asarray(pts, dtype=float)
    q = np.concatenate([p[-1:], p, p[:2]]) if closed else np.concatenate([p[:1], p, p[-1:]])
    out = []
    for a, b, c, d in zip(q, q[1:], q[2:], q[3:]):
        for t in np.arange(n) / n:
            out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    return np.array(out if closed else out + [p[-1]])


def shape(x, y, pts, smooth=True):
    """How far a point is outside the outline (less than 0 inside)."""
    p = curve(pts) if smooth else np.asarray(pts, dtype=float)
    near, inside = np.full(x.shape, 9.0), np.zeros(x.shape, dtype=bool)
    for (ax, ay), (bx, by) in zip(p, np.roll(p, -1, 0)):
        dx, dy = bx - ax, by - ay
        t = np.clip(((x - ax) * dx + (y - ay) * dy) / max(dx * dx + dy * dy, 1e-12), 0, 1)
        near = np.minimum(near, np.hypot(x - ax - t * dx, y - ay - t * dy))
        if ay != by:
            inside ^= ((ay > y) != (by > y)) & (x < ax + (y - ay) * dx / (by - ay))
    return np.where(inside, -near, near)


def stroke(x, y, pts, wide, smooth=True):
    """How far a point is outside a line of the given half width (one, or one a point)."""
    p = curve(pts, False) if smooth and len(pts) > 2 else np.asarray(pts, dtype=float)
    w = np.interp(np.linspace(0, 1, len(p)), np.linspace(0, 1, np.size(wide)), np.atleast_1d(wide)) if np.size(wide) > 1 else np.full(len(p), float(np.ravel(wide)[0]))
    near = np.full(x.shape, 9.0)
    for (ax, ay), (bx, by), wa, wb in zip(p, p[1:], w, w[1:]):
        dx, dy = bx - ax, by - ay
        t = np.clip(((x - ax) * dx + (y - ay) * dy) / max(dx * dx + dy * dy, 1e-12), 0, 1)
        near = np.minimum(near, np.hypot(x - ax - t * dx, y - ay - t * dy) - wa - (wb - wa) * t)
    return near


def disc(x, y, cx, cy, r, squash=1.0):
    return np.hypot(x - cx, (y - cy) / squash) - r


def box(x, y, x0, y0, x1, y1):
    return np.maximum(np.maximum(x0 - x, x - x1), np.maximum(y0 - y, y - y1))


def lake(u, v):
    c = ramp((v - 0.45) / 0.55, [(0, (0.98, 0.85, 0.68)), (0.35, (0.86, 0.84, 0.82)), (1, (0.36, 0.58, 0.80))])
    cloud = np.sin(u * 7 + 1.5 * np.sin(v * 18)) * np.sin(v * 26 + u * 3)
    c = over(c, (0.99, 0.96, 0.92), (cloud - 0.35) * 1.6 * (v > 0.9))
    # Each mountain a peak with a sunlit side and a shaded one, parted by a crest that wanders down its slope.
    snowy, wooded = ((0.62, 0.62, 0.70), (0.33, 0.40, 0.58)), ((0.52, 0.60, 0.58), (0.28, 0.38, 0.46))
    for x, high, left, right, (lit, shade), snow in ((0.40, 0.74, 0.8, 0.9, snowy, 0.09), (0.02, 0.79, 1.0, 0.75, snowy, 0.11), (0.21, 0.86, 1.15, 0.95, snowy, 0.15), (0.66, 0.90, 1.0, 1.25, snowy, 0.17), (0.95, 0.70, 0.7, 0.8, snowy, 0.05),
                                                     (0.10, 0.57, 0.35, 0.4, wooded, 0), (0.50, 0.60, 0.45, 0.4, wooded, 0), (0.86, 0.56, 0.4, 0.3, wooded, 0)):
        down = np.abs(u - x)
        top = high - np.where(u < x, left, right) * down + 0.012 * np.sin(u * 37 + x * 50) * np.minimum(1, down * 9)
        crest = x + 0.22 * (high - v) + 0.022 * np.sin(v * 48 + x * 30)
        c = over(c, shade, edge(v - top))
        c = over(c, lit, edge(v - top) * edge(u - crest, 0.01) * 0.9)
        if snow:
            line = high - snow * 0.8 + 0.035 * np.sin(u * 75 + x * 9) - 0.3 * down
            sunny = edge(u - crest, 0.01)[..., None]
            c = over(c, np.array((0.99, 0.97, 0.94)) * sunny + np.array((0.62, 0.70, 0.86)) * (1 - sunny), edge(v - top) * edge(line - v))
    shore = 0.42 + 0.008 * np.sin(u * 14)
    firs = shore + 0.015 + 0.06 * np.abs(((u * 17) % 1.0) * 2 - 1) * (0.5 + 0.5 * np.sin(u * 9 + 1) ** 2)
    water = ramp((shore - v) / 0.4, [(0, (0.80, 0.78, 0.72)), (0.3, (0.42, 0.58, 0.68)), (1, (0.13, 0.32, 0.44))])
    c = np.where((v < shore)[..., None], water, over(c, (0.12, 0.25, 0.20), edge(v - firs)))
    c = over(c, (0.16, 0.30, 0.27), (v < shore) * edge((shore - v) - (firs - shore) * 0.9) * 0.75)
    c = over(c, (0.97, 0.90, 0.76), (v < shore) * (np.sin(v * 190 + 3 * np.sin(u * 9)) > 0.75) * np.exp(-((u - 0.62) / 0.13) ** 2) * 0.8)
    bank = 0.13 + 0.07 * np.sin(u * 3.2 + 2.4) + 0.012 * np.sin(u * 50)
    c = over(c, (0.33, 0.44, 0.18), edge(v - bank))
    c = over(c, (0.66, 0.66, 0.26), edge(v - bank) * (np.sin(u * 70 + v * 40) > 0.4) * 0.7)
    for x, y, col in ((0.12, 0.07, (0.86, 0.25, 0.2)), (0.2, 0.05, (0.95, 0.8, 0.3)), (0.28, 0.08, (0.9, 0.88, 0.85)), (0.07, 0.12, (0.95, 0.8, 0.3)), (0.86, 0.09, (0.86, 0.25, 0.2)), (0.93, 0.05, (0.92, 0.9, 0.85))):
        c = over(c, col, edge(np.hypot(u - x, (v - y) * 0.8) - 0.016))
    trunk = np.abs(u - 0.87 - 0.02 * np.sin(v * 5)) - 0.012
    c = over(c, (0.27, 0.17, 0.11), edge(trunk) * (v > 0.08) * (v < 0.74))
    for x, y, r, col in ((0.87, 0.74, 0.13, (0.20, 0.33, 0.13)), (0.79, 0.67, 0.08, (0.24, 0.38, 0.15)), (0.95, 0.65, 0.09, (0.17, 0.29, 0.12)), (0.85, 0.8, 0.07, (0.55, 0.60, 0.22)), (0.93, 0.72, 0.05, (0.48, 0.55, 0.2))):
        c = over(c, col, edge(np.hypot(u - x, (v - y) * 0.85) - r * (1 + 0.18 * np.sin(np.arctan2(v - y, u - x) * 7))))
    return c


def still_life(u, v):
    c = ramp(u * 0.7 + v * 0.4, [(0, (0.34, 0.38, 0.33)), (0.5, (0.50, 0.49, 0.38)), (1, (0.27, 0.27, 0.25))])
    c = over(c, (0.61, 0.27, 0.20), edge(u - (0.2 + 0.05 * np.sin(v * 9))) * 0.9)
    c = over(c, (0.38, 0.14, 0.12), edge(u - (0.2 + 0.05 * np.sin(v * 9))) * (np.sin(u * 75 + v * 6) > 0.2) * 0.7)
    cloth = ramp(v / 0.34, [(0, (0.72, 0.68, 0.62)), (1, (0.94, 0.90, 0.82))])
    fold = np.sin(u * 21 + 6 * v) + np.sin(u * 9 - 14 * v)
    c = np.where((v < 0.34 + 0.01 * np.sin(u * 8))[..., None], over(cloth, (0.58, 0.60, 0.66), (fold - 0.5) * 0.7), c)
    c = over(c, (0.38, 0.36, 0.38), edge(np.hypot((u - 0.58) / 2.7, v - 0.17) - 0.085) * 0.55)

    def ball(c, x, y, r, dark, mid, light):
        d = np.hypot(u - x, (v - y) * 0.82)
        shade = np.clip(0.62 + ((u - x) * -0.55 + (v - y) * 0.75) / r * 0.6, 0, 1)
        col = ramp(shade, [(0, dark), (0.5, mid), (0.88, light), (1, (1, 0.97, 0.9))])
        a = edge(d - r)[..., None]
        return c * (1 - a) + col * a

    # A blue jug with flowers.
    jx, wide = u - 0.35, np.interp(v, [0.16, 0.2, 0.3, 0.42, 0.5, 0.54], [0.055, 0.08, 0.105, 0.08, 0.045, 0.055])
    for x, y, r, dark, mid, light in ((0.27, 0.74, 0.075, (0.62, 0.42, 0.12), (0.92, 0.70, 0.22), (1.0, 0.9, 0.55)), (0.43, 0.8, 0.08, (0.55, 0.16, 0.14), (0.86, 0.36, 0.28), (0.98, 0.68, 0.55)), (0.37, 0.66, 0.07, (0.62, 0.58, 0.55), (0.92, 0.88, 0.82), (1, 1, 0.96)), (0.52, 0.68, 0.055, (0.62, 0.42, 0.12), (0.92, 0.70, 0.22), (1.0, 0.9, 0.55)), (0.2, 0.63, 0.05, (0.62, 0.58, 0.55), (0.92, 0.88, 0.82), (1, 1, 0.96))):
        stem = np.abs(u - (0.35 + (x - 0.35) * np.clip((v - 0.5) / max(y - 0.5, 0.01), 0, 1))) - 0.006
        c = over(c, (0.22, 0.34, 0.16), edge(stem) * (v > 0.5) * (v < y))
        c = over(c, (0.30, 0.43, 0.20), edge(np.hypot((u - x - 0.06) / 1.8, v - y + 0.09) - 0.022))
        petals = r * (1 + 0.16 * np.sin(np.arctan2(v - y, u - x) * 7))
        c = ball(c, x, y, petals, dark, mid, light)
        c = over(c, (0.35, 0.22, 0.12), edge(np.hypot(u - x, (v - y) * 0.82) - r * 0.22))
    inside = edge(np.maximum(np.abs(jx) - wide, np.maximum(0.16 - v, v - 0.54)))
    jug = ramp(0.5 - jx / 0.2 + 0.1 * np.sin(v * 20), [(0, (0.09, 0.15, 0.28)), (0.55, (0.22, 0.39, 0.62)), (0.85, (0.55, 0.70, 0.84)), (1, (0.92, 0.96, 0.98))])
    c = c * (1 - inside[..., None]) + jug * inside[..., None]
    handle = np.abs(np.hypot((u - 0.45) / 0.75, v - 0.4) - 0.09) - 0.014
    c = over(c, (0.15, 0.27, 0.46), edge(handle) * (u > 0.43))
    c = ball(c, 0.63, 0.23, 0.082, (0.45, 0.10, 0.08), (0.80, 0.22, 0.15), (0.96, 0.58, 0.40))
    c = ball(c, 0.78, 0.21, 0.075, (0.60, 0.32, 0.06), (0.94, 0.60, 0.16), (1.0, 0.82, 0.45))
    c = ball(c, 0.7, 0.13, 0.07, (0.34, 0.40, 0.10), (0.66, 0.72, 0.25), (0.90, 0.92, 0.58))
    return over(c, (0.25, 0.16, 0.1), edge(np.abs(u - 0.632 - (v - 0.3) * 0.3) - 0.004) * (v > 0.29) * (v < 0.36))


def shapes(u, v):
    c = ramp(v + 0.2 * np.sin(u * 3), [(0, (0.93, 0.87, 0.74)), (1, (0.97, 0.94, 0.87))])
    ink = (0.13, 0.14, 0.18)
    c = over(c, (0.20, 0.40, 0.62), edge(np.hypot(u - 0.3, (v - 0.62) * 0.82) - 0.21))
    c = over(c, (0.93, 0.72, 0.24), edge(np.hypot(u - 0.3, (v - 0.62) * 0.82) - 0.13))
    c = over(c, (0.80, 0.27, 0.20), edge(np.hypot(u - 0.33, (v - 0.6) * 0.82) - 0.06))
    c = over(c, (0.82, 0.31, 0.23), edge(np.maximum(np.maximum(0.12 - v, v - 0.12 - (u - 0.42) * 1.3), v - 0.12 + (u - 0.95) * 1.5)))
    c = over(c, (0.32, 0.55, 0.47), edge(np.maximum(np.abs(u - 0.74 - (v - 0.7) * 0.3) - 0.07, np.abs(v - 0.72) - 0.18)))
    c = over(c, (0.94, 0.73, 0.55), edge(np.maximum(np.hypot(u - 0.62, (v - 0.3) * 0.82) - 0.13, 0.3 - v)))
    c = over(c, (0.27, 0.26, 0.42), edge(np.maximum(np.abs((u - 0.2) + (v - 0.2) * 0.4) - 0.09, np.abs(v - 0.2) - 0.08)))
    for a, b, k in ((0.10, 0.95, 0.0), (0.42, 0.30, 0.9), (0.86, 0.15, -0.6)):
        c = over(c, ink, edge(np.abs(v - (a + (u - 0.5) * (b if k == 0 else k))) - 0.006) * (u > 0.08) * (u < 0.94))
    for x, y, r in ((0.55, 0.85, 0.022), (0.9, 0.42, 0.03), (0.12, 0.36, 0.018), (0.48, 0.44, 0.014)):
        c = over(c, ink, edge(np.hypot(u - x, (v - y) * 0.82) - r))
    grid = (np.abs(((u - 0.8) * 22) % 1 - 0.5) < 0.12) | (np.abs(((v - 0.12) * 18) % 1 - 0.5) < 0.12)
    return over(c, ink, grid * edge(np.maximum(np.abs(u - 0.86) - 0.07, np.abs(v - 0.16) - 0.08)) * 0.85)


def storm(x, y):
    """A small ship on a green, breaking sea under a torn sky."""
    n = cloudy(x * 2.2 + 0.8 * y, y * 3.4, 5)
    c = ramp(n * 0.9 + (y - 0.45) * 0.25, [(0.1, (0.10, 0.12, 0.14)), (0.42, (0.24, 0.27, 0.28)), (0.62, (0.48, 0.47, 0.40)), (0.85, (0.86, 0.78, 0.58))])
    c = over(c, (0.95, 0.86, 0.62), np.exp(-(((x - 0.93) / 0.2) ** 2 + ((y - 0.72) / 0.13) ** 2)) * (0.35 + 0.6 * n))
    c = over(c, (0.16, 0.19, 0.21), (cloudy(x * 14 + y * 5, y * 1.2, 9) - 0.5) * 2.0 * np.exp(-((x - 0.3) / 0.2) ** 2) * edge(0.38 - y, 0.1))
    for k, (base, amp, dark, light) in enumerate(((0.45, 0.03, (0.13, 0.20, 0.21), (0.36, 0.45, 0.41)), (0.36, 0.06, (0.08, 0.17, 0.18), (0.32, 0.48, 0.42)))):
        top = base + amp * np.sin(x * (9 - 2 * k) + k * 2.0) + amp * 0.5 * np.sin(x * 17 + k)
        c = np.where((y < top)[..., None], ramp((y - top + 0.22) / 0.22 + 0.5 * (cloudy(x * 6, y * 16, 21 + k) - 0.5), [(0, dark), (0.7, light), (1, light)]), c)
        c = over(c, (0.88, 0.90, 0.84), edge(np.abs(y - top + 0.006) - 0.007) * (cloudy(x * 16, y * 16, 31 + k) > 0.45))
        if k == 0:
            tilt = lambda a, b: (0.76 + a * 0.93 + b * 0.36, 0.44 - a * 0.36 + b * 0.93)
            c = over(c, (0.09, 0.06, 0.05), edge(shape(x, y, [tilt(*p) for p in ((-0.13, 0.045), (-0.1, -0.02), (0.08, -0.02), (0.13, 0.055), (0.06, 0.025), (-0.08, 0.02))], False)))
            for a, h in ((-0.055, 0.22), (0.025, 0.27)):
                c = over(c, (0.10, 0.07, 0.06), edge(stroke(x, y, [tilt(a, 0), tilt(a, h)], 0.004)))
                for b0, b1, w in ((0.06, 0.13, 0.05), (0.145, 0.2, 0.038)):
                    c = over(c, (0.83, 0.75, 0.58), edge(shape(x, y, [tilt(a - w, b0), tilt(a + w, b0), tilt(a + w * 0.8, b1), tilt(a - w * 0.8, b1)], False)))
                    c = over(c, (0.52, 0.45, 0.36), edge(shape(x, y, [tilt(a - w, b0), tilt(a - w * 0.1, b0), tilt(a - w * 0.3, b1), tilt(a - w * 0.8, b1)], False)) * 0.8)
    # The wave in front, curling over from the left.
    wave = shape(x, y, [(-0.1, -0.1), (-0.1, 0.5), (0.1, 0.63), (0.27, 0.64), (0.4, 0.55), (0.42, 0.45), (0.35, 0.51), (0.28, 0.49), (0.27, 0.36), (0.4, 0.22), (0.7, 0.17), (1.05, 0.23), (1.4, 0.2), (1.4, -0.1)])
    body = ramp((y - 0.05) / 0.55 + 0.4 * (cloudy(x * 5 + y * 7, y * 9 - x * 8, 41) - 0.5), [(0, (0.04, 0.10, 0.12)), (0.45, (0.10, 0.28, 0.27)), (0.75, (0.30, 0.54, 0.45)), (1, (0.62, 0.76, 0.60))])
    a = edge(wave)[..., None]
    c = c * (1 - a) + body * a
    foam = cloudy(x * 20, y * 20, 51)
    c = over(c, (0.95, 0.95, 0.89), (edge(np.abs(wave) - 0.03, 0.03) * (foam + 0.35) * 1.5 - 0.35) * (y > 0.13))
    c = over(c, (0.93, 0.94, 0.88), (foam - 0.60) * 5 * edge(disc(x, y, 0.42, 0.44, 0.1), 0.08))
    return over(c, (0.80, 0.86, 0.79), (np.sin(x * 30 + 9 * cloudy(x * 4, y * 9, 61) + y * 45) - 0.72) * 2.2 * edge(wave) * (y < 0.45))


def night_street(x, y):
    """A wet street after rain: lamps, lit windows, a tram, somebody under an umbrella."""
    mid = 0.40
    c = ramp((y - 0.4) / 0.6, [(0, (0.34, 0.30, 0.48)), (0.4, (0.15, 0.18, 0.40)), (1, (0.05, 0.08, 0.22))])

    def town(c, x, y):
        for side, seed in ((-1, 3), (1, 7)):
            d = (x - mid) * side
            wall = 0.40 + np.clip(d - 0.06, 0, 1) * 1.75 + 0.03 * np.floor(d * 9 % 2)
            on = (d > 0.06) & (y < wall)
            c = np.where(on[..., None], ramp(d * 2.4 + 0.2 * np.floor(d * 9 % 2), [(0, (0.20, 0.17, 0.34)), (0.5, (0.12, 0.11, 0.24)), (1, (0.05, 0.05, 0.13))]), c)
            depth = np.log(np.clip(d, 0.05, 1) / 0.05) * 4.2
            row = (y - 0.36) / (0.09 + np.clip(d, 0, 1) * 0.42) * 3
            lit = np.sin(np.floor(depth) * 12.9 + np.floor(row) * 78.2 + seed) * 43758.5 % 1 > 0.42
            pane = (np.abs(depth % 1 - 0.5) < 0.27) & (np.abs(row % 1 - 0.5) < 0.3) & on & (row > 0.6) & (y < wall - 0.03)
            c = over(c, (1.0, 0.76, 0.33), pane * lit * 0.95)
            c = over(c, (0.20, 0.25, 0.44), pane * ~lit * 0.8)
            c = over(c, (1.0, 0.55, 0.26) if side > 0 else (0.36, 0.80, 0.78), on * (np.abs(y - 0.34 - d * 0.06) < 0.02 + d * 0.05) * 0.85)
        for px, h, s in ((0.13, 0.66, 1.0), (0.66, 0.66, 1.0), (0.27, 0.5, 0.5), (0.53, 0.5, 0.5)):
            c = over(c, (0.03, 0.03, 0.08), edge(np.abs(x - px) - 0.006 * s) * (y < h) * (y > 0.27))
            r = np.hypot(x - px, y - h)
            c = over(c, (1.0, 0.70, 0.32), np.exp(-(r / (0.09 * s)) ** 2) * 0.75)
            c = over(c, (1.0, 0.97, 0.80), edge(r - 0.022 * s))
        return c

    c = town(c, x, y)
    # The tram far down the street.
    c = over(c, (0.72, 0.18, 0.14), edge(box(x, y, 0.35, 0.29, 0.45, 0.43)))
    c = over(c, (1.0, 0.90, 0.60), edge(box(x, y, 0.36, 0.36, 0.44, 0.405)))
    c = over(c, (1.0, 0.97, 0.80), edge(disc(x, y, 0.4, 0.315, 0.013)))
    # The street mirrors it all, broken up.
    ry = 0.56 - y + 0.016 * np.sin(y * 120 + 4 * np.sin(x * 20))
    glass = town(ramp(ry * 0 + 0.1, [(0, (0.10, 0.10, 0.22)), (1, (0.10, 0.10, 0.22))]), x + 0.012 * np.sin(y * 150 + x * 9), 0.28 + (ry - 0.28) * 0.75)
    street = over(glass * 0.8, (0.08, 0.08, 0.18), 0.25 + 0.35 * (cloudy(x * 5, y * 40, 5) > 0.55))
    street = over(street, (1.0, 0.68, 0.32), np.exp(-((x - 0.4) / 0.035) ** 2) * (np.sin(y * 130) > -0.2) * 0.7)
    c = np.where((y < 0.28)[..., None], street, c)
    ink = (0.04, 0.03, 0.08)
    c = over(c, (0.05, 0.05, 0.10), edge(disc(x, y, 0.27, 0.065, 0.05, 0.3)) * 0.7)
    c = over(c, ink, edge(shape(x, y, [(0.235, 0.24), (0.225, 0.13), (0.24, 0.07), (0.255, 0.12), (0.275, 0.07), (0.29, 0.07), (0.305, 0.15), (0.298, 0.24), (0.268, 0.275)])))
    c = over(c, ink, edge(disc(x, y, 0.268, 0.29, 0.02)))
    c = over(c, (0.86, 0.20, 0.18), edge(np.maximum(disc(x, y, 0.272, 0.29, 0.105, 0.75), 0.3 - y + 0.012 * np.abs(np.sin((x - 0.272) * 60)))))
    return over(c, (0.99, 0.55, 0.40), edge(np.maximum(disc(x, y, 0.272, 0.29, 0.105, 0.75), 0.3 - y)) * (x > 0.29) * 0.5)


def village(x, y):
    """Snow on a village at dusk, its windows lit, smoke from the chimneys."""
    c = ramp((y - 0.5) / 0.5, [(0, (0.98, 0.76, 0.66)), (0.4, (0.76, 0.66, 0.78)), (1, (0.40, 0.46, 0.70))])
    hill = 0.60 + 0.07 * np.sin(x * 3.2 + 0.6) + 0.02 * np.sin(x * 11)
    c = over(c, (0.63, 0.67, 0.83), edge(y - hill))
    firs = hill - 0.03 + 0.035 * np.abs((x * 21) % 1 * 2 - 1)
    c = over(c, (0.26, 0.33, 0.48), edge(y - firs) * edge(hill - 0.05 - y, 0.02) * (np.sin(x * 5 + 2) > -0.3))
    c = over(c, (0.83, 0.86, 0.95), edge(y - 0.50 - 0.02 * np.sin(x * 6)))
    # The church.
    c = over(c, (0.80, 0.72, 0.68), edge(box(x, y, 0.59, 0.4, 0.71, 0.70)))
    c = over(c, (0.50, 0.42, 0.50), edge(box(x, y, 0.59, 0.4, 0.615, 0.70)))
    c = over(c, (0.22, 0.20, 0.36), edge(shape(x, y, [(0.575, 0.695), (0.725, 0.695), (0.65, 0.95)], False)))
    c = over(c, (1.0, 0.80, 0.36), edge(box(x, y, 0.632, 0.585, 0.668, 0.655)))
    houses = ((0.12, 0.40, 0.17, 0.12, (0.62, 0.30, 0.24)), (0.38, 0.44, 0.15, 0.10, (0.72, 0.52, 0.32)), (0.86, 0.43, 0.17, 0.11, (0.36, 0.42, 0.50)), (1.10, 0.38, 0.19, 0.13, (0.66, 0.34, 0.25)), (0.60, 0.30, 0.22, 0.14, (0.55, 0.26, 0.22)), (0.24, 0.22, 0.24, 0.15, (0.42, 0.34, 0.32)))
    for hx, hy, w, h, wall in houses:
        c = over(c, (0.93, 0.92, 0.96), np.exp(-(((x - hx - w * 0.75) / 0.03) ** 2 + ((y - hy - h * 2.6 - 0.08) / 0.09) ** 2)) * 0.75)
        c = over(c, (0.30, 0.20, 0.22), edge(box(x, y, hx + w * 0.68, hy + h, hx + w * 0.80, hy + h * 1.95)))
        c = over(c, wall, edge(box(x, y, hx, hy, hx + w, hy + h)))
        c = over(c, np.asarray(wall) * 0.6, edge(box(x, y, hx, hy, hx + w * 0.12, hy + h)))
        c = over(c, (0.98, 0.98, 1.0), edge(shape(x, y, [(hx - 0.02, hy + h - 0.008), (hx + w + 0.02, hy + h - 0.008), (hx + w * 0.82, hy + h * 1.8), (hx + w * 0.18, hy + h * 1.8)], False)))
        c = over(c, (0.68, 0.73, 0.90), edge(shape(x, y, [(hx - 0.02, hy + h - 0.008), (hx + w * 0.3, hy + h - 0.008), (hx + w * 0.32, hy + h * 1.8), (hx + w * 0.18, hy + h * 1.8)], False)) * 0.8)
        for k in (0.24, 0.52, 0.78):
            c = over(c, (1.0, 0.78, 0.30), edge(box(x, y, hx + w * k - 0.013, hy + h * 0.38, hx + w * k + 0.013, hy + h * 0.78)))
    snow = 0.24 + 0.05 * np.sin(x * 4.0 + 1.2)
    c = np.where((y < snow - 0.02)[..., None], ramp((snow - y) / 0.25, [(0, (0.98, 0.95, 0.96)), (0.5, (0.80, 0.84, 0.95)), (1, (0.62, 0.68, 0.87))]), c)
    path = np.abs(x - 0.62 - 0.25 * np.sin(y * 9)) - 0.03 - (0.24 - y) * 0.22
    c = over(c, (0.60, 0.62, 0.80), edge(path, 0.02) * (y < snow - 0.02) * 0.75)
    trunk = stroke(x, y, [(1.16, 0.03), (1.15, 0.3), (1.17, 0.56), (1.13, 0.8)], [0.02, 0.013, 0.008, 0.002])
    for pts in ([(1.155, 0.38), (1.08, 0.52), (1.06, 0.66)], [(1.165, 0.45), (1.23, 0.58), (1.25, 0.74)], [(1.16, 0.56), (1.09, 0.68), (1.09, 0.78)], [(1.17, 0.54), (1.21, 0.68), (1.19, 0.8)]):
        trunk = np.minimum(trunk, stroke(x, y, pts, [0.008, 0.002]))
    c = over(c, (0.20, 0.17, 0.26), edge(trunk))
    return over(c, (1, 1, 1), (np.hypot((x * 26) % 1 - 0.5, (y * 26) % 1 - 0.5) < 0.13) * (grain(np.floor(x * 26) + 0.0, np.floor(y * 26) + 0.0, 3) > 0.66) * 0.9)


def sitter(x, y):
    """Somebody out of an old family's hall: a dark coat, a white collar, light from the left."""
    c = ramp(np.hypot(x - 0.2, y - 0.72) * 1.1 + 0.3 * (cloudy(x * 3, y * 3, 3) - 0.5), [(0, (0.36, 0.26, 0.15)), (0.5, (0.17, 0.12, 0.08)), (1, (0.06, 0.05, 0.04))])
    c = over(c, (0.07, 0.05, 0.05), edge(shape(x, y, [(0.02, -0.1), (0.04, 0.2), (0.15, 0.34), (0.3, 0.41), (0.47, 0.41), (0.62, 0.33), (0.73, 0.19), (0.76, -0.1)])))
    c = over(c, (0.36, 0.11, 0.09), edge(shape(x, y, [(0.06, -0.1), (0.08, 0.18), (0.17, 0.3), (0.27, 0.36), (0.25, 0.18), (0.24, -0.1)])) * (0.55 + 0.45 * np.sin(x * 60 + y * 14)) * 0.8)
    hair = (0.17, 0.09, 0.05)
    c = over(c, hair, edge(shape(x, y, [(0.22, 0.52), (0.2, 0.68), (0.25, 0.83), (0.38, 0.89), (0.52, 0.83), (0.565, 0.68), (0.55, 0.5), (0.5, 0.42), (0.28, 0.42)])))
    face = [(0.275, 0.68), (0.285, 0.76), (0.37, 0.80), (0.455, 0.76), (0.48, 0.67), (0.47, 0.57), (0.425, 0.49), (0.372, 0.465), (0.315, 0.50), (0.28, 0.58)]
    neck = shape(x, y, [(0.33, 0.52), (0.33, 0.38), (0.38, 0.34), (0.45, 0.38), (0.45, 0.53)])
    c = over(c, (0.55, 0.35, 0.22), edge(neck))
    f = shape(x, y, face)
    lit = 0.83 - (x - 0.30) * 2.15 + (y - 0.6) * 0.25 + np.clip(-f, 0, 0.05) * 3.0
    skin = ramp(lit, [(0, (0.28, 0.14, 0.09)), (0.4, (0.60, 0.36, 0.23)), (0.7, (0.86, 0.62, 0.44)), (1, (0.98, 0.84, 0.66))])
    a = edge(f)[..., None]
    c = c * (1 - a) + skin * a
    c = over(c, (0.80, 0.36, 0.26), edge(disc(x, y, 0.315, 0.585, 0.03), 0.03) * 0.4)
    for ex, k in ((0.327, 1.0), (0.425, 0.75)):
        c = over(c, (0.30, 0.16, 0.10), edge(disc(x, y, ex, 0.658, 0.036, 0.62), 0.03) * 0.34)
        c = over(c, (0.90 * k, 0.86 * k, 0.78 * k), edge(disc(x, y, ex, 0.652, 0.023, 0.48)))
        c = over(c, (0.10, 0.07, 0.05), edge(disc(x, y, ex + 0.002, 0.653, 0.0115)))
        c = over(c, (1, 1, 0.95), edge(disc(x, y, ex - 0.003, 0.658, 0.0034)))
        c = over(c, (0.16, 0.08, 0.05), edge(stroke(x, y, [(ex - 0.027, 0.655), (ex, 0.668), (ex + 0.027, 0.656)], 0.003)))
        c = over(c, hair, edge(stroke(x, y, [(ex - 0.034, 0.692), (ex - 0.004, 0.702), (ex + 0.034, 0.694)], [0.002, 0.004, 0.002]), 0.009) * 0.65)
    c = over(c, (0.38, 0.19, 0.12), edge(stroke(x, y, [(0.383, 0.66), (0.392, 0.61), (0.40, 0.582), (0.38, 0.573)], [0.002, 0.005, 0.007, 0.004]), 0.014) * 0.55)
    c = over(c, (1.0, 0.90, 0.76), edge(stroke(x, y, [(0.367, 0.66), (0.368, 0.595)], 0.004), 0.008) * 0.7)
    c = over(c, (0.62, 0.20, 0.16), edge(shape(x, y, [(0.337, 0.532), (0.363, 0.541), (0.375, 0.537), (0.39, 0.541), (0.415, 0.531), (0.378, 0.516)])))
    c = over(c, (0.30, 0.08, 0.07), edge(stroke(x, y, [(0.333, 0.537), (0.352, 0.531), (0.376, 0.530), (0.40, 0.531), (0.419, 0.537)], 0.0016)) * 0.8)
    c = over(c, hair, edge(shape(x, y, [(0.26, 0.6), (0.255, 0.74), (0.32, 0.83), (0.44, 0.83), (0.51, 0.74), (0.5, 0.56), (0.468, 0.65), (0.45, 0.74), (0.36, 0.785), (0.29, 0.73)])))
    c = over(c, (0.42, 0.25, 0.13), edge(shape(x, y, [(0.26, 0.6), (0.255, 0.74), (0.32, 0.83), (0.44, 0.83), (0.36, 0.785), (0.29, 0.73)])) * (np.sin(x * 160 + y * 90) > 0.1) * 0.7)
    collar = shape(x, y, [(0.2, 0.36), (0.29, 0.425), (0.375, 0.365), (0.47, 0.425), (0.56, 0.355), (0.5, 0.27), (0.375, 0.24), (0.26, 0.27)])
    a = edge(collar)[..., None]
    c = c * (1 - a) + ramp(0.95 - (x - 0.2) * 1.4 + 0.14 * np.sin(np.arctan2(y - 0.42, x - 0.375) * 26), [(0, (0.38, 0.35, 0.30)), (0.5, (0.74, 0.70, 0.62)), (1, (0.99, 0.97, 0.90))]) * a
    return over(c, (0.86, 0.68, 0.30), edge(disc(x, y, 0.375, 0.222, 0.016)))


def cat(x, y):
    """A black cat on a window sill, a yellow moon behind; flat colour."""
    c = np.broadcast_to(np.array((0.93, 0.42, 0.26)), x.shape + (3,)).copy()
    c = over(c, (0.98, 0.80, 0.33), edge(disc(x, y, 0.56, 0.60, 0.34)))
    c = over(c, (0.12, 0.36, 0.42), edge(y - 0.17))
    c = over(c, (0.08, 0.26, 0.33), edge(y - 0.055))
    ink, light = (0.07, 0.07, 0.12), (0.20, 0.20, 0.32)
    tail = stroke(x, y, [(0.6, 0.2), (0.78, 0.2), (0.86, 0.3), (0.80, 0.42), (0.87, 0.5)], [0.045, 0.04, 0.034, 0.03, 0.022])
    body = shape(x, y, [(0.28, 0.16), (0.27, 0.34), (0.34, 0.5), (0.36, 0.6), (0.54, 0.6), (0.6, 0.48), (0.68, 0.34), (0.68, 0.16)])
    head = shape(x, y, [(0.255, 0.70), (0.29, 0.80), (0.43, 0.815), (0.57, 0.80), (0.605, 0.70), (0.56, 0.585), (0.43, 0.545), (0.30, 0.585)])
    ears = np.minimum(shape(x, y, [(0.265, 0.73), (0.27, 0.93), (0.41, 0.805)], False), shape(x, y, [(0.595, 0.73), (0.59, 0.93), (0.45, 0.805)], False))
    c = over(c, ink, edge(np.minimum(np.minimum(tail, body), np.minimum(head, ears))))
    c = over(c, (0.90, 0.48, 0.45), edge(np.minimum(shape(x, y, [(0.29, 0.78), (0.293, 0.88), (0.36, 0.815)], False), shape(x, y, [(0.57, 0.78), (0.567, 0.88), (0.50, 0.815)], False))))
    c = over(c, light, edge(stroke(x, y, [(0.41, 0.18), (0.42, 0.32), (0.40, 0.42)], 0.005)))
    c = over(c, light, edge(stroke(x, y, [(0.62, 0.2), (0.55, 0.26), (0.54, 0.36)], 0.005)))
    for ex in (0.355, 0.505):
        c = over(c, (0.72, 0.90, 0.40), edge(disc(x, y, ex, 0.695, 0.044, 0.82)))
        c = over(c, ink, edge(disc(x, y, ex, 0.695, 0.013, 2.4)))
        c = over(c, (1, 1, 1), edge(disc(x, y, ex + 0.012, 0.712, 0.008)))
    c = over(c, (0.95, 0.52, 0.50), edge(shape(x, y, [(0.412, 0.645), (0.448, 0.645), (0.43, 0.622)], False)))
    for s in (-1, 1):
        for dy in (-0.022, 0.0, 0.022):
            c = over(c, (0.96, 0.92, 0.84), edge(stroke(x, y, [(0.43 + s * 0.06, 0.62 + dy * 0.4), (0.43 + s * 0.23, 0.625 + dy * 1.8)], 0.0028)))
    c = over(c, ink, edge(np.minimum(disc(x, y, 0.36, 0.165, 0.05, 0.5), disc(x, y, 0.47, 0.165, 0.05, 0.5))))
    # A plant in a pot.
    c = over(c, (0.97, 0.93, 0.84), edge(shape(x, y, [(0.085, 0.31), (0.225, 0.31), (0.2, 0.17), (0.11, 0.17)], False)))
    c = over(c, (0.16, 0.47, 0.52), edge(np.abs(y - 0.25) - 0.012) * edge(np.abs(x - 0.155) - 0.057))
    for bx, by in ((0.02, 0.5), (0.09, 0.6), (0.17, 0.63), (0.25, 0.55), (0.28, 0.44)):
        c = over(c, (0.10, 0.42, 0.36), edge(stroke(x, y, [(0.155, 0.31), ((0.155 + bx) / 2 + 0.01, (0.31 + by) / 2 + 0.04), (bx, by)], [0.004, 0.026, 0.002])))
    return c


def horse(x, y):
    """A horse at a gallop, in a few strokes of ink on paper."""
    paper = np.array((0.95, 0.92, 0.84))
    c = np.broadcast_to(paper, x.shape + (3,)) * (0.97 + 0.05 * cloudy(x * 9, y * 9, 2))[..., None]
    c = over(c, (0.62, 0.62, 0.62), edge(shape(x, y, [(-0.1, 0.08), (0.2, 0.17), (0.6, 0.13), (1.0, 0.19), (1.4, 0.12), (1.4, 0.05), (0.7, 0.05), (-0.1, 0.03)]), 0.03) * (cloudy(x * 3, y * 26, 4) - 0.25) * 1.3)
    ink = (0.09, 0.09, 0.11)
    dry = cloudy(x * 7 - y * 3, y * 40 + x * 9, 6)
    body = shape(x, y, [(0.33, 0.52), (0.37, 0.61), (0.47, 0.635), (0.60, 0.60), (0.72, 0.625), (0.80, 0.70), (0.88, 0.80), (0.945, 0.845), (0.985, 0.80), (1.055, 0.725), (1.07, 0.69), (1.035, 0.675), (0.97, 0.705), (0.915, 0.70), (0.90, 0.60), (0.87, 0.50), (0.80, 0.44), (0.66, 0.435), (0.52, 0.455), (0.42, 0.42), (0.35, 0.45)])
    legs = [([(0.85, 0.50), (0.98, 0.47), (1.05, 0.38), (1.15, 0.37)], [0.05, 0.026, 0.014, 0.012]), ([(0.80, 0.47), (0.88, 0.36), (0.80, 0.27), (0.86, 0.22)], [0.045, 0.024, 0.013, 0.012]), ([(0.40, 0.49), (0.32, 0.38), (0.21, 0.35), (0.12, 0.25)], [0.065, 0.030, 0.015, 0.011]), ([(0.44, 0.48), (0.45, 0.34), (0.34, 0.27), (0.29, 0.17)], [0.06, 0.028, 0.014, 0.011])]
    d = body
    for pts, w in legs:
        d = np.minimum(d, stroke(x, y, pts, w))
    tone = 0.45 + 0.5 * dry + np.clip((0.56 - y) * 2.2, -0.3, 0.4)
    c = over(c, ink, edge(d, 0.006) * np.clip(tone, 0.22, 1))
    c = over(c, ink, edge(np.abs(d + 0.004) - 0.005) * (0.35 + 0.65 * (dry > 0.42)))
    for i in range(9):
        t = i / 8
        a = (0.945 - 0.21 * t, 0.835 - 0.20 * t)
        c = over(c, ink, edge(stroke(x, y, [a, (a[0] - 0.08, a[1] + 0.07 - 0.02 * t), (a[0] - 0.19 - 0.03 * (i % 3), a[1] + 0.055 + 0.018 * (i % 2))], [0.011, 0.008, 0.001])) * (0.55 + 0.45 * (dry > 0.4)))
    for i in range(7):
        c = over(c, ink, edge(stroke(x, y, [(0.345, 0.555), (0.22, 0.62 + 0.012 * i), (0.10 - 0.008 * i, 0.56 + 0.028 * i), (0.02, 0.60 + 0.022 * i)], [0.012, 0.012, 0.006, 0.001])) * (0.5 + 0.5 * (dry > 0.45)))
    c = over(c, ink, edge(shape(x, y, [(0.94, 0.84), (0.945, 0.895), (0.97, 0.845)], False)))
    c = over(c, paper, edge(disc(x, y, 0.985, 0.77, 0.007)))
    for sx, sy, r in ((0.08, 0.17, 0.012), (0.2, 0.13, 0.008), (0.05, 0.22, 0.006), (0.33, 0.11, 0.01), (0.7, 0.2, 0.007), (0.93, 0.18, 0.009)):
        c = over(c, ink, edge(disc(x, y, sx, sy, r)) * 0.7)
    return over(c, (0.78, 0.17, 0.12), edge(box(x, y, 1.17, 0.12, 1.225, 0.20)) * (cloudy(x * 40, y * 40, 8) > 0.28))


def lemons(x, y):
    """Lemons in a blue bowl on a checked table."""
    c = ramp(y + 0.15 * np.sin(x * 3), [(0.4, (0.16, 0.44, 0.47)), (1, (0.34, 0.63, 0.60))])
    row = (0.42 - y) / (0.25 + (0.42 - y) * 0.6)
    check = (np.floor((x - 0.5) / (0.35 + (0.42 - y) * 0.9) * 5) + np.floor(row * 6)) % 2
    c = np.where((y < 0.42)[..., None], np.where(check[..., None] > 0, (0.96, 0.93, 0.88), (0.86, 0.42, 0.36)), c)
    c = over(c, (0.35, 0.22, 0.34), edge(disc(x, y, 0.56, 0.13, 0.30, 0.22), 0.03) * 0.55)

    def lemon(c, cx, cy, r, a, green=0.0):
        X, Y = (x - cx) * np.cos(a) + (y - cy) * np.sin(a), -(x - cx) * np.sin(a) + (y - cy) * np.cos(a)
        d = np.minimum(np.hypot(X / 1.22, Y) - r, np.hypot((X - r * 1.22) / 1.3, Y) - r * 0.22)
        lit = 0.62 + (-(x - cx) * 0.6 + (y - cy) * 0.8) / r * 0.45
        col = ramp(lit, [(0, (0.70, 0.42, 0.08)), (0.45, (0.96, 0.74, 0.12)), (0.8, (1.0, 0.90, 0.32)), (1, (1.0, 0.98, 0.75))]) * (1 - green * np.array((0.35, 0.1, 0.2)))
        m = edge(d)[..., None]
        return c * (1 - m) + col * m

    for l in ((0.36, 0.56, 0.095, 0.5), (0.62, 0.57, 0.10, -0.5), (0.49, 0.67, 0.10, 0.15), (0.50, 0.53, 0.10, 1.0), (0.27, 0.50, 0.07, 1.8), (0.74, 0.50, 0.075, 1.4)):
        c = lemon(c, *l)
    for lx, ly, a in ((0.42, 0.79, 0.7), (0.60, 0.78, -0.5)):
        X, Y = (x - lx) * np.cos(a) + (y - ly) * np.sin(a), -(x - lx) * np.sin(a) + (y - ly) * np.cos(a)
        c = over(c, (0.12, 0.38, 0.20), edge(np.abs(Y) - 0.036 * np.clip(1 - (X / 0.095) ** 2, 0, 1)) * (np.abs(X) < 0.095))
        c = over(c, (0.44, 0.66, 0.30), edge(np.abs(Y - 0.012) - 0.007) * (np.abs(X) < 0.07))
    bowl = shape(x, y, [(0.16, 0.50), (0.19, 0.36), (0.30, 0.22), (0.42, 0.165), (0.60, 0.165), (0.71, 0.22), (0.82, 0.36), (0.85, 0.50), (0.68, 0.455), (0.50, 0.44), (0.33, 0.455)])
    a = edge(bowl)[..., None]
    c = c * (1 - a) + ramp(1.0 - x + 0.1 * np.sin(y * 30), [(0.1, (0.06, 0.12, 0.38)), (0.5, (0.15, 0.32, 0.70)), (0.8, (0.45, 0.62, 0.90)), (1, (0.85, 0.92, 1.0))]) * a
    c = over(c, (0.94, 0.95, 0.98), edge(np.abs(y - 0.33 - 0.10 * ((x - 0.5) / 0.35) ** 2) - 0.012) * edge(bowl))
    c = lemon(c, 0.86, 0.17, 0.085, 0.25)
    # One cut open.
    c = over(c, (0.98, 0.84, 0.20), edge(disc(x, y, 0.15, 0.135, 0.092)))
    c = over(c, (1.0, 0.98, 0.86), edge(disc(x, y, 0.15, 0.135, 0.082)))
    ang = np.arctan2(y - 0.135, x - 0.15)
    return over(c, (0.99, 0.88, 0.38), edge(disc(x, y, 0.15, 0.135, 0.070)) * (np.abs((ang / (2 * np.pi) * 9) % 1 - 0.5) < 0.42) * (np.hypot(x - 0.15, y - 0.135) > 0.012))


def sunflowers(x, y):
    """A field of sunflowers to the horizon, under a hot sky."""
    c = ramp((y - 0.58) / 0.42, [(0, (0.98, 0.90, 0.66)), (0.35, (0.55, 0.78, 0.86)), (1, (0.16, 0.45, 0.76))])
    c = over(c, (1, 0.98, 0.94), (cloudy(x * 3.5, y * 7, 7) - 0.56) * 6 * (y > 0.68))
    c = over(c, (0.45, 0.52, 0.66), edge(y - 0.62 - 0.035 * np.sin(x * 4 + 1)))
    c = over(c, (0.27, 0.44, 0.27), edge(y - 0.595 - 0.012 * np.sin(x * 40)))
    c = over(c, (0.90, 0.85, 0.78), edge(box(x, y, 0.95, 0.58, 1.05, 0.645)))
    c = over(c, (0.80, 0.34, 0.22), edge(shape(x, y, [(0.935, 0.64), (1.065, 0.64), (1.03, 0.69), (0.97, 0.69)], False)))
    c = np.where((y < 0.585)[..., None], ramp((0.585 - y) / 0.585, [(0, (0.85, 0.66, 0.16)), (0.25, (0.45, 0.50, 0.14)), (1, (0.09, 0.22, 0.09))]), c)
    rng = np.random.default_rng(5)
    rows = 0.575 - 0.56 * (np.linspace(0, 1, 11) ** 1.7)
    for k, base in enumerate(rows):
        r = 0.010 + (0.585 - base) ** 1.25 * 0.24
        n = int(1.5 / (r * 2.3)) + 1
        for i in range(n):
            cx, cy = (i + 0.5 * (k % 2) + rng.uniform(-0.2, 0.2)) * r * 2.3 - 0.05, base + rng.uniform(-0.2, 0.2) * r
            near = (np.abs(x - cx) < r * 1.5) & (np.abs(y - cy) < r * 1.9)
            if not near.any():
                continue
            j, l = np.nonzero(near)
            s = (slice(j.min(), j.max() + 1), slice(l.min(), l.max() + 1))
            X, Y, part = x[s] - cx, y[s] - cy, c[s]
            if r > 0.03:
                part = over(part, (0.20, 0.42, 0.14), edge(np.abs(X) - r * 0.09) * (Y < 0))
                part = over(part, (0.28, 0.52, 0.18), edge(np.hypot((np.abs(X) - r * 0.65) / 1.6, Y + r * 1.15) - r * 0.36))
            ang, q = np.arctan2(Y, X), np.hypot(X, Y / 0.92)
            petal = r * (0.80 + 0.26 * np.abs(np.sin(ang * 7 + k)))
            part = over(part, (0.90, 0.52, 0.06), edge(q - petal))
            part = over(part, (1.0, 0.80, 0.10), edge(q - petal * 0.92) * (np.abs(np.sin(ang * 7 + k)) > 0.3))
            part = over(part, (0.24, 0.12, 0.05), edge(q - r * 0.42))
            c[s] = over(part, (0.52, 0.28, 0.08), edge(q - r * 0.22))
    return c


def birches(x, y):
    """A birch wood in autumn, in watercolour."""
    paper = (0.97, 0.95, 0.90)
    c = np.broadcast_to(np.array(paper), x.shape + (3,)).copy()
    wet = cloudy(x * 4, y * 4, 3)
    c = over(c, (0.72, 0.84, 0.90), (y - 0.62 + wet * 0.3) * 1.6)
    for seed, col, k in ((11, (0.95, 0.76, 0.26), 3.4), (17, (0.90, 0.52, 0.20), 4.6), (23, (0.66, 0.70, 0.32), 4.0)):
        c = over(c, col, (cloudy(x * k, y * k, seed) - 0.50) * 5.5 * edge(0.30 - y, 0.12) * 0.8)
    c = over(c, (0.45, 0.36, 0.50), edge(y - 0.33 - 0.03 * np.sin(x * 9), 0.05) * (0.25 + 0.5 * wet) * edge(0.1 - y, 0.1))
    c = over(c, (0.86, 0.50, 0.18), edge(y - 0.24 - 0.03 * np.sin(x * 7 + 1), 0.03) * (0.4 + 0.6 * cloudy(x * 14, y * 26, 6)))
    for i, (tx, w, far) in enumerate(((0.06, 0.012, 1), (0.30, 0.013, 1), (0.47, 0.011, 1), (0.70, 0.012, 1), (0.16, 0.030, 0), (0.40, 0.037, 0), (0.61, 0.027, 0))):
        lean = 0.03 * np.sin(i * 2.3)
        foot = 0.24 if far else 0.12 + 0.03 * (i % 2)
        d = np.abs(x - tx - lean * y - 0.006 * np.sin(y * 9 + i)) - w * (1.15 - 0.4 * y)
        on = edge(np.maximum(d, foot - y))
        c = over(c, paper if not far else (0.90, 0.88, 0.86), on)
        side = (x - tx - lean * y) / w
        c = over(c, (0.60, 0.62, 0.74), on * np.clip(side * 0.9 + 0.15, 0, 0.75))
        marks = (cloudy(x * 14 + i * 5, y * 38, 30 + i) > 0.60) & (np.abs(side) < 1.2)
        c = over(c, (0.16, 0.14, 0.18), on * marks * (0.5 if far else 0.9))
        if not far:
            c = over(c, (0.20, 0.17, 0.20), edge(np.abs(d) - 0.0022) * (y > foot) * 0.75)
            for by, s in ((0.62 + 0.05 * i % 0.2, 1), (0.74, -1), (0.86, 1)):
                bx = tx + lean * by
                c = over(c, (0.24, 0.20, 0.24), edge(stroke(x, y, [(bx, by), (bx + s * 0.06, by + 0.07), (bx + s * 0.10, by + 0.16)], [0.006, 0.004, 0.001])))
    rng = np.random.default_rng(12)
    for k in range(230):
        lx, ly, r, a = rng.uniform(0, 0.77), rng.uniform(0.02, 1), rng.uniform(0.006, 0.013), rng.uniform(0, 3.1)
        if 0.26 < ly < 0.5 + 0.12 * np.sin(lx * 11):
            continue
        X, Y = (x - lx) * np.cos(a) + (y - ly) * np.sin(a), -(x - lx) * np.sin(a) + (y - ly) * np.cos(a)
        c = over(c, ((0.93, 0.62, 0.14), (0.83, 0.34, 0.13), (0.98, 0.80, 0.30))[k % 3], edge(np.hypot(X, Y / 0.55) - r) * 0.85)
    return c


def harbour(x, y):
    """Boats and gabled houses at a quay, in flat colour."""
    c = np.broadcast_to(np.array((0.98, 0.86, 0.72)), x.shape + (3,)).copy()
    c = over(c, (0.98, 0.95, 0.88), edge(disc(x, y, 1.06, 0.84, 0.085)))
    c = over(c, (0.94, 0.74, 0.60), edge(shape(x, y, [(-0.1, 0.5), (0.2, 0.72), (0.55, 0.66), (0.9, 0.74), (1.4, 0.6), (1.4, 0.4), (-0.1, 0.4)])))
    walls = ((0.88, 0.32, 0.25), (0.98, 0.93, 0.83), (0.16, 0.42, 0.52), (0.96, 0.70, 0.26), (0.55, 0.24, 0.27), (0.36, 0.60, 0.55), (0.94, 0.55, 0.42))
    at = -0.02
    for i, col in enumerate(walls):
        w, h = (0.19, 0.17, 0.21, 0.17, 0.20, 0.18, 0.24)[i], (0.72, 0.65, 0.77, 0.68, 0.74, 0.64, 0.70)[i]
        dark = (0.14, 0.17, 0.27)
        c = over(c, col, edge(box(x, y, at, 0.4, at + w, h)))
        c = over(c, dark, edge(shape(x, y, [(at - 0.004, h), (at + w + 0.004, h), (at + w / 2, h + 0.115)], False)))
        for r in range(3):
            for k in (0.27, 0.73):
                pane = box(x, y, at + w * k - 0.02, h - 0.075 - r * 0.092, at + w * k + 0.02, h - 0.02 - r * 0.092)
                c = over(c, (0.98, 0.93, 0.83) if i not in (1, 3) else dark, edge(pane) * (h - 0.075 - r * 0.092 > 0.43))
        at += w
    c = over(c, (0.30, 0.26, 0.32), edge(box(x, y, -1, 0.385, 2, 0.43)))
    sea = (0.13, 0.46, 0.55)
    c = over(c, sea, edge(y - 0.385))
    c = over(c, (0.42, 0.70, 0.70), edge(y - 0.385) * (np.sin(y * 95 + 1.3 * np.sin(x * 7)) > 0.72) * (grain(x * 5, np.floor(y * 15), 4) > 0.42))
    for bx, by, s, hull, sail in ((0.28, 0.20, 1.0, (0.88, 0.32, 0.25), (0.99, 0.95, 0.86)), (0.86, 0.24, 0.8, (0.98, 0.93, 0.83), (0.96, 0.70, 0.26)), (1.08, 0.09, 1.0, (0.14, 0.17, 0.27), (0.94, 0.42, 0.30))):
        X, Y = (x - bx) / s, (y - by) / s
        c = over(c, (0.08, 0.32, 0.41), edge(disc(X, Y, 0, -0.045, 0.16, 0.13)))
        c = over(c, hull, edge(shape(X, Y, [(-0.17, 0.045), (0.18, 0.055), (0.12, -0.04), (-0.12, -0.04)], False)))
        c = over(c, (0.14, 0.17, 0.27) if hull[0] > 0.2 else (0.98, 0.93, 0.83), edge(shape(X, Y, [(-0.17, 0.045), (0.18, 0.055), (0.172, 0.035), (-0.16, 0.026)], False)))
        c = over(c, (0.14, 0.17, 0.27), edge(box(X, Y, -0.008, 0.04, 0.004, 0.42)))
        c = over(c, sail, edge(shape(X, Y, [(0.014, 0.08), (0.15, 0.08), (0.014, 0.40)], False)))
        c = over(c, np.asarray(sail) * 0.86, edge(shape(X, Y, [(-0.018, 0.08), (-0.115, 0.08), (-0.018, 0.34)], False)))
    for gx, gy in ((0.52, 0.86), (0.62, 0.90), (0.75, 0.84)):
        c = over(c, (0.14, 0.17, 0.27), edge(stroke(x, y, [(gx - 0.03, gy + 0.012), (gx - 0.012, gy + 0.016), (gx, gy), (gx + 0.012, gy + 0.016), (gx + 0.03, gy + 0.012)], 0.003)))
    return c


def balloon(x, y):
    """A striped balloon over folded hills, in flat colour."""
    c = np.broadcast_to(np.array((0.55, 0.82, 0.86)), x.shape + (3,)).copy()
    c = over(c, (0.98, 0.92, 0.74), edge(disc(x, y, 0.70, 0.30, 0.24)))
    for cx, cy, s in ((0.10, 0.86, 1.0), (0.68, 0.74, 0.8), (0.06, 0.46, 0.7)):
        for dx, r in ((-0.07, 0.035), (-0.02, 0.05), (0.045, 0.04), (0.09, 0.025)):
            c = over(c, (0.99, 0.98, 0.94), edge(np.maximum(disc(x, y, cx + dx * s, cy, r * s), cy - 0.012 - y)))
    X, Y = x - 0.385, y - 0.66
    wide = np.interp(Y, [-0.30, -0.26, -0.18, -0.08, 0.0, 0.08, 0.16, 0.21, 0.235], [0.035, 0.05, 0.125, 0.205, 0.235, 0.225, 0.165, 0.085, 0.0])
    inside = np.maximum(np.abs(X) - wide, np.maximum(-0.30 - Y, Y - 0.235))
    lobe = np.arcsin(np.clip(X / np.maximum(wide, 1e-3), -1, 1)) / np.pi * 8
    stripes = np.array(((0.90, 0.28, 0.24), (0.99, 0.94, 0.82), (0.98, 0.72, 0.22), (0.14, 0.30, 0.46)))
    m = edge(inside)[..., None]
    c = c * (1 - m) + stripes[np.floor(lobe + 4).astype(int) % 4] * m
    band = np.abs(Y + 0.02) < 0.035
    zig = np.abs(Y + 0.02) < 0.028 * np.abs((lobe * 2) % 1 * 2 - 1) + 0.004
    c = over(c, (0.14, 0.30, 0.46), edge(inside) * band)
    c = over(c, (0.99, 0.94, 0.82), edge(inside) * zig)
    for s in (-1, 1):
        c = over(c, (0.25, 0.20, 0.25), edge(stroke(x, y, [(0.385 + s * 0.034, 0.36), (0.385 + s * 0.026, 0.30)], 0.002)))
    c = over(c, (0.62, 0.36, 0.18), edge(box(x, y, 0.353, 0.25, 0.417, 0.305)))
    c = over(c, (0.40, 0.22, 0.13), edge(box(x, y, 0.349, 0.294, 0.421, 0.307)))
    hills = ((0.24, 0.05, 5, 0.4, (0.40, 0.62, 0.58)), (0.18, 0.05, 6, 2.2, (0.24, 0.50, 0.44)), (0.10, 0.04, 7, 4.2, (0.95, 0.64, 0.28)), (0.045, 0.03, 8, 1.0, (0.14, 0.32, 0.36)))
    for base, amp, k, ph, col in hills:
        top = base + amp * np.sin(x * k + ph)
        c = over(c, col, edge(y - top))
    for tx in (0.08, 0.13, 0.62, 0.68, 0.73):
        c = over(c, (0.09, 0.24, 0.27), edge(shape(x, y, [(tx - 0.02, 0.06), (tx + 0.02, 0.06), (tx, 0.18)], False)))
    return c


def ribbons(x, y):
    """Broad ribbons of colour swinging through one another, and a few loose discs."""
    c = ramp(y + 0.25 * x, [(0, (0.10, 0.13, 0.30)), (1, (0.17, 0.24, 0.45))])
    bands = (
        ([(-0.1, 0.18), (0.25, 0.30), (0.45, 0.62), (0.75, 0.80), (1.1, 0.70)], 0.105, (0.96, 0.45, 0.30)),
        ([(-0.1, 0.86), (0.2, 0.80), (0.42, 0.46), (0.70, 0.22), (1.1, 0.26)], 0.085, (0.98, 0.78, 0.36)),
        ([(0.18, 1.1), (0.30, 0.72), (0.22, 0.38), (0.40, 0.10), (0.62, -0.1)], 0.055, (0.45, 0.78, 0.74)),
        ([(0.70, 1.1), (0.62, 0.74), (0.86, 0.46), (0.80, 0.18), (0.92, -0.1)], 0.045, (0.95, 0.90, 0.80)),
    )
    for pts, wide, col in bands:
        d = stroke(x, y, pts, wide)
        c = over(c, (0.05, 0.06, 0.16), edge(stroke(x + 0.014, y + 0.018, pts, wide), 0.02) * 0.45)
        c = over(c, np.asarray(col), edge(d))
        c = over(c, np.asarray(col) * 0.72, edge(d) * (np.sin((d + wide) * 190) > 0.55) * 0.55)
    for cx, cy, r, col in ((0.80, 0.90, 0.052, (0.98, 0.78, 0.36)), (0.12, 0.52, 0.066, (0.96, 0.45, 0.30)), (0.55, 0.36, 0.038, (0.95, 0.90, 0.80)), (0.13, 0.07, 0.034, (0.45, 0.78, 0.74)), (0.93, 0.58, 0.028, (0.96, 0.45, 0.30))):
        c = over(c, col, edge(disc(x, y, cx, cy, r)))
    return c


def heron(x, y):
    """A heron among reeds, a red sun: ink and one colour."""
    paper = np.array((0.93, 0.90, 0.82))
    c = np.broadcast_to(paper, x.shape + (3,)) * (0.97 + 0.05 * cloudy(x * 8, y * 8, 3))[..., None]
    c = over(c, (0.83, 0.24, 0.16), edge(disc(x, y, 0.56, 0.75, 0.125)) * (0.82 + 0.25 * cloudy(x * 6, y * 20, 4)))
    c = over(c, (0.66, 0.68, 0.70), (cloudy(x * 2, y * 16, 5) - 0.42) * 2.2 * edge(np.abs(y - 0.13) - 0.07, 0.06))
    ink, dry = (0.10, 0.11, 0.14), cloudy(x * 16 + y * 5, y * 16 - x * 8, 7)
    body = shape(x, y, [(0.13, 0.36), (0.21, 0.45), (0.33, 0.50), (0.42, 0.47), (0.44, 0.41), (0.37, 0.35), (0.25, 0.33)])
    c = over(c, (0.40, 0.44, 0.50), edge(body, 0.008) * (0.55 + 0.5 * dry))
    c = over(c, ink, edge(shape(x, y, [(0.11, 0.33), (0.2, 0.42), (0.32, 0.44), (0.29, 0.37), (0.2, 0.34)])) * (0.55 + 0.45 * (dry > 0.45)))
    neck = [(0.41, 0.45), (0.48, 0.52), (0.43, 0.60), (0.38, 0.68), (0.43, 0.76), (0.475, 0.765)]
    c = over(c, ink, edge(stroke(x, y, neck, [0.034, 0.024, 0.019, 0.017, 0.02, 0.022]) - 0.003))
    c = over(c, paper, edge(stroke(x, y, neck, [0.030, 0.019, 0.014, 0.012, 0.015, 0.018])))
    c = over(c, ink, edge(stroke(x, y, [(0.485, 0.772), (0.56, 0.755), (0.645, 0.73)], [0.012, 0.007, 0.001])))
    c = over(c, ink, edge(stroke(x, y, [(0.49, 0.782), (0.42, 0.80), (0.33, 0.77)], [0.007, 0.007, 0.001])))
    c = over(c, ink, edge(disc(x, y, 0.482, 0.77, 0.0055)))
    for pts in ([(0.33, 0.34), (0.345, 0.22), (0.335, 0.09)], [(0.27, 0.34), (0.29, 0.24), (0.36, 0.22), (0.33, 0.27)]):
        c = over(c, ink, edge(stroke(x, y, pts, [0.008, 0.005, 0.005])))
    c = over(c, ink, edge(stroke(x, y, [(0.30, 0.088), (0.335, 0.093), (0.39, 0.086)], 0.004)))
    rng = np.random.default_rng(8)
    for i in range(15):
        rx = rng.uniform(0.0, 0.16) if i % 3 else rng.uniform(0.69, 0.76)
        h, lean = rng.uniform(0.3, 0.72), rng.uniform(-0.06, 0.13)
        c = over(c, ink, edge(stroke(x, y, [(rx, 0.02), (rx + lean * 0.3, h * 0.6), (rx + lean, h)], [0.0055, 0.004, 0.0008])) * rng.uniform(0.45, 1.0))
        if i % 4 == 0:
            c = over(c, ink, edge(stroke(x, y, [(rx + lean, h), (rx + lean * 1.12, h + 0.07)], 0.0105)))
    return over(c, (0.80, 0.20, 0.14), edge(box(x, y, 0.66, 0.08, 0.70, 0.145)))


# ---------------------------------------------------------------- laid down

def scene(paint, kind, old=False):
    """The scene as it should look, a cell of the sheet, worked out finer and averaged; top row first."""
    n = CELL * FINE
    u, v = np.meshgrid((np.arange(n) + 0.5) / n, 1 - (np.arange(n) + 0.5) / n)
    c = np.clip(paint(u, v) if old else paint(u * ASPECT[kind], v), 0, 1)
    return c.reshape(CELL, FINE, CELL, FINE, 3).mean((1, 3))


def dabbed(want, seed, passes, ground=0.4):
    """The scene laid down in dabs, each along the way its place is painted."""
    W = H = CELL
    tone = want.mean(-1)
    for _ in range(6):
        tone = (tone + np.roll(tone, 1, 0) + np.roll(tone, -1, 0) + np.roll(tone, 1, 1) + np.roll(tone, -1, 1)) / 5
    gy, gx = np.gradient(tone)
    rng = np.random.default_rng(seed)
    out = want * (1 - ground) + want.mean((0, 1)) * ground
    for count, long, wide, stray in passes:
        for px, py, bend, shift in zip(rng.integers(0, W, count), rng.integers(0, H, count), rng.normal(0, 0.25, count), rng.normal(0, stray, (count, 3))):
            # Along the edge it is painting, or a slow sweep where nothing is near.
            g = np.hypot(gx[py, px], gy[py, px])
            a = (np.arctan2(gx[py, px], -gy[py, px]) if g > 0.004 else 0.25 * np.sin(px * 0.05 + seed)) + bend
            r = int(long) + 1
            y0, y1, x0, x1 = max(0, py - r), min(H, py + r + 1), max(0, px - r), min(W, px + r + 1)
            Y, X = np.mgrid[y0 - py:y1 - py, x0 - px:x1 - px]
            c, s = np.cos(a), np.sin(a)
            along, across = X * c + Y * s, -X * s + Y * c
            k = np.clip((1 - (along / long) ** 2 - (across / wide) ** 2) * 2.4, 0, 1) * (0.82 + 0.18 * np.sin(across * 3.1 + px))
            out[y0:y1, x0:x1] += (np.clip(want[py, px] + shift.mean() + shift * 0.35, 0, 1) - out[y0:y1, x0:x1]) * k[..., None]
    return out


def oil(want, seed):
    return dabbed(want, seed, ((700, 15, 5.5, 0.07), (2600, 8, 2.8, 0.05), (8000, 4.0, 1.3, 0.03)))


def master(want, seed):
    """Fine dabs, a dark varnish, the light kept for where it matters."""
    c = dabbed(want, seed, ((1500, 8, 3.0, 0.03), (9000, 3.0, 1.1, 0.015)), 0.15) * 0.4 + want * 0.6
    u, v = np.meshgrid(np.linspace(-1, 1, CELL), np.linspace(-1, 1, CELL))
    return c * (1 - 0.38 * np.clip(u * u * 0.6 + v * v * 0.5, 0, 1))[..., None] * np.array((1.02, 0.97, 0.86))


def flat(want, seed):
    return want


def wash(want, seed):
    """On paper: the pigment gathers at a wash's edge and settles in the paper's grain."""
    tone = want.mean(-1)
    soft = tone
    for _ in range(3):
        soft = (soft + np.roll(soft, 1, 0) + np.roll(soft, -1, 0) + np.roll(soft, 1, 1) + np.roll(soft, -1, 1)) / 5
    u, v = np.meshgrid(np.arange(CELL) / CELL, np.arange(CELL) / CELL)
    return np.clip(want - np.clip(soft - tone, 0, 0.2)[..., None] * 0.5 - ((grain(u * 128, v * 128, seed) - 0.5) * 0.07 * (1.1 - tone))[..., None], 0, 1)


def broad(want, seed):
    return dabbed(want, seed, ((900, 26, 4.5, 0.05), (1800, 13, 2.2, 0.03)), 0.0) * 0.6 + want * 0.4


STYLES = {"oil": oil, "master": master, "flat": flat, "wash": wash, "abstract": broad}
PICTURES = [
    ("lake", lake, "oil", "wide"), ("night street", night_street, "oil", "tall"), ("cat", cat, "flat", "square"), ("storm", storm, "master", "wide"),
    ("heron", heron, "wash", "tall"), ("sunflowers", sunflowers, "oil", "wide"), ("ribbons", ribbons, "abstract", "square"), ("sitter", sitter, "master", "tall"),
    ("harbour", harbour, "flat", "wide"), ("birches", birches, "wash", "tall"), ("lemons", lemons, "oil", "square"), ("village", village, "oil", "wide"),
    ("balloon", balloon, "flat", "tall"), ("horse", horse, "wash", "wide"), ("jug", still_life, "master", "wide"), ("shapes", shapes, "abstract", "wide"),
]


# In the office's shade a dark picture would be a black square across the room: these are lifted, the darks most.
LIFTED = {"night street": 0.72, "storm": 0.74, "sitter": 0.66, "jug": 0.88}


def pictures():
    """The sheet of finished pictures, 1024 px each way."""
    made = [STYLES[style](scene(paint, kind, paint in (lake, still_life, shapes)), 200 + i) for i, (_, paint, style, kind) in enumerate(PICTURES)]
    made = [np.clip(m, 0, 1) ** LIFTED.get(PICTURES[i][0], 1) for i, m in enumerate(made)]
    return np.concatenate([np.concatenate(made[r * 4:r * 4 + 4], 1) for r in range(4)], 0)
