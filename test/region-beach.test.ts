// The beach-volleyball region (src/ui/world/regions/beach/): two courts on a flat sand pad at the
// north tip of the lake straight behind the office (the water opposite the front door), the beach
// sloping into it, loungers along the waterline, the reef's deep seabed and the dolphins' water out
// in the lake, and no deer or rabbits on any of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WORLD } from "../src/ui/world/regions/index.ts";
import {
  beach, CENTRE, COURT, COURT_YAW, COURTS, DOLPHINS, DOLPHINS_SHARE, LEVEL, LOUNGERS, PAD, REEF, REEF_SHARE,
  SCENERY_BUDGET, SUNBATHERS, sandWeight,
} from "../src/ui/world/regions/beach/region.ts";
import { MOUTHS } from "../src/ui/world/regions/deep/network.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { generate, ground, meadow, WATER, chunkAt, CHUNK, GRID } from "../src/ui/world/wilds/land.ts";
import { toward } from "../src/ui/world/regions/place.ts";
import { populate, stepAnimals, type Animal } from "../src/ui/world/wilds/animals.ts";
import { inside } from "../src/ui/world/regions/registry.ts";
import { assertRegionContract } from "./region-contract.fixture.ts";
import { RALLY_BUDGET } from "../src/ui/world/regions/beach/rally.ts";
import { SUNBATHERS_BUDGET } from "../src/ui/world/regions/beach/athleteSun.ts";
import { TURTLES_BUDGET } from "../src/ui/world/regions/beach/turtleShape.ts";
import { SUNGLASSES_BUDGET } from "../src/ui/world/regions/beach/benchPlace.ts";

const plan = planBuilding([], [], []), office = plan.bounds;
const heightAt = (x: number, z: number) => WORLD.height(x, z, meadow(x, z, office), office);
/** The pad's lake edge (the beach starts there and runs towards −z). */
const EDGE = CENTRE.z - PAD.x;
/** Where the water starts walking south from the pad along a line of x. */
const waterline = (x: number) => { let z = EDGE; while (heightAt(x, z) >= WATER) z -= 0.25; return z; };

test("the beach keeps the contract, and stands alone: clear of the office and the mountain", () => {
  assertRegionContract(beach);
  // Only the tunnels under it and their two mouths in its lake, clear of the sand, the courts and the reef.
  assert.deepEqual(WORLD.overlapping(beach.bounds).map((r) => r.id), ["beach", "mouth-beach-east", "mouth-beach-west", "tunnels"]);
  for (const m of MOUTHS) assert.ok(Math.hypot(m.x - REEF.x, m.z - REEF.z) > REEF.radius + m.r + 10 && m.z < -190 === m.id.startsWith("beach"), m.id);
  assert.ok(CENTRE.x % (CHUNK / GRID) === 0 && CENTRE.z % (CHUNK / GRID) === 0, "on the terrain's 4 m grid");
});

test("it lies on the water straight behind the office: towards −z, opposite the front door", () => {
  // The front door faces +z; the beach is on the −z axis, behind the office's back wall.
  assert.ok(CENTRE.z < office.minZ - 60 && Math.abs(CENTRE.x) < Math.abs(CENTRE.z) / 4, `behind: (${CENTRE.x}, ${CENTRE.z})`);
  // And on the lake that is there: water just south of the beach on the axis.
  assert.ok(heightAt(CENTRE.x, waterline(CENTRE.x) - 20) < WATER - 1);
});

test("both courts and their run-off lie on one flat pad of dry sand, side by side along the shore", () => {
  for (const c of COURTS) {
    for (let a = -(COURT.half + 3); a <= COURT.half + 3; a += 0.5) for (let b = -(COURT.halfWidth + 3); b <= COURT.halfWidth + 3; b += 0.5) {
      // Court local z (length) and x, turned by COURT_YAW (three's rotation.y).
      const x = c.x + b * Math.cos(COURT_YAW) + a * Math.sin(COURT_YAW), z = c.z + a * Math.cos(COURT_YAW) - b * Math.sin(COURT_YAW);
      assert.ok(Math.abs(heightAt(x, z) - LEVEL) < 1e-9, `flat at (${x}, ${z})`);
      assert.ok(Math.abs(ground(x, z, office) - LEVEL) < 1e-9, `drawn flat at (${x}, ${z})`);
      assert.equal(sandWeight(x, z, LEVEL), 1, "all sand");
    }
  }
  assert.ok(LEVEL > WATER + 1, "dry");
  assert.equal(Math.abs(COURTS[0].z - COURTS[1].z) - 2 * COURT.halfWidth, 6, "6 m between their sidelines");
  // Their length runs along the shore (x).
  assert.ok(Math.abs(Math.abs(Math.sin(COURT_YAW)) - 1) < 1e-9);
});

