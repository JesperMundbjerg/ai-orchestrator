import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.ts";
import { Inbox, type PresenceSource } from "../src/server/inbox.ts";
import { World, type LiveAgent } from "../src/server/world.ts";
import { CrewTreeStore } from "../src/server/crewtree.ts";
import { Switches, switchWiring, type SwitchSource } from "../src/server/switch.ts";
import { DELEGATION_RULE, LEAD_PROTOCOL_FILE, ROLE_FILE_MAX_BYTES, officePart, readLeadProtocol } from "../src/server/leadrole.ts";
import { InboxError } from "../src/server/inbox.ts";
import { withInboxPath } from "../src/server/inboxtext.ts";
import { inboxCommand } from "../src/shared/pipeline-cli.ts";
import { git, tempDir } from "./helpers.ts";

const TIMING = { pollMs: 5, freeMs: 2000, handoffMs: 2000, quietMs: 60_000 };
const ROLE_FILE = ".claude/commands/mission-control.md";
/** The office's lead protocol as it ships, each part as an agent reads it (its `inbox` commands with the CLI's path). */
const PROTOCOL = readLeadProtocol();
const COMMENTS = withInboxPath(PROTOCOL.comments);
const STANDING = withInboxPath(PROTOCOL.standing);
const count = (text: string, part: string) => text.split(part).length - 1;
const ROLE = "Own getting queued comments into working lanes. Do not implement.";

/** herdr as the switch sees it, and what is typed into each pane. */
function fakeHerdr() {
  let live: LiveAgent[] = [];
  const prompts: Array<{ pane: string; text: string }> = [];
  const cwds = new Map<string, string>();
  let panes = 0;
  const source: SwitchSource = {
    available: () => true,
    live: () => live,
    prompt: async (pane, text) => void prompts.push({ pane, text }),
    notify: async () => {},
    createWorktree: async () => ({ paneId: "unused" }),
    startAgent: async (pane, name, harness) => {
      live = [...live, { paneId: pane, harness, sessionId: `session-${pane}`, cwd: cwds.get(pane) ?? null, status: "idle", title: null, name }];
    },
    closePane: async (pane) => void (live = live.filter((a) => a.paneId !== pane)),
    removeWorktree: async () => {},
    refresh: async () => {},
    openPane: async (cwd) => {
      const pane = `new${++panes}`;
      cwds.set(pane, cwd);
      return pane;
    },
    rename: async (pane, name) => void (live = live.map((a) => (a.paneId === pane ? { ...a, name } : a))),
  };
  return { source, prompts, setLive: (next: LiveAgent[]) => void (live = next) };
}

const agent = (paneId: string, cwd: string, harness: LiveAgent["harness"]): LiveAgent =>
  ({ paneId, harness, sessionId: `session-${paneId}`, cwd, status: "idle", title: null, name: null });

/** A standing team "Mission Control" of two agents in a real repository that holds a role file; the first leads it. */
async function office(t: TestContext) {
  const dir = tempDir(t, "leadrole");
  const repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  mkdirSync(join(repo, ".claude/commands"), { recursive: true });
  writeFileSync(join(repo, ROLE_FILE), `${ROLE}\n`);
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
  const elsewhere = join(dir, "elsewhere");
  mkdirSync(elsewhere);
  const h = fakeHerdr();
  const db = openDatabase(":memory:");
  const presence: PresenceSource = { available: () => true, forSession: () => null, resolvePane: () => null };
  const inbox = new Inbox(db, join(dir, "files"), presence);
  const world: World = new World(db, h.source, () => inbox.state(), undefined, undefined, { crew: new CrewTreeStore(dir, { piStore: join(dir, "none.json") }), ...switchWiring(() => switches) });
  const switches: Switches = new Switches(db, world, h.source, dir, { timing: TIMING });
  h.setLive([agent("p1", repo, "pi"), agent("p2", elsewhere, "pi")]);
  const team = await world.createTeam({ name: "Mission Control", standing: true });
  const [l, m] = [world.state().agents.find((a) => a.paneId === "p1")!, world.state().agents.find((a) => a.paneId === "p2")!];
  world.updateAgent(l.id, { teamId: team.id, role: "lead" });
  world.updateAgent(m.id, { teamId: team.id, role: "member" });
  return { dir, repo, elsewhere, h, db, world, switches, team, lead: l, member: m };
}

