// The office's one queue of page comments (ui/components/CommentsQueue.tsx): which comments wait on the founder and in
// what order, when the open one has left the founder's hands and what opens next, and how the one page frame gets from
// comment to comment. Then the service behind it: every move, from either side, is told on the change stream the office
// already holds, and the list it reads again has it. In a real browser: test/comments-queue.browser.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { COMMENT_STATES, commentAddress, commentState, PAGE_COMMENT_STATUSES, type PageComment } from "../src/shared/pagecomments.ts";
import { reasonOf } from "../src/ui/changes.ts";
import { leftFounder, nextWaiting, pageMove, queueSections } from "../src/ui/components/queueOrder.ts";
import { openMessage, pageSays, withComment } from "../src/ui/components/pageTalk.ts";
import { waitsOnFounder } from "../src/ui/markerThread.ts";
import { listenMade, noPresence, waitFor } from "./helpers.ts";

const PAGE = "http://localhost:3000";
const live: LiveAgent[] = ["/one", "/two"].map((cwd, i) => ({ paneId: `p${i}`, harness: "pi", sessionId: `s${i}`, cwd, status: "idle", title: null, name: null }));

/** An office with two teams, each with a lead, and its service. */
async function office(fn: (o: { base: string; comments: PageComments; world: World; teams: [string, string]; todo: () => Promise<PageComment[]>; write: (team: string, text: string, url?: string) => Promise<string> }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "inbox-comments-queue-"));
  const ui = join(dir, "dist");
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, "index.html"), "<!doctype html><title>app</title>");
  const db = openDatabase(":memory:");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const none = async () => { throw new Error("not in this test"); };
  const world = new World(db, {
    available: () => true, live: () => live, prompt: async () => {}, notify: async () => {},
    createWorktree: none, startAgent: none, closePane: none, removeWorktree: none,
  }, () => inbox.state(), undefined, undefined, { uploads: inbox.uploads });
  // Each move a second after the last, so the order never depends on how fast the machine is.
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const comments = new PageComments(db, {
    state: () => world.state(), instruct: (id, input) => world.messages.instruct(id, input),
    message: (id) => world.messages.message(id), resolve: (session) => world.resolve({ ...session, cwd: session.cwd ?? undefined }),
  }, join(dir, "page-comments.json"), () => new Date(clock += 1000));
  const teams: string[] = [];
  for (const [name, cwd] of [["Cosmology", "/one"], ["Waves", "/two"]] as const) {
    const team = await world.createTeam({ name, standing: true });
    world.updateAgent(world.state().agents.find((a) => a.cwd === cwd)!.id, { teamId: team.id, role: "lead" });
    teams.push(team.id);
  }
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: ui, world, pageComments: comments }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const todo = async () => ((await (await fetch(`${base}/api/page-comments?done=false&limit=500`)).json()) as { comments: PageComment[] }).comments;
  const write = async (team: string, text: string, url = `${PAGE}/lessons/kepler`) => {
    const { id } = await (await post(`${base}/api/page-comments/teams/${team}/comments`, { text, page: { url } })).json() as { id: string };
    await waitFor(() => (comments.sync(), !comments.get(id).editable), { ms: 10_000, what: `${text} to reach its team` });
    return id;
  };
  try { await fn({ base, comments, world, teams: teams as [string, string], todo, write }); }
  finally { server.closeAllConnections(); server.close(); }
}
const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** The reasons /api/events gives, in order: all the queue goes by. */
function changes(base: string) {
  const controller = new AbortController();
  const reasons: Array<string | null> = [];
  let open = false;
  const done = (async () => {
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    open = true;
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let at; (at = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(at + 2)) {
        const block = buffer.slice(0, at);
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (block.includes("event: changed")) reasons.push(reasonOf(data?.slice(6)));
      }
    }
  })().catch(() => {});
  return { reasons, open: () => open, close: async () => { controller.abort(); await done; } };
}
const names = (list: PageComment[]) => list.map((c) => c.text);