test("a real beach: sand sloping gently from the pad into the lake, a damp band at the water, chunks wet beyond", () => {
  for (const x of [CENTRE.x - 12, CENTRE.x, CENTRE.x + 12]) {
    let last = Infinity;
    for (let z = EDGE; z > EDGE - 22; z -= 1) {
      const y = heightAt(x, z);
      assert.ok(y <= last + 1e-9, `falls towards the water at (${x}, ${z})`);
      last = y;
    }
    // Gentle: the water 8 to 14 m from the pad, so a sloping strand rather than a bank.
    const edge = EDGE - waterline(x);
    assert.ok(edge > 8 && edge < 14, `water ${edge} m from the pad`);
    assert.ok(sandWeight(x, waterline(x) - 2, heightAt(x, waterline(x) - 2)) > 0.9, "sand under the shallows");
  }
  const dry = [0.22, 0.34, 0.13], damp = [0.22, 0.34, 0.13];
  WORLD.color(dry, CENTRE.x, CENTRE.z, LEVEL, 0);
  assert.ok(dry[0]! > 0.6 && dry[0]! > dry[1]! && dry[1]! > dry[2]!, `warm and pale: ${dry}`);
  WORLD.color(damp, CENTRE.x, waterline(CENTRE.x) + 0.5, WATER + 0.05, 0);
  assert.ok(damp[0]! < dry[0]! - 0.15, "darker at the water");
  assert.equal(generate(...chunkAt(CENTRE.x, EDGE - 30), office).wet, true);
  for (const kind of ["oak", "pine", "rock", "grass", "shore"] as const) {
    assert.equal(WORLD.scenery({ kind, x: CENTRE.x + 3, y: 0, z: EDGE - 4, size: 1, yaw: 0, chance: 0.5 }, office), false, kind);
  }
});

test("the loungers stand on dry sand between the courts and the water, most of them taken", () => {
  for (const l of LOUNGERS) {
    const y = heightAt(l.x, l.z);
    assert.ok(y > WATER + 0.3, `dry at (${l.x}, ${l.z}): ${y}`);
    assert.ok(l.z < COURTS[0].z - COURT.halfWidth - 3 && l.z - waterline(l.x) < 8, "on the strand, near the water");
    assert.ok(sandWeight(l.x, l.z, y) > 0.9);
  }
  assert.ok(SUNBATHERS >= LOUNGERS.length / 2 && SUNBATHERS < LOUNGERS.length);
});

test("out in the lake the seabed is 4 to 10 m under the reef, rising towards the shore, water to its dive site's rim; the dolphins swim in water over 3.25 m deep", () => {
  for (let a = 0; a < 24; a++) for (const f of [0, 0.5, 1]) {
    const x = REEF.x + Math.cos(a / 24 * Math.PI * 2) * REEF.radius * f, z = REEF.z + Math.sin(a / 24 * Math.PI * 2) * REEF.radius * f;
    const depth = WATER - heightAt(x, z);
    assert.ok(depth >= 4 - 1e-9 && depth <= 10, `${depth.toFixed(2)} m deep at (${x.toFixed(1)}, ${z.toFixed(1)})`);
    assert.ok(Math.abs(ground(x, z, office) - heightAt(x, z)) < 0.6, "the drawn seabed follows");
  }
  const shoreSide = WATER - heightAt(REEF.x, REEF.z + REEF.radius), farSide = WATER - heightAt(REEF.x, REEF.z - REEF.radius);
  assert.ok(shoreSide < farSide - 2, `shallower towards the shore: ${shoreSide} vs ${farSide}`);
  // The shore lies beyond the reef's dive site (radius + 25 m, dive.ts): open water all round it.
  for (let a = 0; a < 48; a++) {
    const x = REEF.x + Math.cos(a / 48 * Math.PI * 2) * (REEF.radius + 25), z = REEF.z + Math.sin(a / 48 * Math.PI * 2) * (REEF.radius + 25);
    assert.ok(heightAt(x, z) < WATER, `water at the dive site's rim (${x.toFixed(1)}, ${z.toFixed(1)})`);
  }
  const out = waterline(DOLPHINS.x) - DOLPHINS.z;
  assert.ok(out >= 30, `dolphins ${out} m off the beach`);
  for (let a = 0; a < 16; a++) for (const f of [0, 1]) {
    const x = DOLPHINS.x + Math.cos(a / 16 * Math.PI * 2) * DOLPHINS.radius * f, z = DOLPHINS.z + Math.sin(a / 16 * Math.PI * 2) * DOLPHINS.radius * f;
    assert.ok(heightAt(x, z) < WATER - 3.25, `deep enough to swim at (${x.toFixed(1)}, ${z.toFixed(1)})`);
  }
  assert.ok(Math.hypot(DOLPHINS.x - REEF.x, DOLPHINS.z - REEF.z) > DOLPHINS.radius + REEF.radius - 6, "beside the reef");
});

