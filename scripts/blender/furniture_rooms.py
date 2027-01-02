# The review rooms' boards and projector, the gym's stands and the table tennis table (scripts/blender/furniture.py). What is
# written on the boards is ReviewRoom.tsx's, the loaded bars Gym.tsx's, the ball and paddles PingPong.tsx's; their measures are
# gym.ts's and pingpong.ts's, which the test holds these to.
import math

import numpy as np

from craft_build import turn
from furniture_build import WHITE, padded
from furniture_things import BLACK, PAPER, STEEL, outline, top

CHROME = "#d5d8da"


def moulding(b, w, h, mid, section, stuff, tint, rough=0.45):
    """A mitred frame round an opening `w` by `h`, its middle `mid` up: its section as (outwards from the opening, towards you)."""
    corners = [(1, 1), (-1, 1), (-1, -1), (1, -1)]
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(np.array(section), axis=0), axis=1))])
    for k in range(4):
        (ax, ay), (bx, by) = corners[k], corners[(k + 1) % 4]
        P = np.array([[(ax * (w / 2 + o), mid + ay * (h / 2 + o), z), (bx * (w / 2 + o), mid + by * (h / 2 + o), z)] for o, z in section])
        length = w if k % 2 == 0 else h
        uv = np.array([b.squares(stuff, np.array((-o, length + o)) + k * 0.7, np.full(2, run[i])) for i, (o, _) in enumerate(section)])
        flip = np.cross(P[2, 1] - P[2, 0], P[4, 0] - P[1, 0])[2] < 0
        b.grid(P[:, ::-1] if flip else P, stuff, tint, uv=uv[:, ::-1] if flip else uv, rough=rough, lit=0.97)


def sketch_board(b):
    """The drawing board on the wall, 3.6 by 2.4 m in an oak frame, its middle 1.33 up; a tray of pens and a cloth under it."""
    mid = 1.33
    b.bar((3.66, 2.46, 0.06), at=(0, mid, 0.005), stuff="plaster", tint="#efeadb", chamfer=0)
    moulding(b, 3.6, 2.4, mid, [(-0.003, 0.036), (-0.003, 0.054), (0.008, 0.062), (0.050, 0.062), (0.066, 0.054), (0.070, -0.040)], "oak", WHITE)
    b.bar((1.50, 0.014, 0.085), at=(0, 0.060, 0.072), chamfer=0.003)
    b.bar((1.50, 0.026, 0.010), at=(0, 0.070, 0.113), chamfer=0.003)
    for k, t in enumerate(("#296f96", "#a54b63", "#36806b", "#3a3f44")):
        x = -0.52 + k * 0.17
        b.tube([(x, 0.078, 0.070 + 0.006 * (k % 2)), (x + 0.105, 0.078, 0.076)], 0.010, sides=7, stuff="plaster", tint=PAPER, rough=0.3)
        b.tube([(x + 0.105, 0.078, 0.076), (x + 0.140, 0.078, 0.078)], 0.0108, sides=7, stuff="plaster", tint=t, rough=0.3)
    b.bar((0.15, 0.040, 0.050), at=(0.36, 0.088, 0.075), y=0.05, stuff="weave", tint="#55707a", chamfer=0.006)
    b.bar((0.15, 0.014, 0.050), at=(0.36, 0.113, 0.075), y=0.05, stuff="walnut", chamfer=0.003)


