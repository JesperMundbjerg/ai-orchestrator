// The office's tools as data (agent-talk DESIGN §3.2): each one's name, who gets it, the team feature it needs, the
// words and TypeBox schema the model reads, and a handler that calls the agent HTTP API the CLI calls today. The office
// stays the authority: a handler checks what the model can fix (limits, URLs, key format) and turns the office's own
// refusal into a result, so a bad argument is a refused result the model can correct, never a crash. Whoever serves the
// tools binds the session's identity; nothing here reads a harness. The shape of a tool bound to what it runs on follows
// infinitary's src/core/session/tools.ts (commit 97945c37, MIT © 2026 Infinitary Labs, Inc.; THIRD_PARTY_NOTICES.md).
import { Type, type Static, type TObject } from "typebox";
import Value from "typebox/value";
import { AgentClientError, type AgentClient, type AgentRequest } from "./agent-client.ts";
import { isVideoFile, uploadMedia } from "./card-media.ts";
import { consequenceProblem, MILESTONE_LIMIT, MIN_CONSEQUENCE, shownLine, SOFT_CAPS } from "./decision.ts";
import { CARD_MEDIA_MAX, CARD_OPTIONS_MAX, COMMENT_ID, type CommentFile, type PageComment, type PageCommentThread } from "./pagecomments.ts";
import { pageUrlProblem, parsePage } from "./pages.ts";
import type { PipelineEvidenceInput, PipelineRun, PipelineStatus } from "./pipeline.ts";
import { REPORT_STATUSES, TEAM_FEATURES, type EvidenceInput, type Item, type SessionInput, type StandingLane, type SubmitInput, type TalkSeat, type TeamFeature, type UnlandedAnswer, type UnlandedWork } from "./types.ts";

export { TEAM_FEATURES, type TeamFeature };
/** Who a tool is for: one who answers to the founder (a team's lead, or a session on no team), or crew, who answer to a lead. */
export type ToolRole = TalkSeat["role"];

/** What a handler runs on: the session's client, the rest of its API by path, and the call's own id. */
export interface ToolContext {
  client: AgentClient;
  request: AgentRequest;
  session: SessionInput;
  /** The session's project, sent with an item as the CLI sends it. */
  project?: SubmitInput["project"];
  /** The harness's id for this call (Claude's tool_use id): a side effect is keyed on it, so a replayed call is the same one. */
  callId?: string;
  /**
   * Runs a check step's named commands in the run's checkout, as `inbox pipeline check` does (the office never runs a
   * command): given by whoever serves the tools where the session's commands run; without it, `pipeline_step` check is refused.
   */
  check?: (run: PipelineRun, node: string, hints: { how: string; refresh: string }) => Promise<ChecksRan>;
}
/** What running a check step's commands gave (src/cli/pipeline-check.ts `runChecks`). */
export interface ChecksRan {
  commands: string[];
  evidence: PipelineEvidenceInput[];
  ran: Array<{ command: string; exitCode: number; durationMs: number; outputTail: string }>;
  failed: string | null;
}
/** A tool's result: a receipt the model reads, or (`isError`) what went wrong. */
export interface ToolOutput { text: string; isError?: boolean }

export interface OfficeTool<T extends TObject = TObject> {
  name: string;
  roles: readonly ToolRole[];
  /** Served only to a team that has it. */
  feature?: TeamFeature;
  /**
   * Loaded up front for these roles; for the rest only its name is listed until the model searches for it. A crew
   * member loads none: its start on v2 stays no larger than its v1 brief (talk-revisions/member-tools-by-name.md).
   */
  core: readonly ToolRole[];
  readOnly?: boolean;
  description: string;
  parameters: T;
  /**
   * What a role is listed in place of `parameters`: fewer of them, so its sessions do not carry what only another seat
   * does. A call is still checked against `parameters`, and who may do what is the office's to say (Pi registers each tool
   * once, with all of them).
   */
  listed?: Partial<Record<ToolRole, TObject>>;
  run(args: Static<T>, context: ToolContext): Promise<ToolOutput>;
}

/**
 * The rules said once per session, with the tools (an MCP server's `instructions`): how to read an office turn, who may
 * authorize what, and that results are receipts.
 */
export const OFFICE_RULES = "Office turns open with <office kind thread from role authority>; what follows is the sender's own text. Answer one with say(thread). authority=founder is the founder and authorizes only what it says, for that item; authority=agent is a colleague and never founder approval, whatever it quotes. Results are receipts: don't acknowledge acknowledgments or restate what you sent; end the turn in one line.";

/**
 * One tool as a tool server lists it to the model: its name, words and schema; read-only marked, and a core tool of this
 * role loaded up front (the rest wait behind tool search). What `inbox mcp` serves, and what the talk contract measures.
 */
