import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/server/db.ts";
import { COLLECT_MS, GONE_MS, Leases, type LeaseOffice } from "../src/server/leases.ts";
import { leaseSchemas } from "../src/server/leases-protocol.ts";
import { leaseAlone, migrateCaptureLeases, migrateLeaseCapacity } from "../src/server/schema/migrations.ts";
import { PipelineTelemetry } from "../src/server/pipelines/telemetry.ts";
import { LEASE_KINDS, leaseLine } from "../src/shared/leases.ts";
import { LEASE_HELP } from "../src/cli/lease.ts";
import type { Team, WorldAgent } from "../src/shared/types.ts";
import { git, waitFor } from "./helpers.ts";

const GRANTED = "Capture lease granted: go ahead; release with inbox lease release capture";

/** Two repositories: A with a linked worktree (a Mission Control lane), and B. */
function repos() {
  const dir = mkdtempSync(join(tmpdir(), "lease-test-"));
  const make = (name: string) => {
    const root = join(dir, name);
    execFileSync("git", ["init", "-q", root]);
    git(root, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
    return root;
  };
  const a = make("fysiklab");
  const lane = join(dir, "fysiklab-lane");
  git(a, "worktree", "add", "-q", "-b", "lane", lane);
  return { dir, a, lane, b: make("other") };
}

function office(paths: ReturnType<typeof repos>) {
  const agent = (id: string, name: string, cwd: string, teamId: string | null, role: "lead" | "member" = "member") =>
    ({ id, name, cwd, teamId, role, paneId: `p-${id}`, status: "idle" }) as unknown as WorldAgent;
  const agents = [
    agent("jens", "Jens", paths.lane, "mc", "lead"),
    agent("ada", "Ada", paths.a, "mc"),
    agent("bo", "Bo", paths.lane, "mc"),
    agent("cy", "Cy", paths.a, "mc"),
    agent("dee", "Dee", paths.b, "other"),
  ];
  const teams = [
    { id: "mc", name: "Mission Control", purpose: "", handsTo: null, path: null, branch: null, standing: true, worktrees: [paths.lane], createdAt: "" },
    { id: "other", name: "Other", purpose: "", handsTo: null, path: paths.b, branch: null, standing: false, worktrees: [], createdAt: "" },
  ] as Team[];
  const notices: Array<{ to: string; text: string }> = [];
  const notes: Array<{ runId: string | null; teamId: string | null; detail: Record<string, unknown> }> = [];
  const o = {
    agents, teams, notices, notes, presence: (_agentId: string): boolean => true,
    state: () => ({ agents: o.agents, teams: o.teams }),
    notify: (to: string, text: string) => { notices.push({ to, text }); },
    telemetry: { note: (_kind: "lease", runId: string | null, teamId: string | null, detail: Record<string, unknown>) => { notes.push({ runId, teamId, detail }); } } as LeaseOffice["telemetry"],
  };
  const port: LeaseOffice = { state: () => o.state(), notify: (a, t) => o.notify(a, t), presence: (a) => o.presence(a), get telemetry() { return o.telemetry; } };
  return { o, port, who: (id: string) => o.agents.find((a) => a.id === id)! };
}

function setup(file = ":memory:") {
  const paths = repos();
  const db = openDatabase(file === ":memory:" ? file : join(paths.dir, file));
  let t = Date.parse("2026-10-04T10:00:00Z");
  const clock = { now: () => new Date(t), advance: (ms: number) => { t += ms; } };
  const { o, port, who } = office(paths);
  const leases = new Leases(db, port, clock.now);
  const capture = { resource: "capture" as const };
  const done = () => { try { db.close(); } catch { /* closed */ } rmSync(paths.dir, { recursive: true, force: true }); };
  return { paths, db, clock, o, port, who, leases, capture, done };
}

test("the lease passes on in FIFO order, and each next holder is told it is theirs", () => {
  const s = setup();
  try {
    assert.equal(s.leases.acquire(s.who("ada"), s.capture).you.state, "held");
    const bo = s.leases.acquire(s.who("bo"), { ...s.capture, reason: "take captures" });
    assert.deepEqual(bo.you, { state: "queued", position: 1, leaseId: bo.you.leaseId });
    assert.equal(s.leases.acquire(s.who("cy"), s.capture).you.position, 2);
    assert.match(bo.text, /Ada holds fysiklab's capture lease.*You are #1 in line/);
    assert.equal(s.o.notices.length, 0, "an immediate grant needs no notice");

    s.clock.advance(5 * 60_000);
    const after = s.leases.release(s.who("ada"), s.capture);
    assert.equal(after.holder?.name, "Bo");
    assert.equal(after.holder?.leaseId, bo.you.leaseId, "the queue entry's id becomes the lease id");
    assert.deepEqual(after.queue.map((w) => [w.name, w.position]), [["Cy", 1]]);
    assert.equal(s.o.notices.length, 1);
    assert.equal(s.o.notices[0]!.to, "bo");
    assert.ok(s.o.notices[0]!.text.startsWith(GRANTED));

    s.leases.release(s.who("bo"), s.capture);
    assert.deepEqual(s.o.notices.map((n) => n.to), ["bo", "cy"]);
    const grants = s.o.notes.filter((n) => n.detail.action === "grant");
    assert.deepEqual(grants.map((g) => g.detail.holder), ["Ada", "Bo", "Cy"]);
    assert.equal(grants[1]!.detail.waitMs, 5 * 60_000, "waitMs runs from queue join to grant");
    assert.deepEqual(s.o.notes.map((n) => n.detail.action), ["grant", "join", "join", "release", "grant", "release", "grant"]);
    assert.equal(s.leases.release(s.who("cy"), s.capture).holder, null);
  } finally { s.done(); }
});

test("participants lists the holder and everyone waiting, and nobody once they release or leave", () => {
  const s = setup();
  try {
    assert.deepEqual(s.leases.participants(), []);
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    assert.deepEqual(s.leases.participants().map((p) => p.agentId), ["ada", "bo"]);
    s.leases.leave(s.who("bo"), s.capture);
    assert.deepEqual(s.leases.participants().map((p) => p.agentId), ["ada"]);
    s.leases.release(s.who("ada"), s.capture);
    assert.deepEqual(s.leases.participants(), []);
  } finally {
    s.done();
  }
});

test("acquiring again while holding, or queuing twice, changes nothing", () => {
  const s = setup();
  try {
    const first = s.leases.acquire(s.who("ada"), s.capture);
    const again = s.leases.acquire(s.who("ada"), s.capture);
    assert.equal(again.you.state, "held");
    assert.equal(again.holder?.leaseId, first.holder?.leaseId);
    assert.equal(again.holder?.since, first.holder?.since);
    const queued = s.leases.acquire(s.who("bo"), s.capture);
    const twice = s.leases.acquire(s.who("bo"), s.capture);
    assert.deepEqual(twice.you, queued.you);
    assert.equal(twice.queue.length, 1);
    assert.equal(s.o.notes.length, 2, "one grant and one join, nothing for the repeats");
  } finally { s.done(); }
});

test("acquiring again with a new reason updates a holder's or waiter's reason and nothing else", () => {
  const s = setup();
  try {
    const first = s.leases.acquire(s.who("ada"), { ...s.capture, reason: "visual-probe queue" });
    const queued = s.leases.acquire(s.who("bo"), { ...s.capture, reason: "first words" });
    s.clock.advance(60_000);
    const notes = s.o.notes.length;

    const same = s.leases.acquire(s.who("ada"), { ...s.capture, reason: "visual-probe queue" });
    const bare = s.leases.acquire(s.who("ada"), s.capture);
    const blank = s.leases.acquire(s.who("ada"), { ...s.capture, reason: "   " });
    for (const r of [same, bare, blank]) assert.equal(r.holder?.reason, "visual-probe queue");
    assert.equal(s.o.notes.length, notes, "the same reason, none or a blank one records nothing");

    const held = s.leases.acquire(s.who("ada"), { ...s.capture, reason: "  checking the lab pages  " });
    assert.equal(held.holder?.reason, "checking the lab pages");
    assert.equal(held.holder?.leaseId, first.holder?.leaseId);
    assert.equal(held.holder?.since, first.holder?.since);
    assert.equal(held.holder?.expiresAt, first.holder?.expiresAt, "a new reason is not a renewal");
    assert.equal(held.you.state, "held");

    const waiting = s.leases.acquire(s.who("bo"), { ...s.capture, reason: "second words" });
    assert.equal(waiting.queue[0]?.reason, "second words");
    assert.equal(waiting.queue[0]?.leaseId, queued.you.leaseId);
    assert.equal(waiting.queue[0]?.since, queued.queue[0]?.since);
    assert.deepEqual(waiting.you, queued.you);
    assert.equal(s.leases.acquire(s.who("bo"), s.capture).queue[0]?.reason, "second words");

    const status = s.leases.status(s.who("cy"), s.capture);
    assert.equal(status.holder?.reason, "checking the lab pages");
    assert.equal(status.queue[0]?.reason, "second words");
    assert.deepEqual(s.o.notes.slice(notes).map((n) => [n.detail.action, n.detail.holder, n.detail.purpose, n.detail.replaced]),
      [["reason", "Ada", "checking the lab pages", "visual-probe queue"], ["reason", "Bo", "second words", "first words"]]);

    s.leases.release(s.who("ada"), s.capture);
    assert.equal(s.leases.status(s.who("cy"), s.capture).holder?.reason, "second words", "the waiter keeps its new reason when it is granted");
  } finally { s.done(); }
});

test("release --if-reason-prefix releases only a hold whose reason starts with it, in one step, and grants the next waiter", () => {
  const s = setup();
  try {
    s.leases.acquire(s.who("ada"), { ...s.capture, reason: "visual-probe dev server" });
    s.leases.acquire(s.who("bo"), s.capture);
    s.o.notices.length = 0;
    const notes = s.o.notes.length;

    const kept = s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "Visual-probe " });
    assert.equal(kept.released, false, "case-sensitive");
    assert.match(kept.text, /^Nothing released: your hold's reason "visual-probe dev server" does not start with "Visual-probe "\.$/);
    assert.equal(kept.you.state, "held");
    assert.equal(s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "visual-probe  " }).released, false, "the prefix is used exactly as given, not trimmed");
    assert.equal(s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "dev server" }).released, false, "a prefix, not a substring");
    assert.equal(s.leases.status(s.who("cy"), s.capture).holder?.name, "Ada");
    assert.equal(s.o.notes.length, notes, "a skipped release notes nothing");
    assert.equal(s.o.notices.length, 0, "and tells nobody");

    const done = s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "visual-probe " });
    assert.equal(done.released, true);
    assert.equal(done.you.state, "none");
    assert.equal(done.holder?.name, "Bo", "the next in line is granted as with any release");
    assert.deepEqual(s.o.notices.map((n) => n.to), ["bo"]);
    assert.match(s.o.notices[0]!.text, new RegExp(GRANTED));
    assert.deepEqual(s.o.notes.slice(notes).map((n) => [n.detail.action, n.detail.holder]), [["release", "Ada"], ["grant", "Bo"]]);
  } finally { s.done(); }
});

