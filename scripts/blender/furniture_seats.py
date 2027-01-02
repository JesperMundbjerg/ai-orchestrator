# The office's couches, chairs and stools (scripts/blender/furniture.py). Whoever sits has their hips 0.47 m up over x 0.55 (the
# lounge's) or 0.5 (the nooks') and their back 0.15 m behind the middle, so cushions, pillows and blankets keep clear of that.
import math

import numpy as np

from craft_build import turn
from furniture_build import WHITE, Cloth, block, cushion, padded, pillow, sheet

CREAM, OCHRE, RUST, SAGE, TEAL, COGNAC = "#f0e6d2", "#d09a42", "#b8644a", "#a3ad8c", "#6f9c97", "#b87440"


def piping(b, c, stuff, tint, r=0.0055, every=3, rings=(0, 1), **kw):
    """Cord sewn into a cushion's seams."""
    for k in rings:
        ring = c.verts[c.seams[k]]
        away = ring - c.verts.mean(0)
        b.tube((ring + away / np.linalg.norm(away, axis=1, keepdims=True) * r * 0.5)[::every], r, sides=4, stuff=stuff, tint=tint, loop=True, **kw)


def used(c, at, deep=0.014, wide=0.24):
    """Somebody often sits here."""
    top = c.verts[:, 1].max()
    dip = np.exp(-(((c.verts[:, 0] - at) / wide) ** 2 + ((c.verts[:, 2] - 0.04) / wide) ** 2)) * deep
    c.verts[:, 1] -= dip * np.clip(c.verts[:, 1] / top, 0, 1)
    return c


def upright(c, x, y, z, lean, side=0.0):
    """A cushion made lying, stood up against a back: its top faces +z."""
    return c.moved(turn(x=math.pi / 2 - lean, z=side, at=(x, y, z)))


def hidden_below(y):
    return lambda m, n: m[1] < y and n[1] < -0.6


def leg(b, x, z, h, out, stuff="oak", top=0.024, foot=0.014, tint=WHITE):
    """A turned leg, splayed outwards."""
    sx, sz = math.copysign(out, x), math.copysign(out, z)
    path = [(x, h + 0.01, z), (x + sx * 0.5, h * 0.5, z + sz * 0.5), (x + sx, 0.0, z + sz)]
    b.tube(path, [top, (top + foot) / 2, foot], sides=10, stuff=stuff, tint=tint)


def throw_pillow(b, size, at, lean, spin, stuff, tint, seed, tris=520, cord=None, full=1.0, yaw=0.0):
    c = pillow(size, size, seed=seed, full=full)
    k = 0.085 / max(c.verts[:, 1].max(), 1e-6) * full
    c.verts[:, 1] *= min(1.0, k)
    # The dent a hand leaves in its top edge.
    z = c.verts[:, 2] / size
    c.verts[:, 2] += np.exp(-(c.verts[:, 0] / (size * 0.16)) ** 2) * np.clip(-z - 0.1, 0, 1) * size * 0.16
    c = c.moved(turn(y=yaw, at=at) @ turn(x=math.pi / 2 - lean) @ turn(y=spin))
    b.soft(c.part(tris), stuff, tint)
    if cord:
        b.tube(c.verts[c.seams[0]][::4], 0.005, sides=4, stuff=stuff, tint=cord, loop=True)


