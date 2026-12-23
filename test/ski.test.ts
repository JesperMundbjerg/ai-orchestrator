import { test } from "node:test";
import assert from "node:assert/strict";
import { CHUNK, WATER, chunkAt, generate, ground, height } from "../src/ui/world/wilds/land.ts";
import { BOTTOM, MASSIF, PISTE_HALF_WIDTH, RUN, RUN_LENGTH, SUMMIT, TOP, clearOfRuns, liftDistance, rise, runDistance, snowWeight, treeAllowed } from "../src/ui/world/regions/mountain/mountain.ts";
import { CHAIRS, CLEARANCE, HANGER, LIFT_SPEED, POSE, SEAT, SKIERS, STATION_CABLE, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { HAND_OVER, HAZE_MAX, hazeAmount } from "../src/ui/world/wilds/haze.ts";
import { MASSIF_CELL, MASSIF_DROP, massifMesh } from "../src/ui/world/regions/mountain/massif.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);

test("the mountain rises a short flight from the office and leaves the office and its walk alone", () => {
  const peak = height(SUMMIT.x, SUMMIT.z, office);
  assert.ok(peak > 120, `summit ${peak}`);
  assert.ok(Math.hypot(SUMMIT.x, SUMMIT.z) < 700, "well under a minute's flight");
  for (let x = office.minX - 40; x <= office.maxX + 40; x += 4) for (let z = office.minZ - 40; z <= office.maxZ + 40; z += 4) assert.equal(rise(x, z), 0);
  // The existing 1 km walk east along x = 0 to the south never meets it.
  for (let z = -1000; z <= 0; z += 5) assert.equal(rise(0, z), 0);
  assert.equal(rise(MASSIF.maxX + 1, 500), 0);
  assert.equal(rise(-300, MASSIF.minZ - 1), 0);
});

test("on the massif the chunks still join on every edge and match the shared height function", () => {
  for (const [x, z] of [[SUMMIT.x, SUMMIT.z], [BOTTOM.x, BOTTOM.z], [TOP.x, TOP.z], [-200, 330]] as const) {
    const [cx, cz] = chunkAt(x, z);
    const here = generate(cx, cz, office).positions, east = generate(cx + 1, cz, office).positions;
    const edge = (p: Float32Array, at: number) => { const m = new Map<number, number>(); for (let i = 0; i < p.length; i += 3) if (p[i] === at) m.set(p[i + 2]!, p[i + 1]!); return [...m].sort((a, b) => a[0] - b[0]); };
    assert.deepEqual(edge(here, CHUNK), edge(east, 0));
    for (let i = 0; i < here.length; i += 3) assert.equal(here[i + 1], Math.fround(height(here[i]! + cx * CHUNK, here[i + 2]! + cz * CHUNK, office)));
  }
});

test("snow on the upper slopes and the run, none on the meadow; the base is dry", () => {
  assert.equal(snowWeight(SUMMIT.x, SUMMIT.z, height(SUMMIT.x, SUMMIT.z, office)), 1);
  for (let i = 0; i < RUN.length; i += 20) assert.ok(snowWeight(RUN[i]!, RUN[i + 1]!, height(RUN[i]!, RUN[i + 1]!, office)) > 0.9, `run sample ${i}`);
  assert.equal(snowWeight(60, 60, height(60, 60, office)), 0);
  for (let dx = -40; dx <= 40; dx += 4) for (let dz = -40; dz <= 40; dz += 4) assert.ok(ground(BOTTOM.x + dx, BOTTOM.z + dz, office) > WATER + 0.5);
});

test("the piste is skiable: descends top to bottom and is never steeper than 35°", () => {
  let last = Infinity, steepest = 0;
  for (let i = 0; i + 4 < RUN.length; i += 4) {
    const a = ground(RUN[i]!, RUN[i + 1]!, office), b = ground(RUN[i + 4]!, RUN[i + 5]!, office);
    steepest = Math.max(steepest, Math.atan2(a - b, Math.hypot(RUN[i + 4]! - RUN[i]!, RUN[i + 5]! - RUN[i + 1]!)));
    if (i < RUN.length * 0.85) { assert.ok(a < last + 1, `climbs at ${i}`); last = a; }
  }
  assert.ok(steepest < (35 * Math.PI) / 180, `steepest ${steepest}`);
  assert.ok(ground(RUN[0]!, RUN[1]!, office) - ground(RUN.at(-2)!, RUN.at(-1)!, office) > 80);
  assert.ok(RUN_LENGTH > 250);
});

test("trees and rocks keep off the run, the lift line and the trail from the door; forest thins with height", () => {
  for (let i = 0; i < RUN.length; i += 6) assert.equal(treeAllowed(RUN[i]!, RUN[i + 1]!, 20, 0, office.maxZ), false);
  for (let t = 0; t <= 1; t += 0.05) {
    assert.equal(treeAllowed(BOTTOM.x + (TOP.x - BOTTOM.x) * t, BOTTOM.z + (TOP.z - BOTTOM.z) * t, 20, 0, office.maxZ), false);
    assert.equal(treeAllowed(BOTTOM.x * t, office.maxZ + (BOTTOM.z - office.maxZ) * t, 1, 0, office.maxZ), false);
  }
  const off = { x: -330, z: 300 };
  assert.ok(clearOfRuns(off.x, off.z));
  assert.equal(treeAllowed(off.x, off.z, 30, 0.1, office.maxZ), true);
  assert.equal(treeAllowed(off.x, off.z, 110, 0.1, office.maxZ), false);
  assert.ok(runDistance(RUN[40]!, RUN[41]!) < 0.01 && runDistance(RUN[40]! + PISTE_HALF_WIDTH + 10, RUN[41]!) > PISTE_HALF_WIDTH);
  assert.ok(liftDistance((BOTTOM.x + TOP.x) / 2, (BOTTOM.z + TOP.z) / 2) < 0.01);
  let placed = 0;
  for (let cx = -9; cx <= -3; cx++) for (let cz = 5; cz <= 16; cz++) for (const p of generate(cx, cz, office).places) {
    placed++;
    if (p.kind === "pine" || p.kind === "oak" || p.kind === "rock") assert.ok(runDistance(p.x, p.z) > PISTE_HALF_WIDTH && liftDistance(p.x, p.z) > 8, `${p.kind} at ${p.x},${p.z}`);
  }
  assert.ok(placed > 100);
});

test("the lift: towers keep the cable clear of the snow, chairs evenly spaced and moving continuously", () => {
  const { supports } = area;
  assert.ok(supports.length >= 5);
  assert.ok(Math.abs(supports[0]!.cable - supports[0]!.ground - STATION_CABLE) < 1e-9);
  for (let s = 0; s <= area.line; s += 2) {
    const edge = Math.min(s, area.line - s);
    const need = edge > 30 ? CLEARANCE - 0.05 : STATION_CABLE - 0.05;
    const x = BOTTOM.x + ((TOP.x - BOTTOM.x) * s) / area.line, z = BOTTOM.z + ((TOP.z - BOTTOM.z) * s) / area.line;
    assert.ok(area.cableAt(s) - ground(x, z, office) >= need - 1.5, `clearance at ${s}`);
  }
  const p = placement(), q = placement();
  for (let t = 0; t < area.period; t += 0.5) {
    area.chairAt(0, t, p); area.chairAt(0, t + 0.05, q);
    assert.ok(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < LIFT_SPEED * 0.05 * 3 + 0.05, `chair jumps at ${t}`);
  }
  // Neighbouring chairs are one spacing apart in time along the loop.
  area.chairAt(1, 0, p); area.chairAt(0, area.loop / CHAIRS / LIFT_SPEED, q);
  assert.ok(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-6);
});

test("skiers ride, carve, queue and board again, continuously and never through each other's seat", () => {
  const p = placement(), q = placement(), c = placement();
  const kinds = new Set<number>();
  for (let i = 0; i < SKIERS; i++) {
    let worst = 0;
    for (let t = 0; t < area.period * 1.05; t += 0.05) {
      area.skierAt(i, t, p); area.skierAt(i, t + 0.05, q); kinds.add(p.kind);
      worst = Math.max(worst, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z));
      for (const v of [p.x, p.y, p.z, p.yaw, p.pitch, p.roll]) assert.ok(Number.isFinite(v));
      if (p.kind !== POSE.sit) assert.ok(Math.abs(p.y - ground(p.x, p.z, office)) < 1e-9, "feet on the snow");
      assert.ok(Math.abs(p.roll) <= 0.85);
    }
    assert.ok(worst < 1.2, `skier ${i} jumps ${worst} m in 50 ms`);
    // At boarding they are on their own chair's seat.
    const board = area.period - area.lap(i, 0);
    area.skierAt(i, board + 1, p); area.chairAt(area.skiers[i]!.chair, board + 1, c);
    assert.equal(p.kind, POSE.sit);
    assert.ok(Math.abs(Math.hypot(p.x - c.x, p.z - c.z) - SEAT) < 1e-6 && Math.abs(c.y - HANGER - p.y) < 1e-9);
    assert.ok(area.skiers[i]!.wait >= 0, "the run and skate fit inside one lap");
  }
  assert.deepEqual([...kinds].sort(), [POSE.ski, POSE.stand, POSE.sit]);
  const seats = new Set(area.skiers.map((k) => `${k.chair}:${k.seat}`));
  assert.equal(seats.size, SKIERS);
});

