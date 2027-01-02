import { test } from "node:test";
import assert from "node:assert/strict";
import { CELL, WORLD, createRegistry, inside, type Region } from "../src/ui/world/regions/index.ts";
import { CHUNK, GRID, chunkAt, generate, height, type Chunk } from "../src/ui/world/wilds/land.ts";
import { massifMesh } from "../src/ui/world/regions/mountain/massif.ts";
import { gridIndex } from "../src/ui/world/wilds/terrainMesh.ts";
import { AREAS, areaById } from "../src/ui/world/areas.ts";
import { MOUTHS } from "../src/ui/world/regions/deep/network.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { generateBefore, heightBefore, massifBefore, type ChunkBefore } from "./land-before.fixture.ts";
import { assertRegionContract } from "./region-contract.fixture.ts";

const OFFICES = [planBuilding([], [], []).bounds, { minX: -24, maxX: 24, minZ: -22, maxZ: 21 }, { minX: -60, maxX: 60, minZ: -50, maxZ: 48 }];
const office = OFFICES[0]!;
const bytes = (a: Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
/** The caves under the land have no terrain of their own (regions/deep); only their mouths do. */
const caves = (id: string) => WORLD.byId(id)?.terrain === undefined && id !== "office";
/** Where no region but the mountain shapes the ground, the world must be exactly as it was before the registry. */
const before = (cx: number, cz: number) => WORLD.inChunk(cx, cz, CHUNK).every((r) => !r.terrain || r.id === "mountain");
const beforeAt = (x: number, z: number) => WORLD.overlapping({ minX: x, maxX: x, minZ: z, maxZ: z }).every((r) => !r.terrain || r.id === "mountain");
const INDEX = gridIndex(GRID, GRID);
function sameChunk(after: Chunk, was: ChunkBefore) {
  // Drawn with shared vertices since: the same triangles, corner by corner, in the same order.
  const corners = new Float32Array(INDEX.length * 3);
  INDEX.forEach((v, i) => corners.set(after.positions.subarray(v * 3, v * 3 + 3), i * 3));
  assert.ok(bytes(corners).equals(bytes(was.positions)), `triangles of ${after.key}`);
  assert.deepEqual(after.places, was.places, `places of ${after.key}`);
  assert.equal(after.wet, was.wet);
}

test("no visible change: every chunk over the mountain, its edges, the office and far away is the same ground and scenery, byte for byte, as before the registry", () => {
  const m = WORLD.byId("mountain")!.bounds;
  let compared = 0, snowy = 0, pines = 0, rocks = 0, grass = 0;
  for (const [i, o] of OFFICES.entries()) {
    // Every chunk of the mountain's bounds and two beyond, for the first office; for the others,
    // where the office's size matters: the lawn and the trail from its front door to the base.
    const [x0, z0] = chunkAt(i ? -200 : m.minX, i ? -80 : m.minZ), [x1, z1] = chunkAt(i ? 80 : m.maxX, i ? 260 : m.maxZ);
    for (let cz = z0 - 2; cz <= z1 + 2; cz++) for (let cx = x0 - 2; cx <= x1 + 2; cx++) {
      if (!before(cx, cz)) continue;
      const after = generate(cx, cz, o);
      sameChunk(after, generateBefore(cx, cz, o));
      compared++;
      snowy += Number(after.colors.some((v, k) => k % 4 === 3 && v > 200));
      for (const p of after.places) { pines += Number(p.kind === "pine"); rocks += Number(p.kind === "rock"); grass += Number(p.kind === "grass"); }
    }
  }
  for (const [cx, cz] of [[31, 21], [-940, 12], [3, 937], [-12, -300], [400, -400]] as const) { sameChunk(generate(cx, cz, office), generateBefore(cx, cz, office)); compared++; }
  // The comparison reached the snow, the forest, the rocks and the meadow.
  assert.ok(compared > 1200 && snowy > 200 && pines > 5000 && rocks > 1000 && grass > 20000, JSON.stringify({ compared, snowy, pines, rocks, grass }));
});

test("no visible change: heights at points everywhere, and the far massif, are exactly as before", () => {
  const m = WORLD.byId("mountain")!.bounds;
  let seed = 7;
  const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < 40_000; i++) {
    const x = m.minX - 60 + random() * (m.maxX - m.minX + 400), z = m.minZ - 300 + random() * (m.maxZ - m.minZ + 360);
    if (!beforeAt(x, z)) continue;
    assert.equal(height(x, z, office), heightBefore(x, z, office), `(${x}, ${z})`);
  }
  // On and just off each edge of the mountain's bounds.
  for (let f = 0; f <= 1; f += 1 / 256) for (const d of [-0.001, 0, 0.001]) {
    const x = m.minX + (m.maxX - m.minX) * f, z = m.minZ + (m.maxZ - m.minZ) * f;
    for (const [px, pz] of [[x, m.minZ + d], [x, m.maxZ + d], [m.minX + d, z], [m.maxX + d, z]] as const) if (beforeAt(px, pz)) assert.equal(height(px, pz, office), heightBefore(px, pz, office));
  }
  // Now built round its far bounds' corner, where the drawing places it, with shared vertices: the same triangles, exactly.
  const after = massifMesh(office), was = massifBefore(office), corner = WORLD.byId("mountain")!.far!.bounds;
  assert.ok(after.index.length > 30_000 && after.index.length * 3 === was.positions.length);
  after.index.forEach((v, k) => {
    assert.ok(after.positions[v * 3]! + corner.minX === was.positions[k * 3] && after.positions[v * 3 + 1] === was.positions[k * 3 + 1] && after.positions[v * 3 + 2]! + corner.minZ === was.positions[k * 3 + 2], `corner ${k}`);
  });
});

