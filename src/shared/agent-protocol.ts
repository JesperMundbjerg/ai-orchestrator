// The agent wire contract, shared by the HTTP boundary and injectable client. Existing
// unversioned paths remain aliases for this contract. Unknown object fields are retained:
// older services ignore additions, but every known field is validated without coercion.
import {
  HARNESSES, ITEM_TYPES, ITEM_STATES, REPLY_ACTIONS, REPLY_STATES, MESSAGE_KINDS,
  DELIVERY_STATES, WORK_STATES, AGENT_BACKENDS, PERMISSION_ROUTES, TEAM_FEATURES, REPORT_STATUSES,
  type SessionInput, type SubmitInput, type ActivityInput, type ActivityEvent,
  type EffortReport, type SubmitResult, type PendingReply, type Task, type Item,
  type Reply, type Message, type Work, type TeamBrief, type AgentSwitch, type PendingMessage, type MessageAck, type ItemMessage, type HeldFinish,
} from "./types.ts";
import type { LimitReading } from "./usage.ts";
import { parsePage } from "./pages.ts";
import { COMMENT_ID } from "./pagecomments.ts";

export const AGENT_PROTOCOL_VERSION = 1;
export interface FieldProblem { path: string; message: string }
export interface ApiErrorBody {
  /** Kept for existing UI/CLI consumers. */
  error: string;
  /** Open string: domain-specific conflict codes may be added without changing transport. */
  code: string;
  details?: FieldProblem[];
  /** With `finish_running` on a project: the programs that hold its finish back, for the founder's dialog. */
  held?: HeldFinish;
}

export class ValidationError extends Error {
  readonly details: FieldProblem[];
  constructor(path: string, message: string) {
    super(`${path || "body"}: ${message}`);
    this.name = "ValidationError";
    this.details = [{ path: path || "body", message }];
  }
}
export interface Schema<T> { parse(input: unknown, path?: string): T }
export type Infer<S> = S extends Schema<infer T> ? T : never;
const schema = <T>(parse: (input: unknown, path: string) => T): Schema<T> => ({ parse: (input, path = "") => parse(input, path) });
export const fail = (path: string, message: string): never => { throw new ValidationError(path, message); };
const fieldPath = (path: string, key: string | number) => path ? `${path}.${key}` : String(key);
export const text = schema<string>((v, p) => typeof v === "string" ? v : fail(p, "must be a string"));
export const nonempty = schema<string>((v, p) => {
  const s = text.parse(v, p);
  return s.trim() ? s : fail(p, "must be a non-empty string");
});
export const boolean = schema<boolean>((v, p) => typeof v === "boolean" ? v : fail(p, "must be a boolean"));
export const number = schema<number>((v, p) => typeof v === "number" && Number.isFinite(v) ? v : fail(p, "must be a finite number"));
export const positiveInteger = schema<number>((v, p) => {
  const n = number.parse(v, p);
  return Number.isSafeInteger(n) && n > 0 ? n : fail(p, "must be a positive integer");
});
export const oneOf = <const T extends readonly (string | number)[]>(values: T): Schema<T[number]> => schema((v, p) =>
  values.some((x) => x === v) ? v as T[number] : fail(p, `must be one of ${values.join(", ")}`));
export const optional = <T>(s: Schema<T>): Schema<T | undefined> => schema((v, p) => v === undefined ? undefined : s.parse(v, p));
/** A field added to a response: absent from an older service, it reads as what that service meant by leaving it out. */
export const since = <T>(s: Schema<T>, before: T): Schema<T> => schema((v, p) => v === undefined ? before : s.parse(v, p));
/** A value of the first shape, else of the second. */
export const either = <A, B>(a: Schema<A>, b: Schema<B>): Schema<A | B> => schema((v, p) => {
  try {
    return a.parse(v, p);
  } catch (err) {
    if (err instanceof ValidationError) return b.parse(v, p);
    throw err;
  }
});
export const nullable = <T>(s: Schema<T>): Schema<T | null> => schema((v, p) => v === null ? null : s.parse(v, p));
export const list = <T>(s: Schema<T>): Schema<T[]> => schema((v, p) => {
  if (!Array.isArray(v)) return fail(p, "must be a list");
  return v.map((x, i) => s.parse(x, fieldPath(p, i)));
});
export const record = schema<Record<string, unknown>>((v, p) =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : fail(p, "must be an object"));
type Shape = Record<string, Schema<unknown>>;
type ObjectValue<S extends Shape> =
  { [K in keyof S as undefined extends Infer<S[K]> ? never : K]: Infer<S[K]> } &
  { [K in keyof S as undefined extends Infer<S[K]> ? K : never]?: Infer<S[K]> };
