# The four pictures the office's painters work on (scripts/blender/craft_paint.py), each 256 x 208 px side by side: a lake
# under mountains, a boat at sundown, a still life, and shapes in colour. A scene gives the colour at a point; thousands of
# brush dabs then lay it down, broad ones first and finer over them, each along the way its place is painted. The shader
# (src/ui/world/crafts/batch.ts) shows them unfinished: charcoal, broad dabs, finer ones, the picture.
import numpy as np

W, H = 256, 208


def ramp(t, stops):
    t = np.clip(t, 0, 1)
    xs = [s[0] for s in stops]
    return np.stack([np.interp(t, xs, [s[1][c] for s in stops]) for c in range(3)], -1)


def over(c, colour, a):
    a = np.clip(a, 0, 1)[..., None]
    return c * (1 - a) + np.asarray(colour) * a


def edge(d, soft=0.006):
    """1 inside (d < 0), 0 outside."""
    return np.clip(0.5 - d / (2 * soft), 0, 1)


def ridge(u, seed, base, high, rough):
    rng = np.random.default_rng(seed)
    y = np.full_like(u, base)
    for i in range(6):
        y += high * 0.5 ** i * rough ** i * np.abs(((u * 1.3 * 1.9 ** i + rng.random()) % 1.0) * 2 - 1) - high * 0.25 * 0.5 ** i * rough ** i
    return y


def lake(u, v):
    c = ramp((v - 0.45) / 0.55, [(0, (0.98, 0.85, 0.68)), (0.35, (0.86, 0.84, 0.82)), (1, (0.36, 0.58, 0.80))])
    cloud = np.sin(u * 7 + 1.5 * np.sin(v * 18)) * np.sin(v * 26 + u * 3)
    c = over(c, (0.99, 0.96, 0.92), (cloud - 0.35) * 1.6 * (v > 0.68))
    for seed, base, high, lit, shade in ((3, 0.64, 0.24, (0.82, 0.83, 0.88), (0.45, 0.52, 0.68)), (8, 0.53, 0.15, (0.52, 0.60, 0.58), (0.28, 0.38, 0.46))):
        top = ridge(u, seed, base, high, 0.95)
        slope = np.gradient(top, axis=1)
        c = over(c, shade, edge(v - top))
        c = over(c, lit, edge(v - top) * (slope > 0) * 0.9)
        if seed == 3:
            c = over(c, (0.98, 0.97, 0.96), edge(v - top) * edge((top - 0.085 - 0.03 * np.sin(u * 60)) - v) * (0.4 + 0.6 * (slope > 0)))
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


