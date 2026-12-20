# The cervids' anatomy for scripts/blender/cervid.py: the joints the rig is built on and the
# signed-distance primitives the body is modelled from, per species. Game coordinates: X to the
# animal's right, Y up, Z forward (it faces +Z), metres, the ground at Y = 0 under the hooves.
#
# Proportions follow the Wikimedia Commons references kept with the handoff (never shipped):
# red deer (Cervus elaphus) hinds and stags, moose (Alces alces) cows and bulls, and the wild
# European rabbit (Oryctolagus cuniculus), whose joints carry the same bone names (cervid.py's rig):
# its paws stand for the hooves, its long hind feet for the hind cannons.
import numpy as np

from cervid_sdf import Cone, Ell, mirror, v3


def lerp(a, b, t):
    return np.asarray(a, dtype=float) + (np.asarray(b, dtype=float) - np.asarray(a, dtype=float)) * t


class Anatomy:
    """Joints (right side; the left mirrors), body primitives, ears, eyes and antlers."""

    def __init__(self, j, body, ear, eye, antler, voxel, antler_voxel, mane=()):
        self.j, self.body, self.ear, self.eye, self.antler = j, body, ear, eye, antler
        self.voxel, self.antler_voxel = voxel, antler_voxel
        # The male's extra bulk (a stag's shaggy mane): modelled into the mesh, and drawn shrunk back to
        # the female's neck for hinds and cows (cervid.py stores how far, herd.ts applies it).
        self.mane = list(mane)


