import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Usage, type UsageRoots } from "../src/server/usage.ts";

const NOW = new Date("2026-10-02T15:00:00Z");
const at = new Date(NOW.getTime() - 5 * 60_000).toISOString();

function setup(): { r: UsageRoots; dbFile: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "usage-offsets-"));
  const r = { claude: join(dir, "claude"), codex: join(dir, "codex"), pi: join(dir, "pi"), claudeJson: join(dir, "claude.json") };
  for (const d of [r.claude, r.codex, r.pi]) mkdirSync(d, { recursive: true });
  mkdirSync(join(r.claude, "-w-a"), { recursive: true });
  return { r, dbFile: join(dir, "inbox.sqlite"), file: join(r.claude, "-w-a", "s1.jsonl") };
}

/** One line of a Claude Code reply; a streamed reply repeats it per content block. */
const reply = (id: string, output: number) => JSON.stringify({ type: "assistant", cwd: "/w/a", timestamp: at, requestId: `r-${id}`, message: { id, usage: { input_tokens: 1, output_tokens: output } } }) + "\n";
const agent = [{ id: "x", harness: "claude" as const, cwd: "/w/a", sessionId: "s1", teamId: null }];

/** A run of the office: a Usage on the database file, as main.ts makes one, read to the end. */
function run(r: UsageRoots, dbFile: string): number | undefined {
  const db = openDatabase(dbFile);
  try {
    const u = new Usage(db, () => NOW, r);
    while (u.scan(64)) {}
    return u.view(agent, []).agents.x?.tokens;
  } finally {
    db.close();
  }
}

test("a restart goes on from each file's saved offset, keeping what was read before and a reply's repeated lines counted once", () => {
  const { r, dbFile, file } = setup();
  writeFileSync(file, reply("m1", 9) + reply("m2", 19));
  assert.equal(run(r, dbFile), 10 + 20);

  // Bytes already read are changed in place (same file, same size): only a rescan would see them.
  const fd = openSync(file, "r+");
  writeSync(fd, reply("m1", 1), 0);
  closeSync(fd);
  // m2's repeated line (its next content block) arrives after the restart, then a new reply.
  appendFileSync(file, reply("m2", 19) + reply("m3", 29));
  assert.equal(run(r, dbFile), 10 + 20 + 30, "the read part is not read again, and m2 is not counted twice");
});

test("a truncated file, and another file under the same name, are read again from the start", () => {
  const { r, dbFile, file } = setup();
  writeFileSync(file, reply("m1", 9) + reply("m2", 19) + reply("m3", 29));
  assert.equal(run(r, dbFile), 60);

  writeFileSync(file, reply("n1", 4)); // truncated in place: shorter than what was read
  assert.equal(run(r, dbFile), 5, "nothing of the old contents is kept");

  // Rotated: a new file renamed over the path, longer than what was read of the old one.
  const next = `${file}.next`;
  writeFileSync(next, reply("p1", 99) + reply("p2", 99));
  renameSync(next, file);
  assert.equal(run(r, dbFile), 200, "the new file is read from its start");
});

test("a file that leaves the week is forgotten, its row with it", () => {
  const { r, dbFile, file } = setup();
  writeFileSync(file, reply("m1", 9));
  assert.equal(run(r, dbFile), 10);
  const db = openDatabase(dbFile);
  try {
    assert.equal(Number(db.prepare("SELECT count(*) AS n FROM usage_files").get()!.n), 1);
    const later = new Usage(db, () => new Date(Date.now() + 9 * 86400_000), r);
    later.scan();
    assert.equal(Number(db.prepare("SELECT count(*) AS n FROM usage_files").get()!.n), 0);
  } finally {
    db.close();
  }
});

test("the background's async scan, a slice at a time, counts exactly what the sync scan counts", async () => {
  const { r, file } = setup();
  // A tool result longer than a slice, a line longer than the giant-line limit that mentions "usage", and replies around them.
  const big = JSON.stringify({ type: "user", cwd: "/w/a", timestamp: at, message: { content: "x".repeat(700 * 1024) } }) + "\n";
  const giant = JSON.stringify({ type: "assistant", timestamp: at, requestId: "g", message: { id: "g", usage: { input_tokens: 1000, output_tokens: 1000 }, content: "y".repeat(9 * 1024 * 1024) } }) + "\n";
  writeFileSync(file, reply("m1", 9) + big + reply("m2", 19) + giant + reply("m2", 19) + reply("m3", 29) + reply("m4", 39).slice(0, 40));

  const sync = new Usage(openDatabase(":memory:"), () => NOW, r);
  sync.scan();
  const background = new Usage(openDatabase(":memory:"), () => NOW, r);
  while (await background.scanAsync(300 * 1024)) {}
  assert.equal(sync.view(agent, []).agents.x?.tokens, 10 + 20 + 30, "the giant line is skipped and the unfinished one waits");
  assert.deepEqual(background.view(agent, []), sync.view(agent, []));
});
