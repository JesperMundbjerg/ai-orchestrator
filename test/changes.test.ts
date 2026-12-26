import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { advance, Coalescer, reasonOf, type Ticks } from "../src/ui/changes.ts";
const zero: Ticks = { inbox: 0, world: 0, machine: 0, conversation: 0, mini: 0 };
test("20 events in one window flush once, with their reasons", async () => {
  const flushed: Array<ReadonlySet<string> | null> = [];
  const c = new Coalescer((r) => flushed.push(r), 50);
  for (let i = 0; i < 20; i++) c.add(i % 2 ? "world" : "item");
  await delay(80);
  assert.equal(flushed.length, 1);
  assert.deepEqual([...flushed[0]!].sort(), ["item", "world"]);
  c.stop();
});
test("a reconnect inside a window flushes everything", async () => {
  const flushed: Array<ReadonlySet<string> | null> = [];
  const c = new Coalescer((r) => flushed.push(r), 50);
  c.add("usage"); c.add(null); c.add("world"); c.now();
  assert.deepEqual(flushed, [null]);
  await delay(80); assert.equal(flushed.length, 1);
});
test("channels", () => {
  assert.deepEqual(advance(zero, new Set(["machine"])), { inbox: 0, world: 0, machine: 1, conversation: 0, mini: 0 });
  assert.deepEqual(advance(zero, new Set(["usage"])), { inbox: 0, world: 1, machine: 0, conversation: 0, mini: 0 });
  assert.deepEqual(advance(zero, new Set(["usage", "machine"])), { inbox: 0, world: 1, machine: 1, conversation: 0, mini: 0 });
  assert.deepEqual(advance(zero, new Set(["world", "item", "lease"])), { inbox: 1, world: 1, machine: 0, conversation: 0, mini: 0 });
  assert.deepEqual(advance(zero, new Set(["something-new"])), { inbox: 1, world: 1, machine: 0, conversation: 0, mini: 0 });
  assert.deepEqual(advance(zero, null), { inbox: 1, world: 1, machine: 1, conversation: 1, mini: 1 });
  // What a session said moves only an open conversation view; what it asks moves Needs you and the office.
  assert.deepEqual(advance(zero, new Set(["conversation"])), { inbox: 0, world: 0, machine: 0, conversation: 1, mini: 0 });
  assert.deepEqual(advance(zero, new Set(["permission"])), { inbox: 1, world: 1, machine: 0, conversation: 0, mini: 0 });
  assert.deepEqual(advance(zero, new Set(["mini-window"])), { ...zero, mini: 1 }, "a click in the small window reads nothing again");
  assert.equal(reasonOf('{"reason":"usage"}'), "usage");
  assert.equal(reasonOf("nope"), null);
});
