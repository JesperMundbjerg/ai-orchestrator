// The pipeline speaks its reader's talk protocol (src/server/pipelines/voice.ts): a session on talk v2 is told the
// office's tools (pipeline_status, pipeline_step, pipeline_run), any other reader `inbox pipeline` exactly as before.
// DESIGN "The pipeline names its reader's tools".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { InboxError } from "../src/server/inbox.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { talking, voiced } from "../src/server/pipelines/voice.ts";
import { INBOX_BIN, inboxCommand } from "../src/shared/pipeline-cli.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git } from "./helpers.ts";

const graph: PipelineGraph = { version: 1, id: "wave", label: "Bounded delivery", entry: "plan", fields: [],
  nodes: [
    { id: "plan", label: "Plan the wave", kind: "step", source: "builtin:work", evidence: ["report"], binding: "run" },
    { id: "build", label: "Crew builds", kind: "step", source: "builtin:work", evidence: ["report"], by: "crew" },
    { id: "test", label: "Tests pass", kind: "step", source: "builtin:check", evidence: ["check"], command: "npm test" },
    { id: "deliver", label: "Hand off", kind: "delivery", delivery: "handoff" }],
  edges: [{ id: "e1", from: "plan", to: "build" }, { id: "e2", from: "build", to: "test" }, { id: "e3", from: "test", to: "deliver" }] };

/** A team with first mate Clara and crew Gal and Ada; `talk` is each one's talk protocol version, changed at will. */
function office(t: TestContext, pipeline: PipelineGraph = graph) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "office-voice-"))); const root = join(dir, "repo");
  mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline }));
  git(root, "add", "."); git(root, "commit", "-qm", "base");
  const db = openDatabase(join(dir, "office.sqlite"));
  const agent = (id: string, name: string, role: "lead" | "member") =>
    ({ id, name, identity: `claude:${root}@${name.toLowerCase()}`, harness: "claude", cwd: root, teamId: "crew", role, paneId: `p-${id}`, status: "idle", helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null }) as unknown as WorldAgent;
  const lead = agent("lead00000001", "Clara", "lead"); const gal = agent("gal000000001", "Gal", "member"); const ada = agent("ada000000001", "Ada", "member");
  const state = { agents: [lead, gal, ada], teams: [{ id: "crew", name: "crew", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }],
    repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('crew', 'crew', 1, 'now')").run();
  for (const a of state.agents) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, ?, ?, 'now')").run(a.id, a.identity, a.name, a.teamId, a.role);
  const talk = new Map<string, 1 | 2>();
  const p = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies"), talkOf: (id) => talk.get(id) ?? 1 });
  // The same office as one that knows no talk versions: what every reader read before.
  const before = new Pipelines(db, () => state, { evidenceDir: join(dir, "copies") });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let n = 0;
  const evidence = (summary: string) => [{ kind: "report" as const, summary, url: `https://example.invalid/${n}` }];
  const fresh = (run: PipelineRun) => p.get(run.id);
  const edit = (run: PipelineRun) => ({ runId: run.id, clientId: `c-${n++}`, expectedRevision: fresh(run).revision });
  const refusal = (fn: () => unknown): InboxError => { try { fn(); } catch (err) { assert.ok(err instanceof InboxError, String(err)); return err; } assert.fail("expected a refusal"); };
  /** A started run with its plan completed, so the crew's build is ready. */
  const planned = () => { const run = p.start(lead, { clientId: `start-${n++}` }); p.done(lead, { ...edit(run), nodeId: "plan", notes: "planned", evidence: evidence("plan") }); return fresh(run); };
  return { p, before, talk, root, lead, gal, ada, evidence, fresh, edit, refusal, planned };
}

/** Whether a text names a command: the office's program, or a command line `inbox` would run. */
const commands = (text: string) => text.includes(INBOX_BIN) || /\binbox (pipeline|say)\b/.test(text);

test("a reader on talk v1 reads what the pipeline said before, byte for byte: its brief, status and refusals name inbox pipeline", (t) => {
  const o = office(t);
  assert.equal(o.p.brief("crew", o.gal.id), o.before.brief("crew", o.gal.id), "no run yet");
  const run = o.planned();
  for (const who of [o.lead, o.gal]) assert.equal(o.p.status(who).text, o.before.status(who).text);
  assert.ok(o.p.status(o.lead).text.includes(`Commands: ${inboxCommand("pipeline start|branch|abandon|assign|done|reopen|report|check|status|gate")}.`));
  assert.ok(o.p.status(o.lead).text.includes(inboxCommand(`pipeline assign ${run.id} build AGENT`)), "the crew step's need");
  const stale = { ...o.edit(run), expectedRevision: 0, nodeId: "build", agentId: o.gal.id };
  assert.equal(o.refusal(() => o.p.assign(o.lead, stale)).message, o.refusal(() => o.before.assign(o.lead, stale)).message);
  assert.equal(o.p.leadBrief("crew", 1), o.before.brief("crew"), "a lead started on v1");
});

