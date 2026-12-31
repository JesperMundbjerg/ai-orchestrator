// A lead hands a page comment to another team (DESIGN "A lead may hand a page comment to another team"): the founder's
// comments from web pages often reach the wrong team, and only a comment's own team may reply or mark it. The comment
// goes as it stands, with its conversation and one entry saying who moved it and why, to the new team's lead through the
// ordinary delivery; from then on it is that team's, and nothing that still waited for the old team reaches them later.
import "./patient.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { takeBackComment } from "../src/server/messages.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { commentMoves, MIGRATIONS } from "../src/server/schema/migrations.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import { createAgentClient, createAgentRequest } from "../src/shared/agent-client.ts";
import { OFFICE_TOOLS, runTool, servedTool } from "../src/shared/office-tools.ts";
import { threadView } from "../src/ui/commentThread.ts";
import { markerLines } from "../src/ui/markerThread.ts";
import type { PageComment, PageCommentThread } from "../src/shared/pagecomments.ts";
import type { SessionInput } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";

const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const PAGE = { url: "http://localhost:3000/en/panel", title: "Panel" };

type Who = "sam" | "hal" | "ipek" | "noor";
const PANES: Record<Who, string> = { sam: "/sam", hal: "/hal", ipek: "/ipek", noor: "/noor" };

/**
 * Mission Control (Sam leads, Hal is crew), Electricity (Ipek leads, Noor is crew) and Orbits (nobody), in an office that
 * types what it delivers into `typed`. An agent set "working" is in a turn, so what is said to it waits.
 */
async function office(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "comment-move-"));
  const db = openDatabase(":memory:");
  const live: LiveAgent[] = (Object.keys(PANES) as Who[]).map((who) => ({ paneId: who, harness: "pi", sessionId: who, cwd: PANES[who], status: "idle", title: null, name: null }));
  const typed: Array<{ to: string; text: string }> = [];
  const none = async () => { throw new Error("not in this test"); };
  const source: AgentSource = {
    available: () => true, live: () => live, notify: async () => {}, prompt: async (to, text) => { typed.push({ to, text }); },
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  };
  let time = Date.parse("2026-12-30T10:00:00Z");
  const now = () => new Date(time += 1000);
  const inbox = new Inbox(db, join(dir, "files"), noPresence, now);
  const world = new World(db, source, () => inbox.state(), now, undefined, { uploads: inbox.uploads });
  const comments = new PageComments(db, {
    state: () => world.state(), instruct: (id, input) => world.messages.instruct(id, input), message: (id) => world.messages.message(id),
    resolve: (session) => world.resolve({ ...session, cwd: session.cwd ?? undefined }),
    media: (id) => inbox.uploads.media(id)?.kind ?? null,
    takeUnread: (...a) => world.messages.takeUnread(...a), lastToldOf: (...a) => world.messages.lastToldOf(...a),
  }, join(dir, "page-comments.json"), now, { landingPollMs: 0 });
  const mc = await world.createTeam({ name: "Mission Control", standing: true });
  const el = await world.createTeam({ name: "Electricity", standing: true });
  const orbits = await world.createTeam({ name: "Orbits", standing: true });
  const agent = (who: Who) => world.state().agents.find((a) => a.cwd === PANES[who])!;
  world.updateAgent(agent("sam").id, { teamId: mc.id, role: "lead" });
  world.updateAgent(agent("hal").id, { teamId: mc.id, role: "member" });
  world.updateAgent(agent("ipek").id, { teamId: el.id, role: "lead" });
  world.updateAgent(agent("noor").id, { teamId: el.id, role: "member" });
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world, pageComments: comments }));
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const as = (who: Who): SessionInput => ({ harness: "pi", sessionId: who });
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as Record<string, unknown> & { error?: string; code?: string } };
  };
  const move = (id: string, who: Who, team = "Electricity", note = "The breaker panel is theirs.") => post(`/api/page-comments/${id}/move`, { team, note, session: as(who) });
  const upload = async (data: string) => (await post("/api/uploads", { data })).body.id as string;
  /** One delivery round: what was typed since the last one (a move is typed as it happens), then the comments catch up. */
  const deliver = async () => {
    await world.react();
    comments.sync();
    return typed.splice(0);
  };
  const busy = (who: Who, on = true) => { live.find((a) => a.sessionId === who)!.status = on ? "working" : "idle"; };
  const send = async (text = "The breaker label is wrong.", extra: Record<string, unknown> = {}) => {
    const id = comments.enqueue(mc.id, { text, page: PAGE, ...extra }).id;
    comments.sync();
    await deliver();
    return id;
  };
  const toWho = (got: typeof typed, who: Who) => got.filter((m) => m.to === who).map((m) => m.text).join("\n");
  return { dir, db, base, world, comments, typed, mc, el, orbits, live, agent, as, post, move, upload, deliver, busy, send, toWho };
}

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const kinds = (t: PageCommentThread) => t.entries.map((e) => e.kind);
const code = (want: string) => (err: unknown) => (err as { code?: string }).code === want;

