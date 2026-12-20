# The woods' small birds for scripts/blender/woodbird.py: a chaffinch, a great tit and a blackbird
# on one skeleton (the same joints for all three, so one rig and one baked set of clips serve them
# all). Game coordinates: X towards the `_R` side (the bird's own left), Y up, Z forward (it faces +Z), metres; the origin
# is between the feet. Every variant is built at the chaffinch's size; the runtime scales a great
# tit (0.92) and a blackbird (1.65) to theirs, so each variant's own shape is relative to that.
#
# Proportions from the Wikimedia Commons references kept with the handoff (never shipped): the
# chaffinch about 15 cm long and 25 cm across the wings, plump, a conical seed-eater's bill, a
# slightly forked tail; the great tit 14 cm, rounder, a big head, a short pointed bill, a squared
# tail; the blackbird 25 cm and 36 cm across, slimmer and long-tailed, a straight thrush's bill,
# rounder shorter wings.
import numpy as np

from cervid_sdf import Cone, Ell, v3


class Bird:
    def __init__(self, **kw):
        self.__dict__.update(kw)


# The shared joints (bone heads): only `tail_tip`, `wing_tip`, `bill_tip`, `eye` and `toe_tip` may
# differ between variants (they shape plates and spheres, not bones).
J = {
    "body": v3(0, 0.04, 0.0),
    "rump": v3(0, 0.041, -0.03),
    "tail": v3(0, 0.043, -0.042),
    "tail_tip": v3(0, 0.041, -0.104),
    "curl": v3(0, 0.043, -0.042),
    "neck1": v3(0, 0.047, 0.022),
    "neck2": v3(0, 0.053, 0.031),
    "head": v3(0, 0.059, 0.037),
    "bill_tip": v3(0, 0.0615, 0.0715),
    "eye": v3(0.0086, 0.0655, 0.0505),
    "shoulder": v3(0.0105, 0.05, 0.014),
    "elbow": v3(0.031, 0.0515, 0.006),
    "wrist": v3(0.052, 0.0525, 0.011),
    "wing_tip": v3(0.122, 0.05, -0.022),
    "hip": v3(0.0085, 0.031, -0.003),
    "ankle": v3(0.0095, 0.018, -0.011),
    "toe_base": v3(0.0095, 0.0, -0.003),
    "toe_tip": v3(0.0095, -0.001, 0.012),
}

BONE_JOINTS = ["body", "rump", "curl", "neck1", "neck2", "head", "shoulder", "elbow", "wrist", "hip", "ankle", "toe_base"]

PERCHING_LEG = {"thigh": 0.0042, "tarsus": 0.0011, "toe": 0.00075, "web": False,
                "toes": [((-0.4, 0, 1), 0.0115), ((0, 0, 1), 0.0135), ((0.4, 0, 1), 0.0115), ((0, 0.1, -1), 0.0105)]}


def _body(head_r, bill, plump=1.0, slim=1.0, neck=1.0):
    """A small bird's body: a rounded trunk, a full breast, the undertail rising to the tail, a round
    head on a short neck, and `bill` (a list of primitives)."""
    return [
        Ell((0, 0.04, -0.003), (0.0168 * plump * slim, 0.0172 * plump, 0.033), k=0.008),
        Ell((0, 0.039, 0.014), (0.0158 * plump * slim, 0.0172 * plump, 0.02), k=0.009),
        Ell((0, 0.047, -0.008), (0.0148 * slim, 0.0098, 0.028), k=0.008),
        Cone((0, 0.036, -0.022), (0, 0.042, -0.046), 0.0125 * slim, 0.0042, k=0.008),
        Cone((0, 0.046, 0.018), (0, 0.058, 0.038), 0.0135 * neck * slim, 0.0102 * neck, k=0.008),
        Ell((0, 0.0625, 0.045), (head_r * 0.94, head_r, head_r * 1.12), k=0.006),
    ] + bill


def chaffinch():
    return Bird(
        name="chaffinch",
        body=_body(0.0112, [
            # The conical seed-eater's bill: deep at the base, pointed.
            Cone((0, 0.0628, 0.054), (0, 0.0612, 0.0712), 0.0049, 0.0006, k=0.0025, sx=0.95),
        ]),
        voxel=0.00058,
        body_tris=1300,
        j=dict(J),
        reach={"body": 0.019, "tail": 0.008, "neck1": 0.012, "neck2": 0.011, "head": 0.011, "thigh": 0.003},
        wing={
            "u": [0.0, 0.12, 0.26, 0.45, 0.62, 0.78, 0.9, 1.0],
            "le": [0.003, 0.006, 0.0065, 0.005, 0.0035, 0.0024, 0.0012, 0.0],
            "te": [0.027, 0.034, 0.036, 0.038, 0.036, 0.029, 0.018, 0.002],
            "primaries": 9, "secondaries": 9, "notch": 0.07,
            "thick": 0.016, "camber": 0.008, "droop": 0.002, "nu": 16, "nc": 6,
        },
        tail={"root": 0.0068, "spread": 0.0125, "feathers": 12, "fork": 0.08, "round": 0.0, "notch": 0.03,
              "arch": 0.007, "thick": 0.0032, "nu": 5, "nc": 9},
        leg=PERCHING_LEG,
        curl=None,
        eye={"radius": 0.0026},
        ao_reach=0.025,
        scale=1.0,
    )


