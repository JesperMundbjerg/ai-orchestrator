import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { attachmentsFrom } from "../src/cli/inbox.ts";
import { DETAIL } from "../src/cli/help.ts";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { createAgentClient, createAgentRequest } from "../src/shared/agent-client.ts";
import { internalNames, MIN_CONSEQUENCE } from "../src/shared/decision.ts";
import { OFFICE_TOOLS, runTool, type ToolContext } from "../src/shared/office-tools.ts";
import type { SessionInput, SubmitInput } from "../src/shared/types.ts";
import { listenMade, noPresence } from "./helpers.ts";

// A decision card is answered from the card alone: each option explains itself or is refused, and names the founder
// never sees defined are said to the agent that wrote them.

const session: SessionInput = { harness: "pi", sessionId: "/sessions/ida.jsonl", cwd: "/repo/lantern" };
const SHIELD = "Cover it: the tutor sits over the right third of the lesson, so the slider is hidden while it talks. Easy to switch later.";
const ASIDE = "Push it aside: the lesson narrows while the tutor talks and everything stays visible; a little smaller on a laptop. Easy to switch later.";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "decide-cards-"));
  return new Inbox(openDatabase(":memory:"), join(dir, "files"), noPresence, () => new Date("2026-12-21T10:00:00Z"));
}

const decision = (item: Partial<SubmitInput["item"]>): SubmitInput => ({
  session, project: { name: "lantern", root: "/repo/lantern" }, task: { title: "Tutor" },
  item: { type: "decide", title: "Should the tutor cover the slider or push it aside?", ...item },
});

test("a decision option with no explanation or a fragment is refused with the minimum and what to say, and nothing is stored", () => {
  const inbox = setup();
  for (const options of [["Cover it", ASIDE], ["Cover it: 1 only", ASIDE], [{ label: "Cover it", consequence: "measure first (office registry + seen time)" }, { label: "Aside", consequence: ASIDE }]]) {
    assert.throws(() => inbox.submit(decision({ options })), (err: Error & { status?: number }) => {
      assert.equal(err.status, 400);
      assert.match(err.message, /option "Cover it"/);
      assert.match(err.message, new RegExp(`at least ${MIN_CONSEQUENCE}`));
      assert.match(err.message, /what changes, what the founder gets, what it costs or risks, and whether it can be undone/);
      return true;
    });
  }
  assert.equal(inbox.state().items.length, 0, "a refused decision stores nothing");
});

test("explained options, an open question and the other item types go in as before", () => {
  const inbox = setup();
  const asked = inbox.submit(decision({ options: [SHIELD, ASIDE], recommendation: "Push it aside: the slider stays in view" }));
  const item = inbox.item(asked.itemId);
  assert.deepEqual(item.options.map((o) => o.label), ["Cover it", "Push it aside"]);
  assert.match(item.options[1]!.consequence, /everything stays visible/);
  inbox.submit(decision({ key: "open", title: "Which lesson should the demo open on?" }));
  inbox.submit({ ...decision({}), item: { type: "try", title: "Try the tutor", preview: "http://localhost:5173/" } });
  assert.equal(inbox.state().items.length, 3);
});

