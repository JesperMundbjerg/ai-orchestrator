# The cervids' coats for scripts/blender/cervid.py: which way the hair lies on each part of the body,
# and the colour, relief and roughness of each texel from where it is on the animal (cervid_paint.py
# rasterises those attributes). Colours were read off the reference photos (sRGB).
#
# Regions come from the skin weights (REGIONS, in cervid.py's order): head, neck, upper leg, lower
# leg, tail; positions are the rest pose in game coordinates (X right, Y up, Z forward).
import numpy as np

from cervid_paint import mix, smoothstep, srgb, strands, value_noise

HEAD, NECK, LEG_UP, LEG_LOW, TAIL = range(5)
BODY, EAR, EYE, ANTLER = 0, 1, 2, 3


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def flow3d(pos, nrm, reg, part, j):
    """Which way the hair lies at each point (unit vectors in the surface's tangent plane)."""
    n = len(pos)
    back = np.tile([0.0, -0.3, -1.0], (n, 1))
    # Flanks: the hair turns downwards away from the spine.
    back[:, 1] -= 0.9 * np.abs(nrm[:, 0])
    head_axis = unit(j["nose"] - j["head"])
    neck_axis = unit(j["neck1"] - j["head"])
    f = back
    f = mix(f, np.tile(neck_axis, (n, 1)), reg[:, NECK])
    f = mix(f, np.tile(-head_axis, (n, 1)), reg[:, HEAD])
    down = np.tile([0.0, -1.0, -0.15], (n, 1))
    f = mix(f, down, np.clip(reg[:, LEG_UP] * 0.7 + reg[:, LEG_LOW] + reg[:, TAIL], 0, 1))
    side = np.stack([np.where(pos[:, 0] < 0, -1.0, 1.0), np.ones(n), np.ones(n)], -1)
    ear_dir = unit(pos - j["ear"] * side)
    f = np.where((part == EAR)[:, None], ear_dir, f)
    f = np.where((part == ANTLER)[:, None], np.tile([0.0, 1.0, 0.0], (n, 1)), f)
    f = f - nrm * np.sum(f * nrm, axis=1, keepdims=True)
    return unit(f)


def _common(T, j, rng, hair):
    """Shared layers: strands, mottling and the part masks."""
    s = T.size
    pos, nrm, reg, ao = T.attrs["pos"], T.attrs["nrm"], T.attrs["reg"], T.attrs["ao"][..., 0]
    hair_img = strands(T.flow, hair, rng)
    fine = strands(T.flow, hair * 0.45, rng)
    mottle = value_noise((s, s), 90, rng, octaves=3)
    return pos, nrm, reg, ao, hair_img, fine, mottle


def finish(T, colour, height, rough, ao, hair_img):
    """Ambient occlusion and the hair's light and shade, then clip."""
    colour = colour * (0.45 + 0.55 * ao)[..., None]
    colour = colour * (0.82 + 0.36 * hair_img)[..., None]
    return np.clip(colour, 0, 1), height, np.clip(rough, 0.03, 1)


