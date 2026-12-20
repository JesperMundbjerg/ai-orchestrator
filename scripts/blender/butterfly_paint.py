# Procedural paint for the founder's peacock butterfly (scripts/blender/butterfly.py): one 2048 px
# atlas painted with numpy, deterministic. Layers: base colour with alpha (the wings' outline and
# the fur's strands are cut out by it), a height field (turned into the normal map), roughness, and
# a mask of the structural blue scales (`iris`), which `specular` turns into the wings' specular
# colour: those scales flash blue when the light catches them. No photo pixels: every scale, vein,
# hair and facet is drawn here.
#
# The wings are painted scale by scale: rows of overlapping scales radiate from each wing's base,
# each scale one colour (sampled at its middle), so the eyespots' edges are a mosaic of scales, as on
# the real wing, and the eyespots' blue is scattered single blue scales on black. Images are rows
# bottom-up (row 0 is UV v = 0), as Blender stores pixels. Rects are UV (x0, y0, x1, y1) in 0..1.
import math

import numpy as np

import butterfly_wings as W

SIZE = 2048
RECT_FORE_UP = (0.0, 0.72, 0.5, 1.0)
RECT_FORE_DN = (0.5, 0.72, 1.0, 1.0)
RECT_HIND_UP = (0.0, 0.42, 0.5, 0.72)
RECT_HIND_DN = (0.5, 0.42, 1.0, 0.72)
RECT_BODY = (0.0, 0.0, 0.5, 0.42)
RECT_FUR = (0.5, 0.21, 1.0, 0.42)
RECT_EYE = (0.5, 0.0, 0.625, 0.125)
RECT_LEG = (0.625, 0.0, 0.75, 0.21)
RECT_ANTENNA = (0.75, 0.0, 0.875, 0.21)
FUR_KINDS = 8

FORE_BASE = np.array([0.05, -0.058])
HIND_BASE = np.array([0.045, 0.0])
# Scale rows (radial spacing) and scales along a row, in units.
ROW, ACROSS = 0.0052, 0.004


def srgb(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)])


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    t = np.asarray(t)[..., None]
    return a * (1 - t) + b * t


def hash01(ix, iz, seed):
    """A deterministic hash of integer lattice points to 0..1."""
    h = (np.asarray(ix, dtype=np.int64) * 374761393 + np.asarray(iz, dtype=np.int64) * 668265263 + seed * 1442695041) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    h = h ^ (h >> 16)
    return h.astype(np.float64) / 4294967296.0


