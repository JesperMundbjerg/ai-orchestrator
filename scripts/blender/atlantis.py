# Atlantis's kit (docs/ATLANTIS.md): every piece of the city in one GLB, one packed mesh, nineteen painted stuffs in two
# tall pictures. Drawn by src/ui/world/regions/atlantis/.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/atlantis.py -- [--out f.glb] [--quick]
#
# Headless only. Deterministic: seeded noise, no clock; the same Blender build gives the same GLB. Nothing is downloaded
# and nothing in the GLB is edited by hand. atlantis_town.py, _hill.py, _statue.py and _growth.py make the pieces with
# atlantis_build.py, atlantis_paint.py the stuffs. The city's measures are read from plan.ts, so they are in one place.
# --quick leaves out how open each vertex lies (for a first look).
#
# The mesh's extras list each piece: name: [first vertex, vertices, first index, indices], then the same for its simple
# form where it has one. A piece named at-… stands in the city's own place; the others wherever the plan puts them.
import json
import os
import struct
import subprocess
import sys
import tempfile

import bpy
import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import atlantis_growth  # noqa: E402
import atlantis_hill  # noqa: E402
import atlantis_paint  # noqa: E402
import atlantis_statue  # noqa: E402
import atlantis_town  # noqa: E402
import craft_pack  # noqa: E402
from atlantis_build import Build  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(ARGS[ARGS.index("--out") + 1]) if "--out" in ARGS else os.path.join(ROOT, "src/ui/world/models/atlantis.glb")
QUICK = "--quick" in ARGS
# What 1 stands for in the file's positions (metres) and texture coordinates (repeats); the tint's 255.
REACH, UV, TINT = 96.0, 32.0, 2.0
EXTENSIONS = ["EXT_meshopt_compression", "EXT_texture_webp", "KHR_mesh_quantization"]


