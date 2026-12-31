// Where a page comment's time went, in one line on its conversation, and whether fixes come faster, in one line above the
// queue's list. DESIGN "The founder sees where a comment's time went".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Leases } from "../src/server/leases.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { paceText, tryText } from "../src/shared/pagecomments.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { tempDir } from "./helpers.ts";

const MIN = 60_000;
const START = Date.parse("2026-12-01T10:00:00Z");

/** A team in no repository (a fix is fixed at once), its comments and the capture lease, on one clock. */
function setup(t: TestContext) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const agents = [["Ada", "lead"], ["Bo", "member"]].map(([id, role]) => ({ id, name: id, teamId: "t1", role, cwd: "/repo", paneId: `p-${id}`, status: "idle" }));
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents } as unknown as WorldState;
  let clock = START;
  const now = () => new Date(clock);
  const comments = new PageComments(db, {
    state: () => state,
    instruct: () => ({ id: "m1" }) as Message,
    message: () => ({ id: "m1", deliveries: [{ state: "delivered", agentId: "Ada" }] }) as unknown as Message,
    resolve: (s) => agents.find((a) => a.id === s.sessionId) as never,
  }, join(tempDir(t, "comment-captures"), "page-comments.json"), now, { landingPollMs: 0 });
  const leases = new Leases(db, { state: () => state, notify: () => {}, presence: () => true, telemetry: null, repository: () => ({ common: "/", root: "/", top: "/" }) }, now);
  const place = { resource: "capture" as const, path: "/" };
  const who = (id: string) => agents.find((a) => a.id === id) as never;
  return {
    db, comments,
    at: (min: number) => { clock = START + min * MIN; },
    file: () => { const id = comments.enqueue("t1", { text: "The label is wrong.", page: { url: "http://localhost:5173/orbits" } }).id; comments.sync(); return id; },
    mark: (id: string, by: string, note?: string) => comments.setStatus(id, { status: "working", note, session: { harness: "claude", sessionId: by } as never }),
    fix: (id: string) => comments.setStatus(id, { status: "fixed", note: "Moved it" }),
    take: (id: string) => leases.acquire(who(id), place),
    done: (id: string, made?: unknown) => leases.release(who(id), { ...place, made }),
    line: (id: string) => comments.thread(id).tries.map(tryText),
  };
}

test("a comment says how long it took and what its captures cost", (t) => {
  const s = setup(t);
  const id = s.file();
  s.at(4); s.mark(id, "Ada");
  s.at(10); s.take("Bo"); s.take("Ada");
  s.at(16); s.done("Bo"); s.at(25); s.done("Ada", { pictures: 4 });
  s.at(52); s.fix(id);
  s.at(112); s.comments.verify(id, { verdict: "verified" });
  assert.deepEqual(s.line(id), ["Taken up after 4 min · fixed after 52 min · accepted 1 h later · captures: waited 6 min, used 9 min, 4 pictures"]);
});

test("a comment sent back is a new try with its own times and captures", (t) => {
  const s = setup(t);
  const id = s.file();
  s.mark(id, "Ada"); s.take("Ada"); s.at(5); s.done("Ada", { pictures: 2 });
  s.at(10); s.fix(id);
  s.at(30); s.comments.verify(id, { verdict: "still-wrong", note: "Still overlaps." });
  s.at(35); s.mark(id, "Bo"); s.take("Bo"); s.at(36); s.done("Bo", { pictures: 1, frames: 90 });
  assert.deepEqual(s.line(id), [
    "Taken up within 1 min · fixed after 10 min · sent back 20 min later · captures: no wait, used 5 min, 2 pictures",
    "Try 2: taken up after 5 min · captures: no wait, used 1 min, 1 picture, 90 film frames",
  ]);
});

test("the wait for the founder's answer is told apart and is not the team's time", (t) => {
  const s = setup(t);
  const id = s.file();
  const ask = (text: string) => s.comments.ask(id, { question: text, session: { harness: "claude", sessionId: "Ada" } as never });
  s.at(5); ask("Distances or sizes?"); s.at(35); s.comments.answer(id, { text: "Sizes." });
  s.at(40); s.mark(id, "Ada");
  s.at(50); ask("Both labels?");
  assert.deepEqual(s.line(id), ["Taken up after 10 min · waited for your answer 30 min"], "one still open is not counted");
  s.at(60); s.comments.answer(id, { text: "Yes." });
  s.at(70); s.fix(id);
  assert.deepEqual(s.line(id), ["Taken up after 10 min · waited for your answer 40 min · fixed after 30 min of its own time"]);
  assert.equal(s.comments.pace().recent.medianMs, 70 * MIN, "the pace has the ordinary number");
});

test("what the records do not know is left out or said, never 0", (t) => {
  const s = setup(t);
  const id = s.file();
  s.at(9); s.fix(id);
  assert.deepEqual(s.line(id), ["Fixed after 9 min"], "no mark, no capture");
  const [other, both] = [s.file(), s.file()];
  s.mark(other, "Ada"); s.take("Ada");
  assert.deepEqual(s.line(other), ["Taken up within 1 min · captures: no wait"], "still capturing");
  s.at(12); s.done("Ada");
  assert.match(s.line(other)[0]!, /captures: no wait, used 3 min, pictures not known$/);
  s.mark(both, "Ada"); s.take("Ada"); s.at(14); s.done("Ada", { pictures: 4 });
  assert.match(s.line(other)[0]!, /captures: no wait, used 5 min, at least 4 pictures, shared with 1 other comment$/);
  assert.match(s.line(both)[0]!, /captures: no wait, used 2 min, 4 pictures, shared with 1 other comment$/);
});

test("the pace is the median from sent to fixed of the last 7 days beside the 7 before, only of fixes that stand, with what is still open", (t) => {
  const s = setup(t);
  const day = 24 * 60;
  assert.equal(paceText(s.comments.pace()), null);
  const fixed = (from: number, took: number) => { s.at(from); const id = s.file(); s.at(from + took); s.fix(id); return id; };
  for (const took of [60, 90]) fixed(2 * day, took);
  const twice = fixed(2 * day, 300);
  s.at(9 * day); s.comments.verify(twice, { verdict: "still-wrong", note: "Still overlaps." });
  s.at(9 * day + 20); s.fix(twice);
  fixed(9 * day, 40);
  s.at(9 * day); s.file();
  s.mark(fixed(9 * day, 1), "Ada", "Not there yet");
  s.at(12 * day);
  assert.deepEqual(s.comments.pace(), { recent: { medianMs: 30 * MIN, fixes: 2 }, before: { medianMs: 90 * MIN, fixes: 3 }, open: { comments: 2, oldestMs: 3 * day * MIN } });
  assert.deepEqual(paceText(s.comments.pace()), {
    line: "Sent to fixed, typically: 30 min in the last 7 days (2 fixes), 1.5 h in the 7 days before (3 fixes)",
    note: "Not counted: 2 comments not fixed yet, the oldest for 3 days",
  });
});
