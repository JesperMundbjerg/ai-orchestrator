# Writes the flora GLB by hand: quantised vertices (KHR_mesh_quantization: 36 bytes each), one
# material, two WebP textures. The same input gives the same bytes. Used by scripts/blender/flora.py.
import json
import struct

import numpy as np


def write(path, meshes, colour_webp, normal_webp, extras):
    """meshes: [(name, positions, normals, uvs, flora, pivots, faces, triangles, extras)]; numpy arrays in game axes."""
    blob, views, accessors, nodes, gl_meshes = bytearray(), [], [], [], []

    def view(data, target=None, stride=None):
        while len(blob) % 4:
            blob.append(0)
        v = {"buffer": 0, "byteOffset": len(blob), "byteLength": len(data)}
        if target:
            v["target"] = target
        if stride:
            v["byteStride"] = stride
        blob.extend(data)
        views.append(v)
        return len(views) - 1

    def accessor(array, component, kind, stride=None, target=34962, normalized=False, bounds=False):
        a = {"bufferView": view(array.tobytes(), target, stride), "componentType": component, "count": len(array), "type": kind}
        if normalized:
            a["normalized"] = True
        if bounds:
            a["min"], a["max"] = [int(v) for v in array.min(0)[:3]], [int(v) for v in array.max(0)[:3]]
        accessors.append(a)
        return len(accessors) - 1

    for name, pos, nor, uv, flora, pivot, face, tris, more in meshes:
        # A 16-bit step of the mesh's own reach (under 0.3 mm), as whole numbers under a node scale.
        reach = float(np.abs(pos).max())
        step = reach / 32767
        q = np.zeros((len(pos), 4), dtype="<i2")
        q[:, :3] = np.round(pos / step)
        # In the same steps, so a vertex that stays put is exactly its own pivot.
        c = np.round(np.column_stack([pivot[:, :3] / reach, pivot[:, 3]]) * 32767).clip(-32767, 32767).astype("<i2")
        n = np.zeros((len(pos), 4), dtype=np.int8)
        n[:, :3] = np.round(nor * 127)
        side = np.zeros((len(pos), 4), dtype=np.int8)
        side[:, :3] = np.round(face * 127)
        attributes = {
            "POSITION": accessor(q, 5122, "VEC3", 8, bounds=True),
            "NORMAL": accessor(n, 5120, "VEC3", 4, normalized=True),
            "TEXCOORD_0": accessor(np.round(np.clip(uv, 0, 1) * 65535).astype("<u2"), 5123, "VEC2", 4, normalized=True),
            "_FLORA": accessor(np.round(np.clip(flora, 0, 1) * 255).astype(np.uint8), 5121, "VEC4", 4, normalized=True),
            "_PIVOT": accessor(c, 5122, "VEC4", 8, normalized=True),
            "_FACE": accessor(side, 5120, "VEC4", 4, normalized=True),
        }
        index = accessor(tris.astype("<u2").reshape(-1), 5123, "SCALAR", None, 34963)
        gl_meshes.append({"name": name, "primitives": [{"attributes": attributes, "indices": index, "material": 0}]})
        nodes.append({"name": name, "mesh": len(gl_meshes) - 1, "scale": [step] * 3, "extras": {**more, "reach": reach}})
    images = [{"bufferView": view(data), "mimeType": "image/webp", "name": n} for data, n in ((colour_webp, "flora_colour"), (normal_webp, "flora_normal"))]
    doc = {
        "asset": {"version": "2.0", "generator": "scripts/blender/flora.py"},
        "extensionsUsed": ["KHR_mesh_quantization", "EXT_texture_webp"],
        "extensionsRequired": ["KHR_mesh_quantization", "EXT_texture_webp"],
        "scene": 0, "scenes": [{"nodes": list(range(len(nodes))), "extras": extras}],
        "nodes": nodes, "meshes": gl_meshes, "accessors": accessors, "bufferViews": views,
        "images": images, "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "textures": [{"sampler": 0, "extensions": {"EXT_texture_webp": {"source": i}}} for i in (0, 1)],
        "materials": [{"name": "flora", "alphaMode": "MASK", "alphaCutoff": 0.5, "doubleSided": True,
                       "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0, "roughnessFactor": 1},
                       "normalTexture": {"index": 1}}],
    }
    while len(blob) % 4:
        blob.append(0)
    doc["buffers"] = [{"byteLength": len(blob)}]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(text) + 8 + len(blob)))
        f.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
        f.write(struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))
