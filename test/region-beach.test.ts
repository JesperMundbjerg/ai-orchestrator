// The beach-volleyball region (src/ui/world/regions/beach/): two courts on a flat sand pad by the
// lake, east of the office, clear of the mountain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WORLD } from "../src/ui/world/regions/index.ts";
import { beach, CENTRE, COURT, COURT_YAW, COURTS, LEVEL, PAD, RALLY_SHARE, SCENERY_BUDGET, sandWeight } from "../src/ui/world/regions/beach/region.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { generate, ground, meadow, WATER, chunkAt, CHUNK, GRID } from "../src/ui/world/wilds/land.ts";
import { toward } from "../src/ui/world/regions/place.ts";
import { assertRegionContract } from "./region-contract.fixture.ts";

const plan = planBuilding([], [], []), office = plan.bounds;
const heightAt = (x: number, z: number) => WORLD.height(x, z, meadow(x, z, office), office);

test("the beach keeps the contract, and stands alone: clear of the office and the mountain", () => {
  assertRegionContract(beach);
  assert.deepEqual(WORLD.overlapping(beach.bounds).map((r) => r.id), ["beach"]);
  // On the terrain's 4 m grid, so the drawn sand lines up with the terrain's cells.
  assert.ok(CENTRE.x % (CHUNK / GRID) === 0 && CENTRE.z % (CHUNK / GRID) === 0);
});

test("both courts and their run-off lie on one flat pad of dry sand, above the water", () => {
  // Every court with 3 m round it, the posts and the referee's side included, is exactly LEVEL,
  // and so is what the drawing stands on (ground(), the drawn facets).
  for (const c of COURTS) {
    for (let a = -(COURT.half + 3); a <= COURT.half + 3; a += 0.5) for (let b = -(COURT.halfWidth + 3); b <= COURT.halfWidth + 3; b += 0.5) {
      // Court local z (length) runs along world x, local x along world −z (COURT_YAW = π/2).
      const x = c.x + a * Math.sin(COURT_YAW) + b * Math.cos(COURT_YAW), z = c.z + a * Math.cos(COURT_YAW) - b * Math.sin(COURT_YAW);
      assert.ok(Math.abs(heightAt(x, z) - LEVEL) < 1e-9, `flat at (${x}, ${z})`);
      assert.ok(Math.abs(ground(x, z, office) - LEVEL) < 1e-9, `drawn flat at (${x}, ${z})`);
      assert.equal(sandWeight(x, z, LEVEL), 1, "all sand");
    }
  }
  assert.ok(LEVEL > WATER + 1, "dry");
  // Side by side, 6 m between their sidelines.
  assert.equal(Math.abs(COURTS[0].z - COURTS[1].z) - 2 * COURT.halfWidth, 6);
  assert.ok(Math.abs(COURT.half + 3) <= PAD.x && 7 + COURT.halfWidth + 3 <= PAD.z);
});

test("a shoreline: the sand runs down from the pad into the lake, and the dune rises behind", () => {
  // Walking from the pad towards +z (the lake) the ground only falls, and ends under water.
  let last = Infinity, wet = false;
  for (let z = CENTRE.z + PAD.z; z <= beach.bounds.maxZ; z += 1) {
    const y = heightAt(CENTRE.x, z);
    assert.ok(y <= last + 1e-9, `falls towards the water at z ${z}`);
    last = y; wet ||= y < WATER;
  }
  assert.ok(wet, "reaches the water");
  // Chunks over the shore carry water, so the lake is drawn beside the beach.
  assert.equal(generate(...chunkAt(CENTRE.x, CENTRE.z + 30), office).wet, true);
  // Behind the courts the dune bank stands well above the pad.
  assert.ok(heightAt(CENTRE.x, CENTRE.z - PAD.z - 12) > LEVEL + 2);
});

test("warm pale sand on the pad and the beach, damp at the water, and nothing growing on it", () => {
  const c = [0.22, 0.34, 0.13];
  assert.equal(WORLD.color(c, CENTRE.x, CENTRE.z, LEVEL, 0), true);
  assert.ok(c[0]! > 0.6 && c[0]! > c[1]! && c[1]! > c[2]!, `warm and pale: ${c}`);
  const damp = [0.22, 0.34, 0.13];
  WORLD.color(damp, CENTRE.x, CENTRE.z + 26, WATER + 0.02, 0);
  assert.ok(damp[0]! < c[0]! - 0.15, "darker at the water");
  for (const kind of ["oak", "pine", "rock", "grass", "shore"] as const) {
    assert.equal(WORLD.scenery({ kind, x: CENTRE.x + 5, y: LEVEL, z: CENTRE.z + 3, size: 1, yaw: 0, chance: 0.5 }, office), false, kind);
  }
  // Grass comes back off the sand, on the dune's top.
  const far = { kind: "grass" as const, x: CENTRE.x, y: 5, z: beach.bounds.minZ + 1, size: 1, yaw: 0, chance: 0.5 };
  assert.equal(WORLD.scenery(far, office), true);
});

test("its Areas entry looks along both courts from their east end, off the courts; a jump from the office", () => {
  const p = WORLD.area("beach")!.place(plan);
  assert.equal(WORLD.byId("beach")!.areas[0]!.label, "Beach volley");
  for (const c of COURTS) {
    const off = Math.abs(Math.atan2(Math.sin(toward(p.pos, [c.x, c.z]) - p.yaw), Math.cos(toward(p.pos, [c.x, c.z]) - p.yaw)));
    assert.ok(off < 0.6, `court at (${c.x}, ${c.z}) in view (${off.toFixed(2)} rad off)`);
  }
  for (const c of COURTS) assert.ok(Math.abs(p.pos[0] - c.x) > COURT.half + 5, "off the court and its run-off");
  assert.ok(heightAt(p.pos[0], p.pos[1]) > WATER, "on dry ground");
  assert.ok(Math.hypot(p.pos[0], p.pos[1]) > 60, "far from the office: a jump, not a flight");
});

test("its budget is its own drawing plus two rallies' shares", () => {
  for (const k of ["calls", "triangles", "instances"] as const) assert.equal(beach.budget[k], SCENERY_BUDGET[k] + 2 * RALLY_SHARE[k]);
  assert.equal(SCENERY_BUDGET.calls, 3);
});
