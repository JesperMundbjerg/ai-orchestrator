import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BIRD_FLEE_TURN, BIRD_TURN, stepAnimals, type Animal } from '../src/ui/world/wilds/animals.ts';

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const bird = (): Animal => ({ id: 'b', kind: 'bird', x: 200, z: 200, y: 0, yaw: 0, homeX: 200, homeZ: 200, phase: 1, gait: 0, fleeing: false });
const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));

for (const dt of [1 / 60, 0.2]) {
  test(`a loitering bird turns no faster than its limit and keeps near home (${dt.toFixed(3)} s steps)`, () => {
    const a = bird();
    let prev = a.yaw, py = a.y, far = 0, climb = 0;
    for (let i = 0; i < 180 / dt; i++) {
      stepAnimals([a], 1000, 1000, dt, office);
      assert.ok(turned(prev, a.yaw) <= BIRD_TURN * dt + 1e-9, `step ${i} turned ${turned(prev, a.yaw)}`);
      if (i) climb = Math.max(climb, Math.abs(a.y - py) / dt);
      prev = a.yaw; py = a.y;
      far = Math.max(far, Math.hypot(a.x - a.homeX, a.z - a.homeZ));
    }
    assert.ok(far < 8, `strayed ${far} m`);
    assert.ok(climb < 1.5, `height changed ${climb} m/s`);
  });
}

test('a bird that a walker startles flees in a smooth arc and calms only well beyond where it began', () => {
  const a = bird(), walker = { x: 200, z: 197 };
  let prev = a.yaw, started = -1, calmed = -1;
  for (let i = 0; i < 60 * 40; i++) {
    stepAnimals([a], walker.x, walker.z, 1 / 60, office);
    assert.ok(turned(prev, a.yaw) <= BIRD_FLEE_TURN / 60 + 1e-9);
    prev = a.yaw;
    if (a.fleeing && started < 0) started = Math.hypot(a.x - walker.x, a.z - walker.z);
    if (!a.fleeing && started >= 0 && calmed < 0) calmed = Math.hypot(a.x - walker.x, a.z - walker.z);
  }
  assert.ok(started > 0 && started < 4);
  assert.ok(calmed > 8, `calmed at ${calmed} m`);
});

test('a bird beside a walker circling it switches between fleeing and returning slowly, never frame to frame', () => {
  const a = bird();
  let was = a.fleeing, since = 0, quickest = Infinity;
  for (let i = 0; i < 60 * 60; i++) {
    stepAnimals([a], 200 + Math.sin(i / 60) * 3, 200 + Math.cos(i / 60) * 3, 1 / 60, office);
    since += 1 / 60;
    if (a.fleeing !== was) { if (i > 60) quickest = Math.min(quickest, since); since = 0; }
    was = a.fleeing;
  }
  assert.ok(quickest > 1, `switched after only ${quickest} s`);
});

test('a bird banks into its turns, eased and bounded; nothing else rolls', () => {
  const a = bird();
  let prev = a.yaw, roll = 0, maxRoll = 0, step = 0, banked = 0, agree = 0;
  for (let i = 0; i < 60 * 120; i++) {
    stepAnimals([a], 1000, 1000, 1 / 60, office);
    const d = Math.atan2(Math.sin(a.yaw - prev), Math.cos(a.yaw - prev));
    prev = a.yaw;
    step = Math.max(step, Math.abs((a.roll ?? 0) - roll)); roll = a.roll ?? 0;
    maxRoll = Math.max(maxRoll, Math.abs(roll));
    if (Math.abs(d) > 0.005 && Math.abs(roll) > 0.05) { banked++; if (Math.sign(roll) === -Math.sign(d)) agree++; }
  }
  assert.ok(maxRoll > 0.2 && maxRoll <= 0.6 + 1e-9, `rolled up to ${maxRoll}`);
  assert.ok(step < 0.05, `rolled ${step} rad in one 1/60 s step`);
  assert.ok(banked > 1000 && agree / banked > 0.9, `${agree} of ${banked} banked samples leaned into the turn`);
  const deer: Animal = { ...bird(), kind: 'deer' };
  for (let i = 0; i < 100; i++) stepAnimals([deer], 1000, 1000, 0.1, office);
  assert.equal(deer.roll, undefined);
});
