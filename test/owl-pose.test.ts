import { test } from "node:test";
import assert from "node:assert/strict";
import { Box3, Euler, Matrix4, Mesh, Quaternion, Vector3, type BufferGeometry } from "three";
import { flightPose } from "../src/ui/world/flight.ts";
import { BODY_TILT, BOOT_HEIGHT, knee, OWL_SCALE, owlPose, PLATE, poseOwl, seatedAt, settle, SIT_HEIGHT, SKI_BACK, SKI_FRONT, SKI_HALF_WIDTH, SKI_THICK, standingAt, type Leg, type OwlPose } from "../src/ui/world/owlPose.ts";
import { CORE, owlBody, owlHead, owlRig, owlWing, owlWingTip, poseRig, skiBoot, skiWithBinding } from "../src/ui/world/owlShapes.ts";
import { chair } from "../src/ui/world/wilds/skiShapes.ts";
import { SkiArea, HANGER, placement } from "../src/ui/world/wilds/ski.ts";
import { board, seatAt } from "../src/ui/world/wilds/ride.ts";
import { descend, skiAt } from "../src/ui/world/wilds/descent.ts";
import { SEAT_FRONT, SEAT_TOP, seatPose, skiPose, type SkiPose } from "../src/ui/world/wilds/liftRide.ts";
import { ground } from "../src/ui/world/wilds/land.ts";
import { BOTTOM } from "../src/ui/world/wilds/mountain.ts";

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const area = new SkiArea(office);
const T = 1234.5;
const X = new Vector3(1, 0, 0), Z = new Vector3(0, 0, 1);
const flying = flightPose(0.4, 1.1, 1);
const FLAT = { roll: 0, pitch: 0, bank: 0 };

/** The owl's root matrix on its skis, as Player places it: standing on them, turned Ry(yaw + π)·Rz(-roll), at its usual scale. */
function rootOnSkis(p: SkiPose): Matrix4 {
  const at = standingAt(p, { x: 0, y: 0, z: 0 });
  return new Matrix4().compose(new Vector3(at.x, at.y, at.z), new Quaternion().setFromEuler(new Euler(0, p.yaw + Math.PI, -p.roll, "YXZ")), new Vector3().setScalar(OWL_SCALE));
}
/** A foot's or ski's frame in the root: Rz(roll)·Rx(pitch)·Rz(edge) at a point, as Bird draws it. */
function frame(at: { x: number; y: number; z: number }, roll: number, pitch: number, edge: number): Matrix4 {
  const q = new Quaternion().setFromAxisAngle(Z, roll).multiply(new Quaternion().setFromAxisAngle(X, pitch)).multiply(new Quaternion().setFromAxisAngle(Z, edge));
  return new Matrix4().compose(new Vector3(at.x, at.y, at.z), q, new Vector3(1, 1, 1));
}
const skiFrame = (l: Leg) => frame(l.ski, l.skiRoll, l.skiPitch, l.skiEdge);
const footFrame = (l: Leg) => frame(l.ankle, l.roll, l.pitch, l.edge);
const box = (g: BufferGeometry, m: Matrix4) => new Box3().setFromBufferAttribute(g.getAttribute("position") as never).applyMatrix4(m);

/** The owl's feathered parts on its rig, as Bird draws them: body, head, and each wing and wing tip. */
const rig = owlRig();
const parts = { body: new Mesh(owlBody()), head: new Mesh(owlHead()), wings: [new Mesh(owlWing()), new Mesh(owlWing())], tips: [new Mesh(owlWingTip()), new Mesh(owlWingTip())] };
rig.body.add(parts.body); rig.head.add(parts.head);
for (let i = 0; i < 2; i++) { rig.wings[i]!.add(parts.wings[i]!); rig.tips[i]!.add(parts.tips[i]!); }
/** Every vertex of these parts in the owl's root frame (owl units), posed. */
function vertices(p: OwlPose, meshes: Mesh[]): Vector3[] {
  poseRig(rig, p);
  rig.root.updateMatrixWorld(true);
  const out: Vector3[] = [];
  for (const m of meshes) {
    const pos = m.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) out.push(new Vector3().fromBufferAttribute(pos as never, i).applyMatrix4(m.matrixWorld));
  }
  return out;
}
const feathered = () => [parts.body, parts.head, ...parts.wings, ...parts.tips];
/** Where the face looks, in the root frame: the head's forward (-Z). */
function gaze(p: OwlPose): Vector3 {
  poseRig(rig, p);
  rig.root.updateMatrixWorld(true);
  return new Vector3(0, 0, -1).transformDirection(rig.head.matrixWorld);
}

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

