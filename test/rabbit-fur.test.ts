// The rabbit's soft coat as the herd's material draws it (src/ui/world/wilds/herd.ts): matte, never a
// hard highlight, the deer's and moose's own material untouched.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CustomBlending, DataTexture, MeshStandardMaterial, OneFactor, Texture, ZeroFactor } from 'three';
import { FUR_HAIRS, FUR_LENGTH, FUR_SHEEN, FUR_STRETCH, herdMaterial } from '../src/ui/world/wilds/herd.ts';

const base = () => new MeshStandardMaterial({ roughness: 0.6, metalness: 0.2, roughnessMap: new Texture(), metalnessMap: new Texture(), normalMap: new Texture() });
const poses = new DataTexture(new Float32Array(16), 4, 1);

test('a furred coat is matte: fully rough, no metal, a gentle normal map, its ORM kept for disposal', () => {
  const b = base(), m = herdMaterial(b, poses, [0, 1], true);
  assert.equal(m.roughness, 1);
  assert.equal(m.metalness, 0);
  assert.equal(m.roughnessMap, null);
  assert.equal(m.metalnessMap, null);
  assert.equal(m.userData.herdOrm, b.roughnessMap);
  assert.ok(m.normalScale.x <= b.normalScale.x * 0.5 + 1e-9);
  assert.ok(m.defines && 'HERD_FUR' in m.defines);
});

test('the coat\'s edge is a smooth fuzz: coverage to the multisample mask, opaque colour, the alpha behind it kept', () => {
  const m = herdMaterial(base(), poses, [0, 1], true);
  assert.equal(m.alphaToCoverage, true);
  assert.equal(m.transparent, false, 'no blending pass, no sorting');
  assert.equal(m.blending, CustomBlending);
  assert.deepEqual([m.blendSrc, m.blendDst], [OneFactor, ZeroFactor], 'the colour written as is');
  assert.deepEqual([m.blendSrcAlpha, m.blendDstAlpha], [ZeroFactor, OneFactor], 'the page behind the canvas never shows through the fur');
});

test('an unfurred herd keeps its model material as painted', () => {
  const b = base(), m = herdMaterial(b, poses, [0, 1]);
  assert.equal(m.roughness, 0.6);
  assert.equal(m.roughnessMap, b.roughnessMap);
  assert.equal(m.normalScale.x, b.normalScale.x);
  assert.equal(m.alphaToCoverage, false);
  assert.ok(!m.defines || !('HERD_FUR' in m.defines));
});

test('the fur stands deeper than the model, in tufts, with a sheen', () => {
  assert.ok(FUR_LENGTH > 1 && FUR_LENGTH <= 2, `${FUR_LENGTH}`);
  // Hairs a few millimetres across on the skin: tufts rather than specks.
  assert.ok(1000 / FUR_HAIRS >= 2 && 1000 / FUR_HAIRS <= 4, `${1000 / FUR_HAIRS} mm`);
  assert.ok(FUR_SHEEN > 0 && FUR_SHEEN < 1);
  // Fur fades only where a shell is stretched well past its size at rest (a crease), not as it bends.
  assert.ok(FUR_STRETCH[0] > 1.3 && FUR_STRETCH[1] > FUR_STRETCH[0]);
});
