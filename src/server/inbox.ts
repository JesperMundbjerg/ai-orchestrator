// The inbox's domain: projects, tasks bound to agent sessions, review items with revisions,
// evidence, replies and their delivery. Every mutation records a history event and notifies
// `onChange`; nothing here knows about HTTP.

import type { DatabaseSync } from "node:sqlite";
import { afterCommit, atomic } from "./store/atomic.ts";
import { InboxError } from "./errors.ts";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, lstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  HARNESSES, ITEM_TYPES, REPLY_ACTIONS,
  type ActivityInput, type Binding, type Capabilities, type Evidence, type EvidenceInput, type Harness,
  type AgentGlance, type HistoryEvent, type InboxState, type Item, type ItemDetail, type ItemMessage, type ItemSummary, type ItemTalk, type Option,
  type PendingReply, type Presence, type Page, type Preview, type Project, type Reply, type ReplyAction,
  type SessionInput, type SubmitInput, type SubmitResult, type Task,
} from "../shared/types.ts";
import { MAX_PAGES, pageUrlProblem, parsePage } from "../shared/pages.ts";
import { consequenceProblem, MILESTONE_LIMIT } from "../shared/decision.ts";
import { Uploads } from "./uploads.ts";
import { presentedPoint, recordPresented } from "./unpresented.ts";
import { requestFingerprint } from "./fingerprint.ts";
import { founderDecision, presentedBy } from "./pipelines/approval.ts";
import { threadOf } from "../shared/thread.ts";
import { mintThread } from "./thread-ids.ts";

/**
 * Live session facts from the backend that runs a session (herdr, or the office's SDK sessions; agent-sources.ts
 * `cardSessions` is both); absent sessions simply have none.
 */
export interface PresenceSource {
  available(): boolean;
  forSession(harness: Harness, sessionId: string): Presence | null;
  /** The session behind a pane or handle, or null; a source that knows why there is none may refuse with that. */
  resolvePane(paneId: string): { harness: Harness; sessionId: string; cwd: string | null } | null;
}

// Re-exported for one release; import it from errors.ts.
export { InboxError };

/** A listener that polled within this window counts as live. */
const LISTENER_FRESH_MS = 15_000;
/** A reply picked up but not acknowledged within this window is shown as uncertain. */
export const ACK_GRACE_MS = 30_000;

const ATTACHABLE: Record<string, Evidence["kind"]> = {
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".webp": "image", ".gif": "image",
  ".pdf": "document", ".md": "document", ".txt": "document",
  ".mp4": "video", ".webm": "video", ".mov": "video",
};
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/** Hash copied evidence in bounded chunks, not one video-sized allocation. */
function fileHash(path: string): string {
  const fd = openSync(path, "r");
  try {
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytes: number;
    while ((bytes = readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, bytes));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));
const nullable = (v: unknown): string | null => (v == null ? null : String(v));

/** The inbox as the office floor reads it: `Inbox.officeInputs()`, or the whole `state()`. */
export type OfficeInputs = Pick<InboxState, "projects" | "tasks"> & {
  /** `awaitingAgent`: the founder wrote on it and the agent owes the answer, so the agent is not waiting on them. */
  items: ReadonlyArray<Pick<ItemSummary, "taskId" | "state" | "blocking"> & { awaitingAgent?: boolean }>;
  /** Recent conversation on items (`Inbox.itemTalk()`), for the agents' timelines. */
  talk?: ItemTalk[];
};

type ServedHandles = (session: Binding) => string | null;

/** office_settings: since when an agent's replies bring an answered card back to read; earlier ones never do. */
const REPLIES_SINCE = "item-replies.since";
/** The answers that are a choice: words written with one ask for the agent's reply (`Inbox.toRead`). */
const CHOICES: ReadonlySet<ReplyAction> = new Set(["choose", "accept", "request_changes"]);

/** How many lines of item conversation the office timelines get: the newest, both sides together. */
const ITEM_TALK_SHOWN = 200;

export class Inbox {
  private db: DatabaseSync;
  private filesDir: string;
  private presence: PresenceSource;
  private now: () => Date;
  private claimOwner = randomUUID();
  /** When this database first ran with replies to read. */
  private readonly repliesSince: string;
  /** Images you paste into an answer or a message, kept beside the attachments in the data directory. */
  readonly uploads: Uploads;
  /** The office's assigned project, if known; otherwise the submitting session's worktree. */
  private readonly presentationPath: (session: Binding) => string | null;
  onChange: (reason: string) => void = () => {};
  /** Server-side inbox automation (Approve all), run after a submission commits (including replays). */
  private readonly onSubmitted: (itemId: string) => void;
  /** The office agent running a task, for an item's whose-turn line; null when the office does not know it. */
  private readonly agentOf: (taskId: string) => AgentGlance | null;
  /** The handle of the office's own session (sdk/sdk-source.ts) for a binding, or null: the office types into those itself. */
  private readonly officeSession: (session: Binding) => string | null;
  /** Read once per answer: the handle a session the office has run itself is served under, in place of its raw id; null for any other. */
  private readonly servedHandles: () => ServedHandles;

