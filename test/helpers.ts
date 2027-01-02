// Shared setup for the tests: git, a temporary office, a fake herdr, a race-free port and a wait that fails.
// Test-only. Nothing here asserts anything; a test's own assertions say what it checks.

import { WAIT_MS } from "./patient.ts";
import type { TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as netServer, type AddressInfo, type Server as NetServer } from "node:net";
import type { Server } from "node:http";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import type { AgentSource, LiveAgent, World } from "../src/server/world.ts";
import type { WorldAgent } from "../src/shared/types.ts";

// ── git ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The developer's own git configuration (signing, hooks, default branch, aliases) never reaches a test. */
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

/**
 * Runs git in `cwd` as a test author and returns its trimmed stdout. A failure keeps git's own stderr in the
 * error message (a bare "Command failed" with exit 128 says nothing about why a clone or a commit failed).
 *
 * Background maintenance is off (maintenance.auto, gc.auto): `git commit` otherwise starts `git maintenance run
 * --auto` detached, which holds objects/maintenance.lock for a moment, and a test that copies or removes the
 * repository right then fails with ENOENT or ENOTEMPTY. Tests have nothing to maintain.
 */
export function git(cwd: string, ...args: string[]): string {
  try {
    return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.editor=true", "-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], { cwd, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (err) {
    const failed = err as { message: string; stderr?: unknown; status?: number | null };
    const stderr = String(failed.stderr ?? "").trim();
    throw Object.assign(new Error(`git ${args.join(" ")} (in ${cwd}) exited ${failed.status ?? "?"}${stderr ? `: ${stderr}` : `: ${failed.message}`}`), { cause: err, stderr });
  }
}

/**
 * A repository built once and copied for each test that needs one like it: copying a folder is much cheaper than
 * running init, add, commit and push again. `build(dir)` makes the whole layout inside `dir` (a repository, a bare
 * origin, a clone...); `repos` names the folders in it that point at each other by absolute path (a remote url),
 * and each copy rewrites those so a copy never pushes to, or fetches from, the template or another copy.
 */
export function gitTemplate(prefix: string, build: (dir: string) => void, repos: string[] = []) {
  const template = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-template-`)));
  build(template);
  // The template is removed when the test process ends (node:test runs each file in its own process).
  process.once("exit", () => { try { rmSync(template, { recursive: true, force: true }); } catch { /* best effort */ } });
  return (dest: string): void => {
    // cp, not fs.cpSync: Node 24's native recursive copy failed with ENOENT on .git/objects when several test files ran at once.
    execFileSync("cp", ["-R", `${template}/.`, dest]);
    for (const repo of repos) {
      const cwd = join(dest, repo);
      let urls = "";
      try { urls = git(cwd, "config", "--local", "--get-regexp", "^remote\\..*\\.url$"); } catch { continue; }
      for (const line of urls.split("\n").filter(Boolean)) {
        const [key, url] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
        if (url.startsWith(template)) git(cwd, "config", "--local", key, join(dest, url.slice(template.length)));
      }
    }
  };
}

/** A template per key (a test file whose repository differs by one argument, such as its pipeline): each built on first use, then copied. */
export function gitTemplates<K>(prefix: string, build: (dir: string, key: K) => void, repos: string[] = []) {
  const made = new Map<string, (dest: string) => void>();
  return (dest: string, key: K): void => {
    const id = JSON.stringify(key);
    let copy = made.get(id);
    if (!copy) { copy = gitTemplate(prefix, (dir) => build(dir, key), repos); made.set(id, copy); }
    copy(dest);
  };
}

// ── temporary offices ──────────────────────────────────────────────────────────────────────────────────────────

/** A folder (real path, so macOS /var and /private/var agree) that goes away when the test ends. */
export function tempDir(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-`)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** herdr is not there: nobody is present. */
export const noPresence: PresenceSource = { available: () => false, forSession: () => null, resolvePane: () => null };

/**
 * A temporary office: a folder, a database (in memory unless `file`) and an inbox with no presence source,
 * all released when the test ends. A test that closes its database itself may; closing twice is harmless.
 */
export function tempOffice(t: TestContext, options: { prefix?: string; file?: boolean; now?: () => Date; presence?: PresenceSource } = {}) {
  const dir = tempDir(t, options.prefix ?? "office");
  const db = openDatabase(options.file ? join(dir, "office.sqlite") : ":memory:");
  const inbox = new Inbox(db, join(dir, "files"), options.presence ?? noPresence, options.now);
  t.after(() => { try { db.close(); } catch { /* already closed by the test */ } });
  return { dir, db, inbox };
}

/** A herdr that is there (or, with `up = false`, is not) and lists `live`; what the office types into panes is kept in `typed`. */
export function fakeHerdr(options: { up?: boolean; live?: LiveAgent[] } = {}) {
  const live: LiveAgent[] = options.live ?? [];
  const typed: Array<{ paneId: string; text: string }> = [];
  const state = { up: options.up ?? true };
  const refused = async () => { throw new Error("not in this test"); };
  const source: AgentSource = {
    available: () => state.up,
    live: () => live,
    prompt: async (paneId, text) => { typed.push({ paneId, text }); },
    notify: async () => {},
    createWorktree: refused,
    startAgent: async () => {},
    closePane: async () => {},
    removeWorktree: async () => {},
  };
  return { source, live, typed, state };
}

// ── names ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Gives an agent the name a test calls it by, and its `seat` with it. The office draws a name for every agent from some 600
 * first names, by its folder: in a temporary folder another agent now and then holds the very one a test wants, and
 * `updateAgent` rightly refuses it (409). Whoever holds it gets another name first, so always name agents through this.
 */
export function nameAgent(world: World, id: string, name: string, seat: { teamId?: string | null; role?: WorldAgent["role"] } = {}): WorldAgent {
  world.claimName(id, name);
  return world.updateAgent(id, { ...seat, name });
}

/** The same over HTTP, for a test that has only the office's address; `api(method, path, body)` answers the JSON. */
export async function nameAgentAt(api: (method: string, path: string, body?: unknown) => Promise<any>, id: string, name: string, seat: { teamId?: string | null; role?: WorldAgent["role"] } = {}): Promise<void> {
  const { agents } = await api("GET", "/api/world") as { agents: WorldAgent[] };
  const holder = agents.find((a) => a.id !== id && a.name.toLowerCase() === name.toLowerCase());
  if (holder) await api("PATCH", `/api/world/agents/${holder.id}`, { name: `Not ${name}` });
  await api("PATCH", `/api/world/agents/${id}`, { ...seat, name });
}

// ── ports ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Listens on 127.0.0.1 at a port the kernel picks, and reads the port back from the listening server. Never 4870. */
export async function listenFree(server: NetServer, host = "127.0.0.1"): Promise<number> {
  server.listen(0, host);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  if (port === 4870) throw new Error("the kernel handed out the live office's port; refusing to use it");
  return port;
}

/**
 * For a server that must know its port when it is made (the office's host allow-list): picks a free port, makes
 * the server for it and listens. Another process may take the port between picking and listening; that is
 * retried on a new port instead of failing the test.
 */
export async function listenMade<S extends Server>(make: (port: number) => S, host = "127.0.0.1"): Promise<{ server: S; port: number }> {
  let last: unknown;
  for (let attempt = 0; attempt < 10; attempt++) {
    const probe = netServer();
    const port = await listenFree(probe, host);
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const server = make(port);
    try {
      server.listen(port, host);
      await once(server, "listening");
      return { server, port };
    } catch (err) {
      last = err;
      server.close();
      if ((err as { code?: string }).code !== "EADDRINUSE") throw err;
    }
  }
  throw new Error(`no free port after 10 tries: ${last}`);
}

/** Stops a server and drops its open connections, so closing never waits on a keep-alive socket. */
export function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
}

// ── waiting ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Waits until `check` is true. Unlike a silent poll, it throws when `ms` pass first, so a timeout is never mistaken for a pass. */
export async function waitFor(check: () => boolean | Promise<boolean>, options: { ms?: number; every?: number; what?: string } = {}): Promise<void> {
  const { ms = WAIT_MS, every = 20, what = "the condition" } = options;
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, every));
  }
}