test("a reader on talk v2 is told its seat's tools, never a command: a lead's brief adds pipeline_run, a crew member's does not", (t) => {
  const o = office(t);
  o.talk.set(o.lead.id, 2); o.talk.set(o.gal.id, 2);
  assert.match(o.p.brief("crew", o.gal.id), /No run is open: your first mate starts one\./);
  assert.match(o.p.brief("crew", o.lead.id), /Start a bounded wave: pipeline_run start \{base, candidate: HEAD\}/);
  const run = o.planned();
  const lead = o.p.status(o.lead).text; const gal = o.p.status(o.gal).text;
  for (const text of [lead, gal]) assert.ok(!commands(text), text);
  assert.ok(lead.includes("Tools: pipeline_status, pipeline_step (report, done, check), pipeline_run (start, branch, assign, reopen, abandon); the gate runs by itself before a push or a landing."));
  assert.ok(gal.includes("Tools: pipeline_status, pipeline_step (report, done, check); the gate runs by itself"));
  assert.ok(!gal.includes("pipeline_run ("), "crew are not told a tool they do not have");
  assert.match(lead, /reopen one with pipeline_run reopen\./);
  assert.match(gal, /complete it with its evidence: pipeline_step done \(or pipeline_step check with complete for a check\)/);
  assert.ok(lead.includes(`assign a crew member (pipeline_run assign {run: ${run.id}, node: build, agent})`), "the crew step's need, as a tool call");
  assert.ok(lead.includes(`run pipeline_step check {run: ${run.id}, node: test}`), "the check step's need");
  assert.ok(!commands(o.p.leadBrief("crew", 2)) && o.p.leadBrief("crew", 2).includes("pipeline_run (start"), "a lead started on v2, before the office knows it");
});

test("a refusal names the reader's tool, and the same agent moving to v2 reads the new words at once", (t) => {
  const o = office(t);
  const run = o.planned();
  const crewWork = () => o.refusal(() => o.p.done(o.lead, { ...o.edit(run), nodeId: "build", notes: "built it", evidence: o.evidence("built") })).message;
  const stale = () => o.refusal(() => o.p.assign(o.lead, { ...o.edit(run), expectedRevision: 0, nodeId: "build", agentId: o.gal.id })).message;
  assert.ok(crewWork().includes(inboxCommand(`pipeline assign ${run.id} build AGENT`)) && stale().includes(inboxCommand("pipeline status")));
  const v1 = o.p.status(o.lead).text;
  o.talk.set(o.lead.id, 2);
  assert.ok(crewWork().includes(`Hand it to a crew member (pipeline_run assign {run: ${run.id}, node: build, agent}); they report with pipeline_step report {run: ${run.id}, node: build, report_file, notes}`), crewWork());
  assert.match(stale(), /refresh status before editing: pipeline_status$/);
  assert.notEqual(o.p.status(o.lead).text, v1, "nothing shown is kept in the words it was first read in");
  assert.ok(!commands(o.p.status(o.lead).text));
  // The check step: its need and its refusal name the tool that runs its command.
  o.p.assign(o.lead, { ...o.edit(run), nodeId: "build", agentId: o.gal.id });
  o.p.done(o.gal, { ...o.edit(run), nodeId: "build", notes: "built", evidence: o.evidence("built") });
  const check = o.refusal(() => o.p.done(o.lead, { ...o.edit(run), nodeId: "test", notes: "tests pass", evidence: o.evidence("ran it") })).message;
  assert.ok(check.includes(`pipeline_step check {run: ${run.id}, node: test}`) && !commands(check), check);
  // A completed step gone stale says how to re-pin, in the status's run as in its text.
  writeFileSync(join(o.root, "later.txt"), "a later commit"); git(o.root, "add", "."); git(o.root, "commit", "-qm", "later");
  const problems = () => o.p.status(o.lead).run!.steps.flatMap((s) => s.problems ?? []);
  assert.ok(problems().some((p) => p.includes(`refresh the pin: pipeline_run branch {run: ${run.id}, candidate: HEAD, notes}`)), problems().join("\n"));
  o.talk.set(o.lead.id, 1);
  assert.ok(problems().some((p) => p.includes(`refresh the pin: ${inboxCommand(`pipeline branch ${run.id} --candidate HEAD --notes "why"`)}`)), problems().join("\n"));
});