def great_tit():
    j = dict(J)
    j["tail_tip"] = v3(0, 0.041, -0.1)
    j["bill_tip"] = v3(0, 0.0618, 0.0655)
    j["wing_tip"] = v3(0.116, 0.05, -0.02)
    return Bird(
        name="great_tit",
        body=_body(0.0125, [
            # The short, sharp tit's bill.
            Cone((0, 0.0628, 0.0545), (0, 0.0618, 0.0658), 0.0036, 0.0005, k=0.0022, sx=0.95),
        ], plump=1.06, neck=1.1),
        voxel=0.00058,
        body_tris=1300,
        j=j,
        reach={"body": 0.02, "tail": 0.008, "neck1": 0.013, "neck2": 0.012, "head": 0.012, "thigh": 0.003},
        wing={
            "u": [0.0, 0.12, 0.26, 0.45, 0.62, 0.78, 0.9, 1.0],
            "le": [0.003, 0.006, 0.0065, 0.005, 0.0035, 0.0024, 0.0012, 0.0],
            "te": [0.028, 0.036, 0.038, 0.04, 0.037, 0.03, 0.019, 0.002],
            "primaries": 10, "secondaries": 9, "notch": 0.06,
            "thick": 0.016, "camber": 0.008, "droop": 0.002, "nu": 16, "nc": 6,
        },
        tail={"root": 0.0066, "spread": 0.0118, "feathers": 12, "fork": 0.02, "round": 0.04, "notch": 0.025,
              "arch": 0.007, "thick": 0.0032, "nu": 5, "nc": 9},
        leg=dict(PERCHING_LEG, tarsus=0.00115),
        curl=None,
        eye={"radius": 0.0026},
        ao_reach=0.025,
        scale=0.92,
    )


def blackbird():
    j = dict(J)
    # A longer tail and a straight slim bill; rounder, shorter wings (at the chaffinch's size).
    j["tail_tip"] = v3(0, 0.04, -0.11)
    j["bill_tip"] = v3(0, 0.0605, 0.0745)
    j["wing_tip"] = v3(0.104, 0.05, -0.018)
    j["eye"] = v3(0.0082, 0.066, 0.0505)
    return Bird(
        name="blackbird",
        body=_body(0.0104, [
            # The thrush's straight bill, slimmer and longer.
            Cone((0, 0.0628, 0.053), (0, 0.0607, 0.0745), 0.0037, 0.0007, k=0.002, sx=0.9),
        ], plump=0.96, slim=0.94, neck=0.97),
        voxel=0.00058,
        body_tris=1300,
        j=j,
        reach={"body": 0.019, "tail": 0.008, "neck1": 0.012, "neck2": 0.011, "head": 0.011, "thigh": 0.003},
        wing={
            "u": [0.0, 0.14, 0.3, 0.5, 0.66, 0.8, 0.92, 1.0],
            "le": [0.003, 0.0065, 0.007, 0.0055, 0.004, 0.0027, 0.0014, 0.0],
            "te": [0.03, 0.038, 0.041, 0.042, 0.039, 0.031, 0.02, 0.003],
            "primaries": 10, "secondaries": 9, "notch": 0.06,
            "thick": 0.016, "camber": 0.009, "droop": 0.002, "nu": 16, "nc": 6,
        },
        tail={"root": 0.0068, "spread": 0.0118, "feathers": 12, "fork": 0.0, "round": 0.14, "notch": 0.02,
              "arch": 0.008, "thick": 0.0034, "nu": 5, "nc": 9},
        leg=dict(PERCHING_LEG, tarsus=0.0012, thigh=0.0045),
        curl=None,
        eye={"radius": 0.0025},
        ao_reach=0.025,
        scale=1.65,
    )


def check_shared(birds):
    """Every variant's bone joints must be the first's: one rig serves them all."""
    for b in birds[1:]:
        for k in BONE_JOINTS:
            assert np.allclose(b.j[k], birds[0].j[k]), (b.name, k)
