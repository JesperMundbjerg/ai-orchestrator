// What every agent-side integration shares: how to reach the service, and how a reply reads
// when it lands in a conversation. The CLI, the Claude Code hook and the Pi extension use it.

import type { PendingReply, SessionInput } from "./types.ts";
import {
  agentOperations, switchStatusResponse, list, record, ValidationError,
  type Schema, type FieldProblem, type AgentOperations, type OperationInput, type OperationOutput,
} from "./agent-protocol.ts";
import { inboxCommand } from "./pipeline-cli.ts";
import { envelopeFor, render, tagLine, type Said } from "./envelope.ts";
import { limit } from "./patience.ts";

export function serviceUrl(): string {
  return process.env.INBOX_URL ?? `http://127.0.0.1:${process.env.INBOX_PORT ?? 4870}`;
}

const network = globalThis.fetch;
/** Refuses the real office to a test, where one that names no office would end up; a test's own stand-in for fetch calls nobody. */
export function reachable(url: string, fetcher: typeof fetch = globalThis.fetch): string {
  // Set by `node --test` in every file it runs, and handed on to what they start.
  if (process.env.NODE_TEST_CONTEXT && fetcher === network && new URL(url).port === "4870") throw new AgentClientError("A test never calls the real office (port 4870): set INBOX_URL to its own", { kind: "validation", code: "real_office_in_test" });
  return url;
}

export type ClientErrorKind = "http" | "transport" | "timeout" | "cancelled" | "protocol" | "validation";
/** Recovery never needs to parse English: HTTP failures preserve status/code/details. */
export class AgentClientError extends Error {
  readonly kind: ClientErrorKind;
  readonly status: number | undefined;
  readonly code: string;
  readonly details: FieldProblem[] | undefined;
  constructor(message: string, info: { kind: ClientErrorKind; status?: number; code: string; details?: FieldProblem[]; cause?: unknown }) {
    super(message, { cause: info.cause });
    this.name = "AgentClientError";
    this.kind = info.kind;
    this.status = info.status;
    this.code = info.code;
    this.details = info.details;
  }
}
export interface RequestOptions { signal?: AbortSignal; timeoutMs?: number }
export interface AgentClientOptions {
  baseUrl?: string;
  session?: SessionInput;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** How long a write waits when the call names no limit; `timeoutMs` when left out. The command and the tools pass AGENT_WAIT_MS. */
  writeTimeoutMs?: number;
  /** The limit of the one retry a read or a `say` that timed out gets; at least three times the first limit. */
  retryTimeoutMs?: number;
  /** A 503 `git_pending` (the office is still reading the checkout from Git) is asked again this often, in ms; sooner at first. */
  gitPendingRetryMs?: number;
  /** ...for at most this long in all, in ms; then the office's own message is the error. */
  gitPendingBudgetMs?: number;
}
type ClientInput<K extends keyof AgentOperations> = OperationInput<K> extends { session: SessionInput }
  ? Omit<OperationInput<K>, "session"> & { session?: SessionInput } : OperationInput<K>;
type NamedMethod<K extends keyof AgentOperations> = {} extends ClientInput<K>
  ? (input?: ClientInput<K>, options?: RequestOptions) => Promise<OperationOutput<K>>
  : (input: ClientInput<K>, options?: RequestOptions) => Promise<OperationOutput<K>>;
export type AgentClient = { [K in keyof AgentOperations]: NamedMethod<K> } & {
  switchStatus(id: string, options?: RequestOptions): Promise<OperationOutput<"switchAgent">>;
  switches(options?: RequestOptions): Promise<OperationOutput<"switchAgent">[]>;
};

