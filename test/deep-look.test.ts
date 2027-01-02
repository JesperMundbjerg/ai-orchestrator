import { test } from "node:test";
import assert from "node:assert/strict";
import { bakeDeep, clearWay } from "../src/ui/world/regions/deep/look/bake.ts";
import { darknessOf, daylightAt, lobe, nearestOpenings, OPENINGS, type Opening } from "../src/ui/world/regions/deep/look/daylight.ts";
import { chooseGlows, GLOWS, type Chosen, type Glow } from "../src/ui/world/regions/deep/look/glow.ts";
import { fillNoise, SIZE } from "../src/ui/world/regions/deep/look/noise.ts";
import { IN, OUT, rockRelief } from "../src/ui/world/regions/deep/look/relief.ts";

/** A mouth four metres in radius, the cave running off along -z. */
const mouth: Opening = { at: { x: 0, y: -4, z: 0 }, dir: { x: 0, y: 0, z: -1 }, radius: 4 };

test("daylight falls off steadily into the cave, from full outside to dark", () => {
  let was = 2;
  for (let z = 8; z > -80; z -= 0.5) {
    const l = lobe(mouth, 0, -4, z);
    assert.ok(l <= was + 1e-9, `brighter further in, at ${z}`);
    assert.ok(Math.abs(l - was) < 0.2 || was === 2, `a jump at ${z}`);
    was = l;
  }
  assert.ok(lobe(mouth, 0, -4, 6) > 0.99);
  assert.equal(darknessOf(daylightAt(0, -4, 4, -0.8, [mouth])), 0);
  assert.ok(darknessOf(daylightAt(0, -4, -60, -0.8, [mouth])) > 0.95);
});

test("the heap round a lake's mouth stands in the lake's own daylight, down to its foot; the rock under it does not", () => {
  const lake: Opening = { at: { x: 0, y: -8, z: 0 }, dir: { x: 0, y: -1, z: 0 }, radius: 4.4 };
  for (const y of [-6, -8, -9.5]) assert.ok(lobe(lake, 8, y, 0) > 0.95, `dark at ${y}`);
  assert.ok(lobe(lake, 0, -14, 0) < 0.75);
  assert.ok(lobe(lake, 8, -22, 0) < 0.5);
  // A window in a tunnel's ceiling lies under the land: no light beside it.
  assert.ok(lobe({ ...lake, strength: 0.7 }, 8, -9, 0) < 0.2);
  // And the walls' bake agrees, though the heap hides the mouth from its own foot.
  const light = bakeDeep(() => 0, [lake], [8, -9, 0], [1, 0, 0]);
  assert.ok(light[0]! > 0.95);
});

test("with no opening registered it is open water: only the depth takes the light", () => {
  assert.equal(daylightAt(0, -0.8, 0, -0.8, []), 1);
  assert.ok(daylightAt(0, -10, 0, -0.8, []) < daylightAt(0, -4, 0, -0.8, []));
});

test("of many openings the shader gets the nearest ones", () => {
  const list = Array.from({ length: 9 }, (_, i): Opening => ({ ...mouth, at: { x: i * 30, y: -4, z: 0 } }));
  const out: Opening[] = [];
  nearestOpenings({ x: 121, y: -4, z: 0 }, out, list);
  assert.equal(out.length, OPENINGS);
  assert.deepEqual(out.map((o) => o.at.x / 30).sort(), [3, 4, 5, 6]);
  assert.equal(out[0]!.at.x, 120);
});

test("no glow pops as the eye swims past many: each one's light changes smoothly, also where the chosen change", () => {
  const all = Array.from({ length: 40 }, (_, i): Glow => ({ at: { x: (i * 37) % 60, y: (i * 13) % 7, z: (i * 53) % 60 }, color: [0.2, 0.9, 0.5 + (i % 5) * 0.2], reach: 8 }));
  const chosen: Chosen[] = [];
  let before = new Map<Glow, number>();
  for (let t = 0; t <= 60; t += 0.02) {
    chooseGlows({ x: t, y: 3, z: 30 + 10 * Math.sin(t / 9) }, chosen, all);
    assert.ok(chosen.length <= GLOWS);
    const now = new Map(chosen.map((c) => [c.glow, c.weight]));
    if (t) for (const g of new Set([...before.keys(), ...now.keys()])) assert.ok(Math.abs((now.get(g) ?? 0) - (before.get(g) ?? 0)) < 0.06, `a jump at ${t}`);
    before = now;
  }
});

test("few glows are all lit in full", () => {
  const chosen: Chosen[] = [];
  chooseGlows({ x: 0, y: 0, z: 0 }, chosen, [{ at: { x: 1, y: 0, z: 0 }, color: [1, 1, 1], reach: 5 }, { at: { x: 30, y: 0, z: 0 }, color: [1, 1, 1], reach: 5 }]);
  assert.deepEqual(chosen.map((c) => c.weight), [1, 1]);
});

test("the relief stays within what swimming and the camera count on", () => {
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < 20000; i++) {
    const v = rockRelief((i * 7.31) % 97, -((i * 3.17) % 40), (i * 5.77) % 89);
    low = Math.min(low, v); high = Math.max(high, v);
  }
  assert.ok(low >= -IN && high <= OUT, `${low} to ${high}`);
  assert.ok(high - low > 0.8, "and is no smooth tube");
});

/** A straight cave four metres in radius along z, with a side pocket hidden from the mouth. */
const cave = (x: number, y: number, z: number) => Math.max(4 - Math.hypot(x, y + 4), 2.5 - Math.hypot(x - 9, y + 4, z + 20), 1.2 - Math.hypot(Math.max(0, Math.abs(x - 5) - 3), y + 4, z + 20));

test("the bake: a wall in sight of the mouth is lighter than one round the corner", () => {
  assert.equal(clearWay(cave, 0, -4, -20, 0, -4, 2), 1);
  assert.equal(clearWay(cave, 9, -4, -20, 0, -4, 2), 0);
  const aDeep = bakeDeep(cave, [mouth], [0, -8, -20, 9, -6.5, -20], [0, 1, 0, 0, 1, 0]);
  assert.ok(aDeep[0]! > aDeep[2]! * 1.5, `${aDeep}`);
  for (const v of aDeep) assert.ok(v >= 0 && v <= 1);
});

test("the stone's noise tiles: its first and last layers meet", () => {
  const data = new Uint8Array(SIZE ** 3 * 4), layer = SIZE * SIZE * 4;
  fillNoise(data, 0, 2); fillNoise(data, SIZE - 1, SIZE);
  let apart = 0, near = 0;
  for (let i = 3; i < layer; i += 4) { apart += Math.abs(data[i]! - data[(SIZE - 1) * layer + i]!); near += Math.abs(data[i]! - data[layer + i]!); }
  assert.ok(apart < near * 1.5, `${apart} across the seam, ${near} inside`);
});
