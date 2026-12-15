// Marker images (founder, 2026-12: "Add it"): the founder's moves on a marker's conversation carry images, pasted, dropped
// or a 📷 screenshot, in the office's team panel and in the page's thread view alike. They are uploads (POST /api/uploads),
// named by id on the reply, the answer (in words or a choice) and the verdict (Looks right / Still wrong), kept with that
// thread entry, and handed to the lead with the message that tells it; a verdict that tells nobody keeps them in the
// thread. An entry names only images the office holds, at most eight, never a video, refused before anyone is told.
// The thread view asks its page for a screenshot over the same postMessage contract: only an allowed origin's answers
// count, and only a PNG, JPEG, GIF or WebP data: URL within the upload limit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { acceptBridgeMessage as acceptShotMessage, shotRequest, SHOT_URL_MAX } from "../src/ui/embed/bridge.ts";
import { pickImages, MAX_IMAGES } from "../src/ui/embed/images.ts";
import type { Message, WorldAgent, WorldState } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";

const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

async function office(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "inbox-marker-images-"));
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [{ id: "a1", teamId: "t1", role: "lead", cwd: null, name: "Lead", status: "idle" }] } as unknown as WorldState;
  const told: Array<{ text?: string; images?: string[] }> = [];
  const db = openDatabase(":memory:");
  let inbox: Inbox | null = null;
  let clock = Date.parse("2026-12-15T10:00:00Z");
  const comments = new PageComments(db, {
    state: () => state,
    instruct: (_team, input) => { told.push(input); return { id: `m${told.length}` } as Message; },
    message: (id) => ({ id, deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
    resolve: () => ({ name: "Ada" }) as WorldAgent,
    media: (id) => inbox!.uploads.media(id)?.kind ?? null,
  }, join(dir, "page-comments.json"), () => new Date(clock += 1000), { landingPollMs: 0 });
  inbox = new Inbox(db, join(dir, "files"), noPresence);
  const { server } = await listenMade((port) => createInboxServer(inbox!, null, { port, staticDir: null, pageComments: comments }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const upload = async (data: string) => (await post("/api/uploads", { data })).body.id as string;
  const send = (text: string) => {
    const id = comments.enqueue("t1", { text, page: { url: "http://localhost:3000/en/orbits/2" } }).id;
    comments.sync();
    return id;
  };
  const entries = async (id: string) => ((await (await fetch(`${base}/api/page-comments/${id}`)).json()) as { entries: Array<{ kind: string; from: string; text: string; images: string[]; verdict: string | null }> }).entries;
  return { dir, comments, post, upload, send, entries, told, lead: { harness: "pi" as const, sessionId: "lead" } };
}

test("a founder's reply, answer and verdicts carry images over HTTP: kept on the entry, handed to the lead with the message", async (t) => {
  const { comments, post, upload, send, entries, told, lead } = await office(t);
  const shot = await upload(PIXEL);
  const pasted = await upload(GIF);
  const id = send("The orbit looks wrong.");

  // A reply with words and two images, then one with an image alone (a screenshot says it).
  assert.equal((await post(`/api/page-comments/${id}/reply`, { text: "Here it is on my phone.", images: [shot, pasted], clientId: "r1" })).status, 200);
  assert.deepEqual(told.at(-1)!.images, [shot, pasted], "the lead gets the images with the reply");
  assert.equal((await post(`/api/page-comments/${id}/reply`, { images: [shot], clientId: "r2" })).status, 200);
  assert.match(told.at(-1)!.text!, /\(images attached\)/);

  // An answer in words with an image.
  comments.ask(id, { question: "Which planet do you mean?", session: lead });
  assert.equal((await post(`/api/page-comments/${id}/answer`, { text: "The inner one, circled.", images: [pasted] })).status, 200);
  assert.deepEqual(told.at(-1)!.images, [pasted]);

  // A choice with its note and an image.
  comments.ask(id, { question: "Where should the star go?", session: lead, card: { options: ["Focus", "Centre"] } });
  const n = comments.get(id).choices!.n;
  assert.equal((await post(`/api/page-comments/${id}/answer`, { choice: "a", question: n, text: "Like this sketch.", images: [shot] })).status, 200);
  assert.deepEqual(told.at(-1)!.images, [shot]);

  // Still wrong, with the screenshot of what is still wrong; then Looks right, with a screenshot of what was looked at.
  comments.setStatus(id, { status: "fixed", note: "Star moved to the focus", commit: "abc1234", session: lead });
  assert.equal((await post(`/api/page-comments/${id}/verify`, { verdict: "still-wrong", note: "The label still covers it.", images: [shot] })).status, 200);
  assert.deepEqual(told.at(-1)!.images, [shot], "the lead gets the screenshot with the send-back");
  comments.setStatus(id, { status: "fixed", note: "Label moved outside the ring", commit: "abc1235", session: lead });
  const before = told.length;
  assert.equal((await post(`/api/page-comments/${id}/verify`, { verdict: "verified", note: "Right on the phone too.", images: [pasted] })).status, 200);
  assert.equal(told.length, before, "Looks right tells nobody: its note and images stay in the thread");

  const thread = (await entries(id)).filter((e) => e.from === "founder").map((e) => [e.kind, e.verdict ?? "", e.text, e.images]);
  assert.deepEqual(thread, [
    ["comment", "", "The orbit looks wrong.", []],
    ["reply", "", "Here it is on my phone.", [shot, pasted]],
    ["reply", "", "", [shot]],
    ["answer", "", "The inner one, circled.", [pasted]],
    ["answer", "", "Like this sketch.", [shot]],
    ["verdict", "still-wrong", "The label still covers it.", [shot]],
    ["verdict", "verified", "Right on the phone too.", [pasted]],
  ]);
});

test("an entry names only images the office holds, at most eight and never a video, refused before anyone is told", async (t) => {
  const { dir, comments, post, upload, send, entries, told, lead } = await office(t);
  const id = send("The label overlaps.");
  const webm = join(dir, "orbit.webm");
  writeFileSync(webm, Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60, 7)]));
  const video = (await post("/api/uploads/video", { path: webm })).body.id as string;
  const real = await upload(PIXEL);
  const missing = "11111111-2222-3333-4444-555555555555.png";
  const told0 = told.length;
  const count = (await entries(id)).length;

  const refused = await post(`/api/page-comments/${id}/reply`, { text: "See this", images: [missing] });
  assert.deepEqual([refused.status, refused.body.error], [400, `no uploaded image ${missing}`]);
  assert.equal((await post(`/api/page-comments/${id}/reply`, { text: "See this", images: ["../page-comments.json"] })).status, 400);
  assert.match(video, /\.webm$/);
  assert.equal((await post(`/api/page-comments/${id}/reply`, { text: "A video", images: [video] })).status, 400, "a video is a card's media, never an entry's image");
  const nine = await Promise.all(Array.from({ length: 9 }, () => upload(PIXEL)));
  assert.match(String((await post(`/api/page-comments/${id}/reply`, { text: "All of them", images: nine })).body.error), /at most 8 images/);
  assert.equal((await post(`/api/page-comments/${id}/reply`, { text: "Eight is fine", images: nine.slice(0, 8), clientId: "eight" })).status, 200);

  comments.ask(id, { question: "Which label?", session: lead });
  assert.equal((await post(`/api/page-comments/${id}/answer`, { text: "This one", images: [missing] })).status, 400);
  assert.equal(comments.get(id).status, "asked", "a refused answer answers nothing");
  // An answer needs its words: images alone are a reply, not an answer.
  assert.equal((await post(`/api/page-comments/${id}/answer`, { images: [real] })).status, 400);
  await post(`/api/page-comments/${id}/answer`, { text: "The top one" });

  comments.setStatus(id, { status: "fixed", note: "Moved", commit: "abc1234", session: lead });
  assert.equal((await post(`/api/page-comments/${id}/verify`, { verdict: "still-wrong", note: "No", images: [missing] })).status, 400);
  assert.equal((await post(`/api/page-comments/${id}/verify`, { verdict: "verified", images: [missing] })).status, 400);
  assert.equal(comments.get(id).status, "fixed", "a refused verdict judges nothing");

  // The team's reply is held to the same rule (it tells nobody, so nothing else would catch it).
  assert.throws(() => comments.reply(id, { text: "Look", images: [missing], session: lead }), /no uploaded image/);

  const added = (await entries(id)).slice(count).map((e) => [e.kind, e.images.length]);
  assert.deepEqual(added, [["reply", 8], ["question", 0], ["answer", 0], ["fix", 0]], "only what went through was added");
  assert.equal(told.length - told0, 2, "the lead heard the eight-image reply and the answer, nothing refused");
});

