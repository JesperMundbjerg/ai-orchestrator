import { test } from "node:test";
import assert from "node:assert/strict";
import { Box3, Euler, Matrix4, Quaternion, Vector3, type BufferGeometry } from "three";
import { flightPose } from "../src/ui/world/flight.ts";
import { BODY_PITCH, BOOT_HEIGHT, DIG_LIFT, knee, OWL_SCALE, owlPose, PLATE, poseOwl, PUSH_LIFT, seatedAt, SINK_MOST, settle, SHIN, SIT_HEIGHT, SIT_LEAN, SKI_BACK, SKI_FRONT, SKI_HALF_WIDTH, SKI_LEAN, SKI_THICK, standingAt, TAIL_BASE, THIGH, type Leg, type OwlPose } from "../src/ui/world/owlPose.ts";
import { skiBoot, skiWithBinding } from "../src/ui/world/owlShapes.ts";
import { eagleRig, poseEagle } from "../src/ui/world/eagleRig.ts";
import { loadEagle, skinned, turned } from "./eagle.fixture.ts";
import { chair } from "../src/ui/world/regions/mountain/skiShapes.ts";
import { SkiArea, HANGER, placement } from "../src/ui/world/regions/mountain/ski.ts";
import { board, seatAt } from "../src/ui/world/regions/mountain/ride.ts";
import { descend, runPose, skiing } from "../src/ui/world/regions/mountain/descent.ts";
import { FALL, runPoint, startAt } from "../src/ui/world/regions/mountain/steer.ts";
import { EAGLE_R, OBSTACLES } from "../src/ui/world/regions/mountain/offPiste.ts";
import { SEAT_FRONT, SEAT_TOP, seatPose, skiPose, type SkiPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { ground } from "../src/ui/world/wilds/land.ts";
import { BOTTOM } from "../src/ui/world/regions/mountain/mountain.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);
const T = 1234.5;
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const flying = flightPose(0.4, 1.1, 1);
const FLAT = { roll: 0, pitch: 0, bank: 0 };

/** The bird's root matrix on its skis, as Player places it: standing on them, turned Ry(yaw + π)·Rz(-roll), at its usual scale. */
function rootOnSkis(p: SkiPose): Matrix4 {
  const at = standingAt(p, { x: 0, y: 0, z: 0 });
  return new Matrix4().compose(new Vector3(at.x, at.y, at.z), new Quaternion().setFromEuler(new Euler(0, p.yaw + Math.PI, -p.roll, "YXZ")), new Vector3().setScalar(OWL_SCALE));
}
/** A foot's or ski's frame in the root: Rz(roll)·Rx(pitch)·Rz(edge)·Ry(yaw) at a point, as Bird draws it. */
function frame(at: { x: number; y: number; z: number }, roll: number, pitch: number, edge: number, yaw = 0): Matrix4 {
  const q = new Quaternion().setFromAxisAngle(Z, roll).multiply(new Quaternion().setFromAxisAngle(X, pitch)).multiply(new Quaternion().setFromAxisAngle(Z, edge)).multiply(new Quaternion().setFromAxisAngle(Y, yaw));
  return new Matrix4().compose(new Vector3(at.x, at.y, at.z), q, new Vector3(1, 1, 1));
}
const skiFrame = (l: Leg) => frame(l.ski, l.skiRoll, l.skiPitch, l.skiEdge, l.skiYaw);
const footFrame = (l: Leg) => frame(l.ankle, l.roll, l.pitch, l.edge, l.yaw);
const box = (g: BufferGeometry, m: Matrix4) => new Box3().setFromBufferAttribute(g.getAttribute("position") as never).applyMatrix4(m);

/**
 * The committed model (models/eagle.glb), posed by the runtime's own rig code and skinned on the CPU
 * as the GPU draws it: its vertices in the root frame, bird units, picked by the bone that moves them.
 */
const eagle = loadEagle(), rig = eagleRig(eagle.root);
const WING = /^(upperarm|forearm|hand|primary|secondary|tertial)_/, LOWER_LEG = /^(shin|foot)_/, RUMP = /^(body|tail|rectrix_|thigh_)/;
function vertices(p: OwlPose, bones: RegExp = /./): Vector3[] {
  poseEagle(rig, p, THIGH, SHIN);
  return skinned(eagle, (b) => bones.test(b));
}
const unlike = (re: RegExp) => new RegExp(`^(?!${re.source.slice(1)})`);
/** Where the face looks, in the root frame: forward (-Z) turned as the head bone is from its rest. */
function gaze(p: OwlPose): Vector3 {
  poseEagle(rig, p, THIGH, SHIN);
  eagle.root.updateMatrixWorld(true);
  return new Vector3(0, 0, -1).applyQuaternion(turned(rig.head.bone, rig.head.world));
}
const span = (vs: Vector3[]) => Math.max(...vs.map((v) => Math.abs(v.x)));

test("pose weights ease in and out at any frame rate, never snapping", () => {
  let w = 0;
  for (let i = 0; i < 60; i++) w = settle(w, true, 1 / 60);
  assert.ok(Math.abs(w - settle(0, true, 1)) < 1e-9, "60 small steps equal one second");
  assert.ok(w > 0.95 && w < 1);
  const first = settle(0, true, 1 / 60);
  assert.ok(first > 0 && first < 0.1, "the first frame moves a little, not all the way");
  assert.ok(settle(1, false, 2) < 0.001);
  assert.equal(settle(0.4, true, -1), 0.4);
  // The blended pose moves only a little per frame through a whole boarding.
  const a = owlPose(), b = owlPose();
  let sit = 0;
  poseOwl(a, flying, sit, 0, FLAT, 0, false);
  for (let i = 1; i < 120; i++) {
    sit = settle(sit, true, 1 / 60);
    poseOwl(b, flying, sit, 0, FLAT, i / 60, false);
    assert.ok(Math.abs(b.lean - a.lean) < 0.05 && Math.abs(b.sweep - a.sweep) < 0.1 && Math.abs(b.legs[0].ankle.y - a.legs[0].ankle.y) < 0.04, `frame ${i}`);
    Object.assign(a, { lean: b.lean, sweep: b.sweep }); a.legs[0].ankle.y = b.legs[0].ankle.y;
  }
});

test("flight is unchanged at weight zero: the flight pose's body and wings, feet drawn up under the tail", () => {
  const p = poseOwl(owlPose(), flying, 0, 0, { roll: 0.4, pitch: 0.2, bank: 0.1 }, 3, false);
  for (const k of ["bob", "flap", "fold", "lean"] as const) assert.equal(p[k], flying[k]);
  assert.equal(p.sweep, 0); assert.equal(p.twist, 0); assert.equal(p.tuck, 0); assert.equal(p.boot, 0); assert.equal(p.shadow, 1);
  assert.equal(p.tucked, true, "fully flying, nothing of the legs takes part in a seated or skiing pose");
  // As an eagle carries them: the feet back under the tail, toes closed back, not dangling below.
  const tail = new Vector3(...TAIL_BASE).applyAxisAngle(X, BODY_PITCH + p.lean);
  for (const l of p.legs) {
    assert.ok(l.pitch < -2.5, "toes back");
    assert.ok(l.ankle.z > l.hip.z + 0.1, `feet behind the hips (${(l.ankle.z - l.hip.z).toFixed(3)})`);
    assert.ok(l.ankle.y < tail.y + p.bob && l.ankle.y > tail.y + p.bob - 0.25, "just under the tail");
  }
  const feet = vertices(p, /^foot_/), body = vertices(p, /^body$/);
  assert.ok(Math.min(...feet.map((v) => v.y)) > Math.min(...body.map((v) => v.y)) - 0.1, "the feet hang no lower than a little under the belly");
  // Wings spread about two of its lengths across (1.9 to 2.1 m in life for 0.8 to 0.95 m).
  assert.ok(span(vertices(p, WING)) > 0.9, "wings spread");
  assert.equal(poseOwl(owlPose(), flying, 0.002, 0, FLAT, 0, false).tucked, false, "drawn as soon as it starts to sit");
  assert.equal(poseOwl(owlPose(), flying, 0, 0.002, FLAT, 0, true).tucked, false, "or to ski");
});

test("the wings flap: up and down with the beat, the primaries' fingers splaying on the downstroke", () => {
  const tips = (t: number) => {
    const f = flightPose(t, t * 10, 1), p = poseOwl(owlPose(), f, 0, 0, FLAT, t, false), tip = vertices(p, /^primary_R_10$/);
    return { flap: f.flap, y: Math.max(...tip.map((v) => v.y)) };
  };
  const beat = Array.from({ length: 24 }, (_, i) => tips(i * 0.05));
  const up = beat.reduce((a, b) => (b.flap > a.flap ? b : a)), down = beat.reduce((a, b) => (b.flap < a.flap ? b : a));
  assert.ok(up.y - down.y > 0.3, `the wing tip rises and falls with the beat (${(up.y - down.y).toFixed(2)})`);
});

test("the face looks ahead whether flying, seated or skiing; seated, the eagle looks slowly about", () => {
  const poses = [
    poseOwl(owlPose(), flightPose(0.4, 1.1, 1), 0, 0, FLAT, 0, false),
    poseOwl(owlPose(), flightPose(0.4, 1.1, 0), 0, 0, FLAT, 0, false),
    ...[0, 2, 5, 9].map((t) => poseOwl(owlPose(), flying, 1, 0, FLAT, t, false)),
    ...[[0, 0], [0.5, 0.3], [-0.7, 0.4]].map(([roll, pitch]) => poseOwl(owlPose(), flying, 0, 1, { roll: roll!, pitch: pitch!, bank: 0 }, 1, true)),
  ];
  for (const p of poses) {
    const g = gaze(p), up = Math.asin(g.y);
    assert.ok(Math.abs(up) < 0.12, `level within 7° (${up.toFixed(3)} rad)`);
    assert.ok(Math.abs(p.look) < 0.75 && g.z < -0.7, "facing forward, turned at most a little over 40°");
  }
  const looks = [0, 3, 6, 9, 12].map((t) => poseOwl(owlPose(), flying, 1, 0, FLAT, t, false).look);
  assert.ok(Math.max(...looks) - Math.min(...looks) > 0.4, "seated, the head turns as time passes");
  for (let t = 0; t < 10; t += 1 / 60) {
    const a = poseOwl(owlPose(), flying, 1, 0, FLAT, t, false).look, b = poseOwl(owlPose(), flying, 1, 0, FLAT, t + 1 / 60, false).look;
    assert.ok(Math.abs(b - a) < 0.01, "slowly, never a jerk");
  }
});

test("seated: wings folded and still, sitting back, resting on the seat without sinking into it or the chair's back", () => {
  const ride = board(area, T, BOTTOM.x, BOTTOM.z)!, seat = seatPose();
  const beats = [0, 0.7, 1.9, 4.2].map((t) => poseOwl(owlPose(), flightPose(t, t * 10, 1), 1, 0, FLAT, t, false));
  for (const p of beats) {
    assert.ok(Math.abs(p.flap - beats[0]!.flap) < 1e-12 && Math.abs(p.fold - beats[0]!.fold) < 1e-12, "no flapping");
    assert.ok(Math.abs(p.lean - SIT_LEAN) < 1e-9 && p.tuck === 1, "sitting back, wings folded");
    assert.equal(p.shadow, 0, "no ground shadow under the chair, which casts none");
    assert.ok(Math.abs(p.roll) < 0.04, "only a gentle sway");
  }
  // In the chair's own frame (forward +Z, seat pose at the origin): the rump's lowest point is on the
  // seat surface, and nothing of it is behind the seat back's front face.
  seatAt(area, ride, T + 5, seat, placement());
  const at = seatedAt(seat, { x: 0, y: 0, z: 0 });
  const fx = Math.sin(seat.yaw), fz = Math.cos(seat.yaw);
  const ahead = (at.x - seat.x) * fx + (at.z - seat.z) * fz, inward = -((at.x - seat.x) * fz - (at.z - seat.z) * fx) * seat.side;
  assert.ok(Math.abs(at.y - (seat.y + SEAT_TOP) - SIT_HEIGHT * OWL_SCALE) < 1e-9);
  assert.ok(inward > 0.03, "in from the chair's outer side");
  // Every vertex of the model, posed as drawn (head turned as it looks about, wings folded), in the chair's frame.
  const above = (v: Vector3) => (at.y - seat.y) + v.y * OWL_SCALE - SEAT_TOP, back = (v: Vector3) => ahead - v.z * OWL_SCALE;
  const overSeat = (v: Vector3) => back(v) < SEAT_FRONT;
  const flown = span(vertices(poseOwl(owlPose(), flying, 0, 0, FLAT, 0, false), WING));
  for (const p of beats) {
    const all = vertices(p), rump = vertices(p, RUMP).filter(overSeat), feathered = vertices(p, unlike(LOWER_LEG)).filter(overSeat);
    const lowest = Math.min(...rump.map(above)), anything = Math.min(...feathered.map(above));
    assert.ok(lowest > -0.004 && lowest < 0.008, `the rump rests on the seat (${lowest.toFixed(4)} m)`);
    assert.ok(anything > -0.004, `nothing sinks into the seat (${anything.toFixed(4)} m)`);
    // The seat's back (skiShapes.chair): its front face is 0.07 m behind the grip line, leaning back.
    const rearmost = Math.min(...all.filter((v) => above(v) < 0.4).map(back));
    assert.ok(rearmost > -0.045, `the tail and wings clear the seat back (${rearmost.toFixed(3)} m)`);
    // Folded: the wings lie along its flanks, close in, not spread or stuck up.
    const wings = vertices(p, WING), body = vertices(p, /^body$/);
    assert.ok(span(wings) < span(body) + 0.1 && span(wings) < flown / 3, `close in at the flanks (${span(wings).toFixed(3)} against ${span(body).toFixed(3)})`);
    assert.ok(Math.max(...wings.map((v) => v.y)) < Math.max(...body.map((v) => v.y)), "below the shoulders");
  }
  // Its legs hang over the seat's front edge, feet below the seat, clear of the footrest far below.
  for (const l of beats[0]!.legs) {
    const kneeAhead = ahead - l.knee.z * OWL_SCALE, ankleY = (at.y - seat.y) + l.ankle.y * OWL_SCALE;
    assert.ok(kneeAhead > SEAT_FRONT + 0.02, `knee past the seat's edge (${kneeAhead.toFixed(3)} m)`);
    assert.ok(ankleY < SEAT_TOP - 0.03 && ankleY > -0.4, `feet hanging below the seat (${ankleY.toFixed(3)} m)`);
  }
  const feet = vertices(beats[0]!, /^foot_/);
  assert.ok(Math.max(...feet.map(above)) < 0, "the drawn feet hang below the seat");
  assert.ok(Math.min(...feet.map(back)) > SEAT_FRONT, "in front of its edge");
  // The chair model's seat really is where SEAT_TOP and SEAT_FRONT say.
  const seatBox = new Box3().setFromBufferAttribute(chair().getAttribute("position") as never);
  assert.ok(seatBox.min.y < -HANGER);
});

test("on skis: no flapping, a skier's stance with bent knees, each boot standing in its binding on its ski", () => {
  const boot = skiBoot(), ski = skiWithBinding();
  for (const [roll, pitch, bank] of [[0, 0, 0], [0.3, 0.25, 0.2], [-0.45, 0.4, -0.3], [0.85, 0.1, 0.4]] as const) {
    const p = poseOwl(owlPose(), flying, 0, 1, { roll, pitch, bank }, 2, true);
    assert.equal(p.boot, 1);
    assert.ok(p.lean > 0.1 && p.lean < SIT_LEAN - 0.15, "a skier's crouch: more upright than flying, further forward than seated");
    assert.ok(Math.sign(p.tilt) === Math.sign(roll) || roll === 0, "wings balance into the turn");
    assert.ok(roll === 0 ? p.look === 0 : Math.sign(p.look) === -Math.sign(roll), "looking into the turn (a positive roll turns right; a positive look is to its left)");
    // Folded but held a little out from the flanks, never spread as in flight (about 1 across).
    const wide = span(vertices(p, WING)), body = span(vertices(p, /^body$/));
    assert.ok(wide > body && wide < 0.65, `held a little out (${wide.toFixed(2)})`);
    // The drawn foot is the boot's: at the ankle, shrunk away inside it, the shank reaching down into it.
    p.legs.forEach((l, i) => {
      const side = i ? "R" : "L", ankle = new Vector3(l.ankle.x, l.ankle.y, l.ankle.z);
      const far = Math.max(...vertices(p, new RegExp(`^foot_${side}$`)).map((v) => v.distanceTo(ankle)));
      assert.ok(far < 0.003, `the foot is inside its boot (${far.toFixed(4)})`);
      const near = Math.min(...vertices(p, new RegExp(`^shin_${side}$`)).map((v) => v.distanceTo(ankle)));
      assert.ok(near < 0.03, `the shank reaches its boot (${near.toFixed(4)})`);
    });
    for (const l of p.legs) {
      // Knee in front of the hip-to-ankle line: bent forward, not backward or straight.
      const mid = { x: (l.hip.x + l.ankle.x) / 2, y: (l.hip.y + l.ankle.y) / 2, z: (l.hip.z + l.ankle.z) / 2 };
      assert.ok(l.knee.z < mid.z - 0.04, `knee bent forward (${(l.knee.z - mid.z).toFixed(3)})`);
      // The boot's sole on the binding plate, exactly: the foot frame is the ski frame raised BOOT_HEIGHT.
      const sole = new Vector3(0, -(BOOT_HEIGHT - PLATE), 0).applyMatrix4(footFrame(l));
      const plate = new Vector3(0, PLATE, 0).applyMatrix4(skiFrame(l));
      assert.ok(sole.distanceTo(plate) < 1e-9, "boot on the binding, no gap");
      // Boot over the ski, between the binding's toe and heel pieces.
      const b = box(boot, new Matrix4().copy(skiFrame(l)).invert().multiply(footFrame(l)));
      assert.ok(b.min.z > -SKI_FRONT && b.max.z < SKI_BACK && b.min.y > PLATE - 0.005, "boot over the ski");
    }
    // The skis stay parallel.
    const [a, b] = p.legs;
    assert.equal(a.skiPitch, b.skiPitch); assert.equal(a.skiRoll, b.skiRoll); assert.equal(a.skiEdge, b.skiEdge);
    // Side by side, not crossed: in the skis' own frame the right one is a ski's width and more to the side.
    const apart = new Vector3(b.ski.x - a.ski.x, b.ski.y - a.ski.y, b.ski.z - a.ski.z).applyQuaternion(new Quaternion().setFromRotationMatrix(skiFrame(a)).invert());
    assert.ok(apart.x > SKI_HALF_WIDTH * 2 + 0.05 && Math.abs(apart.z) < 0.05, `side by side, neither more than a boot-toe ahead (${apart.x.toFixed(3)}, ${apart.z.toFixed(3)})`);
  }
});

test("pushing on: through the stride each boot stays in its binding, the pushing ski splays toe-out and slides out and back, the other comes back lifted, the legs keep their length", () => {
  const boot = skiBoot();
  const flat = poseOwl(owlPose(), flying, 0, 1, { roll: 0.2, pitch: 0.1, bank: 0.1 }, 2, true);
  const resting = poseOwl(owlPose(), flying, 0, 1, { roll: 0.2, pitch: 0.1, bank: 0.1, push: 0, stride: 1.3 }, 2, true);
  assert.deepEqual(resting, flat, "no push, the stance as before");
  let outMost = 0, lifted = 0, sunk = 0;
  for (let k = 0; k < 16; k++) {
    const stride = (k / 16) * Math.PI * 2;
    for (const [pitch, bank] of [[0.05, 0], [0.15, 0.2], [0.1, -0.25]] as const) {
      const p = poseOwl(owlPose(), flying, 0, 1, { roll: 0, pitch, bank, push: 1, stride }, 2, true);
      const lows: number[] = [];
      p.legs.forEach((l, i) => {
        const side = i ? 1 : -1;
        const sole = new Vector3(0, -(BOOT_HEIGHT - PLATE), 0).applyMatrix4(footFrame(l)), plate = new Vector3(0, PLATE, 0).applyMatrix4(skiFrame(l));
        assert.ok(sole.distanceTo(plate) < 1e-9, `stride ${stride.toFixed(2)}: boot on the binding`);
        const b = box(boot, new Matrix4().copy(skiFrame(l)).invert().multiply(footFrame(l)));
        assert.ok(b.min.z > -SKI_FRONT && b.max.z < SKI_BACK && b.min.y > PLATE - 0.005, "boot over the ski");
        assert.ok(side * l.skiYaw < -0.08, `toe-out (${l.skiYaw.toFixed(2)})`);
        assert.ok(Math.abs(Math.hypot(l.knee.x - l.hip.x, l.knee.y - l.hip.y, l.knee.z - l.hip.z) - THIGH) < 1e-6 && Math.abs(Math.hypot(l.ankle.x - l.knee.x, l.ankle.y - l.knee.y, l.ankle.z - l.knee.z) - SHIN) < 1e-6, "the leg keeps its length: the hips sink to reach");
        outMost = Math.max(outMost, side * l.ski.x - side * flat.legs[i]!.ski.x);
        lows.push(l.ski.y);
      });
      lifted = Math.max(lifted, Math.abs(lows[0]! - lows[1]!));
      sunk = Math.max(sunk, flat.bob - p.bob);
      // Never crossed: the right ski's tail stays right of the left ski's, its tip too.
      const [a, b] = p.legs, ta = new Vector3(0, 0, SKI_BACK).applyMatrix4(skiFrame(a!)), tb = new Vector3(0, 0, SKI_BACK).applyMatrix4(skiFrame(b!));
      assert.ok(tb.x - ta.x > SKI_HALF_WIDTH * 2, `stride ${stride.toFixed(2)}: the tails never cross (${(tb.x - ta.x).toFixed(3)})`);
    }
  }
    // (The stroke reads as hard work: 1.5× PUSH_OUT, PUSH_BACK, PUSH_LIFT and SPLAY of the first version, which reached 0.149 and 0.158.)
  assert.ok(outMost > 0.17, `the pushing ski slides out (${outMost.toFixed(3)})`);
  assert.ok(lifted > 0.17, `the other comes back lifted (${lifted.toFixed(3)})`);
  assert.ok(sunk > 0.01 && sunk <= SINK_MOST + 1e-9, `a skater's low stance, never a squat (sinks ${sunk.toFixed(3)} at most, legs ${(THIGH + SHIN).toFixed(3)})`);
});

test("seated with the skis on: they hang from the boots under the seat's front, clear of the seat and above the footrest, and drawn", () => {
  const ride = board(area, T, BOTTOM.x, BOTTOM.z)!, seat = seatAt(area, ride, T + 5, seatPose(), placement());
  const at = seatedAt(seat, { x: 0, y: 0, z: 0 }), fx = Math.sin(seat.yaw), fz = Math.cos(seat.yaw);
  const ahead = (at.x - seat.x) * fx + (at.z - seat.z) * fz;
  const above = (v: Vector3) => (at.y - seat.y) + v.y * OWL_SCALE - SEAT_TOP, forward = (v: Vector3) => ahead - v.z * OWL_SCALE;
  for (let t = 0; t < 8; t += 0.35) {
    const p = poseOwl(owlPose(), flightPose(t, t * 10, 1), 1, 0, { ...FLAT, worn: 1 }, t, true);
    assert.equal(p.boot, 1, "boots on");
    for (const l of p.legs) {
      const sole = new Vector3(0, -(BOOT_HEIGHT - PLATE), 0).applyMatrix4(footFrame(l)), plate = new Vector3(0, PLATE, 0).applyMatrix4(skiFrame(l));
      assert.ok(sole.distanceTo(plate) < 1e-9, "the boot in its binding");
      for (const z of [-SKI_FRONT, SKI_BACK]) for (const y of [0, -SKI_THICK]) {
        const v = new Vector3(0, y, z).applyMatrix4(skiFrame(l));
        // The seat is a 7 cm slab from its top back from its front edge; the footrest bar half a metre down.
        if (forward(v) < SEAT_FRONT + 0.02) assert.ok(above(v) < -0.07 - 0.03, `t ${t.toFixed(2)}: under the seat, clear of it (${above(v).toFixed(3)} m)`);
        assert.ok(above(v) > -0.45, `above the footrest (${above(v).toFixed(3)} m)`);
      }
    }
  }
  // Without them (a chair taken on foot) the feet dangle as before.
  const bare = poseOwl(owlPose(), flightPose(1, 10, 1), 1, 0, FLAT, 1, false);
  assert.equal(bare.boot, 0);
});

test("all the way down a descent the skis lie on the snow, never under it, and the boots stay on them", () => {
  // Steered: hands off, then A and D in turn, so the skis lie across the slope both ways too.
  // Pushing on, the ski coming back forward is lifted (at most PUSH_LIFT, more digging in), level with the snow.
  const run = skiing(area, descend(area, T)), out = skiPose(), pose = owlPose(), v = new Vector3();
  let under = 0, above = 0, worst = 0, fallen = 0, lifted = 0, stroke = 0;
  for (let t = 0; !out.done && t < 200; t += 0.25) {
    run.pose(T + t, out, t > 10 && t < 40 ? (Math.floor(t / 2.5) % 2 ? 1 : -1) : 0);
    poseOwl(pose, flying, 0, 1, out, t, true);
    const root = rootOnSkis(out);
    for (const l of pose.legs) {
      const m = root.clone().multiply(skiFrame(l));
      // The ski's sole: corners at the tip and tail ends and both edges, and the middle under the binding.
      let lowest = Infinity;
      for (const z of [-SKI_FRONT, 0, SKI_BACK]) for (const x of [-SKI_HALF_WIDTH, SKI_HALF_WIDTH]) {
        v.set(x, -SKI_THICK, z).applyMatrix4(m);
        const gap = v.y - ground(v.x, v.z, office);
        lowest = Math.min(lowest, gap);
        worst = Math.min(worst, gap);
      }
      if (lowest < -0.03) under++;
      // Fallen over after a crash, the skis are on their edges: off the snow but close to it.
      if (run.run()!.fallen > 0) { fallen++; lifted = Math.max(lifted, lowest); }
      // (A millimetre over the lift's own height is the stroke's peak, not floating.)
      // (Digging in, slow, the stroke lifts the ski up to DIG_LIFT higher.)
      else if (lowest > 0.031 + PUSH_LIFT * (1 + DIG_LIFT * (out.dig ?? 0)) * OWL_SCALE * out.push) above++;
      else if (lowest > 0.03) stroke++;
    }
  }
  assert.ok(worst > -0.035, `never more than a few cm into the snow (${worst.toFixed(3)} m)`);
  assert.equal(under, 0, "no ski sunk into the snow");
  assert.equal(above, 0, "no ski floating above the snow");
  assert.ok(stroke > 0, `pushing off at the start, the ski coming back is lifted (${stroke} samples)`);
  assert.ok(lifted < 0.15, `fallen over, the skis rest on their edges close to the snow (${lifted.toFixed(3)} m at most, ${fallen} samples)`);
});

test("the knee solver keeps both segment lengths, bending forward", () => {
  const k = { x: 0, y: 0, z: 0 };
  knee(k, { x: 0, y: 0, z: 0 }, { x: 0.02, y: -0.4, z: 0.05 }, 0.24, 0.3);
  assert.ok(Math.abs(Math.hypot(k.x, k.y, k.z) - 0.24) < 1e-9);
  assert.ok(Math.abs(Math.hypot(k.x - 0.02, k.y + 0.4, k.z - 0.05) - 0.3) < 1e-9);
  assert.ok(k.z < 0, "forward");
  knee(k, { x: 0, y: 0, z: 0 }, { x: 0, y: -2, z: 0 }, 0.24, 0.3);
  assert.ok(Math.abs(k.y + 0.24) < 1e-6, "out of reach: straight towards the ankle");
});

test("the pose writes into its own objects: no allocation per frame", () => {
  const p = owlPose(), legs = p.legs, ankle = p.legs[0].ankle;
  poseOwl(p, flying, 0.3, 0.6, { roll: 0.2, pitch: 0.1, bank: 0 }, 1, true);
  assert.equal(p.legs, legs); assert.equal(p.legs[0].ankle, ankle);
  const f = { bob: 0, flap: 0, fold: 0, lean: 0 };
  assert.equal(flightPose(1, 2, 0.5, f), f);
  assert.deepEqual(flightPose(1, 2, 0.5), f);
  const both: OwlPose = poseOwl(owlPose(), flying, 1, 1, FLAT, 0, false);
  assert.ok(Math.abs(both.lean - (SIT_LEAN + SKI_LEAN) / 2) < 1e-9, "both at once share the weight");
  // The rig writes into the bones' own transforms.
  const q = rig.head.bone.quaternion;
  poseEagle(rig, both, THIGH, SHIN);
  assert.equal(rig.head.bone.quaternion, q);
});

test("fallen over beside an obstacle, on any slope and facing any way, the skis never go into the snow", () => {
  const area = new SkiArea(office), v = new Vector3(), out = skiPose();
  let worst = Infinity, lying = 0;
  for (const o of OBSTACLES.filter((_, i) => i % 3 === 0)) for (let k = 0; k < 12; k++) {
    // Stopped at the obstacle's side, facing it, then fallen over (downhill, as steer.ts has it).
    const yaw = (k * Math.PI) / 6, r = startAt(area, 0, 0, 0, yaw, 0, yaw);
    r.u = o.u - Math.cos(yaw - runPoint(area, o.u, o.s).yaw) * (o.r + EAGLE_R);
    r.s = o.s + Math.sin(yaw - runPoint(area, o.u, o.s).yaw) * (o.r + EAGLE_R);
    r.yaw = yaw;
    for (const fallen of [FALL - 0.15, FALL / 2, 0.3]) {
      r.side = 1; r.fallen = fallen;
      runPose(area, r, r, 1, out);
      if (out.bank > 0) { r.side = -1; runPose(area, r, r, 1, out); }
      lying = Math.max(lying, Math.abs(out.roll));
      const pose = poseOwl(owlPose(), flying, 0, 1, out, 5, true), root = rootOnSkis(out);
      for (const l of pose.legs) {
        const m = root.clone().multiply(skiFrame(l));
        for (const z of [-SKI_FRONT, 0, SKI_BACK]) for (const x of [-SKI_HALF_WIDTH, SKI_HALF_WIDTH]) {
          v.set(x, -SKI_THICK, z).applyMatrix4(m);
          worst = Math.min(worst, v.y - ground(v.x, v.z, office));
        }
      }
    }
  }
  assert.ok(lying > 1.2, `it lies right over on its side (${lying.toFixed(2)} rad)`);
  assert.ok(worst > -0.03, `never into the snow (${worst.toFixed(3)} m at worst)`);
});