test("an item stored before the minimum still reads as it was stored; only a new revision must explain its options", () => {
  const inbox = setup();
  const { itemId } = inbox.submit(decision({ options: [SHIELD, ASIDE] }));
  const db = (inbox as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;
  db.prepare("UPDATE items SET options = ? WHERE id = ?").run(JSON.stringify([{ id: "a", label: "A", consequence: "1 only" }, { id: "b", label: "B", consequence: "" }]), itemId);
  assert.deepEqual(inbox.item(itemId).options.map((o) => o.consequence), ["1 only", ""]);
  assert.throws(() => inbox.submit(decision({ options: ["A: 1 only", "B"] })), /option "A"/);
  assert.equal(inbox.item(itemId).revision, 1);
});

test("internal names in the title, request or options are named back; plain words and web addresses are not", () => {
  const [warning] = internalNames({
    title: "Land a970917 before the review?",
    request: "It changes src/ui/components/Card.tsx; see run-7f3a2 and item 1452e7ce, and https://example.com/a/b.html.",
    options: [{ label: "Now", consequence: "lands it now; touches ~/projects/lantern/notes.md" }],
  });
  assert.ok(warning);
  for (const name of ["a970917", "src/ui/components/Card.tsx", "run-7f3a2", "1452e7ce", "~/projects/lantern/notes.md"]) assert.ok(warning.includes(`"${name}"`), name);
  assert.ok(!warning.includes("example.com"), "a web address is not a file path");
  assert.match(warning, /"a970917" \(title\)/);
  assert.deepEqual(internalNames({ title: "Should the tutor cover the slider?", request: "On a laptop at 1280px, 3 of 5 students missed it on 2026-12-21; Node.js and/or 50/50." }), []);
});

test("the service refuses an unexplained option with 400 and warns, without refusing, about internal names", async (t) => {
  const inbox = setup();
  const { server, port } = await listenMade<Server>((p) => createInboxServer(inbox, null, { port: p, staticDir: null }));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const post = (body: SubmitInput) => fetch(`http://127.0.0.1:${port}/api/agent/items`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const short = await post(decision({ options: ["A: 1 only", ASIDE] }));
  assert.equal(short.status, 400);
  assert.match(((await short.json()) as { error: string }).error, /option "A".*at least 50/);
  assert.equal(inbox.state().items.length, 0);
  const named = await post(decision({ request: "Needed for run-42ab3 before a970917 lands.", options: [SHIELD, ASIDE] }));
  assert.equal(named.status, 200);
  const result = (await named.json()) as { itemId: string; warnings?: string[] };
  assert.ok(inbox.item(result.itemId), "a warning never refuses");
  assert.match(result.warnings?.join("\n") ?? "", /"run-42ab3".*"a970917"|"a970917".*"run-42ab3"/);
  const plain = (await (await post(decision({ key: "plain", options: [SHIELD, ASIDE] }))).json()) as { warnings?: string[] };
  assert.equal(plain.warnings, undefined);
});

test("the talk-v2 decide tool refuses an unexplained option before anything reaches the office, and passes what happens if nobody answers", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify({ itemId: "i1", taskId: "t1", revision: 1, changed: true }), { status: 200 });
  }) as typeof globalThis.fetch;
  const options = { baseUrl: "http://office.test", fetch, session, gitPendingBudgetMs: 0 };
  const context: ToolContext = { client: createAgentClient(options), request: createAgentRequest(options), session, callId: "toolu_01" };
  const decide = OFFICE_TOOLS.find((x) => x.name === "decide")!;
  const base = { key: "tutor", question: "Cover the slider or push it aside?", what: "a", why: "b", gain: "c", architecture: "d" };
  const out = await runTool(decide, { ...base, options: [{ label: "OSM", consequence: "free, slower" }, { label: "Mapbox", consequence: "paid, faster" }] }, context);
  assert.equal(out.isError, true);
  assert.match(String((JSON.parse(out.text) as { refused: string }).refused), /option "OSM".*at least 50/);
  assert.deepEqual(calls, []);
  const ok = await runTool(decide, { ...base, if_unanswered: "Until you answer I keep it pushed aside.", options: [{ label: "Cover it", consequence: SHIELD }, { label: "Push it aside", consequence: ASIDE }] }, context);
  assert.equal(ok.isError, undefined);
  assert.equal(((calls as Array<Record<string, unknown>>)[0]!.item as { request: string }).request, "Until you answer I keep it pushed aside.");
  assert.match(decide.description, /from the card alone/);
});

test("inbox decide takes a caption after each attachment, and its help asks for self-contained options", () => {
  const given = [
    { name: "screenshot", value: "shot.png" }, { name: "caption", value: "The slider hidden at 1280px" },
    { name: "url", value: "https://example.com/report" }, { name: "caption", value: "The test report" },
    { name: "video", value: "walk.mp4" },
  ];
  const evidence = attachmentsFrom(given);
  assert.deepEqual(evidence.map((e) => e.caption), ["The slider hidden at 1280px", undefined, "The test report"]);
  assert.equal(evidence[2]!.url, "https://example.com/report");
  assert.throws(() => attachmentsFrom([{ name: "caption", value: "orphan" }]), /--caption names the --screenshot/);
  const help = DETAIL.decide!;
  assert.match(help, /answers from the card alone/);
  assert.match(help, /what happens if nobody answers/);
  assert.match(help, /what changes, what the\s+founder gets, what it costs or risks, and whether it can be undone/);
});
