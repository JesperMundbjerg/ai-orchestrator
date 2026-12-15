// Migration 33: every existing page comment gets a thread synthesized from its row and its still-wrong attempts, so old
// pins open as conversations too, and every field a screen reads stays exactly what it was. The attempts table is gone.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { MIGRATIONS } from "../src/server/schema/migrations.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { awaitingFounder } from "../src/shared/awaiting.ts";
import type { PageComment } from "../src/shared/pagecomments.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { tempDir } from "./helpers.ts";

const T = (min: number) => new Date(Date.parse("2026-11-01T10:00:00Z") + min * 60_000).toISOString();

type Old = Record<string, string | number | null>;
/** One comment in each state the office could have stored before threads, as its row (and attempts) held it. */
const OLD: Array<{ row: Old; attempts?: Old[] }> = [
  { row: { id: "pc-00000000a1", status: "held", group_id: "pg-00000000g1" } },
  { row: { id: "pc-00000000a2", status: "queued", note: "nobody on the team yet" } },
  { row: { id: "pc-00000000a3", status: "delivered", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-00000000a4", status: "working", by_name: "Ada", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-00000000a5", status: "working", note: "Halfway there", by_name: "Ada", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-00000000a6", status: "working", note: "Moved it", commit_sha: "a".repeat(40), by_name: "Ada", landing_commit: "a".repeat(40), landing_branch: "dev", landing_repo: "/repo", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-00000000a7", status: "asked", question: "Which label?", by_name: "Bo", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-00000000a8", status: "working", question: "Which label?", answer: "The moon's.", by_name: "Bo", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-00000000a9", status: "fixed", note: "Relabelled", commit_sha: "abc1234", fixed_url: "http://localhost:3000/en/orbits/2#l", fixed_at: T(30), by_name: "Ada", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-0000000a10", status: "fixed", note: "Relabelled", commit_sha: "abc1234", fixed_at: T(30), verification: "verified", verified_at: T(40), by_name: "Ada", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-0000000a11", status: "fixed", note: "First go", commit_sha: "abc1234", fixed_at: T(30), verification: "still-wrong", verified_at: T(40), by_name: "Ada", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-0000000a12", status: "working", follows_up: "pc-0000000a11", client_id: "still-wrong:pc-0000000a11", text: "Still overlaps", message_id: "m2", attempts: 1 } },
  { row: { id: "pc-0000000a13", status: "declined", note: "Out of scope", by_name: "Ada", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-0000000a14", status: "answered", note: "It keeps missing the Earth.", by_name: "Ada", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-0000000a15", status: "withdrawn", note: "withdrawn before it reached the team" } },
  { row: { id: "pc-0000000a16", status: "withdrawn", note: "Not a bug after all", message_id: "m1", attempts: 1 } },
  { row: { id: "pc-0000000a17", status: "failed", note: "not delivered", message_id: "m1", attempts: 3 } },
  {
    row: { id: "pc-0000000a18", status: "working", by_name: null, message_id: "m1", attempts: 1 },
    attempts: [
      { n: 1, commit_sha: "aaa1111", note: "First fix", url: "http://localhost:3000/en/orbits/2#a", fixed_at: T(20), by_name: "Ada", verdict_note: "Still overlaps", judged_at: T(25) },
      { n: 2, commit_sha: null, note: "An answer", url: null, fixed_at: null, by_name: "Bo", verdict_note: null, judged_at: T(35) },
    ],
  },
  {
    row: { id: "pc-0000000a19", status: "asked", question: "Phones or tablets?", by_name: "Bo", released_at: T(50), release_note: "ship it", message_id: "m1", attempts: 1 },
    attempts: [{ n: 1, commit_sha: "bbb2222", note: "Fix", url: null, fixed_at: T(20), by_name: "Ada", verdict_note: "No", judged_at: T(25) }],
  },
];

/** A database as migration 32 left it, holding OLD. */
function before(t: TestContext): string {
  const file = join(tempDir(t, "thread-migration"), "inbox.sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON");
  for (let next = 1; next <= 32; next++) {
    db.exec("BEGIN IMMEDIATE");
    MIGRATIONS[next - 1]!(db);
    db.exec(`PRAGMA user_version = ${next}; COMMIT;`);
  }
  OLD.forEach(({ row, attempts }, i) => {
    const r: Old = {
      team_id: "t1", text: `Comment ${i + 1}`, page: JSON.stringify({ url: `http://localhost:3000/en/orbits/${i}` }), origin: "http://localhost:3000",
      open_url: "http://localhost:3000/en/orbits/2", images: i % 2 ? JSON.stringify([`up-${i}`]) : null, meta: JSON.stringify({ at: "a.b.1", pin: { screen: { x: 0.5, y: 0.5 }, world: null } }),
      fingerprint: `f${i}`, created_at: T(i), updated_at: T(60 + i), attempts: 0, revision: i % 3, kind: i % 2 ? "bug" : null, ...row,
    };
    const keys = Object.keys(r);
    db.prepare(`INSERT INTO page_comments (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => r[k] ?? null));
    for (const a of attempts ?? []) {
      db.prepare(`INSERT INTO page_comment_attempts (comment_id, n, commit_sha, note, url, fixed_at, by_name, verdict, verdict_note, judged_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'still-wrong', ?, ?)`)
        .run(String(row.id), a.n!, a.commit_sha ?? null, a.note ?? null, a.url ?? null, a.fixed_at ?? null, a.by_name ?? null, a.verdict_note ?? null, String(a.judged_at));
    }
  });
  db.close();
  return file;
}

/** What the office showed of a stored comment before threads (its row and attempts, field by field). */
function oldView(db: DatabaseSync, id: string): Omit<PageComment, "state" | "entryCount" | "lastEntryAt" | "lastEntryFrom" | "fixedOn" | "awaitsAck"> {
  const r = db.prepare("SELECT * FROM page_comments WHERE id = ?").get(id) as Old;
  const o = (v: unknown) => (v == null ? null : String(v));
  const s = String(r.status) as PageComment["status"];
  return {
    id, teamId: String(r.team_id), teamName: "Cosmology", text: String(r.text), kind: o(r.kind), groupId: o(r.group_id), page: JSON.parse(String(r.page)), origin: o(r.origin),
    openUrl: o(r.fixed_url) ?? o(r.open_url), meta: r.meta ? JSON.parse(String(r.meta)) : null, images: r.images ? JSON.parse(String(r.images)) : [],
    status: s, note: o(r.note), commit: o(r.commit_sha), by: o(r.by_name), question: o(r.question), answer: o(r.answer), revision: Number(r.revision ?? 0),
    followsUp: o(r.follows_up),
    followUps: (db.prepare("SELECT id FROM page_comments WHERE follows_up = ? ORDER BY created_at, rowid").all(id) as Old[]).map((x) => String(x.id)),
    verification: o(r.verification) as PageComment["verification"], verifiedAt: o(r.verified_at),
    history: (db.prepare("SELECT * FROM page_comment_attempts WHERE comment_id = ? ORDER BY n").all(id) as Old[]).map((a) => ({
      commit: o(a.commit_sha), note: o(a.note), url: o(a.url), fixedAt: o(a.fixed_at), by: o(a.by_name), verdict: "still-wrong" as const, verdictNote: o(a.verdict_note), judgedAt: String(a.judged_at),
    })),
    releasedWithout: r.released_at ? { at: String(r.released_at), note: o(r.release_note) } : null,
    // Marker cards (proposed): a comment from before cards never offers options.
    choices: null,
    editable: s === "held" || (s === "queued" && !r.message_id), messageId: o(r.message_id), attempts: Number(r.attempts),
    landing: s === "working" && r.landing_commit ? { commit: String(r.landing_commit), branch: String(r.landing_branch) } : null,
    fixedAt: s === "fixed" ? o(r.fixed_at) : null, createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}

function open(t: TestContext, file: string) {
  const db = openDatabase(file);
  t.after(() => db.close());
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [] } as unknown as WorldState;
  const comments = new PageComments(db, { state: () => state, instruct: () => ({ id: "mx" }) as Message, message: (id) => ({ id, deliveries: [] }) as unknown as Message }, join(file, "..", "pc.json"), () => new Date(T(500)), { landingPollMs: 0 });
  return { db, comments };
}

test("every old comment keeps every field a screen reads, and the awaiting list is the same", (t) => {
  const file = before(t);
  const old = new DatabaseSync(file);
  const want = OLD.map(({ row }) => oldView(old, String(row.id)));
  old.close();
  const { comments } = open(t, file);
  for (const w of want) {
    const got = comments.get(w.id);
    // Fields added after threads (fixedOn, awaitsAck) are not part of what the old rows said.
    const { state: _s, entryCount: _n, lastEntryAt: _a, lastEntryFrom: _f, fixedOn: _o, awaitsAck: _k, ...rest } = got;
    assert.deepEqual(rest, w, w.id);
  }
  const awaitingThen = awaitingFounder(want.map((w) => ({ ...w, fixedOn: null, awaitsAck: null, state: "open" as const, entryCount: 0, lastEntryAt: "", lastEntryFrom: "founder" as const }))).map((e) => [e.comment.id, e.action, e.since]);
  assert.deepEqual(comments.awaiting().awaiting.map((e) => [e.comment.id, e.action, e.since]), awaitingThen);
  assert.ok(awaitingThen.length >= 3, "the fixture covers judge, waiting and answer");
});

test("each old state opens as a conversation in order, and the attempts table is gone", (t) => {
  const { db, comments } = open(t, before(t));
  const shape = (id: string) => comments.thread(id).entries.map((e) => `${e.from}:${e.kind}${e.verdict ? `:${e.verdict}` : ""}${e.text ? `=${e.text}` : ""}`);
  assert.deepEqual(shape("pc-00000000a1"), ["founder:comment=Comment 1"]);
  assert.deepEqual(shape("pc-00000000a2"), ["founder:comment=Comment 2"], "a delivery note is not conversation");
  assert.deepEqual(shape("pc-00000000a5"), ["founder:comment=Comment 5", "team:reply=Halfway there"]);
  assert.deepEqual(shape("pc-00000000a6"), ["founder:comment=Comment 6", "team:fix=Moved it"], "a fix waiting to land is a fix");
  assert.deepEqual(shape("pc-00000000a7"), ["founder:comment=Comment 7", "team:question=Which label?"]);
  assert.deepEqual(shape("pc-00000000a8"), ["founder:comment=Comment 8", "team:question=Which label?", "founder:answer=The moon's."]);
  assert.deepEqual(shape("pc-0000000a10"), ["founder:comment=Comment 10", "team:fix=Relabelled", "founder:verdict:verified"]);
  assert.deepEqual(shape("pc-0000000a11"), ["founder:comment=Comment 11", "team:fix=First go", "founder:verdict:still-wrong", "founder:follow-up=Still overlaps"]);
  assert.equal(comments.thread("pc-0000000a11").entries.at(-1)!.ref, "pc-0000000a12");
  assert.deepEqual(shape("pc-0000000a13"), ["founder:comment=Comment 13", "team:decline=Out of scope"]);
  assert.deepEqual(shape("pc-0000000a14"), ["founder:comment=Comment 14", "team:answer=It keeps missing the Earth."]);
  assert.deepEqual(shape("pc-0000000a15"), ["founder:comment=Comment 15", "founder:withdraw"], "the office's own note is not his words");
  assert.deepEqual(shape("pc-0000000a16"), ["founder:comment=Comment 16", "founder:withdraw=Not a bug after all"]);
  assert.deepEqual(shape("pc-0000000a18"), [
    "founder:comment=Comment 18", "team:fix=First fix", "founder:verdict:still-wrong=Still overlaps", "team:answer=An answer", "founder:verdict:still-wrong",
  ]);
  assert.deepEqual(shape("pc-0000000a19"), ["founder:comment=Comment 19", "team:fix=Fix", "founder:verdict:still-wrong=No", "team:question=Phones or tablets?"]);
  const fix = comments.thread("pc-00000000a9").entries[1]!;
  assert.deepEqual([fix.by, fix.commit, fix.url, fix.at], ["Ada", "abc1234", "http://localhost:3000/en/orbits/2#l", T(30)]);
  assert.deepEqual(comments.thread("pc-00000000a2").entries[0]!.images, ["up-1"]);
  assert.deepEqual(OLD.map(({ row }) => comments.get(String(row.id)).state), [
    "draft", "open", "open", "working", "working", "working", "asked", "working", "fixed", "done", "done", "working", "done", "done", "done", "done", "open", "still-wrong", "asked",
  ]);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'page_comment_attempts'").get(), undefined);
  assert.equal(comments.list({ path: ["/en/orbits/3"] }).comments.length, 1, "page_path was filled from each page url");
});

test("the migration re-run on a database that has it changes nothing", (t) => {
  const { db } = open(t, before(t));
  const entries = () => db.prepare("SELECT * FROM page_comment_entries ORDER BY comment_id, n").all();
  const was = entries();
  db.exec("BEGIN IMMEDIATE");
  MIGRATIONS[32]!(db);
  db.exec("COMMIT");
  assert.deepEqual(entries(), was);
});
