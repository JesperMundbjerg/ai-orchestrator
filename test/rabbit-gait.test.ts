// The forest's European rabbits (rabbitGait.ts, driven by animals.ts's stepCervid): how they spend
// their time and flee, and that the committed model's baked motion is a rabbit's: paws planted
// without sliding through the hop and the bound, the hind feet landing ahead of the forefeet in the
// bound, the nose to the grass nibbling, sitting up tall, the forepaws to the face grooming; and that
// they are drawn big enough to read from the chase camera, as the low-poly stand-in did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { CERVID, RABBIT_BOUT, RABBIT_BOUT_HOP, RABBIT_BOUT_NIBBLE, RABBIT_SIZE, SHOULDER, bout, populate, stepCervid, type Animal } from '../src/ui/world/wilds/animals.ts';
import { apply, cervidRig, framesOf, poseOf, strideOf } from '../src/ui/world/wilds/cervidRig.ts';
import { readCervid, loadCervid } from './cervid.fixture.ts';

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const open = () => true;
const rabbit = (phase = 0): Animal => ({ id: 't', kind: 'rabbit', x: 0, z: 100, y: 0, yaw: 0, homeX: 0, homeZ: 100, phase, fleeing: false, scale: 1 });

test('an idle rabbit hops a little, nibbles for longest, then sits up to look round and groom', () => {
  assert.equal(bout(0, 'rabbit'), 'walk'); assert.equal(bout(RABBIT_BOUT_HOP + 0.1, 'rabbit'), 'graze');
  assert.equal(bout(RABBIT_BOUT_NIBBLE + 0.1, 'rabbit'), 'stand'); assert.equal(bout(RABBIT_BOUT + 0.1, 'rabbit'), 'walk');
  assert.ok(RABBIT_BOUT_NIBBLE - RABBIT_BOUT_HOP > RABBIT_BOUT_HOP, 'more nibbling than hopping');
  const seen = new Map<string, number>(), a = rabbit();
  for (let i = 0; i < 400; i++) { stepCervid(a, 'rabbit', 500, 500, 0.1, office, open); seen.set(a.clip!, (seen.get(a.clip!) ?? 0) + 1); }
  assert.deepEqual([...seen.keys()].sort(), ['graze', 'stand', 'walk']);
  assert.ok(seen.get('graze')! > seen.get('walk')!);
  // Hopping about, it ambles: slower than a walking deer, a step at a time.
  assert.ok(CERVID.rabbit.walk < 1 && CERVID.rabbit.walk < CERVID.deer.walk);
});

test('a rabbit bolts from a near walker, bounding away in a zigzag, and settles once well clear', () => {
  const a = rabbit(RABBIT_BOUT_HOP + 1), yaws: number[] = [];
  stepCervid(a, 'rabbit', 0, 100 - CERVID.rabbit.near + 1, 0.1, office, open);
  assert.ok(a.fleeing); assert.equal(a.clip, 'run'); assert.equal(a.speed, CERVID.rabbit.run);
  for (let i = 0; i < 30; i++) { stepCervid(a, 'rabbit', 0, a.z - CERVID.rabbit.near + 1, 0.1, office, open); yaws.push(Math.atan2(Math.sin(a.yaw), Math.cos(a.yaw))); }
  assert.ok(a.z > 100 + 10, `away from the walker (z ${a.z})`);
  // Straight away is yaw 0: it jinks to one side, then the other.
  assert.ok(Math.min(...yaws) < -0.2 && Math.max(...yaws) > 0.2, `zigzag ${Math.min(...yaws)}…${Math.max(...yaws)}`);
  stepCervid(a, 'rabbit', 0, a.z - CERVID.rabbit.far - 1, 0.1, office, open);
  assert.ok(!a.fleeing);
});

const model = loadCervid(readCervid('rabbit')), rig = cervidRig(model.root), h = SHOULDER.rabbit;
const PAWS = ['hoof_f_L', 'hoof_f_R', 'hoof_h_L', 'hoof_h_R'];
// The muzzle at rest (the nose joint of scripts/blender/cervid_anatomy.py's rabbit), and the head
// bone's turn then: the muzzle goes where the head bone carries it.
const headBone = rig.joints.get('head')!.bone, headRest = headBone.getWorldPosition(new Vector3());
const headTurn = headBone.getWorldQuaternion(new Quaternion()).invert();
const NOSE = new Vector3(0, 0.165, 0.175).sub(headRest);
/** The paws' joints at `t` of a clip, in the rabbit's frame (z forward), and the head's and nose's. */
function posed(clip: 'walk' | 'run' | 'graze' | 'stand', t: number) {
  apply(rig, poseOf('rabbit', rig.rest, clip, t));
  rig.root.updateMatrixWorld(true);
  const at = (n: string) => rig.joints.get(n)!.bone.getWorldPosition(new Vector3());
  const muzzle = () => NOSE.clone().applyQuaternion(headBone.getWorldQuaternion(new Quaternion()).multiply(headTurn)).add(at('head'));
  return { at, paws: PAWS.map(at), muzzle };
}

