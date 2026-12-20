import { test } from "node:test";
import assert from "node:assert/strict";
import { flightPose } from "../src/ui/world/flight.ts";
import { owlPose, poseOwl, PLATE, SIT_HEIGHT, type Lie, type P3 } from "../src/ui/world/owlPose.ts";
import { avatarMotion, type AvatarMotion } from "../src/ui/world/avatars/registry.ts";
import { BASK_S, BEAT_DOWN, BEAT_UP, CLOSED, RAIL_BACK, RAIL_UP, beat, butterflyPose, flutter, perchOpen, poseButterfly, stepFlutter, type ButterflyPose, type Flutter } from "../src/ui/world/avatars/butterflyPose.ts";

// The butterfly's pose (src/ui/world/avatars/butterflyPose.ts), pure: its wings stay within what a
// butterfly can do, it flutters in bursts with glides, basks slowly when still, perches on the chair's
// rail and a bench's seat with its feet on them, and stands on the eagle's skis.

/** A foot (given in the body's rest frame) in the root frame: the body at `at`, turned Rz(roll)·Rx(pitch). */
function rooted(p: ButterflyPose, f: P3): P3 {
  const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  const y1 = f.y * cp - f.z * sp, z1 = f.y * sp + f.z * cp;
  const cr = Math.cos(p.roll), sr = Math.sin(p.roll);
  return { x: p.at.x + f.x * cr - y1 * sr, y: p.at.y + f.x * sr + y1 * cr, z: p.at.z + z1 };
}

interface Run { motion: AvatarMotion; flutter: Flutter; pose: ButterflyPose; owl: ReturnType<typeof owlPose> }
const run = (set: Partial<AvatarMotion> = {}, lie: Lie = { roll: 0, pitch: 0, bank: 0 }): Run & { step(dt: number): ButterflyPose } => {
  const r: Run = { motion: Object.assign(avatarMotion(), set), flutter: flutter(), pose: butterflyPose(), owl: owlPose() };
  return {
    ...r,
    step(dt: number) {
      const m = r.motion;
      m.seconds += dt; m.step = dt;
      poseOwl(r.owl, flightPose(m.seconds, 0, m.moving, undefined, m.still), m.sit, m.ski, lie, m.seconds, m.worn > 0.5);
      stepFlutter(r.flutter, m, dt);
      return poseButterfly(r.pose, r.flutter, m, r.owl);
    },
  };
};

test("the beat swings between its top and bottom, down faster than up", () => {
  let lo = Infinity, hi = -Infinity, lowAt = 0;
  for (let i = 0; i <= 1000; i++) {
    const p = (i / 1000) * Math.PI * 2, b = beat(p);
    if (b < lo) { lo = b; lowAt = i / 1000; }
    hi = Math.max(hi, b);
  }
  assert.ok(Math.abs(hi - BEAT_UP) < 1e-6 && Math.abs(lo - BEAT_DOWN) < 1e-3, `${lo}..${hi}`);
  assert.ok(lowAt < 0.5, `the bottom of the beat comes before half way (${lowAt})`);
});

test("flying, it beats in bursts with glides between, its wings within reach, bobbing only a little", () => {
  const r = run({ moving: 1, grounded: false });
  let glides = 0, beating = 0;
  for (let i = 0; i < 600; i++) {
    const p = r.step(1 / 60);
    for (const w of [...p.fore, ...p.hind]) assert.ok(w >= BEAT_DOWN - 0.05 && w <= BEAT_UP + 0.05, `wing ${w}`);
    assert.ok(Math.abs(p.fore[0] - p.fore[1]) < 0.01, "level flight beats both sides alike");
    assert.ok(Math.abs(p.at.y) < 0.06, `bob ${p.at.y}`);
    if (r.flutter.glide > 0.9) glides++; else if (r.flutter.glide < 0.1) beating++;
  }
  assert.ok(glides > 30 && beating > 200, `glides ${glides}, beating ${beating} frames`);
});

test("in a turn the outer wing beats wider", () => {
  const r = run({ moving: 1, grounded: false, bank: 0.5 });
  let outer = 0, inner = 0;
  for (let i = 0; i < 240; i++) { const p = r.step(1 / 60); outer += Math.min(0, p.fore[0]); inner += Math.min(0, p.fore[1]); }
  // A positive bank rolls its right wing down: the left (index 0) is outer, reaching lower on the downstroke.
  assert.ok(outer < inner, `outer ${outer.toFixed(2)}, inner ${inner.toFixed(2)}`);
});

