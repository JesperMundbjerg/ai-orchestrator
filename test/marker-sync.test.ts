// DESIGN "One stream per browser": a verdict on a marker, given on the page (its thread view, or the page's own server
// calling the office as FysikLab's fallback does) or in the office, takes it out of the founder's turn everywhere. The
// office records it once and tells every stream that follows the comment: the office's team panel (by team), the page's
// widget and thread view (by origin), a page watching ids. Still wrong goes back to the team and is not his turn either.
// The browsers' side shares one stream per partition (ui/embed/sharedStream.ts), so the office's own reads are never
// left waiting behind its streams; the office's panel moves on once his verdict takes a comment out of his hands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { awaitingFounder } from "../src/shared/awaiting.ts";
import type { PageComment, PageCommentEvent } from "../src/shared/pagecomments.ts";
import { markerMoves, markerTurn, verdictTaken } from "../src/ui/markerThread.ts";
import { originStreamUrl, sharedStream, type ChannelLike, type SourceLike, type StreamEnv } from "../src/ui/embed/sharedStream.ts";
import { listenMade, noPresence, waitFor } from "./helpers.ts";

const PAGE = "http://localhost:3000";
const live: LiveAgent[] = [{ paneId: "p1", harness: "pi", sessionId: "s1", cwd: "/lead", status: "idle", title: null, name: null }];

async function office(fn: (o: { base: string; comments: PageComments; teamId: string }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "inbox-marker-sync-"));
  const ui = join(dir, "dist");
  mkdirSync(join(ui, "embed"), { recursive: true });
  writeFileSync(join(ui, "index.html"), "<!doctype html><title>app</title>");
  const db = openDatabase(":memory:");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const none = async () => { throw new Error("not in this test"); };
  const world = new World(db, {
    available: () => true, live: () => live, prompt: async () => {}, notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  }, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads });
  const comments = new PageComments(db, {
    state: () => world.state(), instruct: (id, input) => world.messages.instruct(id, input),
    message: (id) => world.messages.message(id), resolve: (session) => world.resolve({ ...session, cwd: session.cwd ?? undefined }),
  }, join(dir, "page-comments.json"));
  const team = await world.createTeam({ name: "Cosmology", standing: true });
  world.updateAgent(world.state().agents.find((a) => a.cwd === "/lead")!.id, { teamId: team.id, role: "lead" });
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: ui, world, pageComments: comments }));
  try { await fn({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, comments, teamId: team.id }); }
  finally { server.closeAllConnections(); server.close(); }
}

