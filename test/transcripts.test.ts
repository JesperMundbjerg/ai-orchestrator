import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openDatabase } from "../src/server/db.ts";
import { encodeClaudeProjectDir, TICK_MS, Transcripts } from "../src/server/records/transcripts.ts";
import { tempDir } from "./helpers.ts";

// The office's own byte copy of Claude transcripts (records/transcripts.ts). Every transcript here is a fake file in a
// temporary HOME's `.claude/projects`; no test reads a real transcript.

const ID = "0b9c2f4e-6d1a-4c3b-9e8f-7a6b5c4d3e2f";
const OTHER = "1c8d3e5f-7a2b-4d4c-8f9a-6b5c4d3e2f1a";

function setup(t: TestContext, clock = { ms: Date.parse("2026-12-16T12:00:00Z") }) {
  const dir = tempDir(t, "transcripts");
  const projects = join(dir, "home/.claude/projects");
  const cwd = join(dir, "work/repo");
  mkdirSync(join(projects, encodeClaudeProjectDir(cwd)), { recursive: true });
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const logged: string[] = [];
  const store = new Transcripts({ db, dir: join(dir, "data/transcripts"), claudeProjects: projects, now: () => new Date(clock.ms), log: (l) => logged.push(l) });
  const source = (id = ID) => join(projects, encodeClaudeProjectDir(cwd), `${id}.jsonl`);
  return { dir, db, store, projects, cwd, source, clock, logged };
}

const bytes = (s: string) => Buffer.byteLength(s);
const line = (n: number) => `${JSON.stringify({ type: "user", uuid: `u${n}`, message: { content: `turn ${n} ✓` } })}\n`;

test("a copy is the client's file byte for byte, and grows only by what the client appended", async (t) => {
  const { store, cwd, source } = setup(t);
  writeFileSync(source(), line(1) + line(2));
  store.seen({ harness: "claude", sessionId: ID, cwd, source: source() });
  assert.deepEqual(await store.copy("claude", ID), { kind: "copied", bytes: statSync(source()).size });
  const copy = store.copyPath("claude", ID);
  assert.deepEqual(readFileSync(copy), readFileSync(source()));

  // A line still being written is copied as it stands and finished by the next pass.
  appendFileSync(source(), line(3).slice(0, 10));
  await store.copy("claude", ID);
  appendFileSync(source(), line(3).slice(10) + line(4));
  await store.copy("claude", ID);
  assert.deepEqual(readFileSync(copy), readFileSync(source()));
  assert.equal(store.get("claude", ID)?.bytes, statSync(source()).size);
  assert.equal(store.get("claude", ID)?.state, "copied");

  // Kept like the office's database: a private folder, a private file.
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.equal(statSync(join(store.dir, "claude")).mode & 0o777, 0o700);
  const sidecar = await store.sidecar("claude", ID);
  assert.deepEqual(sidecar.map((r) => r.kind), ["source"], "the sidecar says where the copy is taken from, once");
});

test("a client file that no longer extends the copy is never spliced in or truncated: that copy is kept and a new one started", async (t) => {
  const { store, cwd, source, logged } = setup(t);
  writeFileSync(source(), line(1) + line(2));
  store.seen({ harness: "claude", sessionId: ID, cwd, source: source() });
  await store.copy("claude", ID);
  const first = store.copyPath("claude", ID);
  const before = readFileSync(first);

  writeFileSync(source(), line(7) + line(8) + line(9)); // rewritten, longer
  const rewritten = await store.copy("claude", ID);
  assert.deepEqual(rewritten, { kind: "rewritten", bytes: bytes(line(7) + line(8) + line(9)), generation: 2, previous: before.length });
  assert.deepEqual(readFileSync(first), before, "the first copy is kept as it was");
  const second = store.copyPath("claude", ID);
  assert.notEqual(second, first);
  assert.deepEqual(readFileSync(second), readFileSync(source()), "the new copy is the file as it is now");
  assert.equal(statSync(second).mode & 0o777, 0o600);
  assert.deepEqual([store.get("claude", ID)?.state, store.get("claude", ID)?.generation, store.get("claude", ID)?.path], ["copied", 2, second]);

  appendFileSync(source(), line(10));
  assert.equal((await store.copy("claude", ID)).kind, "copied", "the new copy grows by appends as before");
  assert.deepEqual(readFileSync(second), readFileSync(source()));

  writeFileSync(source(), line(1)); // shorter than the copy
  assert.equal((await store.copy("claude", ID)).kind, "rewritten");
  assert.deepEqual(readFileSync(first), before);
  assert.deepEqual(readFileSync(second), Buffer.from(line(7) + line(8) + line(9) + line(10)), "the second is kept whole too");
  assert.deepEqual(readFileSync(store.copyPath("claude", ID, 3)), Buffer.from(line(1)));
  assert.equal((await store.copy("claude", ID)).kind, "copied", "nothing new: no further copy");
  assert.equal(store.get("claude", ID)?.generation, 3);

  await store.flushed();
  const diverged = (await store.sidecar("claude", ID)).filter((r) => r.kind === "diverged");
  assert.deepEqual(diverged.map((r) => r.kind === "diverged" && [r.bytes, r.generation]), [[before.length, 2], [bytes(line(7) + line(8) + line(9) + line(10)), 3]], "said once per rewrite");
  assert.equal(logged.length, 2);

  await store.purge("claude", ID);
  for (const n of [1, 2, 3]) assert.ok(!existsSync(store.copyPath("claude", ID, n)), "purge takes every copy");
});

