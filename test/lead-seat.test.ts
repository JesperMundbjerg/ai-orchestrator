// A lead's seat (agent-talk D5, §3.5, build step 14): the tools of a lead the office runs are exactly the founder's lead
// rule, decided by plain code in a PreToolUse hook (src/shared/lead-seat.ts), never by the model. Its prompt is in parts
// (seats.ts): what every lead is told, the same bytes for every team, then the SDK's cache boundary, then the team's
// part. The host runs a lead record in that seat only on talk v2, and registers its policy again when it reattaches.
// Claude is the scripted stand-in (and the fake claude through a real keeper for the restart): no model.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { compactSettings } from "../src/server/sdk/claude-options.ts";
import { briefFlags, firstMate, standingLead } from "../src/server/briefs.ts";
import { openDatabase } from "../src/server/db.ts";
import { leadBrief, leadPrefixV2 } from "../src/server/leadrole.ts";
import { encodeClaudeProjectDir } from "../src/server/records/transcripts.ts";
import { readKeeperRecord } from "../src/server/sdk/keeper-client.ts";
import { keeperRuntime, type Person, SdkSource, SeatUnsupportedError } from "../src/server/sdk/sdk-source.ts";
import { SdkSessions } from "../src/server/sdk/sessions.ts";
import { CREW_HELPERS, DYNAMIC_BOUNDARY, STARTED_COMMANDS, leadPrompt } from "../src/server/seats.ts";
import { officeToolsFlags } from "../src/server/talkflags.ts";
import { TeamNotes, ledNotes } from "../src/server/teamnotes.ts";
import { toolPhase } from "../src/server/metrics/phases.ts";
import { LEAD_COMMANDS, LEAD_INBOX, LEAD_LEASES, LEAD_MOVE, LEAD_OFFICE, LEAD_TOOLS, NOTE_BYTES, SURFACE_CHECK, RESEARCH_AGENT, TINY_LINES, editsInside, leadHook, leadPolicy, teamCommands } from "../src/shared/lead-seat.ts";
import { OFFICE_TOOLS } from "../src/shared/office-tools.ts";
import { git } from "./helpers.ts";
import { alive, until } from "./keeper-helpers.ts";
import { FAKE_CLAUDE } from "./sdk-hold.ts";
import { answering, scriptedClaude } from "./scripted-claude.ts";

/** A lead's checkout for the pure policy: a real folder, since an edit's path is checked with links followed. */
const CHECKOUT = realpathSync(mkdtempSync(join(tmpdir(), "lead-co-")));
mkdirSync(join(CHECKOUT, ".git"));
writeFileSync(join(CHECKOUT, ".git", "config"), "[core]\n");
writeFileSync(join(CHECKOUT, "a.ts"), "a\n");
symlinkSync(tmpdir(), join(CHECKOUT, "out"));
process.on("exit", () => rmSync(CHECKOUT, { recursive: true, force: true }));
const inside = join(CHECKOUT, "a.ts");
const allowed = (tool: string, input: Record<string, unknown>, extra?: string[]) => leadPolicy(tool, input, CHECKOUT, extra).allow;

test("a lead's subagent is only the read-only research agent, its own edit is tiny, and it writes no new file", () => {
  assert.equal(allowed("Agent", { subagent_type: "research", prompt: "find X" }), true);
  assert.equal(allowed("Agent", { subagent_type: "general-purpose", prompt: "write X" }), false);
  assert.equal(allowed("Task", { prompt: "no type" }), false);
  assert.deepEqual(RESEARCH_AGENT.tools, ["Read", "Grep", "Glob"], "the research agent has no tool that writes or runs");

  const few = Array.from({ length: TINY_LINES }, (_, i) => `line ${i}`).join("\n");
  assert.equal(allowed("Edit", { file_path: inside, old_string: few, new_string: few }), true, `${TINY_LINES} lines a side`);
  assert.equal(allowed("Edit", { file_path: inside, old_string: "a", new_string: `${few}\nmore` }), false);
  assert.equal(allowed("Edit", { file_path: inside, old_string: `${few}\nmore`, new_string: "" }), false, "a large deletion too");
  assert.equal(allowed("Edit", { file_path: inside, old_string: "a", new_string: "b", replace_all: true }), false);
  for (const tool of ["Write", "MultiEdit", "NotebookEdit"]) assert.equal(allowed(tool, { file_path: inside, content: "a" }), false, tool);
  assert.match((leadPolicy("Write", {}, CHECKOUT) as { reason: string }).reason, /Delegate it/, "the refusal says what to do instead");
  assert.equal(allowed("Read", { file_path: "/etc/hosts" }), true, "it reads anywhere: handoffs, other checkouts");
});

test("a lead edits only files in its own checkout, links followed, and never its git metadata, whose config names commands git runs", () => {
  const edit = (file_path: unknown) => allowed("Edit", { file_path, old_string: "a", new_string: "b" });
  assert.equal(edit(inside), true);
  assert.equal(edit("a.ts"), true, "a path relative to its checkout");
  assert.equal(edit(join(CHECKOUT, "src", "new.ts")), true, "inside, even before it exists");
  for (const out of ["/etc/hosts", join(CHECKOUT, "..", "x.ts"), "../x.ts", "~/.zshrc", join(CHECKOUT, ".git", "config"), ".git/config", join(CHECKOUT, "out", "x.ts"), join(CHECKOUT, "out", "new", "x.ts"), undefined]) {
    assert.equal(edit(out), false, String(out));
  }
  assert.match((leadPolicy("Edit", { file_path: "/etc/hosts", old_string: "a", new_string: "b" }, CHECKOUT) as { reason: string }).reason, /own checkout/);
  assert.equal(editsInside(CHECKOUT, join(CHECKOUT, "docs", "git.md")), true, "only a .git folder is metadata");
});