test("the queue keeps order: whoever boards sooner stands nearer the loading point", () => {
  for (const t of [0, 37, 91, 140]) {
    const queued = [] as { left: number; d: number }[];
    for (let i = 0; i < SKIERS; i++) {
      const tau = area.lap(i, t), left = area.period - tau, p = area.skierAt(i, t, placement());
      if (left < 10 && p.kind === POSE.stand) queued.push({ left, d: Math.hypot(p.x - BOTTOM.x, p.z - BOTTOM.z) });
    }
    queued.sort((a, b) => a.left - b.left);
    for (let k = 1; k < queued.length; k++) assert.ok(queued[k]!.d >= queued[k - 1]!.d - 1, `queue order at ${t}`);
  }
});

test("haze softens the high mountain with distance but never whites it out; low ground keeps the scene fog", () => {
  assert.equal(hazeAmount(400, 2, 0.3), 0.3);
  assert.ok(hazeAmount(200, 80, 1) < hazeAmount(800, 80, 1));
  assert.ok(hazeAmount(5000, 120, 1) <= HAZE_MAX);
  assert.ok(hazeAmount(600, 100, 1) < 0.5, "a landmark from the door");
});

test("the far massif is a lowered copy of the mountain beyond the near chunks", () => {
  const { positions, colors, index } = massifMesh(office);
  assert.equal(positions.length / 3, colors.length / 4);
  assert.ok(index.length / 3 < 40000, "triangle budget");
  for (let i = 0; i < positions.length; i += 3 * 97) {
    // Built round the massif's corner (its far bounds), where the drawing places it.
    const x = positions[i]! + MASSIF.minX, y = positions[i + 1]!, z = positions[i + 2]! + MASSIF.minZ;
    assert.ok(x >= MASSIF.minX && x <= MASSIF.maxX + MASSIF_CELL && z >= MASSIF.minZ && z <= MASSIF.maxZ + MASSIF_CELL);
    assert.ok(Math.abs(y - (height(x, z, office) - MASSIF_DROP)) < 1e-3);
  }
  assert.ok(HAND_OVER < 128);
});
