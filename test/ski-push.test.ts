// The skiing eagle carries on to the lift, and its legs work harder when it is slow or stuck
// (docs/WILDS.md, "Speed, turns that brake and legs that push"): steered sensibly it never comes to
// rest short of the lift line, on the run or on the flat apron below it; slow or stuck, its legs
// bring it to a useful speed within a few seconds, with a quicker, deeper stride.
import { test } from "node:test";
import { pilot } from "./ski-pilot.fixture.ts";
import assert from "node:assert/strict";
import { SkiArea, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { descend, pairAt, skiing } from "../src/ui/world/regions/mountain/descent.ts";
import { skiPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { intoLine } from "../src/ui/world/regions/mountain/ride.ts";
import { RUN_LENGTH } from "../src/ui/world/regions/mountain/mountain.ts";
import { H, LIMIT, PULSE, STILL, STRIDE, U_STOP, V_LEGS, V_MIN, leftAt, runPoint, startOn, stepRun, type Run } from "../src/ui/world/regions/mountain/steer.ts";

const area = new SkiArea({ minX: -24, maxX: 24, minZ: -22, maxZ: 21 });
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Other skiers are somewhere else at each of these moments, so nothing about the result depends on one. */
const CLOCKS = [1234.5, 1241.8, 1250.1, 1263.4];
/** The heading straight up the lift line. */
const UP = area.gripAt(0, placement()).yaw;
/**
 * The founder steering down the run: the careful test pilot (test/ski-pilot.fixture.ts), back
 * towards the centreline from anywhere on the snow, and on the lower run over to its right, the
 * lift line's side (the finish used to herd it there; now the founder chooses).
 */
const homeward = (r: Run | null) => pilot(area, r, (u) => (u > 200 ? 12 : 0));
/** A turn left (A) or right (D) until the skis point at the lift. */
const towardLift = (r: Run) => { const off = wrap(UP - r.yaw); return off > 0.15 ? -1 : off < -0.15 ? 1 : 0; };
/** Where the lift line's mouth begins along the lane (u): turning left for it any earlier runs into the band's left side, whose edge stops it. */
const MOUTH_AT = 296;
/** Steered sensibly for the lift: down the run as ever, then once at the mouth round towards it. */
const lineward = (r: Run) => (r.u >= MOUTH_AT ? towardLift(r) : homeward(r));
const lane = (u: number, s: number, v: number, yaw: number | null, clock: number) => {
  const down = runPoint(area, u, s).yaw, h = yaw ?? down;
  return startOn(area, clock, u, s, h, v, h);
};
const joined = (r: Run) => { const p = runPoint(area, r.u, r.s); return intoLine(area, p.x, p.z, r.yaw); };

test("steered down the run, the eagle never comes to rest short of the bottom, from the top or from slow anywhere on the lower run, and let go there it stops", () => {
  // (Until December 2026 the run-out braked it to a stop in its last metres; now nothing brakes it
  // short of the bottom, and it stops where the founder lets go within STILL metres of it.)
  for (const clock of CLOCKS) {
    for (const [u0, v0, s0] of [[150, 0, 12], [230, 0, 12], [260, 1, 14], [270, 0, 14], [275, 0, 16], [285, 0, 12], [295, 0.5, 15]] as const) {
      const r = lane(u0, s0, v0, null, clock);
      let t = 0, rested = -1;
      while (!r.done && t < 90) {
        // Let go in the run's last metres.
        stepRun(area, r, r.u > U_STOP - 12 ? 0 : homeward(r), r); t += H;
        // After its first seconds it is never at rest (or creeping) anywhere short of where it was let go.
        if (t > 3 && r.v < V_MIN && rested < 0 && r.u < U_STOP - 12) rested = r.u;
      }
      assert.ok(r.done && r.u >= U_STOP - STILL, `from u ${u0}, s ${s0} at ${v0} m/s (clock ${clock}): stopped at the bottom, at ${r.u.toFixed(1)} (t ${t.toFixed(0)} s)`);
      assert.equal(rested, -1, `from u ${u0} at ${v0} m/s: it was never slower than ${V_MIN} m/s before it was let go (rested at ${rested.toFixed(1)})`);
      assert.ok(r.u < RUN_LENGTH + 20, `and stops near the run's end (${(r.u - RUN_LENGTH).toFixed(1)} m past it)`);
    }
  }
});

test("a whole descent from the top, steered sensibly, then turned towards the lift near the bottom, always skis into the lift line", () => {
  for (const clock of CLOCKS) {
    const d = descend(area, clock), run = skiing(area, d), out = skiPose();
    let t = 0;
    for (let k = 0; t < 120; k++) {
      t = (k + 1) / 60;
      const r = run.run()!;
      // Down the run as ever, then at the lane's end round towards the lift.
      run.pose(clock + t, out, lineward(r));
      if (run.line() || out.done) break;
    }
    assert.ok(run.line(), `clock ${clock}: skied into the lift line (at u ${run.run()!.u.toFixed(1)} after ${t.toFixed(1)} s, v ${run.run()!.v.toFixed(2)})`);
  }
});

test("from standing or slow on the lower run and the flat apron the eagle skates on, turns towards the lift at its mouth and keeps skating into it, never stalling short of the line", () => {
  let tried = 0;
  for (const clock of CLOCKS) for (const u of [270, 282, 290, 296]) for (const s of [11, 14]) for (const v of [0, 2, 5]) {
    const r = lane(u, s, v, null, clock);
    let t = 0, slowest = Infinity;
    while (t < 20 && !joined(r) && !r.done) {
      stepRun(area, r, lineward(r), r); t += H;
      if (t > 2.5) slowest = Math.min(slowest, r.v);
    }
    tried++;
    assert.ok(joined(r), `from (${u}, ${s}) at ${v} m/s (clock ${clock}): in the lift line after ${t.toFixed(1)} s (stopped at u ${r.u.toFixed(1)}, s ${r.s.toFixed(1)}, v ${r.v.toFixed(2)})`);
    assert.ok(slowest >= V_MIN, `from (${u}, ${s}) at ${v} m/s: kept going the whole way (${slowest.toFixed(2)} m/s at its slowest)`);
  }
  assert.ok(tried > 50);
});

test("pointed at the lift on the flat apron and left alone, the legs skate it on, not to a stop in a few metres", () => {
  const r = lane(298, 12, 3, UP, CLOCKS[0]!);
  let moved = 0, t = 0;
  // (Hands off at the apron's end: it carries on and in, the line taking it before the left side's edge.)
  while (t < 4 && !joined(r)) { const u = r.u, s = r.s; stepRun(area, r, 0, r); t += H; moved += Math.hypot(r.u - u, r.s - s); }
  assert.ok(joined(r) || moved > 6, `skated ${moved.toFixed(1)} m in ${t.toFixed(1)} s`);
});

test("slow or stuck the legs work harder: a useful speed within a few seconds, a quicker stride and a deeper surge", () => {
  // Standing on the flat pointed at the lift, and standing on the gentle lower slope: up to pace in 3 s.
  // (Hands off at the bottom pointed anywhere else, it has arrived and stops: test/steer.test.ts.)
  for (const [u, s, yaw] of [[270, 12, null], [296, 12, UP], [292, 14, UP + 0.5], [262, 11, null], [240, 12, null]] as const) {
    const r = lane(u, s, 0, yaw, CLOCKS[0]!);
    let t = 0;
    while (t < 3 && !r.done) { stepRun(area, r, 0, r); t += H; }
    assert.ok(r.v > 3.3 || r.done, `from standing at (${u}, ${s}, ${yaw === null ? "down" : yaw.toFixed(1)}): ${r.v.toFixed(2)} m/s after 3 s`);
  }
  // The stride quickens the slower it is, and the push's surge deepens: a dig-in from standing,
  // a steady skate near V_LEGS.
  const rate = (v: number) => {
    const r = lane(290, 14, v, null, CLOCKS[0]!);
    r.push = 1;
    let turned = 0, last = r.stride, hi = 0, lo = Infinity, accel = 0;
    for (let i = 0; i < 360; i++) {
      stepRun(area, r, 0, r);
      turned += Math.abs(wrap(r.stride - last)); last = r.stride;
      // Hold the speed where it was, so only the legs' own timing is measured.
      const gained = (r.v - v) / H; r.v = v;
      if (i > 120) { hi = Math.max(hi, gained); lo = Math.min(lo, gained); accel += gained; }
    }
    return { rad: turned / 3, hi, lo, mean: accel / 240 };
  };
  const stuck = rate(0.4), brisk = rate(V_LEGS * 0.8);
  assert.ok(stuck.rad > STRIDE * 1.3, `stuck it strides at ${stuck.rad.toFixed(1)} rad/s (${STRIDE} when going)`);
  assert.ok(stuck.rad > brisk.rad * 1.3, `quicker when stuck (${stuck.rad.toFixed(1)}) than when brisk (${brisk.rad.toFixed(1)} rad/s)`);
  // The surge: a clear spread between the push's peak and its lull, wider than the old fixed ±PULSE.
  assert.ok((stuck.hi - stuck.lo) / stuck.mean > 2 * PULSE * 1.2, `a clear kick each push (${stuck.lo.toFixed(1)} to ${stuck.hi.toFixed(1)} m/s², mean ${stuck.mean.toFixed(1)})`);
});

test("the legs still rest and the hill still holds it where it should: pointed up a steep slope there is no push, fast down the run the legs rest", () => {
  const up = lane(120, 0, 0, runPoint(area, 120, 0).yaw + Math.PI, CLOCKS[0]!);
  let t = 0, pushed = 0;
  while (t < 3) { stepRun(area, up, 0, up); t += H; pushed = Math.max(pushed, up.push); }
  assert.ok(up.v < 0.1 && pushed < 0.1, `pointed straight up: ${up.v.toFixed(2)} m/s, push ${pushed.toFixed(2)}`);
  const fast = lane(120, 0, 10, null, CLOCKS[0]!);
  for (let i = 0; i < 360; i++) stepRun(area, fast, 0, fast);
  assert.ok(fast.v > V_LEGS && fast.push < 0.05, `fast the legs rest (${fast.v.toFixed(1)} m/s, push ${fast.push.toFixed(2)})`);
});
