import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { Pipelines } from "../src/server/pipelines/store.ts";
import { TeamNotes } from "../src/server/teamnotes.ts";
import type { PipelineGraph, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, noPresence, tempDir } from "./helpers.ts";

// A crew member's `inbox pipeline report` naming an evidence file that was not there reached the CLI as
// "internal server error" (2026-12-21): realpathSync threw ENOENT out of the store. It is now the caller's
// mistake, refused with the path named, and nothing of the report is kept.

const graph = { version: 1, id: "wave", label: "Wave", entry: "visual", fields: [],
  nodes: [{ id: "visual", label: "Visual check", kind: "step", source: "builtin:work", evidence: ["artifact", "report"], by: "crew" },
    { id: "dev", label: "Deliver", kind: "delivery", delivery: "dev" }],
  edges: [{ id: "e1", from: "visual", to: "dev" }] } as PipelineGraph;

const copyTemplate = gitTemplate("office-evidence-missing", (dir) => {
  const root = join(dir, "lessons"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "lesson.ts"), "export const value = 1;\n");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "lessons", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base"); git(root, "branch", "baseline");
  writeFileSync(join(root, "lesson.ts"), "export const value = 2;\n"); git(root, "commit", "-qam", "wave");
});

function office(t: TestContext) {
  const dir = tempDir(t, "office-evidence-missing"); copyTemplate(dir); const root = join(dir, "lessons");
  const db = openDatabase(join(dir, "office.sqlite"));
  const agent = (id: string, role: "lead" | "member") => ({ id, name: id, identity: id, harness: "manual", cwd: root, teamId: "visual", role, paneId: null, status: "idle",
    helpers: [], taskIds: [], doing: null, waitingOnYou: false, model: null, title: null, project: null, branch: null, sessionName: null, ran: false }) as unknown as WorldAgent;
  const lead = agent("tahir", "lead"); const crew = agent("emre", "member");
  const state = { agents: [lead, crew], teams: [{ id: "visual", name: "visual", purpose: "", standing: true, path: null, branch: null, worktrees: [root], handsTo: null, createdAt: "now" }],
    repositories: [], work: [], messages: [], withFounder: [], herdr: "unavailable" } as unknown as WorldState;
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('visual', 'visual', 1, 'now')").run();
  for (const a of [lead, crew]) db.prepare("INSERT INTO world_agents (id, identity, name, team_id, role, first_seen_at) VALUES (?, ?, ?, 'visual', ?, 'now')").run(a.id, a.identity, a.name, a.role);
  const copies = join(dir, "copies");
  // The office's data folder is hidden, as the real one is: the store finds the teams' notes folders in it by itself.
  const data = join(dir, ".review-inbox"); const was = process.env.INBOX_DATA_DIR; process.env.INBOX_DATA_DIR = data;
  t.after(() => { if (was === undefined) delete process.env.INBOX_DATA_DIR; else process.env.INBOX_DATA_DIR = was; });
  const p = new Pipelines(db, () => state, { evidenceDir: copies });
  let run: PipelineRun = p.start(lead, { clientId: "start", base: "baseline" });
  run = p.assign(lead, { runId: run.id, clientId: "assign", expectedRevision: run.revision, nodeId: "visual", agentId: crew.id });
  const shots = join(dir, "shots"); mkdirSync(shots);
  const kept = join(shots, "report.md"); writeFileSync(kept, "# Visual check\n");
  const files = () => Number(db.prepare("SELECT count(*) AS n FROM pipeline_files").get()!.n);
  const copied = () => existsSync(copies) ? readdirSync(copies).length : 0;
  return { p, run, crew, shots, kept, files, copied, db, data };
}