export const object = <S extends Shape>(fields: S): Schema<ObjectValue<S>> => schema((v, p) => {
  const source = record.parse(v, p);
  const out = { ...source };
  for (const [key, s] of Object.entries(fields)) {
    const value = s.parse(source[key], fieldPath(p, key));
    if (value !== undefined || Object.hasOwn(source, key)) out[key] = value;
  }
  // This assertion is confined to the decoder: each declared property was checked above.
  return out as ObjectValue<S>;
});
export const refine = <T>(s: Schema<T>, check: (v: T, p: string) => void): Schema<T> => schema((v, p) => {
  const out = s.parse(v, p); check(out, p); return out;
});
export const stringOr = <T>(s: Schema<T>, stringSchema: Schema<string> = text): Schema<string | T> => schema((v, p) =>
  typeof v === "string" ? stringSchema.parse(v, p) : s.parse(v, p));
export const httpUrl = refine(nonempty, (s, p) => {
  try {
    const url = new URL(s);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname) return;
  } catch { /* invalid URL */ }
  fail(p, "must be a complete http(s) URL");
});
export const timestamp = refine(nonempty, (s, p) => {
  if (!Number.isFinite(Date.parse(s))) fail(p, "must be a valid date/time");
});
const strings = list(text);
const maybeText = optional(text);
const nullText = nullable(text);

