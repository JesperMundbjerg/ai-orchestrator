// A lead's brief on talk v2 (agent-talk DESIGN §3.5, §7 step 10b): lead-protocol-v2.md, the judgment no tool schema can
// carry, after the founder's delegation rule word for word. It names no `inbox` command and no path, and no tag rules:
// its tools carry the commands and serve the rules once. The ledger maps every sentence of today's lead brief
// (lead-protocol.md and the crew part of a first mate's brief) to its one home on v2: the brief, the rules, one tool's
// words, the brief of a member crew_start starts, the office doing it, or a gap still open, named.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/errors.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { crewMemberBrief, firstMate } from "../src/server/briefs.ts";
import { DELEGATION_RULE, OFFICE_TAG_RULES, officePartV2, readLeadProtocol } from "../src/server/leadrole.ts";
import { World, type AgentSource } from "../src/server/world.ts";
import type { CrewChoice } from "../src/shared/crewtree.ts";
import { OFFICE_RULES, OFFICE_TOOLS, servedTool } from "../src/shared/office-tools.ts";
import { INBOX_BIN } from "../src/shared/pipeline-cli.ts";
import { git } from "./helpers.ts";

const CLAUDE: CrewChoice = { harness: "claude", model: "opus", effort: "high" };
const PI: CrewChoice = { harness: "pi", model: "openai-codex/gpt-6-astra", effort: "high" };
const prompt = (args: string[]) => args[args.indexOf("--append-system-prompt") + 1] ?? "";

/**
 * An office with a fake herdr over a real repository, on a crew tree whose lead choice is `use`; nobody started yet. With
 * `inOffice`, sessions in the office are on and the source opens one (a fake handle, started through the same startAgent).
 */
function office(t: TestContext, use: CrewChoice, inOffice = false) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lead-brief-v2-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "shuttle");
  execFileSync("git", ["init", "-q", "-b", "dev", root]);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const crew = new CrewTreeStore(dir, { piStore: join(dir, "none.json"), ...(inOffice ? { office: () => true } : {}) });
  crew.save({ ...structuredClone(crew.state().tree), lead: { use, backup: use.harness === "pi" ? CLAUDE : PI } });
  const starts: string[][] = [];
  const panes: string[] = []; // where each start went
  const source: AgentSource = {
    available: () => true, live: () => [], prompt: async () => {}, notify: async () => {},
    createWorktree: async (repoRoot, place) => {
      git(repoRoot, "worktree", "add", "-q", "-b", place.branch, place.path, ...(place.base ? [place.base] : []));
      return { paneId: "w1:p1" };
    },
    closePane: async () => {}, removeWorktree: async () => {},
    openPane: async () => "w1:p9",
    startAgent: async (pane, _name, _harness, args) => { panes.push(pane); starts.push(args); },
    ...(inOffice ? { openSession: () => "sdk:00000000000000a1" } : {}),
  };
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const world = new World(db, source, () => inbox.state(), undefined, undefined, { crew });
  return { world, root, starts, panes, crew };
}

/** A lead started by the office through a fake herdr, on a crew tree whose lead choice is `use`: a project's, or a standing team's. */
async function started(t: TestContext, use: CrewChoice, standing: boolean) {
  const o = office(t, use);
  await o.world.createTeam({ name: "Cosmology", purpose: "Map the sky", repository: o.root, ...(standing ? { standing: true } : {}) });
  assert.equal(o.starts.length, 1);
  return { ...o, brief: prompt(o.starts[0]!) };
}

/** A repository's adapter declaring a one-step pipeline, which a new team in it has from the start. */
function declarePipeline(root: string): void {
  const pipeline = { version: 1, id: "wave", label: "Checked delivery", entry: "checks", fields: [],
    nodes: [{ id: "checks", label: "Verify candidate", kind: "step", source: "builtin:check", evidence: ["check"] }, { id: "deliver", label: "Deliver", kind: "delivery", delivery: "dev" }],
    edges: [{ id: "finish", from: "checks", to: "deliver" }] };
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "shuttle", integrationBranch: "dev", pipeline }));
}

