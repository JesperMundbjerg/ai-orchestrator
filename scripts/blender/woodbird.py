# The woods' small birds (src/ui/world/models/woodbirds.glb), built headless in Blender by avian.py:
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/woodbird.py -- [--out f.glb] [--render DIR] [--preview DIR]
#
# Three variants on one skeleton (woodbird_anatomy.py): a chaffinch, a great tit and a blackbird,
# each its own mesh marked by the `_variant` attribute; the runtime draws an instance's variant and
# collapses the others. The atlas's left half is the males' plumage, the right half the females'
# (the runtime shifts a female's texture coordinates); each variant has a quadrant of each half.
# Colours were read off the reference photos (sRGB).
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import avian  # noqa: E402
import woodbird_anatomy as anatomy  # noqa: E402
from avian_plumage import (BODY, EYE, FOOT, LEG, TAIL, WING, blank, contour, finish, flight,  # noqa: E402
                           mix, relief, smoothstep, srgb, strands, unit, value_noise)

NAME = "woodbirds"
SEED = 0xB12D
ATLAS = (2048, 1024)
LOD1 = 380
QUALITY = 80
RELIEF = 0.5
PREVIEW_SIZE = 0.2
PREVIEW_H = 0.04

STUDIO_SCALE = 0.1
STUDIO_FLOOR = 0.0
STUDIO_FLOOR_COLOUR = (0.24, 0.22, 0.18, 1)
STUDIO_H = 0.04
STUDIO_SEXES = [(False, True), (False, True), (False, True)]


def studio_view(view, bird):
    head = bird.j["head"]
    return {
        "side": ((0.5, 0.05, 0.0), (0, 0.045, -0.01), 85, True),
        "three": ((0.34, 0.2, 0.36), (0, 0.045, -0.005), 85, True),
        "front": ((0.05, 0.08, 0.5), (0, 0.045, 0.0), 85, True),
        "head": ((0.1, head[1] + 0.02, head[2] + 0.13), (0, head[1] + 0.005, head[2] + 0.012), 85, True),
        "top": ((0.0, 0.55, -0.01), (0, 0.0, -0.005), 70, True),
        "spread": ((-0.32, 0.35, 0.32), (0, 0.03, -0.005), 70, True),
    }[view]


def studio_pose(bird, female, posed):
    return {}


def variants():
    birds = [anatomy.chaffinch(), anatomy.great_tit(), anatomy.blackbird()]
    anatomy.check_shared(birds)
    return birds


def boxes(n):
    return [(0.0, 0.0, 0.25, 0.5), (0.25, 0.0, 0.5, 0.5), (0.0, 0.5, 0.25, 1.0)][:n]


def flow(bird, pos, nrm, part, param):
    """Feathers lie back along the body and down the flanks, back over the head; across a wing
    from leading to trailing edge and out along the hand; back along the tail."""
    n = len(pos)
    f = np.tile([0.0, -0.1, -1.0], (n, 1))
    f[:, 1] -= 0.7 * np.clip(np.abs(nrm[:, 0]), 0, 1)
    u = param[:, 0]
    out = np.sign(pos[:, 0])
    hand = smoothstep(0.45, 0.75, u)
    wing = np.stack([out * (0.15 + 0.75 * hand), np.zeros(n), -np.ones(n)], 1)
    f = np.where((part == avian.WING)[:, None], wing, f)
    f = np.where((part == avian.TAIL)[:, None], np.tile([0.0, 0.0, -1.0], (n, 1)), f)
    f = f - nrm * np.sum(f * nrm, 1, keepdims=True)
    return unit(f)


