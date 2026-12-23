// A fix that belongs to a page comment (marker) is shown in one place, the comment: a milestone that names the comments it
// presents makes no card, whatever the founder's verdicts are; one that also shows other work says so and has a card for
// that, which no verdict closes; and words that only hold a comment's id are asked about, never guessed at. A card linked
// before that rule still leaves once the founder has verified every comment it presents, never as an Accept.
// Against a real office: World, Inbox, PageComments and MarkerMilestones over HTTP.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { AutoApprove } from "../src/server/autoapprove.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { MarkerMilestones } from "../src/server/markers.ts";
import { founderDecision } from "../src/server/pipelines/approval.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { createAgentClient, createAgentRequest, formatReply, replyTurn } from "../src/shared/agent-client.ts";
import { OFFICE_TOOLS, runTool, type ToolContext } from "../src/shared/office-tools.ts";
import type { Said } from "../src/shared/envelope.ts";
import type { PendingReply, SessionInput, SubmitInput } from "../src/shared/types.ts";
import { listenMade } from "./helpers.ts";

const live: LiveAgent[] = [
  { paneId: "p1", harness: "pi", sessionId: "lead", cwd: "/fysiklab", status: "idle", title: null, name: null },
  { paneId: "p2", harness: "pi", sessionId: "other", cwd: "/other", status: "idle", title: null, name: null },
  { paneId: "p3", harness: "pi", sessionId: "loner", cwd: "/loner", status: "idle", title: null, name: null },
];
const LEAD: SessionInput = { harness: "pi", sessionId: "lead" };

async function office(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "marker-milestones-"));
  const db = openDatabase(":memory:");
  let auto: AutoApprove | undefined;
  // herdr runs the lead's session in p1, so the office types its replies there; what it types, and as whom, is kept.
  const presence: PresenceSource = {
    available: () => true, resolvePane: () => null,
    forSession: (harness, sessionId) => {
      const a = live.find((x) => x.harness === harness && x.sessionId === sessionId);
      return a ? { source: "herdr", paneId: a.paneId, status: a.status, name: null, title: null, seenAt: "" } : null;
    },
  };
  const inbox = new Inbox(db, join(dir, "files"), presence, undefined, { onSubmitted: (id) => auto?.answer(id) });
  auto = new AutoApprove(db, inbox);
  const typed: Array<{ pane: string; text: string; said?: Said }> = [];
  const none = async () => { throw new Error("not in this test"); };
  const world = new World(db, {
    available: () => true, live: () => live, prompt: async (pane, text, said) => void typed.push({ pane, text, said }), notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  }, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads, replies: inbox });
  const comments = new PageComments(db, {
    state: () => world.state(), instruct: (id, input) => world.messages.instruct(id, input),
    message: (id) => world.messages.message(id), resolve: (session) => world.resolve({ ...session, cwd: session.cwd ?? undefined }),
  }, join(dir, "page-comments.json"));
  const markers = new MarkerMilestones(db, inbox, comments);
  const agent = (pane: string) => world.state().agents.find((a) => a.paneId === pane)!;
  const fysik = await world.createTeam({ name: "FysikLab", standing: true });
  const other = await world.createTeam({ name: "Other", standing: true });
  world.updateAgent(agent("p1").id, { teamId: fysik.id, role: "lead" });
  world.updateAgent(agent("p2").id, { teamId: other.id, role: "lead" });
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world, pageComments: comments, markers }));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    // The office's last reaction to a change is scheduled on the next turn: let it run before the database goes.
    await new Promise<void>((done) => setTimeout(done, 50));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  /** A comment of the team's, fixed by it and waiting for the founder's verdict. */
  const fixed = (teamId = fysik.id, text = "The limb label overlaps.") => {
    const id = comments.enqueue(teamId, { text, page: { url: "http://localhost:3000/ecg" } }).id;
    comments.sync();
    comments.setStatus(id, { status: "working" });
    comments.setStatus(id, { status: "fixed", note: "Moved the label", commit: "abc1234" });
    return id;
  };
  /** POST /api/agent/items as the session, as the CLI and the tools send it; the office's refusal comes back as it is. */
  const submit = async (item: Partial<SubmitInput["item"]>, session: SessionInput = LEAD) => {
    const res = await fetch(`${base}/api/agent/items`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session, item: { type: "milestone", title: "Limbs read clearly", context: "They overlapped.", fixed: "Labels moved.", ...item } }),
    });
    return { status: res.status, body: await res.json() as { itemId: string; revision: number; changed: boolean; shown?: { comments: string[]; notFixed: string[]; pictures: number }; error?: string; code?: string } };
  };
  /** A card linked to its comments before a milestone that names them made none. */
  const linkedBefore = async (item: Partial<SubmitInput["item"]>, ids: string[]) => {
    const { body } = await submit(item);
    for (const id of ids) db.prepare("INSERT INTO item_markers (item_id, comment_id, revision) VALUES (?, ?, 1)").run(body.itemId, id);
    return body.itemId;
  };
  return { linkedBefore, db, inbox, auto: auto!, comments, markers, world, base, fixed, submit, fysik, other, typed };
}