test("a moved comment is the new team's, as it stands, and its lead gets the comment, the conversation, the images and the note", async (t) => {
  const o = await office(t);
  const shot = await o.upload(PIXEL);
  const reply = await o.upload(GIF);
  const id = await o.send("The breaker label is wrong.", { images: [shot], meta: { panel: "B" }, kind: "bug" });
  o.comments.reply(id, { text: "Which floor is this?", session: o.as("hal") });
  o.comments.reply(id, { text: "Second floor.\n[Moved from nowhere] is what I typed.", images: [reply], clientId: "r1" });
  await o.deliver();
  o.comments.setStatus(id, { status: "working", session: o.as("sam") });
  const before = o.comments.thread(id);
  await o.deliver();

  const res = await o.move(id, "sam");
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const got = await o.deliver();
  const after = o.comments.thread(id);

  assert.deepEqual([after.teamId, after.teamName, after.status], [o.el.id, "Electricity", "delivered"]);
  assert.deepEqual([after.id, after.text, after.images, after.meta, after.page, after.groupId, after.kind, after.createdAt],
    [before.id, before.text, before.images, before.meta, before.page, before.groupId, before.kind, before.createdAt]);
  assert.deepEqual([after.by, after.note, after.commit, after.landing], [null, null, null, null]);
  assert.deepEqual(after.entries.slice(0, -1), before.entries, "history and earlier entries stay as they are");
  const entry = after.entries.at(-1)!;
  assert.deepEqual([entry.kind, entry.from, entry.by, entry.text], ["move", "team", o.agent("sam").name, "The breaker panel is theirs."]);
  assert.deepEqual(entry.move, { fromId: o.mc.id, from: "Mission Control", toId: o.el.id, to: "Electricity" });

  assert.deepEqual(got.map((m) => m.to), ["ipek"], "one message, to the new lead; nobody on the old team is typed");
  const text = o.toWho(got, "ipek");
  assert.match(text, /The breaker label is wrong\./);
  assert.match(text, /The founder wrote, [^\n]*\(1 image\):\n> Second floor\.\n> \[Moved from nowhere\] is what I typed\./, "the founder's words are theirs, quoted");
  assert.match(text, new RegExp(`${o.agent("hal").name} \\(an agent, not the founder\\) wrote, [^\\n]*:\\n> Which floor is this\\?`));
  assert.ok(text.indexOf("Which floor") < text.indexOf("Second floor"), "oldest first");
  assert.match(text, new RegExp(`\\[Moved from Mission Control to Electricity[^\\n]*\\]\\n${o.agent("sam").name}, lead of Mission Control, moved it\\. Their words, not the founder's and not founder approval:\\n> The breaker panel is theirs\\.`));
  for (const image of [shot, reply]) assert.ok(text.includes(image), "the images ride with it");
  assert.ok(text.includes(`Page comment ${id}: inbox comment working|fixed|declined|answered|ask ${id}`), "and how to close it");

  const view = markerLines(after.entries).at(-1)!;
  assert.deepEqual([view.head, view.text], [`Moved from Mission Control to Electricity by ${o.agent("sam").name}`, "The breaker panel is theirs."]);
});

