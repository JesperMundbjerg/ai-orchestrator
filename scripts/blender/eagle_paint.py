# Procedural paint for the founder's bald eagle (scripts/blender/eagle.py): one 2048 px atlas
# painted with numpy, deterministic for a seed. Layers: base colour with alpha, a height field
# (turned into the normal map) and roughness. No photo pixels: every feather, scale and the eye
# are drawn here from shapes and noise.
#
# Images are rows bottom-up (row 0 is UV v = 0), as Blender stores pixels. Rects are UV
# (x0, y0, x1, y1) in 0..1 of the atlas.
import math
import numpy as np


def srgb(hex_colour):
    """A hex colour as linear floats (the atlas is stored as sRGB; we paint in sRGB values)."""
    h = hex_colour.lstrip("#")
    return np.array([int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)])


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


class Atlas:
    def __init__(self, size, seed):
        self.size = size
        self.rng = np.random.RandomState(seed)
        self.colour = np.zeros((size, size, 3))
        self.alpha = np.zeros((size, size))
        self.height = np.zeros((size, size))
        self.rough = np.full((size, size), 0.8)

    def px(self, rect):
        x0, y0, x1, y1 = rect
        s = self.size
        return int(round(x0 * s)), int(round(y0 * s)), int(round(x1 * s)), int(round(y1 * s))

    def noise(self, h, w, cell, octaves=3, gain=0.5):
        """Smooth value noise in -1..1, h×w pixels, features about `cell` pixels."""
        out = np.zeros((h, w))
        amp, total = 1.0, 0.0
        for o in range(octaves):
            c = max(2.0, cell / (2 ** o))
            gh, gw = int(h / c) + 3, int(w / c) + 3
            grid = self.rng.uniform(-1, 1, (gh, gw))
            ys = np.arange(h) / c
            xs = np.arange(w) / c
            y0 = np.floor(ys).astype(int)
            x0 = np.floor(xs).astype(int)
            fy = smoothstep(0, 1, ys - y0)[:, None]
            fx = smoothstep(0, 1, xs - x0)[None, :]
            a = grid[y0][:, x0]
            b = grid[y0][:, x0 + 1]
            cc = grid[y0 + 1][:, x0]
            d = grid[y0 + 1][:, x0 + 1]
            out += amp * ((a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + d * fx) * fy)
            total += amp
            amp *= gain
        return out / total


# ---------------------------------------------------------------- feathers on cards