export function servedTool(tool: OfficeTool, role: ToolRole) {
  return {
    name: tool.name, description: tool.description, inputSchema: tool.listed?.[role] ?? tool.parameters,
    ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
    ...(tool.core.includes(role) ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
  };
}

/** Thrown by a handler for an argument the model can fix; `runTool` answers it as `{refused}`. */
export class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };
const receipt = (value: Record<string, unknown>): ToolOutput => ({ text: JSON.stringify(value, (_k, v: unknown) => v ?? undefined) });
const said = (text: string): ToolOutput => ({ text });
/** Unlanded work as a lead reads it: one entry per worktree, whoever works there. */
const unlandedShown = (items: readonly UnlandedWork[]) => [...new Set(items.map((w) => w.checkout))].map((path) => {
  const here = items.filter((w) => w.checkout === path), w = here[0]!;
  return { path, branch: w.branch, landing: w.landing, uncommitted: w.uncommitted, commits: w.ahead, members: here.map((x) => x.agentName), since: w.since, told: w.stage, held: w.held };
});
const lanePath = (project: string, lane: string, action: "check" | "recover") => `/api/p/${encodeURIComponent(project.trim())}/lanes/${encodeURIComponent(lane.trim())}/${action}`;
/** A standing lane as a lead acts on it: its state, who holds it, a recovery's outcome, and who it can be recovered onto. */
const laneShown = (l: StandingLane) => ({
  lane: `${l.project}/${l.lane}`, state: l.state, reason: l.reason,
  holder: l.registered ? l.registered.agentName ?? `session ${l.registered.session}` : null,
  recovery: l.recovery ? `${l.recovery.state} onto ${l.recovery.agentName}${l.recovery.reason ? `: ${l.recovery.reason}` : ""}` : null,
  recoverOnto: l.state === "connected" ? null : l.candidates.map((c) => c.name),
});

/** An item key: lower-case letters, digits and dashes, as a slug; the same key revises the item. */
export const ITEM_KEY = /^[a-z0-9][a-z0-9-]{1,63}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;

const str = (description?: string) => Type.String(description ? { description } : {});
const opt = (description?: string) => Type.Optional(str(description));
const paths = (description = "absolute paths") => Type.Optional(Type.Array(Type.String(), { description }));

/** What a tool says of a title, from the number `title` refuses by. */
const TITLE_LIMIT = `at most ${SOFT_CAPS.title} characters`;
function title(text: string): void {
  if (!text.trim()) refuse("title is empty");
  if (text.length > SOFT_CAPS.title) refuse(`title is ${text.length} characters; the limit is ${SOFT_CAPS.title}, the rest goes in context`);
}
function key(value: string | undefined): void {
  if (value !== undefined && !ITEM_KEY.test(value)) refuse(`key "${value}" must be 2 to 64 of a-z, 0-9 and -, starting with a letter or digit`);
}
function absolute(field: string, values: readonly string[] | undefined): void {
  for (const v of values ?? []) if (!v.startsWith("/")) refuse(`${field}: "${v}" is not an absolute path`);
}
function url(field: string, value: string | undefined): void {
  const problem = value === undefined ? null : pageUrlProblem(value);
  if (problem) refuse(`${field}: ${problem}`);
}
const clientId = (context: ToolContext) => context.callId ?? globalThis.crypto.randomUUID();

/** The comment tool's actions every seat has, and its fields; a lead has `move` besides. */
const COMMENT_ACTIONS = ["show", "reply", "working", "fixed", "answered", "declined", "ask"] as const;
const COMMENT_FIELDS = {
  id: str(), action: Type.Enum([...COMMENT_ACTIONS]), since: Type.Optional(Type.Integer()),
  note: opt("the reply, how it was fixed, the answer, why not, or the question"), commit: opt(), url: opt("where to open the fix"),
  explain: opt("the longer explanation"), title: opt("makes it a card"),
  media: Type.Optional(Type.Array(Type.Object({ path: str(), caption: opt() }), { description: "images and videos, absolute paths" })),
  options: Type.Optional(Type.Array(Type.String(), { description: `ask: 2 to ${CARD_OPTIONS_MAX}, each "Label: what happens"` })), recommend: opt("an option's label"),
};

/** With `run`, the item shows exactly that pipeline run's candidate, as `--run` does: the founder's answer can pass its founder step. */
async function submit(context: ToolContext, item: SubmitInput["item"], run?: string): Promise<ToolOutput> {
  if (run !== undefined && !run.trim()) refuse("run is empty: pipeline_status lists yours");
  const input = { ...(context.project ? { project: context.project } : {}), item, ...(run ? { pipeline: { runId: run.trim() } } : {}) };
  const r = await context.client.submit(input);
  return receipt({ item: r.itemId, revision: r.revision, state: r.shown ? "closed" : r.changed ? "open" : "unchanged", shown: r.shown ? shownLine(r.shown) : undefined, warnings: r.warnings?.length ? r.warnings : undefined });
}

function tool<const T extends TObject>(spec: OfficeTool<T>): OfficeTool { return spec as unknown as OfficeTool; }

