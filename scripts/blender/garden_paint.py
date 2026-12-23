# The garden's one atlas, painted by script (garden.py packs it): a colour map with alpha and a
# normal map, both SIZE square, the same bytes every run (fixed seeds).
#
# The bottom quarter is four tiling grounds side by side, each TILE square with PAD pixels of its own
# opposite edge round it so mip levels do not bleed: grass, mulch, gravel, stone. Their alpha is their
# height, which the ground's shader uses to let one ground end among the next one's stones and blades.
# The rest is for the plants' leaves and petals, whose alpha is their outline.
#
# Arrays here have row 0 at the top of the picture.
import math

import numpy as np

SIZE = 1024
TILE = 256
PAD = 16
INNER = TILE - 2 * PAD
SS = 3  # painted this many times larger, then averaged down
N = INNER * SS
GROUND_Y = SIZE - TILE
TILES = ("grass", "mulch", "gravel", "stone")


def rgb(h):
    """A colour as the eye sees it (sRGB, 0..1)."""
    return np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def noise(n, scale, rng, falloff=1.8):
    """Smooth noise that tiles: random phases, strongest at `scale` waves across. Mean 0, deviation 1."""
    f = np.hypot(*np.meshgrid(np.fft.fftfreq(n) * n, np.fft.fftfreq(n) * n, indexing="ij"))
    amp = np.where(f > 0, np.maximum(f, scale) ** -falloff, 0)
    amp[f < scale * 0.4] = 0
    out = np.real(np.fft.ifft2(np.fft.fft2(rng.standard_normal((n, n))) * amp))
    return (out - out.mean()) / out.std()


class Tile:
    """A ground being painted: colour and height, things laid on it highest on top, wrapping at the edges."""

    def __init__(self, base, height):
        self.c = np.broadcast_to(base, (N, N, 3)).copy()
        self.h = np.broadcast_to(height, (N, N)).astype(float).copy()

    def window(self, x, y, reach):
        r = int(math.ceil(reach)) + 1
        ys, xs = np.arange(int(y) - r, int(y) + r + 1), np.arange(int(x) - r, int(x) + r + 1)
        dx, dy = np.meshgrid(xs - x, ys - y)
        return np.ix_(ys % N, xs % N), dx, dy

    def lay(self, at, inside, colour, height):
        old_h, old_c = self.h[at], self.c[at]
        on = inside & (height > old_h)
        self.h[at] = np.where(on, height, old_h)
        self.c[at] = np.where(on[..., None], colour, old_c)


def grass(rng):
    """A lawn from above: short blades lying every way over dark thatch, a few dry ones, a little clover."""
    t = Tile(rgb("#3a4a22") * (1 + 0.12 * noise(N, 30, rng)[..., None]), 0.0)
    clump = noise(N, 5, rng)
    greens = [rgb(c) for c in ("#55753a", "#64853f", "#4a6a35", "#73924a", "#5d7d44", "#80995a")]
    dry = [rgb(c) for c in ("#a19a62", "#8f8a55")]
    for k in range(5200):
        x, y = rng.uniform(0, N, 2)
        a, length = rng.uniform(0, 2 * math.pi), rng.uniform(26, 74)
        width, bend = rng.uniform(2.4, 4.6), rng.uniform(-0.35, 0.35)
        at, dx, dy = t.window(x, y, length * 0.62)
        u = (dx * math.cos(a) + dy * math.sin(a)) / length + 0.5
        v = -dx * math.sin(a) + dy * math.cos(a) - bend * length * (u - 0.5) ** 2
        half = width * np.clip(1.15 - u, 0, 1) ** 0.6
        base = dry[k % 2] if rng.uniform() < 0.07 else greens[rng.integers(len(greens))]
        lit = 0.62 + 0.5 * np.clip(u, 0, 1) + 0.12 * np.sign(v) + 0.07 * clump[int(y) % N, int(x) % N]
        t.lay(at, (u > 0) & (u < 1) & (np.abs(v) < half), base * lit[..., None], k / 5200 * 0.55 + 0.4 * np.clip(u, 0, 1) - 0.1 * np.abs(v) / width)
    return t