/** Judgment a v2 lead keeps, said in its brief (asserted by phrase). */
const JUDGMENT = [
  "read the guide (crew_guide) before each start",
  "never two the same abstraction",
  "Supervise each member to completion",
  "only the founder's answer is approval",
  "Bring the founder only real decisions (decide)",
  "present every visible step as soon as it is done",
  "only a material product or scope fork goes to the founder",
  "Investigate briefly, reading only",
  "your findings in at most about 1,200 characters",
  "Group comments by the files they touch",
  "you track every id to closed",
];
const STANDING_JUDGMENT = ["You work from the main checkout and read only", "up to 4 at once", "Before calling a lane unreachable"];

test("a lead on talk v2 is briefed with the v2 protocol: no inbox command, no path, no tag rules, and the judgment kept", async (t) => {
  for (const standing of [false, true]) {
    const { brief } = await started(t, { ...CLAUDE, talk: 2 }, standing);
    assert.ok(brief.includes(DELEGATION_RULE), "the founder's rule, word for word");
    assert.doesNotMatch(brief, /\binbox\s+[a-z]/, "no inbox command");
    assert.ok(!brief.includes(INBOX_BIN) && !brief.includes("/bin/"), "no path to the CLI");
    assert.ok(!brief.includes(OFFICE_TAG_RULES.split(";")[0]!), "no v1 tag rules");
    for (const phrase of [...JUDGMENT, ...(standing ? STANDING_JUDGMENT : [])]) assert.ok(brief.includes(phrase), `${standing ? "standing" : "project"} lead keeps: ${phrase}`);
    if (!standing) assert.ok(!brief.includes(STANDING_JUDGMENT[0]!), "a project's lead gets no standing part");
  }
  // Today's lead is briefed as today.
  const v1 = (await started(t, CLAUDE, false)).brief;
  assert.match(v1, /inbox\S* pane/);
  assert.ok(v1.includes(OFFICE_TAG_RULES.split(";")[0]!));
});

test("a lead choice on talk v2 starts its lead in a repository whose adapter declares a pipeline, in herdr or in the office; a revived one too: its pipeline part names the office's tools, never a command", async (t) => {
  /** A project lead's start brief on v2 with the pipeline in it: its tools, no command. */
  const inTools = (brief: string) => {
    assert.match(brief, /Pipeline: Checked delivery/);
    assert.match(brief, /Tools: pipeline_status, pipeline_step \(report, done, check\), pipeline_run \(start, branch, assign, reopen, abandon\)/);
    assert.doesNotMatch(brief, /\binbox\s+[a-z]/, "no inbox command");
    assert.ok(!brief.includes(INBOX_BIN), "no path to the CLI");
  };
  for (const [standing, inOffice] of [[false, false], [true, false], [false, true]] as const) {
    const o = office(t, { ...CLAUDE, talk: 2, ...(inOffice ? { backend: "sdk" as const } : {}) }, inOffice);
    declarePipeline(o.root);
    await o.world.createTeam({ name: "Cosmology", repository: o.root, ...(standing ? { standing: true } : {}) });
    assert.equal(o.starts.length, 1, `${standing ? "a standing team's" : "a project's"} lead${inOffice ? " in the office" : ""} starts`);
    // A standing team is bound to the repository through its lead's checkout, so it has the pipeline once its lead is seen.
    if (!standing) inTools(prompt(o.starts[0]!));
    assert.equal(o.panes[0]!.startsWith("sdk:"), inOffice, inOffice ? "a session the office runs" : "herdr's pane");
  }
  // A finished project whose repository has since declared a pipeline is revived on v2 the same way.
  const o = await started(t, { ...CLAUDE, talk: 2 }, false);
  const team = o.world.state().teams[0]!;
  await o.world.deleteTeam(team.id);
  declarePipeline(o.root);
  await o.world.revive(team.id);
  assert.equal(o.starts.length, 2, "its lead starts again");
  inTools(prompt(o.starts[1]!));
});

