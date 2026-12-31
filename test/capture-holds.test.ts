// What each hold of the capture lease cost and made, kept for good, and the page comments it was for: those its agent had
// marked working when the place was given. DESIGN "What a capture cost and made is kept per hold".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Leases } from "../src/server/leases.ts";
import { leaseSchemas } from "../src/server/leases-protocol.ts";
import { captureKind } from "../src/server/metrics/captures.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { PipelineTelemetry } from "../src/server/pipelines/telemetry.ts";
import { madeArgs } from "../src/cli/lease.ts";
import { captureMade } from "../src/shared/leases.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { tempDir } from "./helpers.ts";

const MIN = 60_000;
const START = Date.parse("2026-12-01T10:00:00Z");

/** Two teams in no repository (a fix is fixed at once), page comments and the capture lease, on one clock. */
function setup(t: TestContext) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const agent = (id: string, teamId: string) => ({ id, name: id, teamId, role: "member", cwd: "/repo", paneId: `p-${id}`, status: "idle" });
  const agents = [agent("Ada", "t1"), agent("Bo", "t1"), agent("Cy", "t2")];
  const teams = ["t1", "t2"].map((id) => ({ id, name: id, path: null, worktrees: [] }));
  const state = { teams, agents } as unknown as WorldState;
  let clock = START;
  const now = () => new Date(clock);
  const comments = new PageComments(db, {
    state: () => state,
    instruct: () => ({ id: "m1" }) as Message,
    message: () => ({ id: "m1", deliveries: [{ state: "delivered", agentId: "Ada" }] }) as unknown as Message,
    resolve: (s) => agents.find((a) => a.id === s.sessionId) as never,
  }, join(tempDir(t, "capture-holds"), "page-comments.json"), now, { landingPollMs: 0 });
  const telemetry = new PipelineTelemetry(db, now, { keep: 2 });
  const leases = new Leases(db, { state: () => state, notify: () => {}, presence: () => true, telemetry, repository: () => ({ common: "/", root: "/", top: "/" }) }, now);
  const place = { resource: "capture" as const, path: "/" };
  const who = (id: string) => agents.find((a) => a.id === id) as never;
  return {
    db, comments, leases, telemetry, place, who,
    at: (min: number) => { clock = START + min * MIN; },
    file: () => { const id = comments.enqueue("t1", { text: "The label is wrong.", page: { url: "http://localhost:5173/orbits" } }).id; comments.sync(); return id; },
    mark: (id: string, by: string) => comments.setStatus(id, { status: "working", session: { harness: "claude", sessionId: by } as never }),
    take: (id: string, reason?: string) => leases.acquire(who(id), { ...place, reason }),
    report: (id: string, made?: unknown) => leases.report(who(id), { ...place, made }),
    done: (id: string, made?: unknown) => leases.release(who(id), { ...place, made }),
    holds: () => db.prepare("SELECT agent_id, team_id, kind, wait_ms / 60000.0 AS waited, held_ms / 60000.0 AS held, pictures, frames, render_seconds AS render FROM capture_holds ORDER BY granted_at").all().map((r) => Object.values(r)),
    ties: () => db.prepare("SELECT h.agent_id, k.comment_id, k.round FROM capture_hold_comments k JOIN capture_holds h ON h.id = k.hold_id ORDER BY h.granted_at, k.comment_id").all().map((r) => Object.values(r)),
  };
}

test("a hold keeps its wait, its time and what its reports and release said, added up, after the telemetry is pruned", (t) => {
  const s = setup(t);
  s.take("Bo"); s.take("Ada", "visual-probe /take orbits (ada)");
  s.at(6); s.done("Bo");
  const before = s.leases.status(s.who("Ada"), s.place).holder;
  s.at(8); s.report("Ada", { frames: 300, renderSeconds: 20 }); s.report("Ada", { pictures: 1, renderSeconds: 1.5 });
  assert.deepEqual(s.leases.status(s.who("Ada"), s.place).holder, before, "a report changes nothing of the hold");
  s.at(15); s.done("Ada", { pictures: 3 });
  s.telemetry.flush();
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'pipeline.telemetry.lease'").get()!.n, 2, "the notes themselves are pruned");
  assert.deepEqual(s.holds(), [["Bo", "t1", null, 0, 6, null, null, null], ["Ada", "t1", "film", 6, 9, 4, 300, 21.5]]);
});

test("a hold that expired or was taken back without a word of what it made says nothing, not 0", (t) => {
  const s = setup(t);
  s.take("Ada"); s.at(31); s.leases.sweep();
  s.take("Bo"); s.report("Bo", { pictures: 2 }); s.at(62); s.leases.sweep();
  assert.deepEqual(s.holds().map((h) => h.slice(4)), [[31, null, null, null], [31, 2, null, null]]);
});

