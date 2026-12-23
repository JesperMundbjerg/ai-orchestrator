// The committed bird models (scripts/blender/avian.py): models/duck.glb (the mallard) and
// models/woodbirds.glb (chaffinch, great tit, blackbird). What the runtime drives must be in them,
// they stay within budget (docs/WILDS.md), and their baked clips (avianGait.ts) look like birds:
// a duck floats with its feet under the water and its wings folded away, upends to dabble and
// beats its wings through a full stroke; a small bird's feet stay on its perch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { Matrix4 } from 'three';
import { BONES, CLIPS, CURL, FRAMES, type AvianClip, type Model } from '../src/ui/world/wilds/avianGait.ts';
import { avianRig, bake, rows } from '../src/ui/world/wilds/avianRig.ts';
import { loadCervid, skinRow, strongest, type Lod } from './cervid.fixture.ts';
import { accessor, readGlb, type Glb } from './eagle.fixture.ts';

const MODELS: { model: Model; file: string; variants: string[]; triangles: [number, number] }[] = [
  { model: 'duck', file: 'duck', variants: ['mallard'], triangles: [6200, 760] },
  { model: 'woodbird', file: 'woodbirds', variants: ['chaffinch', 'great tit', 'blackbird'], triangles: [3 * 2900, 3 * 400] },
];
const path = (file: string) => new URL(`../src/ui/world/models/${file}.glb`, import.meta.url);

function webpSize(b: Buffer): [number, number] {
  assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(b.toString('ascii', 8, 12), 'WEBP');
  const kind = b.toString('ascii', 12, 16);
  if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === 'VP8L') { const bits = b.readUInt32LE(21); return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1]; }
  if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  throw new Error(`unknown WebP chunk ${kind}`);
}
const variantsOf = (g: Glb) => g.json.nodes.filter((n) => n.mesh !== undefined).map((n) => {
  const p = g.json.meshes[n.mesh!]!.primitives[0]!;
  assert.ok(p.attributes._VARIANT !== undefined, `${n.name} has no _VARIANT`);
  return { name: n.name ?? '', variant: accessor(g, p.attributes._VARIANT!).values };
}).sort((a, b) => a.name.localeCompare(b.name));

