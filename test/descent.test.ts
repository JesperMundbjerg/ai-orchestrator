import { test } from "node:test";
import assert from "node:assert/strict";
import { GAUGE, GLIDE, HANGER, LIFT_SPEED, POSE, QUEUE, SEAT, SKIERS, SkiArea, placement } from "../src/ui/world/wilds/ski.ts";
import { descend, pairAt, skiing } from "../src/ui/world/wilds/descent.ts";
import { GAP, LIMIT, leftAt, type Run } from "../src/ui/world/wilds/steer.ts";
import { board, seatAt } from "../src/ui/world/wilds/ride.ts";
import { seatPose, skiPose, type SkiPose } from "../src/ui/world/wilds/liftRide.ts";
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

test("the chairs swinging round the top bull wheel never pass through the pair", () => {
  const pair = pairAt(area), grip = placement();
  let nearest = Infinity;
  for (let s = 0; s < area.loop; s += 0.05) {
    area.gripAt(s, grip);
    for (const side of [-1, 1]) {
      const x = grip.x + Math.cos(grip.yaw) * side * SEAT, z = grip.z - Math.sin(grip.yaw) * side * SEAT;
      // Only a seat low enough to touch a pair standing 1 m tall.
      if (grip.y - HANGER - ground(x, z, office) < 1.2) nearest = Math.min(nearest, Math.hypot(x - pair.x, z - pair.z));
    }
  }
  assert.ok(nearest > 1, `a seat passes ${nearest.toFixed(2)} m from the pair`);
});

/**
 * The founder steering down the run: towards the middle of the groomed band 8 m on, A or D until the
 * skis point within 0.1 rad of it, then hands off (standing still, nearly down the run, to get going). Hands off alone, the skis go straight and stop at
 * the first edge they point out of.
 */
function founder(_t: number, r: Run | null): number {
  if (!r || r.done) return 0;
  // Standing, nearly down the run to get going; past the moving left side's own angle near it.
  const most = r.v < 0.5 ? 0.3 : 0.8, lo = leftAt(r.u), slope = Math.atan(leftAt(r.u + 0.5) - leftAt(r.u - 0.5));
  let want = Math.max(-most, Math.min(most, Math.atan2((leftAt(r.u + 8) + LIMIT) / 2 - r.s, 8)));
  if (r.s < lo + 4) want = Math.max(want, slope + 0.2);
  return Math.abs(r.a - want) < 0.1 ? 0 : r.a > want ? -1 : 1;
}
/** A whole descent from skis on at `start`, drawn every `dt` seconds with `steer(t, run)` held, until it stops. */
function descent(start: number, steer: (t: number, r: Run | null) => number = founder, dt = 1 / 60, each: (t: number, pose: SkiPose) => void = () => {}) {
  const d = descend(area, start), run = skiing(area, d), out = skiPose();
  let t = 0;
  each(0, run.pose(start, out, steer(0, run.run())));
  while (!out.done && t < 300) { t += dt; run.pose(start + t, out, steer(t, run.run())); each(t, out); }
  return { d, run, out, t };
}

test("lift up, then skis down: the eagle starts at the pair it stepped off beside, and steered down the run stops at the bottom", () => {
  const ride = board(area, T, BOTTOM.x, BOTTOM.z)!;
  const top = T + (area.line - ride.start) / LIFT_SPEED + 0.01;
  const off = seatAt(area, ride, top, seatPose(), placement());
  assert.equal(off.done, true);
  const pair = pairAt(area), d = descend(area, top + 2);
  assert.ok(Math.hypot(pair.x - off.x, pair.z - off.z) < 6, "the skis are beside where the lift lets the eagle off");
  const start = skiing(area, d).pose(d.since, skiPose());
  assert.ok(Math.hypot(start.x - pair.x, start.z - pair.z) < 1e-9 && !start.done, "starts standing at the pair");
  assert.equal(d.steers, d.since + d.wait + GLIDE, "steering starts at the end of the glide off");
  const { run, out: stop, t } = descent(top + 2);
  assert.equal(stop.done, true);
  assert.ok(t > 40 && t < 100, `about as long as the descent always took (${t.toFixed(0)} s)`);
  assert.ok(Math.hypot(stop.x - BOTTOM.x, stop.z - BOTTOM.z) < 30, "stops beside the base station");
  for (const late of [0.01, 600]) {
    const out = run.pose(top + 2 + t + late, skiPose());
    assert.equal(out.done, true);
    assert.ok(Math.hypot(out.x - stop.x, out.z - stop.z) < 1e-9, "and stays stopped");
  }
  // Out of the queue: every place a skier waits or shuffles to board is well away.
  const dx = (TOP.x - BOTTOM.x) / area.line, dz = (TOP.z - BOTTOM.z) / area.line;
  for (let q = 0; q <= QUEUE; q++) assert.ok(Math.hypot(BOTTOM.x + dz * GAUGE - dx * q - stop.x, BOTTOM.z - dx * GAUGE - dz * q - stop.z) > 6, "clear of the queue");
});

