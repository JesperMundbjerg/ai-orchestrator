// An SDK session's permission requests as the founder's Needs-you items (sdk_permissions, migration 47). Claude asks
// through the driver's canUseTool only what it would have asked in a terminal; each ask is one item per (session, request
// id), so a request claude asks again after an office restart updates the same item, never a second one. The founder's
// answer is kept as claude takes it, and handed back when claude asks again, so they are never asked twice. An item is
// withdrawn when it is moot: the turn was stopped, the session ended, or claude no longer asks. Nothing here answers one:
// only the founder's own answer does (approve-all answers inbox items only, autoapprove.ts).

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { nullable, object, oneOf, optional, text } from "../../shared/agent-protocol.ts";
import { PERMISSION_ANSWERS, type PermissionAction, type PermissionAnswerGiven, type PermissionItem, type PermissionState } from "../../shared/types.ts";
import type { AnswerStore, PermissionRequest } from "./claude-driver.ts";
import { renderAction } from "./permission-render.ts";

/** What is kept of an ask, as shown. */
interface Detail {
  toolName: string;
  title: string | null;
  displayName: string | null;
  description: string | null;
  decisionReason: string | null;
  blockedPath: string | null;
  subagent: string | null;
  action: PermissionAction;
  forSession: boolean;
}

export interface PermissionItemsOptions {
  now?: () => Date;
  /** The office agent a session's handle is seated as, when it is. */
  agentOf?: (handle: string) => { id: string; name: string } | null;
}

/** `POST /api/permissions/:id/answer`: Allow, Allow for this session, or Deny with an optional note for claude. */
export const permissionAnswerSchema = object({ answer: oneOf(PERMISSION_ANSWERS), note: optional(nullable(text)) });

const SHOWN_ANSWERED = 20;

export class PermissionItems {
  /** Something about the items changed: the office redraws Needs you. */
  onChange: () => void = () => {};
  private readonly db: DatabaseSync;
  private readonly options: PermissionItemsOptions;

  constructor(db: DatabaseSync, options: PermissionItemsOptions = {}) {
    this.db = db;
    this.options = options;
  }

  /** Claude asks: a new item, or the same one again (a reattach's redelivery) updated in place. */
  asked(session: string, cwd: string, request: PermissionRequest): PermissionItem {
    const detail: Detail = {
      toolName: request.toolName, title: request.title, displayName: request.displayName, description: request.description,
      decisionReason: request.decisionReason, blockedPath: request.blockedPath, subagent: request.subagent,
      action: renderAction(request.toolName, request.input, cwd, request.mcpServer), forSession: request.forSession,
    };
    const at = this.at();
    const prior = this.db.prepare("SELECT id, state FROM sdk_permissions WHERE session = ? AND request_id = ?").get(session, request.requestId) as { id: string; state: string } | undefined;
    if (prior) {
      // Asked again: the same item. One that was withdrawn waits again, since claude is asking after all.
      this.db.prepare(`UPDATE sdk_permissions SET detail = ?, updated_at = ?, state = CASE state WHEN 'withdrawn' THEN 'waiting' ELSE state END,
        withdrawn_why = CASE state WHEN 'withdrawn' THEN NULL ELSE withdrawn_why END WHERE id = ?`).run(JSON.stringify(detail), at, prior.id);
      this.changed();
      return this.get(prior.id)!;
    }
    const id = `perm-${randomUUID()}`;
    this.db.prepare(`INSERT INTO sdk_permissions (id, session, request_id, tool_use_id, detail, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?)`).run(id, session, request.requestId, request.toolUseId, JSON.stringify(detail), at, at);
    this.changed();
    return this.get(id)!;
  }

  /** Where the person's answers to one session are kept for claude, by request id: they outlive the office. */
  answers(session: string): AnswerStore {
    return {
      get: (requestId) => {
        const row = this.db.prepare("SELECT result FROM sdk_permissions WHERE session = ? AND request_id = ? AND result IS NOT NULL").get(session, requestId) as { result: string } | undefined;
        return row ? (JSON.parse(row.result) as PermissionResult) : undefined;
      },
      set: (requestId, result) => {
        this.db.prepare("UPDATE sdk_permissions SET result = ?, updated_at = ? WHERE session = ? AND request_id = ?").run(JSON.stringify(result), this.at(), session, requestId);
      },
    };
  }

  /** The founder answered and claude took it. */
  answered(id: string, given: Omit<PermissionAnswerGiven, "at">): void {
    this.db.prepare("UPDATE sdk_permissions SET state = 'answered', answer = ?, updated_at = ? WHERE id = ? AND state = 'waiting'")
      .run(JSON.stringify({ ...given, at: this.at() }), this.at(), id);
    this.changed();
  }

  /** Claude no longer asks (the turn stopped, or it asked no more): the item resolves itself. */
  withdrawn(session: string, requestId: string, why: string): void {
    const done = this.db.prepare("UPDATE sdk_permissions SET state = 'withdrawn', withdrawn_why = ?, updated_at = ? WHERE session = ? AND request_id = ? AND state = 'waiting'")
      .run(why, this.at(), session, requestId);
    if (done.changes) this.changed();
  }

  /** The session is cut or ended: nothing it asked waits any more. */
  sessionGone(session: string, why: string): void {
    const done = this.db.prepare("UPDATE sdk_permissions SET state = 'withdrawn', withdrawn_why = ?, updated_at = ? WHERE session = ? AND state = 'waiting'").run(why, this.at(), session);
    if (done.changes) this.changed();
  }

  /** The item and what it answers to: its session and claude's request id. Neither is served. */
  find(id: string): { item: PermissionItem; session: string; requestId: string } | null {
    const row = this.db.prepare("SELECT * FROM sdk_permissions WHERE id = ?").get(id) as Row | undefined;
    return row ? { item: this.toItem(row), session: row.session, requestId: row.request_id } : null;
  }

  get(id: string): PermissionItem | null {
    return this.find(id)?.item ?? null;
  }

  /** Every item waiting, oldest first, and the most recent answered or withdrawn ones after them. */
  list(): PermissionItem[] {
    const waiting = this.db.prepare("SELECT * FROM sdk_permissions WHERE state = 'waiting' ORDER BY created_at, rowid").all() as unknown as Row[];
    const settled = this.db.prepare(`SELECT * FROM sdk_permissions WHERE state <> 'waiting' ORDER BY updated_at DESC, rowid DESC LIMIT ${SHOWN_ANSWERED}`).all() as unknown as Row[];
    return [...waiting, ...settled].map((row) => this.toItem(row));
  }

  private toItem(row: Row): PermissionItem {
    const detail = JSON.parse(row.detail) as Detail;
    const handle = `sdk:${row.session}`;
    return {
      id: row.id,
      handle,
      agent: this.options.agentOf?.(handle) ?? null,
      ...detail,
      state: row.state as PermissionState,
      answer: row.answer ? (JSON.parse(row.answer) as PermissionAnswerGiven) : null,
      withdrawnWhy: row.withdrawn_why,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private at(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private changed(): void {
    this.onChange();
  }
}

interface Row {
  id: string;
  session: string;
  request_id: string;
  detail: string;
  state: string;
  answer: string | null;
  withdrawn_why: string | null;
  created_at: string;
  updated_at: string;
}
