import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { DESK_SIZE } from "../src/ui/world/spatial.ts";
import { CRAFTS, LEAD_CRAFTS, pieceModel, STAGES, stationModels, type Craft } from "../src/ui/world/crafts.ts";

// The crafts' models as the office gets them (scripts/blender/craft.py, docs/CRAFTS.md), read straight from the file.
const path = new URL("../src/ui/world/models/crafts.glb", import.meta.url);
const file = readFileSync(path);
const jsonLength = file.readUInt32LE(12);
const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString()) as {
  meshes: Array<{ extras: { models: Record<string, number[]>; reach: number }; primitives: Array<{ attributes: Record<string, number> }> }>;
  accessors: Array<{ bufferView: number }>; bufferViews: Array<{ byteOffset: number }>;
};
const { models, reach } = gltf.meshes[0]!.extras;
const positions = 28 + jsonLength + gltf.bufferViews[gltf.accessors[gltf.meshes[0]!.primitives[0]!.attributes.POSITION!]!.bufferView]!.byteOffset;

/** The corners [x, y, z] of a model, or of its simple version, in metres. */
function points(name: string, simple: boolean): Array<[number, number, number]> {
  const [first, count] = models[name]!.slice(simple ? 4 : 0);
  return Array.from({ length: count! }, (_, i) => [0, 2, 4].map((o) => (file.readInt16LE(positions + (first! + i) * 8 + o) / 32767) * reach) as [number, number, number]);
}

/** Each craft with its own models, as a crew member's station and, where a lead makes it, as theirs. */
const stations: Array<[Craft, boolean]> = CRAFTS.flatMap((c) => [false, ...(LEAD_CRAFTS.includes(c) ? [true] : [])].map((lead): [Craft, boolean] => [c, lead])).filter(([c, lead]) => models[stationModels(c, lead)[0]!.name]);

test("every modelled station has its models, and one for its piece at every stage, a new one each time", () => {
  assert.ok(stations.length);
  for (const [craft, lead] of stations) {
    for (const m of stationModels(craft, lead)) assert.ok(models[m.name], m.name);
    for (const seed of [0, 1, 2, 3]) for (let stage = 0; stage <= STAGES[craft]; stage++) {
      const piece = pieceModel(craft, lead, stage, seed);
      assert.ok(models[piece.name], piece.name);
      if (stage) assert.notDeepEqual(piece, pieceModel(craft, lead, stage - 1, seed), `${craft} at stage ${stage}`);
    }
  }
});

test("a modelled station and its piece at every stage stand inside the desk's footprint, on the floor and under the lamps, turning or not", () => {
  for (const [craft, lead] of stations) {
    const [w, d] = DESK_SIZE[lead ? "lead" : "console"];
    const pieces = Array.from({ length: STAGES[craft] + 1 }, (_, stage) => pieceModel(craft, lead, stage, 0));
    for (const m of [...stationModels(craft, lead), ...pieces]) for (const simple of [false, true]) for (const [x, y, z] of points(m.name, simple)) {
      const across = m.turns ? Math.hypot(x, z) : Math.abs(x), deep = m.turns ? Math.hypot(x, z) : Math.abs(z);
      assert.ok(across <= w / 2 + 1e-3 && deep <= d / 2 + 1e-3, `${m.name} sticks out at ${x.toFixed(3)},${z.toFixed(3)}`);
      assert.ok(y >= -0.03 && y <= 2, `${m.name} reaches ${y.toFixed(2)} m`);
    }
  }
});

test("the crafts keep to their budget: file, triangles near and far", () => {
  assert.ok(statSync(path).size <= 800_000, `${statSync(path).size} bytes`);
  const triangles = (name: string, simple: boolean) => models[name]![simple ? 7 : 3]! / 3;
  for (const [craft, lead] of stations) {
    const own = (simple: boolean) => stationModels(craft, lead).reduce((n, m) => n + triangles(m.name, simple), 0);
    assert.ok(own(false) <= 4000 && own(true) <= 1000, `${craft}: ${own(false)} and ${own(true)}`);
    for (let stage = 0; stage <= STAGES[craft]; stage++) {
      const { name } = pieceModel(craft, lead, stage, 0);
      assert.ok(triangles(name, false) <= 1700 && triangles(name, true) <= 450, `${name}: ${triangles(name, false)} and ${triangles(name, true)}`);
    }
  }
});