test("a card linked before: the founder's verdict on the last marker settles it: resolved, a settled reply its team gets, never an Accept", async (t) => {
  const { db, inbox, comments, markers, world, base, fixed, linkedBefore, typed } = await office(t);
  const [a, b] = [fixed(), fixed(undefined, "The disc wires are hidden.")];
  const id = await linkedBefore({}, [a, b]);
  assert.equal(inbox.item(id).state, "needs_attention");
  // Settled is the office's, never a founder's answer: refused from him, and the route has no such action.
  assert.throws(() => inbox.answer(id, { revision: 1, action: "settled" }), /"settled" is not an answer: the office settles a milestone once you have verified every marker/);
  const route = await fetch(`${base}/api/items/${id}/replies`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1, action: "settled" }) });
  assert.equal(route.status, 400);
  assert.equal(inbox.detail(id).replies.length, 0);

  comments.verify(a, { verdict: "verified" });
  assert.equal(inbox.item(id).state, "needs_attention", "one marker verified of two: it still waits");
  comments.verify(b, { verdict: "still-wrong", note: "Still hidden behind the fat layer." });
  assert.equal(inbox.item(id).state, "needs_attention", "a still-wrong verdict leaves it waiting");
  assert.equal(comments.get(b).status, "working", "the marker's own thread carries the feedback");
  comments.setStatus(b, { status: "fixed", note: "Wires drawn on top", commit: "def5678" });
  const before = [comments.thread(a).entries.length, comments.thread(b).entries.length];
  comments.verify(b, { verdict: "verified" });

  const item = inbox.item(id);
  assert.equal(item.state, "resolved", "it left Needs you on its own");
  const detail = inbox.detail(id);
  assert.deepEqual(detail.replies.map((r) => [r.action, r.state, r.revision]), [["settled", "queued", 1]]);
  assert.equal(detail.replies[0]!.text, `Every marker it presents is verified: ${a}, ${b}.`, "it names the comment ids");
  assert.equal(founderDecision(db, id, 1), null, "no Accept: a pipeline approval never reads it");
  assert.ok(!inbox.task(item.taskId).lastAcceptedMilestone, "nor is it the last accepted milestone");
  assert.equal(Number(db.prepare("SELECT automatic FROM replies WHERE item_id = ?").get(id)!.automatic), 0, "never approve-all's");
  const events = detail.history.map((h) => [h.kind, h.actor]);
  assert.ok(events.some(([k, a]) => k === "item.settled_by_markers" && a === "system"));
  assert.ok(!events.some(([k]) => k === "reply.queued"), "not logged as anyone's answer");
  assert.deepEqual([comments.thread(a).entries.length, comments.thread(b).entries.length], before.map((n, i) => n + (i === 1 ? 1 : 0)), "settling adds nothing to a marker");
  assert.deepEqual([comments.get(a).verification, comments.get(b).verification], ["verified", "verified"]);

  // The team gets it through the normal delivery, read as the office settling it from the founder's verdicts: typed
  // into the lead's pane with the office's origin, never the founder's, and delivered.
  await world.messages.deliver(world.state());
  const settledTurn = typed.find((x) => x.said?.by === "office");
  assert.deepEqual([settledTurn?.pane, settledTurn?.said], ["p1", { by: "office", about: "marker-verdicts" }]);
  assert.ok(!typed.some((x) => x.said?.by === "founder" && x.text.includes("settled")), "never typed as the founder's");
  assert.equal(inbox.detail(id).replies[0]!.state, "delivered");
  const reply = inbox.detail(id).replies[0]!;
  const pending: PendingReply = {
    deliveryId: reply.id, itemId: id, itemKey: item.key, itemTitle: item.title, itemType: "milestone", revision: 1, action: "settled",
    choice: null, choiceLabel: null, text: reply.text, images: [], createdAt: reply.createdAt, thread: "t0000abcd",
  };
  const v1 = formatReply(pending);
  assert.equal(settledTurn?.text, v1, "a session on talk v1 reads it as formatReply says");
  assert.match(v1, /^\[Review inbox\] Your milestone "Limbs read clearly" \(key limbs-read-clearly, revision 1\) is settled by the founder's verdicts on the markers it presents\./);
  assert.match(v1, new RegExp(`${a}, ${b}`));
  assert.match(v1, /without an Accept and answers nothing else/);
  assert.doesNotMatch(v1, /The founder wrote|Milestone accepted|waiting on the card/);
  const v2 = replyTurn(pending);
  assert.match(v2, /^<office kind=notice thread=\S+ from=office authority=office about=marker-verdicts>/, "the office's notice, never a founder answer");
  assert.doesNotMatch(v2, /authority=founder|kind=answer/);
  assert.throws(() => inbox.answer(id, { revision: 1, action: "settled" }), /this item is resolved/);

  // Settled once: the same verdicts again, or the sweep, add nothing.
  comments.verify(b, { verdict: "verified" });
  assert.equal(markers.sweep(), 0);
  assert.equal(inbox.detail(id).replies.length, 1);
});

