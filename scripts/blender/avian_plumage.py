# Feathers for the wilds' birds (scripts/blender/avian.py): what every plumage is painted from.
# Each texel knows where it lies on the bird at rest (cervid_paint.Texels: position, normal, part,
# occlusion, the plate parameters of a wing or the tail, which variant). From those:
# - `contour` lays the body's contour feathers as overlapping scales in 3D (no seams at the UV
#   islands): jittered feather roots on a lattice, each feather an oval reaching downstream along
#   the feathers' flow, the one rooted furthest upstream on top, as roof tiles lie;
# - `flight` divides a wing or the tail into its flight feathers from the plate's parameters;
# - `barbs` are the fine strands of the vanes (noise smeared along the flow).
# Deterministic for a seed; numpy only. Images are rows bottom-up, as Blender stores pixels.
import numpy as np

from cervid_paint import mix, smoothstep, srgb, strands, value_noise  # noqa: F401  (re-exported)

BODY, WING, TAIL, LEG, FOOT, EYE, CURL, BILL = range(8)


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def _hash3(i, j, k, salt):
    h = (i * 73856093) ^ (j * 19349663) ^ (k * 83492791) ^ (salt * 2654435761)
    h = (h ^ (h >> 13)) * 1274126177
    h = h ^ (h >> 16)
    return (h & 0xFFFFFF) / float(0xFFFFFF)


def contour(pos, nrm, flow, size, salt=1, length=1.35, width=0.8):
    """Overlapping contour feathers. pos, nrm, flow: (N, 3) per texel; size: (N,) feather spacing
    (m). Returns per texel: `edge` 0 at the visible feather's middle to 1 at its tip's rim, `along`
    0 at its root to 1 at its tip, `across` -1..1, and `id` a random 0..1 per feather."""
    n = len(pos)
    edge = np.ones(n)
    along = np.zeros(n)
    across = np.zeros(n)
    fid = np.zeros(n)
    best = np.full(n, -np.inf)
    side = unit(np.cross(nrm, flow))
    # Feather sizes come in octaves: each texel uses the lattice nearest its size, blended.
    levels = np.exp2(np.round(np.log2(np.maximum(size, 1e-5)) * 2) / 2)
    for g in np.unique(levels):
        sel = np.where(np.abs(levels - g) < 1e-9)[0]
        P, F, S, Nn = pos[sel], flow[sel], side[sel], nrm[sel]
        base = np.floor(P / g).astype(np.int64)
        lb = np.full(len(sel), -np.inf)
        le, la, lc, li = np.ones(len(sel)), np.zeros(len(sel)), np.zeros(len(sel)), np.zeros(len(sel))
        L, W = length * g, width * g
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    i, j, k = base[:, 0] + dx, base[:, 1] + dy, base[:, 2] + dz
                    salt_g = salt + int(g * 1e6)
                    c = np.stack([(i + 0.15 + 0.7 * _hash3(i, j, k, salt_g)) * g,
                                  (j + 0.15 + 0.7 * _hash3(i, j, k, salt_g + 1)) * g,
                                  (k + 0.15 + 0.7 * _hash3(i, j, k, salt_g + 2)) * g], 1)
                    d = P - c
                    a = np.sum(d * F, 1)
                    b = np.sum(d * S, 1)
                    h = np.sum(d * Nn, 1)
                    e = np.sqrt(((a - 0.3 * L) / (0.72 * L)) ** 2 + (b / W) ** 2)
                    cover = (e < 1.0) & (np.abs(h) < 0.9 * g) & (a > -0.45 * L)
                    # Roof tiles: of the feathers covering the texel, the one rooted furthest
                    # upstream (the texel furthest along it) lies on top.
                    score = np.where(cover, a / L, -np.inf)
                    win = score > lb
                    lb = np.where(win, score, lb)
                    le = np.where(win, e, le)
                    la = np.where(win, np.clip((a / L + 0.42) / 1.44, 0, 1), la)
                    lc = np.where(win, np.clip(b / W, -1, 1), lc)
                    li = np.where(win, _hash3(i, j, k, salt_g + 3), li)
        edge[sel], along[sel], across[sel], fid[sel], best[sel] = le, la, lc, li, lb
    return {"edge": edge, "along": along, "across": across, "id": fid}


def flight(u, c, count, start=0.0, end=1.0):
    """Divides a plate's span u (start..end) into `count` feathers. Returns the feather's index
    (0..count-1, -1 outside), the position across it (-1..1) and along it (c)."""
    inside = (u >= start) & (u <= end)
    t = np.clip((u - start) / max(end - start, 1e-9), 0, 0.99999) * count
    k = np.floor(t)
    across = (t - k) * 2 - 1
    return np.where(inside, k, -1), across, c


def relief(edge, along, across, shaft=0.35):
    """A contour feather's relief: highest along its middle and root, falling to the tip's rim
    (where the feather beneath shows), a fine raised shaft."""
    r = 0.6 * (1 - edge ** 2) + 0.25 * (1 - along)
    r += shaft * np.exp(-(across / 0.08) ** 2) * (1 - along) * 0.4
    return r


def blank(T):
    s = T.size
    return np.zeros((s, s, 3)), np.zeros((s, s)), np.full((s, s), 0.8)


def finish(colour, height, rough, ao, barbs, ao_strength=0.5):
    colour = colour * ((1 - ao_strength) + ao_strength * ao)[..., None]
    colour = colour * (0.9 + 0.2 * barbs)[..., None]
    return np.clip(colour, 0, 1), height, np.clip(rough, 0.03, 1)