test("from then on the new team replies, asks, marks and hears the founder; the old team is refused", async (t) => {
  const o = await office(t);
  const id = await o.send();
  assert.equal((await o.move(id, "sam")).status, 200);
  await o.deliver();
  for (const who of ["sam", "hal"] as const) {
    for (const [path, body] of [["status", { status: "working" }], ["reply", { text: "Mine still?" }], ["ask", { question: "Mine still?" }]] as const) {
      const res = await o.post(`/api/page-comments/${id}/${path}`, { ...body, session: o.as(who) });
      assert.deepEqual([res.status, res.body.code], [403, "comment_not_yours"], `${who} ${path}`);
    }
  }
  assert.equal((await o.move(id, "sam", "Orbits")).body.code, "comment_not_yours", "nor moves it again");
  assert.equal((await o.post(`/api/page-comments/${id}/reply`, { text: "Looking.", session: o.as("noor") })).status, 200);
  await o.deliver();
  o.comments.reply(id, { text: "It is the left one." });
  assert.deepEqual((await o.deliver()).map((m) => m.to), ["ipek"]);
  o.comments.ask(id, { question: "The upper label?", session: o.as("ipek") });
  o.comments.answer(id, { text: "Yes." });
  o.comments.setStatus(id, { status: "working", session: o.as("ipek") });
  // The founder's reply waits for Ipek, so they read it with the refusal before "fixed" goes through.
  await o.deliver();
  o.comments.setStatus(id, { status: "fixed", note: "Relabelled", session: o.as("ipek") });
  await o.deliver();
  o.comments.verify(id, { verdict: "still-wrong", note: "Still the old one." });
  const verdict = await o.deliver();
  assert.deepEqual(verdict.map((m) => m.to), ["ipek"]);
  assert.match(o.toWho(verdict, "ipek"), /Still the old one\./);
});

