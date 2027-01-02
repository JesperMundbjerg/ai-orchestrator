import assert from "node:assert/strict";
import { test } from "node:test";
import { AREAS } from "../src/ui/world/areas.ts";
import { MOUTHS, WORLDS } from "../src/ui/world/regions/deep/network.ts";
import { depthAt, depthColor, EXTENT, fit, layerAt, levelFor, sheetAt, span, tilesIn, toMap, turnOf, type Layer } from "../src/ui/world/minimap/frame.ts";
import { height, WATER } from "../src/ui/world/wilds/land.ts";
import { layNames, onWater, placesOn } from "../src/ui/world/minimap/places.ts";

const office = { frontDoor: { z: 17.6 } };
const both = ["over", "under"] as const;

test("a point of the world lands on the map where it is: up is -z, and all there is to show fits", () => {
  for (const layer of both) for (const [w, h] of [[1150, 800], [366, 760]] as const) {
    const b = EXTENT[layer], v = fit(b, w, h), [x0, y0] = toMap(v, b.minX, b.minZ), [x1, y1] = toMap(v, b.maxX, b.maxZ);
    assert.ok(x0 > -0.01 && y0 > -0.01 && x1 < w + 0.01 && y1 < h + 0.01);
    assert.ok(toMap(v, 0, -50)[1] < toMap(v, 0, 0)[1] && toMap(v, 50, 0)[0] > toMap(v, 0, 0)[0]);
  }
});

test("the arrow turns as the animal does", () => {
  for (const yaw of [0, 0.7, Math.PI / 2, 2.9, -2]) {
    // Player.tsx turns the animal by -yaw about y.
    const q = { x: 0, y: Math.sin(-yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    assert.ok(Math.abs(turnOf(q) - yaw) < 1e-9, `${yaw}`);
  }
});

test("the map goes under with him, and bobbing at the surface does not flip it", () => {
  let layer: Layer = "over";
  const seen = [3, -0.8, -0.95, -1.2, -0.9, -0.75, -0.6, -0.9].map((y) => (layer = layerAt(y, layer)));
  assert.deepEqual(seen, ["over", "over", "over", "under", "under", "under", "over", "over"]);
  assert.equal(depthAt(-28.8), 28);
  assert.equal(depthAt(4), 0);
  const light = (d: number) => depthColor(d).reduce((a, b) => a + b);
  for (let d = 0; d < 104; d += 4) assert.ok(light(d + 4) < light(d), `darker at ${d + 4} m`);
});

test("the small map's sheet always reaches past what it shows, and the large one's tiles cover it", () => {
  for (let x = -900; x < 900; x += 37) {
    const [ix, iz] = sheetAt(2, x, x * 1.7), s = span(2);
    for (const [v, i] of [[x, ix], [x * 1.7, iz]] as const) assert.ok(v - i * s >= s / 2 && (i + 2) * s - v >= s / 2);
  }
  const b = EXTENT.over, level = levelFor(1.3), s = span(level), tiles = tilesIn("over", level, b, 0, 0);
  for (const [x, z] of [[b.minX, b.minZ], [b.maxX - 1, b.maxZ - 1], [0, 0]] as const) assert.ok(tiles.some((t) => x >= t.ix * s && x < (t.ix + 1) * s && z >= t.iz * s && z < (t.iz + 1) * s));
});

test("every place of the Areas menu is on the map, once, on its own layer and inside it; so is every hall and lake", () => {
  const all = both.flatMap((layer) => placesOn(layer, office));
  for (const a of AREAS) {
    const on = all.filter((p) => p.area === a);
    assert.equal(on.length, 1, a.label);
    assert.equal(on[0]!.layer, a.place(office).under === undefined ? "over" : "under", a.label);
  }
  for (const id of Object.keys(WORLDS)) assert.ok(all.some((p) => p.reach && p.x === WORLDS[id as keyof typeof WORLDS].x && p.layer === "under"), id);
  for (const layer of both) assert.equal(placesOn(layer, office).filter((p) => p.kind === "lake").length, new Set(MOUTHS.map((m) => m.lake)).size);
  for (const p of all) { const b = EXTENT[p.layer]; assert.ok(p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ, p.label); }
});

test("names keep off each other, also where places lie close together and at the edge", () => {
  const at = [[200, 200], [203, 208], [196, 215], [392, 20], [4, 390]] as const;
  const boxes = layNames(at.map((p) => ({ at: p, w: 110, h: 28, pin: 6 })), 400, 400);
  for (const [i, a] of boxes.entries()) {
    assert.ok(a && a.x >= 0 && a.y >= 0 && a.x + a.w <= 400 && a.y + a.h <= 400);
    for (const b of boxes.slice(i + 1)) assert.ok(b && (a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y));
  }
});

test("a lake's name lies on open water, clear of the shore, in both layers", () => {
  const bounds = { minX: -26.4, maxX: 26.4, minZ: -22.6, maxZ: 20.6 };
  for (const layer of both) {
    const v = fit(EXTENT[layer], 1150, 800);
    for (const p of placesOn(layer, office).filter((q) => q.kind === "lake")) {
      const b = onWater(p, [{ w: p.label.length * 6.3, h: 16 }, { w: (p.label.length - 4) * 6.3 + 4, h: 29 }], layer, v, bounds, [], 1150, 800);
      assert.ok(b, `${p.label} has room, ${layer}`);
      // Nearer its own mouth than any other lake's.
      const x0 = v.x + (b.x + b.w / 2) / v.scale, z0 = v.z + (b.y + b.h / 2) / v.scale, near = MOUTHS.toSorted((m, n) => Math.hypot(m.x - x0, m.z - z0) - Math.hypot(n.x - x0, n.z - z0))[0]!;
      assert.equal(near.lake.toLowerCase(), p.label.toLowerCase());
      for (const x of [b.x, b.x + b.w / 2, b.x + b.w]) for (const y of [b.y, b.y + b.h]) assert.ok(height(v.x + x / v.scale, v.z + y / v.scale, bounds) < WATER, `${p.label}, ${layer}`);
    }
  }
});
