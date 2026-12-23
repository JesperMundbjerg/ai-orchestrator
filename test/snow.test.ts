import { test } from "node:test";
import assert from "node:assert/strict";
import { planBuilding } from "../src/ui/world/building.ts";
import { CHUNK, GRID, chunkAt, generate, ground, groundAt, height, type Chunk } from "../src/ui/world/wilds/land.ts";
import { ACROSS, BYTES_PER_VERTEX, buffersOf, gridIndex, newGround } from "../src/ui/world/wilds/terrainMesh.ts";
import { MASSIF_DROP, massifMesh } from "../src/ui/world/regions/mountain/massif.ts";
import { MASSIF, PISTE_HALF_WIDTH, RUN, SUMMIT, acrossRun, runDistance, skiableSnow } from "../src/ui/world/regions/mountain/mountain.ts";

const office = planBuilding([], [], []).bounds, SIDE = GRID + 1, STEP = CHUNK / GRID, INDEX = gridIndex(GRID, GRID);
const PLACES = [[SUMMIT.x, SUMMIT.z], [-162, 338], [-138, 200], [-60, 330], [40, 420], [-300, 470], [8, -108]] as const;
const vertex = (c: Chunk, i: number) => [c.positions[i * 3 + 1], ...c.form.subarray(i * 4, i * 4 + 4), ...c.colors.subarray(i * 4, i * 4 + 4), ...c.covers.subarray(i * 4, i * 4 + 4)];

test("no seam: neighbouring chunks agree on height, light, colour and cover along their whole edge", () => {
  for (const [x, z] of PLACES) {
    const [cx, cz] = chunkAt(x, z), here = generate(cx, cz, office), east = generate(cx + 1, cz, office), south = generate(cx, cz + 1, office);
    for (let k = 0; k < SIDE; k++) {
      assert.deepEqual(vertex(here, k * SIDE + GRID), vertex(east, k * SIDE));
      assert.deepEqual(vertex(here, GRID * SIDE + k), vertex(south, k));
    }
  }
});

test("nothing floats or sinks: ground() is the drawn triangle's height, all over a chunk", () => {
  for (const [x, z] of PLACES) {
    const [cx, cz] = chunkAt(x, z), { positions: p } = generate(cx, cz, office);
    for (let t = 0; t < INDEX.length; t += 3) for (const [a, b] of [[0.2, 0.3], [0.6, 0.1], [0.1, 0.85], [1 / 3, 1 / 3]] as const) {
      const w = [a, b, 1 - a - b], at = [0, 1, 2].map((k) => w.reduce((sum, v, i) => sum + v * p[INDEX[t + i]! * 3 + k]!, 0));
      assert.ok(Math.abs(ground(cx * CHUNK + at[0]!, cz * CHUNK + at[2]!, office) - at[1]!) < 1e-4);
    }
  }
});

test("the far mountain is the same mountain: lit by the same slopes, under the same snow and rock", () => {
  const far = massifMesh(office);
  let compared = 0;
  for (let i = 0; i < far.positions.length / 3; i += 53) {
    const x = MASSIF.minX + far.positions[i * 3]!, z = MASSIF.minZ + far.positions[i * 3 + 2]!;
    const sx = (height(x + 4, z, office) - height(x - 4, z, office)) / 8, sz = (height(x, z + 4, office) - height(x, z - 4, office)) / 8, n = 1 / Math.hypot(1, sx, sz);
    assert.ok(Math.abs(far.form[i * 4]! / 32767 + sx * n) < 1e-4 && Math.abs(far.form[i * 4 + 1]! / 32767 + sz * n) < 1e-4);
    assert.ok(Math.abs(far.positions[i * 3 + 1]! + MASSIF_DROP - height(x, z, office)) < 1e-3);
    // What is drawn as snow is what the skis run on.
    const y = height(x, z, office), snow = far.colors[i * 4 + 3]! / 255, rock = far.covers[i * 4]! / 255;
    if (Math.abs(snow - 0.5) > 0.01 && Math.abs(rock - 0.5) > 0.01) { assert.equal(snow > 0.5 && rock < 0.5, skiableSnow(x, z, y, Math.hypot(sx, sz))); compared++; }
  }
  assert.ok(compared > 100);
});

test("the corduroy follows the run: metres across it, signed, and in step over every groomed triangle", () => {
  for (let i = 20; i < RUN.length / 2 - 20; i += 7) {
    const x = RUN[i * 2]!, z = RUN[i * 2 + 1]!, dx = RUN[i * 2 + 2]! - x, dz = RUN[i * 2 + 3]! - z, l = Math.hypot(dx, dz);
    // Right of the way down (offPiste.ts's frame), then left.
    for (const s of [8, -8]) assert.ok(Math.abs(acrossRun(x - (dz / l) * s, z + (dx / l) * s) - s) < 0.3);
  }
  for (let cx = -8; cx <= -3; cx++) for (let cz = 5; cz <= 14; cz++) {
    const c = generate(cx, cz, office);
    for (let v = 0; v < SIDE * SIDE; v++) {
      const x = cx * CHUNK + c.positions[v * 3]!, z = cz * CHUNK + c.positions[v * 3 + 2]!, d = runDistance(x, z);
      if (d < PISTE_HALF_WIDTH + 5) assert.ok(Math.abs(Math.abs(c.form[v * 4 + 2]! / 32767) * ACROSS - d) < 0.01);
    }
  }
});

test("less memory than one colour a triangle took: under a sixth a chunk, a quarter for the massif", () => {
  const size = (b: ArrayBuffer[]) => b.reduce((n, v) => n + v.byteLength, 0);
  const chunk = size(buffersOf(generate(-6, 10, office))), far = massifMesh(office);
  assert.equal(chunk, SIDE * SIDE * BYTES_PER_VERTEX);
  assert.ok(chunk < (GRID * GRID * 6 * 36) / 6);
  assert.ok(size(buffersOf(far)) + far.index.byteLength < (far.index.length * 24) / 3);
  assert.equal(far.index.reduce((a, b) => Math.max(a, b), 0), far.positions.length / 3 - 1);
  assert.ok(STEP === 4 && INDEX.length === GRID * GRID * 6);
});

test("a region that writes only its bare colour has no snow, rock or run on it, whatever was written before", () => {
  const g = newGround(), summit = height(SUMMIT.x, SUMMIT.z, office);
  for (const [x, z] of [[8, -108], [60, 60]] as const) {
    groundAt(g, SUMMIT.x, SUMMIT.z, summit, 0.2);
    assert.ok(g[3] > 0.9);
    groundAt(g, x, z, height(x, z, office), 0.1);
    assert.deepEqual(g.slice(3), [0, 0, 0, 0, 0]);
  }
  // The beach's sand reaches the drawn vertices as its own colour, bare.
  const c = generate(...chunkAt(8, -108), office);
  for (let i = 0; i < SIDE * SIDE; i++) assert.deepEqual([c.colors[i * 4 + 3], ...c.covers.subarray(i * 4, i * 4 + 4)], [0, 0, 0, 0, 0]);
});