def deer(T, j, rng):
    """A red deer in its summer coat: rich red-brown above, greyer neck and head, a cream-buff
    belly and inner legs, a pale buff rump patch round a short tail, darker greyish lower legs,
    a black nose, pale chin and eye ring, ears pale inside with dark rims, black hooves, and
    antlers dark at the base with polished pale tips."""
    pos, nrm, reg, ao, hair, fine, mottle = _common(T, j, rng, 9)
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    ny = nrm[..., 1]
    part = T.part
    c = np.zeros(pos.shape)
    flank, back, belly = srgb("#9a5a30"), srgb("#74432a"), srgb("#5c4535")
    c[:] = mix(flank, back, smoothstep(0.35, 0.9, ny))
    c = mix(c, belly, smoothstep(-0.25, -0.75, ny) * smoothstep(1.0, 0.75, y))
    # Inner legs and the groin: pale.
    inner = smoothstep(0.0, 0.6, -np.sign(x) * nrm[..., 0]) * np.clip(reg[..., LEG_UP] + reg[..., LEG_LOW], 0, 1)
    c = mix(c, srgb("#c8b292"), inner * 0.8)
    # Neck and head: greyer brown; a darker forehead and muzzle.
    c = mix(c, srgb("#7a6857"), reg[..., NECK] * 0.9)
    c = mix(c, srgb("#a08f7c"), reg[..., NECK] * smoothstep(-0.1, -0.7, ny) * 0.6)  # pale throat
    c = mix(c, srgb("#7d6550"), reg[..., HEAD])
    head_t = np.clip(((pos - j["head"]) @ (j["nose"] - j["head"])) / np.sum((j["nose"] - j["head"]) ** 2), 0, 1.2)
    c = mix(c, srgb("#5b4637"), reg[..., HEAD] * smoothstep(0.55, 0.85, head_t) * smoothstep(-0.2, 0.5, ny))
    c = mix(c, srgb("#d4c7b2"), reg[..., HEAD] * smoothstep(-0.2, -0.7, ny) * smoothstep(0.55, 0.9, head_t))  # chin, lips
    nose = reg[..., HEAD] * smoothstep(0.93, 1.0, head_t) * smoothstep(-0.4, 0.1, ny)
    c = mix(c, srgb("#1d1815"), nose)
    eye_d = np.minimum(np.linalg.norm(pos - j["eye"], axis=-1), np.linalg.norm(pos - j["eye"] * np.array([-1, 1, 1]), axis=-1))
    c = mix(c, srgb("#b8a288"), reg[..., HEAD] * smoothstep(0.03, 0.021, eye_d) * 0.4)
    # Lower legs: greyish-brown, darker down the front.
    c = mix(c, srgb("#7a6655"), np.clip(reg[..., LEG_LOW] * 1.2, 0, 1))
    # The rump patch: pale buff round the tail, its edge soft, above the hams.
    tail = j["tail"]
    rd = np.hypot(x * 1.1, (y - (tail[1] - 0.08)) * 0.8)
    behind = smoothstep(tail[2] + 0.18, tail[2] + 0.02, z)
    c = mix(c, srgb("#3e2a1e"), smoothstep(0.2, 0.15, rd) * smoothstep(0.1, 0.14, rd) * behind * 0.8)  # dark edge
    rump = smoothstep(0.14, 0.1, rd) * behind
    c = mix(c, srgb("#e0cda6"), rump)
    c = mix(c, srgb("#c4a678"), reg[..., TAIL] * smoothstep(-0.2, 0.4, -nrm[..., 2]))
    c = mix(c, srgb("#8a6a48"), reg[..., TAIL] * smoothstep(0.2, 0.7, ny))
    # Hooves and dewclaws: black horn, a little shine.
    hoof = smoothstep(0.075, 0.055, y) * np.clip(reg[..., LEG_LOW] * 2, 0, 1)
    c = mix(c, srgb("#1b1815"), hoof)
    # Coat variation.
    c *= (1 + 0.07 * mottle)[..., None]
    rough = np.full(y.shape, 0.86) - 0.1 * hair
    rough = np.where(hoof > 0.5, 0.42, rough)
    rough = mix(rough[..., None], np.array([0.3]), nose)[..., 0]
    height = hair * 1.0 + fine * 0.5
    height = np.where(hoof > 0.5, fine * 0.15, height)
    height = np.where(nose > 0.5, fine * 0.2, height)
    # Ears: brown outside, cream inside with long hairs, a dark rim at the tip.
    ear = part == EAR
    ear_out = smoothstep(-0.1, 0.4, np.sum(nrm * unit(j["ear_face"] * np.stack([np.sign(x), np.ones_like(x), np.ones_like(x)], -1)), -1))
    ear_c = mix(srgb("#776050"), srgb("#d3c4ab"), ear_out)
    ear_len = np.linalg.norm(pos - j["ear"] * np.stack([np.sign(x), np.ones_like(x), np.ones_like(x)], -1), axis=-1) / j["ear_len"]
    ear_c = mix(ear_c, srgb("#3a3029"), smoothstep(0.82, 0.98, ear_len) * 0.85)
    c = np.where(ear[..., None], ear_c, c)
    # Eyes: almost black, wet.
    eye = part == EYE
    c = np.where(eye[..., None], srgb("#120d0a"), c)
    rough = np.where(eye, 0.05, rough)
    height = np.where(eye, 0.5, height)
    # Antlers: dark brown at the base, furrowed, polished ivory tips.
    ant = part == ANTLER
    ped = j["antler"]
    reach = np.linalg.norm(pos - ped * np.stack([np.sign(x), np.ones_like(x), np.ones_like(x)], -1), axis=-1)
    tip = smoothstep(0.0, 1.0, T.attrs["tip"][..., 0])
    ant_c = mix(srgb("#5a4532"), srgb("#3f3024"), smoothstep(0.6, 0.4, hair)) * (1 - smoothstep(0.0, 0.05, -reach + 0.05) * 0.2)[..., None]
    ant_c = mix(ant_c, srgb("#ebe1cc"), tip)
    c = np.where(ant[..., None], ant_c, c)
    rough = np.where(ant, 0.62 - 0.25 * tip, rough)
    height = np.where(ant, fine * 0.6 + hair * 0.9, height)
    return finish(T, c, height, rough, ao, hair)