def legs(j, front, hind):
    """Leg primitives from the joints. `front`/`hind` give the radii along each leg."""
    f, h = front, hind
    S, E, K, F, T = j["shoulder"], j["elbow"], j["carpus"], j["fetlock_f"], j["toe_f"]
    H, St, Hk, Fh, Th = j["hip"], j["stifle"], j["hock"], j["fetlock_h"], j["toe_h"]
    out = [
        # The shoulder blade lies flat under the skin from the withers down to the shoulder joint.
        Cone(j["scapula"], S, f["scap"][0], f["scap"][1], k=0.05, sx=0.55),
        # Upper arm, set into the chest; the elbow behind it against the ribs.
        Cone(S, E, f["arm"][0], f["arm"][1], k=0.05, sx=0.62),
        # Forearm: muscled at the top, a slim bone above the knee (carpus).
        Cone(E + v3(0, -0.01, 0.005), lerp(E, K, 0.55), f["fore"][0], f["fore"][1], k=0.03, sx=0.72),
        Cone(lerp(E, K, 0.5), K, f["fore"][1], f["knee"] * 0.85, k=0.02, sx=0.8),
        Ell(K + v3(0, 0, 0.004), (f["knee"] * 0.95, f["knee"] * 1.15, f["knee"]), k=0.012),
        # Cannon bone, fetlock, pastern and the cloven hoof.
        Cone(K, F, f["cannon"][0], f["cannon"][1], k=0.012, sx=0.78),
        Ell(F + v3(0, 0.004, -0.004), (f["fet"] * 0.9, f["fet"], f["fet"] * 1.1), k=0.01),
        Cone(F, lerp(F, T, 0.62) + v3(0, 0.012, 0), f["past"], f["past"] * 1.05, k=0.008, sx=0.9),
        Cone(lerp(F, T, 0.5), T + v3(0, f["hoof"] * 0.5, -f["hoof"] * 1.2), f["hoof"] * 0.82, f["hoof"] * 1.0, k=0.008, sx=0.9),
        Cone(T + v3(0, f["hoof"] * 0.5, -f["hoof"] * 1.2), T + v3(0, f["hoof"] * 0.35, -f["hoof"] * 0.2), f["hoof"] * 1.0, f["hoof"] * 0.45, k=0.008, sx=0.9),
        Ell(T + v3(0, -0.4, -0.02), (0.1, 0.4, 0.12), k=0.004, sub=True),
        Ell(F + v3(0, -0.012, -f["fet"] * 0.9), (f["fet"] * 0.35, f["fet"] * 0.3, f["fet"] * 0.45), k=0.006),
        # Hind leg: the ham (big thigh muscles) rounding the rump, the stifle forward at the flank.
        Ell(lerp(H, St, 0.45) + v3(0.0, 0.0, -h["ham"][2] * 0.35), h["ham"], k=0.06),
        Cone(H, St, h["thigh"][0], h["thigh"][1], k=0.05, sx=0.85),
        # Gaskin, flat across, with the Achilles tendon to the point of the hock.
        Cone(St, Hk, h["gaskin"][0], h["gaskin"][1], k=0.03, sx=0.62),
        Cone(lerp(St, Hk, 0.25) + v3(0, 0.0, -h["gaskin"][0] * 1.1), Hk + v3(0, 0.025, -h["hockr"] * 0.9), h["gaskin"][1] * 0.9, h["hockr"] * 0.45, k=0.02, sx=0.6),
        Ell(Hk + v3(0, 0.005, -0.004), (h["hockr"] * 0.75, h["hockr"] * 1.2, h["hockr"] * 1.05), k=0.012),
        Cone(Hk, Fh, h["cannon"][0], h["cannon"][1], k=0.012, sx=0.75),
        Ell(Fh + v3(0, 0.004, -0.004), (h["fet"] * 0.9, h["fet"], h["fet"] * 1.1), k=0.01),
        Cone(Fh, lerp(Fh, Th, 0.62) + v3(0, 0.012, 0), h["past"], h["past"] * 1.05, k=0.008, sx=0.9),
        Cone(lerp(Fh, Th, 0.5), Th + v3(0, h["hoof"] * 0.5, -h["hoof"] * 1.2), h["hoof"] * 0.82, h["hoof"] * 1.0, k=0.008, sx=0.9),
        Cone(Th + v3(0, h["hoof"] * 0.5, -h["hoof"] * 1.2), Th + v3(0, h["hoof"] * 0.35, -h["hoof"] * 0.2), h["hoof"] * 1.0, h["hoof"] * 0.45, k=0.008, sx=0.9),
        Ell(Th + v3(0, -0.4, -0.02), (0.1, 0.4, 0.12), k=0.004, sub=True),
        Ell(Fh + v3(0, -0.012, -h["fet"] * 0.9), (h["fet"] * 0.35, h["fet"] * 0.3, h["fet"] * 0.45), k=0.006),
    ]
    return out


