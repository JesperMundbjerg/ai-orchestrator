# The deep's models (docs/THE-DEEP.md): the wreck, and what lies and lives round the trench. One GLB, packed.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/thedeep.py -- [--out FILE] [--quick]
#
# Headless and deterministic. thedeep_mesh.py has the tools, thedeep_ship.py the ship, thedeep_life.py the rest,
# thedeep_paint.py the pictures, thedeep_glb.py the writer. --quick leaves out the baked openness and the solids.
import os
import sys
import tempfile
import time

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import thedeep_glb  # noqa: E402
import thedeep_life as life  # noqa: E402
import thedeep_paint  # noqa: E402
import thedeep_ship as ship  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(ARGS[ARGS.index("--out") + 1]) if "--out" in ARGS else os.path.join(ROOT, "src/ui/world/models/thedeep.glb")
QUICK = "--quick" in ARGS
#: The solids' grid: its cell in metres, and the distance a full byte stands for.
CELL, FAR = 0.5, 3.0


def tree(parts):
    p, t, k = [], [], 0
    for a in parts:
        p.append(a[0])
        t.append(a[5] + k)
        k += len(a[0])
    return BVHTree.FromPolygons(np.concatenate(p).tolist(), np.concatenate(t).tolist())


def openness(a, bvh, reach=5.0, rays=22):
    """How much of the water round each vertex it can see, 0 to 1."""
    i = np.arange(rays) + 0.5
    z = np.sqrt(1 - i / rays)
    th = i * 2.399963
    d = np.stack([np.sqrt(1 - z * z) * np.cos(th), np.sqrt(1 - z * z) * np.sin(th), z], -1)
    out, seen = np.zeros(len(a[0])), {}
    for k, (p, n) in enumerate(zip(a[0], a[1])):
        key = (*np.round(p, 2), *np.round(n, 1))
        if key not in seen:
            x = np.cross(n, (0, 0, 1) if abs(n[2]) < 0.9 else (1, 0, 0))
            x /= np.linalg.norm(x)
            dirs, o, free = d @ np.stack([x, np.cross(n, x), n]), Vector(p + n * 0.04), 0.0
            for v in dirs:
                hit = bvh.ray_cast(o, Vector(v), reach)[3]
                free += 1 if hit is None else 0.55 * (hit / reach)
            seen[key] = free / rays
        out[k] = seen[key]
    return out


def together(parts):
    """Several meshes' arrays as one."""
    first = np.cumsum([0] + [len(a[0]) for a in parts])
    return [np.concatenate([a[i] + (k if i == 5 else 0) for a, k in zip(parts, first)]) for i in range(6)]


def solid(a):
    """A mesh's distances on a grid: from every corner to its nearest face, rigging left out."""
    hard = a[4][:, 3] < 0.5
    t = a[5][hard[a[5]].all(1)]
    bvh = BVHTree.FromPolygons(a[0].tolist(), t.tolist())
    used = a[0][np.unique(t)]
    lo, hi = used.min(0) - 2.0, used.max(0) + 2.0
    n = np.ceil((hi - lo) / CELL).astype(int) + 1
    out = np.full(n[0] * n[1] * n[2], 255, "u1")
    i = 0
    for z in range(n[2]):
        for y in range(n[1]):
            for x in range(n[0]):
                d = bvh.find_nearest(Vector(lo + np.array([x, y, z]) * CELL), FAR)[3]
                if d is not None:
                    out[i] = min(255, round(d / FAR * 255))
                i += 1
    return out.tobytes(), {"solid": {"at": [float(v) for v in lo], "n": [int(v) for v in n], "cell": CELL, "far": FAR}}


def main():
    t0 = time.time()
    meshes, grids = {}, {}
    for name, part, at in (("stern", ship.stern_part(), ship.STERN_AT), ("bow", ship.bow_part(), ship.BOW_AT)):
        done = {k.strip("_"): getattr(part, k).done() for k in ("wood", "inner", "face", "guns_", "glass", "sail", "gold") if getattr(part, k).count}
        for a in done.values():
            a[0][:, 0] -= at
        hard = [done[k] for k in ("wood", "inner", "face", "guns") if k in done]
        hull = tree(hard)
        for kind, a in done.items():
            meshes[f"{name}_{kind}"] = (a, None if QUICK or kind in ("glass", "sail") else openness(a, hull), None)
        if not QUICK:
            grids[f"{name}_solid"] = solid(together(hard))
        print(f"thedeep: {name}: " + ", ".join(f"{k} {len(a[5])}" for k, a in done.items()) + f" triangles ({time.time() - t0:.0f} s)")
    for name, m in life.everything().items():
        a = m.done()
        old = name in ("bones", "anchor", "gun", "planks")
        meshes[name] = (a, openness(a, tree([a]), 2.5) if old and not QUICK else None, None)
        print(f"thedeep: {name}: {len(a[5])}")
    print(f"thedeep: {time.time() - t0:.0f} s")
    with tempfile.TemporaryDirectory() as folder:
        colour, slope = thedeep_paint.timber()
        images = [("timber", thedeep_paint.webp("timber", colour, 84, folder)), ("timber_normal", thedeep_paint.webp("timber_normal", slope, 82, folder)), ("sails", thedeep_paint.webp("sails", thedeep_paint.sails(), 84, folder))]
    thedeep_glb.write(OUT, ROOT, meshes, grids, images)


main()