test("a step completed without its evidence is refused naming each missing kind and how to give it: the reader's tool, or the command where no tool takes it", (t) => {
  const shown: PipelineGraph = { ...graph, entry: "show", nodes: [{ id: "show", label: "Show the change", kind: "step", source: "builtin:work", evidence: ["report", "check", "artifact"] }, graph.nodes.at(-1)!],
    edges: [{ id: "e", from: "show", to: "deliver" }] };
  const o = office(t, shown);
  const run = o.p.start(o.lead, { clientId: "start" });
  const missing = () => o.refusal(() => o.p.done(o.lead, { ...o.edit(run), nodeId: "show", notes: "done", evidence: [{ kind: "check", summary: "ran", command: "npm test", exitCode: 0 }] }));
  const picture = `artifact evidence: ${inboxCommand(`pipeline done ${run.id} show --screenshot FILE --notes "result"`)} (or --url URL)`;
  assert.equal(missing().message, `required evidence is missing or stale: Show the change (show) needs report evidence: ${inboxCommand(`pipeline done ${run.id} show --report FILE --notes "result"`)}; ${picture}`);
  assert.equal(missing().code, "pipeline_evidence_required");
  o.talk.set(o.lead.id, 2);
  assert.ok(missing().message.endsWith(`needs report evidence: pipeline_step done {run: ${run.id}, node: show, report_file, notes}; ${picture}`), missing().message);

  // In its lead seat in the office a first mate runs no command: a crew member files it, and its tool completes the step.
  (o.lead as { paneId: string }).paneId = "sdk:1";
  const filed = `to file it with ${inboxCommand(`pipeline report ${run.id} show --screenshot FILE --notes "result"`)} (or --url URL), then complete the step with pipeline_step done {run: ${run.id}, node: show, notes}`;
  assert.ok(missing().message.endsWith(`artifact evidence: your office tools cannot file it, so hand the step to a crew member (pipeline_run assign {run: ${run.id}, node: show, agent}) ${filed}`), missing().message);
  o.p.assign(o.lead, { ...o.edit(run), nodeId: "show", agentId: o.gal.id });
  assert.ok(missing().message.endsWith(`so ask the crew member who has the step (Gal (${o.gal.id}) has it) ${filed}`), missing().message);
  // What it says works: the crew member's report of each kind, endorsed by the first mate's done with none of its own.
  o.p.report(o.gal, { ...o.edit(run), nodeId: "show", notes: "shown", evidence: [{ kind: "artifact", summary: "shown", url: "https://example.invalid/shot" }, { kind: "check", summary: "ran", command: "npm test", exitCode: 0 }, ...o.evidence("report")] });
  assert.equal(o.p.done(o.lead, { ...o.edit(run), nodeId: "show", notes: "done", evidence: [] }).steps.find((s) => s.nodeId === "show")!.state, "done");
});

test("crew work completed with no report tells the first mate who files it, not how to file its own", (t) => {
  const o = office(t);
  const run = o.planned();
  const missing = () => o.refusal(() => o.p.done(o.lead, { ...o.edit(run), nodeId: "build", notes: "done", evidence: [] })).message;
  assert.match(missing(), /Crew builds \(build\) needs report evidence; it is crew work: hand it to a crew member/);
  o.p.assign(o.lead, { ...o.edit(run), nodeId: "build", agentId: o.gal.id });
  assert.match(missing(), /it is crew work: Gal \(gal000000001\) has it$/);
});

test("a refusal that asks the first mate to act is in the first mate's words, whatever the reader's", (t) => {
  const o = office(t);
  const run = o.planned();
  o.p.assign(o.lead, { ...o.edit(run), nodeId: "build", agentId: o.ada.id });
  const taken = () => o.refusal(() => o.p.report(o.gal, { ...o.edit(run), nodeId: "build", notes: "built", evidence: o.evidence("built") })).message;
  assert.ok(taken().includes(`ask your first mate Clara (${o.lead.id}) to reassign it to you: ${inboxCommand(`pipeline assign ${run.id} build ${o.gal.id}`)}`), taken());
  o.talk.set(o.lead.id, 2);
  assert.ok(taken().endsWith(`to reassign it to you: pipeline_run assign {run: ${run.id}, node: build, agent: Gal}`), "Gal is on v1; Clara runs it, on v2");
});

test("the reader's words carry across an await, as a decision re-run in the background while Git is read", async () => {
  assert.equal(talking(), 1, "no reader: today's words");
  assert.equal(await voiced(2, async () => { await new Promise((r) => setTimeout(r, 5)); return talking(); }), 2);
  assert.equal(talking(), 1);
});