export const sessionSchema: Schema<SessionInput> = refine(object({
  harness: optional(oneOf(HARNESSES)), sessionId: optional(nonempty), cwd: maybeText, paneId: optional(nonempty),
}), (s, p) => {
  if (!(s.harness && s.sessionId) && !s.paneId) fail(p, "identify the session with harness and sessionId, or paneId");
});
export const effortReportSchema: Schema<EffortReport> = object({
  current: nonempty, levels: list(nonempty), result: optional(object({ id: nonempty, error: maybeText })),
});
// Tool input is otherwise opaque. Helper tools' calls are consumed by the service,
// so malformed entries must not reach activity bookkeeping as unchecked objects.
export function validateToolInput(tool: string | undefined, input: Record<string, unknown> | undefined, path: string): void {
  if ((tool === "agent" || tool === "agents") && Array.isArray(input?.calls)) list(record).parse(input.calls, `${path}.calls`);
}
export const eventSchema: Schema<ActivityEvent> = refine(object({
  kind: oneOf(["tool", "tool_end", "idle", "helper_start", "helper_stop", "model", "session_name", "effort"]),
  tool: maybeText, input: optional(record), callId: maybeText, helperId: maybeText, helperType: maybeText,
  model: optional(object({ id: nonempty, label: text })), sessionName: optional(nullText), effort: optional(effortReportSchema),
}), (e, p) => { if (e.kind === "tool") validateToolInput(e.tool, e.input, fieldPath(p, "input")); });
const pageString = refine(nonempty, (s, p) => {
  httpUrl.parse(parsePage(s).url, p);
});
const commentId = refine(nonempty, (s, p) => { if (!COMMENT_ID.test(s)) fail(p, "must be a page comment id (pc-…)"); });
export const submitSchema: Schema<SubmitInput> = object({
  session: sessionSchema,
  project: optional(object({ name: maybeText, root: maybeText, objective: maybeText })),
  task: optional(object({ title: maybeText, objective: maybeText })),
  item: object({
    key: maybeText, type: oneOf(ITEM_TYPES), title: nonempty, request: maybeText, context: maybeText, fixed: maybeText,
    recommendation: maybeText, check: maybeText, blocking: optional(boolean),
    options: optional(list(stringOr(object({ id: maybeText, label: maybeText, consequence: maybeText })))),
    preview: optional(stringOr(object({ url: optional(httpUrl), viewport: optional(nullable(oneOf(["desktop", "phone"]))), setup: maybeText }), httpUrl)),
    pages: optional(list(stringOr(object({ url: httpUrl, label: maybeText, look: maybeText }), pageString))),
    evidence: optional(list(refine(object({
      kind: optional(oneOf(["image", "video", "url", "document"])), path: optional(nonempty), url: optional(httpUrl),
      caption: maybeText, sourceRevision: maybeText,
    }), (e, p) => { if (!e.path && !e.url) fail(p, "needs a path or URL"); }))),
    markers: optional(list(commentId)), also: maybeText,
  }),
});
export const activitySchema: Schema<ActivityInput> = object({ session: sessionSchema, activity: maybeText, nextMilestone: maybeText, title: maybeText });
export const sessionRequestSchema = object({ session: sessionSchema });
export const repliesSchema = object({ session: sessionSchema, mode: optional(oneOf(["live", "boundary", "pull"])) });
export const ackSchema = object({ session: sessionSchema, deliveryId: nonempty, error: maybeText });
/** A session outside herdr collects its office messages; `deliveryId` may also be the message id. */
export const messagesSchema = repliesSchema;
export const messageAckSchema = ackSchema;
export const closeItemSchema = object({ session: sessionSchema, item: nonempty });
/** The owning agent answers on one of its items, by key or id: `interim` keeps its answer owed, `settles` retires a decision's options. */
export const itemReplySchema = object({ session: sessionSchema, item: nonempty, text: nonempty, clientId: optional(nonempty), interim: optional(boolean), settles: optional(boolean) });
export const paneSchema = object({ session: sessionSchema, paneId: nonempty });
/** A crew worktree (`inbox pane`, `inbox team checkout`): without a slug the office names it crew-N. */
export const worktreePaneSchema = object({ session: sessionSchema, slug: optional(nonempty) });
/** `inbox pane finish SLUG [--force]`: `worktree` is the slug, folder name or path of one of the caller's team's crew worktrees. */
export const worktreeFinishSchema = object({ session: sessionSchema, worktree: nonempty, force: optional(boolean) });
export const desktopTeamSchema = object({ session: sessionSchema, name: nonempty, purpose: optional(text) });
export const saySchema = object({
  session: sessionSchema, to: optional(nonempty), thread: optional(nonempty), text: nonempty, clientId: optional(nonempty),
  interim: optional(boolean), settles: optional(boolean), fyi: optional(boolean), urgent: optional(boolean),
});
/** A session says which talk protocol it reads (`inbox mcp` says 2 once it serves the office's tools). */
export const talkSchema = object({ session: sessionSchema, version: oneOf([1, 2]) });
/** `crew_start`: a member for one task on the crew guide's rule numbered `rule` (or otherwise), owning the files `writes` names. */
/** A lead finishes a member: its crew worktree (as `worktreeFinish`), or, for one working in the lead's checkout, its pane. */
export const crewFinishSchema = object({ session: sessionSchema, member: nonempty, force: optional(boolean) });
/** A lead moves a member, with its crew worktree, to another team: `member` as `crewFinish` takes it, `to` a team's name or id. */
export const crewMoveSchema = object({ session: sessionSchema, member: nonempty, to: nonempty });
/** The lead of a revived project brings back one of its finished crew, by name, with its own conversation. */
export const crewReviveSchema = object({ session: sessionSchema, member: nonempty });
export const crewStartSchema = object({
  session: sessionSchema, task: nonempty, rule: nonempty, writes: list(nonempty), slug: optional(nonempty), shared: optional(boolean),
});
/** The crew guide; `tools` prints it for a lead with the office's tools: each rule's number for crew_start, no commands. */
export const crewGuideSchema = object({ tools: optional(boolean) });
/** A crew member's report to its lead, in the six parts as fields. */
export const reportSchema = object({
  session: sessionSchema, status: oneOf(REPORT_STATUSES), changed: strings, why: nonempty, verified: strings,
  leftUndone: optional(text), needsOutside: optional(text), questions: optional(text), commit: optional(text), clientId: optional(nonempty),
});
export const handoffSchema = object({ session: sessionSchema, title: maybeText, summary: nonempty, to: maybeText, work: maybeText, clientId: optional(nonempty) });
export const reviewSchema = object({ session: sessionSchema, work: nonempty, verdict: oneOf(["accept", "changes"]), notes: maybeText,
  clientId: optional(nonempty), round: optional(positiveInteger) });