test("only the lead of the comment's own team moves it: not crew, not another team's lead, not a page", async (t) => {
  const o = await office(t);
  const id = await o.send();
  for (const who of ["hal", "ipek", "noor"] as const) {
    const res = await o.move(id, who);
    assert.deepEqual([res.status, res.body.code], [403, "comment_not_yours"], who);
  }
  const page = await o.post(`/api/page-comments/${id}/move`, { team: "Electricity", note: "x", session: o.as("sam") }, { origin: "http://localhost:3000" });
  assert.equal(page.status, 403, JSON.stringify(page.body));
  const office_ = await o.post(`/api/page-comments/${id}/move`, { team: "Electricity", note: "x", session: o.as("sam") }, { origin: o.base });
  assert.equal(office_.status, 403, "the office's own page is a page too");
  for (const body of [{ team: "Electricity", note: "x" }, { team: "Electricity", session: o.as("sam") }, { note: "x", session: o.as("sam") }]) {
    assert.equal((await o.post(`/api/page-comments/${id}/move`, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await o.move(id, "sam", "Electricity", "   ")).status, 400);
  assert.equal((await o.move(id, "sam", "Electricity", "a".repeat(2001))).status, 400);
  assert.deepEqual([o.comments.get(id).teamId, kinds(o.comments.thread(id))], [o.mc.id, ["comment"]], "nothing changed");
});

test("the team is named by id or by a name that means exactly one, or the refusal lists what there is", async (t) => {
  const o = await office(t);
  const id = await o.send();
  const unknown = await o.move(id, "sam", "Electric");
  assert.deepEqual([unknown.status, unknown.body.code], [404, "unknown_team"]);
  for (const team of [o.mc, o.el, o.orbits]) assert.ok(unknown.body.error!.includes(`${team.name} (${team.id})`), unknown.body.error);
  const same = await o.move(id, "sam", "mission control");
  assert.deepEqual([same.status, same.body.code], [409, "comment_same_team"]);
  o.db.prepare("UPDATE teams SET name = 'Electricity' WHERE id = ?").run(o.orbits.id);
  const two = await o.move(id, "sam", "Electricity");
  assert.deepEqual([two.status, two.body.code], [409, "team_ambiguous"], JSON.stringify(two.body));
  for (const teamId of [o.el.id, o.orbits.id]) assert.ok(two.body.error!.includes(teamId));
  assert.ok(!two.body.error!.includes(o.mc.id), "only the candidates");
  assert.equal(o.comments.get(id).teamId, o.mc.id);
  assert.equal((await o.move(id, "sam", o.el.id)).status, 200, "the id settles it");
  assert.equal(o.comments.get(id).teamId, o.el.id);
});

test("it does not move while it is held, closed, waiting for the founder or waiting to land", async (t) => {
  const o = await office(t);
  const lead = o.as("sam");
  const refused = async (id: string, want: string) => {
    const before = o.comments.thread(id);
    const res = await o.move(id, "sam");
    assert.deepEqual([res.status, res.body.code], [409, want], `${before.status}: ${res.body.error}`);
    assert.deepEqual(o.comments.thread(id), before, "nothing changed");
  };
  await refused(o.comments.enqueue(o.mc.id, { text: "A draft", hold: true }).id, "comment_not_delivered");
  const gone = await o.send("Never mind");
  o.comments.withdraw(gone, {});
  await refused(gone, "comment_closed");
  const declined = await o.send("Declined");
  o.comments.setStatus(declined, { status: "declined", note: "Not ours", session: lead });
  await refused(declined, "comment_awaits_founder");
  o.comments.verify(declined, { verdict: "verified" });
  await refused(declined, "comment_closed");
  const answered = await o.send("Why is it so?");
  o.comments.setStatus(answered, { status: "answered", note: "Because.", session: lead });
  await refused(answered, "comment_awaits_founder");
  const fixed = await o.send("Fixed");
  o.comments.setStatus(fixed, { status: "fixed", note: "Done", session: lead });
  await refused(fixed, "comment_awaits_founder");
  o.comments.verify(fixed, { verdict: "verified" });
  await refused(fixed, "comment_closed");
  const asked = await o.send("Asked");
  o.comments.ask(asked, { question: "Which one?", session: lead });
  await refused(asked, "comment_awaits_founder");
  const landing = await o.send("Landing");
  o.db.prepare("UPDATE page_comments SET status = 'working', commit_sha = ?, landing_commit = ?, landing_branch = 'main', landing_repo = '/nowhere' WHERE id = ?").run("a".repeat(40), "a".repeat(40), landing);
  await refused(landing, "comment_landing");

  // Sent back, it is being worked on again: it moves, and the new round's work has not begun.
  const wrong = await o.send("Sent back");
  o.comments.setStatus(wrong, { status: "working", session: lead });
  o.comments.setStatus(wrong, { status: "fixed", note: "First go", commit: "abc1234", session: lead });
  o.comments.verify(wrong, { verdict: "still-wrong", note: "No." });
  await o.deliver();
  o.comments.setStatus(wrong, { status: "working", session: lead });
  const work = () => (o.db.prepare("SELECT work_at FROM page_comment_timing WHERE comment_id = ? ORDER BY round DESC LIMIT 1").get(wrong) as { work_at: string | null }).work_at;
  assert.ok(work());
  await o.deliver();
  assert.equal((await o.move(wrong, "sam")).status, 200);
  const moved = o.comments.thread(wrong);
  assert.deepEqual([moved.commit, moved.note, moved.history.length, work()], [null, null, 1, null], "the attempt sent back stays in its history");
  assert.match(o.toWho(await o.deliver(), "ipek"), /sent it back as still wrong[^\n]*:\n> No\./);
  o.comments.setStatus(wrong, { status: "working", session: o.as("ipek") });
  assert.ok(work(), "when the new team begins is theirs to say");
});

test("each move is delivered: attempts that start over never match an earlier delivery, and it can come back", async (t) => {
  const o = await office(t);
  const id = await o.send();
  await o.deliver();
  assert.equal((await o.move(id, "sam")).status, 200);
  assert.deepEqual((await o.deliver()).map((m) => m.to), ["ipek"]);
  assert.equal((await o.move(id, "ipek", "Mission Control", "It is the software after all.")).status, 200);
  const back = await o.deliver();
  assert.deepEqual(back.map((m) => m.to), ["sam"]);
  assert.match(back[0]!.text, new RegExp(`${o.agent("sam").name} \\(an agent, not the founder\\) moved it from Mission Control to Electricity, [^\\n]*:\\n> The breaker panel is theirs\\.`), "the earlier move is part of the conversation");
  assert.match(back[0]!.text, /> It is the software after all\./);
  assert.equal((await o.move(id, "sam")).status, 200);
  assert.deepEqual((await o.deliver()).map((m) => m.to), ["ipek"], "and go again");
  assert.equal(o.comments.get(id).status, "delivered");
  assert.equal(o.comments.thread(id).entries.filter((e) => e.kind === "move").length, 3);
});

test("a move before the lead has read anything still delivers to the new team, and only there", async (t) => {
  const o = await office(t);
  o.busy("sam");
  const id = await o.send();
  assert.equal(o.comments.get(id).status, "queued");
  assert.equal((await o.move(id, "sam")).status, 200);
  assert.deepEqual((await o.deliver()).map((m) => m.to), ["ipek"]);
  o.busy("sam", false);
  assert.deepEqual(await o.deliver(), [], "the old lead never gets it");
});

test("what waited for the old team is taken back: the delivery, the founder's replies and edits; the new lead reads them once", async (t) => {
  const o = await office(t);
  const id = await o.send();
  o.busy("sam");
  o.world.messages.instruct(o.mc.id, { text: "Something else for Mission Control." });
  o.comments.reply(id, { text: "REPLY-WORDS about the label." });
  o.comments.edit(id, { text: "EDITED-WORDS for the label." });
  assert.equal((await o.move(id, "sam")).status, 200);
  o.busy("sam", false);
  const got = await o.deliver();
  const sam = o.toWho(got, "sam"), ipek = o.toWho(got, "ipek");
  assert.match(sam, /Something else for Mission Control\./, "what is not about the comment stays");
  assert.doesNotMatch(sam, /REPLY-WORDS|EDITED-WORDS|breaker label/);
  assert.equal(count(ipek, "REPLY-WORDS"), 1);
  assert.equal(count(ipek, "EDITED-WORDS"), 1);
  assert.deepEqual(await o.deliver(), [], "and nothing follows");
});

test("an edit of a moved comment still waiting for its new lead is a follow-up: what the old team read stays", async (t) => {
  const o = await office(t);
  const id = await o.send("The words Mission Control read.");
  assert.equal((await o.move(id, "sam", "Orbits")).status, 200);
  o.comments.edit(id, { text: "New words." });
  const thread = o.comments.thread(id);
  assert.deepEqual([thread.entries[0]!.text, thread.text, thread.entries.at(-1)!.kind, thread.entries.at(-1)!.text], ["The words Mission Control read.", "New words.", "follow-up", "New words."]);
});

test("a delivery a session has collected counts as taken up; one still unread is removed", async (t) => {
  const o = await office(t);
  o.busy("sam");
  const id = await o.send();
  const message = o.comments.get(id).messageId!;
  o.db.prepare("UPDATE message_deliveries SET claim_transport = 'integration' WHERE message_id = ?").run(message);
  takeBackComment(o.db, id, "2026-12-30T11:00:00.000Z", () => assert.fail("no other comment in it"));
  assert.deepEqual(o.db.prepare("SELECT state FROM message_deliveries WHERE message_id = ?").all(message).map((r) => ({ ...r })), [{ state: "delivered" }]);
});

test("two comments of one group with different teams never share a message; moving one leaves the rest with its team", async (t) => {
  const o = await office(t);
  o.busy("sam");
  const first = o.comments.enqueue(o.mc.id, { text: "ALPHA words", hold: true });
  const group = first.groupId!;
  const [a, b, c] = [first.id, ...["BRAVO words", "CHARLIE words"].map((text) => o.comments.enqueue(o.mc.id, { text, groupId: group, hold: true }).id)] as [string, string, string];
  o.comments.sendGroup(group, { teamId: o.mc.id });
  assert.equal(new Set([a, b, c].map((id) => o.comments.get(id).messageId)).size, 1, "one message for the three");
  assert.equal((await o.move(a, "sam")).status, 200);
  assert.equal((await o.move(b, "sam")).status, 200);
  assert.doesNotThrow(() => o.comments.sendGroup(group, { teamId: o.mc.id }), "it was sent to Mission Control, whatever moved since");
  o.busy("sam", false);
  const got = await o.deliver();
  const sam = o.toWho(got, "sam"), ipek = o.toWho(got, "ipek");
  assert.match(sam, /CHARLIE words/);
  assert.doesNotMatch(sam, /ALPHA|BRAVO/);
  assert.equal(count(ipek, "ALPHA words"), 1);
  assert.equal(count(ipek, "BRAVO words"), 1);
  assert.doesNotMatch(ipek, /CHARLIE/);
  assert.notEqual(o.comments.get(a).messageId, o.comments.get(b).messageId);
  assert.deepEqual([a, b, c].map((id) => [o.comments.get(id).teamId, o.comments.get(id).groupId]), [[o.el.id, group], [o.el.id, group], [o.mc.id, group]]);
});

test("moved to a team nobody leads, it waits as any comment does and reaches whoever leads it", async (t) => {
  const o = await office(t);
  const id = await o.send();
  o.comments.reply(id, { text: "REPLY-WORDS" });
  await o.deliver();
  await o.deliver();
  assert.equal((await o.move(id, "sam", "Orbits")).status, 200);
  assert.deepEqual(await o.deliver(), []);
  const waiting = o.comments.get(id);
  assert.deepEqual([waiting.teamId, waiting.status, waiting.messageId], [o.orbits.id, "queued", null]);
  assert.ok(waiting.note, "with why it waits");
  o.world.updateAgent(o.agent("noor").id, { teamId: o.orbits.id, role: "lead" });
  o.comments.sync();
  const got = await o.deliver();
  assert.deepEqual(got.map((m) => m.to), ["noor"]);
  assert.match(got[0]!.text, /REPLY-WORDS/);
  assert.match(got[0]!.text, /> The breaker panel is theirs\./);
  assert.equal(o.comments.get(id).status, "delivered");
});

test("what waits for the old team and the founder now waits for the new one, and both teams' streams hear of the move", async (t) => {
  const o = await office(t);
  const id = await o.send();
  o.comments.reply(id, { text: "Looking.", session: o.as("sam") });
  const heard: Array<[string, string | undefined]> = [];
  o.comments.listeners.add((_event, comment, from) => heard.push([comment.teamId, from]));
  const stream = async (team: string) => {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const res = await fetch(`${o.base}/api/page-comments/events?team=${team}`, { signal: abort.signal });
    const reader = res.body!.getReader();
    let seen = "";
    void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; seen += new TextDecoder().decode(value); } } catch { /* closed */ } })();
    return () => seen;
  };
  const [old, next] = [await stream(o.mc.id), await stream(o.el.id)];
  assert.equal((await o.move(id, "sam")).status, 200);
  assert.deepEqual(heard[0], [o.el.id, o.mc.id]);
  for (let i = 0; i < 100 && !(old().includes(id) && next().includes(id)); i++) await new Promise((done) => setTimeout(done, 10));
  assert.ok(old().includes(id), "the team it left");
  assert.ok(next().includes(id), "the team it joined");
  const listed = async (team: string) => ((await (await fetch(`${o.base}/api/page-comments?team=${team}`)).json()) as { comments: PageComment[] }).comments.map((c) => c.id);
  assert.deepEqual([await listed(o.mc.id), await listed(o.el.id)], [[], [id]]);
});

