# The weavers' three patterns (scripts/blender/craft_paint.py), side by side in the crafts' atlas, each as high as a finished
# cloth: great diamonds, bands of zigzags and lozenges, and arches one over the other, in five yarns each.
import math

import numpy as np

PALETTES = [("#b8443f", "#e0a63a", "#efe5cf", "#2f5a78", "#5a2a2c"), ("#3f7d62", "#d9c79c", "#7f5088", "#e0a63a", "#22463c"), ("#2f6aa0", "#f0e8d8", "#cf4f48", "#26405f", "#dfae52")]


def pattern(kind, u, v):
    """Which yarn (0 to 4) at a point of the cloth, in stepped shapes as a tapestry has them."""
    x = np.abs(u - 0.5) * 2
    bands = v * 7
    out = np.zeros(u.shape, dtype=int)
    row = np.floor(bands)
    t = bands - row
    if kind == 0:
        # Great diamonds, one inside another, between narrow striped borders.
        d = np.abs(((v * 2.333) % 1.0) - 0.5) * 2 + x * 1.05
        out = np.select([d < 0.32, d < 0.52, d < 0.72, d < 0.9, d < 1.08], [1, 0, 2, 3, 4], 0)
        out = np.where(d >= 1.3, 3, out)
        out = np.where((d >= 1.3) & (np.abs(d - 1.5) < 0.08), 1, out)
    elif kind == 1:
        # Bands of their own: stripes, zigzags, small lozenges.
        zig = np.abs(((u * 6) % 1.0) - 0.5) * 2
        loz = np.abs(((u * 5) % 1.0) - 0.5) * 2 + np.abs(t - 0.5) * 2
        out = np.where(row % 3 == 0, np.select([np.abs(t - 0.25 - zig * 0.5) < 0.13, t < 0.1, t > 0.9], [1, 4, 4], 0), out)
        out = np.where(row % 3 == 1, np.select([loz < 0.4, loz < 0.75, loz < 1.0], [3, 2, 4], 1), out)
        out = np.where(row % 3 == 2, np.select([t < 0.16, t < 0.3, t < 0.45, t < 0.6, t < 0.76], [4, 3, 0, 1, 2], 0), out)
    else:
        # Stepped arches climbing one over the other.
        d = np.sqrt((x * 1.05) ** 2 + (((v * 2.3333) % 1.0) * 1.25) ** 2)
        out = np.select([d < 0.26, d < 0.44, d < 0.62, d < 0.8, d < 0.98], [2, 4, 1, 3, 0], 1)
        out = np.where((d >= 1.12), 3, out)
        out = np.where((d >= 1.12) & (((u * 16) % 1.0) < 0.3) & (((v * 28) % 1.0) < 0.5), 1, out)
    border = x > 0.9
    out = np.where(border, np.where((v * 28) % 1.0 < 0.5, 4, 3 if kind else 1), out)
    return out


def cloth_tile(w, h):
    """The three patterns side by side: rows of weft packed over the warp, every yarn a little uneven."""
    each = w // 3
    colour, height = np.zeros((h, w, 3)), np.zeros((h, w))
    for kind in range(3):
        y, x = np.mgrid[0:h, 0:each].astype(float)
        # Steps: a stitch is 4 px across and a pass of the weft 2 px high.
        u, v = (np.floor(x / 4) * 4 + 2) / each, 1 - (np.floor(y / 4) * 4 + 2) / h
        which = pattern(kind, u, v)
        yarns = np.array([[int(c[i:i + 2], 16) / 255 for i in (1, 3, 5)] for c in PALETTES[kind]])
        rng = np.random.default_rng(300 + kind)
        dyed = 1 + 0.10 * (rng.random((h, 1)) - 0.5) + 0.05 * (rng.random((h, each)) - 0.5) + 0.06 * (np.repeat(rng.random((h // 8 + 1, 1)), 8, 0)[:h] - 0.5)
        rib = 0.5 + 0.5 * np.cos((x + 2 * (np.floor(y / 2) % 2)) * math.pi / 2)
        colour[:, kind * each:(kind + 1) * each] = yarns[which] * (dyed * (0.88 + 0.14 * rib))[..., None]
        height[:, kind * each:(kind + 1) * each] = rib * 0.6 + 0.4 * (y % 2)
    return colour, height