def sundown(u, v):
    c = ramp((v - 0.42) / 0.58, [(0, (0.99, 0.80, 0.42)), (0.25, (0.97, 0.56, 0.36)), (0.6, (0.72, 0.38, 0.47)), (1, (0.27, 0.27, 0.48))])
    band = np.sin(v * 34 + 2.2 * np.sin(u * 5 + 1)) + 0.4 * np.sin(u * 13 + v * 8)
    c = over(c, (0.45, 0.27, 0.42), (band - 0.75) * 1.6 * (v > 0.55))
    c = over(c, (1.0, 0.72, 0.5), (band - 1.05) * 2.5 * (v > 0.5))
    sun = np.hypot(u - 0.34, (v - 0.5) * 0.82)
    c = over(c, (1.0, 0.86, 0.5), np.exp(-(sun / 0.17) ** 2) * 0.7)
    c = over(c, (1.0, 0.97, 0.82), edge(sun - 0.062))
    sea = ramp((0.42 - v) / 0.42, [(0, (0.86, 0.55, 0.42)), (0.25, (0.46, 0.36, 0.48)), (1, (0.09, 0.17, 0.30))])
    wave = np.sin(v * v * 420 + 4 * np.sin(u * 6 + v * 9))
    sea = over(sea, (0.62, 0.52, 0.60), (wave - 0.55) * 1.3)
    sea = over(sea, (1.0, 0.83, 0.50), (wave > -0.1) * np.exp(-((u - 0.34) / (0.05 + 0.16 * (0.42 - v))) ** 2) * 0.95)
    c = np.where((v < 0.42)[..., None], sea, c)
    c = over(c, (0.27, 0.24, 0.36), edge(v - (0.42 + 0.05 * np.exp(-((u - 0.98) / 0.14) ** 2) + 0.02 * np.exp(-((u - 0.8) / 0.08) ** 2))) * (v > 0.418))
    x, y = u - 0.66, v - 0.31
    c = over(c, (0.20, 0.13, 0.13), edge(np.abs(x + 0.004) - 0.0045) * (y > 0) * (y < 0.37))
    c = over(c, (0.95, 0.87, 0.74), edge(np.maximum(np.maximum(0.008 - x, y - 0.35 + x * 2.35), 0.05 - y)))
    c = over(c, (0.79, 0.64, 0.57), edge(np.maximum(np.maximum(0.008 - x, y - 0.35 + x * 2.35), 0.05 - y)) * (x > 0.07) * 0.8)
    c = over(c, (0.86, 0.44, 0.30), edge(np.maximum(np.maximum(x + 0.012, y - 0.31 - x * 2.7), 0.055 - y)))
    hull = np.maximum(np.maximum(-y - 0.012, y - 0.035), np.abs(x - 0.01) - 0.10 - y * 1.1)
    c = over(c, (0.32, 0.16, 0.13), edge(hull))
    c = over(c, (0.93, 0.85, 0.72), edge(np.abs(y - 0.029) - 0.005) * edge(np.abs(x - 0.01) - 0.13))
    return over(c, (0.16, 0.13, 0.2), edge(np.hypot((u - 0.67) / 2.6, (v - 0.27) * 1.2) - 0.034) * 0.6)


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


def brushed(scene, seed):
    """The scene laid down in dabs: its colour, and how thick the paint stands."""
    x, y = np.meshgrid((np.arange(W) + 0.5) / W, 1 - (np.arange(H) + 0.5) / H)
    want = np.clip(scene(x, y), 0, 1)
    tone = want.mean(-1)
    for _ in range(6):
        tone = (tone + np.roll(tone, 1, 0) + np.roll(tone, -1, 0) + np.roll(tone, 1, 1) + np.roll(tone, -1, 1)) / 5
    gy, gx = np.gradient(tone)
    rng = np.random.default_rng(seed)
    out, thick = want * 0.6 + want.mean((0, 1)) * 0.4, np.zeros((H, W))
    for count, long, wide, stray in ((700, 15, 5.5, 0.07), (2600, 8, 2.8, 0.05), (7000, 4.2, 1.35, 0.03)):
        for px, py, bend, shift in zip(rng.integers(0, W, count), rng.integers(0, H, count), rng.normal(0, 0.25, count), rng.normal(0, stray, (count, 3))):
            # Along the edge it is painting, or a slow sweep where nothing is near.
            g = np.hypot(gx[py, px], gy[py, px])
            a = (np.arctan2(gx[py, px], -gy[py, px]) if g > 0.004 else 0.25 * np.sin(px * 0.05 + seed)) + bend
            r = int(long) + 1
            y0, y1, x0, x1 = max(0, py - r), min(H, py + r + 1), max(0, px - r), min(W, px + r + 1)
            Y, X = np.mgrid[y0 - py:y1 - py, x0 - px:x1 - px]
            c, s = np.cos(a), np.sin(a)
            along, across = X * c + Y * s, -X * s + Y * c
            d = (along / long) ** 2 + (across / wide) ** 2
            hair = 0.82 + 0.18 * np.sin(across * 3.1 + px)
            k = np.clip((1 - d) * 2.4, 0, 1) * hair
            out[y0:y1, x0:x1] += (np.clip(want[py, px] + shift.mean() + shift * 0.35, 0, 1) - out[y0:y1, x0:x1]) * k[..., None]
            thick[y0:y1, x0:x1] += (0.4 + 0.6 * hair * np.clip(1.3 - d, 0, 1) - thick[y0:y1, x0:x1]) * k
    return out, thick


def pictures():
    made = [brushed(scene, 200 + i) for i, scene in enumerate((lake, sundown, still_life, shapes))]
    return np.concatenate([c for c, _ in made], 1), np.concatenate([z for _, z in made], 1)
