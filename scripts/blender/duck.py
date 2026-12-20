# The lakes' mallards (src/ui/world/models/duck.glb), built headless in Blender by avian.py:
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/duck.py -- [--out f.glb] [--render DIR] [--preview DIR]
#
# One mesh for drakes and hens: the atlas's left half is the drake's plumage, the right half the
# hen's (the runtime shifts a hen's texture coordinates), and the drake's curl rides its own bone,
# which the runtime folds away for a hen. Colours were read off the reference photos (sRGB).
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import avian  # noqa: E402
import duck_anatomy as anatomy  # noqa: E402
from avian_plumage import (BILL, BODY, CURL, EYE, FOOT, LEG, TAIL, WING, blank, contour, finish, flight,  # noqa: E402,F401
                           mix, relief, smoothstep, srgb, strands, unit, value_noise)

NAME = "duck"
SEED = 0xD0C5
ATLAS = (2048, 1024)
LOD1 = 700
QUALITY = 82
RELIEF = 0.9
PREVIEW_SIZE = 0.75
PREVIEW_H = 0.1


STUDIO_SCALE = 0.35
STUDIO_FLOOR = -0.1
STUDIO_FLOOR_COLOUR = (0.16, 0.2, 0.22, 1)
STUDIO_H = 0.08
STUDIO_SEXES = [(False, True)]


def studio_view(view, bird):
    """Camera (from, at, lens, posed) for a studio view."""
    head = bird.j["head"]
    return {
        "side": ((1.9, 0.1, 0.02), (0, 0.08, 0.0), 85, True),
        "three": ((1.3, 0.75, 1.35), (0, 0.06, 0.0), 85, True),
        "front": ((0.2, 0.25, 1.9), (0, 0.08, 0.0), 85, True),
        "head": ((0.32, head[1] + 0.06, head[2] + 0.42), (0, head[1] + 0.01, head[2] + 0.04), 85, True),
        "top": ((0.0, 2.0, -0.05), (0, 0.0, -0.02), 70, True),
        "spread": ((-1.2, 1.3, 1.2), (0, 0.04, -0.02), 70, True),
    }[view]


def studio_pose(bird, female, posed):
    return {"curl": None} if female else {}


def variants():
    return [anatomy.drake()]


def boxes(n):
    return [(0.0, 0.0, 0.5, 1.0)]


def flow(bird, pos, nrm, part, param):
    """Which way the feathers lie at each vertex: back along the body and down the flanks, down
    the neck, back over the head; across a wing from its leading edge to the trailing edge and out
    along the hand; back along the tail."""
    n = len(pos)
    j = bird.j
    f = np.tile([0.0, -0.15, -1.0], (n, 1))
    f[:, 1] -= 0.8 * np.clip(np.abs(nrm[:, 0]), 0, 1) * (pos[:, 1] < 0.12)
    neck_axis = unit(j["neck1"] - j["head"])
    neck = smoothstep(0.055, 0.1, pos[:, 1]) * smoothstep(0.1, 0.14, pos[:, 2])
    f = mix(f, np.tile(neck_axis, (n, 1)), neck)
    head = smoothstep(0.14, 0.16, pos[:, 1])
    f = mix(f, np.tile([0.0, -0.25, -1.0], (n, 1)), head)
    u = param[:, 0]
    out = np.sign(pos[:, 0])
    hand = smoothstep(0.45, 0.75, u)
    wing = np.stack([out * (0.15 + 0.75 * hand), np.zeros(n), -np.ones(n)], 1)
    f = np.where((part == avian.WING)[:, None], wing, f)
    f = np.where((part == avian.TAIL)[:, None], np.tile([0.0, 0.08, -1.0], (n, 1)), f)
    f = f - nrm * np.sum(f * nrm, 1, keepdims=True)
    return unit(f)