function errorDetails(v: unknown): FieldProblem[] | undefined {
  if (!Array.isArray(v) || !v.every((d) => d && typeof d === "object" && typeof d.path === "string" && typeof d.message === "string")) return undefined;
  return v.map((d) => ({ path: d.path, message: d.message }));
}
/** Calls that only read: a GET, and the two POSTs that fetch the caller's brief and the crew. After a timeout only these and a `say` are asked again. */
const READ_ONLY_POSTS = new Set(["/api/agent/team", "/api/agent/crew"]);
/** A message with a client id is stored once however often it is sent (server/messages.ts byClientId, inbox.ts replyOnItem). */
const SAY = "/api/agent/say";
const hasClientId = (body: unknown) => typeof (body as { clientId?: unknown } | null)?.clientId === "string" && (body as { clientId: string }).clientId !== "";
/** What a `say` nobody answered is: neither sent nor failed, and sent again in a new call it could arrive twice. */
export const SAY_UNANSWERED = "the office did not answer in time. Your message may have arrived; check before sending it again";
/**
 * How long a write from an agent's command or tool waits for the office. After a timeout the agent cannot know whether it was
 * done, and asks again or gives up: on a loaded Mac the office stored messages 28 to 33 s after they were sent (24 Dec 2026),
 * when their senders had given up at about 20 s and sent them once more. An office that is down refuses at once, so only a slow one costs the wait. Not for a
 * caller that must be quick (a harness hook, the delivery guard, a poll): those keep the short limit.
 */
