import assert from "node:assert/strict";
import { test } from "node:test";
import type { HeadlessBrowser, MachineState } from "../src/shared/types.ts";
import { HIDE_KEY, HIDE_MS, hiddenStore, hiddenUntil, hide, parseHidden } from "../src/ui/machine-hide.ts";

const T = Date.parse("2026-12-22T10:00:00Z");
const MIN = 60_000;
const NONE = parseHidden(null);
type Why = NonNullable<MachineState["warning"]>["why"];

const browser = (pid: number, startedAt: number, now: number, extra: Partial<HeadlessBrowser> = {}): HeadlessBrowser => ({
  pid, label: `Browser ${pid}`, project: null, teamId: null, cpu: 40, memoryMb: 300, pages: 1, processes: 4,
  ageSeconds: Math.round((now - startedAt) / 1000), ownerBusy: false, idleMinutes: 0, reasons: [], ...extra,
});
const machine = (now: number, why: Why, browsers: HeadlessBrowser[] = [], totalCpu = 200): MachineState =>
  ({ browsers, totalCpu, warning: why.length ? { why } : null, closedToday: 0, checkedAt: new Date(now).toISOString() });
const left = (pid: number, startedAt: number, now: number) => browser(pid, startedAt, now, { reasons: ["forgotten"] });

test("a warning nobody clicked away is shown", () => {
  assert.equal(hiddenUntil(NONE, machine(T, ["hot"]), T), null);
});

test("clicked away, it stays away for an hour and then comes back", () => {
  const hidden = hide(NONE, machine(T, ["hot"]), T);
  assert.equal(hiddenUntil(hidden, machine(T, ["hot"]), T), T + HIDE_MS);
  assert.equal(hiddenUntil(hidden, machine(T, ["hot"]), T + HIDE_MS - 1), T + HIDE_MS);
  assert.equal(hiddenUntil(hidden, machine(T, ["hot"]), T + HIDE_MS), null);
});

test("other numbers and other browsers are not news while the reason is the same", () => {
  const hidden = hide(NONE, machine(T, ["hot", "many"], [browser(1, T - MIN, T)]), T);
  const later = T + 20 * MIN;
  assert.ok(hiddenUntil(hidden, machine(later, ["hot"], [browser(2, T, later), browser(3, T, later)], 900), later));
});

test("a kind of reason that was not there brings it back, and it hides again when only the old one is left", () => {
  const hidden = hide(NONE, machine(T, ["many"]), T);
  assert.equal(hiddenUntil(hidden, machine(T, ["hot", "many"]), T + MIN), null);
  assert.ok(hiddenUntil(hidden, machine(T, ["many"]), T + 2 * MIN));
});

test("clicking away a second reason does not forget the first, and each keeps its own hour", () => {
  const both = hide(hide(NONE, machine(T, ["many"]), T), machine(T, ["hot"]), T + 30 * MIN);
  assert.equal(hiddenUntil(both, machine(T, ["hot", "many"]), T + 40 * MIN), T + HIDE_MS);
  assert.equal(hiddenUntil(both, machine(T, ["many"]), T + 61 * MIN), null);
  assert.ok(hiddenUntil(both, machine(T, ["hot"]), T + 61 * MIN));
});

test("a forgotten browser stays hidden as it ages; another one, or its process id used again, is shown", () => {
  const start = T - 30 * MIN;
  const hidden = hide(NONE, machine(T, ["forgotten"], [left(7, start, T)]), T);
  const later = T + 20 * MIN;
  assert.ok(hiddenUntil(hidden, machine(later, ["forgotten"], [left(7, start + 900, later)]), later));
  assert.equal(hiddenUntil(hidden, machine(later, ["forgotten"], [left(7, start, later), left(8, start, later)]), later), null);
  assert.equal(hiddenUntil(hidden, machine(later, ["forgotten"], [left(7, T + 5 * MIN, later)]), later), null);
});

test("a time ahead of now, from a clock set back, hides nothing", () => {
  assert.equal(hiddenUntil(hide(NONE, machine(T, ["hot"]), T), machine(T, ["hot"]), T - 5 * MIN), null);
});

test("what is stored is read back by another page, and anything else counts as nothing hidden", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const m = machine(T, ["hot", "forgotten"], [left(7, T - MIN, T)]);
  hiddenStore(() => storage).write(hide(NONE, m, T));
  assert.ok(hiddenUntil(hiddenStore(() => storage).read(), m, T + MIN));
  for (const bad of ["", "{", "3", "null", "[]", '{"why":null,"browsers":[]}', '{"why":{"hot":"soon"},"browsers":[null,{}]}']) {
    kept.set(HIDE_KEY, bad);
    const read = hiddenStore(() => storage).read();
    assert.equal(hiddenUntil(read, m, T), null, bad);
    assert.equal(hiddenUntil(read, machine(T, ["hot"]), T), null, bad);
  }
});

test("without storage it stays away for this page", () => {
  const m = machine(T, ["hot"]);
  const blocked = hiddenStore(() => { throw new Error("blocked"); });
  assert.equal(hiddenUntil(blocked.read(), m, T), null);
  blocked.write(hide(blocked.read(), m, T));
  assert.ok(hiddenUntil(blocked.read(), m, T + MIN));
  const full = hiddenStore(() => ({ getItem: () => null, setItem: () => { throw new Error("full"); } }));
  full.write(hide(full.read(), m, T));
  assert.ok(hiddenUntil(full.read(), m, T + MIN));
});