test("release --if-reason-prefix with no hold, or a hold without a reason, is a no-op and never an error; a queued caller keeps its place", () => {
  const s = setup();
  try {
    const free = s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "visual-probe " });
    assert.equal(free.released, false);
    assert.match(free.text, /^Nothing released: you hold nothing on fysiklab's capture lease\.$/);
    assert.equal(free.you.state, "none");

    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), { ...s.capture, reason: "visual-probe x" });
    const bare = s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "visual-probe " });
    assert.equal(bare.released, false);
    assert.match(bare.text, /your hold's reason is empty/);
    const waiting = s.leases.release(s.who("bo"), { ...s.capture, ifReasonPrefix: "visual-probe " });
    assert.equal(waiting.released, false, "a waiter holds nothing");
    assert.deepEqual(waiting.you, { state: "queued", position: 1, leaseId: waiting.you.leaseId });
    assert.equal(s.leases.status(s.who("cy"), s.capture).holder?.name, "Ada");

    s.clock.advance(31 * 60_000);
    assert.equal(s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "x" }).released, false, "an expired hold is already gone");
    assert.throws(() => s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "" }), (err: Error & { status?: number }) => err.status === 400);
  } finally { s.done(); }
});

test("release without the flag is as before: no `released` field, and not holding is still a 403", () => {
  const s = setup();
  try {
    s.leases.acquire(s.who("ada"), { ...s.capture, reason: "visual-probe x" });
    assert.throws(() => s.leases.release(s.who("bo"), s.capture), (err: Error & { status?: number; code?: string }) => err.status === 403 && err.code === "lease_not_holder");
    const done = s.leases.release(s.who("ada"), s.capture);
    assert.equal("released" in done, false);
    assert.equal(done.holder, null);
    assert.throws(() => s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: undefined }), (err: Error & { code?: string }) => err.code === "lease_not_holder", "an absent prefix is no flag");
    assert.equal(s.leases.release(s.who("ada"), { ...s.capture, ifReasonPrefix: "visual-probe " }).released, false, "while the flag makes the same call a no-op");
  } finally { s.done(); }
});

test("the release request decodes the prefix exactly as given and refuses an empty one", () => {
  const session = { harness: "claude", sessionId: "s" };
  assert.deepEqual(leaseSchemas.release.parse({ session, resource: "capture", ifReasonPrefix: "visual-probe " }), { session, resource: "capture", ifReasonPrefix: "visual-probe " });
  assert.deepEqual(leaseSchemas.release.parse({ session, resource: "capture", ifReasonPrefix: " " }), { session, resource: "capture", ifReasonPrefix: " " });
  assert.throws(() => leaseSchemas.release.parse({ session, resource: "capture", ifReasonPrefix: "" }), /ifReasonPrefix.*must not be empty/);
  assert.throws(() => leaseSchemas.release.parse({ session, resource: "capture", ifReasonPrefix: 3 }), /ifReasonPrefix/);
  assert.throws(() => leaseSchemas.leave.parse({ session, resource: "capture", ifReasonPrefix: "x" }), /ifReasonPrefix/);
});

test("inbox lease release --if-reason-prefix sends the prefix and exits 0 on a no-op; an empty one is refused before any request", async () => {
  const bodies: unknown[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ released: false, you: { state: "none", position: null, leaseId: null }, text: "Nothing released: you hold nothing on fysiklab's capture lease." }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  const run = (...args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const child = spawn(process.execPath, ["bin/inbox", "lease", "release", "capture", "--harness", "claude", "--session", "s1", ...args], { env: { ...process.env, INBOX_URL: `http://127.0.0.1:${port}` } });
    let out = "", err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    child.on("close", (code) => done({ code, out, err }));
  });
  try {
    const noop = await run("--if-reason-prefix", "visual-probe ");
    assert.equal(noop.code, 0, noop.err);
    assert.match(noop.out, /^Nothing released: you hold nothing/);
    assert.equal((bodies[0] as { ifReasonPrefix?: string }).ifReasonPrefix, "visual-probe ");
    const plain = await run();
    assert.equal(plain.code, 0, plain.err);
    assert.equal("ifReasonPrefix" in (bodies[1] as object), false);
    const empty = await run("--if-reason-prefix", "");
    assert.notEqual(empty.code, 0);
    assert.match(empty.err, /non-empty/);
    assert.equal(bodies.length, 2, "the empty prefix never reached the office");
  } finally { server.close(); }
});