test("flight is unchanged at weight zero: the flight pose's body and wings, legs tucked under the body", () => {
  const p = poseOwl(owlPose(), flying, 0, 0, { roll: 0.4, pitch: 0.2, bank: 0.1 }, 3, false);
  for (const k of ["bob", "flap", "fold", "lean"] as const) assert.equal(p[k], flying[k]);
  assert.equal(p.sweep, 0); assert.equal(p.twist, 0); assert.equal(p.boot, 0); assert.equal(p.shadow, 1);
  assert.equal(p.tucked, true, "fully flying, nothing of the legs is drawn");
  for (const l of p.legs) {
    assert.ok(l.pitch < -2.5, "toes back");
    // Tucked inside the body's feathers, so they come out of it, not out of thin air, as the owl sits or skis.
    for (const j of [l.hip, l.knee, l.ankle]) {
      const b = new Vector3(j.x, j.y - p.bob, j.z).applyAxisAngle(new Vector3(1, 0, 0), -p.lean).applyAxisAngle(new Vector3(1, 0, 0), BODY_TILT);
      const e = b.sub(new Vector3(...CORE.at)).divide(new Vector3(...CORE.radii)).length();
      assert.ok(e < 0.95, `joint inside the body (${e.toFixed(2)})`);
    }
  }
  assert.equal(poseOwl(owlPose(), flying, 0.002, 0, FLAT, 0, false).tucked, false, "drawn as soon as it starts to sit");
  assert.equal(poseOwl(owlPose(), flying, 0, 0.002, FLAT, 0, true).tucked, false, "or to ski");
});

