// The beach reef and diving, pure parts: the eagle dives only inside the beach sea's registered
// site and keeps above the seabed there, every other water is unchanged; the reef's layout, seabed
// and fish stay where they belong.
import assert from "node:assert/strict";
import test from "node:test";
import { awake, dive, DIVE_EDGE, DIVE_MARGIN, diveFloor, floorIn, nearing, submerged, SURFACE_BAND, WARM_BAND, waterFog, type DiveSite } from "../src/ui/world/regions/beach/dive.ts";
import { CAPS, DEPTH, FISH, fishAt, fitSchool, KINDS, layoutReef, mounds, reefSeabed, SCHOOL_CLEAR, SCHOOL_TOP, SEABED_FALL, schools, type FishPose } from "../src/ui/world/regions/beach/reef.ts";
import { ground, walkingHeight, WATER } from "../src/ui/world/wilds/land.ts";
import { planBuilding } from "../src/ui/world/building.ts";

const office = planBuilding([], [], []).bounds;
const site: DiveSite = { x: 300, z: -200, reach: 45, water: WATER };

test("the floor is offered only inside the site, above the seabed, and meets the surface at the rim", () => {
  // Deep seabed: inside, the floor is the margin above it.
  assert.equal(floorIn(site, 300, -200, WATER - 7), WATER - 7 + DIVE_MARGIN);
  assert.ok(floorIn(site, 300, -200, WATER - 7)! > WATER - 7);
  // Outside the disc: none, however deep.
  assert.equal(floorIn(site, 300 + 46, -200, WATER - 7), null);
  assert.equal(floorIn(site, 0, 0, WATER - 7), null);
  // Shallows and dry land inside it: none, so the usual floor (the surface or the ground) applies.
  assert.equal(floorIn(site, 300, -200, WATER - DIVE_MARGIN), null);
  assert.equal(floorIn(site, 300, -200, WATER + 2), null);
  // Towards the rim the allowed depth eases to nothing: never below the seabed, and continuous.
  let last = -Infinity;
  for (let d = site.reach - DIVE_EDGE; d < site.reach; d += 0.25) {
    const f = floorIn(site, 300 + d, -200, WATER - 7);
    assert.ok(f === null || (f >= WATER - 7 + DIVE_MARGIN - 1e-9 && f < WATER), `floor at ${d}`);
    const v = f ?? WATER;
    assert.ok(v >= last - 1e-9, "the floor only rises towards the rim");
    assert.ok(v - (last === -Infinity ? v : last) < 0.6, "no jump");
    last = v;
  }
  assert.ok(Math.abs((floorIn(site, 300 + site.reach - 0.01, -200, WATER - 7) ?? WATER) - WATER) < 0.01);
});

test("with no reef mounted nothing dives: every lake keeps today's floor", () => {
  dive.site = null;
  for (const [x, z] of [[300, -200], [40, 500], [0, 0], [-270, 520], [120, -80]] as const) assert.equal(diveFloor(x, z, office), null);
});

test("with the reef's site registered, the floor is the seabed's margin inside it and nothing changes outside", () => {
  // Find a point of today's world below the water (a lake), and register a site there for the test.
  let lake: [number, number] | null = null;
  for (let x = -600; x < 600 && !lake; x += 4) for (let z = -600; z < 600 && !lake; z += 4) if (ground(x, z, office) < WATER - 1.5) lake = [x, z];
  assert.ok(lake, "the meadow has a lake deep enough to try");
  const [lx, lz] = lake;
  dive.site = { x: lx, z: lz, reach: 40, water: WATER };
  try {
    const f = diveFloor(lx, lz, office);
    assert.ok(f !== null && f < WATER && f > ground(lx, lz, office), "dives at the site, above its seabed");
    assert.ok(f! < walkingHeight(lx, lz, office), "lower than today's surface floor");
    // Every other deep water point outside the site: null, so Player keeps walkingHeight there.
    let others = 0;
    for (let x = -600; x < 600; x += 16) for (let z = -600; z < 600; z += 16) {
      if (Math.hypot(x - lx, z - lz) < 40) continue;
      assert.equal(diveFloor(x, z, office), null);
      if (ground(x, z, office) < WATER) others++;
    }
    assert.ok(others > 0, "other lakes were checked");
  } finally { dive.site = null; }
});

