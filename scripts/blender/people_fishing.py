# The three fishermen of src/ui/world/regions/fishing/ on the world's shared body (docs/PEOPLE.md):
# their heads, hair and hands are people.py's own, their clothes people_fishing_wear.py's and
# people_fishing_paint.py's. Writes models/people_fishing.glb in people.py's format, by people.py.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/people_fishing.py -- [--out FILE] [--atlas DIR] [--fast]
import os
import sys

import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import people  # noqa: E402
import people_body as body  # noqa: E402
import people_fishing_paint as paint  # noqa: E402
import people_fishing_wear as wear  # noqa: E402
import people_mesh as mesh  # noqa: E402
import people_wear  # noqa: E402

# The old man on the jetty, the woman in waders, the younger man in the boat: the shared bodies, one of them grown stout.
M, W = people.PEOPLE["m"], people.PEOPLE["w"]
PEOPLE = {
    "old": {**M, "h": 1.75, "shoulder": 0.194, "hips": 0.166, "build": 0.98, "belly": 0.042, "nose": 1.14},
    "w": {**W, "h": 1.71},
    "m": {**M, "h": 1.83, "shoulder": 0.192, "build": 0.96},
}
# What of people.py's each has.
KEEPS = {"old": ("head", "eyes", "hand", "hair_short", "locks_short", "beard"), "w": ("head", "eyes", "hand", "hair_tied", "locks_tied", "pony", "cap"), "m": ("head", "eyes", "hand", "hair_curly", "locks_curly")}


def folded(obj, label):
    """The triangles that lie over another of their own island, of each two the one turned further from the island's own way."""
    me = obj.data
    loops = np.array([p.loop_indices[:] for p in me.polygons])
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    uv = (uv - uv.min(0)) / np.ptp(uv, axis=0).max() * 2400
    N = np.array([p.normal[:] for p in me.polygons]) * np.array([p.area for p in me.polygons])[:, None]
    ways = np.zeros((label.max() + 1, 3))
    np.add.at(ways, label, N)
    off = -np.einsum("ij,ij->i", N, ways[label]) / np.maximum(np.linalg.norm(N, axis=1) * np.linalg.norm(ways[label], axis=1), 1e-12)
    first, out = {}, set()
    for f, (a, b, c) in enumerate(uv[loops]):
        d = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        if abs(d) < 1e-9:
            continue
        low, high = np.ceil(np.min((a, b, c), axis=0) - 0.5).astype(int), np.floor(np.max((a, b, c), axis=0) - 0.5).astype(int)
        x, y = np.meshgrid(np.arange(low[0], high[0] + 1), np.arange(low[1], high[1] + 1))
        px, py = x + 0.5 - a[0], y + 0.5 - a[1]
        u, w = (px * (c[1] - a[1]) - py * (c[0] - a[0])) / d, ((b[0] - a[0]) * py - (b[1] - a[1]) * px) / d
        for at in zip(x[(u > 0.01) & (w > 0.01) & (u + w < 0.99)].tolist(), y[(u > 0.01) & (w > 0.01) & (u + w < 0.99)].tolist()):
            at = (*at, int(label[f]))
            other = first.setdefault(at, f)
            if other != f:
                out.add(f if off[f] > off[other] else other)
    return out


def unfolded(obj, density):
    """People.py's unwrapping, and then whatever folded over itself cut out as islands of its own: no place shares its paint with another."""
    label = plain_charts(obj.data)
    mesh.charts = lambda me: label
    try:
        for _ in range(0 if obj.name.startswith("locks") else 6):
            plain_unwrap(obj, density)
            out = folded(obj, label)
            if not out:
                break
            print(f"people: {obj.name}: {len(out)} triangles folded over others", flush=True)
            at = {}
            for f in out:
                for v in obj.data.polygons[f].vertices:
                    at.setdefault(v, []).append(f)
            fresh = int(label.max()) + 1
            while out:
                # Those that touch and came from one island stay together.
                stack = [out.pop()]
                was = label[stack[0]]
                while stack:
                    f = stack.pop()
                    label[f] = fresh
                    for v in obj.data.polygons[f].vertices:
                        for g in at[v]:
                            if g in out and label[g] == was:
                                out.discard(g)
                                stack.append(g)
                fresh += 1
        return plain_unwrap(obj, density)
    finally:
        mesh.charts = plain_charts


def own(who, p):
    """People.py's parts for this person, named after them."""
    people.PEOPLE = {who: p}
    name = lambda n: n if n.endswith(f"_{who}") else f"{n}_{who}"
    out = []
    for part in theirs():
        if not part["name"].startswith((*KEEPS[who], "body")):
            continue
        part["name"] = name(part["name"])
        part["variants"] = {}
        out.append(part)
    return out