def screen(b):
    """The projector's pull-down screen: its roller case against the wall, the cloth 4.6 by 2.62 m with its black border, a weighted bar and a cord; the picture's middle 1.45 up."""
    mid = 1.45
    b.bar((4.74, 2.76, 0.012), at=(0, mid, 0.034), stuff="plaster", tint="#2f3336", chamfer=0, rough=0.9, lit=1.0)
    b.tube([(-2.44, 2.89, 0.0), (2.44, 2.89, 0.0)], 0.062, sides=12, stuff="plaster", tint="#ece6d8", rough=0.4)
    for s in (-1, 1):
        b.tube([(s * 2.44, 2.89, 0.0), (s * 2.465, 2.89, 0.0)], 0.066, sides=12, stuff="plaster", tint="#4a4c4f", rough=0.5)
        b.bar((0.05, 0.10, 0.09), at=(s * 1.9, 2.89, -0.050), stuff="metal", tint=STEEL, chamfer=0)
    b.tube([(-2.39, 0.060, 0.034), (2.39, 0.060, 0.034)], 0.020, sides=8, tint=STEEL, rough=0.35)
    b.tube([(0, 0.045, 0.034), (0.003, 0.020, 0.036)], 0.0025, sides=4, stuff="plaster", tint=PAPER)
    b.lathe([(0, 0), (0.010, 0.002), (0.013, 0.012), (0.006, 0.026), (0, 0.028)], 8, "walnut", at=(0.003, 0.0, 0.036))


def projector(b):
    """A projector on the review table, its lens to the screen (-z): rounded case, slats at the back and sides, a lit lens, its lead; and pads of sticky notes about. Coordinates are the room's, the floor at 0."""
    y = 0.765
    keep, b.m = b.m, b.m @ turn(at=(0, y, 1.1))
    case = padded(0.48, 0.19, 0.37, 0.035, step=0.05, puff=0.004).moved(turn(at=(0, 0.118, 0)))
    b.soft(case.part(220), "plaster", "#ece7db", rough=0.4, bump=0.2)
    for x in (-0.19, 0.19):
        for z in (-0.13, 0.13):
            b.tube([(x, 0.0, z), (x, 0.03, z)], 0.014, sides=7, stuff="rubber")
    for k in range(6):
        b.bar((0.30, 0.007, 0.004), at=(0, 0.075 + k * 0.017, 0.188), stuff="plaster", tint="#4a4c4f", chamfer=0)
        for s in (-1, 1):
            b.bar((0.004, 0.007, 0.18), at=(s * 0.243, 0.075 + k * 0.017, 0.03), stuff="plaster", tint="#4a4c4f", chamfer=0)
    b.m = b.m @ turn(x=-math.pi / 2, at=(0.10, 0.125, -0.178))
    b.lathe([(0.086, -0.01), (0.086, 0.030), (0.080, 0.038), (0.070, 0.038), (0.064, 0.020), (0.064, 0.020), (0.060, 0.026), (0.035, 0.034), (0.0, 0.037)], 18, "plaster", "#3d4246", rough=0.25, lit=1.0)
    b.lathe([(0.056, 0.0285), (0.035, 0.0352), (0.0, 0.0382)], 18, "plaster", "#c9ecf5", rough=0.05, lit=1.0)
    b.m = keep @ turn(at=(0, y, 1.1))
    for k, t in enumerate(("#78b7a0", "#dcd6ca", "#dcd6ca")):
        b.tube([(-0.14 + k * 0.035, 0.214, 0.10), (-0.14 + k * 0.035, 0.2195, 0.10)], 0.011, sides=8, stuff="plaster", tint=t, rough=0.3)
    b.m = keep
    # Its lead lies in a loose curve along the table and over its edge.
    lead = np.array([(-0.16, y + 0.06, 1.28), (-0.17, y + 0.015, 1.33), (-0.20, y + 0.005, 1.42), (-0.30, y + 0.005, 1.50), (-0.42, y + 0.005, 1.46), (-0.55, y + 0.005, 1.48), (-0.640, y + 0.005, 1.51), (-0.662, y - 0.015, 1.51), (-0.664, y - 0.10, 1.51)])
    ends = np.concatenate([2 * lead[:1] - lead[1:2], lead, 2 * lead[-1:] - lead[-2:-1]])
    smooth = [0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - s) * t * t + (3 * q - p - 3 * r + s) * t ** 3) for p, q, r, s in zip(ends, ends[1:], ends[2:], ends[3:]) for t in (0, 1 / 3, 2 / 3)]
    b.tube(smooth + [lead[-1]], 0.0045, sides=5, stuff="rubber", tint="#4a4c4f")
    # Pads of notes, the top sheet of each lifting at its free edge.
    for i, t in enumerate(("#efd481", "#c5dbac", "#e7b8bd")):
        b.m = keep @ turn(y=i * 0.3, at=(-0.35 + i * 0.34, y, -0.15 + i * 0.28))
        b.bar((0.150, 0.012, 0.150), at=(0, 0.006, 0), stuff="plaster", tint=t, chamfer=0)
        u = np.linspace(0, 1, 6)
        b.grid([[(x, 0.0128 + 0.022 * k ** 3, 0.075 - 0.150 * k + 0.012 * k ** 3) for x in (-0.075, 0.075)] for k in u][::-1], "plaster", t, lit=1.0)
        b.bar((0.080, 0.0005, 0.003), at=(-0.01, 0.0137, 0.040), stuff="plaster", tint="#55504a", chamfer=0)
        b.bar((0.055, 0.0005, 0.003), at=(-0.022, 0.0137, 0.022), stuff="plaster", tint="#55504a", chamfer=0)
    b.m = keep


