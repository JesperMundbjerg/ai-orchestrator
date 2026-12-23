# The painter's station (scripts/blender/craft.py): an oak easel with the stretched canvas leaning on it, and a stool with
# paint pots, brushes in a jar, tubes and a palette. The canvas is a model of its own, wide, tall or square, the same at every stage:
# the shader paints its face (src/ui/world/crafts/batch.ts).
import math

import numpy as np

from craft_build import WHITE, srgb, turn

TILT = 0.1
OAK = srgb("#f0dcc0")
PAINTS = [srgb(c) for c in ("#d9534f", "#efc23f", "#3f79c4", "#4f9a5a", "#f2efe6", "#8a4a7a")]


# Where a canvas stands, how high the easel is, and each shape's width and height; the same for a crew member and larger for a lead.
FOOT, TOP = {False: 1.02, True: 0.98}, {False: 1.75, True: 1.94}
SIZES = {
    False: {"wide": (0.65, 0.50), "tall": (0.46, 0.60), "square": (0.54, 0.54)},
    True: {"wide": (1.05, 0.81), "tall": (0.66, 0.86), "square": (0.82, 0.82)},
}


def on_canvas(cy):
    return turn(x=TILT, at=(0, cy, 0))


def station(b, lead):
    hw = 1.0 if lead else 0.7
    w, h = SIZES[lead]["wide"]
    lx = 0.55 if lead else 0.28
    top, foot = TOP[lead], FOOT[lead]
    for sx in (-1, 1):
        b.stick((sx * lx, 0, -0.075), (sx * lx * 0.36, top, 0.096), 0.042, 0.024, tile="wood", tint=OAK, chamfer=0.004)
    b.stick((0, 0, 0.32), (0, top - 0.08, 0.125), 0.04, 0.024, tile="wood", tint=OAK)
    b.stick((0, 0.36, -0.02), (0, top + 0.03, 0.078), 0.05, 0.02, tile="darkwood", tint=srgb("#f4e2cc"))
    for y, k in ((0.36, 0.86), (top - 0.05, 0.4)):
        t = y / top
        z = -0.05 + 0.171 * t
        b.bar((2 * lx * (1 - 0.64 * t) + 0.07, 0.045, 0.02), (0, y, z), tile="wood", tint=OAK)
    # The ledge the canvas stands on, and its lip.
    z = -h / 2 * math.sin(TILT)
    b.bar((w + 0.12, 0.026, 0.1), (0, foot - 0.012, z - 0.005), tile="wood", tint=OAK)
    b.bar((w + 0.12, 0.022, 0.01), (0, foot + 0.006, z - 0.05), tile="wood", tint=OAK)
    for x, y, zz in ((0.05, foot - 0.05, z + 0.03), (0.045, top - 0.12, 0.05)):
        b.tube([(x, y, zz), (x + 0.03, y, zz)], 0.013, 7, "iron", caps=True)
    if not b.far:
        rag = [(-w / 2 + 0.02, 0.0), (-w / 2 + 0.05, 0.004), (-w / 2 + 0.09, -0.003), (-w / 2 + 0.12, 0.003)]
        P = [[(x + 0.006 * i, foot + 0.004 - 0.05 * i + (0.01 if i == 3 and j % 2 else 0), z - 0.058 - 0.004 * i + d * (1 + i)) for j, (x, d) in enumerate(rag)] for i in range(4)]
        uv = [[(0.2 + 0.2 * j, 0.2 * i) for j in range(4)] for i in range(4)]
        b.grid(P, uv, "linen", srgb("#e6b8a4"))
        b.grid(P, uv, "linen", srgb("#d9a893"), flip=True)
    table(b, hw - 0.19)
    if not b.far:
        rng = np.random.default_rng(4)
        for i in range(11):
            b.blob(rng.uniform(0.006, 0.018), (rng.uniform(-0.3, hw - 0.12), 0.012, rng.uniform(-0.31, -0.04)), "plain", PAINTS[i % 6], rise=0.0015, segs=7, seed=100 + i, rough=0.35)


def table(b, x):
    """The stool: a round top splashed with paint, three legs, and what stands on it."""
    z, top = -0.13, 0.615
    n = 8 if b.far else 18
    b.plate([(math.cos(a) * 0.175, -math.sin(a) * 0.175) for a in np.linspace(0, 2 * math.pi, n, endpoint=False)], top - 0.026, top, "wornwood", at=(x, 0, z))
    feet = []
    for k in range(3):
        a = 0.5 + k * 2 * math.pi / 3
        lo, hi = (x + math.cos(a) * 0.165, 0, z + math.sin(a) * 0.165), (x + math.cos(a) * 0.09, top - 0.02, z + math.sin(a) * 0.09)
        b.stick(lo, hi, 0.032, tile="darkwood", tint=srgb("#f6e6d2"))
        feet.append(np.array(lo) + (np.array(hi) - lo) * 0.38)
    for k in range(3):
        b.tube([feet[k], feet[(k + 1) % 3]], 0.009, 5, "darkwood", srgb("#f6e6d2"))
    # Tins of paint, run over their rims.
    for i, (dx, dz) in enumerate(((-0.105, 0.05), (-0.03, 0.105), (0.055, 0.095))):
        at = (x + dx, top, z + dz)
        if b.far:
            b.lathe([(0.032, 0), (0.032, 0.07), (0, 0.07)], 6, "plain", PAINTS[i], at, far_segs=6)
            continue
        b.lathe([(0.031, 0), (0.031, 0.069), (0.0335, 0.071), (0.031, 0.074), (0.028, 0.066)], 12, "steel", WHITE, at)
        b.lathe([(0.0285, 0.0655), (0, 0.0665)], 12, "plain", PAINTS[i], at, rough=0.15)
        a = np.linspace(0.5 + i, 1.7 + i, 5)
        P = [np.stack([at[0] + np.cos(a) * r, at[1] + y - d * np.array([0, 0.018, 0.04, 0.012, 0]), at[2] - np.sin(a) * r], 1) for r, y, d in ((0.0290, 0.0745, 0), (0.0345, 0.0735, 0), (0.0322, 0.06, 1))]
        b.grid(P, [[(0.2 + 0.1 * j, 0.3 * i2) for j in range(5)] for i2 in range(3)], "plain", PAINTS[i], rough=0.2)
    jar(b, (x + 0.112, top, z + 0.015))
    palette(b, x - 0.025, top, z - 0.055)
    if not b.far:
        for i, (dx, dz, y) in enumerate(((0.1, -0.075, 0.5), (0.065, -0.115, 0.2))):
            keep = b.m
            b.m = keep @ turn(y=y, at=(x + dx, top + 0.009, z + dz))
            b.tube([(-0.035, 0, 0), (0.0, 0, 0), (0.025, -0.002, 0)], [0.009, 0.009, 0.004], 7, "plain", (PAINTS[5], PAINTS[3])[i], rough=0.35, caps=True)
            b.tube([(0.025, -0.002, 0), (0.037, -0.002, 0)], 0.0055, 6, "plain", srgb("#f2f2ee"), caps=True)
            b.m = keep