/** The lead's pane is closed (as in the incident): no handoff, a new Claude Code session takes over. */
async function takeOver(o: Awaited<ReturnType<typeof office>>): Promise<string> {
  o.h.setLive([agent("p2", o.elsewhere, "pi")]);
  assert.equal(o.world.agent(o.lead.id).status, "offline");
  const done = await o.switches.settled(o.switches.start(o.lead.id, { to: "claude" }).id);
  assert.equal(done.step, "done", done.says);
  assert.equal(done.handoff, null, "no handoff");
  return o.h.prompts.filter((p) => p.pane.startsWith("new")).at(-1)!.text;
}

test("a takeover with no handoff gives the new lead its team's role text and the delegation rule", async (t) => {
  const o = await office(t);
  o.world.updateTeam(o.team.id, { leadRole: "Route queued comments to lanes; never implement them." });
  const brief = await takeOver(o);
  assert.match(brief, /there is no handoff/);
  assert.ok(brief.includes(DELEGATION_RULE), "the founder's rule");
  assert.ok(brief.includes("Route queued comments to lanes; never implement them."), "the role text");
  assert.match(brief, /you lead your team/);
});

test("a takeover gives the lead the role file's content, read from the lead's checkout", async (t) => {
  const o = await office(t);
  o.world.updateTeam(o.team.id, { leadRolePath: ROLE_FILE });
  const brief = await takeOver(o);
  assert.ok(brief.includes(ROLE));
  assert.ok(brief.includes(DELEGATION_RULE));
  assert.equal(o.world.state().teams.find((x) => x.id === o.team.id)!.leadRoleProblem, null);
});

test("a missing role file is reported to the lead in its brief and in the team's state, never skipped", async (t) => {
  const o = await office(t);
  o.world.updateTeam(o.team.id, { leadRole: "Dispatch only.", leadRolePath: ".claude/commands/gone.md" });
  const brief = await takeOver(o);
  assert.match(brief, /could not give you Mission Control's lead role file \.claude\/commands\/gone\.md: .*was not found/);
  assert.ok(brief.includes(DELEGATION_RULE), "the rule still comes");
  assert.ok(brief.includes("Dispatch only."), "so does the role text");
  const team = o.world.state().teams.find((x) => x.id === o.team.id)!;
  assert.match(team.leadRoleProblem ?? "", /was not found/);
  assert.equal(team.leadRolePath, ".claude/commands/gone.md");
});

test("a team without a role still gives its lead the delegation rule and the office's protocol, on takeover and in `inbox team`", async (t) => {
  const o = await office(t);
  const brief = await takeOver(o);
  assert.ok(brief.includes(DELEGATION_RULE));
  // A standing team without a role of its own (this one) gets the office's whole protocol, and nothing of its own.
  assert.ok(brief.includes(COMMENTS) && brief.includes(STANDING), "the page-comment and standing parts");
  assert.ok(!brief.includes("own part"), "no own part is invented");
  assert.ok(!brief.includes("lead role file"), "no role file is invented");
  assert.match(brief, /what the change is, why, what it gains against today, and whether it\s+makes the product simpler or adds risk/, "a lead is told every founder question says, plainly, what, why, the gain and the risk");
  const lead = o.world.agent(o.lead.id);
  const team = o.world.brief({ harness: "claude", sessionId: "session-new1", cwd: o.repo });
  assert.equal(lead.role, "lead");
  assert.ok(team.text.includes(DELEGATION_RULE));
  assert.equal(count(team.text, COMMENTS), 1, "a lead is told once how page comments are closed");
  for (const must of [/integration branch/, /--commit/, /--note/, /declined/, /answered/, /ask/, /withdraw/]) assert.match(PROTOCOL.comments, must);
  // A member is not told to lead.
  const member = o.world.brief({ harness: "pi", sessionId: "session-p2", cwd: o.repo });
  assert.ok(!member.text.includes(DELEGATION_RULE));
  assert.ok(!member.text.includes(COMMENTS));
});

test("a standing team's role file comes after the office's protocol and adds to it: the protocol, then the file, each once", async (t) => {
  const o = await office(t);
  o.world.updateTeam(o.team.id, { leadRole: "Dispatch only.", leadRolePath: ROLE_FILE });
  const own = "Mission Control's own part follows. It adds to the office's protocol above";
  for (const [where, brief] of [["takeover", await takeOver(o)], ["inbox team --brief", o.world.brief({ harness: "claude", sessionId: "session-new1", cwd: o.repo }).brief!]] as const) {
    const order = [DELEGATION_RULE, COMMENTS, STANDING, own, "Dispatch only.", ROLE].map((part) => brief.indexOf(part));
    assert.ok(order.every((at) => at >= 0), `${where}: every part is there (${order})`);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), `${where}: the rule, the office's protocol, then the team's own part, text before file`);
    for (const part of [COMMENTS, STANDING, own, ROLE]) assert.equal(count(brief, part), 1, `${where}: said once: ${part.slice(0, 40)}`);
  }
});