class Zones:
    """Where each texel is on a small bird at rest (the shared joints)."""

    def __init__(self, T, bird):
        j = bird.j
        pos, nrm = T.attrs["pos"], T.attrs["nrm"]
        self.x, self.y, self.z = pos[..., 0], pos[..., 1], pos[..., 2]
        x, y, z = self.x, self.y, self.z
        self.nx, self.ny, self.nz = nrm[..., 0], nrm[..., 1], nrm[..., 2]
        # The blackbird's bigger head fills its face forward to about the others' bill base, which
        # painted the whole face in front of the eye orange: its bill starts 3 mm further out.
        bill_base = j["head"][2] + (0.0195 if bird.name == "blackbird" else 0.0165)
        self.bill = (z + (y - 0.0625) * 0.25 > bill_base) & (y > 0.053)
        self.head = ~self.bill & (smoothstep(0.03, 0.038, z) * smoothstep(0.05, 0.056, y) > 0.5)
        self.headw = smoothstep(0.028, 0.04, z) * smoothstep(0.049, 0.057, y)
        self.eye_d = np.linalg.norm(pos - j["eye"] * np.stack([np.sign(x), np.ones_like(x), np.ones_like(x)], -1), axis=-1)
        self.throat = smoothstep(0.1, -0.5, self.ny) * smoothstep(0.03, 0.042, z) * smoothstep(0.062, 0.05, y)
        self.breast = smoothstep(-0.01, 0.015, z) * smoothstep(0.35, -0.2, self.ny)
        self.belly = smoothstep(-0.3, -0.8, self.ny)
        # The flanks: the lower sides behind the breast, most of what a bird seen side-on shows below its wing.
        self.flank = smoothstep(0.3, -0.1, self.ny) * smoothstep(-0.034, -0.012, z)
        self.back = smoothstep(0.25, 0.65, self.ny) * (1 - self.headw)
        self.rump = smoothstep(-0.018, -0.03, z) * smoothstep(0.2, 0.6, self.ny)
        self.vent = smoothstep(-0.015, -0.03, z) * smoothstep(0.1, -0.4, self.ny)
        # The folded wing on the flank (the wing's own plate lies inside the body when folded): from
        # the shoulder back over the rump, `wt` 0 at its front to 1 at the primaries' tips, `wv` 0 at
        # its lower edge to 1 at its upper.
        zf, zb = 0.021, -0.043
        t = (zf - z) / (zf - zb)
        yt = 0.0525 - 0.0085 * t
        yb = 0.0345 + 0.0085 * np.clip(t, 0, 1) ** 1.4 + 0.012 * np.clip(1 - t / 0.16, 0, 1) ** 2
        self.wt = t
        self.wv = (y - yb) / np.maximum(yt - yb, 1e-6)
        inside = (t > 0) & (t < 1) & (self.wv > 0) & (self.wv < 1)
        # The tip narrows to a point (the primaries).
        inside &= np.abs(self.wv - 0.6) < 0.5 * (1 - smoothstep(0.7, 1.0, t)) + 0.08
        self.folded = inside & (np.abs(self.nx) > 0.22) & (self.ny > -0.4)


def wing_paint(T, zone, prm, female, rng, scheme, barbs):
    """A small bird's wing: coverts (lesser, median, greater), secondaries and primaries; `scheme`
    sets the colours: dict(coverts, median, greater_tip, flight, edge, under, shoulder)."""
    u, cc, top = prm[..., 0], prm[..., 1], prm[..., 2] > 0.5
    ue, uw = 0.26, 0.45
    k_sec, ax_sec, _ = flight(u, cc, 9, ue, uw)
    k_pri, ax_pri, _ = flight(u, cc, 9, uw, 1.0)
    k_ter, ax_ter, _ = flight(u, cc, 3, 0.04, ue)
    cov = 0.5 - 0.16 * smoothstep(uw, 1.0, u)
    coverts = cc < cov
    c = np.zeros(cc.shape + (3,))
    c[:] = scheme["coverts"]
    # Median coverts: a patch on the inner wing (the chaffinch's bold white shoulder).
    median = coverts & (cc > cov * 0.35) & (cc < cov * 0.7) & (u < uw + 0.03)
    c = np.where(median[..., None], scheme["median"], c)
    # Greater coverts, their tips making a bar.
    gtip = coverts & (cc > cov - 0.08) & (u < uw + 0.05)
    c = np.where(gtip[..., None], scheme["greater_tip"], c)
    flight_c = np.broadcast_to(scheme["flight"], c.shape)
    ax = np.where(k_pri >= 0, ax_pri, np.where(k_sec >= 0, ax_sec, ax_ter))
    fe = mix(flight_c, scheme["edge"], smoothstep(0.7, 0.9, ax) * 0.5)
    c = np.where(coverts[..., None], c, fe)
    c = c * (1 - 0.25 * ((~coverts) & (np.abs(ax) > 0.9)))[..., None]
    under = ~top
    c = np.where(under[..., None], mix(np.broadcast_to(scheme["under"], c.shape), scheme["flight"], smoothstep(cov - 0.05, cov + 0.1, cc) * 0.7), c)
    c = c * (0.9 + 0.18 * barbs)[..., None]
    h = np.where(coverts, 0.55, 0.5 + 0.35 * (1 - np.abs(ax)) ** 0.5) + 0.25 * barbs
    return c, h


