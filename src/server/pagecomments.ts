// Page comments: the founder comments from a web page to a team the office knows, and the office
// owns everything after that. Pages pick a team by id from the list here, never by name. Each
// comment is stored in the office's own queue and given to the team's lead as an ordinary founder
// instruction through Messages.instruct (one delivery path: queued while the lead is busy or away,
// batched, deduped); the lead closes it with `inbox comment fixed|declined|answered`, or asks the page with
// `inbox comment ask`. Pages may group comments (one message to the lead, each its own id), edit or
// withdraw them (in place before the office hands them over, as a follow-up message after), and
// answer questions. The founder judges a fix: verified, or still wrong, which reopens the same comment with his note as
// the new instruction; what he must act on is one list (shared/awaiting.ts). Each comment is a conversation: every
// transition appends an entry to its thread (page_comment_entries), and either side may reply; the row's own fields are
// the derived summary lists read, and `history` (the attempts sent back) is read from the thread.
// Pages hear every change from an SSE stream, or through the widget's postMessage relay.
// Which page origins may host the widget is the founder's setting, kept in the data directory; it
// governs postMessage and framing only, never the service's Origin guard.

import type { DatabaseSync } from "node:sqlite";
import { afterCommit, atomic } from "./store/atomic.ts";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { object, optional, list, text, nonempty, record, oneOf, refine, fail, sessionSchema, boolean, positiveInteger, nullable, ValidationError, type Schema } from "../shared/agent-protocol.ts";
import { HARNESSES } from "../shared/types.ts";
import {
  AGENT_COMMENT_STATUSES, CLOSED_COMMENT_STATUSES, COMMENT_VERDICTS, COMMENT_ID, DEFAULT_PAGE_ORIGINS, GROUP_ID, GROUP_MAX, KIND_MAX, META_MAX_BYTES, PAGE_KEY_MAX,
  cleanCard, cleanKind, cleanMeta, cleanPageContext, cleanPageKey, commentEvent, commentState, isDoneComment, isPlanKind, normalizeOriginPattern, pageCommentText, pageOriginAllowed, pageContextLines, pagePath, pathUnder, pinProblem,
  type AgentCommentStatus, type CardEntry, type CardInput, type CommentFile, type EntryCard, type OpenChoices, type CommentVerificationFilter, type PageComment, type PageCommentAttempt, type CommentVerdict, type PageCommentEdit, type PageCommentEvent, type PageCommentInput, type PageCommentStatus,
  type FixPace, type PageCommentThread, type PageTeam, type PageTeamList, type ThreadEntry, type ThreadEntryKind, type CommentMove,
} from "../shared/pagecomments.ts";
import { awaitingEntry, awaitingFounder, type AwaitingEntry } from "../shared/awaiting.ts";
import { leftBeforeArrival } from "../shared/delivery.ts";
import type { Message, SessionInput, WorldAgent, WorldState } from "../shared/types.ts";
import { requestFingerprint } from "./fingerprint.ts";
import { commentTries, fixPace } from "./metrics/comments.ts";
import { InboxError } from "./errors.ts";
import type { CommentFacts } from "./commentturns.ts";
import { dropFailed, MAX_TEXT, requeueDelivery, takeBackComment, type CarriedFacts } from "./messages.ts";
import { MAX_IMAGES } from "./uploads.ts";
import { Adapters } from "./adapter.ts";
import { gitNonblocking, rethrowPending, runPass, settle } from "./gitcache.ts";
import { git, inRequest, isAncestor, publishedBranch, repository } from "./pipelines/candidate.ts";

