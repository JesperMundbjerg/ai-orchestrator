# The tunnels' dressing (docs/TUNNELS.md): every piece in one GLB, one packed mesh, and the stuffs they are made of in
# two tall pictures. Drawn by src/ui/world/regions/tunnels/.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/tunnels.py -- [--out f.glb] [--quick] [--sheet DIR]
#
# Headless only. Deterministic: seeded noise, no clock. Nothing is downloaded and the GLB is never edited by hand.
# tunnels_pieces.py makes the pieces with tunnels_build.py, tunnels_paint.py the stuffs. --quick leaves out how open each
# vertex lies; --sheet also writes the stuffs' pictures as PNG.
#
# The mesh's extras list each piece: name: [first vertex, vertices, first index, indices].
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
import tunnels_paint  # noqa: E402
from tunnels_build import Build  # noqa: E402
from tunnels_pieces import PIECES  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(ARGS[ARGS.index("--out") + 1]) if "--out" in ARGS else os.path.join(ROOT, "src/ui/world/models/tunnels.glb")
SHEET = os.path.abspath(ARGS[ARGS.index("--sheet") + 1]) if "--sheet" in ARGS else None
QUICK = "--quick" in ARGS
# What 1 stands for in the file's positions (metres), texture places (repeats) and tints; sway's 1 is a metre, or a fish's length.
REACH, UV, TINT, SWAY = 7.0, 32.0, 2.0, 1.4
EXTENSIONS = ["EXT_meshopt_compression", "EXT_texture_webp", "KHR_mesh_quantization"]


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ranges, parts, verts, indices = {}, [], 0, 0
    for name, (make, ground) in PIECES.items():
        b = Build(sum(ord(c) * (i + 1) for i, c in enumerate(name)))
        make(b)
        m = b.finish(ground, rays=0 if QUICK else 32)
        assert len(m["pos"]) < 65536 and np.abs(m["pos"]).max() < REACH and m["uv"].max() < UV and m["sway"].max() <= SWAY, (name, np.abs(m["pos"]).max(), m["uv"].max(), m["sway"].max())
        ranges[name] = [verts, len(m["pos"]), indices, m["index"].size]
        parts.append(m)
        verts, indices = verts + len(m["pos"]), indices + m["index"].size
        print(f"tunnels: {name}: {m['index'].size // 3} triangles, {len(m['pos'])} vertices", flush=True)
    cat = lambda key: np.concatenate([m[key] for m in parts])
    pos = np.zeros((verts, 4), dtype="<i2")
    pos[:, :3] = np.round(cat("pos") / REACH * 32767)
    normals = np.zeros((verts, 4), dtype="i1")
    normals[:, :3] = np.round(cat("nrm") * 127)
    uv = np.round(cat("uv") / UV * 65535).astype("<u2")
    colour = np.round(np.clip(np.column_stack([cat("tint") / TINT, cat("open")]), 0, 1) * 255).astype("u1")
    stuff = np.zeros((verts, 4), dtype="u1")
    stuff[:, 0], stuff[:, 1], stuff[:, 2], stuff[:, 3] = cat("layer"), np.round(cat("glow")), np.round(cat("sway") / SWAY * 255), np.round(cat("phase") * 255)
    index = np.concatenate([m["index"].reshape(-1) for m in parts]).astype("<u2")
    streams = [pos, normals, uv, colour, stuff, index]
    with tempfile.TemporaryDirectory() as folder:
        colours, heights = tunnels_paint.paint_all()
        if SHEET:
            os.makedirs(SHEET, exist_ok=True)
            img = bpy.data.images.new("sheet", 2048, 2048)
            px = np.ones((2048, 2048, 4), dtype=np.float32)
            for i in range(len(tunnels_paint.LAYERS)):
                r, c = divmod(i, 4)
                px[r * 512:r * 512 + 512, c * 512:c * 512 + 512, :3] = colours[i * 512:i * 512 + 512]
            img.pixels.foreach_set(px[::-1].ravel())
            img.filepath_raw, img.file_format = os.path.join(SHEET, "tunnels-stuffs.png"), "PNG"
            img.save()
        images = [tunnels_paint.webp("tunnels", colours, 82, folder), tunnels_paint.webp("tunnels_height", heights, 78, folder)]
        strides = [d.itemsize * (d.shape[1] if d.ndim > 1 else 1) for d in streams]
        packed = craft_pack.pack([(d.tobytes(), len(d), n, "ATTRIBUTES" if d is not index else "TRIANGLES") for d, n in zip(streams, strides)], folder, ROOT)
    blob, views, whole, accessors = bytearray(), [], 0, []

    def view(data, **extra):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), **extra})
        blob.extend(data)
        return len(views) - 1

    for i, (kind, width, norm) in enumerate(((5122, "VEC3", True), (5120, "VEC3", True), (5123, "VEC2", True), (5121, "VEC4", True), (5121, "VEC4", False), (5123, "SCALAR", False))):
        v = view(packed[i])
        count, stride = len(streams[i]), strides[i]
        source = {"buffer": 0, "byteOffset": views[v]["byteOffset"], "byteLength": len(packed[i]), "byteStride": stride, "count": count, "mode": "TRIANGLES" if i == 5 else "ATTRIBUTES"}
        views[v] = {"buffer": 1, "byteOffset": whole, "byteLength": count * stride, "target": 34963 if i == 5 else 34962, "extensions": {"EXT_meshopt_compression": source}, **({} if i == 5 else {"byteStride": stride})}
        whole += -(-count * stride // 4) * 4
        accessors.append({"bufferView": v, "componentType": kind, "count": count, "type": width, **({"normalized": True} if norm else {})})
    accessors[0].update(min=[int(x) for x in pos[:, :3].min(0)], max=[int(x) for x in pos[:, :3].max(0)])
    pictures = [{"bufferView": view(data), "mimeType": "image/webp"} for data in images]
    gltf = {
        "asset": {"version": "2.0", "generator": "scripts/blender/tunnels.py"},
        "extensionsUsed": EXTENSIONS, "extensionsRequired": EXTENSIONS,
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "tunnels"}],
        "meshes": [{"name": "tunnels", "extras": {"models": ranges, "reach": REACH, "uv": UV, "tint": TINT, "sway": SWAY, "layers": [n for n, _, _ in tunnels_paint.LAYERS], "size": tunnels_paint.SIZE},
                    "primitives": [{"attributes": {name: i for i, name in enumerate(("POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0", "_STUFF"))}, "indices": 5, "material": 0}]}],
        "materials": [{"name": "tunnels", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}, "emissiveTexture": {"index": 1}}],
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
    print(f"tunnels: {indices // 3} triangles, {verts} vertices; packed {[len(p) // 1024 for p in packed]} KB, images {[len(i) // 1024 for i in images]} KB; {os.path.getsize(OUT) // 1024} KB in {OUT}")


main()