def paint(T, birds, rng, female):
    bird = birds[0]
    j = bird.j
    s = T.size
    pos, nrm, ao = T.attrs["pos"], T.attrs["nrm"], T.attrs["ao"][..., 0]
    prm = T.attrs["param"]
    fl = unit(T.attrs["flow3"])
    part = T.part
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    ny = nrm[..., 1]
    m = T.mask
    colour, height, rough = blank(T)
    barbs = strands(T.flow, 5, rng)
    fine = strands(T.flow, 2.5, rng)
    mott = value_noise((s, s), 40, rng, octaves=3)

    # Contour feathers: small on the head, larger down the neck and over the body.
    size = np.full((s, s), 0.017)
    size = np.where(y > 0.09, 0.008, size)
    size = np.where(y > 0.14, 0.0055, size)
    size = np.where((z > 0.06) & (y < 0.12), 0.012, size)
    size = np.where(z < -0.16, 0.012, size)
    body = m & (part == BODY)
    cf = {k: np.zeros((s, s)) for k in ("edge", "along", "across", "id")}
    got = contour(pos[body], nrm[body], fl[body], size[body], salt=11)
    for k in cf:
        cf[k][body] = got[k]
    edge, along, across, fid = cf["edge"], cf["along"], cf["across"], cf["id"]

    # Where things are on the body.
    neck_t = np.clip(((pos - j["neck1"]) @ (j["head"] - j["neck1"])) / np.sum((j["head"] - j["neck1"]) ** 2), -1, 2)
    bill = body & (z + (y - 0.165) * 0.35 > 0.2495) & (y > 0.14)
    head = body & ~bill & (y > 0.14) & (z > 0.14)
    eye_d = np.linalg.norm(pos - j["eye"] * np.stack([np.sign(x), np.ones_like(x), np.ones_like(x)], -1), axis=-1)
    stern = smoothstep(-0.15, -0.19, z)
    back = smoothstep(0.35, 0.75, ny) * (1 - stern)

    if not female:
        # Drake: the glossy green head and upper neck, a white collar, the purple-chestnut breast,
        # pale grey vermiculated flanks, a grey-brown back, the black stern, white tail.
        flank = srgb("#cfccc4")
        verm = 0.5 + 0.5 * np.sin(z * 3600 + 4.0 * mott + np.sin(y * 1300) * 1.6)
        c = mix(np.broadcast_to(flank, pos.shape), srgb("#6f6b64"), smoothstep(0.55, 0.95, verm) * 0.55)
        c = mix(c, srgb("#e2e0da"), smoothstep(-0.3, -0.8, ny))  # belly, mostly under water
        # The scapulars and folded wing: a grey-brown band along the upper flank, the back darker.
        band = smoothstep(0.058, 0.07, y) * smoothstep(0.06, -0.02, z) * (1 - stern) * smoothstep(0.75, 0.35, ny)
        c = mix(c, srgb("#8f806e"), band * 0.7)
        c = mix(c, srgb("#7a6b5c"), back)
        c = mix(c, srgb("#5f564c"), back * smoothstep(0.0, -0.12, z))
        breast = smoothstep(0.03, 0.1, z + 0.25 * (y - 0.03)) * smoothstep(0.5, 0.42, neck_t)
        c = mix(c, srgb("#56271b"), breast * (1 - back * 0.6))
        c = mix(c, srgb("#64301f"), breast * smoothstep(0.03, 0.09, y) * 0.5)
        green = smoothstep(0.495, 0.53, neck_t)
        g = mix(srgb("#123f26"), srgb("#2d7a3f"), smoothstep(-0.2, 0.9, ny))
        g = mix(g, srgb("#3b2f5c"), smoothstep(0.3, 0.9, -nrm[..., 2]) * 0.35 * smoothstep(0.125, 0.155, y))
        c = mix(c, g, green)
        # The collar: a narrow white ring, thinning to a gap at the back of the neck.
        ring = smoothstep(0.43, 0.445, neck_t) * smoothstep(0.495, 0.48, neck_t) * (1 - 0.85 * smoothstep(0.35, 0.85, -nrm[..., 2]))
        c = mix(c, srgb("#f1efe9"), ring)
        c = mix(c, srgb("#151413"), stern)
        vary = 0.06
        rough = np.full((s, s), 0.78)
        rough = np.where(green > 0.5, 0.5, rough)
        bill_c = mix(srgb("#cdb63c"), srgb("#a39a35"), smoothstep(0.0, 0.6, -ny))
    else:
        # Hen: brown feathers with dark centres and buff fringes, paler beneath; a buff face with a
        # dark crown and a dark stripe through the eye; an orange bill with a dark saddle.
        dark, buff = srgb("#3d2b1b"), srgb("#bf9a6b")
        # Each feather: a mid-brown vane, a darker centre along the shaft, a narrow buff fringe.
        # Not scales: the buff only at a feather's tip (its sides tuck under the next), the dark centre
        # a wedge along the shaft, each feather its own tone and strength, and broad patches where
        # the pattern is bolder or fades into plain brown, as on a real hen.
        mid = srgb("#7a5a3b")
        bold = 0.35 + 0.65 * smoothstep(0.25, 0.75, value_noise((s, s), 9, rng, octaves=2))
        c = np.broadcast_to(mid, pos.shape) * (0.86 + 0.28 * fid)[..., None]
        tipped = smoothstep(0.55, 0.92, along) * smoothstep(0.5, 0.9, edge) * (0.45 + 0.55 * np.abs(np.sin(fid * 17.0)))
        c = mix(c, buff, tipped * 0.8 * bold)
        centre = smoothstep(0.5 + 0.25 * along, 0.1, np.abs(across)) * smoothstep(1.0, 0.55, along) * smoothstep(0.9, 0.5, edge)
        c = mix(c, dark, centre * (0.3 + 0.5 * fid) * bold)
        mark = smoothstep(0.25, 0.1, np.abs(np.abs(across) - 0.35 * (1 - along))) * smoothstep(0.2, 0.5, along) * (fid > 0.6)
        c = mix(c, srgb("#a8865a"), mark * 0.45 * bold)
        c = mix(c, srgb("#d6bf98"), smoothstep(-0.3, -0.85, ny) * 0.75)
        c = mix(c, srgb("#a9875f"), smoothstep(0.42, 0.6, neck_t) * 0.6)
        vary = 0.05
        rough = np.full((s, s), 0.82)
        bill_c = srgb("#d9772f")
    head_c = mix(srgb("#b99b72"), srgb("#a1825c"), smoothstep(0.0, 1.0, mott)) if female else None
    if female:
        crown = smoothstep(0.7, 0.95, ny) * head
        c = np.where(head[..., None], mix(head_c * (0.85 + 0.2 * fine)[..., None], srgb("#3b2a1c"), crown), c)
        stripe = head & (np.abs(y - (j["eye"][1] + (z - j["eye"][2]) * -0.15)) < 0.0035) & (z < 0.248)
        c = np.where(stripe[..., None], mix(c, srgb("#3a2a1d"), 0.85), c)
    c = c * (1 + vary * mott)[..., None]
    c = c * (0.93 + 0.12 * barbs)[..., None]
    # Contour feather rims darken a little where the feather beneath shows.
    c = c * (1 - 0.08 * smoothstep(0.85, 1.0, edge) * body)[..., None]
    h = (0.3 if female else 0.45) * relief(edge, along, across) + 0.3 * barbs + 0.12 * fine
    # The bill: smooth and a little glossy; the nail dark; nostrils dark.
    tip = smoothstep(0.3045, 0.3075, z) * smoothstep(-0.2, 0.4, ny)
    bc = mix(np.broadcast_to(bill_c, pos.shape), srgb("#2e2a20"), tip * 0.85)
    if female:
        saddle = smoothstep(0.75, 0.95, ny) * smoothstep(0.26, 0.272, z) * smoothstep(0.3, 0.288, z) * smoothstep(0.012, 0.004, np.abs(x))
        bc = mix(bc, srgb("#3a2a20"), saddle * 0.9)
        bc = mix(bc, srgb("#2e2018"), smoothstep(0.75, 0.95, ny) * smoothstep(0.253, 0.266, z) * 0.35)
    c = np.where(bill[..., None], bc * (0.95 + 0.08 * mott)[..., None], c)
    rough = np.where(bill, 0.42, rough)
    h = np.where(bill, 0.3 + 0.05 * fine, h)
    # The eye ring of fine feathers: a touch paler.
    c = np.where((head & (eye_d < 0.0075))[..., None], c * 0.8, c)

    # Wings: coverts, the speculum on the secondaries, grey-brown primaries, white beneath.
    w = m & (part == WING)
    u, cc, top = prm[..., 0], prm[..., 1], prm[..., 2] > 0.5
    ue, uw = 0.236, 0.486
    k_sec, ax_sec, _ = flight(u, cc, 9, ue, uw)
    k_pri, ax_pri, _ = flight(u, cc, 10, uw, 1.0)
    k_ter, ax_ter, _ = flight(u, cc, 4, 0.04, ue)
    cov = 0.46 - 0.12 * smoothstep(uw, 1.0, u)
    wc = np.zeros(pos.shape)
    coverts = cc < cov
    cv = {k: np.zeros((s, s)) for k in ("edge", "along", "across", "id")}
    wsel = w & coverts
    got = contour(pos[wsel], nrm[wsel], fl[wsel], np.full(int(wsel.sum()), 0.016), salt=23, length=1.5, width=0.9)
    for k in cv:
        cv[k][wsel] = got[k]
    if female:
        # As the body's: the paler fringe only at each covert's tip, each its own tone (a full pale
        # rim round every feather read as scales).
        tone = np.broadcast_to(srgb("#5c4632"), pos.shape) * (0.86 + 0.26 * cv["id"])[..., None]
        tipped = smoothstep(0.55, 0.92, cv["along"]) * smoothstep(0.55, 0.9, cv["edge"])
        cov_c = mix(tone, srgb("#a88a63"), tipped * (0.35 + 0.35 * np.abs(np.sin(cv["id"] * 13.0))))
        ter_c, pri_c = srgb("#5a4532"), srgb("#5e5246")
    else:
        cov_c = mix(np.broadcast_to(srgb("#77706a"), pos.shape), srgb("#8e877f"), smoothstep(0.6, 0.95, cv["edge"]))
        ter_c, pri_c = srgb("#7a6655"), srgb("#6e665d")
    spec = mix(srgb("#22318a"), srgb("#3f2682"), smoothstep(ue, uw, u))
    spec = spec * (0.75 + 0.35 * smoothstep(-0.2, 0.8, ny))[..., None]
    sec = (k_sec >= 0) & ~coverts
    pri = (k_pri >= 0) & ~coverts
    ter = (k_ter >= 0) & ~coverts
    wc[:] = cov_c
    gbar = smoothstep(cov - 0.07, cov - 0.05, cc) * coverts * (u > ue - 0.01) * (u < uw + 0.01)
    wc = mix(wc, srgb("#f3f1ec"), gbar)
    wc = mix(wc, srgb("#151515"), smoothstep(cov - 0.012, cov - 0.004, cc) * coverts * (u > ue - 0.01) * (u < uw + 0.01))
    wc = np.where(sec[..., None], spec, wc)
    wc = np.where((sec & (cc > 0.84))[..., None], srgb("#121212"), wc)
    wc = np.where((sec & (cc > 0.9))[..., None], srgb("#f1efea"), wc)
    wc = np.where(pri[..., None], pri_c * (0.9 + 0.1 * smoothstep(1.0, 0.6, cc))[..., None], wc)
    wc = np.where(ter[..., None], ter_c, wc)
    if not female:
        wc = np.where((ter & (np.abs(ax_ter) > 0.75))[..., None], srgb("#5a3a2a"), wc)
    # Each flight feather: its shaft paler, its edges darker where the next overlaps.
    kax = np.where(sec, ax_sec, np.where(pri, ax_pri, np.where(ter, ax_ter, 0)))
    fly = sec | pri | ter
    wc = wc * (1 - 0.25 * (fly & (np.abs(kax) > 0.88)))[..., None]
    wc = mix(wc, wc * 1.35, (fly & (np.abs(kax) < 0.06)) * 0.5)
    under = ~top
    uc = mix(np.broadcast_to(srgb("#e6e3dc"), pos.shape), srgb("#a39e96"), smoothstep(cov - 0.03, cov + 0.03, cc))
    uc = mix(uc, srgb("#8a857e"), pri & under)
    wc = np.where(under[..., None], uc, wc)
    wc = wc * (0.88 + 0.22 * barbs)[..., None]
    c = np.where(w[..., None], wc, c)
    wh = np.where(fly, 0.5 + 0.4 * (1 - np.abs(kax)) ** 0.5 + 0.25 * np.exp(-(kax / 0.06) ** 2), (0.25 if female else 0.45) * relief(cv["edge"], cv["along"], cv["across"]))
    h = np.where(w, wh + 0.3 * barbs, h)
    rough = np.where(w & sec & top, 0.6, np.where(w, 0.75, rough))

    # Tail: sixteen rectrices; the drake's white with grey centres, the hen's brown with buff edges.
    t = m & (part == TAIL)
    k_t, ax_t, _ = flight(prm[..., 1], prm[..., 0], 16)
    if female:
        tc = mix(np.broadcast_to(srgb("#5b4430"), pos.shape), srgb("#c3a57c"), smoothstep(0.55, 0.9, np.abs(ax_t)))
        tc = mix(tc, srgb("#cdb48d"), smoothstep(0.75, 1.0, prm[..., 0]) * 0.6)
    else:
        tc = mix(np.broadcast_to(srgb("#d9d6cf"), pos.shape), srgb("#8c8780"), smoothstep(0.6, 0.1, np.abs(ax_t)) * smoothstep(0.35, 0.9, 1 - np.abs(prm[..., 1] * 2 - 1)) * 0.7)
        tc = mix(tc, srgb("#2a2826"), (prm[..., 0] < 0.25) * top * 0.8)
    tc = tc * (1 - 0.2 * (np.abs(ax_t) > 0.9))[..., None] * (0.88 + 0.22 * barbs)[..., None]
    c = np.where(t[..., None], tc, c)
    h = np.where(t, 0.5 + 0.4 * (1 - np.abs(ax_t)) ** 0.5 + 0.3 * barbs, h)
    rough = np.where(t, 0.72, rough)

    # The curl: glossy black. Legs and feet: orange, the webs a little darker, scaled.
    c = np.where((m & (part == CURL))[..., None], srgb("#121212"), c)
    rough = np.where(part == CURL, 0.45, rough)
    leg = m & ((part == LEG) | (part == FOOT))
    scales = 0.5 + 0.5 * np.sin(y * 3000) * np.sin(z * 2600 + x * 2600)
    lc = mix(srgb("#e5772c"), srgb("#c25f22"), (part == FOOT) * 0.4 + 0.2 * scales)
    if female:
        lc = mix(lc, srgb("#d0742e"), 0.3)
    # The feathered top of the leg (in the body) is the body's colour.
    feathered = (part == LEG) & (y > 0.0)
    c = np.where((leg & ~feathered)[..., None], lc, c)
    rough = np.where(leg & ~feathered, 0.55, rough)
    h = np.where(leg, 0.4 + 0.15 * scales, h)
    # Eyes: a dark brown iris round the pupil, glossy.
    eye = m & (part == EYE)
    look = np.sum(unit(pos - j["eye"] * np.stack([np.sign(x), np.ones_like(x), np.ones_like(x)], -1)) * np.stack([np.sign(x), np.zeros_like(x), np.zeros_like(x)], -1), -1)
    ec = mix(srgb("#3b2414"), srgb("#050403"), smoothstep(0.82, 0.9, look))
    c = np.where(eye[..., None], ec, c)
    rough = np.where(eye, 0.04, rough)
    h = np.where(eye, 0.5, h)
    return finish(c, h, rough, ao, barbs * 0, ao_strength=0.55)


if __name__ == "__main__" or "--" in sys.argv:
    avian.build(sys.modules[__name__])