test("a milestone that names page comments makes no card, is kept whole, and a verdict either way changes nothing in Needs you", async (t) => {
  const { db, inbox, auto, comments, markers, fixed, submit } = await office(t);
  auto.setEnabled(true);
  const [a, b] = [fixed(), fixed(undefined, "The disc wires are hidden.")];
  const { status, body } = await submit({ markers: [a, b, a], pages: ["Limbs=http://localhost:3000/ecg"] });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.shown, { comments: [a, b], notFixed: [], pictures: 0 });
  assert.deepEqual(markers.of(body.itemId), [a, b], "linked once each, in the order named");
  const { item, replies, history } = inbox.detail(body.itemId);
  assert.deepEqual([item.state, item.context, item.fixed, item.pages.length], ["resolved", "They overlapped.", "Labels moved.", 1], "nothing it wrote is lost");
  assert.equal(replies.length, 0, "nobody answered it, approve-all neither");
  assert.equal(auto.state().count, 0);
  assert.ok(history.some((h) => h.kind === "item.shown_by_comments" && h.actor === "system"));
  assert.equal(founderDecision(db, body.itemId, 1), null, "no Accept");
  comments.verify(a, { verdict: "verified" });
  comments.verify(b, { verdict: "still-wrong", note: "Still hidden." });
  assert.deepEqual([inbox.item(body.itemId).state, inbox.detail(body.itemId).replies.length], ["resolved", 0]);

  // The same submission again is no change and says the same, now with the comment that went back to work.
  const again = await submit({ markers: [a, b, a], pages: ["Limbs=http://localhost:3000/ecg"] });
  assert.deepEqual([again.body.itemId, again.body.changed, again.body.shown], [body.itemId, false, { comments: [a, b], notFixed: [b], pictures: 0 }]);
  // A milestone that names none is approve-all's as before.
  const plain = await submit({ title: "Another step", key: "another" });
  assert.equal(plain.body.shown, undefined);
  assert.deepEqual(inbox.detail(plain.body.itemId).replies.map((r) => r.action), ["accept"]);
});