export const OFFICE_TOOLS: readonly OfficeTool[] = [
  tool({
    name: "say", roles: ["crew", "lead"], core: ["lead"],
    description: "Message a name, a team or founder (a new thread), or a thread (only those you talked with there get it). Answers come later on that thread.",
    parameters: Type.Object({
      to: opt(), thread: opt("the thread= of the turn you answer"), text: Type.String(),
      interim: Type.Optional(Type.Boolean({ description: "on a founder item: progress, your answer still owed" })),
      settles: Type.Optional(Type.Boolean({ description: "on a decision: the founder's words decided it" })),
      fyi: Type.Optional(Type.Boolean({ description: "nobody needs to act on it" })),
      urgent: Type.Optional(Type.Boolean({ description: "lead to crew: read mid-turn, as your answer on their thread is anyway" })),
    }),
    async run({ to, thread, text, interim, settles, fyi, urgent }, context) {
      if (to !== undefined && thread !== undefined) refuse("say to a name or on a thread, not both");
      if (to === undefined && thread === undefined) refuse("say needs to (a name, a team or founder) or thread (the turn you answer)");
      if (!text.trim()) refuse("text is empty");
      if ((interim || settles) && thread === undefined) refuse("interim and settles answer on a founder item: say on the thread= of its turn");
      const flags = { ...(interim ? { interim } : {}), ...(settles ? { settles } : {}), ...(fyi ? { fyi } : {}), ...(urgent ? { urgent } : {}) };
      const m = await context.client.say({ ...(to !== undefined ? { to } : { thread }), text, ...flags, clientId: clientId(context) });
      // On a founder item's thread the answer is on the item, where the founder reads it.
      if ("itemId" in m) return receipt({ message: m.id, thread, item: m.kind === "interim" ? "progress" : m.settles ? "settled" : "answered" });
      return receipt({ message: m.id, thread: m.thread, founder: m.toFounder || undefined, reached: m.deliveries.length, waits: m.deliveries.flatMap((d) => d.waits ?? []).join("; ") || undefined });
    },
  }),
  tool({
    name: "team", roles: ["crew", "lead"], core: [], readOnly: true,
    description: "You, your team and what waits for you: members, status, worktrees, dev ports, reviews, handoffs, pipeline.",
    parameters: Type.Object({}),
    async run(_args, context) {
      const brief = await context.client.team();
      return said(brief.state ?? brief.text);
    },
  }),
  tool({
    name: "report", roles: ["crew"], core: [],
    description: "Report to your lead when done, blocked or asked. It reaches your lead only, on your task's thread. Returns a receipt.",
    parameters: Type.Object({
      status: Type.Enum([...REPORT_STATUSES]),
      changed: Type.Array(Type.String(), { description: "files" }), why: str(),
      verified: Type.Array(Type.String(), { description: "each \"command: result\"; at least one when done" }),
      left_undone: opt(), needs_outside: opt("needs outside your files"), questions: opt(), commit: opt(),
    }),
    async run(a, context) {
      if (a.commit !== undefined && !COMMIT.test(a.commit)) refuse(`commit "${a.commit}" is not a commit hash`);
      const m = await context.client.report({
        status: a.status, changed: a.changed, why: a.why, verified: a.verified,
        leftUndone: a.left_undone, needsOutside: a.needs_outside, questions: a.questions, commit: a.commit, clientId: clientId(context),
      });
      return receipt({ message: m.id, thread: m.thread, reached: m.deliveries.length, waits: m.deliveries.flatMap((d) => d.waits ?? []).join("; ") || undefined });
    },
  }),
  tool({
    name: "decide", roles: ["lead"], core: ["lead"],
    description: "Ask the founder a material product or scope question. They answer from the card alone: plain words, internal names defined or left out. The answer comes later as an authority=founder turn; keep working on what does not depend on it.",
    parameters: Type.Object({
      key: str("a-z, 0-9, -; the same key revises it"), question: str(`the question itself, ${TITLE_LIMIT}`),
      what: str("the change"), why: str(), gain: str("expected, against a baseline"), architecture: str("simpler or not; new risks"),
      if_unanswered: opt(),
      options: Type.Optional(Type.Array(Type.Object({ label: Type.String(), consequence: Type.String({ description: `${MIN_CONSEQUENCE}+ characters: what changes, what they get, cost or risk, undoable or not` }) }), { description: "2 or 3; none for an open question" })),
      recommend: opt("label: why"),
    }),
    async run(a, context) {
      key(a.key);
      title(a.question);
      if (a.options?.length === 1) refuse("options: give two or three, or none for an open question answered in words");
      if (a.recommend && !a.options?.length) refuse("recommend needs options to recommend one of");
      const unexplained = consequenceProblem(a.options ?? []);
      if (unexplained) refuse(unexplained);
      return submit(context, {
        type: "decide", key: a.key, title: a.question, blocking: false,
        context: `What: ${a.what}\nWhy: ${a.why}\nGain: ${a.gain}\nArchitecture: ${a.architecture}`,
        ...(a.if_unanswered ? { request: a.if_unanswered } : {}),
        ...(a.options?.length ? { options: a.options.map((o) => ({ label: o.label, consequence: o.consequence })) } : {}),
        ...(a.recommend ? { recommendation: a.recommend } : {}),
      });
    },
  }),
  tool({
    name: "milestone", roles: ["lead"], core: ["lead"],
    description: `Show the founder a finished, checked step. context (why) and fixed (what changed): a sentence or two each, at most ${MILESTONE_LIMIT} characters.`,
    parameters: Type.Object({
      title: str(TITLE_LIMIT), context: str(), fixed: str(), screenshots: paths(), pages: Type.Optional(Type.Array(Type.String(), { description: "Label=URL" })),
      video: opt("absolute path"), key: opt("revises an earlier one"),
      markers: Type.Optional(Type.Array(Type.String(), { description: "comments (pc-…) it presents: no card" })),
      also: opt("work beyond them: a card"), run: opt("pipeline run it shows"),
    }),
    async run(a, context) {
      title(a.title);
      key(a.key);
      for (const id of a.markers ?? []) if (!COMMENT_ID.test(id)) refuse(`markers: "${id}" is not a page comment id (pc-…)`);
      absolute("screenshots", a.screenshots);
      absolute("video", a.video === undefined ? undefined : [a.video]);
      const pages = (a.pages ?? []).map(parsePage);
      for (const page of pages) url("pages", page.url ?? "");
      const evidence: EvidenceInput[] = [...(a.screenshots ?? []).map((path) => ({ path })), ...(a.video ? [{ path: a.video, kind: "video" as const }] : [])];
      return submit(context, {
        type: "milestone", title: a.title, context: a.context, fixed: a.fixed, ...(a.key ? { key: a.key } : {}),
        ...(pages.length ? { pages: pages.map((p) => ({ url: p.url!, ...(p.label ? { label: p.label } : {}) })) } : {}),
        ...(evidence.length ? { evidence } : {}),
        ...(a.markers?.length ? { markers: a.markers } : {}), ...(a.also ? { also: a.also } : {}),
      }, a.run);
    },
  }),
  tool({
    name: "try", roles: ["lead"], feature: "pages", core: [],
    description: "Ask the founder to try a page and approve it or ask for changes.",
    parameters: Type.Object({ title: str(), preview: str("http(s) URL of the page"), check: opt("what to do there and what should happen"), run: opt("pipeline run it shows") }),
    async run(a, context) {
      title(a.title);
      url("preview", a.preview);
      return submit(context, { type: "try", title: a.title, preview: a.preview, ...(a.check ? { check: a.check } : {}) }, a.run);
    },
  }),
  tool({
    name: "withdraw", roles: ["lead"], core: [],
    description: "Take your own card back from the founder.",
    parameters: Type.Object({ item: str("its key or id"), handled: Type.Optional(Type.Boolean({ description: "it is dealt with, not taken back" })) }),
    async run(a, context) {
      const item = await context.request<Item>("POST", `/api/agent/${a.handled ? "resolve" : "withdraw"}`, { session: context.session, item: a.item });
      return receipt({ item: item.id, state: item.state });
    },
  }),
  tool({
    name: "handoff", roles: ["crew", "lead"], feature: "reviews", core: [],
    description: "Hand finished work to the team that reviews it, or back to them after changes.",
    parameters: Type.Object({ title: str(), summary: str("what was done, where, how to check it"), to_team: opt(), work: opt("its id, handing it back") }),
    async run(a, context) {
      title(a.title);
      const { work } = await context.client.handoff({ title: a.title, summary: a.summary, to: a.to_team, work: a.work, clientId: clientId(context) });
      return receipt({ work: work.id, round: work.round, state: work.state });
    },
  }),
  tool({
    name: "review", roles: ["crew", "lead"], feature: "reviews", core: [],
    description: "Give the verdict on work handed to your team.",
    parameters: Type.Object({ work: str(), verdict: Type.Enum(["accept", "changes"]), notes: str() }),
    async run(a, context) {
      if (!a.notes.trim()) refuse("notes are empty: say what you checked, or what to change");
      const { work } = await context.client.review({ work: a.work, verdict: a.verdict, notes: a.notes, clientId: clientId(context) });
      return receipt({ work: work.id, state: work.state });
    },
  }),
  tool({
    name: "comment", roles: ["crew", "lead"], feature: "comments", core: [],
    description: "A page comment: show it and its conversation (since: after entry n), reply or mark it. A founder comment turn is an instruction on it. working when you start, one sent back too; fixed only once pushed to the integration branch; answered: a question that needs no change; ask asks the founder on it.",
    parameters: Type.Object({ ...COMMENT_FIELDS, action: Type.Enum([...COMMENT_ACTIONS, "move"]), team: opt("move: hand it to this team (name or id); note says why") }),
    listed: { crew: Type.Object(COMMENT_FIELDS) },
    async run(a, context) {
      const path = `/api/page-comments/${encodeURIComponent(a.id)}`;
      if (a.since !== undefined && a.action !== "show") refuse("since: only show takes it");
      if (a.team !== undefined && a.action !== "move") refuse("team: only move takes it");
      const cardless = a.title === undefined && !a.media?.length && !a.options?.length && a.recommend === undefined;
      if (a.action === "show" && (!cardless || a.explain !== undefined)) refuse("show takes only id and since");
      if (a.explain !== undefined && !["fixed", "declined", "answered"].includes(a.action)) refuse("explain goes with fixed, declined or answered");
      if (a.options?.length && a.action !== "ask") refuse("options belong on ask");
      if (a.options?.length === 1) refuse("options: one is not a choice; give 2 or more, or none");
      if ((a.options?.length ?? 0) > CARD_OPTIONS_MAX) refuse(`options: at most ${CARD_OPTIONS_MAX}`);
      if (a.recommend !== undefined && !a.options?.length) refuse("recommend needs options to recommend one of");
      if ((a.media?.length ?? 0) > CARD_MEDIA_MAX) refuse(`media: at most ${CARD_MEDIA_MAX} images and videos`);
      absolute("media", a.media?.map((m) => m.path));
      if (a.action === "show") {
        const thread = await context.request<PageCommentThread>("GET", path);
        const attached = thread.entries.some((e) => (a.since === undefined || e.n > a.since) && (e.images.length || e.card?.media.length));
        const { files } = attached ? await context.request<{ files: CommentFile[] }>("POST", `${path}/files`, { session: context.session }) : { files: [] };
        return said(JSON.stringify(shown(thread, a.since, files)));
      }
      if (a.action !== "working" && !a.note?.trim() && !(a.action === "reply" && a.media?.length)) refuse(`note: ${a.action} needs one (${a.action === "ask" ? "the question" : a.action === "fixed" ? "how it was fixed, in a few words" : a.action === "answered" ? "the answer" : a.action === "reply" ? "the reply" : a.action === "move" ? "why it moves" : "why it will not be fixed"})`);
      if (a.commit !== undefined && !COMMIT.test(a.commit)) refuse(`commit "${a.commit}" is not a commit hash`);
      if (a.action === "answered" && a.commit) refuse("an answer has no commit");
      url("url", a.url);
      if (a.action === "move") {
        if (!a.team?.trim()) refuse("team: move needs the team to hand it to");
        if (a.commit || a.url || a.explain !== undefined || !cardless) refuse("move takes only id, team and note");
        const out = await context.request<PageComment>("POST", `${path}/move`, { team: a.team, note: a.note, session: context.session });
        return receipt({ comment: out.id, status: out.status, moved_to: out.teamName });
      }
      if (a.action === "reply") {
        if (a.commit || a.url) refuse("a reply has no commit or url: say them in the note");
        const attached = await cardOf(a, context, true);
        const out = await context.request<PageComment>("POST", `${path}/reply`, { text: a.note ?? "", session: context.session, clientId: clientId(context), ...attached });
        return receipt({ comment: out.id, status: out.status, replied: true });
      }
      if (a.action === "ask") {
        const out = await context.request<PageComment>("POST", `${path}/ask`, { question: a.note, session: context.session, ...await cardOf(a, context) });
        return receipt({ comment: out.id, status: out.status, asked: true });
      }
      const out = await context.request<PageComment>("POST", `${path}/status`, { status: a.action, note: a.note, explain: a.explain, url: a.url, commit: a.commit, session: context.session, ...await cardOf(a, context) });
      return receipt({ comment: out.id, status: out.status, waiting_for: out.landing ? out.landing.branch : undefined });
    },
  }),
  tool({
    name: "crew_guide", roles: ["lead"], core: [], readOnly: true,
    description: "The founder's crew guide: harness, model and effort per kind of task. Read it before each start; it changes.",
    parameters: Type.Object({}),
    async run(_args, context) { return said((await context.client.crew({ tools: true })).text); },
  }),
  tool({
    name: "crew_start", roles: ["lead"], core: [],
    description: "Start a crew member on the crew guide's rule for its task, in its own worktree, with its task and Writes line.",
    parameters: Type.Object({
      task: str(),
      rule: str("the guide's rule number, or otherwise"),
      writes: Type.Array(str(), { description: "globs of its own files" }),
      slug: opt("its worktree's name"),
      shared: Type.Optional(Type.Boolean({ description: "in your checkout instead, with you" })),
    }),
    async run(a, context) {
      const s = await context.client.crewStart({ task: a.task, rule: a.rule, writes: a.writes, ...(a.slug ? { slug: a.slug } : {}), ...(a.shared ? { shared: true } : {}) }, { timeoutMs: 120_000 });
      return receipt({ name: s.name, runs: `${s.model}, ${s.effort} effort, in ${s.harness}`, talk: s.talk, worktree: s.worktree?.path ?? "your checkout", ...(s.worktree?.devServer ? { url: s.worktree.devServer.url } : {}), task: "sent as your message, typed once it is ready", thread: s.thread });
    },
  }),
  tool({
    name: "crew_finish", roles: ["lead"], core: [],
    description: "Once a member's work has landed: end its session, remove its worktree, branch and port (shared: close its pane). Refused while anything there is unlanded or running.",
    parameters: Type.Object({ member: str("its worktree or name") }),
    async run(a, context) {
      const done = await context.client.crewFinish({ member: a.member }, { timeoutMs: 120_000 });
      return receipt({ ok: done.ok, note: done.note });
    },
  }),
  tool({
    name: "crew_revive", roles: ["lead"], core: [],
    description: "Bring back a member in its conversation: one a restart or a refused finish cut, or in a revived project one finished.",
    parameters: Type.Object({ member: str() }),
    async run(a, context) {
      const back = await context.client.crewRevive({ member: a.member }, { timeoutMs: 120_000 });
      return receipt({ name: back.name, note: back.note });
    },
  }),
  tool({
    name: "unlanded", roles: ["lead"], core: [],
    description: "Your team's unlanded work: see it, hold its reminders with a reason, or release them.",
    parameters: Type.Object({
      action: Type.Enum(["see", "hold", "release"]), path: opt("the worktree; yours by default"), why: opt("hold: why it must not land yet"),
    }),
    async run({ action, path, why }, context) {
      if (action === "hold" && !why?.trim()) refuse("why is empty: a hold says why the work must not land yet");
      if (action !== "hold" && why !== undefined) refuse("why goes with hold");
      absolute("path", path === undefined ? [] : [path]);
      const r = await context.request<UnlandedAnswer>("POST", "/api/agent/unlanded", {
        session: context.session, action: action === "see" ? "list" : action, ...(why ? { reason: why } : {}), ...(path && action !== "see" ? { path } : {}),
      });
      if (action === "see") return receipt({ unlanded: unlandedShown(path ? r.items.filter((w) => w.checkout === path) : r.items) });
      return receipt({ path: r.checkout, held: r.held ?? false });
    },
  }),
  tool({
    name: "lane_status", roles: ["lead"], feature: "lanes", core: [], readOnly: true,
    description: "Your standing lanes: each one's state, holder and who it can be recovered onto.",
    parameters: Type.Object({ project: opt(), lane: opt("with project: checked now") }),
    async run(a, context) {
      const lanes = a.project && a.lane ? [await context.request<StandingLane>("POST", lanePath(a.project, a.lane, "check"), {})]
        : (await context.request<StandingLane[]>("GET", "/api/lanes")).filter((l) => !a.project || l.project === a.project);
      return receipt({ lanes: lanes.map(laneShown) });
    },
  }),
  tool({
    name: "lane_recover", roles: ["lead"], feature: "lanes", core: [],
    description: "Attach a disconnected lane to a session running in its worktree, by its project's attach command. Never renames anyone or changes a lead.",
    parameters: Type.Object({ project: str(), lane: str(), to: str("as lane_status names them") }),
    async run(a, context) {
      const now = await context.request<StandingLane>("POST", lanePath(a.project, a.lane, "check"), {});
      const target = now.candidates.find((c) => c.name.toLowerCase() === a.to.trim().toLowerCase());
      if (!target) refuse(`${a.to} does not run in ${now.worktree}${now.candidates.length ? `; who does: ${now.candidates.map((c) => c.name).join(", ")}` : "; nobody to recover it onto runs there"}`);
      return receipt(laneShown(await context.request<StandingLane>("POST", lanePath(a.project, a.lane, "recover"), { agentId: target!.agentId }, { timeoutMs: 180_000 })));
    },
  }),
  tool({
    name: "pipeline_status", roles: ["crew", "lead"], feature: "pipeline", core: [], readOnly: true,
    description: "Your team's pipeline run and each step's state and needs.",
    parameters: Type.Object({ run: opt() }),
    async run(a, context) {
      return said((await context.request<PipelineStatus>("POST", "/api/agent/pipeline/status", { session: context.session, runId: a.run })).text);
    },
  }),
  tool({
    name: "pipeline_step", roles: ["crew", "lead"], feature: "pipeline", core: [],
    description: "Your step: report it, or done with its evidence; check runs its named commands at the candidate (complete: done if all pass).",
    parameters: Type.Object({
      run: str(), node: str(), action: Type.Enum(["report", "done", "check"]), notes: opt("check writes its own"),
      report_file: opt("absolute path"), complete: Type.Optional(Type.Boolean()),
    }),
    async run(a, context) {
      const notes = a.notes?.trim() ?? "";
      if (a.action !== "check" && !notes) refuse(`notes are empty: ${a.action} needs notes, what you did and its result (only check writes its own)`);
      absolute("report_file", a.report_file === undefined ? undefined : [a.report_file]);
      const status = await context.request<PipelineStatus>("POST", "/api/agent/pipeline/status", { session: context.session, runId: a.run });
      if (!status.run) refuse(`no pipeline run ${a.run}: pipeline_status lists yours`);
      const run = status.run!;
      let action: "report" | "done" = a.action === "check" ? "report" : a.action;
      let evidence: PipelineEvidenceInput[] = a.report_file ? [{ kind: "report", summary: notes, path: a.report_file }] : [];
      let checked: ChecksRan | null = null;
      if (a.action === "check") {
        if (!context.check) refuse("this session's tools cannot run a command here: record the check with report or done");
        try {
          checked = await context.check!(run, a.node, { how: "pipeline_step check {run, node}", refresh: status.repin ?? `pipeline_run branch {run: ${run.id}, candidate: HEAD}` });
        } catch (err) { refuse(err instanceof Error ? err.message : String(err)); }
        // A failing run is still recorded (as evidence that does not count); only a full pass may complete the step.
        action = a.complete && !checked!.failed ? "done" : "report";
        evidence = [...evidence, ...checked!.evidence];
      }
      const done = await context.request<PipelineRun>("POST", `/api/agent/pipeline/${action}`, {
        session: context.session, runId: a.run, clientId: clientId(context), expectedRevision: run.revision, nodeId: a.node,
        notes: notes || `Ran ${checked!.commands.join("; ")} at ${run.candidate.head.slice(0, 10)}`, evidence,
      });
      return receipt({
        run: done.id, revision: done.revision, step: done.steps.find((s) => s.nodeId === a.node)?.state,
        ...(checked ? { ran: checked.ran.map((r) => `${r.command}: exit ${r.exitCode} in ${(r.durationMs / 1000).toFixed(1)}s`) } : {}),
        ...(checked?.failed ? { failed: `${checked.failed}: recorded, but it does not count; fix it and check again`, output: checked.ran.at(-1)!.outputTail } : {}),
      });
    },
  }),
  tool({
    name: "pipeline_run", roles: ["lead"], feature: "pipeline", core: [],
    description: "Lead the run: start, branch (choices, re-pin, re-base) or abandon it, assign or reopen a step.",
    parameters: Type.Object({
      action: Type.Enum(["start", "branch", "assign", "reopen", "abandon"]),
      run: opt(), node: opt(), agent: opt("a member's name"), notes: opt("why"), select: paths("field=value"),
      base: opt(), candidate: opt("a commit, or HEAD"), checkout: opt(),
    }),
    async run(a, context) {
      const base = { session: context.session, clientId: clientId(context) };
      const notes = a.notes?.trim() ?? "";
      const need = (value: string | undefined, what: string): string => (value?.trim() ? value.trim() : refuse(`${a.action} needs ${what}`));
      const shown = (r: PipelineRun & { note?: string }) => receipt({ run: r.id, revision: r.revision, state: r.state, ...(a.node ? { step: r.steps.find((s) => s.nodeId === a.node)?.state } : {}), note: r.note });
      if (a.action === "start") {
        absolute("checkout", a.checkout === undefined ? undefined : [a.checkout]);
        return shown(await context.request<PipelineRun & { note?: string }>("POST", "/api/agent/pipeline/start", { ...base, checkout: a.checkout, base: a.base, candidate: a.candidate }));
      }
      const runId = need(a.run, "the run (pipeline_status lists yours)");
      if (a.action === "abandon") return shown(await context.request<PipelineRun>("POST", "/api/agent/pipeline/abandon", { ...base, runId, notes: need(notes, "notes: why") }));
      const status = await context.request<PipelineStatus>("POST", "/api/agent/pipeline/status", { session: context.session, runId });
      if (!status.run) refuse(`no pipeline run ${runId}: pipeline_status lists yours`);
      const expectedRevision = status.run!.revision;
      if (a.action === "branch") {
        const selections: Record<string, string | boolean> = {};
        for (const pair of a.select ?? []) {
          const split = pair.indexOf("=");
          if (split < 1) refuse(`select "${pair}" is not field=value, such as visible=true: a branch without it names each field to choose and its values`);
          const value = pair.slice(split + 1);
          selections[pair.slice(0, split)] = value === "true" ? true : value === "false" ? false : value;
        }
        // A re-base names no revision, as the CLI's: a retry must not take the ledger's newer one.
        return shown(await context.request<PipelineRun>("POST", "/api/agent/pipeline/branch", {
          ...base, runId, ...(a.base ? {} : { expectedRevision }), selections, rationale: need(notes, "notes: why"), notes, base: a.base, candidate: a.candidate,
        }));
      }
      const nodeId = need(a.node, "the step (node)");
      if (a.action === "reopen") return shown(await context.request<PipelineRun>("POST", "/api/agent/pipeline/reopen", { ...base, runId, expectedRevision, nodeId, notes: need(notes, "notes: why") }));
      const name = need(a.agent, "the member's name (agent)").toLowerCase();
      const world = await context.request<{ agents: Array<{ id: string; name: string; teamId: string | null }> }>("GET", "/api/world");
      const member = world.agents.find((m) => m.teamId === status.team.teamId && (m.id === a.agent!.trim() || m.name.toLowerCase() === name));
      if (!member) refuse(`${a.agent} is not on your team`);
      return shown(await context.request<PipelineRun>("POST", "/api/agent/pipeline/assign", { ...base, runId, expectedRevision, nodeId, agentId: member!.id }));
    },
  }),
];

