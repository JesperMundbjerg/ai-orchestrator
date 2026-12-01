import assert from "node:assert/strict";
import { test } from "node:test";
import { BOOST_OFF, BOOST_SPEED, boostFovKick, boostLevel, boostSpeed, flameLength, packScale } from "../src/ui/world/jetpack.ts";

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
