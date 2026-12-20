import { test } from "node:test";
import assert from "node:assert/strict";
import { Matrix4, Quaternion, Vector3 } from "three";
import { benchHit, benchSeat, droppingAt, DROP, FOLDED, GLASSES_ON, GLASSES_Z, glassesAt, LIFTED, lookTo, perchAt, RELEASE, SEATS, SETTLE, STAND_SEATS_PLACED, TAKEN, toWorld, wingTarget, type Bench } from "../src/ui/world/regions/beach/bench.ts";
import { WING } from "../src/ui/world/regions/beach/benchSit.ts";
import { COURT, COURT_YAW, COURTS, LEVEL } from "../src/ui/world/regions/beach/region.ts";
import { STAND, STAND_SEAT_COUNT, tierBack, tierTop } from "../src/ui/world/regions/beach/standPlace.ts";
import { BRIDGE, HINGE, LENS, lying, sunglassesGeometry } from "../src/ui/world/regions/beach/sunglasses.ts";
import { seatPose } from "../src/ui/world/regions/mountain/liftRide.ts";
import { eagleRig, HAND_TIP, poseEagle, reachWing } from "../src/ui/world/eagleRig.ts";
import { OWL_SCALE, owlPose, poseOwl, seatedAt, SHIN, SIT_HEIGHT, THIGH } from "../src/ui/world/owlPose.ts";
import { loadEagle, readGlb, skinned } from "./eagle.fixture.ts";

// The eagle's seats on the spectator stands, its wing putting the sunglasses on and taking them off,
// and the glasses' fit on its head (models/eagle.glb, read in Node by eagle.fixture.ts).
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const inCourt = (court: number, x: number, z: number) => {
  const c = COURTS[court]!, dx = x - c.x, dz = z - c.z, cy = Math.cos(COURT_YAW), sy = Math.sin(COURT_YAW);
  return { x: dx * cy - dz * sy, z: dx * sy + dz * cy };
};
const inSeat = (b: Bench, x: number, z: number) => {
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw), dx = x - b.x, dz = z - b.z;
  return { x: dx * c - dz * s, z: dx * s + dz * c };
};

test("the stands' seats: three on each stand, on its tiers' boards, facing straight down the court", () => {
  assert.equal(STAND_SEATS_PLACED.length, STAND_SEAT_COUNT);
  assert.equal(STAND_SEAT_COUNT, 6);
  for (const b of STAND_SEATS_PLACED) {
    assert.equal(b.kind, "stand");
    assert.equal(b.y, LEVEL, "the stands stand on the pad");
    const seat = benchSeat(b, seatPose()), here = inCourt(b.court, seat.x, seat.z);
    // Past the court's end, facing along its length: 10 m ahead is on the court, its centre line nearly straight ahead.
    assert.ok(Math.abs(here.z) > COURT.half + 4, `past the court's end: ${here.z}`);
    const ahead = inCourt(b.court, seat.x + Math.sin(seat.yaw) * 10, seat.z + Math.cos(seat.yaw) * 10);
    assert.ok(Math.abs(ahead.x) < COURT.halfWidth && Math.abs(ahead.z) < COURT.half, `ahead is the court: ${JSON.stringify(ahead)}`);
    assert.ok(Math.abs(lookTo(b.yaw, seat.x, seat.z, COURTS[b.court]!.x, COURTS[b.court]!.z)) < 0.25, "the court's middle ahead");
    // The nearer court, not the other one.
    const other = COURTS[1 - b.court]!, mine = COURTS[b.court]!;
    assert.ok(Math.hypot(seat.x - mine.x, seat.z - mine.z) < Math.hypot(seat.x - other.x, seat.z - other.z));
  }
});