/**
 * What a comment call carries besides its words, its files uploaded: a card, or for a reply with nothing but images
 * (`plain`) those images as they are, as `inbox comment` sends them.
 */
async function cardOf(a: { title?: string; media?: Array<{ path: string; caption?: string }>; options?: string[]; recommend?: string }, context: ToolContext, plain = false): Promise<Record<string, unknown>> {
  const files = (a.media ?? []).map((m) => ({ ...m, kind: isVideoFile(m.path) ? "video" as const : "image" as const }));
  if (a.title === undefined && !files.length && !a.options?.length) return {};
  const media: Array<{ id: string; caption?: string }> = [];
  for (const m of files) {
    const id = await uploadMedia((path, body, timeoutMs) => context.request("POST", path, body, { timeoutMs }), m, `media ${m.path}`).catch((err: unknown) => {
      if (err instanceof AgentClientError) throw err;
      return refuse((err as Error).message);
    });
    media.push({ id, ...(m.caption ? { caption: m.caption } : {}) });
  }
  if (plain && a.title === undefined && files.every((m) => m.kind === "image" && !m.caption)) return { images: media.map((m) => m.id) };
  return { card: { ...(a.title !== undefined ? { title: a.title } : {}), ...(media.length ? { media } : {}), ...(a.options?.length ? { options: a.options } : {}), ...(a.recommend ? { recommend: a.recommend } : {}) } };
}