test("on a team with a pipeline, a v2 session reads it in tools by its seat: crew (started by hand) are told their first mate starts a run, one appointed lead gets the lead's part", async (t) => {
  const o = office(t, CLAUDE);
  declarePipeline(o.root);
  const team = await o.world.createTeam({ name: "Cosmology", repository: o.root });
  assert.match(prompt(o.starts[0]!), /inbox\S* pipeline start/, "today's lead reads today's commands");
  // The fake herdr runs nobody, so a desktop session in the project's worktree stands in for its lead; beside it, a member
  // started by hand there, which said v2 when its tools were first listed.
  const first = o.world.hello({ harness: "claude", sessionId: "desk-lead", cwd: team.path! });
  o.world.updateAgent(first.agentId, { role: "lead", teamId: team.id });
  const session = { harness: "pi" as const, sessionId: "desk-crew", cwd: team.path! };
  const me = o.world.hello(session);
  o.world.updateAgent(me.agentId, { role: "member", teamId: team.id });
  o.world.messages.setTalk(o.world.agent(me.agentId), 2);
  const crew = o.world.brief(session);
  assert.deepEqual(crew.talk, { role: "crew", features: ["pipeline"] });
  assert.match(crew.brief ?? "", /No run is open: your first mate starts one\./);
  assert.match(crew.brief ?? "", /Tools: pipeline_status, pipeline_step \(report, done, check\); the gate runs by itself/);
  assert.doesNotMatch(crew.brief ?? "", /pipeline_run/);
  assert.doesNotMatch(`${crew.state ?? ""}\n${crew.brief ?? ""}`, /\binbox\s+[a-z]/, "no inbox command anywhere in its view");
  o.world.updateAgent(first.agentId, { role: "member" });
  o.world.updateAgent(me.agentId, { role: "lead" });
  const lead = o.world.brief(session);
  assert.deepEqual(lead.talk, { role: "lead", features: ["pipeline"] });
  const view = `${lead.state ?? ""}\n${lead.brief ?? ""}`;
  assert.match(view, /You own this pipeline: .*reopen one with pipeline_run reopen/);
  assert.match(view, /Start a bounded wave: pipeline_run start \{base, candidate: HEAD\}/);
  assert.match(view, /pipeline_run \(start, branch, assign, reopen, abandon\)/);
  assert.doesNotMatch(view, /\binbox\s+[a-z]/, "no inbox command anywhere in its view");
});

test("a v2 lead reads its team view and protocol with tools, never commands", async (t) => {
  const { world } = await started(t, CLAUDE, false);
  // The fake herdr runs nobody, so a desktop session in the project's worktree stands in for its lead.
  const team = world.state().teams[0]!;
  const session = { harness: "claude" as const, sessionId: "desk-lead", cwd: team.path! };
  const me = world.hello(session);
  world.updateAgent(me.agentId, { role: "lead", teamId: team.id });
  const v1 = world.brief(session);
  assert.match(v1.state ?? "", /inbox\S* team --brief/);
  world.messages.setTalk(world.agent(me.agentId), 2);
  const v2 = world.brief(session);
  assert.doesNotMatch(v2.state ?? "", /\binbox\b/);
  assert.doesNotMatch(v2.brief ?? "", /\binbox\s+[a-z]/);
  assert.match(v2.brief ?? "", /Start the member with crew_start/, "its crew guide is the one for crew_start");
  assert.ok(v2.protocol?.includes("## Crew") && !v2.protocol.includes(OFFICE_TAG_RULES.split(";")[0]!));
});

type Home = "brief" | "rules" | "member" | `tool:${string}`;
/** Where each clause of today's lead brief goes on v2: `says` is found in that home; `office` or `gap` says why it is no sentence. */
type Entry = { v1: string; home: Home; says: string } | { v1: string; office: string } | { v1: string; gap: string };

