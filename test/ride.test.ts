import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAIRS, HANGER, LIFT_SPEED, SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { board, loopDistance, MIN_RIDE, seatAt, takenSeats } from "../src/ui/world/regions/mountain/ride.ts";
import { seatPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { ground } from "../src/ui/world/wilds/land.ts";
import { BOTTOM, TOP } from "../src/ui/world/regions/mountain/mountain.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);
const T = 1234.5;

test("a click boards a chair going up, on a seat no skier takes, with line left to ride", () => {
  const taken = takenSeats(area);
  for (const [x, z] of [[BOTTOM.x, BOTTOM.z], [TOP.x, TOP.z], [(BOTTOM.x + TOP.x) / 2, (BOTTOM.z + TOP.z) / 2]] as const) {
    const ride = board(area, T, x, z);
    assert.ok(ride);
    assert.ok(!taken[ride.chair]!.has(ride.seat), "the seat is free");
    assert.ok(ride.start <= area.line - MIN_RIDE, "on the up line, not about to arrive");
    assert.equal(ride.start, loopDistance(area, ride.chair, T));
  }
  // Clicking near the bottom gets a chair near the bottom, near the top one near the top.
  assert.ok(board(area, T, BOTTOM.x, BOTTOM.z)!.start < board(area, T, TOP.x, TOP.z)!.start);
});

test("the chair clicked is taken when it can be ridden, and never one on the way down", () => {
  for (let c = 0; c < CHAIRS; c++) {
    const s = loopDistance(area, c, T);
    const ride = board(area, T, 0, 0, c);
    const rideable = s <= area.line - MIN_RIDE && takenSeats(area)[c]!.size < 2;
    assert.equal(ride?.chair === c, rideable, `chair ${c} at ${s.toFixed(1)} m`);
  }
});

test("riding, the owl stays on its chair's seat as the chair moves", () => {
  const ride = board(area, T, BOTTOM.x, BOTTOM.z)!;
  const grip = placement(), chair = placement(), out = seatPose();
  for (const dt of [0, 3, 17.25, 40]) {
    seatAt(area, ride, T + dt, out, grip);
    if (out.done) break;
    area.chairAt(ride.chair, T + dt, chair);
    assert.ok(Math.hypot(out.x - chair.x, out.z - chair.z) < 0.5, "beside its own grip");
    assert.ok(Math.abs(out.y - (chair.y - HANGER)) < 1e-9, "at seat height");
    assert.ok(out.y > ground(out.x, out.z, office), "above the snow");
    assert.equal(out.done, false);
  }
});

test("at the top station the ride ends at the unload point, however long the tab slept", () => {
  const ride = board(area, T, BOTTOM.x, BOTTOM.z)!;
  const arrive = T + (area.line - ride.start) / LIFT_SPEED;
  const grip = placement(), before = seatAt(area, ride, arrive - 0.5, seatPose(), grip);
  assert.equal(before.done, false);
  assert.ok(Math.abs(before.left - 0.5 * LIFT_SPEED) < 1e-9, "what is still to go, for the view to look up on arrival");
  for (const late of [arrive + 0.01, arrive + 600]) {
    const out = seatAt(area, ride, late, seatPose(), grip);
    assert.equal(out.done, true);
    assert.equal(out.along, area.line);
    assert.equal(out.left, 0);
    assert.ok(Math.hypot(out.x - TOP.x, out.z - TOP.z) < 4, "at the top station");
    assert.ok(out.y >= ground(out.x, out.z, office) - 0.5, "the unload point is at the station floor, not under the snow");
  }
});
