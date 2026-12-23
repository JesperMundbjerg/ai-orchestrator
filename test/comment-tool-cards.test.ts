// The comment tool carries what `inbox comment` carries (office-tools.ts, card-media.ts): pictures and videos from the
// caller's files, options to choose, a title and the longer explanation, on the same routes and with the same refusals.
// Against a real office over HTTP with its uploads.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { createAgentClient, createAgentRequest } from "../src/shared/agent-client.ts";
import { OFFICE_TOOLS, runTool, type ToolContext } from "../src/shared/office-tools.ts";
import type { Message, WorldAgent, WorldState } from "../src/shared/types.ts";
import type { World } from "../src/server/world.ts";
import { listenMade, noPresence, tempDir } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(24)]);
const tool = OFFICE_TOOLS.find((t) => t.name === "comment")!;

async function office(t: TestContext) {
  const dir = tempDir(t, "comment-tool");
  const db = openDatabase(":memory:");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const me = { id: "a1", teamId: "t1", role: "lead", cwd: null, name: "Ada", status: "idle" } as unknown as WorldAgent;
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [me], messages: [] } as unknown as WorldState;
  const comments = new PageComments(db, {
    state: () => state, instruct: () => ({ id: "m1" }) as Message, resolve: () => me, media: (id) => inbox.uploads.media(id)?.kind ?? null, file: (id) => inbox.uploads.media(id)?.path ?? null,
    message: (id) => ({ id, deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
  }, join(dir, "page-comments.json"), undefined, { landingPollMs: 0 });
  const world = { resolve: () => me, state: () => state, snapshot: () => state, reconcile: () => {}, invalidate: () => {}, onChange: () => {}, react: async () => {} } as unknown as World;
  const { server, port } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, world, pageComments: comments }));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); db.close(); });
  const base = `http://127.0.0.1:${port}`;
  const send = () => {
    const { id } = comments.enqueue("t1", { text: "The orbit looks wrong.", page: { url: "http://localhost:3000/orbits" } });
    comments.sync();
    return id;
  };
  let calls = 0;
  const run = async (args: Record<string, unknown>) => {
    const session = { harness: "pi" as const, sessionId: "lead" };
    const context: ToolContext = { client: createAgentClient({ baseUrl: base, session }), request: createAgentRequest({ baseUrl: base }), session, callId: `toolu_${++calls}` };
    const out = await runTool(tool, args, context);
    return { isError: out.isError === true, ...JSON.parse(out.text) as { refused?: string; status?: string } };
  };
  const file = (name: string, bytes: Buffer) => { const path = join(dir, name); writeFileSync(path, bytes); return path; };
  const last = (id: string) => comments.thread(id).entries.at(-1)!;
  const kept = () => { try { return readdirSync(join(dir, "files"), { recursive: true }).filter((f) => /\.(png|mp4)$/.test(String(f))).length + readdirSync(join(dir, "uploads"), { recursive: true }).length; } catch { return 0; } };
  return { inbox, me, base, comments, send, run, file, last, kept, dir };
}

test("a fix, a finding and a question carry their pictures, video, options and explanation to the comment", async (t) => {
  const { comments, send, run, file, last } = await office(t);
  const png = file("now.png", PNG), mp4 = file("orbit.mp4", MP4);

  const a = send();
  assert.equal((await run({ id: a, action: "reply", note: "See this.", media: [{ path: png }] })).isError, false);
  assert.deepEqual([last(a).card, last(a).images.length], [null, 1], "a plain reply keeps plain images");
  assert.equal((await run({ id: a, action: "reply", media: [{ path: png, caption: "Now" }, { path: mp4 }] })).isError, false, "pictures alone are a reply");
  assert.deepEqual([last(a).card?.type, last(a).card?.media.map((m) => [m.type, m.caption])], ["finding", [["image", "Now"], ["video", null]]]);

  assert.equal((await run({ id: a, action: "fixed", note: "Moved the focus.", commit: "abc1234", explain: "The ellipse had its focus at the centre.", media: [{ path: png }] })).status, "fixed");
  assert.deepEqual([last(a).kind, last(a).explain, last(a).card?.type, last(a).card?.media.length], ["fix", "The ellipse had its focus at the centre.", "check", 1]);
  assert.equal((await run({ id: a, action: "reply", note: "And on a phone.", media: [{ path: png }] })).isError, false, "a fixed comment still takes a picture");
  assert.equal(comments.get(a).status, "fixed");

  const b = send();
  assert.equal((await run({ id: b, action: "ask", note: "Which focus?", title: "The star", options: ["Left: as in the book", "Right: easier to read"], recommend: "Left" })).isError, false);
  assert.deepEqual([comments.get(b).choices?.title, comments.get(b).choices?.options.map((o) => o.label), comments.get(b).choices?.recommend], ["The star", ["Left", "Right"], "a"]);
});

