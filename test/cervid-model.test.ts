// The committed herd models (scripts/blender/cervid.py: deer, moose, rabbit): what the runtime drives
// must be in them, they stay within budget (docs/WILDS.md), and their baked clips stand on the ground.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { Matrix4 } from 'three';
import { SHOULDER } from '../src/ui/world/wilds/animals.ts';
import { ANTLERS, BONES, type Kind } from '../src/ui/world/wilds/cervidGait.ts';
import { bake, cervidRig, framesOf, rows } from '../src/ui/world/wilds/cervidRig.ts';
import { glbPath, loadCervid, readCervid, skinRow, strongest } from './cervid.fixture.ts';
import type { Glb } from './eagle.fixture.ts';

const kinds = (['deer', 'moose', 'rabbit'] as Kind[]).filter((k) => existsSync(glbPath(k)));
// Near and far; the rabbit's near model carries its fur shells (body and ears) on top of its 3,800.
const TRIANGLES: Record<Kind, number[]> = { deer: [9000, 1400], moose: [9000, 1400], rabbit: [10600, 1000] };

function webpSize(b: Buffer): [number, number] {
  assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(b.toString('ascii', 8, 12), 'WEBP');
  const kind = b.toString('ascii', 12, 16);
  if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === 'VP8L') { const bits = b.readUInt32LE(21); return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1]; }
  if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  throw new Error(`unknown WebP chunk ${kind}`);
}
const image = (g: Glb, i: number) => {
  const view = g.json.bufferViews[g.json.images[i]!.bufferView]!;
  return g.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
};

test('the deer, moose and rabbit models are committed', () => assert.deepEqual(kinds, ['deer', 'moose', 'rabbit']));