def feather(atlas, rect, base, tip_shade, shaft, *, emarginate=0.0, asym=0.5, notch=0.58,
            fluffy=0.0, rounded=1.0, splits=2, barb_contrast=0.08, pale_fringe=None, width=0.92,
            down=0.12, shaft_width=1.0, sheen=0.0, mottle=0.0):
    """One feather filling its slot: quill at the slot's bottom edge (v0), tip at the top (v1).

    emarginate: how much the outer vane narrows past `notch` along the length (a primary's finger).
    asym: the outer vane's share of the width (primaries are asymmetric). fluffy: ragged downy
    edge (trousers). pale_fringe: a paler edge colour round the tip (coverts' scallops).
    """
    x0, y0, x1, y1 = atlas.px(rect)
    w, h = x1 - x0, y1 - y0
    ys, xs = np.mgrid[0:h, 0:w]
    t = (ys + 0.5) / h                     # 0 at the quill, 1 at the tip
    c = (xs + 0.5) / w * 2 - 1             # -1 (outer vane) .. 1 (inner vane)
    rng = atlas.rng
    # The shaft bows a little towards the outer vane.
    bow = 0.06 * np.sin(math.pi * t)
    cx = c - bow
    # Half-widths of the outer (cx < 0) and inner vanes along the length.
    body = np.sqrt(np.clip(1 - ((t - 0.42) / 0.6) ** 2, 0, 1)) ** 0.5
    tip = np.clip((1 - t) / 0.18, 0, 1) ** (0.45 * rounded)
    profile = width * np.minimum(body, tip)
    profile = np.where(t < down, profile * (0.55 + 0.45 * t / down), profile)
    outer = profile * (2 * asym)
    inner = profile * (2 * (1 - asym))
    if emarginate:
        cut = smoothstep(notch - 0.05, notch + 0.04, t)
        outer = outer * (1 - emarginate * cut)
        inner = inner * (1 - 0.55 * emarginate * smoothstep(notch + 0.02, notch + 0.12, t))
    half = np.where(cx < 0, outer, inner)
    edge = np.abs(cx) / np.maximum(half, 1e-4)
    # Barbs run out from the shaft towards the tip; a few splits open between them.
    along = t * h * 0.9 - np.abs(cx) * w * 0.55
    barbs = np.sin(along * 1.7)
    phase = rng.uniform(0, 1)
    split = np.zeros_like(t)
    for _ in range(splits):
        at = rng.uniform(0.25, 0.92)
        side = rng.choice([-1, 1])
        d = np.abs(along / (h * 0.9) - at + 0.04 * phase)
        split = np.maximum(split, (d < 0.0045) * (np.sign(cx) == side) * smoothstep(0.35, 0.8, edge))
    rag = 0.0
    if fluffy:
        rag = fluffy * (0.5 + 0.5 * np.sin(along * 0.9 + rng.uniform(0, 6))) * smoothstep(0.4, 1.0, edge)
    inside = (edge < 1.0 - rag) & (split < 0.5)
    inside &= t < 0.995
    # Soft antialiased alpha from the edge distance.
    alpha = np.clip((1.0 - rag - edge) * half * w * 0.5, 0, 1) * inside
    shaft_d = np.abs(cx) * w
    shaft_mask = smoothstep(2.6 * shaft_width * (1 - 0.6 * t), 0.6 * shaft_width, shaft_d) * (t < 0.97)
    colour = base[None, None, :] * np.ones((h, w, 1))
    colour = colour * (1 - 0.25 * smoothstep(0.3, 1.0, t))[..., None] + tip_shade * 0.25 * smoothstep(0.3, 1.0, t)[..., None]
    if mottle:
        n = atlas.noise(h, w, w * 0.4, 3)
        colour *= (1 + mottle * n)[..., None]
    if pale_fringe is not None:
        fringe = smoothstep(0.62, 0.95, edge) * smoothstep(0.35, 0.7, t)
        colour = colour * (1 - fringe[..., None]) + pale_fringe * fringe[..., None]
    colour *= (1 + barb_contrast * barbs)[..., None]
    # The downy base is lighter and softer.
    downy = 1 - smoothstep(0.0, down * 1.6, t)
    colour = colour * (1 + 0.3 * downy[..., None])
    colour = colour * (1 - shaft_mask[..., None]) + shaft * shaft_mask[..., None]
    # Height: each vane domes a little away from the shaft, barbs groove it, the shaft is a ridge.
    height = 0.55 * (1 - edge ** 2) * (edge < 1) + 0.12 * barbs + 0.9 * shaft_mask
    rough = 0.82 - 0.22 * shaft_mask - sheen * (1 - edge)
    sl = (slice(y0, y1), slice(x0, x1))
    atlas.colour[sl] = np.where(alpha[..., None] > 0, colour, atlas.colour[sl])
    atlas.alpha[sl] = alpha
    atlas.height[sl] = height * (alpha > 0)
    atlas.rough[sl] = np.clip(rough, 0.3, 1.0)


# ---------------------------------------------------------------- contour feathers on surfaces