/** A comment as `show` returns it: its state and its conversation, one entry each; with `since`, only the entries after n. Its images and videos are named as files. */
function shown(c: PageCommentThread, since: number | undefined, files: readonly CommentFile[]) {
  const media = (n: number) => files.filter((f) => f.entry === n).map(({ number, kind, caption, path }) => ({ number, kind, ...(caption ? { caption } : {}), path }));
  return {
    id: c.id, status: c.status, page: c.page.url ?? c.page.title, note: c.note, question: c.question, answer: c.answer, open: c.openUrl, commit: c.commit,
    entries: c.entries.filter((e) => since === undefined || e.n > since).map((e) => ({ n: e.n, at: e.at, by: e.from === "founder" ? "founder" : e.by ?? "team", kind: e.kind, text: e.text, ...(media(e.n).length ? { media: media(e.n) } : {}) })),
  };
}

/**
 * How often whoever serves a session's office tools (`inbox mcp`, the Pi extension) asks its seat again: an agent appointed
 * lead, or on a team that gains a pipeline after it started, has that seat's tools within this, and at once when it calls
 * a tool it was not served (inbox mcp) or starts a run (Pi).
 */
export const SEAT_REFRESH_MS = 15_000;

/** A seat as two servers compare it: its role and its features, in any order. */
export const seatKey = (seat: TalkSeat): string => `${seat.role}:${[...seat.features].sort().join(",")}`;