def mulch(rng):
    """Dark soil under bark chips and a few fallen leaves and twigs."""
    crumbs = noise(N, 45, rng, 1.2)
    t = Tile(rgb("#3b2c21") * (1 + 0.2 * crumbs[..., None]), 0.12 + 0.05 * crumbs)
    barks = [rgb(c) for c in ("#6b4a33", "#7d5a3f", "#573b29", "#8a6a4c", "#4a3326", "#936f52")]
    grain = noise(N, 60, rng, 1.0)
    for k in range(1500):
        x, y = rng.uniform(0, N, 2)
        a, long, wide = rng.uniform(0, 2 * math.pi), rng.uniform(12, 46), rng.uniform(5, 15)
        at, dx, dy = t.window(x, y, long * 0.7 + wide)
        u, v = dx * math.cos(a) + dy * math.sin(a), -dx * math.sin(a) + dy * math.cos(a)
        ragged = 1.6 * grain[at]
        edge = np.minimum(long / 2 - np.abs(u) + ragged + 0.25 * v, wide / 2 - np.abs(v) * (1 + 0.3 * u / long) + 0.5 * ragged)
        fibres = np.sin(v * 1.9 + 0.8 * np.sin(u * 0.12 + k)) * 0.1
        tilt = rng.uniform(-0.15, 0.15)
        c = barks[rng.integers(len(barks))] * rng.uniform(0.75, 1.2)
        t.lay(at, edge > 0, c * (0.92 + fibres + tilt * u / long * 2)[..., None], 0.2 + 0.6 * k / 1500 + tilt * u / long + 0.05 * np.clip(edge / 3, 0, 1) + 0.04 * fibres)
    leaves = [rgb(c) for c in ("#a9793f", "#8f5f34", "#b8944f", "#7b7a3c")]
    for k in range(26):
        x, y = rng.uniform(0, N, 2)
        a, long = rng.uniform(0, 2 * math.pi), rng.uniform(34, 56)
        at, dx, dy = t.window(x, y, long * 0.6)
        u, v = (dx * math.cos(a) + dy * math.sin(a)) / long + 0.5, (-dx * math.sin(a) + dy * math.cos(a)) / long
        half = 0.24 * np.sin(math.pi * np.clip(u, 0, 1)) ** 0.8
        veins = 0.09 * (np.abs(np.sin((u - np.abs(v) * 0.9) * 26)) < 0.25) + 0.2 * (np.abs(v) < 0.014)
        t.lay(at, (u > 0) & (u < 1) & (np.abs(v) < half), leaves[k % 4] * (0.95 - veins + 0.5 * np.abs(v))[..., None], 0.86 + 0.25 * np.abs(v))
    return t


def pebbles(rng, count, small, big, colours, base):
    """Rounded stones packed by size, the big ones first, each its own colour, speckled and banded."""
    t = Tile(base * (1 + 0.15 * noise(N, 60, rng, 1.0)[..., None]), 0.0)
    speck, band = noise(N, 80, rng, 0.8), noise(N, 14, rng)
    placed = []
    for k in range(count):
        r = big * (small / big) ** (k / count) * rng.uniform(0.85, 1.15)
        for _ in range(14):
            x, y = rng.uniform(0, N, 2)
            if all(math.hypot((x - px + N / 2) % N - N / 2, (y - py + N / 2) % N - N / 2) > (r + pr) * 0.86 for px, py, pr in placed):
                break
        else:
            continue
        placed.append((x, y, r))
        a, squash, square = rng.uniform(0, math.pi), rng.uniform(0.68, 0.95), rng.uniform(2.0, 2.9)
        at, dx, dy = t.window(x, y, r * 1.2)
        u, v = (dx * math.cos(a) + dy * math.sin(a)) / r, (-dx * math.sin(a) + dy * math.cos(a)) / (r * squash)
        d = (np.abs(u) ** square + np.abs(v) ** square) ** (1 / square) + 0.035 * band[at]
        dome = np.sqrt(np.clip(1 - d * d, 0, 1))
        c = colours[rng.integers(len(colours))] * rng.uniform(0.82, 1.15)
        shade = 0.6 + 0.4 * dome ** 0.6 + 0.05 * speck[at] + (0.06 * band[at] if k % 3 == 0 else 0)
        t.lay(at, d < 1, c * shade[..., None], (0.25 + 0.75 * dome) * (0.45 + 0.55 * r / big))
    return t


