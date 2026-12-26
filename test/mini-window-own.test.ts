// The office's own small window (src/server/mini-window/): hidden while the founder is in any office tab and shown a moment
// after they left, one tab or a new one for each click, the founder's switch, its place on each screen, and the life of its
// program. A stand-in plays the program: nothing is compiled, started or shown.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInboxServer } from "../src/server/http.ts";
import { MiniWindow, NEW_TAB_AFTER_MS, READY_MS, SETTLE_MS, SHOW_AFTER_MS, type MiniWindowDeps } from "../src/server/mini-window/mini-window.ts";
import { NO_PLACES, placeFor, putDown, type Screen } from "../src/server/mini-window/place.ts";
import { VIEWING_MS } from "../src/server/mini-window/tabs.ts";
import { MINI_KINDS, miniHash, type MiniKind, type MiniTab } from "../src/shared/miniwindow.ts";
import { takes } from "../src/ui/mini/unsent.ts";
import { closeServer, listenMade, tempOffice } from "./helpers.ts";

/** The program as the office sees it: what it was told, what it says, and whether it still runs. */
class Program extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  told: Record<string, unknown>[] = [];
  args: string[];
  killed = false;
  ended = false;
  constructor(args: string[]) {
    super();
    this.args = args;
    this.stdin.setEncoding("utf8").on("data", (text: string) => this.told.push(...text.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>)));
    this.stdin.on("end", () => this.exit(0));
  }
  say(what: string, more: object = {}) { this.stdout.write(`${JSON.stringify({ say: what, ...more })}\n`); }
  exit(code: number) { if (!this.ended) { this.ended = true; this.emit("exit", code, null); } }
  kill() { this.killed = true; this.exit(1); return true; }
  /** The orders so far but for "here", which only names the browser. */
  orders() { return this.told.map((t) => t.do).filter((d) => d !== "here"); }
}

/** Lets streams and promises run while the clock stands still. */
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

function setup(t: TestContext, over: Partial<MiniWindowDeps> = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { db } = tempOffice(t);
  const programs: Program[] = [];
  const log: string[] = [];
  const count = { builds: 0, changes: 0 };
  const make = () => new MiniWindow({
    db, dir: "/nowhere", url: "http://localhost:4999", mode: "offscreen", changed: () => { count.changes++; }, log: (l) => log.push(l),
    compiler: async () => "/a/compiler", build: async () => { count.builds++; return "/nowhere/small-window"; },
    run: (_program, args) => { const p = new Program(args); programs.push(p); return p as unknown as ChildProcess; }, ...over,
  });
  const mini = make();
  // Its program has ended before the next test's clock begins.
  t.after(async () => { mini.stop(); await settle(); });
  const pass = async (ms: number) => { await settle(); t.mock.timers.tick(ms); await settle(); };
  const tab = (id: string, how: Partial<MiniTab> = {}) => mini.report({ tab: id, visible: true, viewing: true, takes: [...MINI_KINDS], gone: false, ...how });
  const away = (id: string, how: Partial<MiniTab> = {}) => tab(id, { viewing: false, visible: false, ...how });
  /** Turned on and drawn, with the founder in tab "a". */
  const running = async () => {
    await mini.set(true);
    await settle();
    programs.at(-1)!.say("ready");
    await settle();
    tab("a");
    return programs.at(-1)!;
  };
  return { mini, make, programs, log, count, pass, tab, away, running };
}

test("it is off until the founder turns it on, and then runs one program on the office's own page", async (t) => {
  const { mini, programs, count, pass } = setup(t);
  mini.start();
  await pass(60_000);
  assert.deepEqual(await mini.state(), { offered: true, on: false, state: "off" });
  assert.equal(count.builds + programs.length, 0, "nothing is compiled or started before that");
  await mini.set(true);
  await mini.set(true);
  await settle();
  assert.equal(programs.length, 1);
  assert.deepEqual(programs[0]!.args.slice(0, 2), ["offscreen", "http://localhost:4999/mini/panel"]);
  assert.equal((await mini.state()).state, "starting", "not running before its page is drawn");
  programs[0]!.say("ready");
  await settle();
  assert.equal((await mini.state()).state, "running");
});

