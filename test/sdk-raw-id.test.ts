import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createInboxServer } from "../src/server/http.ts";
import { createOffice } from "../src/server/office.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { agentOperations } from "../src/shared/agent-protocol.ts";
import { tempDir } from "./helpers.ts";

// DESIGN: the raw session id of an SDK session is kept only in its record (sdk_sessions), to reattach and resume, and is
// never served. This walks every GET route http.ts declares (read from its source, so a new route is walked too), the event
// stream and every agent operation, for an office holding such a session that has sent a card (its task is bound to the raw
// id, as any session's is, and served under its handle), while it runs and once it has ended, and finds the raw id in no
// response. The office is built as main.ts builds it.

const RAW = "raw-7f3a9c41-never-served";

function office(t: TestContext) {
  const dir = tempDir(t, "sdk-raw-id");
  const home = join(dir, "home");
  for (const d of [".claude/projects", ".codex/sessions", ".pi/agent/sessions"]) mkdirSync(join(home, d), { recursive: true });
  const o = createOffice({
    dir: join(dir, "data"),
    startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" },
    piStore: join(dir, "no-pi.json"),
    claudeProjects: join(home, ".claude/projects"),
    usageRoots: { claude: join(home, ".claude/projects"), codex: join(home, ".codex/sessions"), pi: join(home, ".pi/agent/sessions"), claudeJson: join(home, ".claude.json") },
    stallWatch: false,
    log: () => {},
  });
  const sessions = new SdkSessions(o.db, join(dir, "data", "sessions"));
  const server = createInboxServer(o.inbox, o.herdr, { ...o, port: 49998, staticDir: null });
  t.after(() => { server.close(); o.stop(); });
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
  return { dir, inbox: o.inbox, request, sessions, permissions: o.permissions };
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
  // Its card, sent with the office's tools, which name it by its handle.
  const own = { paneId: `sdk:${r.id}`, cwd: o.dir };
  const submitted = o.inbox.submit({ session: own, item: { type: "milestone", fixed: "Fixed.", title: "Orbit drawn" } });
  assert.equal(o.inbox.task(submitted.taskId).binding.sessionId, RAW, "the task is bound to the conversation itself");

  const paths = getRoutes({ item: submitted.itemId, task: submitted.taskId, team: "t-sdk" });
  assert.ok(paths.length >= 20, `the walk found ${paths.length} GET routes: has http.ts changed how it declares them?`);
  const walk = async (when: string) => {
    const seen: string[] = [];
    for (const path of [...paths, "/api/events", "/api/page-comments/events"]) {
      const out = await o.request("GET", path);
      assert.equal(out.text.includes(RAW), false, `${when}: GET ${path} served the raw session id`);
      seen.push(`${out.status} GET ${path}`);
    }
    for (const session of [own, { harness: "claude", sessionId: RAW, cwd: o.dir }]) {
      for (const op of Object.values(agentOperations)) {
        const out = await o.request(op.method, op.path, { session });
        assert.equal(out.text.includes(RAW), false, `${when}: ${op.method} ${op.path} served the raw session id`);
        seen.push(`${out.status} ${op.method} ${op.path}`);
      }
    }
    return seen;
  };
  const seen = await walk("running");
  for (const served of ["GET /api/world", "GET /api/state", `GET /api/items/${submitted.itemId}`, "GET /api/permissions", "POST /api/agent/activity"]) {
    assert.ok(seen.includes(`200 ${served}`), `${served}: ${seen.join("\n")}`);
  }
  sessions.ended(r.id);
  await walk("ended");
});
