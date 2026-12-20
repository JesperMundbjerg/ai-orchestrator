// The lakes' mallards (src/ui/world/wilds/duck.ts): calm bouts on the water, an alarm that reaches
// the whole group, a take-off, a flying loop and a splash-down on water further off (or a fast swim
// away), at bounded turn and climb rates, never flipping between calm and alarm frame to frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DUCK_ALARM, DUCK_CALM, DUCK_CLIMB, DUCK_FLY_SHARE, DUCK_FLY_TURN, DUCK_MAX_FLIGHT, DUCK_SWIM_TURN, airborne, duckGroup, stepDucks, type Duck, type Lake } from '../src/ui/world/wilds/duck.ts';
import { hashId } from '../src/ui/world/wilds/avianMotion.ts';

// A round lake 32 m across the water, its bed 0.7 m under the surface, rising land round it.
const R = 32;
const lake: Lake = {
  level: -0.8,
  water: (x, z) => Math.hypot(x, z) < R,
  ground: (x, z) => (Math.hypot(x, z) < R ? -1.5 : -0.5 + (Math.hypot(x, z) - R) * 0.1),
};
const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
const far = { x: 500, y: 0, z: 500 };
/** A group id whose alarm the group answers by flying (true) or by swimming (false). */
const groupFor = (fly: boolean) => { for (let i = 0; ; i++) { const id = `g${i}`; if ((hashId(id, 200) < DUCK_FLY_SHARE) === fly) return id; } };

for (const dt of [1 / 60, 0.2]) {
  test(`calm ducks stay on the water near home and live in bouts: paddling, floating, dabbling, preening (${dt.toFixed(3)} s steps)`, () => {
    const g = duckGroup('calm', 4, -3, lake);
    assert.ok(g.length >= 2 && g.length <= 4);
    assert.ok(g.some((d) => !d.female) && g.some((d) => d.female), 'drakes and hens');
    const seen = new Set<string>();
    const prev = g.map((d) => d.yaw);
    let strayed = 0;
    for (let i = 0; i < 300 / dt; i++) {
      stepDucks(g, far, dt, lake);
      g.forEach((d, k) => {
        assert.ok(lake.water(d.x, d.z), `${d.id} left the water`);
        assert.equal(d.y, lake.level);
        assert.ok(turned(prev[k]!, d.yaw) <= DUCK_SWIM_TURN * Math.min(dt, 0.25) + 1e-9, `${d.id} turned ${turned(prev[k]!, d.yaw)}`);
        prev[k] = d.yaw;
        strayed = Math.max(strayed, Math.hypot(d.x - d.homeX, d.z - d.homeZ));
        seen.add(d.state);
      });
    }
    assert.ok(strayed < 7, `strayed ${strayed} m`);
    for (const s of ['swim', 'float', 'dabble', 'preen']) assert.ok(seen.has(s), `never ${s}`);
  });
}