export const eventsSchema = object({ session: sessionSchema, events: optional(list(eventSchema)) });
export const effortSchema = object({ session: sessionSchema, report: effortReportSchema });
const resetsAt = schema<string | number | null>((v, p) => {
  if (v === null) return null;
  if (typeof v === "number") return number.parse(v, p);
  const s = text.parse(v, p);
  return s.trim() && Number.isFinite(Number(s)) ? s : timestamp.parse(s, p);
});
const creditsSchema = object({ hasCredits: nullable(boolean), unlimited: nullable(boolean), balance: nullable(number) });
export const limitReadingSchema: Schema<LimitReading> = object({
  window: optional(oneOf(["five_hour", "week"])), windowMinutes: optional(number), usedPercent: number, resetsAt: optional(resetsAt),
  credits: optional(creditsSchema),
});
export const usageSchema = object({ provider: oneOf(["claude", "codex"]), limits: list(limitReadingSchema) });
/** `handoff: false`: the old session is not asked; the office writes a factual handoff itself. */
export const switchOptions = { to: optional(oneOf(["claude", "pi"])), model: optional(nonempty), effort: optional(nonempty), handoff: optional(boolean) };
export const switchSchema = object({ agent: nonempty, ...switchOptions });
/** `agent`: its id, its office name, or the name its session was started under. */
export const agentModelSchema = object({ agent: nonempty, model: nonempty });
export const switchAllSchema = object({ from: oneOf(["claude", "pi"]), ...switchOptions });
export const emptySchema = object({});

export type RepliesRequest = Infer<typeof repliesSchema>;
export type AcknowledgeRequest = Infer<typeof ackSchema>;
export type SayRequest = Infer<typeof saySchema>;
export type ItemReplyRequest = Infer<typeof itemReplySchema>;
export type HandoffRequest = Infer<typeof handoffSchema>;
export type ReviewRequest = Infer<typeof reviewSchema>;
export type EventsRequest = Infer<typeof eventsSchema>;
export type UsageRequest = Infer<typeof usageSchema>;
export type EffortRequest = Infer<typeof effortSchema>;
export type SwitchRequest = Infer<typeof switchSchema>;
export type SwitchAllRequest = Infer<typeof switchAllSchema>;
export type { SessionInput, SubmitInput, ActivityInput, PendingReply, SubmitResult };

