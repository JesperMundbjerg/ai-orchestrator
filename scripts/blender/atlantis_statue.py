# The guardians of Atlantis (scripts/blender/atlantis.py), the faces of the city: sea people sixteen metres tall, carved
# as a signed distance in numpy, meshed by surface nets and thinned by Blender, with the fine carving kept in the
# normals. Each stands robed in pleats under a mantle of scales, long-bearded, calm, a scallop crest over the brow, one
# hand on a trident, the other holding a lamp to the breast. Its front is towards -z.
import math

import bpy
import numpy as np

from atlantis_build import TAU, curve, unit
from atlantis_town import GILT

BASE = 2.2


def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def smax(a, b, k):
    return -smin(-a, -b, k)


def capsule(p, a, b, r0, r1):
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    t = np.clip(((p - a) @ d) / (d @ d), 0, 1)
    return np.linalg.norm(p - a - t[..., None] * d, axis=-1) - (r0 + (r1 - r0) * t)


def egg(p, c, r):
    """An ellipsoid, near enough."""
    q = (p - np.asarray(c, float)) / np.asarray(r, float)
    k0 = np.linalg.norm(q, axis=-1)
    k1 = np.linalg.norm(q / np.asarray(r, float), axis=-1)
    return np.where(k1 < 1e-6, -min(r), k0 * (k0 - 1) / np.maximum(k1, 1e-6))


