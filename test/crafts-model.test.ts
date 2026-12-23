import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { DESK_SIZE } from "../src/ui/world/spatial.ts";
import { CRAFTS, LATHE, LEAD_CRAFTS, pieceModel, PICTURES, STAGES, stationModels, type Craft } from "../src/ui/world/crafts.ts";

// The crafts' models as the office gets them (scripts/blender/craft.py, docs/CRAFTS.md), read straight from the file.
const path = new URL("../src/ui/world/models/crafts.glb", import.meta.url);
const file = readFileSync(path);
const jsonLength = file.readUInt32LE(12);
const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString()) as {
  meshes: Array<{ extras: { models: Record<string, number[]>; reach: number }; primitives: Array<{ attributes: Record<string, number> }> }>;
  accessors: Array<{ bufferView: number }>; bufferViews: Array<{ extensions: { EXT_meshopt_compression: { byteOffset: number; byteLength: number; byteStride: number; count: number; mode: string } } }>;
};
const { models, reach } = gltf.meshes[0]!.extras;
const packed = gltf.bufferViews[gltf.accessors[gltf.meshes[0]!.primitives[0]!.attributes.POSITION!]!.bufferView]!.extensions.EXT_meshopt_compression;
await MeshoptDecoder.ready;
const unpacked = new Uint8Array(packed.count * packed.byteStride);
const start = 28 + jsonLength + packed.byteOffset;
MeshoptDecoder.decodeGltfBuffer(unpacked, packed.count, packed.byteStride, new Uint8Array(file.subarray(start, start + packed.byteLength)), packed.mode, "NONE");
const positions = new Int16Array(unpacked.buffer);

/** The corners [x, y, z] of a model, or of its simple version, in metres. */
function points(name: string, simple: boolean): Array<[number, number, number]> {
  const [first, count] = models[name]!.slice(simple ? 4 : 0);
  return Array.from({ length: count! }, (_, i) => [0, 1, 2].map((o) => (positions[(first! + i) * 4 + o]! / 32767) * reach) as [number, number, number]);
}

/** Each craft with its own models, as a crew member's station and, where a lead makes it, as theirs. */
const stations: Array<[Craft, boolean]> = CRAFTS.flatMap((c) => [false, ...(LEAD_CRAFTS.includes(c) ? [true] : [])].map((lead): [Craft, boolean] => [c, lead]));

/** Seeds that between them pick everything a craft makes. */
const SEEDS = PICTURES.map((_, i) => i);


test("every station has its models, and one for its piece at every stage, a new one each time", () => {
  assert.ok(stations.length);
  for (const [craft, lead] of stations) {
    for (const m of stationModels(craft, lead)) assert.ok(models[m.name], m.name);
    for (const seed of SEEDS) for (let stage = 0; stage <= STAGES[craft]; stage++) {
      const piece = pieceModel(craft, lead, stage, seed);
      assert.ok(models[piece.name], piece.name);
      if (stage) assert.notDeepEqual(piece, pieceModel(craft, lead, stage - 1, seed), `${craft} at stage ${stage}`);
    }
  }
});

test("the pictures lie on their sheet in the order the office knows them by, each with its style and canvas", () => {
  const script = readFileSync(new URL("../scripts/blender/craft_pictures.py", import.meta.url), "utf8");
  const listed = [...script.slice(script.indexOf("\nPICTURES = [")).matchAll(/\("([^"]+)", \w+, "(\w+)", "(\w+)"\)/g)].map(([, name, style, shape]) => ({ name, style, shape }));
  assert.deepEqual(listed, PICTURES);
});

test("every tool a maker holds is there", () => {
  for (const name of ["saw", "hammer", "brush", "mallet", "gouge"]) assert.ok(models[`tool-${name}`]![3]! > 0, name);
});

test("a modelled station and its piece at every stage stand inside the desk's footprint, on the floor and under the lamps, turning or not", () => {
  for (const [craft, lead] of stations) {
    const [w, d] = DESK_SIZE[lead ? "lead" : "console"];
    const pieces = SEEDS.flatMap((seed) => Array.from({ length: STAGES[craft] + 1 }, (_, stage) => pieceModel(craft, lead, stage, seed)));
    for (const m of [...stationModels(craft, lead), ...pieces]) for (const simple of [false, true]) for (const [x, y, z] of points(m.name, simple)) {
      const round = m.turns === "lathe" ? Math.hypot(y - LATHE.y, z - LATHE.z) : Math.hypot(x, z);
      const across = m.turns === "wheel" ? round : Math.abs(x), deep = m.turns === "lathe" ? LATHE.z + round : m.turns ? round : Math.abs(z);
      if (m.turns === "lathe") assert.ok(round < LATHE.y - 0.88, `${m.name} would strike the bed, ${round.toFixed(3)} from its line`);
      assert.ok(across <= w / 2 + 1e-3 && deep <= d / 2 + 1e-3, `${m.name} sticks out at ${x.toFixed(3)},${z.toFixed(3)}`);
      assert.ok(y >= -0.03 && y <= 2, `${m.name} reaches ${y.toFixed(2)} m`);
    }
  }
});

/** The models and their three images, the painters' sixteen pictures among them. */
const FILE = 1_000_000;

test("the crafts keep to their budget: file, triangles near and far", () => {
  assert.ok(statSync(path).size <= FILE, `${statSync(path).size} bytes`);
  const triangles = (name: string, simple: boolean) => models[name]![simple ? 7 : 3]! / 3;
  for (const [craft, lead] of stations) {
    const own = (simple: boolean) => stationModels(craft, lead).reduce((n, m) => n + triangles(m.name, simple), 0);
    assert.ok(own(false) <= 4000 && own(true) <= 1000, `${craft}: ${own(false)} and ${own(true)}`);
    for (const seed of SEEDS) for (let stage = 0; stage <= STAGES[craft]; stage++) {
      const { name } = pieceModel(craft, lead, stage, seed);
      assert.ok(triangles(name, false) <= 1700 && triangles(name, true) <= 450, `${name}: ${triangles(name, false)} and ${triangles(name, true)}`);
    }
  }
});
