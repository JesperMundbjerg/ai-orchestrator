import assert from "node:assert/strict";
import test from "node:test";
import { AREAS, areaById, FLY_FAR, fromStation, toward, travel, type Place } from "../src/ui/world/areas.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { CLEARING_VIEW, type Vec2 } from "../src/ui/world/spatial.ts";
import { GAUGE, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { pairAt } from "../src/ui/world/regions/mountain/descent.ts";
import { ground, WATER } from "../src/ui/world/wilds/land.ts";
import { BOTTOM, TOP, liftDistance, runDistance, snowWeight } from "../src/ui/world/regions/mountain/mountain.ts";
import { BUILT } from "../src/ui/world/regions/deep/region.ts";

const office = planBuilding([], [], []);
const bounds = office.bounds;
const at = (id: string): Place => areaById(id)!.place(office);
/** How far off the view's straight-ahead a plan point is, in radians, and how far away. */
function sighting(p: Place, x: number, z: number) {
  const off = Math.atan2(Math.sin(toward(p.pos, [x, z]) - p.yaw), Math.cos(toward(p.pos, [x, z]) - p.yaw));
  return { off: Math.abs(off), distance: Math.hypot(x - p.pos[0], z - p.pos[1]) };
}

test("the areas are one list of named places, each a real place to stand and look from", () => {
  assert.deepEqual(AREAS.map((a) => a.id), ["office", "front-door", "mountain", "lift-base", "beach", "fishing", ...BUILT]);
  assert.equal(new Set(AREAS.map((a) => a.label)).size, AREAS.length);
  for (const area of AREAS) {
    assert.ok(area.label && area.hint, area.id);
    const p = area.place(office);
    for (const v of [...p.pos, p.yaw, p.pitch ?? 0, p.lift ?? 0]) assert.ok(Number.isFinite(v), area.id);
    if (p.pitch !== undefined) assert.ok(p.pitch > -0.6 && p.pitch < 0.3, `${area.id} looks about level`);
  }
});

test("the yaw looks the way Player's view does: 0 to -z, forward is (sin, -cos)", () => {
  assert.equal(toward([0, 0], [0, -5]), 0);
  assert.ok(Math.abs(toward([0, 0], [0, 5]) - Math.PI) < 1e-9);
  assert.ok(Math.abs(toward([0, 0], [5, 0]) - Math.PI / 2) < 1e-9);
});

test("the front door stands inside the open door looking out, as the Front door button always has", () => {
  const p = at("front-door");
  assert.deepEqual(p.pos, [0, office.frontDoor.z - 2.5]);
  assert.equal(p.yaw, Math.PI);
  assert.ok(p.pos[1] < bounds.maxZ && p.pos[1] > bounds.minZ);
});

test("the office is the opening view at the clearing", () => {
  const p = at("office");
  assert.deepEqual(p.pos, CLEARING_VIEW);
  assert.equal(p.yaw, 0);
});

test("the mountain is the top station, the waiting skis straight ahead and near: one click skis down", () => {
  const p = at("mountain"), area = new SkiArea(bounds), pair = pairAt(area);
  const s = sighting(p, pair.x, pair.z);
  assert.ok(s.off < 0.05, `skis ${s.off.toFixed(3)} rad off centre`);
  assert.ok(s.distance > 8 && s.distance < 16, `skis ${s.distance.toFixed(1)} m away`);
  // Clear of the up line and the chairs swinging round the bull wheel (the line's cable is GAUGE out from it).
  const unload = area.gripAt(area.line, placement());
  assert.ok(Math.hypot(p.pos[0] - TOP.x, p.pos[1] - TOP.z) > GAUGE + 3.6);
  assert.ok(Math.hypot(p.pos[0] - unload.x, p.pos[1] - unload.z) > 3.6);
  // In the snow up on the mountain, on the run's top, not in a lake.
  const y = ground(p.pos[0], p.pos[1], bounds);
  assert.ok(y > 60 && y > WATER);
  assert.ok(snowWeight(p.pos[0], p.pos[1], y) > 0.5);
  // The pair sits where descent.ts puts it, from the station: 3.2 m up and 2.8 m right.
  const [x, z] = fromStation(TOP, 3.2, 2.8);
  assert.ok(Math.hypot(x - pair.x, z - pair.z) < 1e-9);
});

test("the lift base looks at the bottom station from beside it, off the lift line and the run", () => {
  const p = at("lift-base");
  const s = sighting(p, BOTTOM.x, BOTTOM.z);
  assert.ok(s.off < 0.35 && s.distance < 45, `station ${s.off.toFixed(2)} rad off, ${s.distance.toFixed(0)} m`);
  // The chairs loading: the first metres up the line are ahead too.
  const [ux, uz] = fromStation(BOTTOM, 20, 0);
  assert.ok(sighting(p, ux, uz).off < 0.6);
  assert.ok(liftDistance(p.pos[0], p.pos[1]) > 9);
  assert.ok(ground(p.pos[0], p.pos[1], bounds) > WATER);
  assert.ok(runDistance(p.pos[0], p.pos[1]) > 10);
});

test("near places fly, far ones jump: inside the office it flies, to and from the mountain it jumps", () => {
  const door = at("front-door").pos, clearing = at("office").pos, mountain = at("mountain").pos, base = at("lift-base").pos;
  assert.equal(travel(clearing, door), "fly");
  assert.equal(travel(door, clearing), "fly");
  for (const [from, to] of [[door, mountain], [clearing, base], [mountain, door], [base, mountain], [mountain, base]] as Array<[Vec2, Vec2]>) assert.equal(travel(from, to), "jump");
  assert.equal(travel([0, 0], [0, FLY_FAR]), "fly");
  assert.equal(travel([0, 0], [0, FLY_FAR + 0.01]), "jump");
  // Asking again for where you already are just settles the view there.
  assert.equal(travel(mountain, mountain), "fly");
});
