# Makes the fishing things' model small to load: after Blender has written it, its numbers are rounded to
# what can be seen (an eighth of a millimetre, a degree) and packed for EXT_meshopt_compression by
# craft_pack.py. The shapes, pictures and names stay as they are. Packing a packed file changes nothing.
import json
import os
import struct
import tempfile

import numpy as np

import craft_pack

KINDS = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
USED = ["EXT_meshopt_compression", "KHR_mesh_quantization"]


def small(name, a):
    """An attribute in fewer bits: (rows as the file holds them, component type, width, normalized)."""
    if name == "POSITION":
        return np.round(a * 8192).astype("<f4") / np.float32(8192), 5126, 3, False
    if name == "NORMAL":
        out = np.zeros((len(a), 4), "i1")
        out[:, :3] = np.round(np.clip(a, -1, 1) * 127)
        return out, 5120, 3, True
    if name == "TEXCOORD_0" and a.min() >= 0 and a.max() <= 1:
        return np.round(a * 65535).astype("<u2"), 5123, 2, True
    if name == "WEIGHTS_0":
        w = np.round(a * 255).astype(int)
        w[np.arange(len(w)), w.argmax(axis=1)] += 255 - w.sum(axis=1)
        return w.astype("u1"), 5121, 4, True
    return a, None, a.shape[1], None


def pack(path, root):
    with open(path, "rb") as f:
        data = f.read()
    n = struct.unpack_from("<I", data, 12)[0]
    g, body = json.loads(data[20:20 + n]), data[28 + n:]
    if USED[0] in g.get("extensionsUsed", []):
        return
    views, accessors = g["bufferViews"], g["accessors"]

    def read(i):
        a = accessors[i]
        view, kind, w = views[a["bufferView"]], np.dtype(KINDS[a["componentType"]]), WIDTH[a["type"]]
        assert view.get("byteStride", kind.itemsize * w) == kind.itemsize * w
        return np.frombuffer(body, kind, a["count"] * w, view.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, w)

    todo = {}
    for m in g["meshes"]:
        for p in m["primitives"]:
            todo[p["indices"]] = "index"
            todo.update({a: name for name, a in p["attributes"].items()})
    order, buffers = sorted(todo), []
    for i in order:
        a = accessors[i]
        if todo[i] == "index":
            rows = read(i)
            buffers.append((rows.tobytes(), len(rows), rows.itemsize, "TRIANGLES"))
            continue
        rows, kind, width, normalized = small(todo[i], read(i))
        if kind:
            a.update(componentType=kind)
            a.pop("normalized", None)
            a.update({"normalized": True} if normalized else {})
        if todo[i] == "POSITION":
            a.update(min=[float(x) for x in rows.min(0)], max=[float(x) for x in rows.max(0)])
        buffers.append((rows.tobytes(), len(rows), rows.itemsize * rows.shape[1], "ATTRIBUTES"))
    with tempfile.TemporaryDirectory() as folder:
        packed = craft_pack.pack(buffers, folder, root)

    # The file again: what is packed in views of its own, and everything else as it was.
    blob, fresh, whole = bytearray(), [], 0

    def view(raw, **more):
        while len(blob) % 4:
            blob.append(0)
        fresh.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(raw), **more})
        blob.extend(raw)
        return len(fresh) - 1

    moved = {}
    def keep(i):
        if i not in moved:
            v = views[i]
            moved[i] = view(body[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]])
        return moved[i]

    for i, a in enumerate(accessors):
        if i not in todo:
            a["bufferView"] = keep(a["bufferView"])
    for im in g["images"]:
        im["bufferView"] = keep(im["bufferView"])
    for i, (raw, count, stride, mode), out in zip(order, buffers, packed):
        v = view(out)
        index = mode == "TRIANGLES"
        source = {"buffer": 0, "byteOffset": fresh[v]["byteOffset"], "byteLength": len(out), "byteStride": stride, "count": count, "mode": mode}
        fresh[v] = {"buffer": 1, "byteOffset": whole, "byteLength": count * stride, "target": 34963 if index else 34962, "extensions": {USED[0]: source}, **({} if index else {"byteStride": stride})}
        whole += -(-count * stride // 4) * 4
        accessors[i]["bufferView"] = v
        accessors[i].pop("byteOffset", None)
    while len(blob) % 4:
        blob.append(0)
    g["bufferViews"] = fresh
    g["buffers"] = [{"byteLength": len(blob)}, {"byteLength": whole, "extensions": {USED[0]: {"fallback": True}}}]
    for key in ("extensionsUsed", "extensionsRequired"):
        g[key] = sorted({*g.get(key, []), *USED})
    text = json.dumps(g, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + blob)
    print(f"fishing: packed to {os.path.getsize(path) // 1024} KB")
