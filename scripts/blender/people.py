# The people of the 3D world: the volleyball players, the sunbathers and the skiers, drawn by
# src/ui/world/people/ (docs/PEOPLE.md). One GLB of parts (heads, hair, hands, bodies, clothes, gear),
# one painted atlas and one normal map; who wears what, and in which colours, is decided when drawn.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/people.py -- \
#       [--out src/ui/world/models/people.glb] [--atlas DIR] [--fast]
#
# Headless only, from nothing, the same every run; nothing in the GLB is edited by hand. Shapes are
# people_body.py's (shared with the fishermen) and people_wear.py's, meshes people_mesh.py's, paint
# people_paint.py's. The file is written here to keep it small: 16-bit positions, 8-bit normals, all
# parts in one vertex and one index buffer packed with meshopt (craft_pack.py). Its extras say where
# each part is, at three sizes, and where the joints are.
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib

import bpy
import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cervid_paint  # noqa: E402
import craft_pack  # noqa: E402
import people_body as body  # noqa: E402
import people_mesh as mesh  # noqa: E402
import people_paint as paint  # noqa: E402
import people_wear as wear  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, default=None):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


OUT = os.path.abspath(arg("--out", os.path.join(ROOT, "src/ui/world/models/people.glb")))
FAST = "--fast" in ARGS
ATLAS = 1024 if FAST else 1536
# What a position of 1 stands for (a quarter of a millimetre a step), a normal's length and the texture coordinates'
# scale: small numbers pack small.
REACH, NORMAL, TURNS = 8.0, 40, 8
# The three sizes of each part: its own triangles, and these shares of them.
LODS = (1.0, 0.40, 0.11)
# Small parts whose edge or thinness shows from afar keep more of theirs.
FINER = {**dict.fromkeys(("croptop", "tights", "bra", "briefs"), (1.0, 0.75, 0.36)), "pole": (1.0, 0.70, 0.40),
         # A tuft is nine triangles: with fewer it loses its point.
         "locks_spiky": (1.0, 1.0, 0.45), "locks_mohawk": (1.0, 1.0, 0.45)}
# Locks so short that a hat covers each whole or not at all.
SHORT = ("locks_curly", "locks_spiky", "locks_mohawk")
# How far clothes on the body are let out at each, metres, and how much thicker the poles are.
LET_OUT = (0, 0.0035, 0.010)
THICKER = (0, 0.001, 0.005)
EXTENSIONS = ["EXT_meshopt_compression", "EXT_texture_webp", "KHR_mesh_quantization"]

# Two bodies on one skeleton's limbs: a man and a woman of an athlete's build, 1.84 m tall at scale 1.
PEOPLE = {
    "m": dict(h=1.84, shoulder=0.206, hip=0.098, hips=0.160, build=1.06, belly=0.0, bust=0.0, hand=1.02, nose=1.02, head=1.02, soft=0.0),
    "w": dict(h=1.84, shoulder=0.168, hip=0.098, hips=0.172, build=0.93, belly=0.0, bust=0.020, hand=0.92, nose=0.86, head=1.00, soft=1.0),
}
BONES = ["pelvis", "spine", "chest", "neck", "head", "upper_L", "fore_L", "hand_L", "upper_R", "fore_R", "hand_R",
         "fingers_L", "tips_L", "thumb_L", "fingers_R", "tips_R", "thumb_R", "thigh_L", "shin_L", "foot_L", "thigh_R", "shin_R", "foot_R",
         "shoulder_L", "shoulder_R", "elbow_L", "elbow_R", "hip_L", "hip_R", "knee_L", "knee_R", "pony", "hat", "gear_L", "gear_R"]
# Whose colour a part (and its second colour) takes: an instance's palette, in this order (people/model.ts).
TINT = {name: i for i, name in enumerate(("fixed", "skin", "hair", "main", "accent", "lower", "hat", "gear", "trim", "glass", "iris"))}