def vnoise(x, z, seed, octaves=3):
    """Smooth value noise in -1..1 at coordinates (features about 1 unit), octaves halving."""
    out = np.zeros(np.shape(x))
    amp, total = 1.0, 0.0
    for o in range(octaves):
        f = 2.0 ** o
        xs, zs = np.asarray(x) * f, np.asarray(z) * f
        x0, z0 = np.floor(xs), np.floor(zs)
        fx, fz = xs - x0, zs - z0
        fx, fz = fx * fx * (3 - 2 * fx), fz * fz * (3 - 2 * fz)
        s = seed + 7919 * o
        a, b = hash01(x0, z0, s), hash01(x0 + 1, z0, s)
        c, d = hash01(x0, z0 + 1, s), hash01(x0 + 1, z0 + 1, s)
        out += amp * ((a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz)
        total += amp
        amp *= 0.5
    return (out / total) * 2 - 1


class Atlas:
    def __init__(self):
        self.colour = np.zeros((SIZE, SIZE, 3))
        self.alpha = np.zeros((SIZE, SIZE))
        self.height = np.zeros((SIZE, SIZE))
        self.rough = np.full((SIZE, SIZE), 0.8)
        self.iris = np.full((SIZE, SIZE), 0.0)

    def px(self, rect):
        x0, y0, x1, y1 = rect
        return int(round(x0 * SIZE)), int(round(y0 * SIZE)), int(round(x1 * SIZE)), int(round(y1 * SIZE))


# ------------------------------------------------------------------ wing UVs

def wing_map(rect, box):
    """Pixels per unit and the pixel origin of a wing's box in its panel (uniform scale, centred)."""
    x0, y0, x1, y1 = [v * SIZE for v in rect]
    bx0, bz0, bx1, bz1 = box
    ppu = min((x1 - x0) / (bx1 - bx0), (y1 - y0) / (bz1 - bz0))
    ox = x0 + ((x1 - x0) - (bx1 - bx0) * ppu) / 2
    oy = y0 + ((y1 - y0) - (bz1 - bz0) * ppu) / 2
    return ppu, ox, oy


def wing_uv(rect, box, x, z):
    """The atlas UV of a point (x, z) of a right wing lying flat; forward (-z) is up the image."""
    ppu, ox, oy = wing_map(rect, box)
    return ((ox + (x - box[0]) * ppu) / SIZE, (oy + (box[3] - z) * ppu) / SIZE)


def wing_grid(rect, box):
    """Every pixel of a panel and its wing coordinates."""
    ppu, ox, oy = wing_map(rect, box)
    c0, r0, c1, r1 = [int(round(v * SIZE)) for v in rect]
    cols, rows = np.meshgrid(np.arange(c0, c1), np.arange(r0, r1))
    x = box[0] + (cols + 0.5 - ox) / ppu
    z = box[3] - (rows + 0.5 - oy) / ppu
    return (r0, r1, c0, c1), x, z, ppu


# ------------------------------------------------------------------ the scales

def scales(x, z, base, seed):
    """Each pixel's scale: its middle (x, z), where in it the pixel lies (0 at its root, 1 at its
    tip; 0..1 across) and a per-scale random number."""
    dx, dz = x - base[0], z - base[1]
    r = np.hypot(dx, dz)
    th = np.arctan2(dz, dx)
    n = np.floor(r / ROW)
    rc = (n + 0.5) * ROW
    odd = np.mod(n, 2) * 0.5
    s = rc * th / ACROSS + odd
    k = np.floor(s)
    thc = (k + 0.5 - odd) * ACROSS / np.maximum(rc, 1e-6)
    xc, zc = base[0] + rc * np.cos(thc), base[1] + rc * np.sin(thc)
    along = (r - n * ROW) / ROW
    across = s - k
    rnd = hash01(n, k, seed)
    return xc, zc, along, across, rnd


def shingle(along, across):
    """A scale's relief: rising from its root (under the scale before it) to its rounded, finely
    toothed tip, then the shadowed step down onto the next row."""
    w = 2 * across - 1
    tip = 1 - 0.32 * w * w - 0.04 * (np.abs(np.sin(across * math.pi * 4)))
    on = along < tip
    h = np.where(on, 0.25 + 0.75 * along / np.maximum(tip, 1e-3), 0.05)
    h *= 1 - 0.35 * w ** 4
    shade = np.where(on, 0.86 + 0.14 * along / np.maximum(tip, 1e-3), 0.66) * (1 - 0.1 * w ** 6)
    return h, shade


def ellipse(x, z, cx, cz, rx, rz, angle):
    c, s = math.cos(angle), math.sin(angle)
    u, v = (x - cx) * c + (z - cz) * s, -(x - cx) * s + (z - cz) * c
    return np.hypot(u / rx, v / rz), u / rx, v / rz


def outer_margin(poly, a, b):
    """The run of the outline from the point nearest a to the point nearest b (the outer margin)."""
    i = int(np.argmin(np.linalg.norm(poly - np.asarray(a), axis=1)))
    j = int(np.argmin(np.linalg.norm(poly - np.asarray(b), axis=1)))
    return poly[i:j + 1] if i <= j else np.vstack([poly[i:], poly[:j + 1]])


def vein_distance(veins, cell, x, z):
    d = W.polyline_distance(list(cell) + [cell[0]], x, z)
    for line in veins.values():
        d = np.minimum(d, W.polyline_distance(W.smooth_line(line), x, z))
    return d


def hair(x, z, base, seed):
    """Fine hairs lying out from the wing's base: streaks along the radius."""
    dx, dz = x - base[0], z - base[1]
    r, th = np.hypot(dx, dz), np.arctan2(dz, dx)
    return vnoise(r * 60, th * 260, seed, 2) * 0.6 + vnoise(r * 25, th * 520, seed + 1, 1) * 0.4


# Colours (sRGB values, as painted). The peacock: a deep red ground, black and cream on the
# costa, the forewing eye with its yellow, maroon, lilac-blue and white, the hindwing eye with its
# black, cobalt and azure scales and grey-cream ring; smoky brown margins; a near-black underside.
RED, RED_HI, RED_DEEP = srgb("#a8231b"), srgb("#c23a22"), srgb("#7c1a16")
BASE_BROWN, HAIR_BROWN = srgb("#2f211c"), srgb("#6a4a3a")
BLACK, SOOT = srgb("#120e0f"), srgb("#1e1715")
CREAM, YELLOW, OCHRE = srgb("#efe0a6"), srgb("#e8bf45"), srgb("#c98d2c")
MAROON = srgb("#4e1517")
LILAC, BLUE, AZURE, COBALT = srgb("#a9a4dc"), srgb("#4a63d8"), srgb("#6f9cf5"), srgb("#2b4fc8")
WHITE = srgb("#efece2")
GREY_RING = srgb("#cbc3b2")
SMOKE, SMOKE_LIGHT = srgb("#3f302b"), srgb("#6e5d54")
UNDER, UNDER_LIGHT, UNDER_GREY = srgb("#1b1411"), srgb("#3b2f29"), srgb("#5a4b42")


def paint_wing(atlas, rect, outline, box, base, veins, cell, upper, fore, seed):
    (r0, r1, c0, c1), x, z, ppu = wing_grid(rect, box)
    sd = W.signed_distance(outline, x, z)
    xc, zc, along, across, rnd = scales(x, z, base, seed)
    relief, shade = shingle(along, across)
    # The pattern, sampled at each scale's middle: one colour per scale.
    if fore:
        margin = outer_margin(outline, (0.775, -0.294), (0.615, 0.118))
        costa = outline[:int(np.argmin(np.linalg.norm(outline - np.array([0.775, -0.294]), axis=1))) + 1]
    else:
        margin = outer_margin(outline, (0.54, 0.0), (0.11, 0.405))
        costa = outline[:int(np.argmin(np.linalg.norm(outline - np.array([0.54, 0.0]), axis=1))) + 1]
    dm = W.polyline_distance(margin, xc, zc)
    dc = W.polyline_distance(costa, xc, zc)
    db = np.hypot(xc - base[0], zc - base[1])
    wob = vnoise(xc * 30, zc * 30, seed + 3, 2)
    iris = np.full(x.shape, 0.08)
    rough = np.full(x.shape, 0.62)
    if upper and fore:
        col = mix(RED, RED_HI, smoothstep(0.25, 0.0, np.hypot(xc - 0.43, zc + 0.04)) * 0.8)
        col = mix(col, RED_DEEP, smoothstep(0.0, 0.08, -sd) * 0.0 + smoothstep(0.1, 0.0, dm) * 0.3)
        # Base: dark, with brown hairs over it.
        bt = smoothstep(0.24, 0.06, db + wob * 0.025)
        col = mix(col, mix(BASE_BROWN, HAIR_BROWN, 0.5 + 0.5 * hair(xc, zc, base, seed + 5)), bt)
        # The costa: dark grey-brown with fine cream striae out to the first black blotch.
        stria = (np.sin((xc - 0.05) / 0.0125 * 2 * math.pi + wob) > 0.55).astype(float)
        ct = smoothstep(0.032, 0.018, dc) * smoothstep(0.08, 0.12, xc) * smoothstep(0.33, 0.30, xc)
        col = mix(col, mix(SOOT, CREAM, stria * 0.85), ct)
        # Two black blotches on the costa with a cream patch between them.
        e1, _, _ = ellipse(xc, zc, 0.36, -0.205, 0.062, 0.058, -0.26)
        col = mix(col, BLACK, smoothstep(1.05, 0.9, e1 + wob * 0.06))
        y1, _, _ = ellipse(xc, zc, 0.452, -0.228, 0.032, 0.05, -0.26)
        col = mix(col, mix(CREAM, YELLOW, 0.35), smoothstep(1.05, 0.85, y1 + wob * 0.08))
        e2, _, _ = ellipse(xc, zc, 0.512, -0.236, 0.026, 0.046, -0.26)
        col = mix(col, BLACK, smoothstep(1.05, 0.88, e2 + wob * 0.06))
        # The eye, near the apex.
        rho, eu, ev = ellipse(xc, zc, 0.64, -0.198, 0.142, 0.096, -0.22)
        rho = rho + wob * 0.05
        inside = smoothstep(1.06, 0.96, rho)
        eye = mix(MAROON, RED_DEEP, smoothstep(0.5, 0.0, rho) * 0.6)
        # Its proximal (inner) part is yellow fading to cream, with ochre at its heart.
        yt = smoothstep(0.1, -0.45, eu) * smoothstep(1.05, 0.75, rho)
        eye = mix(eye, mix(OCHRE, mix(YELLOW, CREAM, smoothstep(0.4, 1.0, rho)), smoothstep(0.1, 0.6, rho)), yt)
        # The distal crescent: lilac and blue scales on black, with white flecks.
        cres = smoothstep(0.38, 0.5, rho) * smoothstep(0.98, 0.86, rho) * smoothstep(-0.35, 0.05, eu)
        pick = rnd
        blue = np.where(pick < 0.42, 1.0, 0.0) * cres
        lil = np.where((pick >= 0.42) & (pick < 0.7), 1.0, 0.0) * cres
        eye = mix(eye, BLACK, cres * 0.85)
        eye = mix(eye, BLUE, blue)
        eye = mix(eye, LILAC, lil)
        white = (smoothstep(0.055, 0.03, np.hypot(eu - 0.45, ev - 0.35)) + smoothstep(0.05, 0.028, np.hypot(eu - 0.62, ev + 0.05)) + smoothstep(0.045, 0.025, np.hypot(eu - 0.2, ev - 0.62))) * (rnd > 0.2)
        eye = mix(eye, WHITE, np.clip(white, 0, 1))
        # A black ring closes it on its distal and lower side.
        ring = smoothstep(0.9, 0.98, rho) * smoothstep(1.12, 1.02, rho) * smoothstep(-0.5, 0.2, eu)
        eye = mix(eye, BLACK, ring)
        col = mix(col, eye, inside)
        col = mix(col, BLACK, ring * (1 - inside))
        iris = iris + (blue + lil * 0.8) * inside * 0.92 + cres * inside * 0.1
        rough = np.where((blue + lil) * inside > 0.5, 0.36, rough)
        # Smoky outer margin with a paler submarginal line; two white dots under the apex.
        band = smoothstep(0.05, 0.034, dm + wob * 0.006)
        col = mix(col, mix(SMOKE, SMOKE_LIGHT, smoothstep(0.012, 0.0, np.abs(dm - 0.03)) * 0.6), band)
        dots = smoothstep(0.0075, 0.005, np.hypot(xc - 0.748, zc + 0.252)) + smoothstep(0.0065, 0.0045, np.hypot(xc - 0.742, zc + 0.226))
        col = mix(col, WHITE, np.clip(dots, 0, 1))
    elif upper:
        col = mix(RED, RED_HI, smoothstep(0.2, 0.0, np.hypot(xc - 0.25, zc - 0.06)) * 0.6)
        bt = smoothstep(0.2, 0.06, db + wob * 0.02)
        inner = smoothstep(0.05, 0.0, xc - 0.04 - (zc + 0.05) * 0.12)
        col = mix(col, mix(BASE_BROWN, HAIR_BROWN, 0.5 + 0.5 * hair(xc, zc, base, seed + 5)), np.clip(bt + inner * 0.7, 0, 1))
        # The outer half is dark smoky brown, the eye set in it near the costa.
        dark = smoothstep(0.2, 0.13, dm + wob * 0.02) + smoothstep(0.22, 0.3, np.hypot(xc - 0.1, zc - 0.36)) * smoothstep(0.32, 0.0, xc - 0.1) * 0.0
        col = mix(col, SMOKE, np.clip(dark, 0, 1) * 0.92)
        col = mix(col, SMOKE, smoothstep(0.24, 0.32, zc) * 0.85)
        rho, eu, ev = ellipse(xc, zc, 0.405, 0.075, 0.118, 0.106, 0.35)
        rho = rho + wob * 0.04
        disc = smoothstep(0.66, 0.6, rho)
        ring = smoothstep(0.6, 0.66, rho) * smoothstep(1.0, 0.92, rho)
        edge = smoothstep(0.9, 0.98, rho) * smoothstep(1.16, 1.04, rho)
        bluering = smoothstep(0.18, 0.28, rho) * smoothstep(0.62, 0.5, rho)
        blue = np.where(rnd < 0.5, 1.0, 0.0) * bluering
        azure = np.where((rnd >= 0.5) & (rnd < 0.74), 1.0, 0.0) * bluering
        cob = np.where(rnd < 0.1, 1.0, 0.0) * smoothstep(0.2, 0.1, rho)
        eye = BLACK * np.ones_like(col)
        eye = mix(eye, COBALT, blue + cob)
        eye = mix(eye, AZURE, azure)
        col = mix(col, eye, disc)
        col = mix(col, mix(GREY_RING, CREAM, smoothstep(0.62, 0.95, rho) * 0.4) * (0.94 + 0.12 * rnd[..., None]), ring)
        col = mix(col, BLACK, edge * 0.92)
        iris = iris + (blue + azure + cob) * disc * 0.95
        rough = np.where((blue + azure + cob) * disc > 0.5, 0.34, rough)
        band = smoothstep(0.045, 0.03, dm + wob * 0.006)
        col = mix(col, mix(srgb("#2e2320"), SMOKE_LIGHT, smoothstep(0.01, 0.0, np.abs(dm - 0.026)) * 0.5), band)
    else:
        # Underside: near-black brown, wavy dark striae across the radius, a paler postdiscal zone,
        # a little white spot at the cell's end; the bark-like side it shows at rest.
        r = db / (0.78 if fore else 0.5)
        edge = 0.55 + 0.08 * vnoise(xc * 12, zc * 12, seed + 8, 2)
        col = mix(UNDER, UNDER_LIGHT, smoothstep(edge - 0.02, edge + 0.03, r) * 0.9)
        col = mix(col, UNDER_GREY, smoothstep(0.1, 0.0, dm) * 0.45)
        col = mix(col, BLACK, smoothstep(edge + 0.01, edge - 0.01, r) * smoothstep(edge - 0.08, edge - 0.01, r) * 0.8)
        st = np.sin(db / 0.0029 * 2 * math.pi + vnoise(xc * 16, zc * 16, seed + 9, 3) * 14 + vnoise(xc * 60, zc * 60, seed + 10, 1) * 3)
        col = mix(col, BLACK, (st > 0.78) * 0.6)
        col = mix(col, UNDER_GREY * 1.15, (rnd > 0.9) * 0.55)
        col = mix(col, BASE_BROWN * 0.6, smoothstep(0.3, 0.08, r) * 0.6)
        spot = (0.39, -0.12) if fore else (0.25, 0.075)
        col = mix(col, WHITE * 0.92, smoothstep(0.009, 0.006, np.hypot(xc - spot[0], zc - spot[1])))
        rough[:] = 0.72
        iris[:] = 0.04
    # Per-scale variation, the veins under the scales, and the scale's own light and shade.
    col = col * (0.9 + 0.2 * rnd)[..., None]
    dv = vein_distance(veins, cell, x, z)
    vein = smoothstep(0.0042, 0.0018, dv)
    vs = 0.5 if not upper else 0.22 + 0.4 * smoothstep(0.06, 0.02, dm)
    vs = 0.3 if not upper else vs
    col = mix(col, col * (1.3 if not upper else 0.6), vein * vs)
    col = col * shade[..., None]
    height = relief * 0.32 + vein * 0.45
    # The fringe past the margin: fine cilia, pale and dark in turn; the outline cut sharp elsewhere.
    alpha = (sd <= 0).astype(float)
    fringe = (sd > 0) & (sd < W.FRINGE)
    dx, dz = x - base[0], z - base[1]
    th = np.arctan2(dz, dx) * np.hypot(dx, dz)
    strand = 0.5 + 0.5 * np.sin(th / 0.0019 * 2 * math.pi + vnoise(x * 80, z * 80, seed + 13, 1) * 2)
    keep = fringe & (strand > 0.35 + sd / W.FRINGE * 0.6)
    alpha = np.where(keep, 1.0, alpha)
    fcol = mix(SMOKE_LIGHT if upper else UNDER_GREY, CREAM * 0.85, (np.sin(th / 0.012 * 2 * math.pi) > 0.3) * 0.5)
    col = np.where(fringe[..., None], fcol, col)
    height = np.where(fringe, 0.3 * strand, height)
    sl = (slice(r0, r1), slice(c0, c1))
    atlas.colour[sl] = np.clip(col, 0, 1)
    atlas.alpha[sl] = alpha
    atlas.height[sl] = height
    atlas.rough[sl] = rough
    atlas.iris[sl] = np.clip(iris, 0, 1)


def paint_wings(atlas, seed):
    paint_wing(atlas, RECT_FORE_UP, W.FORE_OUTLINE, W.FORE_BOX, FORE_BASE, W.FORE_VEINS, W.FORE_CELL, True, True, seed)
    paint_wing(atlas, RECT_FORE_DN, W.FORE_OUTLINE, W.FORE_BOX, FORE_BASE, W.FORE_VEINS, W.FORE_CELL, False, True, seed + 1)
    paint_wing(atlas, RECT_HIND_UP, W.HIND_OUTLINE, W.HIND_BOX, HIND_BASE, W.HIND_VEINS, W.HIND_CELL, True, False, seed + 2)
    paint_wing(atlas, RECT_HIND_DN, W.HIND_OUTLINE, W.HIND_BOX, HIND_BASE, W.HIND_VEINS, W.HIND_CELL, False, False, seed + 3)


# ------------------------------------------------------------------ body, fur, eyes, legs, antennae

def region(atlas, rect):
    c0, r0, c1, r1 = atlas.px(rect)
    v, u = np.meshgrid((np.arange(r0, r1) - r0 + 0.5) / (r1 - r0), (np.arange(c0, c1) - c0 + 0.5) / (c1 - c0), indexing="ij")
    return (slice(r0, r1), slice(c0, c1)), u, v


def paint_body(atlas, seed, head_end, thorax_end):
    """The lofted body: u along it (0 the face, 1 the abdomen's tip), v round it (0 and 1 the back's
    midline). Hairy all over: rusty hair over a dark thorax, the abdomen ringed at its segments."""
    sl, u, v = region(atlas, RECT_BODY)
    back = 0.5 + 0.5 * np.cos(v * 2 * math.pi)
    strands = vnoise(u * 90, v * 900, seed, 2) * 0.6 + vnoise(u * 40, v * 1600, seed + 1, 1) * 0.4
    col = mix(SOOT, srgb("#3a2a22"), back * 0.6)
    thor = smoothstep(head_end - 0.02, head_end + 0.02, u) * smoothstep(thorax_end + 0.03, thorax_end - 0.03, u)
    col = mix(col, mix(srgb("#5a3424"), srgb("#8a5634"), 0.5 + 0.5 * strands), thor * smoothstep(0.1, 0.6, back))
    head = smoothstep(head_end + 0.02, head_end - 0.02, u)
    col = mix(col, mix(srgb("#2a1d18"), srgb("#6a4632"), 0.5 + 0.5 * strands), head * 0.8)
    seg = (u - thorax_end) / (1 - thorax_end)
    ring = smoothstep(0.035, 0.0, np.abs(np.mod(seg * 7, 1) - 0.5) - 0.44) * (seg > 0.05)
    col = mix(col, srgb("#4d3a2e"), ring * 0.35)
    col = col * (0.85 + 0.3 * (0.5 + 0.5 * strands))[..., None]
    atlas.colour[sl] = np.clip(col, 0, 1)
    atlas.alpha[sl] = 1
    atlas.height[sl] = 0.5 + 0.5 * strands
    atlas.rough[sl] = 0.82
    atlas.iris[sl] = 0.02


def paint_fur(atlas, seed):
    """Tufts of hair for the fur cards: FUR_KINDS columns, roots at the bottom, tips at the top."""
    c0, r0, c1, r1 = atlas.px(RECT_FUR)
    w = (c1 - c0) // FUR_KINDS
    h = r1 - r0
    rng = np.random.RandomState(seed)
    palettes = [("#6a3a22", "#a86a3e"), ("#5c3020", "#9a5c36"), ("#7a4a2c", "#c08a5a"), ("#4a2a1c", "#8a5a3a"),
                ("#2a1e1a", "#5a4438"), ("#352620", "#6e584a"), ("#5e5246", "#a89a88"), ("#3e342e", "#8a7c6e")]
    yy, xx = np.meshgrid(np.arange(h) + 0.5, np.arange(w) + 0.5, indexing="ij")
    for k in range(FUR_KINDS):
        col = np.zeros((h, w, 3))
        alpha = np.zeros((h, w))
        height = np.zeros((h, w))
        root, tip = srgb(palettes[k][0]), srgb(palettes[k][1])
        for _ in range(110):
            x0 = rng.uniform(0.15, 0.85) * w
            length = rng.uniform(0.55, 1.0) * h
            lean = rng.uniform(-0.25, 0.25) * w
            bend = rng.uniform(-0.12, 0.12) * w
            width = rng.uniform(0.9, 1.7)
            t = np.clip(yy / length, 0, 1)
            cx = x0 + lean * t + bend * t * t
            d = np.abs(xx - cx)
            wd = width * (1 - 0.8 * t)
            on = (d < wd) & (yy < length)
            shade = 1 - d / np.maximum(wd, 1e-3)
            c = mix(root, tip, t ** 1.4) * (0.75 + 0.35 * rng.uniform())
            col = np.where(on[..., None], c, col)
            alpha = np.where(on, 1.0, alpha)
            height = np.where(on, np.maximum(height, shade), height)
        sl = (slice(r0, r1), slice(c0 + k * w, c0 + (k + 1) * w))
        atlas.colour[sl] = col
        atlas.alpha[sl] = alpha
        atlas.height[sl] = height
        atlas.rough[sl] = 0.85
        atlas.iris[sl] = 0.02


def fur_rect(k):
    x0, y0, x1, y1 = RECT_FUR
    w = (x1 - x0) / FUR_KINDS
    return (x0 + k * w + 0.002, y0 + 0.003, x0 + (k + 1) * w - 0.002, y1 - 0.003)


def paint_eye(atlas, seed):
    """A compound eye: dark olive-brown hexagonal facets, glossy."""
    sl, u, v = region(atlas, RECT_EYE)
    s = 46.0
    qx, qy = u * s, v * s / math.sqrt(3) * 2
    # Nearest centre on a hex lattice (two offset rectangular lattices).
    ax, ay = np.round(qx), np.round(qy / 2) * 2
    bx, by = np.floor(qx) + 0.5, np.floor(qy / 2) * 2 + 1
    da = np.hypot(qx - ax, (qy - ay) * math.sqrt(3) / 2)
    dbb = np.hypot(qx - bx, (qy - by) * math.sqrt(3) / 2)
    d = np.minimum(da, dbb)
    facet = 1 - smoothstep(0.3, 0.55, d)
    r = np.hypot(u - 0.5, v - 0.5)
    col = mix(srgb("#3a3524"), srgb("#191710"), smoothstep(0.1, 0.5, r))
    col = mix(col, srgb("#5a5034"), smoothstep(0.16, 0.0, np.hypot(u - 0.42, v - 0.6)) * 0.6)
    col = col * (0.85 + 0.15 * facet)[..., None]
    atlas.colour[sl] = col
    atlas.alpha[sl] = 1
    atlas.height[sl] = facet
    atlas.rough[sl] = 0.2
    atlas.iris[sl] = 0.15


def paint_leg(atlas, seed):
    """Legs and the proboscis: u along, v round; dark with pale scaling on one side, fine spines."""
    sl, u, v = region(atlas, RECT_LEG)
    n = vnoise(u * 300, v * 40, seed, 2)
    top = 0.5 + 0.5 * np.cos(v * 2 * math.pi)
    col = mix(srgb("#241b17"), srgb("#a89c8a"), smoothstep(0.55, 0.9, top) * (0.4 + 0.4 * n))
    col = col * (0.85 + 0.2 * n)[..., None]
    atlas.colour[sl] = col
    atlas.alpha[sl] = 1
    atlas.height[sl] = 0.5 + 0.5 * n
    atlas.rough[sl] = 0.6
    atlas.iris[sl] = 0.02


def paint_antenna(atlas, seed, club_from):
    """An antenna, u from its base to the tip: black, finely ringed in white, the club dark with a pale tip."""
    sl, u, v = region(atlas, RECT_ANTENNA)
    rings = smoothstep(0.32, 0.22, np.abs(np.mod(u * 34, 1) - 0.5)) * smoothstep(0.82, 0.78, u)
    col = mix(srgb("#14100e"), srgb("#d8d2c4"), rings * 0.8)
    col = mix(col, srgb("#1a1310"), smoothstep(club_from - 0.02, club_from + 0.02, u))
    col = mix(col, srgb("#d9c79c"), smoothstep(0.95, 0.985, u))
    atlas.colour[sl] = col
    atlas.alpha[sl] = 1
    atlas.height[sl] = rings * 0.5
    atlas.rough[sl] = 0.45
    atlas.iris[sl] = 0.05


# ------------------------------------------------------------------ finishing

# The structural blue scales reflect up to SPEC_BOOST times a plain dielectric's 4% (the exporter
# writes it as KHR_materials_specular's colour factor; the texture scales it back to 1/SPEC_BOOST,
# a dielectric's own, everywhere else).
SPEC_BOOST = 16.0


def specular(atlas):
    """The wings' specular colour, half size, sRGB-encoded: neutral everywhere (1 / SPEC_BOOST) but on
    the blue scales, which reflect their own blue, at most SPEC_BOOST x 4 % = 64 % in its strongest
    channel: they flash at glancing angles and wherever the sun's highlight crosses them."""
    mask = np.clip((atlas.iris - 0.12) / 0.7, 0.0, 1.0)[..., None]
    c = np.clip(atlas.colour, 0.0, 1.0)
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    hue = lin / np.maximum(lin.max(axis=-1, keepdims=True), 1e-4)
    spec = (1.0 / SPEC_BOOST) * (1.0 - mask) + hue * mask
    h, w = spec.shape[:2]
    spec = spec.reshape(h // 2, 2, w // 2, 2, 3).mean(axis=(1, 3))
    return np.where(spec <= 0.0031308, spec * 12.92, 1.055 * spec ** (1 / 2.4) - 0.055)


def bleed(atlas, passes=10):
    """Spread colour into the cut-out pixels so mipmaps don't fringe the outline with black."""
    filled = atlas.alpha > 0.5
    col = atlas.colour.copy()
    for _ in range(passes):
        acc = np.zeros_like(col)
        cnt = np.zeros(filled.shape)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            f = np.roll(filled, (dy, dx), axis=(0, 1))
            c = np.roll(col, (dy, dx), axis=(0, 1))
            acc += c * f[..., None]
            cnt += f
        grow = (~filled) & (cnt > 0)
        col[grow] = acc[grow] / cnt[grow][:, None]
        filled = filled | grow
    atlas.colour = col


def blur(h, passes=1):
    for _ in range(passes):
        h = (h + np.roll(h, 1, 0) + np.roll(h, -1, 0) + np.roll(h, 1, 1) + np.roll(h, -1, 1)) / 5
    return h


def normal_map(height, strength):
    gy, gx = np.gradient(height)
    n = np.dstack([-gx * strength, -gy * strength, np.ones_like(height)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n * 0.5 + 0.5