test("nothing but an explicit purge deletes a copy, and a purged session is not copied again", async (t) => {
  const { store, cwd, source, clock } = setup(t);
  writeFileSync(source(), line(1));
  store.seen({ harness: "claude", sessionId: ID, cwd });
  await store.copy("claude", ID);
  const copy = store.copyPath("claude", ID);

  // Claude's clean-up deletes its file: every pass and sweep afterwards keeps the copy.
  rmSync(source());
  assert.deepEqual(await store.copy("claude", ID), { kind: "no-source" });
  clock.ms += TICK_MS;
  await store.sweep(() => ({ live: [], others: [{ harness: "claude", sessionId: ID, cwd }] }));
  await store.copyAll();
  assert.equal(readFileSync(copy, "utf8"), line(1));
  assert.equal(store.get("claude", ID)?.state, "copied");

  writeFileSync(source(), line(1) + line(2));
  assert.equal(await store.purge("claude", ID), true);
  assert.equal(existsSync(copy), false);
  assert.equal(existsSync(store.sidecarPath("claude", ID)), false);
  await store.copy("claude", ID);
  store.seen({ harness: "claude", sessionId: ID, cwd, source: source() });
  await store.copyAll();
  assert.equal(existsSync(copy), false);
  assert.equal(store.get("claude", ID)?.state, "purged");
});

test("a purge waits for the sidecar line of a pass still under way, and that line does not bring the sidecar back", async (t) => {
  const { store, cwd, source } = setup(t);
  writeFileSync(source(), line(1) + line(2));
  store.seen({ harness: "claude", sessionId: ID, cwd, source: source() });
  await store.copy("claude", ID);

  // The rewritten file's "diverged" line is held just before it is written, while the purge is asked for.
  const stamp = store.stamp.bind(store);
  let arrive!: () => void, release!: () => void;
  const reached = new Promise<void>((r) => { arrive = r; }), held = new Promise<void>((r) => { release = r; });
  let written: Promise<void> = Promise.resolve();
  store.stamp = (...args) => {
    arrive();
    written = held.then(() => stamp(...args));
    return written;
  };
  writeFileSync(source(), line(3));
  const copied = store.copy("claude", ID);
  await reached;
  const flushed = store.flushed().then(() => "flushed");
  const purged = store.purge("claude", ID).then(() => "purged");
  assert.equal(await Promise.race([flushed, purged, delay(200, "both wait")]), "both wait", "the line is known from the moment its pass started");
  release();
  await Promise.all([copied, written, flushed, purged]);
  await store.flushed();
  assert.equal(existsSync(store.sidecarPath("claude", ID)), false);
  for (const n of [1, 2]) assert.equal(existsSync(store.copyPath("claude", ID, n)), false);
  assert.equal(store.get("claude", ID)?.state, "purged");
});

test("lines and passes asked for around a purge leave nothing on disk, and the purge counts what was already asked for", async (t) => {
  const { store, cwd, source } = setup(t);
  writeFileSync(source(), line(1));
  store.seen({ harness: "claude", sessionId: ID, cwd, source: source() });
  await store.copy("claude", ID);
  const record = { kind: "diverged", at: "2026-12-16T12:00:00.000Z", bytes: 1, available: 2 } as const;
  const before = bytes(line(1)) + statSync(store.sidecarPath("claude", ID)).size;

  const early = store.stamp("claude", ID, record);
  const purge = store.purgeHoldings({ all: true });
  const late = store.stamp("claude", ID, record);
  const again = store.copy("claude", ID);
  // The late line lands before the purge takes its turn (deleted and counted with the rest) or after it (never written).
  const { purged, bytes: freed } = await purge;
  const one = bytes(`${JSON.stringify(record)}\n`);
  assert.equal(purged, 1);
  assert.ok(freed === before + one || freed === before + 2 * one, `${freed} bytes freed, of ${before} and ${one} a line`);
  await Promise.all([early, late, again]);
  await store.stamp("claude", ID, record);
  assert.equal(existsSync(store.sidecarPath("claude", ID)), false);
  assert.equal(existsSync(store.copyPath("claude", ID)), false);
  assert.equal(store.get("claude", ID)?.state, "purged");
});