test("the flutter keeps time whatever the frame rate", () => {
  const fast = run({ moving: 1 }), slow = run({ moving: 1 });
  for (let i = 0; i < 300; i++) fast.step(1 / 60);
  for (let i = 0; i < 100; i++) slow.step(1 / 20);
  const a = fast.flutter, b = slow.flutter;
  assert.equal(a.seg, b.seg, "the same burst or glide");
  assert.ok(Math.abs(Math.cos(a.phase) - Math.cos(b.phase)) < 0.02 && Math.abs(Math.sin(a.phase) - Math.sin(b.phase)) < 0.02, "at the same point of the beat");
});

test("still, it basks: one slow open and close, never a snap", () => {
  const r = run({ still: 1 });
  let lo = Infinity, hi = -Infinity, prev: number | null = null, jump = 0;
  for (let i = 0; i < BASK_S * 60; i++) {
    const p = r.step(1 / 60);
    lo = Math.min(lo, p.fore[1]); hi = Math.max(hi, p.fore[1]);
    if (prev !== null) jump = Math.max(jump, Math.abs(p.fore[1] - prev));
    prev = p.fore[1];
  }
  assert.ok(hi - lo > 1.2, `opens and closes (${lo.toFixed(2)}..${hi.toFixed(2)})`);
  assert.ok(hi <= CLOSED + 0.01 && lo > -0.1, "from nearly flat to closed upright, no further");
  assert.ok(jump < 0.05, `at most ${jump.toFixed(3)} rad a frame at 60 fps`);
});

test("on the chairlift it perches on the back's top rail, feet on it, wings slowly opening and closing", () => {
  const r = run({ sit: 1, rail: 1, still: 1 });
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 9 * 60; i++) {
    const p = r.step(1 / 60);
    for (const f of p.feet) {
      const w = rooted(p, f);
      assert.ok(Math.abs(w.y - RAIL_UP) < 0.01, `foot at ${w.y.toFixed(3)}, rail top ${RAIL_UP.toFixed(3)}`);
      assert.ok(Math.abs(w.z - RAIL_BACK) < 0.05, "on the rail, not in front of or behind it");
    }
    assert.ok(p.at.y > RAIL_UP + 0.05, "its body above the rail");
    lo = Math.min(lo, p.fore[1]); hi = Math.max(hi, p.fore[1]);
  }
  assert.ok(hi >= CLOSED - 0.01 && lo < 0.1, `closed upright, then spread (${lo.toFixed(2)}..${hi.toFixed(2)})`);
  assert.equal(perchOpen(0), 0, "it sits down with its wings closed");
});

test("on a bench it stands on the seat, nothing of it below the seat's surface", () => {
  const r = run({ sit: 1, rail: 0 });
  for (let i = 0; i < 120; i++) {
    const p = r.step(1 / 30);
    for (const f of p.feet) assert.ok(Math.abs(rooted(p, f).y + SIT_HEIGHT) < 0.01, "feet on the seat");
    // Its lowest part, the thorax's underside, 0.05 below its middle, stays above the seat.
    assert.ok(p.at.y - 0.05 > -SIT_HEIGHT, "its body clear of the seat");
  }
});

test("on the skis it stands on both bindings' plates, wings up for balance", () => {
  const r = run({ ski: 1, worn: 1, moving: 1 });
  r.owl.skis = true;
  for (let i = 0; i < 120; i++) {
    const p = r.step(1 / 60);
    assert.ok(p.worn, "the skis are drawn");
    for (let k = 0; k < 4; k++) {
      const s = p.skis[k < 2 ? 0 : 1], w = rooted(p, p.feet[k]!);
      assert.ok(Math.abs(w.y - (s.y + PLATE)) < 0.02, `foot ${k} on its plate (${w.y.toFixed(3)} vs ${(s.y + PLATE).toFixed(3)})`);
      assert.ok(Math.abs(w.x - s.x) < 0.02, `foot ${k} over its own ski`);
    }
    for (const wing of p.fore) assert.ok(wing > 0.3 && wing < CLOSED, "held up in a V");
  }
});