test("an open card revised to name its comment leaves Needs you, a snoozed one too; one the founder answered is left as it is", async (t) => {
  const { inbox, comments, fixed, submit } = await office(t);
  const a = fixed();
  const open = (await submit({ key: "moon" })).body.itemId;
  assert.equal(inbox.item(open).state, "needs_attention");
  comments.verify(a, { verdict: "still-wrong", note: "It jumps." });
  const revised = await submit({ key: "moon", title: "Limbs (being corrected)", markers: [a] });
  assert.deepEqual([revised.body.itemId, revised.body.revision, revised.body.shown], [open, 2, { comments: [a], notFixed: [a], pictures: 0 }]);
  assert.equal(inbox.item(open).state, "resolved");
  const snoozed = (await submit({ key: "later" })).body.itemId;
  inbox.snooze(snoozed, new Date(Date.now() + 3_600_000).toISOString());
  await submit({ key: "later", markers: [a] });
  assert.equal(inbox.item(snoozed).state, "resolved");

  const answered = (await submit({ key: "told" })).body.itemId;
  inbox.answer(answered, { revision: 1, action: "accept" });
  assert.equal(inbox.shownByComments(answered, 1, [a]), false);
  assert.notEqual(inbox.item(answered).state, "resolved");
});

test("one that also shows other work has a card that says which, and no verdict on its comments closes it", async (t) => {
  const { inbox, comments, markers, fixed, submit } = await office(t);
  const a = fixed();
  const { body } = await submit({ markers: [a], also: "The new torso step, from start to end." });
  assert.equal(body.shown, undefined);
  assert.equal(inbox.item(body.itemId).state, "needs_attention");
  assert.equal(inbox.item(body.itemId).request, "To judge here: The new torso step, from start to end.");
  comments.verify(a, { verdict: "verified" });
  markers.sweep();
  assert.equal(inbox.item(body.itemId).state, "needs_attention", "the other work waits for the founder's own answer");
});

test("words that hold a whole id of the team's own comment, with neither markers nor also, are refused; anything less is no link", async (t) => {
  const { inbox, fixed, submit, other } = await office(t);
  const mine = fixed(); const theirs = fixed(other.id, "Theirs.");
  for (const field of ["title", "request", "context", "fixed"] as const) {
    const out = await submit({ [field]: `Follows ${mine}.` });
    assert.deepEqual([out.status, out.body.code], [409, "marker_or_also"], field);
    assert.match(out.body.error!, new RegExp(`^it names ${mine}: give --marker`));
  }
  assert.equal(inbox.state().items.length, 0, "nothing was stored");
  const passes: Array<[string, Partial<SubmitInput["item"]>]> = [
    ["another team's", { context: `Like ${theirs}.` }], ["unknown", { context: "Like pc-00000000ff." }], ["part of an id", { context: `Like ${mine.slice(0, -1)}.` }],
    ["longer than an id", { context: `Like ${mine}0.` }], ["said to be other work", { context: `Follows ${mine}.`, also: "The step after it." }],
  ];
  for (const [name, item] of passes) {
    const out = await submit({ key: name.replaceAll(/\W/g, "-"), ...item });
    assert.equal(out.status, 200, name);
    assert.equal(inbox.item(out.body.itemId).state, "needs_attention", name);
  }
  assert.equal((await submit({ type: "decide", title: `Is ${mine} next?` })).status, 200, "a decision may name one");
});

