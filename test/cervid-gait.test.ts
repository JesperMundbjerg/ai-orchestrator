// A cervid's behaviour and gait maths, without a browser: what it does near the player and alone,
// how far its clip advances, and where its hooves go.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOUT, BOUT_GRAZE, BOUT_WALK, CERVID, SHOULDER, bout, slopeAt, stepCervid, type Animal } from '../src/ui/world/wilds/animals.ts';
import { frameRows, rows } from '../src/ui/world/wilds/cervidRig.ts';
import { FRAMES, gait, hoofPath, reach, stride } from '../src/ui/world/wilds/cervidGait.ts';
import { ground } from '../src/ui/world/wilds/land.ts';

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const open = () => true, walled = () => false;
const deer = (phase = 0): Animal => ({ id: 't', kind: 'deer', x: 0, z: 100, y: 0, yaw: 0, homeX: 0, homeZ: 100, phase, fleeing: false, scale: 1 });

test('idle cervids walk, graze head down, then stand alert, in bouts', () => {
  assert.equal(bout(0), 'walk'); assert.equal(bout(BOUT_WALK + 0.1), 'graze');
  assert.equal(bout(BOUT_GRAZE + 0.1), 'stand'); assert.equal(bout(BOUT + 1), 'walk'); assert.equal(bout(-1), 'stand');
  const seen = new Set<string>();
  const a = deer();
  for (let i = 0; i < 400; i++) { stepCervid(a, 'deer', 500, 500, 0.1, office, open); seen.add(a.clip!); }
  assert.deepEqual([...seen].sort(), ['graze', 'stand', 'walk']);
});

test('a near player sends a deer off at a run, away; it calms only past the far distance', () => {
  const a = deer(BOUT_WALK + 1);
  stepCervid(a, 'deer', 0, 100 - CERVID.deer.near + 1, 0.1, office, open);
  assert.ok(a.fleeing); assert.equal(a.clip, 'run'); assert.equal(a.speed, CERVID.deer.run);
  assert.ok(a.z > 100, 'moves away from the player');
  stepCervid(a, 'deer', 0, a.z - (CERVID.deer.near + CERVID.deer.far) / 2, 0.1, office, open);
  assert.ok(a.fleeing, 'still fleeing between near and far');
  stepCervid(a, 'deer', 0, a.z - CERVID.deer.far - 1, 0.1, office, open);
  assert.ok(!a.fleeing);
});

test('a blocked cervid plants its feet: no glide, a standing clip, its phase stops', () => {
  const a = deer(0);
  for (let i = 0; i < 5; i++) stepCervid(a, 'deer', 0, 95, 0.1, office, walled);
  assert.equal(a.x, 0); assert.equal(a.z, 100); assert.equal(a.speed, 0); assert.equal(a.clip, 'stand'); assert.equal(a.gait, 0);
});

test('walking and running advance the clip by distance over stride, so hooves do not slide', () => {
  const a = deer(0);
  stepCervid(a, 'deer', 500, 500, 0.1, office, open);
  const t0 = a.t!, x0 = a.x, z0 = a.z;
  stepCervid(a, 'deer', 500, 500, 0.1, office, open);
  const moved = Math.hypot(a.x - x0, a.z - z0);
  assert.ok(moved > 0);
  assert.ok(Math.abs((a.t! - t0) - moved / stride('deer', 'walk', SHOULDER.deer)) < 1e-9);
  // Scaling a deer lengthens its stride: the same distance turns its legs less.
  const big = { ...deer(0), scale: 1.2 };
  stepCervid(big, 'deer', 500, 500, 0.1, office, open);
  const bt = big.t!, bx = big.x, bz = big.z;
  stepCervid(big, 'deer', 500, 500, 0.1, office, open);
  assert.ok(Math.abs((big.t! - bt) - Math.hypot(big.x - bx, big.z - bz) / stride('deer', 'walk', SHOULDER.deer * 1.2)) < 1e-9);
});

test('a change of clip fades the old one out over a third of a second', () => {
  const a = deer(BOUT_WALK - 0.15);
  stepCervid(a, 'deer', 500, 500, 0.1, office, open);
  stepCervid(a, 'deer', 500, 500, 0.1, office, open);
  assert.equal(a.clip, 'graze'); assert.equal(a.from, 'walk'); assert.ok(a.fade! > 0.5);
  for (let i = 0; i < 5; i++) stepCervid(a, 'deer', 500, 500, 0.1, office, open);
  assert.equal(a.fade, 0);
});

test('the body pitches with the ground along its heading', () => {
  let found = false;
  for (let z = 40; z < 600 && !found; z += 3) {
    const up = ground(0, z + 0.5, office) - ground(0, z - 0.5, office);
    if (Math.abs(up) < 0.15) continue;
    const pitch = slopeAt(0, z, 0, 1, office);
    assert.ok(Math.sign(pitch) === Math.sign(up), 'nose up on a rise ahead');
    assert.ok(Math.abs(slopeAt(0, z, Math.PI, 1, office) + pitch) < 1e-9, 'and down facing the other way');
    found = true;
  }
  assert.ok(found);
});

test('hooves are planted through stance and lifted in swing; the leg reaches them', () => {
  for (const [kind, clip] of [['deer', 'walk'], ['deer', 'run'], ['moose', 'walk'], ['moose', 'run']] as const) {
    const g = gait(kind, clip, SHOULDER[kind]);
    for (const front of [true, false]) {
      let last = Infinity;
      for (let p = 0; p < 1; p += 0.01) {
        const h = hoofPath(g, p, front);
        assert.ok(h.lift >= 0);
        if (h.lift === 0 && last !== Infinity) assert.ok(h.dz <= last + 1e-9, 'a planted hoof only moves back under the body');
        last = h.lift === 0 ? h.dz : Infinity;
      }
    }
  }
  const knee = reach([0, 0], [0, -1.5], 1, 1, 1);
  assert.ok(Math.abs(Math.hypot(knee[0], knee[1]) - 1) < 1e-9 && Math.abs(Math.hypot(knee[0], knee[1] + 1.5) - 1) < 1e-9);
});

test('baked rows: every clip has its own frames, looping, blended between neighbours', () => {
  const { start, total } = rows();
  assert.equal(total, FRAMES.walk + FRAMES.run + FRAMES.graze + FRAMES.stand);
  assert.deepEqual(frameRows(start, 'walk', 0), [start.walk, start.walk + 1, 0]);
  const [a, b, f] = frameRows(start, 'run', 0.999);
  assert.equal(a, start.run + FRAMES.run - 1); assert.equal(b, start.run); assert.ok(f > 0.9);
  assert.deepEqual(frameRows(start, 'graze', -0.5), frameRows(start, 'graze', 0.5));
});