for (const kind of kinds) {
  const glb = readCervid(kind), c = loadCervid(glb);

  test(`${kind}: within budget: 1.5 MB, WebP textures of 1024 px at most, two levels of detail, one material`, () => {
    assert.ok(statSync(glbPath(kind)).size <= 1.5 * 1024 * 1024, `${statSync(glbPath(kind)).size} bytes`);
    assert.ok(glb.json.images.length >= 1 && glb.json.images.length <= 3);
    for (let i = 0; i < glb.json.images.length; i++) {
      assert.equal(glb.json.images[i]!.mimeType, 'image/webp');
      const [w, h] = webpSize(image(glb, i));
      assert.ok(w <= 1024 && h <= 1024, `${w}×${h}`);
    }
    assert.equal(glb.json.materials.length, 1, 'one material: the whole herd in one draw call per level of detail');
    assert.deepEqual(c.lods.map((l) => l.name), [`${kind}_lod0`, `${kind}_lod1`]);
    c.lods.forEach((l, i) => assert.ok(l.indices.length / 3 <= TRIANGLES[kind][i]! * 1.02, `${l.name}: ${l.indices.length / 3} triangles`));
    assert.ok(c.lods[1]!.indices.length * 4 < c.lods[0]!.indices.length, 'the far model is a fraction of the near one');
  });

  test(`${kind}: the male's extra bulk is marked on the neck only, a few centimetres deep`, () => {
    for (const l of c.lods) {
      assert.equal(l.mane.length, l.positions.length / 3, `${l.name}: one mane depth per vertex`);
      if (kind !== 'deer') continue;
      const s = SHOULDER.deer;
      let deep = 0, most = 0;
      for (let i = 0; i < l.mane.length; i++) {
        const m = l.mane[i]!, y = l.positions[i * 3 + 1]!, z = l.positions[i * 3 + 2]!;
        assert.ok(m >= 0 && m <= 0.1, `${l.name} vertex ${i}: mane ${m}`);
        if (m > 0.005) assert.ok(y > 0.6 * s && y < 1.4 * s && z > 0.15 && z < 0.95, `${l.name} vertex ${i}: mane off the neck at y ${y}, z ${z}`);
        if (m > 0.03) deep++;
        most = Math.max(most, m);
      }
      assert.ok(most > 0.04 && deep > 20, `${l.name}: a stag's mane (deepest ${most}, ${deep} vertices over 3 cm)`);
    }
  });

  test(`${kind}: the skeleton has every bone the runtime poses, at the shoulder height it walks by`, () => {
    assert.equal(glb.json.skins.length, 1);
    assert.deepEqual(c.bones.map((b) => b.name).sort(), [...BONES].sort());
    const rig = cervidRig(c.root);
    assert.ok(Math.abs(rig.rest.head.scapula_R!.y - SHOULDER[kind]) < 0.01, `shoulder ${rig.rest.head.scapula_R!.y}`);
    for (const l of c.lods) {
      assert.equal(l.skin, 0);
      for (let i = 0; i < l.weights.length / 4; i++) {
        const sum = l.weights[i * 4]! + l.weights[i * 4 + 1]! + l.weights[i * 4 + 2]! + l.weights[i * 4 + 3]!;
        assert.ok(Math.abs(sum - 1) < 0.01, `${l.name} vertex ${i} weights sum ${sum}`);
      }
    }
  });

  test(`${kind}: antler vertices move with the antler bones alone, so a hind or cow hides them whole`, () => {
    const antlers = ANTLERS.map((n) => c.bones.findIndex((b) => b.name === n));
    for (const l of c.lods) {
      // A rabbit keeps the antler bones (one skeleton for the herd shader), with nothing on them.
      if (kind === 'rabbit') {
        for (let i = 0; i < l.weights.length / 4; i++) for (let k = 0; k < 4; k++) assert.ok(l.weights[i * 4 + k]! < 0.001 || !antlers.includes(l.joints[i * 4 + k]!), `${l.name} vertex ${i}`);
        continue;
      }
      let count = 0;
      for (let i = 0; i < l.weights.length / 4; i++) {
        if (!antlers.includes(strongest(l, i))) continue;
        count++;
        for (let k = 0; k < 4; k++) if (l.weights[i * 4 + k]! > 0.001) assert.ok(antlers.includes(l.joints[i * 4 + k]!), `${l.name} vertex ${i}`);
      }
      assert.ok(count > 50, `${l.name} has antlers (${count} vertices)`);
    }
  });

  test(`${kind}: the baked clips stand on the ground: hooves at it, never through it, and the grazing muzzle reaches the grass (a moose's the shrubs)`, () => {
    const baked = bake(kind, cervidRig(c.root), { bones: c.bones, inverses: c.inverses, bind: new Matrix4() });
    const { start } = rows(kind), frames = framesOf(kind), l = c.lods[0]!, names = c.bones.map((b) => b.name);
    // A rabbit's paws carry the hoof bones; its tolerances are a fifth of a deer's (it is a sixth of
    // the height): 6 mm through the ground at most, at the heel as the hind leg folds landing.
    const s = kind === 'rabbit' ? 0.2 : 1;
    // A rabbit's long hind foot lies on the ground to the heel, which the tibia carries at the hock.
    const hoof = (j: number) => names[j]!.startsWith('hoof') || (kind === 'rabbit' && /^(cannon_h|tibia)/.test(names[j]!));
    for (const clip of ['walk', 'run', 'graze', 'stand'] as const) {
      let nose = Infinity;
      for (let f = 0; f < frames[clip]; f++) {
        const p = skinRow(l, baked, c.bones.length, start[clip] + f);
        const low = new Map<number, number>();
        let body = Infinity;
        for (let i = 0; i < p.length / 3; i++) {
          const j = strongest(l, i), y = p[i * 3 + 1]!;
          if (hoof(j)) low.set(j, Math.min(low.get(j) ?? Infinity, y)); else if (names[j] === 'head') nose = Math.min(nose, y);
          else body = Math.min(body, y);
        }
        const lows = [...low.values()];
        assert.ok(lows.every((y) => y > -0.03 * s), `${clip} ${f}: a hoof under the ground ${lows}`);
        if (clip !== 'run') assert.ok(lows.filter((y) => y < 0.02 * s).length >= 2, `${clip} ${f}: at least two hooves down ${lows}`);
        assert.ok(body > -0.03 * s, `${clip} ${f}: body through the ground`);
      }
      // A deer crops the grass; a moose, front legs splayed, browses at shrub height, under its knees;
      // a rabbit nibbles at the ground.
      if (clip === 'graze') assert.ok(nose < { deer: 0.12, moose: 0.4, rabbit: 0.025 }[kind] && nose > -0.06 * s, `muzzle at ${nose}`);
    }
  });
}

