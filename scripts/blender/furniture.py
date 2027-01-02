# The office's furniture (docs/FURNITURE.md), drawn by src/ui/world/furniture/. One GLB: every piece in one mesh, each piece's part
# of it listed in the mesh's extras, and two sheets with the stuffs they are made of (furniture_paint.py).
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/furniture.py -- [--out FILE] [--only couch-oak,stool] [--sheets DIR]
#
# Headless only. Deterministic: seeded noise and Blender's own cloth, no clock; the same Blender build gives the same GLB, byte
# for byte. Nothing is downloaded and nothing in the GLB is edited by hand. Written here rather than by Blender's exporter to
# keep it small: positions in 16 bits, normals in 8, packed with meshopt (craft_pack.py).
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
import furniture_paint  # noqa: E402
import furniture_bays  # noqa: E402
import furniture_games  # noqa: E402
import furniture_rooms  # noqa: E402
import furniture_seats  # noqa: E402
import furniture_things  # noqa: E402
from furniture_build import Build, simple  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
option = lambda name: ARGS[ARGS.index(name) + 1] if name in ARGS else None
OUT = os.path.abspath(option("--out") or os.path.join(ROOT, "src/ui/world/models/furniture.glb"))
ONLY = option("--only")
# What 1 stands for in the file's positions (metres) and texture coordinates (squares of a layer).
REACH, UV = 4.0, 16.0
EXTENSIONS = ["EXT_meshopt_compression", "EXT_texture_webp", "KHR_mesh_quantization"]
GROUPS = [furniture_seats, furniture_things, furniture_games, furniture_bays, furniture_rooms]


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ranges, parts, verts, indices = {}, [], 0, 0
    for group in GROUPS:
        for name, make, cast in group.models():
            if ONLY and name not in ONLY.split(","):
                continue
            b = Build(sum(ord(c) * (i + 1) for i, c in enumerate(name)))
            make(b)
            full = b.finish()
            row = []
            for m in (full, simple(full, cast)):
                parts.append((m, verts))
                row += [verts, len(m["pos"]), indices, m["index"].size]
                verts += len(m["pos"])
                indices += m["index"].size
            ranges[name] = row
            print(f"furniture: {name}: {row[3] // 3} triangles, {row[1]} vertices; casts {row[7] // 3}; {np.round(full['pos'].min(0), 2)} to {np.round(full['pos'].max(0), 2)}")
    cat = lambda key: np.concatenate([m[key] for m, _ in parts])
    pos, uv = cat("pos"), cat("uv")
    # A square repeats, so a part's coordinates may be moved by whole ones to fit.
    for m, first in parts:
        uv[first:first + len(m["pos"])] -= np.floor(m["uv"].mean(0))
    assert np.abs(pos).max() < REACH and np.abs(uv).max() < UV, (np.abs(pos).max(), np.abs(uv).max())
    places = np.zeros((verts, 4), dtype="<i2")
    places[:, :3] = np.round(pos / REACH * 32767)
    normals = np.zeros((verts, 4), dtype="i1")
    normals[:, :3] = np.round(cat("nrm") * 127)
    squares = np.round(uv / UV * 32767).astype("<i2")
    colour = np.round(np.clip(cat("colour"), 0, 1) * 255).astype("u1")
    stuff = np.round(np.clip(cat("stuff"), 0, 1) * 255).astype("u1")
    index = np.concatenate([(m["index"] + first).reshape(-1) for m, first in parts]).astype("<u4")
    streams = [places, normals, squares, colour, stuff, index]
    with tempfile.TemporaryDirectory() as folder:
        colours, slopes = furniture_paint.sheets()
        keep = option("--sheets")
        images = [craft_paint.webp("furniture", colours, 82, keep or folder), craft_paint.webp("furniture_relief", slopes, 82, keep or folder)]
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
    for i, (kind, width) in enumerate(((5122, "VEC3"), (5120, "VEC3"), (5122, "VEC2"), (5121, "VEC4"), (5121, "VEC4"), (5125, "SCALAR"))):
        data, stride, is_index = packed[i], strides[i], i == 5
        v, count = view(data), len(streams[i])
        source = {"buffer": 0, "byteOffset": views[v]["byteOffset"], "byteLength": len(data), "byteStride": stride, "count": count, "mode": "TRIANGLES" if is_index else "ATTRIBUTES"}
        views[v] = {"buffer": 1, "byteOffset": whole, "byteLength": count * stride, "target": 34963 if is_index else 34962, "extensions": {"EXT_meshopt_compression": source}, **({} if is_index else {"byteStride": stride})}
        whole += -(-count * stride // 4) * 4
        accessors.append({"bufferView": v, "componentType": kind, "count": count, "type": width, **({} if is_index else {"normalized": True})})
    accessors[0].update(min=[int(x) for x in places[:, :3].min(0)], max=[int(x) for x in places[:, :3].max(0)])
    attributes = {name: i for i, name in enumerate(("POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0", "_STUFF"))}
    pictures = [{"bufferView": view(data), "mimeType": "image/webp"} for data in images]
    gltf = {
        "asset": {"version": "2.0", "generator": "scripts/blender/furniture.py"},
        "extensionsUsed": EXTENSIONS, "extensionsRequired": EXTENSIONS,
        "scene": 0, "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "furniture", "scale": [REACH] * 3}],
        "meshes": [{"name": "furniture", "extras": {"models": ranges, "reach": REACH, "uv": UV, "layers": [{"name": n, "metres": l[0], "roughness": l[1], "metalness": l[2], "relief": l[3]} for n, l in furniture_paint.LAYERS.items()], "columns": furniture_paint.COLS}, "primitives": [{"attributes": attributes, "indices": len(accessors) - 1, "material": 0}]}],
        "materials": [{"name": "furniture", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}, "normalTexture": {"index": 1}}],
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
    print(f"furniture: {indices // 3} triangles, {verts} vertices; sheets {[len(i) // 1024 for i in images]} KB; {os.path.getsize(OUT) // 1024} KB in {OUT}")


main()
