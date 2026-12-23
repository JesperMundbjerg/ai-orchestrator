// What grows in the office outside its garden (src/ui/world/garden/indoor.ts): the potted plants, the
// planters' greenery and the shadows they cast.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { indoors, LOW, mound, POT, sprout, type Planter, type Pot } from "../src/ui/world/garden/indoor.ts";
import { plantMesh, type Shape } from "../src/ui/world/garden/plantMesh.ts";
import { castShadows } from "../src/ui/world/garden/shade.ts";

const pots: Pot[] = Array.from({ length: 20 }, (_, i) => ({ pos: [i * 3.1 - 20, (i % 4) * 5 - 9], height: 1.1 + (i % 3) * 0.25 }));
const planters: Planter[] = Array.from({ length: 12 }, (_, i) => ({ pos: [i * 4 - 20, i % 2 ? -10.5 : 8.6], length: 4 + i, yaw: i % 2 ? 0 : Math.PI / 2, edge: 0.75 }));
const shape: Shape = { position: [0, 0, 0, 0.5, 1, 0, 0, 1, 0.5], normal: [0, 1, 0, 0, 1, 0, 0, 1, 0], uv: [0, 0, 1, 0, 0, 1], index: [0, 1, 2] };
const white = (): [number, number, number] => [1, 1, 1];

/** Each shape's size in the model, and its triangles. */
const model = (() => {
  const glb = readFileSync(new URL("../src/ui/world/models/garden.glb", import.meta.url));
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8"));
  return new Map<string, { min: number[]; max: number[]; triangles: number }>(json.nodes.map((n: { name: string; mesh: number }) => {
    const p = json.meshes[n.mesh].primitives[0], at = json.accessors[p.attributes.POSITION];
    return [n.name, { min: at.min, max: at.max, triangles: json.accessors[p.indices].count / 3 }];
  }));
})();

test("every pot stands where the office puts it with one plant of its height in its soil, the same every time, and more than one species", () => {
  const all = indoors(pots, []);
  assert.equal(all.length, pots.length * 2);
  pots.forEach((p, i) => {
    const [pot, plant] = [all[i * 2]!, all[i * 2 + 1]!];
    assert.match(pot.species, /^pot/);
    assert.deepEqual([pot.x, pot.z, plant.x, plant.z], [...p.pos, ...p.pos]);
    assert.deepEqual([plant.y, plant.height], [POT.soil, p.height]);
    const size = model.get(plant.species)!, reach = Math.max(size.max[0]!, size.max[2]!, -size.min[0]!, -size.min[2]!) * plant.width;
    assert.ok(reach < 0.5, `${plant.species} reaches ${reach.toFixed(2)} m`);
  });
  assert.ok(new Set(all.map((g) => g.species)).size >= 6);
  assert.deepEqual(indoors(pots, []), all);
});

test("a planter is full from end to end, stays within its length and low enough to see every team over", () => {
  for (const planter of planters) {
    const all = indoors([], [planter]), kinds = new Set(all.map((g) => g.species));
    assert.ok(kinds.has("bed"));
    const along = (g: { x: number; z: number }) => (g.x - planter.pos[0]) * Math.cos(planter.yaw) - (g.z - planter.pos[1]) * Math.sin(planter.yaw);
    for (const g of all) {
      const size = model.get(g.species)!;
      assert.ok(Math.abs(along(g)) <= planter.length / 2, g.species);
      assert.ok(g.y + size.max[1]! * g.height <= planter.edge + LOW + 1e-6, `${g.species} up to ${(g.y + size.max[1]! * g.height).toFixed(2)}`);
    }
    const beds = all.filter((g) => g.species === "bed").map(along).sort((a, b) => a - b);
    beds.forEach((at, i) => assert.ok(at - (beds[i - 1] ?? -planter.length / 2 - 0.25) <= 0.6 + 1e-6, "no gap in the soil"));
  }
  const all = indoors([], planters);
  for (const s of ["hedge", "fern", "fescue", "ivy"]) assert.ok(all.some((g) => g.species === s), s);
  const metres = planters.reduce((n, p) => n + p.length, 0);
  const triangles = all.reduce((n, g) => n + model.get(g.species)!.triangles, 0);
  assert.ok(triangles / metres < 320, `${Math.round(triangles / metres)} triangles a metre`);
});

test("nothing indoors sways, and only the simple shapes behind the plants cast shadows", () => {
  const all = indoors(pots, planters), m = plantMesh(all, new Map([...model.keys()].map((k) => [k, shape])), white);
  for (let v = 3; v < m.dye.length; v += 4) assert.equal(m.dye[v], 0);
  const cast = castShadows(m, pots.map((p) => ({ pos: p.pos, foot: 0.2, crown: 0.3, from: 0.8, to: 1.6 })));
  assert.equal(cast.seen, m.index.length);
  assert.deepEqual(cast.index.subarray(0, cast.seen), m.index);
  assert.ok((cast.index.length - cast.seen) / 3 / pots.length < 90);
  for (let i = cast.seen; i < cast.index.length; i++) assert.ok(cast.index[i]! >= m.position.length / 3 && cast.index[i]! < cast.position.length / 3);
  assert.equal(castShadows(m, []).position, m.position, "without casters nothing is copied");
});

test("the credits' seedling keeps its stages: a stem to its height, its leaves in pairs, a flower instead of its tip only when unlimited, a bare stub when dry", () => {
  const colours = { leaf: "#111111", stem: "#222222", bloom: "#333333" };
  const count = (all: ReturnType<typeof sprout>, s: string) => all.filter((g) => g.species === s).length;
  const full = sprout({ height: 0.6, leaves: 6, bloom: true, dry: false, colours });
  assert.deepEqual(["sproutstem", "sproutleaf", "sprouttip", "sproutbloom"].map((s) => count(full, s)), [1, 6, 0, 1]);
  assert.equal(full.find((g) => g.species === "sproutstem")!.height, 0.6);
  assert.deepEqual([...new Set(full.filter((g) => g.species === "sproutleaf").map((g) => Math.round(g.y * 1000)))], [210, 375, 540]);
  const dry = sprout({ height: 0.6, leaves: 0, bloom: false, dry: true, colours });
  assert.deepEqual(dry.map((g) => [g.species, g.y, g.height]), [["sproutstem", 0, 0.36], ["sprouttip", 0.36, 1]]);
  for (const g of [...full, ...dry, ...mound("#444444")]) assert.ok(model.has(g.species), g.species);
  const leaf = model.get("sproutleaf")!;
  assert.ok(Math.abs(leaf.max[2]! - 0.13) < 0.01 && Math.abs(leaf.max[0]! - leaf.min[0]! - 0.07) < 0.005, "its leaves are as big as they were");
});
