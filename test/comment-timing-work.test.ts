// When work on a page comment starts (founder instruction tle1d89f9): the team's first working mark in each round, which
// splits comment → fixed into waiting and working. DESIGN "Comment timing keeps the first sighting of a fix on dev".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { commentWorkStart, MIGRATIONS } from "../src/server/schema/migrations.ts";
import { commentTiming, readCommentRounds, stageTimes } from "../src/server/metrics/comments.ts";
import { metric, reportIds, type MetricInput } from "../src/server/metrics/registry.ts";
import { commentLine } from "../src/cli/metrics.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { tempDir } from "./helpers.ts";

const MIN = 60_000;
const START = Date.parse("2026-11-01T10:00:00Z");
const iso = (min: number) => new Date(START + min * MIN).toISOString();
/** The migration this feature added: 70, unless landing renumbered it. */
const WORK = MIGRATIONS.indexOf(commentWorkStart);

/** A team in no repository (fixed at once), a clock the test moves, and what the team was told and the pages heard. */
function setup(t: TestContext, db = openDatabase(":memory:")) {
  const agents = [{ id: "a1", teamId: "t1", role: "lead", cwd: null, name: "Lead", status: "idle" }];
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents } as unknown as WorldState;
  let clock = START, told = 0, heard = 0;
  const comments = new PageComments(db, {
    state: () => state,
    instruct: () => { told++; return { id: "m1" } as Message; },
    message: () => ({ id: "m1", deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
    resolve: () => agents[0] as never,
  }, join(tempDir(t, "comment-work"), "page-comments.json"), () => new Date(clock), { landingPollMs: 0 });
  comments.listeners.add(() => { heard++; });
  const file = () => { const id = comments.enqueue("t1", { text: "The label is wrong.", page: { url: "http://localhost:5173/orbits" } }).id; comments.sync(); return id; };
  const starts = (id: string) => db.prepare("SELECT round, work_at FROM page_comment_timing WHERE comment_id = ? ORDER BY round").all(id).map((r) => [r.round, r.work_at]);
  const session = { harness: "claude", sessionId: "s1" } as never;
  return { db, comments, file, starts, session, at: (min: number) => { clock = START + min * MIN; }, effects: (id: string) => ({ told, heard, thread: { ...comments.thread(id), tries: [] } }) };
}

const rounds = (db: DatabaseSync) => readCommentRounds(db, START - MIN, START + 1000 * MIN, new Map([["t1", "cosmo"]]));
const parts = (r: ReturnType<typeof rounds>[number], asOf: number) => {
  const s = stageTimes(r, START + asOf * MIN);
  return [s.fixed, s.waiting, s.working].map((v) => (v === null || v === "unknown" ? v : `${v.ms / MIN}${v.open ? " open" : ""}`));
};

test("each round keeps its first working mark, also when the comment sent back is working already", (t) => {
  const { db, comments, file, starts, at, effects } = setup(t);
  const id = file();
  at(4);
  comments.setStatus(id, { status: "working" });
  at(6);
  comments.setStatus(id, { status: "working" });
  comments.setStatus(id, { status: "working", note: "Nearly there" });
  assert.deepEqual(starts(id), [[1, iso(4)]], "later marks never move it");
  at(10);
  comments.setStatus(id, { status: "fixed", note: "Relabelled" });
  at(20);
  comments.verify(id, { verdict: "still-wrong", note: "Still overlaps." });
  comments.reply(id, { text: "Look at the axis too." });
  assert.deepEqual(starts(id), [[1, iso(4)]], "the founder's verdict and reply are no start");

  at(27);
  const before = effects(id);
  comments.setStatus(id, { status: "working" });
  assert.deepEqual(effects(id), before, "no entry, no event, no message, nothing on the comment but its times");
  at(28);
  comments.setStatus(id, { status: "working" });
  assert.deepEqual(starts(id), [[1, iso(4)], [2, iso(27)]]);
  at(40);
  comments.setStatus(id, { status: "fixed", note: "Moved it" });

  // A third round, fixed with no mark: unknown, never 0 and never the time it was sent back.
  at(50);
  comments.verify(id, { verdict: "still-wrong", note: "The axis is gone." });
  at(58);
  comments.setStatus(id, { status: "fixed", note: "Axis back" });

  const [one, two, three] = rounds(db);
  assert.deepEqual(parts(one!, 60), ["10", "4", "6"]);
  assert.deepEqual(parts(two!, 60), ["20", "7", "13"]);
  assert.deepEqual(parts(three!, 60), ["8", "unknown", "unknown"]);
});

test("the founder's answer is no start, and setting a fix back keeps the round's first start or its lack of one", (t) => {
  const { db, comments, file, starts, session, at } = setup(t);
  const marked = file(), unmarked = file(), asked = file();
  at(3);
  comments.setStatus(marked, { status: "working" });
  comments.ask(asked, { question: "What: in km or in Earth radii? Why: it says nothing. Gain: comparable. Architecture: no change." });
  at(5);
  comments.answer(asked, { text: "In km" });
  assert.deepEqual(starts(asked), []);
  at(9);
  for (const id of [marked, unmarked]) comments.setStatus(id, { status: "fixed", note: "Relabelled" });
  at(12);
  for (const id of [marked, unmarked]) comments.setStatus(id, { status: "working", note: "It broke again", session });
  at(13);
  for (const id of [marked, unmarked]) comments.setStatus(id, { status: "working" });
  assert.deepEqual(starts(marked), [[1, iso(3)]]);
  assert.deepEqual(starts(unmarked), [], "its work began before the fix, at a time nobody marked");
  at(19);
  comments.setStatus(marked, { status: "fixed", note: "Really" });
  const by = new Map(rounds(db).map((r) => [r.commentId, r]));
  assert.deepEqual(parts(by.get(marked)!, 60), ["19", "3", "16"]);
  assert.deepEqual(parts(by.get(unmarked)!, 60), ["9", "unknown", "unknown"]);
});

test("an open round counts at its age in the part it reached, and ids and the printed line show both parts", (t) => {
  const { db, comments, file, at } = setup(t);
  const done = file(), started = file(), waiting = file(), bare = file();
  at(8);
  for (const id of [done, started]) comments.setStatus(id, { status: "working" });
  at(20);
  for (const id of [done, bare]) comments.setStatus(id, { status: "fixed", note: "Relabelled" });
  const all = rounds(db);
  const by = new Map(all.map((r) => [r.commentId, r]));
  assert.deepEqual(parts(by.get(started)!, 60), ["60 open", "8", "52 open"]);
  assert.deepEqual(parts(by.get(waiting)!, 60), ["60 open", "60 open", null]);
  assert.deepEqual(parts(by.get(started)!, 5), ["5 open", "5 open", null], "as of before its mark");

  const input = { from: START - MIN, to: START + 1000 * MIN, commentRounds: all, asOf: START + 60 * MIN } as unknown as MetricInput;
  const value = (id: string) => metric(id)!.compute(input);
  assert.deepEqual(value("comment-min:waiting@cosmo"), { value: 8, n: 3, unknown: 1 });
  assert.deepEqual(value("comment-p90-min:waiting@all"), { value: 60, n: 3, unknown: 1 });
  assert.deepEqual(value("comment-min:working@cosmo"), { value: 32, n: 2, unknown: 1 });
  assert.deepEqual(value("comment-max-min:working@cosmo"), { value: 52, n: 2, unknown: 1 });
  for (const id of ["comment-min:waiting@cosmo", "comment-min:working@cosmo"]) assert.ok(reportIds("cosmo", []).includes(id));
  assert.match(commentLine(commentTiming(all, START + 60 * MIN)), /; fixed 40 min \[waiting 8 min \(1 unknown\) · working 32 min \(1 unknown\)\] · on dev /);
});

test("the migration keeps every row, guesses no start, and running it twice changes nothing", (t) => {
  const file = join(tempDir(t, "comment-work-upgrade"), "before.sqlite");
  const old = new DatabaseSync(file);
  old.exec("PRAGMA foreign_keys = ON");
  for (let next = 1; next <= WORK; next++) { MIGRATIONS[next - 1]!(old); old.exec(`PRAGMA user_version = ${next}`); }
  const comment = old.prepare("INSERT INTO page_comments (id, team_id, text, page, status, fingerprint, created_at, updated_at) VALUES (?, 't1', 'x', '{}', ?, 'f', ?, ?)");
  for (const [id, status] of [["pc-000000000a", "working"], ["pc-000000000b", "delivered"], ["pc-000000000c", "fixed"]] as const) comment.run(id, status, iso(0), iso(0));
  old.exec(`INSERT INTO page_comment_entries (comment_id, n, kind, from_side, text, at) VALUES ('pc-000000000c', 1, 'fix', 'team', 'done', '${iso(9)}');
    INSERT INTO page_comment_timing (comment_id, round, on_dev_at, seen_at, seen_how) VALUES ('pc-000000000c', 1, '${iso(10)}', '${iso(11)}', 'page')`);
  const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => String(r.name));
  const dump = (db: DatabaseSync) => Object.fromEntries(tables.map((n) => [n, db.prepare(`SELECT * FROM "${n}"`).all().map((r) => ({ ...r }))]));
  const before = dump(old);
  old.close();

  const db = openDatabase(file);
  t.after(() => db.close());
  const after = dump(db);
  assert.deepEqual(after.page_comment_timing, before.page_comment_timing!.map((r) => ({ ...r, work_at: null, work_agent: null })));
  assert.equal(after.office_settings!.length, 1, "only when marks began to be kept");
  assert.deepEqual(after.page_comment_entries, before.page_comment_entries!.map((r) => ({ ...r, moved: null })), "a later migration's column, empty on what was there");
  const rest = { page_comment_timing: 0, page_comment_entries: 0, office_settings: 0 };
  assert.deepEqual({ ...after, ...rest }, { ...before, ...rest });
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
  commentWorkStart(db);
  assert.deepEqual(dump(db), after);

  // A round begun before is unknown, open or not, and a mark given now does not say when its work began.
  const { comments } = setup(t, db);
  comments.setStatus("pc-000000000a", { status: "working" });
  for (const r of rounds(db)) assert.deepEqual(parts(r, 60).slice(1), ["unknown", "unknown"], r.commentId);
});