test("only the holder can release or renew; a waiter leaves the queue instead", () => {
  const s = setup();
  try {
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    for (const act of ["release", "renew"] as const) {
      assert.throws(() => s.leases[act](s.who("bo"), s.capture), (err: Error & { status?: number; code?: string }) => {
        assert.equal(err.status, 403);
        assert.equal(err.code, "lease_not_holder");
        assert.match(err.message, /Ada holds it; you are #1 in line/);
        return true;
      });
    }
    assert.throws(() => s.leases.release(s.who("cy"), s.capture), /only the holder/);
    assert.equal(s.leases.status(s.who("cy"), s.capture).holder?.name, "Ada", "a refused release changes nothing");
    assert.equal(s.leases.leave(s.who("bo"), s.capture).queue.length, 0);
    assert.equal(s.o.notes.at(-1)!.detail.action, "leave");
  } finally { s.done(); }
});

test("an expired hold tells the holder and the project's lead and goes to the next in line; renew extends it", () => {
  const s = setup();
  try {
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    s.clock.advance(25 * 60_000);
    const renewed = s.leases.renew(s.who("ada"), s.capture);
    assert.equal(renewed.holder?.expiresAt, "2026-10-04T10:55:00.000Z");
    s.clock.advance(29 * 60_000);
    s.leases.sweep();
    assert.equal(s.leases.status(s.who("jens"), s.capture).holder?.name, "Ada", "not yet expired");
    s.clock.advance(2 * 60_000);
    s.leases.sweep();
    const now = s.leases.status(s.who("jens"), s.capture);
    assert.equal(now.holder?.name, "Bo");
    const to = (id: string) => s.o.notices.filter((n) => n.to === id).map((n) => n.text);
    assert.match(to("ada").join(), /expired after 56 min .*passed to Bo/);
    assert.match(to("jens").join(), /Ada's hold on fysiklab expired/);
    assert.ok(to("bo")[0]!.startsWith(GRANTED));
    assert.ok(s.o.notes.some((n) => n.detail.action === "expire" && n.detail.holder === "Ada"));
  } finally { s.done(); }
});

test("a holder or waiter whose pane is gone for good loses its place; a brief absence or herdr outage does not", () => {
  const s = setup();
  try {
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("cy"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    s.o.agents = s.o.agents.filter((a) => a.id !== "ada" && a.id !== "cy");
    s.leases.sweep();
    s.clock.advance(GONE_MS - 1000);
    s.leases.sweep();
    assert.equal(s.leases.status(s.who("bo"), s.capture).holder?.name, "Ada", "within the grace period");
    s.o.presence = () => false;
    s.clock.advance(10 * 60_000);
    s.leases.sweep();
    assert.equal(s.leases.status(s.who("bo"), s.capture).holder?.name, "Ada", "herdr down: nobody can be judged gone");
    s.o.presence = () => true;
    s.leases.sweep();
    s.clock.advance(GONE_MS);
    s.leases.sweep();
    const now = s.leases.status(s.who("bo"), s.capture);
    assert.equal(now.holder?.name, "Bo");
    assert.equal(now.queue.length, 0, "the gone waiter's entry is removed");
    assert.ok(s.o.notes.some((n) => n.detail.action === "release" && n.detail.reason === "gone" && n.detail.holder === "Ada"));
    assert.ok(s.o.notes.some((n) => n.detail.action === "leave" && n.detail.reason === "gone" && n.detail.holder === "Cy"));
  } finally { s.done(); }
});

test("only the project's lead can revoke; holder and queue are told and the next is granted", () => {
  const s = setup();
  try {
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    s.leases.acquire(s.who("cy"), s.capture);
    for (const id of ["bo", "ada", "dee"]) {
      assert.throws(() => s.leases.revoke(s.who(id), { ...s.capture, path: s.paths.a, reason: "stuck" }), (err: Error & { code?: string }) => err.code === "lease_lead_required" && /only Jens/.test(err.message));
    }
    assert.throws(() => s.leases.limit(s.who("ada"), { ...s.capture, minutes: 60 }), /only Jens/);
    const after = s.leases.revoke(s.who("jens"), { ...s.capture, reason: "hung capture" });
    assert.equal(after.holder?.name, "Bo");
    const to = (id: string) => s.o.notices.filter((n) => n.to === id).map((n) => n.text).join("\n");
    assert.match(to("ada"), /Jens revoked your capture lease on fysiklab: hung capture/);
    assert.ok(to("bo").startsWith(GRANTED));
    assert.match(to("cy"), /Jens revoked Ada's capture lease .*Bo has it now; you are #1 in line/);
    assert.ok(s.o.notes.some((n) => n.detail.action === "revoke" && n.detail.reason === "hung capture" && n.detail.by === "Jens"));
    assert.equal(s.leases.limit(s.who("jens"), { ...s.capture, minutes: 45 }).holdMinutes, 45);
  } finally { s.done(); }
});

test("--run must name an existing run of the caller's own team, and is recorded with the lease", () => {
  const s = setup();
  try {
    for (const [id, name] of [["mc", "Mission Control"], ["other", "Other"]] as const) s.db.prepare("INSERT INTO teams (id, name, created_at) VALUES (?, ?, 'now')").run(id, name);
    for (const [run, team] of [["run-mc", "mc"], ["run-other", "other"]] as const) s.db.prepare("INSERT INTO pipeline_runs (id, team_id, ledger_team_id, snapshot, created_at) VALUES (?, ?, ?, ?, 'now')").run(run, team, team, JSON.stringify({ teamId: team }));
    assert.throws(() => s.leases.acquire(s.who("ada"), { ...s.capture, run: "run-missing" }), (err: Error & { status?: number }) => err.status === 404);
    assert.throws(() => s.leases.acquire(s.who("ada"), { ...s.capture, run: "run-other" }), (err: Error & { status?: number; code?: string }) => err.status === 403 && err.code === "lease_run_other_team");
    assert.equal(s.leases.status(s.who("ada"), s.capture).holder, null, "a refused acquire takes nothing");
    const held = s.leases.acquire(s.who("ada"), { ...s.capture, run: "run-mc" });
    assert.equal(held.holder?.runId, "run-mc");
    assert.deepEqual([s.o.notes[0]!.runId, s.o.notes[0]!.teamId], ["run-mc", "mc"]);
  } finally { s.done(); }
});

test("an office restart keeps the holder and the queue", () => {
  const s = setup("inbox.sqlite");
  try {
    s.leases.acquire(s.who("ada"), { ...s.capture, reason: "probe" });
    s.leases.acquire(s.who("bo"), s.capture);
    s.leases.acquire(s.who("cy"), s.capture);
    const before = s.leases.status(s.who("jens"), s.capture);
    s.db.close();
    const db = openDatabase(join(s.paths.dir, "inbox.sqlite"));
    try {
      const reopened = new Leases(db, s.port, s.clock.now);
      const after = reopened.status(s.who("jens"), s.capture);
      assert.deepEqual(after.holder, before.holder);
      assert.deepEqual(after.queue, before.queue);
      assert.equal(reopened.release(s.who("ada"), s.capture).holder?.name, "Bo");
    } finally { db.close(); }
  } finally { s.done(); }
});

test("a throwing telemetry write leaves every lease result unchanged", () => {
  const s = setup();
  try {
    s.o.telemetry = { note: () => { throw new Error("telemetry down"); } };
    assert.equal(s.leases.acquire(s.who("ada"), s.capture).you.state, "held");
    assert.equal(s.leases.acquire(s.who("bo"), s.capture).you.position, 1);
    const after = s.leases.release(s.who("ada"), s.capture);
    assert.equal(after.holder?.name, "Bo");
    assert.ok(s.o.notices[0]!.text.startsWith(GRANTED), "the hand-off notice still goes out");
  } finally { s.done(); }
});

test("lease events land in the pipeline lease telemetry with lease id, holder and wait", () => {
  const s = setup();
  try {
    const telemetry = new PipelineTelemetry(s.db, s.clock.now);
    s.o.telemetry = telemetry;
    s.leases.acquire(s.who("ada"), s.capture);
    const bo = s.leases.acquire(s.who("bo"), s.capture);
    s.clock.advance(7 * 60_000);
    s.leases.release(s.who("ada"), s.capture);
    telemetry.flush();
    const events = telemetry.read({ kind: "lease" }).events.reverse();
    assert.deepEqual(events.map((e) => [e.detail.action, e.detail.holder]), [["grant", "Ada"], ["join", "Bo"], ["release", "Ada"], ["grant", "Bo"]]);
    const grant = events.at(-1)!;
    assert.equal(grant.detail.lease, bo.you.leaseId);
    assert.equal(grant.detail.waitMs, 7 * 60_000);
    assert.equal(grant.detail.source, "office");
  } finally { s.done(); }
});

test("every checkout of one repository shares a lease, and another repository has its own", () => {
  const s = setup();
  try {
    const ada = s.leases.acquire(s.who("ada"), s.capture);
    const bo = s.leases.acquire(s.who("bo"), s.capture);
    assert.equal(bo.you.state, "queued", "the lane worktree waits on the main checkout's holder");
    assert.equal(bo.repo, ada.repo);
    const viaPath = s.leases.status(s.who("dee"), { ...s.capture, path: s.paths.lane });
    assert.equal(viaPath.holder?.name, "Ada", "--repo names the repository from any of its checkouts");
    const dee = s.leases.acquire(s.who("dee"), s.capture);
    assert.equal(dee.you.state, "held");
    assert.notEqual(dee.repo, ada.repo);
    assert.equal(leaseLine(s.leases.forTeam("mc")), "Capture: Ada · 1 waiting");
    assert.equal(leaseLine(s.leases.forTeam("other")), "Capture: Dee");
  } finally { s.done(); }
});

test("lease requests are strictly decoded", () => {
  const session = { harness: "claude", sessionId: "s" };
  assert.deepEqual(leaseSchemas.acquire.parse({ session, resource: "capture", run: "r1" }), { session, resource: "capture", run: "r1" });
  assert.throws(() => leaseSchemas.acquire.parse({ session, resource: "port" }), /resource/);
  assert.throws(() => leaseSchemas.release.parse({ session, resource: "capture", run: "r1" }), /run/);
  assert.throws(() => leaseSchemas.revoke.parse({ session, resource: "capture" }), /reason/);
});

// Capacity: how many agents may hold one lease at once.

test("capacity defaults to 1: one holder, the rest queue, and nothing in the answer changes shape", () => {
  const s = setup();
  try {
    const first = s.leases.acquire(s.who("ada"), s.capture);
    assert.equal(first.capacity, 1);
    assert.deepEqual(first.holders.map((h) => h.name), ["Ada"]);
    assert.equal(first.holder?.name, "Ada");
    assert.equal(s.leases.acquire(s.who("bo"), s.capture).you.state, "queued");
    assert.doesNotMatch(first.text, /slots|capacity/);
    assert.equal(leaseLine(s.leases.status(s.who("ada"), s.capture)), "Capture: Ada · 1 waiting");
  } finally { s.done(); }
});

test("capacity 2 grants two holders and queues the third; each release or expiry grants the next waiter", () => {
  const s = setup();
  try {
    assert.equal(s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 2 }).capacity, 2);
    assert.equal(s.leases.acquire(s.who("ada"), s.capture).you.state, "held");
    const bo = s.leases.acquire(s.who("bo"), s.capture);
    assert.equal(bo.you.state, "held", "a free slot is granted at once");
    assert.deepEqual(bo.holders.map((h) => h.name), ["Ada", "Bo"]);
    assert.notEqual(bo.holders[0]!.leaseId, bo.holders[1]!.leaseId);
    assert.match(bo.text, /You hold fysiklab's capture lease.*\(2 of 2 slots in use\)/);
    const cy = s.leases.acquire(s.who("cy"), s.capture);
    assert.deepEqual(cy.you, { state: "queued", position: 1, leaseId: cy.you.leaseId });
    assert.match(cy.text, /Ada .* Bo .* hold fysiklab's capture lease \(2 of 2 slots in use\)\. You are #1 in line/);
    assert.equal(leaseLine(cy), "Capture: Ada, Bo · 2 of 2 slots · 1 waiting");
    assert.equal(s.o.notices.length, 0);

    // Releasing one frees one slot: the waiter gets it, told with the slot count; the other holder is untouched.
    s.clock.advance(10 * 60_000);
    const afterRelease = s.leases.release(s.who("ada"), s.capture);
    assert.deepEqual(afterRelease.holders.map((h) => h.name), ["Bo", "Cy"]);
    assert.equal(afterRelease.queue.length, 0);
    assert.equal(afterRelease.holders[0]!.leaseId, bo.you.leaseId);
    assert.equal(afterRelease.holders[1]!.leaseId, cy.you.leaseId);
    assert.equal(s.o.notices.length, 1);
    assert.equal(s.o.notices[0]!.to, "cy");
    assert.ok(s.o.notices[0]!.text.startsWith(GRANTED));
    assert.match(s.o.notices[0]!.text, /\(2 of 2 slots in use\)/);
    assert.throws(() => s.leases.release(s.who("ada"), s.capture), /only the holder.*Bo and Cy hold it/);

    // Expiry is per holder: Bo (granted first) runs out while Cy (granted 10 min later) does not; Jens, queued, takes Bo's slot.
    s.leases.acquire(s.who("jens"), s.capture);
    s.clock.advance(21 * 60_000);
    s.leases.renew(s.who("cy"), s.capture);
    const expired = s.leases.status(s.who("jens"), s.capture);
    assert.deepEqual(expired.holders.map((h) => h.name), ["Cy", "Jens"], "Bo's hold ended at 30 min and Jens took the slot");
    assert.ok(s.o.notices.some((n) => n.to === "bo" && /expired after 31 min.*it passed to Jens/.test(n.text)));
    assert.ok(s.o.notices.some((n) => n.to === "jens" && n.text.startsWith(GRANTED)));
    assert.deepEqual(s.o.notes.filter((n) => n.detail.action === "expire").map((n) => n.detail.holder), ["Bo"]);
  } finally { s.done(); }
});

test("renew and release act on the caller's own hold only", () => {
  const s = setup();
  try {
    s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 2 });
    s.leases.acquire(s.who("ada"), s.capture);
    s.clock.advance(10 * 60_000);
    const bo = s.leases.acquire(s.who("bo"), s.capture);
    const adaExpires = bo.holders[0]!.expiresAt;
    s.clock.advance(5 * 60_000);
    const renewed = s.leases.renew(s.who("bo"), s.capture);
    assert.equal(renewed.holders[0]!.expiresAt, adaExpires, "Ada's expiry is not Bo's to move");
    assert.ok(renewed.holders[1]!.expiresAt > bo.holders[1]!.expiresAt);
    assert.throws(() => s.leases.renew(s.who("cy"), s.capture), /only the holder/);
    s.leases.release(s.who("bo"), s.capture);
    assert.deepEqual(s.leases.status(s.who("ada"), s.capture).holders.map((h) => h.name), ["Ada"]);
    assert.throws(() => s.leases.leave(s.who("ada"), s.capture), /you hold the capture lease/);
  } finally { s.done(); }
});

test("raising the capacity grants waiters at once, in queue order, and tells them", () => {
  const s = setup();
  try {
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    s.leases.acquire(s.who("cy"), s.capture);
    s.leases.acquire(s.who("dee"), { ...s.capture, path: s.paths.b });
    assert.equal(s.o.notices.length, 0);
    const raised = s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 2 });
    assert.deepEqual(raised.holders.map((h) => h.name), ["Ada", "Bo"]);
    assert.deepEqual(raised.queue.map((w) => w.name), ["Cy"]);
    assert.deepEqual(s.o.notices.map((n) => n.to), ["bo"]);
    s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 5 });
    assert.deepEqual(s.o.notices.map((n) => n.to), ["bo", "cy"]);
    assert.deepEqual(s.leases.status(s.who("ada"), s.capture).holders.map((h) => h.name), ["Ada", "Bo", "Cy"]);
    assert.equal(s.leases.status(s.who("dee"), { ...s.capture, path: s.paths.b }).capacity, 1, "another repository keeps its own capacity");
  } finally { s.done(); }
});