test("a marker that is not the submitting team's own comment, or a marker on anything but a milestone, is refused and nothing is stored", async (t) => {
  const { inbox, fixed, submit, other } = await office(t);
  const theirs = fixed(other.id, "Their comment.");
  const mine = fixed();
  const count = () => inbox.state().items.length;
  const refusals: Array<[Partial<SubmitInput["item"]>, SessionInput | undefined, number, RegExp, string?]> = [
    [{ markers: [mine, theirs] }, undefined, 409, new RegExp(`${theirs} is another team's page comment`), "marker_not_yours"],
    [{ markers: [mine] }, { harness: "pi", sessionId: "loner" }, 409, /this session is on no team/, "marker_not_yours"],
    [{ type: "decide", title: "Which label?", markers: [mine] }, undefined, 400, /only a milestone names the markers it presents; a decide takes no --marker/],
    [{ type: "decide", title: "Which label?", also: "More." }, undefined, 400, /only a milestone says what else it shows; a decide takes no --also/],
    [{ markers: ["pc-00000000ff"] }, undefined, 404, /no page comment pc-00000000ff/],
    [{ markers: ["#12"] }, undefined, 400, /item\.markers\.0: must be a page comment id \(pc-…\)/],
  ];
  for (const [item, session, status, error, code] of refusals) {
    const out = await submit(item, session);
    assert.equal(out.status, status, JSON.stringify(out.body));
    assert.match(out.body.error ?? "", error);
    if (code) assert.equal(out.body.code, code);
  }
  assert.equal(count(), 0, "nothing was stored");
});

test("a card linked before that the founder answers first is unaffected and changes no marker; a revision naming none is linked to none", async (t) => {
  const { inbox, comments, markers, fixed, submit, linkedBefore } = await office(t);
  const a = fixed();
  const answered = await linkedBefore({}, [a]);
  const accept = inbox.answer(answered, { revision: 1, action: "accept" });
  assert.equal(comments.get(a).verification, null, "his Accept verifies no marker");
  // Even when his Accept could not be delivered and the card is back in Needs you, it is his answer that stands.
  inbox.pendingReplies(LEAD, "pull");
  inbox.acknowledge(LEAD, accept.id, "the session could not take it");
  assert.equal(inbox.item(answered).state, "needs_attention");
  comments.verify(a, { verdict: "verified" });
  assert.deepEqual(inbox.detail(answered).replies.map((r) => [r.action, r.state]), [["accept", "failed"]], "his own answer stands alone");
  assert.equal(inbox.item(answered).state, "needs_attention");

  const b = fixed(undefined, "Another one.");
  const first = await linkedBefore({ title: "Disc wires", key: "disc" }, [b]);
  const revised = await submit({ title: "Disc wires", key: "disc", fixed: "Wires drawn on top." });
  assert.deepEqual([revised.body.itemId, revised.body.revision], [first, 2]);
  assert.deepEqual(markers.of(first), []);
  comments.verify(b, { verdict: "verified" });
  assert.equal(inbox.item(first).state, "needs_attention");
});

test("a settle a missed event left is caught by the sweep; a pipeline's revision is never settled nor closed", async (t) => {
  const { db, inbox, comments, markers, fixed, linkedBefore } = await office(t);
  const a = fixed();
  const id = await linkedBefore({}, [a]);
  comments.listeners.clear(); // the event is missed (a crash between the verdict and its listener)
  comments.verify(a, { verdict: "verified" });
  assert.equal(inbox.item(id).state, "needs_attention");
  assert.equal(markers.sweep(), 1);
  assert.equal(inbox.item(id).state, "resolved");

  // A revision a pipeline run presented for its "Founder approves" step needs his own Accept, which a resolved item cannot take.
  const b = fixed(undefined, "Piped.");
  const piped = await linkedBefore({ title: "Piped step", key: "piped" }, [b]);
  db.exec("PRAGMA foreign_keys = OFF");
  db.prepare("INSERT INTO pipeline_item_bindings (item_id, revision, run_id, fingerprint) VALUES (?, 1, 'run-1', 'f')").run(piped);
  db.exec("PRAGMA foreign_keys = ON");
  comments.verify(b, { verdict: "verified" });
  assert.equal(markers.sweep(), 0);
  assert.equal(inbox.settleByMarkers(piped, 1, [b]), null);
  assert.equal(inbox.shownByComments(piped, 1, [b]), false);
  assert.deepEqual(markers.check(null, { type: "milestone", title: `Piped ${b}` }, true), [], "nor is it asked about an id in its words");
  assert.deepEqual([inbox.item(piped).state, inbox.detail(piped).replies.length], ["needs_attention", 0]);
});