test('hopping and bounding, a planted paw stays where it was put, and lifts clear between', () => {
  for (const clip of ['walk', 'run'] as const) {
    const L = strideOf('rabbit', clip, h), steps = framesOf('rabbit')[clip] * 4;
    // Over two cycles: while a paw is down, where it is on the ground (its place plus the distance walked) holds.
    const plant: (number[] | null)[] = PAWS.map(() => null), lifted = PAWS.map(() => 0);
    for (let i = 0; i <= 2 * steps; i++) {
      const t = i / steps, { paws } = posed(clip, t % 1);
      paws.forEach((p, k) => {
        const rest = rig.rest.head[PAWS[k]!]!;
        lifted[k] = Math.max(lifted[k]!, p.y - rest.y);
        if (p.y < rest.y + 0.002) {
          const place = p.z + t * L;
          plant[k] ??= [];
          plant[k]!.push(place);
          assert.ok(Math.max(...plant[k]!) - Math.min(...plant[k]!) < 0.004, `${clip} ${PAWS[k]} slides ${Math.max(...plant[k]!) - Math.min(...plant[k]!)} m at ${t}`);
        } else plant[k] = null;
      });
    }
    lifted.forEach((l, k) => assert.ok(l > (clip === 'run' ? 0.04 : 0.015), `${clip} ${PAWS[k]} lifts ${l} m`));
  }
});

test('in the bound the hind feet swing past the forefeet and land ahead of them', () => {
  const steps = framesOf('rabbit').run * 4, L = strideOf('rabbit', 'run', h);
  const down: Record<string, number> = {};
  let was = PAWS.map(() => true);
  for (let i = 0; i <= 2 * steps; i++) {
    const t = i / steps, { paws } = posed('run', t % 1);
    const now = paws.map((p, k) => p.y < rig.rest.head[PAWS[k]!]!.y + 0.002);
    // The first touchdown of each after the first cycle: its place on the ground.
    now.forEach((d, k) => { if (d && !was[k] && t >= 1 && down[PAWS[k]!] === undefined) down[PAWS[k]!] = paws[k]!.z + t * L; });
    was = now;
  }
  assert.deepEqual(Object.keys(down).sort(), [...PAWS].sort(), 'every paw touches down once a bound');
  const fore = Math.max(down.hoof_f_L!, down.hoof_f_R!), hind = Math.min(down.hoof_h_L!, down.hoof_h_R!);
  assert.ok(hind > fore, `hind feet land at ${hind}, ahead of the forefeet at ${fore}`);
});

test('nibbling puts the nose to the grass; sitting up stands it tall; grooming brings the forepaws to the face', () => {
  const crouch = posed('stand', 0).at('head').y;
  let low = Infinity, tall = 0, face = Infinity;
  for (let i = 0; i < 96; i++) {
    const g = posed('graze', i / 96);
    // (The muzzle itself to the ground is test/cervid-model.test.ts's, on the skinned model.)
    low = Math.min(low, g.at('head').y);
    const s = posed('stand', i / 96), head = s.at('head'), muzzle = s.muzzle();
    tall = Math.max(tall, head.y);
    if (i / 96 > 0.5 && i / 96 < 0.8) face = Math.min(face, ...[s.at('hoof_f_L'), s.at('hoof_f_R')].map((p) => p.distanceTo(muzzle)));
  }
  assert.ok(low < 0.55 * crouch, `the head goes down to ${low} from ${crouch}`);
  assert.ok(tall > 1.4 * crouch, `sitting up, the head rises to ${tall} from ${crouch}`);
  assert.ok(face < 0.06, `a forepaw ${face} m from the muzzle grooming`);
});

test('rabbits are drawn about the stand-in\'s size, so they read from the chase camera', () => {
  // The stand-in (shapes.tsx) stood 0.5 m to the back; life size is the model's 0.225 m crouch.
  const seen: Animal[] = [];
  for (let z = 120; z < 600 && seen.length < 20; z += 30) for (const a of populate([], -40, z, office)) if (a.kind === 'rabbit' && !seen.some((b) => b.id === a.id)) seen.push(a);
  assert.ok(seen.length >= 5, `rabbits placed (${seen.length})`);
  for (const a of seen) {
    const back = 0.225 * (a.scale ?? 1);
    assert.ok(back > 0.37 && back < 0.5, `${a.id} stands ${back.toFixed(2)} m to the back`);
  }
  assert.ok(RABBIT_SIZE > 1.5);
});