def deer():
    """A red deer hind, shoulder height about 1.15 m; a stag is the same body with antlers, scaled up."""
    j = {
        # Spine and head (centre line).
        "hips": v3(0, 1.02, -0.43), "spine1": v3(0, 1.05, -0.08), "spine2": v3(0, 1.10, 0.24),
        "neck1": v3(0, 0.96, 0.42), "neck2": v3(0, 1.27, 0.61), "head": v3(0, 1.53, 0.77),
        "nose": v3(0, 1.36, 1.13), "tail": v3(0, 1.05, -0.61), "tail_tip": v3(0, 0.88, -0.66),
        # Right front leg.
        # Standing square (side photos): the knee, cannon and fetlock in one upright line, the elbow
        # behind the forearm against the ribs, leaving the leg room to reach through a stride.
        "scapula": v3(0.07, 1.13, 0.30), "shoulder": v3(0.125, 0.82, 0.47), "elbow": v3(0.12, 0.62, 0.37),
        "carpus": v3(0.10, 0.33, 0.42), "fetlock_f": v3(0.095, 0.095, 0.425), "toe_f": v3(0.095, 0.0, 0.50),
        # Right hind leg.
        "hip": v3(0.11, 0.93, -0.40), "stifle": v3(0.135, 0.65, -0.25), "hock": v3(0.10, 0.45, -0.52),
        "fetlock_h": v3(0.095, 0.10, -0.47), "toe_h": v3(0.095, 0.0, -0.39),
        # Ears and eyes (right).
        "ear": v3(0.058, 1.562, 0.79), "eye": v3(0.058, 1.533, 0.905),
        "antler": v3(0.042, 1.605, 0.835),
    }
    body = [
        # Trunk: a deep narrow chest, the belly, a tucked flank and a rounded rump.
        Ell((0, 0.89, 0.20), (0.16, 0.25, 0.30), k=0.08),
        Ell((0, 0.905, -0.10), (0.175, 0.215, 0.29), k=0.08),
        Ell((0, 0.93, -0.40), (0.155, 0.19, 0.22), k=0.08),
        Ell((0, 0.80, 0.40), (0.095, 0.10, 0.10), k=0.1),  # brisket, blended well into the chest
        Cone((0, 1.0, -0.50), (0, 1.05, 0.0), 0.085, 0.09, k=0.06),  # loins
        Cone((0, 1.05, 0.0), (0, 1.115, 0.32), 0.09, 0.075, k=0.06),  # back to withers
        Ell((0, 1.06, -0.30), (0.12, 0.07, 0.14), k=0.05),  # croup
        Ell((0, 0.97, -0.58), (0.10, 0.11, 0.07), k=0.05),  # buttocks
        # Neck: thick and muscled, deep at the base and set wide into the shoulders and chest
        # with a long blend, so there is no step where it meets the brisket; the throat below.
        Cone((0, 0.98, 0.33), (0, 1.30, 0.62), 0.16, 0.094, k=0.11, sx=0.64),
        Cone((0, 1.30, 0.62), (0, 1.50, 0.76), 0.094, 0.072, k=0.06, sx=0.74),
        Cone((0, 0.96, 0.48), (0, 1.40, 0.80), 0.068, 0.05, k=0.09, sx=0.82),  # throat
        # Head: cranium, the long face, cheeks and lower jaw, the muzzle and nose.
        Ell((0, 1.535, 0.835), (0.066, 0.068, 0.085), k=0.03),
        Cone((0, 1.515, 0.88), (0, 1.395, 1.105), 0.058, 0.034, k=0.03, sx=0.82),
        Cone((0, 1.47, 0.83), (0, 1.36, 1.07), 0.05, 0.026, k=0.03, sx=0.92),  # jaw
        Ell((0.0, 1.47, 0.86), (0.058, 0.05, 0.06), k=0.03),  # cheeks
        Ell((0, 1.375, 1.115), (0.032, 0.033, 0.03), k=0.02),  # muzzle tip
        Ell((0.052, 1.545, 0.905), (0.02, 0.022, 0.026), k=0.012),  # brow over the right eye
        Ell((-0.052, 1.545, 0.905), (0.02, 0.022, 0.026), k=0.012),
        Ell((0.032, 1.392, 1.128), (0.008, 0.007, 0.01), k=0.006, sub=True),  # nostrils
        Ell((-0.032, 1.392, 1.128), (0.008, 0.007, 0.01), k=0.006, sub=True),
        Ell((0.05, 1.49, 0.94), (0.012, 0.016, 0.02), k=0.01, sub=True),  # preorbital gland
        Ell((-0.05, 1.49, 0.94), (0.012, 0.016, 0.02), k=0.01, sub=True),
        # Tail: short, flat, hanging over the rump patch.
        Cone(j["tail"], j["tail_tip"], 0.034, 0.024, k=0.02, sx=0.75),
    ]
    body += mirror(legs(j,
        {"scap": (0.075, 0.07), "arm": (0.085, 0.06), "fore": (0.05, 0.03), "knee": 0.027,
         "cannon": (0.02, 0.018), "fet": 0.025, "past": 0.017, "hoof": 0.022},
        {"ham": (0.08, 0.16, 0.14), "thigh": (0.09, 0.07), "gaskin": (0.07, 0.03), "hockr": 0.026,
         "cannon": (0.021, 0.018), "fet": 0.025, "past": 0.017, "hoof": 0.022}))
    # Large oval cupped ears, set behind and below the antler base, carried out and a little up,
    # the hollow turned forward.
    ear = {"length": 0.21, "width": 0.13, "thick": 0.006, "cup": 0.042,
           "dir": v3(0.82, 0.3, -0.48), "face": v3(0.42, 0.12, 0.9)}
    eye = {"radius": 0.016}
    antler = red_deer_antlers(j["antler"])
    # A stag's mane: the neck heavier all round, and long hair hanging in tufts under the throat.
    mane = [
        Cone((0, 1.02, 0.36), (0, 1.34, 0.63), 0.175, 0.104, k=0.08, sx=0.7),
        Cone((0, 0.94, 0.50), (0, 1.33, 0.75), 0.115, 0.075, k=0.06, sx=0.95),
    ]
    for t, r in ((0.1, 0.062), (0.28, 0.06), (0.46, 0.056), (0.64, 0.05), (0.8, 0.042)):
        c = lerp((0, 0.87, 0.55), (0, 1.27, 0.81), t)
        mane.append(Ell(c, (r * 1.1, r * 1.35, r * 0.8), k=0.03))
    return Anatomy(j, body, ear, eye, antler, voxel=0.0045, antler_voxel=0.0035, mane=mane)