def moose(T, j, rng):
    """A moose: a dark brown-black coat, darkest on the hump and neck, paler greyish-brown on the
    flanks' lower half, the long legs pale grey-white below the knees and hocks, a dark brown
    muzzle, big brown ears, black hooves, and pale tan antlers, polished at the rim."""
    pos, nrm, reg, ao, hair, fine, mottle = _common(T, j, rng, 12)
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    ny = nrm[..., 1]
    part = T.part
    c = np.zeros(pos.shape)
    c[:] = mix(srgb("#3d2e22"), srgb("#251b14"), smoothstep(0.2, 0.85, ny))
    c = mix(c, srgb("#2a201a"), smoothstep(-0.2, -0.7, ny))
    c = mix(c, srgb("#21170f"), np.clip(reg[..., NECK] * 0.9, 0, 1))
    c = mix(c, srgb("#3a2b20"), reg[..., HEAD])
    head_t = np.clip(((pos - j["head"]) @ (j["nose"] - j["head"])) / np.sum((j["nose"] - j["head"]) ** 2), 0, 1.2)
    c = mix(c, srgb("#2a1f18"), reg[..., HEAD] * smoothstep(0.6, 0.95, head_t))
    nose = reg[..., HEAD] * smoothstep(0.94, 1.0, head_t) * smoothstep(-0.5, 0.2, nrm[..., 2])
    c = mix(c, srgb("#1a1411"), nose * 0.8)
    # Long pale legs: grey-white stockings below the knees and hocks, shading into the dark body.
    legs = smoothstep(0.15, 0.85, reg[..., LEG_LOW] + 0.35 * reg[..., LEG_UP] * smoothstep(1.2, 0.7, y))
    c = mix(c, srgb("#a89d8f"), legs)
    c = mix(c, srgb("#8c8073"), legs * smoothstep(0.3, -0.3, nrm[..., 2]) * 0.5)
    hoof = smoothstep(0.11, 0.085, y) * np.clip(reg[..., LEG_LOW] * 2, 0, 1)
    c = mix(c, srgb("#1a1714"), hoof)
    c *= (1 + 0.08 * mottle)[..., None]
    rough = np.full(y.shape, 0.88) - 0.1 * hair
    rough = np.where(hoof > 0.5, 0.45, rough)
    rough = mix(rough[..., None], np.array([0.35]), nose)[..., 0]
    height = hair * 1.0 + fine * 0.5
    height = np.where(hoof > 0.5, fine * 0.15, height)
    ear = part == EAR
    ear_out = smoothstep(-0.1, 0.4, np.sum(nrm * unit(j["ear_face"] * np.stack([np.sign(x), np.ones_like(x), np.ones_like(x)], -1)), -1))
    c = np.where(ear[..., None], mix(srgb("#3b2d22"), srgb("#6b5a4a"), ear_out), c)
    eye = part == EYE
    c = np.where(eye[..., None], srgb("#0f0b09"), c)
    rough = np.where(eye, 0.05, rough)
    height = np.where(eye, 0.5, height)
    ant = part == ANTLER
    tip = smoothstep(0.0, 1.0, T.attrs["tip"][..., 0])
    ant_c = mix(srgb("#9a8060"), srgb("#d3bd98"), tip) * (0.85 + 0.25 * fine)[..., None]
    c = np.where(ant[..., None], ant_c, c)
    rough = np.where(ant, 0.6 - 0.2 * tip, rough)
    height = np.where(ant, fine * 0.5 + hair * 0.5, height)
    return finish(T, c, height, rough, ao, hair)


COATS = {"deer": deer, "moose": moose}