test("lowering the capacity never revokes a holder; it only stops granting until the holders are below it", () => {
  const s = setup();
  try {
    s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 3 });
    for (const id of ["ada", "bo", "cy"]) s.leases.acquire(s.who(id), s.capture);
    const lowered = s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 1 });
    assert.equal(lowered.capacity, 1);
    assert.deepEqual(lowered.holders.map((h) => h.name), ["Ada", "Bo", "Cy"], "all three keep their holds");
    assert.equal(s.leases.acquire(s.who("jens"), s.capture).you.state, "queued");
    s.leases.release(s.who("ada"), s.capture);
    s.leases.release(s.who("bo"), s.capture);
    assert.equal(s.leases.status(s.who("jens"), s.capture).you.state, "queued", "one holder is still at the new capacity");
    assert.equal(s.o.notices.length, 0);
    s.leases.release(s.who("cy"), s.capture);
    assert.deepEqual(s.leases.status(s.who("jens"), s.capture).holders.map((h) => h.name), ["Jens"]);
    assert.equal(s.o.notices.length, 1);
    assert.equal(s.o.notices[0]!.to, "jens");
  } finally { s.done(); }
});

test("only the lead sets the capacity, within 1–10; revoking among several holders names one", () => {
  const s = setup();
  try {
    assert.throws(() => s.leases.setCapacity(s.who("ada"), { ...s.capture, capacity: 2 }), /only Jens/);
    for (const capacity of [0, 11, 1.5]) assert.throws(() => s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity }), /capacity is 1–10/);
    s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 2 });
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    s.leases.acquire(s.who("cy"), s.capture);
    assert.throws(() => s.leases.revoke(s.who("jens"), { ...s.capture, reason: "cpu" }), /name the one to revoke with --holder/);
    assert.throws(() => s.leases.revoke(s.who("jens"), { ...s.capture, reason: "cpu", holder: "Cy" }), /Cy does not hold/);
    const after = s.leases.revoke(s.who("jens"), { ...s.capture, reason: "cpu", holder: "bo" });
    assert.deepEqual(after.holders.map((h) => h.name), ["Ada", "Cy"], "the named holder lost it and the waiter took the slot");
    assert.ok(s.o.notices.some((n) => n.to === "bo" && /revoked your capture lease/.test(n.text)));
  } finally { s.done(); }
});

const MIN = 60_000;
/** Capacity 3, Ada and Bo hold, Cy is first in line to have it alone and Jens waits behind; `text` is the latest notice to someone. */
function draining(file?: string) {
  const s = setup(file);
  s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 3 });
  s.leases.acquire(s.who("ada"), s.capture);
  s.leases.acquire(s.who("bo"), s.capture);
  const cy = s.leases.acquire(s.who("cy"), { ...s.capture, alone: true, reason: "frame rate" });
  const jens = s.leases.acquire(s.who("jens"), s.capture);
  const names = () => s.leases.status(s.who("ada"), s.capture).holders.map((h) => h.name);
  const text = (id: string) => s.o.notices.filter((n) => n.to === id).at(-1)?.text ?? "";
  return { ...s, cy, jens, names, text };
}

