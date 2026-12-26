// DESIGN "A page comment is fixed only once its commit is on the team's integration branch": a real temporary
// repository with a bare origin, a team whose checkout is a clone of it, and the office's own PageComments.
import { WAIT_MS } from "./patient.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { configureGit, isGitPending, resetGitCache } from "../src/server/gitcache.ts";
import { InboxError } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { fixedText } from "../src/cli/inbox.ts";
import { git } from "./helpers.ts";

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), `${file}\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", file);
  return git(cwd, "rev-parse", "HEAD");
}

/** A clone on dev with a bare origin, and an office whose one team works in it (or in no repository at all). */
function setup(options: { repo?: boolean; crew?: boolean } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "inbox-landing-")));
  const origin = join(dir, "origin.git");
  const checkout = join(dir, "checkout");
  git(dir, "init", "-q", "--bare", "-b", "dev", origin);
  git(dir, "clone", "-q", origin, checkout);
  git(checkout, "checkout", "-q", "-b", "dev");
  commit(checkout, "base.txt");
  git(checkout, "push", "-q", "origin", "dev");
  const team = { id: "t1", name: "Cosmology", path: options.repo === false ? null : checkout, worktrees: [] };
  const state = { teams: [team], agents: [{ id: "a1", teamId: "t1", role: "lead", cwd: options.repo === false ? null : checkout, name: "Lead", status: "idle" }, ...(options.crew ? [{ id: "hal", teamId: "t1", role: "member", cwd: null, name: "Hal", status: "idle" }] : [])] } as unknown as WorldState;
  const db = openDatabase(":memory:");
  const notices: Array<{ to: string; text: string; v2?: string }> = [];
  const told: { since: boolean; talk: 1 | 2 } = { since: false, talk: 1 };
  const comments = new PageComments(db, {
    state: () => state,
    ...(options.crew ? {
      resolve: (s) => state.agents.find((a) => a.id === s.sessionId)!, takeUnread: () => null, lastToldOf: () => null,
      talkOf: () => told.talk, toldSince: () => told.since, notice: (to, text, v2) => void notices.push({ to, text, v2 }),
    } : {}),
    instruct: () => ({ id: "m1" }) as Message,
    message: () => ({ id: "m1", deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
  }, join(dir, "page-comments.json"), () => new Date(), { landingPollMs: 0 });
  const sent = comments.enqueue("t1", { text: "The orbit label is wrong." });
  comments.sync();
  assert.equal(comments.get(sent.id).status, "delivered");
  return { checkout, comments, id: sent.id, state, notices, told };
}

test("a fix committed off the integration branch stays working, waiting for dev, and turns fixed once it is merged and pushed", () => {
  const { checkout, comments, id } = setup();
  git(checkout, "checkout", "-q", "-b", "fix");
  const sha = commit(checkout, "fix.txt");
  git(checkout, "push", "-q", "origin", "fix");

  const marked = comments.setStatus(id, { status: "fixed", commit: sha.slice(0, 8), note: "Relabelled" });
  assert.equal(marked.status, "working", "the founder's page does not see it fixed yet");
  assert.deepEqual(marked.landing, { commit: sha, branch: "dev" });
  assert.equal(marked.note, "Relabelled");
  assert.equal(comments.checkLandings(), 1, "still waiting while the commit is only on its own branch");
  assert.equal(comments.get(id).status, "working");

  // Merged locally but not pushed: origin/dev does not have it, so it still waits.
  git(checkout, "checkout", "-q", "dev");
  git(checkout, "merge", "-q", "--ff-only", "fix");
  assert.equal(comments.checkLandings(), 1, "an unpushed merge is not on dev");

  const heard: string[] = [];
  comments.listeners.add((event) => heard.push(event.status));
  git(checkout, "push", "-q", "origin", "dev");
  assert.equal(comments.checkLandings(), 0);
  const fixed = comments.get(id);
  assert.equal(fixed.status, "fixed");
  assert.equal(fixed.landing, null);
  assert.equal(fixed.commit, sha);
  assert.deepEqual(heard, ["fixed"], "the page hears it turn fixed");
  assert.equal(fixed.fixedOn, "dev", "a fix that waited names the branch it landed on");
  assert.match(fixedText(fixed), /origin\/dev/);
});

test("a fix already on origin/dev is fixed at once", () => {
  const { checkout, comments, id } = setup();
  const sha = commit(checkout, "fix.txt");
  git(checkout, "push", "-q", "origin", "dev");
  const marked = comments.setStatus(id, { status: "fixed", commit: sha, note: "Relabelled" });
  assert.equal(marked.status, "fixed");
  assert.equal(marked.landing, null);
  assert.equal(marked.fixedOn, "dev", "the branch it was checked on is named");
  assert.equal(fixedText(marked), `Fixed: commit ${sha.slice(0, 10)} is on origin/dev, the team's integration branch.`);
});