test("the queue lists every team's comments: the founder's turn first, longest waiting on top, a first question and a deleted team's among them", async () => {
  await office(async ({ comments, world, teams, todo, write }) => {
    const ids = { fixed: await write(teams[0], "fixed"), asked: await write(teams[1], "asked"), declined: await write(teams[1], "declined"), working: await write(teams[0], "working"), sent: await write(teams[0], "sent"), seen: await write(teams[0], "seen") };
    comments.ask(ids.asked, { question: "The size or the distance?" });
    comments.setStatus(ids.declined, { status: "declined", note: "To scale." });
    comments.setStatus(ids.fixed, { status: "fixed", note: "Moved.", commit: "abc1234" });
    comments.setStatus(ids.working, { status: "working" });
    comments.setStatus(ids.seen, { status: "fixed", note: "Moved.", commit: "abc1234" });
    comments.verify(ids.seen, { verdict: "verified" });
    const list = queueSections(await todo());
    assert.deepEqual(names(list.waiting), ["asked", "declined", "fixed"], "by how long each has waited, not by when it was written");
    assert.deepEqual(names(list.teams).sort(), ["sent", "working"]);
    assert.deepEqual(list.waiting.map((c) => c.teamName), ["Waves", "Waves", "Cosmology"]);
    // The awaiting list holds back a release, and a first question does not: the queue needs its own rule.
    assert.ok(!comments.awaiting({}).awaiting.some((e) => e.comment.id === ids.asked), "a first question is not on the awaiting list");

    await world.deleteTeam(teams[1], { force: true });
    const after = queueSections(await todo());
    assert.deepEqual(names(after.waiting), ["asked", "declined", "fixed"], "a team's comments outlive it");
    assert.deepEqual(after.waiting.map((c) => c.teamName), ["", "", "Cosmology"]);
    assert.equal(comments.verify(ids.declined, { verdict: "verified" }).comment.state, "done", "and can still be judged");
  });
});

test("what was not delivered comes first among what waits on the founder, however new", () => {
  const made = (id: string, state: string, createdAt: string) => ({ id, state, createdAt, lastEntryAt: null, status: state === "failed" ? "failed" : "fixed",
    verification: null, awaitsAck: null, history: [], landing: null, choices: null, by: null, teamName: "Cosmology", note: null }) as unknown as PageComment;
  const { waiting } = queueSections([made("old-fix", "fixed", "2026-01-01T00:00:00Z"), made("lost-late", "failed", "2026-01-03T00:00:00Z"), made("lost-early", "failed", "2026-01-02T00:00:00Z")]);
  assert.deepEqual(waiting.map((c) => c.id), ["lost-early", "lost-late", "old-fix"]);
});

test("what waits on the founder follows from a comment's state alone, the four states a page's own list goes by", () => {
  // A page lists its own comments by `state` (FysikLab's isFoundersTurn: asked, fixed, declined, answered), so both sides
  // must agree in every combination the office can store, not only in the usual ones. `failed` (not delivered) waits on the
  // founder too, to be tried again; a page from before it shows such a comment as not delivered by its status.
  const theirs = new Set(["asked", "fixed", "declined", "answered", "failed"]);
  const met = new Set<string>();
  for (const status of PAGE_COMMENT_STATUSES) for (const verification of [null, "verified", "still-wrong"] as const) for (const awaitsAck of [null, "2026-01-01T00:00:00Z"])
    for (const history of [[], [{}]]) for (const landing of [null, { commit: "abc1234", branch: "dev" }]) for (const messageId of [null, "m1"]) for (const lastEntryFrom of ["founder", "team"] as const) {
      const c = { status, verification, awaitsAck, history, landing, messageId, lastEntryFrom, choices: null, by: null, teamName: "Cosmology",
        editable: status === "held" || (status === "queued" && !messageId) } as unknown as PageComment;
      c.state = commentState(c);
      met.add(c.state);
      assert.equal(waitsOnFounder(c), theirs.has(c.state), JSON.stringify({ status, verification, awaitsAck, state: c.state }));
    }
  assert.deepEqual([...met].sort(), [...COMMENT_STATES].sort(), "every state was tried");
});