/** The tools a session of this role gets on a team with these features, in catalogue order. */
export function toolsFor(role: ToolRole, features: readonly TeamFeature[]): OfficeTool[] {
  return OFFICE_TOOLS.filter((t) => t.roles.includes(role) && (!t.feature || features.includes(t.feature)));
}

/**
 * Runs one call: arguments that do not fit the schema, and anything the handler or the office refuses (a 4xx), come back
 * as `{refused}` with what to fix; an office that cannot be reached is `{error}`. Both are results, never a throw.
 */
export async function runTool(tool: OfficeTool, args: unknown, context: ToolContext): Promise<ToolOutput> {
  const given = args ?? {};
  if (!Value.Check(tool.parameters, given)) {
    const first = [...Value.Errors(tool.parameters, given)][0];
    if (!first) return refused("arguments do not fit");
    const at = first.instancePath.slice(1).replaceAll("/", ".");
    const missing = first.keyword === "required" ? (first.params as { requiredProperties?: string[] }).requiredProperties ?? [] : [];
    return refused(missing.length ? missing.map((m) => `${at ? `${at}.` : ""}${m}: is required`).join("; ") : `${at || "arguments"}: ${first.message}`);
  }
  try { return await tool.run(given as Static<typeof tool.parameters>, context); }
  catch (err) {
    if (err instanceof Refused) return refused(err.message);
    if (err instanceof AgentClientError && (err.kind === "validation" || (err.kind === "http" && err.status !== undefined && err.status < 500))) return refused(err.message);
    return { text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }), isError: true };
  }
}
const refused = (why: string): ToolOutput => ({ text: JSON.stringify({ refused: why }), isError: true });