def tail_paint(prm, scheme, barbs):
    """Twelve rectrices: `centre` colour, `outer` white on the outermost (finches, tits)."""
    k, ax, _ = flight(prm[..., 1], prm[..., 0], 12)
    c = np.zeros(prm.shape[:-1] + (3,))
    c[:] = scheme["tail"]
    outer = (np.abs(prm[..., 1] * 2 - 1) > 0.78) & (prm[..., 0] > 0.3)
    if scheme.get("outer") is not None:
        c = np.where(outer[..., None], scheme["outer"], c)
    c = mix(c, scheme.get("tail_edge", scheme["tail"]), smoothstep(0.6, 0.9, np.abs(ax)) * 0.6)
    c = c * (1 - 0.2 * (np.abs(ax) > 0.92))[..., None] * (0.9 + 0.18 * barbs)[..., None]
    h = 0.5 + 0.35 * (1 - np.abs(ax)) ** 0.5 + 0.25 * barbs
    return c, h


def chaffinch(T, z, bird, female, c, rng, mott):
    if female:
        c[:] = srgb("#8f846f")
        c = mix(c, srgb("#c9bea8"), np.maximum(z.breast, z.belly) * 0.85)
        c = mix(c, srgb("#e0d8c8"), z.vent)
        c = mix(c, srgb("#8a8b6a"), z.rump * 0.8)
        c = mix(c, srgb("#9a9584"), z.headw * smoothstep(0.2, 0.8, z.ny))
        bill = srgb("#a8a090")
    else:
        # Blue-grey crown and nape, the rusty-pink face and breast, a chestnut mantle, the greenish rump.
        # Saturated enough to read under the world's haze and lights at play distance (the first
        # palette, read straight off photos, came out grey-brown in the office).
        c[:] = srgb("#8a5232")
        pink = srgb("#d8704a")
        c = mix(c, pink, np.maximum(np.maximum(z.breast, z.throat), z.flank * 0.9))
        c = mix(c, srgb("#dc7e56"), z.headw * smoothstep(0.3, -0.3, z.ny))
        c = mix(c, srgb("#ecd8c8"), z.belly * smoothstep(-0.005, -0.025, z.z) * 0.8)
        c = mix(c, srgb("#f0e6dc"), z.vent)
        crown = z.headw * smoothstep(0.1, 0.6, z.ny + 0.3 * smoothstep(0.045, 0.03, z.z))
        c = mix(c, srgb("#4f74aa"), crown)
        c = mix(c, srgb("#6f9440"), z.rump * 0.85)
        # The black band over the bill's base.
        fore = z.headw * smoothstep(0.053, 0.056, z.z) * smoothstep(0.06, 0.066, z.y)
        c = mix(c, srgb("#151515"), fore * 0.9)
        bill = srgb("#8a97a6")
    return c, bill, {
        "coverts": srgb("#1c1c1c") if not female else srgb("#4a4538"),
        "median": srgb("#f2f2ee"),
        "greater_tip": srgb("#efe9d2"),
        "flight": srgb("#1f1d1b") if not female else srgb("#3d3a33"),
        "edge": srgb("#d6d49a"),
        "under": srgb("#e8e2d8"),
        "tail": srgb("#2a2a2a") if not female else srgb("#4a4638"),
        "tail_edge": srgb("#6e7262"),
        "outer": srgb("#ecebe6"),
    }, srgb("#9c8074")