/** An SSE reader: every `comment` event the stream says, in order. */
function sse(url: string) {
  const controller = new AbortController();
  const events: PageCommentEvent[] = [];
  const done = (async () => {
    const res = await fetch(url, { signal: controller.signal });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let at: number;
      while ((at = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, at); buffer = buffer.slice(at + 2);
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (block.includes("event: comment") && data) events.push(JSON.parse(data.slice(6)));
      }
    }
  })().catch(() => {});
  return { events, close: async () => { controller.abort(); await done; } };
}
const json = (body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("a verdict given on the page or in the office reaches the office's panel, the page and its thread view, and leaves the founder's turn", async () => {
  await office(async ({ base, comments, teamId }) => {
    const send = async (text: string) => (await (await fetch(`${base}/api/page-comments/teams/${teamId}/comments`, json({ text, page: { url: `${PAGE}/lessons/kepler` } }))).json()).id as string;
    const ids = { fixedPage: await send("A: fixed, judged on the page"), fixedOffice: await send("B: fixed, judged in the office"), back: await send("C: fixed, sent back"),
      declined: await send("D: declined, OK on the page"), answered: await send("E: answered, OK in the office") };
    await waitFor(() => (comments.sync(), Object.values(ids).every((id) => comments.get(id).status === "delivered")), { ms: 10_000, what: "the lead to have them" });
    for (const id of [ids.fixedPage, ids.fixedOffice, ids.back]) comments.setStatus(id, { status: "fixed", note: "Moved the star", commit: "abc1234" });
    comments.setStatus(ids.declined, { status: "declined", note: "It is to scale." });
    comments.setStatus(ids.answered, { status: "answered", note: "Because of tidal locking." });
    const all = Object.values(ids);
    const yours = (list: PageComment[]) => list.filter((c) => markerMoves(c).open && markerTurn(c).who === "founder").map((c) => c.id).sort();
    const judge = () => awaitingFounder(comments.list({}).comments).filter((e) => e.action === "judge" || e.action === "answer").map((e) => e.comment.id).sort();
    assert.deepEqual(yours(comments.list({}).comments), [...all].sort(), "before: all five are the founder's turn");
    assert.deepEqual(judge(), [...all].sort(), "before: all five await him");

    // Who follows them: the office's team panel, the page's widget (its origin), and a thread view on one id.
    const panel = sse(`${base}/api/page-comments/events?team=${teamId}&limit=1`);
    const page = sse(`${base}${originStreamUrl(PAGE)}`);
    const view = sse(`${base}${originStreamUrl(PAGE, [ids.back])}`);
    try {
      await waitFor(() => panel.events.length >= 1 && page.events.length >= 5 && view.events.length >= 1, { ms: 5_000, what: "the catch-up" });
      const heard = (): [number, number, number] => [panel.events.length, page.events.length, view.events.length];
      const [p0, g0, v0] = heard();
      // The page's own server (FysikLab's fallback) calls the office with no Origin; the office's own view and the page's
      // thread view call it from the office's origin.
      const fromPage = {};
      const fromOffice = { origin: base };
      const verdicts: Array<[string, Record<string, unknown>, Record<string, string>, string]> = [
        [ids.fixedPage, { verdict: "verified" }, fromPage, "done"],
        [ids.fixedOffice, { verdict: "verified", note: "Looks right" }, fromOffice, "done"],
        [ids.back, { verdict: "still-wrong", note: "Still at the centre on a phone." }, fromPage, "still-wrong"],
        [ids.declined, { verdict: "verified" }, fromPage, "done"],
        [ids.answered, { verdict: "verified" }, fromOffice, "done"],
      ];
      for (const [id, body, headers, state] of verdicts) {
        const res = await fetch(`${base}/api/page-comments/${id}/verify`, json(body, headers));
        assert.equal(res.status, 200, `${id}: ${await res.text()}`);
        await waitFor(() => panel.events.some((e) => e.id === id && e.state === state) && page.events.some((e) => e.id === id && e.state === state), { ms: 5_000, what: `${id} ${state} on both streams` });
      }
      await waitFor(() => view.events.some((e) => e.id === ids.back && e.state === "still-wrong"), { ms: 5_000, what: "the thread view's stream" });
      // One event per verdict on each stream that follows the comment, none on a stream that does not.
      assert.deepEqual(heard(), [p0 + 5, g0 + 5, v0 + 1]);

      const now = comments.list({}).comments;
      assert.deepEqual(yours(now), [], "after: none is the founder's turn, in the office or on the page");
      assert.deepEqual(judge(), [], "after: nothing awaits his verdict or answer");
      const back = now.find((c) => c.id === ids.back)!;
      assert.deepEqual([back.state, back.status, markerTurn(back).who], ["still-wrong", "working", "team"], "still wrong goes back to the team");
      assert.deepEqual(awaitingFounder(now).map((e) => [e.comment.id, e.action]), [[ids.back, "waiting"]], "only as a rework he waits on, which a release may go without");
      assert.deepEqual(comments.list({ team: teamId, done: false }).comments.map((c) => c.id), [ids.back], "the office's panel keeps only the one with the team");
      // What the page and the office read after a reload is what the streams said.
      for (const c of now) assert.equal(page.events.findLast((e) => e.id === c.id)!.state, c.state, c.id);
    } finally { await Promise.all([panel.close(), page.close(), view.close()]); }
  });
});

test("the same verdict again, from the other side, changes nothing and tells nobody", async () => {
  await office(async ({ base, comments, teamId }) => {
    const id = (await (await fetch(`${base}/api/page-comments/teams/${teamId}/comments`, json({ text: "A", page: { url: `${PAGE}/x` } }))).json()).id as string;
    await waitFor(() => (comments.sync(), comments.get(id).status === "delivered"), { ms: 10_000 });
    comments.setStatus(id, { status: "fixed", note: "done", commit: "abc1234" });
    const stream = sse(`${base}${originStreamUrl(PAGE)}`);
    try {
      await waitFor(() => stream.events.length >= 1, { ms: 5_000 });
      assert.equal((await fetch(`${base}/api/page-comments/${id}/verify`, json({ verdict: "verified" }))).status, 200);
      await waitFor(() => stream.events.some((e) => e.state === "done"), { ms: 5_000 });
      const n = stream.events.length;
      const again = await (await fetch(`${base}/api/page-comments/${id}/verify`, json({ verdict: "verified" }, { origin: base }))).json();
      assert.equal(again.comment.state, "done");
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(stream.events.length, n, "no second event");
      assert.equal(comments.thread(id).entries.filter((e) => e.kind === "verdict").length, 1, "one verdict entry");
    } finally { await stream.close(); }
  });
});

test("the office's panel moves on only when a verdict takes the comment out of the founder's hands", () => {
  for (const before of ["fixed", "declined", "answered"] as const) {
    assert.equal(verdictTaken(before, "done"), true, `${before} → OK`);
    assert.equal(verdictTaken(before, "still-wrong"), true, `${before} → sent back`);
  }
  assert.equal(verdictTaken("asked", "done"), true, "withdrawn while asked");
  assert.equal(verdictTaken(null, "done"), true);
  // His answer or reply on a comment the team reworks keeps him in the conversation.
  assert.equal(verdictTaken("asked", "still-wrong"), false);
  assert.equal(verdictTaken("still-wrong", "still-wrong"), false);
  assert.equal(verdictTaken(null, "still-wrong"), false, "a sent-back comment he opens himself stays open");
  assert.equal(verdictTaken("asked", "working"), false);
  assert.equal(verdictTaken("fixed", "fixed"), false);
});

// ── One stream per browser partition ─────────────────────────────────────────────────────────────────────────────

/** Fake EventSources the test drives; Node's own BroadcastChannel and Web Locks stand in for the browser's. */
function fakeSources() {
  const opened: Array<SourceLike & { url: string; say(data: string): void; up(): void; fail(): void; closed: boolean }> = [];
  const open = (url: string) => {
    let listener: ((e: { data: string }) => void) | null = null;
    const s = {
      url, closed: false, readyState: 0, onopen: null as (() => void) | null, onerror: null as (() => void) | null,
      addEventListener: (_type: string, l: (e: { data: string }) => void) => { listener = l; },
      close() { s.closed = true; s.readyState = 2; },
      say: (data: string) => listener?.({ data }),
      up() { s.readyState = 1; s.onopen?.(); },
      fail() { s.readyState = 2; s.onerror?.(); },
    };
    opened.push(s);
    return s;
  };
  return { opened, open };
}
const env = (open: StreamEnv["open"], shared = true): StreamEnv => ({
  locks: shared ? (navigator as unknown as { locks: StreamEnv["locks"] }).locks : null,
  channel: shared ? (name) => new BroadcastChannel(name) as unknown as ChannelLike : null,
  open, retryMs: 10,
});
const tick = () => new Promise((r) => setTimeout(r, 20));
let n = 0;

test("tabs and frames that follow the same comments share one stream: each hears every event, a late one the latest of each comment", async () => {
  const { opened, open } = fakeSources();
  const url = `/api/page-comments/events?origin=test-${++n}`;
  const heard: Record<string, string[]> = { a: [], b: [], c: [] };
  const stopA = sharedStream(url, { event: (d) => heard.a!.push(d) }, env(open));
  const stopB = sharedStream(url, { event: (d) => heard.b!.push(d) }, env(open));
  await tick();
  assert.equal(opened.length, 1, "one connection for both");
  opened[0]!.up();
  opened[0]!.say(JSON.stringify({ id: "pc-1", state: "fixed" }));
  opened[0]!.say(JSON.stringify({ id: "pc-2", state: "fixed" }));
  opened[0]!.say(JSON.stringify({ id: "pc-1", state: "done" }));
  await tick();
  assert.deepEqual(heard.a, heard.b, "both hear the same");
  assert.equal(heard.a!.length, 3);
  // A third joins later: it hears the latest of each comment, as the stream's own catch-up would have told it.
  const stopC = sharedStream(url, { event: (d) => heard.c!.push(d) }, env(open));
  await tick();
  assert.equal(opened.length, 1, "still one connection");
  assert.deepEqual(heard.c!.map((d) => JSON.parse(d)), [{ id: "pc-2", state: "fixed" }, { id: "pc-1", state: "done" }]);
  for (const stop of [stopA, stopB, stopC]) stop();
  await tick();
  assert.ok(opened.every((s) => s.closed), "nothing left open once all stopped");
});

test("when the tab holding the stream goes, the next one opens it and everyone catches up; a stream the browser gave up on opens again", async () => {
  const { opened, open } = fakeSources();
  const url = `/api/page-comments/events?team=test-${++n}&limit=1`;
  const caught = { a: 0, b: 0 };
  const heard: string[] = [];
  const stopA = sharedStream(url, { event: () => {}, open: () => caught.a++ }, env(open));
  await tick();
  const stopB = sharedStream(url, { event: (d) => heard.push(d), open: () => caught.b++ }, env(open));
  await tick();
  opened[0]!.up();
  await tick();
  assert.deepEqual(caught, { a: 1, b: 1 }, "both told the stream opened");
  stopA();
  await tick();
  assert.equal(opened[0]!.closed, true, "the holder's connection closed with it");
  assert.equal(opened.length, 2, "the other opened its own");
  opened[1]!.up();
  opened[1]!.say(JSON.stringify({ id: "pc-9", state: "done" }));
  await tick();
  assert.equal(caught.b, 2, "told to catch up after the hand-over");
  assert.deepEqual(heard, [JSON.stringify({ id: "pc-9", state: "done" })]);
  opened[1]!.fail();
  await tick();
  assert.equal(opened.length, 3, "opened again after the browser closed it");
  stopB();
  await tick();
  assert.ok(opened.every((s) => s.closed));
});

test("different comments are different streams, and without Web Locks or BroadcastChannel each follower opens its own", async () => {
  const shared = fakeSources();
  const stops = [
    sharedStream(originStreamUrl(`http://test-${++n}:3000`), { event: () => {} }, env(shared.open)),
    sharedStream(originStreamUrl(`http://test-${n}:3001`), { event: () => {} }, env(shared.open)),
  ];
  await tick();
  assert.deepEqual(shared.opened.map((s) => s.url), [originStreamUrl(`http://test-${n}:3000`), originStreamUrl(`http://test-${n}:3001`)]);
  const plain = fakeSources();
  const heard: string[] = [];
  stops.push(sharedStream("/x", { event: (d) => heard.push(d) }, env(plain.open, false)), sharedStream("/x", { event: () => {} }, env(plain.open, false)));
  assert.equal(plain.opened.length, 2, "as before: one each");
  plain.opened[0]!.say("hi");
  assert.deepEqual(heard, ["hi"]);
  for (const stop of stops) stop();
  await tick();
});

test("the office's change stream: one tab alone holds its own /api/events, hears each change and catches up on open, as before", async () => {
  for (const shared of [true, false]) {
    const { opened, open } = fakeSources();
    const url = `/api/events?test=${++n}`;
    const reasons: string[] = [];
    let caught = 0;
    const stop = sharedStream(url, { type: "changed", event: (d) => reasons.push(JSON.parse(d).reason), open: () => caught++ }, env(open, shared));
    await tick();
    assert.equal(opened.length, 1, `one stream (${shared ? "shared" : "fallback"})`);
    opened[0]!.up();
    opened[0]!.say(JSON.stringify({ reason: "inbox" }));
    opened[0]!.say(JSON.stringify({ reason: "world" }));
    await tick();
    assert.deepEqual([reasons, caught], [["inbox", "world"], 1]);
    // A second tab joins: it hears what comes next, and no stale change reasons are replayed to it.
    const late: string[] = [];
    const stop2 = sharedStream(url, { type: "changed", event: (d) => late.push(JSON.parse(d).reason) }, env(open, shared));
    await tick();
    if (shared) {
      assert.equal(opened.length, 1);
      opened[0]!.say(JSON.stringify({ reason: "machine" }));
      await tick();
      assert.deepEqual(late, ["machine"]);
    }
    stop(); stop2();
    await tick();
    assert.ok(opened.every((s) => s.closed));
  }
});
