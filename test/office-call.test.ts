// The browser seeds' call to their scratch office (test/office-call.ts, used by test/thread-office.browser.mjs, the
// page-comment seed FysikLab's e2e:editor runner starts): an office still reading Git under machine load answers 503
// git_pending, which decided nothing, so the call asks again, a write too, and says the office's status and error when
// it gives up or is refused. A real HTTP server stands in for the office.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { listenMade } from "./helpers.ts";
import { officeCall } from "./office-call.ts";

const PENDING = { error: "the office is reading the checkout from Git (the machine is busy); retry in a few seconds", code: "git_pending" };

/** An office that answers git_pending `pending` times, then each request with `answer`; it records each request's method, path and body. */
async function office(t: TestContext, pending: number, answer: (path: string) => { status: number; body: string }) {
  const seen: string[] = [];
  const { server, port } = await listenMade((port) => createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push(`${req.method} ${req.url} ${body}`);
      const reply = seen.length <= pending ? { status: 503, body: JSON.stringify(PENDING) } : answer(req.url!);
      res.writeHead(reply.status, { "content-type": "application/json" }).end(reply.body);
    });
  }).listen(port, "127.0.0.1")) as { server: Server; port: number };
  t.after(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  return { url: `http://127.0.0.1:${port}`, seen };
}

test("a git_pending answer is asked again, a write with the same body, until the office answers", async (t) => {
  const o = await office(t, 3, () => ({ status: 200, body: JSON.stringify({ team: { id: "t1" } }) }));
  const call = officeCall(o.url, { retries: 6, waitMs: 10 });
  assert.deepEqual(await call("POST", "/api/world/teams", { name: "Orbits" }), { team: { id: "t1" } });
  assert.deepEqual(o.seen, Array(4).fill(`POST /api/world/teams {"name":"Orbits"}`));
});

test("past its retries, the thrown error says the status, git_pending and the office's own message", async (t) => {
  const o = await office(t, 100, () => ({ status: 200, body: "{}" }));
  const call = officeCall(o.url, { retries: 2, waitMs: 10 });
  await assert.rejects(call("GET", "/api/world"), (err: Error & { status: number; code: string }) => {
    assert.equal(err.message, `GET /api/world: 503 git_pending: ${PENDING.error} (still git_pending after 2 retries, 10 ms apart)`);
    assert.deepEqual([err.status, err.code], [503, "git_pending"]);
    return true;
  });
  assert.equal(o.seen.length, 3, "the first ask and two more");
});

test("any other refusal is thrown at once with its status, code and error; a 503 that is not git_pending is not retried", async (t) => {
  const o = await office(t, 0, (path) => path === "/busy"
    ? { status: 503, body: JSON.stringify({ error: "starting", code: "unavailable" }) }
    : path === "/text" ? { status: 502, body: "Bad gateway\n" } : { status: 404, body: JSON.stringify({ error: "no team called Orbits", code: "not_found" }) });
  const call = officeCall(o.url, { retries: 6, waitMs: 10 });
  await assert.rejects(call("PATCH", "/api/world/agents/a1", { teamId: "x" }), (err: Error & { status: number; code: string }) =>
    err.message === "PATCH /api/world/agents/a1: 404 not_found: no team called Orbits" && err.status === 404 && err.code === "not_found");
  await assert.rejects(call("GET", "/busy"), { message: "GET /busy: 503 unavailable: starting" });
  await assert.rejects(call("GET", "/text"), { message: "GET /text: 502: Bad gateway" }, "an answer that is not JSON is said as text");
  assert.equal(o.seen.length, 3, "each asked once");
});
