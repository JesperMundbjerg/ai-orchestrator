// The flora model (scripts/blender/flora.py) and how the forest draws it (flora/forest.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Box3, Frustum, PerspectiveCamera, BufferGeometry, BufferAttribute, Group, type WebGLRenderer, Matrix4, MeshBasicMaterial, Texture, Vector3 } from "three";
import { FOREST, Forest, LAST, shapeOf, snowOn } from "../src/ui/world/flora/forest.ts";
import { GARDEN, rockStanding, treeStanding } from "../src/ui/world/flora/garden.ts";
import { SHADE_ROOM } from "../src/ui/world/flora/groundShade.ts";
import { STEP, Stand, THIN, TURN, drawnAt, lightAt, viewOf } from "../src/ui/world/flora/stand.ts";
import { OFF_PISTE, offPisteStanding } from "../src/ui/world/regions/mountain/offPisteFlora.ts";
import { OBSTACLE, OBSTACLES } from "../src/ui/world/regions/mountain/offPiste.ts";
import { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { HEADROOM, plantGarden, treesRound } from "../src/ui/world/planting.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { generate, ground, wanted } from "../src/ui/world/wilds/land.ts";
import { FloraStore, type FloraModel } from "../src/ui/world/flora/model.ts";

const file = readFileSync(new URL("../src/ui/world/models/flora.glb", import.meta.url));
const length = file.readUInt32LE(12), doc = JSON.parse(file.toString("utf8", 20, 20 + length)), bin = file.subarray(28 + length);
interface Shape { fit: { crown: number; base: number; top: number; shade: number; light: number; grow: number; reach: number }; name: string; triangles: number; at: (i: number) => [number, number, number]; count: number; pivot: (i: number) => [number, number, number, number]; index: (i: number) => number }
const shapes = new Map<string, Shape>(doc.nodes.map((n: { name: string; mesh: number; scale: number[]; extras: Shape["fit"] }) => {
  const p = doc.meshes[n.mesh].primitives[0], a = doc.accessors[p.attributes.POSITION], v = doc.bufferViews[a.bufferView];
  const at = (i: number) => [0, 2, 4].map((o) => bin.readInt16LE(v.byteOffset + i * v.byteStride + o) * n.scale[0]!) as [number, number, number];
  const c = doc.accessors[p.attributes._PIVOT], w = doc.bufferViews[c.bufferView], ids = doc.bufferViews[doc.accessors[p.indices].bufferView];
  const pivot = (i: number) => [0, 2, 4, 6].map((o) => (bin.readInt16LE(w.byteOffset + i * w.byteStride + o) / 32767) * (o < 6 ? n.extras.reach : 1)) as [number, number, number, number];
  return [n.name, { name: n.name, fit: n.extras, triangles: doc.accessors[p.indices].count / 3 - n.extras.shade - n.extras.light, count: a.count, at, pivot, index: (i: number) => bin.readUInt16LE(ids.byteOffset + i * 2) }];
}));
const office = { minX: -30, maxX: 30, minZ: -30, maxZ: 30 };

test("the model stays in its budget: under 1 MB, one material, two textures", () => {
  assert.ok(file.length < 1_000_000, `${file.length} bytes`);
  assert.equal(doc.materials.length, 1); assert.equal(doc.images.length, 2);
  for (const s of shapes.values()) {
    assert.ok(s.triangles <= 1500 && s.fit.light <= 500, `${s.name}: ${s.triangles} triangles, ${s.fit.light} from afar`);
  }
});

test("a pine has a bough's tip at every place a small bird may perch", () => {
  // avianWilds.ts: rims 1.7, 1.35 and 1 m out at 1.4, 2.45 and 3.5 m, seven corners each.
  for (const name of ["pine_a", "pine_b"]) {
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
  g.userData = { ...s.fit, shade: s.fit.shade * 3, seen: s.triangles * 3, light: s.fit.light ? new BufferAttribute(new Uint16Array((s.fit.light + s.fit.shade) * 3), 1) : null };
  g.setIndex(new BufferAttribute(new Uint16Array((s.triangles + s.fit.shade) * 3), 1));
  return [s.name, g];
})) });
const land = (x: number, z: number) => ground(x, z, office);