test("`inbox milestone --marker` (repeatable) and --also say what the comments show and what needs a card; the milestone tool takes both", async (t) => {
  const { inbox, markers, fixed, base, other } = await office(t);
  const [a, b] = [fixed(), fixed(undefined, "Second.")];
  const cli = (args: string[]) => new Promise<{ code: number; out: string }>((done) => {
    const env: NodeJS.ProcessEnv = { ...process.env, INBOX_URL: base };
    for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "HERDR_PANE_ID", "PI_SESSION_FILE"]) delete env[k];
    execFile(process.execPath, ["bin/inbox", ...args, "--harness", "pi", "--session", "lead"], { env }, (err, stdout, stderr) => done({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
  });
  const out = await cli(["milestone", "Limbs read clearly", "--context", "They overlapped.", "--fixed", "Labels moved.", "--marker", a, "--marker", b]);
  assert.equal(out.code, 0, out.out);
  assert.match(out.out, new RegExp(`No card: page comments ${a}, ${b} show it, and the founder judges it there\\. It is kept in the history\\.`));
  assert.doesNotMatch(out.out, /Keep going/, "there is no answer to wait for");
  assert.equal(inbox.state().items.filter((i) => i.state === "needs_attention").length, 0);
  const more = await cli(["milestone", "Torso", "--context", "x.", "--fixed", "y.", "--marker", a, "--also", "The torso step."]);
  assert.equal(more.code, 0, more.out);
  assert.equal(inbox.state().items.find((i) => i.title === "Torso")!.request, "To judge here: The torso step.");
  const pictured = await cli(["milestone", "Pictured", "--context", "x.", "--fixed", "y.", "--marker", a, "--screenshot", "test/fixtures-none.png"]);
  assert.notEqual(pictured.code, 0, "a picture that is not there is refused as ever");
  const file = join(mkdtempSync(join(tmpdir(), "marker-shot-")), "shot.png");
  writeFileSync(file, "png");
  t.after(() => rmSync(dirname(file), { recursive: true, force: true }));
  const shot = await cli(["milestone", "Pictured", "--context", "x.", "--fixed", "y.", "--marker", a, "--screenshot", file]);
  assert.match(shot.out, new RegExp(`The founder sees only what is on the comment, not the picture or video given here\\. Put them there with a reply on it: the comment tool's media, or inbox comment reply ${a} "what it shows" --image FILE`));
  const theirs = fixed(other.id, "Theirs.");
  const refused = await cli(["milestone", "Theirs", "--context", "x.", "--fixed", "y.", "--marker", theirs]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.out, /another team's page comment/);
  const help = await cli(["milestone", "--help"]);
  assert.match(help.out, /A fix that belongs to a page comment is shown by the comment, not by a card: name it with --marker\./);

  // The talk-v2 milestone tool: the same field, a malformed id refused before anything reaches the office.
  const tool = OFFICE_TOOLS.find((x) => x.name === "milestone")!;
  const options = { baseUrl: base, session: LEAD };
  const context: ToolContext = { client: createAgentClient(options), request: createAgentRequest(options), session: LEAD, callId: "toolu_1" };
  const bad = await runTool(tool, { title: "Disc", context: "why", fixed: "what", markers: ["12"] }, context);
  assert.equal(bad.isError, true);
  assert.match(String(JSON.parse(bad.text).refused), /^markers: "12" is not a page comment id \(pc-…\)$/);
  const run = async (more: object) => JSON.parse((await runTool(tool, { title: "Disc", context: "why", fixed: "what", markers: [b], ...more }, context)).text) as { item: string; state: string; shown?: string };
  const shown = await run({});
  assert.deepEqual(markers.of(shown.item), [b]);
  assert.equal(shown.state, "closed");
  assert.match(shown.shown!, new RegExp(`^No card: page comment ${b} shows it`));
  const card = await run({ key: "disc-2", also: "The disc step." });
  assert.deepEqual([card.state, card.shown, inbox.item(card.item).state], ["open", undefined, "needs_attention"]);
});
