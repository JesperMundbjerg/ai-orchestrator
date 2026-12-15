// PROPOSED (marker cards prototype): a page comment's thread entries may be cards. A team's reply is a finding (or a plan)
// with images and videos, a question may offer options the founder chooses from (the choice is the answer: the comment
// goes back to working and the lead hears the option as offered), and a fix may say "fixed, please check" with what to
// look at. The page's thread view and the office read the same entries; the page passes its own theme tokens, and only
// safe ones survive. Videos are copied into card media from a local path: no page may name a path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments, videoExtension } from "../src/server/pagecomments.ts";
import { acceptEmbedMessage, cleanCard, cleanTheme, commentEvent, mediaUrl } from "../src/shared/pagecomments.ts";
import { markerLines as threadView, markerTurn } from "../src/ui/markerThread.ts";
import type { Message, WorldAgent, WorldState } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";

const IMG = "11111111-2222-3333-4444-555555555555.png";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "inbox-cards-"));
  const state = { teams: [{ id: "t1", name: "Cosmology", path: null, worktrees: [] }], agents: [{ id: "a1", teamId: "t1", role: "lead", cwd: null, name: "Lead", status: "idle" }] } as unknown as WorldState;
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const told: Array<{ text?: string }> = [];
  const db = openDatabase(":memory:");
  const comments = new PageComments(db, {
    state: () => state,
    instruct: (_team, input) => { told.push(input); return { id: `m${told.length}` } as Message; },
    message: (id) => ({ id, deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
    resolve: () => ({ name: "Ada" }) as WorldAgent,
  }, join(dir, "page-comments.json"), () => new Date(clock += 1000), { landingPollMs: 0 });
  const send = (text = "The orbit looks wrong.", extra: Record<string, unknown> = {}) => {
    const id = comments.enqueue("t1", { text, page: { url: "http://localhost:3000/en/orbits/2" }, ...extra }).id;
    comments.sync();
    return id;
  };
  return { comments, db, dir, send, told, lead: { harness: "pi" as const, sessionId: "lead" } };
}

test("a team's finding carries images and videos; the page and the office read the same card", () => {
  const { comments, send, lead } = setup();
  const id = send();
  const vid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.webm";
  comments.reply(id, { text: "The ellipse is drawn with the wrong focus.", session: lead, card: { title: "Finding: the focus is off", media: [{ id: IMG, caption: "Now" }, { id: vid, caption: "One orbit" }] } });
  const { entries } = comments.thread(id);
  const card = entries.at(-1)!.card!;
  assert.deepEqual([card.type, card.title, card.media.map((m) => [m.type, m.caption, mediaUrl(m)])], [
    "finding", "Finding: the focus is off", [["image", "Now", `/uploads/${IMG}`], ["video", "One orbit", `/card-media/${vid}`]],
  ]);
  assert.equal(entries[0]!.card, null, "the founder's comment is no card");
  assert.deepEqual(threadView(entries).map((l) => l.head), ["You commented", "Ada posted a finding"]);
  assert.throws(() => comments.reply(id, { text: "Me too", card: { title: "x" } }), /only the team posts cards/, "the founder replies in words and images");
  assert.throws(() => comments.reply(id, { text: "x", session: lead, card: { media: [{ id: "../../etc/passwd" }] } }), /is not an uploaded image or card video/);
});

test("a question with options is chosen: the choice is the answer, the lead hears the option as offered, and asking ends", () => {
  const { comments, send, lead, told } = setup();
  const id = send("Let's plan this chapter.", { kind: "plan" });
  const asked = comments.ask(id, {
    question: "How should the chapter open?", session: lead,
    card: { title: "Plan: chapter 2", plan: true, options: ["Start with the orbit: the reader sees the ellipse first", "Start with Kepler's law: the formula first, then the picture"], recommend: "Start with the orbit" },
  });
  assert.equal(asked.state, "asked");
  assert.deepEqual([asked.choices?.title, asked.choices?.options.map((o) => o.id), asked.choices?.recommend], ["Plan: chapter 2", ["a", "b"], "a"]);
  assert.deepEqual(commentEvent(asked).choices, asked.choices, "the page hears the open options with the status");
  assert.equal(markerTurn(asked).text, "Your turn: Ada asks you to choose");
  const line = threadView(comments.thread(id).entries, asked.choices!.n).at(-1)!;
  assert.deepEqual([line.head, line.choosable, line.card?.type], ["Ada proposes a plan to choose", true, "plan"]);

  assert.throws(() => comments.answer(id, { choice: "c" }), /choose one of the options offered: a \(Start with the orbit\), b/);
  const chose = comments.answer(id, { choice: "b", text: "Formula first suits the older readers." });
  assert.deepEqual([chose.status, chose.choices, chose.answer], ["working", null, "Chose Start with Kepler's law: Formula first suits the older readers."]);
  assert.match(told.at(-1)!.text!, /The founder chose: Start with Kepler's law \(the formula first, then the picture\)\nTheir note: Formula first suits the older readers\./);
  const entries = comments.thread(id).entries;
  assert.deepEqual([entries.at(-1)!.kind, entries.at(-1)!.card?.type, entries.at(-1)!.card?.choice?.id, entries.at(-1)!.text], ["answer", "choice", "b", "Formula first suits the older readers."]);
  assert.equal(threadView(entries, null).find((l) => l.card?.type === "plan")!.choosable, false, "an answered question offers nothing more");
  assert.throws(() => comments.answer(id, { choice: "a" }), /no open question/);
});

test("a plain question still takes words, and a question without options refuses a choice", () => {
  const { comments, send, lead } = setup();
  const id = send();
  const asked = comments.ask(id, { question: "Which orbit?", session: lead });
  assert.equal(asked.choices, null);
  assert.throws(() => comments.answer(id, { choice: "a" }), /offers no options: answer in words/);
  assert.equal(comments.answer(id, { text: "The moon's." }).answer, "The moon's.");
});

test("fixed, please check: a fix card with what to look at, verified as any fix", () => {
  const { comments, send, lead } = setup();
  const id = send();
  const fixed = comments.setStatus(id, { status: "fixed", note: "Focus moved to the Sun", commit: "abc1234", session: lead, card: { title: "Fixed: please check", media: [{ id: IMG, caption: "After" }] } });
  assert.equal(fixed.state, "fixed");
  const fix = comments.thread(id).entries.at(-1)!;
  assert.deepEqual([fix.kind, fix.card?.type, fix.card?.media[0]?.caption], ["fix", "check", "After"]);
  assert.equal(markerTurn(fixed).text, "Your turn: Ada fixed it, check it");
  assert.equal(comments.verify(id, { verdict: "verified" }).comment.state, "done");
});

test("a card is checked: options only on a question, at least two, at most 6; a recommendation must be one of them", () => {
  assert.match(cleanCard({ options: ["a: b", "c"] }, "finding") as string, /only a question offers options/);
  assert.match(cleanCard({ options: ["Only one"] }, "question") as string, /one option is not a choice/);
  assert.match(cleanCard({ options: ["1", "2", "3", "4", "5", "6", "7"] }, "question") as string, /at most 6 options/);
  assert.match(cleanCard({ options: ["Yes", "No"], recommend: "Maybe" }, "question") as string, /recommend/);
  const ok = cleanCard({ options: ["Yes: ship it", "No"], recommend: "b" }, "question");
  assert.ok(typeof ok !== "string");
  assert.deepEqual(ok.options, [{ id: "a", label: "Yes", consequence: "ship it" }, { id: "b", label: "No", consequence: null }]);
  assert.equal(ok.recommend, "b");
});

test("a page's theme keeps only known tokens with safe values", () => {
  const theme = cleanTheme({ bg: "#101820", accent: "rgb(255, 140, 0)", font: "\"Iowan Old Style\", Georgia, serif", radius: "2px", text: "url(https://evil.example/x)", line: "red; background: url(x)", nope: "#fff" } as Record<string, string>);
  assert.deepEqual(theme, { bg: "#101820", accent: "rgb(255, 140, 0)", font: "\"Iowan Old Style\", Georgia, serif", radius: "2px" });
  const origins = ["http://localhost:*"];
  assert.deepEqual(acceptEmbedMessage("http://localhost:3000", { type: "office-comment:theme", version: 1, tokens: { accent: "#ff8a3d", text: "expression(alert(1))" } }, origins), { type: "theme", tokens: { accent: "#ff8a3d" } });
  assert.equal(acceptEmbedMessage("https://evil.example", { type: "office-comment:theme", version: 1, tokens: { accent: "#fff" } }, origins), null, "only an allowed page themes the view");
  assert.deepEqual(acceptEmbedMessage("http://localhost:3000", { type: "office-comment:choose", version: 1, requestId: "r1", id: "pc-abc1234567", option: "b", note: "yes" }, origins), { type: "choose", requestId: "r1", id: "pc-abc1234567", option: "b", note: "yes" });
  assert.equal(acceptEmbedMessage("http://localhost:3000", { type: "office-comment:choose", version: 1, id: "pc-abc1234567", option: "zz" }, origins), null);
  assert.deepEqual(acceptEmbedMessage("http://localhost:3000", { type: "office-comment:show", version: 1, id: "pc-abc1234567" }, origins), { type: "show", id: "pc-abc1234567" });
  assert.deepEqual(acceptEmbedMessage("http://localhost:3000", { type: "office-comment:reply", version: 1, id: "pc-abc1234567", text: " Which way? " }, origins), { type: "reply", requestId: null, id: "pc-abc1234567", text: " Which way? " }, "the office trims it when it stores it");
  assert.equal(acceptEmbedMessage("http://localhost:3000", { type: "office-comment:reply", version: 1, id: "pc-abc1234567", text: "  " }, origins), null, "a reply says something");
});

test("video card media: by its bytes, from a local path, never from a page; served with ranges", async (t) => {
  const { comments, db, dir, send, lead } = setup();
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, pageComments: comments }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  const webm = join(dir, "orbit.webm");
  writeFileSync(webm, Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60, 7)]));
  const mp4 = join(dir, "orbit.mp4");
  writeFileSync(mp4, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(40, 1)]));
  const fake = join(dir, "notes.webm");
  writeFileSync(fake, "plain text, named like a video");
  const link = join(dir, "link.webm");
  symlinkSync(webm, link);

  assert.equal((await post("/api/page-comments/media", { path: webm }, { origin: base })).status, 403, "not even the office's own page names a path");
  assert.equal((await post("/api/page-comments/media", { path: webm }, { origin: "http://localhost:3000" })).status, 403);
  assert.equal((await post("/api/page-comments/media", { path: fake })).status, 415, "the bytes decide, not the name");
  assert.equal((await post("/api/page-comments/media", { path: link })).status, 400, "a link is refused");
  assert.equal((await post("/api/page-comments/media", { path: join(dir, "missing.webm") })).status, 400);
  const saved = await (await post("/api/page-comments/media", { path: webm })).json() as { id: string; url: string };
  assert.match(saved.id, /^[0-9a-f-]{36}\.webm$/);
  const savedMp4 = await (await post("/api/page-comments/media", { path: mp4 })).json() as { id: string };
  assert.match(savedMp4.id, /\.mp4$/);

  const ranged = await fetch(`${base}${saved.url}`, { headers: { range: "bytes=0-3" } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("content-type"), "video/webm");
  assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal((await fetch(`${base}/card-media/..%2Fpage-comments.json`)).status, 404);
  assert.equal((await fetch(`${base}/card-media/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.webm`)).status, 404);

  const id = send();
  const replied = await post(`/api/page-comments/${id}/reply`, { text: "One orbit", session: lead, card: { media: [{ id: saved.id }] } });
  assert.equal(replied.status, 200);
  const thread = await (await fetch(`${base}/api/page-comments/${id}`)).json() as { entries: Array<{ card: { type: string; media: Array<{ type: string }> } | null }> };
  assert.deepEqual([thread.entries.at(-1)!.card?.type, thread.entries.at(-1)!.card?.media[0]?.type], ["finding", "video"]);
  assert.equal((await post(`/api/page-comments/${id}/reply`, { text: "From a page", card: { title: "x" } })).status, 400, "a card needs the team's session");
  const asked = await post(`/api/page-comments/${id}/ask`, { question: "Which?", session: lead, card: { options: ["Left", "Right"] } });
  assert.equal(((await asked.json()) as { choices: { options: unknown[] } }).choices.options.length, 2);
  assert.equal((await post(`/api/page-comments/${id}/answer`, { choice: "b" })).status, 200, "the founder chooses with a choice and no words");
  assert.equal((await post(`/api/page-comments/${id}/answer`, {})).status, 400);
});

test("video bytes: MP4 and MOV by their ftyp brand, WebM by its EBML header, anything else none", () => {
  assert.equal(videoExtension(Buffer.from([0, 0, 0, 0x14, ...Buffer.from("ftypqt  ")])), "mov");
  assert.equal(videoExtension(Buffer.from([0, 0, 0, 0x14, ...Buffer.from("ftypmp42")])), "mp4");
  assert.equal(videoExtension(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01])), "webm");
  assert.equal(videoExtension(Buffer.from("GIF89a......")), null);
});
