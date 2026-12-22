// What git ignores in a worktree being finished (src/server/leftovers.ts): moved to team-leftovers with its paths, never
// deleted, except build output; an .env* file of its own refuses. Real git in a scratch folder; herdr is a fake that makes
// and removes worktrees with git.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { checkSecrets, type Leaving } from "../src/server/leftovers.ts";
import type { PaneInfo } from "../src/server/finish-cleanup.ts";
import { World, type AgentSource } from "../src/server/world.ts";
import { git, noPresence, tempDir } from "./helpers.ts";

const IGNORE = "verify-out/\nnode_modules/\n.next/\nbuild\n*.tsbuildinfo\n.env*\n.saves.json\nout-link\n";

async function office(t: TestContext, project?: object) {
  const dir = realpathSync(tempDir(t, "finish-ignored-"));
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", root);
  writeFileSync(join(root, ".gitignore"), IGNORE);
  writeFileSync(join(root, "a.txt"), "a\n");
  if (project) writeFileSync(join(root, "orchestrator.json"), JSON.stringify(project));
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const closed: string[] = [];
  const panes: PaneInfo[] = [];
  const herdr: AgentSource = {
    available: () => true,
    live: () => [],
    prompt: async () => {},
    notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: "w9:p1" };
    },
    startAgent: async () => {},
    closePane: async (pane) => void closed.push(pane),
    panes: async () => panes.filter((p) => !closed.includes(p.paneId)),
    workspaces: async () => [],
    closeWorkspace: async () => {},
    removeWorktree: async (repoRoot, path) => { git(repoRoot, "worktree", "remove", path); },
  };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const kept = join(dir, "data", "team-leftovers");
  mkdirSync(join(dir, "data"));
  const world = new World(db, herdr, () => inbox.state(), () => new Date(2026, 11, 22, 12), undefined, { decisions: inbox, leftovers: kept });
  const lead = { harness: "claude" as const, sessionId: "lead", cwd: root };
  const { team } = await world.createDesktopTeam(lead, { name: "Atlas" });
  const crew = async (slug: string) => (await world.openWorktree(lead, slug, { pane: false })).path;
  const finish = (slug: string, opts = {}) => world.finishWorktree(lead, slug, opts);
  /** A shell someone left open in `cwd`, which a finish closes. */
  const shell = (cwd: string) => void panes.push({ paneId: `w9:p${panes.length + 5}`, workspaceId: "w9", cwd } as PaneInfo);
  return { dir, root, world, team, lead, kept, crew, finish, shell, closed };
}

const put = (top: string, path: string, text: string | Buffer = "x") => { mkdirSync(dirname(join(top, path)), { recursive: true }); writeFileSync(join(top, path), text); };
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