test("show names each entry's pictures and videos as files on this machine, numbered and with their captions; a page is given none", async (t) => {
  const { inbox, base, comments, send, run, file } = await office(t);
  const id = send(); const png = file("now.png", PNG), mp4 = file("orbit.mp4", MP4);
  type Shown = { entries: Array<{ n: number; text: string; media?: Array<{ number: number; kind: string; caption?: string; path: string | null }> }> };
  const show = async (since?: number) => (await run({ id, action: "show", ...(since === undefined ? {} : { since }) }) as unknown as Shown).entries;
  assert.equal((await show())[0]!.media, undefined, "an entry without any says nothing");

  comments.reply(id, { text: "Like these.", images: [inbox.uploads.save({ data: PNG.toString("base64") }).id, inbox.uploads.save({ data: PNG.toString("base64") }).id] });
  await run({ id, action: "reply", note: "Now so.", media: [{ path: png, caption: "The focus" }, { path: mp4 }] });
  const [, founder, team] = await show();
  assert.deepEqual(founder!.media!.map((m) => [m.number, m.kind, m.caption]), [[1, "image", undefined], [2, "image", undefined]]);
  assert.deepEqual(team!.media!.map((m) => [m.number, m.kind, m.caption]), [[1, "image", "The focus"], [2, "video", undefined]]);
  assert.deepEqual(readFileSync(founder!.media![0]!.path!), PNG, "the path opens the picture itself");
  assert.deepEqual(readFileSync(team!.media![1]!.path!), MP4);
  assert.deepEqual((await show(founder!.n)).map((e) => e.media!.length), [2], "since: the later entry's only");

  rmSync(founder!.media![1]!.path!);
  assert.equal((await show())[1]!.media![1]!.path, null, "one the office no longer holds is still counted");

  const page = await fetch(`${base}/api/page-comments/${id}/files`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ session: { harness: "pi", sessionId: "lead" } }) });
  assert.equal(page.status, 403);
  assert.ok(!JSON.stringify(comments.thread(id)).includes(inbox.uploads.dir), "the conversation a page reads holds no path");
});

test("what does not fit is refused as a result, before anything is uploaded or written", async (t) => {
  const { comments, send, run, file, kept } = await office(t);
  const id = send(); const png = file("now.png", PNG); const entries = comments.thread(id).entries.length; const files = kept();
  const media = [{ path: png }];
  for (const [args, why] of [
    [{ action: "show", media }, /show takes only id and since/],
    [{ action: "reply", note: "x", options: ["A", "B"] }, /options belong on ask/],
    [{ action: "ask", note: "Q?", options: ["A"], media }, /one is not a choice/],
    [{ action: "ask", note: "Q?", options: ["1", "2", "3", "4", "5", "6", "7"], media }, /at most 6/],
    [{ action: "ask", note: "Q?", recommend: "A", media }, /recommend needs options/],
    [{ action: "reply", note: "x", explain: "more", media }, /explain goes with fixed, declined or answered/],
    [{ action: "reply", note: "x", media: Array(9).fill({ path: png }) }, /at most 8/],
    [{ action: "reply", note: "x", media: [{ path: "now.png" }] }, /media: "now\.png" is not an absolute path/],
    [{ action: "reply", note: "x", media: [{ path: join(png, "gone.png") }] }, /cannot read media/],
    [{ action: "fixed", media }, /note: fixed needs one/],
  ] as const) {
    const out = await run({ id, ...args });
    assert.equal(out.isError, true, JSON.stringify(args));
    assert.match(String(out.refused), why);
  }
  assert.equal(kept(), files, "nothing was uploaded");
  // Its name says picture and its bytes do not: the office's own refusal.
  assert.ok((await run({ id, action: "reply", note: "x", media: [{ path: file("secret.png", Buffer.from("TOKEN=1")) }] })).refused);
  assert.ok((await run({ id, action: "reply", note: "x", media: [{ path: file("not.mp4", Buffer.from("TOKEN=1")) }] })).refused);
  assert.equal(comments.thread(id).entries.length, entries, "nothing was written");
});

test("another team's agent cannot mark, answer or ask on a comment, by tool or command; one on no team can as before", async (t) => {
  const { me, comments, send, run } = await office(t);
  const id = send(); const entries = comments.thread(id).entries.length;
  me.teamId = "t2";
  for (const args of [{ action: "reply", note: "x" }, { action: "ask", note: "Q?" }, { action: "working" }, { action: "fixed", note: "x", commit: "abc1234" }]) {
    assert.match(String((await run({ id, ...args })).refused), /is Cosmology's: only its own team marks, answers or asks on it/, args.action);
  }
  assert.deepEqual([comments.thread(id).entries.length, comments.get(id).status === "working"], [entries, false]);
  me.teamId = null;
  assert.equal((await run({ id, action: "reply", note: "x" })).isError, false);
});

test("`inbox comment fixed --image` without a title keeps the picture, on a card of its own", async (t) => {
  const { base, send, file, last } = await office(t);
  const id = send();
  const out = await new Promise<string>((done) => execFile(process.execPath, ["bin/inbox", "comment", "fixed", id, "--commit", "abc1234", "--note", "Moved.", "--image", file("now.png", PNG), "--harness", "pi", "--session", "lead"],
    { env: { ...process.env, INBOX_URL: base } }, (_e, stdout, stderr) => done(stdout + stderr)));
  assert.match(out, /fixed/);
  assert.deepEqual([last(id).kind, last(id).card?.type, last(id).card?.media.length], ["fix", "check", 1]);
});