# -------------------------------------------------------------------- the gym

def holes(b, x, z, y0, y1, step):
    """Pin holes up an upright's face."""
    for y in np.arange(y0, y1, step):
        b.bar((0.020, 0.020, 0.001), at=(x, y, z), stuff="plaster", tint="#16181a", chamfer=0, lit=1.0)


def jhook(b, x, y, z0, z1, wide=0.05):
    """A hook reaching from an upright at z0 to the bar at z1, lined with plastic; the bar lies on y."""
    d = math.copysign(1, z1 - z0)
    b.bar((wide, 0.10, 0.012), at=(x, y - 0.04, z0 + d * 0.006), stuff="metal", tint=CHROME, chamfer=0.002, rough=0.3)
    b.bar((wide, 0.016, abs(z1 - z0) + 0.035), at=(x, y - 0.018, (z0 + z1) / 2 + d * 0.0175), stuff="metal", tint=CHROME, chamfer=0.002, rough=0.3)
    b.bar((wide, 0.010, abs(z1 - z0) + 0.020), at=(x, y - 0.005, (z0 + z1) / 2 + d * 0.010), stuff="rubber", tint="#c9a25a", chamfer=0)
    b.bar((wide, 0.060, 0.012), at=(x, y + 0.006, z1 + d * 0.034), stuff="metal", tint=CHROME, chamfer=0.002, rough=0.3)


POWDER = "#55707a"


def gym_rack(b):
    """A squat stand in petrol powder coat: uprights with pin holes, hooks back to the bar at 1.4 m, safety arms, feet bolted down."""
    for s in (-1, 1):
        b.bar((0.07, 1.98, 0.07), at=(s * 0.62, 1.01, 0.1), stuff="plaster", tint=POWDER, chamfer=0.006, rough=0.5)
        b.bar((0.10, 0.05, 0.70), at=(s * 0.62, 0.025, 0.1), stuff="plaster", tint=POWDER, chamfer=0.006, rough=0.5)
        b.bar((0.12, 0.10, 0.010), at=(s * 0.62, 0.10, 0.140), stuff="plaster", tint=POWDER, chamfer=0)
        holes(b, s * 0.62, 0.1355, 0.45, 1.85, 0.10)
        jhook(b, s * 0.62, 1.384, 0.065, -0.04)
        b.bar((0.055, 0.055, 0.46), at=(s * 0.62, 0.63, -0.13), stuff="metal", tint=CHROME, chamfer=0.004, rough=0.35)
        b.bar((0.045, 0.012, 0.44), at=(s * 0.62, 0.663, -0.13), stuff="rubber", chamfer=0)
        b.stick((s * 0.62, 0.34, 0.1), (s * 0.62, 0.045, 0.37), 0.04, stuff="plaster", tint=POWDER, chamfer=0)
        for z in (-0.20, 0.41):
            b.tube([(s * 0.62, 0.049, z), (s * 0.62, 0.057, z)], 0.012, sides=6, tint=CHROME)
    b.bar((1.30, 0.06, 0.07), at=(0, 1.97, 0.1), stuff="plaster", tint=POWDER, chamfer=0.006, rough=0.5)