test('rabbit: soft fur, as four shells over the near model only, a short velvet on the ears, short on the face and long on the scut', () => {
  if (!kinds.includes('rabbit')) return;
  const c = loadCervid(readCervid('rabbit')), [near, far] = c.lods as [typeof c.lods[0], typeof c.lods[0]];
  assert.ok(far.shell.every((k) => k === 0), 'the far model has no shells');
  assert.equal(near.shell.length, near.positions.length / 3);
  assert.equal(near.fur.length, near.positions.length / 3);
  const levels = new Map<number, number>();
  for (const k of near.shell) levels.set(Math.round(k * 4), (levels.get(Math.round(k * 4)) ?? 0) + 1);
  assert.deepEqual([...levels.keys()].sort(), [0, 1, 2, 3, 4], 'the skin and four shells');
  const per = levels.get(1)!;
  for (const k of [2, 3, 4]) assert.equal(levels.get(k), per, 'each shell the same mesh');
  // The ears carry a short velvet, the body a deep coat, nothing else (a shell with no fur draws nothing).
  const names = c.bones.map((b) => b.name);
  let longest = 0, head = 0, headCount = 0, ear = 0;
  for (let i = 0; i < near.shell.length; i++) {
    const f = near.fur[i]!;
    assert.ok(f >= 0 && f < 0.02, `fur ${f} m at vertex ${i}`);
    if (near.shell[i]! === 0) continue;
    const bone = names[strongest(near, i)]!;
    assert.ok(f === 0 || !/^antler/.test(bone), `fur ${f} m on the ${bone}`);
    if (/^ear/.test(bone) && f > 0) { assert.ok(f <= 0.002, `fur ${f} m on the ${bone}`); ear++; }
    longest = Math.max(longest, f);
    if (bone === 'head') { head += f; headCount++; }
  }
  assert.ok(longest > 0.01, `the scut's fur ${longest} m`);
  assert.ok(ear > 0, 'velvet on the ears');
  assert.ok(headCount > 0 && head / headCount < 0.006, `fur on the face ${head / headCount} m`);
});

test('rabbit: long ears, standing clear above the crown by more than the head is long', () => {
  if (!kinds.includes('rabbit')) return;
  const c = loadCervid(readCervid('rabbit')), near = c.lods[0]!;
  const names = c.bones.map((b) => b.name);
  let crown = -Infinity, earTop = -Infinity, back = Infinity, nose = -Infinity;
  for (let i = 0; i < near.shell.length; i++) {
    if (near.shell[i]! !== 0) continue;
    const bone = names[strongest(near, i)]!, y = near.positions[i * 3 + 1]!, z = near.positions[i * 3 + 2]!;
    if (bone === 'head') { crown = Math.max(crown, y); back = Math.min(back, z); nose = Math.max(nose, z); }
    if (/^ear/.test(bone)) earTop = Math.max(earTop, y);
  }
  const head = nose - back, ears = earTop - crown;
  // A European rabbit's ears are about its head's length or a little more, out of the fur.
  assert.ok(ears > head && ears < 1.6 * head, `ears ${ears.toFixed(3)} m above the crown, the head ${head.toFixed(3)} m long`);
});