test("fixed without a commit is refused for a team with an integration branch, naming --commit; working and declined are not", () => {
  const { comments, id } = setup();
  assert.throws(() => comments.setStatus(id, { status: "fixed", note: "Relabelled" }), (err: InboxError) => err.status === 400 && /--commit/.test(err.message) && /--note/.test(err.message) && /dev/.test(err.message));
  assert.throws(() => comments.setStatus(id, { status: "fixed", commit: "deadbeef", note: "Relabelled" }), (err: InboxError) => err.status === 400 && /no commit deadbeef/.test(err.message));
  assert.equal(comments.get(id).status, "delivered", "a refused fixed changes nothing");
  assert.equal(comments.setStatus(id, { status: "working" }).status, "working");
  assert.equal(comments.setStatus(id, { status: "declined", note: "Not a bug" }).status, "declined");
});

test("a team with no integration branch is fixed as before, with or without a commit", () => {
  const { comments, id } = setup({ repo: false });
  const out = comments.setStatus(id, { status: "fixed", commit: "ABC1234", note: "Relabelled" });
  assert.equal(out.status, "fixed");
  assert.equal(out.commit, "abc1234");
  assert.equal(out.landing, null);
  assert.equal(out.fixedOn, null);
  assert.match(fixedText(out), /the team has no integration branch/, "the fixed output says the team has none, not \"or\"");
  const other = setup({ repo: false });
  assert.equal(other.comments.setStatus(other.id, { status: "fixed", note: "Relabelled" }).status, "fixed");
});

