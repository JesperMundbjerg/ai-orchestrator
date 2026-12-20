import { test } from "node:test";
import assert from "node:assert/strict";
import { Matrix4, Vector3 } from "three";
import { approach, BENCH_OUT, BENCHES, benchHit, benchSeat, DROP, FOLDED, GLASSES_ON, GLASSES_Z, VIEW_TURN, glassesAt, HIT_FAR, LIFTED, lookTo, perchAt, SEAT_FRONT_Z, SEAT_HALF, SEAT_Y, SEATS, SETTLE, SIT_X, TAKEN, toWorld, VIEW_PITCH, viewYaw } from "../src/ui/world/regions/beach/bench.ts";
import { BENCH_COUNT, PAIR_TRIANGLES, SEAT_COUNT, SUNGLASSES_BUDGET } from "../src/ui/world/regions/beach/benchPlace.ts";
import { benchOf, type BenchRide } from "../src/ui/world/regions/beach/benchSit.ts";
import { BRIDGE, LENS_BOTTOM, lying, sunglassesGeometry } from "../src/ui/world/regions/beach/sunglasses.ts";
import { COURT, COURT_YAW, COURTS, LEVEL } from "../src/ui/world/regions/beach/region.ts";
import { seatPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { OWL_SCALE, SIT_HEIGHT, seatedAt } from "../src/ui/world/owlPose.ts";
import { travel } from "../src/ui/world/areas.ts";
import { birdFraming } from "../src/ui/world/flight.ts";
import { flyInput, readKeys } from "../src/ui/world/flyControls.ts";

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
/** A world point in a court's own frame (x across, z along its length). */
function inCourt(court: number, x: number, z: number) {
  const c = COURTS[court]!, dx = x - c.x, dz = z - c.z, cy = Math.cos(COURT_YAW), sy = Math.sin(COURT_YAW);
  return { x: dx * cy - dz * sy, z: dx * sy + dz * cy };
}
/** Bench-local (x along the seat, z towards the court) back from world. */
function inBench(i: number, x: number, z: number) {
  const b = BENCHES[i]!, c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = x - b.x, dz = z - b.z;
  return { x: dx * c - dz * s, z: dx * s + dz * c };
}

test("there are four benches, two on each court's outer side, beside its sideline, as court.ts builds them", () => {
  assert.equal(BENCHES.length, 4);
  assert.equal(BENCHES.length, BENCH_COUNT);
  assert.equal(SEATS.length, SEAT_COUNT, "the sunglasses' budget counts a pair a seat");
  assert.equal(SUNGLASSES_BUDGET.triangles, SEATS.length * PAIR_TRIANGLES);
  assert.equal(SUNGLASSES_BUDGET.calls, 1, "every pair in one mesh");
  const outer = [-1, 1];
  BENCHES.forEach((b, i) => {
    const local = inCourt(b.court, b.x, b.z);
    assert.ok(near(local.x, outer[b.court]! * BENCH_OUT), `bench ${i} ${BENCH_OUT} m out on its court's outer side`);
    assert.ok(Math.abs(local.x) > COURT.halfWidth + 3, "clear of the court");
    assert.ok(near(Math.abs(local.z), 5.4));
    assert.equal(b.y, LEVEL);
  });
  // The two courts' benches stand on their outer sides, away from each other: further apart than the courts.
  const mid = (COURTS[0].z + COURTS[1].z) / 2;
  assert.ok(Math.abs(BENCHES[0]!.z - mid) > Math.abs(COURTS[0].z - mid) && Math.abs(BENCHES[2]!.z - mid) > Math.abs(COURTS[1].z - mid));
});

test("each seat faces its court: straight ahead runs across the sideline into the court", () => {
  const p = { x: 0, z: 0 };
  BENCHES.forEach((b, i) => {
    const seat = benchSeat(b, seatPose());
    assert.equal(seat.yaw, b.yaw);
    // 5 m ahead of the seat is inside the court; 5 m behind is not.
    const ahead = inCourt(b.court, seat.x + Math.sin(seat.yaw) * 5, seat.z + Math.cos(seat.yaw) * 5);
    assert.ok(Math.abs(ahead.x) < COURT.halfWidth && Math.abs(ahead.z) < COURT.half, `bench ${i}: ${JSON.stringify(ahead)}`);
    const behind = inCourt(b.court, seat.x - Math.sin(seat.yaw) * 5, seat.z - Math.cos(seat.yaw) * 5);
    assert.ok(Math.abs(behind.x) > COURT.halfWidth);
    // Facing straight across the court's length, square to the sideline.
    const across = inCourt(b.court, seat.x + Math.sin(seat.yaw), seat.z + Math.cos(seat.yaw));
    const here = inCourt(b.court, seat.x, seat.z);
    assert.ok(near(Math.abs(across.x - here.x), 1) && near(across.z, here.z));
    // The court's centre is ahead, a little to one side (the bench is towards one end).
    assert.ok(Math.abs(lookTo(b.yaw, seat.x, seat.z, COURTS[b.court]!.x, COURTS[b.court]!.z)) < 0.7);
    toWorld(b, 0, 1, p);
    assert.ok(near(Math.hypot(p.x - b.x, p.z - b.z), 1));
  });
});

test("seated, the eagle's middle is over the seat with its knees past the front edge, and the glasses lie beside it on its left", () => {
  BENCHES.forEach((b, i) => {
    const seat = benchSeat(b, seatPose());
    assert.equal(seat.done, false, "the ride never arrives by itself");
    assert.equal(seat.left, Infinity, "and never eases the view up for an arrival");
    const middle = seatedAt(seat, { x: 0, y: 0, z: 0 }), local = inBench(i, middle.x, middle.z);
    assert.ok(near(local.x, SIT_X, 1e-9), `bench ${i} along the seat ${local.x}`);
    assert.ok(Math.abs(local.x) < SEAT_HALF - 0.2);
    assert.ok(local.z > -0.19 && local.z < SEAT_FRONT_Z + 0.05, `on the seat's depth, towards its front: ${local.z}`);
    assert.ok(near(middle.y, LEVEL + SEAT_Y + SIT_HEIGHT * OWL_SCALE, 1e-9), "resting on the seat");
    const glasses = toWorld(b, b.glassesX, GLASSES_Z, { x: 0, z: 0 });
    assert.ok(Math.abs(b.glassesX) < SEAT_HALF - 0.1, "the glasses on the seat");
    assert.ok(lookTo(b.yaw, middle.x, middle.z, glasses.x, glasses.z) > 1, "to its left (a positive look), the side the view starts from");
    assert.ok(VIEW_TURN > Math.PI / 2, "the view starts from its left, in front of it");
    assert.ok(Math.hypot(glasses.x - middle.x, glasses.z - middle.z) < 0.4, "within a lean and a reach");
  });
});

test("a click maps to the bench under it, its shade included, and to nothing elsewhere", () => {
  const ray = (from: [number, number, number], to: [number, number, number]) => {
    const d = new Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize();
    return benchHit(from[0], from[1], from[2], d.x, d.y, d.z);
  };
  BENCHES.forEach((b, i) => {
    const seat: [number, number, number] = [b.x, b.y + SEAT_Y, b.z];
    // From the court in front, from up high and from off to the side, at the seat and at the shade's top.
    const front = toWorld(b, 0.3, 6, { x: 0, z: 0 });
    assert.equal(ray([front.x, 1.8, front.z], seat).bench, i);
    assert.equal(ray([b.x + 3, 25, b.z + 4], seat).bench, i);
    assert.equal(ray([front.x, 1.8, front.z], [b.x, b.y + 2.4, b.z]).bench, i);
    const side = toWorld(b, 4, 0, { x: 0, z: 0 });
    assert.equal(ray([side.x, 1.2, side.z], seat).bench, i);
    assert.ok(ray([front.x, 1.8, front.z], seat).distance > 5);
  });
  // The courts' middles, the sky, the sand beside a bench: nothing.
  for (const c of COURTS) assert.equal(ray([c.x + 20, 6, c.z], [c.x, LEVEL, c.z]).bench, -1);
  assert.equal(ray([0, 2, -108], [0, 50, -108]).bench, -1);
  const b = BENCHES[0]!, beside = toWorld(b, 0, 3, { x: 0, z: 0 });
  assert.equal(ray([b.x + 5, 8, b.z + 5], [beside.x, LEVEL, beside.z]).bench, -1);
  // Too far, or pointing away.
  const far = toWorld(b, 0, -(HIT_FAR + 20), { x: 0, z: 0 });
  assert.equal(ray([far.x, 3, far.z], [b.x, b.y + SEAT_Y, b.z]).bench, -1);
  assert.equal(ray([b.x, 1, b.z - 3], [b.x, 1, b.z - 30]).bench, -1);
  // Two benches in a line: the nearer one.
  const [b0, b1] = [BENCHES[0]!, BENCHES[1]!], dx = b1.x - b0.x, dz = b1.z - b0.z;
  assert.equal(ray([b0.x - dx, 0.5, b0.z - dz], [b1.x, 0.5, b1.z]).bench, 0);
  assert.equal(ray([b1.x + dx, 0.5, b1.z + dz], [b0.x, 0.5, b0.z]).bench, 1);
});

test("the view flies to where it stands back from the seated eagle, and from far away it jumps, by the Areas' rule", () => {
  BENCHES.forEach((b) => {
    const middle = seatedAt(benchSeat(b, seatPose()), { x: 0, y: 0, z: 0 }), to = approach(b, middle);
    assert.equal(to.pitch, VIEW_PITCH);
    // The eagle is straight ahead of the view, as far out in plan as Player draws it at that pitch.
    const ahead = [Math.sin(to.yaw), -Math.cos(to.yaw)], dx = middle.x - to.pos[0], dz = middle.z - to.pos[1];
    const f = birdFraming(62), back = new Vector3(0, -f.drop, -f.distance).applyAxisAngle(new Vector3(1, 0, 0), VIEW_PITCH);
    assert.ok(near(Math.hypot(dx, dz), -back.z, 1e-6), `${Math.hypot(dx, dz)} vs ${-back.z}`);
    assert.ok(near((dx * ahead[0]! + dz * ahead[1]!) / Math.hypot(dx, dz), 1, 1e-9));
    // Turned round from behind it, so the view sees its face as well as the court.
    const behind = viewYaw(b.yaw);
    assert.ok(Math.abs(Math.atan2(Math.sin(to.yaw - behind), Math.cos(to.yaw - behind))) > 0.8);
    // From the office it is a jump; from across the beach a flight.
    assert.equal(travel([0, 10], to.pos), "jump");
    assert.equal(travel([28, -108], to.pos), "fly");
  });
});

test("the glasses: on the seat while it settles and its wing reaches, held, brought up, then on its eyes, the wing folded, all in about 2 s", () => {
  assert.ok(GLASSES_ON - SETTLE >= 1.5 && FOLDED - SETTLE <= 2.5, `${GLASSES_ON - SETTLE} s on, ${FOLDED - SETTLE} s folded`);
  const g = { reach: 0, held: 0, lift: 0, on: 0 };
  assert.deepEqual(glassesAt(0, g), { reach: 0, held: 0, lift: 0, on: 0 });
  glassesAt(SETTLE + 0.2, g); assert.ok(g.reach > 0 && g.held === 0, "still lying while the wing reaches for them");
  glassesAt(TAKEN, g); assert.equal(g.held, 1); assert.equal(g.reach, 1); assert.equal(g.lift, 0);
  glassesAt((TAKEN + LIFTED) / 2, g); assert.ok(g.lift > 0.3 && g.lift < 0.7 && g.on === 0, "in the wing's tip on the way up");
  glassesAt(GLASSES_ON, g); assert.deepEqual(g, { reach: 1, held: 1, lift: 1, on: 1 }, "on, the wing still at its face");
  glassesAt(FOLDED, g); assert.equal(g.reach, 0, "and the wing folded away");
  glassesAt(600, g); assert.deepEqual(g, { reach: 0, held: 1, lift: 1, on: 1 }, "and worn as long as it sits");
  // Never back: held, lift and on only grow over the sequence.
  let held = 0, lift = 0, on = 0;
  for (let t = 0; t < FOLDED + 1; t += 0.01) {
    glassesAt(t, g);
    assert.ok(g.held >= held && g.lift >= lift && g.on >= on);
    held = g.held; lift = g.lift; on = g.on;
  }
  assert.ok(DROP > 0.2 && DROP < 0.8, "standing up, they are back on the seat in a moment");
});

test("its head goes down to the glasses on its left, comes back up, and then follows the ball", () => {
  const o = { look: 0, nod: 0, roll: 0, lean: 0, watching: 0, control: 0 };
  perchAt(0.1, NaN, o);
  assert.ok(Math.abs(o.look) < 1e-9 && Math.abs(o.nod) < 1e-9, "nothing while it lands");
  perchAt(TAKEN - 0.05, NaN, o);
  assert.ok(o.look > 0.8, "looking to its left, where the glasses lie");
  assert.ok(o.nod < -0.35, "face down to them");
  assert.ok(o.roll > 0, "leaning to its left");
  perchAt(LIFTED, NaN, o);
  assert.ok(Math.abs(o.look) < 0.05 && Math.abs(o.roll) < 0.01, "face forward again to put them on");
  // Watching: the ball to its left, then its right; no ball, back to its own slow looking about.
  perchAt(FOLDED + 2, 0.6, o); assert.ok(near(o.look, 0.6) && o.watching === 1 && o.control === 1);
  perchAt(FOLDED + 2, -2, o); assert.ok(near(o.look, -1.3), "never past what a neck turns");
  perchAt(FOLDED + 2, NaN, o); assert.equal(o.control, 0);
  assert.ok(Math.abs(o.nod) < 1e-9 && Math.abs(o.lean) < 1e-9);
  // Smooth: no jump between two moments 1/60 s apart, the whole way through.
  const a = { ...o }, b = { ...o };
  for (let t = 0; t < FOLDED + 1.5; t += 1 / 60) {
    perchAt(t, 0.4, a); perchAt(t + 1 / 60, 0.4, b);
    assert.ok(Math.abs(a.look - b.look) < 0.12 && Math.abs(a.nod - b.nod) < 0.12, `at ${t.toFixed(2)} s`);
  }
});

test("standing up: every movement control gets it off, as off the chairlift, and only a bench's ride is a bench", () => {
  // Player gets the eagle off any ride on a movement control: ahead, sideways, a turn, a climb, Shift or B.
  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyW", "KeyS", "KeyA", "KeyD", "KeyQ", "KeyE", "ShiftLeft", "KeyB"]) {
    const i = readKeys(new Set([key]), flyInput());
    assert.ok(i.ahead || i.side || i.turn || i.climb || i.fast || i.boost, key);
  }
  const still = readKeys(new Set(), flyInput());
  assert.ok(!still.ahead && !still.side && !still.turn && !still.climb && !still.fast && !still.boost, "sitting still keeps it seated");
  const bench: BenchRide = { view: 1, pitch: -0.2, seat: (_s, out) => out, perch: () => {} };
  assert.equal(benchOf(bench), bench);
  assert.equal(benchOf({ seat: (_s, out) => out }), null, "the chairlift's ride");
  assert.equal(benchOf(null), null);
});