def tine(base, d, length, r0, r1, bend=v3(0, 0, 0), k=0.012, n=3):
    """A curved, tapering tine as a few round cones."""
    out, p = [], np.asarray(base, dtype=float)
    d = np.asarray(d, dtype=float) / np.linalg.norm(d)
    for i in range(n):
        t0, t1 = i / n, (i + 1) / n
        q = p + (d + bend * (t1 * t1 - t0 * t0) * n) * length / n
        out.append(Cone(p, q, r0 + (r1 - r0) * t0, r0 + (r1 - r0) * t1, k=k))
        p = q
    return out


def red_deer_antlers(pedicle):
    """A royal stag's antlers (14 points), right side mirrored. Following the side photos: brow and bez
    tines low and forward, nearly level over the face; the beam rises out and back, then curves
    forward at the top; a trez tine forward midway and a cupped crown of four on top."""
    P = pedicle
    beam = [P, P + v3(0.06, 0.09, -0.07), P + v3(0.17, 0.25, -0.17), P + v3(0.27, 0.44, -0.21),
            P + v3(0.32, 0.61, -0.17), P + v3(0.33, 0.72, -0.08)]
    radii = [0.026, 0.023, 0.02, 0.017, 0.015, 0.013]
    out = [Ell(P + v3(0.004, 0.012, 0), (0.033, 0.014, 0.033), k=0.006)]  # the burr
    out += [Cone(P + v3(-0.006, -0.02, 0), P + v3(0.002, 0.01, 0), 0.02, 0.022, k=0.005)]  # pedicle
    for i in range(len(beam) - 1):
        out.append(Cone(beam[i], beam[i + 1], radii[i], radii[i + 1], k=0.012))
    out += tine(P + v3(0.012, 0.03, 0.0), v3(0.22, 0.1, 1.0), 0.25, 0.017, 0.004, bend=v3(0, 0.14, 0))  # brow
    out += tine(P + v3(0.045, 0.075, -0.05), v3(0.3, 0.12, 1.0), 0.2, 0.015, 0.004, bend=v3(0, 0.14, 0))  # bez
    out += tine(lerp(beam[2], beam[3], 0.45), v3(0.12, 0.18, 1.0), 0.2, 0.013, 0.0035, bend=v3(0, 0.3, 0))  # trez
    top = beam[4]
    out += tine(top, v3(-0.2, 0.55, 0.8), 0.15, 0.012, 0.003, bend=v3(0, 0.2, 0))  # crown: forward,
    out += tine(top + v3(0.0, 0.03, -0.01), v3(0.55, 0.8, 0.1), 0.14, 0.011, 0.003)  # out
    out += tine(top + v3(0.004, 0.02, -0.02), v3(0.15, 0.85, -0.5), 0.13, 0.011, 0.003)  # back,
    out += tine(beam[5], v3(-0.05, 1.0, 0.35), 0.1, 0.011, 0.003)  # and the beam's own tip
    return mirror(out)


