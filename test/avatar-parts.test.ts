import { test } from "node:test";
import assert from "node:assert/strict";
import { Box3, Vector3, type BufferGeometry } from "three";
import { FOOT, FOREARM, SHIN, THIGH, UPPER_ARM } from "../src/ui/world/gym.ts";
import { HAIR, HAND, HEAD, HEAD_R, limbOutline, LIMBS, SHOE, TORSO, TORSO_DEPTH, type LimbShape } from "../src/ui/world/avatarParts.ts";

const box = (g: BufferGeometry) => new Box3().setFromBufferAttribute(g.getAttribute("position") as never);

test("limbs are as long as the rig the gym and the ping pong table pose", () => {
  // The joints sit where gym.ts's reach and pingpong.ts's stance expect them; the shapes must fill those lengths.
  assert.equal(LIMBS.thigh.length, THIGH);
  assert.equal(LIMBS.shin.length, SHIN);
  assert.equal(LIMBS.upperArm.length, UPPER_ARM);
  // The forearm stops at the wrist; the hand round the grip point finishes it at FOREARM.
  assert.ok(LIMBS.forearm.length < FOREARM && FOREARM - LIMBS.forearm.length < 0.07);
});

test("limbs taper: fuller at the top than at the wrist or ankle, not one width all along like a sausage", () => {
  for (const [name, shape] of Object.entries(LIMBS) as [string, LimbShape][]) {
    const pts = limbOutline(shape);
    const widest = Math.max(...pts.map(([r]) => r));
    assert.ok(shape.top > shape.bottom, name);
    assert.ok(widest > shape.bottom * 1.25, `${name}: widest ${widest} vs ${shape.bottom}`);
    // The widest point is in the upper half: thigh, calf, upper arm and forearm muscles.
    const at = pts.find(([r]) => r === widest)![1];
    assert.ok(at > -shape.length * 0.5, `${name}: widest at ${at}`);
  }
});

test("a limb's ends are rounded about its joints, so a bent knee or elbow stays closed", () => {
  for (const [name, shape] of Object.entries(LIMBS) as [string, LimbShape][]) {
    const pts = limbOutline(shape);
    // Closed: it starts and ends on the axis, below the lower joint and above the upper one.
    assert.ok(pts[0]![0] < 1e-3 && pts.at(-1)![0] < 1e-3, name);
    assert.ok(Math.abs(pts[0]![1] - (-shape.length - shape.bottom)) < 1e-9, name);
    assert.ok(Math.abs(pts.at(-1)![1] - shape.top) < 1e-9, name);
    // Every point beyond a joint is on a sphere about it: turning about the joint sweeps the same surface.
    for (const [r, y] of pts) {
      if (y > 0) assert.ok(Math.abs(Math.hypot(r, y) - shape.top) < 1e-3, `${name} top ${r},${y}`);
      if (y < -shape.length) assert.ok(Math.abs(Math.hypot(r, y + shape.length) - shape.bottom) < 1e-3, `${name} bottom ${r},${y}`);
    }
    // It runs bottom to top, so the lathe's faces point out.
    for (let i = 1; i < pts.length; i++) assert.ok(pts[i]![1] >= pts[i - 1]![1], `${name} at ${i}`);
  }
  // At the knee and elbow the two ends meet: the lower limb's top is no narrower than the upper limb's bottom less a little.
  assert.ok(LIMBS.shin.top >= LIMBS.thigh.bottom * 0.95);
  assert.ok(LIMBS.forearm.top >= LIMBS.upperArm.bottom * 0.95);
});

test("the hand is round the grip point, where the bar, the paddle and the bottle are held", () => {
  const b = box(HAND), c = b.getCenter(new Vector3());
  assert.ok(c.length() < 0.02, `hand centred ${c.toArray()}`);
  assert.ok(b.containsPoint(new Vector3(0, 0, 0)));
});

test("shoes stand on the floor, below the ankle by the foot's height, toes forward", () => {
  const b = box(SHOE);
  assert.ok(Math.abs(b.min.y + FOOT) < 1e-6, `sole at ${b.min.y}`);
  assert.ok(b.max.z > -b.min.z, "longer in front of the ankle than behind it");
});

test("the head has a nose in front, and no hairstyle covers the face", () => {
  assert.ok(box(HEAD).max.z > HEAD_R + 0.015);
  for (const [style, g] of Object.entries(HAIR)) {
    if (!g) continue;
    const pos = g.getAttribute("position");
    // The face: in front of the head, between the eyes' height and the chin.
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      assert.ok(!(z > 0.12 && Math.abs(x) < 0.08 && y < 0.03 && y > -0.12), `${style} over the face at ${x},${y},${z}`);
    }
  }
});

test("the chest is as deep as the bar's rest on it in a front squat or a bench press", () => {
  // gym.ts rests the bar 0.145 in front of the spine; the chest should be close to that, not far inside or out.
  const b = box(TORSO);
  const depth = b.max.z * TORSO_DEPTH;
  assert.ok(Math.abs(depth - 0.145) < 0.02, `chest ${depth}`);
});
