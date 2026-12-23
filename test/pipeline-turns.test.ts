// The office says whose turn it is in a run (the founder's "Do both", 22 Dec 2026: about 15% of all messages were agents
// handing a turn on). DESIGN "The office says whose turn it is".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox } from "../src/server/inbox.ts";
import { validateGraph } from "../src/server/pipelines/model.ts";
import { World, type AgentSource, type LiveAgent } from "../src/server/world.ts";
import type { PipelineNode, PipelineRun } from "../src/shared/pipeline.ts";
import type { WorldAgent } from "../src/shared/types.ts";
import { git, gitTemplate, noPresence, tempDir } from "./helpers.ts";

const step = (id: string, label: string, more: Partial<PipelineNode> = {}): PipelineNode => ({ id, label, kind: "step", source: "builtin:work", evidence: ["report"], ...more });
const graph = validateGraph({
  version: 1, id: "turns", label: "Turns", entry: "build", fields: [],
  nodes: [step("build", "Build", { by: "crew" }), step("review", "Review", { by: "crew" }), step("words", "Words review", { by: "crew" }), step("verify", "Verify"), { id: "dev", label: "Deliver to dev", kind: "delivery", delivery: "dev" }],
  edges: [["build", "review"], ["build", "words"], ["review", "verify"], ["words", "verify"], ["verify", "dev"]].map(([from, to]) => ({ id: `${from}-${to}`, from: from!, to: to! })),
});
const copyTemplate = gitTemplate("pipeline-turns", (dir) => {
  const root = join(dir, "repo"); mkdirSync(root); git(root, "init", "-q", "-b", "dev");
  writeFileSync(join(root, "orchestrator.json"), JSON.stringify({ project: "test", integrationBranch: "dev", pipeline: graph }));
  git(root, "add", "."); git(root, "commit", "-qm", "base"); git(root, "checkout", "-q", "-b", "wave");
  writeFileSync(join(root, "a.ts"), "1\n"); git(root, "add", "."); git(root, "commit", "-qm", "wave");
});

/** First mate Clara, with Gal building and Ada reviewing. Everyone works, so what the office says stays queued until `free`. */
async function office(t: TestContext) {
  const dir = tempDir(t, "pipeline-turns"); copyTemplate(dir); const root = join(dir, "repo");
  const db = openDatabase(join(dir, "office.sqlite")); t.after(() => db.close());
  const live = ["clara", "gal", "ada"].map((name): LiveAgent => ({ paneId: `w1:${name}`, harness: "claude", sessionId: name, name, cwd: root, status: "working", title: null }));
  const typed: { to: string; text: string }[] = [];
  const open = () => {
    const inbox = new Inbox(db, join(dir, "inbox"), noPresence);
    return new World(db, { available: () => true, live: () => live, prompt: async (pane: string, text: string) => { typed.push({ to: pane.slice(3), text }); }, notify: async () => {} } as unknown as AgentSource, () => inbox.state());
  };
  let world = open();
  const seat = (name: string): WorldAgent => world.state().agents.find((a) => a.paneId === `w1:${name}`)!;
  const team = await world.createTeam({ name: "crew", standing: true });
  for (const name of ["clara", "gal", "ada"]) world.updateAgent(seat(name).id, { teamId: team.id, role: name === "clara" ? "lead" : "member" });
  let n = 0;
  const edit = (run: PipelineRun) => ({ runId: run.id, clientId: `c-${++n}`, expectedRevision: world.pipelines.get(run.id).revision });
  const o = {
    db, root, typed, seat, world: () => world, restart: () => { world = open(); },
    start: () => world.pipelines.start(seat("clara"), { clientId: `s-${++n}`, base: "dev" }),
    assign: (run: PipelineRun, nodeId: string, to: string) => world.pipelines.assign(seat("clara"), { ...edit(run), nodeId, agentId: seat(to).id }),
    done: (run: PipelineRun, nodeId: string, by: string) => world.pipelines.done(seat(by), { ...edit(run), nodeId, notes: `${nodeId} done`, evidence: [{ kind: "report", summary: nodeId, url: `https://example.invalid/${++n}` }] }),
    reopen: (run: PipelineRun, nodeId: string, notes: string) => world.pipelines.reopen(seat("clara"), { ...edit(run), nodeId, notes }),
    repin: (run: PipelineRun) => world.pipelines.branch(seat("clara"), { ...edit(run), selections: {}, rationale: "a fix", candidate: "HEAD" }),
    /** What the office has said of turns: who, and the first words. */
    said: () => (db.prepare("SELECT m.text, d.agent_id, d.state FROM messages m JOIN message_deliveries d ON d.message_id = m.id WHERE m.from_office = 1 ORDER BY m.rowid").all() as { text: string; agent_id: string; state: string }[])
      .filter((m) => /Your turn|nobody has it|Ready to land/.test(m.text)).map((m) => `${["clara", "gal", "ada"].find((name) => seat(name).id === m.agent_id)}: ${m.text.split(" run ")[0]}`),
    async free(name: string) { live.find((l) => l.name === name)!.status = "idle"; await world.react(); live.find((l) => l.name === name)!.status = "working"; await world.react(); },
  };
  return o;
}