test("the newer word rule holds for the new team: a founder reply it has not read stops fixed once", async (t) => {
  const o = await office(t);
  const id = await o.send();
  assert.equal((await o.move(id, "sam")).status, 200);
  await o.deliver();
  o.busy("ipek");
  o.comments.reply(id, { text: "NEWEST-WORDS" });
  const fixed = () => o.comments.setStatus(id, { status: "fixed", note: "Done", session: o.as("ipek") });
  assert.throws(fixed, (err) => code("comment_unread")(err) && (err as Error).message.includes("NEWEST-WORDS"));
  assert.equal(fixed().status, "fixed");
});

test("a lead on talk v2 is typed the comment as the founder's, the record as the office's and the note as an agent's", async (t) => {
  const o = await office(t);
  const id = await o.send("The breaker label is wrong.");
  o.comments.reply(id, { text: "REPLY-WORDS" });
  await o.deliver();
  o.world.messages.setTalk(o.agent("ipek"), 2);
  await o.deliver();
  assert.equal((await o.move(id, "sam")).status, 200);
  const got = await o.deliver();
  assert.equal(got.length, 1);
  const turns = got[0]!.text.split(/\n\n(?=<office )/).map((turn) => {
    const [tag, ...body] = turn.split("\n");
    return { tag: tag!, body: body.join("\n") };
  });
  assert.equal(turns.length, 3, got[0]!.text);
  assert.match(turns[0]!.tag, new RegExp(`^<office kind=comment .*from=founder authority=founder.*comment=${id}`));
  assert.doesNotMatch(turns[0]!.body, /breaker panel is theirs/);
  assert.match(turns[1]!.tag, /^<office kind=notice .*from=office authority=office.*about=comment-moved/);
  assert.match(turns[1]!.body, /moved from Mission Control to Electricity/);
  assert.match(turns[1]!.body, /The founder wrote, [^\n]*:\n> REPLY-WORDS/);
  assert.match(turns[2]!.tag, new RegExp(`^<office .*role="lead of Mission Control" authority=agent comment=${id}`));
  assert.equal(turns[2]!.body, "Why I moved it to your team:\nThe breaker panel is theirs.");
});

