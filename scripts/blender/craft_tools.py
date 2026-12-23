# What the makers hold in their right hand (scripts/blender/craft.py), in the hand's frame (src/ui/world/Crafts.tsx, HandTool):
# the arm hangs along -y with the hand at its end, +z is forward. A potter's hands are on the clay.
import math

import numpy as np

from craft_build import WHITE, srgb, turn

GRIP = srgb("#f2c795")


def saw(b):
    """A panel saw: a shaped handle, a tapering blade down from the hand, its teeth along the front."""
    a = np.linspace(0, 2 * math.pi, 15)
    # The handle: a rounded ring the hand is through, and the cheek the blade is bolted to.
    path = np.stack([np.zeros(15), 0.004 + np.sin(a) * 0.05, 0.028 + np.cos(a) * 0.036], 1)
    b.tube(path, 0.0115, 7, "wood", GRIP, rough=0.35)
    b.bar((0.02, 0.05, 0.09), (0, -0.054, 0.04), tile="wood", tint=GRIP, rough=0.35, chamfer=0.006)
    for z in (0.022, 0.056):
        b.tube([(-0.0115, -0.058, z), (0.0115, -0.058, z)], 0.006, 7, "steel", srgb("#f0d9a0"), caps=True)
    n = 26
    ys = np.linspace(-0.05, -0.44, n)
    back = np.full(n, -0.01) + np.linspace(0, 0.03, n)
    teeth = 0.09 - np.linspace(0, 0.018, n) + np.where(np.arange(n) % 2, 0.005, 0)
    for side in (-1, 1):
        P = np.array([[(side * 0.0012, y, z) for y, z in zip(ys, edge)] for edge in (back, teeth)])
        b.grid(P, [[(0.1 + 0.8 * i / n, v) for i in range(n)] for v in (0.1, 0.9)], "steel", srgb("#eef0f2"), flip=side < 0)


def hammer(b):
    b.tube([(0, 0, -0.05), (0, 0, 0.0), (0, 0, 0.06), (0, 0, 0.16), (0, 0, 0.27)], [0.014, 0.0165, 0.015, 0.0115, 0.0125], 8, "wood", GRIP, rough=0.35, caps=True)
    # The head: its face down, the neck, and the claw curving away.
    b.tube([(0, -0.062, 0.258), (0, -0.038, 0.258), (0, -0.036, 0.258), (0, -0.018, 0.258)], [0.0155, 0.016, 0.0115, 0.0125], 9, "steel", srgb("#d5d8dc"), caps=True)
    b.bar((0.026, 0.042, 0.03), (0, 0.0, 0.258), tile="iron", end="iron", chamfer=0.005)
    for sx in (-1, 1):
        b.tube([(sx * 0.006, 0.018, 0.258), (sx * 0.0085, 0.042, 0.254), (sx * 0.0115, 0.062, 0.238)], [0.0085, 0.0065, 0.0025], 6, "steel", srgb("#d5d8dc"), caps=True)


def brush(b):
    b.tube([(0, 0.075, 0.02), (0, 0.03, 0.02), (0, -0.06, 0.02), (0, -0.13, 0.02), (0, -0.165, 0.02)], [0.0025, 0.005, 0.0085, 0.0065, 0.006], 7, "wood", srgb("#c8584a"), rough=0.25, caps=True)
    b.tube([(0, -0.163, 0.02), (0, -0.17, 0.02), (0, -0.2, 0.02)], [0.0068, 0.0072, 0.0088], 8, "steel", srgb("#f1d9a2"))
    b.tube([(0, -0.199, 0.02), (0, -0.213, 0.02)], [0.0092, 0.0112], 8, "yarn", srgb("#b98d5c"))
    b.tube([(0, -0.213, 0.02), (0, -0.226, 0.02), (0, -0.244, 0.02)], [0.0115, 0.0105, 0.0015], 8, "plain", srgb("#3f79c4"), rough=0.2, caps=True)


def mallet(b):
    b.tube([(0, 0, -0.045), (0, 0, 0.0), (0, 0, 0.08), (0, 0, 0.2)], [0.0135, 0.0165, 0.0135, 0.0125], 8, "wood", GRIP, rough=0.4, caps=True)
    b.lathe([(0, -0.058), (0.036, -0.058), (0.036, -0.058), (0.043, -0.05), (0.046, -0.012), (0.044, 0.03), (0.037, 0.05), (0.037, 0.05), (0, 0.05)], 12, "wornwood", srgb("#f2e0c8"), (0, 0, 0.22))


def shuttle(b):
    """A boat shuttle, its two pointed ends and the yarn wound in its middle."""
    xs = np.array([-0.15, -0.145, -0.125, -0.09, -0.05, 0.05, 0.09, 0.125, 0.145, 0.15])
    wide = np.array([0.0015, 0.007, 0.0155, 0.022, 0.025, 0.025, 0.022, 0.0155, 0.007, 0.0015])
    ring = [(math.cos(t), math.sin(t)) for t in np.linspace(0, 2 * math.pi, 9)]
    P = [[(x, -0.02 + s * w * 0.52, 0.022 + c * w) for c, s in ring] for x, w in zip(xs, wide)]
    b.grid(P, [[(0.1 + 0.25 * i / 9, 0.1 + 0.6 * j / 8) for j in range(9)] for i in range(10)], "wood", srgb("#f6d6a6"), closed=True, rough=0.3, flip=True)
    b.tube([(-0.062, -0.008, 0.022), (-0.045, -0.005, 0.022), (0.045, -0.005, 0.022), (0.062, -0.008, 0.022)], [0.004, 0.0125, 0.0125, 0.004], 8, "yarn", srgb("#c0504d"), caps=True)


def models():
    for name, make in (("saw", saw), ("hammer", hammer), ("brush", brush), ("mallet", mallet), ("shuttle", shuttle)):
        yield f"tool-{name}", make, False
