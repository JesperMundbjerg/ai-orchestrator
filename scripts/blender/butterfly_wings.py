# The founder's peacock butterfly (Aglais io): its wings' outlines and veins, shared by the mesh
# (butterfly.py) and the paint (butterfly_paint.py). Pure numpy, no Blender.
#
# Coordinates are the game's (three.js), in the butterfly's own units, for the RIGHT wings lying
# flat (the rest pose: wings spread, as a set specimen): x outward from the body, z back (the
# butterfly faces -Z). The left wings mirror them (x -> -x) and share their texture.
#
# The shapes follow the peacock's: a forewing with a fairly pointed, slightly hooked apex and a
# shallow notch in the outer margin under it, the inner margin nearly straight; a rounded hindwing
# whose outer margin is scalloped between the vein ends, wrapping the abdomen with its inner margin.
# Venation is the nymphalid plan: a closed discal cell in each wing; on the forewing Sc, R1-R5, M1-M3,
# Cu1, Cu2 and 1A+2A; on the hindwing Sc+R1, Rs, M1-M3, Cu1, Cu2, 2A and 3A, and the humeral vein.
import math

import numpy as np

# The joints the wings turn about (butterflyPose.ts mirrors these).
FORE_HINGE = (0.045, 0.03, -0.06)
HIND_HINGE = (0.04, 0.026, 0.0)
# The forewing lies this far above the hindwing where they overlap (dorsal), so neither fights the other.
FORE_LIFT = 0.004

FORE_POINTS = [
    (0.045, -0.088), (0.12, -0.135), (0.22, -0.18), (0.34, -0.222), (0.47, -0.254), (0.60, -0.276),
    (0.71, -0.29), (0.775, -0.294),  # the apex, a little hooked
    (0.808, -0.275), (0.806, -0.24), (0.785, -0.205), (0.772, -0.165),  # the notch under it
    (0.768, -0.12), (0.756, -0.06), (0.734, 0.0), (0.70, 0.055), (0.66, 0.095),
    (0.615, 0.118),  # the tornus
    (0.52, 0.112), (0.40, 0.098), (0.28, 0.078), (0.17, 0.052), (0.09, 0.022), (0.055, -0.01), (0.044, -0.05),
]
HIND_POINTS = [
    (0.04, -0.032), (0.12, -0.052), (0.24, -0.06), (0.36, -0.052), (0.46, -0.032),
    (0.54, 0.0), (0.598, 0.045), (0.622, 0.105), (0.612, 0.17),  # the rounded apex and outer angle
    (0.582, 0.232), (0.535, 0.29), (0.47, 0.34), (0.39, 0.382), (0.30, 0.412), (0.215, 0.43),
    (0.15, 0.428), (0.11, 0.405),  # the anal angle
    (0.082, 0.34), (0.062, 0.25), (0.05, 0.15), (0.043, 0.06), (0.04, 0.0),
]

# Veins: polylines from the base or the discal cell out to the margin (each ending just past it).
FORE_CELL = [(0.065, -0.082), (0.385, -0.165), (0.37, -0.052), (0.07, -0.03)]
FORE_VEINS = {
    "Sc": [(0.06, -0.086), (0.25, -0.17), (0.42, -0.248)],
    "R1": [(0.29, -0.142), (0.40, -0.205), (0.51, -0.262)],
    "R2": [(0.345, -0.155), (0.47, -0.225), (0.61, -0.284)],
    "R3": [(0.385, -0.165), (0.55, -0.24), (0.71, -0.298)],
    "R4": [(0.385, -0.165), (0.62, -0.25), (0.80, -0.29)],
    "R5": [(0.385, -0.165), (0.62, -0.215), (0.80, -0.245)],
    "M1": [(0.384, -0.142), (0.60, -0.165), (0.785, -0.185)],
    "M2": [(0.378, -0.108), (0.58, -0.11), (0.775, -0.112)],
    "M3": [(0.372, -0.062), (0.56, -0.045), (0.748, -0.025)],
    "Cu1": [(0.30, -0.047), (0.50, -0.01), (0.71, 0.05)],
    "Cu2": [(0.215, -0.038), (0.42, 0.03), (0.635, 0.118)],
    "A": [(0.06, -0.025), (0.30, 0.05), (0.55, 0.118)],
}
FORE_MARGIN_VEINS = ["R3", "R4", "R5", "M1", "M2", "M3", "Cu1", "Cu2"]
HIND_CELL = [(0.055, -0.008), (0.255, 0.028), (0.245, 0.122), (0.065, 0.032)]
HIND_VEINS = {
    "ScR1": [(0.05, -0.022), (0.25, -0.045), (0.47, -0.04)],
    "Rs": [(0.255, 0.028), (0.42, 0.01), (0.575, 0.02)],
    "M1": [(0.255, 0.05), (0.44, 0.06), (0.625, 0.10)],
    "M2": [(0.252, 0.08), (0.43, 0.12), (0.61, 0.19)],
    "M3": [(0.248, 0.11), (0.40, 0.18), (0.55, 0.29)],
    "Cu1": [(0.225, 0.12), (0.33, 0.24), (0.43, 0.36)],
    "Cu2": [(0.17, 0.105), (0.24, 0.27), (0.29, 0.425)],
    "2A": [(0.05, 0.03), (0.12, 0.24), (0.16, 0.435)],
    "3A": [(0.045, 0.05), (0.07, 0.2), (0.085, 0.34)],
    "h": [(0.06, -0.026), (0.085, -0.045), (0.10, -0.058)],
}
HIND_MARGIN_VEINS = ["Rs", "M1", "M2", "M3", "Cu1", "Cu2", "2A"]

