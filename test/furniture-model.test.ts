import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { MODELS, type Model } from "../src/ui/world/furniture/placed.ts";

// The furniture as the office gets it (scripts/blender/furniture.py, docs/FURNITURE.md), read straight from the file.
const path = new URL("../src/ui/world/models/furniture.glb", import.meta.url);
const file = readFileSync(path);
const jsonLength = file.readUInt32LE(12);
const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString()) as {
  meshes: Array<{ extras: { models: Record<string, number[]>; reach: number; layers: Array<{ name: string }> }; primitives: Array<{ attributes: Record<string, number> }> }>;
  accessors: Array<{ bufferView: number }>; bufferViews: Array<{ extensions: { EXT_meshopt_compression: { byteOffset: number; byteLength: number; byteStride: number; count: number; mode: string } } }>;
};
const { models, reach } = gltf.meshes[0]!.extras;
const packed = gltf.bufferViews[gltf.accessors[gltf.meshes[0]!.primitives[0]!.attributes.POSITION!]!.bufferView]!.extensions.EXT_meshopt_compression;
await MeshoptDecoder.ready;
const unpacked = new Uint8Array(packed.count * packed.byteStride);
const start = 28 + jsonLength + packed.byteOffset;
MeshoptDecoder.decodeGltfBuffer(unpacked, packed.count, packed.byteStride, new Uint8Array(file.subarray(start, start + packed.byteLength)), packed.mode, "NONE");
const positions = new Int16Array(unpacked.buffer);

function points(name: Model): Array<[number, number, number]> {
  const [first, count] = models[name]!;
  return Array.from({ length: count! }, (_, i) => [0, 1, 2].map((o) => (positions[(first! + i) * 4 + o]! / 32767) * reach) as [number, number, number]);
}

test("the file holds every piece the office places, and nothing else", () => {
  assert.deepEqual(Object.keys(models).sort(), [...MODELS].sort());
});

test("the file stays under 4 MB, and each piece and its shadow within their triangles", () => {
  assert.ok(statSync(path).size < 4_000_000, `${statSync(path).size} bytes`);
  for (const name of MODELS) {
    const [, , , seen, , , , cast] = models[name]!;
    assert.ok(seen! / 3 < 12_000, `${name}: ${seen! / 3}`);
    assert.ok(cast! / 3 <= 1_000, `${name} casts ${cast! / 3}`);
  }
});

test("every piece stands on the floor, and the couches keep to the places the plan gives them", () => {
  for (const name of MODELS) assert.ok(Math.abs(Math.min(...points(name).map((p) => p[1]))) < 0.01, name);
  for (const [name, width] of [["couch-boucle", 2.4], ["couch-leather", 2.4], ["couch-oak", 2], ["couch-velvet", 2]] as const) {
    const all = points(name);
    assert.ok(Math.max(...all.map(([x]) => Math.abs(x))) < width / 2 + 0.07, `${name} is too wide`);
    assert.ok(Math.max(...all.map(([, , z]) => Math.abs(z))) < 0.46, `${name} is too deep`);
  }
});

test("whoever sits down has a seat under them and nothing in their back", () => {
  // Hips at 0.47 m, back 0.15 m behind the place (Avatar.tsx); 0.55 and 0.5 to the side are the lounge's and the nooks' places.
  const seats: Array<[Model, number[]]> = [["couch-boucle", [-0.55, 0.55]], ["couch-leather", [-0.55, 0.55]], ["couch-oak", [-0.5, 0.5]], ["couch-velvet", [-0.5, 0.5]], ["chair-task", [0]], ["chair-shell", [0]]];
  for (const [name, places] of seats) for (const at of places) {
    const near = points(name).filter(([x, , z]) => Math.abs(x - at) < 0.13 && Math.abs(z - 0.05) < 0.14);
    const top = Math.max(...near.map((p) => p[1]));
    assert.ok(top > 0.4 && top < 0.52, `${name}'s seat at ${at} is ${top.toFixed(3)} m up`);
    const inTheWay = points(name).filter(([x, y, z]) => Math.abs(x - at) < 0.15 && y > 0.6 && y < 1.1 && z > -0.13);
    assert.equal(inTheWay.length, 0, `${name}: something is where the back of someone at ${at} is`);
  }
});