def moose():
    """A moose cow, shoulder height about 1.85 m; a bull is the same body with antlers, scaled up."""
    j = {
        "hips": v3(0, 1.63, -0.70), "spine1": v3(0, 1.70, -0.15), "spine2": v3(0, 1.84, 0.38),
        "neck1": v3(0, 1.50, 0.60), "neck2": v3(0, 1.74, 0.92), "head": v3(0, 1.90, 1.15),
        "nose": v3(0, 1.48, 1.72), "tail": v3(0, 1.60, -1.00), "tail_tip": v3(0, 1.50, -1.03),
        "scapula": v3(0.11, 1.86, 0.48), "shoulder": v3(0.19, 1.38, 0.72), "elbow": v3(0.18, 1.10, 0.54),
        "carpus": v3(0.15, 0.56, 0.66), "fetlock_f": v3(0.14, 0.16, 0.68), "toe_f": v3(0.14, 0.0, 0.81),
        "hip": v3(0.17, 1.52, -0.66), "stifle": v3(0.21, 1.10, -0.40), "hock": v3(0.15, 0.74, -0.86),
        "fetlock_h": v3(0.14, 0.17, -0.79), "toe_h": v3(0.14, 0.0, -0.66),
        "ear": v3(0.085, 1.98, 1.15), "eye": v3(0.095, 1.80, 1.36),
        "antler": v3(0.07, 2.00, 1.22),
    }
    body = [
        # A short, deep body on very long legs; the shoulder hump high over the withers.
        Ell((0, 1.43, 0.30), (0.27, 0.40, 0.48), k=0.12),
        Ell((0, 1.41, -0.20), (0.30, 0.38, 0.48), k=0.12),
        Ell((0, 1.45, -0.66), (0.25, 0.30, 0.34), k=0.1),
        Ell((0, 1.26, 0.60), (0.16, 0.16, 0.15), k=0.14),  # brisket, blended into the chest
        Cone((0, 1.60, -0.80), (0, 1.70, -0.10), 0.12, 0.13, k=0.1),  # loins
        Cone((0, 1.70, -0.10), (0, 1.90, 0.42), 0.13, 0.12, k=0.1),  # back rising to the hump
        Ell((0, 1.86, 0.34), (0.13, 0.15, 0.30), k=0.1),  # the hump
        Ell((0, 1.62, -0.92), (0.16, 0.17, 0.10), k=0.08),  # buttocks
        # A short thick neck carrying the head low, about level with the back.
        Cone((0, 1.58, 0.52), (0, 1.80, 0.98), 0.24, 0.15, k=0.1, sx=0.65),
        Cone((0, 1.80, 0.98), (0, 1.88, 1.14), 0.15, 0.12, k=0.06, sx=0.72),
        Cone((0, 1.42, 0.78), (0, 1.66, 1.18), 0.1, 0.08, k=0.08, sx=0.8),  # throat
        # Long head: the cranium, a long face, and the heavy overhanging muzzle.
        Ell((0, 1.89, 1.24), (0.10, 0.10, 0.13), k=0.05),
        Cone((0, 1.85, 1.30), (0, 1.58, 1.66), 0.09, 0.07, k=0.05, sx=0.82),
        Cone((0, 1.76, 1.22), (0, 1.48, 1.60), 0.075, 0.045, k=0.05, sx=0.9),  # jaw
        Ell((0, 1.76, 1.28), (0.085, 0.075, 0.09), k=0.04),  # cheeks
        Ell((0, 1.54, 1.69), (0.068, 0.085, 0.075), k=0.05),  # the bulbous nose
        Ell((0, 1.47, 1.70), (0.055, 0.05, 0.06), k=0.04),  # overhanging upper lip
        Ell((0.08, 1.83, 1.36), (0.03, 0.03, 0.035), k=0.015),  # brows
        Ell((-0.08, 1.83, 1.36), (0.03, 0.03, 0.035), k=0.015),
        Ell((0.05, 1.53, 1.745), (0.016, 0.022, 0.02), k=0.008, sub=True),  # nostrils
        Ell((-0.05, 1.53, 1.745), (0.016, 0.022, 0.02), k=0.008, sub=True),
        # The bell (dewlap): a flap of skin and hair hanging a hand's breadth below the throat.
        Cone((0, 1.60, 1.10), (0, 1.24, 1.06), 0.06, 0.045, k=0.05, sx=0.35),
        Ell((0, 1.22, 1.05), (0.016, 0.06, 0.045), k=0.03),
        # A stub of a tail.
        Cone(j["tail"], j["tail_tip"], 0.04, 0.03, k=0.03, sx=0.8),
    ]
    body += mirror(legs(j,
        {"scap": (0.12, 0.11), "arm": (0.13, 0.09), "fore": (0.085, 0.048), "knee": 0.046,
         "cannon": (0.036, 0.032), "fet": 0.043, "past": 0.03, "hoof": 0.04},
        {"ham": (0.13, 0.26, 0.22), "thigh": (0.13, 0.10), "gaskin": (0.11, 0.048), "hockr": 0.045,
         "cannon": (0.037, 0.032), "fet": 0.043, "past": 0.03, "hoof": 0.04}))
    # Long, broad ears behind the antler base, carried out and up, the hollow forward.
    ear = {"length": 0.3, "width": 0.15, "thick": 0.008, "cup": 0.045,
           "dir": v3(0.82, 0.42, -0.4), "face": v3(0.42, 0.15, 0.9)}
    eye = {"radius": 0.021}
    antler = moose_antlers(j["antler"])
    return Anatomy(j, body, ear, eye, antler, voxel=0.0065, antler_voxel=0.005)


