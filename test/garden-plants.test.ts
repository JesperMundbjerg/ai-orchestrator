// The garden's low plants (src/ui/world/garden/): which species grow, and the one mesh they become.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planBuilding } from "../src/ui/world/building.ts";
import { plantMesh, type Shape } from "../src/ui/world/garden/plantMesh.ts";
import { growing, speciesOf } from "../src/ui/world/garden/species.ts";
import { plantGarden } from "../src/ui/world/planting.ts";

const planting = plantGarden(planBuilding([], [], []).garden);
const plants = growing(planting.plants, planting.lilies);
/** A leaning triangle a unit tall, standing in for every species. */
const shape: Shape = { position: [0, 0, 0, 0.5, 1, 0, 0, 1, 0.5], normal: [0, 1, 0, 0, 1, 0, 0, 1, 0], uv: [0, 0, 1, 0, 0, 1], index: [0, 1, 2] };
const shapes = new Map(plants.map((p) => [p.species as string, shape]));
const white = (): [number, number, number] => [1, 0.5, 0];

test("every plant and lily pad grows where and as big as the planting says, the same every time", () => {
  assert.equal(plants.length, planting.plants.length + planting.lilies.length);
  planting.plants.forEach((p, i) => {
    const g = plants[i]!;
    assert.deepEqual([g.x, g.z, g.width, g.height], [...p.pos, 2 * p.radius, p.height]);
  });
  planting.lilies.forEach((l, i) => assert.deepEqual([plants[planting.plants.length + i]!.x, plants[planting.plants.length + i]!.z], l.pos));
  assert.deepEqual(growing(planting.plants, planting.lilies), plants);
});

test("greens calm the beds: about a third of the shrubs are hydrangeas, and every kind of plant has its species", () => {
  const many = Array.from({ length: 3000 }, (_, i) => ({ ...planting.plants[0]!, kind: "shrub" as const, seed: (i + 0.5) / 3000 }));
  const share = many.filter((p) => speciesOf(p) === "hydrangea").length / many.length;
  assert.ok(share > 0.28 && share < 0.4, `${share}`);
  const kinds = new Set(plants.map((p) => p.species));
  for (const s of ["fern", "hydrangea", "boxwood", "coneflower", "lavender", "poppy", "daisy", "feathergrass", "fescue", "bulrush", "thyme", "clover", "lily"]) assert.ok(kinds.has(s as never), s);
});

test("the garden's model has a shape for every species", () => {
  const glb = readFileSync(new URL("../src/ui/world/models/garden.glb", import.meta.url));
  const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as { nodes: Array<{ name: string }>; images: unknown[] };
  const names = new Set(json.nodes.map((n) => n.name));
  for (const p of plants) assert.ok(names.has(p.species), p.species);
  assert.equal(json.images.length, 2, "one colour map and one normal map for the whole garden");
});

test("all of them are one mesh, each corner inside its own plant and carrying its foot and colour", () => {
  const m = plantMesh(plants, shapes, white);
  assert.equal(m.position.length, plants.length * 9);
  assert.equal(m.index.length, plants.length * 3);
  plants.forEach((p, i) => {
    for (let k = 0; k < 3; k++) {
      const v = i * 3 + k;
      assert.equal(m.index[v], v);
      const [x, y, z] = [m.position[v * 3]!, m.position[v * 3 + 1]!, m.position[v * 3 + 2]!];
      assert.ok(Math.hypot(x - p.x, z - p.z) <= p.width / 2 + 1e-4 && y >= p.y - 1e-4 && y <= p.y + p.height + 1e-4, `${p.species} at ${p.x},${p.z}`);
      assert.ok(Math.abs(m.plant[v * 4]! - p.x) < 1e-4 && Math.abs(m.plant[v * 4 + 1]! - p.z) < 1e-4);
      assert.deepEqual([...m.dye.subarray(v * 4, v * 4 + 3)], [255, 128, 0]);
    }
  });
  assert.throws(() => plantMesh(plants, new Map(), white), /no /, "a species the model lacks is said, not skipped");
});
