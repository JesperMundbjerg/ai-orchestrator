// Page-comment messages typed per session (agent-talk DESIGN §3.8, build step 12). A page-comment message keeps the
// facts of each comment it carries (messages.comment); a session on talk v2 is typed one `<office kind=comment …
// comment=ID event=…>` turn per comment from them at delivery, with no command clause (the `comment` tool says that).
// A follow-up (the founder's reply, answer, still wrong, still unclear, decline not accepted) carries the founder's words,
// and the original comment, its open URL and the lead's own question only when this session does not hold them. What
// each v2 delivery gave of a comment is recorded for the harness session it went to; that session holds the comment once
// the office has delivered it whole, at its current revision, with no compaction since. Only a Claude session can hold
// one: its transcript shows a compaction. Any other session, or one the office cannot name, gets the comment again.
// A v1 session is typed the stored text, as before. Nothing here calls a model.

import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { sessionKey } from "./db.ts";
import { envelopeFor, type Envelope } from "../shared/envelope.ts";
import { imageLines } from "../shared/agent-client.ts";
import type { Harness } from "../shared/types.ts";

export const COMMENT_EVENTS = ["edited", "withdrawn", "reply", "answered", "still-wrong", "still-unclear", "decline-not-accepted"] as const;
/** What happened to a comment the team already has; a message without one gives the comment itself. */
export type CommentEvent = (typeof COMMENT_EVENTS)[number];
/** The founder acting on a comment the team has: its text goes again only to a session that does not hold it. */
const FOLLOW_UPS: ReadonlySet<string> = new Set(["reply", "answered", "still-wrong", "still-unclear", "decline-not-accepted"]);

/** A fix sent back, or a decline: its status says working before anyone has started on it. */
const REOPENS: ReadonlySet<string> = new Set(["still-wrong", "decline-not-accepted"]);
const MARK_AGAIN = "Whoever takes it marks it working when they start, though it says working already.";

/** One comment as a page-comment message carries it, written by pagecomments.ts when the message is made. */
export interface CommentFacts {
  comment: string;
  revision: number;
  event?: CommentEvent;
  /** Its status once the event is told (a reply leaves it as it was). */
  status: string;
  /** The comment as the lead first reads it: its kind, page context and text. */
  original: string;
  /** The comment's own images, given wherever its text is: upload ids as stored, absolute paths once typed (messages.ts). */
  originalImages?: string[];
  /** The images the founder attached to this event, the same way. */
  images?: string[];
  /** Where to open it, as this event gives it. */
  open: string | null;
  /** The founder's own words on this event: a reply, an answer, a verdict's note, a withdrawal's note. */
  words?: string;
  choice?: { label: string; consequence?: string };
  /** Still wrong: the commit that did not fix it (12 characters). */
  attempt?: string;
  /** An answer: the question the lead asked. */
  asked?: string;
  /** A new comment that follows up an earlier one: that one, in a line. */
  follows?: string;
}

/** What a session holds of one comment: its text at the current revision, and the open URL it would be given. */
export interface Held { original: boolean; open: boolean }

/** What one delivery gave of a comment. */
export interface Given { comment: string; revision: number; original: boolean; open: string | null }

/** A harness session as the ledger knows it: a key it compares, and (Claude) its transcript, where a compaction shows. */
export interface CommentSession { key: string; transcript: string | null }

const NOT_HELD: Held = { original: false, open: false };

