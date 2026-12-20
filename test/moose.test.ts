// The mountain's moose (regions/mountain/moose.ts): where they live, what is drawn, and that walking,
// grazing or moving away from the eagle and skiers never takes one onto the run, a lift tower, the
// queue at the bottom station or anywhere a region keeps grazers off; that they live under the lift on
// the run's side, where a rider on a chair looks down on them, and are not scared off by riders; and
// that deer keep off the massif, which is the moose's.
import assert from "node:assert/strict";
import test from "node:test";
import { planBuilding } from "../src/ui/world/building.ts";
import { WORLD } from "../src/ui/world/regions/index.ts";
import { populate, stepAnimals, type Animal } from "../src/ui/world/wilds/animals.ts";
import { BOTTOM, TOP, rise, runDistance } from "../src/ui/world/regions/mountain/mountain.ts";
import { HOME_SIDE_MOST, MOOSE_HIGH, MOOSE_HOMES, MOOSE_LOW, MOOSE_SHOWN, QUEUE_CLEAR, RUN_CLEAR, TOWER_CLEAR, liftSide, mooseGround, mooseHomes, mooseThreats, settle, shownMoose, stepMoose, towerDistance } from "../src/ui/world/regions/mountain/moose.ts";
import { HANGER, POSE, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { SHOULDER } from "../src/ui/world/wilds/animals.ts";

const office = planBuilding([], [], []).bounds;
const off = (x: number, z: number) => `(${x.toFixed(1)}, ${z.toFixed(1)})`;
const safe = (x: number, z: number) => {
  assert.ok(mooseGround(x, z), `moose at ${off(x, z)} is off moose ground`);
  assert.ok(runDistance(x, z) >= RUN_CLEAR, `moose at ${off(x, z)} is on the run`);
  assert.ok(towerDistance(x, z) >= TOWER_CLEAR, `moose at ${off(x, z)} is at a lift tower`);
  assert.ok(Math.hypot(x - BOTTOM.x, z - BOTTOM.z) >= QUEUE_CLEAR, `moose at ${off(x, z)} is in the queue`);
  const r = rise(x, z);
  assert.ok(r > MOOSE_LOW && r < MOOSE_HIGH, `moose at ${off(x, z)} is ${r.toFixed(1)} m up, off the lower slopes`);
};

test("a few moose live on the mountain's lower slopes, bulls and cows, the same every time", () => {
  const homes = mooseHomes();
  assert.ok(homes.length >= 3 && homes.length <= 6, `${homes.length} moose`);
  assert.deepEqual(homes, mooseHomes());
  assert.ok(homes.some((a) => a.male) && homes.some((a) => !a.male), "bulls and cows");
  for (const a of homes) { assert.equal(a.kind, "moose"); safe(a.x, a.z); }
  for (const a of homes) for (const b of homes) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 25, "spread out");
});

test("they live under the lift on the run's side, where a rider on a chair looks down, one every few chairs' lengths", () => {
  const homes = mooseHomes(), line = Math.hypot(TOP.x - BOTTOM.x, TOP.z - BOTTOM.z);
  assert.equal(homes.length, MOOSE_HOMES, "every home found");
  // The chair's view (measured riding it in the browser): about 20 m off the line on the run's side to 5 m beyond the cable.
  for (const a of homes) {
    const side = liftSide(a.x, a.z);
    assert.ok(side >= 3 && side <= HOME_SIDE_MOST, `${a.id} is ${side.toFixed(1)} m off the line`);
  }
  // Riding up past the trees, there is a home within 20 m along the line nearly all the way.
  const along = homes.map((a) => (a.x - BOTTOM.x) * (TOP.x - BOTTOM.x) / line + (a.z - BOTTOM.z) * (TOP.z - BOTTOM.z) / line).sort((p, q) => p - q);
  for (let u = along[0]!; u <= along[along.length - 1]!; u += 2) assert.ok(along.some((h) => Math.abs(h - u) <= 20), `no moose near ${u.toFixed(0)} m up the line`);
  // The chairs pass well above a bull's antlers (shoulder 1.86 m at his biggest 1.12, antlers 0.9 m above it).
  const area = new SkiArea(office);
  for (const a of settle(homes, office)) {
    const u = along[homes.indexOf(a)]!, seat = area.cableAt(u) - HANGER;
    assert.ok(seat - a.y > SHOULDER.moose * 1.12 + 0.9, `the chairs pass ${(seat - a.y).toFixed(1)} m over ${a.id}`);
  }
});

test("riders pass over them: the eagle on a chair and skiers on the chairs do not scare them, on foot or skis they do", () => {
  const eagle = { x: 3, z: 4 }, sitting = { ...placement(), kind: POSE.sit, x: 5, z: 6 }, skiing = { ...placement(), kind: POSE.ski, x: 7, z: 8 };
  assert.deepEqual(mooseThreats(eagle, false, [sitting, skiing]), [3, 4, 7, 8]);
  assert.deepEqual(mooseThreats(eagle, true, [sitting, skiing]), [7, 8]);
  // A moose straight under the line as the eagle rides over it stays put; the same eagle on foot sends it off.
  const moose = settle(mooseHomes(), office), a = moose[2]!, x0 = a.x, z0 = a.z, over = { x: a.x - 3, z: a.z };
  for (let i = 0; i < 40; i++) stepMoose(moose, mooseThreats(over, true, []), 0.1, office);
  assert.ok(!a.fleeing && Math.hypot(a.x - x0, a.z - z0) < 2, "not scared by the rider overhead");
  for (let i = 0; i < 40; i++) stepMoose(moose, mooseThreats(over, false, []), 0.1, office);
  assert.ok(a.fleeing || Math.hypot(a.x - over.x, a.z - over.z) > 10, "the eagle on foot sends it off");
});

