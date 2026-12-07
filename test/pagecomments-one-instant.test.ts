// One transition, one instant: the thread entry a transition appends and the comment's own updatedAt (and fixedAt) are
// stamped from a single clock read, so lastEntryAt never trails updatedAt by the time between two reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import type { Message, WorldState } from "../src/shared/types.ts";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "inbox-one-instant-"));
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [{ id: "a1", teamId: "t1", role: "lead", cwd: null, name: "Lead", status: "idle" }] } as unknown as WorldState;
  // A clock that moves on every read: any transition that reads it twice stamps two different instants.
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const comments = new PageComments(openDatabase(":memory:"), {
    state: () => state,
    instruct: () => ({ id: "m1" }) as Message,
    message: (id) => ({ id, deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
  }, join(dir, "page-comments.json"), () => new Date(clock++), { landingPollMs: 0 });
  return comments;
}

test("every transition stamps its thread entry and the comment with the same instant", () => {
  const comments = setup();
  const same = (what: string) => {
    const c = comments.get(id);
    assert.equal(c.lastEntryAt, c.updatedAt, `${what}: the newest entry is the comment's last change`);
    return c;
  };
  // Delivery changes the comment without a thread entry; every transition below appends one.
  const id = comments.enqueue("t1", { text: "Step 2 explains the focus wrongly.", page: { url: "http://localhost:3000/orbits" } }).id;
  comments.sync();
  comments.setStatus(id, { status: "working" });
  comments.ask(id, { question: "Which focus, the ellipse's or the lens's?" }); same("ask");
  comments.answer(id, { text: "The ellipse's." }); same("answer");
  comments.reply(id, { text: "And the figure too." }); same("reply");
  const fixed = comments.setStatus(id, { status: "fixed", note: "Reworded" });
  same("fixed");
  assert.equal(fixed.fixedAt, fixed.updatedAt, "fixedAt is the fix entry's instant");
  comments.verify(id, { verdict: "still-wrong", note: "The figure still says lens." }); same("still wrong");
  comments.setStatus(id, { status: "fixed", note: "Figure fixed" }); same("fixed again");
  comments.verify(id, { verdict: "verified" }); same("verified");
  const other = comments.enqueue("t1", { text: "A typo.", page: { url: "http://localhost:3000/orbits" } }).id;
  comments.withdraw(other, { note: "found it myself" });
  assert.equal(comments.get(other).lastEntryAt, comments.get(other).updatedAt, "withdraw");
});
