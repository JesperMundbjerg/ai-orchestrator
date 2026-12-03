import { test } from "node:test";
import assert from "node:assert/strict";
import { waitFor } from "./helpers.ts";
import { configureGit, gitOutput, resetGitCache, runPass, type GitRunner } from "../src/server/gitcache.ts";

// resetGitCache gives the next test a git cache it has not met: reads a previous test left running or waiting for
// a slot must not hold a slot, or start, in the next one (it then waited for a read that never finished).
const ask = (args: string[]) => runPass(() => gitOutput({ cwd: process.cwd(), args }, () => ""), { horizon: null, decide: false });

test("a read left running or waiting by an earlier test neither holds a slot nor starts after a reset", async (t) => {
  t.after(() => { configureGit({ nonblocking: false, runner: null, concurrency: 4 }); resetGitCache(); });
  const started: string[] = [];
  let release!: () => void;
  const hung = new Promise<string>((resolve) => { release = () => resolve(""); });
  // One slot, taken by a read that never finishes; a second read waits behind it.
  configureGit({ nonblocking: true, concurrency: 1, runner: async (call) => { started.push(call.args[0]!); return hung; } });
  ask(["first"]); ask(["queued"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["first"], "the second read waits for the only slot");

  resetGitCache();
  const next: GitRunner = async (call) => { started.push(call.args[0]!); return "ok"; };
  configureGit({ runner: next });
  ask(["fresh"]);
  await waitFor(() => started.includes("fresh"), { ms: 2_000, what: "the next test's read to start" });
  assert.deepEqual(started, ["first", "fresh"], "the next test's read gets the slot at once");

  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["first", "fresh"], "the read that was waiting before the reset never starts");
});
