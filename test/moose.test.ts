// The mountain's moose (regions/mountain/moose.ts): where they live, what is drawn, and that walking,
// grazing or moving away from the eagle and skiers never takes one onto the run, the lift line, the
// queue at the bottom station or anywhere a region keeps grazers off.
import assert from "node:assert/strict";
import test from "node:test";
import { planBuilding } from "../src/ui/world/building.ts";
import { WORLD } from "../src/ui/world/regions/index.ts";
import { BOTTOM, liftDistance, rise, runDistance } from "../src/ui/world/regions/mountain/mountain.ts";
import { LIFT_CLEAR, MOOSE_HIGH, MOOSE_LOW, MOOSE_SHOWN, QUEUE_CLEAR, RUN_CLEAR, mooseGround, mooseHomes, settle, shownMoose, stepMoose } from "../src/ui/world/regions/mountain/moose.ts";

const office = planBuilding([], [], []).bounds;
const off = (x: number, z: number) => `(${x.toFixed(1)}, ${z.toFixed(1)})`;
const safe = (x: number, z: number) => {
  assert.ok(mooseGround(x, z), `moose at ${off(x, z)} is off moose ground`);
  assert.ok(runDistance(x, z) >= RUN_CLEAR, `moose at ${off(x, z)} is on the run`);
  assert.ok(liftDistance(x, z) >= LIFT_CLEAR, `moose at ${off(x, z)} is under the lift`);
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

test("moose keep to the grazers' rules: never where a region keeps deer off (the beach)", () => {
  for (const a of mooseHomes()) assert.equal(WORLD.grazers("deer", a.x, a.z), true);
  const beach = WORLD.regions.find((r) => r.id === "beach")!.bounds;
  for (let x = beach.minX; x <= beach.maxX; x += 6) for (let z = beach.minZ; z <= beach.maxZ; z += 6)
    if (!WORLD.grazers("deer", x, z)) assert.equal(mooseGround(x, z), false, `moose ground on the beach at ${off(x, z)}`);
});