const httpUrl = (max: number): Schema<string> => refine(nonempty, (s, p) => {
  if (s.length > max || !/^https?:\/\//i.test(s)) fail(p, `must be an http(s) URL under ${max} characters`);
  try { new URL(s); } catch { fail(p, "must be a valid URL"); }
});
const at = (p: string, key: string) => `${p ? `${p}.` : ""}${key}`;
const kindSchema = refine(text, (s, p) => { if (s.length > KIND_MAX) fail(p, `keep it under ${KIND_MAX} characters`); });
const groupIdSchema = refine(nonempty, (s, p) => { if (!GROUP_ID.test(s)) fail(p, "must be a group id from the office (pg-…)"); });
/** The shape a comment route's `session` takes, said whenever one is refused (the CLI sends it for you). */
export const SESSION_SHAPE = `must be an object: {"harness": ${HARNESSES.map((h) => `"${h}"`).join(" | ")}, "sessionId": "…", "cwd"?: "…"} or {"paneId": "…"} (the agent's own session; \`inbox comment\` sends it for you)`;
/** sessionSchema, refusing with the expected shape instead of only "must be an object". */
const commentSession: Schema<SessionInput> = {
  parse: (v, p = "") => {
    try { return sessionSchema.parse(v, p); }
    catch (err) { if (err instanceof ValidationError) fail(p, SESSION_SHAPE); throw err; }
  },
};
const commentFields = {
  text: optional(text), page: optional(record), images: optional(list(nonempty)), clientId: optional(nonempty),
  openUrl: optional(httpUrl(1000)), meta: optional(record), kind: optional(kindSchema),
  followsUp: optional(refine(nonempty, (s, p) => { if (!COMMENT_ID.test(s)) fail(p, "must be a page comment id (pc-…)"); })),
};
const checkMeta = (b: { meta?: Record<string, unknown> }, p: string) => {
  if (b.meta !== undefined && !cleanMeta(b.meta)) fail(at(p, "meta"), `must be a JSON object of at most ${META_MAX_BYTES} bytes`);
  const pin = pinProblem(b.meta);
  if (pin) fail(at(p, "meta.pin"), pin);
};
export const pageCommentSchema: Schema<PageCommentInput> = refine(object({
  ...commentFields, groupId: optional(groupIdSchema), hold: optional(boolean),
}), checkMeta);
/** Several comments queued as one group: one message to the lead, each its own id and status. */
export const pageCommentGroupSchema = refine(object({ comments: list(refine(object(commentFields), checkMeta)), clientId: optional(nonempty) }), (b, p) => {
  if (!b.comments.length || b.comments.length > GROUP_MAX) fail(at(p, "comments"), `send 1 to ${GROUP_MAX} comments`);
});
export const commentEditSchema: Schema<PageCommentEdit> = refine(object({
  text: optional(text), kind: optional(kindSchema), openUrl: optional(httpUrl(1000)), meta: optional(record),
}), (b, p) => {
  checkMeta(b, p);
  if (b.text === undefined && b.kind === undefined && b.openUrl === undefined && b.meta === undefined) fail(p, "say what to change: text, kind, openUrl or meta");
});
export const commentWithdrawSchema = object({ note: optional(text) });
export const commentMoveSchema = object({ team: nonempty, note: nonempty, session: commentSession });
export const commentGroupSendSchema = object({ teamId: optional(nonempty) });
/** What makes a team's reply, question or fix a card (shared/pagecomments.ts cleanCard; a `plan` field is refused there). */
const cardSchema: Schema<CardInput> = object({
  title: optional(text), media: optional(list(object({ id: nonempty, caption: optional(text) }))), options: optional(list(text)),
  recommend: optional(text),
});
export const commentAskSchema = object({ question: nonempty, session: optional(commentSession), card: optional(cardSchema) });
export const commentAnswerSchema = refine(object({ text: optional(text), images: optional(list(nonempty)), choice: optional(nonempty), question: optional(positiveInteger) }), (b, p) => {
  if (!b.text?.trim() && !b.choice) fail(at(p, "text"), "give the answer, or choose an option");
});
export const commentVerifySchema = object({ verdict: oneOf(COMMENT_VERDICTS), note: optional(text), images: optional(list(nonempty)), clientId: optional(nonempty) });
/** A free note on a comment's conversation: from the founder (his page or the office), or with `session` from the team. */
export const commentReplySchema = refine(object({ text: optional(text), images: optional(list(nonempty)), clientId: optional(nonempty), session: optional(commentSession), card: optional(cardSchema) }), (b, p) => {
  if (!b.text?.trim() && !b.images?.length && !b.card?.media?.length) fail(at(p, "text"), "say something, or attach an image");
  if (b.card && !b.session) fail(at(p, "card"), "only the team posts cards (with its session)");
});
export const commentReleaseSchema = object({ note: optional(text) });
export const commentUnreadSchema = object({ session: commentSession });
export const commentFilesSchema = object({ session: commentSession });
export const pageOriginsSchema = object({ origins: list(text) });
export const pageDefaultTeamSchema = object({ for: text, teamId: nullable(nonempty) });
/** The page the founder has open (the page widget's report): its full url. */
export const commentSeenSchema = object({ url: nonempty });
export const commentStatusSchema = refine(object({
  status: oneOf(AGENT_COMMENT_STATUSES), note: optional(text), explain: optional(text), url: optional(httpUrl(1000)), commit: optional(nonempty), session: optional(commentSession),
  card: optional(cardSchema),
}), (b, p) => {
  if (b.status === "declined" && !b.note?.trim()) fail(`${p ? `${p}.` : ""}note`, "say why it is declined");
  if (b.status === "answered" && !b.note?.trim()) fail(`${p ? `${p}.` : ""}note`, "give the answer");
  if (b.status === "answered" && b.commit !== undefined) fail(`${p ? `${p}.` : ""}commit`, "an answer has no commit");
  if (b.commit !== undefined && !/^[0-9a-f]{7,64}$/i.test(b.commit)) fail(`${p ? `${p}.` : ""}commit`, "must be a commit SHA");
});

/** The longest "how it was fixed" note a fixed comment may carry: the page shows it as the fix text. */
export const FIX_NOTE_MAX = 120;
/** The longest fuller explanation (`--explain`) a fix, decline or answer may carry in its thread entry. */
export const EXPLAIN_MAX = 6000;

/** office_settings: a comment the office has queued again itself after nothing of it was ever sent (requeueUnsent). */
const REQUEUED = "page-comments.requeued:";
/** office_settings: how often the founder has tried a comment again, so each try has client ids of its own. */
const RETRIES = "page-comments.retries:";
/** Where one message of a group too large for one stands: which part of how many, and its first comment's number in the group. */
type Part = { n: number; of: number; from: number; total: number };
/** office_settings: the founder's default team for one of a page's keys. */
const DEFAULT_TEAM = "page-comments.default-team:";

function pageKey(raw: string): string {
  const key = cleanPageKey(raw);
  if (key === null) throw new InboxError(400, `for must be one line of 1 to ${PAGE_KEY_MAX} characters, without control characters`);
  return key;
}

/** A delivery that failed because its lead left is given to the team again, at most this many times in all. */
export const MAX_ATTEMPTS = 3;
const FINAL: ReadonlySet<PageCommentStatus> = new Set(CLOSED_COMMENT_STATUSES);
const TEXT_MAX = 6000;
/** How much of a moved comment's conversation its new lead is typed, and of one entry of a team's; the founder's are cut only to fit. */
const CARRIED_MAX = 6000;
const CARRIED_TEAM_ENTRY_MAX = 600;
/** The team's words with a status (an answer, why not, what it works on) or in a question. */
const NOTE_MAX = 2000;

/** The team's words whole, or refused with the limit: cut, the founder would read half of them and nobody would know. */
function whole(words: string, what: string): string {
  if (words.length <= NOTE_MAX) return words;
  throw Object.assign(new InboxError(400, `${what} is ${words.length} characters; keep it to ${NOTE_MAX} or fewer. The rest can go before it in a reply (up to ${TEXT_MAX})`), { code: "note_too_long" });
}
/** How often a comment waiting for its fix to reach the integration branch is looked at (gitcache answers it, never a fetch). */
export const LANDING_POLL_MS = 3_000;

/** Where a team's fixes must land before a comment is fixed: its repository and integration branch, as its pipeline reads them. */
type Integration = { repo: string; branch: string };

interface Office {
  /** The office as it stands (World.snapshot): a pure, shared, frozen read. */
  state(): WorldState;
  /** `comments`: the facts of each comment the message carries, which a session on talk v2 is typed from (commentturns.ts). */
  instruct(teamId: string, input: { text?: string; images?: string[]; clientId?: string; comments?: CarriedFacts[] }): Message;
  message(id: string): Message;
  resolve?(session: SessionInput): WorldAgent;
  /** What waits unread for an agent about a comment, given to it by asking, and when it was last told of the comment (Messages). */
  takeUnread?(agent: WorldAgent, comment: string, leads: ReadonlySet<string>, all: boolean): string | null;
  lastToldOf?(agentId: string, comment: string, leads: ReadonlySet<string>): string | null;
  /** Whether the founder or its lead sent the agent anything about the comment after `since`; and an office notice to an agent, with its v2 line. */
  toldSince?(agentId: string, comment: string, leads: ReadonlySet<string>, since: string): boolean;
  notice?(agentId: string, text: string, v2: string): void;
  /** What an upload id is, image or video, or null when there is no such upload: a card's media must exist (uploads.ts). */
  media?(id: string): "image" | "video" | null;
  /** The talk version an agent reads: on 2 a refusal names the comment tool, not the command. */
  talkOf?(agentId: string): 1 | 2;
  /** Where that upload is on this machine, for an agent to open; null when the office no longer holds it. */
  file?(id: string): string | null;
}

type Row = Record<string, unknown>;
/** What a transition appends to a comment's thread. */
type EntryInput = {
  kind: ThreadEntryKind; from: "founder" | "team"; by?: string | null; text?: string | null; explain?: string | null; images?: string[];
  commit?: string | null; url?: string | null; verdict?: CommentVerdict | null; ref?: string | null; attempt?: PageCommentAttemptSnapshot | null; clientId?: string | null;
  /** The card this entry is presented as (marker cards). */
  card?: EntryCard | null;
  /** A move's two teams. */
  move?: CommentMove | null;
  /** The transition's one instant, which also stamps the comment's updatedAt (lastEntryAt equals it); now when omitted. */
  at?: string;
};
/** What a still-wrong verdict judged, kept on its entry so `history` reads back exactly. */
type PageCommentAttemptSnapshot = Pick<PageCommentAttempt, "commit" | "note" | "url" | "fixedAt" | "by">;
/** The list's and stream's filters. */
export type CommentFilter = { team?: string; origin?: string; ids?: string[]; status?: string; verified?: boolean; verification?: CommentVerificationFilter[]; done?: boolean; path?: string[]; limit?: number };

/** Does a comment pass the filter? The stream's test; `list` applies the same in SQL. */
export function commentMatches(c: PageComment, f: CommentFilter): boolean {
  return (!f.team || c.teamId === f.team) && (!f.origin || c.origin === f.origin.toLowerCase()) && (!f.ids?.length || f.ids.includes(c.id))
    && (!f.status || c.status === f.status)
    && (f.verified === undefined || (c.status === "fixed" && (c.verification === "verified") === f.verified))
    && (!f.verification || (c.status === "fixed" && f.verification.includes((c.verification ?? "none") as CommentVerificationFilter)))
    && (f.done === undefined || isDoneComment(c) === f.done)
    && (!f.path || pathUnder(pagePath(c.page.url), f.path));
}
const str = (v: unknown): string => (v == null ? "" : String(v));
const opt = (v: unknown): string | null => (v == null ? null : String(v));

export class PageComments {
  /** Told of every status change (the SSE stream listens here). `from` is the team a held comment has just left. */
  readonly listeners = new Set<(event: PageCommentEvent, comment: PageComment, from?: string) => void>();
  /** Something the office UI shows changed. */
  onChange: () => void = () => {};
  private db: DatabaseSync;
  private office: Office;
  private settingsPath: string;
  private now: () => Date;
  private syncing = false;
  private adapters = new Adapters();
  private landingPollMs: number;
  private landingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(db: DatabaseSync, office: Office, settingsPath: string, now: () => Date = () => new Date(), options: { landingPollMs?: number } = {}) {
    this.db = db;
    this.office = office;
    this.settingsPath = settingsPath;
    this.now = now;
    this.landingPollMs = options.landingPollMs ?? LANDING_POLL_MS;
    this.requeueUnsent();
    this.watchLandings();
  }

  /**
   * A failed comment that no message was ever made for cannot arrive twice, so the office queues it again by itself, once
   * (an office before this one refused a large group whole and left every comment of it failed). Its id, its place and its
   * conversation stay as they were. Not one its team has since said anything on; a mark would have moved it off failed.
   */
  private requeueUnsent(): void {
    atomic(this.db, () => {
      const rows = this.db.prepare(`SELECT c.id FROM page_comments c WHERE c.status = 'failed' AND c.message_id IS NULL AND c.attempts = 0
        AND NOT EXISTS (SELECT 1 FROM office_settings s WHERE s.key = ? || c.id)
        AND NOT EXISTS (SELECT 1 FROM page_comment_entries e WHERE e.comment_id = c.id AND e.from_side = 'team'
          AND e.n > COALESCE((SELECT MAX(n) FROM page_comment_entries m WHERE m.comment_id = c.id AND m.kind = 'move'), 0))`).all(REQUEUED) as Row[];
      const at = this.now().toISOString();
      for (const row of rows) {
        this.db.prepare("UPDATE page_comments SET status = 'queued', note = NULL, updated_at = ? WHERE id = ?").run(at, str(row.id));
        this.db.prepare("INSERT INTO office_settings (key, value, updated_at) VALUES (?, 'true', ?)").run(REQUEUED + str(row.id), at);
      }
    });
  }

  /**
   * Every team, ordered by name, with only what a page needs to pick one. With `forKey`, also the founder's default for
   * it: for the page to pick; the office never gives a comment a team from it.
   */
  teams(forKey?: string): PageTeamList {
    const key = forKey === undefined ? null : pageKey(forKey);
    const state = this.office.state();
    const teams = state.teams.map((t): PageTeam => {
      const lead = state.agents.find((a) => a.teamId === t.id && a.role === "lead") ?? null;
      const online = !!lead && lead.status !== "offline";
      return {
        id: t.id, name: t.name, purpose: t.purpose, status: t.status,
        lead: lead ? { name: lead.name, online } : null, leadPresent: online,
      };
    });
    teams.sort((a, b) => a.name.localeCompare(b.name));
    return key === null ? { teams } : { teams, defaultTeamId: this.defaultTeam(key, teams) };
  }

  /** Sets the founder's default team for a key, or clears it with null. */
  setDefaultTeam(input: { for: string; teamId: string | null }): { for: string; teamId: string | null } {
    const key = pageKey(input.for);
    const { teamId } = input;
    if (teamId === null) this.db.prepare("DELETE FROM office_settings WHERE key = ?").run(DEFAULT_TEAM + key);
    else {
      if (!this.office.state().teams.some((t) => t.id === teamId)) throw new InboxError(404, `no team ${teamId}`);
      this.db.prepare("INSERT INTO office_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE value != excluded.value")
        .run(DEFAULT_TEAM + key, JSON.stringify(teamId), this.now().toISOString());
    }
    return { for: key, teamId };
  }

  /**
   * The team set for a key, if it is in the list now. A team that has gone stays set. A revived project comes back under
   * a new id (teams.ts revive), so the finished record's link to it is followed, however often that happened.
   */
  private defaultTeam(key: string, teams: PageTeam[]): string | null {
    const row = this.db.prepare("SELECT value FROM office_settings WHERE key = ?").get(DEFAULT_TEAM + key) as { value: string } | undefined;
    const revivedAs = this.db.prepare("SELECT revived_team_id AS id FROM finished_projects WHERE team_id = ?");
    let id = row ? JSON.parse(row.value) as string : null;
    while (id && !teams.some((t) => t.id === id)) id = opt((revivedAs.get(id) as Row | undefined)?.id);
    return id;
  }

  /**
   * Queues one comment for the team and gives it to the lead at once when it can. The same client id
   * returns the first comment. With `hold` it waits in its group (a new one without a group id) until
   * the group is sent; a comment without `hold` to a held group sends the group with it, to this team.
   */
  enqueue(teamId: string, input: PageCommentInput): PageComment {
    let id = "";
    atomic(this.db, () => {
      id = this.insert(teamId, input, input.groupId ?? (input.hold ? newGroupId() : null), input.hold ? "held" : "queued");
      // The earlier comment lists its follow-ups, so its page hears of this one too.
      const { followsUp } = this.get(id);
      if (followsUp) afterCommit(this.db, () => this.emit(followsUp));
      // A replay of a comment that already left moves nothing: its group holds nothing any more.
      if (input.groupId && !input.hold) this.release(this.groupRows(input.groupId), teamId);
    });
    if (this.get(id).status !== "held") this.sync();
    return this.get(id);
  }

  /** Queues several comments as one group: the lead gets them together (handOver); each keeps its own id and status. */
  enqueueGroup(teamId: string, input: { comments: PageCommentInput[]; clientId?: string }): { groupId: string; comments: PageComment[] } {
    if (!input.comments.length || input.comments.length > GROUP_MAX) throw new InboxError(400, `send 1 to ${GROUP_MAX} comments`);
    const replay = input.clientId ? this.db.prepare("SELECT group_id FROM page_comments WHERE client_id = ?").get(`${input.clientId}:0`) as Row | undefined : undefined;
    const groupId = opt(replay?.group_id) ?? newGroupId();
    const ids: string[] = [];
    atomic(this.db, () => {
      input.comments.forEach((c, i) => ids.push(this.insert(teamId, { ...c, ...(input.clientId ? { clientId: `${input.clientId}:${i}` } : {}) }, groupId, "held", false)));
    }, { onCommit: () => { for (const id of ids) this.emit(id); } });
    this.sendGroup(groupId);
    return { groupId, comments: ids.map((id) => this.get(id)) };
  }

  /**
   * A held group goes to the lead now. With `teamId` everything still held in it moves to that team
   * first, in the same transaction as the send. A group already sent never moves: naming its own team again answers as
   * the first send did (a retry after a lost answer), another team is refused.
   */
  sendGroup(groupId: string, input: { teamId?: string } = {}): { groupId: string; comments: PageComment[] } {
    const members = this.groupRows(groupId);
    const { teamId } = input;
    if (teamId !== undefined) {
      if (members.some((r) => str(r.status) === "held")) {
        if (!this.office.state().teams.some((t) => t.id === teamId)) throw new InboxError(404, `no team ${teamId}`);
      } else {
        // The team it was sent to: a member moved since was sent there first.
        const gone = members.find((r) => str(r.status) !== "withdrawn" && (this.moveOf(str(r.id), "first")?.move.fromId ?? str(r.team_id)) !== teamId);
        if (gone) throw Object.assign(new InboxError(409, `group ${groupId} was already sent to ${this.teamNames().get(str(gone.team_id)) ?? str(gone.team_id)}`), { code: "group_sent" });
      }
    }
    this.release(members, teamId);
    this.sync();
    return this.group(groupId);
  }

  /** Queues the held comments among `rows`, to `teamId` when one is given: all of them or none. */
  private release(rows: Row[], teamId?: string): void {
    const held = rows.filter((r) => str(r.status) === "held");
    atomic(this.db, () => {
      for (const row of held) this.update(str(row.id), { status: "queued", ...(teamId ? { team_id: teamId } : {}) }, false);
    }, { onCommit: () => { for (const row of held) this.emit(str(row.id), str(row.team_id)); } });
  }

  private group(groupId: string): { groupId: string; comments: PageComment[] } {
    const names = this.teamNames();
    return { groupId, comments: this.groupRows(groupId).map((r) => this.toComment(r, names)) };
  }

  /** A held group is dropped: its comments are withdrawn without reaching anyone. */
  discardGroup(groupId: string): { groupId: string; comments: PageComment[] } {
    for (const row of this.groupRows(groupId)) {
      if (str(row.status) !== "held") continue;
      const id = str(row.id);
      const at = this.now().toISOString();
      atomic(this.db, () => {
        this.append(id, { kind: "withdraw", from: "founder", at });
        this.update(id, { status: "withdrawn", note: "the group was discarded" }, false, at);
      }, { onCommit: () => this.emit(id) });
    }
    return this.group(groupId);
  }

  private groupRows(groupId: string): Row[] {
    if (!GROUP_ID.test(groupId)) throw new InboxError(404, `no comment group ${groupId}`);
    const rows = this.db.prepare("SELECT * FROM page_comments WHERE group_id = ? ORDER BY created_at, rowid").all(groupId) as Row[];
    if (!rows.length) throw new InboxError(404, `no comment group ${groupId}`);
    return rows;
  }

  private insert(teamId: string, input: PageCommentInput, groupId: string | null, status: "held" | "queued", announce = true): string {
    const page = cleanPageContext(input.page);
    const body = input.text?.trim() ?? "";
    const images = [...new Set(input.images ?? [])];
    const meta = input.meta === undefined ? null : cleanMeta(input.meta) ?? null;
    const kind = cleanKind(input.kind) ?? null;
    const followsUp = input.followsUp ?? null;
    if (followsUp && !this.db.prepare("SELECT 1 FROM page_comments WHERE id = ?").get(followsUp)) throw new InboxError(404, `no page comment ${followsUp} to follow up`);
    if (!body && !images.length) throw new InboxError(400, "the comment needs some text");
    if (body.length > TEXT_MAX) throw new InboxError(413, `keep the comment under ${TEXT_MAX} characters`);
    // One message holds no more: said here, to the page, not later as a comment that failed.
    if (images.length > MAX_IMAGES) throw Object.assign(new InboxError(400, `attach at most ${MAX_IMAGES} images`), { code: "too_many_images" });
    // A grouped comment's team is decided when its group is sent, so a retry that names another team is the same comment.
    const fingerprint = requestFingerprint({ ...(input.groupId || input.hold ? {} : { teamId }), body, page, images: [...images].sort(), openUrl: input.openUrl ?? null, meta, kind, followsUp, groupId: input.groupId ?? null, hold: !!input.hold });
    if (input.clientId) {
      const prior = this.db.prepare("SELECT id, fingerprint FROM page_comments WHERE client_id = ?").get(input.clientId) as Row | undefined;
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw Object.assign(new InboxError(409, "client id was already used for a different comment"), { code: "replay_conflict" });
        return str(prior.id);
      }
    }
    if (!this.office.state().teams.some((t) => t.id === teamId)) throw new InboxError(404, `no team ${teamId}`);
    // Held comments share their group's team until it is sent: one held under another picked team joins them.
    let rowTeam = teamId;
    if (groupId) {
      const other = this.db.prepare("SELECT team_id, status FROM page_comments WHERE group_id = ? AND status != 'withdrawn'").all(groupId) as Row[];
      if (input.groupId && !other.length) throw new InboxError(404, `no comment group ${groupId}`);
      if (status === "held" && other.length) rowTeam = str(other[0]!.team_id);
      if (other.some((r) => str(r.status) !== "held")) throw Object.assign(new InboxError(409, `group ${groupId} was already sent`), { code: "group_sent" });
      if (other.length >= GROUP_MAX) throw new InboxError(409, `a group holds at most ${GROUP_MAX} comments`);
    }
    const id = `pc-${randomBytes(5).toString("hex")}`;
    const now = this.now().toISOString();
    const origin = originOf(page.url) ?? originOf(input.openUrl);
    atomic(this.db, () => {
      this.db.prepare(`INSERT INTO page_comments (id, team_id, text, page, origin, open_url, meta, images, status, attempts, client_id, fingerprint, created_at, updated_at, kind, group_id, follows_up, page_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, rowTeam, body, JSON.stringify(page), origin, input.openUrl ?? null, meta ? JSON.stringify(meta) : null, images.length ? JSON.stringify(images) : null, status, input.clientId ?? null, fingerprint, now, now, kind, groupId, followsUp, pagePath(page.url));
      this.append(id, { kind: "comment", from: "founder", text: body, images, at: now });
      if (followsUp) this.append(followsUp, { kind: "follow-up", from: "founder", text: body, ref: id, at: now });
    });
    if (announce) afterCommit(this.db, () => this.emit(id));
    return id;
  }

  /**
   * The page changes its comment. Still in the office's hands (held, or queued and not yet handed to
   * the lead), it changes in place; once the lead has it, the lead gets the change as a follow-up
   * message on the same comment id. The same edit twice changes nothing.
   */
  edit(id: string, input: PageCommentEdit): PageComment {
    const current = this.get(id);
    if (FINAL.has(current.status)) throw Object.assign(new InboxError(409, `comment ${id} is already ${current.status}`), { code: "comment_closed" });
    const row = this.row(id);
    const text = input.text === undefined ? undefined : input.text.trim();
    if (text !== undefined && !text) throw new InboxError(400, "the comment needs some text");
    if (text && text.length > TEXT_MAX) throw new InboxError(413, `keep the comment under ${TEXT_MAX} characters`);
    const kind = input.kind === undefined ? undefined : cleanKind(input.kind) ?? null;
    const meta = input.meta === undefined ? undefined : cleanMeta(input.meta) ?? null;
    const fields: Record<string, string | number | null> = {};
    if (text !== undefined && text !== current.text) fields.text = text;
    if (kind !== undefined && kind !== current.kind) fields.kind = kind;
    if (input.openUrl !== undefined && input.openUrl !== opt(row.open_url)) fields.open_url = input.openUrl;
    if (meta !== undefined && JSON.stringify(meta) !== JSON.stringify(current.meta)) fields.meta = meta ? JSON.stringify(meta) : null;
    if (!Object.keys(fields).length) return current;
    fields.revision = current.revision + 1;
    if (!current.editable) {
      const next = { ...current, text: text ?? current.text, kind: kind === undefined ? current.kind : kind, openUrl: opt(row.fixed_url) ?? input.openUrl ?? current.openUrl };
      const changed = [fields.text !== undefined ? "text" : null, fields.kind !== undefined ? "kind" : null, fields.open_url !== undefined ? "open URL" : null, fields.meta !== undefined ? "page fields" : null].filter(Boolean).join(", ");
      this.followUp(current, `[Page comment ${id} edited]\nThe page changed this comment's ${changed} (revision ${fields.revision}); this replaces what you have:\n\n${pageCommentText(next.text, current.page, next.kind)}${next.openUrl ? `\n\nOpen to check: ${next.openUrl}` : ""}`, `edit:${fields.revision}`,
        this.facts(next, { revision: Number(fields.revision), event: "edited", open: next.openUrl }));
    }
    const at = this.now().toISOString();
    atomic(this.db, () => {
      // A draft has said nothing yet: its comment entry is rewritten. After the lead has it, the new text is a follow-up,
      // and so it is on a comment a team had before this one, waiting to be handed over: what that team read stays.
      if (fields.text !== undefined && current.editable && !this.moveOf(id)) this.db.prepare("UPDATE page_comment_entries SET text = ? WHERE comment_id = ? AND n = 1 AND kind = 'comment'").run(text!, id);
      else if (fields.text !== undefined) this.append(id, { kind: "follow-up", from: "founder", text: text!, at });
      this.update(id, fields, false, at);
    }, { onCommit: () => this.emit(id) });
    return this.get(id);
  }

  /** The page takes its comment back. In the office's hands it simply closes; once the lead has it, the lead is told to stop. */
  withdraw(id: string, input: { note?: string } = {}): PageComment {
    const current = this.get(id);
    if (current.status === "withdrawn") return current;
    if (FINAL.has(current.status)) throw Object.assign(new InboxError(409, `comment ${id} is already ${current.status}`), { code: "comment_closed" });
    const note = input.note?.trim() ? input.note.trim().slice(0, 2000) : null;
    if (!current.editable) {
      // Withdrawing never depends on reaching the lead: when nobody can be told, it still closes.
      try { this.followUp(current, `[Page comment ${id} withdrawn]\nThe page withdrew this comment${note ? `: ${note}` : ""}. Stop any work on it; it is closed and needs no status from you.`, "withdraw",
        this.facts(current, { event: "withdrawn", status: "withdrawn", open: null, ...(note ? { words: note } : {}) })); }
      catch { /* told in the comment's note below */ }
    }
    const at = this.now().toISOString();
    atomic(this.db, () => {
      this.append(id, { kind: "withdraw", from: "founder", text: note, at });
      this.update(id, { status: "withdrawn", note: note ?? (current.editable ? "withdrawn before it reached the team" : "withdrawn by the page") }, false, at);
    }, { onCommit: () => this.emit(id) });
    return this.get(id);
  }

  /** The lead (or its crew) asks the page about a comment: status asked, with the question in the event. */
  ask(id: string, input: { question: string; session?: SessionInput; card?: CardInput }): PageComment {
    const current = this.get(id);
    if (FINAL.has(current.status)) throw Object.assign(new InboxError(409, `comment ${id} is already ${current.status}`), { code: "comment_closed" });
    if (current.editable) throw Object.assign(new InboxError(409, `comment ${id} has not reached the team yet`), { code: "comment_not_delivered" });
    const question = whole(input.question.trim(), "the question");
    if (current.status === "asked" && current.question === question) return current;
    // A question may be a card (marker cards): a title, images and videos, and options for the founder to choose. On a
    // comment of kind "plan" every question is a plan card.
    const card = input.card || isPlanKind(current.kind) ? this.card(input.card ?? {}, "question", current.kind) : null;
    const by = this.speaker(current, input.session);
    const at = this.now().toISOString();
    atomic(this.db, () => {
      this.append(id, { kind: "question", from: "team", by, text: question, card, at });
      // Why it was not delivered is no longer so once its team speaks on it.
      this.update(id, { status: "asked", question, answer: null, by_name: by, ...(current.status === "failed" ? { note: null } : {}) }, false, at);
    }, { onCommit: () => this.emit(id) });
    return this.get(id);
  }

  /**
   * The page (or the founder in the office) answers the question: it reaches the lead as a message on the comment, and work
   * goes on. With `choice` the founder picks one of the open question's options (marker cards): the option, as it was
   * offered, is the answer. A choice that already went through is a no-op that returns the comment as it stands: the same
   * option again on the question it answered (`question`, the n of the question entry, names it; without it, the last
   * question answered by a choice), so a page that sends twice, or after a reload, changes nothing.
   */
  answer(id: string, input: { text?: string; images?: string[]; choice?: string; question?: number }): PageComment {
    const current = this.get(id);
    const note = input.text?.trim().slice(0, TEXT_MAX) ?? "";
    const open = current.status === "asked" ? current.choices : null;
    if (input.choice && (!open || (input.question !== undefined && input.question !== open.n))) {
      const past = this.chosen(id, input.question);
      if (past && past.choice === input.choice) return current;
      if (current.status !== "asked") throw Object.assign(new InboxError(409, `comment ${id} has no open question${past ? `: question ${past.n} was answered with ${past.label}` : ""}`), { code: "no_question" });
      if (input.question !== undefined && open && input.question !== open.n) throw Object.assign(new InboxError(409, `question ${input.question} on ${id} is no longer open: the open question is ${open.n}`), { code: "question_moved" });
    }
    // The founder's choice among the open question's options: the option as it was offered.
    const option = input.choice ? open?.options.find((o) => o.id === input.choice) ?? null : null;
    const answer = option ? `Chose ${option.label}${note ? `: ${note}` : ""}` : note;
    if (current.status !== "asked") {
      if (current.answer === answer) return current;
      throw Object.assign(new InboxError(409, `comment ${id} has no open question`), { code: "no_question" });
    }
    if (input.choice && !option) {
      const offered = open?.options.map((o) => `${o.id} (${o.label})`).join(", ");
      throw Object.assign(new InboxError(400, offered ? `choose one of the options offered: ${offered}` : "the open question offers no options: answer in words"), { code: "unknown_choice" });
    }
    if (!answer) throw new InboxError(400, "give the answer, or choose an option");
    const images = this.entryImages(input.images);
    const said = option
      ? `The founder chose: ${option.label}${option.consequence ? ` (${option.consequence})` : ""}${note ? `\nTheir note: ${note}` : ""}`
      : `The answer: ${answer}`;
    this.followUp(current, `[Page comment ${id} answered]\nYou asked: ${current.question}\n${said}\n\nIt is back to working. Close it as before: \`inbox comment fixed ${id} --commit SHA --note "how it was fixed, in a few words"\` once the fix is pushed, \`inbox comment declined ${id} --note "why"\`, or, for a question that needs no change, \`inbox comment answered ${id} --note "the answer"\`.`, `answer:${current.updatedAt}`, this.facts(current, {
      event: "answered", status: "working", open: current.openUrl, words: option ? note : answer, ...(current.question ? { asked: current.question } : {}),
      ...(option ? { choice: { label: option.label, ...(option.consequence ? { consequence: option.consequence } : {}) } } : {}),
    }), images);
    const at = this.now().toISOString();
    atomic(this.db, () => {
      const card: EntryCard | null = option ? { type: "choice", title: null, media: [], options: [], recommend: null, choice: option } : null;
      this.append(id, { kind: "answer", from: "founder", text: option ? note : answer, images, card, at });
      this.update(id, { status: "working", answer }, false, at);
    }, { onCommit: () => this.emit(id) });
    return this.get(id);
  }

  /** The option chosen on question `n` (or on the last question answered by a choice), read from the thread. */
  private chosen(id: string, n?: number): { n: number; choice: string; label: string } | null {
    let question: number | null = null;
    let found: { n: number; choice: string; label: string } | null = null;
    for (const e of this.thread(id).entries) {
      if (e.kind === "question") question = e.n;
      else if (question !== null && e.kind === "answer" && e.card?.type === "choice" && e.card.choice && (n === undefined || n === question)) {
        found = { n: question, choice: e.card.choice.id, label: e.card.choice.label };
      }
    }
    return found;
  }

  /**
   * The founder checks a fixed comment. Verified marks it so (a release gate reads that). Still wrong REOPENS the same
   * comment: the attempt (commit, note, url, fixedAt, by, the verdict and its note) is kept as history, the comment is
   * working again with its fix and verdict cleared, and the founder's note reaches the lead as the new instruction on the
   * same id (DESIGN "Still wrong reopens the same comment"). The same verdict again answers the same, changing nothing.
   * A comment found still wrong before reopening existed keeps its follow-up comment (`followUp`); none is made now.
   * A declined or answered comment waiting for his look (`awaitsAck`) is checked the same way: verified is his OK (then
   * it is done), still wrong reopens it. One closed before the office asked for an OK is history: only an answer may
   * still be sent back as unclear, as before.
   */
  verify(id: string, input: { verdict: CommentVerdict; note?: string; images?: string[] }): { comment: PageComment; followUp: PageComment | null } {
    const current = this.get(id);
    const note = input.note?.trim() ? input.note.trim().slice(0, TEXT_MAX) : null;
    const closedBy = current.status === "declined" || current.status === "answered" ? current.status : null;
    const answered = closedBy === "answered";
    if (closedBy) {
      if (current.verification === "verified" && input.verdict === "verified") return { comment: current, followUp: null };
      if (current.awaitsAck === null && !(answered && input.verdict === "still-wrong")) {
        const how = answered ? `; reply "still unclear" to send it back` : "";
        throw Object.assign(new InboxError(409, `comment ${id} is ${closedBy} and closed: there is nothing to verify${how}`), { code: "comment_closed" });
      }
    }
    if (current.status !== "fixed" && !closedBy) {
      // Sent back already and not fixed since: the same still-wrong again is the same answer.
      const last = current.history.at(-1);
      if (input.verdict === "still-wrong" && last && last.verdictNote === note && !FINAL.has(current.status)) return { comment: current, followUp: null };
      throw Object.assign(new InboxError(409, `comment ${id} is ${current.status}, not fixed`), { code: "comment_not_fixed" });
    }
    if (current.verification === "still-wrong") {
      // Legacy: found still wrong when that opened a follow-up comment, which carries on.
      if (input.verdict === "still-wrong") {
        const row = this.db.prepare("SELECT id FROM page_comments WHERE follows_up = ? AND client_id = ?").get(id, `still-wrong:${id}`) as Row | undefined;
        return { comment: current, followUp: row ? this.get(str(row.id)) : null };
      }
      throw Object.assign(new InboxError(409, `comment ${id} was found still wrong; verify its follow-up instead`), { code: "comment_reopened" });
    }
    if (current.verification === input.verdict) return { comment: current, followUp: null };
    const at = this.now().toISOString();
    const images = this.entryImages(input.images);
    if (input.verdict === "verified") {
      atomic(this.db, () => {
        this.append(id, { kind: "verdict", from: "founder", verdict: "verified", text: note, images, commit: current.commit, at });
        this.update(id, { verification: "verified", verified_at: at, ...(closedBy ? { awaits_ack: null } : {}) }, false, at);
      }, { onCommit: () => this.emit(id) });
      return { comment: this.get(id), followUp: null };
    }
    const row = this.row(id);
    const n = current.history.length + 1;
    const said = note ?? "Still wrong after the fix.";
    const fix = [current.commit ? `commit ${current.commit.slice(0, 12)}` : null, current.note ? `“${current.note}”` : null].filter(Boolean).join(", ");
    // Told first, like an answer: when nobody can be told, nothing changes and the founder hears why.
    const closing = answered
      ? `Answer it again: \`inbox comment answered ${id} --note "the clearer answer"\`; to ask the page, \`inbox comment ask ${id} "question"\`.`
      : `Whoever takes it marks \`inbox comment working ${id}\` when they start, though it says working already. Close it as before: push the fix to the team's integration branch, then \`inbox comment fixed ${id} --commit SHA --note "how it was fixed, in a few words"\`, or \`inbox comment declined ${id} --note "why"\`; to ask the page, \`inbox comment ask ${id} "question"\`.`;
    const opening = answered
      ? `[Page comment ${id} still unclear]\nThe founder read your answer${current.note ? ` (“${current.note}”)` : ""} and it is still unclear:\n\n${note ?? "Still unclear after the answer."}`
      : closedBy === "declined"
      ? `[Page comment ${id} decline not accepted]\nThe founder read why you declined it${current.note ? ` (“${current.note}”)` : ""} and wants it done after all:\n\n${note ?? "Please fix it after all."}`
      : `[Page comment ${id} still wrong]\nThe founder checked the fix${fix ? ` (${fix})` : ""} and it is still wrong:\n\n${said}`;
    this.followUp(current, `${opening}\n\nThat is the new instruction on the same comment, which is back to working. The comment was:\n\n${pageCommentText(current.text, current.page, current.kind)}${opt(row.open_url) ? `\n\nOpen to check: ${opt(row.open_url)}` : ""}\n\n${closing}`, `still-wrong:${n}`, this.facts(current, {
      event: answered ? "still-unclear" : closedBy === "declined" ? "decline-not-accepted" : "still-wrong", status: "working", open: opt(row.open_url),
      words: answered ? note ?? "Still unclear after the answer." : closedBy === "declined" ? note ?? "Please fix it after all." : said,
      ...(!closedBy && current.commit ? { attempt: current.commit.slice(0, 12) } : {}),
    }), images);
    atomic(this.db, () => {
      this.append(id, {
        kind: "verdict", from: "founder", verdict: "still-wrong", text: note, images, commit: current.commit,
        attempt: { commit: current.commit, note: current.note, url: opt(row.fixed_url), fixedAt: current.fixedAt, by: current.by }, at,
      });
      this.db.prepare(`UPDATE page_comments SET status = 'working', verification = NULL, verified_at = NULL, note = NULL, commit_sha = NULL, fixed_url = NULL,
        fixed_at = NULL, by_name = NULL, question = NULL, answer = NULL, landing_commit = NULL, landing_branch = NULL, landing_repo = NULL,
        released_at = NULL, release_note = NULL, awaits_ack = NULL, updated_at = ? WHERE id = ?`).run(at, id);
    }, { onCommit: () => this.emit(id) });
    return { comment: this.get(id), followUp: null };
  }

  /**
   * Everything the founder must act on, oldest first (shared/awaiting.ts): fixed comments to judge, sent-back ones to answer, and sent-back ones he
   * waits on or may release without. Never truncated; a release gate blocks on exactly this list.
   */
  awaiting(filter: { team?: string; origin?: string } = {}): { awaiting: AwaitingEntry[]; undelivered: PageComment[] } {
    const where = [`((status = 'fixed' AND (verification IS NULL OR verification = 'still-wrong'))
      OR (status IN ('declined', 'answered') AND awaits_ack IS NOT NULL)
      OR (status NOT IN ('fixed', 'declined', 'answered', 'withdrawn') AND EXISTS (SELECT 1 FROM page_comment_entries e WHERE e.comment_id = page_comments.id AND e.attempt IS NOT NULL)))`];
    const args: string[] = [];
    if (filter.team) { where.push("team_id = ?"); args.push(filter.team); }
    if (filter.origin) { where.push("origin = ?"); args.push(filter.origin.toLowerCase()); }
    const rows = this.db.prepare(`SELECT * FROM page_comments WHERE ${where.join(" AND ")} ORDER BY created_at, rowid`).all(...args) as Row[];
    const names = this.teamNames();
    const candidates = rows.map((r) => this.toComment(r, names));
    return { awaiting: awaitingFounder([...candidates, ...this.legacyChains(candidates)], filter).filter((e) => candidates.includes(e.comment)), undelivered: this.undelivered(filter) };
  }

  /**
   * The comments that were not delivered, oldest first: the founder's to see and try again. A list of its own beside
   * `awaiting`, because not being delivered holds back no release.
   */
  private undelivered(filter: { team?: string; origin?: string }): PageComment[] {
    const where = ["status = 'failed'"];
    const args: string[] = [];
    if (filter.team) { where.push("team_id = ?"); args.push(filter.team); }
    if (filter.origin) { where.push("origin = ?"); args.push(filter.origin.toLowerCase()); }
    const rows = this.db.prepare(`SELECT * FROM page_comments WHERE ${where.join(" AND ")} ORDER BY created_at, rowid`).all(...args) as Row[];
    const names = this.teamNames();
    return rows.map((r) => this.toComment(r, names));
  }

  /** The comments legacy still-wrong chains lead to (follow-ups of follow-ups), so the rule can see where each ends. */
  private legacyChains(comments: PageComment[]): PageComment[] {
    const known = new Set(comments.map((c) => c.id));
    const found: PageComment[] = [];
    let next = comments.filter((c) => c.verification === "still-wrong").flatMap((c) => c.followUps).filter((id) => !known.has(id));
    while (next.length) {
      const batch = [...new Set(next)];
      batch.forEach((id) => known.add(id));
      const rows = this.db.prepare(`SELECT * FROM page_comments WHERE id IN (${batch.map(() => "?").join(", ")})`).all(...batch) as Row[];
      const names = this.teamNames();
      const loaded = rows.map((r) => this.toComment(r, names));
      found.push(...loaded);
      next = loaded.filter((c) => c.verification === "still-wrong").flatMap((c) => c.followUps).filter((id) => !known.has(id));
    }
    return found;
  }

  /**
   * A free note on the comment's conversation; its status does not move. From the founder (no session: his page, or the office),
   * it reaches the lead as a message on the comment first (when nobody can be told, nothing is added and he hears why). From the
   * team (a session, `inbox comment reply`), the page and the office show it. Not on a draft (edit it) or a withdrawn comment.
   * The same client id returns the comment as it is and adds nothing.
   */
  reply(id: string, input: { text?: string; images?: string[]; clientId?: string; session?: SessionInput; card?: CardInput }): PageComment {
    const current = this.get(id);
    if (input.clientId && this.db.prepare("SELECT 1 FROM page_comment_entries WHERE comment_id = ? AND client_id = ?").get(id, input.clientId)) return current;
    if (current.status === "withdrawn") throw Object.assign(new InboxError(409, `comment ${id} is withdrawn`), { code: "comment_closed" });
    if (current.editable) throw Object.assign(new InboxError(409, `comment ${id} has not reached the team yet: edit it instead`), { code: "comment_not_delivered" });
    const text = input.text?.trim() ?? "";
    const images = this.entryImages(input.images);
    // The team's reply may be a card (marker cards): a finding, with images and videos; on a comment of kind "plan" every
    // reply of the team's is a plan card.
    const team = !!input.session;
    if (input.card && !team) throw new InboxError(400, "only the team posts cards (with its session)");
    const card = team && (input.card || isPlanKind(current.kind)) ? this.card(input.card ?? {}, "reply", current.kind) : null;
    if (!text && !images.length && !card?.media.length) throw new InboxError(400, "say something, or attach an image");
    if (text.length > TEXT_MAX) throw new InboxError(413, `keep the reply under ${TEXT_MAX} characters`);
    const by = this.speaker(current, input.session);
    if (!team) {
      const n = current.entryCount + 1;
      this.followUp(current, `[Page comment ${id} reply]\nThe founder wrote on this comment (${current.status}${current.note ? `: “${current.note}”` : ""}):\n\n${text || "(images attached)"}\n\nThe comment was:\n\n${pageCommentText(current.text, current.page, current.kind)}\n\n${PageComments.closing(id)} Reply on it: inbox comment reply ${id} "text".`, `reply:${input.clientId ?? n}`,
        this.facts(current, { event: "reply", open: current.openUrl, words: text || "(images attached)" }), images);
    }
    const at = this.now().toISOString();
    atomic(this.db, () => {
      this.append(id, { kind: "reply", from: team ? "team" : "founder", by, text, images, clientId: input.clientId ?? null, card, at });
      this.db.prepare("UPDATE page_comments SET updated_at = ? WHERE id = ?").run(at, id);
    }, { onCommit: () => this.emit(id) });
    return this.get(id);
  }

  /**
   * The founder releases without a comment he waits on: recorded on it (time and note), and it leaves the awaiting list
   * until it turns fixed again. Only a waiting one (a comment to judge is judged instead); the same call again changes nothing.
   */
  releaseWithout(id: string, input: { note?: string } = {}): PageComment {
    const current = this.get(id);
    const note = input.note?.trim() ? input.note.trim().slice(0, 2000) : null;
    if (current.releasedWithout && !(current.fixedAt && current.fixedAt > current.releasedWithout.at)) return current;
    const entry = awaitingEntry(current, new Map([current, ...this.legacyChains([current])].map((c) => [c.id, c])));
    if (!entry?.releaseWithout) {
      const why = !entry ? "is not awaiting the founder" : `is ${current.status} and waits for the founder's check; verify it or send it back`;
      throw Object.assign(new InboxError(409, `comment ${id} ${why}`), { code: "not_releasable" });
    }
    this.update(id, { released_at: this.now().toISOString(), release_note: note }, false);
    this.emit(id);
    return this.get(id);
  }

  /**
   * The lead of the comment's team hands it to another team, with why: the comment is that team's from then on, as it
   * stands, with its whole conversation and one entry saying who moved it. It is queued again and given to the new lead
   * as any comment is, with the conversation so far and the note; what still waited about it for the old team is taken
   * back, so they get none of it later. Refused (409) while it is not with a team to hand on: held, closed, waiting for
   * the founder's verdict or answer, or for its commit to land (DESIGN "A lead may hand a page comment to another team").
   */
  move(id: string, input: { team: string; note: string; session: SessionInput }): PageComment {
    const current = this.get(id);
    const lead = this.office.resolve?.(input.session);
    if (!lead || lead.role !== "lead" || lead.teamId !== current.teamId) throw Object.assign(new InboxError(403, `comment ${id} is ${current.teamName || "another team"}'s: only that team's lead moves it`), { code: "comment_not_yours" });
    const refuse = (code: string, why: string) => Object.assign(new InboxError(409, `comment ${id} ${why}`), { code });
    if (current.status === "held") throw refuse("comment_not_delivered", "is held: a comment that is not sent has no team to move it from");
    if ((current.status === "fixed" && !current.verification) || current.awaitsAck) throw refuse("comment_awaits_founder", `is ${current.status} and waits for the founder's verdict: it moves only if they send it back`);
    if (FINAL.has(current.status)) throw refuse("comment_closed", current.status === "withdrawn" ? "is withdrawn" : `is ${current.status} and closed`);
    if (current.status === "asked") throw refuse("comment_awaits_founder", "is asked and waits for the founder's answer: move it once they have answered");
    if (current.landing) throw refuse("comment_landing", `waits for commit ${current.landing.commit.slice(0, 10)} to reach ${current.landing.branch}: it turns fixed by itself`);
    const note = input.note.trim();
    whole(note, "the note");
    const to = this.teamNamed(input.team);
    if (to.id === current.teamId) throw refuse("comment_same_team", `is ${to.name}'s already`);
    const at = this.now().toISOString();
    atomic(this.db, () => {
      this.append(id, { kind: "move", from: "team", by: lead.name, text: note, move: { fromId: current.teamId, from: current.teamName || current.teamId, toId: to.id, to: to.name }, at });
      // A fix's commit and address are the old team's own repository's; the new team starts from the page's.
      this.db.prepare(`UPDATE page_comments SET team_id = ?, status = 'queued', message_id = NULL, attempts = 0, note = NULL, by_name = NULL,
        commit_sha = NULL, fixed_url = NULL, landing_branch = NULL, updated_at = ? WHERE id = ?`).run(to.id, at, id);
      // When the work on this round began is the new team's to say.
      this.db.prepare("UPDATE page_comment_timing SET work_at = NULL, work_agent = NULL WHERE comment_id = ? AND round = ?").run(id, this.round(id));
      takeBackComment(this.db, id, at, (others, was) => this.worded(others.map((other) => this.get(other)), partOf(was)));
    }, { onCommit: () => this.emit(id, current.teamId) });
    this.sync();
    return this.get(id);
  }

  /** The one team meant by an id or a name; otherwise refused, saying which there are to choose from. */
  private teamNamed(raw: string): { id: string; name: string } {
    const want = raw.trim().toLowerCase();
    const { teams } = this.office.state();
    const byId = teams.filter((t) => t.id.toLowerCase() === want);
    const found = byId.length ? byId : teams.filter((t) => t.name.toLowerCase() === want);
    if (found.length === 1) return found[0]!;
    const list = (found.length ? found : [...teams].sort((a, b) => a.name.localeCompare(b.name))).map((t) => `${t.name} (${t.id})`).join(", ");
    throw Object.assign(new InboxError(found.length ? 409 : 404, `${found.length ? "more than one team is called" : "no team"} "${raw.trim()}": name one of these by id or by its name: ${list}`), { code: found.length ? "team_ambiguous" : "unknown_team" });
  }

  /** The newest move of a comment (or its first), with its note and who made it; null for one that never moved. */
  private moveOf(id: string, which: "newest" | "first" = "newest"): { n: number; by: string; note: string; move: CommentMove } | null {
    const row = this.db.prepare(`SELECT n, by_name, text, moved FROM page_comment_entries WHERE comment_id = ? AND kind = 'move' ORDER BY n ${which === "first" ? "ASC" : "DESC"} LIMIT 1`).get(id) as Row | undefined;
    return row ? { n: Number(row.n), by: str(row.by_name), note: str(row.text), move: JSON.parse(str(row.moved)) as CommentMove } : null;
  }

  /**
   * What the new lead of a moved comment carries on from: every entry of its conversation but the comment itself and this
   * move, oldest first, each headed by who said it, with its words quoted so none can pass for another's. When it is too
   * long, the founder's newest words are kept first, then the team's newest.
   */
  private carried(c: PageComment): NonNullable<CarriedFacts["moved"]> | null {
    const last = this.moveOf(c.id);
    if (!last) return null;
    const entries = this.thread(c.id).entries.filter((e) => e.n !== last.n && !(e.n === 1 && e.kind === "comment"));
    const quoted = (words: string) => words.split("\n").map((line) => `> ${line}`).join("\n");
    const cut = (words: string, max: number) => (words.length > max ? `${words.slice(0, max)}… (cut)` : words);
    const said: Record<ThreadEntryKind, string> = {
      comment: "commented", "follow-up": "followed up", question: "asked", answer: "answered", reply: "wrote",
      fix: "called it fixed", decline: "declined it", verdict: "judged the fix", withdraw: "withdrew it", move: "moved it",
    };
    const line = (e: ThreadEntry): string => {
      const founder = e.from === "founder";
      const who = founder ? "The founder" : `${e.by ?? "The team"} (an agent, not the founder)`;
      const verb = e.move ? `moved it from ${e.move.from} to ${e.move.to}` : e.verdict ? (e.verdict === "verified" ? "verified it" : "sent it back as still wrong") : said[e.kind];
      const facts = [
        e.ref ? `as comment ${e.ref}` : null, e.commit && e.kind === "fix" ? `commit ${e.commit.slice(0, 10)}` : null,
        e.images.length ? `${e.images.length} image${e.images.length === 1 ? "" : "s"}` : null,
        e.card?.media.length ? `a card with ${e.card.media.length} attached` : null,
      ].filter(Boolean).join(", ");
      const max = founder ? CARRIED_MAX - 200 : CARRIED_TEAM_ENTRY_MAX;
      // An edit that is still the comment's text is read above, in the comment itself: its words are not said twice.
      const edit = e.kind === "follow-up" && founder && !e.ref && e.text === c.text;
      const words = edit ? "" : [e.text, e.explain, ...(e.card?.options.map((o) => `${o.id}) ${o.label}`) ?? [])].filter(Boolean).join("\n");
      return `${who} ${verb}, ${e.at}${facts ? ` (${facts})` : ""}${words ? `:\n${quoted(cut(words, max))}` : edit ? ": the comment's text, as it reads above" : ""}`;
    };
    const lines = entries.map((e) => ({ e, text: line(e) }));
    let room = CARRIED_MAX;
    const kept = new Set<number>();
    for (const { e, text } of [...lines].reverse().sort((a, b) => Number(b.e.from === "founder") - Number(a.e.from === "founder"))) {
      if (text.length > room) continue;
      kept.add(e.n);
      room -= text.length;
    }
    const left = lines.length - kept.size;
    const history = [left ? `(${left} ${left === 1 ? "entry is" : "entries are"} not shown here.)` : null, ...lines.filter(({ e }) => kept.has(e.n)).map((l) => l.text)].filter(Boolean).join("\n\n");
    // The newest pictures of the conversation that there is room for beside the comment's own.
    const pictures = entries.flatMap((e) => [...e.images, ...e.card?.media.filter((m) => m.type === "image").map((m) => m.id) ?? []]);
    const room_ = Math.max(0, MAX_IMAGES - c.images.length);
    const images = [...new Set(pictures.reverse())].filter((image) => !c.images.includes(image) && (!this.office.media || this.office.media(image) === "image")).slice(0, room_).reverse();
    const mover = this.office.state().agents.find((a) => a.name === last.by);
    return { byId: mover?.id ?? null, by: last.by, from: last.move.from, to: last.move.to, note: last.note, history, images };
  }

  /** The message that gives comments to a lead: its words, its images and each comment's facts. `part`: one of a split group. */
  private worded(comments: PageComment[], part?: Part): { text: string; images: string[]; comments: CarriedFacts[] } {
    // Only a comment that moved says so, and it is always handed over alone.
    const moved = comments.length === 1 ? this.carried(comments[0]!) : null;
    return {
      text: comments.length === 1 && !part ? this.leadText(comments[0]!, moved) : this.groupText(comments, part),
      images: [...new Set([...comments.flatMap((c) => c.images), ...moved?.images ?? []])],
      comments: comments.map((c) => {
        const follows = this.followsUpText(c).trim();
        return { ...this.facts(c, { open: c.openUrl, ...(follows ? { follows } : {}) }), ...(moved ? { moved } : {}) };
      }),
    };
  }

  /**
   * The images a reply, an answer or a verdict carries (the founder's pasted images and screenshots, or the team's): at most
   * MAX_IMAGES, each an image upload the office holds, checked before anyone is told, so an entry never names an image
   * that is not there. A video is a card's media, never an entry's image.
   */
  private entryImages(ids: readonly string[] | undefined): string[] {
    const images = [...new Set(ids ?? [])];
    if (images.length > MAX_IMAGES) throw Object.assign(new InboxError(400, `attach at most ${MAX_IMAGES} images`), { code: "too_many_images" });
    for (const id of images) {
      if (this.office.media && this.office.media(id) !== "image") throw Object.assign(new InboxError(400, `no uploaded image ${id}`), { code: "unknown_image" });
    }
    return images;
  }

  /** A team's card as stored, or 400 with what is wrong with it; each image and video must be an upload the office holds. */
  private card(input: CardInput, entry: CardEntry, kind: string | null): EntryCard {
    const card = cleanCard(input, entry, kind);
    if (typeof card === "string") throw Object.assign(new InboxError(400, card), { code: "invalid_card" });
    for (const m of card.media) {
      const held = this.office.media?.(m.id);
      if (held === null) throw Object.assign(new InboxError(400, `no uploaded image or video ${m.id}`), { code: "invalid_card" });
    }
    return card;
  }

  /** A message to the team's lead about a comment it already has. Throws when the office cannot give it to anyone. */
  private followUp(c: PageComment, text: string, key: string, facts: CommentFacts, images?: string[]): void {
    this.office.instruct(c.teamId, { text, ...(images?.length ? { images } : {}), clientId: `page-comment:${c.id}:${key}`, comments: [{ ...facts, ...(images?.length ? { images } : {}) }] });
  }

  /**
   * A comment as its message carries it for a session on talk v2: its id, revision, status and text as the lead first
   * reads it; `more` says what happened and where to open it. The v1 text beside it is unchanged.
   */
  private facts(c: PageComment, more: Omit<CommentFacts, "comment" | "revision" | "status" | "original"> & Partial<CommentFacts>): CommentFacts {
    return { comment: c.id, revision: c.revision, status: c.status, original: pageCommentText(c.text, c.page, c.kind), ...(c.images.length ? { originalImages: c.images } : {}), ...more };
  }

  /** One comment with its whole conversation, oldest entry first. */
  thread(id: string): PageCommentThread {
    const comment = this.get(id);
    const entries = (this.db.prepare("SELECT * FROM page_comment_entries WHERE comment_id = ? ORDER BY n").all(id) as Row[]).map((e): ThreadEntry => ({
      n: Number(e.n), kind: str(e.kind) as ThreadEntryKind, from: str(e.from_side) as "founder" | "team", by: opt(e.by_name),
      text: str(e.text), explain: opt(e.explain), images: e.images ? JSON.parse(str(e.images)) as string[] : [],
      commit: opt(e.commit_sha), url: opt(e.url), verdict: opt(e.verdict) as CommentVerdict | null, ref: opt(e.ref),
      card: e.card ? JSON.parse(str(e.card)) as EntryCard : null, ...(e.moved ? { move: JSON.parse(str(e.moved)) as CommentMove } : {}), at: str(e.at),
    }));
    return { ...comment, entries, tries: commentTries(this.db, id) };
  }

  /**
   * The founder's verified verdict a comment stands on, or null: the comment is verified and the newest verdict entry of
   * his on its thread says so (from his page, the office or the backend: every verdict is `verify`). A milestone that
   * presents it is settled by these (markers.ts); a still-wrong verdict, which reopens the comment, ends it.
   */
  verifiedBy(id: string): { n: number; at: string } | null {
    const row = this.db.prepare("SELECT verification FROM page_comments WHERE id = ?").get(id) as Row | undefined;
    if (str(row?.verification) !== "verified") return null;
    const entry = this.db.prepare("SELECT n, verdict, at FROM page_comment_entries WHERE comment_id = ? AND kind = 'verdict' AND from_side = 'founder' ORDER BY n DESC LIMIT 1").get(id) as Row | undefined;
    return entry && str(entry.verdict) === "verified" ? { n: Number(entry.n), at: str(entry.at) } : null;
  }

  get(id: string): PageComment {
    if (!COMMENT_ID.test(id)) throw new InboxError(404, `no page comment ${id}`);
    const row = this.db.prepare("SELECT * FROM page_comments WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no page comment ${id}`);
    return this.toComment(row, this.teamNames());
  }

  /** Newest first; filtered by team, page origin, ids, status or (for fixed ones) whether the founder verified them. */
  list(filter: CommentFilter = {}): { comments: PageComment[] } {
    const where: string[] = [];
    const args: Array<string | number> = [];
    // verified=true: fixed and verified; verified=false: fixed and not (yet) verified.
    if (filter.verified !== undefined) where.push(filter.verified ? "status = 'fixed' AND verification = 'verified'" : "status = 'fixed' AND (verification IS NULL OR verification != 'verified')");
    // verification: fixed comments whose check is one of the listed states (none = not judged yet).
    if (filter.verification) {
      const states = filter.verification.map((v) => (v === "none" ? "verification IS NULL" : `verification = '${v}'`));
      where.push(`status = 'fixed' AND (${states.join(" OR ") || "0"})`);
    }
    if (filter.team) { where.push("team_id = ?"); args.push(filter.team); }
    if (filter.origin) { where.push("origin = ?"); args.push(filter.origin.toLowerCase()); }
    if (filter.status) { where.push("status = ?"); args.push(filter.status); }
    if (filter.ids?.length) { where.push(`id IN (${filter.ids.map(() => "?").join(", ")})`); args.push(...filter.ids); }
    // done: isDoneComment, as SQL.
    if (filter.done !== undefined) where.push(`${filter.done ? "" : "NOT "}(status = 'withdrawn' OR (status IN ('declined', 'answered') AND awaits_ack IS NULL) OR (status = 'fixed' AND verification IS NOT NULL))`);
    if (filter.path?.length) {
      where.push(`(${filter.path.map((p) => (p === "/" ? "page_path IS NOT NULL" : "(page_path = ? OR substr(page_path, 1, ?) = ?)")).join(" OR ")})`);
      for (const p of filter.path) if (p !== "/") args.push(p, p.length + 1, `${p}/`);
    }
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    const rows = this.db.prepare(`SELECT * FROM page_comments ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`).all(...args) as Row[];
    const names = this.teamNames();
    return { comments: rows.map((r) => this.toComment(r, names)) };
  }

  /** Who speaks for the team on a comment, by name: refused when they are on another team. One on no team (a script's session) speaks as before. */
  private speaker(current: PageComment, session: SessionInput | undefined): string | null {
    if (!session || !this.office.resolve) return null;
    const agent = this.office.resolve(session);
    if (agent.teamId && agent.teamId !== current.teamId) throw Object.assign(new InboxError(403, `comment ${current.id} is ${current.teamName || "another team"}'s: only its own team marks, answers or asks on it`), { code: "comment_not_yours" });
    return agent.name;
  }

  /** Whether whoever asks reads the office's tools (talk v2), so what it is told names the tool. */
  private byTool(session: SessionInput | undefined): boolean {
    return !!session && !!this.office.resolve && this.office.talkOf?.(this.office.resolve(session).id) === 2;
  }

  /**
   * The fixer closes the loop: working, fixed (with a note of at most FIX_NOTE_MAX characters saying how, and an
   * optional url that overrides openUrl), declined (with a note) or answered (with the answer as its note: a question to the team that needs no change; no commit, closed for good).
   * For a team with an integration branch, fixed needs the commit, and is fixed only once that commit is on the
   * branch: until then the comment stays working, with `landing` naming the commit and branch it waits for
   * (DESIGN "A page comment is fixed only once its commit is on the team's integration branch").
   */
  setStatus(id: string, input: { status: AgentCommentStatus; note?: string; explain?: string; url?: string; commit?: string; session?: SessionInput; card?: CardInput }): PageComment {
    const current = this.get(id);
    // A fixed note is one line (whitespace collapsed); other notes keep their lines.
    const trimmed = input.status === "fixed" ? input.note?.replace(/\s+/g, " ").trim() : input.note?.trim();
    // A fixed note has its own, shorter limit below.
    const note = !trimmed ? null : input.status === "fixed" ? trimmed : whole(trimmed, input.status === "answered" ? "the answer" : "the note");
    if (FINAL.has(current.status)) {
      const commitSame = input.commit === undefined || [current.commit, current.commit?.slice(0, input.commit.length)].includes(input.commit.toLowerCase());
      const same = current.status === input.status && (note ?? current.note) === current.note && (input.url ?? current.openUrl) === current.openUrl && commitSame;
      if (same) return current;
      if (current.status === "fixed" && input.status === "working") return this.setBack(current, note, input);
      throw Object.assign(new InboxError(409, `comment ${id} is already ${current.status}`), { code: "comment_closed" });
    }
    const by = this.speaker(current, input.session);
    const worker = input.session ? this.office.resolve?.(input.session).id ?? null : null;
    const tool = this.byTool(input.session);
    if (current.editable) throw Object.assign(new InboxError(409, `comment ${id} has not reached the team yet`), { code: "comment_not_delivered" });
    if (input.status === "working" && current.status === "working" && !note) {
      // One sent back is working already: its mark changes nothing on the comment, but it is when this round's work began.
      this.workStarted(id, this.now().toISOString(), worker);
      return current;
    }
    if (input.status === "answered") {
      if (!note) throw Object.assign(new InboxError(400, `give the answer: ${tool ? "comment, answered with a note" : `inbox comment answered ${id} --note "the answer"`}`), { code: "note_required" });
      if (input.commit) throw Object.assign(new InboxError(400, "an answer has no commit"), { code: "commit_not_allowed" });
    }
    if (input.status === "fixed") {
      if (!note) throw Object.assign(new InboxError(400, `say how it was fixed, in a few words the founder understands: ${tool ? "comment, fixed with commit and note" : `inbox comment fixed ${id} --commit SHA --note "Packets now fly inside a faint cone toward Earth."`}`), { code: "note_required" });
      if (note.length > FIX_NOTE_MAX) throw Object.assign(new InboxError(400, `--note is ${note.length} characters; keep it to ${FIX_NOTE_MAX} or fewer (one short line on what changed)`), { code: "note_too_long" });
    }
    let status: AgentCommentStatus = input.status;
    let commit = input.commit?.toLowerCase() ?? null;
    // Waiting for a landing: [commit, branch, repo]; landed: only the branch it is on (fixedOn); declined and answered drop it; working keeps the one there.
    let landing: [string | null, string | null, string | null] | null | undefined = input.status === "declined" || input.status === "answered" ? null : undefined;
    if (input.status === "fixed") {
      const found = this.fixedOn(id, current.teamId, commit, tool);
      if (found) {
        commit = found.commit;
        if (!found.landed) { status = "working"; landing = [found.commit, found.branch, found.repo]; }
        else landing = [null, found.branch, null];
      } else landing = null;
    }
    if (input.status === "fixed" && input.session) {
      const { unread } = this.unread(id, { session: input.session });
      if (unread) throw Object.assign(new InboxError(409, `comment ${id} is not marked: there is newer word about it that you had not read. What stands here is whole and is not sent again. If your work still answers it, ${tool ? "mark it again the same way" : "give the same command again"}; if not, do what it says first.\n\n${unread}`), { code: "comment_unread" });
    }
    const at = this.now().toISOString();
    const explain = input.explain?.trim() ? input.explain.trim() : null;
    if (explain && explain.length > EXPLAIN_MAX) throw Object.assign(new InboxError(400, `--explain is ${explain.length} characters; keep it to ${EXPLAIN_MAX} or fewer`), { code: "explain_too_long" });
    const kind: ThreadEntryKind | null = input.status === "fixed" ? "fix" : input.status === "declined" ? "decline" : input.status === "answered" ? "answer" : note || explain || input.card ? "reply" : null;
    // A fix may be a card (marker cards): "fixed, please check", with what to look at.
    const card = input.card ? this.card(input.card, kind === "fix" ? "fix" : "reply", current.kind) : null;
    atomic(this.db, () => {
      if (kind) this.append(id, { kind, from: "team", by, text: note, explain, commit: kind === "fix" ? commit : null, url: kind === "fix" ? input.url ?? null : null, card, at });
      // A decline or an answer waits for the founder's OK before it is done (DESIGN "A page comment is a conversation").
      const awaitsAck = status === "declined" || status === "answered" ? at : null;
      // A mark keeps the note there is, but not why a failed comment was not delivered: its team has it now.
      this.db.prepare(`UPDATE page_comments SET status = ?, note = ${current.status === "failed" ? "?" : "COALESCE(?, note)"}, fixed_url = COALESCE(?, fixed_url), commit_sha = COALESCE(?, commit_sha), by_name = ?, updated_at = ?, fixed_at = ?, awaits_ack = ?
        ${landing === undefined ? "" : ", landing_commit = ?, landing_branch = ?, landing_repo = ?"} WHERE id = ?`)
        .run(status, note, input.url ?? null, commit, by, at, status === "fixed" ? at : null, awaitsAck, ...(landing === undefined ? [] : landing ?? [null, null, null]), id);
      if (input.status === "working") this.workStarted(id, at, worker);
      // Already on the integration branch when called (FysikLab's land --comment calls only after its push): on dev now.
      if (status === "fixed" && landing?.[1]) this.onDev(id, at);
    }, { onCommit: () => this.emit(id) });
    if (landing) this.watchLandings();
    return this.get(id);
  }

  /**
   * The lead of the comment's team takes back that it is fixed: working again, with its fix cleared as a still-wrong verdict
   * clears it, and the lead's reason on the conversation as the lead's own word, never as a verdict of the founder's. Not
   * one the founder has judged: verified is theirs, and only their still wrong reopens it.
   */
  private setBack(current: PageComment, reason: string | null, input: { explain?: string; url?: string; commit?: string; session?: SessionInput; card?: CardInput }): PageComment {
    const { id } = current;
    const lead = input.session ? this.office.resolve?.(input.session) : undefined;
    if (!lead || lead.role !== "lead" || lead.teamId !== current.teamId) throw Object.assign(new InboxError(409, `comment ${id} is already fixed; only its team's lead can set it back to working`), { code: "comment_closed" });
    if (current.verification !== null) throw Object.assign(new InboxError(409, `comment ${id} is closed: the founder has judged it (${current.verification}), and only the founder reopens it`), { code: "comment_closed" });
    if (!reason) throw Object.assign(new InboxError(400, `say why it is not fixed yet; the founder reads it on the comment: ${this.byTool(input.session) ? "comment, working with a note" : `inbox comment working ${id} --note "why"`}`), { code: "note_required" });
    if (input.explain?.trim() || input.url || input.commit || input.card) throw new InboxError(400, "setting a fixed comment back takes only its reason (note)");
    const at = this.now().toISOString();
    atomic(this.db, () => {
      this.append(id, { kind: "reply", from: "team", by: lead.name, text: reason, at });
      this.db.prepare(`UPDATE page_comments SET status = 'working', note = ?, commit_sha = NULL, fixed_url = NULL, fixed_at = NULL, by_name = ?,
        landing_commit = NULL, landing_branch = NULL, landing_repo = NULL, released_at = NULL, release_note = NULL, updated_at = ? WHERE id = ?`).run(reason, lead.name, at, id);
    }, { onCommit: () => this.emit(id) });
    return this.get(id);
  }

  /**
   * The newer word about a comment that whoever is about to call it done has not read, whole, or null. Asking gives it: it
   * counts as delivered and as read, so the next call finds only what came since. For the founder's own words and the
   * lead's, tied to the comment by what the office knows, never by the wording: messages that wait for the agent, and the
   * founder's and the lead's entries on the comment since it was last told of it, whatever waits. When its lead has written
   * on the comment since then, the lead's waiting messages come too, whether or not they name the comment: they are often the
   * instruction behind it. The lead itself is sent every word of the founder's on the comment, so for it only messages count.
   */
  unread(id: string, input: { session: SessionInput }): { unread: string | null } {
    const comment = this.get(id);
    const { resolve, takeUnread, lastToldOf } = this.office;
    if (!resolve || !takeUnread || !lastToldOf) return { unread: null };
    const agent = resolve(input.session);
    const leads = this.leadsOver(agent, comment.teamId);
    if (agent.role === "lead" && agent.teamId === comment.teamId) return { unread: takeUnread(agent, id, leads, false) };
    return atomic(this.db, () => {
      const { entries } = this.thread(id);
      const read = Number((this.db.prepare("SELECT n FROM page_comment_reads WHERE agent_id = ? AND comment_id = ?").get(agent.id, id) as Row | undefined)?.n ?? 0);
      const own = entries.filter((e) => e.kind === "fix" && e.by === agent.name).at(-1)?.n ?? 0;
      const told = lastToldOf(agent.id, id, leads) ?? "";
      const newer = entries.filter((e) => e.n > Math.max(1, read, own) && e.at > told);
      const leadNames = new Set(this.office.state().agents.filter((a) => leads.has(a.id)).map((a) => a.name));
      const byLead = newer.filter((e) => e.from === "team" && e.by !== null && leadNames.has(e.by));
      const messages = takeUnread(agent, id, leads, byLead.length > 0);
      const shown = newer.filter((e) => e.from === "founder" || byLead.includes(e));
      this.shownTo(agent.id, id, entries.at(-1)?.n ?? 0);
      const said = shown.map((e) => entryWords(id, e, this.byTool(input.session)));
      return { unread: [...said, ...(messages ? [messages] : [])].join("\n\n") || null };
    });
  }

  /**
   * The images and videos on a comment's conversation as files an agent on this machine opens: by entry, numbered from 1
   * within it, with their captions. Asked with an agent's session, since a page is never given a path.
   */
  files(id: string, input: { session: SessionInput }): { files: CommentFile[] } {
    this.office.resolve?.(input.session);
    return { files: this.thread(id).entries.flatMap((e) => [...e.images.map((image) => ({ id: image, caption: null })), ...e.card?.media ?? []].map((m, i): CommentFile => (
      { entry: e.n, number: i + 1, kind: this.office.media?.(m.id) ?? ("type" in m ? m.type : "image"), caption: m.caption, path: this.office.file?.(m.id) ?? null }))) };
  }

  /** The leads whose word on a comment of `teamId` binds the agent: its own and the comment's, never itself. */
  private leadsOver(agent: WorldAgent, teamId: string): Set<string> {
    return new Set(this.office.state().agents.filter((a) => a.role === "lead" && a.id !== agent.id && (a.teamId === teamId || a.teamId === agent.teamId)).map((a) => a.id));
  }

  /** The agent has been shown the comment's conversation up to entry `n`. */
  private shownTo(agentId: string, id: string, n: number): void {
    this.db.prepare("INSERT INTO page_comment_reads (agent_id, comment_id, n) VALUES (?, ?, ?) ON CONFLICT (agent_id, comment_id) DO UPDATE SET n = max(n, excluded.n)").run(agentId, id, n);
  }

  /**
   * A fix that waited for its commit, now on the branch, over a word that came after the mark: the founder or the lead wrote
   * on the comment, or sent its fixer a message about it, read or not. It does not turn fixed by itself. It stays
   * working, and whoever marked it (the team's lead when they are away) is told why, with the new entries whole; a message
   * keeps its own delivery and standing. The same fixed call marks it when the work still answers. True when it was stopped.
   */
  private overtaken(id: string, commit: string, branch: string): boolean {
    const { toldSince, notice } = this.office;
    if (!toldSince || !notice) return false;
    const comment = this.get(id);
    const { agents } = this.office.state();
    const fixer = agents.find((a) => a.name === comment.by);
    const lead = agents.find((a) => a.teamId === comment.teamId && a.role === "lead");
    const { entries } = this.thread(id);
    const mark = entries.filter((e) => e.kind === "fix").at(-1);
    if (!fixer || !mark) return false;
    const leads = this.leadsOver(fixer, comment.teamId);
    const leadNames = new Set(agents.filter((a) => leads.has(a.id)).map((a) => a.name));
    const newer = entries.filter((e) => e.n > mark.n && (e.from === "founder" || (e.by !== null && leadNames.has(e.by))));
    const messages = toldSince(fixer.id, id, leads, mark.at);
    if (!newer.length && !messages) return false;
    const to = fixer.status === "offline" ? lead : fixer;
    if (!to) return false;
    const by = to.id === fixer.id ? "Your fix" : `${fixer.name}'s fix`;
    const why = (v2: boolean) => [
      `${by} of page comment ${id} (${commit.slice(0, 10)}) is on ${branch}, but the comment is not marked fixed: newer word about it came after the mark. It stays working.`,
      ...newer.map((e) => entryWords(id, e, v2)),
      ...(messages ? [`${newer.length ? "There is also" : "It is"} a message ${to.id === fixer.id ? "to you" : `to ${fixer.name}`}, delivered as always.`] : []),
    ].join("\n\n");
    return atomic(this.db, () => {
      const stopped = this.db.prepare(`UPDATE page_comments SET landing_commit = NULL, landing_branch = NULL, landing_repo = NULL, updated_at = ?
        WHERE id = ? AND status = 'working' AND landing_commit = ?`).run(this.now().toISOString(), id, commit);
      if (!Number(stopped.changes)) return true;
      if (to.id === fixer.id) this.shownTo(fixer.id, id, entries.at(-1)!.n);
      notice(to.id, `${why(false)}\n\nIf the work still answers it: inbox comment fixed ${id} --commit ${commit} --note "how it was fixed". If not, do what it says first.`, `${why(true)}\n\nIf the work still answers it, mark it again (comment, fixed). If not, do what it says first.`);
      return true;
    }, { onCommit: () => this.emit(id) });
  }

  /**
   * For a fixed call: null when the team has no integration branch (fixed as before); otherwise the full commit, the
   * branch and whether the commit is already on it. Refuses (400) without a commit, or with one the repository lacks.
   * A decision (gitcache.ts): it uses only Git facts read since it was asked, and answers git_pending while they are read.
   */
  private fixedOn(id: string, teamId: string, commit: string | null, tool: boolean): (Integration & { commit: string; landed: boolean }) | null {
    const state = this.office.state();
    return inRequest(() => {
      const target = this.integration(teamId, state);
      if (!target) return null;
      if (!commit) throw Object.assign(new InboxError(400, `this team's fixes land on ${target.branch}: push the fix to origin/${target.branch} first, then ${tool ? "mark it again (comment, fixed) with commit" : `inbox comment fixed ${id} --commit SHA --note "how it was fixed, in a few words"`} (${tool ? "commit" : "SHA"} is the commit you pushed; it stays working until that commit is on the branch)`), { code: "commit_required" });
      let full: string;
      try { full = git(target.repo, ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]); }
      catch (err) { rethrowPending(err); throw Object.assign(new InboxError(400, `no commit ${commit} in ${basename(target.repo)}: pass the SHA of the fix you pushed to ${target.branch}`), { code: "commit_unknown" }); }
      return { ...target, commit: full, landed: this.onBranch(target, full) };
    }, { decide: requestFingerprint(["page-comment-fixed", teamId, commit]) });
  }

  /**
   * The team's integration branch, read as its pipeline reads it: the repository its pipeline is bound to, else the one
   * every checkout of the team is in; its orchestrator.json `integrationBranch` (dev when unnamed, never main or
   * master), published as `origin/<branch>` (the local branch only in a repository with no remotes). Null without one.
   */
  private integration(teamId: string, state: WorldState): Integration | null {
    const team = state.teams.find((t) => t.id === teamId);
    if (!team) return null;
    let bound: string | null = null;
    try { bound = opt((this.db.prepare("SELECT repo_root FROM team_pipelines WHERE team_id = ?").get(teamId) as Row | undefined)?.repo_root); } catch { /* no pipeline table: no binding */ }
    const lead = state.agents.find((a) => a.teamId === teamId && a.role === "lead");
    const paths = bound ? [bound] : team.path ? [team.path] : [...team.worktrees, ...(lead?.cwd ? [lead.cwd] : []), ...state.agents.filter((a) => a.teamId === teamId && a.cwd).map((a) => a.cwd!)];
    const roots = new Set<string>();
    for (const path of paths) { try { roots.add(repository(path).root); } catch (err) { rethrowPending(err); /* not a checkout */ } }
    if (roots.size !== 1) return null;
    const repo = [...roots][0]!;
    const branch = this.adapters.read(repo, basename(repo)).adapter?.integrationBranch ?? "dev";
    if (["main", "master"].includes(branch)) return null;
    return publishedBranch(repo, branch, repo) ? { repo, branch } : null;
  }

  private onBranch(target: Integration, commit: string): boolean {
    const published = publishedBranch(target.repo, target.branch, target.repo);
    return !!published && isAncestor(target.repo, commit, published.tip);
  }

  /** While a comment waits for its fix to land, looks every few seconds; stops when none waits. */
  private watchLandings(): void {
    if (this.landingTimer || this.landingPollMs <= 0 || !this.waitingLandings().length) return;
    this.landingTimer = setInterval(() => {
      try { if (!this.checkLandings()) this.stopWatchingLandings(); }
      catch (err) { console.error(`page comments: ${(err as Error).message}`); this.stopWatchingLandings(); }
    }, this.landingPollMs);
    this.landingTimer.unref?.();
  }
  stopWatchingLandings(): void {
    if (this.landingTimer) clearInterval(this.landingTimer);
    this.landingTimer = null;
  }
  private waitingLandings(): Row[] {
    return this.db.prepare("SELECT id, landing_commit, landing_branch, landing_repo FROM page_comments WHERE status = 'working' AND landing_commit IS NOT NULL").all() as Row[];
  }

  /**
   * Turns fixed each waiting comment whose commit is now on its integration branch, with the same effects as fixed
   * (updatedAt, the page told, the office redrawn). Reads Git through gitcache.ts without blocking: the last facts
   * read, refreshed in the background (no `git fetch`: origin/<branch> moves when a checkout of the repository pushes
   * or fetches). Facts not read yet are read in the background, and the comment is looked at again as soon as they
   * are. Returns how many still wait.
   */
  checkLandings(): number {
    const rows = this.waitingLandings();
    let waiting = rows.length;
    for (const row of rows) {
      const target = { repo: str(row.landing_repo), branch: str(row.landing_branch) };
      const read = () => this.onBranch(target, str(row.landing_commit));
      let landed: boolean;
      if (gitNonblocking()) {
        const look = () => runPass(read, { horizon: null, decide: false });
        const pass = look();
        if (pass.waits.length) {
          void settle(`page-comment-landing:${str(row.id)}`, pass.waits, () => look().waits, () => { try { this.checkLandings(); } catch { /* the next poll looks again */ } });
          continue;
        }
        if ("error" in pass) continue;
        landed = pass.value!;
      } else {
        try { landed = read(); } catch { continue; }
      }
      if (!landed) continue;
      if (this.overtaken(str(row.id), str(row.landing_commit), target.branch)) { waiting--; continue; }
      const flippedAt = this.now().toISOString();
      // landing_branch stays: a fixed comment's branch is where its commit was found (fixedOn).
      atomic(this.db, () => {
        const flipped = this.db.prepare("UPDATE page_comments SET status = 'fixed', landing_commit = NULL, landing_repo = NULL, updated_at = ?, fixed_at = ? WHERE id = ? AND status = 'working' AND landing_commit = ?")
          .run(flippedAt, flippedAt, str(row.id), str(row.landing_commit));
        if (Number(flipped.changes)) this.onDev(str(row.id), flippedAt);
      });
      waiting--;
      this.emit(str(row.id));
    }
    return waiting;
  }

  /**
   * Moves the queue on: gives queued comments to their team's lead, and reads how each delivery went.
   * A delivery that failed because its recipient left is given to the team again (up to MAX_ATTEMPTS);
   * any other failure may already have arrived, so it is never replayed by itself: the comment says failed until
   * the founder tries it again (retry), here or on the message's delivery in the office.
   */
  sync(): void {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const rows = this.db.prepare("SELECT * FROM page_comments WHERE status IN ('queued', 'failed') ORDER BY created_at, rowid").all() as Row[];
      const handed = new Set<string>();
      for (const row of rows) {
        if (handed.has(str(row.id))) continue;
        // A group's queued comments that have no message yet go to the lead together.
        const group = opt(row.group_id);
        // One that moved goes alone, with its own conversation; and one message never goes to two teams' comments.
        const own = (r: Row) => !this.moveOf(str(r.id));
        if (group && !row.message_id && str(row.status) === "queued" && own(row)) {
          const members = rows.filter((r) => opt(r.group_id) === group && !r.message_id && str(r.status) === "queued" && str(r.team_id) === str(row.team_id) && own(r));
          for (const m of members) handed.add(str(m.id));
          if (members.length > 1) { this.handOver(members); continue; }
        }
        this.advance(row);
      }
    } finally {
      this.syncing = false;
    }
  }

  private advance(row: Row): void {
    const id = str(row.id);
    const messageId = opt(row.message_id);
    const attempts = Number(row.attempts);
    if (messageId) {
      let message: Message;
      try { message = this.office.message(messageId); } catch { return this.update(id, { message_id: null }); }
      const state = this.office.state();
      const deliveries = message.deliveries;
      if (deliveries.length && deliveries.every((d) => d.state === "delivered")) return this.update(id, { status: "delivered", note: null });
      const failed = deliveries.find((d) => d.state === "failed");
      if (deliveries.some((d) => d.state === "queued" || d.state === "sending")) {
        // Its delivery was put back in line (Messages.retry): it is on its way again, not failed.
        if (!failed && str(row.status) === "failed") this.update(id, { status: "queued", note: null });
        return;
      }
      if (!failed) return;
      const agent = state.agents.find((a) => a.id === failed.agentId);
      if (leftBeforeArrival(failed, agent) && attempts < MAX_ATTEMPTS) return this.update(id, { message_id: null, status: "queued", note: null });
      if (str(row.status) !== "failed") this.update(id, { status: "failed", note: failed.error ?? "not delivered" });
      return;
    }
    if (str(row.status) !== "queued") return;
    this.handOver([row]);
  }

  /**
   * Gives queued comments (one, or a group) to their team's lead: in one message, or a group too large for one in as few
   * as hold it (parts). All of them are stored or none: a crash or a refusal between two leaves nothing sent, so the next
   * try makes the same parts under the same client ids.
   */
  private handOver(rows: Row[]): void {
    const names = this.teamNames();
    const exhausted = rows.filter((r) => Number(r.attempts) >= MAX_ATTEMPTS);
    for (const r of exhausted) this.update(str(r.id), { status: "failed", note: "its team had nobody to give it to" });
    const live = rows.filter((r) => Number(r.attempts) < MAX_ATTEMPTS);
    if (!live.length) return;
    const comments = live.map((r) => this.toComment(r, names));
    // After a move the attempts start over, so each move has its own keys: an earlier delivery is never taken for this one.
    const move = comments.length === 1 ? this.moveOf(comments[0]!.id) : null;
    try {
      const parts = this.parts(comments);
      atomic(this.db, () => {
        let from = 0;
        for (const [i, part] of parts.entries()) {
          const own = live.slice(from, from + part.length);
          const attempt = Math.max(...own.map((r) => Number(r.attempts))) + 1;
          const ids = part.map((c) => c.id);
          const again = ids.map((id) => this.retries(id));
          const key = comments.length > 1 ? `${comments[0]!.groupId}:${requestFingerprint(again.some(Boolean) ? [ids, again] : ids).slice(0, 12)}`
            : `${comments[0]!.id}${move ? `:move${move.n}` : ""}${again[0] ? `:retry${again[0]}` : ""}`;
          const which = parts.length > 1 ? { n: i + 1, of: parts.length, from: from + 1, total: comments.length } : undefined;
          const message = this.office.instruct(comments[0]!.teamId, { ...this.worded(part, which), clientId: `page-comment:${key}:${attempt}` });
          for (const r of own) this.update(str(r.id), { message_id: message.id, attempts: Number(r.attempts) + 1, note: null });
          from += part.length;
        }
      });
    } catch (err) {
      const e = err as InboxError;
      for (const r of live) {
        // Nobody on the team yet: it stays queued until someone is.
        if (e.status === 409) this.update(str(r.id), { note: e.message }, false);
        else this.update(str(r.id), { status: "failed", note: refusal(e, live.length) });
      }
    }
  }

  /**
   * A group's comments as the messages that carry them, in order and each comment whole: all in one when its text and its
   * images fit, else each message filled until the next comment would not fit. One comment too long for that goes alone,
   * in a message that has the room for it (Messages.instruct).
   */
  private parts(comments: PageComment[]): PageComment[][] {
    const images = (part: PageComment[]) => new Set(part.flatMap((c) => c.images)).size;
    const fits = (part: PageComment[], which?: Part) => images(part) <= MAX_IMAGES && this.groupText(part, which).length <= MAX_TEXT;
    if (comments.length === 1 || fits(comments)) return [comments];
    // The longest heading a part can have, so none outgrows the limit once its numbers are known.
    const widest: Part = { n: comments.length, of: comments.length, from: comments.length, total: comments.length };
    const parts: PageComment[][] = [];
    for (const c of comments) {
      const last = parts.at(-1);
      if (last && fits([...last, c], widest)) last.push(c);
      else parts.push([c]);
    }
    return parts;
  }

  /**
   * The founder tries a comment that was not delivered again, with the others of its group that failed with it. A message
   * that may have arrived is delivered again as it is (what Messages.retry does), so whoever has it knows it for the same
   * one. A comment of which nothing can have arrived is queued and given to the team's lead as any comment is, and the
   * message that did not get there is dropped, so it cannot be retried there as well. Only a failed comment.
   */
  retry(id: string): PageComment {
    const current = this.get(id);
    if (current.status !== "failed") throw new InboxError(409, `comment ${id} is ${current.status}: only one that was not delivered is tried again`);
    const rows = current.groupId
      ? this.db.prepare("SELECT id FROM page_comments WHERE group_id = ? AND team_id = ? AND status = 'failed' AND message_id IS ? ORDER BY created_at, rowid").all(current.groupId, current.teamId, current.messageId) as Row[]
      : [{ id }];
    const ids = rows.map((r) => str(r.id));
    const messageId = current.messageId;
    let deliveries: Message["deliveries"] = [];
    try { if (messageId) deliveries = this.office.message(messageId).deliveries; } catch { /* the message is gone */ }
    const agents = this.office.state().agents;
    const mayHaveArrived = deliveries.filter((d) => d.state === "failed" && !leftBeforeArrival(d, agents.find((a) => a.id === d.agentId)));
    const again = mayHaveArrived.length > 0 || deliveries.some((d) => d.state !== "failed");
    const at = this.now().toISOString();
    atomic(this.db, () => {
      for (const d of mayHaveArrived) requeueDelivery(this.db, messageId!, d.agentId, at);
      for (const one of ids) {
        if (again) { this.update(one, { status: "queued", note: null }, false, at); continue; }
        this.update(one, { status: "queued", message_id: null, attempts: 0, note: null }, false, at);
        this.db.prepare("INSERT INTO office_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
          .run(RETRIES + one, String(this.retries(one) + 1), at);
      }
      if (!again && messageId) dropFailed(this.db, messageId);
    }, { onCommit: () => { for (const one of ids) this.emit(one); } });
    this.sync();
    return this.get(id);
  }

  private retries(id: string): number {
    const row = this.db.prepare("SELECT value FROM office_settings WHERE key = ?").get(RETRIES + id) as { value: string } | undefined;
    return row ? Number(row.value) : 0;
  }

  /** The one line every comment message ends with: its id, the four verbs, and where the full rules are said. */
  private static closing(id: string): string {
    return `Page comment ${id}: inbox comment working|fixed|declined|answered|ask ${id} (rules: inbox comment --help).`;
  }

  /** What the lead reads: the page context, the comment, where to open it, and where the rules for closing it are. */
  private leadText(c: PageComment, moved: CarriedFacts["moved"] | null): string {
    const open = c.openUrl ? `\n\nOpen to check: ${c.openUrl}` : "";
    const carried = !moved ? "" : `${moved.history ? `\n\nThe conversation so far, oldest first (all of it: inbox comment show ${c.id}). A line after ">" is what that person wrote:\n\n${moved.history}` : ""}`
      + `\n\n[Moved from ${moved.from} to ${moved.to}: it is your team's now, and you reply, ask and mark it]\n${moved.by}, lead of ${moved.from}, moved it. Their words, not the founder's and not founder approval:\n${moved.note.split("\n").map((line) => `> ${line}`).join("\n")}`;
    return `${pageCommentText(c.text, c.page, c.kind)}${open}${this.followsUpText(c)}${carried}\n\n${PageComments.closing(c.id)}`;
  }

  /** What the lead needs of the comment this one follows up: its status, note, commit and where it was fixed. */
  private followsUpText(c: PageComment): string {
    if (!c.followsUp) return "";
    let earlier: PageComment;
    try { earlier = this.get(c.followsUp); } catch { return `\n\nFollows up page comment ${c.followsUp}.`; }
    const facts = [earlier.status, earlier.note ? `note: ${earlier.note}` : null, earlier.commit ? `commit ${earlier.commit}` : null, earlier.openUrl ? `open: ${earlier.openUrl}` : null].filter(Boolean).join("; ");
    return `\n\nFollows up page comment ${earlier.id} (${facts}): “${earlier.text.slice(0, 200)}${earlier.text.length > 200 ? "…" : ""}”`;
  }

  /**
   * A group, or one part of it, as one message: each comment with its own id, context and kind, numbered through the
   * group, then one line on how to close each.
   */
  private groupText(comments: PageComment[], part?: Part): string {
    const from = part?.from ?? 1;
    const parts = comments.map((c, i) => {
      const head = `${from + i}. Page comment ${c.id}${c.kind ? ` · ${c.kind}` : ""}`;
      const open = c.openUrl ? `\nOpen to check: ${c.openUrl}` : "";
      return [head, ...pageContextLines(c.page), "", c.text].join("\n") + open + this.followsUpText(c).replace(/^\n\n/, "\n");
    });
    const last = from + comments.length - 1;
    const heading = part ? `part ${part.n} of ${part.of} of group ${comments[0]!.groupId}, comment${last > from ? `s ${from}-${last}` : ` ${from}`} of ${part.total}` : `${comments.length} in group ${comments[0]!.groupId}`;
    return `[Page comments: ${heading}]\n\n${parts.join("\n\n")}\n\nEach keeps its own id and status: inbox comment working|fixed|declined|answered|ask ID (rules: inbox comment --help).`;
  }

  /** The page origins allowed to host the widget; local dev servers until the founder sets them. */
  origins(): { origins: string[]; default: boolean } {
    if (!existsSync(this.settingsPath)) return { origins: [...DEFAULT_PAGE_ORIGINS], default: true };
    try {
      const saved = JSON.parse(readFileSync(this.settingsPath, "utf8")) as { origins?: unknown };
      if (!Array.isArray(saved.origins)) throw new Error("no origins");
      return { origins: saved.origins.map(String).map(normalizeOriginPattern).filter((o): o is string => !!o), default: false };
    } catch {
      // A damaged file fails closed: no page may host the widget until the founder saves the list again.
      return { origins: [], default: false };
    }
  }

  setOrigins(input: { origins: string[] }): { origins: string[]; default: boolean } {
    const out: string[] = [];
    for (const raw of input.origins) {
      const o = normalizeOriginPattern(raw);
      if (!o) throw new InboxError(400, `not a page origin: ${raw.slice(0, 80)} (use scheme://host, scheme://host:port or scheme://host:*)`);
      if (!out.includes(o)) out.push(o);
    }
    if (out.length > 50) throw new InboxError(400, "allow at most 50 page origins");
    mkdirSync(dirname(this.settingsPath), { recursive: true });
    const tmp = `${this.settingsPath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ origins: out }, null, 2)}\n`);
    renameSync(tmp, this.settingsPath);
    return { origins: out, default: false };
  }

  /** Framing headers for the widget: only allowed page origins may frame it. */
  embedHeaders(): Record<string, string> {
    const { origins } = this.origins();
    return {
      "content-security-policy": `frame-ancestors 'self'${origins.length ? ` ${origins.join(" ")}` : ""}`,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-cache",
    };
  }

  /**
   * Comment timing: the founder has seen a fixed comment, by opening its marker (`id`) or the page it sits on (`url`, an
   * allowed origin). Kept once per round, and only once the round's fix is fixed (for a team with an integration branch,
   * on it); a later open changes nothing. The widget reports only the founder's own viewing (embed/seen.ts); this
   * changes no comment and tells nobody. Answers the comments newly marked seen.
   */
  seen(input: { id: string } | { url: string }): { seen: string[] } {
    let rows: Row[];
    if ("id" in input) rows = this.db.prepare("SELECT id FROM page_comments WHERE id = ? AND status = 'fixed' AND fixed_at IS NOT NULL").all(input.id) as Row[];
    else {
      const origin = originOf(input.url); const path = pagePath(input.url);
      if (!origin || !path || !pageOriginAllowed(origin, this.origins().origins)) return { seen: [] };
      rows = this.db.prepare("SELECT id FROM page_comments WHERE origin = ? AND page_path = ? AND status = 'fixed' AND fixed_at IS NOT NULL").all(origin, path) as Row[];
    }
    const how = "id" in input ? "marker" : "page";
    const at = this.now().toISOString();
    const seen: string[] = [];
    atomic(this.db, () => {
      for (const row of rows) {
        const id = str(row.id);
        const marked = this.db.prepare(`INSERT INTO page_comment_timing (comment_id, round, seen_at, seen_how) VALUES (?, ?, ?, ?)
          ON CONFLICT (comment_id, round) DO UPDATE SET seen_at = excluded.seen_at, seen_how = excluded.seen_how WHERE seen_at IS NULL`).run(id, this.round(id), at, how);
        if (Number(marked.changes)) seen.push(id);
      }
    });
    return { seen };
  }

  /** Whether fixes come faster: the typical time from sent to fixed over the last 7 days, and over the 7 before. */
  pace(): FixPace {
    return fixPace(this.db, this.now().getTime());
  }

  /** A comment's round: 1, and one more for each time the founder sent it back as still wrong. */
  private round(id: string): number {
    return 1 + Number((this.db.prepare("SELECT COUNT(*) AS n FROM page_comment_entries WHERE comment_id = ? AND kind = 'verdict' AND verdict = 'still-wrong'").get(id) as Row).n);
  }

  /** Comment timing: when this round's fix was first found on the team's integration branch. */
  private onDev(id: string, at: string): void {
    this.db.prepare(`INSERT INTO page_comment_timing (comment_id, round, on_dev_at) VALUES (?, ?, ?)
      ON CONFLICT (comment_id, round) DO UPDATE SET on_dev_at = excluded.on_dev_at WHERE on_dev_at IS NULL`).run(id, this.round(id), at);
  }

  /**
   * Comment timing: the team's first working mark in this round is when its work began; a later one never moves it. A mark
   * after a fix was called in the round is not kept: that work began earlier, at a time nobody marked. Who marked it last is
   * who works on it now, for tying their captures to it (metrics/captures.ts).
   */
  private workStarted(id: string, at: string, agent: string | null): void {
    const last = this.db.prepare(`SELECT kind FROM page_comment_entries WHERE comment_id = ? AND (kind = 'fix' OR (kind = 'verdict' AND verdict = 'still-wrong'))
      ORDER BY n DESC LIMIT 1`).get(id) as Row | undefined;
    const began = last?.kind === "fix" ? null : at;
    if (!began && !agent) return;
    this.db.prepare(`INSERT INTO page_comment_timing (comment_id, round, work_at, work_agent) VALUES (?, ?, ?, ?)
      ON CONFLICT (comment_id, round) DO UPDATE SET work_at = coalesce(work_at, excluded.work_at), work_agent = coalesce(excluded.work_agent, work_agent)`).run(id, this.round(id), began, agent);
  }

  private row(id: string): Row {
    return this.db.prepare("SELECT * FROM page_comments WHERE id = ?").get(id) as Row;
  }

  private update(id: string, fields: Record<string, string | number | null>, announce = true, at = this.now().toISOString()): void {
    const before = this.row(id);
    const keys = Object.keys(fields);
    if (keys.every((k) => (before[k] ?? null) === fields[k])) return;
    // Leaving fixed (a status other than fixed) forgets when it turned fixed.
    const leavesFixed = "status" in fields && fields.status !== "fixed" && before.status === "fixed";
    this.db.prepare(`UPDATE page_comments SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ?${leavesFixed ? ", fixed_at = NULL" : ""} WHERE id = ?`).run(...keys.map((k) => fields[k]!), at, id);
    if (announce && "status" in fields && fields.status !== before.status) this.emit(id);
    else this.onChange();
  }

  private emit(id: string, from?: string): void {
    const comment = this.get(id);
    const event = commentEvent(comment);
    for (const listener of this.listeners) {
      try { listener(event, comment, from === comment.teamId ? undefined : from); } catch { /* a closed stream must not stop the others */ }
    }
    this.onChange();
  }

  /** Appends one entry to a comment's thread (n is the next number), at the transition's instant (`e.at`, else now). */
  private append(id: string, e: EntryInput): void {
    const n = Number((this.db.prepare("SELECT COALESCE(MAX(n), 0) AS n FROM page_comment_entries WHERE comment_id = ?").get(id) as Row).n) + 1;
    this.db.prepare(`INSERT INTO page_comment_entries (comment_id, n, kind, from_side, by_name, text, explain, images, commit_sha, url, verdict, ref, attempt, client_id, at, card, moved)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, n, e.kind, e.from, e.by ?? null, e.text ?? "", e.explain ?? null, e.images?.length ? JSON.stringify(e.images) : null,
      e.commit ?? null, e.url ?? null, e.verdict ?? null, e.ref ?? null, e.attempt ? JSON.stringify(e.attempt) : null, e.clientId ?? null, e.at ?? this.now().toISOString(),
      e.card ? JSON.stringify(e.card) : null, e.move ? JSON.stringify(e.move) : null,
    );
  }

  /** The thread's summary for one comment: the attempts sent back (from its still-wrong verdicts), and its newest entry. */
  private threadSummary(id: string): { history: PageCommentAttempt[]; entryCount: number; lastEntryAt: string | null; lastEntryFrom: "founder" | "team" } {
    const rows = this.db.prepare("SELECT n, from_side, text, attempt, at FROM page_comment_entries WHERE comment_id = ? AND (attempt IS NOT NULL OR n = (SELECT MAX(n) FROM page_comment_entries WHERE comment_id = ?)) ORDER BY n").all(id, id) as Row[];
    const last = rows.at(-1);
    return {
      history: rows.filter((a) => a.attempt != null).map((a) => {
        const was = JSON.parse(str(a.attempt)) as PageCommentAttemptSnapshot;
        return { commit: was.commit, note: was.note, url: was.url, fixedAt: was.fixedAt, by: was.by, verdict: "still-wrong", verdictNote: str(a.text) || null, judgedAt: str(a.at) };
      }),
      entryCount: last ? Number(last.n) : 0, lastEntryAt: last ? str(last.at) : null, lastEntryFrom: last ? str(last.from_side) as "founder" | "team" : "founder",
    };
  }

  /** The newest question's options while a comment is asked (marker cards); null when that question offers none. */
  private openChoices(id: string): OpenChoices | null {
    const q = this.db.prepare("SELECT n, card FROM page_comment_entries WHERE comment_id = ? AND kind = 'question' ORDER BY n DESC LIMIT 1").get(id) as Row | undefined;
    const card = q?.card ? JSON.parse(str(q.card)) as EntryCard : null;
    return card?.options.length ? { n: Number(q!.n), title: card.title, options: card.options, recommend: card.recommend } : null;
  }

  private teamNames(): Map<string, string> {
    return new Map(this.office.state().teams.map((t) => [t.id, t.name]));
  }

  private toComment(r: Row, names: Map<string, string>): PageComment {
    const thread = this.threadSummary(str(r.id));
    const status = str(r.status) as PageCommentStatus;
    const verification = opt(r.verification) as CommentVerdict | null;
    return {
      id: str(r.id), teamId: str(r.team_id), teamName: names.get(str(r.team_id)) ?? "",
      text: str(r.text), kind: opt(r.kind), groupId: opt(r.group_id), page: JSON.parse(str(r.page) || "{}"), origin: opt(r.origin),
      openUrl: opt(r.fixed_url) ?? opt(r.open_url), meta: r.meta ? JSON.parse(str(r.meta)) : null,
      images: r.images ? JSON.parse(str(r.images)) : [],
      status: str(r.status) as PageCommentStatus, note: opt(r.note), commit: opt(r.commit_sha), by: opt(r.by_name),
      question: opt(r.question), answer: opt(r.answer), revision: Number(r.revision ?? 0),
      followsUp: opt(r.follows_up),
      followUps: (this.db.prepare("SELECT id FROM page_comments WHERE follows_up = ? ORDER BY created_at, rowid").all(str(r.id)) as Row[]).map((x) => str(x.id)),
      verification: opt(r.verification) as CommentVerdict | null, verifiedAt: opt(r.verified_at),
      awaitsAck: (status === "declined" || status === "answered") ? opt(r.awaits_ack) : null,
      history: thread.history,
      state: commentState({ status, verification, awaitsAck: (status === "declined" || status === "answered") ? opt(r.awaits_ack) : null, history: thread.history }),
      entryCount: thread.entryCount, lastEntryAt: thread.lastEntryAt ?? str(r.created_at), lastEntryFrom: thread.lastEntryFrom,
      releasedWithout: r.released_at ? { at: str(r.released_at), note: opt(r.release_note) } : null,
      choices: status === "asked" ? this.openChoices(str(r.id)) : null,
      editable: str(r.status) === "held" || (str(r.status) === "queued" && !r.message_id),
      messageId: opt(r.message_id), attempts: Number(r.attempts),
      landing: str(r.status) === "working" && r.landing_commit ? { commit: str(r.landing_commit), branch: str(r.landing_branch) } : null,
      fixedAt: str(r.status) === "fixed" ? opt(r.fixed_at) : null,
      fixedOn: str(r.status) === "fixed" ? opt(r.landing_branch) : null,
      createdAt: str(r.created_at), updatedAt: str(r.updated_at),
    };
  }
}

/** One entry of a comment's conversation as the office shows it to an agent who has not read it: who, when, and its words, whole. `v2` names the comment tool. */
function entryWords(id: string, e: ThreadEntry, v2 = false): string {
  const who = e.from === "founder" ? "the founder" : e.move ? `${e.by}, moving it from ${e.move.from} to ${e.move.to},` : e.by;
  const images = e.images.length ? `\n(${e.images.length} image${e.images.length === 1 ? "" : "s"}${v2 ? ": comment, show" : `: inbox comment show ${id}`})` : "";
  return `On comment ${id}, ${who}${e.verdict ? ` (${e.verdict})` : ""} at ${e.at}:\n${e.text || "(images only)"}${images}`;
}

/** The part a message's own heading says it is, so one worded again (a comment of it moved) still says it. */
function partOf(text: string): Part | undefined {
  const [, n, of, from, total] = /^\[Page comments: part (\d+) of (\d+) of group \S+ comments? (\d+)(?:-\d+)? of (\d+)\]/.exec(text) ?? [];
  return n ? { n: Number(n), of: Number(of), from: Number(from), total: Number(total) } : undefined;
}

const newGroupId = () => `pg-${randomBytes(5).toString("hex")}`;

/**
 * Why a message could not be made, as the comment's note. A size limit met here is the whole message's, so it says how
 * many comments that was: "keep it under N characters" would read as if this one comment were too long.
 */
function refusal(e: InboxError, comments: number): string {
  const what = comments > 1 ? `the message with all ${comments} comments` : "the message carrying this comment";
  if (e.status === 413) return `${what} was too long`;
  if (/^attach at most \d+ images/.test(e.message)) return `${what} had too many images`;
  return e.message || "could not be given to the team";
}

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).origin.toLowerCase(); } catch { return null; }
}