test("a project's lead gets the protocol's page-comment part but not its standing part, and its own role after it", async (t) => {
  const o = await office(t);
  const project = await o.world.createTeam({ name: "Atoms", repository: o.repo });
  // leadStart is the raw text; each brief that carries it gives its commands the CLI's path.
  assert.ok(o.world.leadStart(project).includes(PROTOCOL.comments));
  assert.ok(!o.world.leadStart(project).includes(PROTOCOL.standing.split("\n")[0]!), "no standing part");
  assert.ok(o.world.leadStart(project).includes(DELEGATION_RULE), "the rule and its exceptions reach a project's lead too");
  const own = o.world.updateTeam(project.id, { leadRole: "Ship the atoms chapter." });
  const brief = o.world.leadStart(own);
  const role = brief.indexOf("Atoms's lead role, set by the founder: Ship the atoms chapter.");
  assert.ok(role > brief.indexOf(PROTOCOL.comments) && brief.indexOf(PROTOCOL.comments) >= 0);
});

test("the office's lead protocol ships with the office and carries the generic rules a standing lead needs", () => {
  assert.equal(PROTOCOL.problem, null, LEAD_PROTOCOL_FILE);
  const all = `${PROTOCOL.comments}\n${PROTOCOL.standing}`;
  assert.ok(!all.includes("<!--") && !all.includes("# The office's lead protocol"), "the maintainers' comment and title are not delivered");
  for (const [rule, must] of [
    ["the delivery shape", /Open to check:.*Image:|Image:.*Open to check:/s], ["edits, withdrawals and reopenings on the same id", /same id: an edit.*withdrawal.*still wrong/s],
    ["reading the comment and its attempts", /inbox comment show ID.*attempts sent back/s], ["a findings paragraph", /findings paragraph of at most about 1,200 characters/],
    ["idle first, follow-ups to the holder", /idle.*follow-up on an id goes to whoever has it/s], ["no owner or lease", /no owner or lease/],
    ["re-briefing a stalled comment", /stalls.*re-brief/s], ["a material fork to the founder", /inbox comment ask ID.*what the change is, why, what it gains/s],
    ["declining", /inbox comment declined ID --note/], ["lanes and workers", /lanes.*inbox pane --worktree/s],
    ["keeping lanes reachable", /herdr agent list.*ListAgents.*inbox lane recover PROJECT LANE --to NAME/s], ["read only, but for the rule's two exceptions", /beyond the rule's two exceptions .*never commit, review diffs or run tests, builds or the repository's checks/],
  ] as const) assert.match(all, must, rule);
  assert.ok(PROTOCOL.comments.split("\n").every((line) => line.length > 0), "each paragraph on one line");
});