def gravel(rng):
    colours = [rgb(c) for c in ("#a89c88", "#8f877a", "#bcb09a", "#7d766c", "#a08a70", "#c7bfae", "#8a7a68", "#6d6a66")]
    return pebbles(rng, 1500, 6, 24, colours, rgb("#5d5344"))


def stone(rng):
    """The face of a split flagstone, kept near grey so each stone takes its own tint: grain, shallow
    layers left by the split, pits, and pale and dark patches of lichen."""
    fine, mid, layers = noise(N, 110, rng, 0.7), noise(N, 14, rng, 1.6), noise(N, 3, rng, 2.2)
    step = np.floor(layers * 2.2) / 2.2
    edge = np.clip(np.abs((layers * 2.2) % 1 - 0.0) * 9, 0, 1)
    h = 0.5 + 0.13 * step + 0.035 * mid + 0.022 * fine + 0.03 * (edge - 1)
    c = rgb("#c9c4bb") * (1 + 0.045 * fine + 0.05 * mid + 0.045 * step - 0.1 * (1 - edge))[..., None]
    t = Tile(c, h)
    for _ in range(170):
        x, y = rng.uniform(0, N, 2)
        r = rng.uniform(2, 6)
        at, dx, dy = t.window(x, y, r)
        pit = np.clip(1 - np.hypot(dx, dy) / r, 0, 1)
        t.h[at] -= 0.12 * pit
        t.c[at] *= (1 - 0.3 * pit)[..., None]
    spread = noise(N, 9, rng, 1.0)
    for colour, over, much in ((rgb("#dcdccb"), 1.75, 0.5), (rgb("#8d8f7d"), -1.7, 0.45), (rgb("#b9a878"), 2.35, 0.4)):
        m = np.clip((spread - over) * 5 if over > 0 else (over - spread) * 5, 0, 1) * much * np.clip(1 + 0.4 * fine, 0, 1)
        t.c = t.c * (1 - m[..., None]) + colour * m[..., None]
    return t


def down(a):
    """The big painting averaged to its size in the atlas."""
    n = a.shape[0] // SS
    return a.reshape(n, SS, n, SS, *a.shape[2:]).mean(axis=(1, 3))


def normals(h, depth):
    """A tiling height as a normal map: x right, y up the picture, z out."""
    dx, dy = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * depth / 2, (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * depth / 2
    n = np.stack([-dx, dy, np.ones_like(h)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def paint_atlas():
    """The colour map (RGBA, sRGB) and the normal map (RGB), 0..1, row 0 at the top."""
    colour, normal = np.zeros((SIZE, SIZE, 4)), np.zeros((SIZE, SIZE, 3))
    colour[..., :3] = rgb("#5d7d44")
    normal[:] = (0.5, 0.5, 1.0)
    for i, (paint, depth) in enumerate(((grass, 3.2), (mulch, 5.0), (gravel, 8.0), (stone, 7.0))):
        t = paint(np.random.default_rng(0x6A2D + i))
        c, h = down(np.clip(t.c, 0, 1)), down(np.clip(t.h, 0, 1))
        h = np.clip((h - h.min()) / (h.max() - h.min()), 0, 1)
        n = normals(h, depth) * 0.5 + 0.5
        wrap = [(PAD, PAD), (PAD, PAD)]
        at = (slice(GROUND_Y, SIZE), slice(i * TILE, (i + 1) * TILE))
        colour[at] = np.dstack([np.pad(c, wrap + [(0, 0)], mode="wrap"), np.pad(h, wrap, mode="wrap")])
        normal[at] = np.pad(n, wrap + [(0, 0)], mode="wrap")
    return colour, normal