def moose_antlers(pedicle):
    """A bull's palmate antlers, right side mirrored (the photos: a spread of about 1.4 m): a short
    beam out to the side, then a broad, cupped palm rising out and a little back, as long as the head,
    its outer rim fringed with tines pointing up and out, and a smaller brow palm forward."""
    P = pedicle
    out = [Ell(P + v3(0.005, 0.014, 0), (0.05, 0.022, 0.05), k=0.008)]
    out += [Cone(P + v3(-0.01, -0.02, 0), P + v3(0.16, 0.07, -0.01), 0.04, 0.042, k=0.016)]  # beam
    # The palm: a thick plate of overlapping flattened ellipsoids, tilted up at its outer edge.
    centre = P + v3(0.42, 0.2, -0.08)
    for (dx, dy, dz, rx, ry, rz) in [(-0.2, -0.08, 0.04, 0.15, 0.055, 0.15), (-0.02, 0.0, 0.0, 0.22, 0.05, 0.22),
                                      (0.16, 0.08, -0.05, 0.2, 0.045, 0.2), (0.03, 0.05, -0.18, 0.22, 0.045, 0.13),
                                      (0.24, 0.15, 0.06, 0.13, 0.04, 0.14)]:
        out.append(Ell(centre + v3(dx, dy, dz), (rx, ry, rz), k=0.035))
    # Tines round the palm's outer rim, pointing up and out.
    for i in range(9):
        a = -0.5 + i * 0.36
        rim = centre + v3(0.08 + 0.32 * np.cos(a), 0.1 + 0.08 * np.cos(a), -0.06 + 0.3 * np.sin(-a))
        d = v3(np.cos(a) * 0.75, 0.8, -np.sin(a) * 0.75)
        out += tine(rim, d, 0.13 + 0.03 * np.sin(i * 1.7), 0.026, 0.007, k=0.016, n=2)
    # The brow palm: smaller, forward of the beam, with three points.
    bp = P + v3(0.18, 0.07, 0.14)
    out.append(Ell(bp, (0.09, 0.035, 0.11), k=0.028))
    for i in range(3):
        out += tine(bp + v3(0.025 * i, 0.012, 0.08), v3(0.25 + 0.2 * i, 0.5, 0.9), 0.09, 0.018, 0.005, k=0.012, n=2)
    return mirror(out)