test("a lead's shell runs one listed command: git for landing, the checks and its team's own commands, never chained", () => {
  for (const ok of ["git status", "git merge --ff-only dev", "npm test", "npm run build", "git push origin dev", "npm run typecheck", "git  status"]) assert.equal(allowed("Bash", { command: ok }), true, ok);
  // Quotes are read as the shell reads them: an operator inside one is text, and git's refs and globs are arguments.
  for (const ok of [`git commit -m "Lead seats; part 2 | done & landed"`, "git commit -m 'it costs $5 (`not` run)'", "git diff HEAD~1", "git log @{u}..HEAD", "git add src/*.ts", `"git" status`]) {
    assert.equal(allowed("Bash", { command: ok }), true, ok);
  }
  const chained = ["git status && rm x", "npm test; curl x", "git log | sh", "echo $(id)", "git log `id`", "git diff > f", "git log --oneline\nrm -rf x", "npm test -- x\r\nrm x", "npm test & curl x",
    `git commit -m "$(rm x)"`, 'git commit -m "`id`"', "git log $HOME", "git log ${IFS}x", "git status (rm x)", "git status \\; rm x", "git log a\\ b", `git commit -m "open`, "FOO=1 git status"];
  for (const no of ["touch f", "rm -rf x", "npm testx", "gitx status", "bin/land dev", "/usr/bin/git status", "./git status", ...chained]) assert.equal(allowed("Bash", { command: no }), false, JSON.stringify(no));
  assert.equal(allowed("Bash", { command: "bin/land dev" }, ["bin/land"]), true, "a team's own command");
  assert.equal(allowed("Bash", { command: "bin/land dev; rm x" }, ["bin/land"]), false);

  assert.deepEqual(teamCommands({ checks: { changed: "npm run lint && npm test", full: "make check | tee log" }, land: { mode: "ff-only", publish: "git push origin main", setup: null } }),
    ["npm run lint", "git push origin main"], "a check split at &&, the office's own left out, a chained one dropped, land's publish kept");
  assert.deepEqual(teamCommands(null), []);
  assert.deepEqual(teamCommands({ checks: { full: "npm run lint" }, land: null, leadCommands: ["npm run picture --", "npm run lint", "git status", "make a && make b"] }), ["npm run lint", "npm run picture --"],
    "its leadCommands beside them: none twice, none of the office's own, none chained");
});

test("a lead may ask after its repository's own server and restart it, by those two exact commands and nothing after them", () => {
  const [status, restart] = LEAD_INBOX;
  assert.match(status!, /^\/.*\/bin\/inbox server status$/);
  assert.match(restart!, /^\/.*\/bin\/inbox server restart$/);
  for (const ok of [status!, restart!]) assert.equal(allowed("Bash", { command: ok }), true, ok);
  const bin = status!.split(" ")[0]!;
  for (const no of [`${status} --log`, `${restart} other`, `${restart}; rm x`, `${bin} server`, `${bin} server install`, `${bin} server remove`, `${bin} say Clara hi`, bin, "inbox server restart", "./bin/inbox server restart"]) {
    assert.equal(allowed("Bash", { command: no }), false, no);
  }
});

test("a lead checks a crew member's commit against its Writes line, with the globs in quotes", () => {
  assert.match(SURFACE_CHECK, /^\/.*\/bin\/inbox surface-check$/);
  assert.equal(allowed("Bash", { command: `${SURFACE_CHECK} --writes "src/a/**,test/a*" --base abc1234 --commit def5678` }), true);
  assert.equal(allowed("Bash", { command: `${SURFACE_CHECK} --base abc > f` }), false);
  // Its words are git's too: none of them may become a flag of git's, which could write a file.
  const run = (...args: string[]) => spawnSync(SURFACE_CHECK.split(" ")[0]!, ["surface-check", "--writes", "**", ...args], { encoding: "utf8", cwd: CHECKOUT, env: { ...process.env, INBOX_URL: "http://127.0.0.1:1" } });
  for (const args of [["--base=--output=stray"], ["--base", "HEAD", "--commit=--output=stray"]]) {
    const r = run(...args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /takes a commit, not/);
  }
});