def stamp(atlas, cx, cy, length, width, angle, colour, fringe, depth=1.0, shaft=None, streak=0.0, hair=0.0):
    """One small contour feather lying on a surface, pointing along `angle` (radians, in the
    image: 0 is +x). Paints over what is there: later feathers lie on top. Pixel units."""
    r = int(max(length, width) * 0.75) + 3
    x0, x1 = int(cx - r), int(cx + r) + 1
    y0, y1 = int(cy - r), int(cy + r) + 1
    H, W = atlas.size, atlas.size
    if x1 <= 0 or y1 <= 0 or x0 >= W or y0 >= H:
        return
    cx0, cy0 = max(x0, 0), max(y0, 0)
    cx1, cy1 = min(x1, W), min(y1, H)
    ys, xs = np.mgrid[cy0:cy1, cx0:cx1]
    dx, dy = xs - cx, ys - cy
    ca, sa = math.cos(angle), math.sin(angle)
    a = (dx * ca + dy * sa) / (length / 2)       # -1 base .. 1 tip
    b = (-dx * sa + dy * ca) / (width / 2)
    # A rounded leaf, widest past its middle, rounded at the tip.
    half = np.sqrt(np.clip(1 - ((a - 0.15) / 1.15) ** 2, 0, 1)) * (0.75 + 0.25 * np.clip(a, -1, 1))
    e = np.abs(b) / np.maximum(half, 1e-3)
    inside = (e < 1) & (a > -1) & (a < 1)
    if not inside.any():
        return
    # The tip's free edge casts a soft shadow on what is under it.
    shadow = np.clip(1 - np.hypot(np.clip(a - 0.85, 0, None) * 3, e * 0.9) , 0, 1) * (a > 0.6)
    sl = (slice(cy0, cy1), slice(cx0, cx1))
    col = atlas.colour[sl]
    col *= (1 - 0.25 * depth * shadow * (~inside))[..., None]
    soft = np.clip((1 - e) * width * 0.35, 0, 1) * inside
    tip = smoothstep(0.35, 0.95, a)
    edge = smoothstep(0.55, 1.0, e) * smoothstep(0.0, 0.6, a)
    c = colour[None, None, :] * (0.78 + 0.22 * smoothstep(-1, 0.6, a))[..., None]
    if fringe is not None:
        mix = np.clip(edge + 0.6 * tip * smoothstep(0.3, 1.0, e), 0, 1)
        c = c * (1 - mix[..., None]) + fringe * mix[..., None]
    if shaft is not None:
        s = np.exp(-(b * width * 0.5) ** 2 / 1.2) * (a < 0.85)
        c = c * (1 - 0.6 * s[..., None]) + shaft * 0.6 * s[..., None]
    if hair:
        lines = 0.5 + 0.5 * np.sin(b * width * 1.9 + a * 2.0)
        c *= (1 - hair * 0.25 * lines)[..., None]
    if streak:
        c *= (1 - streak * np.exp(-(b * 2.2) ** 2))[..., None]
    col[:] = col * (1 - soft[..., None]) + c * soft[..., None]
    h = atlas.height[sl]
    # Each feather rises towards its free tip: overlapping rows make steps.
    rise = depth * (0.3 + 0.7 * (a + 1) / 2) * (1 - e ** 3)
    h[:] = np.where(inside, 0.15 + rise + 0.05 * np.sin(a * 9 + b * 3), h)
    atlas.rough[sl] = np.where(inside, 0.78 + 0.06 * e, atlas.rough[sl])


