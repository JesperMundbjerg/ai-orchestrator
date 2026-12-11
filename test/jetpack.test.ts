import assert from "node:assert/strict";
import { test } from "node:test";
import { BOOST_OFF, BOOST_SPEED, INDOOR_BOOST_SPEED, OPEN_AFTER, WALL_PAD, boostFovKick, boostLevel, boostSpeed, boostStep, boostTop, flameLength, packScale } from "../src/ui/world/jetpack.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { away } from "../src/ui/world/wilds/land.ts";

const near = (a: number, b: number, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);
const run = (from: number, held: boolean, seconds: number, fps: number) => {
  let level = from;
  for (let i = 0; i < Math.round(seconds * fps); i++) level = boostLevel(level, held, 1 / fps);
  return level;
};

test("boost is about three times the Shift speed, enough for the mountain in under half a minute", () => {
  assert.ok(BOOST_SPEED >= 3 * 9 * 0.9 && BOOST_SPEED <= 3 * 9);
  assert.ok(580 / BOOST_SPEED < 30);
  near(boostSpeed(9, 1), BOOST_SPEED);
  near(boostSpeed(0, 1), BOOST_SPEED);
});

test("without B, walking and Shift speeds are untouched", () => {
  for (const base of [0, 4.2, 9]) {
    near(boostSpeed(base, 0), base);
    near(boostSpeed(base, -1), base);
  }
  assert.equal(boostLevel(0, false, 1 / 60), 0);
  assert.equal(boostLevel(0, false, 10), 0);
  assert.equal(packScale(0), 0);
  assert.equal(flameLength(0, 3.2, 0), 0);
  assert.equal(boostFovKick(0), 0);
});

test("the boost spools up and dies down smoothly, never in one jump, at any frame rate", () => {
  const first = boostLevel(0, true, 1 / 60);
  assert.ok(first > 0 && first < 0.1, "no snap on press");
  let level = 0, speed = boostSpeed(9, 0);
  for (let i = 0; i < 120; i++) {
    level = boostLevel(level, true, 1 / 60);
    const next = boostSpeed(9, level);
    assert.ok(next >= speed, "speed only rises while held");
    assert.ok(next - speed < 1.5, "no jump between frames");
    speed = next;
  }
  assert.ok(level > 0.95, "near full within two seconds");
  const after = boostLevel(level, false, 1 / 60);
  assert.ok(after < level && after > 0.8, "no snap on release");
  assert.equal(run(level, false, 2, 60), 0, "fully away, so the pack hides, within two seconds");
  near(run(0, true, 1, 30), run(0, true, 1, 150), 1e-9);
  near(run(1, false, 0.4, 30), run(1, false, 0.4, 150), 1e-9);
  assert.equal(boostLevel(0.4, true, 0), 0.4);
  assert.equal(boostLevel(0.4, true, -1), 0.4);
  for (const level of [-1, 2]) assert.ok(boostLevel(level, true, 0) >= 0 && boostLevel(level, true, 0) <= 1);
});

test("the pack unfolds first and folds away last; the flame grows with the boost and flickers", () => {
  assert.ok(packScale(0.4) === 1, "fully out well before full boost");
  assert.ok(packScale(0.1) > 0 && packScale(0.1) < 1);
  for (let i = 1; i < 100; i++) assert.ok(packScale(i / 100) >= packScale((i - 1) / 100));
  const lengths = Array.from({ length: 600 }, (_, i) => flameLength(1, i / 60, 0));
  assert.ok(lengths.every((l) => l > 0.6 && l <= 1.06));
  assert.ok(Math.max(...lengths) - Math.min(...lengths) > 0.2, "it flickers");
  assert.notEqual(flameLength(1, 1, 0), flameLength(1, 1, 1), "the two nozzles flicker apart");
  assert.ok(flameLength(0.2, 1, 0) < flameLength(1, 1, 0));
  assert.ok(flameLength(BOOST_OFF / 2, 1, 0) < 0.001);
  assert.ok(boostFovKick(1) > 4 && boostFovKick(1) <= 10);
});

