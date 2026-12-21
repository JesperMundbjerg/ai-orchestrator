// Riding past the animals (docs/WILDS.md, "Riding past the animals"): the deer and the moose seen from a
// moving view keep who they are and move smoothly. The population's edge dissolves animals in and out
// rather than popping them; an animal keeps its level of detail across a band; a walker at the edge of
// its ground turns along it instead of stopping and starting; and the moose drawn from the chair never
// pop in a swap or trade models as their order changes.
import assert from "node:assert/strict";
import test from "node:test";
import { planBuilding } from "../src/ui/world/building.ts";
import { ANIMAL_KEEP, ANIMAL_RADIUS, APPEAR, LOD_BAND, MAX_ANIMALS, fade, lodOf, populate, stepCervid, type Animal } from "../src/ui/world/wilds/animals.ts";
import { MOOSE_NEAR, MOOSE_NEAR_MOST, MOOSE_SHOWN, besideLift, mooseHomes, mooseShows, nearMoose, settle, shownMoose } from "../src/ui/world/regions/mountain/moose.ts";
import { WATER, ground } from "../src/ui/world/wilds/land.ts";

const office = planBuilding([], [], []).bounds;

test("walking on, the animals already here keep who they are, newcomers dissolve in, leavers dissolve out", () => {
  let x = 0, z = 400, animals = populate([], x, z, office);
  assert.ok(animals.length > 0 && animals.every((a) => a.show === 1), "a view with none yet is filled at once");
  const seen = new Map(animals.map((a) => [a.id, a]));
  for (let i = 0; i < 200; i++) {
    z += 0.5; // a steady ride: half a metre a step
    const before = new Map(animals.map((a) => [a.id, a]));
    animals = populate(animals, x, z, office);
    assert.ok(animals.length <= MAX_ANIMALS);
    for (const a of animals) {
      const was = before.get(a.id);
      if (was) assert.equal(a, was, `${a.id} is the same animal, not made anew`);
      else assert.equal(a.show, 0, `${a.id} joins unseen and dissolves in`);
      if (seen.has(a.id) && !was) assert.ok(Math.hypot(a.x - x, a.z - z) < ANIMAL_RADIUS, "an animal comes back only from within the window");
      seen.set(a.id, a);
    }
    const shown = new Map(animals.map((a) => [a.id, a.show ?? 1]));
    animals = fade(animals, x, z, 0.1);
    for (const [id, s] of shown) {
      const a = animals.find((b) => b.id === id);
      // Dropped only once dissolved out (or past ANIMAL_KEEP); never more than a step's dissolve at a time.
      if (!a) assert.ok(s <= 0.1 / APPEAR + 1e-9, `${id} vanished while ${s.toFixed(2)} of it was drawn`);
      else assert.ok(Math.abs((a.show ?? 1) - s) <= 0.1 / APPEAR + 1e-9);
    }
  }
  const far = { id: "far", kind: "deer", x: 0, z: z + ANIMAL_KEEP + 1, y: 0, yaw: 0, homeX: 0, homeZ: 0, phase: 0, fleeing: false, show: 1 } satisfies Animal;
  assert.deepEqual(fade([far], x, z, 0.01), [], "past ANIMAL_KEEP it goes at once (a teleport)");
});

test("an animal keeps its level of detail across the band either side of the boundary", () => {
  assert.equal(lodOf(undefined, 21, 22), 0);
  assert.equal(lodOf(undefined, 23, 22), 1);
  assert.equal(lodOf(0, 22 + LOD_BAND - 0.1, 22), 0);
  assert.equal(lodOf(0, 22 + LOD_BAND + 0.1, 22), 1);
  assert.equal(lodOf(1, 22 - LOD_BAND + 0.1, 22), 1);
  assert.equal(lodOf(1, 22 - LOD_BAND - 0.1, 22), 0);
  // Wobbling about the boundary swaps once at most.
  let lod: number | undefined, swaps = 0;
  for (let i = 0; i < 200; i++) { const next = lodOf(lod, 22 + Math.sin(i * 0.7) * 2, 22); if (lod !== undefined && next !== lod) swaps++; lod = next; }
  assert.ok(swaps <= 1, `${swaps} swaps`);
});

test("a deer walking into the edge of its ground turns along it, never stopping and starting from frame to frame", () => {
  // Dry ground on land, its edge the line x = edge: the deer walks home's circle across it.
  let z = 400;
  while (ground(0, z, office) <= WATER + 1) z += 4;
  const edge = 1, habitat = (nx: number) => nx < edge;
  const a: Animal = { id: "edge", kind: "deer", x: edge - 0.3, z, y: 0, yaw: Math.PI / 2, homeX: edge + 3, homeZ: z, phase: 0.5, fleeing: false, clip: "walk", t: 0, scale: 1 };
  let flips = 0, last = a.clip, since = 0, shortest = Infinity;
  for (let i = 0; i < 60 * 6; i++) {
    stepCervid(a, "deer", 1e4, 1e4, 1 / 60, office, habitat);
    since += 1 / 60;
    assert.ok(a.x < edge, "stays on its ground");
    if (a.clip !== last) { flips++; shortest = Math.min(shortest, since); since = 0; last = a.clip; }
  }
  assert.ok(flips <= 3, `${flips} clip changes in its 6 s walk bout`);
  assert.ok(shortest >= 0.3, `a clip lasted only ${shortest.toFixed(2)} s`);
});

test("riding up the lift, the moose are drawn without a pop, each swapping to the near model once", () => {
  const moose = settle(mooseHomes(), office), lods = new Map<string, number[]>(), shows: number[] = [];
  let lastShows = new Map<string, number>();
  for (let up = 0; up < 240; up += 0.2) {
    const { x, z } = besideLift(up, 0), shown = shownMoose(moose, x, z);
    for (let i = 0; i < moose.length; i++) if (!shown.includes(i)) moose[i]!.lod = undefined;
    nearMoose(moose, shown, x, z);
    mooseShows(moose, shown, x, z, shows);
    assert.ok(shown.filter((i) => moose[i]!.lod === 0).length <= MOOSE_NEAR_MOST);
    const now = new Map<string, number>();
    shown.forEach((i, k) => {
      const a = moose[i]!;
      now.set(a.id, shows[k]!);
      lods.set(a.id, [...(lods.get(a.id) ?? []), a.lod!]);
      if (a.lod === 0) assert.ok(Math.hypot(a.x - x, a.z - z) < MOOSE_NEAR + LOD_BAND);
    });
    // One that joins or leaves the shown is all but invisible then; a step changes how much of one is drawn only a little.
    for (const [id, s] of now) assert.ok(Math.abs(s - (lastShows.get(id) ?? 0)) < 0.1 || !lastShows.size, `${id} popped to ${s.toFixed(2)} at ${up.toFixed(1)} m`);
    for (const [id, s] of lastShows) if (!now.has(id)) assert.ok(s < 0.1, `${id} vanished at ${s.toFixed(2)}`);
    lastShows = now;
    assert.ok(shown.length <= MOOSE_SHOWN);
  }
  for (const [id, l] of lods) {
    const swaps = l.filter((v, i) => i > 0 && v !== l[i - 1]).length;
    assert.ok(swaps <= 2, `${id} swapped model ${swaps} times`);
  }
});
