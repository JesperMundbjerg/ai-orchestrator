# The office's people: heads, hands, bodies, clothes, hair and things for the agents, the regulars and the
# helpers, drawn by src/ui/world/people/ like everybody else (docs/PEOPLE.md), from a file of their own.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/people_office.py -- \
#       [--out src/ui/world/models/people-office.glb] [--atlas DIR] [--fast]
#
# Headless only, the same bytes every run. The shared body, face and hands are people_body.py's and
# people_wear.py's; the clothes people_office_wear.py's; people.py makes the file. What is worn on the
# head is made once: a man's and a woman's heads are of one size here.
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402

import people  # noqa: E402
import people_body as body  # noqa: E402
import people_office_paint as office_paint  # noqa: E402
import people_office_wear as office  # noqa: E402
import people_paint as paint  # noqa: E402
import people_wear as wear  # noqa: E402
from people import either, inside  # noqa: E402

HAIRS = ("short", "curly", "spiky", "mohawk", "bun", "long", "bob")


def parts():
    out = []

    def add(name, who, shape, voxel, tris, density, rides, painter, tints, drop=None, mirror=False, normals=None, shade=None, variants=None, sheets=None):
        out.append(dict(name=name, who=who, shape=shape, voxel=voxel, tris=tris, density=density, rides=rides, painter=painter, tints=tints, drop=drop, mirror=mirror,
                        normals=normals, shade=shade or [name], variants=variants or {}, sheets=sheets, charted=name.startswith("locks")))

    for who, p in people.PEOPLE.items():
        j = body.joints(p)
        w, h = who == "w", p["h"] / 1.76
        skins, full = wear.skin_parts(p, j)
        under = inside(full, 0.004)
        bare = [f"head_{who}", f"hand_{who}", f"body_{who}"]
        # Under clothes the body shades nothing: where it lies close, its shade would come through as spots.
        out_of = [f"head_{who}", f"hand_{who}"]
        P = lambda fn, extra=w: (lambda *a: fn(*a, extra))
        scalp = wear.hair(p, j, "tied")
        crown = lambda q, f=inside(scalp.sample, 0.0035), c=j["head"], k=p["head"]: f(q) & ((q[:, 1] - c[1]) / k > wear.hairline(((q - c) / k).T) + 0.014)
        add(f"hand_{who}", who, skins["hand"][0], 0.0017, 1000, 1.6, "hand_L", P(paint.hand), ("skin", "skin"), skins["hand"][1], True, full, bare)
        legs, shorts, skirt, shoe = office.trousers(p, j, 1.9 if w else 2.6), wear.boardshorts(p, j, 0.7), office.skirt(p, j, 0.4), office.shoe(p, j)
        tee, long, coat = office.shirt(p, j, 1.3 if w else 2.9, False, legs), office.shirt(p, j, 4.1 if w else 0.7, True, legs), office.jacket(p, j, 3.3 if w else 5.2, legs)
        # Whole, for who has no hair; `:hair` is without the crown that hair covers. The neck ends a little way down every shirt.
        add(f"head_{who}", who, skins["head"][0], 0.0018, 4200, 2.3, "head", P(paint.face), ("skin", "hair"), either(skins["head"][1], lambda q, f=inside(tee.sample, 0.002), g=inside(long.sample, 0.002): f(q) & g(q)), normals=full, shade=bare, variants={"hair": crown})
        # What is under the shirt ends a little above its hem, or it would come through on who sits down.
        tucked = either(inside(tee.sample, 0.016), lambda q, f=inside(tee.sample, 0.003), h=h: f(q) & (q[:, 1] > 0.948 * h))
        feet = lambda q, f=inside(shoe.sample, 0.003): f(np.stack([np.abs(q[:, 0]), q[:, 1], q[:, 2]], axis=1))
        foot = lambda q, y=j["foot_L"][1]: q[:, 1] < y + 0.002
        # Under an open jacket the shirt is only what its front shows; everywhere else the jacket is whole.
        front = lambda q, h=h: (q[:, 2] > -0.005) & (np.abs(q[:, 0]) < office.gape(q[:, 1], h) + 0.030)
        # The bare seat and legs under the shirt are the trousers'.
        add(f"tee_{who}", who, tee, 0.0045, 1900, 1.0, "trunk", P(office_paint.shirt, "tee"), ("main", "accent"), either(under, inside(legs.sample, 0.016)), shade=out_of + [f"tee_{who}"], variants={"open": either(inside(coat.sample, 0.001), lambda q, f=front: ~f(q))})
        add(f"long_{who}", who, long, 0.0047, 2400, 0.95, "trunk", P(office_paint.shirt, "long"), ("main", "accent"), either(under, inside(legs.sample, 0.016)), shade=out_of + [f"long_{who}"])
        add(f"jacket_{who}", who, coat, 0.0048, 2600, 0.95, "trunk", P(office_paint.shirt, "jacket"), ("hat", "accent"), lambda q, f=either(under, inside(tee.sample, 0.0015)), g=front: f(q) & g(q), shade=out_of + [f"jacket_{who}"])
        add(f"trousers_{who}", who, legs, 0.0054, 2100, 0.85, "legs", P(office_paint.trousers), ("lower", "trim"), either(under, feet, tucked), shade=out_of + [f"trousers_{who}"])
        add(f"shorts_{who}", who, shorts, 0.0052, 1300, 0.85, "trunk", P(paint.jersey, "shorts"), ("lower", "lower"), either(under, tucked), shade=out_of + [f"shorts_{who}"], variants={"under": lambda q, h=h: q[:, 1] > 0.87 * h} if w else None)
        if w:
            add(f"skirt_{who}", who, skirt, 0.0052, 1000, 0.85, "legs", P(office_paint.skirt), ("lower", "lower"), either(under, tucked, lambda q, h=h: q[:, 1] < 0.625 * h + 0.004), shade=out_of + [f"skirt_{who}"])
        tops = {"t": inside(tee.sample, 0.0025), "l": inside(long.sample, 0.0025)}
        # Bare legs go on a good way up: who sits is seen into from in front.
        above_hem = lambda f, y, h=h: lambda q: f(q) & (q[:, 1] > y * h)
        lows = {"t": inside(legs.sample, 0.0025), "s": above_hem(inside(shorts.sample, 0.0005), 0.71)}
        # `:ts` is the body in a T-shirt and shorts: t, l (long) over t (trousers), s (shorts, and under a skirt); always in shoes.
        add(f"body_{who}", who, skins["body"][0], 0.0040, 6200, 0.9, "skin", P(paint.skin), ("skin", "skin"), skins["body"][1], normals=full, shade=bare,
            variants={f"{a}{b}": either(f, g, foot) for a, f in tops.items() for b, g in lows.items()})
        if w:
            continue
        # Worn by both: the shoes and what is on the head.
        add("eyes", who, "eyes", 0, 320, 2.6, "skull", P(paint.eye), ("fixed", "iris"), shade=bare)
        add("lids", who, office.lids(p, j), 0, 0, 1.0, "gear_L", P(office_paint.lid), ("skin", "skin"), shade=["lids"])
        add("shoe", who, shoe, 0.0030, 800, 1.1, "foot_L", P(office_paint.shoe), ("gear", "gear"), lambda q, f=inside(full, 0.004), y=j["foot_L"][1]: f(q) & (q[:, 1] > y - 0.03), True, shade=["shoe"])
        add("beard", who, body.beard(p, j, 0.007), 0.0024, 900, 1.5, "skull", P(paint.strands, "beard"), ("hair", "hair"), inside(full, 0.003), shade=["head_m", "beard"])

        def above(line, more, c=j["head"], k=p["head"]):
            return lambda q: (q[:, 1] - c[1]) / k > line(*((q - c) / k).T) + more
        hats = {"cap": above(lambda x, y, z: wear.cap_line(z) * 1.065, 0.002), "beanie": above(lambda x, y, z: 0.122 + 0 * z, 0.002)}
        for kind in HAIRS:
            field = office.base(p, j, kind)
            add(f"hair_{kind}", who, field, 0.0026, 900 if kind in ("long", "bob") else 600, 1.2, "skull", P(office_paint.hair, kind), ("hair", "accent"), inside(full, 0.003), shade=["head_m", f"hair_{kind}"], variants=hats)
            add(f"locks_{kind}", who, office.locks(p, j, kind, field), 0, 0, 0.8, "skull", P(office_paint.hair, kind), ("hair", "accent"), shade=["head_m", f"hair_{kind}", f"locks_{kind}"], variants=hats,
                sheets=(*(j["head"] + wear.SKULL[0]), 1) if kind in ("short", "long", "bob") else None)
        add("cap", who, body.cap({**p, "head": p["head"] * 1.065}, j), 0.0024, 1000, 1.1, "skull", P(paint.hat, "cap"), ("accent", "accent"), inside(scalp.sample, 0.006), shade=["head_m", "cap"])
        add("beanie", who, body.beanie({**p, "head": p["head"] * 1.065}, j), 0.0026, 900, 1.1, "skull", P(office_paint.plastic, "beanie"), ("accent", "accent"), inside(scalp.sample, 0.006), shade=["head_m", "beanie"])
        add("specs", who, office.specs(p, j), 0.0010, 520, 0.9, "skull", P(office_paint.plastic, "specs"), ("trim", "trim"), shade=["specs"])
        add("headphones", who, office.headphones(p, j), 0.0024, 800, 1.0, "skull", P(office_paint.plastic, "headphones"), ("trim", "accent"), inside(full, 0.003), shade=["headphones"])
    return out


if __name__ == "__main__":
    people.OUT = os.path.abspath(people.arg("--out", os.path.join(people.ROOT, "src/ui/world/models/people-office.glb")))
    people.PEOPLE = {
        "m": {**people.PEOPLE["m"], "shoulder": 0.188, "slope": 0.016, "build": 1.0, "head": 1.13, "smile": 1.0, "bald": True},
        "w": {**people.PEOPLE["w"], "shoulder": 0.156, "slope": 0.018, "head": 1.13, "smile": 1.0, "bald": True},
    }
    people.parts = parts
    people.main()