const LEDGER: Entry[] = [
  // Page comments: what arrives
  { v1: "reaches you as a message headed", home: "brief", says: "A page comment arrives as a comment turn with its id" },
  { v1: "Everything after that comes on the same id", home: "brief", says: "everything later on it comes on the same id" },
  // Investigate, then delegate
  { v1: "its status and whole conversation", home: "brief", says: "Read it whole (comment show)" },
  { v1: "the attempts sent back", home: "brief", says: "with the attempts sent back for one reopened" },
  { v1: "Investigate briefly, reading only", home: "brief", says: "Investigate briefly, reading only" },
  { v1: "the founder's comment is what approves the work", home: "brief", says: "that the founder's comment is what approves the work" },
  { v1: "at most about 1,200 characters", home: "brief", says: "your findings in at most about 1,200 characters" },
  { v1: "Group comments by the files they touch", home: "brief", says: "Group comments by the files they touch" },
  { v1: "Prefer an idle one", home: "brief", says: "prefer an idle member" },
  { v1: "give a busy one more only for files it already has changed", home: "brief", says: "give a busy one more only for files it already changed" },
  { v1: "Never let two build the same abstraction", home: "brief", says: "never two the same abstraction" },
  { v1: "Every follow-up on an id goes to whoever has it", home: "brief", says: "every follow-up to whoever has the files or the id" },
  // Track each comment to closed
  { v1: "records no owner or lease for a comment", home: "brief", says: "the office keeps no owner for a comment" },
  { v1: "Whoever does the work marks it", home: "brief", says: "Whoever does the work marks it (comment)" },
  { v1: "only once the fix is pushed", home: "tool:comment", says: "fixed only once pushed to the integration branch" },
  { v1: "when it only asks a question and needs no change", home: "tool:comment", says: "answered: a question that needs no change" },
  { v1: "will not be fixed, or is already satisfied", home: "tool:comment", says: "\"declined\"" },
  { v1: "If a comment stalls with its holder", home: "brief", says: "re-brief one that stalls to someone else, telling the first" },
  // Each crew member in a worktree of its own
  { v1: "starts one in a new worktree from the branch your team's work lands on", home: "tool:crew_start", says: "in its own worktree" },
  { v1: "so it lands its own commits without waiting", home: "brief", says: "Each member lands its own commits from its worktree the way your team lands work" },
  { v1: "that worktree has a port of its own", home: "brief", says: "on that member's own dev server" },
  { v1: "never on another worktree's", home: "brief", says: "never another worktree's" },
  { v1: "Share your own checkout with a member", home: "tool:crew_start", says: "in your checkout instead, with you" },
  { v1: "removes its worktree, branch and port", home: "tool:crew_finish", says: "remove its worktree, branch and port" },
  { v1: "Ask for no more pictures, films or looks than the change needs", home: "brief", says: "Ask for no more pictures, films or looks than the change needs, within the repository's own limit: the member's own look is enough for how it looks, since the founder looks too; ask for more only with a reason in the task" },
  { v1: "Tests, typecheck, build and what you check yourself", home: "brief", says: "Tests, typecheck, build and what you check yourself stay as they are" },
  // Decide
  { v1: "decide routine and cross-owner technical questions", home: "brief", says: "decide routine and cross-owner technical questions yourself, following earlier answers" },
  { v1: "Only a material product or scope fork goes to the founder", home: "brief", says: "only a material product or scope fork goes to the founder" },
  { v1: "for a page comment, otherwise", home: "brief", says: "goes to the founder on the comment (comment ask)" },
  { v1: "with the options and your recommendation", home: "tool:decide", says: "\"recommend\"" },
  { v1: "The founder answers a decision from its card alone", home: "brief", says: "The founder answers a decision from its card alone, without your notes" },
  { v1: "Its `--context` says in a few plain sentences", home: "tool:decide", says: "expected, against a baseline" },
  { v1: "The answer comes on the same id", home: "brief", says: "its answer comes on the same id, for whoever has it" },
  { v1: "has every rule for comments", office: "the comment tool's own words and refusals carry its rules" },
  { v1: "to an `inbox say` nobody needs to act on", home: "brief", says: "Mark a message nobody needs to act on with fyi (say)" },
  { v1: "must stop or was told something wrong", home: "brief", says: "mark that urgent (say)" },
  { v1: "New work is never urgent", home: "brief", says: "New work is never urgent" },
  { v1: "The office itself tells whose turn it is in a run", home: "brief", says: "The office itself tells whose turn it is in a run and when the run is ready to land: do not write that" },
  // A standing team
  { v1: "You work from the main checkout", home: "brief", says: "You work from the main checkout and read only" },
  { v1: "never commit, review diffs or run tests", home: "brief", says: "never commit, review diffs or run tests, builds or checks yourself" },
  { v1: "whoever does the work runs what its change needs and reports what it ran", home: "brief", says: "whoever does the work runs what its change needs and reports what it ran" },
  { v1: "Landing finished work, when your team has its lead land it, is not editing", home: "brief", says: "Landing finished work, when your team has its lead land it, is not editing" },
  { v1: "Handle every other task the founder gives you", home: "brief", says: "Handle every other task the founder gives you as you handle a page comment" },
  { v1: "Your team's lanes are standing sessions", home: "brief", says: "Your lanes are standing sessions, each in a worktree of its own (team lists them)" },
  { v1: "open a worker in a new worktree of its own", home: "brief", says: "start a worker (crew_start)" },
  { v1: "up to 4 workers at once", home: "brief", says: "up to 4 at once" },
  { v1: "Before calling a lane unreachable", home: "brief", says: "Before calling a lane unreachable, look at team" },
  { v1: "re-attaches a lane to a session that is running", home: "tool:lane_recover", says: "Attach a disconnected lane to a session running in its worktree" },
  { v1: "go to the founder only for a permission or a decision you cannot supply", home: "brief", says: "go to the founder only for a permission or a decision you cannot supply" },
  // A first mate's crew part (briefs.ts)
  { v1: "supervise them to completion", home: "brief", says: "Supervise each member to completion" },
  { v1: "report plain outcomes", home: "brief", says: "Report plain outcomes" },
  { v1: "Start every crew member in a worktree of its own", home: "tool:crew_start", says: "in its own worktree" },
  { v1: "gives it a dev server port of its own", office: "crew_start makes the worktree with its port; its receipt gives the dev server's URL, and team lists the ports" },
  { v1: "Each member lands its own commits from its worktree the way your team lands work", home: "brief", says: "Each member lands its own commits from its worktree the way your team lands work" },
  { v1: "Only when a member must work in your own checkout with you", home: "tool:crew_start", says: "in your checkout instead, with you" },
  { v1: "Never make a worktree with", home: "brief", says: "never make a worktree yourself" },
  { v1: "Choose each member's harness, model and effort by the founder's crew guide", home: "tool:crew_guide", says: "harness, model and effort per kind of task" },
  { v1: "Read it before you start each member", home: "brief", says: "read the guide (crew_guide) before each start" },
  { v1: "Never any other kind or model", office: "crew_start starts only what the guide's rule says now: no harness or model is the lead's to name" },
  { v1: "The crew guide also carries the founder's switch", office: "crew_start applies the founder's switch and pauses itself, and crew_guide says them" },
  { v1: "gives a member herdr started its task", home: "tool:crew_start", says: "with its task and Writes line" },
  { v1: "that one command does all of this instead, in the office", office: "crew_start is that same start (Teams.startCrew), following the guide's backend as `inbox crew start` does" },
  { v1: "give each one files of its own", home: "brief", says: "Give each member files of its own (writes)" },
  { v1: "surface-check", office: "the office checks a done report's commit against the member's writes; the report's first line says how many files are outside them, the next names each (crewwrites.ts)" },
  { v1: "Tell each crew member to report to you", home: "member", says: "report to Lead (report), never to the founder" },
  { v1: "Put the office-messages paragraph of your brief in each crew task once", office: "a member on v2 is served the rules with its tools; on v1 crew_start gives it the tag rules in its brief" },
  { v1: "Ask for each report in six parts", home: "tool:report", says: "\"left_undone\"" },
  { v1: "Do not answer acknowledgments or thanks", home: "rules", says: "don't acknowledge acknowledgments" },
  { v1: "closes its pane, removes the worktree and its branch and frees its port", home: "tool:crew_finish", says: "end its session, remove its worktree, branch and port" },
  { v1: "the office stops nothing it did not start", office: "crew_finish refuses while something it did not start runs there, and says what" },
  { v1: "has no worktree to finish", home: "tool:crew_finish", says: "shared: close its pane" },
  { v1: "Done in herdr means a turn ended", office: "crew_finish finishes only crew worktrees the office made, never a lane's session" },
  { v1: "close every browser they open", home: "member", says: "Close every browser you open" },
  { v1: "never to open a visible browser window", home: "member", says: "Never open a visible browser window" },
  { v1: "They use headless browsers", home: "member", says: "Use headless browsers" },
  { v1: "never `open URL`", home: "member", says: "give your lead the URL of a page the founder should see" },
  { v1: "Bring the founder only real decisions", home: "brief", says: "Bring the founder only real decisions (decide)" },
  { v1: "present every visible step as soon as it is done", home: "brief", says: "present every visible step as soon as it is done" },
  { v1: "with a milestone per visible step", home: "brief", says: "one milestone per step" },
  { v1: "Keep each milestone short", home: "tool:milestone", says: "a sentence or two each" },
  { v1: "because longer is refused", office: "milestone refuses a context or fixed past its cap, as today" },
  { v1: "then screenshots", home: "tool:milestone", says: "\"screenshots\"" },
  { v1: "A page comment's fix shows itself", home: "brief", says: "A fixed comment shows itself: it needs no milestone" },
  { v1: "The office reminds you about commits you have not shown", home: "brief", says: "when the office reminds you of work you have not shown" },
  { v1: "When the whole team is idle", home: "brief", says: "When the whole team is idle" },
  { v1: "the office checks after five idle minutes", office: "the office's idle check, as today" },
  { v1: "Answer each message from the founder in one or two sentences", home: "brief", says: "Answer the founder in one or two sentences (say)" },
  { v1: "keep your team working on whatever does not depend on the answer", home: "brief", says: "keep the team on what does not depend on it" },
  { v1: "since only the founder's answer is approval", home: "brief", says: "only the founder's answer is approval" },
  { v1: "when you next stop", office: "on v2 the founder's answers arrive as turns" },
  { v1: "Ask a decision the way an engineer asks a colleague", home: "tool:decide", says: "the question itself" },
  { v1: "options read \"Label: consequence\"", home: "tool:decide", says: "\"consequence\"" },
];

