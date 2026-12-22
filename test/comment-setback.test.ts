// The lead of a comment's team takes back that it is fixed, with a reason the founder reads as the lead's own word.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import type { Message, SessionInput, WorldAgent, WorldState } from "../src/shared/types.ts";

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "comment-setback-"));
  const db = openDatabase(":memory:");
  const agents = [["Sam", "t1", "lead"], ["Hal", "t1", "member"], ["Ada", "t2", "lead"]].map(([name, teamId, role]) => ({ id: name, name, teamId, role, cwd: null, status: "idle" })) as unknown as WorldAgent[];
  const state = { teams: [{ id: "t1", name: "One", path: null, worktrees: [] }, { id: "t2", name: "Two", path: null, worktrees: [] }], agents } as unknown as WorldState;
  let time = Date.parse("2026-12-22T20:00:00Z");
  const comments = new PageComments(db, {
    state: () => state, instruct: () => ({ id: "m1" }) as Message, resolve: (s) => agents.find((a) => a.id === s.sessionId)!,
    message: () => ({ id: "m1", deliveries: [{ state: "delivered", agentId: "Sam" }] }) as unknown as Message,
  }, join(dir, "page-comments.json"), () => new Date(time += 1000), { landingPollMs: 0 });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const as = (name: string): SessionInput => ({ harness: "claude", sessionId: name });
  const id = comments.enqueue("t1", { text: "Make the shadow clearer.", openUrl: "http://localhost:3000/moon" }).id;
  comments.sync();
  const fix = () => comments.setStatus(id, { status: "fixed", note: "Darker shadow", commit: "abc1234", url: "http://localhost:3000/moon#fix", session: as("Hal") });
  const back = (who?: string, note?: string) => comments.setStatus(id, { status: "working", ...(note ? { note } : {}), ...(who ? { session: as(who) } : {}) });
  return { comments, id, fix, back };
}
const refused = (code: string) => (err: Error & { code?: string }) => err.code === code;
const REASON = "Not finished: the still picture is not clear enough yet.";

test("the team's lead sets a fixed comment back to working, and the founder reads why as the lead's word", (t) => {
  const { comments, id, fix, back } = setup(t);
  fix();
  const heard: string[] = [];
  comments.listeners.add((e) => heard.push(e.status));
  const c = back("Sam", REASON);
  assert.deepEqual([c.status, c.state, c.note, c.by, c.commit, c.fixedAt, c.openUrl], ["working", "working", REASON, "Sam", null, null, "http://localhost:3000/moon"]);
  assert.deepEqual(heard, ["working"], "the page hears it");
  const entries = comments.thread(id).entries;
  assert.deepEqual(entries.slice(-2).map((e) => [e.kind, e.from, e.by, e.text, e.verdict]), [["fix", "team", "Hal", "Darker shadow", null], ["reply", "team", "Sam", REASON, null]]);
  assert.deepEqual(c.history, [], "it is no verdict of the founder's");
  assert.equal(fix().status, "fixed", "and it is fixed again as before");
  assert.equal(comments.verify(id, { verdict: "verified" }).comment.state, "done");
});

test("only that lead, only with a reason, and never one the founder has judged", (t) => {
  const { comments, id, fix, back } = setup(t);
  fix();
  for (const who of ["Hal", "Ada", undefined]) assert.throws(() => back(who, REASON), refused("comment_closed"), String(who));
  assert.throws(() => back("Sam"), refused("note_required"));
  assert.equal(comments.get(id).status, "fixed");
  comments.verify(id, { verdict: "verified" });
  assert.throws(() => back("Sam", REASON), refused("comment_closed"));
  assert.equal(comments.get(id).state, "done");
});

test("a declined comment is not the lead's to set back", (t) => {
  const { comments, id, back } = setup(t);
  comments.setStatus(id, { status: "declined", note: "Out of scope" });
  assert.throws(() => back("Sam", REASON), refused("comment_closed"));
});