test("an evidence path that does not exist is refused by name (422) and nothing of the report is kept", t => {
  const { p, run, crew, shots, kept, files, copied } = office(t);
  const missing = join(shots, "screen-7.png");
  for (const done of [false, true]) {
    const input = { runId: run.id, clientId: `missing-${done}`, expectedRevision: run.revision, nodeId: "visual", notes: "checked",
      evidence: [{ kind: "report" as const, summary: "report", path: kept }, { kind: "artifact" as const, summary: "shot", path: missing }] };
    assert.throws(() => done ? p.done(crew, input) : p.report(crew, input), (err: { status?: number; code?: string; message: string }) => {
      assert.equal(err.status, 422); assert.equal(err.code, "pipeline_evidence_missing");
      assert.equal(err.message, `evidence file ${missing} does not exist`);
      return true;
    }, done ? "done" : "report");
  }
  const after = p.get(run.id);
  assert.equal(after.revision, run.revision, "the run is as it was");
  assert.deepEqual(after.steps.find(s => s.nodeId === "visual")!.evidence, [], "no evidence recorded");
  assert.equal(files(), 0, "no evidence file record"); assert.equal(copied(), 0, "the readable file before it was not left copied");
  // A missing folder on the way is the same mistake.
  const input = { runId: run.id, clientId: "folder", expectedRevision: run.revision, nodeId: "visual", notes: "checked", evidence: [{ kind: "report" as const, summary: "report", path: join(kept, "inner.md") }] };
  assert.throws(() => p.report(crew, input), { status: 422, code: "pipeline_evidence_missing" });
  // The same report with the file in place is recorded.
  writeFileSync(missing, "synthetic screenshot\n");
  const ok = p.report(crew, { runId: run.id, clientId: "present", expectedRevision: run.revision, nodeId: "visual", notes: "checked",
    evidence: [{ kind: "report", summary: "report", path: kept }, { kind: "artifact", summary: "shot", path: missing }] });
  assert.equal(ok.steps.find(s => s.nodeId === "visual")!.evidence.length, 2);
  assert.equal(files(), 2); assert.equal(copied(), 2);
});

test("an evidence file that cannot be read is refused by name (422) and nothing is kept", { skip: process.getuid?.() === 0 ? "root reads any file" : false }, t => {
  const { p, run, crew, kept, files, copied } = office(t);
  chmodSync(kept, 0o000);
  const input = { runId: run.id, clientId: "unreadable", expectedRevision: run.revision, nodeId: "visual", notes: "checked", evidence: [{ kind: "report" as const, summary: "report", path: kept }] };
  assert.throws(() => p.report(crew, input), (err: { status?: number; code?: string; message: string }) => {
    assert.equal(err.status, 422); assert.equal(err.code, "pipeline_evidence_unreadable");
    assert.ok(err.message.startsWith(`evidence file ${kept} cannot be read`), err.message);
    return true;
  });
  assert.equal(p.get(run.id).revision, run.revision); assert.equal(files(), 0); assert.equal(copied(), 0);
});

