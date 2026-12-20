import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Matrix4, Quaternion, Vector3 } from "three";
import { butterflyPose, type ButterflyPose } from "../src/ui/world/avatars/butterflyPose.ts";
import {
  ARC, butterflyGlassesGeometry, EYE, EYE_R, fetchAt, fetchPose, FIT, FOLDED, GLASSES_ON, gripAt, HANDOVER, HOLD, hoverOver, LENS, lensPoint, LIFTED,
  seatPairFrame, SETTLE, TAKEN, wornFrame, type Fetch,
} from "../src/ui/world/avatars/butterflyGlasses.ts";
import * as bench from "../src/ui/world/regions/beach/bench.ts";
import { BRIDGE, FRAME, LENS as EAGLE_LENS, LENS_FOOT, LENS_TOP, faceWidth, sunglassesGeometry } from "../src/ui/world/regions/beach/sunglasses.ts";
import { loadEagle, readGlb, strongest } from "./eagle.fixture.ts";

// The butterfly's sunglasses (src/ui/world/avatars/butterflyGlasses.ts): fitted to the real model's
// head (models/butterfly.glb), its eyes behind the lenses, nothing inside the head or off it, clear of
// the antennae; the seat's pair handed over at the butterfly's size; the moment on the seat in step
// with the beach's own timeline.
const model = loadEagle(readGlb(readFileSync(new URL("../src/ui/world/models/butterfly.glb", import.meta.url))));
/** The model's rest vertices of one material carried by the bones `keep` accepts (the GLB's rest is its bind pose). */
const rest = (material: string, keep: (bone: string) => boolean) => {
  const out: Vector3[] = [];
  for (const part of model.parts) {
    if (part.material !== material) continue;
    for (let i = 0; i < part.positions.length / 3; i++) if (keep(strongest(model, part, i))) out.push(new Vector3().fromArray(part.positions, i * 3));
  }
  return out;
};
const head = rest("butterfly_body", (b) => b === "head" || b === "body");
const antennae = rest("butterfly_body", (b) => b.startsWith("antenna_"));
const glasses = () => {
  const g = butterflyGlassesGeometry(), pos = g.getAttribute("position"), out: Vector3[] = [];
  for (let i = 0; i < pos.count; i++) out.push(new Vector3().fromBufferAttribute(pos, i).add(new Vector3(...FIT)));
  return { g, points: out };
};

test("the pair is small and cheap: about 13 cm across in the model's units, under 700 triangles", () => {
  const { g } = glasses();
  assert.ok(g.getAttribute("position").count / 3 < 700, `${g.getAttribute("position").count / 3} triangles`);
  g.computeBoundingBox();
  const w = g.boundingBox!.max.x - g.boundingBox!.min.x;
  assert.ok(w > 0.11 && w < 0.15, `${w.toFixed(3)} across`);
  assert.ok(head.length > 100 && antennae.length > 20, "the model's head and antennae were found");
});

