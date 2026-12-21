// The camera orbiting round the founder's animal (src/ui/world/orbit.ts): a drag moves only the
// camera, the keys move only the heading, and moving swings the camera back behind.
import assert from "node:assert/strict";
import test from "node:test";
import { Euler, Vector3 } from "three";
import { cameraAngles, dipFor, dragOrbit, EASE_BACK, easeOrbit, orbit, orbiting, standBack, wrap } from "../src/ui/world/orbit.ts";
import { easeRates, flyInput, PITCH_MAX, PITCH_MIN, rates } from "../src/ui/world/flyControls.ts";

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const framing = { distance: 3.2, drop: 0.55 };

test("a drag changes only the orbit, never the heading", () => {
  const heading = { yaw: 0.7, pitch: -0.12 };
  const o = orbit();
  dragOrbit(o, 200, 0, 1, heading.pitch);
  assert.deepEqual(heading, { yaw: 0.7, pitch: -0.12 });
  near(o.yaw, 0.8);
  // The camera turns by the drag; the animal does not.
  const a = cameraAngles(heading.yaw, heading.pitch, o);
  near(a.yaw, 1.5);
  near(a.pitch, -0.12);
});

test("dragging round 180° puts the camera in front of the animal, looking at its face", () => {
  const o = orbit();
  dragOrbit(o, Math.PI / 0.004, 0, 1, 0);
  near(Math.abs(o.yaw), Math.PI, 1e-6);
  const heading = 0.3, a = cameraAngles(heading, 0, o);
  // The animal faces along its heading; the camera, standing back from it along its own yaw, is on that side.
  const animal = { x: 0, z: 0 }, s = standBack(a.yaw, 0, framing);
  const camera = { x: animal.x - s.x, z: animal.z - s.z };
  const facing = { x: Math.sin(heading), z: -Math.cos(heading) };
  near((camera.x * facing.x + camera.z * facing.z) / Math.hypot(camera.x, camera.z), 1, 1e-6);
});

test("the orbit wraps all the way round, either way", () => {
  const o = orbit();
  for (let i = 0; i < 50; i++) dragOrbit(o, 100, 0, 1, 0);
  assert.ok(o.yaw > -Math.PI && o.yaw <= Math.PI);
  near(o.yaw, wrap(50 * 100 * 0.004), 1e-9);
  for (let i = 0; i < 80; i++) dragOrbit(o, -100, 0, 1, 0);
  near(o.yaw, wrap(-30 * 100 * 0.004), 1e-9);
});

test("the camera's pitch keeps to the view's limits whatever the drag", () => {
  const o = orbit(), heading = -0.3;
  dragOrbit(o, 0, -5000, 1, heading);
  near(heading + o.pitch, PITCH_MAX);
  dragOrbit(o, 0, 10000, 1, heading);
  near(heading + o.pitch, PITCH_MIN);
  // A nose tilted later still keeps the camera within them.
  near(cameraAngles(0, 0.4, o).pitch, Math.max(PITCH_MIN, 0.4 + o.pitch));
  assert.ok(cameraAngles(0, -1.2, o).pitch >= PITCH_MIN);
});

test("zoomed in, the same drag orbits less", () => {
  const wide = dragOrbit(orbit(), 100, 0, 1, 0), close = dragOrbit(orbit(), 100, 0, 0.5, 0);
  near(close.yaw, wide.yaw / 2);
});

test("keys turn the heading and the camera keeps its orbit relative to it", () => {
  const heading = { yaw: 0, pitch: 0 }, o = dragOrbit(orbit(), 400, 0, 1, 0);
  const before = cameraAngles(heading.yaw, heading.pitch, o).yaw - heading.yaw;
  const input = flyInput(), rate = rates();
  input.turn = 1;
  for (let i = 0; i < 60; i++) { easeRates(rate, input, 1 / 60); heading.yaw += rate.yaw / 60; }
  assert.ok(heading.yaw > 0.5, "D turned the animal");
  near(cameraAngles(heading.yaw, heading.pitch, o).yaw - heading.yaw, before);
  // Turning alone (no travel) keeps the orbit where it was.
  easeOrbit(o, false, 1);
  near(o.yaw, 1.6);
});

test("standing still, the orbit stays; moving, it swings back behind in about a second", () => {
  const o = dragOrbit(orbit(), 600, -100, 1, 0);
  const was = { ...o };
  for (let i = 0; i < 600; i++) easeOrbit(o, false, 1 / 60);
  assert.deepEqual(o, was);
  for (let i = 0; i < 60; i++) easeOrbit(o, true, 1 / 60);
  assert.ok(Math.abs(o.yaw) < 0.05 * Math.abs(was.yaw), `after 1 s ${o.yaw}`);
  assert.ok(Math.abs(o.pitch) < 0.05 * Math.abs(was.pitch));
  // Not a snap: a fifth of a second in, it is still well on its way.
  const p = dragOrbit(orbit(), 600, 0, 1, 0), start = p.yaw;
  for (let i = 0; i < 12; i++) easeOrbit(p, true, 1 / 60);
  near(p.yaw, start * Math.exp(-0.2 / EASE_BACK), 1e-9);
  // It settles exactly behind, so an idle view stops asking for frames.
  for (let i = 0; i < 300; i++) easeOrbit(p, true, 1 / 60);
  assert.equal(orbiting(p), false);
});

test("the swing back is frame-rate independent and goes the short way round", () => {
  const a = dragOrbit(orbit(), 700, 0, 1, 0), b = { ...a };
  for (let i = 0; i < 30; i++) easeOrbit(a, true, 1 / 30);
  for (let i = 0; i < 144; i++) easeOrbit(b, true, 1 / 144);
  near(a.yaw, b.yaw, 1e-9);
  // From just past the front on the left, it comes back round the left.
  const c = { yaw: -3, pitch: 0 };
  easeOrbit(c, true, 0.1);
  assert.ok(c.yaw < 0 && c.yaw > -3);
});

test("standBack matches three.js turning the camera (YXZ, pitch then -yaw)", () => {
  for (const [yaw, pitch] of [[0, 0], [1.1, -0.4], [-2.5, 0.8], [Math.PI, -1.3]] as const) {
    const v = new Vector3(0, -framing.drop, -framing.distance).applyEuler(new Euler(pitch, -yaw, 0, "YXZ"));
    const s = standBack(yaw, pitch, framing);
    near(s.x, v.x, 1e-9); near(s.y, v.y, 1e-9); near(s.z, v.z, 1e-9);
  }
});

test("the camera tilts down round the animal just enough to stay out of the ground", () => {
  // The animal 1 m over flat ground, the camera to keep 0.6 m over it.
  const at = { y: 1 };
  const clear = (pitch: number) => at.y - standBack(0, pitch, framing).y - 0.6;
  assert.equal(dipFor(-0.1, 1.35, clear), 0);
  // Looking up from below, the camera would be in the ground: tilt down until it is just clear.
  const dip = dipFor(0.6, 2.05, clear);
  assert.ok(dip > 0);
  assert.ok(clear(0.6 - dip) >= 0);
  assert.ok(clear(0.6 - dip + 0.01) < 0);
  // Nowhere clear: as far down as allowed.
  assert.equal(dipFor(0.2, 0.3, () => -1), 0.3);
});