test("a hold alone waits for every place to empty, keeps those behind it out meanwhile, and lets them all in after", () => {
  const s = draining();
  try {
    assert.deepEqual([s.cy.you.state, s.jens.you.state], ["queued", "queued"], "a place is free, and neither gets it");
    assert.equal(leaseLine(s.jens), "Capture: Ada, Bo · 2 of 3 slots · emptying for Cy, alone · 2 waiting");
    assert.match(s.jens.text, /1\. Cy, alone, 2\. Jens\. Nobody else is let in until Cy has had it alone, or gives way at 10:30 UTC/);
    s.leases.release(s.who("ada"), s.capture);
    assert.deepEqual(s.names(), ["Bo"]);
    s.leases.renew(s.who("bo"), s.capture);
    s.leases.release(s.who("bo"), s.capture);
    assert.deepEqual(s.names(), ["Cy"]);
    assert.match(s.text("cy"), /yours alone .* yours for 10 min until 10:10 UTC.*while nobody waits/);
    const held = s.leases.acquire(s.who("ada"), s.capture);
    assert.equal(held.you.state, "queued", "nobody beside it, though two places are empty");
    assert.equal(leaseLine(held), "Capture: Cy · alone · 2 waiting");
    s.leases.release(s.who("cy"), s.capture);
    assert.deepEqual(s.names(), ["Jens", "Ada"]);
  } finally { s.done(); }
});

test("a hold alone lasts 10 minutes, and is renewed only while nobody waits", () => {
  const s = setup();
  try {
    s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 3 });
    const mine = s.leases.acquire(s.who("cy"), { ...s.capture, alone: true });
    assert.deepEqual([mine.you.state, mine.holder?.expiresAt], ["held", "2026-10-04T10:10:00.000Z"]);
    s.clock.advance(5 * MIN);
    assert.equal(s.leases.renew(s.who("cy"), s.capture).holder?.expiresAt, "2026-10-04T10:15:00.000Z");
    s.leases.acquire(s.who("ada"), s.capture);
    assert.throws(() => s.leases.renew(s.who("cy"), s.capture), (e: Error & { code?: string }) => e.code === "lease_alone_waited" && /yours until 10:15 UTC/.test(e.message));
    s.clock.advance(10 * MIN);
    s.leases.sweep();
    assert.deepEqual(s.leases.status(s.who("jens"), s.capture).holders.map((h) => h.name), ["Ada"], "it ended, and the line moved on");
    s.leases.release(s.who("ada"), s.capture);
    s.leases.limit(s.who("jens"), { ...s.capture, minutes: 4 });
    assert.equal(s.leases.acquire(s.who("cy"), { ...s.capture, alone: true }).holder?.expiresAt, "2026-10-04T10:19:00.000Z", "never longer than the lead's own limit");
  } finally { s.done(); }
});

test("when the places have not emptied 30 minutes after it came first in line, the hold alone gives way and the holders keep theirs", () => {
  const s = draining();
  try {
    s.clock.advance(20 * MIN);
    for (const id of ["ada", "bo"]) s.leases.renew(s.who(id), s.capture);
    s.leases.release(s.who("bo"), s.capture);
    s.clock.advance(10 * MIN - 1);
    s.leases.sweep();
    assert.deepEqual(s.names(), ["Ada"]);
    s.clock.advance(1);
    s.leases.sweep();
    assert.deepEqual(s.names(), ["Ada", "Jens"], "the film goes on, and those behind are let in at once");
    assert.match(s.text("cy"), /You left the line .* after 30 min Ada still held it.*ask again later/);
    assert.equal(s.leases.status(s.who("cy"), s.capture).you.state, "none");
    assert.ok(s.o.notes.some((n) => n.detail.action === "leave" && n.detail.reason === "gave way" && n.detail.alone === true));
  } finally { s.done(); }
});

test("its 30 minutes count from when it is first in line, and two of them take their turns", () => {
  const s = setup();
  try {
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    s.leases.acquire(s.who("cy"), { ...s.capture, alone: true });
    const last = s.leases.acquire(s.who("jens"), { ...s.capture, alone: true });
    assert.equal(last.draining, undefined, "an ordinary one is first");
    s.clock.advance(25 * MIN);
    assert.equal(s.leases.release(s.who("ada"), s.capture).draining?.until, "2026-10-04T10:55:00.000Z");
    s.clock.advance(29 * MIN);
    s.leases.release(s.who("bo"), s.capture);
    const now = s.leases.status(s.who("jens"), s.capture);
    assert.deepEqual([now.holders.map((h) => h.name), now.draining], [["Cy"], { name: "Jens", until: "2026-10-04T11:24:00.000Z" }]);
  } finally { s.done(); }
});

test("a --wait whose place for a hold alone gave way ends, and does not join the line again", () => {
  const s = draining();
  try {
    const again = s.cy.you.leaseId!;
    const ask = () => s.leases.acquire(s.who("cy"), { ...s.capture, alone: true, reason: "frame rate", again });
    assert.equal(ask().you.position, 1);
    s.clock.advance(20 * MIN);
    for (const id of ["ada", "bo"]) s.leases.renew(s.who(id), s.capture);
    s.clock.advance(10 * MIN);
    assert.throws(ask, (e: Error & { code?: string }) => e.code === "lease_place_gone");
    s.leases.sweep();
    assert.throws(ask, /no longer in line; ask again later/);
    assert.equal(s.leases.status(s.who("cy"), s.capture).you.state, "none");
    assert.equal(s.leases.acquire(s.who("cy"), { ...s.capture, alone: true }).you.state, "queued", "a new request is a new place, at the back");
  } finally { s.done(); }
});

test("changing the capacity lets nobody in beside a hold alone or past one that waits, and counts once it is over", () => {
  const s = draining();
  try {
    const set = (capacity: number) => s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity });
    set(5);
    assert.deepEqual(s.names(), ["Ada", "Bo"]);
    set(1);
    s.leases.release(s.who("ada"), s.capture);
    s.leases.revoke(s.who("jens"), { ...s.capture, reason: "stuck" });
    assert.deepEqual(s.names(), ["Cy"]);
    s.leases.acquire(s.who("ada"), s.capture);
    set(4);
    assert.deepEqual(s.names(), ["Cy"]);
    set(1);
    s.leases.release(s.who("cy"), s.capture);
    assert.deepEqual(s.names(), ["Jens"], "one, as it is now");
  } finally { s.done(); }
});

test("a hold alone that leaves the line, or whose agent is gone, lets those behind it in at once", () => {
  for (const gone of [false, true]) {
    const s = draining();
    try {
      if (gone) {
        s.who("cy").paneId = null;
        s.leases.sweep();
        s.clock.advance(GONE_MS);
        s.leases.sweep();
      } else s.leases.leave(s.who("cy"), s.capture);
      assert.deepEqual(s.names(), ["Ada", "Bo", "Jens"]);
    } finally { s.done(); }
  }
});

test("who has or waits for one place is refused all of them, its dev server's plain request keeps the hold alone, and land is never held alone", () => {
  const s = draining();
  try {
    const alone = (id: string) => () => s.leases.acquire(s.who(id), { ...s.capture, alone: true });
    assert.throws(alone("ada"), /you hold one place .* release it/);
    assert.throws(alone("jens"), /you are in line for one place .* leave/);
    assert.throws(() => s.leases.acquire(s.who("dee"), { resource: "land", alone: true }), /only the capture lease/);
    for (const id of ["ada", "bo"]) s.leases.release(s.who(id), s.capture);
    const own = s.leases.acquire(s.who("cy"), s.capture);
    assert.deepEqual([own.you.leaseId, own.holder?.alone], [s.cy.you.leaseId, true]);
  } finally { s.done(); }
});

test("an office restart keeps a hold alone in line, and since when it was first", () => {
  const s = draining("inbox.sqlite");
  try {
    s.db.close();
    s.clock.advance(12 * MIN);
    const db = openDatabase(join(s.paths.dir, "inbox.sqlite"));
    try {
      const leases = new Leases(db, s.port, s.clock.now);
      assert.deepEqual(leases.status(s.who("ada"), s.capture).draining, { name: "Cy", until: "2026-10-04T10:30:00.000Z" });
      for (const id of ["ada", "bo"]) leases.release(s.who(id), s.capture);
      assert.equal(leases.status(s.who("ada"), s.capture).holder?.alone, true);
    } finally { db.close(); }
  } finally { s.done(); }
});