test("a step that opens tells whoever has it, once, also over a restart; the first mate hears once that the run is ready to land", async (t) => {
  const o = await office(t);
  const run = o.start();
  assert.deepEqual(o.said(), [], "the first mate started it");
  o.assign(run, "build", "gal");
  assert.deepEqual(o.said(), ["gal: Your turn: Build (build) is open in"]);
  o.assign(run, "review", "ada"); o.assign(run, "words", "gal");
  assert.equal(o.said().length, 1, "steps that still wait say nothing");
  await o.free("gal");
  assert.match(o.typed.at(-1)!.text, new RegExp(`Your turn: Build \\(build\\) is open in run ${run.id} \\(candidate [0-9a-f]{10}, round 1\\)\\. .*pipeline status ${run.id}`));
  o.done(run, "build", "gal");
  assert.deepEqual(o.said().slice(1), ["ada: Your turn: Review (review) is open in"], "Gal opened the words review itself");
  o.restart();
  o.done(run, "words", "gal");
  assert.equal(o.said().length, 2, "the review was said already");
  await o.free("ada"); o.restart();
  o.done(run, "review", "ada");
  assert.deepEqual(o.said().slice(2), ["clara: Your turn: Verify (verify) is open in"], "a step nobody else need take is the first mate's");
  await o.free("clara");
  o.done(run, "verify", "clara");
  assert.equal(o.said().length, 3, "it closed the last step itself");

  o.reopen(run, "words", "one word is wrong");
  o.done(run, "words", "gal");
  assert.equal(o.said().at(-1), "clara: Ready to land: every step before the landing is done in");
  assert.equal(o.said().filter((s) => s.includes("Ready to land")).length, 1);
});

test("a step that closes, changes hands or goes with its run before the message is typed says nothing; reopening says why", async (t) => {
  const o = await office(t);
  const run = o.start();
  o.assign(run, "build", "gal");
  o.assign(run, "build", "ada");
  assert.deepEqual(o.said(), ["ada: Your turn: Build (build) is open in"], "Gal's is taken back");
  o.done(run, "build", "ada");
  assert.deepEqual(o.said(), ["clara: Review (review) is open in", "clara: Words review (words) is open in"], "nobody has these, which is for the first mate to know");
  assert.match(String(o.db.prepare("SELECT text FROM messages WHERE text LIKE '%nobody has it%'").get()!.text), new RegExp(`and nobody has it: .*pipeline assign ${run.id} review AGENT`));
  o.assign(run, "review", "ada"); o.assign(run, "words", "ada");
  assert.deepEqual(o.said(), ["ada: Your turn: Review (review) is open in", "ada: Your turn: Words review (words) is open in"]);
  o.done(run, "review", "ada");
  await o.free("ada");
  assert.ok(!o.typed.at(-1)!.text.includes("Your turn: Review"), "closed before it was typed");
  o.reopen(run, "review", "the empty list is not covered");
  assert.match(String(o.db.prepare("SELECT text FROM messages WHERE text LIKE '%reopened it%'").get()!.text), /^Your turn: Review \(review\) is open in run .* reopened it: the empty list is not covered /);
  o.world().pipelines.abandon(o.seat("clara"), { runId: run.id, clientId: "gone", notes: "not needed" });
  assert.deepEqual(o.said(), ["ada: Your turn: Words review (words) is open in"], "only what was typed stays");
});