test("no more than four are drawn at once, the nearest within sight", () => {
  const homes = mooseHomes();
  for (const [x, z] of [[BOTTOM.x, BOTTOM.z], [homes[0]!.x, homes[0]!.z], [homes[2]!.x + 30, homes[2]!.z], [0, 0]] as const) {
    const shown = shownMoose(homes, x, z);
    assert.ok(shown.length <= MOOSE_SHOWN);
    const d = (i: number) => Math.hypot(homes[i]!.x - x, homes[i]!.z - z);
    const hidden = homes.map((_, i) => i).filter((i) => !shown.includes(i));
    for (const i of shown) for (const j of hidden) assert.ok(d(i) <= d(j) || d(j) >= 190, "the nearest are the ones drawn");
  }
  assert.equal(shownMoose(homes, 0, 0).length, 0, "none from the office");
});

test("wandering, grazing and moving away from the eagle and skiers, a moose stays on its ground", () => {
  const moose = settle(mooseHomes(), office);
  // Threats that sweep across the slopes: the eagle circling, a skier coming down beside them.
  for (let t = 0; t < 900; t += 0.1) {
    const m = moose[Math.floor(t / 60) % moose.length]!;
    const threats = [m.homeX + Math.sin(t * 0.7) * 7, m.homeZ + Math.cos(t * 0.7) * 7, m.homeX + Math.sin(t * 0.13) * 30, m.homeZ - 12];
    stepMoose(moose, threats, 0.1, office);
    for (const a of moose) safe(a.x, a.z);
  }
  assert.ok(moose.some((a) => Math.hypot(a.x - a.homeX, a.z - a.homeZ) > 3), "they move");
});

test("a moose the eagle comes near moves away from it, at a trot", () => {
  const moose = settle(mooseHomes(), office);
  for (const a of moose) {
    const ex = a.x + 5, ez = a.z + 2, start = Math.hypot(a.x - ex, a.z - ez);
    let ran = false;
    for (let i = 0; i < 30; i++) { stepMoose(moose, [ex, ez], 0.1, office); ran ||= a.clip === "run"; }
    assert.ok(ran, `${a.id} runs`);
    assert.ok(Math.hypot(a.x - ex, a.z - ez) > start + 2, `${a.id} gets further away`);
  }
});

test("left alone, a moose wanders near home", () => {
  const moose = settle(mooseHomes(), office);
  for (let t = 0; t < 600; t += 0.2) stepMoose(moose, [], 0.2, office);
  for (const a of moose) assert.ok(Math.hypot(a.x - a.homeX, a.z - a.homeZ) < 12, `${a.id} wandered off`);
});

test("moose keep to the other regions' grazer rules: never where one keeps deer off (the beach)", () => {
  for (const a of mooseHomes()) assert.equal(WORLD.grazers("deer", a.x, a.z), false, "where the moose live, deer do not");
  const beach = WORLD.regions.find((r) => r.id === "beach")!.bounds;
  for (let x = beach.minX; x <= beach.maxX; x += 6) for (let z = beach.minZ; z <= beach.maxZ; z += 6)
    if (!WORLD.grazers("deer", x, z)) assert.equal(mooseGround(x, z), false, `moose ground on the beach at ${off(x, z)}`);
});

test("no deer is placed on the massif or walks onto it, chased or wandering; rabbits still may", () => {
  assert.equal(WORLD.grazers("deer", BOTTOM.x - 20, BOTTOM.z + 60), false);
  assert.equal(WORLD.grazers("rabbit", BOTTOM.x - 20, BOTTOM.z + 60), true);
  assert.equal(WORLD.grazers("deer", -40, 200), true, "the forest below it");
  // Placed: wherever the eagle is up the lift line, on the run and round the massif's foot.
  const line = (t: number) => [BOTTOM.x + (TOP.x - BOTTOM.x) * t, BOTTOM.z + (TOP.z - BOTTOM.z) * t] as const;
  for (let t = -0.4; t <= 1; t += 0.05) for (const side of [-60, -20, 0, 20, 60]) {
    const [x, z] = line(t);
    for (const a of populate([], x + side, z, office)) if (a.kind === "deer") assert.ok(rise(a.x, a.z) <= 0, `deer placed at ${off(a.x, a.z)}, ${rise(a.x, a.z).toFixed(1)} m up the massif`);
  }
  // Walking: the eagle comes up from the forest towards the massif's foot, chasing deer ahead of it uphill.
  let seen = 0, animals: Animal[] = [];
  for (let t = -0.6; t <= 0.2; t += 0.01) for (const side of [-40, 0, 40]) {
    const [x, z] = line(t), ex = x + side, ez = z - 20;
    animals = populate(animals, ex, ez, office);
    for (let k = 0; k < 10; k++) {
      stepAnimals(animals, ex, ez, 0.2, office);
      for (const a of animals) if (a.kind === "deer") { seen++; assert.ok(rise(a.x, a.z) <= 0, `deer walked to ${off(a.x, a.z)}`); }
    }
  }
  assert.ok(seen > 100, `deer below the massif were checked (${seen})`);
});
