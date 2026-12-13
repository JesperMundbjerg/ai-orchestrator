import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInboxServer } from "../src/server/http.ts";
import { World } from "../src/server/world.ts";
import { formatReply } from "../src/shared/agent-client.ts";
import { closeServer, fakeHerdr, listenFree, listenMade, tempOffice } from "./helpers.ts";
import { createServer as netServer } from "node:net";

// `inbox hook codex` against a test service, fed what Codex 0.156.1 writes on a command hook's stdin (the fields its
// own session-start / user-prompt-submit / stop input schemas require). It answers in Codex's hook output: additional
// context at SessionStart and UserPromptSubmit, `decision: "block"` at Stop, which continues the turn with the reason.

const INBOX = resolve("bin/inbox");
const THREAD = "019b2d7e-4c1a-7f30-9a52-3e8c1d0b6a47";

/** Codex's stdin for one event, every field its 0.156.1 schema requires for that event. */
function codexInput(event: "SessionStart" | "UserPromptSubmit" | "Stop", cwd: string, extra: Record<string, unknown> = {}) {
  const common = { session_id: THREAD, transcript_path: `/tmp/codex-home/sessions/2026/12/13/rollout-${THREAD}.jsonl`, cwd, hook_event_name: event, model: "gpt-5.5", permission_mode: "default" };
  if (event === "SessionStart") return { ...common, source: "startup", ...extra };
  if (event === "UserPromptSubmit") return { ...common, turn_id: "turn-1", prompt: "carry on", ...extra };
  return { ...common, turn_id: "turn-1", stop_hook_active: false, last_assistant_message: "Done with the parser.", ...extra };
}

/** Runs the hook as Codex does: the command, its input on stdin. The test's own server keeps answering meanwhile. */
function hook(url: string, input: unknown, env: Record<string, string> = {}, harness = "codex"): Promise<{ code: number | null; stdout: string; stderr: string }> {
  // Nothing of the session running this test (a Claude Code or herdr id) reaches the hook.
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HERDR_|CLAUDE_CODE_|CODEX_|INBOX_)/.test(k)));
  const child = spawn(process.execPath, [INBOX, "hook", harness], { env: { ...clean, INBOX_URL: url, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => { stdout += d; });
  child.stderr.on("data", (d) => { stderr += d; });
  child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  return new Promise((done) => child.on("close", (code) => done({ code, stdout, stderr })));
}

async function office(t: TestContext) {
  const { dir, db, inbox } = tempOffice(t, { prefix: "codex-hook" });
  const { source } = fakeHerdr({ up: false });
  const world = new World(db, source, () => inbox.state(), () => new Date(), undefined, { decisions: inbox });
  const { server, port } = await listenMade((p) => createInboxServer(inbox, null, { port: p, staticDir: null, world }));
  t.after(() => closeServer(server));
  const codex = { harness: "codex" as const, sessionId: THREAD, cwd: dir };
  return { dir, inbox, world, codex, url: `http://127.0.0.1:${port}` };
}

/** A milestone the Codex session submitted, accepted by the founder: one reply queued for it. */
function acceptedMilestone(o: Awaited<ReturnType<typeof office>>, title = "Parser done") {
  const { itemId } = o.inbox.submit({ session: o.codex, item: { type: "milestone", fixed: "Fixed.", title } });
  const reply = o.inbox.answer(itemId, { revision: 1, action: "accept" });
  const [pending] = o.inbox.pendingReplies(o.codex, "pull");
  return { reply, text: formatReply(pending!) };
}

test("Stop continues the Codex turn with the founder's answer as its reason, once, and acknowledges it", async (t) => {
  const o = await office(t);
  const { reply, text } = acceptedMilestone(o);

  const r = await hook(o.url, codexInput("Stop", o.dir));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { decision: "block", reason: text });
  assert.equal(o.inbox.reply(reply.id).state, "delivered", "handed over and acknowledged");
  assert.equal(o.inbox.task(o.inbox.state().tasks[0]!.id).capabilities.reply, "boundary", "the session's task now shows turn-boundary delivery");

  const again = await hook(o.url, codexInput("Stop", o.dir, { stop_hook_active: true }));
  assert.deepEqual([again.code, again.stdout], [0, ""], "nothing more to hand over: the turn may end");
});

test("UserPromptSubmit and SessionStart add the answer as additional context for that event", async (t) => {
  const o = await office(t);
  const first = acceptedMilestone(o, "Parser done");
  const r = await hook(o.url, codexInput("UserPromptSubmit", o.dir));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: first.text } });
  assert.equal(o.inbox.reply(first.reply.id).state, "delivered");

  const second = acceptedMilestone(o, "Search done");
  const s = await hook(o.url, codexInput("SessionStart", o.dir, { source: "resume" }));
  assert.equal(s.code, 0, s.stderr);
  assert.deepEqual(JSON.parse(s.stdout), { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: second.text } });
  assert.equal(o.inbox.reply(second.reply.id).state, "delivered");
});