def inside(sample, margin):
    return lambda q: sample(q[:, 0], q[:, 1], q[:, 2]) < -margin


def either(*tests):
    return lambda q: np.any([t(q) for t in tests], axis=0)


def parts():
    out = []

    def add(name, who, shape, voxel, tris, density, rides, painter, tints, drop=None, mirror=False, normals=None, shade=None, variants=None, sheets=None):
        out.append(dict(name=name, who=who, shape=shape, voxel=voxel, tris=tris, density=density, rides=rides, painter=painter, tints=tints,
                        drop=drop, mirror=mirror, normals=normals, shade=shade or [name], variants=variants or {}, sheets=sheets, charted=name.startswith(("locks", "number"))))

    for who, p in PEOPLE.items():
        j = body.joints(p)
        w = who == "w"
        skins, full = wear.skin_parts(p, j)
        under = inside(full, 0.006)
        helmet, gog, glasses = wear.helmet(p, j), wear.goggles(p, j), wear.sunglasses(p, j)
        bare = [f"head_{who}", f"eyes_{who}", f"hand_{who}", f"body_{who}"]
        ski = [f"head_{who}", f"jacket_{who}", "pants", "boot", f"glove_{who}", f"helmet_{who}"]
        P = lambda fn, extra=w: (lambda *a: fn(*a, extra))
        hairs = {"tied": wear.hair(p, j, "tied")} if w else {k: wear.hair(p, j, k) for k in ("short", "curly")}
        scalp = list(hairs.values())[0]
        add(f"head_{who}", who, skins["head"][0], 0.0018, 4200, 2.3, "head", P(paint.face), ("skin", "hair"), either(skins["head"][1], lambda q, f=inside(scalp.sample, 0.0035), c=j["head"], k=p["head"]: f(q) & ((q[:, 1] - c[1]) / k > wear.hairline(((q - c) / k).T) + 0.014)), normals=full, shade=bare,
            variants={"ski": either(inside(helmet.sample, 0.002), lambda q, c=j["neck"]: q[:, 1] < c[1] - 0.012)})
        add(f"eyes_{who}", who, "eyes", 0, 320, 2.6, "skull", P(paint.eye), ("fixed", "iris"), shade=bare)
        add(f"hand_{who}", who, skins["hand"][0], 0.0017, 1100, 1.7, "hand_L", P(paint.hand), ("skin", "skin"), skins["hand"][1], True, full, bare)
        if w:
            top, low = wear.croptop(p, j), wear.tights(p, j)
            bra, briefs = wear.bikini(p, j, True), wear.bikini(p, j, False)
            add("croptop", who, top, 0.0038, 1100, 1.0, "trunk", P(paint.jersey, "croptop"), ("main", "accent"), inside(full, 0.004), shade=bare + ["croptop"])
            add("tights", who, low, 0.0040, 800, 1.0, "trunk", P(paint.jersey, "tights"), ("lower", "accent"), inside(full, 0.004), shade=bare + ["tights"])
            add("bra", who, bra, 0.0026, 700, 1.0, "trunk", P(paint.jersey, "swim"), ("main", "accent"), inside(full, 0.003), shade=bare + ["bra"])
            add("briefs", who, briefs, 0.0034, 500, 1.0, "trunk", P(paint.jersey, "swim"), ("lower", "accent"), inside(full, 0.003), shade=bare + ["briefs"])
            variants = {"play": either(inside(top.sample, 0.0030), inside(low.sample, 0.0030)), "swim": either(inside(bra.sample, 0.0026), inside(briefs.sample, 0.0024))}
        else:
            low = wear.boardshorts(p, j, 0.7)
            top = wear.singlet(p, j, 1.3, low)
            add("singlet", who, top, 0.0045, 1700, 1.0, "trunk", P(paint.jersey, "singlet"), ("main", "accent"), either(under, inside(low.sample, 0.012)), shade=bare + ["singlet", "shorts"])
            add("shorts", who, low, 0.0050, 1700, 0.95, "trunk", P(paint.jersey, "shorts"), ("lower", "accent"), under, shade=bare + ["shorts"])
            variants = {"play": either(inside(top.sample, 0.0045), inside(low.sample, 0.0045)), "swim": inside(low.sample, 0.0045)}
        for digit in (1, 2):
            add(f"number_{who}{digit}", who, wear.number(top, digit, *[(y * p["h"] / 1.76, size) for y, size in (((1.285, 0.105), (1.283, 0.072)) if w else ((1.245, 0.165), (1.262, 0.115)))]), 0, 0, 0.5, "trunk", P(paint.printed), ("fixed", "fixed"), shade=bare, sheets=(0, 1.3, 0, 0))
        add(f"body_{who}", who, skins["body"][0], 0.0042, 8000, 1.0, "skin", P(paint.skin), ("skin", "skin"), skins["body"][1], normals=full, shade=bare, variants=variants)
        for kind, field in hairs.items():
            def above(line, more, c=j["head"], k=p["head"]):
                return lambda q: (q[:, 1] - c[1]) / k > line(*((q - c) / k).T) + more
            hats = {"cap": above(lambda x, y, z: wear.cap_line(z) * 1.045, 0.004), "ski": above(wear.helmet_line, 0.004)}
            add(f"hair_{kind}", who, field, 0.0026, 700, 1.3, "skull", P(paint.strands, kind), ("hair", "accent"), inside(full, 0.003), shade=[f"head_{who}", f"hair_{kind}"], variants=hats)
            add(f"locks_{kind}", who, wear.locks(p, j, kind), 0, 0, 0.9, "skull", P(paint.strands, kind), ("hair", "accent"), shade=[f"head_{who}", f"hair_{kind}", f"locks_{kind}"], variants=hats, sheets=(*(j["head"] + wear.SKULL[0]), 1) if kind != "curly" else None)
        if w:
            add("pony", who, wear.ponytail(p, j), 0.0026, 620, 1.4, "pony", P(paint.strands, "pony"), ("hair", "accent"), shade=["pony", "hair_tied"])
        else:
            add("beard", who, body.beard(p, j, 0.007), 0.0024, 900, 1.6, "skull", P(paint.strands, "beard"), ("hair", "hair"), inside(full, 0.003), shade=["head_m", "beard"])
        big = {**p, "head": p["head"] * 1.045}
        add(f"cap_{who}", who, body.cap(big, j), 0.0024, 1000, 1.2, "skull", P(paint.hat, "cap"), ("hat", "accent"), inside(scalp.sample, 0.006), shade=[f"head_{who}", f"cap_{who}"])
        add(f"visor_{who}", who, wear.visor(p, j), 0.0022, 700, 1.2, "skull", P(paint.hat, "visor"), ("hat", "accent"), inside(scalp.sample, 0.014), shade=[f"head_{who}", f"visor_{who}"])
        add(f"glasses_{who}", who, glasses, 0.0011, 620, 1.3, "skull", P(paint.lens, "sun"), ("trim", "fixed"), shade=[f"glasses_{who}"])
        add(f"helmet_{who}", who, helmet, 0.0024, 1500, 1.2, "skull", P(paint.hat, "helmet"), ("hat", "trim"), either(inside(full, 0.004), inside(scalp.sample, 0.006)), shade=[f"head_{who}", f"helmet_{who}", f"goggles_{who}"])
        add(f"goggles_{who}", who, gog, 0.0018, 1100, 1.4, "skull", P(paint.lens, "ski"), ("trim", "glass"), either(inside(full, 0.003), inside(helmet.sample, 0.003)), shade=[f"head_{who}", f"helmet_{who}", f"goggles_{who}"])
        add(f"glove_{who}", who, wear.glove(p, j), 0.0021, 950, 1.1, "hand_L", P(paint.glove), ("trim", "accent"), mirror=True, shade=[f"glove_{who}"])
        add(f"jacket_{who}", who, wear.skijacket(p, j, 2.9 if not w else 5.3, w), 0.0052, 3900, 0.95, "coat", P(paint.jacket), ("main", "accent"),
            # Open below: no sheet across between the legs.
            either(under, lambda q, p=p, s=5.3 if w else 2.9: q[:, 1] < wear.coat_hem(p, q[:, 0], q[:, 2], s) + 0.007), shade=ski)
        if w:
            add("strawhat", who, wear.straw_hat(p, j), 0, 0, 0.8, "hat", P(paint.hat, "straw"), ("fixed", "accent"), shade=["head_w", "strawhat"])
            continue
        trousers, coat = wear.skipants(p, j, 2.2), wear.skijacket(p, j, 2.9, False)
        add("pants", who, trousers, 0.0056, 2500, 0.85, "legs", P(paint.pants), ("lower", "lower"), either(under, lambda q: inside(coat.sample, 0.012)(q) & (q[:, 1] > 0.96 * p["h"] / 1.76)), shade=ski)
        add("boot", who, wear.skiboot(p, j), 0.0034, 900, 0.9, "foot_L", P(paint.boot), ("gear", "trim"), lambda q: q[:, 1] > 0.225, True, shade=["boot", "ski"])
        add("ski", who, wear.ski(p, j), 0, 0, 0.9, "foot_L", P(paint.gear, "ski"), ("gear", "trim"), mirror=True, shade=["boot", "ski"])
        add("pole", who, wear.pole(), 0, 0, 0.9, "gear_L", P(paint.gear, "pole"), ("fixed", "gear"), mirror=True)
        add("book", who, wear.book(), 0, 0, 0.8, "gear_L", P(paint.gear, "book"), ("fixed", "accent"))
        add("page", who, wear.page(), 0, 0, 0.5, "gear_R", P(paint.gear, "page"), ("fixed", "fixed"))
    return out