def measures():
    """The plan's numbers."""
    names = "TERRACES TEMPLE_FLOOR RINGS GRAND CLIFF GAPS STAIRS SHELL PEARL VAULT COURT VIADUCT"
    code = f"const m = await import('./src/ui/world/regions/atlantis/plan.ts'); console.log(JSON.stringify(Object.fromEntries('{names}'.split(' ').map((k) => [k, m[k]]))))"
    return json.loads(subprocess.run(["node", "--input-type=module", "-e", code], cwd=ROOT, check=True, capture_output=True, text=True).stdout)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ranges, parts, verts, indices = {}, [], 0, 0
    both = atlantis_town.models() + atlantis_statue.models() + atlantis_growth.models()
    for name, make, ground in both + atlantis_hill.models(measures()):
        seed = sum(ord(c) * (i + 1) for i, c in enumerate(name))
        row = []
        for far in (False, True) if (name, make, ground) in both else (False,):
            b = Build(seed, far)
            make(b)
            m = b.finish(ground, ambient=not QUICK and name not in ("at-stairs", "crack"), rays=24 if far else 40)
            # No day reaches under the hill.
            m["under"] = np.full(len(m["pos"]), float(name == "at-vault"))
            assert len(m["pos"]) < 65536, name
            assert np.abs(m["pos"]).max() < REACH and m["uv"].max() < UV, (name, m["uv"].max())
            parts.append(m)
            row += [verts, len(m["pos"]), indices, m["index"].size]
            verts += len(m["pos"])
            indices += m["index"].size
            if b.wrong:
                print(f"atlantis: {name}: {b.wrong} faces turned round")
        ranges[name] = row
        print(f"atlantis: {name}: {row[3] // 3} triangles, {row[1]} vertices" + (f"; far {row[7] // 3}" if len(row) > 4 else ""), flush=True)
    cat = lambda key: np.concatenate([m[key] for m in parts])
    pos = np.zeros((verts, 4), dtype="<i2")
    pos[:, :3] = np.round(cat("pos") / REACH * 32767)
    normals = np.zeros((verts, 4), dtype="i1")
    normals[:, :3] = np.round(cat("nrm") * 127)
    # v runs up here; the pictures' first row is their top, so the shader reads them at -v.
    uv = np.round(np.clip(cat("uv"), 0, UV) / UV * 65535).astype("<u2")
    colour = np.round(np.clip(np.column_stack([cat("tint") / TINT, cat("open")]), 0, 1) * 255).astype("u1")
    stuff = np.zeros((verts, 4), dtype="u1")
    stuff[:, 0], stuff[:, 1], stuff[:, 2], stuff[:, 3] = cat("layer"), np.round(cat("glow")), cat("under"), np.round(cat("sway") * 255)
    index = np.concatenate([m["index"].reshape(-1) for m in parts]).astype("<u2")
    streams = [pos, normals, uv, colour, stuff, index]
    with tempfile.TemporaryDirectory() as folder:
        colours, heights = atlantis_paint.paint_all()
        images = [atlantis_paint.webp("atlantis", colours, 84, folder), atlantis_paint.webp("atlantis_height", heights, 82, folder)]
        strides = [d.itemsize * (d.shape[1] if d.ndim > 1 else 1) for d in streams]
        packed = craft_pack.pack([(d.tobytes(), len(d), n, "ATTRIBUTES" if d is not index else "TRIANGLES") for d, n in zip(streams, strides)], folder, ROOT)
    blob, views, whole = bytearray(), [], 0

    def view(data, **extra):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), **extra})
        blob.extend(data)
        return len(views) - 1

    accessors = []
    for i, (kind, width, norm) in enumerate(((5122, "VEC3", True), (5120, "VEC3", True), (5123, "VEC2", True), (5121, "VEC4", True), (5121, "VEC4", False), (5123, "SCALAR", False))):
        v = view(packed[i])
        count, stride = len(streams[i]), strides[i]
        source = {"buffer": 0, "byteOffset": views[v]["byteOffset"], "byteLength": len(packed[i]), "byteStride": stride, "count": count, "mode": "TRIANGLES" if i == 5 else "ATTRIBUTES"}
        views[v] = {"buffer": 1, "byteOffset": whole, "byteLength": count * stride, "target": 34963 if i == 5 else 34962, "extensions": {"EXT_meshopt_compression": source}, **({} if i == 5 else {"byteStride": stride})}
        whole += -(-count * stride // 4) * 4
        accessors.append({"bufferView": v, "componentType": kind, "count": count, "type": width, **({"normalized": True} if norm else {})})
    accessors[0].update(min=[int(x) for x in pos[:, :3].min(0)], max=[int(x) for x in pos[:, :3].max(0)])
    attributes = {name: i for i, name in enumerate(("POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0", "_STUFF"))}
    pictures = [{"bufferView": view(data), "mimeType": "image/webp"} for data in images]
    gltf = {
        "asset": {"version": "2.0", "generator": "scripts/blender/atlantis.py"},
        "extensionsUsed": EXTENSIONS, "extensionsRequired": EXTENSIONS,
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "atlantis"}],
        "meshes": [{"name": "atlantis", "extras": {"models": ranges, "reach": REACH, "uv": UV, "tint": TINT, "layers": [n for n, _, _ in atlantis_paint.LAYERS], "size": atlantis_paint.SIZE}, "primitives": [{"attributes": attributes, "indices": 5, "material": 0}]}],
        "materials": [{"name": "atlantis", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}, "emissiveTexture": {"index": 1}}],
        "textures": [{"extensions": {"EXT_texture_webp": {"source": i}}} for i in range(2)],
        "images": pictures, "accessors": accessors, "bufferViews": views,
    }
    while len(blob) % 4:
        blob.append(0)
    gltf["buffers"] = [{"byteLength": len(blob)}, {"byteLength": whole, "extensions": {"EXT_meshopt_compression": {"fallback": True}}}]
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(OUT, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)))
        f.write(struct.pack("<I4s", len(text), b"JSON") + text)
        f.write(struct.pack("<I4s", len(blob), b"BIN\0") + blob)
    print(f"atlantis: {indices // 3} triangles, {verts} vertices; packed {[len(p) // 1024 for p in packed]} KB, images {[len(i) // 1024 for i in images]} KB; {os.path.getsize(OUT) // 1024} KB in {OUT}")


main()