def jar(b, at):
    b.lathe([(0.029, 0), (0.032, 0.02), (0.031, 0.075), (0.026, 0.085), (0.028, 0.095), (0.023, 0.094), (0, 0.075)], 12, "glaze", srgb("#a9b9b4"), at, far_segs=6)
    for i, (dx, dz, long) in enumerate(((-0.03, 0.02, 0.17), (0.022, 0.035, 0.19), (0.028, -0.015, 0.16), (-0.012, -0.03, 0.18), (0.004, 0.004, 0.2))):
        lo, hi = np.array(at) + (dx * 0.3, 0.05, dz * 0.3), np.array(at) + (dx * 1.1, long, dz * 1.1)
        d = (hi - lo) / np.linalg.norm(hi - lo)
        b.tube([lo, hi], [0.0035, 0.0045], 5, "wood", srgb(("#ffd9a0", "#d96a5a", "#ffd9a0", "#6a8ac0", "#ffd9a0")[i]), rough=0.35)
        b.tube([hi, hi + d * 0.018], 0.0055, 5, "steel")
        b.tube([hi + d * 0.018, hi + d * 0.032, hi + d * 0.05], [0.006, 0.0075, 0.002], 6, "bristle", (srgb("#c9a070"), PAINTS[0], PAINTS[2], srgb("#c9a070"), PAINTS[1])[i], caps=True)


def palette(b, x, y, z):
    if b.far:
        return
    a = np.linspace(0, 2 * math.pi, 22, endpoint=False)
    r = 1 - 0.34 * np.exp(-((a - 5.2) / 0.32) ** 2)
    b.plate(np.stack([np.cos(a) * 0.105 * r, -np.sin(a) * 0.075 * r], 1), 0, 0.006, "wood", srgb("#f0cfa0"), edge=0.002, rough=0.3, at=(x, y + 0.001, z), y=0.4, under=False)
    for i, (dx, dz) in enumerate(((-0.075, 0.0), (-0.055, 0.035), (-0.015, 0.05), (0.03, 0.045), (0.07, 0.02), (0.02, -0.005))):
        c, s = math.cos(0.4), math.sin(0.4)
        b.blob(0.0125 if i < 5 else 0.024, (x + dx * c + dz * s, y + 0.007, z - dx * s + dz * c), "plain", PAINTS[i] if i < 5 else srgb("#8fa6b8"), rise=0.006 if i < 5 else 0.002, segs=8, seed=130 + i, rough=0.2)


def canvas(b, lead, form):
    """Linen folded round a stretcher, the clamp that holds its top, and its front towards the maker, which takes the picture."""
    w, h = SIZES[lead][form]
    cy = FOOT[lead] + h / 2
    b.bar((0.09, 0.03, 0.075), (0, cy + h / 2 * math.cos(TILT) + 0.014, h / 2 * math.sin(TILT) + 0.012), tile="darkwood")
    b.m = b.m @ on_canvas(cy)
    b.bar((w, h, 0.018), (0, 0, 0.002), tile="plain", tint=srgb("#efe6d2"), end="plain", chamfer=0.003, rough=0.95)
    for sy in (-1, 1):
        b.bar((w, 0.045, 0.014), (0, sy * (h / 2 - 0.0225), 0.018), tile="palewood", small=True)
    for sx in (-1, 1) + ((0,) if lead else ()):
        b.bar((0.045, h - 0.09, 0.0135), (sx * (w / 2 - 0.0225), 0, 0.018), tile="palewood", small=True)
    n = 1 if b.far else 2
    xs, ys = np.linspace(-w / 2 + 0.001, w / 2 - 0.001, n + 1), np.linspace(-h / 2 + 0.001, h / 2 - 0.001, n + 1)
    # The maker looks along +z, so their right is -x.
    P = [[(x, y, -0.0085) for x in xs[::-1]] for y in ys]
    UV = [[(0.5 - x / w, y / h + 0.5) for x in xs[::-1]] for y in ys]
    b.grid(P, UV, "canvas", mask=0.75)


def models():
    yield "painting", lambda b: station(b, False), True
    yield "painting-lead", lambda b: station(b, True), True
    for lead in (False, True):
        for form in SIZES[lead]:
            yield f"canvas-{form}{'-lead' if lead else ''}", (lambda b, lead=lead, form=form: canvas(b, lead, form)), False