def sphere(c, r, u=16, v=10):
    verts, faces = [c + np.array((0, 0, r))], []
    for i in range(1, v):
        a = np.pi * i / v
        verts += [c + r * np.array((np.sin(a) * np.cos(t), np.sin(a) * np.sin(t), np.cos(a))) for t in 2 * np.pi * np.arange(u) / u]
    verts.append(c - np.array((0, 0, r)))
    for k in range(u):
        faces += [[0, 1 + k, 1 + (k + 1) % u], [len(verts) - 1, 1 + (v - 2) * u + (k + 1) % u, 1 + (v - 2) * u + k]]
        faces += [[1 + i * u + k, 1 + (i + 1) * u + k, 1 + (i + 1) * u + (k + 1) % u, 1 + i * u + (k + 1) % u] for i in range(v - 2)]
    return np.array(verts), faces


def shaped(part, j):
    """The part's object at full size, unwrapped."""
    s, p, crumbs = part["shape"], PEOPLE[part["who"]], True
    if isinstance(s, str):
        c, r = body.EYES
        verts, faces = wear.joined(*[sphere(j["head"] + body.v3(c[0] * q, c[1], c[2]) * p["head"], r * p["head"]) for q in (1, -1)])
        # Only their fronts are ever seen.
        part["drop"] = lambda q, z=j["head"][2] + (c[2] - 0.002) * p["head"]: q[:, 2] < z
        crumbs = False
    elif isinstance(s, tuple):
        verts, faces, crumbs = np.asarray(s[0]), [list(f) for f in s[1]], False
    else:
        verts, faces = s.mesh(part["voxel"])
        faces = [list(f) for f in faces]
    obj = mesh.cleaned(part["name"], verts, faces, part["drop"], crumbs)
    if part["sheets"]:
        # Open sheets have no outside of their own: each face is turned away from the person's middle.
        c = part["sheets"]
        for f in obj.data.polygons:
            x, y, z = f.center[0] - c[0], f.center[2] - c[1], -f.center[1] - c[2]
            if f.normal[0] * x * c[3] + f.normal[2] * y * c[3] - f.normal[1] * z < 0:
                f.flip()
        obj.data.update()
    if part["tris"]:
        mesh.decimate(obj, part["tris"])
    part["charts"] = mesh.unwrap(obj, part["density"])
    return obj


