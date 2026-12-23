// The flora model (scripts/blender/flora.py) and how the forest draws it (flora/forest.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BufferGeometry, BufferAttribute, Group, type WebGLRenderer, Matrix4, MeshBasicMaterial, Texture, Vector3 } from "three";
import { FOREST, Forest, LAST, shapesOf } from "../src/ui/world/flora/forest.ts";
import { GARDEN, rockStanding, treeStanding } from "../src/ui/world/flora/garden.ts";
import { SHADE_ROOM } from "../src/ui/world/flora/groundShade.ts";
import { BAND, STEP, Stand, drawnAt } from "../src/ui/world/flora/stand.ts";
import { OFF_PISTE, offPisteStanding } from "../src/ui/world/regions/mountain/offPisteFlora.ts";
import { OBSTACLE, OBSTACLES } from "../src/ui/world/regions/mountain/offPiste.ts";
import { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { HEADROOM, plantGarden, treesRound } from "../src/ui/world/planting.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { MAX_CHUNKS, generate, ground, wanted } from "../src/ui/world/wilds/land.ts";
import { FloraStore, type FloraModel } from "../src/ui/world/flora/model.ts";

const file = readFileSync(new URL("../src/ui/world/models/flora.glb", import.meta.url));
const length = file.readUInt32LE(12), doc = JSON.parse(file.toString("utf8", 20, 20 + length)), bin = file.subarray(28 + length);
interface Shape { fit: { crown: number; base: number; top: number; shade: number }; name: string; triangles: number; at: (i: number) => [number, number, number]; count: number }
const shapes = new Map<string, Shape>(doc.nodes.map((n: { name: string; mesh: number; scale: number[]; extras: Shape["fit"] }) => {
  const p = doc.meshes[n.mesh].primitives[0], a = doc.accessors[p.attributes.POSITION], v = doc.bufferViews[a.bufferView];
  const at = (i: number) => [0, 2, 4].map((o) => bin.readInt16LE(v.byteOffset + i * v.byteStride + o) * n.scale[0]!) as [number, number, number];
  return [n.name, { name: n.name, fit: n.extras, triangles: doc.accessors[p.indices].count / 3 - n.extras.shade, count: a.count, at }];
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

const model = (): FloraModel => ({ map: new Texture(), normalMap: new Texture(), shapes: new Map([...shapes.values()].map((s) => {
  const g = new BufferGeometry(); g.setAttribute("position", new BufferAttribute(new Float32Array(9), 3));
  g.userData = { ...s.fit, shade: s.fit.shade * 3, seen: s.triangles * 3 };
  return [s.name, g];
})) });
const land = (x: number, z: number) => ground(x, z, office);

test("every place in reach is drawn by the right versions, where the land has it, and the fixed buffers hold them all", () => {
  for (const [x, z] of [[-45, 60], [200, 40], [16, 300]] as const) {
    const places = wanted(x, z).flatMap((w) => generate(w.x, w.z, office).places), forest = new Forest(model(), new Group(), land);
    forest.plant(places);
    assert.equal(forest.look(x, 2, z), true);
    const key = (name: string, at: ArrayLike<number>) => [name, ...Array.from(at, (v) => Math.fround(v).toFixed(3))].join();
    const want = places.flatMap((p) => shapesOf(p.kind, p.x, p.z).filter((n) => drawnAt(FOREST.get(n)!, Math.hypot(p.x - x, p.y, p.z - z))).map((n) => key(n, [p.x, p.y, p.z])));
    const drawn = [...forest.stand.meshes].flatMap(([name, m]) => Array.from({ length: m.count }, (_, i) => key(name, m.instanceMatrix.array.slice(i * 16 + 12, i * 16 + 15))));
    assert.deepEqual(drawn.sort(), want.sort());
    assert.ok(want.length > 100);
    assert.ok(forest.shade.mesh.count > 5 && forest.shade.mesh.count < SHADE_ROOM);
    forest.dispose();
  }
});

test("a still eye writes nothing, and so does one that has hardly moved", () => {
  const forest = new Forest(model(), new Group(), land);
  forest.plant(generate(2, 2, office).places);
  assert.equal(forest.look(70, 2, 70), true);
  assert.equal(forest.look(70, 2, 70), false);
  assert.equal(forest.look(70 + STEP * 0.9, 2, 70), false);
  assert.equal(forest.look(70 + STEP, 2, 70), true);
  forest.dispose();
});

test("one version hands over to the next at the same distance, both drawn through the change, and no tree outlasts the ground under it", () => {
  for (const casts of [FOREST, GARDEN]) for (const name of ["pine_a_near", "oak_a_near", "rock_a_near"]) {
    const near = casts.get(name)!, mid = casts.get(`${name.split("_")[0]}_mid`)!;
    assert.equal(near.to, mid.from);
    for (let d = near.to - BAND / 2; d <= near.to + BAND / 2; d += 0.5) assert.ok(drawnAt(near, d) && drawnAt(mid, d), `${name} at ${d}`);
  }
  assert.equal(FOREST.get("oak_mid")!.to, FOREST.get("oak_far")!.from);
  assert.ok(!drawnAt(FOREST.get("oak_far")!, LAST + BAND / 2 + STEP));
  assert.ok(FOREST.get("oak_far")!.room >= MAX_CHUNKS * 16);
});

test("the garden's trees and rocks come out as planned: their height, their crown, their lowest leaves, their foot in the ground", () => {
  const plan = planBuilding([], [], []), m = model(), garden = plantGarden(plan.garden), at = new Vector3(), matrix = new Matrix4();
  const outside = treesRound(plan.outline);
  assert.ok(garden.trees.length > 5 && outside.length > 5);
  for (const t of [...garden.trees, ...outside]) {
    const standing = treeStanding(m, t), s = shapes.get(standing.shapes[0]!)!;
    matrix.fromArray([...standing.matrix as number[]]);
    let low = Infinity, top = -Infinity;
    for (let i = 0; i < s.count; i++) { at.set(...s.at(i)).applyMatrix4(matrix); low = Math.min(low, at.y); top = Math.max(top, at.y); }
    assert.ok(low <= 0, `${t.kind}: its trunk reaches the ground (${low.toFixed(2)})`);
    assert.ok(Math.abs(top - t.height) < 0.1, `${t.kind}: ${top.toFixed(2)} for ${t.height.toFixed(2)} m`);
    const leaves = standing.matrix[13]! + s.fit.base * standing.matrix[5]!;
    if (t.base >= HEADROOM) assert.ok(leaves >= HEADROOM, `${t.kind}: leaves at ${leaves.toFixed(2)}, over people's heads`);
  }
  for (const r of garden.rocks) assert.ok(rockStanding(m, r).matrix[5]! > 0);
  const stand = new Stand(m, new Group(), new MeshBasicMaterial(), GARDEN, true);
  stand.plant([...garden.trees, ...outside].map((t) => treeStanding(m, t)));
  assert.equal(stand.look(0, 2, 0), true);
  stand.dispose();
});

test("the off-piste's trees and rocks are as wide as what the eagle meets of them, stand in the snow, and all have room", () => {
  const m = model(), area = new SkiArea(office), all = offPisteStanding(m, area, 0, 0), solid = OBSTACLES.filter((o) => o.kind !== OBSTACLE.stump);
  assert.equal(all.length, solid.length);
  all.forEach((t, i) => {
    const o = solid[i]!, wide = Math.hypot(t.matrix[0]!, t.matrix[2]!), { crown, top } = shapes.get(t.shapes[0]!)!.fit;
    assert.ok(Math.hypot(t.x - o.x, t.z - o.z) < 1e-9 && Math.abs(crown * wide - o.r) < 0.02, `${t.shapes[0]} ${i}: ${(crown * wide).toFixed(2)} m wide, met at ${o.r.toFixed(2)} m`);
    assert.ok(t.y <= area.groundAt(o.x, o.z) + 0.3 && t.y > area.groundAt(o.x, o.z) - 1.5, `${i} stands in the snow`);
    if (o.kind === OBSTACLE.pine) assert.ok(top * t.matrix[5]! > 2.4 && top * t.matrix[5]! < 4.9, "a young spruce");
  });
  // From any eye over it, near the snow, every one is drawn by some version and none is left out for room.
  for (const a of solid) for (const [dx, dz] of [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6]] as const) {
    const eye = [a.x + dx, area.groundAt(a.x, a.z) + 2, a.z + dz] as const, used = new Map<string, number>();
    for (const t of all) {
      const d = Math.hypot(t.x - eye[0], t.y + 2 - eye[1], t.z - eye[2]), by = t.shapes.filter((s) => drawnAt(OFF_PISTE.get(s)!, d));
      assert.ok(by.length, `drawn at ${d.toFixed(0)} m`);
      for (const s of by) used.set(s, (used.get(s) ?? 0) + 1);
    }
    for (const [s, n] of used) assert.ok(n <= OFF_PISTE.get(s)!.room, `${s}: ${n}`);
  }
});

test("the flora's images are read once for the garden and the forest together, let go once up, and read again for another renderer or after the GPU's memory is lost", async () => {
  class Bitmap { closed = false; close() { this.closed = true; } }
  const real = globalThis.ImageBitmap;
  (globalThis as { ImageBitmap: unknown }).ImageBitmap = Bitmap;
  try {
    let reads = 0, broken = false;
    const read = async () => { reads++; if (broken) throw new Error("offline"); const m = model(); for (const t of [m.map, m.normalMap]) { t.image = new Bitmap(); t.needsUpdate = true; } return m; };
    const renderer = () => { const sent: boolean[] = []; return { sent, domElement: new EventTarget(), initTexture(t: Texture) { sent.push(!(t.image as Bitmap).closed); } }; };
    const as = (r: ReturnType<typeof renderer>) => r as unknown as WebGLRenderer;
    const settle = () => new Promise((r) => setTimeout(r, 5));
    const store = new FloraStore(read), first = renderer();
    await store.preload();
    const flora = store.now(as(first))!;
    assert.ok(flora, "drawn at once after the preload");
    const images = () => [flora.map, flora.normalMap].map((t) => (t.image as Bitmap).closed);
    assert.deepEqual(images(), [false, false]);
    assert.deepEqual(await Promise.all([store.load(as(first)), store.load(as(first))]), [flora, flora]);
    assert.deepEqual([reads, first.sent, images()], [1, [true, true], [true, true]]);
    assert.equal(store.now(as(first)), flora);
    // The office opened again: nothing to draw until the images are back, in the same textures.
    const second = renderer();
    assert.equal(store.now(as(second)), null);
    assert.equal(await store.load(as(second)), flora);
    assert.deepEqual([reads, second.sent, images()], [2, [true, true], [true, true]]);
    // The GPU's memory lost: the old renderer no longer matters, the one in use reads them again.
    first.domElement.dispatchEvent(new Event("webglcontextrestored")); await settle();
    assert.equal(reads, 2);
    second.domElement.dispatchEvent(new Event("webglcontextrestored"));
    assert.equal(flora.map.version, 0, "nothing to upload until then");
    await settle();
    assert.deepEqual([reads, second.sent.length, images()], [3, 4, [true, true]]);
    assert.ok(flora.map.version > 0);
    // Not to be had: said, and the office goes without.
    broken = true;
    const third = renderer(), say = console.error; console.error = () => {};
    try { assert.equal(await store.load(as(third)), null); } finally { console.error = say; }
    assert.ok(store.lacks(as(third)) && !store.lacks(as(second)));
  } finally { globalThis.ImageBitmap = real; }
});