test("a comment leaves the founder's hands by the founder's own move, on either side, and not by the team's", async () => {
  await office(async ({ comments, teams, todo, write }) => {
    const at = async (id: string) => (await todo()).find((c) => c.id === id);
    const [verified, back, answered, retracted] = [await write(teams[0], "verified"), await write(teams[0], "back"), await write(teams[0], "answered"), await write(teams[0], "retracted")];
    for (const id of [verified, back]) comments.setStatus(id, { status: "fixed", note: "Moved.", commit: "abc1234" });
    for (const id of [answered, retracted]) comments.ask(id, { question: "Which one?" });
    for (const id of [verified, back, answered, retracted]) assert.equal(leftFounder(await at(id)), false, "waiting: not left");
    comments.reply(back, { text: "Is that the final place?" });
    assert.equal(leftFounder(await at(back)), false, "a reply alone leaves the fix to be judged");
    comments.verify(verified, { verdict: "verified" });
    comments.verify(back, { verdict: "still-wrong", note: "Not on a phone." });
    comments.answer(answered, { text: "The left one." });
    comments.setStatus(retracted, { status: "working", note: "Found it myself." });
    assert.equal(leftFounder(await at(verified)), true);
    assert.equal(leftFounder(await at(back)), true);
    assert.equal(leftFounder(await at(answered)), true);
    assert.equal(leftFounder(await at(retracted)), false, "the team took its question back: the founder may be writing on it");
  });
});

test("after one leaves, the one that took its place opens, else the last, else none", () => {
  const list = ["a", "b", "c"].map((id) => ({ id }) as PageComment);
  assert.equal(nextWaiting(list, 0), "a");
  assert.equal(nextWaiting(list, 1), "b");
  assert.equal(nextWaiting(list, 3), "c", "the last one was judged: back to the one before it");
  assert.equal(nextWaiting(list, -1), "a");
  assert.equal(nextWaiting([], 0), null);
});

test("a comment is looked at where its fix shows, else where it was written, and only ever on an http page", () => {
  const c = (openUrl: string | null, url?: string) => ({ openUrl, page: { url } }) as PageComment;
  assert.equal(commentAddress(c(`${PAGE}/fixed`, `${PAGE}/written`)), `${PAGE}/fixed`);
  assert.equal(commentAddress(c(null, `${PAGE}/written`)), `${PAGE}/written`);
  assert.equal(commentAddress(c("javascript:alert(1)", `${PAGE}/written`)), `${PAGE}/written`);
  assert.equal(commentAddress(c("not an address")), null);
  assert.equal(commentAddress(c(null)), null);
});

test("the frame stays on a page from comment to comment: only another page loads, and only another origin takes a new frame", () => {
  const at = `${PAGE}/lab?step=2#a`;
  assert.deepEqual(pageMove(null, at), { kind: "frame", url: at });
  assert.deepEqual(pageMove(at, at), { kind: "stay", url: at });
  assert.deepEqual(pageMove(at, `${PAGE}/lab?step=2#b`), { kind: "part", url: `${PAGE}/lab?step=2#b` });
  // The bare address would load the page again; "#" is the same page at its top.
  assert.deepEqual(pageMove(at, `${PAGE}/lab?step=2`), { kind: "part", url: `${PAGE}/lab?step=2#` });
  assert.deepEqual(pageMove(at, `${PAGE}/lab?step=3#a`), { kind: "page", url: `${PAGE}/lab?step=3#a` });
  assert.deepEqual(pageMove(at, `${PAGE}/other`), { kind: "page", url: `${PAGE}/other` });
  assert.deepEqual(pageMove(at, "http://localhost:3001/lab?step=2#a"), { kind: "frame", url: "http://localhost:3001/lab?step=2#a" });
});

test("a link names the comment and leaves the rest of the address as it was", () => {
  const id = "pc-0a1b";
  assert.equal(withComment(`${PAGE}/lab`, id), `${PAGE}/lab?comment=${id}`);
  assert.equal(withComment(`${PAGE}/lab?step=a%2Fb+c#part?x`, id), `${PAGE}/lab?step=a%2Fb+c&comment=${id}#part?x`);
  assert.equal(withComment(`${PAGE}/lab?#`, id), `${PAGE}/lab?comment=${id}#`);
  assert.equal(withComment(`${PAGE}/lab?comment=pc-99&step=2`, id), `${PAGE}/lab?comment=${id}&step=2`, "another comment's link");
  assert.equal(withComment(`${PAGE}/lab?comment=hello`, id), `${PAGE}/lab?comment=hello`, "the page's own parameter");
  assert.equal(withComment(`${PAGE}/lab`, null), `${PAGE}/lab`);
});