def rabbit_legs(j):
    """A rabbit's legs: short forelegs with small round paws under the chin; the hind legs folded
    under the body, the big thigh rounding the haunch, the long furred foot flat on the ground."""
    S, E, K, F, T = j["shoulder"], j["elbow"], j["carpus"], j["fetlock_f"], j["toe_f"]
    H, St, Hk, Fh, Th = j["hip"], j["stifle"], j["hock"], j["fetlock_h"], j["toe_h"]
    return [
        Cone(j["scapula"], S, 0.022, 0.02, k=0.015, sx=0.6),
        Cone(S, E, 0.021, 0.016, k=0.014, sx=0.75),
        Cone(E, K, 0.014, 0.0095, k=0.01, sx=0.9),
        Ell(K, (0.0095, 0.0095, 0.0095), k=0.005),
        Cone(K, F, 0.0092, 0.0088, k=0.005),
        Cone(F, T, 0.009, 0.0068, k=0.005, sx=1.2),
        Ell(T + v3(0, 0.0, -0.004), (0.0095, 0.0068, 0.011), k=0.004),
        # The haunch: thigh muscle round and deep, then the lean lower leg folded back to the heel.
        Ell(lerp(H, St, 0.5) + v3(0.0, 0.0, -0.018), (0.032, 0.05, 0.052), k=0.022),
        Cone(H, St, 0.03, 0.024, k=0.018, sx=0.8),
        Cone(St, Hk, 0.019, 0.0105, k=0.012, sx=0.65),
        Ell(Hk + v3(0, 0.0, -0.003), (0.009, 0.0105, 0.012), k=0.006),
        # The long hind foot, thick with fur under the sole, and its toes.
        Cone(Hk, Fh, 0.0135, 0.0115, k=0.008, sx=1.0),
        Cone(Fh, Th, 0.0115, 0.0072, k=0.006, sx=1.25),
        Ell(Th + v3(0, 0.0, -0.004), (0.009, 0.0065, 0.011), k=0.004),
    ]