test("worn: the lenses over the compound eyes, never inside the head nor more than 3 cm off it", () => {
  const { points } = glasses(), R = 0.004;
  let worst = Infinity, far = 0, eyeGap = Infinity;
  for (const v of points) {
    // Outside both eyes.
    for (const s of [1, -1]) eyeGap = Math.min(eyeGap, v.distanceTo(new Vector3(s * EYE[0], EYE[1], EYE[2])) - EYE_R);
    // Outside the head: past its side at this height and depth, past its top here, or ahead of its face.
    let side = -1, top = -1, front = 1, nearest = Infinity;
    for (const h of head) {
      if (Math.abs(h.y - v.y) < R && Math.abs(h.z - v.z) < R && Math.sign(h.x) === Math.sign(v.x || 1)) side = Math.max(side, Math.abs(h.x));
      if (Math.abs(h.x - v.x) < R && Math.abs(h.z - v.z) < R) top = Math.max(top, h.y);
      if (Math.abs(h.x - v.x) < R && Math.abs(h.y - v.y) < R) front = Math.min(front, h.z);
      nearest = Math.min(nearest, h.distanceTo(v));
    }
    const clear = Math.max(side < 0 ? Infinity : Math.abs(v.x) - side, top < 0 ? Infinity : v.y - top, front > 0.5 ? Infinity : front - v.z);
    worst = Math.min(worst, clear);
    far = Math.max(far, nearest);
  }
  assert.ok(eyeGap > 0.001, `outside the eyes (closest ${eyeGap.toFixed(4)})`);
  assert.ok(worst > 0.001, `no part inside the head (closest ${worst.toFixed(4)})`);
  assert.ok(far < 0.03, `no part floating off it (furthest ${far.toFixed(4)})`);
  // The eye's front is behind its lens: every direction from the eye's centre within 0.55 rad of the
  // way the lens faces passes through the lens's outline.
  const D = new Vector3(...LENS.dir).normalize(), T1 = new Vector3().crossVectors(D, new Vector3(0, 1, 0)).normalize(), T2 = new Vector3().crossVectors(T1, D);
  for (let a = 0; a < 24; a++) {
    const d = D.clone().applyAxisAngle(T1.clone().applyAxisAngle(D, (a / 24) * Math.PI * 2), 0.55);
    const u = Math.atan(d.dot(T1) / d.dot(D)) / LENS.ax, v = Math.atan(d.dot(T2) / d.dot(D)) / LENS.ay;
    assert.ok(Math.abs(u) ** LENS.square + Math.abs(v) ** LENS.square < 1, `covered at ${a}: ${u.toFixed(2)}, ${v.toFixed(2)}`);
  }
  // The bridge on the midline, ahead of the face's tip (butterfly.py's loft starts at z −0.194), above the palps and below the antennae's roots.
  assert.ok(FIT[0] === 0 && FIT[2] < -0.196 && FIT[1] > 0.015 && FIT[1] < 0.042);
  // The arms reach back past the eyes, along the head.
  assert.ok(Math.max(...points.map((p) => p.z)) > EYE[2] + EYE_R, "the arms behind the eyes");
  // The right lens is on the right (+X), its middle forward of the eye and out.
  const mid = lensPoint(0, 0);
  assert.ok(mid[0] > EYE[0] && mid[2] < EYE[2]);
});

test("the lenses face out, away from the eyes, so they are seen from outside (front faces only)", () => {
  const { g } = glasses(), pos = g.getAttribute("position");
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3(), m = new Vector3();
  let lens = 0;
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i).add(new Vector3(...FIT)); b.fromBufferAttribute(pos, i + 1).add(new Vector3(...FIT)); c.fromBufferAttribute(pos, i + 2).add(new Vector3(...FIT));
    m.copy(a).add(b).add(c).divideScalar(3);
    const eye = new Vector3(Math.sign(m.x) * EYE[0], EYE[1], EYE[2]);
    // A lens triangle: on the lens's sphere round its eye (the rim and arms are tubes off it).
    if (Math.abs(a.distanceTo(eye) - (EYE_R + LENS.gap)) > 1e-5 || Math.abs(b.distanceTo(eye) - (EYE_R + LENS.gap)) > 1e-5 || Math.abs(c.distanceTo(eye) - (EYE_R + LENS.gap)) > 1e-5) continue;
    n.subVectors(b, a).cross(c.clone().sub(a));
    assert.ok(n.dot(m.sub(eye)) > 0, `lens triangle ${i / 3} faces the eye`);
    lens++;
  }
  assert.ok(lens >= 100, `${lens} lens triangles`);
});

test("it wears the eagle pair's look, so the hand-over swaps like for like: gold wire, mirrored lenses marked for the shared material", () => {
  const { g } = glasses(), eagle = sunglassesGeometry();
  const lens = g.getAttribute("lens"), col = g.getAttribute("color");
  assert.ok(lens && eagle.getAttribute("lens"), "both carry the lens attribute sunglassesLook.ts reads");
  let frame = 0, glass = 0, top = 0, foot = 0;
  for (let i = 0; i < lens.count; i++) {
    const c = [col.getX(i), col.getY(i), col.getZ(i)];
    const near = (t: readonly number[]) => Math.hypot(c[0]! - t[0]!, c[1]! - t[1]!, c[2]! - t[2]!) < 0.08;
    if (lens.getX(i) === 0) { assert.ok(near(FRAME), `frame vertex ${i} is the eagle pair's gold`); frame++; }
    else { glass++; if (near(LENS_TOP)) top++; if (near(LENS_FOOT)) foot++; }
  }
  assert.ok(frame > 0 && glass > 0 && top > 0 && foot > 0, `frame ${frame}, lens ${glass}, violet top ${top}, ice-blue foot ${foot}`);
  // Smooth: every copy of a lens vertex (the mesh is unindexed) has the same normal, so the mirror carries one reflection, not facets.
  const n = g.getAttribute("normal"), pos = g.getAttribute("position"), at = new Map<string, Vector3>();
  let shared = 0;
  for (let i = 0; i < n.count; i++) {
    if (lens.getX(i) !== 1) continue;
    const key = `${pos.getX(i).toFixed(6)},${pos.getY(i).toFixed(6)},${pos.getZ(i).toFixed(6)}`, v = new Vector3(n.getX(i), n.getY(i), n.getZ(i));
    const first = at.get(key);
    if (first) { assert.ok(first.angleTo(v) < 1e-3, "one normal where lens triangles meet"); shared++; } else at.set(key, v);
  }
  assert.ok(shared > glass / 2, `${shared} shared lens vertices`);
});

