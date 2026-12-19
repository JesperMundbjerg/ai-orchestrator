// What an agent meets running `inbox comment` and `inbox messages` against a real office: images on a reply, a session
// refused with the shape it must take, a question template, a backlog that does not bury what is new, and each entry
// named for the agent that made it (crew too).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { MESSAGES_SHOWN, messagesView } from "../src/cli/inbox.ts";
import type { PendingMessage } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";

const live: LiveAgent[] = [
  { paneId: "p1", harness: "pi", sessionId: "s1", cwd: "/lead", status: "idle", title: null, name: null },
  { paneId: "p2", harness: "pi", sessionId: "s2", cwd: "/crew", status: "idle", title: null, name: null },
];

async function office(fn: (o: { base: string; comments: PageComments; teamId: string; lead: string; crew: string; dir: string }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "inbox-comment-cli-"));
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
  const comments = new PageComments(db, {
    state: () => world.state(), instruct: (id, input) => world.messages.instruct(id, input),
    message: (id) => world.messages.message(id), resolve: (session) => world.resolve({ ...session, cwd: session.cwd ?? undefined }),
  }, join(dir, "page-comments.json"));
  const team = await world.createTeam({ name: "Dispatch", standing: true });
  const [lead, crew] = ["/lead", "/crew"].map((cwd) => world.state().agents.find((a) => a.cwd === cwd)!);
  world.updateAgent(lead!.id, { teamId: team.id, role: "lead" });
  world.updateAgent(crew!.id, { teamId: team.id, role: "member" });
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: ui, world, pageComments: comments }));
  try {
    await fn({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, comments, teamId: team.id, lead: world.state().agents.find((a) => a.id === lead!.id)!.name, crew: world.state().agents.find((a) => a.id === crew!.id)!.name, dir });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** Runs bin/inbox against the office with only the environment given (no session of the test runner leaks in). */
const cli = (base: string, args: string[], extra: Record<string, string> = {}) => new Promise<{ code: number; out: string }>((resolve) => {
  const env: NodeJS.ProcessEnv = { ...process.env, INBOX_URL: base, ...extra };
  for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "HERDR_PANE_ID", "PI_SESSION_FILE"]) if (!(k in extra)) delete env[k];
  execFile(process.execPath, ["bin/inbox", ...args], { env }, (err, stdout, stderr) => resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
});

// The smallest PNG: a 1x1 transparent pixel.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

test("`inbox comment reply --image FILE` (repeatable) uploads each image and attaches it to the reply", async () => {
  await office(async ({ base, comments, teamId, dir }) => {
    const id = comments.enqueue(teamId, { text: "The label overlaps." }).id;
    comments.sync();
    const a = join(dir, "a.png"); const b = join(dir, "b.png");
    writeFileSync(a, PNG); writeFileSync(b, PNG);
    const out = await cli(base, ["comment", "reply", id, "Before and after", "--image", a, "--image", b, "--harness", "pi", "--session", "s1"]);
    assert.equal(out.code, 0, out.out);
    const entry = comments.thread(id).entries.at(-1)!;
    assert.deepEqual([entry.kind, entry.text, entry.images.length], ["reply", "Before and after", 2]);
    for (const image of entry.images) assert.match(image, /^[0-9a-f-]{36}\.png$/, "ids from POST /api/uploads");
    const only = await cli(base, ["comment", "reply", id, "--image", a, "--harness", "pi", "--session", "s1"]);
    assert.equal(only.code, 0, `an image alone is a reply: ${only.out}`);
    assert.deepEqual([comments.thread(id).entries.at(-1)!.text, comments.thread(id).entries.at(-1)!.images.length], ["", 1]);
    const text = join(dir, "notes.txt"); writeFileSync(text, "not an image");
    const refused = await cli(base, ["comment", "reply", id, "See this", "--image", text, "--harness", "pi", "--session", "s1"]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, /PNG, JPEG, GIF and WebP/);
    const help = await cli(base, ["comment", "--help"]);
    assert.match(help.out, /reply ID "text" \[--image FILE\]/);
  });
});