def couch_boucle(b):
    """The lounge's large one: looped wool, full round arms, loose cushions with piping, turned oak legs, a blanket over its arm."""
    w, t, cord = 2.4, TEAL, "#5f8985"
    base = padded(w - 0.06, 0.19, 0.80, 0.035, puff=0.004).moved(turn(at=(0, 0.228, 0.0)))
    b.soft(base.part(260, lambda m, n: n[1] > 0.8 and abs(m[2]) < 0.3), "boucle", t)
    back = padded(w - 0.30, 0.60, 0.13, 0.055, puff=0.01).moved(turn(x=-0.10, at=(0, 0.55, -0.355)))
    b.soft(back.part(420, hidden_below(0.3)), "boucle", t)
    for s in (-1, 1):
        arm = cushion(0.48, 0.19, 0.80, step=0.02, rise=0.022, seed=5 + s, grow=0.03, pressure=6).moved(turn(z=s * math.pi / 2, at=(s * (w / 2 - 0.10), 0.385, 0.01)))
        b.soft(arm.part(640, hidden_below(0.2)), "boucle", t)
        piping(b, arm, "boucle", cord, every=4)
        seat = used(cushion(0.985, 0.165, 0.70, rise=0.026, seed=11 + s, flat_below=True), s * 0.05).moved(turn(at=(s * 0.495, 0.382, 0.065)))
        b.soft(seat.part(1000, hidden_below(0.33)), "boucle", t)
        piping(b, seat, "boucle", cord, rings=(0,))
        rest = upright(cushion(0.97, 0.13, 0.46, rise=0.035, seed=21 + s, grow=0.07), s * 0.49, 0.665, -0.255, 0.20)
        b.soft(rest.part(860, lambda m, n: n[2] < -0.6), "boucle", t)
        piping(b, rest, "boucle", cord, rings=(0,))
        for z in (-0.33, 0.34):
            leg(b, s * (w / 2 - 0.16), z, 0.14, 0.025)
    throw_pillow(b, 0.46, (-0.07, 0.69, -0.085), 0.34, 0.10, "weave", OCHRE, 31, cord="#9a6a22")
    throw_pillow(b, 0.38, (0.13, 0.655, 0.015), 0.42, -0.16, "velvet", RUST, 32, tris=420, yaw=-0.15)
    # The blanket: thrown over the left arm, hanging down outside, one end on the seat.
    solids = [block(0.25, 0.55, 0.86, (-(w / 2 - 0.10), 0.370, 0.01)), block(w, 0.3, 0.88, (0, 0.35, 0.02)), block(w, 0.7, 0.14, (0, 0.5, -0.36)), block(4, 0.1, 4, (0, -0.05, 0))]
    c = sheet(1.05, 0.56, 0.02, lambda u, v: (-(w / 2 - 0.13) + u * 0.99 + 0.05 * v, 0.655 + 0.014 * math.sin(v * 21 + u * 3) + 0.01 * math.sin(u * 17), 0.10 + v * 0.95 + 0.06 * u))
    # Held a little where it crosses the arm, or it would slide off.
    across = np.array([p[0] for p in c.verts]) + (w / 2 - 0.10)
    c = c.settle(80, grow=0.0, stiff=8, bend=0.08, hold=np.where(np.abs(across) < 0.07, 0.25, 0), solids=solids, crowd=True, mass=0.35)
    blanket(b, c, "knit", CREAM, 1300)