/** The stored facts of a message, or nothing when they are missing or not what the office writes (the stored text is typed then). */
export function storedFacts(raw: unknown): CommentFacts[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const facts = JSON.parse(raw) as unknown;
    if (!Array.isArray(facts) || !facts.length) return undefined;
    const fits = facts.every((f: Partial<CommentFacts> | null) => !!f && typeof f.comment === "string" && typeof f.revision === "number"
      && typeof f.status === "string" && typeof f.original === "string" && (f.open === null || typeof f.open === "string")
      && (f.event === undefined || (COMMENT_EVENTS as readonly string[]).includes(f.event)));
    return fits ? facts as CommentFacts[] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One comment's v2 turn. The comment itself and an edit give its text and open URL; a follow-up gives the founder's
 * words, for one sent back that its work is marked again, and the text (with, for an answer, the question) and the open URL only where `held` says the session lacks them.
 */
export function commentTurn(f: CommentFacts, held: Held | null, thread: string, ageMin?: number): { envelope: Envelope; body: string; given: Given } {
  const followUp = f.event !== undefined && FOLLOW_UPS.has(f.event);
  const has = followUp ? held ?? NOT_HELD : NOT_HELD;
  const original = f.event !== "withdrawn" && !has.original;
  const open = f.event !== "withdrawn" && f.open && !(has.original && has.open) ? f.open : null;
  const envelope: Envelope = {
    ...envelopeFor("comment", thread, { by: "founder", ...(f.choice ? { choice: f.choice.label } : {}) }, undefined, ageMin),
    comment: f.comment,
    ...(f.event ? { event: f.event, status: f.status } : {}),
    ...(f.attempt ? { attempt: f.attempt } : {}),
  };
  const parts = f.event === "withdrawn"
    ? [`${f.words ? `${f.words}\n\n` : ""}Withdrawn by the page: stop any work on it; it needs no status.`]
    : [
      f.words ?? "",
      f.choice?.consequence ? `Consequence: ${f.choice.consequence}` : "",
      imageLines(f.images ?? []),
      original && f.event === "answered" && f.asked ? `You asked: ${f.asked}` : "",
      original ? (followUp ? `The comment:\n${f.original}` : f.event === "edited" ? `This replaces what you have:\n${f.original}` : f.original) : "",
      original ? imageLines(f.originalImages ?? []) : "",
      open ? `Open: ${open}` : "",
      f.follows ?? "",
      f.event && REOPENS.has(f.event) ? MARK_AGAIN : "",
    ];
  return { envelope, body: parts.filter(Boolean).join("\n\n"), given: { comment: f.comment, revision: f.revision, original, open } };
}

/** Past this much transcript since a comment was given, the office does not read it through: the comment goes again. */
const SCAN_LIMIT = 64 * 1024 * 1024;
// A compaction's record in a Claude transcript ({"type":"system","subtype":"compact_boundary",…}). Matched as a word, so
// a turn that merely quotes it costs a re-send, never a missing comment.
const COMPACTION = Buffer.from("compact_boundary");

/** Whether anything after byte `mark` of the transcript records a compaction; true too when that cannot be told. */
export function compactedSince(path: string, mark: number): boolean {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return true;
  }
  try {
    const size = fstatSync(fd).size;
    if (size < mark || size - mark > SCAN_LIMIT) return true;
    const chunk = Buffer.alloc(1024 * 1024);
    const keep = COMPACTION.length - 1;
    let carry = 0;
    for (let at = mark; at < size;) {
      const n = readSync(fd, chunk, carry, Math.min(chunk.length - carry, size - at), at);
      if (n <= 0) return true;
      const filled = carry + n;
      if (chunk.subarray(0, filled).includes(COMPACTION)) return true;
      // The end of this read can hold the start of the word: it is kept before the next.
      carry = Math.min(keep, filled);
      chunk.copyWithin(0, filled - carry, filled);
      at += n;
    }
    return false;
  } catch {
    return true;
  } finally {
    closeSync(fd);
  }
}

/** The ledger of what v2 deliveries gave of each comment, per agent and harness session (comment_holds). */
export class CommentHolds {
  private db: DatabaseSync;
  private transcript: (sessionId: string) => string | null;
  private now: () => Date;

  constructor(db: DatabaseSync, transcript: (sessionId: string) => string | null, now: () => Date) {
    this.db = db;
    this.transcript = transcript;
    this.now = now;
  }

  /**
   * The session a delivery goes to. Only a Claude session the office can name can hold a comment. Its transcript is where
   * the office's own Claude keeps it, unless the caller knows better (a session the office runs keeps it under its own
   * projects folder). Keyed by the conversation, so a session moved between its terminal and the office holds the same.
   */
  session(harness: Harness, sessionId: string | null | undefined, transcript?: string | null): CommentSession | null {
    if (harness !== "claude" || !sessionId) return null;
    return { key: sessionKey(harness, sessionId), transcript: transcript !== undefined ? transcript : this.transcript(sessionId) };
  }

  /**
   * What `session` holds of the comment: the last delivery that gave its text must be this session's, delivered, at the
   * comment's revision, with no compaction since; the open URL is held when the last one given since is the same.
   */
  held(agentId: string, session: CommentSession | null, f: CommentFacts): Held {
    if (!session?.transcript) return NOT_HELD;
    const rows = this.db.prepare(`SELECT h.revision, h.original, h.open, h.mark FROM comment_holds h
      JOIN message_deliveries d ON d.message_id = h.message_id AND d.agent_id = h.agent_id
      WHERE h.comment_id = ? AND h.agent_id = ? AND h.session_key = ? AND d.state = 'delivered' ORDER BY d.updated_at, h.rowid`)
      .all(f.comment, agentId, session.key) as Array<{ revision: number; original: number; open: string | null; mark: number | null }>;
    let last = -1;
    for (let i = rows.length - 1; i >= 0 && last < 0; i--) if (rows[i]!.original === 1) last = i;
    const base = rows[last];
    if (!base || Number(base.revision) !== f.revision || base.mark === null || compactedSince(session.transcript, Number(base.mark))) return NOT_HELD;
    const lastOpen = rows.slice(last).map((r) => r.open).filter((o): o is string => !!o).at(-1) ?? null;
    return { original: true, open: f.open === null || lastOpen === f.open };
  }

  /** What a delivery to `session` gave; kept against the delivery, which counts only once the office has delivered it. */
  record(messageId: string, agentId: string, session: CommentSession | null, given: readonly Given[]): void {
    const kept = given.filter((g) => g.original || g.open);
    if (!session || !kept.length) return;
    let mark: number | null = null;
    try {
      if (session.transcript) mark = statSync(session.transcript).size;
    } catch {
      // not there (yet): nothing it gave can be trusted later
    }
    const put = this.db.prepare(`INSERT INTO comment_holds (message_id, agent_id, comment_id, session_key, revision, original, open, mark, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (message_id, agent_id, comment_id) DO UPDATE SET session_key = excluded.session_key,
      revision = excluded.revision, original = excluded.original, open = excluded.open, mark = excluded.mark`);
    const at = this.now().toISOString();
    for (const g of kept) put.run(messageId, agentId, g.comment, session.key, g.revision, g.original ? 1 : 0, g.open, mark, at);
  }
}