test("no deer or rabbits on the beach; everywhere else as before", () => {
  const b = beach.bounds;
  for (let x = b.minX; x <= b.maxX; x += 4) for (let z = b.minZ; z <= b.maxZ; z += 4) {
    assert.equal(WORLD.grazers("deer", x, z), false); assert.equal(WORLD.grazers("rabbit", x, z), false);
  }
  // (-40, 200): forest inside the mountain region's bounds but off its massif, which keeps deer off for its moose.
  for (const [x, z] of [[0, -40], [b.maxX + 1, -110], [0, b.maxZ + 1], [-40, 200], [200, 80]] as const) assert.equal(WORLD.grazers("deer", x, z), true, `(${x}, ${z})`);
});

test("no deer or rabbit is placed on the beach or walks onto it, chased or wandering", () => {
  const grazing = (a: Animal) => a.kind === "deer" || a.kind === "rabbit";
  const b = beach.bounds;
  // Placed: wherever the eagle stands over the beach and round its edges, none on it.
  for (let x = b.minX - 30; x <= b.maxX + 30; x += 12) for (let z = b.minZ - 30; z <= b.maxZ + 20; z += 12) {
    for (const a of populate([], x, z, office)) if (grazing(a)) assert.ok(!inside(b, a.x, a.z), `${a.kind} placed at (${a.x.toFixed(1)}, ${a.z.toFixed(1)})`);
  }
  // Walking: the eagle sweeps along the beach's edges, chasing the animals round it towards it.
  let seen = 0;
  const edge: Array<[number, number]> = [];
  for (let x = b.minX - 10; x <= b.maxX + 10; x += 2) edge.push([x, b.maxZ + 14]);
  for (let z = b.maxZ; z >= b.minZ; z -= 2) edge.push([b.maxX + 14, z], [b.minX - 14, z]);
  let animals: Animal[] = [];
  for (const [ex, ez] of edge) {
    animals = populate(animals, ex, ez, office);
    for (let k = 0; k < 20; k++) {
      // The eagle just outside, so the animals between it and the beach flee onto it if they could.
      stepAnimals(animals, ex, ez, 0.2, office);
      for (const a of animals) if (grazing(a)) { seen++; assert.ok(!inside(b, a.x, a.z), `${a.kind} walked to (${a.x.toFixed(1)}, ${a.z.toFixed(1)})`); }
    }
  }
  assert.ok(seen > 100, `deer and rabbits round the beach were checked (${seen})`);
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

test("its budget is its own drawing plus the crew's shares: two rallies, the sunbathers, the dolphins, the reef, the turtles", () => {
  for (const k of ["calls", "triangles", "instances"] as const) {
    assert.equal(beach.budget[k], SCENERY_BUDGET[k] + 2 * RALLY_BUDGET[k] + SUNBATHERS_BUDGET[k] + DOLPHINS_SHARE[k] + REEF_SHARE[k] + TURTLES_BUDGET[k] + SUNGLASSES_BUDGET[k]);
  }
  assert.equal(SCENERY_BUDGET.calls, 4);
});