# How deep the margin is scalloped between vein ends (units), and which stretch of it is the outer margin.
FORE_SCALLOP, HIND_SCALLOP = 0.0045, 0.011


def catmull_closed(points, samples):
    pts = np.asarray(points, dtype=float)
    n = len(pts)
    out = []
    for i in range(n):
        p0, p1, p2, p3 = pts[(i - 1) % n], pts[i], pts[(i + 1) % n], pts[(i + 2) % n]
        for t in np.linspace(0, 1, samples, endpoint=False):
            t2, t3 = t * t, t * t * t
            out.append(0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    return np.array(out)


def _arc(poly):
    seg = np.linalg.norm(np.diff(np.vstack([poly, poly[:1]]), axis=0), axis=1)
    return np.concatenate([[0], np.cumsum(seg)[:-1]]), float(seg.sum())


def scalloped(points, veins, margin_veins, depth):
    """The outline densified, its margin between consecutive vein ends drawn in by up to `depth`."""
    poly = catmull_closed(points, 16)
    s, total = _arc(poly)
    ends = []
    for name in margin_veins:
        end = np.asarray(veins[name][-1], dtype=float)
        ends.append(float(s[int(np.argmin(np.linalg.norm(poly - end, axis=1)))]))
    ends.sort()
    centre = poly.mean(axis=0)
    out = poly.copy()
    for i, p in enumerate(poly):
        si = s[i]
        for a, b in zip(ends[:-1], ends[1:]):
            if a <= si <= b and b - a > 1e-6:
                t = (si - a) / (b - a)
                inward = centre - p
                inward /= np.linalg.norm(inward)
                out[i] = p + inward * depth * math.sin(math.pi * t) ** 1.5
    return out


FORE_OUTLINE = scalloped(FORE_POINTS, FORE_VEINS, FORE_MARGIN_VEINS, FORE_SCALLOP)
HIND_OUTLINE = scalloped(HIND_POINTS, HIND_VEINS, HIND_MARGIN_VEINS, HIND_SCALLOP)


def signed_distance(poly, x, z):
    """Distance from points (x, z arrays) to the closed polygon: negative inside."""
    px, pz = poly[:, 0], poly[:, 1]
    qx, qz = np.roll(px, -1), np.roll(pz, -1)
    d = np.full(x.shape, np.inf)
    inside = np.zeros(x.shape, dtype=bool)
    for ax, az, bx, bz in zip(px, pz, qx, qz):
        ex, ez = bx - ax, bz - az
        wx, wz = x - ax, z - az
        t = np.clip((wx * ex + wz * ez) / (ex * ex + ez * ez + 1e-18), 0, 1)
        d = np.minimum(d, np.hypot(wx - ex * t, wz - ez * t))
        cond = ((az <= z) & (z < bz)) | ((bz <= z) & (z < az))
        xint = ax + (z - az) * ex / (ez + 1e-18)
        inside ^= cond & (x < xint)
    return np.where(inside, -d, d)


def polyline_distance(line, x, z):
    d = np.full(x.shape, np.inf)
    pts = np.asarray(line, dtype=float)
    for (ax, az), (bx, bz) in zip(pts[:-1], pts[1:]):
        ex, ez = bx - ax, bz - az
        wx, wz = x - ax, z - az
        t = np.clip((wx * ex + wz * ez) / (ex * ex + ez * ez + 1e-18), 0, 1)
        d = np.minimum(d, np.hypot(wx - ex * t, wz - ez * t))
    return d


def smooth_line(line, samples=12):
    """A vein's polyline as a gentle curve through its points (quadratic Bezier for three points)."""
    p = np.asarray(line, dtype=float)
    if len(p) != 3:
        return p
    t = np.linspace(0, 1, samples)[:, None]
    # Through the middle point: its control point is pushed out so the curve passes p[1] at t = 0.5.
    c = 2 * p[1] - 0.5 * (p[0] + p[2])
    return (1 - t) ** 2 * p[0] + 2 * (1 - t) * t * c + t * t * p[2]


def bounds(poly, pad):
    return (float(poly[:, 0].min() - pad), float(poly[:, 1].min() - pad), float(poly[:, 0].max() + pad), float(poly[:, 1].max() + pad))


# The fringe of hair-like scales (cilia) round the margin reaches this far past the outline.
FRINGE = 0.009
FORE_BOX = bounds(FORE_OUTLINE, FRINGE + 0.004)
HIND_BOX = bounds(HIND_OUTLINE, FRINGE + 0.004)