test("indoors the boost tops out lower, so the hall takes about two seconds, and rises without a snap past the door", () => {
  const { hall, outline } = planBuilding([], [], []);
  const across = (hall.maxX - hall.minX) / INDOOR_BOOST_SPEED;
  assert.ok(across >= 1.8 && across <= 3, `hall in ${across.toFixed(2)} s`);
  assert.ok(INDOOR_BOOST_SPEED > 9, "still faster than Shift");
  near(boostTop(0), INDOOR_BOOST_SPEED);
  near(boostTop(OPEN_AFTER), BOOST_SPEED);
  near(boostTop(500), BOOST_SPEED);
  near(boostSpeed(9, 1, boostTop(0)), INDOOR_BOOST_SPEED);
  near(boostSpeed(4.2, 0, boostTop(0)), 4.2, 1e-9);
  // Boosting straight out of the door at full level: the speed only rises, more gently than the spool-up.
  let z = outline.maxZ - 5, speed = boostTop(away(outline, 0, z));
  while (z < outline.maxZ + OPEN_AFTER + 5) {
    z += speed / 60;
    const next = boostTop(away(outline, 0, z));
    assert.ok(next >= speed && next - speed < 1, `no snap at z ${z.toFixed(2)}`);
    speed = next;
  }
  near(speed, BOOST_SPEED);
});

test("a boost leaves and enters the building only through the front door, and slides along the outside wall", () => {
  const { outline: o, frontDoor: door } = planBuilding([], [], []);
  const out = { x: 0, z: 0 };
  const step = (fx: number, fz: number, tx: number, tz: number) => ({ ...boostStep(fx, fz, tx, tz, o, door, out) });
  const inside = (p: { x: number; z: number }) => p.x > o.minX && p.x < o.maxX && p.z > o.minZ && p.z < o.maxZ;
  // Inside to inside, and outside to outside, are untouched.
  assert.deepEqual(step(0, 0, 1, -0.4), { x: 1, z: -0.4 });
  assert.deepEqual(step(0, o.maxZ + 20, 3, o.maxZ + 22), { x: 3, z: o.maxZ + 22 });
  // Out and in through the door.
  assert.deepEqual(step(door.x, o.maxZ - 0.2, door.x + 0.1, o.maxZ + 0.3), { x: door.x + 0.1, z: o.maxZ + 0.3 });
  assert.deepEqual(step(door.x, o.maxZ + 0.2, door.x, o.maxZ - 0.3), { x: door.x, z: o.maxZ - 0.3 });
  // Into each outside wall at full boost, from just inside: stays in, sliding along it.
  const hit = step(o.maxX - 0.5, 0, o.maxX + 0.2, 0.4);
  assert.ok(inside(hit)); near(hit.x, o.maxX - WALL_PAD); near(hit.z, 0.4);
  assert.ok(inside(step(o.minX + 0.5, 0, o.minX - 0.2, 0)));
  assert.ok(inside(step(0, o.minZ + 0.5, 0, o.minZ - 0.2)));
  const beside = step(door.x + door.width / 2, o.maxZ - 0.3, door.x + door.width / 2, o.maxZ + 0.2);
  assert.ok(inside(beside), "the door's edge is wall");
  // Never pushed back from where walking left it, only kept from crossing.
  const close = step(o.maxX - 0.1, 0, o.maxX + 0.3, 0);
  near(close.x, o.maxX - 0.1);
  // From outside, a wall keeps it out, on each side.
  assert.ok(!inside(step(o.maxX + 0.3, 0, o.maxX - 0.2, 0)));
  assert.ok(!inside(step(o.minX - 0.3, 0, o.minX + 0.2, 0)));
  assert.ok(!inside(step(0, o.minZ - 0.3, 0, o.minZ + 0.2)));
  assert.ok(!inside(step(door.x + door.width, o.maxZ + 0.3, door.x + door.width, o.maxZ - 0.2)));
  // A long boost along a wall, at 60 fps: it never ends up outside.
  let p = { x: 0, z: 0 };
  for (let i = 0; i < 600; i++) {
    const yaw = 0.9 + i * 0.01;
    p = step(p.x, p.z, p.x + Math.sin(yaw) * INDOOR_BOOST_SPEED / 60, p.z - Math.cos(yaw) * INDOOR_BOOST_SPEED / 60);
    assert.ok(inside(p), `inside at frame ${i}`);
  }
});