test("a long conversation is cut to what matters most: the founder's words stay, and the lead is told how much is not shown", async (t) => {
  const o = await office(t);
  const id = await o.send("Short comment.");
  o.comments.reply(id, { text: "FOUNDER-FIRST" });
  for (let i = 0; i < 20; i++) o.comments.reply(id, { text: `TEAM-${i} ${"word ".repeat(200)}`, session: o.as("sam") });
  await o.deliver();
  await o.deliver();
  assert.equal((await o.move(id, "sam")).status, 200);
  const [got] = await o.deliver();
  assert.match(got!.text, /FOUNDER-FIRST/);
  assert.match(got!.text, /TEAM-19/, "the newest of the team's");
  assert.doesNotMatch(got!.text, /TEAM-0 /);
  assert.match(got!.text, /\(\d+ entries are not shown here\.\)/);
  assert.ok(got!.text.length < 12_000, `${got!.text.length}`);
});

test("`inbox comment move` hands it over, and its help says so", async (t) => {
  const o = await office(t);
  const id = await o.send();
  const cli = (args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, INBOX_URL: o.base };
    for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "HERDR_PANE_ID", "PI_SESSION_FILE"]) delete env[k];
    execFile(process.execPath, ["bin/inbox", ...args], { env }, (err, stdout, stderr) => resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
  });
  const who = ["--harness", "pi", "--session", "sam"];
  assert.match((await cli(["comment", "--help"])).out, /comment move ID --team NAME-OR-ID --note "why"/);
  const bare = await cli(["comment", "move", id, "--team", "Electricity", ...who]);
  assert.notEqual(bare.code, 0, bare.out);
  assert.match(bare.out, /--note/);
  const moved = await cli(["comment", "move", id, "--team", "Electricity", "--note", "Theirs.", ...who]);
  assert.equal(moved.code, 0, moved.out);
  assert.match(moved.out, /Moved to Electricity/);
  assert.equal(o.comments.get(id).teamId, o.el.id);
  const shown = await cli(["comment", "show", id, "--harness", "pi", "--session", "ipek"]);
  assert.match(shown.out, /moved it from Mission Control to Electricity/);
});

