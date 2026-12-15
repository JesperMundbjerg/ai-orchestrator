// Marker cards (DESIGN "A marker's card is how an entry is presented"): a page comment's thread entries may be cards. A
// team's reply is a finding with images and videos, a question may offer options the founder chooses from (the choice is
// the answer: the comment goes back to working and the lead hears the option as offered; a choice sent again is a no-op),
// and a fix may say "fixed, please check" with what to look at. On a comment of kind "plan" the team's replies and
// questions are plan cards; a fix is never one. The page's thread view and the office read the same entries; the page
// passes its own theme tokens, and only safe ones survive. A card's images and videos are uploads the office holds; a
// video is copied in from a local path, which no page may name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { videoExtension } from "../src/server/uploads.ts";
import { acceptEmbedMessage, cleanCard, cleanTheme, commentEvent, mediaUrl } from "../src/shared/pagecomments.ts";
import { markerLines as threadView, markerMoves, markerTurn, showsBadge } from "../src/ui/markerThread.ts";
import type { Message, WorldAgent, WorldState } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";

const IMG = "11111111-2222-3333-4444-555555555555.png";

function setup(media?: (id: string) => "image" | "video" | null) {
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
    ...(media ? { media: (id: string) => media(id) } : {}),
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
    "finding", "Finding: the focus is off", [["image", "Now", `/uploads/${IMG}`], ["video", "One orbit", `/uploads/${vid}`]],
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
    card: { title: "Plan: chapter 2", options: ["Start with the orbit: the reader sees the ellipse first", "Start with Kepler's law: the formula first, then the picture"], recommend: "Start with the orbit" },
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
  assert.throws(() => comments.answer(id, { choice: "a" }), /no open question: question \d+ was answered with Start with Kepler's law/, "another option, once chosen, is refused");
});

test("a choice sent again is a no-op that returns the comment as it stands, also after a new question", () => {
  const { comments, send, lead, told } = setup();
  const id = send();
  const first = comments.ask(id, { question: "Which focus?", session: lead, card: { options: ["Left", "Right"] } });
  const n = first.choices!.n;
  const chose = comments.answer(id, { choice: "a", question: n });
  const entries = comments.thread(id).entries.length;
  const toldBefore = told.length;
  assert.deepEqual(comments.answer(id, { choice: "a", question: n }), chose, "the same choice again: nothing changes");
  assert.deepEqual(comments.answer(id, { choice: "a" }), chose, "without the question it names the last one chosen on");
  assert.equal(comments.thread(id).entries.length, entries, "no second answer in the thread");
  assert.equal(told.length, toldBefore, "the lead hears it once");
  assert.throws(() => comments.answer(id, { choice: "b", question: n }), (e: Error & { status?: number }) => /no open question/.test(e.message) && (e as { status?: number }).status === 409);

  // The lead asks again; the old choice replayed by its question is still a no-op, a new choice on the old one is refused.
  const second = comments.ask(id, { question: "Which colour?", session: lead, card: { options: ["Gold", "White"] } });
  assert.deepEqual(comments.answer(id, { choice: "a", question: n }), second, "the old choice replayed changes nothing while the new question is open");
  assert.throws(() => comments.answer(id, { choice: "b", question: n }), /question \d+ on .* is no longer open: the open question is \d+/);
  assert.equal(comments.answer(id, { choice: "b", question: second.choices!.n }).answer, "Chose White");
});