test('an alarmed group springs off the water, climbs, flies a loop and splashes down on water further off', () => {
  const g = duckGroup(groupFor(true), 0, 0, lake);
  const threat = { x: 0, y: 1.2, z: -DUCK_ALARM + 1 };
  let alarmAt = -1, prevY = g.map((d) => d.y), prevYaw = g.map((d) => d.yaw), climb = 0, turn = 0, top = 0, slant = 0;
  const prevXZ = g.map((d) => [d.x, d.z] as [number, number]);
  const landed = new Map<string, { x: number; z: number; t: number }>();
  const dt = 1 / 60;
  for (let i = 0; i < 70 / dt; i++) {
    stepDucks(g, threat, dt, lake);
    if (alarmAt < 0 && g.some((d) => d.state !== 'swim' && d.state !== 'float' && d.state !== 'dabble' && d.state !== 'preen')) alarmAt = i * dt;
    g.forEach((d, k) => {
      if (airborne(d) && d.state !== 'takeoff') {
        climb = Math.max(climb, Math.abs(d.y - prevY[k]!) / dt);
        turn = Math.max(turn, turned(prevYaw[k]!, d.yaw) / dt);
      }
      // The take-off's and climb's slant: a run-up along the water, not a jump straight up.
      const run = Math.hypot(d.x - prevXZ[k]![0], d.z - prevXZ[k]![1]);
      if (airborne(d) && d.y > prevY[k]! && run > 0) slant = Math.max(slant, Math.atan2(d.y - prevY[k]!, run));
      top = Math.max(top, d.y - lake.level);
      prevY[k] = d.y; prevYaw[k] = d.yaw; prevXZ[k] = [d.x, d.z];
      if (d.state === 'splash' && !landed.has(d.id)) landed.set(d.id, { x: d.x, z: d.z, t: i * dt });
    });
  }
  assert.equal(alarmAt, 0, 'alarmed at once');
  assert.equal(landed.size, g.length, 'every duck came down');
  for (const [id, l] of landed) {
    assert.ok(lake.water(l.x, l.z), `${id} came down on land`);
    assert.ok(Math.hypot(l.x - threat.x, l.z - threat.z) > DUCK_CALM, `${id} came down only ${Math.hypot(l.x - threat.x, l.z - threat.z).toFixed(1)} m from the threat`);
    assert.ok(l.t > 5 && l.t < DUCK_MAX_FLIGHT, `${id} flew ${l.t.toFixed(1)} s`);
  }
  assert.ok(top > 4, `climbed only ${top.toFixed(1)} m`);
  assert.ok(climb <= DUCK_CLIMB + 1e-6, `climbed at ${climb.toFixed(2)} m/s`);
  assert.ok(slant < 0.6, `rose at ${(slant * 180 / Math.PI).toFixed(0)} degrees`);
  assert.ok(turn <= DUCK_FLY_TURN * 1.6 + 1e-6, `turned at ${turn.toFixed(2)} rad/s`);
  // Settled on the water again, calm, far from the threat.
  for (const d of g) { assert.equal(d.y, lake.level); assert.ok(!airborne(d)); }
});

test('a group that swims away goes fast and calms only well beyond where the alarm began', () => {
  const g = duckGroup(groupFor(false), 0, 0, lake);
  const threat = { x: 0, y: 1.2, z: -5 };
  let fled = false, calmAt = -1;
  for (let i = 0; i < 60 * 60; i++) {
    stepDucks(g, threat, 1 / 60, lake);
    if (g.some((d) => d.state === 'flee')) fled = true;
    assert.ok(g.every((d) => !airborne(d)), 'stays on the water');
    if (fled && calmAt < 0 && g.every((d) => d.state !== 'flee')) calmAt = Math.min(...g.map((d) => Math.hypot(d.x - threat.x, d.z - threat.z)));
  }
  assert.ok(fled);
  assert.ok(calmAt > DUCK_CALM - 0.5, `calmed at ${calmAt.toFixed(1)} m`);
});

test('a walker pacing at the alarm distance never flips a group between calm and alarm frame to frame', () => {
  const g = duckGroup(groupFor(false), 0, 0, lake);
  let was = false, since = 0, quickest = Infinity;
  for (let i = 0; i < 60 * 90; i++) {
    const a = i / 60 * 0.3;
    stepDucks(g, { x: Math.sin(a) * DUCK_ALARM, y: 1.2, z: Math.cos(a) * DUCK_ALARM }, 1 / 60, lake);
    const alarmed = g.some((d) => d.state === 'flee' || airborne(d) || d.state === 'splash');
    since += 1 / 60;
    if (alarmed !== was) { if (i > 0) quickest = Math.min(quickest, since); since = 0; }
    was = alarmed;
  }
  assert.ok(quickest > 1, `switched after only ${quickest} s`);
});

test('the same home gives the same ducks, and the same steps the same places', () => {
  const run = () => { const g = duckGroup('same', 2, 2, lake); for (let i = 0; i < 600; i++) stepDucks(g, { x: 2, y: 1, z: -3 + i * 0.01 }, 1 / 30, lake); return g.map((d: Duck) => [d.x, d.y, d.z, d.yaw, d.clip, d.t]); };
  assert.deepEqual(run(), run());
});