def step(t, a, b):
    t = np.clip((t - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def along(p, points, radii, n, k=0.1, wave=0.0, phase=0.0):
    """A strand along a curve: its thickness from first to last, its points swaying sideways by `wave`."""
    c = curve(points, n)
    r = np.interp(np.linspace(0, 1, len(c)), np.linspace(0, 1, len(radii)), radii)
    c[:, 0] += wave * np.sin(np.arange(len(c)) * 1.2 + phase)
    d = None
    for j in range(len(c) - 1):
        e = capsule(p, c[j], c[j + 1], r[j], r[j + 1])
        d = e if d is None else smin(d, e, k)
    return d


def body(p, queen=False):
    """Robe, belt, chest, mantle and arms: everything below the neck. Metres, the feet at y 0. The queen: narrow shoulders, a high girdle under the breast, a waist and hips under thin cloth."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    a = np.arctan2(x, -z)
    ax = np.abs(x)
    if queen:
        ys = [0, 0.4, 3.0, 5.2, 6.3, 7.3, 8.1, 8.8, 9.6, 10.2, 10.7, 11.0]
        wx = np.interp(y, ys, [1.95, 1.88, 1.56, 1.5, 1.46, 1.16, 0.96, 1.02, 1.16, 1.2, 0.85, 0.3])
        wz = np.interp(y, ys, [1.7, 1.6, 1.26, 1.16, 1.08, 0.88, 0.76, 0.8, 0.86, 0.8, 0.58, 0.25])
        waist, tied = 8.62, 0.15
    else:
        ys = [0, 0.4, 3.0, 5.5, 7.0, 7.6, 9.0, 10.2, 10.9, 11.5]
        wx = np.interp(y, ys, [2.05, 1.98, 1.66, 1.5, 1.34, 1.38, 1.66, 1.8, 1.5, 0.8])
        wz = np.interp(y, ys, [1.75, 1.66, 1.36, 1.22, 1.0, 1.02, 1.16, 1.16, 0.95, 0.55])
        waist, tied = 7.15, 0.26
    r = np.hypot(x / wx, z / wz)
    shape = (r - 1) * np.minimum(wx, wz)
    d = shape
    # Pleats: deep at the hem, closing at the belt; gathered over the left knee, which comes forward.
    pleat = np.abs(np.sin(a * 13 + 0.5 * np.sin(y * 0.55) + 0.25 * np.sin(a * 3)))
    d = d + (0.5 - pleat) * 0.2 * step(y, waist - 0.2, waist - 2.0) * (0.35 + 0.65 * step(y, 6.5, 1.0))
    knee = egg(p, (-0.62, 4.4, -0.78 if not queen else -0.66), (0.62, 2.3, 0.72))
    d = smin(d, knee + (0.5 - pleat) * 0.06, 0.7)
    d = np.maximum(d, -y)
    # Toes under the hem.
    for s in (-1, 1):
        for k in range(4):
            d = smin(d, capsule(p, (s * 0.62 + (k - 1.5) * 0.19, 0.16, -1.5), (s * 0.66 + (k - 1.5) * 0.22, 0.13, -2.08 + 0.07 * abs(k - 1)), 0.16, 0.11), 0.06)
    if queen:
        # The breast, the cloth gathered over it from the shoulder pins to the girdle.
        bust = egg(np.stack([ax, y, z], -1), (0.47, 9.42, -0.72), (0.47, 0.5, 0.48))
        d = smin(d, bust, 0.28)
        gather = np.abs(np.sin((ax - 0.47) * (7.5 + 3.5 * step(y, 9.4, 10.6)) + 0.3 * np.sin(y * 2)))
        d = d + (0.5 - gather) * 0.07 * step(y, 8.7, 9.0) * step(z, 0.2, -0.3) * step(y, 10.8, 10.2)
    else:
        # The cloth over the breast, drawn from the left shoulder to the belt in long folds; the right breast bare and calm.
        fold = np.abs(np.sin((-x * 0.75 + y) * 2.9 + 0.3 * np.sin(x * 2)))
        cloth = shape - 0.1 + (0.5 - fold) * 0.16
        cloth = smax(cloth, (y - 9.15 + x * 1.25) * 0.62, 0.12)
        cloth = smax(cloth, waist - 0.1 - y, 0.1)
        d = smin(d, egg(np.stack([ax, y, z], -1), (0.72, 9.75, -0.78), (0.8, 0.58, 0.42)), 0.35)
        d = smin(d, cloth, 0.05)
    # The belt, its clasp a shell, two ends hanging.
    belt = np.maximum(shape - 0.13, np.abs(y - waist) - tied)
    belt = belt + 0.03 * np.cos(a * 34) * (np.abs(y - waist) < tied * 0.65)
    d = smin(d, belt, 0.05)
    front = -np.interp(waist, ys, [1.0] * len(ys)) * (0.9 if queen else 1.12)
    size = 0.25 if queen else 0.42
    d = np.minimum(d, egg(p, (0, waist, front), (size, size, 0.2)) + 0.03 * np.cos(np.arctan2(x, y - waist + 0.35) * 14))
    for s in (-0.2, 0.22):
        d = smin(d, capsule(p, (s * 0.6, waist - 0.2, front + 0.02), (s * 1.7, waist - 2.8 + s, front - (0.28 if not queen else 0.5)), 0.1, 0.16) + 0.02 * np.cos(y * 9), 0.05)
    # Shoulders.
    wide = 1.3 if queen else 1.72
    for s in (-1, 1):
        d = smin(d, egg(p, (s * wide, 10.35, 0.05), (0.5, 0.46, 0.5) if queen else (0.66, 0.6, 0.64)), 0.4)
    # The mantle of scales: over the shoulders and down the back, its hem free.
    mx, mz = wx + 0.2 + 0.22 * step(y, 9, 2), wz + 0.24 + 0.3 * step(y, 9, 2)
    m = (np.hypot(x / mx, z / mz) - 1) * np.minimum(mx, mz)
    if not queen:
        for s in (-1, 1):
            m = smin(m, egg(p, (s * 1.72, 10.42, 0.1), (0.82, 0.74, 0.82)), 0.3)
    row = y / 0.5
    c = a * 6.0 + 0.5 * (np.floor(row) % 2)
    fy, fx = row - np.floor(row), c - np.floor(c) - 0.5
    lip = np.clip((fy - 0.55 + 1.9 * fx * fx), 0, 1)
    m = m + 0.13 * lip - 0.05
    m = smax(m, 0.9 - y + 0.12 * np.sin(a * 9), 0.1)
    m = smax(m, -(z + (0.1 if queen else 0.3) + (10.2 - y) * 0.03) - (0.0 if queen else 0.9 * step(y, 10.0, 10.9)), 0.12)
    m = smax(m, y - (10.5 if queen else 10.95), 0.2)
    d = smin(d, m, 0.06)
    if not queen:
        # A collar of beads.
        ring = np.hypot(np.hypot(x / 1.02, (z + 0.02) / 0.86) - 1, (y - 10.95 - 0.34 * step(z, -0.9, 0.7)) / 1.0) - 0.13
        d = smin(d, ring + 0.035 * np.cos(a * 30), 0.05)
    else:
        for s in (-1, 1):
            d = np.minimum(d, egg(p, (s * 1.02, 10.72, -0.5), (0.17, 0.17, 0.13)))  # the robe's pins
    # The right arm reaches out to the trident; the left lies over the breast with the lamp.
    arms = (
        (((1.38, 10.3, -0.02), (2.0, 8.75, -0.3), (2.35, 8.1, -1.0), (2.48, 8.4, -1.78)), (0.4, 0.33, 0.29, 0.19)),
        (((-1.38, 10.3, -0.02), (-1.95, 8.6, -0.3), (-1.7, 8.15, -1.0), (-0.75, 8.75, -1.62)), (0.4, 0.33, 0.29, 0.18)),
    ) if queen else (
        (((1.86, 10.2, -0.05), (2.5, 8.5, -0.35), (2.6, 7.95, -1.0), (2.5, 8.35, -1.78)), (0.54, 0.43, 0.4, 0.26)),
        (((-1.86, 10.2, -0.05), (-2.45, 8.55, -0.35), (-2.1, 8.05, -1.0), (-0.75, 8.75, -1.62)), (0.54, 0.43, 0.4, 0.25)),
    )
    for path, radii in arms:
        arm = None
        for k in range(3):
            q = capsule(p, path[k], path[k + 1], radii[k], radii[k + 1])
            arm = q if arm is None else smin(arm, q, 0.25)
        d = smin(d, arm, 0.2)
        # A bracelet at the wrist, a band round the upper arm.
        for i, t0, off in ((2, 0.7, 0.05), (0, 0.55, 0.03)):
            w0, w1 = np.array(path[i]), np.array(path[i + 1])
            w = w0 + (w1 - w0) * t0
            n = (w1 - w0) / np.linalg.norm(w1 - w0)
            t = (p - w) @ n
            rr = np.linalg.norm(p - w - t[..., None] * n, axis=-1)
            d = np.minimum(d, np.hypot(rr - (radii[i] + (radii[i + 1] - radii[i]) * t0) - off, t * 0.7) - 0.085)
    # The right hand closed round the staff (x 2.5, z -2.05).
    slim = 0.8 if queen else 1.0
    d = smin(d, egg(p, (2.46, 8.5, -1.86), (0.3 * slim, 0.42, 0.28 * slim)), 0.15)
    for k in range(4):
        y0 = 8.8 - k * 0.2
        f = capsule(p, (2.72, y0, -1.9), (2.72, y0 - 0.02, -2.24), 0.115 * slim, 0.11 * slim)
        f = smin(f, capsule(p, (2.72, y0 - 0.02, -2.24), (2.36, y0 - 0.03, -2.3), 0.11 * slim, 0.095 * slim), 0.05)
        d = smin(d, f, 0.03)
    d = smin(d, capsule(p, (2.28, 8.75, -1.8), (2.34, 9.02, -2.18), 0.12 * slim, 0.095 * slim), 0.05)
    # The left hand open under the lamp.
    d = smin(d, egg(p, (-0.5, 8.82, -1.72), (0.38, 0.17, 0.3)), 0.12)
    for k in range(4):
        d = smin(d, capsule(p, (-0.42 + k * 0.03, 8.84, -1.56 - k * 0.15), (0.22, 8.98 + 0.03 * k, -1.58 - k * 0.14), 0.095 * slim, 0.075 * slim), 0.03)
    d = smin(d, capsule(p, (-0.7, 8.9, -1.95), (-0.35, 9.2, -2.05), 0.1 * slim, 0.08 * slim), 0.04)
    return d


def face(p, queen):
    """The face, the same on both sides: a straight nose out of even brows, wide lowered lids, a still mouth. Chin at y 11.95, brow at 13.3, front at z -1."""
    ax, y, z = np.abs(p[..., 0]), p[..., 1], p[..., 2]
    q = np.stack([ax, y, z], -1)
    d = egg(q, (0, 13.12, 0.02), (0.8, 1.12, 0.98))
    d = smin(d, egg(q, (0, 12.5, -0.36), (0.5, 0.54, 0.6) if queen else (0.6, 0.6, 0.62)), 0.4)  # jaw
    d = smin(d, egg(q, (0, 12.06, -0.74), (0.19, 0.15, 0.17) if queen else (0.27, 0.19, 0.2)), 0.26)  # chin
    d = smin(d, egg(q, (0, 12.42, -0.66), (0.36, 0.34, 0.33)), 0.25)  # the round of the mouth
    d = smin(d, egg(q, (0.43, 12.8, -0.58), (0.27, 0.22, 0.27) if queen else (0.3, 0.17, 0.27)), 0.25)  # cheeks
    # The hollows of the eyes, and even brows over them running into the nose.
    d = smax(d, -egg(q, (0.335, 13.06, -1.08), (0.27, 0.17, 0.24)), 0.16)
    arch = [(0.075, 13.2, -0.985), (0.19, 13.31, -0.965), (0.4, 13.36, -0.875), (0.62, 13.25, -0.65)] if queen else [(0.07, 13.19, -1.015), (0.2, 13.275, -1.0), (0.42, 13.3, -0.92), (0.66, 13.17, -0.65)]
    d = smin(d, along(q, arch, (0.03, 0.036, 0.02) if queen else (0.05, 0.065, 0.045), 12, 0.02), 0.11)
    # The eye: a ball, the upper lid drawn halfway over it, the lower lid meeting it in an almond.
    c, r = (0.335, 13.03, -0.7), 0.235
    u = np.clip((ax - 0.335) / 0.225, -1, 1)
    line = 13.035 - 0.055 * (1 - u * u) + 0.012 * u
    ball = np.linalg.norm(q - c, axis=-1) - r
    upper = np.maximum(ball - 0.034, (line - y) * 0.9)
    lower = np.maximum(ball - 0.022, (y - line + 0.062 * (1 - u * u)) * 0.9)
    d = smin(d, smin(upper, lower, 0.01), 0.05)
    d = np.minimum(d, ball)
    # A fold over the lid.
    d = smax(d, -(np.hypot(ball - 0.045, (y - line - 0.125 + 0.05 * u * u)) - 0.014), 0.03)
    # The nose.
    n = capsule(q, (0, 13.18, -0.99), (0, 12.72, -1.235), 0.07 if queen else 0.085, 0.085 if queen else 0.105)
    n = smin(n, egg(q, (0, 12.675, -1.225), (0.1, 0.09, 0.11) if queen else (0.12, 0.1, 0.12)), 0.06)
    n = smin(n, egg(q, (0.095 if queen else 0.115, 12.655, -1.11), (0.07, 0.065, 0.1)), 0.05)
    d = smin(d, n, 0.1)
    # The mouth, its corners a little up.
    full = 1.65 if queen else 1.1
    d = smin(d, capsule(q, (0.03, 12.4, -1.008), (0.235, 12.372, -0.925), 0.04 * full, 0.014), 0.05)
    d = smin(d, capsule(q, (0, 12.296, -0.998), (0.18, 12.32, -0.94), 0.05 * full, 0.02), 0.05)
    d = smax(d, -egg(q, (0, 12.2, -1.05), (0.17, 0.045, 0.1)), 0.06)  # the hollow under the lip
    d = smax(d, -capsule(q, (0, 12.35, -1.1), (0.24, 12.368, -0.965), 0.03 if queen else 0.02, 0.014), 0.025)
    return d


def head(p, queen=False):
    """Head, hair, beard and crest, in the same frame. The queen: parted hair in waves over the temples and down her back, a diadem with a pearl. The king: a long beard, a crown band."""
    if queen:
        p = p + np.array((0, 0.28, 0))  # (her neck is the shorter for it)
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    ax = np.abs(x)
    q = np.stack([ax, y, z], -1)
    neck = capsule(p, (0, 10.5, 0.12), (0, 12.3, 0.0), 0.44, 0.38) if queen else capsule(p, (0, 10.7, 0.1), (0, 12.3, 0.0), 0.64, 0.54)
    d = smin(neck, face(p, queen), 0.16)
    if queen:
        d = smin(d, egg(p, (0, 10.35, 0.0), (1.1, 0.55, 0.66)), 0.3)  # the collar bones' slope
        # Hair: parted in the middle, combed back in waves over the ears.
        run = np.arctan2(z - 0.15, ax + 0.15)
        wave = np.cos((y * 7.5 - 2.4 * ax + 0.5 * np.sin(run * 5)) * 2.1)
        hair = egg(q, (0, 13.16, 0.12), (1.04, 1.24, 1.16)) + 0.04 * wave
        line = 13.68 - 0.45 * ax ** 1.5 - 1.3 * step(ax, 0.6, 0.84)
        hair = smax(hair, (line - y) * 0.75 - 1.1 * step(z, -0.5, 0.0), 0.07)
        hair = smax(hair, 12.25 - y, 0.25)
        hair = smax(hair, -(np.hypot(ax, (y - 14.3) * 0.1) - 0.035), 0.07)
        d = smin(d, hair, 0.025)
        # Down the back, and one long wave before each shoulder's edge.
        fall = egg(p, (0, 11.4, 0.72), (0.98, 1.9, 0.48)) + 0.05 * np.cos(x * 15 + 1.3 * np.sin(y * 2.4))
        d = smin(d, fall, 0.2)
        d = smin(d, along(q, [(0.78, 12.75, 0.1), (0.86, 12.0, 0.22), (0.98, 11.3, 0.16), (1.02, 10.75, -0.1)], (0.26, 0.31, 0.27, 0.12), 9, 0.1, 0.05) + 0.03 * np.cos(ax * 30 + 2 * np.sin(y * 4)), 0.1)
        # Pearls: at the ears, and a string on the breast.
        d = np.minimum(d, egg(q, (0.74, 12.36, -0.34), (0.1, 0.13, 0.1)))
        for k in range(15):
            t = (k - 7) / 7
            d = np.minimum(d, egg(p, (t * 0.72, 10.98 - 0.62 * (1 - t * t), -0.3 - 0.52 * (1 - t * t) ** 0.7), (0.085, 0.085, 0.085)))
    else:
        # Hair: thick, to the shoulders on both sides of the face.
        comb = np.cos(np.arctan2(x, z - 0.1) * 17 + 1.1 * np.sin(y * 3.1))
        hair = egg(q, (0, 13.16, 0.14), (1.0, 1.2, 1.12)) + 0.045 * comb
        hair = smax(hair, (13.72 - 0.4 * ax ** 1.5 - 1.3 * step(ax, 0.62, 0.86) - y) * 0.75 - 0.9 * step(z, -0.4, 0.15), 0.06)
        d = smin(d, smax(hair, 12.0 - y, 0.2), 0.03)
        d = smin(d, egg(p, (0, 11.7, 0.62), (1.0, 1.35, 0.56)) + 0.045 * comb, 0.2)
        d = smin(d, along(q, [(0.84, 13.0, 0.02), (0.98, 12.3, 0.02), (1.1, 11.6, -0.1), (1.06, 11.05, -0.36)], (0.26, 0.33, 0.32, 0.15), 10, 0.1, 0.05) + 0.03 * np.cos(ax * 24 + z * 10 + 1.6 * np.sin(y * 3.6)), 0.1)
        # The beard: one body, combed in long waves, parted at its end in three curls; the moustache over it.
        w = np.interp(y, [9.9, 10.3, 11.0, 11.7, 12.3, 12.9], [0.16, 0.34, 0.56, 0.68, 0.72, 0.74])
        mid = np.interp(y, [9.9, 10.8, 11.7, 12.2, 12.9], [-1.12, -1.0, -0.74, -0.56, -0.3])
        deep = np.interp(y, [9.9, 10.6, 11.6, 12.3, 12.9], [0.14, 0.26, 0.42, 0.44, 0.34])
        beard = (np.hypot(x / w, (z - mid) / deep) - 1) * np.minimum(w, deep) * 0.9
        beard = beard + 0.045 * np.cos(ax * (21 - 5 * step(y, 11.5, 10)) + 1.5 * np.sin(y * 3.3 + 0.6)) + 0.012 * np.cos(ax * 55 + 2.5 * np.sin(y * 3.3))
        beard = smax(beard, (y - 12.2 - 1.15 * np.clip(ax - 0.2, 0, 1)) * 0.65, 0.07)
        beard = smax(beard, 9.95 - y + 0.25 * np.abs(np.sin(x * 5.2)), 0.12)
        d = smin(d, beard, 0.04)
        d = smin(d, along(q, [(0.05, 12.52, -1.09), (0.25, 12.46, -1.03), (0.42, 12.25, -0.93), (0.5, 11.95, -0.95)], (0.07, 0.085, 0.075, 0.03), 8, 0.05) + 0.012 * np.cos(ax * 40 + y * 30), 0.03)
    # The band over the brow, and the great scallop standing behind the head like a halo.
    e = egg(p, (0, 13.16, 0.1), (1.03, 1.26, 1.17))
    low, high = (13.8, 0.09) if queen else (13.78, 0.16)
    lift = 0.0 if not queen else 0.16 * np.exp(-(x / 0.28) ** 2) * (z < 0)
    tall = np.abs(y - low - 0.1 * z - lift) - high - lift
    band = smax(e - 0.06, tall, 0.05)
    rope = np.hypot(e - 0.07, np.abs(tall + 0.02) * 0.9) - 0.045 + 0.012 * np.cos(np.arctan2(x, -z) * 40)
    band = np.minimum(band, rope)
    d = np.minimum(d, band)
    if queen:
        d = np.minimum(d, egg(p, (0, 13.98, -0.95), (0.13, 0.16, 0.12)))
    else:
        for k in range(-3, 4):
            a = k * 0.42
            d = np.minimum(d, capsule(p, (math.sin(a) * 0.97, 13.85, 0.1 - math.cos(a) * 1.08), (math.sin(a) * 1.08, 14.42 - 0.05 * abs(k), 0.1 - math.cos(a) * 1.2), 0.1, 0.03))
    v = y - 13.3
    r, t = np.hypot(x, v), np.arctan2(x, v)
    rib = np.abs(np.cos(t * 6.5))
    edge = (1.95 if queen else 2.3) * (1 + 0.05 * rib) * (1 - 0.12 * (t / 1.7) ** 2)
    bend = z - 0.42 - 0.1 * r + 0.1 * (rib - 0.5) * np.clip(r - 0.3, 0, 1.3)
    fan = smax(np.abs(bend) - 0.13, r - edge, 0.1)
    fan = smax(fan, np.abs(t) - 1.75, 0.1)
    return smin(d, fan, 0.08)


def nets(field, lo, hi, cell):
    """The surface of a distance as triangles, with the field's own slope for normals."""
    n = np.ceil((np.asarray(hi) - lo) / cell).astype(int) + 1
    axes = [lo[k] + np.arange(n[k]) * cell for k in range(3)]
    # Only the blocks the surface can pass through are worked out finely.
    B, reach = 8, 8 * cell * 0.87 + 0.16
    grid = lambda ax_: np.stack(np.meshgrid(*ax_, indexing="ij"), -1)
    coarse = field(grid([a[0] + (np.arange(-(-len(a) // B)) * B + B / 2) * cell for a in axes]))
    f = np.repeat(np.repeat(np.repeat(coarse, B, 0), B, 1), B, 2)[:n[0], :n[1], :n[2]].copy()
    at = np.argwhere(np.abs(f) < reach)
    for i in range(0, len(at), 400000):
        k = at[i:i + 400000]
        f[tuple(k.T)] = field(np.asarray(lo) + k * cell)
    inside = f < 0
    c = np.stack([inside[i:n[0] - 1 + i, j:n[1] - 1 + j, k:n[2] - 1 + k] for i in (0, 1) for j in (0, 1) for k in (0, 1)])
    mixed = c.any(0) & ~c.all(0)
    where = np.argwhere(mixed)
    total, count = np.zeros((len(where), 3)), np.zeros(len(where))
    for axis in range(3):
        o1, o2 = [k for k in range(3) if k != axis]
        for u in (0, 1):
            for v in (0, 1):
                s = where.copy()
                s[:, o1] += u
                s[:, o2] += v
                e = s.copy()
                e[:, axis] += 1
                a, b = f[tuple(s.T)], f[tuple(e.T)]
                cross = (a < 0) != (b < 0)
                t = np.where(cross, a / np.where(cross, a - b, 1), 0)
                q = (s - where).astype(float)
                q[:, axis] += t
                total += q * cross[:, None]
                count += cross
    verts = np.asarray(lo) + (where + total / count[:, None]) * cell
    slot = np.full(mixed.shape, -1)
    slot[tuple(where.T)] = np.arange(len(where))
    tris = []
    for axis in range(3):
        o1, o2 = (axis + 1) % 3, (axis + 2) % 3
        a = inside[tuple(slice(0, -1) if k == axis else slice(1, -1) for k in range(3))]
        b = inside[tuple(slice(1, None) if k == axis else slice(1, -1) for k in range(3))]
        for way in (True, False):
            e = np.argwhere((a != b) & (a == way))
            e[:, o1] += 1
            e[:, o2] += 1
            quad = []
            for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
                s = e.copy()
                s[:, o1] -= u
                s[:, o2] -= v
                quad.append(slot[tuple(s.T)])
            q = np.stack(quad, 1)
            q = q[(q >= 0).all(1)]
            if not way:
                q = q[:, ::-1]
            tris += [q[:, [0, 1, 2]], q[:, [0, 2, 3]]]
    return verts, np.concatenate(tris)


def slope(field, p, e=0.02):
    g = np.stack([field(p + d) - field(p - d) for d in np.eye(3) * e], -1)
    return unit(g)


def thin(verts, tris, target, keep=None):
    me = bpy.data.meshes.new("s")
    me.from_pydata(verts.tolist(), [], tris.tolist())
    me.validate()
    o = bpy.data.objects.new("s", me)
    bpy.context.scene.collection.objects.link(o)
    m = o.modifiers.new("d", "DECIMATE")
    if keep is not None:
        # keep: 0 to 1 a vertex, where the triangles are wanted most.
        g = o.vertex_groups.new(name="keep")
        for level in np.unique(np.round(keep, 1)):
            g.add(np.nonzero(np.round(keep, 1) == level)[0].tolist(), float(level), "REPLACE")
        m.vertex_group, m.vertex_group_factor, m.invert_vertex_group = "keep", 1.0, True
    m.ratio = min(1.0, target / len(tris))
    m.use_collapse_triangulate = True
    done = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    v = np.array([q.co for q in done.vertices])
    done.calc_loop_triangles()
    t = np.array([q.vertices for q in done.loop_triangles])
    bpy.data.objects.remove(o)
    return v, t


_made = {}


def figure(queen=False):
    """The stone of one, made once: fine enough to see the eyelids, the face finest. The queen stands the other way round."""
    mine = _made.setdefault(queen, {})
    if not mine:
        turn = np.array((-1.0, 1, 1)) if queen else np.ones(3)
        body_ = lambda p: body(p * turn, queen)
        head_ = lambda p: head(p, queen)
        bv, bt = nets(body_, np.array([-3.3, -0.3, -2.7]), np.array([3.3, 11.6, 2.3]), 0.055)
        hv, ht = nets(head_, np.array([-2.7, 9.3, -1.9]), np.array([2.7, 15.9, 1.5]), 0.03)
        x, y, z = hv.T
        keep = np.maximum(np.clip(1.3 - np.hypot(x / 0.8, (y - 12.75) / 0.95), 0, 1) * (z < -0.45) * 0.93, 0.25 * (z > 0.3) * (y > 14))
        print(f"atlantis: a guardian before thinning, {len(bt)} and {len(ht)} triangles")
        for far, nb, nh in ((False, 3200, 5800), (True, 1900, 2100), ("lying", 2500, 2900)):
            parts = []
            for (v, t), f, n, k in (((bv, bt), body_, nb, None), ((hv, ht), head_, nh, None if far is True else keep)):
                v, t = thin(v, t, n, k)
                parts.append((v, t, slope(f, v, 0.08 if far is True else 0.02)))
            mine[far] = parts
    return mine


def statue(b, queen=False):
    """One guardian on its base, sixteen metres with its crest."""
    b.box(5.6, 0.7, 5.6, (0, -0.3, 0), layer="ashlar", top="paving", bevel=0.1)
    b.box(5.0, 1.5, 5.0, (0, 0.4, 0), layer="carved", batter=0.12, bevel=0.08)
    b.box(5.3, 0.3, 5.3, (0, 1.9, 0), layer="carved", bevel=0.07)
    if not b.far:
        q = 2.5
        b.frieze([(-q, 0.75, -q), (-q, 0.75, q), (q, 0.75, q), (q, 0.75, -q)], 0.8, 0, closed=True)
    stone(b, BASE, queen)


def stone(b, up, queen):
    with b.at(at=(0, up, 0)):
        side = -1 if queen else 1
        for v, t, n in figure(queen)[b.far]:
            b.solid(v, t, "carved", normals=n)
        x, z = 2.5 * side, -2.05
        b.tube([(x, 0.02, z), (x, 15.4, z)], 0.115, 5 if b.far else 9, "bronze", GILT)
        b.tube([(x - 0.95, 14.2, z), (x + 0.95, 14.2, z)], 0.13, 5 if b.far else 8, "bronze", GILT)
        for s in (-1, 0, 1):
            y = 14.2 if s else 15.2
            b.tube([(x + s * 0.95, y, z), (x + s * 1.02, y + 1.1, z), (x + s * 0.9, y + 1.7, z)], [0.12, 0.11, 0.09], 5 if b.far else 7, "bronze", GILT)
            b.tube([(x + s * 0.9, y + 1.6, z), (x + s * 0.9, y + 1.75, z), (x + s * 0.9, y + 2.4, z)], [0.1, 0.27, 0.01], 4, "bronze", GILT, caps=False)
        b.ball(0.36, (-0.28 * side, 9.42, -1.75), "nacre", glow=255, segs=8 if b.far else 14, rows=5 if b.far else 9)
        b.lathe([(0.12, 8.94), (0.34, 9.1), (0.4, 9.28), (0.3, 9.2)], 8 if b.far else 14, "bronze", GILT, at=(-0.28 * side, 0, -1.75))


def fallen(b):
    """The third guardian: broken at the belt, the legs on their side, the upper half face up in the sand, its staff snapped."""
    cut = 6.5
    rng = np.random.default_rng(5)
    def half(v, t, n, keep, f):
        m = v[t].mean(1)
        rough = 0.35 * np.sin(m[:, 0] * 3.1 + 1) + 0.25 * np.sin(m[:, 2] * 4.3)
        k = (m[:, 1] + rough < cut) if keep else (m[:, 1] + rough >= cut)
        t = t[k]
        b.solid(v, t, "carved", normals=n)
    (bv, bt, bn), (hv, ht, hn) = figure()[b.far or "lying"]
    a = np.linspace(0, TAU, 9 if b.far else 17)
    def cap(y, way):
        G = np.array([[(math.cos(q) * 1.28 * k, y + way * (0.5 * (1 - k) + 0.12 * math.sin(q * 3 + k * 5)), math.sin(q) * 1.0 * k) for q in a] for k in (1, 0.55, 0.0)])
        b.grid(G, G[:, :, [0, 2]] / 2.2, "core", closed=True, flip=way < 0)
    with b.at(x=math.pi / 2 + 0.06, y=math.pi / 2 - 0.3, z=0.5, at=(-1.9, 1.0, -0.7)):
        with b.at(at=(0, -cut, 0)):
            half(bv, bt, bn, True, body)
            cap(cut - 0.1, 1)
    with b.at(x=math.pi / 2 - 0.2, y=math.pi / 2 + 0.16, z=-0.28, at=(0.6, 0.75, 0.5)):
        with b.at(at=(0, -cut, 0)):
            half(bv, bt, bn, False, body)
            b.solid(hv, ht, "carved", normals=hn)
            cap(cut + 0.25, -1)
    for k in range(4 if b.far else 9):
        b.rubble((rng.uniform(-3, 2), 0.2, rng.uniform(-2.6, 2.6)), rng.uniform(0.5, 1.6, 3), "core" if k % 2 else "carved", seed=k + 200)
    with b.at(z=math.pi / 2 - 0.05, y=-0.5, at=(6.5, 0.15, -2.6)):
        b.tube([(0, 0, 0), (0, 8.5, 0)], 0.115, 5 if b.far else 9, "bronze", GILT)
        b.tube([(-0.95, 8.2, 0), (0.95, 8.2, 0)], 0.13, 5 if b.far else 8, "bronze", GILT)
        for s in (-1, 0, 1):
            b.tube([(s * 0.95, 8.2, 0), (s * 1.0, 9.4, 0), (s * 0.9, 10.0, 0), (s * 0.9, 10.7, 0)], [0.12, 0.11, 0.22, 0.01], 5, "bronze", GILT)


def models():
    return [("statue", statue, 0), ("statue-queen", lambda b: statue(b, True), 0), ("statue-fallen", fallen, 0)]