test("finishing a crew worktree moves what git ignores to a folder of its own, paths kept, lists it and says so; build output goes", async (t) => {
  const o = await office(t);
  const top = await o.crew("lens");
  put(top, "app/verify-out/shots/one.txt", "one");
  put(top, "app/verify-out/run.mjs", "run it");
  put(top, ".saves.json", "{}");
  put(top, "build", "a file of that name is no build folder");
  put(top, "node_modules/x/index.js");
  put(top, ".next/cache.js");
  put(top, "app/tsconfig.tsbuildinfo");
  put(o.dir, "outside/precious.txt", "stay");
  put(o.dir, "outside/more.txt", "stay");
  symlinkSync(join(o.dir, "outside"), join(top, "out-link"));
  const done = await o.finish("lens");
  assert.ok(!existsSync(top));
  const folder = join(o.kept, "2026-12-22-repo-lens");
  assert.equal(readFileSync(join(folder, "files/app/verify-out/shots/one.txt"), "utf8"), "one");
  assert.equal(readFileSync(join(folder, "files/app/verify-out/run.mjs"), "utf8"), "run it");
  assert.deepEqual(readdirSync(join(folder, "files")).sort(), [".saves.json", "app", "build", "out-link"]);
  assert.deepEqual(readdirSync(join(folder, "files/app")), ["verify-out"]);
  assert.ok(lstatSync(join(folder, "files/out-link")).isSymbolicLink(), "a link is moved as a link");
  assert.equal(readlinkSync(join(folder, "files/out-link")), join(o.dir, "outside"));
  assert.equal(readFileSync(join(o.dir, "outside/precious.txt"), "utf8"), "stay");
  assert.deepEqual([mode(o.kept), mode(folder), mode(join(folder, "kept.json"))], ["700", "700", "600"]);
  const list = JSON.parse(readFileSync(join(folder, "kept.json"), "utf8"));
  assert.deepEqual([list.team, list.worktree, list.files, list.entries.map((e: { path: string }) => e.path).sort()], ["Atlas", top, 5, [".saves.json", "app/verify-out", "build", "out-link"]]);
  assert.match(done.note, /^repo-lens is finished: /);
  assert.ok(done.note.includes(`Kept 5 files git ignored there (`) && done.note.includes(`in ${folder}. The office keeps `), done.note);
  assert.match(done.note, /from 1 finished worktree and never deletes any of it/);
});

test("nothing worth keeping makes no folder; the same worktree finished again on a day gets a folder with a number, and the total counts both", async (t) => {
  const o = await office(t);
  put(await o.crew("lens"), "node_modules/x.js");
  assert.doesNotMatch((await o.finish("lens")).note, /Kept/);
  assert.ok(!existsSync(o.kept));
  for (const text of ["first", "second"]) {
    put(await o.crew("lens"), "verify-out/a.txt", text);
    await o.finish("lens");
  }
  assert.deepEqual(readdirSync(o.kept).sort(), ["2026-12-22-repo-lens", "2026-12-22-repo-lens-2"]);
  assert.equal(readFileSync(join(o.kept, "2026-12-22-repo-lens/files/verify-out/a.txt"), "utf8"), "first");
  assert.equal(readFileSync(join(o.kept, "2026-12-22-repo-lens-2/files/verify-out/a.txt"), "utf8"), "second");
  put(await o.crew("lens"), "verify-out/a.txt", "third");
  assert.match((await o.finish("lens")).note, /The office keeps 16 bytes from 3 finished worktrees/);
});

