// The template region (src/ui/world/regions/_template/), which is not registered. Copy this file
// with the folder (test/region-<slug>.test.ts) and say what your region must do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WORLD, createRegistry } from "../src/ui/world/regions/index.ts";
import { CENTRE, REACH, RING, RISE, STONES, template } from "../src/ui/world/regions/_template/region.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { meadow } from "../src/ui/world/wilds/land.ts";
import { toward } from "../src/ui/world/regions/place.ts";
import { assertRegionContract } from "./region-contract.fixture.ts";

const office = planBuilding([], [], []).bounds;
/** The world with the template registered after the mountain, as step 4 of docs/REGIONS.md does; once a copy is registered, the world itself. */
const world = WORLD.byId(template.id) ? WORLD : createRegistry([...WORLD.regions, template]);
const heightAt = (x: number, z: number) => world.height(x, z, meadow(x, z, office), office);

test("the template keeps the contract: a slug, a box, a budget, no seam on its edge, pure, its area inside it", () => {
  assertRegionContract(template);
});

test("the knoll rises RISE over the meadow at its middle, smoothly, and is the meadow from REACH out", () => {
  const { x, z } = CENTRE;
  assert.ok(Math.abs(heightAt(x, z) - meadow(x, z, office) - RISE) < 1e-9);
  let last = Infinity;
  for (let d = 0; d <= REACH; d += 5) {
    const rise = heightAt(x + d, z) - meadow(x + d, z, office);
    assert.ok(rise <= last + 1e-9 && rise >= 0, `falls away from the middle (${d} m)`);
    last = rise;
  }
  for (const [px, pz] of [[x + REACH, z], [x, z - REACH], [x + REACH, z + REACH]] as const) assert.equal(heightAt(px, pz), meadow(px, pz, office));
});

test("heather on the top, no trees inside the stone ring, and the mountain untouched beside it", () => {
  const c = [0.22, 0.34, 0.13];
  assert.equal(world.color(c, CENTRE.x, CENTRE.z, 18, 0.1), true);
  assert.ok(c[0]! < 0.22 && c[2]! > 0.13, "purple heather");
  const spot = (kind: "oak" | "rock", d: number) => ({ kind, x: CENTRE.x + d, y: RISE, z: CENTRE.z, size: 1, yaw: 0, chance: 0.5 });
  assert.equal(world.scenery(spot("oak", RING), office), false);
  assert.equal(world.scenery(spot("rock", RING), office), true);
  assert.equal(world.scenery(spot("oak", RING + 20), office), true);
  for (const [x, z] of [[-270, 520], [-138, 200], [0, 60]] as const) assert.equal(heightAt(x, z), WORLD.height(x, z, meadow(x, z, office), office));
});

test("its Areas entry looks at the stones from the knoll's flank, and its budget is one instanced call", () => {
  assert.deepEqual(world.areas.map((a) => a.id), ["office", "front-door", "mountain", "lift-base", "template"]);
  const p = world.area("template")!.place({ frontDoor: { z: 30 } });
  const ahead = Math.abs(Math.atan2(Math.sin(toward(p.pos, [CENTRE.x, CENTRE.z]) - p.yaw), Math.cos(toward(p.pos, [CENTRE.x, CENTRE.z]) - p.yaw)));
  assert.ok(ahead < 1e-9 && Math.hypot(p.pos[0] - CENTRE.x, p.pos[1] - CENTRE.z) < REACH / 2);
  assert.deepEqual(template.budget, { calls: 1, triangles: STONES * 12, instances: STONES });
});