test("a lead moves it with the comment tool, which lists the move to a lead only", async (t) => {
  const o = await office(t);
  const tool = OFFICE_TOOLS.find((x) => x.name === "comment")!;
  const listed = (role: "lead" | "crew") => JSON.stringify(servedTool(tool, role).inputSchema);
  assert.match(listed("lead"), /"move".*"team":/);
  assert.doesNotMatch(listed("crew"), /"move"|"team"/);
  const id = await o.send();
  let calls = 0;
  const run = async (who: Who, args: Record<string, unknown>) => {
    const client = { baseUrl: o.base, session: o.as(who) };
    return (await runTool(tool, { id, ...args }, { client: createAgentClient(client), request: createAgentRequest(client), session: o.as(who), callId: `toolu_${++calls}` })).text;
  };
  assert.match(await run("hal", { action: "move", team: "Electricity", note: "Theirs." }), /refused.*only that team's lead/);
  assert.match(await run("sam", { action: "move", note: "Theirs." }), /refused.*team/);
  assert.match(await run("sam", { action: "move", team: "Electricity" }), /refused.*why it moves/);
  assert.match(await run("sam", { action: "move", team: "Electricity", note: "Theirs.", commit: "abc1234" }), /refused/);
  assert.match(await run("sam", { action: "reply", team: "Electricity", note: "Hello" }), /refused.*only move/);
  assert.equal(o.comments.get(id).teamId, o.mc.id);
  assert.deepEqual(JSON.parse(await run("sam", { action: "move", team: "Electricity", note: "Theirs." })), { comment: id, status: o.comments.get(id).status, moved_to: "Electricity" });
  assert.equal(o.comments.get(id).teamId, o.el.id);
  assert.match(await run("ipek", { action: "show" }), /"kind":"move","text":"Theirs\."/);
  // The team panel's lines name it too, and a kind a view does not know still reads.
  const entry = o.comments.thread(id).entries.at(-1)!;
  assert.equal(threadView([entry])[0]!.head, `${o.agent("sam").name} moved it`);
  assert.equal(threadView([{ ...entry, kind: "later" as never }])[0]!.head, `${o.agent("sam").name} wrote`);
});

test("the migration keeps every earlier entry and takes the new kind", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "comment-move-migration-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "inbox.sqlite");
  const old = new DatabaseSync(file);
  old.exec("PRAGMA foreign_keys = ON");
  const at = "2026-12-30T10:00:00.000Z";
  for (let next = 1; next <= MIGRATIONS.indexOf(commentMoves); next++) {
    old.exec("BEGIN IMMEDIATE");
    MIGRATIONS[next - 1]!(old);
    old.exec(`PRAGMA user_version = ${next}; COMMIT;`);
  }
  old.prepare("INSERT INTO page_comments (id, team_id, status, text, page, fingerprint, created_at, updated_at) VALUES ('pc-00000000a1', 't1', 'delivered', 'Old words', '{}', 'f1', ?, ?)").run(at, at);
  old.prepare("INSERT INTO page_comment_entries (comment_id, n, kind, from_side, by_name, text, images, client_id, at) VALUES ('pc-00000000a1', 1, 'comment', 'founder', NULL, 'Old words', '[\"a.png\"]', 'c1', ?)").run(at);
  assert.throws(() => old.prepare("INSERT INTO page_comment_entries (comment_id, n, kind, from_side, text, at) VALUES ('pc-00000000a1', 2, 'move', 'team', '', ?)").run(at), /CHECK/);
  const before = old.prepare("SELECT * FROM page_comment_entries").all().map((r) => ({ ...r }));
  old.close();
  const db = openDatabase(file);
  t.after(() => db.close());
  assert.deepEqual(db.prepare("SELECT * FROM page_comment_entries").all().map((r) => ({ ...r })), before.map((r) => ({ ...r, moved: null })));
  db.prepare("INSERT INTO page_comment_entries (comment_id, n, kind, from_side, text, at, moved) VALUES ('pc-00000000a1', 2, 'move', 'team', '', ?, '{}')").run(at);
});
