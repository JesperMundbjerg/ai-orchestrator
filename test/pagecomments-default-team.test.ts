// The founder's default team for a page's own name for what is commented on: the office keeps it and hands it back with
// the team list; the page picks it.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { CrewTreeStore } from "../src/server/crewtree.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { git, listenMade, noPresence, tempDir, tempOffice } from "./helpers.ts";

const stub = (state: () => WorldState) => ({
  state,
  instruct: () => ({ id: "m1" }) as Message,
  message: (id: string) => ({ id, deliveries: [] }) as unknown as Message,
});

async function serve(t: TestContext, inbox: Inbox, comments: PageComments) {
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, pageComments: comments }));
  const close = () => { server.closeAllConnections(); server.close(); };
  t.after(close);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/page-comments`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const set = (key: unknown, teamId: unknown, headers?: Record<string, string>) => call("PUT", "/default-team", { for: key, teamId }, headers);
  const read = (key: string) => call("GET", `/teams?for=${encodeURIComponent(key)}`);
  const def = async (key: string) => (await read(key)).body.defaultTeamId;
  return { close, call, set, read, def };
}

/** An office of two teams with leads, on a database file. */
async function office(t: TestContext) {
  const { dir, db, inbox } = tempOffice(t, { file: true });
  const teams = [["t1", "Mission Control"], ["t2", "Electricity"]].map(([id, name]) => ({ id: id!, name: name!, path: null, worktrees: [] }));
  const state = { teams, agents: teams.map((x) => ({ id: `lead-${x.id}`, teamId: x.id, role: "lead", cwd: null, name: `Lead of ${x.name}`, status: "idle" })) } as unknown as WorldState;
  const comments = new PageComments(db, stub(() => state), join(dir, "page-comments.json"), undefined, { landingPollMs: 0 });
  const settings = () => db.prepare("SELECT * FROM office_settings ORDER BY key").all();
  return { dir, db, state, comments, settings, ...await serve(t, inbox, comments) };
}

test("a default is set, changed and cleared, each key on its own, and the list without a key is as before", async (t) => {
  const { call, set, read, def, settings } = await office(t);
  const plain = (await call("GET", "/teams")).body;
  assert.deepEqual(Object.keys(plain), ["teams"]);
  assert.deepEqual((await read("shelf/one")).body, { ...plain, defaultTeamId: null });

  assert.deepEqual(await set("  shelf/one \n", "t1"), { status: 200, body: { for: "shelf/one", teamId: "t1" } });
  assert.deepEqual((await read("shelf/one")).body, { ...plain, defaultTeamId: "t1" });
  assert.equal(await def("  shelf/one "), "t1", "the key is trimmed on the way in and on the way out");
  assert.equal(await def("shelf/two"), null);
  assert.equal(await def("Shelf/one"), null, "the key is taken as it is");
  assert.deepEqual((await call("GET", "/teams")).body, plain);

  const before = settings();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await set("shelf/one", "t1"), { status: 200, body: { for: "shelf/one", teamId: "t1" } });
  assert.deepEqual(settings(), before, "the same again writes nothing");

  await set("shelf/two", "t2");
  await set("shelf/one", "t2");
  assert.equal(await def("shelf/one"), "t2");
  await set("shelf/one", "t1");
  assert.equal(await def("shelf/two"), "t2");

  for (let n = 0; n < 2; n++) assert.deepEqual(await set("shelf/one", null), { status: 200, body: { for: "shelf/one", teamId: null } });
  assert.equal(await def("shelf/one"), null);
  assert.equal(await def("shelf/two"), "t2");
});

test("a team that is unknown, a key that is not one and a foreign page are refused, and nothing is set", async (t) => {
  const { call, set, read, def, settings } = await office(t);
  await set("kept", "t1");
  const before = settings();

  const unknown = await set("kept", "nope");
  assert.equal(unknown.status, 404);
  assert.match(String(unknown.body.error), /no team nope/);

  for (const key of ["", "   ", "a\nb", "a\tb", "a\u0000b", "a\u007fb", "a\u2028b", "x".repeat(201)]) {
    assert.equal((await set(key, "t2")).status, 400, `set ${JSON.stringify(key)}`);
    assert.equal((await set(key, null)).status, 400, `clear ${JSON.stringify(key)}`);
    assert.equal((await read(key)).status, 400, `read ${JSON.stringify(key)}`);
  }
  assert.equal((await set("x".repeat(200), null)).status, 200);
  assert.equal((await set(7, "t2")).status, 400);
  assert.equal((await set("kept", "")).status, 400);
  assert.equal((await call("PUT", "/default-team", { for: "kept" })).status, 400, "leaving out the team does not clear it");
  assert.equal((await call("PUT", "/default-team", { teamId: "t2" })).status, 400);

  assert.equal((await set("kept", "t2", { origin: "http://localhost:3000" })).status, 403);
  assert.equal((await set("kept", null, { origin: "https://example.com" })).status, 403);
  assert.equal((await set("kept", "t2", { "content-type": "text/plain" })).status, 415);
  assert.equal(await def("kept"), "t1");
  assert.deepEqual(settings(), before);
});

test("a default is kept over a restart, and setting one touches no comment or held group", async (t) => {
  const { dir, db, state, call, set, close } = await office(t);
  await call("POST", "/teams/t1/comments", { text: "Move the button" });
  await call("POST", "/teams/t1/comments", { text: "Drop this line", hold: true });
  const rows = () => [db.prepare("SELECT * FROM page_comments ORDER BY id").all(), db.prepare("SELECT * FROM page_comment_entries ORDER BY comment_id, n").all()];
  const before = rows();
  await set("shelf/one", "t2");
  await set("shelf/two", "t1");
  await set("shelf/two", null);
  assert.deepEqual(rows(), before);

  close();
  db.close();
  const again = openDatabase(join(dir, "office.sqlite"));
  t.after(() => again.close());
  const comments = new PageComments(again, stub(() => state), join(dir, "page-comments.json"), undefined, { landingPollMs: 0 });
  const restarted = await serve(t, new Inbox(again, join(dir, "files"), noPresence), comments);
  assert.equal(await restarted.def("shelf/one"), "t2");
  assert.equal(await restarted.def("shelf/two"), null);
});

test("a finished project's default reads as none, and counts again for the team it is revived as, each time", async (t) => {
  const dir = tempDir(t, "default-revive");
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const atoms = join(dir, "repo-atoms");
  git(root, "worktree", "add", "-q", "-b", "worktree-atoms", atoms);

  // A herdr with one agent in the project's worktree, so the office has a team for it.
  let live: LiveAgent[] = [{ paneId: "wA:p1", harness: "claude", sessionId: "aa11bb22-cc33-4d44-8e55-ff6677889900", cwd: atoms, status: "idle", title: null, name: null }];
  const source: AgentSource = {
    available: () => true,
    live: () => live,
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: "wR:p1", alsoOpened: [] };
    },
    startAgent: async () => {},
    closePane: async () => {},
    removeWorktree: async (repoRoot, path) => { git(repoRoot, "worktree", "remove", "--force", path); },
    panes: async () => [],
    workspaces: async () => [],
    closeWorkspace: async () => {},
  };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const world = new World(db, source, () => inbox.state(), undefined, undefined, {
    conversationRuns: async () => "no", crew: { lead: () => ({ harness: "claude", model: "opus", thinking: "high" }) } as unknown as CrewTreeStore,
  });
  const comments = new PageComments(db, stub(() => world.state()), join(dir, "page-comments.json"), undefined, { landingPollMs: 0 });
  const { set, def } = await serve(t, inbox, comments);
  const settings = () => db.prepare("SELECT value FROM office_settings WHERE key LIKE '%default-team:%'").all();

  const team = world.state().teams.find((x) => x.path === atoms)!;
  await set("shelf/one", team.id);
  const kept = settings();

  live = [];
  await world.deleteTeam(team.id);
  assert.equal(await def("shelf/one"), null);
  assert.equal((await set("shelf/two", team.id)).status, 404, "a finished team is not one to set");
  assert.deepEqual(settings(), kept, "it stays set");

  const second = (await world.revive(team.id)).team;
  assert.notEqual(second.id, team.id);
  assert.equal(await def("shelf/one"), second.id);

  await world.deleteTeam(second.id);
  assert.equal(await def("shelf/one"), null);
  const third = (await world.revive(second.id)).team;
  assert.equal(await def("shelf/one"), third.id);
});