def parts():
    out = []
    for who, p in PEOPLE.items():
        j, h = body.joints(p), wear.tall(p)
        mine = own(who, p)
        skins, full = people_wear.skin_parts(p, j)
        under, deep = people.inside(full, 0.006), people.inside(full, 0.016)
        hair = next(q for q in mine if q["name"].startswith("hair"))["shape"]

        def add(name, shape, voxel, tris, density, rides, painter, kind=None, drop=None, tints=("fixed", "fixed"), **more):
            mine.append(dict(name=f"{name}_{who}", who=who, shape=shape, voxel=voxel, tris=tris, density=density, rides=rides, painter=lambda *a: painter(*a, kind), tints=tints,
                             drop=drop, mirror=False, normals=None, shade=[], variants={}, sheets=None, charted=False, **more))

        big = {**p, "head": p["head"] * 1.045}
        if who == "old":
            vest, legs = wear.vest(p, j, 1.7), wear.trousers(p, j, 2.1)
            add("vest", vest, 0.0040, 2700, 1.15, "trunk", paint.vest, drop=under)
            add("shirt", wear.shirt(p, j, 0.6), 0.0042, 3000, 1.0, "skin", paint.shirt, "check", people.either(under, people.inside(vest.sample, 0.013), people.inside(legs.sample, 0.012)))
            add("trousers", legs, 0.0050, 2200, 0.8, "legs", paint.trousers, "blue", people.either(deep, people.inside(vest.sample, 0.02)))
            add("boots", wear.boots(p, j, False), 0.0034, 1600, 0.9, "skin", paint.boots, "leather", people.inside(legs.sample, 0.012))
            add("hat", body.bucket_hat(big, j), 0, 0, 1.25, "skull", paint.hat, "soft")
            brim = lambda q, c=j["head"], k=p["head"]: (q[:, 1] - c[1]) / k > 0.1375
        elif who == "w":
            over = wear.shirt(p, j, 1.4)
            waders = wear.waders(p, j, 0.9, over)
            add("waders", waders, 0.0042, 3600, 0.9, "trunk", paint.waders, drop=deep)
            add("shirt", over, 0.0042, 2800, 1.0, "skin", paint.shirt, "plain", people.either(under, people.inside(waders.sample, 0.012), lambda q, h=h: (q[:, 1] < wear.bib(q[:, 0], q[:, 2], h) - 0.028) & (np.abs(q[:, 0]) < 0.20)))
            add("boots", wear.boots(p, j, False), 0.0034, 1600, 0.9, "skin", paint.boots, "felt", people.inside(waders.sample, 0.012))
            brim = lambda q, c=j["head"], k=p["head"]: (q[:, 1] - c[1]) / k > people_wear.cap_line((q[:, 2] - c[2]) / k) * 1.045 + 0.004
        else:
            jersey, boots = wear.jersey(p, j, 2.6), wear.boots(p, j, True)
            add("jersey", jersey, 0.0046, 3600, 1.1, "skin", paint.jersey, drop=under)
            legs = wear.trousers(p, j, 0.4, 0.318, 0.97, 0.010)
            add("trousers", legs, 0.0050, 1900, 0.8, "legs", paint.trousers, "brown", people.either(deep, people.inside(jersey.sample, 0.012), lambda q, h=h: q[:, 1] > 0.908 * h))
            add("boots", boots, 0.0036, 1900, 0.9, "skin", paint.boots, "rubber")
            add("knit", body.beanie(big, j), 0.0024, 1100, 1.2, "skull", paint.hat, "knit", people.inside(hair.sample, 0.010))
            brim = lambda q, c=j["head"], k=p["head"]: (q[:, 1] - c[1]) / k > 0.134
        for part in mine:
            if part["name"].startswith(("hair", "locks")):
                # Nobody takes a hat off: what is under it is not kept.
                part["drop"] = people.either(part["drop"], brim) if part["drop"] else brim
            # The body itself is only what the clothes take their bones from: it costs a few kilobytes and no texture.
            if part["name"].startswith("body"):
                part.update(tris=3000, density=0.03)
            lone = part["name"].startswith(("hat", "knit", "pony", "cap"))
            part["shade"] = [q["name"] for q in mine if not q["name"].startswith("body") and (not lone or q["name"].startswith(("head", "hat", "knit", "pony", "cap")))] if not part["name"].startswith("body") else [part["name"]]
        out += mine
    people.PEOPLE = PEOPLE
    return out


theirs, plain_charts, plain_unwrap = people.parts, mesh.charts, mesh.unwrap
mesh.unwrap = unfolded
people.PEOPLE = PEOPLE
people.parts = parts
if not people.arg("--out"):
    people.OUT = os.path.join(people.ROOT, "src/ui/world/models/people_fishing.glb")
if __name__ == "__main__":
    people.main()
