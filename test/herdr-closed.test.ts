// herdr closed is a normal state: the office says nothing of it, only that the status of someone last seen in a terminal is not
// known while they are still listed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { recipients } from "../src/server/messages.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { Team, WorldState } from "../src/shared/types.ts";
import { officeLine } from "../src/ui/talk/status.ts";
import { git } from "./helpers.ts";

test("only someone last seen in a terminal is marked as not known while herdr is closed, and the header names them", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "herdr-closed-")));
  const db = openDatabase(":memory:");
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  git(root, "commit", "-q", "--allow-empty", "-m", "init");
  const paths = ["tern", "swift"].map((n) => {
    const path = join(dir, `repo-${n}`);
    git(root, "worktree", "add", "-q", "-b", n, path);
    return path;
  });
  let up = true;
  let live: LiveAgent[] = [["w1:p1", paths[0]!], ["sdk:s1", paths[1]!]].map(([paneId, cwd]) => ({ paneId: paneId!, harness: "claude", sessionId: paneId!, cwd: cwd!, status: "idle", title: null, name: null }));
  const source = { available: () => up, live: () => live, inOffice: (p: string) => p.startsWith("sdk:"), prompt: async () => {}, notify: async () => {} } as unknown as AgentSource;
  const inbox = new Inbox(db, join(dir, "files"), { available: () => up, forSession: () => null, resolvePane: () => null });
  let now = Date.now();
  const world = new World(db, source, () => inbox.state(), () => new Date(now), undefined, { decisions: inbox });
  const seen = () => {
    now += 60_000;
    return world.state().agents.map((a) => ({ name: a.name, at: a.cwd, status: a.status, unknown: a.statusUnknown ?? false })).sort((a, b) => paths.indexOf(a.at!) - paths.indexOf(b.at!));
  };

  assert.deepEqual(seen().map((a) => [a.status, a.unknown]), [["idle", false], ["idle", false]]);
  assert.equal(officeLine(world.state().agents), "2 agents · live");

  // Both stop being seen. While herdr answers, each is simply offline.
  live = [];
  assert.deepEqual(seen().map((a) => [a.status, a.unknown]), [["offline", false], ["offline", false]]);

  // Closed, it says nothing of whoever ran in a terminal; the office knows its own session ended.
  up = false;
  const [tern] = seen();
  assert.deepEqual(seen().map((a) => [a.status, a.unknown]), [["offline", true], ["offline", false]]);
  assert.equal(officeLine(world.state().agents), `2 agents · live · ${tern!.name} was last in a terminal, status not known`);
});

test("the office's header never speaks of herdr, whoever is listed", () => {
  const of = (...unknown: boolean[]) => officeLine(unknown.map((u, i) => ({ name: `A${i}`, ...(u ? { statusUnknown: true as const } : {}) })));
  assert.equal(of(), "0 agents · live");
  assert.equal(of(false), "1 agent · live");
  assert.equal(of(true, false, true), "3 agents · live · 2 were last in terminals, status not known");
});

test("a lead with no crew is told the office's own way to start some, on either talk version", () => {
  const state = { agents: [{ id: "ada", teamId: "t", role: "lead", paneId: "sdk:1" }] } as unknown as WorldState;
  const team = { id: "t", name: "Atlas" } as Team;
  assert.throws(() => recipients(state, team, "ada", 2), /Atlas has no crew yet: start some with crew_start$/);
  assert.throws(() => recipients(state, team, "ada"), /Atlas has no crew yet: start some with `inbox crew start` \(`inbox crew` shows the choices\)$/);
});
