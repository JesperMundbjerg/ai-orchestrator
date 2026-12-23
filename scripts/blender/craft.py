# The things agents make in the office: the craft stations and the pieces growing on them, drawn by src/ui/world/crafts/
# (docs/CRAFTS.md). One GLB: every model in one mesh, one atlas (craft_paint.py), one normal map.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/craft.py -- [--out src/ui/world/models/crafts.glb]
#
# Headless only. Deterministic: seeded noise, no clock; the same Blender build gives the same GLB, byte for byte.
# Nothing is downloaded and nothing in the GLB is edited by hand. Each craft_<craft>.py yields its models by name, built
# twice: as they are, and simple for far away and for casting shadows. Coordinates are the station's (crafts.ts).
#
# The file is written here rather than by Blender's exporter, to keep it small: positions in 16 bits (REACH metres to
# 1), normals in 8, one vertex and one index buffer, packed with meshopt (craft_pack.py). The mesh's extras list each model's part of them:
# name: [first vertex, vertices, first index, indices] and the same for its far version.
import json
import os
import struct
import sys
import tempfile

import bpy
import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import craft_pack  # noqa: E402
import craft_paint  # noqa: E402
import craft_painting  # noqa: E402
import craft_pictures  # noqa: E402
import craft_pottery  # noqa: E402
import craft_sculpture  # noqa: E402
import craft_tools  # noqa: E402
import craft_turning  # noqa: E402
import craft_woodwork  # noqa: E402
from craft_build import Build  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(ARGS[ARGS.index("--out") + 1]) if "--out" in ARGS else os.path.join(ROOT, "src/ui/world/models/crafts.glb")
# What 1 stands for in the file's positions (metres) and texture coordinates.
REACH, UV = 32767 / 4096, 65535 / 4096
EXTENSIONS = ["EXT_meshopt_compression", "EXT_texture_webp", "KHR_mesh_quantization"]
CRAFTS = [craft_pottery, craft_woodwork, craft_painting, craft_sculpture, craft_turning, craft_tools]


def build(make, floor, seed, far):
    b = Build(far, seed)
    make(b)
    return b.finish(floor)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ranges, parts, verts, indices = {}, [], 0, 0
    for craft in CRAFTS:
        for name, make, floor in craft.models():
            seed = sum(ord(c) * (i + 1) for i, c in enumerate(name))
            row = []
            for far in (False, True):
                if far and craft is craft_tools:
                    # Held in a hand and drawn with it, near or far.
                    row += row
                    continue
                m = build(make, floor, seed, far)
                parts.append((m, verts))
                row += [verts, len(m["pos"]), indices, m["index"].size]
                verts += len(m["pos"])
                indices += m["index"].size
            ranges[name] = row
            print(f"crafts: {name}: {row[3] // 3} triangles, {row[1]} vertices; far {row[7] // 3}")
    assert verts < 65536, f"{verts} vertices need a wider index"
    cat = lambda key: np.concatenate([m[key] for m, _ in parts])
    pos = cat("pos")
    assert np.abs(pos).max() < REACH
    quantised = np.zeros((verts, 4), dtype="<i2")
    # To a quarter of a millimetre, a quarter of a texel and a degree, each as small a whole number as says it: finer would
    # not show, and packs worse. The normals are short of 1 (the reader stretches them), and REACH and UV say what 1 is.
    quantised[:, :3] = np.round(pos / REACH * 32767)
    normals = np.zeros((verts, 4), dtype="i1")
    normals[:, :3] = np.round(cat("nrm") * 63)
    uv = np.round(cat("uv") / UV * 65535).astype("<u2")
    colour = np.round(np.clip(cat("colour"), 0, 1) * 255).astype("u1")
    stuff = np.round(np.clip(cat("stuff"), 0, 1) * 255).astype("u1")
    index = np.concatenate([(m["index"] + first).reshape(-1) for m, first in parts]).astype("<u2")
    streams = [quantised, normals, uv, colour, stuff, index]
    with tempfile.TemporaryDirectory() as folder:
        colours, slopes = craft_paint.paint_all()
        images = [craft_paint.webp("crafts", colours, 86, folder), craft_paint.webp("crafts_normal", slopes, 84, folder), craft_paint.webp("pictures", craft_pictures.pictures(), 84, folder)]
        strides = [d.itemsize * (d.shape[1] if d.ndim > 1 else 1) for d in streams]
        packed = craft_pack.pack([(d.tobytes(), len(d), n, "ATTRIBUTES" if d is not index else "TRIANGLES") for d, n in zip(streams, strides)], folder, ROOT)
    blob, views, whole = bytearray(), [], 0

    def view(data, **extra):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), **extra})
        blob.extend(data)
        return len(views) - 1

    # Each buffer view stands where it would unpacked, in a second buffer that is not in the file.
    accessors = []
    for i, (kind, width) in enumerate(((5122, "VEC3"), (5120, "VEC3"), (5123, "VEC2"), (5121, "VEC4"), (5121, "VEC4"), (5123, "SCALAR"))):
        data, stride, is_index = packed[i], strides[i], i == 5
        v = view(data)
        count = len(streams[i])
        source = {"buffer": 0, "byteOffset": views[v]["byteOffset"], "byteLength": len(data), "byteStride": stride, "count": count, "mode": "TRIANGLES" if is_index else "ATTRIBUTES"}
        views[v] = {"buffer": 1, "byteOffset": whole, "byteLength": count * stride, "target": 34963 if is_index else 34962, "extensions": {"EXT_meshopt_compression": source}, **({} if is_index else {"byteStride": stride})}
        whole += -(-count * stride // 4) * 4
        accessors.append({"bufferView": v, "componentType": kind, "count": count, "type": width, **({} if is_index else {"normalized": True})})
    q = quantised[:, :3]
    accessors[0].update(min=[int(x) for x in q.min(0)], max=[int(x) for x in q.max(0)])
    attributes = {name: i for i, name in enumerate(("POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0", "_STUFF"))}
    pictures = [{"bufferView": view(data), "mimeType": "image/webp"} for data in images]
    gltf = {
        "asset": {"version": "2.0", "generator": "scripts/blender/craft.py"},
        "extensionsUsed": EXTENSIONS, "extensionsRequired": EXTENSIONS,
        "scene": 0, "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "crafts", "scale": [REACH] * 3}],
        "meshes": [{"name": "crafts", "extras": {"models": ranges, "reach": REACH, "uv": UV}, "primitives": [{"attributes": attributes, "indices": len(accessors) - 1, "material": 0}]}],
        # The painters' pictures travel as what would glow (nothing does): the loader brings them along with the rest.
        "materials": [{"name": "crafts", "emissiveTexture": {"index": 2}, "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}, "normalTexture": {"index": 1}}],
        "textures": [{"extensions": {"EXT_texture_webp": {"source": i}}, "sampler": 0} for i in range(3)],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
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
    print(f"crafts: {indices // 3} triangles, {verts} vertices; images {[len(i) // 1024 for i in images]} KB; {os.path.getsize(OUT) // 1024} KB in {OUT}")


main()