def gym_bench(b):
    """The bench: a stitched pad, 0.45 m up, on a steel spine, and the uprights over its head end, their hooks at 1 m."""
    mid, long = -0.80, 1.30
    pad = padded(0.30, 0.075, long, 0.028, step=0.035, puff=0.004).moved(turn(at=(0, 0.4075, mid)))
    b.soft(pad.part(360), "leather", "#5a4038", rough=0.5)
    for s in (-1, 1):
        b.tube([(s * 0.147, 0.408, mid - long / 2 + 0.03), (s * 0.147, 0.408, mid + long / 2 - 0.03)], 0.005, sides=5, stuff="leather", tint="#3d2c27")
    b.bar((0.26, 0.012, long - 0.06), at=(0, 0.364, mid), stuff="plaster", tint="#3a3430", chamfer=0)
    b.bar((0.07, 0.05, long - 0.10), at=(0, 0.334, mid), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
    for z in (-1.30, -0.27):
        b.bar((0.06, 0.32, 0.06), at=(0, 0.17, z), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
        b.bar((0.42, 0.04, 0.07), at=(0, 0.02, z), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
        for s in (-1, 1):
            b.bar((0.03, 0.045, 0.076), at=(s * 0.205, 0.0225, z), stuff="rubber", chamfer=0)
    for s in (-1, 1):
        b.bar((0.06, 1.10, 0.06), at=(s * 0.55, 0.57, -1.27), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
        b.bar((0.066, 0.03, 0.066), at=(s * 0.55, 1.13, -1.27), stuff="rubber", chamfer=0)
        holes(b, s * 0.55, -1.2395, 0.60, 0.90, 0.08)
        jhook(b, s * 0.55, 0.984, -1.24, -1.20, 0.045)
        b.bar((0.08, 0.05, 0.44), at=(s * 0.55, 0.025, -1.18), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
    b.bar((1.10, 0.05, 0.05), at=(0, 0.20, -1.27), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)


def gym_pullup(b):
    """The pull-up rig: four posts from the floor, beams back to the wall, the bar 2.35 m up with grips wound in tape."""
    front, back = 0.04, -0.87
    for s in (-1, 1):
        for z in (front, back):
            b.bar((0.08, 2.42, 0.08), at=(s * 0.8, 1.23, z), stuff="plaster", tint=POWDER, chamfer=0.006, rough=0.5)
            b.bar((0.16, 0.014, 0.16), at=(s * 0.8, 0.007, z), stuff="plaster", tint=POWDER, chamfer=0.003)
        holes(b, s * 0.8, front + 0.0405, 0.55, 2.1, 0.155)
        b.bar((0.08, 0.08, front - back - 0.08), at=(s * 0.8, 2.40, (front + back) / 2), stuff="plaster", tint=POWDER, chamfer=0.006, rough=0.5)
        b.stick((s * 0.8, 2.10, back + 0.03), (s * 0.8, 2.37, back + 0.32), 0.04, stuff="plaster", tint=POWDER, chamfer=0)
        b.tube([(s * 0.25, 2.35, front), (s * 0.52, 2.35, front)], 0.0285, sides=10, stuff="weave", tint="#3a3430")
    b.bar((1.52, 0.06, 0.05), at=(0, 2.40, back), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
    b.tube([(-0.77, 2.35, front), (0.77, 2.35, front)], 0.0255, sides=10, tint=CHROME, rough=0.3)
    # A band looped over the bar, and a towel over the side beam.
    t = np.linspace(0, 2 * math.pi, 15)[:-1]
    b.tube([(0.64 + 0.012 * math.sin(a), 2.13 + 0.25 * math.cos(a), front + 0.031 * math.sin(a) * (1 if abs(math.cos(a)) < 0.9 else 1.15)) for a in t], 0.008, sides=5, stuff="rubber", tint="#c07a50", loop=True)
    drape = [(-0.052, 2.10), (-0.050, 2.25), (-0.046, 2.42), (-0.025, 2.447), (0.025, 2.447), (0.047, 2.42), (0.052, 2.25), (0.058, 2.02)]
    zs = np.linspace(-0.58, -0.30, 7)
    b.grid([[(-0.8 + x * (1 + 0.10 * math.sin(k * 2.2) * (y < 2.4)), y, z) for k, z in enumerate(zs)] for x, y in drape][::-1], "knit", "#dfe6e2")
    b.grid([[(-0.8 + x * 0.93, y, z) for z in zs[::-1]] for x, y in drape][::-1], "knit", "#dfe6e2")


def plate(b, x, y, r, w, tint):
    """A plate standing across x: a rim, a recessed face, a steel sleeve."""
    keep, b.m = b.m, b.m @ turn(z=math.pi / 2, at=(x, y, 0))
    b.lathe([(r * 0.24, -w * 0.5), (r * 0.30, -w * 0.32), (r * 0.76, -w * 0.32), (r * 0.82, -w * 0.5), (r * 0.97, -w * 0.5), (r, -w * 0.38), (r, w * 0.38), (r * 0.97, w * 0.5), (r * 0.82, w * 0.5), (r * 0.76, w * 0.32), (r * 0.30, w * 0.32), (r * 0.24, w * 0.5)], 15, "rubber", tint, rough=0.7)
    for s in (-1, 1):
        rim = [(0.027, s * w * 0.51), (r * 0.25, s * w * 0.51)]
        b.lathe(rim[::-1] if s > 0 else rim, 10, "metal", CHROME, rough=0.35)
    b.m = keep


def gym_tree(b):
    """The plate tree: a post on a plate, pegs either side, and the spare plates on them."""
    b.bar((0.06, 1.16, 0.06), at=(0, 0.60, 0), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
    b.bar((0.50, 0.04, 0.10), at=(0, 0.02, 0), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
    b.bar((0.10, 0.04, 0.50), at=(0, 0.02, 0), stuff="plaster", tint=POWDER, chamfer=0.005, rough=0.5)
    b.bar((0.066, 0.03, 0.066), at=(0, 1.19, 0), stuff="rubber", chamfer=0)
    for y, s, stack in ((0.35, -1, ((0.225, 0.07, "#b8433a"), (0.225, 0.05, "#2f5fa8"))), (0.35, 1, ((0.225, 0.05, "#2f5fa8"), (0.20, 0.04, "#3a3f44"))),
                        (0.82, -1, ((0.17, 0.04, "#e0b43a"),)), (0.82, 1, ((0.14, 0.035, "#4f9a5a"), (0.14, 0.035, "#4f9a5a")))):
        b.tube([(s * 0.03, y, 0), (s * 0.235, y, 0)], 0.024, sides=10, tint=CHROME, rough=0.3)
        x = 0.040
        for r, w, t in stack:
            plate(b, s * (x + w / 2), y, r, w, t)
            x += w + 0.003


def water_cooler(b):
    """The cooler's stand, 0.34 m square and 1 m high, facing +z: an enamelled case with a recess, two taps over a drip tray, a stack of paper cups at its side. The bottle on it is Regulars.tsx's, seen through."""
    enamel = dict(stuff="plaster", tint="#e6e0d2", rough=0.35, bump=0.2)
    b.bar((0.34, 0.60, 0.34), at=(0, 0.33, 0), chamfer=0.012, **enamel)
    b.bar((0.34, 0.16, 0.34), at=(0, 0.91, 0), chamfer=0.012, **enamel)
    b.bar((0.34, 0.22, 0.16), at=(0, 0.73, -0.09), chamfer=0, **enamel)
    for s in (-1, 1):
        b.bar((0.030, 0.22, 0.18), at=(s * 0.155, 0.73, 0.075), chamfer=0.004, **enamel)
    b.bar((0.28, 0.20, 0.004), at=(0, 0.73, -0.008), stuff="plaster", tint="#55707a", chamfer=0, rough=0.4)
    b.bar((0.31, 0.03, 0.31), at=(0, 0.015, 0), stuff="rubber", chamfer=0)
    b.bar((0.29, 0.48, 0.008), at=(0, 0.33, 0.172), chamfer=0.003, **enamel)
    b.tube([(0.115, 0.44, 0.176), (0.115, 0.44, 0.192), (0.115, 0.52, 0.192), (0.115, 0.52, 0.176)], 0.006, sides=6, tint=CHROME, rough=0.3)
    b.bar((0.26, 0.014, 0.15), at=(0, 0.637, 0.085), stuff="metal", tint=CHROME, chamfer=0.003, rough=0.35)
    for k in range(7):
        b.bar((0.22, 0.001, 0.007), at=(0, 0.6445, 0.035 + k * 0.017), stuff="plaster", tint="#2f3336", chamfer=0, lit=1.0)
    for s, t in ((-1, "#4f7f96"), (1, "#b9563c")):
        b.tube([(s * 0.065, 0.800, -0.005), (s * 0.065, 0.800, 0.060), (s * 0.065, 0.765, 0.068)], [0.013, 0.013, 0.009], sides=8, tint=CHROME, rough=0.3)
        b.bar((0.030, 0.012, 0.048), at=(s * 0.065, 0.820, 0.066), x=-0.25, stuff="plaster", tint=t, chamfer=0.004, rough=0.3)
    # The collar the bottle stands in, and one cup left beside it.
    b.lathe([(0.120, 0.985), (0.120, 1.010), (0.106, 1.016), (0.092, 1.004), (0.0, 1.002)], 20, "plaster", "#55707a", rough=0.4)
    paper = dict(stuff="plaster", tint="#f4f1ea", rough=0.8)
    b.lathe([(0.0, 0.0), (0.024, 0.0), (0.031, 0.080), (0.034, 0.082), (0.031, 0.084), (0.022, 0.010), (0.0, 0.008)], 12, at=(0.128, 0.990, 0.128), **paper)
    for k in range(7):
        b.lathe([(0.026, 0.60 + k * 0.016), (0.033, 0.66 + k * 0.016), (0.035, 0.664 + k * 0.016), (0.031, 0.664 + k * 0.016)], 10, at=(0.215, 0.10, 0.0), **paper)
    b.bar((0.05, 0.012, 0.085), at=(0.19, 0.694, 0.0), stuff="metal", tint=CHROME, chamfer=0)
    b.bar((0.008, 0.20, 0.03), at=(0.175, 0.79, 0.0), stuff="metal", tint=CHROME, chamfer=0)


def mat(b):
    """A mat to stretch and sit on, 0.7 by 1.7 m: ribbed, its corners round, its edge bound, a line across and along to stand by."""
    o = outline(0.70, 1.70, 0.045, per=4)
    top(b, o, 0.0, 0.015, "weave", edge=0.004, along=1, rough=0.9, mask=1.0, lit=1.0)
    rim = outline(0.680, 1.680, 0.035, per=4)
    b.tube(np.stack([rim[:, 0], np.full(len(rim), 0.0135), rim[:, 1]], 1), 0.0045, sides=5, stuff="knit", tint="#e9dfcd", loop=True, lit=1.0)
    for size, at in (((0.50, 0.0006, 0.010), (0, 0.0155, 0.0)), ((0.010, 0.0006, 1.20), (0, 0.0155, 0.0)), ((0.30, 0.0006, 0.010), (0, 0.0155, 0.60)), ((0.30, 0.0006, 0.010), (0, 0.0155, -0.60))):
        b.bar(size, at=at, stuff="plaster", tint="#e9dfcd", chamfer=0, lit=1.0)


# -------------------------------------------------------------------- table tennis

def table_tennis(b):
    """Table tennis, its ends at ±1.37 along x, its top 0.76 m up: painted boards with white lines on a steel edge, folding legs on wheels, a net held by clamps."""
    L, W, H, line = 2.74, 1.525, 0.76, 0.02
    for s in (-1, 1):
        b.bar((L / 2 - 0.003, 0.024, W), at=(s * (L / 4 + 0.0008), H - 0.012, 0), stuff="plaster", tint="#2f6f93", chamfer=0.002, rough=0.45, bump=0.3, lit=1.0)
        b.bar((L / 2 - 0.06, 0.045, 0.022), at=(s * L / 4, H - 0.046, W / 2 - 0.05), stuff="metal", tint=BLACK, chamfer=0)
        b.bar((L / 2 - 0.06, 0.045, 0.022), at=(s * L / 4, H - 0.046, -W / 2 + 0.05), stuff="metal", tint=BLACK, chamfer=0)
        b.bar((0.022, 0.045, W - 0.10), at=(s * (L / 2 - 0.05), H - 0.046, 0), stuff="metal", tint=BLACK, chamfer=0)
        b.bar((0.030, 0.05, W - 0.10), at=(s * 0.06, H - 0.05, 0), stuff="metal", tint=BLACK, chamfer=0)
        paint = dict(stuff="plaster", tint="#f4f1e8", chamfer=0, rough=0.5, lit=1.0)
        b.bar((L / 2 - 0.006, 0.0012, line), at=(s * L / 4, H + 0.0004, W / 2 - line / 2 - 0.002), **paint)
        b.bar((L / 2 - 0.006, 0.0012, line), at=(s * L / 4, H + 0.0004, -W / 2 + line / 2 + 0.002), **paint)
        b.bar((line, 0.0012, W - 0.004), at=(s * (L / 2 - line / 2 - 0.002), H + 0.0005, 0), **paint)
        b.bar((L / 2 - 0.006, 0.0012, 0.003), at=(s * L / 4, H + 0.0004, 0), **paint)
        for z in (-0.6, 0.6):
            b.tube([(s * 1.05, H - 0.03, z), (s * 1.05, 0.075, z)], 0.022, sides=8, tint="#a9adb0", rough=0.4)
            b.tube([(s * 1.05 - 0.016, 0.045, z), (s * 1.05 + 0.016, 0.045, z)], 0.045, sides=12, stuff="rubber")
            b.tube([(s * 1.05 - 0.021, 0.045, z), (s * 1.05 + 0.021, 0.045, z)], 0.017, sides=7, tint="#d5d8da", rough=0.4)
            b.stick((s * 1.05, 0.34, z), (s * 0.56, H - 0.06, z), 0.022, stuff="metal", tint=BLACK, chamfer=0)
        b.tube([(s * 1.05, 0.20, -0.6), (s * 1.05, 0.20, 0.6)], 0.016, sides=8, tint="#a9adb0", rough=0.4)
    # The net: its cloth, the white tape along its top, posts and clamps.
    n = 0.1525
    b.bar((0.003, n - 0.018, W + 0.28), at=(0, H + (n - 0.018) / 2 + 0.003, 0), stuff="weave", tint="#c3cccb", chamfer=0, lit=1.0)
    b.bar((0.008, 0.016, W + 0.29), at=(0, H + n - 0.008, 0), stuff="weave", tint="#f7f4ec", chamfer=0, lit=1.0)
    for s in (-1, 1):
        z = s * (W / 2 + 0.16)
        b.tube([(0, H - 0.05, z), (0, H + n + 0.005, z)], 0.011, sides=8, tint=BLACK, rough=0.5)
        b.bar((0.06, 0.014, 0.20), at=(0, H + 0.008, z - s * 0.09), stuff="metal", tint=BLACK, chamfer=0.003)
        b.bar((0.06, 0.014, 0.20), at=(0, H - 0.045, z - s * 0.09), stuff="metal", tint=BLACK, chamfer=0.003)
        b.tube([(0, H - 0.10, z - s * 0.13), (0, H - 0.045, z - s * 0.13)], [0.014, 0.008], sides=7, stuff="plaster", tint="#b9563c")


def models():
    yield "sketch-board", sketch_board, 60
    yield "screen", screen, 60
    yield "projector", projector, 120
    yield "gym-rack", gym_rack, 200
    yield "gym-bench", gym_bench, 200
    yield "gym-pullup", gym_pullup, 200
    yield "gym-tree", gym_tree, 260
    yield "water-cooler", water_cooler, 100
    yield "mat", mat, 20
    yield "table-tennis", table_tennis, 220