for (const m of MODELS) {
  const glb = readGlb(readFileSync(path(m.file))), c = loadCervid(glb), variants = variantsOf(glb);
  const names = c.bones.map((b) => b.name);
  const baked = bake(m.model, avianRig(c.root), { bones: c.bones, inverses: c.inverses, bind: new Matrix4() });
  const { start } = rows(m.model);
  const near = c.lods[0]!, nv = variants[0]!.variant;
  /** Near-model vertices of variant `v` posed at a clip's frame, sorted by the bone that moves each most. */
  const posed = (clip: AvianClip, t: number, v = 0) => {
    const p = skinRow(near, baked, c.bones.length, start[clip]! + Math.round(t * FRAMES[clip]) % FRAMES[clip]);
    const by = new Map<string, number[][]>();
    for (let i = 0; i < p.length / 3; i++) {
      if (nv[i] !== v) continue;
      const bone = names[strongest(near, i)]!;
      const list = by.get(bone) ?? []; list.push([p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!]); by.set(bone, list);
    }
    return by;
  };
  const all = (by: Map<string, number[][]>, pick: (b: string) => boolean) => [...by].filter(([b]) => pick(b)).flatMap(([, v]) => v);
  const range = (pts: number[][], k: number): [number, number] => [Math.min(...pts.map((p) => p[k]!)), Math.max(...pts.map((p) => p[k]!))];
  const wing = (b: string) => /^(arm|forearm|hand)_/.test(b), foot = (b: string) => /^(shank|foot)_/.test(b);
  const trunk = (b: string) => b === 'body';

  test(`${m.file}: within budget: 0.75 MB, WebP of 1024 px at most, one material, two levels of detail`, () => {
    assert.ok(statSync(path(m.file)).size <= 0.75 * 1024 * 1024, `${statSync(path(m.file)).size} bytes`);
    assert.equal(glb.json.materials.length, 1, 'one material: every bird of the model in one draw call per level of detail');
    for (const img of glb.json.images) {
      assert.equal(img.mimeType, 'image/webp');
      const view = glb.json.bufferViews[img.bufferView]!;
      const [w, h] = webpSize(glb.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
      assert.ok(w <= 1024 && h <= 1024, `${w}×${h}`);
    }
    assert.deepEqual(c.lods.map((l) => l.name), [`${m.file}_lod0`, `${m.file}_lod1`]);
    c.lods.forEach((l, i) => assert.ok(l.indices.length / 3 <= m.triangles[i]!, `${l.name}: ${l.indices.length / 3} triangles`));
    assert.ok(c.lods[1]!.indices.length * 4 < c.lods[0]!.indices.length, 'the far model is a fraction of the near one');
  });

  test(`${m.file}: every bone the runtime poses, weights that sum to one, and each variant marked in both levels`, () => {
    assert.equal(glb.json.skins.length, 1);
    assert.deepEqual([...names].sort(), [...BONES].sort());
    c.lods.forEach((l: Lod, li) => {
      assert.equal(l.skin, 0);
      const v = variants[li]!.variant;
      assert.equal(v.length, l.positions.length / 3);
      for (let i = 0; i < v.length; i++) {
        const sum = l.weights[i * 4]! + l.weights[i * 4 + 1]! + l.weights[i * 4 + 2]! + l.weights[i * 4 + 3]!;
        assert.ok(Math.abs(sum - 1) < 0.01, `${l.name} vertex ${i} weights sum ${sum}`);
      }
      m.variants.forEach((name, k) => assert.ok(v.filter((x) => x === k).length > 200, `${l.name}: no ${name}`));
      assert.ok(v.every((x) => Number.isInteger(x) && x >= 0 && x < m.variants.length));
    });
  });

  test(`${m.file}: the drake's curl moves with its own bone alone (a hen folds it away whole); no other bird has one`, () => {
    const curl = names.indexOf(CURL);
    for (const l of c.lods) {
      let count = 0;
      for (let i = 0; i < l.weights.length / 4; i++) {
        if (strongest(l, i) !== curl) continue;
        count++;
        for (let k = 0; k < 4; k++) if (l.weights[i * 4 + k]! > 0.001) assert.equal(l.joints[i * 4 + k], curl, `${l.name} vertex ${i}`);
      }
      if (m.model === 'duck') assert.ok(count > 20, `${l.name}: curl vertices ${count}`);
      else assert.equal(count, 0);
    }
  });

  test(`${m.file}: wingbeats go through a full stroke: tips high at the top, low at the bottom, spread wide`, () => {
    const beats: [AvianClip, number][] = m.model === 'duck' ? [['fly', 0.15], ['takeoff', 0.12]] : [['flap', 0.05]];
    for (let v = 0; v < m.variants.length; v++) for (const [clip, depth] of beats) {
      const top = posed(clip, 0, v), bottom = posed(clip, 0.5, v);
      const body = range(all(top, trunk), 1);
      const tips = (by: Map<string, number[][]>) => range(all(by, (b) => b.startsWith('hand_')), 1);
      assert.ok(tips(top)[1] > body[1] + depth, `${m.variants[v]} ${clip}: tips at the top ${tips(top)[1].toFixed(3)} over a body to ${body[1].toFixed(3)}`);
      assert.ok(tips(bottom)[0] < body[0] + (body[1] - body[0]) * 0.5, `${m.variants[v]} ${clip}: tips at the bottom ${tips(bottom)[0].toFixed(3)}`);
    }
  });

  if (m.model === 'duck') {
    test('duck: afloat, the hull sits in the water, the feet under it, the wings folded away inside the flanks', () => {
      for (const clip of ['swim', 'float', 'preen'] as const) for (let f = 0; f < FRAMES[clip]; f += 4) {
        const by = posed(clip, f / FRAMES[clip]);
        const hull = range(all(by, trunk), 1), feet = range(all(by, foot), 1);
        assert.ok(hull[0] < -0.02 && hull[0] > -0.1, `${clip} ${f}: hull bottom ${hull[0].toFixed(3)}`);
        assert.ok(feet[1] < 0.0, `${clip} ${f}: a foot out of the water at ${feet[1].toFixed(3)}`);
        const w = all(by, wing), b = all(by, trunk);
        assert.ok(range(w, 0)[1] < range(b, 0)[1] + 0.01 && range(w, 0)[0] > range(b, 0)[0] - 0.01, `${clip} ${f}: a folded wing sticks out sideways`);
        assert.ok(range(w, 1)[1] < range(b, 1)[1] + 0.015, `${clip} ${f}: a folded wing sticks up`);
      }
    });
    test('duck: dabbling upends it: the tail to the sky, the head under the water', () => {
      const by = posed('dabble', 0.45);
      assert.ok(range(all(by, (b) => b === 'tail'), 1)[1] > 0.14, `tail tip at ${range(all(by, (b) => b === 'tail'), 1)[1].toFixed(3)}`);
      assert.ok(range(all(by, (b) => b === 'head'), 1)[1] < 0, `head top at ${range(all(by, (b) => b === 'head'), 1)[1].toFixed(3)}`);
    });
  } else {
    test('woodbirds: perched, pecking or between hops, each bird stands with its feet on the perch', () => {
      for (let v = 0; v < m.variants.length; v++) for (const [clip, ts] of [['perch', [0, 0.25, 0.5, 0.75]], ['peck', [0, 0.2, 0.4, 0.8]], ['hop', [0.75]]] as [AvianClip, number[]][]) for (const t of ts) {
        const by = posed(clip, t, v);
        const toes = range(all(by, (b) => b.startsWith('foot_')), 1), body = range(all(by, trunk), 1);
        assert.ok(Math.abs(toes[0]) < 0.006, `${m.variants[v]} ${clip} ${t}: toes at ${toes[0].toFixed(4)}`);
        assert.ok(body[0] > toes[0] + 0.008, `${m.variants[v]} ${clip} ${t}: the body down at its feet (${body[0].toFixed(4)})`);
      }
    });
    test('woodbirds: bounding, the wings are shut against the body', () => {
      for (let v = 0; v < m.variants.length; v++) {
        const by = posed('bound', 0, v), w = all(by, wing), b = all(by, trunk);
        assert.ok(range(w, 0)[1] < range(b, 0)[1] + 0.004 && range(w, 0)[0] > range(b, 0)[0] - 0.004, `${m.variants[v]}: wings out to ${range(w, 0).map((x) => x.toFixed(3))} past a body ${range(b, 0).map((x) => x.toFixed(3))}`);
      }
    });
  }

  test(`${m.file}: every clip bakes finite matrices for every frame`, () => {
    for (const clip of CLIPS[m.model]) for (let f = 0; f < FRAMES[clip]; f++) {
      const row = baked.subarray((start[clip]! + f) * c.bones.length * 16, (start[clip]! + f + 1) * c.bones.length * 16);
      assert.ok(row.every(Number.isFinite), `${clip} ${f}`);
    }
  });
}