test("on a stand the eagle sits on its tier's board, its glasses beside it on the board", () => {
  for (const b of STAND_SEATS_PLACED) {
    const tier = [0, 1, 2].find((r) => near(b.top, tierTop(r), 1e-9));
    assert.notEqual(tier, undefined, "on a tier's top");
    const middle = seatedAt(benchSeat(b, seatPose()), { x: 0, y: 0, z: 0 });
    assert.ok(near(middle.y, LEVEL + tierTop(tier!) + SIT_HEIGHT * OWL_SCALE, 1e-9), "resting on the board");
    // The board, in the stand's frame: its middle tierBack behind the stand's front, STAND.depth deep, STAND.length long.
    const local = inSeat(b, middle.x, middle.z);
    assert.ok(Math.abs(local.x) < 1e-9, "at its spot along the tier");
    assert.ok(local.z > -STAND.depth / 2 && local.z < STAND.depth / 2 + 0.05, `over the board: ${local.z}`);
    const stand = inSeat(b, b.x, b.z);
    assert.ok(near(stand.z, 0));
    // The stand is centred on its court's line (the court's world z); the seat along it, clear of its ends.
    assert.ok(Math.abs(b.z - COURTS[b.court]!.z) < STAND.length / 2 - 0.4, "on the stand's length, clear of its ends");
    // The glasses on the board to its left, within the wing's reach.
    const g = toWorld(b, b.glassesX, GLASSES_Z, { x: 0, z: 0 }), gl = inSeat(b, g.x, g.z);
    assert.ok(Math.abs(gl.z) < STAND.depth / 2 && Math.abs(b.glassesX) < STAND.length / 2);
    assert.ok(lookTo(b.yaw, middle.x, middle.z, g.x, g.z) > 1, "to its left");
    assert.ok(near(b.glassesY, b.top), "lying on the board");
  }
  // Two seats never share a spot or a pair of glasses.
  for (let i = 0; i < SEATS.length; i++) for (let j = i + 1; j < SEATS.length; j++) {
    assert.ok(Math.hypot(SEATS[i]!.x - SEATS[j]!.x, SEATS[i]!.z - SEATS[j]!.z) > 1, `${i} and ${j}`);
  }
  assert.ok(tierBack(2) > tierBack(1));
});

test("a click on a stand's tier takes the seat there; the bottom tier takes the middle tier's seat; the sand beside does not", () => {
  const ray = (from: [number, number, number], to: [number, number, number]) => {
    const d = new Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize();
    return benchHit(from[0], from[1], from[2], d.x, d.y, d.z);
  };
  STAND_SEATS_PLACED.forEach((b) => {
    const i = SEATS.indexOf(b), front = toWorld(b, 0, 8, { x: 0, z: 0 });
    // From the court's end, at the seat itself, and a little along the tier.
    assert.equal(ray([front.x, 1.6, front.z], [b.x, b.y + b.top + 0.05, b.z]).bench, i, `seat ${i}`);
    const along = toWorld(b, 0.6 * Math.sign(b.hit.x1 + b.hit.x0 || 1), 0, { x: 0, z: 0 });
    assert.equal(ray([front.x, 1.6, front.z], [along.x, b.y + b.top + 0.05, along.z]).bench, i, `seat ${i} along its tier`);
  });
  const mid = STAND_SEATS_PLACED.find((b) => b.top === tierTop(1))!, low = toWorld(mid, 2, tierBack(1) - tierBack(0), { x: 0, z: 0 });
  const front = toWorld(mid, 2, 8, { x: 0, z: 0 });
  assert.equal(ray([front.x, 1.2, front.z], [low.x, LEVEL + tierTop(0), low.z]).bench, SEATS.indexOf(mid), "the bottom tier");
  const sand = toWorld(mid, 0, 4, { x: 0, z: 0 });
  assert.equal(ray([front.x, 1.6, front.z], [sand.x, LEVEL, sand.z]).bench, -1);
});

// The seated eagle, posed as Player and Bench.tsx pose it on a seat `t` seconds after it sat.
const glb = readGlb();
function seated(b: Bench, t: number) {
  const eagle = loadEagle(glb), rig = eagleRig(eagle.root), p = owlPose();
  poseOwl(p, { bob: 0, flap: 0, fold: 0, lean: 0 }, 1, 0, { roll: 0, pitch: 0, bank: 0 }, 0, false);
  const l = perchAt(t, NaN, { look: 0, nod: 0, roll: 0, lean: 0, watching: 0, control: 0 });
  p.look = p.look * (1 - l.control) + l.look * l.control; p.nod += l.nod; p.roll += l.roll; p.lean += l.lean;
  poseEagle(rig, p, THIGH, SHIN);
  // Bird's group: at the seated middle, turned to face the court, at the seated scale.
  const middle = seatedAt(benchSeat(b, seatPose()), { x: 0, y: 0, z: 0 });
  eagle.root.position.set(middle.x, middle.y, middle.z);
  eagle.root.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), b.yaw + Math.PI);
  eagle.root.scale.setScalar(OWL_SCALE);
  eagle.root.updateMatrixWorld(true);
  const frame = (name: string) => { const i = eagle.bones.findIndex((x) => x.name === name); return new Matrix4().multiplyMatrices(eagle.bones[i]!.matrixWorld, eagle.inverses[i]!); };
  const hand = WING < 0 ? "hand_L" : "hand_R", tip = new Vector3(HAND_TIP[0] * WING, HAND_TIP[1], HAND_TIP[2]);
  /** Bird's step: reach where Bench.tsx says, then where the wing's tip is (world). */
  const reach = (target: Vector3, weight: number) => {
    reachWing(rig, WING, target.clone().applyMatrix4(eagle.root.matrixWorld.clone().invert()), weight);
    eagle.root.updateMatrixWorld(true);
    return tip.clone().applyMatrix4(frame(hand));
  };
  return { eagle, rig, p, frame, reach, tipNow: () => tip.clone().applyMatrix4(frame(hand)) };
}
/** Where Bench.tsx has the glasses' hinge lying on seat b (world). */
function lyingHinge(b: Bench) {
  const spot = toWorld(b, b.glassesX, GLASSES_Z, { x: 0, z: 0 });
  const m = lying(new Matrix4(), spot.x, b.y + b.glassesY, spot.z, b.yaw + Math.PI, OWL_SCALE);
  return new Vector3(HINGE[0] - BRIDGE[0], HINGE[1] - BRIDGE[1], HINGE[2] - BRIDGE[2]).applyMatrix4(m);
}