test("lookup by chunk: the office and the mountain meet at the front door, the summit is the mountain's, far away is no one's", () => {
  const ids = (cx: number, cz: number) => WORLD.inChunk(cx, cz, CHUNK).map((r) => r.id).filter((id) => !caves(id));
  assert.deepEqual(ids(0, 0), ["office", "mountain"]);
  assert.deepEqual(ids(...chunkAt(-270, 520)), ["mountain"]);
  assert.deepEqual(ids(...chunkAt(-20, -40)), ["office"]);
  assert.deepEqual(ids(100, -100), []);
  assert.deepEqual(WORLD.near(30000, -30000), []);
  // Every region whose bounds hold a point is found near it and in its chunk, in the registry's order.
  let seed = 3;
  const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < 5000; i++) {
    const x = -800 + random() * 1000, z = -200 + random() * 1300;
    const holding = WORLD.regions.filter((r) => inside(r.bounds, x, z));
    assert.deepEqual(WORLD.near(x, z).filter((r) => inside(r.bounds, x, z)), holding);
    assert.deepEqual(WORLD.inChunk(...chunkAt(x, z), CHUNK).filter((r) => inside(r.bounds, x, z)), holding);
  }
});

const box = (minX: number, maxX: number, minZ: number, maxZ: number) => ({ minX, maxX, minZ, maxZ });
const budget = { calls: 0, triangles: 0, instances: 0 };
const region = (id: string, bounds: Region["bounds"], terrain: Region["terrain"] = {}, areas: Region["areas"] = []): Region => ({ id, name: id, bounds, terrain, areas, budget });

test("overlapping regions blend in the registry's order: each is laid over the ones before it", () => {
  const office = planBuilding([], [], []).bounds;
  const red = [1, 0, 0];
  const raise = region("raise", box(0, 100, 0, 100), {
    height: (_x, _z, below) => below + 10,
    color: (out) => ((out[0] = red[0]!), (out[1] = red[1]!), (out[2] = red[2]!), true),
    snow: () => 0.3,
    scenery: (c) => c.kind !== "oak",
  }, [{ id: "raised", label: "Raised", hint: "up", place: () => ({ pos: [50, 50], yaw: 0 }) }]);
  const double = region("double", box(50, 150, 50, 150), {
    height: (_x, _z, below) => below * 2,
    color: (out) => ((out[2] = 1), true),
    snow: () => 0.7,
    scenery: (c) => ((c.kind = c.kind === "pine" ? "oak" : c.kind), true),
  }, [{ id: "doubled", label: "Doubled", hint: "twice", place: () => ({ pos: [100, 100], yaw: 0 }) }]);
  const ab = createRegistry([raise, double]), ba = createRegistry([double, raise]);
  // Only one holds the point: only it applies; neither: the ground's own.
  assert.equal(ab.height(20, 20, 1, office), 11);
  assert.equal(ab.height(120, 120, 1, office), 2);
  assert.equal(ab.height(200, 200, 1, office), 1);
  // Both: in order. The edge is inside (closed bounds).
  assert.equal(ab.height(75, 75, 1, office), 22);
  assert.equal(ba.height(75, 75, 1, office), 12);
  assert.equal(ab.height(100, 50, 1, office), 22);
  const c1 = [0, 0, 0], c2 = [0, 0, 0];
  assert.equal(ab.color(c1, 75, 75, 0, 0), true); assert.equal(ba.color(c2, 75, 75, 0, 0), true);
  assert.deepEqual(c1, [1, 0, 1]); assert.deepEqual(c2, [1, 0, 0]);
  const c3 = [0.5, 0.5, 0.5];
  assert.equal(ab.color(c3, 200, 200, 0, 0), false); assert.deepEqual(c3, [0.5, 0.5, 0.5]);
  // Snow is the most any region says, whatever the order.
  assert.equal(ab.snow(75, 75, 0), 0.7); assert.equal(ba.snow(75, 75, 0), 0.7); assert.equal(ab.snow(20, 20, 0), 0.3); assert.equal(ab.snow(200, 200, 0), 0);
  // Scenery: a later region sees what an earlier one made of the spot.
  const pine = () => ({ kind: "pine" as "pine" | "oak", x: 75, y: 0, z: 75, size: 1, yaw: 0, chance: 0 });
  const first = pine(), second = pine();
  assert.equal(ab.scenery(first, office), true); assert.equal(first.kind, "oak");
  assert.equal(ba.scenery(second, office), false);
  // Every lookup lists them in the registry's order, and so does the Areas menu.
  assert.deepEqual(ab.inChunk(2, 2, CHUNK).map((r) => r.id), ["raise", "double"]);
  assert.deepEqual(ba.inChunk(2, 2, CHUNK).map((r) => r.id), ["double", "raise"]);
  assert.deepEqual(ba.overlapping(box(-10, 500, -10, 500)).map((r) => r.id), ["double", "raise"]);
  assert.deepEqual(ab.areas.map((a) => a.id), ["raised", "doubled"]);
  assert.deepEqual(ba.areas.map((a) => a.id), ["doubled", "raised"]);
  // A region starting exactly on a lookup cell's edge is still found from the cell before.
  const edge = createRegistry([region("edge", box(CELL, CELL + 10, 0, 10), { height: (_x, _z, b) => b + 1 })]);
  assert.equal(edge.height(CELL, 5, 0, office), 1);
  assert.deepEqual(edge.inChunk(CELL / CHUNK - 1, 0, CHUNK).map((r) => r.id), ["edge"]);
});