test("a lead looks at its repository's leases and sets them, by the office's own command, and never takes one", () => {
  const bin = SURFACE_CHECK.split(" ")[0]!, lease = `${bin} lease`;
  const why = (command: string) => { const v = leadPolicy("Bash", { command }, CHECKOUT); return v.allow ? null : v.reason; };
  for (const resource of ["capture", "land"]) {
    for (const ok of [`status ${resource}`, `status ${resource} --json`, `capacity ${resource} 3`, `capacity ${resource} 3 --repo "/a b/c" --json`, `limit ${resource} --minutes 45`, `revoke ${resource} --reason "stuck; it's done"`, `revoke ${resource} --holder Ada --reason stuck`]) {
      assert.equal(why(`${lease} ${ok}`), null, ok);
    }
  }
  for (const no of ["acquire capture", 'acquire capture --reason "x"', "release capture", "leave capture", "renew capture", "", "--help"]) {
    assert.match(why(`${lease} ${no}`)!, /A lead's seat runs only .*lease status capture\|land/, no);
  }
  for (const no of ["status", "status gpu", "status capture land", "status capture --reason x", "capacity capture", "capacity capture 0", "capacity capture 2.5", "capacity capture -1", "capacity capture 1e1", "capacity capture 3 4", "capacity --json capture 3",
    "limit capture", "limit capture 45", "limit capture --minutes 1.5", "limit capture --minutes 5 --minutes 6", "limit capture --minutes", "revoke capture", 'revoke capture --reason ""', "revoke capture --reason --json", "revoke capture --holder Ada",
    "status capture --session s", "capacity capture 3 --harness claude --session s", "status capture --repo", "status capture --repo --json", "status capture --wait 5"]) {
    assert.match(why(`${lease} ${no}`)!, /only as .*limit capture\|land --minutes N/, no);
  }
  for (const no of [`${lease} capacity capture 3; rm x`, `${lease} capacity capture 3 && ${lease} status capture`, `${lease} status capture | cat`, `${lease} status capture > f`, `${lease} capacity capture $N`]) assert.match(why(no)!, /One command at a time/, no);
  for (const no of ["inbox lease status capture", "./bin/inbox lease status capture", "/tmp/bin/inbox lease capacity capture 3", `${bin} --session s lease capacity capture 3`]) assert.notEqual(why(no), null, no);
});

test("a lead hands a page comment to another team by that one comment command, in that one form, and runs no other", () => {
  const bin = SURFACE_CHECK.split(" ")[0]!, id = "pc-0123456789";
  assert.equal(LEAD_MOVE, `${bin} comment move`);
  const why = (command: string) => { const v = leadPolicy("Bash", { command }, CHECKOUT); return v.allow ? null : v.reason; };
  for (const ok of [
    `--team Electricity --note "why"`, `--note "why" --team Electricity`, `--team "Mission Control" --note "Theirs: it's their panel (the 2nd floor?) {see} *"`,
    `--team team_4f1a --note 'costs $5; \`not run\` $(nor this) > nor here | or here'`, `--team Elektrizität --note fertig`,
  ]) assert.equal(why(`${LEAD_MOVE} ${id} ${ok}`), null, ok);

  // Nothing is chained, substituted or redirected, in the open or from inside the quotes a shell reads.
  const form = `${LEAD_MOVE} ${id} --team Electricity --note`;
  for (const no of [`${form} "why"; rm x`, `${form} "why" && rm x`, `${form} "why" | cat`, `${form} "why" > f`, `${form} "why" < f`, `${form} "why" &`, `${form} "why"\nrm x`,
    `${form} "$(rm x)"`, `${form} "\`rm x\`"`, `${form} "$HOME"`, `${form} "a \\" ; rm x #"`, `${form} 'why'; rm x`, `${form} 'it'\\''s'`, `${form} "why`, `${form} $(rm x)`,
    `${LEAD_MOVE} ${id} --team "$(rm x)" --note why`, `${LEAD_MOVE} ${id} --team "x\`rm x\`" --note why`]) assert.match(why(no)!, /One command at a time/, no);
  // Nothing outside quotes that a shell would expand into more words than were read here.
  for (const no of ["", id, `${id} --team Electricity`, `${id} --note why`, `--team Electricity --note why`, `--team Electricity --note why ${id}`, `all --team Electricity --note why`,
    `${id} --team Electricity --note why --session s1`, `${id} --team Electricity --note why --harness pi --session s1`, `${id} --team Electricity --note why --json`, `${id} --team Electricity --note why extra`,
    `${id} ${id} --team Electricity --note why`, `${id} --note a --note b`, `${id} --team=Electricity --note=why`, `${id} --team Electricity --note ""`, `${id} --team " " --note why`,
    `${id} --team --session --note why`, `${id} --team Electricity --session s1`]) {
    assert.match(why(`${LEAD_MOVE} ${no}`)!, /hands a page comment on only as/, no);
  }
  const listed = /A lead's seat runs only .*inbox comment move ID --team NAME-OR-ID --note "why"; /;
  for (const verb of ["show", "reply", "working", "fixed", "declined", "answered", "ask", "unread", "--help", ""]) assert.match(why(`${bin} comment ${verb} ${id} --note why`)!, listed, verb);
  for (const no of ["inbox comment move", "./bin/inbox comment move", "/tmp/bin/inbox comment move", `${bin} --session s1 comment move`]) assert.match(why(`${no} ${id} --team Electricity --note why`)!, listed, no);
});

test("an office command's value holds nothing a shell would expand outside quotes: braces, a glob, a tilde, $'…'", () => {
  const bin = SURFACE_CHECK.split(" ")[0]!;
  const why = (command: string) => { const v = leadPolicy("Bash", { command }, CHECKOUT); return v.allow ? null : v.reason; };
  // Each command up to where its value goes.
  const values = [`${bin} lease revoke land --reason`, `${bin} lease revoke capture --reason stuck --holder`, `${bin} lease status land --repo`,
    `${SURFACE_CHECK} --base abc1234 --writes`, `${SURFACE_CHECK} --writes "src/**" --base`, `${LEAD_MOVE} pc-0123456789 --team Electricity --note`, `${LEAD_MOVE} pc-0123456789 --note why --team`];
  for (const to of values) {
    // Braces make any words at all, a flag that speaks for another session among them; a glob makes the names of files.
    for (const value of ["{x,--session,y,--harness,pi}", "x{,--json}", '{"a b",--session}', '""{x,--session}', '"why"{,--json}', "{1..3}", "why*", "wh?", "[w]hy", "*", "~", "~/x", "~+", "=ls", "^x", "#x"]) {
      assert.match(why(`${to} ${value}`) ?? "allowed", /Put that value in quotes/, `${to} ${value}`);
    }
    // $'…' would turn \x2d\x2d into dashes: a $ outside quotes is refused before anything is judged.
    for (const value of ["$'\\x2d\\x2dsession'", '$"x"', "$HOME", "${x}"]) assert.match(why(`${to} ${value}`) ?? "allowed", /One command at a time/, `${to} ${value}`);
    // In plain quotes each is only text, as a real reason has it.
    for (const value of ['"stuck {since noon}: *both* ~of~ them? [yes] #2"', "'$5, `as is`, $\\'", "stuck", "HEAD~2", "a=b", "no.3"]) assert.equal(why(`${to} ${value}`), null, `${to} ${value}`);
  }
  assert.match(why(`${bin} lease capacity capture 3 # --repo x`)!, /Put that value in quotes/);
});

test("a project's own command for its lead runs with an address in quotes, and is no check in the measurements", () => {
  const picture = "npm --prefix app run -s picture --";
  const command = `${picture} "http://localhost:3000/lesson?beat=3&view=wide"`;
  assert.equal(allowed("Bash", { command }, [picture]), true);
  assert.equal(allowed("Bash", { command: `${picture} http://localhost:3000/lesson?beat=3&view=wide` }, [picture]), false, "outside quotes the & would start a second command");
  assert.equal(toolPhase("Bash", command, []), "applyMs");
});

test("a refused command names what the seat does run, the project's own included, where a project adds its land command, and that crew cannot land", () => {
  const why = (command: string, extra?: string[], now?: () => string[]) => {
    const v = leadPolicy("Bash", { command }, CHECKOUT, extra, now);
    assert.equal(v.allow, false, command);
    return (v as { reason: string }).reason;
  };
  const named = why("node land.mjs dev", ["npm run lint", "bin/land"]);
  for (const command of [...LEAD_COMMANDS, "npm run lint", "bin/land"]) assert.ok(named.includes(command), command);
  for (const command of ["git merge-base", "git ls-remote", "git worktree list", "git -C PATH"]) assert.ok(named.includes(command), command);
  assert.match(named, /land\.publish in orchestrator\.json/);
  assert.match(named, /Never hand landing to crew: only the run's lead can deliver/);
  assert.doesNotMatch(named, /started before/, "nothing in the file would allow it");
  assert.match(why("node land.mjs dev"), /this project lists none of its own/);

  // The project's file lists it now, and did not when the session started: said, and still refused.
  const added = why("bin/land dev", ["npm run lint"], () => ["npm run lint", "bin/land"]);
  assert.match(added, /started before its project's orchestrator\.json allowed this command/);
  assert.match(added, /once its claude starts again, as it does after a restart of the Mac\. Until then tell the founder/);
  assert.match(added, /only the run's lead can deliver/);

  // The file is read again only to word such a refusal.
  let reads = 0;
  const now = () => { reads++; return ["bin/land"]; };
  assert.equal(leadPolicy("Bash", { command: "git status" }, CHECKOUT, [], now).allow, true);
  assert.equal(leadPolicy("Write", { file_path: inside }, CHECKOUT, [], now).allow, false);
  assert.match(why("bin/land dev && git push", [], now), /One command at a time/);
  assert.equal(reads, 0);
  why("bin/land dev", [], now);
  assert.equal(reads, 1);
});

test("the office's tools run as called (their side effects are keyed on claude's tool_use id), and the hook decides only refusals", async () => {
  assert.deepEqual(leadPolicy("mcp__office__say", { thread: "t1", text: "hi" }, CHECKOUT), { allow: true }, "no input is rewritten");
  const hook = leadHook(CHECKOUT, ["bin/land"]);
  const ask = (tool_name: string, tool_input: Record<string, unknown>) =>
    hook({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/x", cwd: "/x" } as HookInput, "toolu_1", { signal: new AbortController().signal });
  const refused = leadPolicy("Bash", { command: "touch probe" }, CHECKOUT, ["bin/land"]) as { reason: string };
  assert.deepEqual(await ask("Bash", { command: "touch probe" }), {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: refused.reason },
  });
  assert.deepEqual(await ask("Bash", { command: "bin/land dev" }), {}, "no decision: the seat's own rules (dontAsk, allowedTools) still decide");
  assert.deepEqual(await ask("mcp__office__say", { text: "hi" }), {});
  assert.equal(((await ask("Edit", { file_path: join(CHECKOUT, ".git", "config"), old_string: "a", new_string: "b" })) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision, "deny", "its checkout is the seat's");
});

test("what every lead is told is the same bytes for every team, before the cache boundary; the team's part follows it", async () => {
  assert.equal(DYNAMIC_BOUNDARY, (await import("@anthropic-ai/claude-agent-sdk")).SYSTEM_PROMPT_DYNAMIC_BOUNDARY, "the SDK's own marker");
  const prefix = leadPrefixV2();
  assert.ok(prefix?.startsWith("You lead: plan, split and hand every change"), "the founder's rule comes first");
  // As teams.ts composes a new lead's brief on talk v2.
  const briefs = {
    Orbit: `You run the project "Orbit", working in this worktree. ${firstMate(leadBrief("Orbit", false, { text: "Ship the orbit view.", path: "" }, [], 2), 2)} When the work is done, hand it to Docs for review (handoff).`,
    Atlas: `You run the project "Atlas", working in this worktree. ${firstMate(leadBrief("Atlas", false, { text: "", path: "" }, [], 2), 2)}`,
    Docs: `You lead the standing team "Docs" from the repository's main checkout. ${standingLead(leadBrief("Docs", true, { text: "Keep the docs true.", path: "" }, [], 2), 2)}`,
  };
  for (const [name, brief] of Object.entries(briefs)) {
    const parts = leadPrompt(brief);
    assert.equal(parts.length, 3, name);
    assert.equal(parts[0], prefix, `${name}: the shared prefix, byte for byte`);
    assert.equal(parts[1], DYNAMIC_BOUNDARY);
    assert.ok(parts[2]!.includes(`"${name}"`) && !parts[2]!.includes(prefix!.slice(0, 60)), `${name}: its own part after the boundary, the prefix said once`);
    const words = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
    assert.equal(words(`${parts[0]} ${parts[2]}`).length, words(brief).length, `${name}: nothing of the brief is lost`);
  }
  assert.match(leadPrompt(briefs.Docs)[2]!, /## A standing team/, "a standing team's part is its team's, after the boundary");
  assert.deepEqual(leadPrompt("A brief the protocol changed under."), ["A brief the protocol changed under."], "no prefix found: whole, unshared");
  assert.deepEqual(leadPrompt(briefs.Atlas, null), [briefs.Atlas], "a protocol the office cannot read: whole");
});

/** A repository whose orchestrator.json declares checks and a land command, and an SDK host over the scripted claude. */
function office(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lead-seat-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  git(root, "init", "-q", "-b", "main", repo);
  writeFileSync(join(repo, "orchestrator.json"), JSON.stringify({ checks: { changed: "npm run lint && npm test" }, land: { publish: "git push origin main" } }));
  git(repo, "add", "orchestrator.json");
  git(repo, "commit", "-q", "-m", "init");
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  // The person allows rm and asks for edits to be accepted: neither widens a lead's seat; their deny narrows it.
  const rules = { defaultMode: "acceptEdits" as const, allow: ["Bash(rm:*)"], ask: [], deny: ["Bash(curl:*)"], notes: [] };
  const person = (): Person => ({ executable: "/nonexistent/claude", env: { HOME: root, PATH: "/usr/bin:/bin" }, home: root, rules });
  const claude = scriptedClaude(answering());
  // The one process the office sees is a stand-in keeper, for the sessions `restart` reattaches.
  const START = "Thu Dec 17 10:00:00 2026";
  let kept = "";
  const sessions = new SdkSessions(db, join(root, "sessions"), { processes: {
    start: (pid) => (kept && pid === 4242 ? START : null),
    pgid: (pid) => (kept && pid === 4242 ? pid : null),
    command: (pid) => (kept && pid === 4242 ? `node keeper.ts --dir ${kept}` : null),
    signal: () => { throw new Error("nothing is signalled"); },
  } });
  const logged: string[] = [];
  // Whom the office knows, by agent id: whose session it is, and which team that agent leads now.
  const agents = new Map<string, { role: string; teamId: string | null }>();
  const notes = new TeamNotes(db, join(root, "data"));
  const source = () => {
    const made = new SdkSource(sessions, {
      runtime: { person: async () => person(), connect: async () => ({ detach: () => {} }), query: claude.query },
      receiptMs: 2000,
      driver: { wedgeMs: 500, settleMs: 50, graceMs: 500 },
      release: { releaseMs: 50, pollMs: 5 },
      log: (line) => { logged.push(line); },
      notes: ledNotes(notes, (id) => agents.get(id) ?? null),
    });
    t.after(() => made.stop());
    return made;
  };
  const o = {
    repo, home: root, db, notes, agents, sessions, claude, logged, sdk: source(),
    /** The office goes and another comes back, to the session `handle`, whose keeper still runs. */
    async restart(handle: string) {
      o.sdk.stop();
      kept = sessions.folder(handle.slice(4));
      writeFileSync(join(kept, "keeper.json"), JSON.stringify({ v: 1, keeper: "test", token: "t", pid: 4242, pgid: 4242, start: START, socket: "/nonexistent", harness: null, exit: null }));
      const before = claude.attachments.length;
      o.sdk = source();
      await o.sdk.start();
      assert.deepEqual([o.sdk.live().map((l) => l.paneId), claude.attachments.length], [[handle], before + 1], "reattached");
    },
  };
  return o;
}

const BRIEF = `You run the project "Orbit". ${firstMate(leadBrief("Orbit", false, { text: "", path: "" }, [], 2), 2)}`;

test("a lead started in the office on talk v2 runs in its seat: its prompt parts, tools, research agent, dontAsk rules and policy hook", async (t) => {
  const o = office(t);
  const handle = o.sdk.open(o.repo, { seat: "lead" });
  // As a lead's start gives it: the brief on one line, beside the office's tools.
  await o.sdk.startAgent(handle, "lead-orbit", "claude", ["--model", "opus", ...briefFlags("claude", o.repo, BRIEF, 2)]);
  const options = o.claude.latest().options;
  const parts = options.systemPrompt as string[];
  assert.deepEqual([parts.length, parts[0], parts[1]], [3, leadPrefixV2(), DYNAMIC_BOUNDARY], "no coding preset: the shared prefix, with its own lines, then the boundary");
  assert.match(parts[2]!, /^You run the project "Orbit"\. You are the project's first mate/, "then the team's part");
  assert.deepEqual(options.tools, LEAD_TOOLS);
  assert.ok(options.tools!.includes("TaskStop") && options.allowedTools!.includes("TaskStop"), "it stops what its own shell runs in the background");
  assert.deepEqual(Object.keys(options.agents ?? {}), ["research"]);
  assert.equal(options.env?.BASH_MAX_TIMEOUT_MS, "43200000", "a command that asks may run 12 hours");
  assert.equal(options.env?.BASH_DEFAULT_TIMEOUT_MS, undefined, "one that does not ask keeps claude's own limit");
  assert.deepEqual([options.env?.GIT_OPTIONAL_LOCKS, options.env?.HOME], ["0", o.home], "its git takes no lock it can do without, in the environment every session gets");
  assert.equal(options.permissionMode, "dontAsk", "it is asked nothing: what is not allowed is refused");
  assert.deepEqual(options.settings, { ...compactSettings(), disableBundledSkills: true, permissions: { deny: ["Bash(curl:*)"] } }, "beside the compaction window, and claude's own skills off, only the person's deny rules; their allow and mode never widen it");
  for (const rule of ["Read", "Grep", "Glob", "Agent", "Edit", "Write", "Bash(git status:*)", "Bash(npm test:*)", "Bash(npm run lint:*)", "Bash(git push origin main:*)", "Bash(git merge-base:*)", "Bash(git worktree list:*)", "Bash(git -C:*)", "mcp__office"]) {
    assert.ok(options.allowedTools?.includes(rule), rule);
  }
  for (const tool of OFFICE_TOOLS.filter((x) => x.roles.includes("lead"))) assert.ok(options.allowedTools?.includes(`mcp__office__${tool.name}`), tool.name);
  for (const rule of ["Bash", "Bash(rm:*)", "Bash(git:*)", "Bash(git worktree:*)"]) assert.ok(!options.allowedTools?.includes(rule), `not ${rule}`);
  assert.deepEqual(options.mcpServers?.office?.type === "sdk" ? null : (options.mcpServers?.office as { args: string[] }).args, ["mcp", "--handle", handle]);

  const policy = options.hooks?.PreToolUse?.[0];
  assert.deepEqual([policy?.matcher, policy?.timeout, policy?.onFailure], [undefined, 180, "block"], "every tool, a slow restart waited out, and a cut callback refuses the call");
  const ask = (command: string) => (policy!.hooks[0] as HookCallback)({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } } as HookInput, "toolu_1", { signal: new AbortController().signal });
  assert.equal(((await ask("touch probe")) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision, "deny");
  assert.deepEqual(await ask("npm run lint --fix"), {}, "the team's own check runs");
  const edit = (file_path: string) => (policy!.hooks[0] as HookCallback)({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path, old_string: "a", new_string: "b" } } as HookInput, "toolu_2", { signal: new AbortController().signal });
  assert.deepEqual(await edit(join(o.repo, "orchestrator.json")), {}, "an edit in the checkout it was started in");
  assert.equal(((await edit(join(dirname(o.repo), "elsewhere.ts"))) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision, "deny", "none outside it");
});

/** Starts a lead in its seat; with `sessionId`, on the conversation claude has under it, as a move back into the office does. */
async function startLead(o: ReturnType<typeof office>, sessionId?: string) {
  const handle = o.sdk.open(o.repo, { seat: "lead", ...(sessionId ? { sessionId } : {}) });
  await o.sdk.startAgent(handle, "lead-orbit", "claude", ["--model", "opus", ...briefFlags("claude", o.repo, BRIEF, 2)]);
  return handle;
}

/** What the policy hook the latest claude was given says to a command: null when it gives no decision. */
async function told(o: ReturnType<typeof office>, command: string): Promise<string | null> {
  const hook = o.claude.latest().options.hooks!.PreToolUse![0]!.hooks[0] as HookCallback;
  const out = await hook({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } } as HookInput, "toolu_1", { signal: new AbortController().signal });
  const said = (out as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
  if (!said) return null;
  if (said.permissionDecision === "allow") return "allowed by the hook";
  assert.equal(said.permissionDecision, "deny");
  return said.permissionDecisionReason!;
}

const lists = (o: ReturnType<typeof office>, publish: string, changed = "npm run lint && npm test") =>
  writeFileSync(join(o.repo, "orchestrator.json"), JSON.stringify({ checks: { changed }, land: { publish } }));
const STARTED_BEFORE = /started before its project's orchestrator\.json allowed this command/;

test("a land command added to orchestrator.json while a lead runs stays refused, said as such, and runs once the founder has moved it out and back", async (t) => {
  const o = office(t);
  const first = await startLead(o);
  assert.match((await told(o, "bin/land dev"))!, /this project's own: npm run lint, git push origin main\. A project adds its land command as land\.publish/);

  lists(o, "bin/land");
  assert.match((await told(o, "bin/land dev"))!, STARTED_BEFORE);
  assert.match((await told(o, "touch probe"))!, /A lead's seat runs only/, "one the file does not list is refused as before");
  assert.equal(await told(o, "npm run lint"), null, "what it started with still runs");

  // The same conversation, started again in the office: a resume.
  const conversation = o.sessions.get(first.slice(4))!.sessionId!;
  await o.sdk.closePane(first);
  const transcripts = join(o.home, ".claude", "projects", encodeClaudeProjectDir(o.repo));
  mkdirSync(transcripts, { recursive: true });
  writeFileSync(join(transcripts, `${conversation}.jsonl`), `${JSON.stringify({ type: "user", sessionId: conversation })}\n`);
  const moved = await startLead(o, conversation);
  assert.equal(o.claude.latest().options.resume, conversation);
  assert.equal(await told(o, "bin/land dev"), null);
  assert.ok(o.claude.latest().options.allowedTools?.includes("Bash(bin/land:*)"));

  // And it is this start's commands a later office finds.
  await o.restart(moved);
  assert.equal(await told(o, "bin/land dev"), null);
});

test("after an office restart a lead's seat still decides by the commands its claude was started with, so it says why a newer one is refused", async (t) => {
  const o = office(t);
  const handle = await startLead(o);
  const allowed = o.claude.latest().options.allowedTools!;
  assert.ok(allowed.includes("Bash(npm run lint:*)") && !allowed.includes("Bash(bin/land:*)"));

  lists(o, "bin/land");
  for (const restart of ["first", "second"]) {
    await o.restart(handle);
    assert.match((await told(o, "bin/land dev"))!, STARTED_BEFORE, `${restart} restart: claude would refuse it, so the seat says why`);
    for (const command of ["npm run lint", "git push origin main", "git status"]) assert.equal(await told(o, command), null, command);
    const other = (await told(o, "touch probe"))!;
    assert.ok(other.includes("this project's own: npm run lint.") && !other.includes("bin/land"), "it names what the seat runs, not what the file lists since");
  }
});

test("a command the project removed while a lead runs is refused after an office restart, and runs again once it is listed again", async (t) => {
  const o = office(t);
  lists(o, "bin/land", "npm run lint && npm run check");
  const handle = await startLead(o);
  for (const command of ["npm run lint", "npm run check", "bin/land dev"]) assert.equal(await told(o, command), null, command);

  // One check is gone from the file, another is new to it.
  lists(o, "bin/land", "npm run check && npm run fresh");
  await o.restart(handle);
  const removed = (await told(o, "npm run lint"))!;
  assert.match(removed, /A lead's seat runs only/);
  assert.ok(removed.includes("this project's own: npm run check, bin/land."), "what it started with and the project still lists");
  assert.match((await told(o, "npm run fresh"))!, STARTED_BEFORE);
  for (const command of ["npm run check", "bin/land dev"]) assert.equal(await told(o, command), null, command);

  lists(o, "bin/land", "npm run lint");
  await o.restart(handle);
  assert.equal(await told(o, "npm run lint"), null, "claude was started with it");

  // A project that lists nothing any more leaves the seat the office's own commands.
  rmSync(join(o.repo, "orchestrator.json"));
  await o.restart(handle);
  for (const command of ["npm run lint", "bin/land dev"]) assert.match((await told(o, command))!, /this project lists none of its own/, command);
  assert.equal(await told(o, "git status"), null);
});

test("a lead started before the reading git commands were on its claude's list is told so after an office restart, and one started since runs them", async (t) => {
  const o = office(t);
  const handle = await startLead(o);
  await o.restart(handle);
  assert.equal(await told(o, "git merge-base HEAD main"), null);
  assert.equal(await told(o, `git -C ${o.repo} log --oneline`), null);
  for (const command of LEAD_INBOX) {
    assert.ok(o.claude.latest().options.allowedTools!.includes(`Bash(${command})`), "claude's own list has it whole, with nothing after it");
    assert.equal(await told(o, command), null);
  }
  for (const command of [...LEAD_LEASES, LEAD_MOVE]) assert.ok(o.claude.latest().options.allowedTools!.includes(`Bash(${command}:*)`), command);
  assert.equal(await told(o, `${LEAD_LEASES[1]} capture 3`), null);
  assert.equal(await told(o, `${LEAD_MOVE} pc-0123456789 --team Electricity --note "why"`), null);

  // As an office from before kept them: the project's own only.
  writeFileSync(join(o.sessions.folder(handle.slice(4)), STARTED_COMMANDS), JSON.stringify(["npm run lint"]));
  await o.restart(handle);
  for (const command of ["git merge-base HEAD main", `git -C ${o.repo} log --oneline`]) assert.match((await told(o, command))!, /started before the office allowed this command.*once its claude starts again/, command);
  assert.match((await told(o, "git ls-remote --upload-pack=x origin"))!, /not one of the flags/, "one no session may run is refused as such");
  for (const command of ["git status", "npm run lint"]) assert.equal(await told(o, command), null, command);
});

test("an office command listed since a lead's claude started is allowed by its hook after an office restart, only as the seat judges it, and nothing of the project's", async (t) => {
  const o = office(t);
  const handle = await startLead(o);
  const file = join(o.sessions.folder(handle.slice(4)), STARTED_COMMANDS);
  const kept = JSON.parse(readFileSync(file, "utf8")) as string[];
  writeFileSync(file, JSON.stringify(kept.filter((c) => !LEAD_OFFICE.includes(c) || c === LEAD_LEASES[0])));
  lists(o, "bin/land");
  await o.restart(handle);
  const surface = `${SURFACE_CHECK} --writes "src/**" --base abc1234`;
  const move = `${LEAD_MOVE} pc-0123456789 --team "Mission Control" --note "theirs"`;
  for (const command of [...LEAD_INBOX, surface, `${LEAD_LEASES[1]} capture 3`, `${LEAD_LEASES[3]} land --reason "stuck"`, move]) assert.equal(await told(o, command), "allowed by the hook", command);
  assert.equal(await told(o, `${LEAD_LEASES[0]} capture`), null, "one its claude has is left to claude's own list");
  for (const command of ["git status", "npm run lint"]) assert.equal(await told(o, command), null, command);
  for (const command of [`${LEAD_INBOX[1]} --now`, `${LEAD_LEASES[1]} capture 3 --session s`, `${LEAD_LEASES[1]} capture 3 && rm x`, `${surface} > f`, `${SURFACE_CHECK.split(" ")[0]} lease acquire capture`, `${move} --session s`, `${move}; rm x`, `${SURFACE_CHECK.split(" ")[0]} comment fixed pc-0123456789 --note done`, "rm x", "bin/land dev"]) {
    const said = await told(o, command);
    assert.ok(said && said !== "allowed by the hook", command);
  }
  // What still wins over that yes is claude's, and is where it was: the person's deny rules, with the mode that asks nobody.
  const options = o.claude.latest().options;
  assert.deepEqual([options.permissionMode, (options.settings as { permissions: { deny: string[] } }).permissions.deny], ["dontAsk", ["Bash(curl:*)"]]);
});

test("a lead whose started commands were not kept, or cannot be read, still starts and reattaches, and goes by what the project lists now", async (t) => {
  const o = office(t);
  const handle = await startLead(o);
  const file = join(o.sessions.folder(handle.slice(4)), STARTED_COMMANDS);
  lists(o, "bin/land");
  for (const [what, spoil] of [
    ["missing", () => rmSync(file)],
    ["cut short", () => writeFileSync(file, '["npm run li')],
    ["not a list of commands", () => writeFileSync(file, '{"commands":[1]}')],
    ["not a list of words", () => writeFileSync(file, "[1]")],
  ] as const) {
    spoil();
    await o.restart(handle);
    assert.equal(await told(o, "bin/land dev"), null, `${what}: claude itself decides, as before`);
    assert.match((await told(o, "touch probe"))!, /A lead's seat runs only/, what);
  }

  // A folder that cannot take the file costs the session nothing but the explanation.
  const other = o.sdk.open(o.repo, { seat: "lead" });
  mkdirSync(join(o.sessions.folder(other.slice(4)), STARTED_COMMANDS));
  await o.sdk.startAgent(other, "lead-atlas", "claude", ["--model", "opus", ...briefFlags("claude", o.repo, BRIEF, 2)]);
  assert.ok(o.sdk.live().some((l) => l.paneId === other));
  assert.equal(await told(o, "bin/land dev"), null);
  assert.match((await told(o, "touch probe"))!, /A lead's seat runs only/);
  assert.ok(o.logged.some((line) => line.includes(other) && /were not kept/.test(line)), "and the log says so");
});

test("a lead in the office runs only on talk v2: started without the office's tools it is refused, and nothing runs", async (t) => {
  const o = office(t);
  const handle = o.sdk.open(o.repo, { seat: "lead" });
  await assert.rejects(o.sdk.startAgent(handle, "lead-orbit", "claude", ["--model", "opus", "--append-system-prompt", BRIEF]),
    (err: unknown) => err instanceof SeatUnsupportedError && err.code === "seat_unsupported" && /only on talk v2, with the office's tools/.test(err.message));
  assert.equal(o.sessions.get(handle.slice(4))!.state, "ended");
  assert.equal(o.claude.attachments.length, 0, "no claude was started");

  const crew = o.sdk.open(o.repo);
  await o.sdk.startAgent(crew, "Ada", "claude", ["--model", "opus", "--append-system-prompt", "Brief.", ...officeToolsFlags()]);
  const options = o.claude.latest().options;
  assert.equal(options.env?.GIT_OPTIONAL_LOCKS, undefined);
  assert.equal(options.env?.BASH_MAX_TIMEOUT_MS, "43200000", "crew too");
  assert.deepEqual([options.systemPrompt, options.tools, options.agents, options.hooks?.PreToolUse?.length], [{ type: "preset", preset: "claude_code", append: "Brief." }, undefined, CREW_HELPERS, 1], "a crew member keeps the coding shape, with its own helpers");
});

function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { PATH: "/bin:/usr/bin", LC_ALL: "C" } }).trim() || null;
  } catch {
    return null;
  }
}

test("the office restarts: a lead's session is reattached with its policy registered again", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ls-")));
  const home = join(root, "h");
  const cwd = join(root, "w");
  mkdirSync(home);
  mkdirSync(cwd);
  const log = join(root, "claude.log");
  const db = openDatabase(join(root, "o.sqlite"));
  const sessions = new SdkSessions(db, join(root, "s"));
  const handles: string[] = [];
  t.after(() => {
    for (const h of handles) {
      const k = readKeeperRecord(sessions.folder(h.slice(4)));
      const harness = k?.harness;
      if (harness && alive(harness.pid) && harness.start === startOf(harness.pid)) process.kill(-harness.pgid, "SIGKILL");
      if (k && alive(k.pid) && k.start === startOf(k.pid)) process.kill(k.pid, "SIGKILL");
    }
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const person = async (): Promise<Person> => ({
    executable: FAKE_CLAUDE,
    env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, FAKE_CLAUDE_LOG: log },
    home,
    rules: { defaultMode: null, allow: [], ask: [], deny: [], notes: [] },
  });
  const office = () => new SdkSource(sessions, { runtime: keeperRuntime(sessions, person), receiptMs: 5000, driver: { wedgeMs: 3000, graceMs: 3000 } });
  const initializes = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { request?: string; hooks?: Record<string, number> }) : [])
    .filter((l) => l.request === "initialize");

  const first = office();
  const handle = first.open(cwd, { seat: "lead" });
  handles.push(handle);
  await first.startAgent(handle, "lead-orbit", "claude", ["--model", "claude-haiku-5-5", "--append-system-prompt", BRIEF, ...officeToolsFlags()]);
  assert.deepEqual(initializes().map((l) => l.hooks?.PreToolUse), [2], "its policy and the safe stop's gate");
  first.stop();

  const second = office();
  await second.start();
  assert.deepEqual(second.live().map((l) => l.paneId), [handle], "the same session");
  await until(() => initializes().length >= 2, "the new office to initialize again");
  assert.deepEqual(new Set(initializes().map((l) => l.hooks?.PreToolUse)), new Set([2]), "each initialize of the new office registers the policy with it, which answers it");
  await second.closePane(handle);
});

/** A team as the office keeps it, made at `at`. */
const team = (o: ReturnType<typeof office>, id: string, name: string, at = "2026-10-01T00:00:00Z") =>
  o.db.prepare("INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)").run(id, name, at);

test("each team has one notes folder, named after it by the office: kept when it is renamed, never another team's or the office's own", (t) => {
  const o = office(t);
  const at = (id: string) => o.notes.folder(id)?.split("/").slice(-2).join("/") ?? null;
  team(o, "a", "Agent office");
  team(o, "s", "Switch");
  assert.deepEqual([at("a"), at("s"), at("gone")], ["handoffs/agent-office", "handoffs/switch-2", null], "switch is the office's own");
  o.db.prepare("UPDATE teams SET name = 'Clara''s team' WHERE id = 'a'").run();
  team(o, "b", "Agent Office", "2026-11-01T00:00:00Z");
  assert.deepEqual([at("a"), at("b")], ["handoffs/agent-office", "handoffs/agent-office-2"], "the old name does not bring the folder with it");
  o.db.prepare("DELETE FROM teams WHERE id = 'a'").run();
  team(o, "c", "Agent office!", "2026-12-01T00:00:00Z");
  assert.equal(at("c"), "handoffs/agent-office", "a project started again finds its notes");
  assert.equal(new TeamNotes(o.db, join(o.home, "data")).folder("b"), o.notes.folder("b"), "the next office says the same");
});

test("a lead writes and edits .md files in its team's folder and nowhere else: no way out by .., a link, another name or a hidden file", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lead-notes-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "handoffs", "orbit");
  mkdirSync(join(folder, "job"), { recursive: true });
  mkdirSync(join(root, "handoffs", "atlas"));
  writeFileSync(join(root, "handoffs", "atlas", "theirs.md"), "theirs");
  writeFileSync(join(folder, "job", "old.md"), "one\ntwo\n");
  symlinkSync(join(root, "handoffs", "atlas"), join(folder, "out"));
  symlinkSync(join(root, "handoffs", "atlas", "theirs.md"), join(folder, "file.md"));
  symlinkSync(join(root, "nowhere.md"), join(folder, "dangling.md"));
  linkSync(join(root, "handoffs", "atlas", "theirs.md"), join(folder, "hard.md"));
  mkdirSync(join(folder, "folder.md"));
  const notes = (tool: string, input: Record<string, unknown>, at: string | null = folder, lacks: string[] = []) => {
    const v = leadPolicy(tool, input, CHECKOUT, [], undefined, lacks, at);
    return v.allow ? null : v.reason;
  };
  const both = (file_path: unknown) => [notes("Write", { file_path, content: "x" }), notes("Edit", { file_path, old_string: "", new_string: "x" })];
  for (const ok of ["new.md", "job/old.md", "job/deep/er/new.md", "with space.md"]) assert.deepEqual(both(join(folder, ok)), [null, null], ok);
  const refused: [unknown, RegExp][] = [
    [`${folder}/../atlas/theirs.md`, /with \.\./], [`${folder}/job/../new.md`, /with \.\./],
    [join(root, "handoffs", "atlas", "new.md"), /not in it/], [join(root, "handoffs", "orbit-2", "new.md"), /not in it/], [folder, /not in it/], ["/etc/x.md", /not in it/],
    [join(folder, "out", "new.md"), /out is a link/], [join(folder, "out", "deep", "new.md"), /out is a link/], [join(folder, "file.md"), /is a link/],
    [join(folder, "dangling.md"), /is a link/], [join(folder, "hard.md"), /not an ordinary file/], [join(folder, "folder.md"), /not an ordinary file/],
    [join(folder, "job", "old.md", "x.md"), /not an ordinary folder/],
    [join(folder, "run.sh"), /ends in \.md/], [join(folder, "settings.json"), /ends in \.md/], [join(folder, "md"), /ends in \.md/],
    [join(folder, ".hidden.md"), /hidden/], [join(folder, ".claude", "x.md"), /hidden/],
    ["new.md", /full path/], ["~/new.md", /full path/], [undefined, /full path/],
  ];
  for (const [path, why] of refused) for (const reason of both(path)) {
    // A relative path is one in its checkout: that Edit is judged there.
    if (reason === null && path === "new.md") continue;
    assert.match(reason ?? "allowed", why, String(path));
    assert.ok(reason!.includes(`.md files in its team's folder ${folder}`), "and what is allowed");
  }
  assert.match(notes("Write", { file_path: inside, content: "x" })!, /writes no new files.*not in it/, "no new file in its checkout either");

  // Not tiny, but not without end.
  const many = "line\n".repeat(500);
  const old = join(folder, "job", "old.md");
  assert.equal(notes("Edit", { file_path: old, old_string: "one", new_string: many, replace_all: true }), null);
  assert.equal(notes("Write", { file_path: old, content: "x".repeat(NOTE_BYTES) }), null);
  assert.match(notes("Write", { file_path: old, content: "é".repeat(NOTE_BYTES / 2 + 1) })!, /would be larger/);
  writeFileSync(old, "ab".repeat(NOTE_BYTES / 4));
  assert.match(notes("Edit", { file_path: old, old_string: "a", new_string: "aaaa", replace_all: true })!, /would be larger/, "every place counts");
  assert.equal(notes("Edit", { file_path: old, old_string: "a", new_string: "aaaa" }), null);
  assert.equal(notes("Edit", { file_path: inside, old_string: "a", new_string: many })!.includes("tiny"), true, "an edit in its checkout is still tiny");

  const mine = { file_path: join(folder, "new.md"), content: "x" };
  assert.match(notes("Write", mine, null)!, /no new files\. Delegate it/, "no team, no notes");
  assert.match(notes("Write", mine, folder, ["Write"])!, /started before leads could write notes.*once its claude starts again/);
  symlinkSync(join(root, "handoffs", "atlas"), join(root, "handoffs", "linked"));
  assert.match(notes("Write", { file_path: join(root, "handoffs", "linked", "new.md"), content: "x" }, join(root, "handoffs", "linked"))!, /linked is a link/, "the folder itself is no link");
});

test("a lead in the office writes in the folder of the team it leads now, is told it in its team's part, and still does after an office restart", async (t) => {
  const o = office(t);
  team(o, "a", "Orbit");
  team(o, "b", "Atlas");
  const handle = o.sdk.open(o.repo, { seat: "lead", teamId: "a" });
  await o.sdk.startAgent(handle, "lead-orbit", "claude", ["--model", "opus", ...briefFlags("claude", o.repo, BRIEF, 2)]);
  const mine = o.notes.folder("a")!;
  assert.ok(existsSync(mine), "made, so it can look in it");
  const parts = o.claude.latest().options.systemPrompt as string[];
  assert.deepEqual([parts.length, parts[0], parts[2]!.includes(mine)], [3, leadPrefixV2(), true], "after the cache boundary, never in what every lead shares");
  const write = async (folder: string, tool = "Write") => {
    const hook = o.claude.latest().options.hooks!.PreToolUse![0]!.hooks[0] as HookCallback;
    const out = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: { file_path: join(folder, "note.md"), content: "x", old_string: "", new_string: "x" } } as HookInput, "toolu_1", { signal: new AbortController().signal });
    return (out as { hookSpecificOutput?: { permissionDecisionReason?: string } }).hookSpecificOutput?.permissionDecisionReason ?? null;
  };
  const theirs = o.notes.folder("b")!;
  assert.equal(await write(mine), null);
  assert.match((await write(theirs))!, /not in it/);

  await o.restart(handle);
  assert.equal(await write(mine), null);
  assert.match((await write(theirs))!, /not in it/);

  // Whose session it is counts once it is known: the team that agent leads now, and none when it leads none.
  o.sessions.agentKnown(handle.slice(4), "agent-1");
  o.agents.set("agent-1", { role: "lead", teamId: "b" });
  assert.deepEqual([await write(theirs), (await write(mine))?.includes("not in it")], [null, true]);
  o.agents.set("agent-1", { role: "member", teamId: "b" });
  assert.match((await write(theirs))!, /no new files\. Delegate it/);

  // A claude started before this has no Write, and says how to get it; its Edit reaches the notes.
  o.agents.set("agent-1", { role: "lead", teamId: "a" });
  const kept = join(o.sessions.folder(handle.slice(4)), STARTED_COMMANDS);
  writeFileSync(kept, JSON.stringify((JSON.parse(readFileSync(kept, "utf8")) as string[]).filter((c) => c !== "Write")));
  await o.restart(handle);
  assert.match((await write(mine))!, /started before leads could write notes/);
  assert.equal(await write(mine, "Edit"), null);
});
