import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { AgentClientError, createAgentClient, get } from "../src/shared/agent-client.ts";
import { closeServer, listenFree } from "./helpers.ts";
import { PATIENT_MS } from "./patient.ts";

/** An office that is stuck on its first answer, as a blocked event loop leaves it, and fine on the next. */
function stuckOnce() {
  const calls: Array<{ method: string; path: string; timeoutAborts: boolean }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const call = { method: init.method ?? "GET", path: new URL(url).pathname, timeoutAborts: false };
    calls.push(call);
    if (calls.length === 1) {
      await new Promise<void>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
    }
    const body = call.path === "/api/agent/team" ? { agentId: "a1", text: "You are Samir" } : call.path === "/api/agent/items" ? { itemId: "i", taskId: "t", revision: 1, changed: true } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

test("a read that times out is asked once more, with a longer limit", async () => {
  const { calls, fetch } = stuckOnce();
  const client = createAgentClient({ fetch, baseUrl: "http://office.test", timeoutMs: 30, session: { harness: "claude", sessionId: "s1", cwd: "/work" } });
  const brief = await client.team();
  assert.equal(brief.text, "You are Samir");
  assert.equal(calls.length, 2);
});

test("a read that times out twice fails with the timeout, after one retry only", async () => {
  let calls = 0;
  const fetch = (async (_url: string, init: RequestInit) => {
    calls++;
    await new Promise<void>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
    return new Response("{}");
  }) as unknown as typeof globalThis.fetch;
  const started = Date.now();
  await assert.rejects(
    createAgentClient({ fetch, baseUrl: "http://office.test", timeoutMs: 20, retryTimeoutMs: 100, session: { harness: "claude", sessionId: "s1", cwd: "/work" } }).team({}, { timeoutMs: 20 }),
    (err: AgentClientError) => err.kind === "timeout",
  );
  assert.equal(calls, 2);
  assert.ok(Date.now() - started >= 50, "the retry waited for the longer limit");
});

test("a write is never retried: it may already have been done", async () => {
  const { calls, fetch } = stuckOnce();
  const client = createAgentClient({ fetch, baseUrl: "http://office.test", timeoutMs: 30, session: { harness: "claude", sessionId: "s1", cwd: "/work" } });
  await assert.rejects(client.submit({ item: { type: "milestone", fixed: "Fixed.", title: "Done" } }), (err: AgentClientError) => err.kind === "timeout");
  assert.equal(calls.length, 1);
});

/** An office that answers every request `ms` late, unless the caller has gone by then. */
function lateOffice(ms: number) {
  const paths: string[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    paths.push(path);
    await new Promise<void>((done, reject) => {
      const timer = setTimeout(done, ms);
      init.signal!.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal!.reason); }, { once: true });
    });
    const said = path === "/api/agent/say" ? message(JSON.parse(String(init.body))) : null;
    return new Response(JSON.stringify(said ?? { itemId: "i", taskId: "t", revision: 1, changed: true, agentId: "a1", text: "You are Samir" }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { paths, fetch };
}

test("a write waits the longer limit it is given; a read keeps its short first try, and a call's own limit wins", async () => {
  const late = lateOffice(200);
  const client = createAgentClient({ fetch: late.fetch, baseUrl: "http://office.test", timeoutMs: 20, writeTimeoutMs: PATIENT_MS, session });
  const item = { item: { type: "milestone" as const, fixed: "Fixed.", title: "Done" } };
  assert.equal((await client.submit(item)).itemId, "i");
  assert.equal(late.paths.length, 1, "asked once, and answered late");
  await client.team();
  assert.equal(late.paths.length, 3, "the read was asked again");
  await assert.rejects(client.submit(item, { timeoutMs: 20 }), (err: AgentClientError) => err.kind === "timeout");
});

test("a say's one retry waits as long as a write", async () => {
  const late = lateOffice(200);
  const client = createAgentClient({ fetch: late.fetch, baseUrl: "http://office.test", timeoutMs: 20, retryTimeoutMs: 60, writeTimeoutMs: PATIENT_MS, session });
  assert.equal((await client.say({ to: "Clara", text: "Landed.", clientId: "one" })).id, "m-one");
  assert.equal(late.paths.length, 2);
});

test("the command waits for a slow office's answer to a write, asked once; the delivery gate's question does not", async (t) => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url!);
    req.resume();
    setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ text: "Released.", you: { state: "none" }, allowed: true, reasons: [] })); }, 9_000);
  });
  const port = await listenFree(server);
  t.after(() => closeServer(server));
  const inbox = (...args: string[]) => new Promise<{ code: number | null; err: string }>((done) => {
    const child = spawn(process.execPath, ["bin/inbox", ...args, "--harness", "claude", "--session", "s1"], { env: { PATH: process.env.PATH, HOME: process.env.HOME, INBOX_URL: `http://127.0.0.1:${port}` }, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => done({ code, err }));
  });
  const [write, gate] = await Promise.all([inbox("lease", "release", "capture"), inbox("pipeline", "gate", "--repo", ".", "--ref", "dev", "--candidate", "a".repeat(40))]);
  assert.deepEqual(write, { code: 0, err: "" });
  assert.notEqual(gate.code, 0);
  assert.match(gate.err, /inbox request timed out/);
  assert.deepEqual(paths.sort(), ["/api/agent/lease/release", "/api/agent/pipeline/waiver/gate"]);
});