// Founder, 2026-12-16 ("add the suggestions you gave me"): the lead still only orchestrates, with two exceptions.
// Changed deliberately: the rule used to say "hand every change, however small … never edit, fix or build yourself".
test("the delegation rule keeps the lead orchestrating and names its two exceptions with their limits", () => {
  for (const [what, must] of [
    ["the rule", /^You lead: plan, split and hand every change to your crew or lanes; never edit, fix or build yourself, with two exceptions\./],
    ["read-only research by the harness's own subagents", /harness's own subagents may do read-only research .*never editing files, committing or running anything that changes state/],
    ["a tiny mechanical change, with concrete limits", /tiny mechanical change yourself \(a few lines, no new behaviour, nothing a reviewer would need to judge/],
    ["the same checks, landed as the team lands work", /passes the same checks as any change .* lands the way your team lands work/],
    ["never unfinished crew work or a skipped check", /Neither covers landing a crew member's unfinished work or skipping a check; anything larger is delegated\./],
  ] as const) assert.match(DELEGATION_RULE, must, what);
  assert.doesNotMatch(DELEGATION_RULE, /however small/);
});

test("a protocol the office cannot read, or one missing a part, is said to the lead; an edit reaches the next read", (t) => {
  const dir = tempDir(t, "protocol");
  const gone = officePart(true, join(dir, "gone.md"));
  assert.ok(gone.includes(DELEGATION_RULE), "the rule still comes");
  assert.match(gone.join("\n"), /could not give you its own lead protocol: .*gone\.md could not be read \(ENOENT\)/);
  const file = join(dir, "protocol.md");
  writeFileSync(file, "# P\n\n## Page comments\n\nComments\nwrapped.\n");
  assert.match(readLeadProtocol(file).problem ?? "", /has no "## A standing team" part/);
  writeFileSync(file, "# P\n<!-- for maintainers -->\n## Page comments\n\nComments\nwrapped.\n\nSecond.\n\n## A standing team\n\nStanding.\n");
  assert.deepEqual(readLeadProtocol(file), { comments: "## Page comments\nComments wrapped.\nSecond.", standing: "## A standing team\nStanding.", problem: null });
  assert.deepEqual(officePart(false, file).slice(2), ["The office's lead protocol:", "## Page comments\nComments wrapped.\nSecond."]);
});

test("inbox team protocol gives the office's part for the caller's team and names its own part without printing it", async (t) => {
  const o = await office(t);
  o.world.updateTeam(o.team.id, { leadRolePath: ROLE_FILE });
  await takeOver(o);
  const lead = o.world.brief({ harness: "claude", sessionId: "session-new1", cwd: o.repo }).protocol!;
  assert.ok(lead.startsWith(DELEGATION_RULE));
  assert.ok(lead.includes(COMMENTS) && lead.includes(STANDING));
  assert.ok(!lead.includes(ROLE), "the team's file is named, not printed: its own command already has it");
  assert.match(lead, /Mission Control's own part comes after this in every lead brief: the file \.claude\/commands\/mission-control\.md\./);
  const member = o.world.brief({ harness: "pi", sessionId: "session-p2", cwd: o.repo }).protocol!;
  assert.match(member, /^You do not lead Mission Control \(.+ does\): this is what its lead is told\./);
  o.world.updateTeam(o.team.id, { leadRolePath: "" });
  assert.match(o.world.brief({ harness: "claude", sessionId: "session-new1", cwd: o.repo }).protocol!, /Mission Control has no part of its own: this is all of its lead protocol\.$/);
});

test("the role file is read at each start: an edit is picked up by the next one", async (t) => {
  const o = await office(t);
  o.world.updateTeam(o.team.id, { leadRolePath: ROLE_FILE });
  assert.ok((await takeOver(o)).includes(ROLE));
  writeFileSync(join(o.repo, ROLE_FILE), "A changed role: only dispatch.\n");
  const again = o.world.leadStartFor(o.world.agent(o.lead.id).id)!;
  assert.ok(again.includes("A changed role: only dispatch."));
  assert.ok(!again.includes(ROLE));
});

test("someone made lead is told the rule and the role at once, whoever made them lead", async (t) => {
  const o = await office(t);
  o.world.updateTeam(o.team.id, { leadRole: "Dispatch only." });
  const noRole = () => o.world.messages.list().filter((m) => m.fromOffice && m.text.startsWith("You are now the lead of your team")).length;
  assert.equal(noRole(), 0, "a team with no role queues no notice for its lead");
  const toldCount = () => o.world.messages.list().filter((m) => m.fromOffice && m.text.startsWith("You are now the lead of your team")).length;
  const before = toldCount();
  o.world.updateAgent(o.member.id, { role: "lead" });
  assert.equal(toldCount(), before + 1);
  const told = o.world.messages.list().find((m) => m.fromOffice && m.text.startsWith("You are now the lead of your team") && m.text.includes("Dispatch only."))!;
  assert.ok(told, "the new lead's notice carries the role");
  assert.ok(told.text.includes(DELEGATION_RULE));
  assert.ok(told.text.includes("Dispatch only."));
  // Saying it again changes nothing, so nobody is told twice.
  o.world.updateAgent(o.member.id, { role: "lead" });
  assert.equal(toldCount(), before + 1);
});

test("a role file larger than the cap is cut and says so; one outside the team's checkouts is refused", async (t) => {
  const o = await office(t);
  writeFileSync(join(o.repo, "big.md"), `${"x".repeat(ROLE_FILE_MAX_BYTES)}TAIL`);
  o.world.updateTeam(o.team.id, { leadRolePath: "big.md" });
  const cut = o.world.leadStartFor(o.lead.id)!;
  assert.ok(!cut.includes("TAIL"));
  assert.match(cut, /only the first 24 KB are delivered/);

  const secret = join(o.dir, "secret.md");
  writeFileSync(secret, "SECRETCONTENT");
  symlinkSync(secret, join(o.repo, "link.md"));
  for (const path of ["../secret.md", secret, "link.md"]) {
    o.world.updateTeam(o.team.id, { leadRolePath: path });
    const refused = o.world.leadStartFor(o.lead.id)!;
    assert.ok(!refused.includes("SECRETCONTENT"), path);
    assert.match(refused, /could not give you/, path);
  }
});

test("the setting is validated and cleared with an empty value", async (t) => {
  const o = await office(t);
  assert.throws(() => o.world.updateTeam(o.team.id, { leadRole: "x".repeat(9000) }), (e) => e instanceof InboxError && e.status === 400);
  assert.throws(() => o.world.updateTeam(o.team.id, { leadRolePath: "a\nb" }), (e) => e instanceof InboxError && e.status === 400);
  o.world.updateTeam(o.team.id, { leadRole: "  Dispatch.  ", leadRolePath: ROLE_FILE });
  const set = o.world.state().teams.find((x) => x.id === o.team.id)!;
  assert.deepEqual([set.leadRole, set.leadRolePath], ["Dispatch.", ROLE_FILE]);
  o.world.updateTeam(o.team.id, { leadRole: "", leadRolePath: "" });
  const cleared = o.world.state().teams.find((x) => x.id === o.team.id)!;
  assert.deepEqual([cleared.leadRole, cleared.leadRolePath, cleared.leadRoleProblem], ["", "", null]);
});

test("commands the office tells agents to run carry the CLI's path, and a role file is delivered untouched", async (t) => {
  const o = await office(t);
  writeFileSync(join(o.repo, ROLE_FILE), "Report with inbox say founder when done.\n");
  o.world.updateTeam(o.team.id, { leadRolePath: ROLE_FILE });
  const bin = inboxCommand("team").replace(/ team$/, "");
  const brief = await takeOver(o);
  assert.ok(brief.includes(`${bin} team`), "the takeover brief's `inbox team` is runnable from any pane");
  assert.ok(!/(^|[^/\w])inbox team/.test(brief.replace(/--- begin lead role ---[\s\S]*--- end lead role ---/, "")), "no bare command is left outside the role file");
  assert.ok(brief.includes("Report with inbox say founder when done."), "the founder's file is delivered as written");
  assert.equal(withInboxPath(withInboxPath("run `inbox say x`; the review inbox shows more")), `run \`${bin} say x\`; the review inbox shows more`, "idempotent, and prose about the inbox is left alone");
  const lead = o.world.brief({ harness: "claude", sessionId: "session-new1", cwd: o.repo }).text;
  assert.ok(lead.includes(`${bin} say founder`));
});