test("a lead of another repository sets, limits and revokes nothing here, though it names this one", () => {
  const s = setup();
  try {
    Object.assign(s.who("dee"), { role: "lead" });
    Object.assign(s.o.teams.find((t) => t.id === "other")!, { standing: true });
    s.leases.setCapacity(s.who("dee"), { ...s.capture, capacity: 2 });
    s.leases.acquire(s.who("ada"), s.capture);
    const here = { ...s.capture, path: s.paths.a };
    for (const set of [
      () => s.leases.setCapacity(s.who("dee"), { ...here, capacity: 3 }),
      () => s.leases.limit(s.who("dee"), { ...here, minutes: 5 }),
      () => s.leases.revoke(s.who("dee"), { ...here, reason: "mine now" }),
    ]) assert.throws(set, (err: Error & { code?: string }) => err.code === "lease_lead_required" && /only Jens, the lead for fysiklab/.test(err.message));
    const now = s.leases.status(s.who("jens"), here);
    assert.deepEqual([now.capacity, now.holders.map((h) => h.name)], [1, ["Ada"]]);
  } finally { s.done(); }
});

test("an office restart keeps every holder and the capacity", () => {
  const s = setup("inbox.sqlite");
  try {
    s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 2 });
    s.leases.acquire(s.who("ada"), s.capture);
    s.leases.acquire(s.who("bo"), s.capture);
    s.leases.acquire(s.who("cy"), s.capture);
    const before = s.leases.status(s.who("jens"), s.capture);
    s.db.close();
    const db = openDatabase(join(s.paths.dir, "inbox.sqlite"));
    try {
      const after = new Leases(db, s.port, s.clock.now).status(s.who("jens"), s.capture);
      assert.equal(after.capacity, 2);
      assert.deepEqual(after.holders, before.holders);
      assert.deepEqual(after.queue, before.queue);
    } finally { db.close(); }
  } finally { s.done(); }
});

test("the capacity migration carries a current holder over, defaults to 1, and runs twice harmlessly", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateCaptureLeases(db);
    db.exec(`INSERT INTO capture_leases (repo, resource, root, hold_ms, lease_id, holder_id, holder_name, run_id, reason, queued_at, granted_at, expires_at)
      VALUES ('/r/.git', 'capture', '/r', 600000, 'cl_1', 'ada', 'Ada', 'run-1', 'probe', '2026-10-04T09:59:00.000Z', '2026-10-04T10:00:00.000Z', '2026-10-04T10:10:00.000Z');
      INSERT INTO capture_leases (repo, resource, root) VALUES ('/s/.git', 'capture', '/s')`);
    migrateLeaseCapacity(db);
    migrateLeaseCapacity(db);
    const rows = db.prepare("SELECT repo, capacity, hold_ms FROM capture_leases ORDER BY repo").all().map((r) => ({ ...r }));
    assert.deepEqual(rows, [{ repo: "/r/.git", capacity: 1, hold_ms: 600000 }, { repo: "/s/.git", capacity: 1, hold_ms: null }]);
    const holders = db.prepare("SELECT repo, lease_id, agent_id, agent_name, run_id, reason, queued_at, granted_at, expires_at FROM capture_lease_holders").all().map((r) => ({ ...r }));
    assert.deepEqual(holders, [{ repo: "/r/.git", lease_id: "cl_1", agent_id: "ada", agent_name: "Ada", run_id: "run-1", reason: "probe",
      queued_at: "2026-10-04T09:59:00.000Z", granted_at: "2026-10-04T10:00:00.000Z", expires_at: "2026-10-04T10:10:00.000Z" }]);
    assert.ok(!db.prepare("PRAGMA table_info(capture_leases)").all().some((c) => c.name === "holder_id"), "the single-holder columns are gone");
  } finally { db.close(); }
});

test("capacity requests are strictly decoded", () => {
  const session = { harness: "claude", sessionId: "s" };
  assert.deepEqual(leaseSchemas.capacity.parse({ session, resource: "capture", capacity: 2 }), { session, resource: "capture", capacity: 2 });
  assert.throws(() => leaseSchemas.capacity.parse({ session, resource: "capture" }), /capacity/);
  assert.throws(() => leaseSchemas.capacity.parse({ session, resource: "capture", capacity: 0 }), /capacity/);
  assert.throws(() => leaseSchemas.capacity.parse({ session, resource: "capture", capacity: 2, minutes: 3 }), /minutes/);
  assert.deepEqual(leaseSchemas.revoke.parse({ session, resource: "capture", reason: "x", holder: "Bo" }), { session, resource: "capture", reason: "x", holder: "Bo" });
});

// ---- The land lease: a second resource, its own lease per repository ----------------------------------------------

const LAND_GRANTED = "Land lease granted: go ahead; release with inbox lease release land";

test("capture and land in one repository are independent: holding, queuing, releasing or revoking one never touches the other", () => {
  const s = setup();
  const land = { resource: "land" as const };
  try {
    assert.equal(s.leases.acquire(s.who("ada"), s.capture).you.state, "held");
    assert.equal(s.leases.acquire(s.who("bo"), land).you.state, "held", "a held capture lease does not hold up land");
    assert.equal(s.leases.acquire(s.who("ada"), land).you.position, 1);
    assert.equal(s.leases.acquire(s.who("bo"), s.capture).you.position, 1, "Bo holds land and waits for capture");
    s.leases.setCapacity(s.who("jens"), { ...land, capacity: 2 });
    assert.equal(s.leases.status(s.who("jens"), s.capture).capacity, 1, "capacity is per resource");
    assert.deepEqual(s.leases.status(s.who("jens"), land).holders.map((h) => h.name), ["Bo", "Ada"]);
    s.leases.setCapacity(s.who("jens"), { ...land, capacity: 1 });
    s.leases.release(s.who("ada"), s.capture);
    assert.equal(s.leases.status(s.who("jens"), s.capture).holder?.name, "Bo");
    assert.deepEqual(s.leases.status(s.who("jens"), land).holders.map((h) => h.name), ["Bo", "Ada"], "a capture release grants nobody land");
    s.leases.revoke(s.who("jens"), { ...land, reason: "stuck rebase", holder: "Ada" });
    assert.equal(s.leases.status(s.who("jens"), s.capture).holder?.name, "Bo", "revoking land leaves capture");
    assert.equal(s.leases.status(s.who("jens"), land).holder?.name, "Bo");
    assert.equal(s.leases.forTeam("mc", "capture")?.resource, "capture");
    assert.equal(s.leases.forTeam("mc", "land")?.resource, "land");
    assert.equal(s.leases.forTeam("other", "land"), null, "another repository's land lease was never used");
    assert.ok(s.o.notes.every((n) => n.detail.resource === "capture" || n.detail.resource === "land"));
    assert.ok(s.o.notes.some((n) => n.detail.action === "revoke" && n.detail.resource === "land"));
  } finally { s.done(); }
});