export const AGENT_WAIT_MS = 30_000;
/** A read or a `say` that timed out is tried once more with at least this long, as a loaded office answers late rather than not at all. */
const RETRY_TIMEOUT_MS = 15_000;
/** The office cannot answer yet: it is still reading the checkout from Git, or, just started, picking up its sessions. */
const PENDING = new Set(["git_pending", "office_starting"]);
/** Nothing was decided or written on such an answer, so any call (a write too) is asked again, the same body and clientId. */
const GIT_PENDING_RETRY_MS = 2_000;
/** The first tries come sooner, each wait twice the last: the office often misses its own short wait by a few ms, and the guard on every push must not sleep 2 s for that. */
const GIT_PENDING_FIRST_MS = 125;
/** 12 s, so the retries end inside an older install's 15 s harness hook. */
const GIT_PENDING_BUDGET_MS = 12_000;
const pendingAnswer = (err: unknown) => err instanceof AgentClientError && err.kind === "http" && err.status === 503 && PENDING.has(err.code);
/** Waits ms, or rejects at once when the caller cancels. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done, fail) => {
    if (signal?.aborted) return fail(new AgentClientError("inbox request cancelled", { kind: "cancelled", code: "cancelled", cause: signal.reason }));
    const stop = () => { clearTimeout(timer); fail(new AgentClientError("inbox request cancelled", { kind: "cancelled", code: "cancelled", cause: signal!.reason })); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); done(); }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

function transport(options: AgentClientOptions) {
  // Resolve once, not a process-global environment lookup on each request.
  const baseUrl = (options.baseUrl ?? serviceUrl()).replace(/\/+$/, "");
  const fetcher = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? limit(5000);
  const writeTimeoutMs = options.writeTimeoutMs ?? timeoutMs;
  const readOnly = (method: string, path: string) => method === "GET" || (method === "POST" && READ_ONLY_POSTS.has(path));
  const attempt = async (method: string, path: string, body: unknown, request: RequestOptions, responseSchema: Schema<unknown> | undefined, ms: number): Promise<unknown> => {
    let encoded: string | undefined;
    try { encoded = method === "GET" ? undefined : JSON.stringify(body); }
    catch (err) { throw new AgentClientError("request body is not JSON-serializable", { kind: "validation", code: "invalid_request", cause: err }); }
    const timeout = AbortSignal.timeout(ms);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    let res: Response | undefined;
    try {
      signal.throwIfAborted();
      res = await fetcher(reachable(`${baseUrl}${path}`, fetcher), {
        method, ...(method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: encoded }), signal,
      });
      const raw = await res.text();
      let out: unknown;
      let parseError: unknown;
      try { out = JSON.parse(raw); } catch (err) { parseError = err; }
      if (!res.ok) {
        const envelope = out && typeof out === "object" && !Array.isArray(out) ? out as Record<string, unknown> : {};
        throw new AgentClientError(typeof envelope.error === "string" ? envelope.error : `inbox answered ${res.status}`, {
          kind: "http", status: res.status, code: typeof envelope.code === "string" ? envelope.code : "http_error", details: errorDetails(envelope.details),
        });
      }
      if (parseError) throw new AgentClientError("inbox returned invalid JSON", { kind: "protocol", status: res.status, code: "invalid_response", cause: parseError });
      if (!responseSchema) return out; // legacy arbitrary-path escape hatch
      try { return responseSchema.parse(out, "response"); }
      catch (err) {
        throw new AgentClientError(err instanceof Error ? err.message : "invalid inbox response", {
          kind: "protocol", status: res.status, code: "invalid_response", details: err instanceof ValidationError ? err.details : undefined, cause: err,
        });
      }
    } catch (err) {
      if (err instanceof AgentClientError) throw err;
      const kind = request.signal?.aborted ? "cancelled" : timeout.aborted ? "timeout" : "transport";
      throw new AgentClientError(kind === "cancelled" ? "inbox request cancelled" : kind === "timeout" ? "inbox request timed out" : "could not reach inbox", {
        kind, status: res?.status, code: kind === "transport" ? "transport_error" : kind, cause: err,
      });
    }
  };
  const once = async (method: string, path: string, body: unknown, request: RequestOptions, responseSchema: Schema<unknown> | undefined, ms: number): Promise<unknown> => {
    try {
      return await attempt(method, path, body, request, responseSchema, ms);
    } catch (err) {
      // A read that timed out is asked once more, with longer. Never a write, it may have been done; except a `say` with a
      // client id: the same body again gets the message the first one stored, or stores it now.
      if (!(err instanceof AgentClientError) || err.kind !== "timeout") throw err;
      const say = method === "POST" && path === SAY;
      const again = readOnly(method, path) || (say && hasClientId(body));
      let last = err;
      if (again && !request.signal?.aborted) {
        try { return await attempt(method, path, body, request, responseSchema, Math.max(options.retryTimeoutMs ?? RETRY_TIMEOUT_MS, ms * 3, say ? writeTimeoutMs : 0)); }
        catch (second) {
          // An answer the office gave, a refusal too, is the answer. Without one, the first may still have been stored.
          if (!say || !(second instanceof AgentClientError) || second.status !== undefined) throw second;
          last = second;
        }
      }
      if (!say) throw last;
      throw new AgentClientError(SAY_UNANSWERED, { kind: last.kind, code: "say_unanswered", cause: last });
    }
  };
  const retryMs = options.gitPendingRetryMs ?? GIT_PENDING_RETRY_MS;
  const budgetMs = options.gitPendingBudgetMs ?? GIT_PENDING_BUDGET_MS;
  return async (method: string, path: string, body: unknown, request: RequestOptions = {}, responseSchema?: Schema<unknown>): Promise<unknown> => {
    // A read and a `say` with an id are asked again when the first try times out, so their first try stays short.
    const ms = request.timeoutMs ?? (readOnly(method, path) || (path === SAY && hasClientId(body)) ? timeoutMs : writeTimeoutMs);
    if (!Number.isSafeInteger(ms) || ms < 0) throw new AgentClientError("timeoutMs: must be a non-negative integer", { kind: "validation", code: "invalid_request" });
    const until = Date.now() + budgetMs;
    let wait = Math.min(GIT_PENDING_FIRST_MS, retryMs);
    for (;;) {
      try { return await once(method, path, body, request, responseSchema, ms); }
      catch (err) {
        // A cold office cache: ask again shortly; past the budget the office's own message is the answer.
        if (!pendingAnswer(err) || Date.now() + wait > until) throw err;
        await pause(wait, request.signal);
        wait = Math.min(wait * 2, retryMs);
      }
    }
  };
}

/** Named, decoded operations; session identity can be supplied per instance or per call.
 * Mutations are never automatically retried. Keep the same clientId on an explicit replay. */