test("on the way down the skis are on the snow, never under it, and nothing jumps", () => {
  let last: SkiPose | null = null, onPiste = 0;
  const d = descend(area, T);
  descent(T, founder, 0.05, (t, out) => {
    assert.ok(Math.abs(out.y - ground(out.x, out.z, office)) < 1e-9, `on the snow at ${t.toFixed(2)} s`);
    if (last) {
      const step = Math.hypot(out.x - last.x, out.z - last.z);
      assert.ok(step < 0.05 * 12, `no jump at ${t.toFixed(2)} s (${(step / 0.05).toFixed(1)} m/s)`);
      assert.ok(Math.abs(Math.atan2(Math.sin(out.yaw - last.yaw), Math.cos(out.yaw - last.yaw))) < 0.05 * 2.5, `the skis turn, never snap, at ${t.toFixed(2)} s`);
      assert.ok(Math.abs(Math.atan2(Math.sin(out.heading - last.heading), Math.cos(out.heading - last.heading))) < 0.05, `the view's heading turns smoothly at ${t.toFixed(2)} s`);
    }
    if (t > d.steers - d.since + 6 && !out.done && runDistance(out.x, out.z) < 40) { assert.ok(runDistance(out.x, out.z) < PISTE_HALF_WIDTH - 1, "on the piste"); onPiste++; }
    last = { ...out };
  });
  assert.ok(onPiste > 500, `${onPiste} samples on the piste`);
});

test("the descent keeps clear of every skier on the snow, whenever the skis go on", () => {
  const p = placement();
  let moving = Infinity, standing = Infinity, glide = Infinity;
  for (let i = 0; i < 60; i++) {
    const at = T + i * (area.period / 60) + 0.37, picked = descend(area, at);
    let gliding = Infinity;
    const { d } = descent(at, founder, 0.1, (t, out) => {
      for (let k = 0; k < SKIERS; k++) {
        if (area.skierAt(k, at + t, p, true).kind === POSE.sit) continue;
        const gap = Math.hypot(p.x - out.x, p.z - out.z);
        if (t < picked.wait - 1e-9) standing = Math.min(standing, gap);
        else { moving = Math.min(moving, gap); if (at + t <= picked.steers + 1e-9) gliding = Math.min(gliding, gap); }
      }
    });
    glide = Math.min(glide, gliding);
    assert.ok(Math.abs(gliding - d.clearance) < 0.5, "gliding off, the clearance it was picked for is the clearance it gets");
  }
  // Standing at the pair, a skier may step off the chair at the unload point, 3.2 m away; skiing, never that close.
  assert.ok(standing >= 3, `standing at the pair, never closer than 3 m to a skier (${standing.toFixed(2)} m)`);
  assert.ok(moving >= GAP - 0.15, `skiing, never closer than ${GAP} m to a skier (${moving.toFixed(2)} m; ${glide.toFixed(2)} m gliding off)`);
});

test("a descent is fixed by when it starts and what is held: the same give the same, however the frames fall", () => {
  assert.deepEqual(descend(area, T), descend(area, T));
  const steer = (t: number) => (t > 9 && t < 11 ? 1 : 0);
  const a = descent(T, steer), b = descent(T, steer);
  assert.deepEqual(a.out, b.out);
  assert.equal(a.t, b.t);
});

test("skiing down changes nothing for the skiers: they are where they would have been", () => {
  const before = Array.from({ length: SKIERS }, (_, i) => area.skierAt(i, T + 30, placement()));
  descent(T, (t) => (Math.floor(t / 2) % 3) - 1);
  const after = Array.from({ length: SKIERS }, (_, i) => area.skierAt(i, T + 30, placement()));
  assert.deepEqual(after, before);
});

test("the skiers' plan positions are the same with or without the snow height", () => {
  const a = placement(), b = placement();
  for (let i = 0; i < SKIERS; i++) for (const s of [3, 50, 90, 140]) {
    area.skierAt(i, T + s, a); area.skierAt(i, T + s, b, true);
    assert.equal(a.x, b.x); assert.equal(a.z, b.z); assert.equal(a.yaw, b.yaw); assert.equal(a.kind, b.kind);
  }
});
