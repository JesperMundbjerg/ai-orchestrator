import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createInboxServer } from "../src/server/http.ts";
import { World } from "../src/server/world.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { PermissionItems } from "../src/server/sdk/permission-items.ts";
import { SdkSource } from "../src/server/sdk/sdk-source.ts";
import { agentOperations } from "../src/shared/agent-protocol.ts";
import { tempOffice } from "./helpers.ts";

// DESIGN: the raw session id of an SDK session is kept only in its record (sdk_sessions), to reattach and resume, and is
// never served. This walks every GET route http.ts declares (read from its source, so a new route is walked too), the event
// stream and every agent operation, for an office holding such a session, and finds the raw id in no response.

const RAW = "raw-7f3a9c41-never-served";

function office(t: TestContext) {
  const { dir, db, inbox } = tempOffice(t, { prefix: "sdk-raw-id" });
  const world = new World(db, null, () => inbox.state());
  const sessions = new SdkSessions(db, join(dir, "sessions"));
  const permissions = new PermissionItems(db);
  const sdk = new SdkSource(sessions, { permissions });
  const server = createInboxServer(inbox, null, { port: 49998, staticDir: null, world, sdk, permissions });
  t.after(() => { server.close(); });
  const request = async (method: string, path: string, body: unknown = {}) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method, url: path, headers: { host: "localhost:49998", "content-type": "application/json" },
    }) as unknown as IncomingMessage;
    const head: Record<string, string> = {};
    let status = 0;
    const parts: string[] = [];
    let done!: () => void;
    const ended = new Promise<void>((resolve) => { done = resolve; });
    const res = {
      setHeader: (k: string, v: string) => { head[k.toLowerCase()] = v; },
      writeHead: (code: number, h: Record<string, string> = {}) => { status = code; for (const [k, v] of Object.entries(h)) head[k.toLowerCase()] = v; },
      write: (s: string) => { parts.push(String(s)); if (head["content-type"] === "text/event-stream") done(); },
      end: (s?: string) => { if (s) parts.push(String(s)); done(); },
    } as unknown as ServerResponse;
    server.emit("request", req, res);
    await Promise.race([ended, new Promise((r) => setTimeout(r, 2_000))]);
    req.emit("close");
    return { status, text: parts.join("") };
  };
  return { dir, db, inbox, request, sessions, permissions };
}

/** Every `route("GET", /^…$/` in http.ts, as a path with a sample for each parameter. */
function getRoutes(ids: { item: string; task: string; team: string }): string[] {
  const source = readFileSync(join(import.meta.dirname, "..", "src", "server", "http.ts"), "utf8");
  const samples: Array<[string, string]> = [
    ["((?!all-from$)[\\w-]+)", "x"], ["(pc-[0-9a-f]+)", "pc-0"], ["([a-z][a-z0-9-]*)", "lantern"], ["(\\d+)", "0"],
  ];
  return [...source.matchAll(/route\("GET", \/\^(.+?)\$\/[a-z]*,/g)].map(([, pattern]) => {
    let path = pattern!;
    for (const [group, sample] of samples) path = path.replaceAll(group, sample);
    // An id: the item's for items, the task's for tasks, else the team's.
    path = path.replace(/^\\\/api\\\/items\\\/\(\[\\w-\]\+\)/, `/api/items/${ids.item}`).replace(/^\\\/api\\\/tasks\\\/\(\[\\w-\]\+\)/, `/api/tasks/${ids.task}`);
    path = path.replaceAll("([\\w-]+)", ids.team).replaceAll("\\/", "/");
    assert.doesNotMatch(path, /[\\()[\]]/, `give the route ${pattern} a sample`);
    return path;
  });
}

test("an SDK session's raw session id is served by no route, stream or agent operation", async (t) => {
  const o = office(t);
  const sessions = o.sessions;
  const r = sessions.open({ harness: "claude", sessionId: RAW, agentId: "a-sdk", teamId: "t-sdk", cwd: o.dir, worktree: o.dir, model: "claude-haiku-5-5" });
  sessions.keeperStarted(r.id, { pid: 4242, start: "Wed Dec 16 15:00:00 2026", harness: { pid: 4243, pgid: 4243, start: "Wed Dec 16 15:00:00 2026", command: "claude" } });
  sessions.setState(r.id, "working");
  // And a permission request it asked, waiting in Needs you.
  o.permissions.asked(r.id, o.dir, {
    requestId: "req-raw", toolUseId: "toolu_raw", toolName: "Bash", input: { command: "npm test" }, title: null, displayName: null, description: null,
    decisionReason: null, blockedPath: null, mcpServer: null, subagent: null, forSession: false,
  });
  // Something else in the office, so the routes have content to serve.
  const submitted = o.inbox.submit({ session: { harness: "manual", sessionId: "someone-else" }, item: { type: "milestone", fixed: "Fixed.", title: "Unrelated" } });

  const paths = getRoutes({ item: submitted.itemId, task: submitted.taskId, team: "t-sdk" });
  assert.ok(paths.length >= 20, `the walk found ${paths.length} GET routes: has http.ts changed how it declares them?`);
  const seen: string[] = [];
  for (const path of [...paths, "/api/events", "/api/page-comments/events"]) {
    const out = await o.request("GET", path);
    assert.equal(out.text.includes(RAW), false, `GET ${path} served the raw session id`);
    seen.push(`${out.status} GET ${path}`);
  }
  for (const op of Object.values(agentOperations)) {
    const out = await o.request(op.method, op.path, { session: { harness: "manual", sessionId: "someone-else" } });
    assert.equal(out.text.includes(RAW), false, `${op.method} ${op.path} served the raw session id`);
  }
  assert.ok(seen.some((s) => s.startsWith("200 GET /api/world")), seen.join("\n"));
  assert.ok(seen.some((s) => s.startsWith("200 GET /api/state")), seen.join("\n"));
  assert.ok(seen.includes("200 GET /api/permissions"), "the session's permission item was served, without the raw id");
});