export function createAgentClient(options: AgentClientOptions = {}): AgentClient {
  const send = transport(options);
  const session = options.session ? { ...options.session } : undefined;
  const methods = Object.fromEntries(Object.entries(agentOperations).map(([name, op]) => [name, async (input: unknown = {}, request?: RequestOptions) => {
    let body: unknown;
    try { body = op.request.parse({ ...(session ? { session } : {}), ...record.parse(input) }); }
    catch (err) {
      throw new AgentClientError(err instanceof Error ? err.message : "invalid request", {
        kind: "validation", code: "invalid_request", details: err instanceof ValidationError ? err.details : undefined, cause: err,
      });
    }
    return send(op.method, op.path, body, request, op.response);
  }]));
  // The map's method types derive from the same operation schemas used for decoding above.
  return {
    ...methods,
    switchStatus: async (id: string, request?: RequestOptions) => {
      if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw new AgentClientError("id: must be a switch id", { kind: "validation", code: "invalid_request" });
      return send("GET", `/api/world/switches/${id}`, undefined, request, switchStatusResponse);
    },
    switches: (request?: RequestOptions) => send("GET", "/api/world/switches", undefined, request, list(switchStatusResponse)),
  } as AgentClient;
}

function legacyResponse(method: string, path: string): Schema<unknown> | undefined {
  const known = Object.values(agentOperations).find((op) => op.method === method && op.path === path);
  if (known) return known.response;
  if (method === "GET" && /^\/api\/world\/switches\/[\w-]+$/.test(path)) return switchStatusResponse;
  if (method === "GET" && path === "/api/world/switches") return list(switchStatusResponse);
  return undefined;
}
/** Compatibility escape hatches for existing CLI/extensions. Prefer the named client. */
/** The agent API by path, for routes with no named operation (page comments, pipeline): the same transport, retries and errors. */
export type AgentRequest = <T>(method: "GET" | "POST", path: string, body?: unknown, request?: RequestOptions) => Promise<T>;
export function createAgentRequest(options: AgentClientOptions = {}): AgentRequest {
  const send = transport(options);
  return async <T>(method: "GET" | "POST", path: string, body?: unknown, request?: RequestOptions) =>
    await send(method, path, body, request, legacyResponse(method, path)) as T;
}
/** A POST of the command's. With no limit named, a write waits AGENT_WAIT_MS. */
export async function call<T>(path: string, body: unknown, timeoutMs?: number): Promise<T> {
  return await transport(timeoutMs === undefined ? { writeTimeoutMs: limit(AGENT_WAIT_MS) } : { timeoutMs })("POST", path, body, {}, legacyResponse("POST", path)) as T;
}
export async function get<T>(path: string, timeoutMs = limit(5000)): Promise<T> {
  return await transport({ timeoutMs })("GET", path, undefined, {}, legacyResponse("GET", path)) as T;
}
export const fetchReplies = (session: SessionInput, mode: "live" | "boundary" | "pull") =>
  createAgentClient({ session }).replies({ mode });
export const acknowledge = (session: SessionInput, deliveryId: string, error?: string) =>
  createAgentClient({ session }).acknowledge({ deliveryId, error });

const ACTION_LEAD: Record<PendingReply["action"], string> = {
  choose: "Decision",
  answer: "Answer",
  accept: "Milestone accepted",
  request_changes: "Changes requested",
  tried: "Tried it", // an old try-it reply, still handed over if one was queued
  discuss: "Message",
  settled: "Settled by the founder's marker verdicts",
};

/** What a settled milestone's turn is about on talk v2: the office settled it from the founder's marker verdicts. */
export const MARKERS_SETTLED_ABOUT = "marker-verdicts";

/** Why a settled milestone needs nothing more: it is not the founder's Accept, and it answers nothing else. */
const SETTLED_MEANS = "It left the founder's queue without an Accept and answers nothing else; anything more on a marker comes on its own comment.";

/** What a try-it request's answer is called: the user approved it, or it needs changes. */
const TRY_LEAD: Partial<Record<PendingReply["action"], string>> = { accept: "Approved", request_changes: "Needs changes" };

