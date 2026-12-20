// The beach-volleyball region (src/ui/world/regions/beach/): two courts on a flat sand pad on the
// east shore of the lake behind the office (the water the front door turns its back on), the beach
// sloping into it, loungers along the waterline, the reef's deep seabed and the dolphins' water offshore.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WORLD } from "../src/ui/world/regions/index.ts";
import {
  beach, CENTRE, COURT, COURT_YAW, COURTS, DOLPHINS, DOLPHINS_SHARE, LEVEL, LOUNGERS, PAD, RALLY_SHARE, REEF, REEF_SHARE,
  SCENERY_BUDGET, SUNBATHER_SHARE, SUNBATHERS, sandWeight,
} from "../src/ui/world/regions/beach/region.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { generate, ground, meadow, WATER, chunkAt, CHUNK, GRID } from "../src/ui/world/wilds/land.ts";
import { toward } from "../src/ui/world/regions/place.ts";
import { assertRegionContract } from "./region-contract.fixture.ts";

const plan = planBuilding([], [], []), office = plan.bounds;
const heightAt = (x: number, z: number) => WORLD.height(x, z, meadow(x, z, office), office);
/** Where the water starts walking west from the pad along a line of z. */
const waterline = (z: number) => { let x = CENTRE.x - PAD.x; while (heightAt(x, z) >= WATER) x -= 0.25; return x; };

test("the beach keeps the contract, and stands alone: clear of the office and the mountain", () => {
  assertRegionContract(beach);
  assert.deepEqual(WORLD.overlapping(beach.bounds).map((r) => r.id), ["beach"]);
  assert.ok(CENTRE.x % (CHUNK / GRID) === 0 && CENTRE.z % (CHUNK / GRID) === 0, "on the terrain's 4 m grid");
});

test("it lies across the water behind the office: towards −z, opposite the front door", () => {
  assert.ok(beach.bounds.maxZ < office.minZ - 100, "behind the office");
  // Between the office and the beach is the lake.
  assert.ok(heightAt(30, -180) < WATER - 2);
});

test("both courts and their run-off lie on one flat pad of dry sand, side by side along the shore", () => {
  for (const c of COURTS) {
    for (let a = -(COURT.half + 3); a <= COURT.half + 3; a += 0.5) for (let b = -(COURT.halfWidth + 3); b <= COURT.halfWidth + 3; b += 0.5) {
      // Court local z (length) along world z, local x along world x (COURT_YAW = 0).
      const x = c.x + b * Math.cos(COURT_YAW) + a * Math.sin(COURT_YAW), z = c.z + a * Math.cos(COURT_YAW) - b * Math.sin(COURT_YAW);
      assert.ok(Math.abs(heightAt(x, z) - LEVEL) < 1e-9, `flat at (${x}, ${z})`);
      assert.ok(Math.abs(ground(x, z, office) - LEVEL) < 1e-9, `drawn flat at (${x}, ${z})`);
      assert.equal(sandWeight(x, z, LEVEL), 1, "all sand");
    }
  }
  assert.ok(LEVEL > WATER + 1, "dry");
  assert.equal(Math.abs(COURTS[0].x - COURTS[1].x) - 2 * COURT.halfWidth, 6, "6 m between their sidelines");
});

test("a real beach: sand sloping gently from the pad into the lake, a damp band at the water, chunks wet beyond", () => {
  for (const z of [CENTRE.z - 12, CENTRE.z, CENTRE.z + 12]) {
    let last = Infinity;
    for (let x = CENTRE.x - PAD.x; x > CENTRE.x - PAD.x - 22; x -= 1) {
      const y = heightAt(x, z);
      assert.ok(y <= last + 1e-9, `falls towards the water at (${x}, ${z})`);
      last = y;
    }
    // Gentle: the water 8 to 14 m from the pad, so a sloping strand rather than a bank.
    const edge = CENTRE.x - PAD.x - waterline(z);
    assert.ok(edge > 8 && edge < 14, `water ${edge} m from the pad`);
    assert.ok(sandWeight(waterline(z) - 2, z, heightAt(waterline(z) - 2, z)) > 0.9, "sand under the shallows");
  }
  const dry = [0.22, 0.34, 0.13], damp = [0.22, 0.34, 0.13];
  WORLD.color(dry, CENTRE.x, CENTRE.z, LEVEL, 0);
  assert.ok(dry[0]! > 0.6 && dry[0]! > dry[1]! && dry[1]! > dry[2]!, `warm and pale: ${dry}`);
  WORLD.color(damp, waterline(CENTRE.z) + 0.5, CENTRE.z, WATER + 0.05, 0);
  assert.ok(damp[0]! < dry[0]! - 0.15, "darker at the water");
  assert.equal(generate(...chunkAt(CENTRE.x - PAD.x - 30, CENTRE.z), office).wet, true);
  for (const kind of ["oak", "pine", "rock", "grass", "shore"] as const) {
    assert.equal(WORLD.scenery({ kind, x: CENTRE.x - 20, y: 0, z: CENTRE.z + 3, size: 1, yaw: 0, chance: 0.5 }, office), false, kind);
  }
});

