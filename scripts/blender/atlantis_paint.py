# The stuffs Atlantis is made of (scripts/blender/atlantis.py): square pictures that repeat without a seam, each a
# colour and a height, painted by numpy from seeded noise. Nothing downloaded, no photographs. The shader lays the years
# over them (silt, growth, stains), so these are the stones as they were cut, chipped and faded.
import os

import bpy
import numpy as np

SIZE = 512
TAU = 2 * np.pi


def smooth(t, a=0.0, b=1.0):
    t = np.clip((np.asarray(t, dtype=float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


Y, X = np.mgrid[0:SIZE, 0:SIZE].astype(float) / SIZE


def noise(cells, seed, x=None, y=None, cells_y=None):
    """Smooth noise that repeats after the tile, 0 to 1; cells across it."""
    x, y = X if x is None else x, Y if y is None else y
    cy = cells_y or cells
    g = np.random.default_rng(seed).random((cy, cells))
    u, v = x * cells, y * cy
    i, j = np.floor(u).astype(int), np.floor(v).astype(int)
    f, k = smooth(u - i), smooth(v - j)
    a, b = g[j % cy, i % cells], g[j % cy, (i + 1) % cells]
    c, d = g[(j + 1) % cy, i % cells], g[(j + 1) % cy, (i + 1) % cells]
    return (a * (1 - f) + b * f) * (1 - k) + (c * (1 - f) + d * f) * k


def fbm(cells, seed, octaves=5, x=None, y=None, cells_y=None):
    out, amp, total = 0.0, 1.0, 0.0
    for o in range(octaves):
        out = out + amp * noise(cells * 2 ** o, seed + o * 101, x, y, cells_y * 2 ** o if cells_y else None)
        total += amp
        amp *= 0.55
    return out / total


def mix(a, b, t):
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    return a + (b - a) * np.asarray(t)[..., None]


def hexed(s):
    return np.array([int(s[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def cells_of(n, seed, jitter=0.85, x=None, y=None):
    """Worley cells that repeat: the nearest and second nearest distance (in cells) and the nearest's number."""
    x, y = X if x is None else x, Y if y is None else y
    rng = np.random.default_rng(seed)
    px, py = (rng.random((n, n)) - 0.5) * jitter + 0.5, (rng.random((n, n)) - 0.5) * jitter + 0.5
    u, v = x * n, y * n
    i, j = np.floor(u).astype(int), np.floor(v).astype(int)
    d1, d2, who = np.full(u.shape, 9.0), np.full(u.shape, 9.0), np.zeros(u.shape, int)
    for dj in range(-2, 3):
        for di in range(-2, 3):
            a, b = (i + di) % n, (j + dj) % n
            d = np.hypot(i + di + px[b, a] - u, j + dj + py[b, a] - v)
            near = d < d1
            d2 = np.where(near, d1, np.minimum(d2, d))
            who = np.where(near, b * n + a, who)
            d1 = np.minimum(d1, d)
    return d1, d2, who


def stone(seed, pale="#cfc4ab", dark="#9a8f7a", pits=0.6):
    """Shelly limestone: clouds, pits and bits of shell. Colour and height."""
    cloud, fine = fbm(5, seed, 6), fbm(28, seed + 3, 4)
    c = mix(hexed(dark), hexed(pale), np.clip(0.15 + cloud * 0.8 + (fine - 0.5) * 0.7, 0, 1))
    d1, _, who = cells_of(38, seed + 5)
    pick = np.random.default_rng(seed + 6).random(38 * 38)[who]
    wide = np.clip((pick - 0.8) / 0.2, 0, 1) ** 2 * 0.5 + 0.1
    pit = smooth(wide + (fine - 0.5) * 0.5 - d1, 0, 0.16) * (pick > 0.8) * smooth(cloud, 0.62, 0.42) * pits
    bit = smooth(0.26 - d1 + (fine - 0.5) * 0.3, 0, 0.08) * (pick < 0.05)
    c = c * (1 - 0.42 * pit)[..., None]
    c = mix(c, hexed("#e9e2d0"), bit * 0.6)
    return c, 0.5 + (cloud - 0.5) * 0.25 + (fine - 0.5) * 0.3 - pit * 0.35 + bit * 0.05


def courses(rows, blocks, seed, gap=0.008, offset=0.5, edge=0.035):
    """Coursed blocks: how far into a block (0 in the joint to 1), each block's number, and its own random value."""
    rng = np.random.default_rng(seed)
    wob = (fbm(9, seed + 50, 3) - 0.5) * 0.012
    v = (Y + wob) * rows
    row = np.floor(v).astype(int) % rows
    fy = v - np.floor(v)
    shift = np.array([(offset if r % 2 else 0) + (rng.random() - 0.5) * 0.3 for r in range(rows)])
    cuts = [np.sort((np.arange(blocks) + (rng.random(blocks) - 0.5) * 0.45) / blocks) for _ in range(rows)]
    x = (X + wob + shift[row] / blocks) % 1.0
    who, left, right = np.zeros(X.shape, int), np.zeros(X.shape), np.zeros(X.shape)
    for r in range(rows):
        m = row == r
        c = cuts[r]
        k = np.searchsorted(c, x[m], side="right")
        lo = np.where(k == 0, c[-1] - 1, c[(k - 1) % blocks])
        hi = np.where(k == blocks, c[0] + 1, c[k % blocks])
        who[m] = r * blocks + k % blocks
        left[m], right[m] = x[m] - lo, hi - x[m]
    d = np.minimum(np.minimum(left, right), np.minimum(fy, 1 - fy) / rows)
    chip = (fbm(22, seed + 60, 4) - 0.5) * 0.03
    inside = smooth(d + chip * 0.6, gap * 0.5, gap * 0.5 + edge * 0.5)
    return inside, who, np.random.default_rng(seed + 61).random(rows * blocks)[who]


# ------------------------------------------------------------------ the layers


def ashlar():
    c, h = stone(11)
    inside, who, own = courses(4, 3, 12)
    c = c * (0.8 + 0.32 * own)[..., None]
    c = mix(c, c * hexed("#e8d3b0") * 1.08, (own * 7 % 1) * 0.5)
    c = mix(hexed("#4d473c"), c, smooth(inside, 0, 0.55))
    return c, 0.15 + 0.62 * inside + (h - 0.5) * 0.35 + (own - 0.5) * 0.08


def rough():
    """Smaller, rougher field stones in mortar: the backs of houses, what shows where plaster fell."""
    d1, d2, who = cells_of(9, 21, 0.9, x=(X + (fbm(7, 22, 3) - 0.5) * 0.05) % 1, y=(Y * 1.0 + (fbm(7, 23, 3) - 0.5) * 0.05) % 1)
    inside = smooth(d2 - d1, 0.03, 0.3)
    own = np.random.default_rng(24).random(81)[who]
    c, h = stone(25, "#bdb299", "#7f7666")
    c = mix(hexed("#5b5447"), c * (0.72 + 0.45 * own)[..., None], smooth(inside, 0.05, 0.5))
    return c, 0.2 + 0.55 * inside + (h - 0.5) * 0.4


def plaster():
    """Limewash on the houses, faded and flaking: cream, with the stone showing through the holes."""
    flake = smooth(fbm(4, 31, 6), 0.615, 0.65)
    c = mix(hexed("#d8ccb2"), hexed("#b9ad93"), fbm(3, 32, 5))
    c = c * (0.9 + 0.2 * fbm(40, 33, 3))[..., None]
    web1, web2, _ = cells_of(5, 34, x=(X + (fbm(8, 35, 4) - 0.5) * 0.09) % 1, y=(Y + (fbm(8, 36, 4) - 0.5) * 0.09) % 1)
    crack = (1 - smooth(web2 - web1, 0, 0.022)) * smooth(fbm(3, 37, 3), 0.42, 0.6)
    under, uh = rough()
    c = mix(c * (1 - 0.5 * crack)[..., None], under * 0.85, flake)
    lip = smooth(fbm(4, 31, 6), 0.59, 0.615) * (1 - flake)
    c = c * (1 + 0.1 * lip)[..., None]
    return c, 0.62 + (fbm(18, 38, 4) - 0.5) * 0.12 - crack * 0.25 + lip * 0.05 - flake * (0.35 - (uh - 0.4) * 0.35)


def paving():
    d1, d2, who = cells_of(5, 41, 0.75, x=(X + (fbm(6, 42, 3) - 0.5) * 0.03) % 1, y=(Y + (fbm(6, 43, 3) - 0.5) * 0.03) % 1)
    inside = smooth(d2 - d1 + (fbm(30, 44, 3) - 0.5) * 0.08, 0.02, 0.14)
    own = np.random.default_rng(45).random(25)[who]
    c, h = stone(46, "#c6bba2", "#8f8571", pits=0.6)
    c = mix(hexed("#4f493e"), c * (0.78 + 0.34 * own)[..., None], inside)
    return c, 0.25 + 0.5 * inside + (h - 0.5) * 0.3 + (own - 0.5) * 0.14


def band(y0, y1):
    return smooth(Y, y0, y0 + 0.008) * (1 - smooth(Y, y1 - 0.008, y1))


def frieze():
    """Four carved bands, one over the other (v from the top): running waves, scallop shells, fish, plaited rope."""
    c, h = stone(51, "#d6ccb4", "#a79c86", pits=0.5)
    relief = np.zeros(X.shape)
    # Running waves: a row of spirals, each rolling into the next.
    n, yy = 4, (Y / 0.25)
    u = (X * n) % 1 - 0.5
    v = (yy - 0.5)
    r, a = np.hypot(u, v * 1.0), np.arctan2(v, u)
    spiral = np.cos(a + r * 21.0)
    wave = np.where(yy < 1, smooth(spiral, -0.1, 0.35) * (1 - smooth(r, 0.42, 0.47)), 0)
    relief = np.maximum(relief, wave)
    # Scallops: a fan in each of six arches.
    n, yy = 6, (Y - 0.25) / 0.25
    u, v = (X * n) % 1 - 0.5, 0.94 - yy
    r, a = np.hypot(u, v * 0.62), np.arctan2(u, v * 0.62 + 1e-6)
    fan = (0.55 + 0.45 * np.cos(a * 13)) * (1 - smooth(r, 0.43 + 0.02 * np.cos(a * 13), 0.47)) * smooth(r, 0.03, 0.3)
    relief = np.maximum(relief, np.where((yy > 0) & (yy < 1) & (v > 0), fan, 0))
    # Fish nose to tail.
    n, yy = 3, (Y - 0.5) / 0.25
    u, v = ((X * n) % 1 - 0.46) * 2.1, (yy - 0.5) * 2 * 0.86
    along = np.clip((u + 0.8) / 1.4, 0, 1)
    half = 0.5 * np.sin(np.pi * along ** 0.75) ** 0.8
    body = smooth(half - np.abs(v), 0, 0.1) * (u > -0.8) * (u < 0.6)
    scales = 0.72 + 0.28 * np.cos(u * 30 + np.cos(v * 24) * 1.4)
    tail = smooth(0.1 + (u - 0.52) * 0.9 - np.abs(np.abs(v) - (u - 0.52) * 0.7), 0, 0.08) * (u > 0.52) * (u < 0.92)
    eye = smooth(0.07 - np.hypot(u + 0.52, v + 0.08), 0, 0.02)
    fish = np.maximum(body * np.where(u < -0.36, 0.95, scales), tail * 0.8) - eye * 0.5
    relief = np.maximum(relief, np.where((yy > 0) & (yy < 1), fish, 0))
    # Rope.
    yy = (Y - 0.75) / 0.25
    v = yy - 0.5
    rope = 0
    for s in (0, 0.5):
        mid = 0.2 * np.sin((X * 5 + s) * TAU)
        over = np.cos((X * 5 + s) * TAU)
        rope = np.maximum(rope, smooth(0.17 - np.abs(v - mid), 0, 0.12) * (0.75 + 0.25 * over))
    relief = np.maximum(relief, np.where(yy > 0, rope, 0))
    edge = 0
    for k in range(5):
        d = np.abs(Y - k * 0.25)
        edge = np.maximum(edge, smooth(0.02 - d, 0, 0.006))
    relief = np.maximum(relief, edge)
    relief = relief * (0.86 + 0.2 * fbm(20, 52, 3)) * (1 - 0.6 * smooth(fbm(5, 53, 4), 0.58, 0.72))
    c = mix(c * 0.62, c, smooth(relief, 0.1, 0.6))
    # What is left of the blue it was painted with, in the ground.
    c = mix(c, hexed("#3f7481") * (0.8 + 0.4 * fbm(12, 54, 3))[..., None], (1 - smooth(relief, 0.05, 0.3)) * smooth(fbm(6, 55, 4), 0.42, 0.56) * 0.75)
    return c, 0.25 + relief * 0.6 + (h - 0.5) * 0.2


def bronze():
    """Cast bronze after an age under water: brown metal under green and pale blue crusts."""
    a, b = fbm(5, 61, 6), fbm(16, 62, 4)
    metal = mix(hexed("#5a3f22"), hexed("#8c6a35"), fbm(24, 63, 3))
    green = mix(hexed("#2f6b5c"), hexed("#79b5a0"), b)
    crust = smooth(a * 0.7 + b * 0.3, 0.4, 0.54)
    c = mix(metal, green, crust)
    spots = smooth(fbm(30, 64, 3), 0.62, 0.7)
    c = mix(c, hexed("#9fd0c0"), spots * crust * 0.6)
    return c, 0.45 + crust * 0.18 + (b - 0.5) * 0.3 + spots * 0.1


def scales():
    """Fish-scale roof tiles, glazed sea green and blue, many chipped to the clay."""
    rows, n = 8, 8
    best, tone, shade, lit = np.full(X.shape, -1.0), np.zeros(X.shape), np.zeros(X.shape), np.zeros(X.shape)
    own = np.random.default_rng(71).random((rows, n, 3))
    # Each tile hangs from its row's top edge and ends in a round lip over the row below (v down the picture is down the roof).
    for dr in (1, 0):
        v = Y * rows + dr
        row = np.floor(v).astype(int)
        fy = v - row + 0.0
        fy = fy + (1 - dr) * 0.0
        u = X * n + (row % 2) * 0.5
        col = np.floor(u).astype(int)
        fu = u - col - 0.5
        # dr 1: the tile of the row above, its lip reaching down into this one.
        y = fy + (0.0 if dr == 0 else 1.0) if False else fy
        lip = 0.62 * np.sqrt(np.clip(1 - (fu / 0.5) ** 2, 0, 1))
        if dr == 1:
            inside = fy < lip
            depth = 1.0 + fy
        else:
            inside = np.ones(X.shape, bool)
            depth = fy
        o = own[(row - dr) % rows if dr else row % rows, col % n]
        take = inside if dr == 1 else (best < 0)
        edge = (lip - fy) if dr == 1 else np.ones(X.shape)
        best = np.where(take, 1.0, best)
        tone = np.where(take, o[..., 0], tone)
        shade = np.where(take, depth, shade)
        lit = np.where(take, edge, lit)
    # The row above lies over this one: a step down at its lip.
    upper = shade >= 1.0
    c = mix(hexed("#1f5f66"), hexed("#4f9a8d"), tone)
    c = mix(c, hexed("#2c5a86"), smooth(tone * 7 % 1, 0.7, 0.9) * 0.7)
    chip = smooth(fbm(14, 73, 4) + (1 - smooth(lit, 0, 0.12)) * upper * 0.12, 0.6, 0.66)
    c = mix(c, hexed("#a8684a"), chip)
    c = c * (0.82 + 0.36 * fbm(10, 74, 4))[..., None]
    under = (1 - upper) * (1 - smooth(shade - 0.62 * np.sqrt(np.clip(1 - ((X * n + (np.floor(Y * rows) % 2 + 1) * 0.5) % 1 * 2 - 1) ** 2, 0, 1)), 0, 0.16))
    c = c * (1 - 0.6 * under)[..., None]
    h = np.where(upper, 0.72 - 0.05 * shade, 0.5 - 0.22 * shade * 0.3) - chip * 0.07 - under * 0.1
    return c, h + (fbm(24, 75, 3) - 0.5) * 0.06


def mosaic():
    """Small tiles in waves of blue, cream and red: floors and borders."""
    n = 56
    jitter = (fbm(8, 81, 3) - 0.5) * 0.006
    u, v = (X + jitter) * n, (Y + jitter) * n
    i, j = np.floor(u).astype(int) % n, np.floor(v).astype(int) % n
    fu, fv = u - np.floor(u), v - np.floor(v)
    rng = np.random.default_rng(82).random((n, n, 2))
    own, gone = rng[j, i, 0], rng[j, i, 1]
    cx, cy = (i + 0.5) / n, (j + 0.5) / n
    wave = np.sin(cx * TAU * 2) * 0.5 + cy * 8
    k = np.floor(wave).astype(int) % 4
    pal = np.array([hexed(s) for s in ("#d9cfb5", "#2d6d86", "#173f5c", "#a24a36")])
    c = pal[k] * (0.8 + 0.4 * own)[..., None]
    joint = smooth(np.minimum(np.minimum(fu, 1 - fu), np.minimum(fv, 1 - fv)), 0.03, 0.14)
    there = 1 - smooth(gone + (fbm(5, 83, 4) - 0.5) * 1.2, 0.93, 0.95)
    c = mix(hexed("#7b715f"), c, joint * there)
    return c, 0.3 + 0.35 * joint * there + (own - 0.5) * 0.08


def carved():
    """Smooth statue stone with faint chisel marks and rain-like streaks."""
    c, h = stone(91, "#d3cab5", "#b3a995", pits=0.12)
    marks = fbm(6, 92, 3, cells_y=60)
    c = c * (0.94 + 0.1 * marks)[..., None]
    return c, 0.5 + (h - 0.5) * 0.3 + (marks - 0.5) * 0.05


def painted():
    """Glazed tiles, a hand across: ochre, with a band of teal waves and a band of chevrons in faded red and teal between thin lines; dulled, crazed, whole tiles gone along the breaks."""
    n = 20
    i, j = np.floor(X * n).astype(int) % n, np.floor(Y * n).astype(int) % n
    fx, fy = X * n % 1, Y * n % 1
    rim = np.minimum(np.minimum(fx, 1 - fx), np.minimum(fy, 1 - fy))
    own = np.random.default_rng(101).random((n, n))[j, i]
    ochre, pale, teal, red = hexed("#b98d4a"), hexed("#cdb98c"), hexed("#3f7d78"), hexed("#a5674e")
    c = mix(ochre, pale, smooth(fbm(4, 102, 4), 0.3, 0.8) * 0.5)
    # The waves, rolling over each other.
    w = (Y - 0.28) / 0.13
    crest = 0.42 * np.sin(X * TAU * 5) + 0.18 * np.sin(X * TAU * 10 + 0.9)
    c = mix(c, teal, smooth(1 - np.abs(w), 0, 0.03))
    c = mix(c, pale, smooth(0.16 - np.abs(w - crest), 0, 0.06) * (np.abs(w) < 0.95))
    c = mix(c, hexed("#2f5f63"), smooth(crest - 0.22 - w, 0, 0.06) * (np.abs(w) < 1))
    # The chevrons.
    k = (Y - 0.74) / 0.11
    zig = np.abs((X * 10) % 1 - 0.5) * 2
    c = mix(c, red, smooth(1 - np.abs(k), 0, 0.03))
    c = mix(c, pale, smooth(0.14 - np.abs(k - zig * 1.1 + 0.55), 0, 0.05) * (np.abs(k) < 0.95))
    c = mix(c, teal, smooth(zig * 1.1 - 0.95 - k, 0, 0.05) * (np.abs(k) < 1))
    for y in (0.115, 0.445, 0.59, 0.89):
        c = mix(c, teal if y in (0.115, 0.445) else red, smooth(0.011 - np.abs(Y - y), 0, 0.004))
    c = c * (0.8 + 0.3 * own)[..., None] * (0.9 + 0.2 * fbm(26, 104, 3))[..., None]
    c = mix(c, hexed("#b9ae94"), 0.16 + 0.3 * smooth(fbm(7, 105, 5), 0.45, 0.7))
    # What is gone: a tile here and there, more where many are; the corners of others chipped.
    field = fbm(4, 101, 3)[((j + 0.5) / n * SIZE).astype(int), ((i + 0.5) / n * SIZE).astype(int)]
    gone = (field + (own - 0.5) * 0.2 > 0.66).astype(float)
    gone = np.maximum(gone, smooth(0.14 - rim + (fbm(30, 106, 4) - 0.56) * 0.5, 0, 0.05) * (own > 0.5))
    under, h = stone(103, "#c2b699", "#9a8e76", pits=0.6)
    c = mix(mix(c, hexed("#6d6553"), smooth(0.075 - rim, 0, 0.03) * 0.75), under * 0.92, gone)
    return c, 0.62 - 0.1 * smooth(0.1 - rim, 0, 0.06) * (1 - gone) - gone * 0.2 + (h - 0.5) * 0.22 * gone + (own - 0.5) * 0.05


def nacre():
    """The inside of a shell: bands of growth across, a pale sheen of rose, green and blue."""
    y = Y + (fbm(3, 111, 4) - 0.5) * 0.02
    lines = 0.5 + 0.5 * np.sin(y * TAU * 11 + 1.5 * np.sin(y * TAU * 2))
    t = fbm(3, 112, 4)
    c = mix(hexed("#e3dccb"), hexed("#d9b9ab"), smooth(t, 0.35, 0.65))
    c = mix(c, hexed("#a9cfc8"), smooth(fbm(4, 113, 4), 0.45, 0.7) * 0.7)
    c = c * (0.93 + 0.08 * lines)[..., None] * (0.92 + 0.14 * fbm(36, 114, 3))[..., None]
    chalk = smooth(fbm(6, 115, 5), 0.58, 0.7)
    c = mix(c, hexed("#b8ac95"), chalk * 0.8)
    return c, 0.5 + 0.045 * (lines - 0.5) + chalk * 0.1 + (fbm(30, 116, 3) - 0.5) * 0.12


def core():
    """Broken stone: fresh, rough faces."""
    c, h = stone(121, "#b8ad97", "#7c7362", pits=1.2)
    a, b, _ = cells_of(7, 122, x=(X + (fbm(5, 123, 4) - 0.5) * 0.15) % 1, y=(Y + (fbm(5, 124, 4) - 0.5) * 0.15) % 1)
    facet = a + (fbm(12, 125, 4) - 0.5) * 0.5
    return c * (0.75 + 0.35 * facet)[..., None], 0.3 + facet * 0.5 + (h - 0.5) * 0.3


def lattice():
    """A window: thin plates of shell in a bronze net, lit from behind (the shader lights what is pale)."""
    n = 4
    u, v = X * n, Y * n
    row = np.floor(v).astype(int)
    u = u + (row % 2) * 0.5
    fu, fv = u % 1 - 0.5, v % 1 - 0.5
    r = np.hypot(fu, fv)
    pane = smooth(0.46 - r, 0, 0.05)
    own = np.random.default_rng(131).random((n, n))[row % n, np.floor(u).astype(int) % n]
    c = mix(hexed("#33342a"), hexed("#e8d9b0"), pane)
    c = c * (0.7 + 0.5 * own)[..., None] * (1 - 0.35 * smooth(r, 0.1, 0.45))[..., None]
    return c, 0.6 - pane * 0.25 + (fbm(24, 132, 3) - 0.5) * 0.1


def gold():
    """A heap of coins, as a surface."""
    c, h = np.zeros(X.shape + (3,)), np.zeros(X.shape)
    for k, (n, seed) in enumerate(((11, 141), (13, 142), (12, 143))):
        d1, _, who = cells_of(n, seed, 0.9)
        own = np.random.default_rng(seed + 9).random((n * n, 3))[who]
        disc = smooth(0.52 - d1, 0, 0.05)
        rim = smooth(d1, 0.36, 0.4) * disc
        top = 0.25 + k * 0.16 + own[..., 0] * 0.25
        mine = top * disc
        over = mine > h
        tone = mix(hexed("#8a5f1c"), hexed("#f0c560"), 0.35 + 0.5 * own[..., 1] + rim * 0.25 - 0.2)
        c = np.where(over[..., None], tone, c)
        h = np.maximum(h, mine + rim * 0.07 * disc)
    dark = smooth(0.2 - h, 0, 0.2)
    return mix(c, hexed("#2a1c08"), dark), 0.2 + h


def sand():
    """Pale shell sand in ripples."""
    w = (fbm(4, 151, 4) - 0.5) * 0.12
    rip = 0.5 + 0.5 * np.sin((Y + w + 0.04 * np.sin(X * TAU * 2)) * TAU * 7)
    grain = np.random.default_rng(152).random(X.shape)
    c = mix(hexed("#a8997b"), hexed("#d6c8a8"), 0.35 + 0.35 * rip + 0.3 * fbm(6, 153, 4))
    d1, _, who = cells_of(44, 154)
    bits = smooth(0.24 - d1, 0, 0.06) * (np.random.default_rng(155).random(44 * 44)[who] > 0.975)
    c = mix(c * (0.94 + 0.12 * grain)[..., None], hexed("#eee6d4"), bits * 0.7)
    return c, 0.35 + 0.3 * rip + bits * 0.12 + grain * 0.03


def medal():
    """The court's floor, seen from above: an octopus in a ring of waves, each pixel one small tile."""
    u, v = X * 2 - 1, Y * 2 - 1
    r, a = np.hypot(u, v), np.arctan2(v, u)
    cream, blue, deep, red, ochre = (hexed(s) for s in ("#dccfb0", "#3b8297", "#153a56", "#b0503a", "#c99a4b"))
    c = np.broadcast_to(cream, X.shape + (3,)).copy()
    sea = r < 0.66
    swell = np.sin(v * 34 + 2.2 * np.sin(u * 7) + 0.8 * np.sin(u * 15))
    c[sea] = mix(blue, deep, smooth(swell, 0.1, 0.5) * 0.65 + 0.15)[sea]
    # Arms: eight, curling outwards.
    arm = np.zeros(X.shape)
    sucker = np.zeros(X.shape)
    for k in range(8):
        t = np.linspace(0, 1, 90)
        turn = 1 if k % 2 else -1
        ang = k * TAU / 8 + 0.2 + turn * (t ** 2.2) * 2.3
        rad = 0.1 + 0.48 * np.sin(t * 2.0) ** 0.9 - 0.04 * t
        wide = 0.058 * (1 - t * 0.82)
        ax, ay = np.cos(ang) * rad, np.sin(ang) * rad * 0.96
        for q in range(len(t)):
            d = np.hypot(u - ax[q], v - ay[q])
            arm = np.maximum(arm, d < wide[q])
            if q % 5 == 2:
                off = turn * 0.45 * wide[q]
                nx, ny = -np.sin(ang[q]), np.cos(ang[q])
                sucker = np.maximum(sucker, np.hypot(u - ax[q] - nx * off, v - ay[q] - ny * off) < wide[q] * 0.3)
    c[arm > 0] = red
    c[sucker > 0] = cream
    head = (np.hypot(u / 0.15, (v + 0.06) / 0.21) < 1)
    c[head] = red
    for s in (-1, 1):
        d = np.hypot((u - s * 0.065) / 1.0, v - 0.04)
        c[d < 0.042] = cream
        c[d < 0.02] = deep
    # Rings: ochre, a running wave, a border of scallops.
    ring = (r > 0.66) & (r < 0.69)
    c[ring] = ochre
    zone = (r > 0.69) & (r < 0.83)
    k = a / TAU * 24
    fu, fv = (k % 1 - 0.5), (r - 0.76) / 0.14
    curl = np.cos(np.arctan2(fv, fu) + np.hypot(fu, fv) * 17)
    c[zone] = np.where((curl > 0)[..., None], deep, cream)[zone]
    c[(r > 0.83) & (r < 0.855)] = ochre
    zone = (r > 0.855) & (r < 0.97)
    k = a / TAU * 40
    fu, fv = (k % 1 - 0.5) * 1.3, (r - 0.855) / 0.115
    fan = np.hypot(fu, fv) < 0.72
    rib = np.cos(np.arctan2(fu, fv) * 11) > -0.2
    c[zone] = np.where(fan[..., None], np.where(rib[..., None], red, cream), blue)[zone]
    c[r > 0.97] = deep
    c = c * (0.78 + 0.4 * np.random.default_rng(161).random(X.shape))[..., None]
    gone = smooth(fbm(5, 162, 5), 0.6, 0.64)
    return mix(c, hexed("#857a66"), gone), 0.5 - gone * 0.3


# name, metres across one repeat, painter.
def polyp():
    """Coral: pale, every cup of it a small pit with a raised rim."""
    a, b, who = cells_of(26, 201, 0.7)
    cup = smooth(0.34 - a, 0, 0.12)
    rim = smooth(0.14 - np.abs(a - 0.4), 0, 0.12)
    cloud = fbm(4, 202, 4)
    c = mix(hexed("#b9b1a4"), hexed("#eae4d8"), np.clip(0.2 + rim * 0.5 + cloud * 0.5, 0, 1))
    c = c * (1 - 0.5 * cup)[..., None] * (0.88 + 0.2 * fbm(18, 203, 3))[..., None]
    return c, 0.5 + rim * 0.3 - cup * 0.35


def frond():
    """A blade of weed: ribs along it, a pale midrib, its edge frilled and darker. Across it in x."""
    u = np.abs(X - 0.5) * 2
    ribs = 0.5 + 0.5 * np.cos((X + 0.01 * np.sin(Y * TAU * 3)) * TAU * 9)
    mid = smooth(0.12 - u, 0, 0.08)
    c = mix(hexed("#4c5a2c"), hexed("#8b9a4c"), np.clip(0.1 + 0.13 * ribs + 0.7 * fbm(3, 211, 4, cells_y=9), 0, 1))
    c = mix(c, hexed("#b3b06a"), mid * 0.6)
    c = mix(c, hexed("#6a5a30"), smooth(u, 0.6, 1.0) * 0.5)
    spot = smooth(fbm(12, 212, 4), 0.62, 0.72)
    return mix(c, hexed("#cfc8a8"), spot * 0.35), 0.5 + ribs * 0.08 + mid * 0.16


def lace():
    """A sea fan's net: the height says where it is (the shader cuts the rest away), veins branching thicker through it."""
    wob = (fbm(6, 221, 4) - 0.5) * 0.05
    a, b, _ = cells_of(26, 222, 0.95, x=(X + wob) % 1, y=(Y * 0.62 + wob) % 1)
    net = smooth(0.15 - (b - a), 0, 0.13)
    a2, b2, _ = cells_of(6, 223, 0.95, x=(X + wob * 2) % 1, y=(Y * 0.5 + wob) % 1)
    vein = smooth(0.1 - (b2 - a2), 0, 0.07)
    solid = np.maximum(net, vein)
    c = mix(hexed("#c9bfb2"), hexed("#f0e9dc"), vein)
    return c * (0.75 + 0.3 * fbm(20, 224, 3))[..., None], solid


LAYERS = [
    ("ashlar", 2.6, ashlar), ("rough", 2.4, rough), ("plaster", 3.0, plaster), ("paving", 3.2, paving), ("frieze", 2.4, frieze), ("bronze", 1.6, bronze),
    ("scales", 1.8, scales), ("mosaic", 1.7, mosaic), ("carved", 3.0, carved), ("painted", 2.2, painted), ("nacre", 2.6, nacre), ("core", 2.2, core),
    ("lattice", 0.9, lattice), ("gold", 0.7, gold), ("sand", 3.4, sand), ("medal", 11.0, medal),
    ("polyp", 0.9, polyp), ("frond", 1.0, frond), ("lace", 1.0, lace),
]


def paint_all():
    """Every layer under the next, as one tall picture of colour and one of height."""
    colour, height = [], []
    for name, _, make in LAYERS:
        c, h = make()
        colour.append(np.clip(c, 0, 1))
        height.append(np.clip(h, 0, 1))
    return np.concatenate(colour), np.concatenate(height)


def webp(name, pixels, quality, folder):
    """The pixels (as they are, top row first) as WebP bytes."""
    if pixels.ndim == 2:
        pixels = np.repeat(pixels[..., None], 3, 2)
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :3] = pixels[::-1]
    img.pixels.foreach_set(rgba.ravel())
    img.update()
    path = os.path.join(folder, f"{name}.webp")
    img.filepath_raw = path
    img.file_format = "WEBP"
    img.save(quality=quality)
    with open(path, "rb") as f:
        return f.read()