def blanket(b, c, stuff, tint, tris):
    """A cloth with its underside and a bound edge."""
    n = c.normals()
    if n[:, 1].mean() < 0:
        n = -n
    under = Cloth(c.verts - n * 0.007, [q[::-1] for q in c.quads], [f[::-1] for f in c.flat])
    over = Cloth(c.verts + n * 0.003, c.quads, c.flat)
    b.soft(over.part(tris, closed=False), stuff, tint)
    b.soft(under.part(tris // 3, closed=False), stuff, tint)
    ring = c.verts[c.seams[0]]
    b.tube(ring[::3], 0.0065, sides=5, stuff=stuff, tint=tint, loop=True)


def couch_leather(b):
    """The lounge's other: cognac hide worn soft, slim square arms, a steel sled under it."""
    w, t = 2.4, COGNAC
    base = padded(w - 0.04, 0.17, 0.82, 0.02, puff=0.003).moved(turn(at=(0, 0.243, 0.0)))
    b.soft(base.part(240, lambda m, n: n[1] > 0.8 and abs(m[2]) < 0.3), "leather", t)
    back = padded(w - 0.04, 0.52, 0.11, 0.03, puff=0.006).moved(turn(x=-0.06, at=(0, 0.53, -0.365)))
    b.soft(back.part(360, hidden_below(0.3)), "leather", t)
    for s in (-1, 1):
        arm = cushion(0.44, 0.14, 0.84, step=0.02, rise=0.012, seed=41 + s, grow=0.05, pressure=5).moved(turn(z=s * math.pi / 2, at=(s * (w / 2 - 0.075), 0.385, 0.0)))
        b.soft(arm.part(640, hidden_below(0.2)), "leather", t)
        piping(b, arm, "leather", "#9c5f34", r=0.004, every=4)
        seat = used(cushion(1.03, 0.155, 0.72, rise=0.03, seed=51 + s, grow=0.075, pressure=8, bend=0.3, flat_below=True), s * 0.03, 0.02).moved(turn(at=(s * 0.52, 0.386, 0.06)))
        b.soft(seat.part(1150, hidden_below(0.33)), "leather", t)
        piping(b, seat, "leather", "#9c5f34", r=0.004, rings=(0,))
        rest = upright(cushion(1.02, 0.13, 0.43, rise=0.04, seed=61 + s, grow=0.10, pressure=8, bend=0.3), s * 0.515, 0.655, -0.25, 0.22)
        b.soft(rest.part(1050, lambda m, n: n[2] < -0.6), "leather", t)
        piping(b, rest, "leather", "#9c5f34", r=0.004, rings=(0,))
        x = s * (w / 2 - 0.22)
        b.tube([(x, 0.165, -0.36), (x, 0.03, -0.37), (x, 0.012, -0.34), (x, 0.012, 0.34), (x, 0.03, 0.37), (x, 0.165, 0.36)], 0.012, sides=6, tint="#4a4746")
    throw_pillow(b, 0.44, (0.05, 0.68, -0.08), 0.36, -0.08, "weave", CREAM, 71)
    throw_pillow(b, 0.36, (-0.14, 0.645, 0.02), 0.46, 0.2, "knit", SAGE, 72, tris=420, yaw=0.2)


def couch_oak(b):
    """A nook's: an open oak frame with paddle arms and a slatted back, and loose cushions in the instance's colour."""
    w = 2.0
    for s in (-1, 1):
        x = s * (w / 2 - 0.045)
        b.stick((x, 0.0, 0.36), (x, 0.60, 0.33), 0.042, 0.036, chamfer=0.012)
        b.stick((x, 0.0, -0.41), (x, 0.60, -0.33), 0.042, 0.036, chamfer=0.012)
        b.bar((0.032, 0.07, 0.72), at=(x, 0.265, 0.0), chamfer=0.01)
        # The arm: a paddle, wider where the hand lies.
        n = 14
        z = np.linspace(-0.40, 0.41, n)
        half = 0.032 + 0.022 * np.sin(np.clip((z + 0.30) / 0.75, 0, 1) * math.pi) ** 1.0
        half[0] = half[-1] = 0.016
        y = 0.612 + 0.012 * np.cos(z * 3)
        loop = []
        for k in range(9):
            a = k / 8 * 2 * math.pi
            loop.append((math.cos(a), math.sin(a)))
        rows = [[(x + half[i] * np.sign(c) * abs(c) ** 0.6, y[i] + 0.013 * np.sign(q) * abs(q) ** 0.6, z[i]) for c, q in loop] for i in range(n)]
        b.grid(rows, "oak", closed=True, uv=np.stack([b.squares("oak", np.repeat(z[:, None], 9, 1), np.tile(np.arange(9) * 0.014, (n, 1)))], 0)[0] + 0.3)
        for end in (0, n - 1):
            b.add(np.array(rows[end][:8]), [(0, 0, -1 if end == 0 else 1)] * 8, b.squares("oak", np.arange(8) * 0.01, np.arange(8) * 0.01), [(0, k, k + 1) for k in range(1, 7)], "oak")
    for z in (-0.33, 0.35):
        b.bar((w - 0.10, 0.075, 0.026), at=(0, 0.265, z), chamfer=0.009)
    lean = 0.20
    low, high = np.array((0, 0.33, -0.315)), np.array((0, 0.86, -0.415))
    for y in (0.0, 1.0):
        p = low + (high - low) * y
        b.bar((w - 0.10, 0.05 if y else 0.04, 0.028), at=tuple(p), x=-lean, chamfer=0.011)
    for x in np.linspace(-0.84, 0.84, 13):
        b.stick((x, 0.34, -0.318), (x, 0.84, -0.411), 0.018, 0.012, chamfer=0.004)
    for s in (-1, 1):
        seat = used(cushion(0.90, 0.145, 0.68, rise=0.026, seed=81 + s, flat_below=True), s * 0.04).moved(turn(at=(s * 0.455, 0.392, 0.045)))
        b.soft(seat.part(900, hidden_below(0.34)), "weave", mask=1)
        piping(b, seat, "weave", (0.82, 0.82, 0.82), rings=(0,), mask=1)
        rest = upright(cushion(0.89, 0.12, 0.45, rise=0.032, seed=91 + s, grow=0.07), s * 0.45, 0.665, -0.255, 0.20)
        b.soft(rest.part(760, lambda m, n: n[2] < -0.75), "weave", mask=1)
        piping(b, rest, "weave", (0.82, 0.82, 0.82), rings=(0,), mask=1)
    throw_pillow(b, 0.42, (0.03, 0.67, -0.08), 0.36, 0.12, "boucle", CREAM, 101)


def couch_velvet(b):
    """A nook's other: velvet in the instance's colour, a buttoned back that runs round into its arms, one long seat, brass feet."""
    w = 2.0
    base = padded(w - 0.10, 0.19, 0.76, 0.05, puff=0.006).moved(turn(at=(0, 0.235, 0.02)))
    b.soft(base.part(260, lambda m, n: n[1] > 0.8 and abs(m[2]) < 0.28), "velvet", mask=1)
    # The back and arms, one shell: along it u from one arm's front round the back to the other's, up it v.
    half, deep, r = w / 2 - 0.085, 0.33, 0.24
    straight, corner = deep + 0.40 - r, r * math.pi / 2
    length = 2 * (straight + corner + half - r)

    def line(u):
        """Where the shell's middle line is, and which way is in."""
        s = u * length
        sign = -1
        if s > length / 2:
            s, sign = length - s, 1
        if s < straight:
            return sign * half, 0.40 - s, -sign, 0.0
        s -= straight
        if s < corner:
            a = s / r
            return sign * (half - r + r * math.cos(a)), 0.40 - straight - r * math.sin(a), -sign * math.cos(a), math.sin(a)
        return sign * (half - r - (s - corner)), 0.40 - straight - r, 0.0, 1.0
    nu, nv = 150, 30
    top = lambda u: 0.62 + 0.25 * (0.5 - 0.5 * math.cos(min(1.0, max(0.0, (min(u, 1 - u) * length - straight * 0.35) / (corner + straight * 0.55))) * math.pi))
    buttons = [(k * 0.155 + (0.0775 if row % 2 else 0), 0.60 + 0.115 * row) for row in range(2) for k in range(-6, 7)]
    verts, quads, flat = [], [], []
    for i in range(nu + 1):
        u = i / nu
        x, z, ix, iz = line(u)
        h = top(u)
        for j in range(nv):
            # Round the shell's section: up the inside, over the top, down the outside.
            v = j / (nv - 1)
            thick = 0.075
            if v < 0.55:
                y, off = 0.16 + (h - thick - 0.16) * v / 0.55, thick
            elif v < 0.75:
                a = (v - 0.55) / 0.20 * math.pi
                y, off = h - thick + thick * math.sin(a), thick * math.cos(a)
            else:
                y, off = h - thick - (h - thick - 0.16) * (v - 0.75) / 0.25, -thick
            s = (u - 0.5) * length
            if off > 0 and abs(s) < half - 0.02 and y > 0.47:
                # Buttons pull the velvet in, and folds run from one to the next.
                near = sorted(math.hypot(s - p, (y - q)) for p, q in buttons)
                pull = 0.030 * math.exp(-(near[0] / 0.030) ** 2) + 0.014 * math.exp(-((near[1] - near[0]) / 0.016) ** 2) * math.exp(-(near[0] / 0.10) ** 2)
                off += 0.018 - pull
            taper = min(1.0, (min(u, 1 - u) * length) / 0.05)
            off *= 0.72 + 0.28 * math.sqrt(taper * (2 - taper))
            verts.append((x + ix * off, y, z + iz * off))
            flat.append((u * length, v * 1.3))
    at = lambda i, j: i * nv + j
    faces, uv = [], []
    for i in range(nu):
        for j in range(nv - 1):
            q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]
            faces.append(q)
            uv.append([flat[k] for k in q])
    shell = Cloth(verts, faces, uv)
    b.soft(shell.part(3000), "velvet", mask=1)
    for i in (0, nu):
        ring = np.array([verts[at(i, j)] for j in range(nv)])
        ring = np.concatenate([ring, ring[:1]])
        mid = ring[:-1].mean(0)
        P = np.stack([ring, ring * 0.85 + mid * 0.15 + np.array((0, 0, 0.012)), np.tile(mid + (0, 0, 0.016), (nv + 1, 1))])
        # Seen from the front, whichever way round this end runs.
        if np.sum(ring[:-1, 0] * ring[1:, 1] - ring[1:, 0] * ring[:-1, 1]) < 0:
            P = P[:, ::-1]
        b.grid(P, "velvet", closed=True, mask=1)
    for p, q in buttons:
        if abs(p) < half - 0.05:
            b.tube([(p, q, -0.272), (p, q, -0.262)], 0.011, sides=7, stuff="velvet", tint=(0.85, 0.85, 0.85), mask=1)
    seat = used(used(cushion(w - 0.36, 0.17, 0.70, step=0.018, rise=0.022, seed=111, grow=0.03, flat_below=True), -0.5), 0.5).moved(turn(at=(0, 0.388, 0.07)))
    b.soft(seat.part(1500, hidden_below(0.33)), "velvet", mask=1)
    piping(b, seat, "velvet", (0.86, 0.86, 0.86), rings=(0, 1), every=4, mask=1)
    for x in (-0.80, 0.80):
        for z in (-0.26, 0.30):
            b.lathe([(0.011, 0.0), (0.012, 0.01), (0.022, 0.13), (0.022, 0.15)], 10, "metal", "#c9a25a", at=(x, 0, z), rough=0.3)
    throw_pillow(b, 0.40, (0.0, 0.665, -0.06), 0.38, 0.09, "weave", CREAM, 121)


def chair_task(b):
    """An office chair: a padded seat and a curved back in the instance's colour, a steel stem on five feet with castors."""
    seat = padded(0.49, 0.075, 0.47, 0.03, step=0.022, puff=0.016)
    seat.verts[:, 1] -= np.clip(seat.verts[:, 2] - 0.10, 0, 1) ** 2 * 0.35
    b.soft(seat.moved(turn(at=(0, 0.425, 0.01))).part(420), "weave", mask=1)
    b.soft(padded(0.44, 0.022, 0.42, 0.01, step=0.05).moved(turn(at=(0, 0.382, 0.01))).part(90, lambda m, n: n[1] > 0.8), "plaster", "#77797c", rough=0.6)
    # The back: a pad on a shell, both bent.
    for w, h, d, z, tris, stuff, kw in ((0.45, 0.50, 0.045, 0.0, 460, "weave", {"mask": 1}), (0.43, 0.48, 0.018, -0.030, 130, "plaster", {"tint": "#77797c", "rough": 0.6})):
        pad = padded(w, h, d, d * 0.42, step=0.022, puff=0.008 if d > 0.03 else 0)
        v = pad.verts
        v[:, 2] += z + 0.05 * (v[:, 0] / 0.225) ** 2 - 0.020 * np.cos((v[:, 1] + 0.10) * 7)
        v[:, 0] *= 1 - 0.10 * np.clip(v[:, 1] / 0.25, -1, 1) ** 2 * (v[:, 1] > 0)
        b.soft(pad.moved(turn(x=-0.13, at=(0, 0.80, -0.235))).part(tris), stuff, **kw)
    b.tube([(0, 0.37, -0.10), (0, 0.375, -0.22), (0, 0.42, -0.285), (0, 0.60, -0.285), (0, 0.74, -0.275)], 0.014, sides=6, tint="#54565a", squash=2.2)
    b.lathe([(0.028, 0.09), (0.028, 0.22), (0.028, 0.22), (0.019, 0.225), (0.019, 0.375)], 10, "metal", "#8d9196", rough=0.3)
    b.lathe([(0.05, 0.345), (0.07, 0.375)], 10, "metal", "#54565a")
    for k in range(5):
        a = k * 2 * math.pi / 5 + 0.3
        c, s = math.cos(a), math.sin(a)
        b.tube([(0.02 * c, 0.105, 0.02 * s), (0.16 * c, 0.088, 0.16 * s), (0.275 * c, 0.066, 0.275 * s)], [0.021, 0.017, 0.012], sides=6, tint="#8d9196", rough=0.35)
        keep, b.m = b.m, b.m @ turn(y=-a + 0.5 * (k % 3), at=(0.268 * c, 0.027, 0.268 * s))
        b.tube([(0, 0, -0.018), (0, 0, 0.018)], 0.027, sides=8, stuff="rubber", tint="#3a3b3d")
        b.m = keep


def chair_shell(b):
    """A meeting chair: a moulded oak shell with a pad in the instance's colour, on four splayed oak legs."""
    n, m = 22, 14

    def shell(u, v):
        """u across -1..1, v from the seat's front edge 0 to the back's top 1."""
        if v < 0.46:
            t = v / 0.46
            y, z = 0.432 - 0.022 * math.sin(t * math.pi) - 0.030 * max(0, 0.22 - t) ** 1.5 * 10, 0.235 - 0.41 * t
        elif v < 0.62:
            a = (v - 0.46) / 0.16 * 1.36
            y, z = 0.432 + 0.085 * (1 - math.cos(a)), -0.175 - 0.085 * math.sin(a)
        else:
            t = (v - 0.62) / 0.38
            y, z = 0.499 + 0.43 * t, -0.258 - 0.075 * t - 0.01 * math.sin(t * math.pi)
        wide = 0.235 - 0.02 * abs(v - 0.3) - 0.055 * max(0, v - 0.55) ** 2 * 4
        end = min(1.0, min(v + 0.012, 1.012 - v) / 0.10)
        wide *= math.sqrt(1 - (1 - end) ** 2) * 0.35 + 0.65
        lift = abs(u) ** 2.4
        return u * wide, y + 0.045 * lift * (1 if v < 0.55 else max(0, 1 - (v - 0.55) * 4)), z + 0.05 * lift * max(0, min(1, (v - 0.45) * 4))
    P = np.array([[shell(u, v) for u in np.linspace(-1, 1, m)] for v in np.linspace(0, 1, n)])
    N = np.cross(np.gradient(P, axis=1), np.gradient(P, axis=0))
    N /= np.linalg.norm(N, axis=2, keepdims=True)
    if N[3, m // 2, 1] < 0:
        N = -N
    uv = np.stack(np.meshgrid(np.linspace(0, 0.47, m), np.linspace(0, 0.95, n)), -1)
    wood = b.squares("oak", uv[..., 1], uv[..., 0])
    b.grid(P, "oak", uv=wood)
    b.grid((P - N * 0.011)[:, ::-1], "oak", uv=wood[:, ::-1])
    rim = np.concatenate([P[0, :-1], P[:-1, -1], P[-1, :0:-1], P[:0:-1, 0]]) - 0.0055 * np.concatenate([N[0, :-1], N[:-1, -1], N[-1, :0:-1], N[:0:-1, 0]])
    b.tube(rim, 0.0062, sides=4, stuff="oak", tint=(0.92, 0.9, 0.88), loop=True)
    # The pad lies on the shell, a little inside its edge.
    pts, pn = [], []
    for v in np.linspace(0.035, 0.955, 30):
        for u in np.linspace(-0.86, 0.86, 18):
            p = np.array(shell(u, v))
            e = 1e-3
            q = np.cross(np.array(shell(min(u + e, 1), v)) - p, np.array(shell(u, min(v + e, 1))) - p)
            q /= np.linalg.norm(q)
            q = q if q @ np.array((0, 1, 0.6)) > 0 else -q
            edge = min(1.0, min(1 - abs(u) / 0.86, (v - 0.035) * 3, (0.955 - v) * 3) / 0.16)
            pts.append(p + q * (0.002 + 0.024 * math.sqrt(max(0, 1 - (1 - edge) ** 2)) - 0.006 * math.exp(-((v - 0.52) / 0.03) ** 2)))
    quads = [[i * 18 + j, i * 18 + j + 1, (i + 1) * 18 + j + 1, (i + 1) * 18 + j] for i in range(29) for j in range(17)]
    flat = [[((q % 18) * 0.024, (q // 18) * 0.033) for q in f] for f in quads]
    b.soft(Cloth(np.array(pts), quads, flat).part(560, closed=False), "boucle", mask=1)
    for x in (-1, 1):
        for z in (-1, 1):
            b.tube([(x * 0.13, 0.405, z * 0.11 - 0.01), (x * 0.235, 0.0, z * 0.215 - 0.01)], [0.018, 0.011], sides=8, stuff="oak")
        b.stick((x * 0.135, 0.385, -0.13), (x * 0.135, 0.385, 0.11), 0.03, 0.022, stuff="metal", tint="#54565a", chamfer=0.004)


def stool(b):
    """A bar stool: a round leather seat on four walnut legs, a brass ring to put the feet on."""
    top = 0.75
    b.lathe([(0.0, top - 0.060), (0.165, top - 0.060), (0.182, top - 0.045), (0.188, top - 0.028), (0.180, top - 0.010), (0.155, top - 0.001), (0.10, top), (0.0, top - 0.004)], 24, "leather", mask=1)
    b.lathe([(0.187, top - 0.036), (0.192, top - 0.032), (0.187, top - 0.027)], 24, "leather", (0.8, 0.8, 0.8), mask=1)
    b.lathe([(0.0, top - 0.085), (0.15, top - 0.085), (0.168, top - 0.060)], 20, "walnut")
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        c, s = math.cos(a), math.sin(a)
        b.tube([(0.10 * c, top - 0.08, 0.10 * s), (0.215 * c, 0.0, 0.215 * s)], [0.018, 0.012], sides=8, stuff="walnut")
    a = np.linspace(0, 2 * math.pi, 21)[:-1]
    b.tube(np.stack([0.178 * np.cos(a), np.full(20, 0.24), 0.178 * np.sin(a)], 1), 0.008, sides=6, stuff="metal", tint="#c9a25a", rough=0.3, loop=True)


def models():
    yield "couch-boucle", couch_boucle, 700
    yield "couch-leather", couch_leather, 600
    yield "couch-oak", couch_oak, 700
    yield "couch-velvet", couch_velvet, 600
    yield "chair-task", chair_task, 300
    yield "chair-shell", chair_shell, 260
    yield "stool", stool, 160