def corners(obj, sharp):
    """The object's vertices and triangles, and each triangle's corners' normals (cut at edges over `sharp`) and texture coordinates."""
    me = obj.data
    me.shade_smooth()
    if sharp:
        me.set_sharp_from_angle(angle=sharp)
    V, T = mesh.game_verts(me), mesh.triangles(me)
    loops = np.array([q.loop_indices[:] for q in me.polygons])
    n = np.empty(len(me.loops) * 3)
    me.corner_normals.foreach_get("vector", n)
    n = n.reshape(-1, 3)
    n = np.stack([n[:, 0], n[:, 2], -n[:, 1]], axis=1)[loops]
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get("uv", uv)
    return V, T, n, uv.reshape(-1, 2)[loops]


def welded(V, T, N, uv):
    """One vertex for each place, normal and texture coordinate that differ: (rows of the three, index)."""
    rows = np.concatenate([V[T].reshape(-1, 3), np.round(N.reshape(-1, 3) * 63) / 63, np.round(uv.reshape(-1, 2) * 8192) / 8192], axis=1)
    _, first, index = np.unique(np.round(rows, 5), axis=0, return_index=True, return_inverse=True)
    order = np.argsort(first, kind="stable")
    rank = np.empty(len(order), dtype=np.int64)
    rank[order] = np.arange(len(order))
    return rows[first[order]], rank[index.reshape(-1)].reshape(-1, 3)


