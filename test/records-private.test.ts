import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInboxServer } from "../src/server/http.ts";
import { createOffice, type OfficeConfig } from "../src/server/office.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { sessionKey } from "../src/server/db.ts";
import type { TranscriptHoldings } from "../src/shared/types.ts";
import { closeServer, listenMade, tempDir, waitFor } from "./helpers.ts";

// The office's records keep raw session ids and the paths of transcripts and their copies (DESIGN "Only the owner reads
// its replies"; db.ts sessionKey). This walks every GET route the service has, as http.ts declares them, for an office
// that holds a seeded session's copy, and asserts that none of them serves the raw id, the client's transcript path or the
// copy's path. A route added later is walked too: the list is read from http.ts itself.

const ID = "5e4d3c2b-1a09-4f8e-8d7c-6b5a49382716";

function office(t: TestContext) {
  const dir = tempDir(t, "records-private");
  const home = join(dir, "home");
  for (const d of [".claude/projects", ".codex/sessions", ".pi/agent/sessions"]) mkdirSync(join(home, d), { recursive: true });
  const config: OfficeConfig = {
    dir: join(dir, "data"),
    startup: { codexAccountPolling: false, presenceDiscovery: false, browserCleanup: false },
    herdr: { bin: "/usr/bin/false", socketPath: "/nonexistent" },
    piStore: join(dir, "no-pi.json"),
    claudeProjects: join(home, ".claude/projects"),
    usageRoots: { claude: join(home, ".claude/projects"), codex: join(home, ".codex/sessions"), pi: join(home, ".pi/agent/sessions"), claudeJson: join(home, ".claude.json") },
    stallWatch: false,
    log: () => {},
  };
  const o = createOffice(config);
  t.after(() => o.stop());
  return { o, dir, home };
}

/** Every GET route http.ts declares, with each capture group filled by a value its pattern accepts. */
function getRoutes(fill: (pattern: string) => string): string[] {
  const source = readFileSync(new URL("../src/server/http.ts", import.meta.url), "utf8");
  const paths: string[] = [];
  for (const [, pattern] of source.matchAll(/route\("GET", \/\^(.+?)\$\/,/g)) {
    paths.push(pattern!.replace(/\(\(\?!all-from\$\)\[\\w-\]\+\)/g, "x1").replace(/\([^()]*\)/g, (group) => fill(group)).replace(/\\\//g, "/"));
  }
  return paths;
}

test("no route serves a session's raw id, its transcript's path or the office's copy of it, nor a finished project's resume token", async (t) => {
  const { o, home } = office(t);
  const cwd = join(home, "work/repo");
  mkdirSync(cwd, { recursive: true });
  const folder = join(home, ".claude/projects", encodeClaudeProjectDir(cwd));
  mkdirSync(folder, { recursive: true });
  const source = join(folder, `${ID}.jsonl`);
  writeFileSync(source, `${JSON.stringify({ type: "user", sessionId: ID, cwd, message: { content: "hello" } })}\n`);

  const { server, port } = await listenMade((port) => createInboxServer(o.inbox, o.herdr, { ...o, port, staticDir: null }));
  t.after(() => closeServer(server));
  const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  // The session says hello as a desktop session, then Claude's hook reports a turn's end with its transcript.
  assert.equal((await post("/api/agent/hello", { session: { harness: "claude", sessionId: ID, cwd } })).status, 200);
  assert.equal((await post("/api/hooks/claude", { hook_event_name: "Stop", session_id: ID, cwd, transcript_path: source })).status, 200);
  await waitFor(() => o.transcripts.get("claude", ID)?.state === "copied", { what: "the copy" });
  const copy = o.transcripts.get("claude", ID)!;
  assert.equal(readFileSync(copy.path, "utf8"), readFileSync(source, "utf8"));

  // A finished project whose lead ran that session: its record keeps the raw token and the copy's path beside the agent.
  o.world.finished.write({
    teamId: "t-finished", name: "Atoms", purpose: "", repoRoot: null, path: cwd, branch: "worktree-atoms", base: null, tipSha: null,
    landing: "main", landingSha: null, leadAgentId: "a-lead", ref: null, finishedAt: new Date().toISOString(),
    sessions: [{ agentId: "a-lead", name: "Ada", role: "lead", harness: "claude", backend: "herdr", resumeToken: ID, model: null, effort: null, cwd,
      branch: "worktree-atoms", briefSha: null, copyPath: copy.path, copyBytes: copy.bytes, copySha256: null, copiedAt: copy.copiedAt }],
  });
  assert.equal(o.world.finished.project("t-finished")?.sessions[0]?.resumeToken, ID);

  const secrets = [ID, source, copy.path, o.transcripts.dir];
  const paths = getRoutes((group) => (group.includes("pc-") ? "pc-0a1b2c3d" : group.includes("\\d") ? "0" : "x1"));
  assert.ok(paths.length >= 20, `found ${paths.length} GET routes in http.ts`);
  for (const path of paths) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) });
    const body = await res.text();
    for (const secret of secrets) assert.ok(!body.includes(secret), `${path} (${res.status}) serves ${secret === ID ? "the raw session id" : secret}`);
  }
  // The world, read as the UI reads it, with the agent on the floor.
  const world = await (await fetch(`http://127.0.0.1:${port}/api/world`)).json() as { agents: unknown[] };
  assert.ok(world.agents.length >= 1, "the session is in the office, so the walk saw it");

  // What the founder's Settings shows of the copies, and the purge: by hashed key only.
  const holdings = await (await fetch(`http://127.0.0.1:${port}/api/transcripts`)).json() as TranscriptHoldings;
  assert.equal(holdings.count, 1);
  const [held] = holdings.sessions;
  assert.equal(held!.key, sessionKey("claude", ID));
  assert.deepEqual([held!.folder, held!.projects, held!.generations], ["repo", [{ teamId: "t-finished", name: "Atoms" }], 1]);
  assert.ok(held!.agent, "named by its agent");
  assert.ok(held!.bytes >= copy.bytes, "its size on disk, sidecar included");
  assert.equal((await post("/api/transcripts/purge", {})).status, 400, "nothing named");
  assert.equal((await post("/api/transcripts/purge", { keys: ["nope"] })).status, 404);
  // A finished project points at it: purged only when the request says that project gives up its conversation.
  for (const body of [{ keys: [held!.key] }, { all: true }, { keys: [held!.key], forgo: ["another"] }]) {
    const refused = await post("/api/transcripts/purge", body);
    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as { error: string }).error, /nothing purged: Atoms would no longer be able to resume its conversation/);
    assert.ok(existsSync(copy.path), "nothing purged");
  }
  const purged = await post("/api/transcripts/purge", { keys: [held!.key], forgo: ["t-finished"] });
  assert.equal(purged.status, 200);
  assert.deepEqual(await purged.json(), { purged: 1, bytes: held!.bytes });
  assert.ok(!existsSync(copy.path), "the copy is gone");
  assert.ok(existsSync(source), "Claude's own file is never touched");
  assert.equal(((await (await fetch(`http://127.0.0.1:${port}/api/transcripts`)).json()) as TranscriptHoldings).count, 0);
});
