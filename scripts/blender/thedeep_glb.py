# Writes the deep's models: every mesh with its own steps (KHR_mesh_quantization), packed with meshopt (craft_pack.py), and
# the pictures as WebP. Beside the usual attributes each vertex has its tint (COLOR_0; its alpha how open it lies) and
# _STUFF (thedeep_mesh.py). Solids travel as meshes too: a grid of distances as `_FIELD`, its box in the extras.
import json
import os
import struct
import tempfile

import numpy as np

import craft_pack

#: The uv that 1 stands for, in metres (model.ts has the same).
SPAN = 80.0
EXTENSIONS = ["EXT_meshopt_compression", "EXT_texture_webp", "KHR_mesh_quantization"]


def write(out, root, meshes, grids, images):
    """meshes: {name: (arrays of Mesh.done(), openness or None, extras)}; grids: {name: (bytes, extras)}; images: [(name, webp)]."""
    streams, nodes, gl, accessors = [], [], [], []

    def stream(array, component, kind, index=False, normalized=True, **extra):
        stride = array.itemsize * (array.shape[1] if array.ndim > 1 else 1)
        streams.append((array, len(array), stride, "TRIANGLES" if index else "ATTRIBUTES"))
        accessors.append({"bufferView": len(streams) - 1, "componentType": component, "count": len(array), "type": kind, **({} if index or not normalized else {"normalized": True}), **extra})
        return len(accessors) - 1

    for name, ((p, n, uv, tint, stuff, tri), open_, extras) in meshes.items():
        middle = (p.min(0) + p.max(0)) / 2
        reach = float(np.abs(p - middle).max())
        q = np.zeros((len(p), 4), "<i2")
        q[:, :3] = np.round((p - middle) / reach * 32767)
        nn = np.zeros((len(p), 4), "i1")
        nn[:, :3] = np.round(n * 126)
        assert np.abs(uv).max() <= SPAN, f"{name}: {np.abs(uv).max()}"
        u = np.round(uv / SPAN * 32767).astype("<i2")
        c = np.round(np.clip(np.column_stack([tint, np.ones(len(p)) if open_ is None else open_]), 0, 1) * 255).astype("u1")
        s = np.round(np.clip(stuff, 0, 1) * 255).astype("u1")
        at = {
            "POSITION": stream(q, 5122, "VEC3", min=[int(v) for v in q[:, :3].min(0)], max=[int(v) for v in q[:, :3].max(0)]),
            "NORMAL": stream(nn, 5120, "VEC3"), "TEXCOORD_0": stream(u, 5122, "VEC2"), "COLOR_0": stream(c, 5121, "VEC4"), "_STUFF": stream(s, 5121, "VEC4"),
        }
        small = len(p) < 65536
        i = stream(tri.reshape(-1).astype("<u2" if small else "<u4"), 5123 if small else 5125, "SCALAR", index=True)
        gl.append({"name": name, "primitives": [{"attributes": at, "indices": i, "material": 0}]})
        nodes.append({"name": name, "mesh": len(gl) - 1, "translation": [float(v) for v in middle], "scale": [reach] * 3, **({"extras": extras} if extras else {})})
    for name, (data, extras) in grids.items():
        data = np.frombuffer(data, "u1")
        pad = np.zeros(-(-len(data) // 4) * 4, "u1")
        pad[:len(data)] = data
        a = stream(pad.reshape(-1, 4), 5121, "VEC4", normalized=False)
        gl.append({"name": name, "primitives": [{"attributes": {"_FIELD": a}, "mode": 0}]})
        nodes.append({"name": name, "mesh": len(gl) - 1, "extras": extras})
    with tempfile.TemporaryDirectory() as folder:
        packed = craft_pack.pack([(a.tobytes(), count, stride, mode) for a, count, stride, mode in streams], folder, root)
    blob, views, whole = bytearray(), [], 0
    for (_, count, stride, mode), data in zip(streams, packed):
        blob.extend(b"\0" * (-len(blob) % 4))
        source = {"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "byteStride": stride, "count": count, "mode": mode}
        views.append({"buffer": 1, "byteOffset": whole, "byteLength": count * stride, "target": 34963 if mode == "TRIANGLES" else 34962, "extensions": {"EXT_meshopt_compression": source}, **({} if mode == "TRIANGLES" else {"byteStride": stride})})
        whole += -(-count * stride // 4) * 4
        blob.extend(data)
    pictures = []
    for name, data in images:
        blob.extend(b"\0" * (-len(blob) % 4))
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data)})
        pictures.append({"bufferView": len(views) - 1, "mimeType": "image/webp", "name": name})
        blob.extend(data)
    blob.extend(b"\0" * (-len(blob) % 4))
    doc = {
        "asset": {"version": "2.0", "generator": "scripts/blender/thedeep.py"}, "extensionsUsed": EXTENSIONS, "extensionsRequired": EXTENSIONS,
        "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": gl, "accessors": accessors, "bufferViews": views,
        "materials": [{"name": "timber", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}, "normalTexture": {"index": 1}, "emissiveTexture": {"index": 2}}],
        "textures": [{"extensions": {"EXT_texture_webp": {"source": i}}, "sampler": 0} for i in range(len(images))], "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
        "images": pictures, "buffers": [{"byteLength": len(blob)}, {"byteLength": whole, "extensions": {"EXT_meshopt_compression": {"fallback": True}}}],
    }
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(out, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + blob)
    print(f"thedeep: {os.path.getsize(out) // 1024} KB; geometry and solids {sum(map(len, packed)) // 1024} KB (unpacked {whole // 1024}), pictures {[len(d) // 1024 for _, d in images]} KB")