test("the eagle's own left wing takes the glasses off the seat with its tip and puts them on its face, then folds", () => {
  for (const b of SEATS) {
    const at = (t: number) => {
      const e = seated(b, t), g = glassesAt(t, { reach: 0, held: 0, lift: 0, on: 0 }), head = e.frame("head");
      const front = new Vector3(HINGE[0] - 0.04, HINGE[1] + 0.015, HINGE[2] - 0.11).applyMatrix4(head), face = new Vector3(...HINGE).applyMatrix4(head);
      const target = wingTarget(g, lyingHinge(b), front, face, new Vector3()) as Vector3;
      const folded = e.tipNow();
      return { g, target, tip: e.reach(target, g.reach), folded, face };
    };
    // Taking them: the wing's tip on the hinge lying on the seat (a centimetre at most), well out from its folded place.
    const take = at(TAKEN);
    assert.equal(take.g.reach, 1);
    assert.ok(take.tip.distanceTo(lyingHinge(b)) < 0.01, `${b.kind}: the tip ${take.tip.distanceTo(lyingHinge(b)).toFixed(3)} m from the glasses`);
    assert.ok(take.folded.distanceTo(take.tip) > 0.15, "the wing really moved out");
    // On its face: the tip at the worn hinge, beside its eye.
    const on = at(GLASSES_ON);
    assert.ok(on.tip.distanceTo(on.face) < 0.005, `${b.kind}: the tip ${on.tip.distanceTo(on.face).toFixed(4)} m from the hinge on its face`);
    // Halfway up, above the seat and below the head.
    const up = at((TAKEN + LIFTED) / 2);
    assert.ok(up.tip.y > lyingHinge(b).y + 0.05 && up.tip.y < on.face.y + 0.05, "on the way up");
    // Folded again: no reach.
    assert.equal(at(FOLDED).g.reach, 0);
  }
});

test("the reach blends from the posed wing: none leaves it as posed, the other wing never moves", () => {
  const b = SEATS[0]!, e = seated(b, SETTLE), bones = e.eagle.bones;
  const before = bones.map((x) => x.quaternion.clone());
  e.reach(new Vector3(b.x, b.y + 1, b.z), 0);
  bones.forEach((x, i) => assert.ok(x.quaternion.equals(before[i]!), x.name));
  e.reach(lyingHinge(b), 1);
  const side = (name: string) => /_([LR])(_|$)/.exec(name)?.[1], mine = WING < 0 ? "L" : "R";
  bones.forEach((x, i) => { if (!/^(upperarm|forearm|hand|primary|secondary|tertial)_/.test(x.name) || side(x.name) !== mine) assert.ok(x.quaternion.equals(before[i]!), `${x.name} unmoved`); });
  assert.ok(bones.some((x, i) => x.name === `hand_${mine}` && !x.quaternion.equals(before[i]!)), "the reaching wing moved");
});

test("standing up, the wing pulls them off and lets go, and they are back on the seat in DROP", () => {
  const d = { reach: 0, pull: 0, fly: 0 };
  assert.deepEqual(droppingAt(0, d), { reach: 0, pull: 0, fly: 0 });
  droppingAt(RELEASE, d); assert.equal(d.pull, 1); assert.equal(d.fly, 0); assert.ok(d.reach > 0.5, "the wing out as it lets go");
  droppingAt(DROP, d); assert.equal(d.fly, 1); assert.ok(d.reach < 1e-9, "and folded again");
  assert.ok(RELEASE < DROP / 2);
});