test("every place in reach is drawn once, where the land has it, and the fixed buffers hold them all", () => {
  for (const [x, z] of [[-45, 60], [200, 40], [16, 300]] as const) {
    const places = wanted(x, z).flatMap((w) => generate(w.x, w.z, office).places), forest = new Forest(model(), new Group(), land);
    forest.plant(places);
    assert.equal(forest.look(x, 2, z), true);
    const key = (name: string, at: ArrayLike<number>) => [name, ...Array.from(at, (v) => Math.fround(v).toFixed(3))].join();
    const want = places.filter((p) => drawnAt(FOREST.get(shapeOf(p.kind, p.x, p.z))!, Math.hypot(p.x - x, p.y, p.z - z))).map((p) => key(shapeOf(p.kind, p.x, p.z), [p.x, p.y, p.z]));
    const drawn = [...forest.stand.meshes, ...forest.stand.light].flatMap(([name, m]) => Array.from({ length: m.count }, (_, i) => key(name, m.instanceMatrix.array.slice(i * 16 + 12, i * 16 + 15))));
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

test("nothing in the picture is left out, however the eye moves and turns before the draws are chosen again", () => {
  const camera = new PerspectiveCamera(62, 1.6, 0.1, 400), forest = new Forest(model(), new Group(), land), [x, z] = [200, 40];
  const places = wanted(x, z).flatMap((w) => generate(w.x, w.z, office).places).filter((p) => p.kind !== "grass" && p.kind !== "shore");
  forest.plant(places);
  let drawn = 0, most = 0;
  for (const pitch of [0, -0.5, -1.4, 0.4]) for (let yaw = 0; yaw < 6.2; yaw += 0.7) {
    const aim = (dx: number, turn: number) => { camera.position.set(x + dx, 3, z); camera.rotation.set(pitch, yaw + turn, 0, "YXZ"); camera.updateMatrixWorld(); };
    aim(0, 0); forest.look(x, 3, z, viewOf(camera));
    const there = new Set([...forest.stand.draws].flatMap((m) => Array.from({ length: m.count }, (_, i) => [m.instanceMatrix.array[i * 16 + 12], m.instanceMatrix.array[i * 16 + 14]].join())));
    drawn += there.size; most += places.filter((p) => Math.hypot(p.x - x, p.y - 1, p.z - z) < LAST).length;
    for (const [dx, turn] of [[0, 0], [STEP * 0.99, TURN * 0.99], [-STEP * 0.99, -TURN * 0.99]] as const) {
      aim(dx, turn);
      assert.equal(forest.look(camera.position.x, 3, z, viewOf(camera)), false);
      const seen = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      for (const p of places) {
        const r = p.size * 2.5, box = new Box3(new Vector3(p.x - r, p.y, p.z - r), new Vector3(p.x + r, p.y + p.size * (p.kind === "rock" ? 1.2 : 6.3), p.z + r));
        if (Math.hypot(p.x - camera.position.x, p.y + 2 - 3, p.z - z) < LAST && seen.intersectsBox(box)) assert.ok(there.has([Math.fround(p.x), Math.fround(p.z)].join()), `${p.kind} at ${p.x.toFixed()}, ${p.z.toFixed()}`);
      }
    }
    forest.look(x + 50, 3, z, viewOf(camera));
  }
  assert.ok(drawn < most * 0.6, `${drawn} of ${most} drawn`);
  forest.dispose();
});

test("where the lighter draw of a tree takes over, it has exactly what is left of the whole one", () => {
  // material.ts's own sum, at THIN's end.
  for (const s of shapes.values()) {
    if (!s.fit.light) { assert.equal(s.fit.grow, 1, `${s.name} is drawn whole at every distance`); continue; }
    const at = (i: number) => { const p = s.at(i), [x, y, z, w] = s.pivot(i), size = w === 0 ? s.fit.grow : 0; return new Vector3(x + (p[0] - x) * size, y + (p[1] - y) * size, z + (p[2] - z) * size); };
    const area = (from: number, n: number) => { let sum = 0; for (let i = from; i < from + n; i++) { const [a, b, c] = [0, 1, 2].map((k) => at(s.index(i * 3 + k))) as [Vector3, Vector3, Vector3]; sum += b.sub(a).cross(c.sub(a)).length() / 2; } return sum; };
    const whole = area(0, s.triangles), light = area(s.triangles + s.fit.shade, s.fit.light);
    assert.ok(Math.abs(light / whole - 1) < 0.01, `${s.name}: ${light.toFixed(2)} of ${whole.toFixed(2)} m²`);
    for (let i = (s.triangles + s.fit.shade) * 3; i < (s.triangles + s.fit.shade + s.fit.light) * 3; i++) assert.equal(s.pivot(s.index(i))[3], 0, "only what stays");
  }
  // The eye goes at most STEP before the draws are chosen again.
  for (let d = 0; d < 200; d += 0.25) if (lightAt(d)) assert.ok(d - STEP >= THIN[1], `${d}`);
  const forest = new Forest(model(), new Group(), land), stand = forest.stand, at = (d: number) => [{ x: d, y: 0, z: 0, matrix: Array(16).fill(0), tint: [1, 1, 1] as const, shape: "oak_a" }];
  for (const [d, whole, light] of [[10, 1, 0], [THIN[1] + STEP - 0.5, 1, 0], [THIN[1] + STEP + 0.5, 0, 1], [LAST + STEP + 1, 0, 0]] as const) {
    stand.plant(at(d)); stand.look(0, 2, 0);
    assert.deepEqual([stand.meshes.get("oak_a")!.count, stand.light.get("oak_a")!.count], [whole, light], `${d} m`);
  }
  assert.ok(!stand.light.has("rock_a"), "a rock is the same all the way");
  forest.dispose();
});

test("everything outside comes in softly and before the ground under it ends, and the buffers have room for a full land", () => {
  for (const [name, c] of [...FOREST, ...GARDEN, ...OFF_PISTE]) assert.ok(c.to - c.whole >= 15, name);
  for (const c of FOREST.values()) assert.ok(c.to <= LAST);
});

test("the garden's trees and rocks come out as planned: their height, their crown, their lowest leaves, their foot in the ground", () => {
  const plan = planBuilding([], [], []), m = model(), garden = plantGarden(plan.garden), at = new Vector3(), matrix = new Matrix4();
  const outside = treesRound(plan.outline);
  assert.ok(garden.trees.length > 5 && outside.length > 5);
  for (const t of [...garden.trees, ...outside]) {
    const standing = treeStanding(m, t), s = shapes.get(standing.shape)!;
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
    const o = solid[i]!, wide = Math.hypot(t.matrix[0]!, t.matrix[2]!), { crown, top } = shapes.get(t.shape)!.fit;
    assert.ok(Math.hypot(t.x - o.x, t.z - o.z) < 1e-9 && Math.abs(crown * wide - o.r) < 0.02, `${t.shape} ${i}: ${(crown * wide).toFixed(2)} m wide, met at ${o.r.toFixed(2)} m`);
    assert.ok(t.y <= area.groundAt(o.x, o.z) + 0.3 && t.y > area.groundAt(o.x, o.z) - 1.5, `${i} stands in the snow`);
    assert.equal(t.snow, snowOn(o.x, t.y, o.z));
    if (o.kind === OBSTACLE.pine) assert.ok(top * t.matrix[5]! > 2.4 && top * t.matrix[5]! < 4.9, "a young spruce");
  });
  assert.ok(all.filter((t) => t.snow! > 0.9).length > all.length * 0.8, "snow lies on them");
  assert.equal(snowOn(70, 2, 60), 0, "and none in the forest by the lake");
  // From any eye over it, near the snow, every one is drawn by some version and none is left out for room.
  for (const a of solid) for (const [dx, dz] of [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6]] as const) {
    const eye = [a.x + dx, area.groundAt(a.x, a.z) + 2, a.z + dz] as const, used = new Map<string, number>();
    for (const t of all) {
      const d = Math.hypot(t.x - eye[0], t.y + 2 - eye[1], t.z - eye[2]), drawn = drawnAt(OFF_PISTE.get(t.shape)!, d);
      assert.ok(drawn, `drawn at ${d.toFixed(0)} m`);
      used.set(t.shape, (used.get(t.shape) ?? 0) + 1);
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
