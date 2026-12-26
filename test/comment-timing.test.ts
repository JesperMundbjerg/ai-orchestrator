// Comment timing (founder decision on card 1452e7ce): how long a founder's page comment takes to become a fix he has
// seen, per round and stage (comment → fixed → on dev → seen → verdict), from the office's own records. DESIGN "Comment
// timing keeps the first sighting of a fix on dev, and only the founder's".
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { createInboxServer } from "../src/server/http.ts";
import { Inbox } from "../src/server/inbox.ts";
import { PageComments } from "../src/server/pagecomments.ts";
import { pageCommentTiming } from "../src/server/schema/migrations.ts";
import { commentTiming, readCommentRounds, stageTimes } from "../src/server/metrics/comments.ts";
import { metric, reportIds, type MetricInput } from "../src/server/metrics/registry.ts";
import { commentLine, metricLine } from "../src/cli/metrics.ts";
import { founderViewing, pageSeenReporter } from "../src/ui/embed/seen.ts";
import type { Message, WorldState } from "../src/shared/types.ts";
import { git, gitTemplate, listenMade, noPresence } from "./helpers.ts";

const MIN = 60_000;
const START = Date.parse("2026-11-01T10:00:00Z");
const PAGE = "http://localhost:5173/orbits?step=2#top";