test("an .env file with a setting of its own refuses before anything is moved, never saying a value, also with --force and inside an ignored folder; the main checkout's own goes and is never moved", async (t) => {
  const o = await office(t);
  const top = await o.crew("lens");
  put(top, "app/.env.local", "SECRET=hunter2");
  put(top, "verify-out/a.txt");
  o.shell(top);
  const refused = (names: RegExp) => assert.rejects(o.finish("lens", { force: true }), (err: { code?: string; message: string }) => {
    assert.equal(err.code, "finish_env");
    assert.match(err.message, names);
    assert.doesNotMatch(err.message, /hunter/);
    assert.deepEqual(o.closed, [], "asked before anything is closed");
    return true;
  });
  await refused(/^app\/\.env\.local \(SECRET\) in /);
  put(o.root, "app/.env.local", "SECRET=hunter3");
  await refused(/^app\/\.env\.local \(SECRET\) in .*not the same in the main checkout's file/);
  assert.ok(existsSync(join(top, "verify-out/a.txt")) && !existsSync(o.kept), "nothing moved");
  put(o.root, "app/.env.local", "SECRET=hunter2");
  put(top, "verify-out/.env", "SECRET=hunter2");
  await refused(/^verify-out\/\.env \(SECRET\) in /);
  put(o.root, "verify-out/.env", "SECRET=hunter2");
  await o.finish("lens");
  assert.equal(o.closed.length, 1);
  assert.ok(!existsSync(top));
  assert.deepEqual(readdirSync(join(o.kept, "2026-12-22-repo-lens/files")), ["verify-out"]);
  assert.deepEqual(readdirSync(join(o.kept, "2026-12-22-repo-lens/files/verify-out")), ["a.txt"]);
});

/** What the check says of a worktree's `.env` beside the main checkout's: the names it refuses by, or null when it may go. */
async function judged(leaving: Leaving, here: string | Buffer, main: string | Buffer | null): Promise<string | null> {
  put(leaving.top, ".env", here);
  if (main === null) rmSync(join(leaving.repoRoot, ".env"), { force: true });
  else put(leaving.repoRoot, ".env", main);
  try {
    await checkSecrets(leaving);
    return null;
  } catch (err) {
    const { code, message } = err as { code?: string; message: string };
    assert.equal(code, "finish_env");
    assert.doesNotMatch(message, /hunter/);
    return /^\.env \((.*?)\) in /.exec(message)![1]!;
  }
}

test("an .env file whose every line the main checkout's has, the project's own dev server port aside, goes with the worktree; the rest is named, never shown", async (t) => {
  const o = await office(t);
  const at = { repoRoot: o.root, top: await o.crew("lens"), portName: "SITE_PORT" };
  const main = "# keys\nSECRET=hunter2\nOTHER=hunter3\nSITE_PORT=3000\n";
  for (const [here, names] of [
    ["# keys\nSECRET=hunter2\nOTHER=hunter3\nSITE_PORT=43100\n", null],
    ["OTHER=hunter3\r\n\r\n  \nSECRET=hunter2", null],
    ["export SITE_PORT = 43100", null],
    ["", null],
    ["SITE_PORT=hunter", "SITE_PORT"],
    ["SITE_PORT=43100 # hunter", "SITE_PORT"],
    ["PORT=43100", "PORT"],
    ["SITE_PORT_2=43100", "SITE_PORT_2"],
    ["SECRET=hunter9\nSECRET=hunter8\nNEW=hunter\nOTHER=hunter3", "SECRET, NEW"],
    ["# OLD=hunter\nSECRET=hunter2\nhunter", "line 1, line 3"],
    // Parts of a value that look like settings: inside quotes, and the end of an unquoted key.
    ['KEY="hunter\nhunterA=hunter\nend"\nLAST=hunter', "KEY, line 2, line 3, LAST"],
    ["KEY=hunter\nhunterQab3=\nhunterQab3==", "KEY, line 2, line 3"],
    ["A=1\nB=1\nC=1\nD=1\nE=1\nF=1\nG=1\nH=1\nI=1", "A, B, C, D, E, F, G, H and 1 more"],
  ] as const) assert.equal(await judged(at, here, main), names, JSON.stringify(here));
  assert.equal(await judged(at, "SITE_PORT=43100\n", null), null, "the port alone, and no such file in the main checkout");
  assert.equal(await judged(at, "SECRET=hunter2\n", null), "SECRET");
  assert.equal(await judged(at, Buffer.from("SECRET=hunter\u00e9", "latin1"), Buffer.from("SECRET=hunter\u00e8", "latin1")), "SECRET", "bytes that are no text still count");
  assert.equal(await judged({ ...at, portName: null }, "https://hunter/?a=1", main), "line 1", "with no port named, a line that is no setting is not taken for one");
});

test("a finish lets go the port its project's orchestrator.json names, and no other project's", async (t) => {
  const named = await office(t, { devServer: { ports: [43100, 43139], env: "SITE_PORT" } });
  const top = await named.crew("lens");
  put(named.root, ".env", "SITE_PORT=3000");
  put(top, ".env", "SITE_PORT=43100");
  await named.finish("lens");
  assert.ok(!existsSync(top) && !existsSync(named.kept), "gone with the worktree, and kept nowhere");

  const none = await office(t);
  put(await none.crew("lens"), ".env", "SITE_PORT=43100");
  await assert.rejects(none.finish("lens"), /^InboxError: \.env \(SITE_PORT\) in |^Error: \.env \(SITE_PORT\) in /);
});

test("a move that fails stops the finish before anything is removed, and finishing again completes it", async (t) => {
  const o = await office(t);
  const top = await o.crew("lens");
  put(top, "app/verify-out/a.txt", "one");
  put(top, "verify-out/b.txt", "two");
  chmodSync(join(top, "verify-out"), 0o500);
  chmodSync(top, 0o500); // nothing can be moved out of the top itself
  t.after(() => { if (existsSync(top)) chmodSync(top, 0o700); });
  await assert.rejects(o.finish("lens"), (err: { code?: string; message: string }) => err.code === "finish_incomplete" && /app\/verify-out is there now, the rest is where it was. Nothing was removed/.test(err.message));
  assert.ok(existsSync(join(top, "a.txt")) && existsSync(join(top, "verify-out/b.txt")));
  const list = JSON.parse(readFileSync(join(o.kept, "2026-12-22-repo-lens/kept.json"), "utf8"));
  assert.deepEqual([list.files, list.entries.map((e: { path: string }) => e.path)], [1, ["app/verify-out"]], "its list says what is there");
  chmodSync(top, 0o700);
  chmodSync(join(top, "verify-out"), 0o700);
  await o.finish("lens");
  assert.equal(readFileSync(join(o.kept, "2026-12-22-repo-lens/files/app/verify-out/a.txt"), "utf8"), "one");
  assert.equal(readFileSync(join(o.kept, "2026-12-22-repo-lens-2/files/verify-out/b.txt"), "utf8"), "two");
});

test("a half-removed folder git no longer lists keeps its ignored files too, and its own .env refuses", async (t) => {
  const o = await office(t);
  const top = await o.crew("lens");
  put(top, "verify-out/a.txt", "one");
  put(top, ".env", "S=1");
  // As a removal that stopped part way leaves it: git has let it go, some of its files are gone, its .git file is there.
  rmSync(join(o.root, ".git/worktrees", basename(top)), { recursive: true });
  rmSync(join(top, "a.txt"));
  await assert.rejects(o.finish("lens"), (err: { code?: string }) => err.code === "finish_env");
  rmSync(join(top, ".env"));
  assert.match((await o.finish("lens")).note, /which an earlier finish left half removed, is removed.*Kept 1 file git ignored there/);
  assert.ok(!existsSync(top));
  assert.equal(readFileSync(join(o.kept, "2026-12-22-repo-lens/files/verify-out/a.txt"), "utf8"), "one");
});

test("finishing a project keeps the ignored files of its own worktree and its crew's, says first when that is more than 1 GB, and refuses for either's .env before anything goes", async (t) => {
  const o = await office(t);
  const own = o.team.path;
  const top = await o.crew("lens");
  put(own, "verify-out/own.txt", "own");
  put(top, "verify-out/big.bin");
  truncateSync(join(top, "verify-out/big.bin"), 1_100_000_000); // sparse: it takes no room
  o.shell(own);
  for (const at of [own, top]) {
    put(at, ".env", "S=1");
    await assert.rejects(o.world.deleteTeam(o.team.id), (err: { code?: string }) => err.code === "finish_env");
    assert.ok(existsSync(own) && existsSync(top) && !existsSync(o.kept));
    assert.deepEqual(o.closed, [], "asked before anything is closed");
    rmSync(join(at, ".env"));
  }
  const { note } = await o.world.deleteTeam(o.team.id);
  assert.ok(!existsSync(own) && !existsSync(top));
  assert.match(note, /^This finish kept 1\.1 GB of files git ignores; delete what nobody needs from .*Atlas is finished/i);
  assert.equal(readFileSync(join(o.kept, `2026-12-22-${basename(own)}/files/verify-out/own.txt`), "utf8"), "own");
  assert.ok(existsSync(join(o.kept, "2026-12-22-repo-lens/files/verify-out/big.bin")));
});