test("the loungers stand on dry sand between the courts and the water, most of them taken", () => {
  for (const l of LOUNGERS) {
    const y = heightAt(l.x, l.z);
    assert.ok(y > WATER + 0.3, `dry at (${l.x}, ${l.z}): ${y}`);
    assert.ok(l.x < COURTS[0].x - COURT.halfWidth - 3 && l.x - waterline(l.z) < 8, "on the strand, near the water");
    assert.ok(sandWeight(l.x, l.z, y) > 0.9);
  }
  assert.ok(SUNBATHERS >= LOUNGERS.length / 2 && SUNBATHERS < LOUNGERS.length);
});

test("offshore the seabed is 3 to 10 m under the reef, rising towards the shore; the dolphins swim 30 to 60 m out", () => {
  let shoreSide = 0, farSide = 0;
  for (let a = 0; a < 24; a++) for (const f of [0, 0.5, 1]) {
    const x = REEF.x + Math.cos(a / 24 * Math.PI * 2) * REEF.radius * f, z = REEF.z + Math.sin(a / 24 * Math.PI * 2) * REEF.radius * f;
    const depth = WATER - heightAt(x, z);
    assert.ok(depth >= 3 && depth <= 10, `${depth.toFixed(2)} m deep at (${x.toFixed(1)}, ${z.toFixed(1)})`);
    assert.ok(Math.abs(ground(x, z, office) - heightAt(x, z)) < 0.6, "the drawn seabed follows");
  }
  shoreSide = WATER - heightAt(REEF.x + REEF.radius, REEF.z); farSide = WATER - heightAt(REEF.x - REEF.radius, REEF.z);
  assert.ok(shoreSide < farSide - 2, `shallower towards the shore: ${shoreSide} vs ${farSide}`);
  const out = waterline(DOLPHINS.z) - DOLPHINS.x;
  assert.ok(out >= 30 && out <= 60, `dolphins ${out} m off the beach`);
  for (let a = 0; a < 16; a++) {
    const x = DOLPHINS.x + Math.cos(a / 16 * Math.PI * 2) * DOLPHINS.radius, z = DOLPHINS.z + Math.sin(a / 16 * Math.PI * 2) * DOLPHINS.radius;
    assert.ok(heightAt(x, z) < WATER - 1.5, `deep enough to swim at (${x.toFixed(1)}, ${z.toFixed(1)})`);
  }
  assert.ok(Math.hypot(DOLPHINS.x - REEF.x, DOLPHINS.z - REEF.z) > DOLPHINS.radius + REEF.radius - 6, "beside the reef");
});

test("its Areas entry looks along both courts from their north end, off the courts; a jump from the office", () => {
  const p = WORLD.area("beach")!.place(plan);
  assert.equal(WORLD.byId("beach")!.areas[0]!.label, "Beach volley");
  for (const c of COURTS) {
    const off = Math.abs(Math.atan2(Math.sin(toward(p.pos, [c.x, c.z]) - p.yaw), Math.cos(toward(p.pos, [c.x, c.z]) - p.yaw)));
    assert.ok(off < 0.6, `court at (${c.x}, ${c.z}) in view (${off.toFixed(2)} rad off)`);
  }
  for (const c of COURTS) assert.ok(Math.abs(p.pos[1] - c.z) > COURT.half + 5, "off the court and its run-off");
  assert.ok(heightAt(p.pos[0], p.pos[1]) > WATER, "on dry ground");
  assert.ok(Math.hypot(p.pos[0], p.pos[1]) > 60, "far from the office: a jump, not a flight");
});

test("its budget is its own drawing plus the crew's shares: two rallies, each sunbather, the dolphins, the reef", () => {
  for (const k of ["calls", "triangles", "instances"] as const) {
    assert.equal(beach.budget[k], SCENERY_BUDGET[k] + 2 * RALLY_SHARE[k] + SUNBATHERS * SUNBATHER_SHARE[k] + DOLPHINS_SHARE[k] + REEF_SHARE[k]);
  }
  assert.equal(SCENERY_BUDGET.calls, 4);
});
