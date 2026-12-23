// A model that is only here while it may be seen (src/ui/world/wilds/herd.ts, OnDemand).
import assert from "node:assert/strict";
import test from "node:test";
import { KEEP_MS, OnDemand } from "../src/ui/world/wilds/herd.ts";

const settled = () => new Promise<void>((r) => setImmediate(r));
function made() {
  const seen = { loads: 0, disposed: 0, ready: 0 };
  const model = new OnDemand("a test model", async () => { seen.loads++; return { dispose: () => { seen.disposed++; } }; }, () => { seen.ready++; });
  return { seen, model };
}

test("nothing loads until it is wanted, and then once", async () => {
  const { seen, model } = made();
  model.rest(0); await settled();
  assert.equal(seen.loads, 0);
  model.want(1); model.want(2);
  assert.equal(model.value, null);
  await settled(); model.want(3); await settled();
  assert.ok(model.value);
  assert.deepEqual(seen, { loads: 1, disposed: 0, ready: 1 });
});

test("it is kept while wanted, let go after KEEP_MS unwanted, and loads again when next wanted", async () => {
  const { seen, model } = made();
  model.want(0); await settled();
  model.rest(KEEP_MS - 1); assert.ok(model.value);
  model.want(KEEP_MS); model.rest(2 * KEEP_MS - 1); assert.ok(model.value);
  model.rest(2 * KEEP_MS); assert.equal(model.value, null); assert.equal(seen.disposed, 1);
  model.want(3 * KEEP_MS); await settled();
  assert.ok(model.value); assert.equal(seen.loads, 2);
});

test("one that comes in after the wilds have gone is freed at once", async () => {
  const { seen, model } = made();
  model.want(0); model.dispose(); await settled();
  assert.equal(model.value, null);
  assert.deepEqual(seen, { loads: 1, disposed: 1, ready: 0 });
  model.want(1); await settled(); assert.equal(seen.loads, 1);
});

test("one that failed to load is said once and not asked for again every frame", async (t) => {
  const said = t.mock.method(console, "error", () => {});
  let loads = 0;
  const model = new OnDemand<{ dispose(): void }>("a test model", async () => { loads++; throw new Error("gone"); });
  model.want(0); await settled(); model.want(1); await settled();
  assert.equal(loads, 1); assert.equal(model.value, null); assert.equal(said.mock.callCount(), 1);
});

test("when the GPU's memory is lost, what is in and what is on its way both load again", async () => {
  const { seen, model } = made();
  model.want(0); await settled();
  model.reload();
  assert.equal(model.value, null); assert.equal(seen.disposed, 1);
  model.want(1); model.reload(); await settled();
  assert.equal(model.value, null); assert.equal(seen.disposed, 2);
  model.want(2); await settled();
  assert.ok(model.value); assert.deepEqual(seen, { loads: 3, disposed: 2, ready: 2 });
});