def ordered(rows, t):
    """The same with its triangles in strips and its vertices in the order they are drawn."""
    t = mesh.strip(t)
    _, first = np.unique(t.reshape(-1), return_index=True)
    order = t.reshape(-1)[np.sort(first)]
    rank = np.empty(len(rows), dtype=np.int64)
    rank[order] = np.arange(len(order))
    return rows[order], rank[t]


def softened(mask, covered):
    """A mask's hard edges over two texels, so the shader finds a smooth line in them (crowd.ts)."""
    def blur(a):
        for axis in (0, 1):
            a = 0.25 * np.roll(a, 1, axis) + 0.5 * a + 0.25 * np.roll(a, -1, axis)
        return a
    return np.where(covered, blur(mask * covered) / np.maximum(blur(covered * 1.0), 1e-6), mask)


def webp(pixels, quality, folder):
    """Pixels (top row first) as WebP bytes, by cwebp: Blender's own writer loses the colour where alpha is 0."""
    data = np.round(np.clip(pixels, 0, 1) * 255).astype("u1")
    h, w, c = data.shape
    chunk = lambda kind, body: struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    lines = np.concatenate([np.zeros((h, 1), "u1"), data.reshape(h, -1)], axis=1).tobytes()
    png, out = os.path.join(folder, "p.png"), os.path.join(folder, "p.webp")
    with open(png, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6 if c == 4 else 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(lines, 1)) + chunk(b"IEND", b""))
    subprocess.run([shutil.which("cwebp") or "/opt/homebrew/bin/cwebp", "-quiet", "-m", "6", "-q", str(quality), "-alpha_q", "60", "-exact", png, "-o", out], check=True)
    with open(out, "rb") as f:
        return f.read()


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    joints = {who: body.joints(p) for who, p in PEOPLE.items()}
    for who, j in joints.items():
        j["pony"] = j["head"] + wear.PONY * PEOPLE[who]["head"]
        j["hat"] = j["head"].copy()
        j["gear_L"] = j["gear_R"] = np.zeros(3)
        for half, (_, b) in mesh.HALVES.items():
            for n in "LR":
                j[f"{half}_{n}"] = j[f"{b}_{n}"]
    todo = parts()
    by = {part["name"]: part for part in todo}
    objs = {}
    for part in todo:
        objs[part["name"]] = shaped(part, joints[part["who"]])
        print(f"people: {part['name']}: {len(objs[part['name']].data.polygons)} triangles in {part['charts']} charts", flush=True)
    # All the islands into one square.
    mesh.select(*objs.values())
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin=0.0014, margin_method="FRACTION", shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")

    near = {name: corners(o, None if by[name]["tris"] or by[name]["charted"] else 0.7) for name, o in objs.items()}
    for part in todo:
        if part["normals"] is not None:
            V, T, _, uv = near[part["name"]]
            near[part["name"]] = (V, T, mesh.gradient(part["normals"], V)[T], uv)
    colour, height, rough = np.full((ATLAS, ATLAS, 3), paint.PLAIN), np.zeros((ATLAS, ATLAS)), np.full((ATLAS, ATLAS), 0.8)
    mask, covered = np.zeros((ATLAS, ATLAS)), np.zeros((ATLAS, ATLAS), dtype=bool)
    flip = np.array((-1, 1, 1))
    for part in todo:
        V, T, N, uv = near[part["name"]]
        smooth = np.zeros_like(V)
        np.add.at(smooth, T.reshape(-1), N.reshape(-1, 3))
        smooth /= np.maximum(np.linalg.norm(smooth, axis=1, keepdims=True), 1e-9)
        sv, st, at = [], [], 0
        for other in part["shade"]:
            v, t = near[other][0], near[other][1]
            for m in ((1, -1) if by[other]["mirror"] else (1,)):
                sv.append(v if m > 0 else v * flip)
                st.append((t if m > 0 else t[:, ::-1]) + at)
                at += len(v)
        ao = mesh.occlusion(V, smooth, np.concatenate(sv), np.concatenate(st))
        X = cervid_paint.Texels(ATLAS)
        X.rasterise(uv, T, np.zeros(len(T), dtype=np.int16), {"pos": V, "nrm": smooth, "ao": ao[:, None]}, np.zeros((len(T), 2)))
        m = X.mask & ~covered
        c, k, h, r = part["painter"](X.attrs["pos"][m], X.attrs["nrm"][m], PEOPLE[part["who"]], joints[part["who"]])
        o = np.clip(0.34 + 0.74 * X.attrs["ao"][m][:, 0], 0, 1)
        colour[m], mask[m], height[m], rough[m] = np.clip(c, 0, 1) * o[:, None] ** 0.9, k, h, r
        covered |= m
    print(f"people: atlas {ATLAS}, {100 * covered.mean():.0f} % covered", flush=True)
    X = cervid_paint.Texels(ATLAS)
    X.mask = covered
    X.bleed([colour, height, rough, mask], steps=7)
    mask = softened(mask, covered)
    normal = cervid_paint.normal_map(height, 0.17 if FAST else 0.24)
    # The normal map's blue follows from its red and green. The second colour's mask is the picture's alpha,
    # which WebP keeps at every pixel (colours it halves).
    slopes = np.dstack([normal[..., 0], normal[..., 1], np.full((ATLAS, ATLAS), 0.5)])

    # The parts at their three sizes, each vertex bound to its bones.
    table, rows, skins, index, verts, count, bare = {}, [], [], [], 0, 0, {}
    for who in PEOPLE:
        V, T = near[f"body_{who}"][:2]
        bare[who] = (V, T, *mesh.weights(V, T, joints[who], "skin", BONES))
    for part in todo:
        name, j = part["name"], joints[part["who"]]
        sizes, variants = [], {k: [] for k in part["variants"]}
        whole = len(near[name][1])
        for i, share in enumerate(FINER.get(name, LODS)):
            if i == 0:
                V, T, N, uv = near[name]
            else:
                small = mesh.decimate(mesh.copy_of(objs[name], f"{name}_{i}"), max(24, round(whole * share)))
                V, T, N, uv = corners(small, None if part["tris"] or part["charted"] else 0.7)
                if part["normals"] is not None:
                    N = mesh.gradient(part["normals"], V)[T]
            row, t = ordered(*welded(V, T, N, uv))
            idx, share4 = mesh.borrowed(row[:, :3], bare[part["who"]]) if part["rides"] in ("skin", "trunk") else mesh.weights(row[:, :3], t, j, part["rides"], BONES)
            if part["rides"] == "hand_L":
                idx, share4 = mesh.wristed(row[:, :3], idx, share4, bare[part["who"]], j)
            if part["rides"] == "trunk":
                # Larger triangles cut corners: the cloth is let out a little, less than a pixel where it is drawn, so no skin comes through.
                row[:, :3] += row[:, 3:6] * (LET_OUT[i] * (1.25 if part["charted"] else 2.2 if name.startswith("jacket") else 1.7 if name.startswith(("tee", "long")) else 1))
            if name == "pole":
                row[:, :3] += row[:, 3:6] * THICKER[i]
            look = np.tile((TINT[part["tints"][0]], TINT[part["tints"][1]], 0, 0), (len(row), 1)).astype(float)
            at = np.clip((row[:, 6:8] * ATLAS).astype(int), 0, ATLAS - 1)
            look[:, 2] = np.round(np.clip(rough[at[:, 1], at[:, 0]], 0, 1) * 255)
            rows.append(row)
            skins.append((idx, share4, look))
            sizes.append([verts, len(row), count, t.size])
            index.append(t.reshape(-1))
            count += t.size
            for key, drop in part["variants"].items():
                gone = drop(row[:, :3])[t]
                # A lock that starts under a hat is under it whole.
                keep = mesh.strip(t[~(mesh.whole(row[:, :3], t, gone) if name in SHORT else (np.any if name.startswith("locks") else np.all)(gone, axis=1))])
                variants[key].append([verts, len(row), count, keep.size])
                index.append(keep.reshape(-1))
                count += keep.size
            verts += len(row)
        table[name] = {"who": part["who"], "mirror": part["mirror"], "sizes": sizes, **({"cut": variants} if variants else {})}
        print(f"people: {name}: {[s[3] // 3 for s in sizes]} triangles, {[s[1] for s in sizes]} vertices", flush=True)

    R = np.concatenate(rows)
    pos = np.zeros((verts, 4), dtype="<i2")
    pos[:, :3] = np.round(R[:, :3] / REACH * 32767)
    nrm = np.zeros((verts, 4), dtype="i1")
    nrm[:, :3] = np.round(R[:, 3:6] * NORMAL)
    # Rows are painted from the bottom; the file's pictures start at the top.
    uvs = np.round(np.clip(np.stack([R[:, 6], 1 - R[:, 7]], axis=1), 0, 1) * 65535 / TURNS).astype("<u2")
    share = np.round(np.concatenate([s[1] for s in skins]) * 255).astype(int)
    share[np.arange(len(share)), 0] += 255 - share.sum(axis=1)
    tri = np.concatenate(index)
    assert tri.max() < 65536
    streams = [pos, nrm, uvs, np.concatenate([s[0] for s in skins]).astype("u1"), share.astype("u1"), np.concatenate([s[2] for s in skins]).astype("u1"), tri.astype("<u2")]
    with tempfile.TemporaryDirectory() as folder:
        images = [webp(np.dstack([colour, mask])[::-1], 78, folder), webp(slopes[::-1], 74, folder)]
        strides = [d.itemsize * (d.shape[1] if d.ndim > 1 else 1) for d in streams]
        packed = craft_pack.pack([(d.tobytes(), len(d), n, "ATTRIBUTES" if d.ndim > 1 else "TRIANGLES") for d, n in zip(streams, strides)], folder, ROOT)
    if arg("--atlas"):
        os.makedirs(arg("--atlas"), exist_ok=True)
        for name, data in zip(("people", "people_normal"), images):
            with open(os.path.join(arg("--atlas"), f"{name}.webp"), "wb") as f:
                f.write(data)
    extras = {"parts": table, "bones": BONES, "rest": {who: [[round(float(v), 4) for v in j[b]] for b in BONES] for who, j in joints.items()}, "reach": REACH, "turns": TURNS, "plain": paint.PLAIN}
    write(streams, strides, packed, images, extras)
    print(f"people: {verts} vertices, {count // 3} triangles in all; images {[len(i) // 1024 for i in images]} KB, buffers {[len(i) // 1024 for i in packed]} KB; {os.path.getsize(OUT) // 1024} KB in {OUT}")


