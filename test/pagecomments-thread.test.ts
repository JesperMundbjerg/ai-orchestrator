// DESIGN "A page comment is a conversation": every transition appends an entry to the comment's thread, either side may
// reply, a fix may carry a fuller explanation beside its short note, and the list and stream carry the thread's summary
// (state, entry count, newest entry) while GET /api/page-comments/:id carries the entries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments, commentMatches } from "../src/server/pagecomments.ts";
import { commentState, isDoneComment, parsePathFilter, pathUnder, pinProblem, type PageCommentEvent } from "../src/shared/pagecomments.ts";
import { threadLines } from "../src/cli/inbox.ts";
import { threadView } from "../src/ui/commentThread.ts";
import type { Message, WorldAgent, WorldState } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";

/** A team without an integration branch, a lead who hears everything, agents named by their session, and a clock the test moves. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "inbox-thread-"));
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [{ id: "a1", teamId: "t1", role: "lead", cwd: null, name: "Lead", status: "idle" }] } as unknown as WorldState;
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const told: Array<{ text?: string; images?: string[]; clientId?: string }> = [];
  let reachable = true;
  const db = openDatabase(":memory:");
  const comments = new PageComments(db, {
    state: () => state,
    instruct: (_team, input) => {
      if (!reachable) throw Object.assign(new Error("nobody on the team to give it to"), { status: 409 });
      told.push(input);
      return { id: `m${told.length}` } as Message;
    },
    message: (id) => ({ id, deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
    resolve: (s) => ({ name: s.sessionId === "lead" ? "Ada" : "Bo" }) as WorldAgent,
  }, join(dir, "page-comments.json"), () => new Date(clock), { landingPollMs: 0 });
  const send = (text = "The orbit label is wrong.", extra: Record<string, unknown> = {}) => {
    const id = comments.enqueue("t1", { text, page: { url: "http://localhost:3000/en/orbits/2?beat=3" }, openUrl: "http://localhost:3000/en/orbits/2", ...extra }).id;
    comments.sync();
    return id;
  };
  const lead = { harness: "pi" as const, sessionId: "lead" };
  return { comments, db, dir, send, told, lead, tick: (min = 1) => { clock += min * 60_000; }, unreachable: () => { reachable = false; } };
}

const kinds = (c: PageComments, id: string) => c.thread(id).entries.map((e) => e.kind === "verdict" ? `verdict:${e.verdict}` : e.kind);

test("every transition appends its entry, and two questions keep both, each with its answer", () => {
  const { comments, send, lead, tick } = setup();
  const id = send();
  comments.ask(id, { question: "Which label, the planet's or the moon's?", session: lead });
  tick();
  comments.answer(id, { text: "The moon's.", images: ["up-moon"] });
  tick();
  comments.ask(id, { question: "Bigger, or moved?", session: lead });
  const answered = comments.answer(id, { text: "Moved." });
  assert.deepEqual([answered.question, answered.answer], ["Bigger, or moved?", "Moved."], "the derived fields keep the last question and answer");
  comments.setStatus(id, { status: "working", session: lead });
  comments.setStatus(id, { status: "fixed", note: "Moved the moon's label", explain: "The label now sits outside the orbit ring.\nIt follows the moon.", commit: "abc1234", url: "http://localhost:3000/en/orbits/2#moon", session: lead });
  comments.verify(id, { verdict: "still-wrong", note: "It overlaps on phones.", images: ["up-phone"] });
  comments.setStatus(id, { status: "fixed", note: "Moved it again", commit: "def5678", session: lead });
  comments.verify(id, { verdict: "verified" });

  assert.deepEqual(kinds(comments, id), ["comment", "question", "answer", "question", "answer", "fix", "verdict:still-wrong", "fix", "verdict:verified"], "bare working appends nothing");
  const { entries, ...comment } = comments.thread(id);
  const questions = entries.filter((e) => e.kind === "question");
  assert.deepEqual(questions.map((q) => [q.text, q.by, q.from]), [["Which label, the planet's or the moon's?", "Ada", "team"], ["Bigger, or moved?", "Ada", "team"]]);
  const answers = entries.filter((e) => e.kind === "answer");
  assert.deepEqual(answers.map((a) => [a.text, a.from, a.images]), [["The moon's.", "founder", ["up-moon"]], ["Moved.", "founder", []]]);
  const fix = entries.find((e) => e.kind === "fix")!;
  assert.deepEqual([fix.text, fix.explain, fix.commit, fix.url, fix.by], ["Moved the moon's label", "The label now sits outside the orbit ring.\nIt follows the moon.", "abc1234", "http://localhost:3000/en/orbits/2#moon", "Ada"]);
  const sentBack = entries.find((e) => e.verdict === "still-wrong")!;
  assert.deepEqual([sentBack.text, sentBack.images, sentBack.commit, sentBack.from], ["It overlaps on phones.", ["up-phone"], "abc1234", "founder"]);
  assert.deepEqual(entries.map((e) => e.n), entries.map((_, i) => i + 1), "numbered 1, 2, … with no gaps");
  assert.deepEqual([comment.state, comment.entryCount, comment.lastEntryFrom], ["done", entries.length, "founder"]);
  assert.deepEqual(comment.history.map((h) => [h.commit, h.note, h.verdictNote]), [["abc1234", "Moved the moon's label", "It overlaps on phones."]], "history reads from the thread");
});

test("the still-wrong verdict's images reach the lead with the message", () => {
  const { comments, send, told, lead } = setup();
  const id = send();
  comments.setStatus(id, { status: "fixed", note: "Relabelled", session: lead });
  comments.verify(id, { verdict: "still-wrong", note: "See the screenshot.", images: ["up-shot"] });
  assert.deepEqual(told.at(-1)!.images, ["up-shot"]);
  assert.match(told.at(-1)!.text!, /still wrong/);
});

test("a founder reply reaches the lead on the comment without moving it; the same client id adds nothing", () => {
  const { comments, send, told, tick } = setup();
  const id = send();
  const before = comments.get(id);
  tick();
  const after = comments.reply(id, { text: "Also: the colour is off.", images: ["up-colour"], clientId: "r1" });
  assert.equal(after.status, before.status, "a reply moves no status");
  assert.deepEqual([after.entryCount, after.lastEntryFrom, after.state], [2, "founder", "open"]);
  const message = told.at(-1)!;
  assert.match(message.text!, new RegExp(`^\\[Page comment ${id} reply\\]`));
  assert.match(message.text!, /Also: the colour is off\./);
  assert.deepEqual(message.images, ["up-colour"]);
  const sent = told.length;
  assert.equal(comments.reply(id, { text: "Also: the colour is off.", images: ["up-colour"], clientId: "r1" }).entryCount, 2, "a retried reply adds nothing");
  assert.equal(told.length, sent, "and tells nobody twice");
});

test("a founder reply that nobody can be told adds nothing, and he hears why", () => {
  const { comments, send, unreachable } = setup();
  const id = send();
  unreachable();
  assert.throws(() => comments.reply(id, { text: "Hello?" }), /nobody on the team/);
  assert.equal(comments.get(id).entryCount, 1);
});

test("a team reply is the agent's entry; it sends no message and keeps working going", () => {
  const { comments, send, told, lead } = setup();
  const id = send();
  comments.setStatus(id, { status: "working", session: lead });
  const sent = told.length;
  const out = comments.reply(id, { text: "On it: checking phones first.", session: { harness: "pi", sessionId: "crew" } });
  assert.equal(told.length, sent);
  assert.deepEqual([out.status, out.lastEntryFrom], ["working", "team"]);
  const last = comments.thread(id).entries.at(-1)!;
  assert.deepEqual([last.kind, last.from, last.by, last.text], ["reply", "team", "Bo", "On it: checking phones first."]);
  comments.setStatus(id, { status: "working", note: "Halfway", session: lead });
  assert.deepEqual(kinds(comments, id).slice(-1), ["reply"], "working --note is a team reply");
});

test("no reply on a draft (edit it) or a withdrawn comment; a reply on a done comment still reaches the lead", () => {
  const { comments, send, lead } = setup();
  const draft = comments.enqueue("t1", { text: "Draft pin", hold: true }).id;
  assert.throws(() => comments.reply(draft, { text: "x" }), /has not reached the team yet/);
  const gone = send("Never mind");
  comments.withdraw(gone, { note: "My mistake" });
  assert.throws(() => comments.reply(gone, { text: "x" }), /withdrawn/);
  const id = send();
  comments.setStatus(id, { status: "fixed", note: "Done", session: lead });
  comments.verify(id, { verdict: "verified" });
  assert.equal(comments.reply(id, { text: "Thanks, looks great." }).state, "done", "a reply does not reopen it");
  assert.deepEqual(kinds(comments, gone), ["comment", "withdraw"]);
  assert.equal(comments.thread(gone).entries.at(-1)!.text, "My mistake");
});

test("explain is the fuller words beside the short note: lists keep the note, the thread has both", () => {
  const { comments, send, lead } = setup();
  const long = "x".repeat(2000);
  const id = send();
  const fixed = comments.setStatus(id, { status: "fixed", note: "Shortened the axis label", explain: long, session: lead });
  assert.equal(fixed.note, "Shortened the axis label");
  assert.ok(!JSON.stringify(comments.list({}).comments).includes(long), "the list does not carry the explanation");
  assert.equal(comments.thread(id).entries.at(-1)!.explain, long);
  const asked = send("Why does the moon not fall?");
  comments.setStatus(asked, { status: "answered", note: "It does: it keeps missing.", explain: "Orbiting is falling while moving sideways fast enough.", session: lead });
  assert.deepEqual(comments.thread(asked).entries.at(-1)!.explain, "Orbiting is falling while moving sideways fast enough.");
  assert.throws(() => comments.setStatus(send("y"), { status: "fixed", note: "n", explain: "z".repeat(6001), session: lead }), /--explain is 6001 characters/);
  assert.throws(() => comments.setStatus(send("z"), { status: "fixed", note: "n".repeat(121), explain: "long is fine here", session: lead }), /keep it to 120/, "the note stays short");
});

test("a draft's edits rewrite its comment entry; after the lead has it, an edit is a follow-up entry", () => {
  const { comments, send } = setup();
  const draft = comments.enqueue("t1", { text: "First words", hold: true }).id;
  comments.edit(draft, { text: "Better words", meta: { pin: { screen: { x: 0.5, y: 0.25 }, world: null } } });
  assert.deepEqual(comments.thread(draft).entries.map((e) => [e.kind, e.text]), [["comment", "Better words"]]);
  assert.deepEqual(comments.get(draft).meta, { pin: { screen: { x: 0.5, y: 0.25 }, world: null } }, "moving a pin is an edit of meta");
  const id = send("The label is wrong");
  comments.edit(id, { text: "The label and the arrow are wrong" });
  assert.deepEqual(comments.thread(id).entries.map((e) => [e.kind, e.text]), [["comment", "The label is wrong"], ["follow-up", "The label and the arrow are wrong"]]);
});

test("a comment that follows another up shows in that comment's thread", () => {
  const { comments, send } = setup();
  const first = send("The arrow is wrong");
  const second = comments.enqueue("t1", { text: "And the arrow's colour", followsUp: first }).id;
  const last = comments.thread(first).entries.at(-1)!;
  assert.deepEqual([last.kind, last.ref, last.text, last.from], ["follow-up", second, "And the arrow's colour", "founder"]);
});

test("the listeners (the stream) hear each change with the thread's new summary", () => {
  const { comments, send, lead } = setup();
  const id = send();
  const heard: PageCommentEvent[] = [];
  comments.listeners.add((e) => heard.push(e));
  comments.ask(id, { question: "Which one?", session: lead });
  comments.answer(id, { text: "The left one." });
  comments.reply(id, { text: "On it", session: lead });
  assert.deepEqual(heard.map((e) => [e.state, e.entryCount, e.lastEntryFrom]), [["asked", 2, "team"], ["working", 3, "founder"], ["working", 4, "team"]]);
  assert.ok(heard.every((e) => !("entries" in e)), "events carry no entries: a page fetches the thread");
});

test("state is one word, derived, and done is exactly isDoneComment", () => {
  const { comments, send, lead } = setup();
  const draft = comments.enqueue("t1", { text: "draft", hold: true }).id;
  const open = send("open");
  const working = send("working"); comments.setStatus(working, { status: "working", session: lead });
  const asked = send("asked"); comments.ask(asked, { question: "?", session: lead });
  const fixed = send("fixed"); comments.setStatus(fixed, { status: "fixed", note: "n", session: lead });
  const wrong = send("wrong"); comments.setStatus(wrong, { status: "fixed", note: "n", session: lead }); comments.verify(wrong, { verdict: "still-wrong" });
  const wrongAsked = send("wrong asked"); comments.setStatus(wrongAsked, { status: "fixed", note: "n", session: lead }); comments.verify(wrongAsked, { verdict: "still-wrong" }); comments.ask(wrongAsked, { question: "?", session: lead });
  const declined = send("declined"); comments.setStatus(declined, { status: "declined", note: "no", session: lead });
  const answered = send("answered"); comments.setStatus(answered, { status: "answered", note: "yes", session: lead });
  const done = send("done"); comments.setStatus(done, { status: "declined", note: "no", session: lead }); comments.verify(done, { verdict: "verified" });
  const states = Object.fromEntries([draft, open, working, asked, fixed, wrong, wrongAsked, declined, answered, done].map((id) => [comments.get(id).text, comments.get(id).state]));
  assert.deepEqual(states, { draft: "draft", open: "open", working: "working", asked: "asked", fixed: "fixed", wrong: "still-wrong", "wrong asked": "asked", declined: "declined", answered: "answered", done: "done" });
  for (const c of comments.list({}).comments) assert.equal(c.state === "done", isDoneComment(c), c.text);
  assert.equal(commentState({ status: "fixed", verification: "still-wrong", history: [] }), "done", "a legacy still-wrong comment: its follow-up carries on");
});

test("list and stream filter alike by done and by page path prefix at a / boundary", () => {
  const { comments, lead } = setup();
  const at = (path: string, text: string) => { const id = comments.enqueue("t1", { text, page: { url: `http://localhost:3000${path}` } }).id; comments.sync(); return id; };
  const a = at("/en/orbits", "en root");
  const b = at("/da/orbits/2", "da step");
  at("/en/orbits2", "other sim");
  at("/en/waves/1", "waves");
  const closed = at("/en/orbits/3", "closed");
  comments.setStatus(closed, { status: "declined", note: "no", session: lead });
  comments.verify(closed, { verdict: "verified" });
  const filter = { path: ["/en/orbits", "/da/orbits"], done: false };
  const listed = comments.list(filter).comments.map((c) => c.text).sort();
  assert.deepEqual(listed, ["da step", "en root"]);
  const all = comments.list({ limit: 500 }).comments;
  assert.deepEqual(all.filter((c) => commentMatches(c, filter)).map((c) => c.id).sort(), [a, b].sort(), "the stream's test agrees with the list");
  assert.deepEqual(comments.list({ path: ["/en/orbits"], done: true }).comments.map((c) => c.text), ["closed"]);
  assert.equal(comments.list({ path: ["/"] }).comments.length, 5);
});

test("path filters parse as pathname prefixes; anything else is refused", () => {
  assert.deepEqual(parsePathFilter("/en/orbits/, /da/orbits"), ["/en/orbits", "/da/orbits"]);
  assert.deepEqual(parsePathFilter("/"), ["/"]);
  for (const bad of ["", "en/orbits", "/a,,/b", "/a b", "http://x/a"]) assert.equal(typeof parsePathFilter(bad), "string", bad);
  assert.equal(pathUnder("/en/orbits/2", ["/en/orbits"]), true);
  assert.equal(pathUnder("/en/orbits2", ["/en/orbits"]), false);
  assert.equal(pathUnder(null, ["/"]), false);
});

test("meta.pin is accepted as a pin and refused otherwise; other meta keys are kept untouched", () => {
  assert.equal(pinProblem({ pin: { screen: { x: 0, y: 1 }, world: [1.5, -2, 0] }, owners: ["a"], beat: "x" }), null);
  assert.equal(pinProblem({ pin: { screen: null, world: null } }), null);
  assert.equal(pinProblem({ pin: { screen: { x: 0.1, y: 0.2 }, world: null, rel: { x: 0, y: 1 } } }), null, "rel: where in its owner's box");
  assert.equal(pinProblem({ owners: ["no pin at all"] }), null);
  for (const pin of [null, 3, { screen: { x: 1.2, y: 0 }, world: null }, { screen: { x: 0.1 }, world: null }, { screen: null, world: [1, 2] }, { screen: null, world: [1, 2, "3"] }, { screen: null, world: null, extra: 1 }, { screen: null, world: null, rel: null }, { screen: null, world: null, rel: { x: 0.5, y: 1.5 } }, { screen: null, world: null, rel: { x: 0.5 } }]) {
    assert.ok(pinProblem({ pin }), JSON.stringify(pin));
  }
  const { comments } = setup();
  const meta = { pin: { screen: { x: 0.25, y: 0.75 }, world: [1, 2, 3] }, owners: ["ecg.axis"], at: "ecg.axis.3", beatSeconds: 12.4, anything: { nested: true } };
  assert.deepEqual(comments.get(comments.enqueue("t1", { text: "pinned", meta }).id).meta, meta);
});

test("over HTTP: GET one comment carries its entries, reply and still-wrong take images, filters refuse bad values, a bad pin is 400", async () => {
  const { comments, db, dir, send, lead, told } = setup();
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, pageComments: comments }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const id = send();
    comments.setStatus(id, { status: "fixed", note: "Relabelled", explain: "Longer words.", session: lead });
    const thread = await (await fetch(`${base}/api/page-comments/${id}`)).json();
    assert.deepEqual(thread.entries.map((e: { kind: string }) => e.kind), ["comment", "fix"]);
    assert.equal(thread.entries[1].explain, "Longer words.");
    const listed = (await (await fetch(`${base}/api/page-comments?path=/en/orbits&done=false`)).json()).comments;
    assert.deepEqual(listed.map((c: { id: string; state: string; entries?: unknown }) => [c.id, c.state, c.entries]), [[id, "fixed", undefined]], "the list carries no entries");
    assert.equal((await post(`/api/page-comments/${id}/verify`, { verdict: "still-wrong", note: "Not yet", images: ["up-a"] })).status, 200);
    assert.deepEqual(told.at(-1)!.images, ["up-a"]);
    const replied = await post(`/api/page-comments/${id}/reply`, { text: "And the arrow", images: ["up-b"], clientId: "c1" });
    assert.equal(replied.status, 200);
    assert.equal((await replied.json()).entryCount, 4);
    assert.equal((await post(`/api/page-comments/${id}/reply`, {})).status, 400, "a reply says something");
    assert.equal((await fetch(`${base}/api/page-comments?done=maybe`)).status, 400);
    assert.equal((await fetch(`${base}/api/page-comments?path=orbits`)).status, 400);
    const bad = await post("/api/page-comments/teams/t1/comments", { text: "pinned", meta: { pin: { screen: { x: 2, y: 0 }, world: null } } });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /meta\.pin/);
    assert.equal((await post("/api/page-comments/teams/t1/comments", { text: "pinned", meta: { pin: { screen: { x: 0.2, y: 0.4 }, world: null } } })).status, 200);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("the CLI and the office show the conversation: who, what, the explanation under the note", () => {
  const { comments, send, lead } = setup();
  const id = send();
  comments.setStatus(id, { status: "fixed", note: "Relabelled", explain: "Two lines\nof how.", commit: "abc1234def", session: lead });
  comments.reply(id, { text: "Thanks" });
  const { entries } = comments.thread(id);
  const lines = threadLines(entries).join("\n");
  assert.match(lines, /1\. .* founder commented: The orbit label is wrong\./);
  assert.match(lines, /2\. .* Ada fixed \(commit abc1234def\): Relabelled\n {7}Two lines\n {7}of how\./);
  assert.match(lines, /3\. .* founder replied: Thanks/);
  const view = threadView(entries);
  assert.deepEqual(view.map((l) => [l.side, l.head]), [["you", "You commented"], ["them", "Ada fixed it"], ["you", "You replied"]]);
  assert.equal(view[1]!.explain, "Two lines\nof how.");
});