test("on a comment of kind plan the team's replies and questions are plan cards; a fix is a check, and a plan field is refused", () => {
  const { comments, send, lead } = setup();
  const id = send("Let's plan chapter 3.", { kind: "plan" });
  comments.reply(id, { text: "Open with the orbit, then the law.", session: lead });
  assert.equal(comments.thread(id).entries.at(-1)!.card?.type, "plan", "a plain reply on a plan is a plan to read");
  comments.reply(id, { text: "Me: I like it.", });
  assert.equal(comments.thread(id).entries.at(-1)!.card, null, "the founder's reply is never a card");
  const asked = comments.ask(id, { question: "Which opening?", session: lead, card: { options: ["Orbit", "Law"] } });
  assert.equal(comments.thread(id).entries.at(-1)!.card?.type, "plan", "a question with options on a plan is a plan to choose");
  comments.answer(id, { choice: "a", question: asked.choices!.n });
  comments.setStatus(id, { status: "fixed", note: "Drafted", commit: "abc1234", session: lead, card: { title: "Fixed: please check" } });
  assert.equal(comments.thread(id).entries.at(-1)!.card?.type, "check", "a fix on a plan is a check, never a plan");

  const bug = send("The orbit is wrong.", { kind: "bug" });
  comments.reply(bug, { text: "Looking.", session: lead });
  assert.equal(comments.thread(bug).entries.at(-1)!.card, null, "a plain reply elsewhere stays plain");
  assert.throws(() => comments.reply(bug, { text: "x", session: lead, card: { title: "Plan", plan: true } as never }), /a plan card comes from the comment's kind/);
  assert.throws(() => comments.setStatus(bug, { status: "fixed", note: "x", commit: "abc1234", session: lead, card: { plan: true } as never }), /a fix is a check card, never a plan/);
});

test("a card's images and videos must be uploads the office holds", () => {
  const vid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.webm";
  const { comments, send, lead } = setup((id) => (id === IMG ? "image" : null));
  const id = send();
  assert.throws(() => comments.reply(id, { text: "x", session: lead, card: { media: [{ id: vid }] } }), new RegExp(`no uploaded image or video ${vid}`));
  comments.reply(id, { text: "x", session: lead, card: { media: [{ id: IMG }] } });
  assert.equal(comments.thread(id).entries.at(-1)!.card?.media[0]?.id, IMG);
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

test("one field for every move: the page's thread view and the office offer the founder the same moves on the same comment", () => {
  const { comments, send, lead } = setup();
  const moves = (id: string) => { const m = markerMoves(comments.get(id)!); return [m.send, m.choose, m.ok, m.back?.label ?? null]; };
  // A question in words is answered in the field; with options, an option takes the field's words as its note.
  const words = send();
  assert.deepEqual(moves(words), ["reply", false, null, null], "with the team, the field replies");
  comments.ask(words, { question: "Which orbit?", session: lead });
  assert.deepEqual([...moves(words), markerMoves(comments.get(words)!).sendLabel], ["answer", false, null, null, "Answer"]);
  const options = send("The label.");
  const asked = comments.ask(options, { question: "Where?", session: lead, card: { options: ["Inside", "Outside"] } });
  assert.deepEqual(moves(options), ["reply", true, null, null], "options take the note; the field alone replies");
  assert.equal(acceptEmbedMessage("http://localhost:3000", { type: "office-comment:choose", version: 1, id: options, option: "a", question: asked.choices!.n }, ["http://localhost:*"])?.type, "choose");
  assert.deepEqual(acceptEmbedMessage("http://localhost:3000", { type: "office-comment:choose", version: 1, id: options, option: "a", question: -1 }, ["http://localhost:*"]), { type: "choose", requestId: null, id: options, option: "a" }, "a question that is no n is dropped, not guessed");
  // A fix is checked: Looks right, or Still wrong with the words, which it needs. Once checked, nothing is left to check.
  const fix = send("The focus.");
  comments.setStatus(fix, { status: "fixed", note: "Moved", commit: "abc1234", session: lead });
  assert.deepEqual(moves(fix), ["reply", false, "Looks right", "Still wrong"]);
  assert.match(markerMoves(comments.get(fix)!).back!.needs, /what is still wrong in the field/);
  comments.verify(fix, { verdict: "verified" });
  assert.deepEqual(moves(fix), ["reply", false, null, null]);
  // An answer or a decline waits for the founder's OK; an answer can still be sent back once seen, a decline cannot.
  const answer = send("Why?");
  comments.setStatus(answer, { status: "answered", note: "Because.", session: lead });
  assert.deepEqual(moves(answer), ["reply", false, "OK", "Still unclear"]);
  comments.verify(answer, { verdict: "verified" });
  assert.deepEqual(moves(answer), ["reply", false, null, "Still unclear"]);
  const decline = send("Bigger sun.");
  comments.setStatus(decline, { status: "declined", note: "It is to scale.", session: lead });
  assert.deepEqual(moves(decline), ["reply", false, "OK", "Fix it after all"]);
  comments.verify(decline, { verdict: "verified" });
  assert.deepEqual(moves(decline), ["reply", false, null, null]);
  // Withdrawn, nothing can be written.
  const gone = send("Never mind.");
  comments.withdraw(gone, {});
  assert.deepEqual([markerMoves(comments.get(gone)!).open, markerMoves(comments.get(gone)!).placeholder], [false, "Withdrawn"]);
  // A question with neither options nor a title reads as plain words; every other card shows its badge, a choice none.
  assert.equal(showsBadge({ type: "question", title: null, media: [], options: [], recommend: null, choice: null }), false);
  assert.equal(showsBadge({ type: "question", title: "Where?", media: [], options: [], recommend: null, choice: null }), true);
  assert.equal(showsBadge({ type: "finding", title: null, media: [], options: [], recommend: null, choice: null }), true);
  assert.equal(showsBadge({ type: "choice", title: null, media: [], options: [], recommend: null, choice: { id: "a", label: "Inside", consequence: null } }), false);
});

test("a card is checked: options only on a question, at least two, at most 6; a recommendation must be one of them", () => {
  assert.match(cleanCard({ options: ["a: b", "c"] }, "reply") as string, /only a question offers options/);
  assert.match(cleanCard({ options: ["a: b", "c"] }, "fix", "plan") as string, /only a question offers options/);
  assert.equal((cleanCard({}, "fix", "plan") as { type: string }).type, "check");
  assert.equal((cleanCard({}, "reply", " Plan ") as { type: string }).type, "plan");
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

test("a card video is an upload: by its bytes, from a local path, never from a page; served with ranges", async (t) => {
  let inbox: Inbox | null = null;
  const { comments, db, dir, send, lead } = setup((id) => inbox!.uploads.media(id)?.kind ?? null);
  inbox = new Inbox(db, join(dir, "files"), noPresence);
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
  const dot = join(dir, ".orbit.webm");
  writeFileSync(dot, Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(8)]));

  assert.equal((await post("/api/uploads/video", { path: webm }, { origin: base })).status, 403, "not even the office's own page names a path");
  assert.equal((await post("/api/uploads/video", { path: webm }, { origin: "http://localhost:3000" })).status, 403);
  assert.equal((await post("/api/uploads/video", { path: fake })).status, 415, "the bytes decide, not the name");
  assert.equal((await post("/api/uploads/video", { path: link })).status, 400, "a link is refused");
  assert.equal((await post("/api/uploads/video", { path: join(dir, "missing.webm") })).status, 400);
  assert.equal((await post("/api/uploads/video", { path: dot })).status, 400, "a dotfile is refused");
  const saved = await (await post("/api/uploads/video", { path: webm })).json() as { id: string; url: string };
  assert.match(saved.id, /^[0-9a-f-]{36}\.webm$/);
  assert.equal(saved.url, `/uploads/${saved.id}`);
  const savedMp4 = await (await post("/api/uploads/video", { path: mp4 })).json() as { id: string };
  assert.match(savedMp4.id, /\.mp4$/);

  const ranged = await fetch(`${base}${saved.url}`, { headers: { range: "bytes=0-3" } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("content-type"), "video/webm");
  assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal((await fetch(`${base}${saved.url}`, { method: "HEAD" })).headers.get("accept-ranges"), "bytes");
  // An image upload answers HEAD too, its headers without the bytes; the Allow of /uploads/ID says both.
  const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const image = await (await post("/api/uploads", { data: pixel })).json() as { id: string };
  const head = await fetch(`${base}/uploads/${image.id}`, { method: "HEAD" });
  assert.deepEqual([head.status, head.headers.get("content-type"), head.headers.get("content-length"), (await head.arrayBuffer()).byteLength], [200, "image/png", "70", 0]);
  assert.equal((await fetch(`${base}/uploads/..%2Fpage-comments.json`)).status, 404);
  assert.equal((await fetch(`${base}/uploads/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.webm`)).status, 404);
  assert.throws(() => inbox!.uploads.check([saved.id]), /no uploaded image/, "a message's images are images: a video id is none");

  const id = send();
  const replied = await post(`/api/page-comments/${id}/reply`, { text: "One orbit", session: lead, card: { media: [{ id: saved.id }] } });
  assert.equal(replied.status, 200);
  const thread = await (await fetch(`${base}/api/page-comments/${id}`)).json() as { entries: Array<{ card: { type: string; media: Array<{ type: string }> } | null }> };
  assert.deepEqual([thread.entries.at(-1)!.card?.type, thread.entries.at(-1)!.card?.media[0]?.type], ["finding", "video"]);
  assert.equal((await post(`/api/page-comments/${id}/reply`, { text: "From a page", card: { title: "x" } })).status, 400, "a card needs the team's session");
  const asked = await post(`/api/page-comments/${id}/ask`, { question: "Which?", session: lead, card: { options: ["Left", "Right"] } });
  assert.equal(((await asked.json()) as { choices: { options: unknown[] } }).choices.options.length, 2);
  assert.equal((await post(`/api/page-comments/${id}/answer`, { choice: "b" })).status, 200, "the founder chooses with a choice and no words");
  assert.equal((await post(`/api/page-comments/${id}/answer`, { choice: "b" })).status, 200, "and the same choice again is a no-op, not a conflict");
  assert.equal((await post(`/api/page-comments/${id}/status`, { status: "fixed", note: "x", commit: "abc1234", session: lead, card: { plan: true } })).status, 400, "a plan card on a fix is refused over HTTP");
  assert.equal((await post(`/api/page-comments/${id}/reply`, { text: "x", session: lead, card: { media: [{ id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.webm" }] } })).status, 400, "an upload the office does not hold is refused");
  assert.equal((await post(`/api/page-comments/${id}/answer`, {})).status, 400);
});

test("video bytes: MP4 and MOV by their ftyp brand, WebM by its EBML header, anything else none", () => {
  assert.equal(videoExtension(Buffer.from([0, 0, 0, 0x14, ...Buffer.from("ftypqt  ")])), "mov");
  assert.equal(videoExtension(Buffer.from([0, 0, 0, 0x14, ...Buffer.from("ftypmp42")])), "mp4");
  assert.equal(videoExtension(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01])), "webm");
  assert.equal(videoExtension(Buffer.from("GIF89a......")), null);
});

test("the thread view is its own page on the office, framable only by the allowed page origins, as the composer is", async (t) => {
  const { comments, db, dir } = setup();
  const ui = join(dir, "dist");
  mkdirSync(join(ui, "embed"), { recursive: true });
  writeFileSync(join(ui, "index.html"), "<!doctype html><title>app</title>");
  writeFileSync(join(ui, "embed", "comment.html"), "<!doctype html><title>Comment to a team</title>");
  writeFileSync(join(ui, "embed", "thread.html"), "<!doctype html><title>Conversation with the team</title>");
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: ui, pageComments: comments }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const path of ["/embed/thread", "/embed/thread.html"]) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Conversation with the team/);
    assert.equal(res.headers.get("content-security-policy"), "frame-ancestors 'self' http://localhost:* http://127.0.0.1:*");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  }
  assert.equal((await fetch(`${base}/embed/thread`, { method: "POST" })).status, 405);
});
