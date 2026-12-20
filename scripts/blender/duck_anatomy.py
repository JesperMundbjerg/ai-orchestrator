# The mallard's anatomy for scripts/blender/duck.py: the joints the rig is built on, the signed-
# distance primitives of the body, neck, head and bill, and the wings, tail, legs and webbed feet.
# Game coordinates: X towards the `_R` side (the duck's own left), Y up, Z forward (it faces +Z), metres; the origin is on
# the water line under the middle of the body (a swimming duck floats with it at the surface).
#
# Proportions from the Wikimedia Commons references kept with the handoff (never shipped): a drake
# about 58 cm from bill to tail and 90 cm across the wings; a long boat-shaped body riding high at
# the stern, a rounded head on a medium neck, the broad flat bill, the curled central tail coverts.
import numpy as np

from cervid_sdf import Cone, Ell, v3


class Bird:
    def __init__(self, **kw):
        self.__dict__.update(kw)


J = {
    "body": v3(0, 0.025, 0.0),
    "rump": v3(0, 0.04, -0.15),
    "tail": v3(0, 0.058, -0.224),
    "tail_tip": v3(0, 0.066, -0.316),
    "curl": v3(0, 0.068, -0.224),
    "neck1": v3(0, 0.062, 0.135),
    "neck2": v3(0, 0.112, 0.162),
    "head": v3(0, 0.158, 0.186),
    "bill_tip": v3(0, 0.155, 0.31),
    "eye": v3(0.0265, 0.18, 0.219),
    "shoulder": v3(0.055, 0.066, 0.072),
    "elbow": v3(0.155, 0.07, 0.042),
    "wrist": v3(0.265, 0.072, 0.057),
    "wing_tip": v3(0.465, 0.068, -0.048),
    "hip": v3(0.045, 0.0, -0.03),
    "ankle": v3(0.05, -0.048, -0.07),
    "toe_base": v3(0.05, -0.088, -0.056),
    "toe_tip": v3(0.05, -0.096, 0.0),
}


def body():
    return [
        # The hull: long and boat-shaped, broadest just ahead of the middle, riding low.
        Ell((0, 0.018, -0.01), (0.105, 0.06, 0.2), k=0.03),
        # A full, rounded breast.
        Ell((0, 0.034, 0.088), (0.086, 0.058, 0.088), k=0.045),
        # The back, a little raised where the folded wings lie.
        Ell((0, 0.05, -0.04), (0.092, 0.03, 0.16), k=0.04),
        # The stern rises to the tail, the undertail coverts full beneath it.
        Cone((0, 0.03, -0.1), (0, 0.058, -0.228), 0.066, 0.017, k=0.035),
        Ell((0, 0.022, -0.186), (0.044, 0.03, 0.052), k=0.03),
        # A thick neck from the shoulders, slimming under the head.
        Cone((0, 0.05, 0.115), (0, 0.115, 0.158), 0.048, 0.029, k=0.035),
        Cone((0, 0.115, 0.158), (0, 0.155, 0.175), 0.028, 0.026, k=0.02),
        # The head: big and rounded, the crown high over the eye, full cheeks, the forehead sloping to the bill.
        Ell((0, 0.172, 0.195), (0.029, 0.032, 0.041), k=0.018),
        Ell((0.011, 0.164, 0.204), (0.02, 0.023, 0.031), k=0.014),
        Ell((-0.011, 0.164, 0.204), (0.02, 0.023, 0.031), k=0.014),
        Ell((0, 0.173, 0.228), (0.022, 0.025, 0.025), k=0.014),
        # The bill: broad and flat, a little spatulate, the nail at its tip.
        Cone((0, 0.165, 0.25), (0, 0.1565, 0.294), 0.0115, 0.0072, k=0.008, sx=1.7),
        Ell((0, 0.1565, 0.282), (0.018, 0.006, 0.026), k=0.009),
        Ell((0, 0.156, 0.304), (0.007, 0.0042, 0.0052), k=0.004),
        # Nostrils, cut in near the base of the bill.
        Ell((0.0062, 0.1625, 0.264), (0.002, 0.002, 0.0038), k=0.002, sub=True),
        Ell((-0.0062, 0.1625, 0.264), (0.002, 0.002, 0.0038), k=0.002, sub=True),
    ]


def drake():
    return Bird(
        name="mallard",
        body=body(),
        voxel=0.0022,
        body_tris=3400,
        j=J,
        reach={"body": 0.11, "tail": 0.045, "neck1": 0.042, "neck2": 0.034, "head": 0.036, "thigh": 0.006},
        wing={
            "u": [0.0, 0.1, 0.24, 0.49, 0.65, 0.8, 0.92, 1.0],
            "le": [0.012, 0.028, 0.03, 0.02, 0.014, 0.009, 0.005, 0.0],
            "te": [0.105, 0.135, 0.145, 0.15, 0.142, 0.115, 0.07, 0.004],
            "primaries": 10, "secondaries": 9, "notch": 0.1,
            "thick": 0.07, "camber": 0.035, "droop": 0.008, "nu": 24, "nc": 8,
        },
        tail={"root": 0.026, "spread": 0.05, "feathers": 16, "fork": 0.0, "round": 0.3, "notch": 0.04,
              "arch": 0.012, "thick": 0.005, "nu": 6, "nc": 13},
        leg={"thigh": 0.011, "tarsus": 0.0055, "toe": 0.0032, "web": True,
             "toes": [((-0.38, 0, 1), 0.05), ((0, 0, 1), 0.058), ((0.4, 0, 1), 0.054), ((0, 0.4, -1), 0.014)]},
        curl={"radius": 0.011, "turn": 4.2, "width": 0.0045, "back": 0.004},
        eye={"radius": 0.0052},
        ao_reach=0.09,
    )
