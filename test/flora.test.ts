// The flora model (scripts/blender/flora.py) and how the forest draws it (flora/forest.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BufferGeometry, BufferAttribute, Group, Texture } from "three";
import { Forest, LAST, REACH, ROOM, STEP, levelAt, shapeOf } from "../src/ui/world/flora/forest.ts";
import { MAX_CHUNKS, generate, wanted } from "../src/ui/world/wilds/land.ts";
import type { FloraModel } from "../src/ui/world/flora/model.ts";

const file = readFileSync(new URL("../src/ui/world/models/flora.glb", import.meta.url));
const length = file.readUInt32LE(12), doc = JSON.parse(file.toString("utf8", 20, 20 + length)), bin = file.subarray(28 + length);
interface Shape { name: string; triangles: number; at: (i: number) => [number, number, number]; count: number }
const shapes = new Map<string, Shape>(doc.nodes.map((n: { name: string; mesh: number; scale: number[] }) => {
  const p = doc.meshes[n.mesh].primitives[0], a = doc.accessors[p.attributes.POSITION], v = doc.bufferViews[a.bufferView];
  const at = (i: number) => [0, 2, 4].map((o) => bin.readInt16LE(v.byteOffset + i * v.byteStride + o) * n.scale[0]!) as [number, number, number];
  return [n.name, { name: n.name, triangles: doc.accessors[p.indices].count / 3, count: a.count, at }];
}));
const office = { minX: -30, maxX: 30, minZ: -30, maxZ: 30 };

test("the model stays in its budget: under 1 MB, one material, two textures", () => {
  assert.ok(file.length < 1_000_000, `${file.length} bytes`);
  assert.equal(doc.materials.length, 1); assert.equal(doc.images.length, 2);
  for (const s of shapes.values()) {
    const most = s.name.endsWith("near") ? 2500 : s.name.endsWith("mid") ? 300 : 8;
    assert.ok(s.triangles <= most, `${s.name}: ${s.triangles} triangles`);
  }
});

test("a pine has a bough's tip at every place a small bird may perch", () => {
  // avianWilds.ts: rims 1.7, 1.35 and 1 m out at 1.4, 2.45 and 3.5 m, seven corners each.
  for (const name of ["pine_a_near", "pine_b_near"]) {
    const s = shapes.get(name)!, points = Array.from({ length: s.count }, (_, i) => s.at(i));
    for (let tier = 0; tier < 3; tier++) for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2, r = 1.7 - tier * 0.35, tip = [Math.sin(a) * r, 1.4 + tier * 1.05, Math.cos(a) * r];
      const gap = Math.min(...points.map((p) => Math.hypot(p[0] - tip[0]!, p[1] - tip[1]!, p[2] - tip[2]!)));
      assert.ok(gap < 0.01, `${name}: tier ${tier} tip ${k} is ${gap.toFixed(3)} m off`);
    }
  }
});

const model = (): FloraModel => ({ map: new Texture(), normalMap: new Texture(), shapes: new Map([...shapes.keys()].map((name) => {
  const g = new BufferGeometry(); g.setAttribute("position", new BufferAttribute(new Float32Array(9), 3)); return [name, g];
})) });

test("every tree and rock in reach is drawn once, where the land has it, and the fixed buffers hold them all", () => {
  for (const [x, z] of [[-45, 60], [200, 40], [16, 300]] as const) {
    const places = wanted(x, z).flatMap((w) => generate(w.x, w.z, office).places), forest = new Forest(model(), new Group());
    forest.plant(places);
    assert.equal(forest.look(x, 2, z), true);
    const want = places.filter((p) => (p.kind === "pine" || p.kind === "oak" || p.kind === "rock") && levelAt(p.kind, Math.hypot(p.x - x, p.y, p.z - z)));
    const key = (a: number, b: number, c: number) => [a, b, c].map((v) => Math.fround(v).toFixed(3)).join();
    const drawn = [...forest.meshes.values()].flatMap((m) => Array.from({ length: m.count }, (_, i) => key(...(m.instanceMatrix.array.slice(i * 16 + 12, i * 16 + 15) as unknown as [number, number, number]))));
    assert.deepEqual(drawn.sort(), want.map((p) => key(p.x, p.y, p.z)).sort());
    assert.ok(want.length > 50);
    forest.dispose();
  }
});

test("a still eye writes nothing, and so does one that has hardly moved", () => {
  const forest = new Forest(model(), new Group());
  forest.plant(generate(2, 2, office).places);
  assert.equal(forest.look(70, 2, 70), true);
  assert.equal(forest.look(70, 2, 70), false);
  assert.equal(forest.look(70 + STEP * 0.9, 2, 70), false);
  assert.equal(forest.look(70 + STEP, 2, 70), true);
  forest.dispose();
});

test("the version goes near, mid, far, none with distance, and a spot keeps its shape", () => {
  assert.deepEqual([0, REACH.oak[0], REACH.oak[1], LAST + 1].map((d) => levelAt("oak", d)), ["near", "mid", "far", null]);
  assert.equal(levelAt("rock", REACH.rock[1]), null);
  assert.equal(shapeOf("pine", "near", 12.5, 40), shapeOf("pine", "near", 12.5, 40));
  assert.ok(ROOM.far >= MAX_CHUNKS * 16);
});