test("a comment route refuses a session that is not an object by saying the shape it must take", async () => {
  await office(async ({ base, comments, teamId }) => {
    const id = comments.enqueue(teamId, { text: "The label overlaps." }).id;
    comments.sync();
    for (const [route, body] of [["reply", { text: "hi" }], ["status", { status: "working" }], ["ask", { question: "Which?" }]] as const) {
      for (const session of ["s1", { sessionId: "s1" }]) {
        const res = await fetch(`${base}/api/page-comments/${id}/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, session }) });
        assert.equal(res.status, 400, route);
        const err = await res.json() as { error: string; details: Array<{ path: string; message: string }> };
        assert.match(err.error, /^session: must be an object: \{"harness": "pi" \| "claude" \| "codex" \| "manual", "sessionId": "…", "cwd"\?: "…"\} or \{"paneId": "…"\}/, `${route}: ${err.error}`);
        assert.equal(err.details[0]!.path, "session");
      }
    }
    assert.equal(comments.get(id).entryCount, 1, "nothing was added");
  });
});

test("`inbox comment ask` shows a what/why/gain/architecture example in its help and when the question is missing", async () => {
  await office(async ({ base, comments, teamId }) => {
    const id = comments.enqueue(teamId, { text: "The label overlaps." }).id;
    comments.sync();
    const help = await cli(base, ["comment", "--help"]);
    assert.match(help.out, /inbox comment ask ID "What: .+ Why: .+ Gain: .+ Architecture: .+"/);
    const refused = await cli(base, ["comment", "ask", id, "--harness", "pi", "--session", "s1"]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, new RegExp(`inbox comment ask ${id} "What: .+ Why: .+ Gain: .+ Architecture: .+"`), "the example carries this comment's id");
  });
});

test("each team entry names the agent whose session made it: crew as well as the lead, by its herdr pane too", async () => {
  await office(async ({ base, comments, teamId, lead, crew }) => {
    const id = comments.enqueue(teamId, { text: "The label overlaps." }).id;
    comments.sync();
    assert.notEqual(lead, crew);
    assert.equal((await cli(base, ["comment", "reply", id, "From the lead", "--harness", "pi", "--session", "s1"])).code, 0);
    assert.equal((await cli(base, ["comment", "reply", id, "From the crew", "--harness", "pi", "--session", "s2"])).code, 0);
    // A Claude Code session in a herdr pane whose session id herdr has not reported: the pane says who it is.
    const paned = await cli(base, ["comment", "working", id, "--note", "On it"], { CLAUDE_CODE_SESSION_ID: "not-yet-seen", HERDR_PANE_ID: "p2" });
    assert.equal(paned.code, 0, paned.out);
    const asked = await cli(base, ["comment", "ask", id, "What: a or b? Why: unclear. Gain: right fix. Architecture: none."], { CLAUDE_CODE_SESSION_ID: "not-yet-seen", HERDR_PANE_ID: "p2" });
    assert.equal(asked.code, 0, asked.out);
    const team = comments.thread(id).entries.filter((e) => e.from === "team").map((e) => [e.kind, e.by]);
    assert.deepEqual(team, [["reply", lead], ["reply", crew], ["reply", crew], ["question", crew]]);
    assert.equal(comments.get(id).by, crew, "the comment's own `by` is the crew member's too");
  });
});

test("a Pi session with no pane (one the office runs) is found by the session file Pi's bash tool gives its commands; in a herdr pane, the pane still decides", async () => {
  await office(async ({ base, comments, teamId, lead, crew }) => {
    const id = comments.enqueue(teamId, { text: "The label overlaps." }).id;
    comments.sync();
    const own = await cli(base, ["comment", "reply", id, "By my file"], { PI_SESSION_FILE: "s2" });
    assert.equal(own.code, 0, own.out);
    const paned = await cli(base, ["comment", "reply", id, "By my pane"], { PI_SESSION_FILE: "s2", HERDR_PANE_ID: "p1" });
    assert.equal(paned.code, 0, paned.out);
    assert.deepEqual(comments.thread(id).entries.filter((e) => e.from === "team").map((e) => [e.text, e.by]), [["By my file", crew], ["By my pane", lead]]);
    assert.notEqual((await cli(base, ["comment", "reply", id, "Nobody"])).code, 0, "with neither, no session speaks");
  });
});

const message = (n: number): PendingMessage => ({
  deliveryId: `m${n}:a1`, messageId: `m${n}`, kind: "instruction", fromAgentId: null, fromName: "founder", teamId: "t1",
  text: `[Page comment pc-${n}]\nComment number ${n}`, images: [], createdAt: `2026-12-01T10:${String(n).padStart(2, "0")}:00.000Z`, prompt: `prompt ${n}`,
});

test("`inbox messages` prints the newest few in full and lists older waiting ones by a line; --all and --last N widen it", () => {
  const few = [1, 2, 3].map(message);
  assert.deepEqual(messagesView(few, { all: false, last: MESSAGES_SHOWN }), { shown: few, older: [] }, "a short queue prints as before");
  const backlog = Array.from({ length: 30 }, (_, i) => message(i + 1));
  const view = messagesView(backlog, { all: false, last: MESSAGES_SHOWN });
  assert.deepEqual(view.shown.map((m) => m.messageId), ["m26", "m27", "m28", "m29", "m30"], "the newest, oldest of them first");
  assert.match(view.older[0]!, /^25 older messages wait, not shown in full \(inbox messages --all prints every one; inbox ack ID settles one you have read\):$/);
  assert.match(view.older[1]!, /… and 5 before these/);
  assert.equal(view.older.at(-1), "  m25:a1 · founder · 2026-12-01T10:25:00.000Z: [Page comment pc-25]");
  assert.equal(messagesView(backlog, { all: true, last: MESSAGES_SHOWN }).shown.length, 30);
  assert.deepEqual(messagesView(backlog, { all: false, last: 10 }).shown.map((m) => m.messageId).at(0), "m21");
});