test("it hides at once while the founder is in any office tab and shows a moment after they left them all", async (t) => {
  const { programs, pass, tab, away, running } = setup(t);
  const p = await running();
  await pass(SETTLE_MS);
  assert.deepEqual(p.orders(), [], "never shown while they are in the office");
  tab("b", { viewing: false });
  away("a");
  await pass(SHOW_AFTER_MS - 1);
  assert.deepEqual(p.orders(), []);
  await pass(1);
  assert.deepEqual(p.orders(), ["show"], "a tab that is only in sight does not hide it");
  tab("b");
  await settle();
  assert.deepEqual(p.orders(), ["show", "hide"], "at once, for the other tab too");
  away("b");
  await pass(SHOW_AFTER_MS / 2);
  tab("a");
  await pass(SHOW_AFTER_MS);
  assert.deepEqual(p.orders(), ["show", "hide"], "from one office tab to another it does not flash up");
  assert.equal(programs.length, 1);
});

test("a tab that died while the founder was in it no longer hides the window", async (t) => {
  const { pass, tab, running } = setup(t);
  const p = await running();
  await pass(VIEWING_MS - 1_000);
  tab("a");
  await pass(VIEWING_MS - 1);
  assert.deepEqual(p.orders(), [], "it said so again in time");
  await pass(2);
  await pass(SHOW_AFTER_MS);
  assert.deepEqual(p.orders(), ["show"]);
  tab("a", { gone: true });
  await pass(SHOW_AFTER_MS);
  assert.deepEqual(p.orders(), ["show"]);
});

test("after a restart it waits for the tabs to say where the founder is", async (t) => {
  const { mini, make, programs, pass, running } = setup(t);
  await running();
  mini.stop();
  assert.equal(programs[0]!.stdin.writableEnded, true, "the old office ends its own");
  const next = make();
  t.after(async () => { next.stop(); await settle(); });
  next.start();
  await settle();
  assert.equal(programs.length, 2, "left on, it is started again");
  programs[1]!.say("ready");
  await pass(SETTLE_MS - 1);
  assert.deepEqual(programs[1]!.orders(), []);
  await pass(1);
  assert.deepEqual(programs[1]!.orders(), ["show"]);
});

test("a click goes to the office tab that comes into sight, once, and to no new one", async (t) => {
  const { count, pass, tab, away, running } = setup(t);
  const p = await running();
  away("a");
  away("b");
  await pass(SHOW_AFTER_MS);
  const before = count.changes;
  p.say("open", { kind: "item", id: "i-1" });
  p.say("open", { kind: "item", id: "i-1" });
  await settle();
  assert.deepEqual(p.orders(), ["show", "front"], "a double click is one");
  assert.equal(count.changes, before + 1, "a tab already in sight is told to ask");
  assert.equal(away("b").open, null, "a hidden tab is not given it");
  assert.deepEqual(tab("a").open, { kind: "item", id: "i-1" });
  assert.equal(tab("b").open, null, "nor is a second one");
  await pass(NEW_TAB_AFTER_MS * 2);
  assert.ok(!p.orders().includes("tab"));
});

test("with no office tab in sight, or one where words would be lost, a click opens a new tab instead", async (t) => {
  const { pass, tab, away, running } = setup(t);
  const p = await running();
  away("a");
  p.say("open", { kind: "comment", id: "pc-1" });
  await settle();
  assert.equal(tab("a", { viewing: false, takes: [] }).open, null, "it is being written in");
  await pass(NEW_TAB_AFTER_MS);
  assert.deepEqual(p.told.at(-1), { do: "tab", url: "http://localhost:4999/#/world?comment=pc-1" });
  assert.equal(tab("a").open, null, "it went to the new tab, so no other opens it as well");
  tab("a", { gone: true });
  p.say("open", { kind: "office", id: "" });
  await settle();
  assert.deepEqual(p.told.at(-1), { do: "tab", url: "http://localhost:4999/#/world" }, "with no office tab at all there is nothing to wait for");
});