test("the sunglasses: small, and lying on the seat, lenses up, with their lens bottoms on it", () => {
  const g = sunglassesGeometry(), triangles = g.getAttribute("position").count / 3;
  assert.ok(triangles > 100 && triangles <= PAIR_TRIANGLES, `${triangles} triangles`);
  g.computeBoundingBox();
  const box = g.boundingBox!;
  // In the eagle model's units round the bridge: a little wider than its head at the eyes (about 0.15), the bridge at the origin.
  assert.ok(box.max.x - box.min.x > 0.16 && box.max.x - box.min.x < 0.22, `${box.max.x - box.min.x}`);
  assert.ok(near(box.min.y, LENS_BOTTOM, 0.004));
  SEATS.forEach((b, i) => {
    const spot = toWorld(b, b.glassesX, GLASSES_Z, { x: 0, z: 0 });
    // As Bench.tsx lays them: facing away from the court, so the hinge nearer the eagle is its left wing's.
    const m = lying(new Matrix4(), spot.x, b.y + b.glassesY, spot.z, b.yaw + Math.PI, OWL_SCALE);
    const pos = g.getAttribute("position"), v = new Vector3();
    let low = Infinity, high = -Infinity;
    for (let k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k).applyMatrix4(m);
      low = Math.min(low, v.y); high = Math.max(high, v.y);
      const c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = v.x - b.x, dz = v.z - b.z, lx = dx * c - dz * s, lz = dx * s + dz * c;
      assert.ok(lx > b.sitX + 0.15 && lx < b.glassesX + 0.15 && Math.abs(lz) < b.front, `seat ${i}: on the seat beside the eagle, ${lx.toFixed(3)} ${lz.toFixed(3)}`);
    }
    assert.ok(low > b.y + b.glassesY - 0.01 && low < b.y + b.glassesY + 0.005, `seat ${i}: resting on it: ${low}`);
    assert.ok(high < b.y + b.glassesY + 0.07, "lying, not standing up");
  });
  assert.ok(BENCHES.every((b) => b.glassesY > SEAT_Y && b.glassesY < SEAT_Y + 0.05), "on a bench's towel");
  assert.equal(BRIDGE.length, 3);
});
