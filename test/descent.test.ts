import { test } from "node:test";
import assert from "node:assert/strict";
import { GAUGE, LIFT_SPEED, POSE, QUEUE, SKIERS, SkiArea, placement } from "../src/ui/world/wilds/ski.ts";
import { descend, pairAt, skiAt } from "../src/ui/world/wilds/descent.ts";
import { board, seatAt } from "../src/ui/world/wilds/ride.ts";
import { seatPose, skiPose } from "../src/ui/world/wilds/liftRide.ts";
import { ground } from "../src/ui/world/wilds/land.ts";
import { BOTTOM, PISTE_HALF_WIDTH, TOP, runDistance } from "../src/ui/world/wilds/mountain.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);
const T = 1234.5;
const unload = area.gripAt(area.line, placement());

test("the pair stands on the snow at the top station, beside the unload point and clear of the skiers stepping off", () => {
  const pair = pairAt(area);
  assert.ok(Math.hypot(pair.x - TOP.x, pair.z - TOP.z) < 8, "at the top station");
  const fromUnload = Math.hypot(pair.x - unload.x, pair.z - unload.z);
  assert.ok(fromUnload > 3 && fromUnload < 6, `beside the unload point (${fromUnload.toFixed(1)} m)`);
  assert.equal(pair.y, ground(pair.x, pair.z, office));
});

test("lift up, then skis down: the owl starts at the pair it stepped off beside, and stops at the bottom however long the tab slept", () => {
  const ride = board(area, T, BOTTOM.x, BOTTOM.z)!;
  const top = T + (area.line - ride.start) / LIFT_SPEED + 0.01;
  const off = seatAt(area, ride, top, seatPose(), placement());
  assert.equal(off.done, true);
  const pair = pairAt(area), d = descend(area, top + 2);
  assert.ok(Math.hypot(pair.x - off.x, pair.z - off.z) < 6, "the skis are beside where the lift lets the owl off");
  const start = skiAt(area, d, d.since, skiPose());
  assert.ok(Math.hypot(start.x - pair.x, start.z - pair.z) < 1e-9 && !start.done, "starts standing at the pair");
  assert.ok(!skiAt(area, d, d.since + d.total - 0.5, skiPose()).done);
  const stop = skiAt(area, d, d.since + d.total, skiPose());
  assert.equal(stop.done, true);
  assert.ok(Math.hypot(stop.x - BOTTOM.x, stop.z - BOTTOM.z) < 30, "stops beside the base station");
  for (const late of [d.since + d.total + 0.01, d.since + d.total + 600]) {
    const out = skiAt(area, d, late, skiPose());
    assert.equal(out.done, true);
    assert.ok(Math.hypot(out.x - stop.x, out.z - stop.z) < 1e-9, "and stays stopped");
  }
  // Out of the queue: every place a skier waits or shuffles to board is well away.
  const dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  for (let q = 0; q <= QUEUE; q++) assert.ok(Math.hypot(BOTTOM.x + dz * GAUGE - dx * q - stop.x, BOTTOM.z - dx * GAUGE - dz * q - stop.z) > 6, "clear of the queue");
});

test("on the way down the skis are on the snow, never under it, the owl carves S-turns down its lane, and nothing jumps", () => {
  const d = descend(area, T), out = skiPose();
  let last = skiAt(area, d, T, skiPose()), turns = 0, side = 0, leaning = 0, onPiste = 0;
  for (let t = 0.05; t <= d.total + 0.01; t += 0.05) {
    skiAt(area, d, T + t, out);
    assert.ok(Math.abs(out.y - ground(out.x, out.z, office)) < 1e-9, `on the snow at ${t.toFixed(2)} s`);
    const step = Math.hypot(out.x - last.x, out.z - last.z);
    assert.ok(step < 0.05 * 16, `no jump at ${t.toFixed(2)} s (${(step / 0.05).toFixed(1)} m/s)`);
    assert.ok(Math.abs(Math.atan2(Math.sin(out.heading - last.heading), Math.cos(out.heading - last.heading))) < 0.05, `the view's heading turns smoothly at ${t.toFixed(2)} s`);
    const across = Math.sign(Math.sin(out.yaw - out.heading));
    if (Math.abs(Math.sin(out.yaw - out.heading)) > 0.1 && across !== side) { turns++; side = across; }
    if (Math.abs(out.roll) > 0.1) leaning++;
    if (t > d.wait + 6 && t < d.total - 8) { assert.ok(runDistance(out.x, out.z) < PISTE_HALF_WIDTH - 3, "on the piste"); onPiste++; }
    Object.assign(last, out);
  }
  assert.ok(turns >= 10, `carves S-turns (${turns} turns)`);
  assert.ok(leaning > 100, "leaning into them");
  assert.ok(onPiste > 500);
});

test("the descent keeps clear of every skier on the snow, whenever the skis go on", () => {
  const p = placement(), out = skiPose();
  let worst = Infinity;
  for (let i = 0; i < 60; i++) {
    const at = T + i * (area.period / 60) + 0.37, d = descend(area, at);
    let least = Infinity;
    for (let t = 0; t <= d.total; t += 0.1) {
      skiAt(area, d, at + t, out);
      for (let k = 0; k < SKIERS; k++) if (area.skierAt(k, at + t, p).kind !== POSE.sit) least = Math.min(least, Math.hypot(p.x - out.x, p.z - out.z));
    }
    assert.ok(Math.abs(least - d.clearance) < 0.5, "the clearance it was picked for is the clearance it gets");
    worst = Math.min(worst, least);
  }
  assert.ok(worst >= 3.5, `never closer than 3.5 m to a skier (${worst.toFixed(2)} m)`);
});

test("a descent is fixed when it starts: the same moment gives the same descent, and any pose comes from the clock alone", () => {
  assert.deepEqual(descend(area, T), descend(area, T));
  const d = descend(area, T), late = skiAt(area, d, T + 40, skiPose());
  skiAt(area, d, T + 10, skiPose());
  assert.deepEqual(skiAt(area, d, T + 40, skiPose()), late);
});

test("the skiers' plan positions are the same with or without the snow height", () => {
  const a = placement(), b = placement();
  for (let i = 0; i < SKIERS; i++) for (const s of [3, 50, 90, 140]) {
    area.skierAt(i, T + s, a); area.skierAt(i, T + s, b, true);
    assert.equal(a.x, b.x); assert.equal(a.z, b.z); assert.equal(a.yaw, b.yaw); assert.equal(a.kind, b.kind);
  }
});