test("every click leads into the 3D office, and a page gives up nothing the founder is writing", () => {
  for (const kind of MINI_KINDS) assert.match(miniHash({ kind, id: "x&y" }), /^#\/world/);
  assert.equal(miniHash({ kind: "item", id: "x&y" }), "#/world?item=x%26y");
  const all = (kinds: MiniKind[]) => [...kinds].sort();
  assert.deepEqual(all(takes(false, false, false)), all([...MINI_KINDS]));
  assert.deepEqual(takes(false, true, false), [], "the inbox does not change under unsent words");
  assert.deepEqual(takes(false, false, true), [], "nor under unsent images");
  assert.deepEqual(all(takes(true, true, false)), ["comment", "item", "office"], "in the office a card opens over them; another panel would take their place");
  assert.deepEqual(takes(true, false, true), ["office"]);
});

test("its own x turns it off, and off is kept", async (t) => {
  const { mini, make, programs, pass, running } = setup(t);
  const p = await running();
  p.say("off");
  await settle();
  assert.equal(p.ended, true);
  assert.deepEqual(await mini.state(), { offered: true, on: false, state: "off" });
  assert.deepEqual(mini.report({ tab: "a", visible: true, viewing: true, takes: [], gone: false }), { on: false, open: null });
  make().start();
  await pass(60_000);
  assert.equal(programs.length, 1, "a restart does not bring it back");
});

test("a program that keeps ending is started again twice and then left down, with the reason, until the founder tries again", async (t) => {
  const { mini, programs, log, pass, running } = setup(t);
  await running();
  for (let i = 0; i < 3; i++) {
    programs.at(-1)!.stderr.write("it broke\n");
    await settle();
    programs.at(-1)!.exit(5);
    await pass(60_000);
  }
  assert.equal(programs.length, 3);
  await pass(60 * 60_000);
  assert.equal(programs.length, 3);
  assert.deepEqual(await mini.state(), { offered: true, on: true, state: "failed", problem: "The small window keeps closing by itself" });
  assert.match(log[0]!, /ended by itself \(code 5\): it broke/);
  await mini.set(true);
  await settle();
  assert.equal(programs.length, 4);
});

test("a compile that fails is said and not tried again by itself; off and on during one compile makes one program", async (t) => {
  let builds = 0;
  const failing = setup(t, { build: async () => { builds++; throw new Error("no such module 'WebKit'"); } });
  await failing.mini.set(true);
  await failing.pass(60 * 60_000);
  assert.deepEqual(await failing.mini.state(), { offered: true, on: true, state: "failed", problem: "The small window could not be made: no such module 'WebKit'" });
  assert.equal(builds, 1);
  t.mock.timers.reset();

  let done!: (program: string) => void;
  let made = 0;
  const slow = setup(t, { build: () => { made++; return new Promise((r) => { done = r; }); } });
  await slow.mini.set(true);
  await settle();
  await slow.mini.set(false);
  await slow.mini.set(true);
  await settle();
  done("/nowhere/small-window");
  await settle();
  assert.deepEqual([made, slow.programs.length], [1, 1]);
});

test("a page that is never drawn is said, and its program does not stay; trying again starts a new one", async (t) => {
  const { mini, programs, pass } = setup(t);
  await mini.set(true);
  await pass(READY_MS - 1);
  assert.equal((await mini.state()).state, "starting");
  await pass(1);
  assert.deepEqual(await mini.state(), { offered: true, on: true, state: "failed", problem: "The small window's page did not open" });
  assert.equal(programs[0]!.ended, true);
  await pass(60 * 60_000);
  assert.equal(programs.length, 1, "not again by itself");
  await mini.set(true);
  await settle();
  programs[1]!.say("ready");
  await pass(READY_MS * 2);
  assert.deepEqual(await mini.state(), { offered: true, on: true, state: "running" });
});

test("one that does not end when its pipe closes is stopped", async (t) => {
  const { mini, pass, running } = setup(t);
  const p = await running();
  p.stdin.removeAllListeners("end");
  await mini.set(false);
  await pass(1_999);
  assert.equal(p.killed, false);
  await pass(1);
  assert.equal(p.killed, true);
});

test("without a compiler, or in a scratch office, there is none of our own to offer", async (t) => {
  const none = setup(t, { compiler: async () => null });
  assert.deepEqual(await none.mini.set(true), { offered: false, on: false, state: "off" });
  t.mock.timers.reset();
  const scratch = setup(t, { mode: null, compiler: async () => assert.fail("a scratch office does not even look for one") });
  assert.deepEqual(await scratch.mini.set(true), { offered: false, on: false, state: "off" });
  assert.equal(none.programs.length + scratch.programs.length, 0);
});

const LAPTOP: Screen = { id: "laptop", main: true, x: 0, y: 80, w: 1500, h: 860 };
const DESK: Screen = { id: "desk", main: false, x: 1512, y: -200, w: 2560, h: 1400 };
const SIZE = { w: 300, h: 110 };

test("it stands where it was put on each screen, and never out of sight", () => {
  assert.deepEqual(placeFor([LAPTOP, DESK], NO_PLACES, SIZE), { x: 1176, y: 104 }, "first the main screen's lower right corner");
  let places = putDown([LAPTOP, DESK], NO_PLACES, { x: 100, y: 500, ...SIZE });
  places = putDown([LAPTOP, DESK], places, { x: 1450, y: 900, ...SIZE });
  assert.deepEqual(placeFor([LAPTOP, DESK], places, SIZE), { x: 1512, y: 900 }, "put down across the edge, it is wholly on the screen most of it was on");
  assert.deepEqual(placeFor([LAPTOP], places, SIZE), { x: 100, y: 500 }, "that screen gone, it is where it was on the other");
  assert.deepEqual(placeFor([LAPTOP, DESK], places, SIZE), { x: 1512, y: 900 }, "and it goes back with it");
  const low = putDown([DESK], NO_PLACES, { x: 9_000, y: -9_000, ...SIZE });
  assert.deepEqual(placeFor([DESK], low, SIZE), { x: 1512 + 2560 - 300, y: -200 });
  assert.deepEqual(placeFor([{ ...DESK, w: 800, h: 600 }], low, SIZE), { x: 1512 + 500, y: -200 }, "a smaller resolution brings it in");
  assert.equal(placeFor([], places, SIZE), null);
});

test("a drag is kept over a restart", async (t) => {
  const { mini, make, programs, running } = setup(t);
  const p = await running();
  p.say("screens", { screens: [LAPTOP] });
  p.say("moved", { x: 200, y: 300 });
  await settle();
  assert.deepEqual(p.told.at(-1), { do: "place", x: 200, y: 300 });
  mini.stop();
  const next = make();
  t.after(async () => { next.stop(); await settle(); });
  next.start();
  await settle();
  programs[1]!.say("screens", { screens: [LAPTOP] });
  await settle();
  assert.deepEqual(programs[1]!.told, [{ do: "place", x: 200, y: 300 }]);
});

test("only the office's own page turns it on or says where the founder is, and the window's page may only read what it shows", async (t) => {
  const { dir, inbox, db } = tempOffice(t);
  mkdirSync(join(dir, "mini"));
  writeFileSync(join(dir, "mini", "panel.html"), "<!doctype html>");
  const mini = new MiniWindow({ db, dir, url: "http://localhost:1", mode: "offscreen", changed: () => {}, log: () => {}, compiler: async () => "/a/compiler", build: async () => "/x",
    run: (_p, args) => new Program(args) as unknown as ChildProcess });
  const { server, port } = await listenMade((p) => createInboxServer(inbox, null, { port: p, staticDir: dir, miniWindow: mini }));
  t.after(async () => { mini.stop(); await closeServer(server); });
  const url = `http://localhost:${port}`;
  const post = (path: string, body: object, origin?: string) => fetch(url + path, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
  const tab: MiniTab = { tab: "a", visible: true, viewing: true, takes: ["office"], gone: false };
  for (const origin of [undefined, "http://localhost:3000"]) {
    assert.equal((await post("/api/mini-window", { on: true }, origin)).status, 403);
    assert.equal((await post("/api/mini-window/tab", tab, origin)).status, 403);
  }
  assert.equal((await mini.state()).on, false);
  assert.equal((await post("/api/mini-window/tab", { ...tab, takes: ["everything"] }, url)).status, 400);
  assert.equal(((await (await post("/api/mini-window", { on: true }, url)).json()) as { on: boolean }).on, true);
  assert.deepEqual(await (await post("/api/mini-window/tab", tab, url)).json(), { on: true, open: null });

  for (const path of ["/mini/panel", "/mini/panel.html"]) {
    const policy = (await fetch(url + path)).headers.get("content-security-policy") ?? "";
    assert.match(policy, /default-src 'none'/);
    const reads = /connect-src ([^;]*)/.exec(policy)![1]!.split(" ");
    assert.deepEqual(reads, ["/api/state", "/api/permissions", "/api/page-comments", "/api/events"].map((p) => url + p));
  }
});