test("the office hears the model Codex names, and the session's next turn tells it a change", async (t) => {
  const o = await office(t);
  acceptedMilestone(o);
  const model = () => o.world.state().agents.find((a) => a.id === o.world.resolve(o.codex).id)?.model;
  await hook(o.url, codexInput("SessionStart", o.dir));
  assert.deepEqual(model(), { id: "gpt-5.5", label: "GPT-5.5" });
  await hook(o.url, codexInput("UserPromptSubmit", o.dir, { model: "gpt-5.6-sol" }));
  assert.deepEqual(model(), { id: "gpt-5.6-sol", label: "GPT-5.6 Sol" });
});

test("outside herdr the hook also hands over what is said to the session in the office; in a herdr pane it hands over only answers", async (t) => {
  const o = await office(t);
  const { reply, text } = acceptedMilestone(o);
  const freja = { harness: "claude" as const, sessionId: "freja", cwd: o.dir };
  o.world.hello(freja);
  const me = o.world.resolve(o.codex);
  const said = o.world.messages.say(o.world.resolve(freja), { to: me.name, text: "Can you take the search page?" });

  // A herdr pane has its office messages typed in, never both: the hook leaves them, and takes the answer.
  const inPane = await hook(o.url, codexInput("Stop", o.dir), { HERDR_PANE_ID: "p-codex" });
  assert.equal(inPane.code, 0, inPane.stderr);
  assert.deepEqual(JSON.parse(inPane.stdout), { decision: "block", reason: text });
  assert.equal(o.inbox.reply(reply.id).state, "delivered");
  assert.equal(o.world.messages.message(said.id).deliveries[0]!.state, "queued", "the message is the pane's to have typed");

  const outside = await hook(o.url, codexInput("Stop", o.dir));
  assert.equal(outside.code, 0, outside.stderr);
  const { decision, reason } = JSON.parse(outside.stdout) as { decision: string; reason: string };
  assert.equal(decision, "block");
  assert.match(reason, /^\[office · [^\n]*not founder approval[^\n]*\]?/);
  assert.match(reason, /Can you take the search page\?/);
  assert.equal(o.world.messages.message(said.id).deliveries[0]!.state, "delivered", "acknowledged once handed over");
  assert.equal((await hook(o.url, codexInput("Stop", o.dir))).stdout, "", "handed over once");
});

test("a helper's hook, which carries its parent's session id, takes nothing from the session", async (t) => {
  const o = await office(t);
  const { reply } = acceptedMilestone(o);
  const r = await hook(o.url, codexInput("UserPromptSubmit", o.dir, { agent_id: "helper-1", agent_type: "explorer" }));
  assert.deepEqual([r.code, r.stdout], [0, ""]);
  assert.equal(o.inbox.reply(reply.id).state, "queued");
});

test("with no office running, or input it cannot read, the hook prints nothing and exits 0", async (t) => {
  const probe = netServer();
  const port = await listenFree(probe);
  await new Promise<void>((done) => probe.close(() => done()));
  const url = `http://127.0.0.1:${port}`;
  for (const event of ["SessionStart", "UserPromptSubmit", "Stop"] as const) {
    const r = await hook(url, codexInput(event, "/tmp"));
    assert.deepEqual(r, { code: 0, stdout: "", stderr: "" }, event);
  }
  assert.deepEqual(await hook(url, "not json"), { code: 0, stdout: "", stderr: "" });
  assert.deepEqual(await hook(url, ""), { code: 0, stdout: "", stderr: "" });
  t.diagnostic("an unknown harness is still refused");
  const unknown = await hook(url, {}, {}, "gemini");
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /supported hooks: claude, codex/);
});

test("inbox hook claude answers as before, with the session recorded as Claude's", async (t) => {
  const o = await office(t);
  const claude = { harness: "claude" as const, sessionId: "claude-1", cwd: o.dir };
  const { itemId } = o.inbox.submit({ session: claude, item: { type: "milestone", fixed: "Fixed.", title: "Fit done" } });
  const reply = o.inbox.answer(itemId, { revision: 1, action: "accept" });
  const r = await hook(o.url, { session_id: "claude-1", cwd: o.dir, hook_event_name: "Stop", stop_hook_active: false }, {}, "claude");
  assert.equal(r.code, 0, r.stderr);
  assert.equal((JSON.parse(r.stdout) as { decision: string }).decision, "block");
  assert.equal(o.inbox.reply(reply.id).state, "delivered");
  assert.equal(o.inbox.pendingReplies(o.codex, "pull").length, 0, "a Codex session with the same folder is someone else");
});
