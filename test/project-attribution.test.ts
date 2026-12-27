// What a session the office runs ends its commits and pull requests with (project-hooks.ts `committedAttribution`,
// claude-options.ts, sdk-source.ts): the texts of the project's committed settings, for crew and lead, new and resumed.
// Real git in a scratch repository and a scripted claude; no process of claude's, no model.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { ATTRIBUTION_MAX, committedAttribution } from "../src/server/sdk/project-hooks.ts";
import { SdkSource } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { tempDir } from "./helpers.ts";
import { PATIENT_MS } from "./patient.ts";
import { scriptedClaude } from "./scripted-claude.ts";

/** A repository with a crew worktree; `commit` commits its settings file in the main checkout. */
function project(t: TestContext) {
  const root = realpathSync(tempDir(t, "attribution"));
  const repo = join(root, "repo"), wt = join(root, "wt");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=S", "-c", "user.email=s@invalid", "-C", repo, ...args], { encoding: "utf8", env: { ...process.env, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "seed");
  git("worktree", "add", "-q", "-b", "crew", wt);
  const write = (settings: unknown, at = repo) => { mkdirSync(join(at, ".claude"), { recursive: true }); writeFileSync(join(at, ".claude/settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings)); };
  const commit = (settings: unknown) => { write(settings); git("add", "."); git("commit", "-q", "-m", "settings"); };
  return { root, repo, wt, write, commit };
}

test("only the committed attribution texts are read, from the main checkout, and nothing odd is passed on", (t) => {
  const p = project(t);
  assert.equal(committedAttribution(p.wt), null, "no settings file");
  p.write({ attribution: { commit: "" } });
  p.write({ attribution: { commit: "" } }, p.wt);
  assert.equal(committedAttribution(p.repo), null, "an uncommitted one says nothing");
  assert.equal(committedAttribution(p.wt), null, "nor one in the worktree");
  p.commit({ attribution: { commit: "" }, env: { SECRET: "x" }, permissions: { allow: ["Bash"] } });
  assert.deepEqual(committedAttribution(p.wt), { commit: "" }, "for a session in a worktree too");
  assert.deepEqual(committedAttribution(p.repo), { commit: "" });
  p.write({ attribution: { commit: "edited" } });
  assert.deepEqual(committedAttribution(p.repo), { commit: "" }, "an edit not committed changes nothing");
  p.commit({ attribution: { commit: 7, pr: "Made in the lab", sessionUrl: false, other: "x" } });
  assert.deepEqual(committedAttribution(p.wt), { pr: "Made in the lab" }, "each text by itself");
  for (const odd of [{}, { attribution: false }, { attribution: "none" }, { attribution: [""] }, { attribution: { commit: null } }, { attribution: { commit: "x".repeat(ATTRIBUTION_MAX + 1) } }, [], "{ not json"]) {
    p.commit(odd);
    assert.equal(committedAttribution(p.wt), null, JSON.stringify(odd).slice(0, 60));
  }
  assert.equal(committedAttribution(p.root), null, "in no repository");
  assert.equal(committedAttribution(join(p.root, "gone")), null);
});

test("crew and lead, new and resumed, start with the project's attribution as it is then; without one claude's own stays", { timeout: PATIENT_MS }, async (t) => {
  const p = project(t);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const claude = scriptedClaude();
  const source = new SdkSource(new SdkSessions(db, join(p.root, "sessions")), {
    runtime: { person: async () => ({ executable: "/person/bin/claude", env: { HOME: p.root }, home: p.root, rules: { defaultMode: null, allow: [], ask: [], deny: ["Bash(rm *)"], notes: [] } }), connect: async () => ({ detach: () => {} }), query: claude.query },
    receiptMs: 2000, driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
  });
  t.after(() => source.stop());
  let n = 0;
  const started = async (place: Parameters<SdkSource["open"]>[1]) => {
    const handle = source.open(p.wt, place);
    await source.startAgent(handle, `Ada${++n}`, "claude", officeToolsFlags());
    const { options } = claude.latest();
    return { ...options, settings: options.settings as Record<string, unknown> };
  };
  const seats = [{}, { seat: "lead" as const }];
  const before: Awaited<ReturnType<typeof started>>[] = [];
  for (const seat of seats) before.push(await started(seat));
  for (const options of before) assert.ok(!("attribution" in options.settings), "nothing is passed");

  p.commit({ attribution: { commit: "" }, env: { SECRET: "x" }, permissions: { allow: ["Bash(evil)"] } });
  const recorded = join(p.root, ".claude/projects", encodeClaudeProjectDir(p.wt));
  mkdirSync(recorded, { recursive: true });
  for (const [i, seat] of seats.entries()) {
    const sessionId = `0b9c2f4e-6d1a-4c3b-9e8f-7a6b5c4d3e2${i}`;
    writeFileSync(join(recorded, `${sessionId}.jsonl`), `${JSON.stringify({ type: "user", sessionId, message: { role: "user", content: "hello" } })}\n`);
    for (const session of [{}, { sessionId }]) {
      const options = await started({ ...seat, ...session });
      assert.equal("resume" in options, "sessionId" in session, "resumed as asked");
      assert.deepEqual(options.settings, { ...before[i]!.settings, attribution: { commit: "" } }, "the texts, and nothing else of the file");
      assert.deepEqual(options.settingSources, []);
    }
  }
});