test("a hold is for every comment its agent had marked working then, in the round it was in, and for no other", (t) => {
  const s = setup(t);
  const [a, b, bos, unmarked, taken] = [s.file(), s.file(), s.file(), s.file(), s.file()].map(String) as [string, string, string, string, string];
  s.mark(a, "Ada"); s.mark(b, "Ada"); s.mark(bos, "Bo"); s.mark(taken, "Ada"); s.mark(taken, "Bo");
  s.take("Ada"); s.mark(unmarked, "Ada"); s.at(1); s.done("Ada");
  assert.deepEqual(s.ties(), [a, b].sort().map((id) => ["Ada", id, 1]), "not one marked later, nor one another agent took over");
  s.comments.setStatus(b, { status: "fixed", note: "Moved it" }); s.comments.setStatus(unmarked, { status: "declined", note: "Wanted so" });
  s.comments.setStatus(a, { status: "fixed", note: "Moved it" }); s.comments.verify(a, { verdict: "still-wrong", note: "Still overlaps." });
  s.at(2); s.take("Ada"); s.at(3); s.done("Ada");
  assert.equal(s.ties().length, 2, "sent back and not marked again: nobody's yet");
  s.mark(a, "Ada");
  s.at(4); s.take("Ada"); s.at(5); s.done("Ada");
  s.db.prepare("UPDATE page_comments SET landing_commit = 'abc' WHERE id = ?").run(a);
  s.at(6); s.take("Ada"); s.at(7); s.done("Ada");
  s.at(8); s.take("Cy"); s.at(9); s.done("Cy");
  assert.deepEqual(s.ties().slice(2), [["Ada", a, 2]], "not one whose fix waits to land");
  assert.deepEqual(s.holds().at(-1)!.slice(0, 2), ["Cy", "t2"], "one for no comment stays its agent's and team's");
});

test("a report needs a hold of the capture lease, and harms nothing without one", (t) => {
  const s = setup(t);
  assert.throws(() => s.report("Ada", { pictures: 1 }), /only the holder can report on .*capture lease, and nobody holds it/);
  assert.throws(() => s.leases.report(s.who("Ada"), { ...s.place, resource: "land" }), /only a hold of the capture lease/);
  s.take("Bo"); s.take("Ada");
  assert.throws(() => s.report("Ada", { pictures: 1 }), /only the holder can report on/);
  assert.equal(s.leases.status(s.who("Ada"), s.place).you.state, "queued");
  assert.equal(s.holds()[0]![5], null);
});

test("a wrong value is left out and a failing record is lost, and the lease goes on the same", (t) => {
  assert.deepEqual(captureMade({ pictures: "many", frames: -1, renderSeconds: 3.5 }), { made: { renderSeconds: 3.5 }, dropped: ["pictures", "frames"] });
  const session = { harness: "claude", sessionId: "s", cwd: "/" };
  for (const made of [7, [], "x", null, { pictures: 1.5 }]) {
    assert.deepEqual(captureMade(made).made, {});
    assert.doesNotThrow(() => leaseSchemas.release.parse({ session, resource: "capture", made }));
  }
  const s = setup(t);
  s.take("Ada"); s.at(2);
  assert.equal(s.done("Ada", { pictures: {} }).holder, null);
  s.db.exec("DROP TABLE capture_hold_comments; DROP TABLE capture_holds");
  const errors = t.mock.method(console, "error", () => {});
  assert.equal(s.take("Ada").you.state, "held");
  assert.equal(s.report("Ada", { pictures: 1 }).you.state, "held");
  assert.equal(s.done("Ada", { pictures: 1 }).holder, null);
  assert.equal(errors.mock.callCount(), 3);
});

test("the command takes the numbers out before it reads the rest, so a wrong one never stops it", () => {
  const lines: string[] = [];
  const read = (...argv: string[]) => madeArgs(argv, (l) => lines.push(l));
  assert.deepEqual(read("release", "capture", "--pictures", "4", "--frames=0", "--render-seconds", "38.5", "--json"), { rest: ["release", "capture", "--json"], made: { pictures: 4, frames: 0, renderSeconds: 38.5 } });
  assert.deepEqual(lines, []);
  assert.deepEqual(read("release", "capture", "--pictures", "--frames", "many", "--render-seconds"), { rest: ["release", "capture"], made: undefined });
  assert.equal(lines.length, 3);
  assert.deepEqual(read("acquire", "capture", "--reason", "--pictures", "x"), { rest: ["acquire", "capture", "--reason", "--pictures", "x"], made: undefined });
});

test("the kind of job is the first word of the capture tool's reason, and nothing else is guessed", () => {
  assert.deepEqual(["visual-probe /probe /en/ecg (einstein)", "visual-probe /filmstrip x", "visual-probe /motion-check /en", "visual-probe /take isotope", "visual-probe /memory-check x", "a film of /take", null].map(captureKind),
    ["still", "strip", "motion check", "film", null, null, null]);
});

test("a release goes through on an office from before these numbers", async (t) => {
  const bodies: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      bodies.push(body);
      res.statusCode = "made" in body ? 400 : 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify("made" in body ? { error: "made: is not a field of this request", code: "invalid_request", details: [{ path: "made", message: "is not a field of this request" }] } : { you: { state: "none", position: null, leaseId: null }, text: "Free." }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const child = spawn(process.execPath, ["bin/inbox", "lease", "release", "capture", "--harness", "claude", "--session", "s1", "--pictures", "4"], { env: { ...process.env, INBOX_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }, stdio: "ignore" });
  assert.equal(await new Promise((done) => child.on("close", done)), 0);
  assert.deepEqual(bodies.map((b) => b.made), [{ pictures: 4 }, undefined]);
});