const session = { harness: "claude" as const, sessionId: "s1", cwd: "/work" };
const message = (body: { clientId: string; text: string }) => ({
  id: `m-${body.clientId}`, kind: "message", fromAgentId: "a1", teamId: null, text: body.text, images: [], workId: null,
  createdAt: "2026-12-22T17:00:00.000Z", deliveries: [], toFounder: false,
});

/** An office that stores each message by its client id, and answers a `say` only from the `from`th request on. */
function slowOffice(from: number) {
  const stored = new Map<string, string>();
  const ids: string[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { clientId: string; text: string };
    ids.push(body.clientId);
    if (!stored.has(body.clientId)) stored.set(body.clientId, body.text);
    if (ids.length < from) await new Promise<void>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
    return new Response(JSON.stringify(message(body)), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { stored, ids, fetch };
}

test("a say that times out is sent once more under the same client id, so it is stored once and answered", async () => {
  const { stored, ids, fetch } = slowOffice(2);
  const client = createAgentClient({ fetch, baseUrl: "http://office.test", timeoutMs: 30, session });
  const said = await client.say({ to: "Clara", text: "Landed.", clientId: "one" });
  assert.equal(said.id, "m-one");
  assert.deepEqual([ids, stored.size], [["one", "one"], 1]);
});

test("a say the office never answers says it may have arrived, after one retry; the same text in a new call is a new message", async () => {
  const { stored, ids, fetch } = slowOffice(4);
  const client = createAgentClient({ fetch, baseUrl: "http://office.test", timeoutMs: 20, retryTimeoutMs: 60, session });
  await assert.rejects(client.say({ to: "Clara", text: "Landed.", clientId: "one" }), (err: AgentClientError) =>
    err.kind === "timeout" && /may have arrived; check before sending it again/.test(err.message));
  assert.deepEqual(ids, ["one", "one"]);
  await client.say({ to: "Clara", text: "Landed.", clientId: "two" });
  assert.deepEqual([...stored.keys()], ["one", "two"]);
});

test("a say whose retry the office refuses, or cannot be reached for, is told apart; one without an id is not retried", async () => {
  const office = (second: () => Response) => {
    let calls = 0;
    const fetch = (async (_url: string, init: RequestInit) => {
      if (++calls > 1) return second();
      return await new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
    }) as unknown as typeof globalThis.fetch;
    return { client: createAgentClient({ fetch, baseUrl: "http://office.test", timeoutMs: 20, session }), calls: () => calls };
  };
  const refused = office(() => new Response(JSON.stringify({ error: "nobody called Clra in the office" }), { status: 404 }));
  await assert.rejects(refused.client.say({ to: "Clra", text: "hi", clientId: "one" }), /nobody called Clra/);
  const gone = office(() => { throw new TypeError("fetch failed"); });
  await assert.rejects(gone.client.say({ to: "Clara", text: "hi", clientId: "one" }), (err: AgentClientError) => err.kind === "transport" && /may have arrived/.test(err.message));
  const bare = office(() => new Response("{}"));
  await assert.rejects(bare.client.say({ to: "Clara", text: "hi" }), /may have arrived/);
  assert.equal(bare.calls(), 1);
});

test("a cancelled read and a refused read are not retried", async () => {
  let calls = 0;
  const refusing = (async () => { calls++; return new Response(JSON.stringify({ error: "no" }), { status: 404 }); }) as unknown as typeof globalThis.fetch;
  await assert.rejects(createAgentClient({ fetch: refusing, baseUrl: "http://office.test", session: { harness: "claude", sessionId: "s1", cwd: "/work" } }).team(), (err: AgentClientError) => err.kind === "http");
  assert.equal(calls, 1);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(createAgentClient({ fetch: refusing, baseUrl: "http://office.test", session: { harness: "claude", sessionId: "s1", cwd: "/work" } }).team({}, { signal: abort.signal }), (err: AgentClientError) => err.kind === "cancelled");
  assert.equal(calls, 1);
  void get;
});

/** An office whose git cache is cold: it answers 503 git_pending `pending` times, then normally. */
function coldCache(pending: number) {
  const calls: Array<{ path: string; body?: string; at: number }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ path: new URL(url).pathname, body: init.body as string | undefined, at: Date.now() });
    if (calls.length <= pending) {
      return new Response(JSON.stringify({ error: "the office is reading the checkout from Git (the machine is busy); retry in a few seconds", code: "git_pending" }), { status: 503 });
    }
    return new Response(JSON.stringify({ itemId: "i", taskId: "t", revision: 1, changed: true }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

test("a git_pending answer is asked again, a write too, with the same body, until the office answers", async () => {
  const { calls, fetch } = coldCache(2);
  const client = createAgentClient({ fetch, baseUrl: "http://office.test", session, gitPendingRetryMs: 20, gitPendingBudgetMs: 1000 });
  const out = await client.submit({ item: { type: "milestone", fixed: "Fixed.", title: "Done" } });
  assert.equal(out.itemId, "i");
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map((c) => c.body)).size, 1, "every attempt sends the same body");
  assert.ok(calls[1]!.at - calls[0]!.at >= 15, "the retries are spaced, not a busy loop");
});

test("left to itself the client asks again soon at first and then ever later: the guard on every push does not sleep 2 s for a few ms", async () => {
  const { calls, fetch } = coldCache(3);
  await createAgentClient({ fetch, baseUrl: "http://office.test", session }).submit({ item: { type: "milestone", fixed: "Fixed.", title: "Done" } });
  const waits = calls.slice(1).map((c, i) => c.at - calls[i]!.at);
  assert.equal(waits.length, 3);
  assert.ok(waits[0]! < 1000 && waits[1]! >= 200 && waits[2]! >= 400, `waited ${waits.join(", ")} ms`);
});

test("past the budget, the office's own git_pending message is the error", async () => {
  const { calls, fetch } = coldCache(Infinity);
  const started = Date.now();
  await assert.rejects(
    createAgentClient({ fetch, baseUrl: "http://office.test", session, gitPendingRetryMs: 20, gitPendingBudgetMs: 100 }).team(),
    (err: AgentClientError) => err.kind === "http" && err.status === 503 && err.code === "git_pending" && /reading the checkout from Git/.test(err.message),
  );
  assert.ok(calls.length >= 3 && calls.length <= 7, `asked ${calls.length} times in a 100 ms budget at 20 ms apart`);
  assert.ok(Date.now() - started < 1000);
});

test("other errors are not retried, and cancelling stops the wait", async () => {
  let calls = 0;
  const fetch = (async () => { calls++; return new Response(JSON.stringify({ error: "busy", code: "something_else" }), { status: 503 }); }) as unknown as typeof globalThis.fetch;
  await assert.rejects(createAgentClient({ fetch, baseUrl: "http://office.test", session, gitPendingRetryMs: 10 }).team(), (err: AgentClientError) => err.code === "something_else");
  assert.equal(calls, 1);
  const cold = coldCache(Infinity);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(
    createAgentClient({ fetch: cold.fetch, baseUrl: "http://office.test", session, gitPendingRetryMs: 1000, gitPendingBudgetMs: 20_000 }).team({}, { signal: controller.signal }),
    (err: AgentClientError) => err.kind === "cancelled",
  );
  assert.equal(cold.calls.length, 1);
});

test("by default the git_pending retries end within 12 s, inside an older install's 15 s hook", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { calls, fetch } = coldCache(Infinity);
  const result = createAgentClient({ fetch, baseUrl: "http://office.test", session }).team().then(() => null, (err: AgentClientError) => err);
  for (let i = 0; i < 10; i++) { await new Promise<void>((r) => setImmediate(r)); t.mock.timers.tick(2000); }
  const err = await result;
  assert.equal(err?.code, "git_pending");
  assert.equal(calls.length, 7, "asked at 0, 2, 4, 6, 8, 10 and 12 s, then the office's message");
  assert.ok(calls.at(-1)!.at - calls[0]!.at <= 12_000);
});