function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), `${file}\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", file);
  return git(cwd, "rev-parse", "HEAD");
}

const copyClone = gitTemplate("comment-timing", (dir) => {
  const origin = join(dir, "origin.git");
  const checkout = join(dir, "checkout");
  git(dir, "init", "-q", "--bare", "-b", "dev", origin);
  git(dir, "clone", "-q", origin, checkout);
  git(checkout, "checkout", "-q", "-b", "dev");
  commit(checkout, "base.txt");
  git(checkout, "push", "-q", "origin", "dev");
}, ["checkout"]);

/** A team in a clone of a bare origin on dev (or in no repository), and a clock the test moves. */
function setup(t: TestContext, options: { repo?: boolean } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "inbox-comment-timing-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyClone(dir);
  const checkout = join(dir, "checkout");
  const path = options.repo === false ? null : checkout;
  const state = { teams: [{ id: "t1", name: "Cosmology", path, worktrees: [] }], agents: [{ id: "a1", teamId: "t1", role: "lead", cwd: path, name: "Lead", status: "idle" }] } as unknown as WorldState;
  let clock = START;
  const db = openDatabase(":memory:");
  const comments = new PageComments(db, {
    state: () => state,
    instruct: () => ({ id: "m1" }) as Message,
    message: () => ({ id: "m1", deliveries: [{ state: "delivered", agentId: "a1" }] }) as unknown as Message,
  }, join(dir, "page-comments.json"), () => new Date(clock), { landingPollMs: 0 });
  const file = (text = "The orbit label is wrong.") => {
    const id = comments.enqueue("t1", { text, page: { url: PAGE } }).id;
    comments.sync();
    return id;
  };
  /** A fix committed and pushed to dev, so already landed when called fixed. */
  const landedFix = (name: string) => { const sha = commit(checkout, name); git(checkout, "push", "-q", "origin", "dev"); return sha; };
  return { dir, db, checkout, comments, file, landedFix, at: (min: number) => { clock = START + min * MIN; } };
}

const rounds = (db: ReturnType<typeof openDatabase>) => readCommentRounds(db, START - MIN, START + 1000 * MIN, new Map([["t1", "cosmo"]]));
const minutes = (times: ReturnType<typeof stageTimes>) =>
  Object.fromEntries(Object.entries(times).map(([k, v]) => [k, v === null || v === "unknown" ? v : `${v.ms / MIN}${v.open ? " open" : ""}`]));

test("a comment sent back once is two rounds, each timed comment → fixed → on dev → seen → verdict", (t) => {
  const { db, checkout, comments, file, landedFix, at } = setup(t);
  const id = file();
  // Round 1: fixed on a branch at 10, landed on dev at 30, marker opened at 40, sent back still wrong at 50.
  at(10);
  git(checkout, "checkout", "-q", "-b", "fix");
  const sha = commit(checkout, "fix.txt");
  comments.setStatus(id, { status: "fixed", commit: sha, note: "Relabelled" });
  assert.deepEqual(comments.seen({ id }).seen, [], "not on dev yet: nothing to see");
  git(checkout, "checkout", "-q", "dev");
  git(checkout, "merge", "-q", "--ff-only", "fix");
  git(checkout, "push", "-q", "origin", "dev");
  at(30);
  comments.checkLandings();
  at(40);
  assert.deepEqual(comments.seen({ id }).seen, [id]);
  at(45);
  assert.deepEqual(comments.seen({ id }).seen, [], "the first sighting only");
  at(50);
  comments.verify(id, { verdict: "still-wrong", note: "Still overlaps the axis." });
  at(55);
  assert.deepEqual(comments.seen({ id }).seen, [], "round 2 has no fix yet");
  // Round 2: fixed already on dev at 70, page open at 75, verified at 80.
  at(70);
  comments.setStatus(id, { status: "fixed", commit: landedFix("fix2.txt"), note: "Moved the label" });
  at(75);
  assert.deepEqual(comments.seen({ url: "http://localhost:5173/orbits" }).seen, [id], "the page it sits on, query and hash aside");
  at(80);
  comments.verify(id, { verdict: "verified" });

  const [one, two] = rounds(db);
  assert.equal(one!.round, 1); assert.equal(two!.round, 2);
  assert.equal(one!.seenHow, "marker"); assert.equal(two!.seenHow, "page");
  const asOf = START + 100 * MIN;
  assert.deepEqual(minutes(stageTimes(one!, asOf)), { fixed: "10", waiting: "unknown", working: "unknown", "on-dev": "20", seen: "10", verdict: "10", whole: "40" });
  assert.deepEqual(minutes(stageTimes(two!, asOf)), { fixed: "20", waiting: "unknown", working: "unknown", "on-dev": "0", seen: "5", verdict: "5", whole: "25" });
  const timing = commentTiming([one!, two!], asOf);
  assert.equal(timing.rounds, 2);
  assert.deepEqual(timing.seenBy, { marker: 1, page: 1, verdict: 0 });
  assert.deepEqual(timing.stages.whole, { n: 2, open: 0, unknown: 0, medianMs: 32.5 * MIN, p90Ms: 40 * MIN, maxMs: 40 * MIN });
});

test("an open comment counts at its age in the stage it reached, and the later stages do not count it", (t) => {
  const { db, comments, file, landedFix, at } = setup(t);
  const waiting = file("The legend is cut off.");
  at(5);
  const fixed = file("The units are missing.");
  at(15);
  comments.setStatus(fixed, { status: "fixed", commit: landedFix("units.txt"), note: "Added units" });
  const asOf = START + 60 * MIN;
  const [a, b] = rounds(db);
  assert.deepEqual(minutes(stageTimes(a!, asOf)), { fixed: "60 open", waiting: "60 open", working: null, "on-dev": null, seen: null, verdict: null, whole: "60 open" });
  assert.deepEqual(minutes(stageTimes(b!, asOf)), { fixed: "10", waiting: "unknown", working: "unknown", "on-dev": "0", seen: "45 open", verdict: null, whole: "55 open" });
  const timing = commentTiming([a!, b!], asOf);
  assert.deepEqual(timing.stages.fixed, { n: 2, open: 1, unknown: 0, medianMs: 35 * MIN, p90Ms: 60 * MIN, maxMs: 60 * MIN });
  assert.equal(timing.stages.verdict.n, 0);
  assert.equal(timing.stages.verdict.medianMs, null, "nothing timed is null, never 0");
  assert.equal(waiting, a!.commentId);
});

test("a team with no integration branch: on dev and seen are unknown, the whole still timed by his verdict", (t) => {
  const { db, comments, file, at } = setup(t, { repo: false });
  const id = file();
  at(12);
  comments.setStatus(id, { status: "fixed", note: "Relabelled" });
  at(20);
  comments.verify(id, { verdict: "verified" });
  const [r] = rounds(db);
  assert.equal(r!.onDevAt, null);
  assert.deepEqual(minutes(stageTimes(r!, START + 30 * MIN)), { fixed: "12", waiting: "unknown", working: "unknown", "on-dev": "unknown", seen: "unknown", verdict: "unknown", whole: "20" });
  assert.deepEqual(commentTiming([r!], START + 30 * MIN).seenBy, { marker: 0, page: 0, verdict: 1 });
});

test("a page seen is refused for another origin or page, and a declined comment is not a fix", (t) => {
  const { db, comments, file, landedFix, at } = setup(t);
  const id = file();
  const declined = file("Make it purple.");
  at(10);
  comments.setStatus(id, { status: "fixed", commit: landedFix("fix.txt"), note: "Relabelled" });
  comments.setStatus(declined, { status: "declined", note: "Out of scope" });
  assert.deepEqual(comments.seen({ url: "https://evil.example/orbits" }).seen, [], "not an allowed origin");
  assert.deepEqual(comments.seen({ url: "http://localhost:5173/other" }).seen, [], "another page");
  assert.deepEqual(comments.seen({ url: "not a url" }).seen, []);
  assert.deepEqual(comments.seen({ id: declined }).seen, []);
  assert.deepEqual(rounds(db).map((r) => r.commentId), [id]);
});

test("the migration keeps a fix already on dev as on dev at its fixed time", (t) => {
  const { db, comments, file, landedFix, at } = setup(t);
  const id = file();
  at(10);
  comments.setStatus(id, { status: "fixed", commit: landedFix("fix.txt"), note: "Relabelled" });
  db.exec("DELETE FROM page_comment_timing");
  pageCommentTiming(db);
  assert.deepEqual({ ...db.prepare("SELECT round, on_dev_at, seen_at FROM page_comment_timing WHERE comment_id = ?").get(id) },
    { round: 1, on_dev_at: new Date(START + 10 * MIN).toISOString(), seen_at: null });
});

test("the registry's comment-timing ids give minutes, null when nothing was timed, and the report lists them", (t) => {
  const { db, comments, file, landedFix, at } = setup(t);
  const id = file();
  at(10);
  comments.setStatus(id, { status: "fixed", commit: landedFix("fix.txt"), note: "Relabelled" });
  at(30);
  comments.seen({ id });
  const input = { runs: [], landings: [], comments: [], items: [], landed: new Set(), from: START - MIN, to: START + 1000 * MIN,
    commentRounds: rounds(db), asOf: START + 60 * MIN } as unknown as MetricInput;
  const value = (mid: string) => metric(mid)!.compute(input);
  assert.deepEqual(value("comment-min:whole@cosmo"), { value: 30, n: 1 });
  assert.deepEqual(value("comment-p90-min:fixed@all"), { value: 10, n: 1 });
  assert.deepEqual(value("comment-max-min:verdict@cosmo"), { value: 30, n: 1 }, "open at its age");
  assert.deepEqual(value("comment-min:whole@elsewhere"), { value: null, n: 0 });
  assert.equal(metric("comment-min:soon@all"), null);
  assert.ok(reportIds("cosmo", []).includes("comment-min:whole@cosmo"));
  assert.match(metricLine({ id: "comment-min:on-dev@cosmo", unit: "min", better: "lower", describe: "", value: null, n: 0, unknown: 3 }), /unmeasured \(n 0, 3 rounds the records cannot time\)/);
  assert.equal(commentLine(commentTiming(rounds(db), START + 60 * MIN)),
    "comment → visible: median 30 min, p90 30 min, slowest 30 min (n 1; seen by marker 1, page 0, verdict only 0); fixed 10 min [waiting ? (1 unknown) · working ? (1 unknown)] · on dev 0 min · seen 20 min · verdict 30 min");
});

test("the seen routes mark a marker and a page, and refuse a bad body", async (t) => {
  const { dir, db, comments, file, landedFix, at } = setup(t);
  const id = file();
  at(10);
  comments.setStatus(id, { status: "fixed", commit: landedFix("fix.txt"), note: "Relabelled" });
  const inbox = new Inbox(db, join(dir, "files"), noPresence);
  const { server } = await listenMade((port) => createInboxServer(inbox, null, { port, staticDir: null, pageComments: comments }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const page = await post("/api/page-comments/seen", { url: PAGE });
  assert.equal(page.status, 200);
  assert.deepEqual(await page.json(), { seen: [id] });
  const marker = await post(`/api/page-comments/${id}/seen`, {});
  assert.deepEqual(await marker.json(), { seen: [] }, "already seen this round");
  assert.equal((await post("/api/page-comments/seen", {})).status, 400);
});

test("the widget reports only a person looking: not a browser under automation, not a hidden tab, each page once", () => {
  assert.equal(founderViewing({ navigator: { webdriver: false }, document: { visibilityState: "visible" } }), true);
  assert.equal(founderViewing({ navigator: { webdriver: true }, document: { visibilityState: "visible" } }), false);
  assert.equal(founderViewing({ navigator: {}, document: { visibilityState: "hidden" } }), false);
  let visible = false;
  const sent: string[] = [];
  const reporter = pageSeenReporter((url) => sent.push(url), () => visible);
  reporter.page("http://localhost:5173/orbits");
  assert.deepEqual(sent, [], "a background tab waits");
  visible = true;
  reporter.visible();
  reporter.visible();
  reporter.page("http://localhost:5173/orbits");
  reporter.page("http://localhost:5173/limbs");
  assert.deepEqual(sent, ["http://localhost:5173/orbits", "http://localhost:5173/limbs"]);
});
