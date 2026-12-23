# Packs the crafts' vertex and index buffers for EXT_meshopt_compression (scripts/blender/craft.py), with the encoder that
# comes with this repository's packages: node reads the raw buffer, and writes every packed one after the other.
import json
import os
import subprocess

ENCODE = """
import { readFileSync, writeFileSync } from "node:fs";
import { MeshoptEncoder } from "meshoptimizer/encoder";
const [raw, out, list] = process.argv.slice(1);
await MeshoptEncoder.ready;
const data = readFileSync(raw), parts = JSON.parse(list).map(({ at, count, stride, mode }) =>
  MeshoptEncoder.encodeGltfBuffer(new Uint8Array(data.subarray(at, at + count * stride)), count, stride, mode, 0));
writeFileSync(out, Buffer.concat(parts));
console.log(JSON.stringify(parts.map((p) => p.length)));
"""


def pack(buffers, folder, root):
    """buffers: [(bytes, count, stride, mode)]; each one's packed bytes."""
    raw, out, at, listed = os.path.join(folder, "raw.bin"), os.path.join(folder, "packed.bin"), 0, []
    with open(raw, "wb") as f:
        for data, count, stride, mode in buffers:
            f.write(data)
            listed.append({"at": at, "count": count, "stride": stride, "mode": mode})
            at += len(data)
    done = subprocess.run(["node", "--input-type=module", "-e", ENCODE, raw, out, json.dumps(listed)], cwd=root, check=True, capture_output=True, text=True)
    sizes = json.loads(done.stdout)
    with open(out, "rb") as f:
        return [f.read(n) for n in sizes]