// Responses are decoded too: an HTTP 200 with HTML, null, or a malformed DTO is not success.
const optionSchema = object({ id: text, label: text, consequence: text });
const pageSchema = object({ url: text, label: text, look: text });
const previewSchema = object({ url: text, viewport: nullable(oneOf(["desktop", "phone"])), setup: text });
export const itemResponse: Schema<Item> = object({
  id: text, taskId: text, key: text, type: oneOf(ITEM_TYPES), revision: positiveInteger,
  title: text, request: text, context: text, fixed: optional(text), recommendation: text, options: list(optionSchema), check: text,
  preview: nullable(previewSchema), pages: list(pageSchema), blocking: boolean, state: oneOf(ITEM_STATES),
  snoozedUntil: nullText, backedAt: nullText, createdAt: text, updatedAt: text, presentedHead: optional(nullText),
});
export const replyResponse: Schema<Reply> = object({
  id: text, itemId: text, revision: positiveInteger, action: oneOf(REPLY_ACTIONS), choice: nullText, text,
  images: strings, state: oneOf(REPLY_STATES), error: nullText, createdAt: text, deliveredAt: nullText,
});
const pendingReplyResponse: Schema<PendingReply> = object({
  deliveryId: text, itemId: text, itemKey: text, itemTitle: text, itemType: oneOf(ITEM_TYPES), revision: positiveInteger,
  action: oneOf(REPLY_ACTIONS), choice: nullText, choiceLabel: nullText, text, images: strings, createdAt: text,
  thread: optional(text), turn: optional(text),
});
export const itemMessageResponse: Schema<ItemMessage> = object({
  id: text, itemId: text, revision: positiveInteger, kind: oneOf(["answer", "interim"]), settles: boolean, text, createdAt: text, seenAt: nullText,
});
export const taskResponse: Schema<Task> = object({
  id: text, projectId: text, title: text, objective: text, activity: text, nextMilestone: text,
  lastDecision: text, lastAcceptedMilestone: text, parked: boolean,
  binding: object({ harness: oneOf(HARNESSES), sessionId: text, cwd: nullText }),
  capabilities: object({ submit: boolean, reply: oneOf(["live", "boundary", "pull", "none"]), ack: boolean,
    openConversation: boolean, openPreview: boolean, interrupt: since(boolean, false), permissions: since(oneOf(PERMISSION_ROUTES), "terminal"),
    changeEffort: optional(object({ levels: strings })), effortUnavailable: maybeText }),
  presence: nullable(object({ source: oneOf(AGENT_BACKENDS), paneId: text, status: oneOf(["idle", "working", "blocked", "done", "unknown"]),
    name: nullText, title: nullText, seenAt: text })), createdAt: text, updatedAt: text,
});
export const messageResponse: Schema<Message> = object({
  id: text, kind: oneOf(MESSAGE_KINDS), fromAgentId: nullText, teamId: nullText, text, images: strings,
  workId: nullText, createdAt: text, deliveries: list(object({ agentId: text, state: oneOf(DELIVERY_STATES), error: nullText, updatedAt: text, onItsWay: optional(boolean), waits: optional(text) })),
  toFounder: boolean, fromOffice: optional(boolean), aboutAgentIds: optional(strings), allLeads: optional(boolean), thread: optional(text), fyi: optional(boolean), urgent: optional(boolean),
  report: optional(object({
    status: oneOf(REPORT_STATUSES), changed: strings, why: text, verified: strings,
    leftUndone: optional(text), needsOutside: optional(text), questions: optional(text), commit: optional(text),
  })),
});
const pendingMessageResponse: Schema<PendingMessage> = object({
  deliveryId: text, messageId: text, kind: oneOf(MESSAGE_KINDS), fromAgentId: nullText, fromName: text, teamId: nullText,
  text, images: strings, createdAt: text, prompt: text,
});
const messageAckResponse: Schema<MessageAck> = object({ deliveryId: text, messageId: text, state: oneOf(DELIVERY_STATES), error: nullText });
const workResponse: Schema<Work> = object({
  id: text, title: text, summary: text, fromAgentId: text, fromTeamId: nullText, toTeamId: text, state: oneOf(WORK_STATES),
  round: positiveInteger, reviewerId: nullText, notes: text, createdAt: text, updatedAt: text,
});
const switchResponse: Schema<AgentSwitch> = object({
  id: text, agentId: text, agentName: text, from: oneOf(HARNESSES), to: oneOf(HARNESSES), toLabel: text,
  model: text, effort: text, step: oneOf(["queued", "waiting", "handoff", "opening", "starting", "closing", "taking_over", "briefing", "done", "failed"]),
  says: text, handoff: nullText, error: nullText,
  batchId: nullText, startedAt: text, updatedAt: text,
});
const okResponse = object({ ok: boolean });
/** A crew worktree's dev server: the port the office handed it, the variable it is passed in, its address and start command. */
const devServerResponse = object({ port: positiveInteger, env: text, url: text, command: nullText });
const workResult = object({ work: workResponse, message: messageResponse });
export interface Operation<I, O> { method: "POST" | "GET"; path: string; request: Schema<I>; response: Schema<O> }
const post = <I, O>(path: string, request: Schema<I>, response: Schema<O>): Operation<I, O> => ({ method: "POST", path, request, response });
export const agentOperations = {
  submit: post("/api/agent/items", submitSchema, object({ itemId: text, taskId: text, revision: positiveInteger, changed: boolean, warnings: optional(strings), shown: optional(object({ comments: strings, notFixed: strings, pictures: number })) }) satisfies Schema<SubmitResult>),
  activity: post("/api/agent/activity", activitySchema, taskResponse),
  replies: post("/api/agent/replies", repliesSchema, list(pendingReplyResponse)),
  acknowledge: post("/api/agent/ack", ackSchema, replyResponse),
  messages: post("/api/agent/messages", messagesSchema, list(pendingMessageResponse)),
  acknowledgeMessage: post("/api/agent/messages/ack", messageAckSchema, messageAckResponse),
  team: post("/api/agent/team", sessionRequestSchema, object({ agentId: text, text, state: maybeText, brief: maybeText, talk: optional(object({ role: oneOf(["lead", "crew"]), features: list(oneOf(TEAM_FEATURES)) })) }) satisfies Schema<TeamBrief>),
  pane: post("/api/agent/pane", paneSchema, object({ recorded: boolean })),
  worktree: post("/api/agent/worktree", worktreePaneSchema, object({ paneId: text, path: text, branch: text, base: nullText, devServer: optional(nullable(devServerResponse)) })),
  worktreeFinish: post("/api/agent/worktree/finish", worktreeFinishSchema, object({ ok: boolean, note: text, closed: strings, left: strings })),
  hello: post("/api/agent/hello", sessionRequestSchema, object({ agentId: text, name: text, team: nullable(object({ id: text, name: text, path: nullText, branch: nullText })) })),
  createTeam: post("/api/agent/team/create", desktopTeamSchema, object({ team: object({ id: text, name: text, path: text, branch: text }) })),
  teamCheckout: post("/api/agent/team/checkout", worktreePaneSchema, object({ path: text, branch: text, base: nullText, devServer: optional(nullable(devServerResponse)) })),
  crew: post("/api/agent/crew", crewGuideSchema, object({ text })),
  crewStart: post("/api/agent/crew/start", crewStartSchema, object({
    name: text, paneId: text, harness: oneOf(HARNESSES), model: text, effort: text, talk: oneOf([1, 2]), thread: text,
    worktree: nullable(object({ paneId: nullText, path: text, branch: text, base: nullText, devServer: optional(nullable(devServerResponse)) })),
  })),
  crewFinish: post("/api/agent/crew/finish", crewFinishSchema, object({ ok: boolean, note: text, closed: strings, left: strings })),
  crewMove: post("/api/agent/crew/move", crewMoveSchema, object({
    ok: boolean, note: text, members: strings, worktree: text, branch: nullText, devPort: nullable(number),
    from: object({ id: text, name: text }), to: object({ id: text, name: text }), told: strings,
  })),
  crewRevive: post("/api/agent/crew/revive", crewReviveSchema, object({ ok: boolean, name: text, inOffice: boolean, path: text, branch: nullText, note: text })),
  say: post("/api/agent/say", saySchema, either(messageResponse, itemMessageResponse)),
  talk: post("/api/agent/talk", talkSchema, object({ agentId: text, talk: oneOf([1, 2]) })),
  report: post("/api/agent/report", reportSchema, messageResponse),
  events: post("/api/agent/events", eventsSchema, okResponse),
  usage: post("/api/agent/usage", usageSchema, object({ changed: boolean })),
  effort: post("/api/agent/effort", effortSchema, object({ request: nullable(object({ id: text, level: text })) })),
  handoff: post("/api/agent/handoff", handoffSchema, workResult),
  review: post("/api/agent/review", reviewSchema, workResult),
  withdraw: post("/api/agent/withdraw", closeItemSchema, itemResponse),
  resolve: post("/api/agent/resolve", closeItemSchema, itemResponse),
  reply: post("/api/agent/item-reply", itemReplySchema, itemMessageResponse),
  agentModel: post("/api/world/agent-model", agentModelSchema, object({ ok: boolean, agentName: text, model: text, was: nullText, effort: optional(text) })),
  switchAgent: post("/api/world/switches", switchSchema, switchResponse),
  switchAll: post("/api/world/switches/all-from", switchAllSchema, object({ batchId: text, switches: list(switchResponse), skipped: list(object({ name: text, why: text })) })),
};
export const switchStatusResponse = switchResponse;
export type AgentOperations = typeof agentOperations;
export type OperationInput<K extends keyof AgentOperations> = Infer<AgentOperations[K]["request"]>;
export type OperationOutput<K extends keyof AgentOperations> = Infer<AgentOperations[K]["response"]>;
