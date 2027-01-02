# The deep's two pictures (scripts/blender/thedeep.py), painted by numpy from seeded noise: old ship's timber (colour and
# slope, 2 m square, repeating) and the rags of two sails (colour and what is left of the cloth).
import os

import bpy
import numpy as np

TAU = 2 * np.pi


def smooth(t, a=0.0, b=1.0):
    t = np.clip((np.asarray(t, float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def noise(x, y, cx, cy, seed):
    """Smooth noise repeating after 1 in x and y, 0 to 1, with cx by cy cells."""
    g = np.random.default_rng(seed).random((cy, cx))
    u, v = x * cx, y * cy
    i, j = np.floor(u).astype(int), np.floor(v).astype(int)
    f, k = smooth(u - i), smooth(v - j)
    a, b = g[j % cy, i % cx], g[j % cy, (i + 1) % cx]
    c, d = g[(j + 1) % cy, i % cx], g[(j + 1) % cy, (i + 1) % cx]
    return (a * (1 - f) + b * f) * (1 - k) + (c * (1 - f) + d * f) * k


def fbm(x, y, cx, cy, seed, octaves=5, gain=0.55):
    out, amp, total = 0.0, 1.0, 0.0
    for o in range(octaves):
        out = out + amp * noise(x, y, cx << o, cy << o, seed + o * 101)
        total += amp
        amp *= gain
    return out / total


def slopes(h, deep):
    """A height (0 to 1, `deep` texels high) as a normal map, x and y up as glTF has it."""
    dx, dy = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / 2 * deep, (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / 2 * deep
    n = np.stack([-dx, dy, np.ones_like(h)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True) * 0.5 + 0.5


def timber(size=1024):
    y, x = np.mgrid[0:size, 0:size] / size
    rng = np.random.default_rng(7)
    bend = (fbm(x, y, 2, 3, 1, 3) - 0.5) * 0.09
    v = y + bend
    knots = np.zeros_like(x)
    for _ in range(9):
        kx, ky, r = rng.random(), rng.random(), rng.uniform(0.012, 0.024)
        dx, dy = (x - kx + 0.5) % 1 - 0.5, (y - ky + 0.5) % 1 - 0.5
        d = np.hypot(dx * 0.55, dy) / r
        v = v + np.sign(dy) * r * 0.9 * np.exp(-(d * 0.5) ** 2)
        knots = np.maximum(knots, 1 - smooth(d, 0.5, 1.1))
    grain = fbm(x, v, 3, 46, 11, 5, 0.72)
    fine = fbm(x, v, 9, 190, 21, 3, 0.7)
    rings = 0.5 + 0.5 * np.sin(TAU * (v * 24 + fbm(x, v, 2, 8, 31, 3) * 2.2))
    worn = fbm(x, y, 5, 7, 41, 5)
    # Checks: long thin cracks along the grain.
    c = np.abs(fbm(x, v, 3, 20, 51, 4, 0.6) - 0.5)
    cracks = (1 - smooth(c, 0.0, 0.012)) * smooth(fbm(x, y, 3, 6, 61, 3), 0.46, 0.62)
    # Shipworm: small round holes in clusters.
    worm = np.zeros_like(x)
    for _ in range(420):
        kx, ky = rng.random(), rng.random()
        i, j = int(ky * size), int(kx * size)
        if worn[i, j] < 0.52:
            continue
        r = rng.uniform(2.0, 4.6)
        a, b = np.mgrid[-6:7, -6:7]
        m = 1 - smooth(np.hypot(a, b), r - 1, r + 0.6)
        ii, jj = (i + a) % size, (j + b) % size
        worm[ii, jj] = np.maximum(worm[ii, jj], m)
    h = 0.42 * grain + 0.2 * fine + 0.16 * rings + 0.3 * worn - 0.5 * cracks - 0.4 * worm - 0.1 * knots
    h = (h - h.min()) / (h.max() - h.min())
    tone = 0.5 + 0.55 * (grain - 0.5) + 0.3 * (fine - 0.5) + 0.14 * (rings - 0.5) + 0.2 * (worn - 0.5)
    tone = tone * (1 - 0.78 * cracks) * (1 - 0.75 * worm) * (1 - 0.5 * knots)
    grey, brown = np.array([0.66, 0.63, 0.57]), np.array([0.56, 0.38, 0.24])
    # (Only a breath of it here: the picture repeats every 2 m. The broad weathering is stuff.ts YEARS.)
    mix = (0.3 + 0.4 * smooth(worn + (grain - 0.5) * 0.8, 0.2, 0.8))[..., None]
    colour = (brown + (grey - brown) * mix) * tone[..., None] * 1.55
    return np.clip(colour, 0, 1), slopes(h, 15.0)


def sails(size=512):
    """Two rags side by side; the top edge is the yard's."""
    out = []
    for k in range(2):
        y, x = np.mgrid[0:size, 0:size] / size
        s = 300 + k * 50
        panel = np.abs((x * 7) % 1 - 0.5)
        weave = 0.5 + 0.25 * np.sin(x * size * 1.9) + 0.25 * np.sin(y * size * 1.9)
        stain = fbm(x, y, 3, 2, s, 5)
        run = fbm(x, y, 24, 2, s + 7, 4)
        tone = 0.62 + 0.28 * (stain - 0.5) + 0.3 * (run - 0.5) * y + 0.05 * (weave - 0.5)
        tone = tone * (1 - 0.3 * (1 - smooth(np.abs(panel - 0.5), 0.0, 0.03)))
        colour = np.array([0.95, 0.93, 0.78]) * tone[..., None]
        green = smooth(fbm(x, y, 5, 5, s + 13, 5), 0.5, 0.72)[..., None]
        colour = colour * (1 - green * 0.45) + np.array([0.22, 0.27, 0.14]) * green * 0.45
        # What is left: whole along the yard, torn in long strips below, holes between.
        strip = fbm(x, y * 0.25, 9, 2, s + 21, 4, 0.6)
        hole = fbm(x, y, 5, 4, s + 31, 5, 0.6)
        left = 0.9 - 0.75 * y ** 1.2 + (strip - 0.5) * 1.5 * smooth(y, 0.05, 0.6) + (hole - 0.5) * 1.35 * smooth(y, 0.0, 0.25)
        left = left - 0.5 * (1 - smooth(np.minimum(x, 1 - x), 0.0, 0.06 + 0.05 * hole)) * smooth(y, 0.03, 0.2)
        alpha = smooth(left, 0.28, 0.36)
        alpha[-3:] = 0
        alpha[:, :2] = alpha[:, -2:] = 0
        fray = (1 - smooth(left, 0.34, 0.5))[..., None]
        colour = colour * (1 - 0.35 * fray)
        out.append(np.concatenate([colour, alpha[..., None]], -1))
    return np.clip(np.concatenate(out, 1), 0, 1)


def webp(name, pixels, quality, folder):
    """Pixels (sRGB as they are, top row first; three or four channels) as WebP bytes."""
    h, w, c = pixels.shape
    img = bpy.data.images.new(name, w, h, alpha=c == 4)
    img.alpha_mode = "CHANNEL_PACKED"
    rgba = np.ones((h, w, 4), np.float32)
    rgba[..., :c] = pixels[::-1]
    img.pixels.foreach_set(rgba.ravel())
    img.update()
    img.filepath_raw = os.path.join(folder, f"{name}.webp")
    img.file_format = "WEBP"
    img.save(quality=quality)
    with open(img.filepath_raw, "rb") as f:
        return f.read()