test("status names the evidence kinds a step needs and those it holds, so a report missing its screenshots reads as missing", t => {
  const { p, run, crew, shots, kept } = office(t);
  const line = () => p.status(crew, run.id).text.split("\n").find(l => l.startsWith("visual: "))!;
  assert.match(line(), /needs artifact, report; holds nothing \(no artifact or report yet\)/);
  let r = p.report(crew, { runId: run.id, clientId: "only-report", expectedRevision: run.revision, nodeId: "visual", notes: "checked", evidence: [{ kind: "report", summary: "report", path: kept }] });
  assert.match(line(), /^visual: reported .*; needs artifact, report; holds report \(no artifact yet\)/);
  const shot = join(shots, "screen.png"); writeFileSync(shot, "synthetic screenshot\n");
  r = p.report(crew, { runId: run.id, clientId: "shot", expectedRevision: r.revision, nodeId: "visual", notes: "checked", evidence: [{ kind: "artifact", summary: "shot", path: shot }] });
  assert.match(line(), /; needs artifact, report; holds report, artifact(?! \(no)/);
  p.done(crew, { runId: run.id, clientId: "done", expectedRevision: r.revision, nodeId: "visual", notes: "checked", evidence: [] });
  assert.match(line(), /^visual: done .*; needs artifact, report; holds report, artifact/);
});

test("a note in the run's own team's folder is evidence though it lies under the hidden data folder; nothing else hidden is, and a refusal says why", t => {
  const { p, run, crew, shots, kept, files, copied, db, data } = office(t);
  db.prepare("INSERT INTO teams (id, name, standing, created_at) VALUES ('other', 'Other team', 1, 'now')").run();
  const notes = new TeamNotes(db, data); const mine = notes.folder("visual")!; const theirs = notes.folder("other")!;
  mkdirSync(join(mine, "job"), { recursive: true }); mkdirSync(join(mine, ".private")); mkdirSync(theirs, { recursive: true }); mkdirSync(join(data, "files"));
  const put = (...at: string[]) => { const path = join(...at); writeFileSync(path, "# Plan\n"); return path; };
  const plan = put(mine, "job", "plan.md"); const other = put(theirs, "plan.md");
  symlinkSync(theirs, join(mine, "out")); symlinkSync(other, join(mine, "link.md")); linkSync(other, join(mine, "hard.md"));
  symlinkSync(mine, join(shots, "way-in"));
  const large = put(shots, "large.log"); truncateSync(large, 20 * 1024 * 1024 + 1);
  const own = /under \.review-inbox, and of hidden folders only the team's own notes folder counts/;
  const refused: [string, ...RegExp[]][] = [
    [other, own, /not in it/], [put(data, "files", "x.md"), own, /not in it/], [put(data, "x.md"), own, /not in it/],
    [put(mine, "log.txt"), own, /ends in \.md/], [put(mine, ".hidden.md"), own, /hidden file/], [put(mine, ".private", "x.md"), own, /hidden file/],
    [join(mine, "out", "plan.md"), own, /out is a link/], [join(mine, "hard.md"), own, /not an ordinary file/], [`${mine}/job/../job/plan.md`, own, /with \.\./],
    [join(shots, "way-in", "job", "plan.md"), own, /not in it/], [join(mine, "link.md"), /it is a link/],
    [join(mine, "job"), /not a regular file/], [large, /larger than 20 MB/], [put(shots, "run.sh"), /type is not one of \.md/], [put(shots, ".env.md"), /under \.env\.md/],
  ];
  const input = (path: string, clientId: string) => ({ runId: run.id, clientId, expectedRevision: run.revision, nodeId: "visual", notes: "checked", evidence: [{ kind: "report" as const, summary: "plan", path }] });
  for (const [path, ...why] of refused) assert.throws(() => p.report(crew, input(path, path)), (err: { status?: number; code?: string; message: string }) => {
    assert.deepEqual([err.status, err.code], [422, "pipeline_evidence_file"], path);
    assert.ok(err.message.startsWith(`${path} is not taken as evidence: `), err.message);
    for (const w of why) assert.match(err.message, w);
    return true;
  }, path);
  assert.deepEqual([files(), copied()], [0, 0], "nothing refused was copied");
  const ok = p.report(crew, input(plan, "plan"));
  assert.equal(ok.steps.find(s => s.nodeId === "visual")!.evidence[0]!.path, plan);
  assert.deepEqual([files(), copied()], [1, 1], "the note is copied as any evidence is");
  assert.equal(p.report(crew, { ...input(kept, "kept"), expectedRevision: ok.revision }).revision > ok.revision, true, "a file in an open folder as before");
  // What goes to the founder already took it: there only the file's own name may not be hidden.
  const inbox = new Inbox(db, join(data, "files"), noPresence);
  const item = inbox.submit({ session: { harness: "manual", sessionId: "s", cwd: shots }, item: { type: "decide", title: "Which plan?", body: "Pick one.", evidence: [{ path: plan }] } } as never);
  assert.ok(item);
});