test("the glasses on its face: in front of both eyes, the bridge over the top of the beak, the arms back along the head, never inside it and never far off it", () => {
  const eagle = loadEagle(glb);
  // The head at rest, the model's own coordinates (Bird's head frame maps these to the world).
  const head = skinned(eagle, (bone) => bone === "head" || bone === "neck");
  const g = sunglassesGeometry(), pos = g.getAttribute("position"), v = new Vector3();
  const R = 0.004;
  let worst = Infinity, far = 0;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).add(new Vector3(...BRIDGE));
    // Outside the head: past its side at this height and depth, or above its top here.
    let side = -1, top = -1, nearest = Infinity;
    for (const h of head) {
      if (Math.abs(h.y - v.y) < R && Math.abs(h.z - v.z) < R && Math.sign(h.x) === Math.sign(v.x || 1)) side = Math.max(side, Math.abs(h.x));
      if (Math.abs(h.x - v.x) < R && Math.abs(h.z - v.z) < R) top = Math.max(top, h.y);
      nearest = Math.min(nearest, h.distanceTo(v));
    }
    const clear = Math.max(side < 0 ? Infinity : Math.abs(v.x) - side, top < 0 ? Infinity : v.y - top);
    worst = Math.min(worst, clear);
    far = Math.max(far, nearest);
  }
  assert.ok(worst > 0.001, `no part inside the head (closest ${worst.toFixed(4)})`);
  assert.ok(far < 0.03, `no part floating off it (furthest ${far.toFixed(4)} from the head)`);
  // Each lens over its eye (eagle.py EYE_CENTRE ±0.053, 0.182, −0.466; radius 0.0165): the eye inside the lens's outline, seen from the side.
  for (const s of [1, -1]) {
    const eye = { x: s * 0.053, y: 0.182, z: -0.466 };
    assert.ok(Math.abs(eye.y - LENS.y) + 0.0165 < LENS.ry + 0.004 && Math.abs(eye.z - LENS.z) + 0.0165 < LENS.rz + 0.004, "the eye behind the lens");
  }
  // The bridge on the midline over the top of the beak just in front of the cere (the beak's top there is at about y 0.191), the arms reaching back past the eyes.
  assert.ok(BRIDGE[0] === 0 && BRIDGE[1] > 0.19 && BRIDGE[1] < 0.2 && BRIDGE[2] < -0.515);
  // The founder's bridge: nearly straight from lens to lens, just one small bump over the beak, not an
  // arch up the forehead: between the lenses (|x| < 4 cm) the wire tops out under 2 cm above the lenses'
  // middles and is highest at the midline, in front of the eyes' line.
  let topY = -Infinity, topX = 0, frontZ = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i) + BRIDGE[1];
    if (g.getAttribute("lens").getX(i) !== 0 || Math.abs(x) > 0.04) continue;
    if (y > topY) { topY = y; topX = x; }
    frontZ = Math.max(frontZ, pos.getZ(i) + BRIDGE[2]);
  }
  assert.ok(topY - LENS.y < 0.02 + 0.006, `a small bump (top ${(topY - LENS.y).toFixed(4)} above the lenses' middles)`);
  assert.ok(Math.abs(topX) < 0.005, "highest at the midline");
  assert.ok(frontZ < LENS.z - LENS.rz, "the bridge in front of the lenses' front ends, across the beak");
  g.computeBoundingBox();
  assert.ok(g.boundingBox!.max.z + BRIDGE[2] > -0.4, "arms back along the head behind the eyes");
  // The hinge the wing holds is the left lens's outer end, on the left.
  assert.ok(HINGE[0] < -0.08 && HINGE[2] > LENS.z);
  // Worn, the glasses turn with the head exactly: the same frame, no offset that depends on the pose.
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.1), h = new Matrix4().compose(new Vector3(1, 2, 3), q, new Vector3(0.62, 0.62, 0.62));
  const worn = h.clone().multiply(new Matrix4().makeTranslation(...BRIDGE));
  const a = new Vector3(...HINGE).applyMatrix4(h), c = new Vector3(HINGE[0] - BRIDGE[0], HINGE[1] - BRIDGE[1], HINGE[2] - BRIDGE[2]).applyMatrix4(worn);
  assert.ok(a.distanceTo(c) < 1e-9);
});