  constructor(db: DatabaseSync, filesDir: string, presence: PresenceSource, now: () => Date = () => new Date(), wiring: { presentationPath?: (session: Binding) => string | null; onSubmitted?: (itemId: string) => void; agentOf?: (taskId: string) => AgentGlance | null; officeSession?: (session: Binding) => string | null; servedHandles?: () => ServedHandles } = {}) {
    this.db = db;
    this.presentationPath = wiring.presentationPath ?? ((session) => session.cwd);
    this.onSubmitted = wiring.onSubmitted ?? (() => {});
    this.agentOf = wiring.agentOf ?? (() => null);
    this.officeSession = wiring.officeSession ?? (() => null);
    this.servedHandles = wiring.servedHandles ?? (() => () => null);
    this.filesDir = filesDir;
    this.presence = presence;
    this.now = now;
    mkdirSync(filesDir, { recursive: true });
    this.uploads = new Uploads(join(filesDir, "..", "uploads"));
    this.db.prepare("INSERT OR IGNORE INTO office_settings (key, value, updated_at) VALUES (?, ?, ?)").run(REPLIES_SINCE, JSON.stringify(this.iso()), this.iso());
    this.repliesSince = JSON.parse(str((this.db.prepare("SELECT value FROM office_settings WHERE key = ?").get(REPLIES_SINCE) as Row).value)) as string;
    // A pane attempt belongs to the stopped process, not to a polling integration. Its
    // outcome is unknown: expose failure and require explicit Retry rather than reroute it.
    const interrupted = this.db.prepare(`SELECT r.*, i.task_id FROM replies r JOIN items i ON i.id = r.item_id
      WHERE r.state = 'queued' AND r.claim_transport IN ('pane', 'legacy')`).all() as Row[];
    if (interrupted.length) atomic(this.db, () => {
      const error = "The office restarted: pane delivery was not confirmed; it may have arrived. Retry may send it twice.";
      for (const row of interrupted) {
        this.db.prepare("UPDATE replies SET state = 'failed', error = ? WHERE id = ?").run(error, str(row.id));
        this.db.prepare("UPDATE items SET state = 'needs_attention', updated_at = ? WHERE id = ?").run(this.iso(), str(row.item_id));
        this.log("system", "reply.interrupted", { taskId: str(row.task_id), itemId: str(row.item_id) }, { deliveryId: str(row.id), error });
      }
    });
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private log(actor: HistoryEvent["actor"], kind: string, ids: { taskId?: string | null; itemId?: string | null }, detail: Record<string, unknown> = {}): void {
    this.db
      .prepare("INSERT INTO events (at, actor, task_id, item_id, kind, detail) VALUES (?, ?, ?, ?, ?, ?)")
      .run(this.iso(), actor, ids.taskId ?? null, ids.itemId ?? null, kind, JSON.stringify(detail));
  }

  // ── Sessions, projects, tasks ─────────────────────────────────────────────────────────

  /** A stable session identity from what the caller knows: named directly, or via its pane (or its handle, in the office). */
  resolveSession(input: SessionInput): Binding {
    if (input.harness && input.sessionId) {
      if (!HARNESSES.includes(input.harness)) throw new InboxError(400, `unknown harness "${input.harness}"`);
      return { harness: input.harness, sessionId: input.sessionId, cwd: input.cwd ?? null };
    }
    if (input.paneId) {
      const found = this.presence.resolvePane(input.paneId);
      if (found) return { ...found, cwd: input.cwd ?? found.cwd };
      throw new InboxError(409, `herdr pane ${input.paneId} has no agent session to bind to`);
    }
    throw new InboxError(400, "cannot identify the agent session: pass harness and sessionId, or run inside a herdr pane");
  }

  private upsertProject(input: SubmitInput["project"], cwd: string | null): string {
    const root = input?.root ?? cwd;
    const existing = root ? (this.db.prepare("SELECT id, objective FROM projects WHERE root = ?").get(root) as Row | undefined) : undefined;
    if (existing) {
      if (input?.objective && !existing.objective) {
        this.db.prepare("UPDATE projects SET objective = ? WHERE id = ?").run(input.objective, str(existing.id));
      }
      return str(existing.id);
    }
    const id = randomUUID();
    const name = input?.name ?? (root ? basename(root) : "Unsorted");
    this.db
      .prepare("INSERT INTO projects (id, name, root, objective, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, name, root, input?.objective ?? "", this.iso());
    this.log("agent", "project.registered", {}, { projectId: id, name });
    return id;
  }

  private taskRow(binding: Binding): Row | undefined {
    return this.db.prepare("SELECT * FROM tasks WHERE harness = ? AND session_id = ?").get(binding.harness, binding.sessionId) as Row | undefined;
  }

  private upsertTask(binding: Binding, project: SubmitInput["project"], task: SubmitInput["task"], fallbackTitle: string): string {
    const now = this.iso();
    const existing = this.taskRow(binding);
    if (existing) {
      const id = str(existing.id);
      if (task?.title || task?.objective || binding.cwd) {
        this.db
          .prepare("UPDATE tasks SET title = coalesce(?, title), objective = coalesce(?, objective), cwd = coalesce(?, cwd), updated_at = ? WHERE id = ?")
          .run(task?.title ?? null, task?.objective ?? null, binding.cwd, now, id);
      }
      return id;
    }
    const projectId = this.upsertProject(project, binding.cwd);
    const id = randomUUID();
    const title = task?.title ?? this.presence.forSession(binding.harness, binding.sessionId)?.name ?? fallbackTitle;
    this.db
      .prepare(`INSERT INTO tasks (id, project_id, title, objective, harness, session_id, cwd, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, projectId, title, task?.objective ?? "", binding.harness, binding.sessionId, binding.cwd, now, now);
    this.log("agent", "task.bound", { taskId: id }, { harness: binding.harness, sessionId: this.servedHandles()(binding) ?? binding.sessionId });
    return id;
  }

  // ── Agent protocol ────────────────────────────────────────────────────────────────────

  /** `bind` runs inside the submission's transaction, before approve-all can see the item. */
  submit(input: SubmitInput, bind?: (result: { itemId: string; revision: number }) => void): SubmitResult {
    const raw = input?.item;
    if (!raw || !ITEM_TYPES.includes(raw.type)) throw new InboxError(400, `item.type must be one of ${ITEM_TYPES.join(", ")}`);
    if (!raw.title?.trim()) throw new InboxError(400, "item.title is required");
    const binding = this.resolveSession(input.session ?? {});
    const fields = normalizeItem(raw);
    if (raw.type === "milestone") this.requireBriefMilestone(binding, raw.key?.trim() || slug(raw.title), fields);
    if (raw.type === "decide" && fields.options.length === 1) {
      throw new InboxError(400, "a decision with one option is not a choice: give two or more options, or none for an open question the user answers in words");
    }
    const unexplained = raw.type === "decide" ? consequenceProblem(fields.options) : null;
    if (unexplained) throw new InboxError(400, unexplained);
    if (raw.type === "decide" && !fields.options.length && fields.recommendation) {
      throw new InboxError(400, "a recommendation picks one of the options: give options, or drop it for an open question");
    }
    const attachments = (raw.evidence ?? []).map((e) => this.prepareEvidence(e));
    if (raw.type === "try" && !fields.preview && !attachments.some((a) => a.kind === "video" && a.file)) {
      throw new InboxError(400, "a try-it request needs a preview url or pages, or an attached video");
    }
    const point = presentedPoint(this.presentationPath({ ...binding, cwd: binding.cwd ?? nullable(this.taskRow(binding)?.cwd) }));
    const presenting = raw.type === "milestone" || raw.type === "try";
    // Showing a different commit is new evidence, even when the prose and attachments match.
    // Items without a `fixed` hash as they always did, so resubmitting one is still no change.
    const { fixed, ...unfixed } = fields;
    // The markers a milestone presents are part of what it shows; an item naming none hashes as it always did.
    const markers = [...new Set(raw.markers ?? [])].sort();
    const hash = sha256(JSON.stringify([fixed ? fields : unfixed, attachments.map((a) => [a.kind, a.sha256 ?? a.url, a.caption]), ...(presenting && point ? [point] : []), ...(markers.length ? [{ markers }] : [])]));

    const write = () => {
      const taskId = this.upsertTask(binding, input.project, input.task, raw.title.trim());
      const key = raw.key?.trim() || slug(raw.title);
      const now = this.iso();
      const existing = this.db.prepare("SELECT * FROM items WHERE task_id = ? AND key = ?").get(taskId, key) as Row | undefined;
      if (existing && str(existing.content_hash) === hash && str(existing.state) !== "withdrawn") {
        return { itemId: str(existing.id), taskId, revision: Number(existing.revision), changed: false };
      }
      const itemId = existing ? str(existing.id) : randomUUID();
      const revision = existing ? Number(existing.revision) + 1 : 1;
      const values = [fields.type, revision, fields.title, fields.request, fields.context, fields.fixed ?? "", fields.recommendation,
        JSON.stringify(fields.options), fields.check, fields.preview ? JSON.stringify(fields.preview) : null,
        fields.pages.length ? JSON.stringify(fields.pages) : null, fields.blocking ? 1 : 0, hash] as const;
      if (existing) {
        this.db
          .prepare(`UPDATE items SET type = ?, revision = ?, title = ?, request = ?, context = ?, fixed = ?, recommendation = ?, options = ?,
                    check_text = ?, preview = ?, pages = ?, blocking = ?, content_hash = ?, state = 'needs_attention', snoozed_until = NULL,
                    updated_at = ? WHERE id = ?`)
          .run(...values, now, itemId);
        // An answer written for the previous revision must not be applied to the changed item.
        const staled = this.db.prepare("UPDATE replies SET state = 'stale' WHERE item_id = ? AND state IN ('queued', 'failed')").run(itemId);
        this.log("agent", "item.revised", { taskId, itemId }, { revision, staleReplies: Number(staled.changes) });
      } else {
        this.db
          .prepare(`INSERT INTO items (type, revision, title, request, context, fixed, recommendation, options, check_text, preview, pages, blocking,
                    content_hash, id, task_id, key, state, created_at, updated_at, thread_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'needs_attention', ?, ?, ?)`)
          .run(...values, itemId, taskId, key, now, now, mintThread(this.db));
        this.log("agent", "item.submitted", { taskId, itemId }, { type: fields.type, title: fields.title });
      }
      recordPresented(this.db, itemId, point, presenting);
      this.db
        .prepare("INSERT INTO item_revisions (item_id, revision, snapshot, created_at) VALUES (?, ?, ?, ?)")
        .run(itemId, revision, JSON.stringify({ ...fields, presentedHead: point?.head ?? null }), now);
      for (const a of attachments) {
        this.db
          .prepare(`INSERT INTO evidence (id, item_id, revision, kind, file, url, sha256, caption, source_revision, captured_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(a.id, itemId, revision, a.kind, a.file, a.url, a.sha256, a.caption, a.sourceRevision, now);
      }
      this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, taskId);
      // Parking never hides something the founder must answer: a new or revised item brings its task back.
      if (str((this.db.prepare("SELECT parked FROM tasks WHERE id = ?").get(taskId) as Row).parked) === "1") {
        this.db.prepare("UPDATE tasks SET parked = 0 WHERE id = ?").run(taskId);
        this.log("system", "task.unparked", { taskId, itemId }, { reason: "new item" });
      }
      return { itemId, taskId, revision, changed: true };
    };
    const result = atomic(this.db, () => {
      const out = write();
      bind?.(out);
      return out;
    });
    this.onSubmitted(result.itemId);
    if (result.changed) this.onChange("item");
    return result;
  }

  /**
   * A new milestone is short: a context and a `fixed` of at most MILESTONE_LIMIT characters each, and `fixed` is required.
   * A revision of an older milestone that has no `fixed` and still gives none is left as it was.
   */
  private requireBriefMilestone(binding: Binding, key: string, fields: { context: string; fixed?: string }): void {
    const task = this.taskRow(binding);
    const existing = task ? this.db.prepare("SELECT type, fixed FROM items WHERE task_id = ? AND key = ?").get(str(task.id), key) as Row | undefined : undefined;
    if (existing && str(existing.type) === "milestone" && !str(existing.fixed ?? "") && !fields.fixed) return;
    const problem = milestoneProblem(fields);
    if (problem) throw new InboxError(400, problem);
  }

  /** Copies an explicitly attached file into the inbox's storage; nothing else is read. */
  private prepareEvidence(e: EvidenceInput): { id: string; kind: Evidence["kind"]; file: string | null; url: string | null; sha256: string | null; caption: string; sourceRevision: string } {
    const id = randomUUID();
    const caption = e.caption?.trim() ?? "";
    const sourceRevision = e.sourceRevision?.trim() ?? "";
    if (e.url) {
      if (!/^https?:\/\//i.test(e.url)) throw new InboxError(400, `evidence url must be http(s): ${e.url}`);
      return { id, kind: e.kind ?? "url", file: null, url: e.url, sha256: null, caption, sourceRevision };
    }
    if (!e.path) throw new InboxError(400, "evidence needs a path or a url");
    const ext = extname(e.path).toLowerCase();
    const kind = ATTACHABLE[ext];
    if (!kind || basename(e.path).startsWith(".")) throw new InboxError(400, `cannot attach ${basename(e.path)}: only images, MP4/WebM/MOV videos, PDFs, Markdown and text files`);
    if (e.kind === "video" && kind !== "video") throw new InboxError(400, `cannot attach ${basename(e.path)} as video: use MP4, WebM or MOV`);
    let stat;
    try {
      stat = lstatSync(e.path);
    } catch {
      throw new InboxError(400, `evidence file not found: ${e.path}`);
    }
    if (!stat.isFile()) throw new InboxError(400, `evidence is not a regular file: ${e.path}`);
    const limit = kind === "video" ? MAX_VIDEO_BYTES : MAX_ATTACHMENT_BYTES;
    if (stat.size > limit) throw new InboxError(400, `${kind === "video" ? "video" : "evidence"} file is larger than ${limit / (1024 * 1024)} MB: ${e.path}`);
    const file = `${id}${ext}`;
    copyFileSync(e.path, join(this.filesDir, file));
    return { id, kind, file, url: null, sha256: fileHash(join(this.filesDir, file)), caption, sourceRevision };
  }

  activity(input: ActivityInput): Task {
    const binding = this.resolveSession(input.session ?? {});
    const row = this.taskRow(binding);
    if (!row) throw new InboxError(404, "this session has no task yet; submit a review item first");
    const id = str(row.id);
    this.db
      .prepare("UPDATE tasks SET activity = coalesce(?, activity), next_milestone = coalesce(?, next_milestone), title = coalesce(?, title), updated_at = ? WHERE id = ?")
      .run(input.activity ?? null, input.nextMilestone ?? null, input.title ?? null, this.iso(), id);
    this.log("agent", "task.activity", { taskId: id }, { activity: input.activity, nextMilestone: input.nextMilestone });
    this.onChange("task");
    return this.served(this.task(id));
  }

  /**
   * Replies waiting for a session. `live` and `boundary` record how the session collects them,
   * which is what the UI reports as its reply route. A session the office runs itself is handed none at a turn boundary
   * (a project's committed hook calling `inbox hook`): the office types its replies in, each with the founder's origin.
   */
  pendingReplies(session: SessionInput, mode: "live" | "boundary" | "pull"): PendingReply[] {
    const binding = this.resolveSession(session);
    if (mode === "boundary" && this.officeSession(binding)) return [];
    const task = this.taskRow(binding);
    if (!task) return [];
    const now = this.iso();
    if (mode !== "pull") {
      const column = mode === "live" ? "listener_seen_at" : "boundary_seen_at";
      const wasLive = mode === "live" && isFresh(nullable(task.listener_seen_at), this.now());
      this.db.prepare(`UPDATE tasks SET ${column} = ? WHERE id = ?`).run(now, str(task.id));
      if (mode === "live" && !wasLive) this.onChange("task");
    }
    const rows = this.db
      .prepare(`SELECT r.*, i.key, i.title AS item_title, i.type AS item_type, i.options, i.thread_id AS item_thread
                FROM replies r JOIN items i ON i.id = r.item_id
                WHERE i.task_id = ? AND r.state = 'queued' AND (r.claim_transport IS NULL OR r.claim_transport = 'integration') ORDER BY r.created_at`)
      .all(str(task.id)) as Row[];
    // Integration re-polls retain their dedupe contract. Pane/unknown claims are excluded
    // by durable ownership, including after a process restart.
    const claim = this.db.prepare(`UPDATE replies SET claimed_at = coalesce(claimed_at, ?), claim_transport = 'integration'
      WHERE id = ? AND state = 'queued' AND (claim_transport IS NULL OR claim_transport = 'integration')`);
    return rows.filter((r) => claim.run(now, str(r.id)).changes > 0).map((r) => toPending(r, this.uploads));
  }

  /**
   * Replies the office may type into a session's herdr pane, or into a session the office runs itself, oldest first: queued
   * and never collected, for a session with no live integration (a hook hands replies over only at a turn boundary, which an
   * idle agent never reaches, and none to the office's own sessions). Whether the agent is free is for the typist to check.
   */
  typeable(): Array<{ paneId: string; reply: PendingReply }> {
    const rows = this.db
      .prepare(`SELECT r.*, i.key, i.title AS item_title, i.type AS item_type, i.options, i.thread_id AS item_thread, t.harness, t.session_id, t.listener_seen_at
                FROM replies r JOIN items i ON i.id = r.item_id JOIN tasks t ON t.id = i.task_id
                WHERE r.state = 'queued' AND r.claimed_at IS NULL AND r.claim_transport IS NULL ORDER BY r.created_at`)
      .all() as Row[];
    return rows.flatMap((r) => {
      if (isFresh(nullable(r.listener_seen_at), this.now())) return [];
      const harness = str(r.harness) as Harness;
      const sessionId = str(r.session_id);
      const paneId = this.presence.forSession(harness, sessionId)?.paneId ?? this.officeSession({ harness, sessionId, cwd: null });
      return paneId ? [{ paneId, reply: toPending(r, this.uploads) }] : [];
    });
  }

  /** Claims a reply for typing, so it is typed once and no hook or pull hands it over meanwhile. */
  claimTyping(deliveryId: string): boolean {
    return this.db.prepare("UPDATE replies SET claimed_at = ?, claim_transport = 'pane', claim_owner = ? WHERE id = ? AND state = 'queued' AND claimed_at IS NULL AND claim_transport IS NULL")
      .run(this.iso(), this.claimOwner, deliveryId).changes > 0;
  }

  /**
   * The office typed a claimed reply into the session's pane (herdr saw the agent take it up), or
   * could not. It settles like an integration's ack; a reply that changed meanwhile (overtaken by a
   * new revision) is left as it is.
   */
  typed(deliveryId: string, error?: string): void {
    const row = this.db.prepare("SELECT r.*, i.task_id FROM replies r JOIN items i ON i.id = r.item_id WHERE r.id = ?").get(deliveryId) as Row | undefined;
    if (!row || str(row.state) !== "queued" || row.claim_transport !== "pane" || row.claim_owner !== this.claimOwner) return;
    this.settle(row, error, "system", { via: "pane" });
    this.onChange("reply");
  }

  /** The owning session confirms a reply reached it (or reports that it could not take it). */
  acknowledge(session: SessionInput, deliveryId: string, error?: string): Reply {
    const binding = this.resolveSession(session);
    const row = this.db
      .prepare(`SELECT r.*, i.task_id FROM replies r JOIN items i ON i.id = r.item_id JOIN tasks t ON t.id = i.task_id
                WHERE r.id = ? AND t.harness = ? AND t.session_id = ?`)
      .get(deliveryId, binding.harness, binding.sessionId) as Row | undefined;
    if (!row) throw new InboxError(404, `no reply ${deliveryId} for this session`);
    if (str(row.state) === "delivered") return this.reply(deliveryId);
    if (str(row.state) !== "queued") throw new InboxError(409, `reply ${deliveryId} is ${str(row.state)}, not queued`);
    if (row.claim_transport === "pane" || row.claim_transport === "legacy") throw new InboxError(409, "this reply belongs to a pane attempt, not an integration");
    this.settle(row, error, "agent");
    this.onChange("reply");
    return this.reply(deliveryId);
  }

  /** A queued reply reached its session, or could not: a failed one returns its item to Needs you, with Retry. */
  private settle(row: Row, error: string | undefined, actor: HistoryEvent["actor"], detail: Record<string, unknown> = {}): void {
    const deliveryId = str(row.id);
    const itemId = str(row.item_id);
    atomic(this.db, () => {
      if (error) {
        this.db.prepare("UPDATE replies SET state = 'failed', error = ?, claimed_at = NULL WHERE id = ?").run(error, deliveryId);
        this.db.prepare("UPDATE items SET state = 'needs_attention', updated_at = ? WHERE id = ?").run(this.iso(), itemId);
        this.log(actor, "reply.failed", { taskId: str(row.task_id), itemId }, { deliveryId, error, ...detail });
      } else {
        this.db.prepare("UPDATE replies SET state = 'delivered', delivered_at = ? WHERE id = ?").run(this.iso(), deliveryId);
        const waiting = this.db.prepare("SELECT count(*) AS n FROM replies WHERE item_id = ? AND state = 'queued'").get(itemId) as Row;
        if (Number(waiting.n) === 0) {
          this.db.prepare("UPDATE items SET state = 'delivered', updated_at = ? WHERE id = ? AND state = 'answer_queued'").run(this.iso(), itemId);
        }
        this.log(actor, "reply.delivered", { taskId: str(row.task_id), itemId }, { deliveryId, ...detail });
      }
    });
  }

  /** The agent withdraws a request that no longer applies, or resolves one it has acted on. */
  closeItem(session: SessionInput, itemRef: string, outcome: "withdrawn" | "resolved", note?: string): Item {
    return this.setItemState(this.ownItem(session, itemRef), outcome, "agent", note ? { note } : {});
  }

  /** An item of the calling session's task, by id or key. */
  private ownItem(session: SessionInput, itemRef: string): string {
    const binding = this.resolveSession(session);
    const task = this.taskRow(binding);
    const row = task
      ? (this.db.prepare("SELECT id FROM items WHERE task_id = ? AND (id = ? OR key = ? OR thread_id = ?)").get(str(task.id), itemRef, itemRef, itemRef) as Row | undefined)
      : undefined;
    if (!row) throw new InboxError(404, `no item "${itemRef}" for this session`);
    return str(row.id);
  }

  /** Whether a thread is a founder item's: `say` on it answers on the item. */
  isItemThread(thread: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM items WHERE thread_id = ?").get(thread));
  }

  /**
   * The owning agent answers on its item (`inbox reply KEY "…"`): the founder sees it on the card at once. An answer
   * hands the conversation back to the founder; `interim` is a progress line, the answer still owed. `settles` says
   * the founder's own words decided a decision: its options are retired and it counts as answered. Never for a try
   * or a milestone, whose Accept is the founder's to give, nor for a pipeline's approval; and only once the founder's
   * message at this revision has reached the agent. `byTool`: answered with the say tool, on the item's thread. `clientId` makes a resend return the first message.
   */
  replyOnItem(session: SessionInput, input: { item: string; text: string; clientId?: string; interim?: boolean; settles?: boolean }, byTool = false): ItemMessage {
    const binding = this.resolveSession(session);
    const itemId = this.ownItem(session, input.item);
    const text = input.text.trim();
    if (!text) throw new InboxError(400, "write your answer");
    if (input.interim && input.settles) throw new InboxError(400, "--interim and --settles do not go together: settling is your answer");
    const kind = input.interim ? "interim" : "answer";
    const settles = Boolean(input.settles);
    const id = input.clientId ?? randomUUID();
    const fingerprint = requestFingerprint(["item-reply", binding.harness, binding.sessionId, itemId, kind, settles, text]);
    const prior = this.db.prepare("SELECT * FROM item_messages WHERE id = ?").get(id) as Row | undefined;
    if (prior) {
      if (str(prior.replay_fingerprint) !== fingerprint) throw new InboxError(409, "client id was already used for a different message", "replay_conflict");
      return toItemMessage(prior);
    }
    const item = this.item(itemId);
    if (item.state === "withdrawn" || item.state === "resolved") throw new InboxError(409, `this item is ${item.state}; to tell the founder something new: ${byTool ? "say to founder" : 'inbox say founder "…"'}`);
    let words: Row | undefined;
    if (settles) {
      if (item.type !== "decide") throw new InboxError(409, `--settles is for decisions; a ${item.type} needs the founder's own Accept`);
      if (presentedBy(this.db, itemId, item.revision)) throw new InboxError(409, "a pipeline approval needs the founder's own Accept; answer without --settles");
      if (this.decided(itemId, item.revision)) throw new InboxError(409, "this decision is already answered; answer without --settles");
      words = this.db.prepare(`SELECT * FROM replies WHERE item_id = ? AND revision = ? AND action = 'discuss'
        AND (state = 'delivered' OR (state = 'queued' AND claimed_at IS NOT NULL)) ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(itemId, item.revision) as Row | undefined;
      if (!words) throw new InboxError(409, "--settles needs the founder's own words on this revision, and none has reached you yet");
    }
    atomic(this.db, () => {
      const now = this.iso();
      this.db.prepare("INSERT INTO item_messages (id, item_id, revision, kind, settles, text, replay_fingerprint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, itemId, item.revision, kind, settles ? 1 : 0, text, fingerprint, now);
      if (words) {
        this.db.prepare("UPDATE items SET state = 'delivered', snoozed_until = NULL, backed_at = NULL, updated_at = ? WHERE id = ?").run(now, itemId);
        this.db.prepare("UPDATE tasks SET last_decision = ? WHERE id = ?").run(`${firstLine(str(words.text))} (${item.title})`, item.taskId);
      }
      this.log("agent", settles ? "item.settled" : kind === "interim" ? "item.progress" : "item.answered", { taskId: item.taskId, itemId }, { messageId: id, ...(words ? { deliveryId: str(words.id) } : {}) });
    });
    this.onChange("reply");
    return this.itemMessage(id);
  }

  /** A decisive answer stands at this revision: a choice, open answer, Accept or Needs changes, or a settled conversation. */
  private decided(itemId: string, revision: number): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM replies WHERE item_id = ? AND revision = ? AND action != 'discuss' AND state != 'stale'
      UNION ALL SELECT 1 FROM item_messages WHERE item_id = ? AND revision = ? AND settles = 1 LIMIT 1`).get(itemId, revision, itemId, revision));
  }

  // ── User actions ──────────────────────────────────────────────────────────────────────

  answer(itemId: string, input: { id?: string; revision: number; action: ReplyAction; choice?: string | null; text?: string; images?: string[] }, source?: "approve_all"): Reply {
    const deliveryId = input.id ?? randomUUID();
    // An answer id belongs to its caller/scope, operation, target and exact revision.
    // Automation must not replay a founder answer (or vice versa), even with identical content.
    const fingerprint = requestFingerprint(["answer", source ?? "founder", itemId, input.revision, input.action, input.choice ?? null, input.text?.trim() ?? "", [...new Set(input.images ?? [])].sort()]);
    const prior = this.db.prepare("SELECT * FROM replies WHERE id = ?").get(deliveryId) as Row | undefined;
    if (prior) {
      // Before scoped fingerprints, only the reserved auto-answer id prefix distinguished automation.
      const priorScope = str(prior.id).startsWith("approve-all:") ? "approve_all" : "founder";
      const stored = prior.replay_fingerprint ?? requestFingerprint(["answer", priorScope, str(prior.item_id), Number(prior.revision), str(prior.action), nullable(prior.choice), str(prior.text), imageIds(prior.images).sort()]);
      if (stored !== fingerprint) throw new InboxError(409, "answer id was already used for a different item, revision or answer", "replay_conflict");
      return this.reply(deliveryId);
    }
    const item = this.item(itemId);
    if (item.state === "withdrawn" || item.state === "resolved") throw new InboxError(409, `this item is ${item.state}`);
    if (input.revision !== item.revision) {
      throw new InboxError(409, `stale: you answered revision ${input.revision}, the item is now at revision ${item.revision}`);
    }
    if (!REPLY_ACTIONS.includes(input.action)) throw new InboxError(400, `unknown action "${input.action}"`);
    const allowed: Record<ReplyAction, Item["type"][]> = {
      choose: ["decide"], answer: ["decide"], accept: ["milestone", "try"], request_changes: ["milestone", "try"], tried: [], discuss: ["decide", "try", "milestone"], settled: [],
    };
    if (input.action === "tried") throw new InboxError(400, `"tried" is no longer an answer: approve, or say what needs changing`);
    if (input.action === "settled") throw new InboxError(400, `"settled" is not an answer: the office settles a milestone once you have verified every marker it presents; accept, or say what needs changing`);
    if (!allowed[input.action].includes(item.type)) throw new InboxError(400, `"${input.action}" does not answer a ${item.type} item`);
    const text = input.text?.trim() ?? "";
    const images = this.uploads.check(input.images);
    const choice = input.action === "choose" ? input.choice ?? null : null;
    const option = choice ? item.options.find((o) => o.id === choice) : undefined;
    if (input.action === "choose" && !option) throw new InboxError(400, "choose needs one of the item's options");
    // An open question has no options to pick from, so words are the answer; a decision with options is chosen, never answered.
    if (input.action === "answer" && item.options.length) throw new InboxError(400, "this decision has options: choose one");
    if (input.action === "choose" && !item.options.length) throw new InboxError(400, "this is an open question: answer it in words");
    if (input.action === "answer" && !text) throw new InboxError(400, "write your answer");
    if ((input.action === "discuss" || input.action === "request_changes") && !text && !images.length) throw new InboxError(400, "write what you want to say");
    if ((input.action === "choose" || input.action === "answer") && this.db.prepare("SELECT 1 FROM item_messages WHERE item_id = ? AND revision = ? AND settles = 1").get(itemId, item.revision)) {
      throw new InboxError(409, "your own words settled this decision and its options are retired; write on it to change that");
    }

    const task = this.task(item.taskId);
    atomic(this.db, () => {
      const now = this.iso();
      this.db
        .prepare("INSERT INTO replies (id, item_id, revision, action, choice, text, images, state, created_at, replay_fingerprint, automatic) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)")
        .run(deliveryId, itemId, item.revision, input.action, choice, text, images.length ? JSON.stringify(images) : null, now, fingerprint, source ? 1 : 0);
      // Discuss on an item that needs the founder is a message, not an answer: the item stays where it is, in Needs you,
      // and its conversation waits on the agent (shared/thread.ts). After an answer it follows that answer's delivery.
      if (input.action === "discuss" && (item.state === "needs_attention" || item.state === "snoozed")) {
        this.db.prepare("UPDATE items SET state = 'needs_attention', snoozed_until = NULL WHERE id = ?").run(itemId);
      } else {
        this.db.prepare("UPDATE items SET state = 'answer_queued', snoozed_until = NULL, backed_at = NULL, updated_at = ? WHERE id = ?").run(now, itemId);
      }
      if (option) this.db.prepare("UPDATE tasks SET last_decision = ? WHERE id = ?").run(`${option.label} (${item.title})`, task.id);
      if (input.action === "accept" && item.type === "milestone") this.db.prepare("UPDATE tasks SET last_accepted_milestone = ? WHERE id = ?").run(item.title, task.id);
      this.log(source ? "system" : "user", "reply.queued", { taskId: task.id, itemId }, { deliveryId, action: input.action, choice, ...(source ? { autoApproved: true } : {}) });
    });
    this.onChange("reply");
    return this.reply(deliveryId);
  }

  /**
   * A milestone that presents only page comments has no card: the founder judges the comments (markers.ts). It is stored
   * like any other and closed at its submission, with no reply, for nobody answered it. A revision closes the card of the
   * one before. Like settleByMarkers it leaves alone what the founder answered at this revision and what a pipeline
   * presented. True when it is closed, also when an identical submission finds it so.
   */
  shownByComments(itemId: string, revision: number, markers: readonly string[]): boolean {
    return atomic(this.db, () => {
      const item = this.item(itemId);
      if (item.type !== "milestone" || item.revision !== revision || !markers.length) return false;
      if (this.decided(itemId, revision) || presentedBy(this.db, itemId, revision)) return false;
      if (item.state === "resolved") return true;
      if (item.state !== "needs_attention" && item.state !== "snoozed") return false;
      this.db.prepare("UPDATE items SET state = 'resolved', snoozed_until = NULL, backed_at = NULL, updated_at = ? WHERE id = ?").run(this.iso(), itemId);
      this.log("system", "item.shown_by_comments", { taskId: item.taskId, itemId }, { revision, markers: [...markers] });
      afterCommit(this.db, () => this.onChange("item"));
      return true;
    });
  }

  /**
   * The founder has verified every page comment (marker) a milestone presents (markers.ts reads those verdict rows): the
   * milestone leaves Needs you, resolved, with a `settled` reply its team gets through the normal delivery. Only while it
   * still waits on the founder at this revision: one he answered first (Accept, Needs changes, a failed or queued answer),
   * resolved or withdrawn is left as it is, and so is a revision a pipeline presented, whose step only his own Accept
   * passes. It is never an Accept: no pipeline, approve-all or last accepted milestone reads it. Null when left as it is;
   * settling the same revision twice adds nothing.
   */
  settleByMarkers(itemId: string, revision: number, markers: readonly string[]): Reply | null {
    const deliveryId = `markers:${itemId}:${revision}`;
    const settled = atomic(this.db, () => {
      const item = this.item(itemId);
      if (item.type !== "milestone" || item.revision !== revision || !markers.length) return false;
      if (item.state !== "needs_attention" && item.state !== "snoozed") return false;
      if (this.decided(itemId, revision) || presentedBy(this.db, itemId, revision)) return false;
      if (this.db.prepare("SELECT 1 FROM replies WHERE id = ?").get(deliveryId)) return false;
      const now = this.iso();
      const text = `Every marker it presents is verified: ${markers.join(", ")}.`;
      this.db.prepare("INSERT INTO replies (id, item_id, revision, action, choice, text, images, state, created_at, replay_fingerprint, automatic) VALUES (?, ?, ?, 'settled', NULL, ?, NULL, 'queued', ?, ?, 0)")
        .run(deliveryId, itemId, revision, text, now, requestFingerprint(["settled", itemId, revision, [...markers]]));
      this.db.prepare("UPDATE items SET state = 'resolved', snoozed_until = NULL, backed_at = NULL, updated_at = ? WHERE id = ?").run(now, itemId);
      this.log("system", "item.settled_by_markers", { taskId: item.taskId, itemId }, { deliveryId, revision, markers: [...markers] });
      // Inside a submission (settled at submit) the change is announced once that commits.
      afterCommit(this.db, () => this.onChange("reply"));
      return true;
    });
    return settled ? this.reply(deliveryId) : null;
  }

  /** A failed reply goes back into the outbox under the same delivery id. */
  retry(deliveryId: string): Reply {
    const reply = this.reply(deliveryId);
    if (reply.state !== "failed") throw new InboxError(409, `only a failed reply can be retried; this one is ${reply.state}`);
    const item = this.item(reply.itemId);
    if (reply.revision !== item.revision) throw new InboxError(409, "stale: the item changed since this answer");
    atomic(this.db, () => {
      this.db.prepare("UPDATE replies SET state = 'queued', error = NULL, claimed_at = NULL, claim_transport = NULL, claim_owner = NULL WHERE id = ?").run(deliveryId);
      // A message on an undecided item goes out again without answering it.
      if (reply.action !== "discuss" || this.decided(item.id, item.revision)) this.db.prepare("UPDATE items SET state = 'answer_queued', updated_at = ? WHERE id = ?").run(this.iso(), item.id);
      this.log("user", "reply.retried", { taskId: item.taskId, itemId: item.id }, { deliveryId });
    });
    this.onChange("reply");
    return this.reply(deliveryId);
  }

  snooze(itemId: string, until: string): Item {
    const at = new Date(until);
    if (Number.isNaN(at.getTime()) || at <= this.now()) throw new InboxError(400, "snooze needs a future time");
    const item = this.item(itemId);
    if (item.state !== "needs_attention") throw new InboxError(409, `only an item that needs you can be snoozed; this one is ${item.state}`);
    this.db.prepare("UPDATE items SET state = 'snoozed', snoozed_until = ?, backed_at = NULL, updated_at = ? WHERE id = ?").run(at.toISOString(), this.iso(), itemId);
    this.log("user", "item.snoozed", { taskId: item.taskId, itemId }, { until: at.toISOString() });
    this.onChange("item");
    return this.item(itemId);
  }

  /**
   * Moves an item that needs the user behind every other waiting one. It still needs them: the agent
   * keeps waiting, nothing is sent, and it is neither snoozed nor resolved. Backing several items
   * queues them in the order they were backed; a later one goes behind an earlier one.
   */
  backOfQueue(itemId: string): Item {
    const item = this.item(itemId);
    if (item.state !== "needs_attention") throw new InboxError(409, `only an item that needs you can go to the back of the queue; this one is ${item.state}`);
    atomic(this.db, () => {
      // Strictly after every earlier backing, so two quick clicks cannot tie.
      const last = this.db.prepare("SELECT max(backed_at) AS at FROM items WHERE backed_at IS NOT NULL").get() as Row;
      const now = this.now().getTime();
      const at = new Date(last.at ? Math.max(now, Date.parse(str(last.at)) + 1) : now).toISOString();
      this.db.prepare("UPDATE items SET backed_at = ? WHERE id = ?").run(at, itemId);
      this.log("user", "item.backqueued", { taskId: item.taskId, itemId }, { revision: item.revision });
    });
    this.onChange("item");
    return this.item(itemId);
  }

  /** The user marks an item handled. It says nothing about the task being finished. */
  resolve(itemId: string): Item {
    return this.setItemState(itemId, "resolved", "user");
  }

  private setItemState(itemId: string, state: "resolved" | "withdrawn" | "needs_attention", actor: HistoryEvent["actor"], detail: Record<string, unknown> = {}): Item {
    const item = this.item(itemId);
    atomic(this.db, () => {
      this.db.prepare("UPDATE items SET state = ?, snoozed_until = NULL, backed_at = NULL, updated_at = ? WHERE id = ?").run(state, this.iso(), itemId);
      if (state !== "needs_attention") {
        this.db.prepare("UPDATE replies SET state = 'stale' WHERE item_id = ? AND state IN ('queued', 'failed')").run(itemId);
      }
      this.log(actor, `item.${state === "needs_attention" ? "woke" : state}`, { taskId: item.taskId, itemId }, detail);
    });
    this.onChange("item");
    return this.item(itemId);
  }

  /** Snoozed items whose time has come need attention again. */
  wakeDue(): number {
    const due = this.db.prepare("SELECT id FROM items WHERE state = 'snoozed' AND snoozed_until <= ?").all(this.iso()) as Row[];
    for (const row of due) this.setItemState(str(row.id), "needs_attention", "system");
    return due.length;
  }

  updateTask(taskId: string, patch: Partial<Pick<Task, "title" | "objective" | "activity" | "nextMilestone" | "lastDecision" | "lastAcceptedMilestone" | "parked">>): Task {
    const current = this.task(taskId);
    const next = { ...current, ...patch };
    this.db
      .prepare(`UPDATE tasks SET title = ?, objective = ?, activity = ?, next_milestone = ?, last_decision = ?, last_accepted_milestone = ?,
                parked = ?, updated_at = ? WHERE id = ?`)
      .run(next.title, next.objective, next.activity, next.nextMilestone, next.lastDecision, next.lastAcceptedMilestone, next.parked ? 1 : 0, this.iso(), taskId);
    this.log("user", patch.parked === undefined ? "task.edited" : patch.parked ? "task.parked" : "task.unparked", { taskId }, { fields: Object.keys(patch) });
    this.onChange("task");
    return this.served(this.task(taskId));
  }

  setPinned(projectId: string, pinned: boolean): Project {
    this.project(projectId);
    this.db.prepare("UPDATE projects SET pinned = ? WHERE id = ?").run(pinned ? 1 : 0, projectId);
    // Pinning says this project matters now: what was sent to the back comes forward again.
    if (pinned) this.db.prepare("UPDATE items SET backed_at = NULL WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)").run(projectId);
    this.onChange("project");
    return this.project(projectId);
  }

  // ── Reads ─────────────────────────────────────────────────────────────────────────────

  state(): InboxState {
    const projects = (this.db.prepare("SELECT * FROM projects ORDER BY pinned DESC, name").all() as Row[]).map(toProject);
    const tasks = (this.db.prepare("SELECT * FROM tasks ORDER BY updated_at DESC").all() as Row[]).map((r) => this.toTask(r));
    const rows = this.db
      .prepare(`SELECT i.*,
                  (SELECT count(*) FROM evidence e WHERE e.item_id = i.id AND e.revision = i.revision) AS evidence_count,
                  (SELECT count(*) FROM evidence e WHERE e.item_id = i.id AND e.revision = i.revision AND e.kind = 'video') AS video_count,
                  (SELECT e.id FROM evidence e WHERE e.item_id = i.id AND e.revision = i.revision AND e.kind = 'image' ORDER BY e.rowid LIMIT 1) AS thumb
                FROM items i
                WHERE i.state NOT IN ('resolved', 'withdrawn') OR i.updated_at >= ?
                  -- An old closed item with an unread answer may still be a reply to read.
                  OR i.id IN (SELECT m.item_id FROM item_messages m WHERE m.seen_at IS NULL AND m.kind = 'answer' AND m.created_at >= ?)
                ORDER BY i.updated_at DESC`)
      .all(new Date(this.now().getTime() - 7 * 86_400_000).toISOString(), this.repliesSince) as Row[];
    const items: ItemSummary[] = rows.map((r) => {
      const item = toItem(r);
      const { replies, messages } = this.conversation(item.id);
      return {
        ...item,
        evidenceCount: Number(r.evidence_count),
        videoCount: Number(r.video_count),
        thumbnail: r.thumb ? `/files/${str(r.thumb)}` : null,
        lastReply: replies.at(-1) ?? null,
        thread: threadOf(item, replies, messages),
        ...this.toRead(item, replies, messages),
      };
    });
    const handles = this.servedHandles();
    return { projects, tasks: tasks.map((t) => this.withAgent(t, handles)), items, herdr: this.presence.available() ? "connected" : "unavailable" };
  }

  /**
   * What the office floor needs of the inbox (World): projects, tasks, and the items that need you. None of the
   * evidence counts and last replies `state()` gathers for the queue, which cost a query per item.
   */
  officeInputs(): OfficeInputs {
    const projects = (this.db.prepare("SELECT * FROM projects ORDER BY pinned DESC, name").all() as Row[]).map(toProject);
    const tasks = (this.db.prepare("SELECT * FROM tasks ORDER BY updated_at DESC").all() as Row[]).map((r) => this.toTask(r));
    const items = (this.db.prepare("SELECT * FROM items WHERE state = 'needs_attention'").all() as Row[]).map((r) => {
      const item = toItem(r);
      const { replies, messages } = this.conversation(item.id);
      return { taskId: item.taskId, state: "needs_attention" as const, blocking: item.blocking, awaitingAgent: threadOf(item, replies, messages).turn === "agent" };
    });
    return { projects, tasks, items, talk: this.itemTalk() };
  }

  /**
   * The newest lines of every item's conversation, oldest first: the founder's own replies (not Approve all's) and the
   * agents' answers, each with its item. The office shows them in each agent's timeline, beside what was said there.
   */
  itemTalk(limit = ITEM_TALK_SHOWN): ItemTalk[] {
    const ref = (r: Row) => ({ id: str(r.item_id), key: str(r.key), title: str(r.item_title), type: str(r.item_type) as Item["type"] });
    const replies = (this.db.prepare(`SELECT r.*, i.task_id, i.key, i.title AS item_title, i.type AS item_type, i.options FROM replies r JOIN items i ON i.id = r.item_id
      WHERE r.automatic = 0 ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`).all(limit) as Row[]).map((r): ItemTalk => {
      const reply = this.toReply(r);
      return { id: reply.id, taskId: str(r.task_id), item: ref(r), createdAt: reply.createdAt, reply, message: null,
        choiceLabel: reply.choice ? (JSON.parse(str(r.options)) as Option[]).find((o) => o.id === reply.choice)?.label ?? reply.choice : null };
    });
    const messages = (this.db.prepare(`SELECT m.*, i.task_id, i.key, i.title AS item_title, i.type AS item_type FROM item_messages m JOIN items i ON i.id = m.item_id
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`).all(limit) as Row[]).map((r): ItemTalk => {
      const message = toItemMessage(r);
      return { id: message.id, taskId: str(r.task_id), item: ref(r), createdAt: message.createdAt, reply: null, choiceLabel: null, message };
    });
    return [...replies, ...messages].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).reverse();
  }

  detail(itemId: string): ItemDetail {
    const item = this.item(itemId);
    const task = this.task(item.taskId);
    const presented = presentedBy(this.db, itemId, item.revision);
    const decision = presented ? founderDecision(this.db, itemId, item.revision) : null;
    const { replies, messages } = this.conversation(itemId);
    return {
      ...(presented ? { pipelineApproval: { runId: presented.runId, accepted: decision?.action === "accept" && !decision.automatic && !decision.stale } } : {}),
      item,
      task: this.withAgent(task),
      project: this.project(task.projectId),
      evidence: (this.db.prepare("SELECT * FROM evidence WHERE item_id = ? ORDER BY revision DESC, rowid").all(itemId) as Row[]).map(toEvidence),
      replies,
      messages,
      thread: threadOf(item, replies, messages),
      ...this.toRead(item, replies, messages),
      history: (this.db.prepare("SELECT * FROM events WHERE item_id = ? ORDER BY id").all(itemId) as Row[]).map(toEvent),
    };
  }

  /** Both sides of an item's conversation, oldest first: the founder's replies and the agent's messages. */
  private conversation(itemId: string): { replies: Reply[]; messages: ItemMessage[] } {
    return {
      replies: (this.db.prepare("SELECT * FROM replies WHERE item_id = ? ORDER BY created_at, rowid").all(itemId) as Row[]).map((r) => this.toReply(r)),
      messages: (this.db.prepare("SELECT * FROM item_messages WHERE item_id = ? ORDER BY created_at, rowid").all(itemId) as Row[]).map(toItemMessage),
    };
  }

  /**
   * The founder chose on this revision with words, and the agent has answered since: the card shows in Needs you until
   * that is read (`markSeen`). Only a view of stored facts: the item stays answered, so nothing that reads its state
   * sees a difference. An item that waits on the founder is listed as itself, and Approve all writes no words of theirs.
   */
  private toRead(item: Item, replies: readonly Reply[], messages: readonly ItemMessage[]): Pick<ItemSummary, "toRead"> {
    if (item.state === "needs_attention" || item.state === "snoozed") return {};
    const answer = replies.findLast((r) => r.revision === item.revision && r.action !== "discuss");
    if (!answer || !CHOICES.has(answer.action) || !answer.text) return {};
    const message = messages.findLast((m) => m.kind === "answer" && !m.seenAt && m.createdAt >= answer.createdAt && m.createdAt >= this.repliesSince);
    if (!message || this.db.prepare("SELECT 1 FROM replies WHERE id = ? AND automatic = 1").get(answer.id)) return {};
    return { toRead: { answer, message } };
  }

  /** The founder has seen the agent's messages on an item: its unread marker goes. */
  markSeen(itemId: string): { seen: number } {
    this.item(itemId);
    const seen = Number(this.db.prepare("UPDATE item_messages SET seen_at = ? WHERE item_id = ? AND seen_at IS NULL").run(this.iso(), itemId).changes);
    if (seen) this.onChange("seen");
    return { seen };
  }

  itemMessage(id: string): ItemMessage {
    const row = this.db.prepare("SELECT * FROM item_messages WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no item message ${id}`);
    return toItemMessage(row);
  }

  /** A task as an answer shows it: a session the office has run itself is named by its handle, its raw id never served (DESIGN). */
  private served(task: Task, handles = this.servedHandles()): Task {
    const handle = handles(task.binding);
    return handle ? { ...task, binding: { ...task.binding, sessionId: handle } } : task;
  }

  /** A served task with the office agent running it, when the office knows; a failing lookup leaves it out. */
  private withAgent(task: Task, handles = this.servedHandles()): Task {
    let agent: AgentGlance | null = null;
    try { agent = this.agentOf(task.id); } catch {}
    const shown = this.served(task, handles);
    return agent ? { ...shown, agent } : shown;
  }

  evidenceFile(id: string): { path: string; name: string } | null {
    const row = this.db.prepare("SELECT file FROM evidence WHERE id = ?").get(id) as Row | undefined;
    return row?.file ? { path: join(this.filesDir, str(row.file)), name: str(row.file) } : null;
  }

  item(id: string): Item {
    const row = this.db.prepare("SELECT * FROM items WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no item ${id}`);
    return toItem(row);
  }

  task(id: string): Task {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no task ${id}`);
    return this.toTask(row);
  }

  project(id: string): Project {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no project ${id}`);
    return toProject(row);
  }

  reply(id: string): Reply {
    const row = this.db.prepare("SELECT * FROM replies WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no reply ${id}`);
    return this.toReply(row);
  }

  private toTask(r: Row): Task {
    const binding: Binding = { harness: str(r.harness) as Harness, sessionId: str(r.session_id), cwd: nullable(r.cwd) };
    const presence = this.presence.forSession(binding.harness, binding.sessionId);
    return {
      id: str(r.id),
      projectId: str(r.project_id),
      title: str(r.title),
      objective: str(r.objective),
      activity: str(r.activity),
      nextMilestone: str(r.next_milestone),
      lastDecision: str(r.last_decision),
      lastAcceptedMilestone: str(r.last_accepted_milestone),
      parked: Boolean(r.parked),
      binding,
      capabilities: capabilities(binding, nullable(r.listener_seen_at), nullable(r.boundary_seen_at), presence, this.now()),
      presence,
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    };
  }

  private toReply(r: Row): Reply {
    const claimed = nullable(r.claimed_at);
    const uncertain = str(r.state) === "queued" && claimed !== null && this.now().getTime() - Date.parse(claimed) > ACK_GRACE_MS;
    return {
      id: str(r.id),
      itemId: str(r.item_id),
      revision: Number(r.revision),
      action: str(r.action) as ReplyAction,
      choice: nullable(r.choice),
      text: str(r.text),
      images: imageIds(r.images),
      state: str(r.state) as Reply["state"],
      error: uncertain ? r.claim_transport === "pane" ? "pane delivery was not confirmed; it may have arrived" : "picked up by the session but not confirmed" : nullable(r.error),
      createdAt: str(r.created_at),
      deliveredAt: nullable(r.delivered_at),
    };
  }
}

/**
 * The reply route in use is learned from how the session has collected replies. Stop and permissions follow the backend
 * that runs the session: in a herdr pane (or none the office sees) a person stops it and answers its prompts in the
 * terminal; an SDK session is stopped from the office, and its prompts become Needs-you items. Open conversation brings a
 * terminal to the front, which an SDK session does not have.
 */
export function capabilities(binding: Binding, listenerSeenAt: string | null, boundarySeenAt: string | null, presence: Presence | null, now: Date): Capabilities {
  const reply = isFresh(listenerSeenAt, now) ? "live" : boundarySeenAt ? "boundary" : "pull";
  const sdk = presence?.source === "sdk";
  return { submit: true, reply, ack: true, openConversation: presence !== null && !sdk, openPreview: true, interrupt: sdk, permissions: sdk ? "inbox" : "terminal" };
}

function isFresh(at: string | null, now: Date): boolean {
  return at !== null && now.getTime() - Date.parse(at) < LISTENER_FRESH_MS;
}

/** The upload ids stored with a reply or a message. */
export function imageIds(v: unknown): string[] {
  return v == null ? [] : (JSON.parse(String(v)) as string[]);
}

function toPending(r: Row, uploads: Uploads): PendingReply {
  const options = JSON.parse(str(r.options)) as Option[];
  return {
    deliveryId: str(r.id),
    itemId: str(r.item_id),
    itemKey: str(r.key),
    itemTitle: str(r.item_title),
    itemType: str(r.item_type) as Item["type"],
    revision: Number(r.revision),
    action: str(r.action) as ReplyAction,
    choice: nullable(r.choice),
    choiceLabel: options.find((o) => o.id === r.choice)?.label ?? null,
    text: str(r.text),
    images: imageIds(r.images).map((id) => join(uploads.dir, id)),
    createdAt: str(r.created_at),
    ...(r.item_thread ? { thread: str(r.item_thread) } : {}),
  };
}

function normalizeItem(raw: SubmitInput["item"]): Omit<Item, "id" | "taskId" | "key" | "revision" | "state" | "snoozedUntil" | "backedAt" | "createdAt" | "updatedAt"> {
  const options: Option[] = (raw.options ?? []).map((o, i) => {
    const given = typeof o === "string" ? splitOption(o) : o;
    return { id: given.id?.trim() || String.fromCharCode(97 + i), label: given.label?.trim() ?? "", consequence: given.consequence?.trim() ?? "" };
  }).filter((o) => o.label);
  const p = typeof raw.preview === "string" ? { url: raw.preview } : raw.preview;
  if (p?.url && !/^https?:\/\//i.test(p.url)) throw new InboxError(400, `preview url must be http(s): ${p.url}`);
  const pages = normalizePages(raw.pages);
  // A walkthrough's first page is the preview; a preview alone is a walkthrough of one page.
  const url = p?.url || pages[0]?.url;
  const preview: Preview | null = url ? { url, viewport: p?.viewport ?? null, setup: p?.setup?.trim() ?? "" } : null;
  if (!pages.length && preview) pages.push({ url: preview.url, label: "", look: "" });
  return {
    type: raw.type,
    title: raw.title.trim(),
    request: raw.request?.trim() ?? "",
    context: raw.context?.trim() ?? "",
    fixed: raw.type === "milestone" ? fixedText(raw.fixed) : "",
    recommendation: raw.recommendation?.trim() ?? "",
    options,
    check: raw.check?.trim() ?? "",
    preview,
    pages,
    blocking: raw.blocking ?? raw.type === "decide",
  };
}

const LONG_DETAIL = "move detail into the screenshots or pages, or leave it out";

/** The pipeline gate appends its run snapshot to a lead's context (http.ts); it is the office's line, not the lead's. */
const PIPELINE_SNAPSHOT = /(?:^|\n\n)Pipeline snapshot: run [^\n]*$/;

/** Why a new milestone's context or `fixed` is refused, or null when both are short enough and `fixed` is there. */
export function milestoneProblem(fields: { context: string; fixed?: string }): string | null {
  const fixed = fields.fixed ?? "";
  if (!fixed) return `a milestone needs "fixed": what was fixed or changed, one or two plain sentences of at most ${MILESTONE_LIMIT} characters (--fixed "…")`;
  for (const [name, text] of [["context", fields.context.replace(PIPELINE_SNAPSHOT, "")], ["fixed", fixed]] as const) {
    const length = Array.from(text).length;
    if (length > MILESTONE_LIMIT) return `milestone ${name} is ${length} characters; the limit is ${MILESTONE_LIMIT}. Keep it to one or two plain sentences: ${LONG_DETAIL}`;
  }
  return null;
}

function fixedText(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") throw new InboxError(400, "item.fixed must be text");
  return raw.trim();
}

function normalizePages(raw: SubmitInput["item"]["pages"]): Page[] {
  if (raw !== undefined && !Array.isArray(raw)) throw new InboxError(400, "item.pages must be a list");
  const pages = (raw ?? []).map((given, i) => {
    const page = typeof given === "string" ? parsePage(given) : given;
    const url = typeof page?.url === "string" ? page.url.trim() : "";
    if (!url) throw new InboxError(400, `page ${i + 1} needs a url`);
    const problem = pageUrlProblem(url);
    if (problem) throw new InboxError(400, `page ${i + 1}: ${problem}`);
    return { url, label: page.label?.trim() ?? "", look: page.look?.trim() ?? "" };
  });
  if (pages.length > MAX_PAGES) throw new InboxError(400, `a walkthrough has at most ${MAX_PAGES} pages; split it into items`);
  return pages;
}

/** "Label: consequence" — the CLI's compact option form. */
function splitOption(s: string): Partial<Option> {
  const at = s.indexOf(":");
  return at < 0 ? { label: s } : { label: s.slice(0, at), consequence: s.slice(at + 1) };
}

function slug(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "item";
}

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function toProject(r: Row): Project {
  return { id: str(r.id), name: str(r.name), root: nullable(r.root), objective: str(r.objective), pinned: Boolean(r.pinned), createdAt: str(r.created_at) };
}

function toItem(r: Row): Item {
  const preview = r.preview ? (JSON.parse(str(r.preview)) as Preview) : null;
  return {
    id: str(r.id),
    taskId: str(r.task_id),
    presentedHead: nullable(r.presented_head),
    key: str(r.key),
    type: str(r.type) as Item["type"],
    revision: Number(r.revision),
    title: str(r.title),
    request: str(r.request),
    context: str(r.context),
    fixed: str(r.fixed ?? ""),
    recommendation: str(r.recommendation),
    options: JSON.parse(str(r.options)) as Option[],
    check: str(r.check_text),
    preview,
    pages: r.pages ? (JSON.parse(str(r.pages)) as Page[]) : preview ? [{ url: preview.url, label: "", look: "" }] : [],
    blocking: Boolean(r.blocking),
    state: str(r.state) as Item["state"],
    snoozedUntil: nullable(r.snoozed_until),
    backedAt: nullable(r.backed_at),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

function toItemMessage(r: Row): ItemMessage {
  return {
    id: str(r.id),
    itemId: str(r.item_id),
    revision: Number(r.revision),
    kind: str(r.kind) as ItemMessage["kind"],
    settles: Boolean(r.settles),
    text: str(r.text),
    createdAt: str(r.created_at),
    seenAt: nullable(r.seen_at),
  };
}

/** The first line of what the founder wrote, short enough for a task's last decision. */
function firstLine(text: string): string {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

function toEvidence(r: Row): Evidence {
  return {
    id: str(r.id),
    itemId: str(r.item_id),
    revision: Number(r.revision),
    kind: str(r.kind) as Evidence["kind"],
    href: r.file ? `/files/${str(r.id)}` : str(r.url),
    caption: str(r.caption),
    capturedAt: str(r.captured_at),
    sourceRevision: str(r.source_revision),
  };
}

function toEvent(r: Row): HistoryEvent {
  return {
    id: Number(r.id),
    at: str(r.at),
    actor: str(r.actor) as HistoryEvent["actor"],
    taskId: nullable(r.task_id),
    itemId: nullable(r.item_id),
    kind: str(r.kind),
    detail: JSON.parse(str(r.detail)) as Record<string, unknown>,
  };
}