test("a new round tells whoever must do a step again, not someone who had not begun; an edit in the checkout alone says nothing", async (t) => {
  const o = await office(t);
  const run = o.start();
  o.assign(run, "review", "ada"); o.assign(run, "words", "gal"); o.assign(run, "build", "gal"); o.done(run, "build", "gal");
  await o.free("ada");
  o.done(run, "review", "ada");
  const before = o.said().length;
  writeFileSync(join(o.root, "a.ts"), "loose\n");
  o.assign(run, "verify", "gal");
  assert.equal(o.said().length, before, "the pin does not match for a moment, and nothing opened");
  git(o.root, "commit", "-qam", "fix");
  o.repin(run);
  assert.deepEqual(o.said().slice(before), ["gal: Your turn: Build (build) is open in"], "the build is owed again, and the rest waits for it");
  o.done(run, "build", "gal");
  assert.equal(o.said().filter((s) => s === "ada: Your turn: Review (review) is open in").length, 2, "Ada reviews the new round");
});

test("whom an open run waits for is known for exactly its commit and checkout, and nobody once it is over", async (t) => {
  const o = await office(t);
  const run = o.start(); const team = run.teamId, head = run.candidate.head;
  const waits = (top = o.root, at = head) => o.world().pipelines.waitsFor(team, top, at)?.map((id) => ["clara", "gal", "ada"].find((name) => o.seat(name).id === id)).sort() ?? null;
  assert.deepEqual(waits(), ["clara"], "a step nobody has is the first mate's");
  o.assign(run, "review", "ada"); o.assign(run, "words", "gal"); o.assign(run, "build", "gal");
  assert.deepEqual(waits(), ["gal"]);
  o.restart(); o.done(run, "build", "gal"); o.done(run, "words", "gal");
  assert.deepEqual(waits(), ["ada"]);
  assert.deepEqual(waits(o.root, "0".repeat(40)), null, "another commit");
  assert.deepEqual(waits(`${o.root}-other`), null, "another checkout");
  o.world().pipelines.abandon(o.seat("clara"), { runId: run.id, clientId: "gone", notes: "not needed" });
  assert.deepEqual(waits(), null);
});

test("a run that was open before the office said this is not news; talk v2 is given its tool's name", async (t) => {
  const o = await office(t);
  const run = o.start(); o.assign(run, "build", "gal"); await o.free("gal");
  const stored = JSON.parse(String(o.db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(run.id)!.snapshot)); delete stored.told;
  o.db.prepare("UPDATE pipeline_runs SET snapshot = ? WHERE id = ?").run(JSON.stringify(stored), run.id);
  o.world().messages.setTalk(o.seat("ada"), 2);
  o.assign(run, "review", "ada");
  assert.equal(o.said().length, 1, "Gal was at it already");
  o.assign(run, "words", "gal"); o.done(run, "build", "gal");
  assert.ok(String(o.db.prepare("SELECT text FROM messages WHERE text LIKE '%Review (review)%'").get()!.text).endsWith(`pipeline_status {run: ${run.id}}`));
});