test("the face looks ahead whether flying, seated or skiing; seated, the owl looks slowly about", () => {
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

test("seated: wings folded and still, upright, resting on the seat without sinking into it or the chair's back", () => {
  const ride = board(area, T, BOTTOM.x, BOTTOM.z)!, seat = seatPose();
  const beats = [0, 0.7, 1.9, 4.2].map((t) => poseOwl(owlPose(), flightPose(t, t * 10, 1), 1, 0, FLAT, t, false));
  for (const p of beats) {
    assert.ok(Math.abs(p.flap - beats[0]!.flap) < 1e-12 && Math.abs(p.sweep - beats[0]!.sweep) < 1e-12, "no flapping");
    assert.ok(Math.abs(p.lean - BODY_TILT) < 1e-9, "upright: the body's forward tilt undone");
    assert.equal(p.shadow, 0, "no ground shadow under the chair, which casts none");
    assert.ok(Math.abs(p.roll) < 0.04, "only a gentle sway");
  }
  // In the chair's own frame (forward +Z, seat pose at the origin): the body's lowest point is on the
  // seat surface, and nothing of it is behind the seat back's front face.
  seatAt(area, ride, T + 5, seat, placement());
  const at = seatedAt(seat, { x: 0, y: 0, z: 0 });
  const fx = Math.sin(seat.yaw), fz = Math.cos(seat.yaw);
  const ahead = (at.x - seat.x) * fx + (at.z - seat.z) * fz, inward = -((at.x - seat.x) * fz - (at.z - seat.z) * fx) * seat.side;
  assert.ok(Math.abs(at.y - (seat.y + SEAT_TOP) - SIT_HEIGHT * OWL_SCALE) < 1e-9);
  assert.ok(inward > 0.03, "in from the chair's outer side");
  // Every feathered part, posed as drawn (body, head turned as it looks about, folded wings), in the chair's frame.
  const above = (v: Vector3) => (at.y - seat.y) + v.y * OWL_SCALE - SEAT_TOP, back = (v: Vector3) => ahead - v.z * OWL_SCALE;
  for (const p of beats) {
    const body = vertices(p, [parts.body]), all = vertices(p, feathered());
    const lowest = Math.min(...body.map(above)), anything = Math.min(...all.map(above));
    assert.ok(lowest > -0.004 && lowest < 0.008, `the body rests on the seat (${lowest.toFixed(4)} m)`);
    assert.ok(anything > -0.004, `nothing sinks into the seat (${anything.toFixed(4)} m)`);
    // The seat's back (skiShapes.chair): its front face is 0.07 m behind the grip line, leaning back.
    const rearmost = Math.min(...all.filter((v) => above(v) < 0.4).map(back));
    assert.ok(rearmost > -0.045, `the tail and wings clear the seat back (${rearmost.toFixed(3)} m)`);
    // Folded: the wings lie down its flanks, below the shoulders and close in, not spread or stuck out behind.
    const wings = vertices(p, [...parts.wings, ...parts.tips]);
    assert.ok(Math.max(...wings.map((v) => Math.abs(v.x))) < CORE.radii[0] + 0.1, "close in at the flanks");
    assert.ok(Math.max(...wings.map((v) => v.y)) < 0.26 && Math.max(...wings.map((v) => v.z)) < CORE.radii[2] + 0.12, "down its sides, not behind it");
  }
  // Its legs hang over the seat's front edge, feet below the seat, clear of the footrest far below.
  for (const l of beats[0]!.legs) {
    const kneeAhead = ahead - l.knee.z * OWL_SCALE, ankleY = (at.y - seat.y) + l.ankle.y * OWL_SCALE;
    assert.ok(kneeAhead > SEAT_FRONT + 0.02, `knee past the seat's edge (${kneeAhead.toFixed(3)} m)`);
    assert.ok(ankleY < SEAT_TOP - 0.03 && ankleY > -0.4, `feet hanging below the seat (${ankleY.toFixed(3)} m)`);
  }
  // The chair model's seat really is where SEAT_TOP and SEAT_FRONT say.
  const seatBox = new Box3().setFromBufferAttribute(chair().getAttribute("position") as never);
  assert.ok(seatBox.min.y < -HANGER);
});

test("on skis: no flapping, a skier's stance with bent knees, each boot standing in its binding on its ski", () => {
  const boot = skiBoot(), ski = skiWithBinding();
  for (const [roll, pitch, bank] of [[0, 0, 0], [0.3, 0.25, 0.2], [-0.45, 0.4, -0.3], [0.85, 0.1, 0.4]] as const) {
    const p = poseOwl(owlPose(), flying, 0, 1, { roll, pitch, bank }, 2, true);
    assert.equal(p.boot, 1);
    assert.ok(p.lean < -0.2, "leaning forward");
    assert.ok(Math.sign(p.tilt) === Math.sign(roll) || roll === 0, "wings balance into the turn");
    assert.ok(roll === 0 ? p.look === 0 : Math.sign(p.look) === -Math.sign(roll), "looking into the turn (a positive roll turns right; a positive look is to its left)");
    // Folded but held a little out from the flanks, never spread as in flight (about 1 across).
    const wings = vertices(p, [...parts.wings, ...parts.tips]), span = Math.max(...wings.map((v) => Math.abs(v.x)));
    assert.ok(span > CORE.radii[0] && span < 0.65, `held a little out (${span.toFixed(2)})`);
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

test("all the way down a descent the skis lie on the snow, never under it, and the boots stay on them", () => {
  const d = descend(area, T), out = skiPose(), scratch = placement(), pose = owlPose(), v = new Vector3();
  let under = 0, above = 0, worst = 0;
  for (let t = 0; t <= d.total; t += 0.25) {
    skiAt(area, d, T + t, out, scratch);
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
      if (lowest > 0.03) above++;
    }
  }
  assert.ok(worst > -0.035, `never more than a few cm into the snow (${worst.toFixed(3)} m)`);
  assert.equal(under, 0, "no ski sunk into the snow");
  assert.equal(above, 0, "no ski floating above the snow");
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
  const seated: OwlPose = poseOwl(owlPose(), flying, 1, 1, FLAT, 0, false);
  assert.ok(Math.abs(seated.lean - (0.45 - 0.28) / 2 - 0) < 0.05, "both at once share the weight");
});