test("only the page's two messages, whole and of version 1, are taken", () => {
  assert.deepEqual(openMessage("pc-1"), { type: "office-queue:open", version: 1, id: "pc-1" });
  assert.deepEqual(pageSays({ type: "office-queue:ready", version: 1 }), { says: "ready" });
  assert.deepEqual(pageSays({ type: "office-queue:opened", version: 1, id: "pc-1", ok: false }), { says: "opened", id: "pc-1", ok: false });
  for (const other of [null, "office-queue:ready", { type: "office-queue:ready" }, { type: "office-queue:ready", version: 2 }, { type: "office-queue:opened", version: 1, id: "pc-1" }, { type: "office-queue:opened", version: 1, ok: true }, { type: "office-comment:ready", version: 1 }]) assert.equal(pageSays(other), null, JSON.stringify(other));
});

test("each move, by the founder on either side or by a team, is told on the office's change stream, and the list read again has it", async () => {
  await office(async ({ base, comments, teams, todo, write }) => {
    const [a, b] = [await write(teams[0], "a"), await write(teams[1], "b")];
    const stream = changes(base);
    try {
      await waitFor(() => stream.open(), { ms: 5_000, what: "the stream" });
      const waiting = async () => names(queueSections(await todo()).waiting);
      const heard = async (what: string, move: () => unknown, want: string[]) => {
        const from = stream.reasons.length;
        await move();
        await waitFor(() => stream.reasons.slice(from).includes("page-comments"), { ms: 5_000, what: `${what} on the change stream` });
        assert.deepEqual(await waiting(), want, what);
      };
      const byPage = { method: "POST", headers: { "content-type": "application/json" } };
      await heard("a team's fix", () => comments.setStatus(a, { status: "fixed", note: "Moved.", commit: "abc1234" }), ["a"]);
      await heard("the other team's answer", () => comments.setStatus(b, { status: "answered", note: "Tidal locking." }), ["a", "b"]);
      // The page's own server calls the office with no Origin; the queue calls it from the office's.
      await heard("Looks right on the page", () => fetch(`${base}/api/page-comments/${a}/verify`, { ...byPage, body: JSON.stringify({ verdict: "verified" }) }), ["b"]);
      await heard("Still unclear in the office", () => fetch(`${base}/api/page-comments/${b}/verify`, { method: "POST", headers: { ...byPage.headers, origin: base }, body: JSON.stringify({ verdict: "still-wrong", note: "Locked to what?" }) }), []);
    } finally { await stream.close(); }
  });
});

test("the framed page is kept apart from the office's pixels, and nothing changes how it is drawn", () => {
  const ui = join(import.meta.dirname, "..", "src/ui");
  const rules = readdirSync(ui, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".css")).flatMap((f) =>
    [...readFileSync(join(ui, f), "utf8").replace(/\/\*[^]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) =>
      selectors!.split(",").map((selector) => ({ selector: selector.trim(), set: body!.split(";").map((d) => d.split(":").map((x) => x.trim()) as [string, string?]).filter(([, value]) => value) }))));
  /** What any stylesheet says of the elements with this class themselves, whatever the selector says of where they are. */
  const of = (name: string) => rules.filter((r) => new RegExp(`\\.${name}(?![\\w-])[^\\s>+~]*$`).test(r.selector) && !r.selector.includes("::")).flatMap((r) => r.set);
  const values = (name: string, property: string) => of(name).filter(([p]) => p === property).map(([, v]) => v);
  assert.deepEqual(values("cq-frame", "will-change"), ["filter"], "without it a framed page can draw what is beside it");
  assert.deepEqual(values("cq-frame", "background"), ["#fff"], "opaque, and the same in every theme");
  assert.deepEqual(of("cq-frame").filter(([p]) => p.startsWith("background-")), []);
  // The frame and all it is in, up to the dialog; the browser test looks at the real elements.
  for (const name of ["frame", "cq-frame", "cq-stage", "cq-page", "cq-body", "comments-queue"]) {
    const changed = of(name).filter(([p]) => /^(-webkit-)?(transform|scale|rotate|translate|zoom|opacity|filter|backdrop-filter|clip-path|mask.*|mix-blend-mode|animation.*|perspective)$/.test(p));
    assert.deepEqual(changed, [], `.${name}`);
  }
  // The page's surround: at 4 px the pages' extension takes no picture; 6 px or more passed.
  const paddings = values("cq-page", "padding");
  assert.ok(paddings.length >= 2, "the wide window's and the narrow one's");
  for (const p of paddings) for (const side of p!.split(/\s+/)) assert.ok(Number(/^(\d+)px$/.exec(side)?.[1]) >= 6, `padding: ${p}`);
});