def write(streams, strides, packed, images, extras):
    blob, views, whole, accessors = bytearray(), [], 0, []

    def view(data):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data)})
        blob.extend(data)
        return len(views) - 1

    # Each buffer view stands where it would unpacked, in a second buffer that is not in the file.
    kinds = ((5122, "VEC3", True), (5120, "VEC3", True), (5123, "VEC2", True), (5121, "VEC4", False), (5121, "VEC4", True), (5121, "VEC4", False), (5123, "SCALAR", False))
    for i, (kind, width, normalized) in enumerate(kinds):
        data, stride, is_index, count = packed[i], strides[i], width == "SCALAR", len(streams[i])
        v = view(data)
        source = {"buffer": 0, "byteOffset": views[v]["byteOffset"], "byteLength": len(data), "byteStride": stride, "count": count, "mode": "TRIANGLES" if is_index else "ATTRIBUTES"}
        views[v] = {"buffer": 1, "byteOffset": whole, "byteLength": count * stride, "target": 34963 if is_index else 34962, "extensions": {"EXT_meshopt_compression": source}, **({} if is_index else {"byteStride": stride})}
        whole += -(-count * stride // 4) * 4
        accessors.append({"bufferView": v, "componentType": kind, "count": count, "type": width, **({"normalized": True} if normalized else {})})
    q = streams[0][:, :3]
    accessors[0].update(min=[int(x) for x in q.min(0)], max=[int(x) for x in q.max(0)])
    attributes = {name: i for i, name in enumerate(("POSITION", "NORMAL", "TEXCOORD_0", "JOINTS_0", "WEIGHTS_0", "_LOOK"))}
    gltf = {
        "asset": {"version": "2.0", "generator": "scripts/blender/people.py"}, "extensionsUsed": EXTENSIONS, "extensionsRequired": EXTENSIONS,
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "people"}],
        "meshes": [{"name": "people", "extras": extras, "primitives": [{"attributes": attributes, "indices": len(accessors) - 1, "material": 0}]}],
        "materials": [{"name": "people", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0}, "normalTexture": {"index": 1}}],
        "textures": [{"extensions": {"EXT_texture_webp": {"source": i}}, "sampler": 0} for i in range(2)],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "images": [{"bufferView": view(data), "mimeType": "image/webp"} for data in images], "accessors": accessors, "bufferViews": views,
    }
    while len(blob) % 4:
        blob.append(0)
    gltf["buffers"] = [{"byteLength": len(blob)}, {"byteLength": whole, "extensions": {"EXT_meshopt_compression": {"fallback": True}}}]
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)))
        f.write(struct.pack("<I4s", len(text), b"JSON") + text)
        f.write(struct.pack("<I4s", len(blob), b"BIN\0") + blob)


if __name__ == "__main__":
    main()