def rabbit():
    """A wild European rabbit crouched at rest (the rig's rest pose), as in the side photos: head and
    body about 0.37 m long, 1.65 times the 0.225 m to the top of the back, which arches highest over
    the haunches; the head carried high with no neck to see, the cheek running into the chest; short
    forelegs straight down under it; the long hind feet flat, their front half showing; ears about
    0.9 of the head long, close on the crown."""
    j = {
        # Spine and head.
        "hips": v3(0, 0.175, -0.12), "spine1": v3(0, 0.15, -0.035), "spine2": v3(0, 0.145, 0.04),
        "neck1": v3(0, 0.14, 0.065), "neck2": v3(0, 0.17, 0.085), "head": v3(0, 0.19, 0.10),
        "nose": v3(0, 0.165, 0.175), "tail": v3(0, 0.12, -0.165), "tail_tip": v3(0, 0.14, -0.19),
        # Right foreleg: upright under the chest, the paw just ahead of it.
        "scapula": v3(0.035, 0.175, 0.035), "shoulder": v3(0.045, 0.105, 0.07), "elbow": v3(0.042, 0.065, 0.05),
        "carpus": v3(0.037, 0.02, 0.07), "fetlock_f": v3(0.036, 0.0075, 0.083), "toe_f": v3(0.035, 0.006, 0.102),
        # Right hind leg folded: knee forward at the flank, the heel back, the foot flat to the toes.
        "hip": v3(0.04, 0.14, -0.11), "stifle": v3(0.058, 0.085, -0.04), "hock": v3(0.05, 0.0135, -0.155),
        "fetlock_h": v3(0.048, 0.0105, -0.07), "toe_h": v3(0.047, 0.0068, -0.045),
        # Ears, eyes; no antlers (the bone is kept, carrying nothing).
        "ear": v3(0.013, 0.21, 0.098), "eye": v3(0.036, 0.19, 0.133),
        "antler": v3(0.01, 0.207, 0.105),
    }
    body = [
        # The trunk as a rabbit crouches: a high round rump, the back arched, the chest rising to the head.
        Ell((0, 0.135, -0.05), (0.068, 0.085, 0.09), k=0.03),
        Ell((0, 0.138, -0.1), (0.073, 0.088, 0.07), k=0.03),
        Ell((0, 0.12, 0.04), (0.052, 0.078, 0.058), k=0.03),
        Ell((0, 0.06, -0.05), (0.064, 0.042, 0.1), k=0.03),  # belly and haunches, low over the feet
        # The neck, hidden in the fur, and the dewlap under the chin.
        Cone((0, 0.13, 0.05), (0, 0.175, 0.09), 0.048, 0.04, k=0.025, sx=0.9),
        Ell((0, 0.138, 0.088), (0.03, 0.028, 0.032), k=0.02),
        # Head: round cranium, the short blunt face, puffy cheeks, whisker pads and the small nose.
        Ell((0, 0.192, 0.11), (0.033, 0.035, 0.044), k=0.015),
        Cone((0, 0.189, 0.12), (0, 0.17, 0.168), 0.033, 0.023, k=0.015, sx=1.1),
        Ell((0, 0.172, 0.127), (0.041, 0.034, 0.039), k=0.015),
        Ell((0.0115, 0.16, 0.167), (0.014, 0.0125, 0.013), k=0.006),
        Ell((0, 0.167, 0.177), (0.008, 0.0075, 0.0065), k=0.005),
        Ell((0.0045, 0.1665, 0.183), (0.0027, 0.0023, 0.0023), k=0.0015, sub=True),  # nostrils
        Ell((0.023, 0.201, 0.13), (0.008, 0.005, 0.012), k=0.005),  # brow over the eye
        # The scut: a round tuft of fur held flat against the rump.
        Cone(j["tail"], j["tail_tip"], 0.014, 0.012, k=0.01),
        Ell((0, 0.127, -0.176), (0.02, 0.024, 0.017), k=0.012),
    ]
    body = mirror(body) + mirror(rabbit_legs(j))
    # Spoon-shaped ears, rounded at the tips, standing up close together, the hollow turned out and forward.
    # (Seen from the side, the near ear shows its broad side and something of its hollow.)
    # Long: about 12 cm out of the fur (the root sits 2 cm in), a little more than the head's length,
    # as a wild rabbit's (photos, SOURCES.md); held nearly upright and a little out, so they read long from
    # behind and above as well as from the side.
    ear = {"length": 0.145, "width": 0.044, "thick": 0.003, "cup": 0.012, "round": True,
           "dir": v3(0.2, 0.97, -0.12), "face": v3(0.8, 0.05, 0.6)}
    eye = {"radius": 0.0098}
    return Anatomy(j, body, ear, eye, [], voxel=0.0011, antler_voxel=0.001)


SPECIES = {"deer": deer, "moose": moose, "rabbit": rabbit}