/** Attached images as the agent reads them: one absolute path per line, never the bytes, since the text may be typed into a terminal. */
export function imageLines(paths: string[]): string {
  return paths.map((p) => `Image: ${p}`).join("\n");
}

/** A key as a shell word: bare when it is safe, else single-quoted. */
const shellWord = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);

/**
 * A reply as the owning agent reads it: which request it answers, what was chosen, what was said. A Discuss message
 * is the founder writing on the item: it says exactly how to answer there, where the founder is waiting for it.
 */
export function formatReply(r: PendingReply): string {
  if (r.action === "settled") {
    return [`[Review inbox] Your milestone "${r.itemTitle}" (key ${r.itemKey}, revision ${r.revision}) is settled by the founder's verdicts on the markers it presents.`,
      "", r.text, "", SETTLED_MEANS].join("\n");
  }
  if (r.action === "discuss") {
    const lines = [`[Review inbox] The founder wrote on your ${r.itemType} request "${r.itemTitle}" (key ${r.itemKey}, revision ${r.revision}):`, "", r.text];
    if (r.images?.length) lines.push("", imageLines(r.images));
    const reply = `${inboxCommand(`reply ${shellWord(r.itemKey)}`)} "…"`;
    lines.push("", `The founder is waiting on the card for your answer. Answer on the item: ${reply}`,
      `Add --interim for a progress line while you work on it${r.itemType === "decide" ? "; add --settles when their words decide it (the options are retired)" : ""}. Revising the item answers too.`,
      "Their words authorize only what they say. Submit a new item for anything new.");
    return lines.join("\n");
  }
  const lines = [`[Review inbox] Reply to your ${r.itemType} request "${r.itemTitle}" (key ${r.itemKey}, revision ${r.revision}).`];
  const lead = (r.itemType === "try" ? TRY_LEAD[r.action] : undefined) ?? ACTION_LEAD[r.action];
  if (r.action === "choose") lines.push(`${lead}: ${r.choiceLabel ?? r.choice}`);
  else if (r.action === "answer") lines.push(`${lead}: ${r.text}`);
  else lines.push(`${lead}.`);
  if (r.text && r.action !== "answer") lines.push("", r.text);
  if (r.images?.length) lines.push("", imageLines(r.images));
  if (r.text && r.action !== "answer") lines.push("", `To answer their note on the item: ${inboxCommand(`reply ${shellWord(r.itemKey)}`)} "…"`);
  lines.push("", "The founder's answer: it authorizes only what it says. Submit a new item for anything new.");
  return lines.join("\n");
}

/** A verdict as an answer turn's `choice=`: what the founder chose on a try or a milestone. A decision's is its option. */
const VERDICT: Partial<Record<PendingReply["action"], string>> = { accept: "accept", request_changes: "request changes", tried: "tried" };

/**
 * A reply as a session on talk v2 reads it: one tag line from the office's record of the item (`kind=answer` with
 * item, revision and choice; the founder's words on an open item, Discuss, are a message on the item) and the founder's
 * own words. What it authorizes is said once, in the rules; it is answered with `say` on its thread.
 */
export function replyTurn(r: PendingReply): string {
  // The office settled it from the founder's verdicts: its notice, never an answer of the founder's.
  if (r.action === "settled") {
    return render(envelopeFor("notice", r.thread ?? "?", { by: "office", about: MARKERS_SETTLED_ABOUT }),
      `Milestone ${r.itemKey} (revision ${r.revision}) is settled by the founder's verdicts on the markers it presents. ${r.text} ${SETTLED_MEANS}`);
  }
  const choice = r.action === "choose" ? (r.choiceLabel ?? r.choice ?? undefined) : VERDICT[r.action];
  const said: Said = { by: "founder", item: { key: r.itemKey, revision: r.revision }, ...(choice ? { choice } : {}) };
  const envelope = envelopeFor(r.action === "discuss" ? "message" : "answer", r.thread ?? "?", said);
  const body = [r.text, r.images.length ? imageLines(r.images) : ""].filter(Boolean).join("\n\n");
  return body ? render(envelope, body) : tagLine(envelope);
}