test("with the office's non-blocking git, the landing is read in the background and turns fixed on a later look", async () => {
  configureGit({ nonblocking: true, waitMs: 0 });
  try {
    const { checkout, comments, id } = setup();
    git(checkout, "checkout", "-q", "-b", "fix");
    const sha = commit(checkout, "fix.txt");
    // The call-time check is a decision: it answers git_pending until it has read Git since it was asked.
    let marked;
    for (let i = 0; ; i++) {
      try { marked = comments.setStatus(id, { status: "fixed", commit: sha, note: "Relabelled" }); break; }
      catch (err) { if (!isGitPending(err) || i > 200) throw err; await err.settled; }
    }
    assert.equal(marked.status, "working");
    git(checkout, "checkout", "-q", "dev");
    git(checkout, "merge", "-q", "--ff-only", "fix");
    git(checkout, "push", "-q", "origin", "dev");
    // Each look answers from what was read before and refreshes it in the background; it never runs git in line.
    const deadline = Date.now() + WAIT_MS;
    while (comments.get(id).status !== "fixed" && Date.now() < deadline) { comments.checkLandings(); await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(comments.get(id).status, "fixed");
  } finally {
    configureGit({ nonblocking: false, waitMs: 150 });
    resetGitCache();
  }
});

/** Hal marks a fix whose commit is not on dev yet; `land` puts it there. */
function marked() {
  const o = setup({ crew: true });
  git(o.checkout, "checkout", "-q", "-b", "fix");
  const sha = commit(o.checkout, "fix.txt");
  const as = (id: string) => ({ harness: "claude" as const, sessionId: id });
  const fix = () => o.comments.setStatus(o.id, { status: "fixed", commit: sha, note: "Relabelled", session: as("hal") });
  assert.deepEqual(fix().landing, { commit: sha, branch: "dev" });
  const land = () => { git(o.checkout, "push", "-q", "origin", "fix:dev"); resetGitCache(); return o.comments.checkLandings(); };
  return { ...o, as, fix, land, sha };
}

test("a fix that waits for dev does not turn fixed by itself over a newer word: it stays working, its fixer is told with the word, and marks it again", () => {
  const o = marked();
  o.comments.reply(o.id, { text: "Both must be five times as large." });
  assert.equal(o.land(), 0, "nothing waits for the branch any more");
  const c = o.comments.get(o.id);
  assert.deepEqual([c.status, c.landing, c.fixedAt], ["working", null, null]);
  assert.equal(o.notices.length, 1);
  assert.equal(o.notices[0]!.to, "hal");
  assert.match(o.notices[0]!.text, /is on dev, but the comment is not marked fixed[\s\S]*the founder at [^\n]*:\nBoth must be five times as large\.[\s\S]*inbox comment fixed/);
  o.comments.checkLandings();
  assert.equal(o.notices.length, 1, "told once");
  assert.equal(o.fix().status, "fixed", "the word was given, so the same call marks it");
});

test("the notice of a newer word names the command on talk v1 and the comment tool on v2, its images' line too", () => {
  const o = marked();
  o.comments.reply(o.id, { text: "Like this.", images: ["a.png"] });
  o.land();
  const { text, v2 } = o.notices[0]!;
  assert.ok(text.includes(`(1 image: inbox comment show ${o.id})`), text);
  assert.ok(v2!.includes("Like this.\n(1 image: comment, show)"), v2);
  assert.match(v2!, /mark it again \(comment, fixed\)/);
  assert.doesNotMatch(v2!, /\binbox /);
});

test("the lead's word counts too, as an entry or a message; with no newer word the fix turns fixed as before", () => {
  const entry = marked();
  entry.comments.reply(entry.id, { text: "Wait with this one.", session: entry.as("a1") });
  entry.land();
  assert.equal(entry.comments.get(entry.id).status, "working");
  assert.match(entry.notices[0]!.text, /Lead at [^\n]*:\nWait with this one\./);

  const message = marked();
  message.told.since = true;
  message.land();
  assert.equal(message.comments.get(message.id).status, "working");
  assert.match(message.notices[0]!.text, /It is a message to you, delivered as always/);

  const own = marked();
  own.comments.reply(own.id, { text: "Landing now.", session: own.as("hal") });
  own.land();
  assert.equal(own.comments.get(own.id).status, "fixed", "the fixer's own reply is no newer word");
  assert.equal(own.notices.length, 0);
});

test("when whoever marked it is away, the team's lead is told", () => {
  const o = marked();
  o.comments.reply(o.id, { text: "One more thing." });
  o.state.agents.find((a) => a.id === "hal")!.status = "offline";
  o.land();
  assert.equal(o.comments.get(o.id).status, "working");
  assert.deepEqual(o.notices.map((n) => n.to), ["a1"]);
  assert.match(o.notices[0]!.text, /^Hal's fix/);
});

test("a refused mark names the command to a session on talk v1 and the comment tool to one on v2", () => {
  const o = setup({ crew: true });
  const mark = (input: Record<string, unknown>, as = "hal") => {
    try { o.comments.setStatus(o.id, { session: { harness: "claude", sessionId: as }, ...input } as Parameters<typeof o.comments.setStatus>[1]); } catch (err) { return (err as Error).message; }
    return assert.fail("not refused");
  };
  const refusals = () => [mark({ status: "answered" }), mark({ status: "fixed" }), mark({ status: "fixed", note: "Relabelled" })];
  for (const said of refusals()) assert.match(said, /inbox comment (answered|fixed) pc-/);
  o.told.talk = 2;
  const [answered, noNote, noCommit] = refusals();
  assert.match(answered!, /give the answer: comment, answered with a note$/);
  assert.match(noNote!, /: comment, fixed with commit and note$/);
  assert.match(noCommit!, /then mark it again \(comment, fixed\) with commit \(commit is the commit you pushed/);

  const sha = commit(o.checkout, "fix.txt");
  git(o.checkout, "push", "-q", "origin", "dev");
  o.comments.setStatus(o.id, { status: "fixed", commit: sha, note: "Relabelled", session: { harness: "claude", sessionId: "hal" } });
  const back = mark({ status: "working" }, "a1");
  assert.match(back, /: comment, working with a note$/);
  for (const said of [answered, noNote, noCommit, back]) assert.doesNotMatch(said!, /\binbox /);
});