test("the glasses never touch the antennae, at rest or as the antennae spread and sweep", () => {
  const { points } = glasses();
  const base = (x: number) => new Vector3(Math.sign(x) * 0.016, 0.042, -0.168);
  let closest = Infinity;
  for (const spread of [-0.12, 0, 0.12]) for (const swept of [-0.1, 0, 0.2]) {
    for (const a of antennae) {
      // As butterflyRig turns them: about the vertical (out) then X (back), mirrored on the left.
      const s = Math.sign(a.x), b = base(a.x);
      const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -spread).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), swept));
      if (s < 0) { q.y = -q.y; q.z = -q.z; }
      const p = a.clone().sub(b).applyQuaternion(q).add(b);
      for (const v of points) closest = Math.min(closest, v.distanceTo(p));
    }
  }
  assert.ok(closest > 0.008, `clear of the antennae (closest ${closest.toFixed(4)})`);
});

test("worn they follow the head's final frame exactly; the seat's pair arrives at the butterfly's size and is handed over", () => {
  const H = new Matrix4().compose(new Vector3(3, 1, -2), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.8), new Vector3(0.6, 0.6, 0.6));
  const worn = wornFrame(new Matrix4(), H), at = new Vector3().setFromMatrixPosition(worn);
  assert.ok(at.distanceTo(new Vector3(...FIT).applyMatrix4(H)) < 1e-9, "its own pair's bridge on the head's FIT");
  // The seat's pair (Bench.tsx puts it at its head frame times BRIDGE, scaled by that frame's scale).
  const parts = (gone: boolean) => {
    const p = new Vector3(), q = new Quaternion(), s = new Vector3();
    seatPairFrame(new Matrix4(), H, gone).multiply(new Matrix4().makeTranslation(...BRIDGE)).decompose(p, q, s);
    return { p, q, s };
  };
  const sized = parts(false), gone = parts(true);
  assert.ok(sized.p.distanceTo(new Vector3(...HANDOVER.at).applyMatrix4(H)) < 1e-9, "its bridge at the hand-over point");
  assert.ok(Math.abs(sized.s.x - 0.6 * HANDOVER.scale) < 1e-9, "at the butterfly's size");
  assert.ok(gone.s.x < 1e-4, "then at nothing");
  assert.ok(sized.q.angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.8)) < 1e-6, "facing as the head does");
  // Handed over, the seat pair's lens lies close to the butterfly's own (model frame): the swap moves little.
  const eagleLens = new Vector3(faceWidth(EAGLE_LENS.z) + EAGLE_LENS.gap, EAGLE_LENS.y, EAGLE_LENS.z).sub(new Vector3(...BRIDGE)).multiplyScalar(HANDOVER.scale).add(new Vector3(...HANDOVER.at));
  const own = new Vector3(...lensPoint(0, 0));
  assert.ok(eagleLens.distanceTo(own) < 0.012, `the lenses ${eagleLens.distanceTo(own).toFixed(4)} apart`);
});

test("the moment on the seat is the beach's: the same times, taken from the seat's timeline", () => {
  assert.equal(SETTLE, bench.SETTLE);
  assert.equal(TAKEN, bench.TAKEN);
  assert.ok(Math.abs(LIFTED - bench.LIFTED) < 1e-12);
  assert.ok(Math.abs(GLASSES_ON - bench.GLASSES_ON) < 1e-12);
  assert.ok(Math.abs(FOLDED - bench.FOLDED) < 1e-12);
});