/** Today's lead brief, sentence by sentence: each lead-protocol.md paragraph, and the crew part of a first mate's brief. */
function v1Sentences(): string[] {
  const protocol = readLeadProtocol();
  const crew = firstMate("").split("\n").slice(1).join(" ");
  return [protocol.comments, protocol.standing, crew]
    .flatMap((part) => part.split("\n").filter((line) => !line.startsWith("## ")))
    .map((paragraph) => paragraph.replace(/^\*\*[^*]+\*\* /, ""))
    .flatMap((paragraph) => paragraph.split(/(?<=[.!?])\s+(?=[A-Z`])/))
    .map((s) => s.trim())
    .filter(Boolean);
}

test("every sentence of today's lead brief has its one home on v2, said there once, or is named as the office's or a gap", () => {
  const brief = officePartV2(true).join("\n");
  const homes = (home: Home): string => {
    if (home === "brief") return brief;
    if (home === "rules") return OFFICE_RULES;
    if (home === "member") return crewMemberBrief("Team", "Lead", 2);
    const tool = OFFICE_TOOLS.find((x) => `tool:${x.name}` === home);
    assert.ok(tool, `${home} is in the catalogue`);
    return JSON.stringify(servedTool(tool, tool.roles.includes("lead") ? "lead" : "crew"));
  };
  const sentences = v1Sentences();
  const unhoused = sentences.filter((s) => !LEDGER.some((e) => s.includes(e.v1)));
  assert.deepEqual(unhoused, [], "a sentence of today's lead brief with no home on v2");
  const stale = LEDGER.filter((e) => !sentences.some((s) => s.includes(e.v1))).map((e) => e.v1);
  assert.deepEqual(stale, [], "a ledger entry for a sentence today's brief no longer has");
  for (const entry of LEDGER) {
    if (!("home" in entry)) continue;
    const text = homes(entry.home);
    assert.ok(text.includes(entry.says), `${entry.home} says "${entry.says}" (for "${entry.v1}")`);
    if (entry.home === "brief") assert.equal(text.split(entry.says).length - 1, 1, `the brief says "${entry.says}" once`);
  }
  // The gaps still open, listed so none is lost: each is a decision for the lead of this work, not a silent drop.
  assert.deepEqual(LEDGER.flatMap((e) => ("gap" in e ? [e.v1] : [])), []);
});