def great_tit(T, z, bird, female, c, rng, mott):
    # Glossy black head, white cheeks and nape spot, the yellow breast split by a black stripe,
    # olive-green back, blue-grey wings with a white bar; the hen's stripe narrower, colours duller.
    # Saturated to read at play distance under the world's lights (the photo-read palette greyed out).
    c[:] = srgb("#74983a")
    yellow = srgb("#f4c814") if not female else srgb("#e6c43a")
    c = mix(c, yellow, np.maximum(np.maximum(z.breast, z.belly), z.flank) * smoothstep(0.35, -0.2, z.ny))
    c = mix(c, srgb("#e9e4d6"), z.vent)
    c = mix(c, srgb("#6f8096"), z.rump * 0.7)
    black = srgb("#121316")
    c = mix(c, black, z.headw)
    cheek_c = np.array([0.0, 0.058, 0.044])
    side = np.abs(z.x)
    eye_y = bird.j["eye"][1]
    cheek = z.headw * smoothstep(0.25, 0.5, np.abs(z.nx)) * smoothstep(eye_y - 0.0012, eye_y - 0.003, z.y) * smoothstep(0.051, 0.054, z.y) * smoothstep(0.034, 0.038, z.z) * smoothstep(0.0545, 0.051, z.z) * (side > 0.003)
    c = mix(c, srgb("#f4f3ee"), cheek)
    nape = smoothstep(0.004, 0.0015, np.sqrt((z.x) ** 2 + ((z.y - 0.0695) * 0.8) ** 2 + ((z.z - 0.031) * 0.6) ** 2)) * smoothstep(0.3, 0.7, z.ny)
    c = mix(c, srgb("#f0eee2"), nape * 0.85)
    width = 0.0042 if not female else 0.0024
    stripe = smoothstep(width, width * 0.6, np.abs(z.x)) * smoothstep(0.2, -0.3, z.ny) * smoothstep(-0.026, -0.008, z.z) * (z.y < 0.06)
    c = mix(c, black, stripe)
    c = mix(c, black, z.throat)
    del cheek_c
    return c, srgb("#151515"), {
        "coverts": srgb("#5675a0"),
        "median": srgb("#5675a0"),
        "greater_tip": srgb("#f0efe8"),
        "flight": srgb("#3e4650"),
        "edge": srgb("#8a9cb4"),
        "under": srgb("#dcdad3"),
        "tail": srgb("#4a5666"),
        "tail_edge": srgb("#7186a0"),
        "outer": srgb("#e6e6e0"),
    }, srgb("#5e6b78")


def blackbird(T, z, bird, female, c, rng, mott):
    if female:
        # Dark brown, the throat paler and streaked, the breast faintly mottled rufous.
        c[:] = srgb("#4b3a2b")
        streak = (0.5 + 0.5 * np.sin(z.x * 2600 + mott * 3)) * z.throat
        c = mix(c, srgb("#7d6a55"), z.throat * 0.8)
        c = mix(c, srgb("#3a2c20"), streak * 0.6)
        c = mix(c, srgb("#6a4d36"), z.breast * smoothstep(0.35, 0.75, mott) * 0.7)
        bill = srgb("#8f7440")
        wing = {"coverts": srgb("#45362a"), "median": srgb("#45362a"), "greater_tip": srgb("#4a3a2d"),
                "flight": srgb("#3c3026"), "edge": srgb("#56443a"), "under": srgb("#56483c"),
                "tail": srgb("#33281f"), "outer": None}
        legs = srgb("#4a3a30")
    else:
        c[:] = srgb("#121212")
        bill = srgb("#e8a11f")
        wing = {"coverts": srgb("#141414"), "median": srgb("#141414"), "greater_tip": srgb("#161616"),
                "flight": srgb("#0f0f0f"), "edge": srgb("#191919"), "under": srgb("#161616"),
                "tail": srgb("#101010"), "outer": None}
        legs = srgb("#3b302a")
    return c, bill, wing, legs


SPECIES = [chaffinch, great_tit, blackbird]