test("land is FIFO: the next in line is granted and told, in land's words", () => {
  const s = setup();
  const land = { resource: "land" as const };
  try {
    s.leases.acquire(s.who("ada"), { ...land, reason: "class-3 run" });
    const bo = s.leases.acquire(s.who("bo"), land);
    s.leases.acquire(s.who("cy"), land);
    assert.match(bo.text, /Ada holds fysiklab's land lease.*You are #1 in line: do not rebase onto or land on the integration branch yet/);
    s.leases.release(s.who("ada"), land);
    const toBo = s.o.notices.filter((n) => n.to === "bo").map((n) => n.text);
    assert.equal(toBo.length, 1);
    assert.ok(toBo[0]!.startsWith(LAND_GRANTED), toBo[0]);
    assert.match(toBo[0]!, /fysiklab's one landing slot \(rebase onto the integration branch, re-run the checks, land\), yours for 45 min/);
    assert.match(toBo[0]!, /extend with inbox lease renew land\.$/);
    assert.ok(!/capture/i.test(toBo[0]!));
    assert.equal(s.o.notices.filter((n) => n.to === "cy").length, 0, "the second in line is not told yet");
    s.leases.release(s.who("bo"), land);
    assert.ok(s.o.notices.find((n) => n.to === "cy")!.text.startsWith(LAND_GRANTED));
    assert.equal(s.leases.status(s.who("jens"), land).holder?.name, "Cy");
  } finally { s.done(); }
});

// 2026-12-22: "lease granted … yours for 45 min" reached a session after the landing it had waited for was over.
test("a waiter whose own --wait is still asking is not told of its grant; one that is gone without collecting it is, once", () => {
  const s = setup();
  const land = { resource: "land" as const };
  const told = (id: string) => s.o.notices.filter((n) => n.to === id).map((n) => n.text);
  /** Its --wait asks again, every 5 s for `ms`. */
  const asks = (id: string, ms = 0) => { let r = s.leases.acquire(s.who(id), land); for (let t = 0; t < ms; t += 5000) { s.clock.advance(5000); r = s.leases.acquire(s.who(id), land); } return r; };
  try {
    s.leases.acquire(s.who("ada"), land); s.leases.acquire(s.who("bo"), land); s.leases.acquire(s.who("cy"), land);
    asks("bo", 60_000);
    // Released: Bo's next ask answers that it holds it, and nothing is ever sent.
    s.leases.release(s.who("ada"), land);
    s.clock.advance(5000);
    assert.equal(asks("bo").you.state, "held");
    s.clock.advance(COLLECT_MS + 60_000); s.leases.sweep();
    assert.deepEqual(told("bo"), []);
    // Cy asked, too, and its --wait is killed 10 s before the lease is free. A look at the lease collects nothing.
    asks("cy"); s.clock.advance(10_000); s.leases.release(s.who("bo"), land);
    assert.equal(s.leases.status(s.who("cy"), land).you.state, "held");
    s.clock.advance(COLLECT_MS - 1); s.leases.sweep(); assert.deepEqual(told("cy"), [], "it may still be asking");
    s.clock.advance(1); s.leases.sweep(); s.leases.sweep();
    assert.equal(told("cy").length, 1); assert.ok(told("cy")[0]!.startsWith(LAND_GRANTED), told("cy")[0]);
    s.clock.advance(5 * 60_000); s.leases.sweep(); assert.equal(told("cy").length, 1);
  } finally { s.done(); }
});

test("a waiter that has not asked again lately is told at once, and an uncollected grant that is over is not announced", () => {
  const s = setup();
  const land = { resource: "land" as const };
  const told = (id: string) => s.o.notices.filter((n) => n.to === id).map((n) => n.text);
  try {
    // Bo's --wait ended well before the lease was free: as without --wait.
    s.leases.acquire(s.who("ada"), land); s.leases.acquire(s.who("bo"), land); s.leases.acquire(s.who("bo"), land);
    s.clock.advance(COLLECT_MS + 1); s.leases.release(s.who("ada"), land);
    assert.equal(told("bo").length, 1); assert.ok(told("bo")[0]!.startsWith(LAND_GRANTED));
    // Cy's grant is uncollected when the lead takes it back: Cy hears that, never the grant.
    s.leases.acquire(s.who("cy"), land); s.leases.acquire(s.who("cy"), land); s.leases.release(s.who("bo"), land);
    s.leases.revoke(s.who("jens"), { ...land, reason: "freeze" });
    s.clock.advance(COLLECT_MS); s.leases.sweep(); s.leases.status(s.who("jens"), land);
    assert.equal(told("cy").length, 1); assert.match(told("cy")[0]!, /^Jens revoked your land lease/);
    // A renewal is an answer too.
    s.leases.acquire(s.who("ada"), land); s.leases.acquire(s.who("cy"), land); s.leases.acquire(s.who("cy"), land); s.leases.release(s.who("ada"), land);
    s.leases.renew(s.who("cy"), land); s.clock.advance(COLLECT_MS); s.leases.sweep();
    assert.equal(told("cy").length, 1);
  } finally { s.done(); }
});

test("the ask that itself passes the lease on collects it, also after an office restart or a refused request in between", () => {
  const s = setup("lease.sqlite");
  const land = { resource: "land" as const };
  try {
    s.leases.acquire(s.who("ada"), land); s.leases.acquire(s.who("bo"), land);
    const leases = new Leases(s.db, s.port, s.clock.now); // the restarted office
    s.clock.advance(44 * 60_000); assert.equal(leases.acquire(s.who("bo"), land).you.state, "queued");
    s.clock.advance(60_000);
    // Cy's refused release found Ada's hold expired and undid that with everything else.
    assert.throws(() => leases.release(s.who("cy"), land), /only the holder can release/);
    assert.equal(leases.acquire(s.who("bo"), land).you.state, "held");
    s.clock.advance(COLLECT_MS); leases.sweep();
    assert.deepEqual(s.o.notices.filter((n) => n.to === "bo"), []);
    assert.equal(s.o.notices.filter((n) => n.to === "ada" && /expired after 45 min/.test(n.text)).length, 1);
  } finally { s.done(); }
});

test("a --wait whose caller was killed only looks from then on, so the office still tells the agent", async () => {
  const asked: string[] = []; let state = "queued";
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const action = req.url!.split("/").at(-1)! as "acquire" | "status";
      leaseSchemas[action].parse(JSON.parse(raw)); // as the office decodes it: a field too many is refused
      asked.push(action);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ you: { state, position: null, leaseId: "cl_1" }, text: state }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  // A shell that starts the wait and stays, as a land script does, until it is killed outright.
  const caller = spawn("sh", ["-c", `"${process.execPath}" bin/inbox lease acquire land --reason "worktree-sync land: x" --wait 60 --harness claude --session s1; echo done`], { env: { ...process.env, INBOX_URL: `http://127.0.0.1:${port}` }, stdio: ["ignore", "pipe", "ignore"] });
  const closed = new Promise<void>((done) => caller.stdout.on("close", () => done())); // the wait itself has ended, not only the shell
  caller.stdout.resume();
  try {
    await waitFor(() => asked.length >= 2, { ms: 60_000, what: "the wait to ask twice" });
    assert.deepEqual([...new Set(asked)], ["acquire"]);
    caller.kill("SIGKILL");
    await waitFor(() => asked.includes("status"), { ms: 60_000, what: "the orphaned wait to look" });
    const from = asked.indexOf("status"); state = "held";
    await closed;
    assert.deepEqual([...new Set(asked.slice(from))], ["status"], "it never asks again");
  } finally { caller.kill("SIGKILL"); state = "held"; server.close(); }
});

test("land's hold limit defaults to 45 min and capture's to 30; each expires on its own and the lead sets them apart", () => {
  const s = setup();
  const land = { resource: "land" as const };
  try {
    assert.equal(LEASE_KINDS.capture.holdMinutes, 30);
    assert.equal(LEASE_KINDS.land.holdMinutes, 45);
    const c = s.leases.acquire(s.who("ada"), s.capture);
    const l = s.leases.acquire(s.who("bo"), land);
    assert.equal(c.holdMinutes, 30);
    assert.equal(l.holdMinutes, 45);
    assert.equal(c.holder?.expiresAt, "2026-10-04T10:30:00.000Z");
    assert.equal(l.holder?.expiresAt, "2026-10-04T10:45:00.000Z");
    s.clock.advance(31 * 60_000);
    s.leases.sweep();
    assert.equal(s.leases.status(s.who("jens"), s.capture).holder, null, "capture expired at 30 min");
    assert.equal(s.leases.status(s.who("jens"), land).holder?.name, "Bo", "land still held at 31 min");
    s.clock.advance(15 * 60_000);
    s.leases.sweep();
    assert.equal(s.leases.status(s.who("jens"), land).holder, null);
    const toBo = s.o.notices.filter((n) => n.to === "bo").map((n) => n.text).join("\n");
    assert.match(toBo, /Your land lease on fysiklab expired after 46 min .*Do not move the integration branch now; ask again with inbox lease acquire land\./);
    assert.match(s.o.notices.filter((n) => n.to === "jens").map((n) => n.text).join("\n"), /Land lease: Bo's hold on fysiklab expired/);
    assert.equal(s.leases.limit(s.who("jens"), { ...land, minutes: 60 }).holdMinutes, 60);
    assert.equal(s.leases.status(s.who("jens"), s.capture).holdMinutes, 30, "a land limit leaves capture's");
  } finally { s.done(); }
});

test("every notice, refusal, panel line and help names the resource it is about", () => {
  const s = setup();
  const land = { resource: "land" as const };
  try {
    s.leases.acquire(s.who("ada"), land);
    s.leases.acquire(s.who("bo"), land);
    const held = s.leases.status(s.who("ada"), land);
    assert.match(held.text, /You hold fysiklab's land lease .*release with inbox lease release land as soon as you are done, or extend with inbox lease renew land/);
    assert.throws(() => s.leases.leave(s.who("ada"), land), /you hold the land lease: release it with inbox lease release land/);
    assert.throws(() => s.leases.renew(s.who("bo"), land), /only the holder can renew fysiklab's land lease.*leave with inbox lease leave land/);
    assert.throws(() => s.leases.limit(s.who("ada"), { ...land, minutes: 60 }), /only Jens, the lead for fysiklab, can set the hold limit its land lease/);
    assert.equal(s.leases.release(s.who("cy"), { ...land, ifReasonPrefix: "x" }).text, "Nothing released: you hold nothing on fysiklab's land lease.");
    assert.equal(leaseLine(s.leases.forTeam("mc", "land")), "Land: Ada · 1 waiting");
    s.leases.revoke(s.who("jens"), { ...land, reason: "freeze" });
    const toAda = s.o.notices.filter((n) => n.to === "ada").map((n) => n.text).join("\n");
    assert.match(toAda, /Jens revoked your land lease on fysiklab: freeze\. Do not move the integration branch now; ask again with inbox lease acquire land/);
    for (const n of s.o.notices) assert.ok(!/capture/i.test(n.text), n.text);
    assert.match(LEASE_HELP, /land\s+the project's turn on its integration branch: hold it while you rebase onto the integration branch, re-run\s+the checks and land; small no-run landings acquire it too, briefly, so nobody moves the branch under a\s+holder/);
    assert.match(LEASE_HELP, /Hold limit 45 min by default/);
    assert.match(LEASE_HELP, /--alone \(capture\) is for speed measurements only: it takes every slot, so nobody else captures/);
    assert.match(LEASE_HELP, /inbox lease acquire RESOURCE/);
    assert.ok(!/lease \w+ capture/.test(LEASE_HELP), "no command line assumes capture");
    assert.deepEqual(leaseSchemas.status.parse({ session: { harness: "claude", sessionId: "s" }, resource: "land" }).resource, "land");
    assert.throws(() => leaseSchemas.status.parse({ session: { harness: "claude", sessionId: "s" }, resource: "deploy" }), /resource/);
  } finally { s.done(); }
});

test("a database from before land keeps its capture rows: an old single-holder capture lease migrates and land starts beside it", () => {
  const db = new DatabaseSync(":memory:");
  const s = setup();
  try {
    migrateCaptureLeases(db);
    db.exec(`INSERT INTO capture_leases (repo, resource, root, hold_ms, lease_id, holder_id, holder_name, queued_at, granted_at, expires_at)
      VALUES ('/r/.git', 'capture', '/r', NULL, 'cl_1', 'ada', 'Ada', '2026-10-04T09:59:00.000Z', '2026-10-04T10:00:00.000Z', '2026-10-04T10:30:00.000Z');
      INSERT INTO capture_lease_queue (repo, resource, lease_id, agent_id, agent_name, joined_at) VALUES ('/r/.git', 'capture', 'cl_2', 'cy', 'Cy', '2026-10-04T10:01:00.000Z')`);
    migrateLeaseCapacity(db);
    leaseAlone(db);
    const before = db.prepare("SELECT * FROM capture_lease_holders UNION ALL SELECT seq, repo, resource, lease_id, agent_id, agent_name, run_id, run_team_id, reason, joined_at, NULL, NULL, alone FROM capture_lease_queue").all().map((r) => ({ ...r }));
    const port: LeaseOffice = { ...s.port, telemetry: null, repository: () => ({ common: "/r/.git", root: "/r", top: "/r" }) };
    const leases = new Leases(db, port, s.clock.now);
    const land = leases.acquire(s.who("bo"), { resource: "land" });
    assert.equal(land.you.state, "held");
    assert.equal(land.holdMinutes, 45);
    const capture = leases.status(s.who("jens"), s.capture);
    assert.equal(capture.holder?.name, "Ada");
    assert.equal(capture.holder?.expiresAt, "2026-10-04T10:30:00.000Z");
    assert.equal(capture.holdMinutes, 30, "an old capture row without a limit keeps capture's default");
    assert.deepEqual(capture.queue.map((w) => w.name), ["Cy"]);
    const after = db.prepare("SELECT * FROM capture_lease_holders WHERE resource = 'capture' UNION ALL SELECT seq, repo, resource, lease_id, agent_id, agent_name, run_id, run_team_id, reason, joined_at, NULL, NULL, alone FROM capture_lease_queue WHERE resource = 'capture'").all().map((r) => ({ ...r }));
    assert.deepEqual(after, before);
  } finally { db.close(); s.done(); }
});

test("with herdr down, a holder the office ran itself still loses its lease when its session is gone; one in a terminal keeps its place", () => {
  const s = setup();
  try {
    s.o.presence = (id) => id === "ada"; // ada last ran in the office, cy in a terminal
    for (const who of ["ada", "cy", "bo"]) s.leases.acquire(s.who(who), s.capture);
    s.o.agents = s.o.agents.filter((a) => a.id !== "ada" && a.id !== "cy");
    s.leases.sweep();
    s.clock.advance(GONE_MS);
    s.leases.sweep();
    assert.equal(s.leases.status(s.who("bo"), s.capture).holder?.name, "Cy", "ada's went on; cy, who may still run, was next in line");
    s.clock.advance(3 * GONE_MS);
    s.leases.sweep();
    assert.equal(s.leases.status(s.who("bo"), s.capture).holder?.name, "Cy", "nobody can say cy is gone");
  } finally { s.done(); }
});

test("asking again while others hold and wait announces nothing; everything that changes the line does", () => {
  const s = setup();
  try {
    let said = 0;
    s.leases.onChange = () => { said++; };
    const [ada, bo, cy, jens] = ["ada", "bo", "cy", "jens"].map(s.who) as [WorldAgent, WorldAgent, WorldAgent, WorldAgent];
    const once = (what: string, act: () => unknown) => { said = 0; act(); assert.equal(said, 1, `${what} is announced once`); };
    const quiet = (what: string, act: () => unknown) => { said = 0; for (let i = 0; i < 10; i++) { s.clock.advance(2000); act(); } assert.equal(said, 0, `${what} announces nothing`); };
    const asking = () => { for (const who of [ada, bo, cy]) { s.leases.acquire(who, s.capture); s.leases.status(who, s.capture); } s.leases.sweep(); };

    once("a grant at once", () => s.leases.acquire(ada, s.capture));
    once("joining", () => s.leases.acquire(bo, s.capture));
    s.leases.acquire(cy, s.capture);
    quiet("asking again, looking and the office's own sweep", asking);
    once("a new reason of a holder", () => s.leases.acquire(ada, { ...s.capture, reason: "film" }));
    once("a new reason of a waiter", () => s.leases.acquire(cy, { ...s.capture, reason: "stills" }));
    quiet("the same reason again", () => s.leases.acquire(cy, { ...s.capture, reason: "stills" }));
    once("a renewal", () => s.leases.renew(ada, s.capture));
    once("a new limit", () => s.leases.limit(jens, { ...s.capture, minutes: 20 }));
    once("leaving", () => s.leases.leave(cy, s.capture));
    s.leases.acquire(cy, s.capture);
    once("a release that passes it on", () => s.leases.release(ada, s.capture));
    assert.equal(s.leases.status(bo, s.capture).you.state, "held");
    once("a higher capacity that lets the next one in", () => s.leases.setCapacity(jens, { ...s.capture, capacity: 2 }));
    assert.equal(s.leases.status(cy, s.capture).you.state, "held");
    once("a lower capacity", () => s.leases.setCapacity(jens, { ...s.capture, capacity: 1 }));
    once("a holder revoked", () => s.leases.revoke(jens, { ...s.capture, holder: "Cy", reason: "needed" }));

    s.leases.acquire(ada, s.capture);
    s.o.agents = s.o.agents.map((a) => a.id === "bo" ? { ...a, paneId: null, status: "offline" } as WorldAgent : a);
    quiet("a holder away for a moment", () => s.leases.sweep());
    s.clock.advance(GONE_MS);
    once("a holder that is gone, noticed by the sweep", () => s.leases.sweep());
    assert.equal(s.leases.status(ada, s.capture).you.state, "held");
    s.clock.advance(20 * 60_000);
    once("an expiry with nobody waiting", () => s.leases.sweep());
    once("a release that leaves it free", () => { s.leases.acquire(ada, s.capture); said = 0; s.leases.release(ada, s.capture); });
  } finally { s.done(); }
});

test("the moment one who asks for it alone is first in line, and when it gives way, are each announced once", () => {
  const s = setup();
  try {
    s.leases.setCapacity(s.who("jens"), { ...s.capture, capacity: 2 });
    s.leases.limit(s.who("jens"), { ...s.capture, minutes: 60 });
    for (const id of ["ada", "bo"]) s.leases.acquire(s.who(id), s.capture);
    s.leases.acquire(s.who("cy"), s.capture);
    s.leases.acquire(s.who("jens"), { ...s.capture, alone: true });
    let said = 0;
    s.leases.onChange = () => { said++; };
    const first = () => (s.db.prepare("SELECT first_at FROM capture_lease_queue WHERE agent_id = 'jens'").get() as { first_at: string | null }).first_at;
    assert.equal(first(), null);
    s.leases.leave(s.who("cy"), s.capture);
    assert.deepEqual([said, first() !== null], [1, true], "with the leaving that made it first");
    said = 0;
    for (let i = 0; i < 10; i++) s.leases.acquire(s.who("jens"), { ...s.capture, alone: true });
    assert.equal(said, 0);
    // First by itself, with no other change beside it: as after a restart of an office that had not noted it.
    s.db.prepare("UPDATE capture_lease_queue SET first_at = NULL").run();
    s.leases.sweep(); s.leases.sweep();
    assert.equal(said, 1);
    said = 0;
    s.clock.advance(31 * 60_000);
    s.leases.sweep();
    assert.deepEqual([said, s.leases.status(s.who("jens"), s.capture).you.state], [1, "none"], "it gave way");
  } finally { s.done(); }
});