test("it flutters over to the pair, holds it, carries it back and the pair settles on its face in about 1.5 s", () => {
  const f: Fetch = { fly: 0, air: 0, carry: 0, on: 0, worn: false }, g = { reach: 0, held: 0, lift: 0, on: 0 };
  fetchAt(0, f); assert.deepEqual([f.fly, f.air, f.carry, f.on, f.worn], [0, 0, 0, 0, false], "sitting down first");
  fetchAt(TAKEN - 0.1, f); assert.equal(f.fly, 1, "over the pair as the seat's pair is taken"); assert.equal(f.air, 1);
  // The seat says the pair is taken (held) while it hovers over it, and the pair leaves the seat only as it flies back.
  bench.glassesAt(TAKEN, g); fetchAt(TAKEN, f); assert.equal(g.held, 1); assert.equal(f.fly, 1); assert.equal(g.lift, 0);
  fetchAt(LIFTED, f); assert.equal(f.fly, 0, "back on its place"); assert.equal(f.carry, 1); assert.equal(f.on, 0);
  fetchAt(GLASSES_ON - 1e-6, f); assert.equal(f.worn, false);
  fetchAt(GLASSES_ON, f); assert.equal(f.worn, true, "its own pair on as the seat's settles"); assert.equal(f.on, 1);
  bench.glassesAt(GLASSES_ON, g); assert.equal(g.on, 1, "when the seat's pair is on its face");
  fetchAt(LIFTED + 0.3, f); assert.equal(f.air, 0, "landed: back to basking");
  assert.ok(GLASSES_ON - SETTLE > 1.3 && GLASSES_ON - SETTLE < 1.8, "about 1.5 s");
  // No jumps: at 60 fps nothing moves more than a sliver in a frame.
  let prev = fetchAt(0, { ...f });
  for (let t = 1 / 60; t < 4; t += 1 / 60) {
    const now = fetchAt(t, { ...f });
    for (const k of ["fly", "air", "carry", "on"] as const) assert.ok(Math.abs(now[k] - prev[k]) < 0.09, `${k} at ${t.toFixed(2)}`);
    prev = now;
  }
});

test("the pair's hinge goes from its legs to in front of its face, then onto it; it hovers with its legs on the lying pair", () => {
  const legs = { x: 1, y: 0, z: 0 }, front = { x: 0, y: 1, z: -1 }, face = { x: 0, y: 0.9, z: -0.8 }, out = { x: 0, y: 0, z: 0 };
  const f: Fetch = { fly: 0, air: 0, carry: 0, on: 0, worn: false };
  assert.deepEqual(gripAt(fetchAt(TAKEN, f), legs, front, face, out), legs);
  assert.deepEqual(gripAt(fetchAt(LIFTED, f), legs, front, face, out), front);
  assert.deepEqual(gripAt(fetchAt(GLASSES_ON, f), legs, front, face, out), face);
  // Over the pair (fly 1), its legs' point is the hinge, whatever the seated pose was.
  const hinge = { x: -0.5, y: -0.4, z: 0.1 }, hover = hoverOver(hinge, { x: 0, y: 0, z: 0 });
  const p: ButterflyPose = butterflyPose();
  p.at.x = 0.02; p.at.y = -0.3; p.at.z = 0.1; p.fore = [1.6, 1.6];
  fetchPose(p, fetchAt(TAKEN - 0.1, f), hover, 0.3);
  assert.ok(Math.abs(p.at.x + HOLD[0] - hinge.x) < 1e-9 && Math.abs(p.at.y + HOLD[1] - hinge.y) < 1e-9 && Math.abs(p.at.z + HOLD[2] - hinge.z) < 1e-9);
  assert.ok(p.fore[0] < 1.3, "beating, not closed");
  // Halfway there it is in the air above the straight line.
  const q: ButterflyPose = butterflyPose();
  const half = fetchAt(SETTLE + 0.275, f);
  fetchPose(q, half, hover, 0);
  assert.ok(q.at.y > hover.y * half.fly + ARC * 0.9, "arcing up");
  // Seated and done: the pose is left as it was.
  const r = butterflyPose(); r.fore = [1.2, 1.2];
  fetchPose(r, fetchAt(FOLDED + 1, f), hover, 0);
  assert.deepEqual(r.fore, [1.2, 1.2]);
});