test("an unknown area or region is nobody's; a region breaking the rules is refused when registered", () => {
  assert.equal(areaById("nowhere"), undefined);
  assert.equal(WORLD.area("nowhere"), undefined);
  assert.equal(WORLD.byId("nowhere"), undefined);
  const ok = region("ok", box(0, 10, 0, 10));
  assert.throws(() => createRegistry([ok, region("ok", box(20, 30, 0, 10))]), /registered twice/);
  const place = () => ({ pos: [5, 5] as [number, number], yaw: 0 });
  assert.throws(() => createRegistry([region("a", box(0, 10, 0, 10), {}, [{ id: "same", label: "A", hint: "a", place }]), region("b", box(0, 10, 0, 10), {}, [{ id: "same", label: "B", hint: "b", place }])]), /already another region's/);
  assert.throws(() => createRegistry([region("Not A Slug", box(0, 10, 0, 10))]), /slug/);
  assert.throws(() => createRegistry([region("flat", box(10, 0, 0, 10))]), /bounds/);
  assert.throws(() => createRegistry([region("endless", box(0, Infinity, 0, 10))]), /bounds/);
  assert.throws(() => createRegistry([{ ...ok, budget: undefined } as unknown as Region]), /budget/);
  assert.throws(() => createRegistry([{ ...ok, budget: { calls: -1, triangles: 0, instances: 0 } }]), /budget/);
  assert.throws(() => createRegistry([{ ...ok, far: { bounds: box(500, 600, 500, 600), cell: 8, drop: 0, covers: () => true } }]), /far mesh/);
  assert.throws(() => createRegistry([{ ...ok, scene: { root: "" } }]), /scene root/);
});

test("every region declares its budget, and those that draw declare a scene root to measure it on", () => {
  for (const r of WORLD.regions) {
    for (const v of [r.budget.calls, r.budget.triangles, r.budget.instances]) assert.ok(Number.isInteger(v) && v >= 0, r.id);
    if (r.scene) assert.ok(r.scene.root && r.budget.calls > 0 && r.budget.triangles > 0, `${r.id} draws, so it has a budget to keep`);
  }
  // The mountain: at most 15 calls (WILDS.md lists them), 183 instances; the office draws nothing in the wilds.
  assert.deepEqual(WORLD.byId("mountain")!.budget.calls, 15);
  assert.deepEqual(WORLD.byId("mountain")!.budget.instances, 183);
  assert.deepEqual(WORLD.byId("office")!.budget, budget);
});

test("every registered region keeps the contract; the Areas menu is the regions' entries, office first", () => {
  assert.deepEqual(WORLD.regions.map((r) => r.id), ["office", "mountain", "beach", "fishing", ...MOUTHS.map((m) => `mouth-${m.id}`), "tunnels", "glow-cavern", "atlantis", "the-deep"]);
  for (const r of WORLD.regions) assertRegionContract(r);
  assert.deepEqual(AREAS.map((a) => a.id), WORLD.regions.flatMap((r) => r.areas.map((a) => a.id)));
  assert.deepEqual(WORLD.byId("office")!.areas.map((a) => a.id), ["office", "front-door"]);
  assert.deepEqual(WORLD.byId("mountain")!.areas.map((a) => a.id), ["mountain", "lift-base"]);
  assert.deepEqual(WORLD.byId("beach")!.areas.map((a) => a.id), ["beach"]);
});