test("the thread view takes a page's 📷 answers only from an allowed origin, and only an image within the upload limit", () => {
  const allow = ["http://localhost:*"];
  const page = "http://localhost:3000";
  assert.deepEqual(shotRequest("s-1"), { type: "office-comment:screenshot-request", version: 1, requestId: "s-1" });
  assert.deepEqual(acceptShotMessage(page, { type: "office-comment:capture", version: 1, available: true }, allow), { type: "capture", available: true });
  assert.deepEqual(acceptShotMessage(page, { type: "office-comment:capture", version: 1, available: "yes" }, allow), { type: "capture", available: false });
  assert.deepEqual(acceptShotMessage(page, { type: "office-comment:screenshot", version: 1, requestId: "s-1", image: PIXEL }, allow), { type: "screenshot", requestId: "s-1", image: PIXEL });
  assert.equal(acceptShotMessage("https://evil.example", { type: "office-comment:screenshot", version: 1, requestId: "s-1", image: PIXEL }, allow), null, "another origin is not heard");
  assert.equal(acceptShotMessage(page, { type: "office-comment:screenshot", version: 2, requestId: "s-1", image: PIXEL }, allow), null);
  assert.equal(acceptShotMessage(page, { type: "office-comment:screenshot", version: 1, requestId: "../x", image: PIXEL }, allow), null);
  for (const image of ["data:image/svg+xml;base64,PHN2Zz4=", "javascript:alert(1)", "http://localhost:3000/shot.png", `data:image/png;base64,${"A".repeat(SHOT_URL_MAX)}`]) {
    const out = acceptShotMessage(page, { type: "office-comment:screenshot", version: 1, requestId: "s-2", image }, allow);
    assert.ok(out && "error" in out && /PNG, JPEG, GIF or WebP/.test(out.error), `refused: ${image.slice(0, 30)}`);
  }
  const failed = acceptShotMessage(page, { type: "office-comment:screenshot", version: 1, requestId: "s-3", error: "canvas tainted" }, allow);
  assert.deepEqual(failed, { type: "screenshot", requestId: "s-3", error: "canvas tainted" });
  assert.equal(acceptShotMessage(page, { type: "office-comment:show", version: 1, id: "pc-1" }, allow), null, "other embed messages are not the bridge's");
  assert.deepEqual(acceptShotMessage(page, { type: "office-comment:screenshot", version: 1, requestId: "s-4", cancelled: true }, allow), { type: "screenshot", requestId: "s-4", cancelled: true }, "a shot the founder cancelled on the page");
  assert.deepEqual(acceptShotMessage(page, { type: "office-comment:hide", version: 1 }, allow), { type: "hide" }, "the page closed the panel");
  assert.equal(acceptShotMessage("https://elsewhere.example", { type: "office-comment:hide", version: 1 }, allow), null, "hide only from an allowed page");
});

test("both views attach what the office would store: image types only, at most eight, at most 10 MB each", () => {
  const file = (type: string, size = 10, name = "x") => new File([new Uint8Array(size)], name, { type });
  assert.deepEqual(pickImages([file("text/plain")], 0), { take: [], error: "Only PNG, JPEG, GIF and WebP images can be attached." });
  assert.deepEqual(pickImages([], 0), { take: [], error: null });
  const two = [file("image/png"), file("image/webp")];
  assert.equal(pickImages(two, 0).take.length, 2);
  assert.deepEqual([pickImages(two, MAX_IMAGES - 1).take.length, pickImages(two, MAX_IMAGES - 1).error], [1, "At most 8 images at a time."]);
  const big = pickImages([file("image/jpeg", 10 * 1024 * 1024 + 1, "huge.jpg"), file("image/gif")], 0);
  assert.deepEqual([big.take.map((f) => f.type), big.error], [["image/gif"], "huge.jpg is over 10 MB."]);
});