test("the reef wakes only inside the site, below the surface or within a metre above it", () => {
  assert.equal(awake(site, 300, WATER - 3, -200), true);
  assert.equal(awake(site, 300, WATER + SURFACE_BAND - 0.01, -200), true);
  assert.equal(awake(site, 300, WATER + SURFACE_BAND + 0.01, -200), false);
  assert.equal(awake(site, 300, WATER + 20, -200), false);
  assert.equal(awake(site, 400, WATER - 3, -200), false);
  // Shaders are readied once while resting on the water over the site (WARM_BAND > the eye's height there), never from afar.
  assert.equal(nearing(site, 300, WATER + 2.8, -200), true);
  assert.equal(nearing(site, 300, WATER + WARM_BAND + 0.01, -200), false);
  assert.equal(nearing(site, 400, WATER + 1, -200), false);
  assert.equal(submerged(site, 300, WATER - 0.01, -200), true);
  assert.equal(submerged(site, 300, WATER + 0.01, -200), false);
  const fog = { r: 0, g: 0, b: 0, near: 0, far: 0 };
  const shallow = { ...waterFog(1, fog) }, deep = { ...waterFog(9, fog) };
  assert.ok(deep.far < shallow.far && deep.g < shallow.g && shallow.near < shallow.far, "darker and shorter deeper down");
});

test("the layout is deterministic, inside the radius, within each kind's capacity, and has every kind", () => {
  const centre = { x: 300, z: -200 }, radius = 22;
  const a = layoutReef(centre, radius), b = layoutReef(centre, radius);
  assert.deepEqual(a, b);
  for (const p of a) assert.ok(Math.hypot(p.x - centre.x, p.z - centre.z) <= radius, `${p.kind} inside`);
  for (const k of KINDS) {
    const n = a.filter((p) => p.kind === k).length;
    assert.ok(n > 0, `${k} present`);
    assert.ok(n <= CAPS[k], `${k} within capacity`);
  }
  // Kelp keeps to the outer reef, hard corals mostly to the mounds.
  const kelp = a.filter((p) => p.kind === "kelp");
  assert.ok(kelp.every((p) => Math.hypot(p.x - centre.x, p.z - centre.z) > radius * 0.5));
});

test("the seabed lies 3–10 m below the water over the reef and is exactly the ground below past its fall", () => {
  const centre = { x: 300, z: -200 }, radius = 22, hills = mounds(centre, radius);
  for (let x = -radius; x <= radius; x += 1.5) for (let z = -radius; z <= radius; z += 1.5) {
    if (Math.hypot(x, z) > radius) continue;
    const y = reefSeabed(centre.x + x, centre.z + z, WATER - 2, centre, radius, WATER, hills);
    assert.ok(WATER - y >= 3 && WATER - y <= 10, `depth ${WATER - y} at ${x},${z}`);
  }
  for (const below of [WATER - 1, WATER + 3]) {
    assert.equal(reefSeabed(centre.x + radius + SEABED_FALL + 0.01, centre.z, below, centre, radius, WATER, hills), below);
  }
  assert.ok(DEPTH.least >= 3 && DEPTH.most <= 10);
});

test("the fish stay below the water, above the floor and round the reef, and turn the way they swim", () => {
  const centre = { x: 300, z: -200 }, radius = 22, hills = mounds(centre, radius);
  const floor = (x: number, z: number) => reefSeabed(x, z, WATER - 2, centre, radius, WATER, hills);
  const all = schools(radius).map((s) => fitSchool(s, centre, WATER, floor));
  assert.equal(all.reduce((n, s) => n + s.count, 0), FISH);
  const p: FishPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  for (const s of all) for (let i = 0; i < s.count; i++) for (let t = 0; t < 120; t += 7.3) {
    fishAt(s, i, centre, t, p);
    assert.ok(p.y <= WATER - SCHOOL_TOP + 1e-9, "below the surface");
    assert.ok(p.y > floor(p.x, p.z) + 0.3, "above the floor");
    assert.ok(Math.hypot(p.x - centre.x, p.z - centre.z) < radius + 4, "round the reef");
    // Its heading points where it is going next.
    const x0 = p.x, z0 = p.z, yaw = p.yaw;
    fishAt(s, i, centre, t + 0.08, p);
    const dx = p.x - x0, dz = p.z - z0;
    if (Math.hypot(dx, dz) > 1e-3) assert.ok(Math.cos(yaw) * dx - Math.sin(yaw) * dz > 0, "swims nose first");
  }
  assert.ok(SCHOOL_CLEAR > 1);
});