test("the client's file is found by its working folder, else in any project folder; a hook cannot point the copy elsewhere", async (t) => {
  const { dir, store, projects, cwd, source } = setup(t);
  writeFileSync(source(), line(1));
  const elsewhere = join(dir, "secret.jsonl");
  writeFileSync(elsewhere, "not a transcript\n");
  store.seen({ harness: "claude", sessionId: ID, cwd, source: elsewhere });
  await store.copy("claude", ID);
  assert.equal(readFileSync(store.copyPath("claude", ID), "utf8"), line(1), "the cwd's own folder, never the file the hook named");

  // A session whose working folder moved: found by walking the project folders.
  mkdirSync(join(projects, "-somewhere-else"), { recursive: true });
  writeFileSync(join(projects, "-somewhere-else", `${OTHER}.jsonl`), line(5));
  store.seen({ harness: "claude", sessionId: OTHER, cwd });
  await store.copy("claude", OTHER);
  assert.equal(readFileSync(store.copyPath("claude", OTHER), "utf8"), line(5));

  // Only a session id is a file name: anything else is ignored, never a path.
  store.seen({ harness: "claude", sessionId: "../../etc/passwd", cwd });
  assert.deepEqual(await store.copy("claude", "../../etc/passwd"), { kind: "no-source" });
  assert.equal(store.list().length, 2);
  // Codex and Pi are not copied yet.
  store.seen({ harness: "codex", sessionId: OTHER, cwd });
  assert.equal(store.list().length, 2);
});

test("the sweep copies a herdr session when it leaves, and every known session on the tick", async (t) => {
  const { store, cwd, source, clock } = setup(t);
  writeFileSync(source(ID), line(1));
  writeFileSync(source(OTHER), line(2));
  const live = [{ harness: "claude" as const, sessionId: ID, cwd }];
  const desktop = [{ harness: "claude" as const, sessionId: OTHER, cwd }];

  await store.sweep(() => ({ live, others: desktop })); // the first sweep is a tick: both copied
  assert.equal(store.get("claude", ID)?.bytes, bytes(line(1)));
  assert.equal(store.get("claude", OTHER)?.bytes, bytes(line(2)));

  appendFileSync(source(ID), line(3));
  appendFileSync(source(OTHER), line(4));
  clock.ms += 60_000;
  await store.sweep(() => ({ live, others: desktop })); // still live, no tick: nothing copied
  assert.equal(store.get("claude", ID)?.bytes, bytes(line(1)));

  await store.sweep(() => ({ live: [], others: desktop })); // the pane's session ended: copied at once
  assert.equal(store.get("claude", ID)?.bytes, bytes(line(1) + line(3)));
  assert.equal(store.get("claude", OTHER)?.bytes, bytes(line(2)), "the others wait for the tick");

  clock.ms += TICK_MS;
  await store.sweep(() => ({ live: [], others: desktop }));
  assert.equal(store.get("claude", OTHER)?.bytes, bytes(line(2) + line(4)));
});

test("passes on one session never append the same bytes twice", async (t) => {
  const { store, cwd, source } = setup(t);
  writeFileSync(source(), Array.from({ length: 2000 }, (_, i) => line(i)).join(""));
  store.seen({ harness: "claude", sessionId: ID, cwd });
  await Promise.all([store.copy("claude", ID), store.copy("claude", ID), store.copy("claude", ID)]);
  assert.deepEqual(readFileSync(store.copyPath("claude", ID)), readFileSync(source()));
});

test("the office's holdings count every generation and the sidecar, name no raw id, and a purge of all takes every copy", async (t) => {
  const { store, cwd, source } = setup(t);
  writeFileSync(source(), line(1) + line(2));
  store.seen({ harness: "claude", sessionId: ID, cwd, source: source() });
  await store.copy("claude", ID);
  writeFileSync(source(), line(3)); // rewritten: a second generation
  await store.copy("claude", ID);
  await store.flushed();
  const onDisk = [1, 2].reduce((n, g) => n + statSync(store.copyPath("claude", ID, g)).size, statSync(store.sidecarPath("claude", ID)).size);

  const held = await store.holdings();
  assert.equal(held.count, 1);
  assert.deepEqual([held.sessions[0]!.generations, held.sessions[0]!.bytes, held.bytes], [2, onDisk, onDisk]);
  assert.ok(!JSON.stringify(held).includes(ID), "named by its hash only");

  assert.deepEqual(await store.purgeHoldings({ all: true }), { purged: 1, bytes: onDisk });
  for (const g of [1, 2]) assert.ok(!existsSync(store.copyPath("claude", ID, g)));
  assert.ok(!existsSync(store.sidecarPath("claude", ID)));
  assert.deepEqual(await store.holdings(), { count: 0, bytes: 0, sessions: [] });
  assert.deepEqual(await store.purgeHoldings({ all: true }), { purged: 0, bytes: 0 }, "nothing left: all purges nothing, without an error");
});