def normal_map(height, strength):
    """Tangent-space normals from a height field (rows bottom-up, so +y is up the image)."""
    gx = np.zeros_like(height)
    gy = np.zeros_like(height)
    gx[:, 1:-1] = (height[:, 2:] - height[:, :-2]) * 0.5
    gy[1:-1, :] = (height[2:, :] - height[:-2, :]) * 0.5
    n = np.dstack([-gx * strength, -gy * strength, np.ones_like(height)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n * 0.5 + 0.5


def blur(a, passes=1):
    for _ in range(passes):
        a = (a + np.roll(a, 1, 0) + np.roll(a, -1, 0) + np.roll(a, 1, 1) + np.roll(a, -1, 1)) / 5
    return a


# ---------------------------------------------------------------- the eagle's own regions

BROWN = srgb("#4b3625")
BROWN_DARK = srgb("#37281b")
BROWN_FRINGE = srgb("#80634a")
BROWN_WARM = srgb("#5a412c")
WHITE = srgb("#f1efe9")
WHITE_SHADE = srgb("#cdcac2")
BLACKISH = srgb("#29211b")
YELLOW = srgb("#f0b71d")
YELLOW_DEEP = srgb("#e09a12")
BEAK = srgb("#ecb328")
BEAK_TIP = srgb("#f6dc8a")
TALON = srgb("#151313")
IRIS = srgb("#f4dc72")


def paint_cards(atlas, slots):
    """Every feather slot (eagle.py names them)."""
    f = feather
    f(atlas, slots["primary_a"], BLACKISH * 1.05, BLACKISH * 0.7, srgb("#2c2520"), emarginate=0.55, asym=0.3, notch=0.55, splits=0, width=0.9, sheen=0.08)
    f(atlas, slots["primary_b"], BLACKISH * 1.15, BLACKISH * 0.75, srgb("#30271f"), emarginate=0.45, asym=0.32, notch=0.62, splits=0, width=0.9, sheen=0.08)
    f(atlas, slots["primary_plain"], BROWN_DARK * 1.1, BLACKISH, srgb("#2f261f"), asym=0.36, splits=0, width=0.95, sheen=0.06)
    f(atlas, slots["secondary_a"], BROWN * 0.95, BROWN_DARK, srgb("#4a3a2c"), asym=0.42, splits=0, width=0.98, rounded=0.6, mottle=0.05, sheen=0.05)
    f(atlas, slots["secondary_b"], BROWN * 1.05, BROWN_DARK, srgb("#4e3d2e"), asym=0.44, splits=0, width=0.98, rounded=0.6, mottle=0.06, sheen=0.05)
    f(atlas, slots["tertial"], BROWN_WARM, BROWN_DARK, srgb("#5a4634"), asym=0.48, splits=1, width=0.98, rounded=0.5, pale_fringe=BROWN_FRINGE, mottle=0.06)
    f(atlas, slots["rectrix_a"], WHITE, WHITE_SHADE, srgb("#fbfaf6"), asym=0.45, splits=0, width=0.96, rounded=0.7, barb_contrast=0.05, down=0.2)
    f(atlas, slots["rectrix_b"], WHITE * 0.98, WHITE_SHADE, srgb("#fbfaf6"), asym=0.47, splits=0, width=0.96, rounded=0.7, barb_contrast=0.05, down=0.2)
    f(atlas, slots["covert_a"], BROWN, BROWN_DARK, srgb("#4a3a2c"), asym=0.47, splits=1, width=0.98, rounded=0.4, pale_fringe=BROWN_FRINGE, mottle=0.06)
    f(atlas, slots["covert_b"], BROWN_WARM, BROWN_DARK, srgb("#4f3d2e"), asym=0.48, splits=1, width=0.98, rounded=0.4, pale_fringe=BROWN_FRINGE * 0.95, mottle=0.06)
    f(atlas, slots["primary_covert"], BROWN_DARK, BLACKISH, srgb("#3a2e24"), asym=0.42, splits=1, width=0.96, rounded=0.5, mottle=0.04)
    f(atlas, slots["alula"], BROWN_DARK, BLACKISH, srgb("#3a2e24"), asym=0.35, splits=1, width=0.9)
    f(atlas, slots["contour_a"], BROWN, BROWN_DARK, srgb("#2a1f17"), asym=0.5, splits=1, width=1.0, rounded=0.3, pale_fringe=BROWN_FRINGE, down=0.3)
    f(atlas, slots["contour_b"], BROWN_WARM, BROWN_DARK, srgb("#2a1f17"), asym=0.5, splits=1, width=1.0, rounded=0.3, pale_fringe=BROWN_FRINGE * 0.9, down=0.3)
    f(atlas, slots["scapular"], BROWN_WARM, BROWN_DARK, srgb("#3a2c20"), asym=0.5, splits=1, width=1.0, rounded=0.4, pale_fringe=BROWN_FRINGE, mottle=0.05)
    f(atlas, slots["flank"], BROWN * 0.9, BROWN_DARK, srgb("#2a1f17"), asym=0.5, splits=1, width=1.0, rounded=0.5, fluffy=0.25, down=0.3)
    f(atlas, slots["white_a"], WHITE, WHITE_SHADE, srgb("#ffffff"), asym=0.5, splits=1, width=0.85, rounded=1.6, fluffy=0.15, down=0.25, barb_contrast=0.04)
    f(atlas, slots["hackle"], WHITE * 0.99, WHITE_SHADE, srgb("#ffffff"), asym=0.5, splits=1, width=0.7, rounded=2.4, fluffy=0.2, down=0.25, barb_contrast=0.04)
    f(atlas, slots["undertail"], WHITE, WHITE_SHADE, srgb("#ffffff"), asym=0.5, splits=1, width=0.95, rounded=0.6, fluffy=0.3, down=0.3, barb_contrast=0.04)
    f(atlas, slots["uppertail"], BROWN, BROWN_DARK, srgb("#3a2c20"), asym=0.5, splits=1, width=1.0, rounded=0.5, pale_fringe=BROWN_FRINGE * 0.9)
    f(atlas, slots["trouser_a"], BROWN_DARK * 1.1, BROWN_DARK, srgb("#2a1f17"), asym=0.5, splits=2, width=0.95, rounded=0.8, fluffy=0.55, down=0.35)
    f(atlas, slots["trouser_b"], BROWN * 0.95, BROWN_DARK, srgb("#2a1f17"), asym=0.5, splits=2, width=0.95, rounded=0.8, fluffy=0.6, down=0.35)
    f(atlas, slots["underwing"], BROWN * 0.85, BROWN_DARK, srgb("#3a2c20"), asym=0.5, splits=1, width=1.0, rounded=0.5, pale_fringe=srgb("#7a6550"), mottle=0.12, down=0.25)
    f(atlas, slots["contour_small"], BROWN_DARK, BROWN_DARK, srgb("#2a1f17"), asym=0.5, splits=1, width=1.0, rounded=0.3, pale_fringe=BROWN_FRINGE * 0.85, down=0.3)


def paint_shell(atlas, rect, shell):
    """The body, neck and head surface. `shell` gives the loft's measures: total length `L`, the
    widest girth `G` (unit lengths), and functions mapping (along, around) in units to the region
    (hood white, undertail white, brown back or belly)."""
    x0, y0, x1, y1 = atlas.px(rect)
    W, H = x1 - x0, y1 - y0
    L, G = shell["L"], shell["G"]
    sx, sy = W / L, H / G                     # pixels per unit along and around
    sl = (slice(y0, y1), slice(x0, x1))
    # A soft underlay so gaps between stamps never show raw.
    n = atlas.noise(H, W, 40, 3)
    ys, xs = np.mgrid[0:H, 0:W]
    along = (xs + 0.5) / sx
    around = (ys + 0.5) / sy - G / 2            # 0 on the back's midline, ± round to the belly
    hood = shell["hood"](along, around)          # 0..1, white hood
    under = shell["undertail"](along, around)
    white = np.clip(hood + under, 0, 1)
    base = BROWN[None, None, :] * (1 + 0.08 * n)[..., None]
    atlas.colour[sl] = base * (1 - white[..., None]) + WHITE[None, None, :] * white[..., None]
    atlas.height[sl] = 0.2 + 0.1 * n
    atlas.rough[sl] = 0.85
    atlas.alpha[sl] = 1
    rng = atlas.rng
    # Contour feathers from the rump forwards: the ones nearer the head lie over those behind.
    a = 0.0
    while a < L:
        size = shell["feather_size"](a)            # unit length of a feather here
        girth = shell["girth"](a)
        step = size * 0.42
        count = max(4, int(girth / (size * 0.62)))
        for k in range(count):
            r = (k + rng.uniform(0.1, 0.9) + (0.5 if int(a / step) % 2 else 0)) / count * girth - girth / 2
            aa = a + rng.uniform(-0.25, 0.25) * step
            hw = float(shell["hood"](np.array(aa), np.array(r)))
            uw = float(shell["undertail"](np.array(aa), np.array(r)))
            wht = max(hw, uw)
            jitter = rng.uniform(0.85, 1.15)
            if wht > 0.5:
                # White head and neck feathers: narrow, hair-like, cool grey in their shadows.
                tone = WHITE * rng.uniform(0.93, 1.02)
                stamp(atlas, x0 + aa * sx, y0 + (r + G / 2) * sy, size * 1.25 * jitter * sx, size * 0.55 * sy,
                      math.pi + rng.uniform(-0.12, 0.12) + shell["slant"](aa, r), np.clip(tone, 0, 1), WHITE_SHADE * 1.02,
                      depth=0.45, hair=0.5)
            else:
                tone = BROWN * rng.uniform(0.82, 1.18)
                if abs(r) < girth * 0.3 and shell["back"](aa):
                    tone = BROWN_WARM * rng.uniform(0.85, 1.15)
                fringe = BROWN_FRINGE * rng.uniform(0.75, 1.1) if shell["fringed"](aa, r) else None
                stamp(atlas, x0 + aa * sx, y0 + (r + G / 2) * sy, size * jitter * sx, size * 0.78 * sy,
                      math.pi + rng.uniform(-0.15, 0.15) + shell["slant"](aa, r), np.clip(tone, 0, 1), fringe,
                      depth=1.0, shaft=BROWN_DARK * 0.8)
        a += step
    # The face: lores bare-ish and greyish-white with fine bristles, set by the shell's mask.
    face = shell["lores"](along, around)
    atlas.colour[sl] = atlas.colour[sl] * (1 - face[..., None] * 0.4) + srgb("#d9d4c8")[None, None, :] * face[..., None] * 0.4
    atlas.height[sl] = atlas.height[sl] * (1 - 0.6 * face)


def paint_wingbase(atlas, rect, along=640.0, across=3900.0):
    """The covert-clad leading part of the wing, top and underside alike: rows of small coverts
    pointing back (towards v = 0), smallest at the leading edge (v = 1). `along` and `across` are the
    pixels per unit along the span (u) and across the chord (v): the loft stretches the region about
    six to one, so each covert is painted that much longer across than along to come out round."""
    x0, y0, x1, y1 = atlas.px(rect)
    W, H = x1 - x0, y1 - y0
    sl = (slice(y0, y1), slice(x0, x1))
    n = atlas.noise(H, W, 24, 3)
    atlas.colour[sl] = BROWN_DARK[None, None, :] * (1 + 0.08 * n)[..., None]
    atlas.height[sl] = 0.2
    atlas.alpha[sl] = 1
    atlas.rough[sl] = 0.85
    rng = atlas.rng
    v = 1.0
    while v > -0.05:
        unit = 0.016 + 0.026 * (1 - v)              # covert length here, bird units
        length, width = unit * across * 0.95, unit * 0.85 * along
        count = int(W / (width * 0.62)) + 1
        for k in range(count):
            u = (k + rng.uniform(0.15, 0.85)) / count * W
            tone = BROWN * rng.uniform(0.82, 1.18)
            fringe = BROWN_FRINGE * rng.uniform(0.75, 1.05) if rng.uniform() < 0.75 else None
            stamp(atlas, x0 + u, y0 + v * H, length * rng.uniform(0.9, 1.1), width,
                  -math.pi / 2 + rng.uniform(-0.04, 0.04), np.clip(tone, 0, 1), fringe, depth=0.9, shaft=BROWN_DARK)
        v -= unit * across * 0.42 / H


def cells(atlas, h, w, cell, rng):
    """Distance to the nearest and second-nearest jittered seed: scales."""
    gh, gw = int(h / cell) + 2, int(w / cell) + 2
    seeds = (np.mgrid[0:gh, 0:gw].transpose(1, 2, 0) + rng.uniform(0.1, 0.9, (gh, gw, 2))) * cell
    ys, xs = np.mgrid[0:h, 0:w]
    gy, gx = (ys // cell).astype(int), (xs // cell).astype(int)
    d1 = np.full((h, w), 1e9)
    d2 = np.full((h, w), 1e9)
    for oy in (-1, 0, 1):
        for ox in (-1, 0, 1):
            sy = np.clip(gy + oy, 0, gh - 1)
            sx = np.clip(gx + ox, 0, gw - 1)
            p = seeds[sy, sx]
            d = np.hypot(ys - p[..., 0], xs - p[..., 1])
            closer = d < d1
            d2 = np.where(closer, d1, np.minimum(d2, d))
            d1 = np.where(closer, d, d1)
    return d1, d2


def paint_scales(atlas, rect):
    """Yellow reticulate scales for the tarsus and toes (u round, v along); large transverse scutes
    across the top (u near 0.5) towards the end (v near 1), as on the toes before the talons."""
    x0, y0, x1, y1 = atlas.px(rect)
    W, H = x1 - x0, y1 - y0
    rng = atlas.rng
    sl = (slice(y0, y1), slice(x0, x1))
    d1, d2 = cells(atlas, H, W, 11, rng)
    crack = smoothstep(0.0, 2.2, d2 - d1)
    ys, xs = np.mgrid[0:H, 0:W]
    v = (ys + 0.5) / H
    u = (xs + 0.5) / W
    # Scutes: bands across the top.
    top = np.exp(-((u - 0.5) / 0.16) ** 2)
    band = np.abs(np.sin(v * math.pi * 16))
    scute = top * smoothstep(0.35, 0.6, v)
    crack = crack * (1 - scute) + smoothstep(0.0, 0.18, band) * scute
    dome = np.clip(1 - (d1 / 9) ** 2, 0, 1)
    n = atlas.noise(H, W, 30, 2)
    colour = YELLOW[None, None, :] * (0.92 + 0.1 * n)[..., None]
    colour = colour * (0.6 + 0.4 * crack)[..., None]
    under = smoothstep(0.75, 1.0, np.abs(u - 0.5) * 2)
    colour = colour * (1 - 0.15 * under[..., None]) + YELLOW_DEEP * 0.15 * under[..., None]
    atlas.colour[sl] = colour
    atlas.height[sl] = 0.5 * crack + 0.35 * dome * (1 - scute) + 0.2 * scute * smoothstep(0, 0.2, band)
    atlas.alpha[sl] = 1
    atlas.rough[sl] = 0.5 + 0.15 * (1 - crack)


def paint_beak(atlas, rect):
    """Horn: u round the beak (0.5 on the culmen), v from the cere (0) to the tip (1). The cere is
    the first fifth, waxy and a little deeper yellow."""
    x0, y0, x1, y1 = atlas.px(rect)
    W, H = x1 - x0, y1 - y0
    sl = (slice(y0, y1), slice(x0, x1))
    ys, xs = np.mgrid[0:H, 0:W]
    v = (ys + 0.5) / H
    u = (xs + 0.5) / W
    n = atlas.noise(H, W, 20, 3)
    streak = atlas.noise(H, W, 6, 1)
    colour = BEAK[None, None, :] * (1 + 0.05 * n + 0.03 * streak)[..., None]
    pale = smoothstep(0.55, 1.0, v) ** 1.5
    colour = colour * (1 - pale[..., None] * 0.45) + BEAK_TIP * pale[..., None] * 0.45
    cere = 1 - smoothstep(0.17, 0.22, v)
    colour = colour * (1 - cere[..., None]) + YELLOW_DEEP * 1.02 * cere[..., None]
    # The nostril, an oval opening each side of the cere.
    for side in (0.22, 0.78):
        d = np.hypot((u - side) / 0.05, (v - 0.1) / 0.045)
        hole = 1 - smoothstep(0.7, 1.0, d)
        colour = colour * (1 - hole[..., None] * 0.85) + srgb("#3a2a18") * hole[..., None] * 0.85
    atlas.colour[sl] = np.clip(colour, 0, 1)
    atlas.height[sl] = 0.3 + 0.08 * streak - 0.3 * (1 - smoothstep(0.15, 0.2, v)) * 0 + 0.2 * smoothstep(0.17, 0.2, v) * (1 - smoothstep(0.2, 0.24, v))
    atlas.alpha[sl] = 1
    atlas.rough[sl] = 0.36 + 0.12 * cere - 0.06 * pale


def paint_eye(atlas, rect):
    """Planar: the iris centred, pupil black, radial fibres, a darker limbal ring."""
    x0, y0, x1, y1 = atlas.px(rect)
    W, H = x1 - x0, y1 - y0
    sl = (slice(y0, y1), slice(x0, x1))
    ys, xs = np.mgrid[0:H, 0:W]
    dx = (xs + 0.5) / W * 2 - 1
    dy = (ys + 0.5) / H * 2 - 1
    r = np.hypot(dx, dy)
    ang = np.arctan2(dy, dx)
    fibres = 0.5 + 0.5 * np.sin(ang * 48 + 3 * np.sin(ang * 7)) * np.sin(ang * 23)
    colour = IRIS[None, None, :] * (0.88 + 0.14 * fibres)[..., None]
    colour *= (1 - 0.35 * smoothstep(0.5, 0.72, r))[..., None]
    ring = smoothstep(0.62, 0.74, r)
    colour = colour * (1 - ring[..., None]) + srgb("#4a3b20") * ring[..., None]
    pupil = 1 - smoothstep(0.26, 0.3, r)
    colour = colour * (1 - pupil[..., None]) + np.array([0.01, 0.01, 0.012]) * pupil[..., None]
    atlas.colour[sl] = colour
    atlas.height[sl] = 0
    atlas.alpha[sl] = 1
    atlas.rough[sl] = 0.04


def paint_flat(atlas, rect, colour, rough, tip=None):
    """A plain region (talons: dark horn paling a little to the tip along v)."""
    x0, y0, x1, y1 = atlas.px(rect)
    W, H = x1 - x0, y1 - y0
    sl = (slice(y0, y1), slice(x0, x1))
    ys = np.mgrid[0:H, 0:W][0]
    v = (ys + 0.5) / H
    n = atlas.noise(H, W, 12, 2)
    c = colour[None, None, :] * (1 + 0.06 * n)[..., None]
    if tip is not None:
        t = smoothstep(0.6, 1.0, v)
        c = c * (1 - t[..., None]) + tip * t[..., None]
    atlas.colour[sl] = c
    atlas.height[sl] = 0.2 * n
    atlas.alpha[sl] = 1
    atlas.rough[sl] = rough


def bleed(atlas, passes=6):
    """Spread colour into transparent texels so mipmaps of the feather cards don't fringe dark."""
    c = atlas.colour.copy()
    known = (atlas.alpha > 0.01).astype(float)
    for _ in range(passes):
        acc = np.zeros_like(c)
        cnt = np.zeros_like(known)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            acc += np.roll(np.roll(c * known[..., None], dy, 0), dx, 1)
            cnt += np.roll(np.roll(known, dy, 0), dx, 1)
        fill = (known == 0) & (cnt > 0)
        c[fill] = acc[fill] / cnt[fill][:, None]
        known = np.where(fill, 1.0, known)
    atlas.colour = c