def paint(T, birds, rng, female):
    s = T.size
    pos, nrm, ao = T.attrs["pos"], T.attrs["nrm"], T.attrs["ao"][..., 0]
    prm = T.attrs["param"]
    fl = unit(T.attrs["flow3"])
    var = np.rint(T.attrs["variant"][..., 0]).astype(int)
    part = T.part
    m = T.mask
    colour, height, rough = blank(T)
    barbs = strands(T.flow, 4, rng)
    mott = value_noise((s, s), 60, rng, octaves=3)
    body = m & (part == BODY)
    # Contour feathers, small on the head.
    size = np.where(pos[..., 1] > 0.052, 0.0018, 0.003)
    cf = {k: np.zeros((s, s)) for k in ("edge", "along", "across", "id")}
    got = contour(pos[body], nrm[body], fl[body], size[body], salt=31)
    for k in cf:
        cf[k][body] = got[k]
    c_all = np.zeros((s, s, 3))
    h_all = np.zeros((s, s))
    r_all = np.full((s, s), 0.8)
    for vi, bird in enumerate(birds):
        mv = m & (var == vi)
        if not mv.any():
            continue
        z = Zones(T, bird)
        c = np.zeros((s, s, 3))
        c, bill_c, scheme, leg_c = SPECIES[vi](T, z, bird, female, c, rng, mott)
        c = c * (0.95 + 0.08 * mott)[..., None]
        c = c * (1 - 0.06 * smoothstep(0.85, 1.0, cf["edge"]) * body)[..., None]
        c = c * (0.94 + 0.1 * barbs)[..., None]
        h = 0.4 * relief(cf["edge"], cf["along"], cf["across"]) + 0.3 * barbs
        r = np.full((s, s), 0.82)
        if vi == 2 and not female:
            r = np.full((s, s), 0.6)  # the blackbird's plumage has a soft sheen
        if vi == 1:
            r = np.where(z.headw > 0.5, 0.6, r)
        # The folded wing on the flank: coverts at the front (the median patch high on the shoulder),
        # the greater coverts' tips a bar, then the stacked flight feathers, their pale edges in lines
        # back along the wing, the primaries reaching over the rump.
        fw = body & z.folded
        wt, wv = z.wt, z.wv
        bar_at = 0.36 - 0.12 * (1 - wv)
        fc = np.zeros((s, s, 3))
        fc[:] = scheme["coverts"]
        fc = np.where(((wt < 0.24) & (wv > 0.45))[..., None], scheme["median"], fc)
        fc = np.where((np.abs(wt - bar_at) < 0.04)[..., None], scheme["greater_tip"], fc)
        lines = np.abs(((wv * 5.5 + 0.35 * wt) % 1.0) - 0.5) * 2
        feathers = mix(np.broadcast_to(scheme["flight"], fc.shape), scheme["edge"], smoothstep(0.75, 0.95, lines) * 0.55)
        fc = np.where((wt > bar_at + 0.04)[..., None], feathers, fc)
        fc = fc * (0.92 + 0.12 * barbs)[..., None]
        c = np.where(fw[..., None], fc, c)
        h = np.where(fw, 0.45 + 0.25 * (1 - lines) * (wt > bar_at) + 0.25 * barbs, h)
        # The bill, the blackbird's eye ring.
        bill = body & z.bill
        c = np.where(bill[..., None], bill_c * (0.95 + 0.08 * mott)[..., None], c)
        r = np.where(bill, 0.4, r)
        h = np.where(bill, 0.35, h)
        # A thin ring round the eye (the blackbird's is a narrow yellow rim, not a disc).
        ring = body & (z.eye_d < bird.eye["radius"] * 1.28) & (z.eye_d > bird.eye["radius"] * 0.95)
        if vi == 2 and not female:
            c = np.where(ring[..., None], srgb("#e0a530"), c)
        # Wings and tail.
        wsel = mv & (part == WING)
        wc, wh = wing_paint(T, z, prm, female, rng, scheme, barbs)
        c = np.where(wsel[..., None], wc, c)
        h = np.where(wsel, wh, h)
        # Flight feathers are matte: at 0.8 the near-black blackbird's wing caught the light edge-on as pale grey.
        r = np.where(wsel, 0.94, r)
        tsel = mv & (part == TAIL)
        tc, th = tail_paint(prm, scheme, barbs)
        c = np.where(tsel[..., None], tc, c)
        h = np.where(tsel, th, h)
        r = np.where(tsel, 0.94, r)
        # Legs and toes: scaled; the feathered top in the body's colour.
        leg = mv & ((part == LEG) | (part == FOOT))
        feathered = (part == LEG) & (z.y > 0.026)
        sc = 0.5 + 0.5 * np.sin(z.y * 9000) * np.sin(z.z * 8000 + z.x * 8000)
        c = np.where((leg & ~feathered)[..., None], leg_c * (0.9 + 0.15 * sc)[..., None], c)
        r = np.where(leg & ~feathered, 0.6, r)
        h = np.where(leg, 0.4 + 0.15 * sc, h)
        # Eyes: dark, glossy.
        eye = mv & (part == EYE)
        c = np.where(eye[..., None], srgb("#0a0706"), c)
        r = np.where(eye, 0.04, r)
        h = np.where(eye, 0.5, h)
        c_all = np.where(mv[..., None], c, c_all)
        h_all = np.where(mv, h, h_all)
        r_all = np.where(mv, r, r_all)
    return finish(c_all, h_all, r_all, ao, barbs * 0, ao_strength=0.5)


if __name__ == "__main__" or "--" in sys.argv:
    avian.build(sys.modules[__name__])
