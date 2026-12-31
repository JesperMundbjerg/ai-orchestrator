// Page comments: the founder comments from any web page to any team. This is the stable,
// vendor-neutral contract shared by the service, the embeddable widget and pages that host it.
// Pure: no I/O, so the origin allowlist and the rendering are tested directly.

/** Where on a page a comment was made. Every field is optional and trimmed to a short size. */
export interface PageContext {
  url?: string;
  title?: string;
  /** A CSS selector for the element the comment is about. */
  selector?: string;
  /** An anchor or fragment id on the page. */
  anchor?: string;
  /** The text the founder had selected. */
  selectedText?: string;
  /** A short note on the viewport, e.g. "390x844 phone". */
  viewport?: string;
}

/** A team a page can address, as `GET /api/page-comments/teams` lists it. */
export interface PageTeam {
  id: string;
  name: string;
  purpose: string;
  status: "blocked" | "working" | "idle" | "offline";
  lead: { name: string; online: boolean } | null;
  /** A lead is on the team and online now; a comment to a team without one waits in its queue. */
  leadPresent: boolean;
}

/** `GET /api/page-comments/teams`: with `?for=KEY`, also the founder's default team for that key, null when there is none. */
export interface PageTeamList {
  teams: PageTeam[];
  defaultTeamId?: string | null;
}

export const PAGE_KEY_MAX = 200;

/**
 * A page's own name for what is commented on, as a default team is kept under it: opaque to the office, one line of 1 to
 * 200 characters once trimmed, without control characters; null when it is not that.
 */
export function cleanPageKey(value: string): string | null {
  const key = value.trim();
  return key && key.length <= PAGE_KEY_MAX && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(key) ? key : null;
}

export interface PageCommentInput {
  text?: string;
  page?: PageContext;
  /** Where the page should go to show the fix (http/https); the fixer's `--url` overrides it. */
  openUrl?: string;
  /** Page-specific fields the office stores and hands back untouched (a JSON object, at most 2 KB). */
  meta?: Record<string, unknown>;
  /** Upload ids from `POST /api/uploads`. */
  images?: string[];
  /** The same client id returns the first message instead of sending twice. */
  clientId?: string;
  /** Comments with the same group id reach the lead together. With `hold`, it waits (held) until the group is sent; without, a held group is sent with it, to the team this comment names. A held group has no team until then. */
  groupId?: string;
  /** Hold it in its group (a new one when no group id is given) until `POST /api/page-comments/groups/:id/send`. */
  hold?: boolean;
  /** An earlier comment this one follows up (e.g. it is still wrong after that fix); the lead sees that comment's note, commit and URL. */
  followsUp?: string;
  /** A free triage word the page chooses (e.g. bug, copy, idea, unsure), shown to the lead; at most 40 characters. */
  kind?: string;
}

/** What a page may change on a comment it sent. Before the office hands it to the lead it changes in place; after, the lead gets the change as a follow-up. */
export interface PageCommentEdit {
  text?: string;
  kind?: string;
  openUrl?: string;
  meta?: Record<string, unknown>;
}

/**
 * held while it waits in an unsent group; queued → delivered → working → fixed | declined | answered; asked while the lead waits for the page's answer
 * (answered → working); withdrawn when the page takes it back; failed when it cannot be delivered.
 */
export const PAGE_COMMENT_STATUSES = ["held", "queued", "delivered", "working", "asked", "fixed", "declined", "answered", "withdrawn", "failed"] as const;
export type PageCommentStatus = (typeof PAGE_COMMENT_STATUSES)[number];
/** What the fixer may set: the rest is the office's own delivery state. */
export const AGENT_COMMENT_STATUSES = ["working", "fixed", "declined", "answered"] as const;
export type AgentCommentStatus = (typeof AGENT_COMMENT_STATUSES)[number];
/**
 * The founder's check of a fixed comment: verified, or still wrong (which reopens the same comment for another attempt).
 * On a declined or answered comment that waits for his look (`awaitsAck`), verified is his OK (it is then done) and still
 * wrong ("still unclear" for an answer, "fix it after all" for a decline) reopens it the same way.
 */
export const COMMENT_VERDICTS = ["verified", "still-wrong"] as const;
export type CommentVerdict = (typeof COMMENT_VERDICTS)[number];
/** What a list can select a fixed comment by: `none` is fixed and not judged yet, the rest are the founder's verdicts. */
export const COMMENT_VERIFICATION_FILTERS = ["none", ...COMMENT_VERDICTS] as const;
export type CommentVerificationFilter = (typeof COMMENT_VERIFICATION_FILTERS)[number];

/** Parses `verification=none,still-wrong`; returns an error message for an unknown or empty value, else the distinct values. */
export function parseVerificationFilter(raw: string): CommentVerificationFilter[] | string {
  const parts = raw.split(",").map((s) => s.trim());
  const bad = parts.find((p) => !(COMMENT_VERIFICATION_FILTERS as readonly string[]).includes(p));
  if (bad !== undefined) return `unknown verification "${bad}": use ${COMMENT_VERIFICATION_FILTERS.join(", ")} (comma-separated)`;
  return [...new Set(parts as CommentVerificationFilter[])];
}

/** Nothing moves a comment out of these. */
export const CLOSED_COMMENT_STATUSES: readonly PageCommentStatus[] = ["fixed", "declined", "answered", "withdrawn"];

/**
 * Nobody has anything left to do on it: withdrawn; declined or answered and seen by the founder (his OK, or closed before
 * the office asked for one: `awaitsAck` null); or fixed and checked by him. A still-wrong verdict reopens the comment
 * (working again), so only an old one — from before reopening, whose follow-up comment carries on — is fixed with that
 * verdict. A fixed comment still waiting for the check, and a declined or answered one waiting for his OK, are not done.
 */
export function isDoneComment(c: { status: PageCommentStatus; verification: CommentVerdict | null; awaitsAck?: string | null }): boolean {
  if (c.status === "declined" || c.status === "answered") return (c.awaitsAck ?? null) === null;
  return c.status === "withdrawn" || (c.status === "fixed" && c.verification !== null);
}
export const KIND_MAX = 40;
/** The suggestions the widget offers; any short word is accepted. */
export const SUGGESTED_KINDS: readonly string[] = ["bug", "copy", "idea", "plan", "unsure"];

/** A triage kind as stored: one short line, or undefined. */
export function cleanKind(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, KIND_MAX) : undefined;
}

/**
 * What a comment's thread entry is. comment: the founder's comment (a draft's is rewritten by edits until it is sent);
 * follow-up: the founder's changed text after the lead had it, or a later comment that follows this one up (`ref`);
 * question: the lead asks; answer: the founder answers a question, or the team answers a comment that asked one;
 * reply: a free note from either side (a team's `working --note` too); fix and decline: the team closes it;
 * verdict: the founder's check (verified, or still wrong/unclear, which reopens it); withdraw: the founder takes it back;
 * move: a lead handed it to another team, with a note (`move` on the entry says from which to which).
 */
export const THREAD_ENTRY_KINDS = ["comment", "follow-up", "question", "answer", "reply", "fix", "decline", "verdict", "withdraw", "move"] as const;
export type ThreadEntryKind = (typeof THREAD_ENTRY_KINDS)[number];

// ── Marker cards ─────────────────────────────────────────────────────────────────────────────────────────────────
// A thread entry may carry a card: what the office's item cards carry (a title, images and videos, options to choose), so
// a marker's conversation holds the team's findings, a plan, a question with options, "fixed, please check", and the
// founder's choice. The entry kind stays what it was (reply, question, fix, answer); the card is how it is presented, and
// a card never moves the comment's status (DESIGN "A marker's card is how an entry is presented").

/** finding: the team shows what it found (a reply); plan: a reply or question on a comment of kind "plan";
 * question: the team asks, with options to choose; check: a fix with what to look at; choice: the founder's pick. */
export const CARD_TYPES = ["finding", "plan", "question", "check", "choice"] as const;
export type CardType = (typeof CARD_TYPES)[number];
/** An image or a video, by its upload id (served at /uploads/ID; a video with byte ranges). */
export interface CardMedia { id: string; type: "image" | "video"; caption: string | null }
/** One image or video of a comment's conversation as a file: which entry, its number there from 1, and its absolute path (null when the office no longer holds it). */
export interface CommentFile { entry: number; number: number; kind: "image" | "video"; caption: string | null; path: string | null }
export interface CardOption { id: string; label: string; consequence: string | null }
export interface EntryCard {
  type: CardType;
  title: string | null;
  media: CardMedia[];
  /** A question's options, ids a, b, c…; empty otherwise. */
  options: CardOption[];
  /** The option id the team recommends, if any. */
  recommend: string | null;
  /** On the founder's choice: the option chosen (as it was offered). */
  choice: CardOption | null;
}
/**
 * What the team sends with a reply, a question or a fix to make it a card. Whether it is a plan is not the team's to
 * say: a reply or question on a comment of kind "plan" is a plan card, and a fix is always a check.
 */
export interface CardInput {
  title?: string;
  media?: Array<{ id: string; caption?: string }>;
  /** "Label" or "Label: consequence", as `inbox decide --option` takes them; 2 to 6. */
  options?: string[];
  /** An option's label or id (a, b…). */
  recommend?: string;
}
/** Which entry a card presents: the team's reply, its question, or its fix. */
export type CardEntry = "reply" | "question" | "fix";
/** A comment of this kind is a planning thread: the team's replies and questions on it are plan cards. */
export const isPlanKind = (kind: string | null | undefined): boolean => kind?.trim().toLowerCase() === "plan";
/** The open question's options, on the comment and its event while it is asked, so a pin can offer them without the thread. */
export interface OpenChoices { n: number; title: string | null; options: CardOption[]; recommend: string | null }

export const CARD_TITLE_MAX = 160;
export const CARD_MEDIA_MAX = 8;
export const CARD_OPTIONS_MAX = 6;
/** An image upload (`POST /api/uploads`) or a video upload (`POST /api/uploads/video`). */
export const MEDIA_ID = /^[0-9a-f-]{36}\.(png|jpg|gif|webp|mp4|webm|mov)$/;
export const VIDEO_ID = /^[0-9a-f-]{36}\.(mp4|webm|mov)$/;

/** Where a card's image or video is served on the office (relative: the views prefix the office's origin when framed). */
export function mediaUrl(m: Pick<CardMedia, "id">): string {
  return `/uploads/${m.id}`;
}

/** "Label: consequence" → an option; ids are a, b, c… in order. */
export function parseCardOption(raw: string, index: number): CardOption {
  const s = raw.replace(/\s+/g, " ").trim();
  const at = s.indexOf(": ");
  const label = (at > 0 ? s.slice(0, at) : s).slice(0, 120);
  const consequence = at > 0 ? s.slice(at + 2).slice(0, 400) || null : null;
  return { id: String.fromCharCode(97 + index), label, consequence };
}

/**
 * A card as stored, or an error message: title one line, media checked by id (type from the id), options parsed (none,
 * or 2 to 6, on a question only), the recommendation matched to an option by id or label. The card's type follows from
 * the entry and the comment's kind: a fix is a check, a reply a finding and a question a question, except on a comment of
 * kind "plan", where a reply or a question is a plan. A `plan` field is refused: a fix is never a plan, and a plan is the
 * comment's kind, not the card's.
 */
export function cleanCard(input: CardInput, entry: CardEntry, kind: string | null = null): EntryCard | string {
  if ((input as { plan?: unknown }).plan !== undefined) {
    return entry === "fix" ? "a fix is a check card, never a plan: a plan is the team's reply or question on a comment of kind plan"
      : "a plan card comes from the comment's kind: reply or ask on a comment of kind plan";
  }
  const type: Exclude<CardType, "choice"> = entry === "fix" ? "check" : isPlanKind(kind) ? "plan" : entry === "reply" ? "finding" : "question";
  const title = input.title?.replace(/\s+/g, " ").trim().slice(0, CARD_TITLE_MAX) || null;
  const media: CardMedia[] = [];
  for (const m of input.media ?? []) {
    if (!MEDIA_ID.test(m.id)) return `media ${String(m.id).slice(0, 60)} is not an uploaded image or card video`;
    if (!media.some((x) => x.id === m.id)) media.push({ id: m.id, type: VIDEO_ID.test(m.id) ? "video" : "image", caption: m.caption?.replace(/\s+/g, " ").trim().slice(0, 200) || null });
  }
  if (media.length > CARD_MEDIA_MAX) return `attach at most ${CARD_MEDIA_MAX} images and videos`;
  const raw = (input.options ?? []).filter((o) => o.trim());
  if (raw.length === 1) return "one option is not a choice: give 2 or more, or none";
  if (raw.length > CARD_OPTIONS_MAX) return `give at most ${CARD_OPTIONS_MAX} options`;
  if (raw.length && entry !== "question") return "only a question offers options";
  const options = raw.map(parseCardOption);
  let recommend: string | null = null;
  if (input.recommend?.trim()) {
    const want = input.recommend.trim().toLowerCase();
    const found = options.find((o) => o.id === want || o.label.toLowerCase() === want || want.startsWith(o.label.toLowerCase()));
    if (!found) return options.length ? `recommend one of the options (${options.map((o) => o.label).join(", ")})` : "a recommendation needs options";
    recommend = found.id;
  }
  return { type, title, media, options, recommend, choice: null };
}

/** The theme tokens a host page may set on the office's embedded views, each a CSS custom property. */
export const THEME_TOKENS = {
  bg: "--bg", surface: "--soft", text: "--text", muted: "--muted", line: "--line", controlLine: "--control-line",
  accent: "--accent", onAccent: "--on-accent", ok: "--ok", warn: "--warn", team: "--team", founder: "--founder",
  radius: "--radius", font: "--font", fontSize: "--font-size",
} as const;
export type ThemeToken = keyof typeof THEME_TOKENS;
/** A colour (#hex, rgb(), hsl(), or a named colour), a length (px/rem/em) or a font list: nothing that loads or escapes. */
const TOKEN_VALUE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([\d\s.,%/-]+\)|[a-z]{3,20}|\d{1,3}(\.\d+)?(px|rem|em)|[\w\s"',-]{1,120})$/i;
/** Only known tokens with safe values; anything else is dropped. */
export function cleanTheme(input: unknown): Partial<Record<ThemeToken, string>> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: Partial<Record<ThemeToken, string>> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!(k in THEME_TOKENS) || typeof v !== "string") continue;
    const value = v.trim();
    if (value && TOKEN_VALUE.test(value) && !/url|expression|[;{}<>\\]/i.test(value)) out[k as ThemeToken] = value;
  }
  return out;
}

/** One entry of a comment's conversation, oldest first; entries are only ever appended (DESIGN "A page comment is a conversation"). */
export interface ThreadEntry {
  /** 1, 2, … within its comment, never reused: a page remembers the last n it showed to tell what is new. */
  n: number;
  kind: ThreadEntryKind;
  /** Which side said it: the founder (or his page), or the team. */
  from: "founder" | "team";
  /** The agent's office name for a team entry, when known; null for the founder. */
  by: string | null;
  /** What was said ("" when only images); for a team's fix, decline or answer, its short note. */
  text: string;
  /** For a team's fix, decline or answer: the fuller explanation (`--explain`); else null. */
  explain: string | null;
  /** Upload ids, as a comment's images. */
  images: string[];
  /** A fix's commit; for a still-wrong verdict, the commit it judged. */
  commit: string | null;
  /** Where a fix is to be opened (the fixer's --url). */
  url: string | null;
  verdict: CommentVerdict | null;
  /** For a follow-up made as its own comment: that comment's id. */
  ref: string | null;
  /** The card this entry is presented as (marker cards), or null for a plain entry. */
  card: EntryCard | null;
  /** Only on a move: the team it left and the team it went to, with their names as they were then. */
  move?: CommentMove;
  at: string;
}

/** A comment handed from one team to another (`POST /api/page-comments/:id/move`). */
export interface CommentMove { fromId: string; from: string; toId: string; to: string }

/**
 * One word for where a comment stands, for a page's pins and the office alike (derived; `commentState`):
 * draft (held), open (queued or delivered), failed (not delivered to its team: the founder tries it again), working, asked, fixed (not judged yet), declined and answered (the
 * team closed it that way and it waits for the founder's OK), still-wrong (sent back and not fixed or answered again),
 * done (`isDoneComment`).
 */
export const COMMENT_STATES = ["draft", "open", "failed", "working", "asked", "fixed", "declined", "answered", "still-wrong", "done"] as const;
export type CommentState = (typeof COMMENT_STATES)[number];

export function commentState(c: { status: PageCommentStatus; verification: CommentVerdict | null; awaitsAck?: string | null; history: readonly unknown[] }): CommentState {
  if (isDoneComment(c)) return "done";
  switch (c.status) {
    case "held": return "draft";
    case "asked": return "asked";
    case "fixed": return "fixed";
    case "declined": return "declined";
    case "answered": return "answered";
    case "failed": return "failed";
    case "queued": case "delivered": return c.history.length ? "still-wrong" : "open";
    default: return c.history.length ? "still-wrong" : "working";
  }
}

/**
 * Where a pin sits: `screen` in 0..1 of the viewport, `world` a scene point (either may be null), and optionally `rel`, where
 * in its owner's screen box (0..1) the click fell; the owner itself stays in `meta.owners`. The page keeps it at `meta.pin`.
 */
export interface PagePin {
  screen: { x: number; y: number } | null;
  world: [number, number, number] | null;
  rel?: { x: number; y: number };
}

/** Why `meta.pin` is not a pin, or null when it is one (or absent). */
export function pinProblem(meta: Record<string, unknown> | null | undefined): string | null {
  if (!meta || !("pin" in meta)) return null;
  const pin = meta.pin as Record<string, unknown> | null;
  const shape = "must be {screen: {x, y} in 0..1 or null, world: [x, y, z] or null, rel?: {x, y} in 0..1}";
  if (!pin || typeof pin !== "object" || Array.isArray(pin)) return shape;
  if (Object.keys(pin).some((k) => k !== "screen" && k !== "world" && k !== "rel")) return shape;
  const unit = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
  const point = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 2 && unit((v as Record<string, unknown>).x) && unit((v as Record<string, unknown>).y);
  if (pin.screen !== null && pin.screen !== undefined && !point(pin.screen)) return shape;
  if ("rel" in pin && !point(pin.rel)) return shape;
  const world = pin.world;
  if (world !== null && world !== undefined && !(Array.isArray(world) && world.length === 3 && world.every((v) => typeof v === "number" && Number.isFinite(v)))) return shape;
  return null;
}

/** Parses `path=/en/orbits,/da/orbits`: each a pathname prefix; an error message when one is not. */
export function parsePathFilter(raw: string): string[] | string {
  const parts = raw.split(",").map((p) => p.trim());
  const bad = parts.find((p) => !/^\/[^\s?#]*$/.test(p) || p.length > 300);
  if (bad !== undefined) return `path must be pathname prefixes such as /en/orbits (comma-separated), not "${bad.slice(0, 80)}"`;
  return [...new Set(parts.map((p) => p.replace(/\/+$/, "") || "/"))];
}

/** Is a pathname one of the prefixes, or under one at a "/" boundary (/en/orbits matches /en/orbits/2, never /en/orbits2)? */
export function pathUnder(pathname: string | null | undefined, prefixes: readonly string[]): boolean {
  if (!pathname) return false;
  return prefixes.some((p) => p === "/" || pathname === p || pathname.startsWith(`${p}/`));
}

/** The pathname of a page url, or null. */
export function pagePath(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).pathname; } catch { return null; }
}

/**
 * An earlier attempt at a comment that the founder sent back as still wrong (or, for an answer, still unclear). Derived from the
 * thread (each still-wrong verdict keeps what it judged); kept as `history` for the screens and the awaiting rule that read it.
 */
export interface PageCommentAttempt {
  /** The fix commit that attempt named, if any. */
  commit: string | null;
  /** The fixer's note on that attempt. */
  note: string | null;
  /** The fixer's --url for that attempt, if any. */
  url: string | null;
  fixedAt: string | null;
  by: string | null;
  verdict: "still-wrong";
  /** What the founder said was still wrong (it went to the team as the new instruction). */
  verdictNote: string | null;
  judgedAt: string;
}

/** The founder let a release go without this comment: when, and why if he said. */
export interface PageCommentRelease {
  at: string;
  note: string | null;
}

/** What an earlier attempt was: a fix has a fixedAt (every fixed comment gets one); an answer, which is never fixed, has none. */
export function attemptKind(a: Pick<PageCommentAttempt, "fixedAt">): "fix" | "answer" {
  return a.fixedAt === null ? "answer" : "fix";
}

/** A page comment the office queues, delivers and tracks until it is fixed, declined or answered. */
export interface PageComment {
  id: string;
  teamId: string;
  teamName: string;
  text: string;
  /** The page's triage kind, if it gave one. */
  kind: string | null;
  /** Comments queued together share a group id and reach the lead in one message; each keeps its own id and status. */
  groupId: string | null;
  page: PageContext;
  /** The page origin it was made on (from its url or openUrl), for filtering; null when neither is given. */
  origin: string | null;
  /** Where to open the fix: the fixer's url when given, else the page's own openUrl. */
  openUrl: string | null;
  meta: Record<string, unknown> | null;
  images: string[];
  status: PageCommentStatus;
  /** The fixer's note (required to decline, and for answered, where it is the answer itself), or why delivery failed. */
  note: string | null;
  commit: string | null;
  /** The lead's last question about it (status "asked" until the page answers). */
  question: string | null;
  /** The page's (or the founder's) answer to that question. */
  answer: string | null;
  /** Who set the last working/fixed/declined/answered status or asked, by office name; null for the office or the founder. */
  by: string | null;
  /** How many times the page edited it. */
  revision: number;
  /** The earlier comment this one follows up (comments made before still-wrong reopened the same comment). */
  followsUp: string | null;
  /** Later comments that follow this one up, oldest first. */
  followUps: string[];
  /** The founder's check once it is fixed (or his OK on a decline or answer: verified); null until checked. */
  verification: CommentVerdict | null;
  /** Declined or answered and waiting for the founder's OK (`POST /:id/verify`): since when; null otherwise, and for one
   * closed before the office asked for an OK (it is history, and done). */
  awaitsAck: string | null;
  verifiedAt: string | null;
  /** Earlier attempts the founder found still wrong, oldest first; the comment reopened after each (derived from the thread). */
  history: PageCommentAttempt[];
  /** Where it stands in one word (derived; `commentState`). */
  state: CommentState;
  /** How many entries its thread has: the n of the newest (`GET /api/page-comments/:id` carries them). */
  entryCount: number;
  /** When the newest entry was made, and which side made it. */
  lastEntryAt: string;
  lastEntryFrom: "founder" | "team";
  /** The founder released without it (it left the awaiting list until it turns fixed again); null otherwise. */
  releasedWithout: PageCommentRelease | null;
  /** While it is asked with options (marker cards), the options to choose from; null otherwise. */
  choices: OpenChoices | null;
  /** The office has not handed it to the lead yet, so an edit or withdraw changes it in place. */
  editable: boolean;
  /** The office message that carried it to the lead (the latest one when it was sent again). */
  messageId: string | null;
  /** How many times the office has given it to the team. */
  attempts: number;
  /** Marked fixed with a commit its team's integration branch does not have yet: it stays working until the
   * commit is on that branch (`origin/<branch>`), then turns fixed. Null otherwise. */
  landing: { commit: string; branch: string } | null;
  /** When it turned fixed (a direct fix, or its waiting landing reaching the branch); null while it is not fixed.
   * Unlike updatedAt, verification and other edits never move it. */
  fixedAt: string | null;
  /** For a fixed comment, the integration branch its commit was found on (`origin/<branch>`); null when its team has no
   * integration branch (fixed at once), when it was fixed before the office kept this, and while it is not fixed. */
  fixedOn: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One comment with its whole conversation: what `GET /api/page-comments/:id` answers. */
export interface PageCommentThread extends PageComment {
  entries: ThreadEntry[];
  /** How long each try took and what its captures cost, oldest first; only what the records know. */
  tries: CommentTry[];
}

/**
 * One try at a comment: the first starts when it was sent, each later one when the founder sent it back. The team's times run
 * from that start without the founder's time to answer; null is unknown or not reached.
 */
export interface CommentTry {
  round: number;
  takenUpMs: number | null;
  /** How long the team waited for the founder's answers in it, before its fix; null when it did not. */
  answerMs: number | null;
  fixedMs: number | null;
  verdict: CommentVerdict | null;
  /** From the fix to the verdict. */
  verdictMs: number | null;
  captures: TryCaptures | null;
}

/** The holds of the capture lease that were for one try. A hold for several comments is whole on each, and `sharedWith` says so. */
export interface TryCaptures {
  holds: number;
  waitMs: number;
  /** How long the ended ones held the lease; null while none has ended. */
  usedMs: number | null;
  /** Summed over the holds that said; null when none did. */
  pictures: number | null;
  frames: number | null;
  /** Every hold has ended and said what it made: without it the numbers are the least there were. */
  complete: boolean;
  /** How many other comments any of these holds was also for. */
  sharedWith: number;
}

/** The typical (median) time from sent to fixed over the last 7 days and the 7 before, with how many fixes each is over, and the comments with no fix yet, which are in neither. */
export interface FixPace {
  recent: { medianMs: number | null; fixes: number };
  before: { medianMs: number | null; fixes: number };
  open: { comments: number; oldestMs: number | null };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A length of time as a person says it. */
export function tookText(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return "under 1 min";
  if (min < 60) return `${min} min`;
  const h = ms / 3_600_000;
  return h < 48 ? `${+h.toFixed(1)} h` : `${+(h / 24).toFixed(1)} days`;
}
const afterText = (ms: number) => (ms < 30_000 ? "within 1 min" : `after ${tookText(ms)}`);

/** One try in a line, only what is known; empty when nothing is. */
export function tryText(t: CommentTry): string {
  const parts: string[] = [];
  if (t.takenUpMs !== null) parts.push(`taken up ${afterText(t.takenUpMs)}`);
  if (t.answerMs !== null) parts.push(`waited for your answer ${tookText(t.answerMs)}`);
  if (t.fixedMs !== null) parts.push(`fixed ${afterText(t.fixedMs)}${t.answerMs !== null ? " of its own time" : ""}`);
  if (t.verdict && t.verdictMs !== null) parts.push(`${t.verdict === "verified" ? "accepted" : "sent back"} ${tookText(t.verdictMs)} later`);
  const c = t.captures;
  if (c) {
    const least = c.complete ? "" : "at least ";
    const facts = [c.waitMs ? `waited ${tookText(c.waitMs)}` : "no wait"];
    if (c.usedMs !== null) facts.push(`used ${tookText(c.usedMs)}`);
    if (c.pictures !== null) facts.push(`${least}${plural(c.pictures, "picture")}`);
    if (c.frames) facts.push(`${least}${plural(c.frames, "film frame")}`);
    if (c.pictures === null && c.frames === null && c.usedMs !== null) facts.push("pictures not known");
    parts.push(`captures: ${facts.join(", ")}${c.sharedWith ? `, shared with ${plural(c.sharedWith, "other comment")}` : ""}`);
  }
  const line = parts.join(" · ");
  return line ? (t.round > 1 ? `Try ${t.round}: ${line}` : line[0]!.toUpperCase() + line.slice(1)) : "";
}

/** Whether it is getting faster, in a line, and what it leaves out; null when nothing was fixed in either week. */
export function paceText(p: FixPace): { line: string; note: string } | null {
  if (!p.recent.fixes && !p.before.fixes) return null;
  const week = (w: FixPace["recent"], when: string) => (w.medianMs === null ? `no fixes ${when}` : `${tookText(w.medianMs)} ${when} (${plural(w.fixes, "fix", "fixes")})`);
  return {
    line: `Sent to fixed, typically: ${week(p.recent, "in the last 7 days")}, ${week(p.before, "in the 7 days before")}`,
    note: p.open.comments ? `Not counted: ${plural(p.open.comments, "comment")} not fixed yet, the oldest for ${tookText(p.open.oldestMs ?? 0)}` : "No comment is waiting for a fix",
  };
}

/** What a page hears when a comment changes: the event the SSE stream and the widget relay carry. */
export interface PageCommentEvent {
  id: string;
  teamId: string;
  teamName: string;
  groupId: string | null;
  status: PageCommentStatus;
  text: string;
  kind: string | null;
  openUrl: string | null;
  note: string | null;
  commit: string | null;
  question: string | null;
  answer: string | null;
  by: string | null;
  revision: number;
  editable: boolean;
  followsUp: string | null;
  followUps: string[];
  verification: CommentVerdict | null;
  verifiedAt: string | null;
  /** See PageComment.awaitsAck. */
  awaitsAck: string | null;
  history: PageCommentAttempt[];
  releasedWithout: PageCommentRelease | null;
  /** See PageComment.choices. */
  choices: OpenChoices | null;
  meta: Record<string, unknown> | null;
  state: CommentState;
  entryCount: number;
  lastEntryAt: string;
  lastEntryFrom: "founder" | "team";
  /** When it turned fixed (see PageComment.fixedAt); null while it is not fixed. */
  fixedAt: string | null;
  updatedAt: string;
}

export const commentEvent = (c: PageComment): PageCommentEvent => ({
  id: c.id, teamId: c.teamId, teamName: c.teamName, groupId: c.groupId, status: c.status, text: c.text, kind: c.kind,
  openUrl: c.openUrl, note: c.note, commit: c.commit, question: c.question, answer: c.answer, by: c.by,
  revision: c.revision, editable: c.editable, followsUp: c.followsUp, followUps: c.followUps,
  verification: c.verification, verifiedAt: c.verifiedAt, awaitsAck: c.awaitsAck, history: c.history, releasedWithout: c.releasedWithout, choices: c.choices, meta: c.meta,
  state: c.state, entryCount: c.entryCount, lastEntryAt: c.lastEntryAt, lastEntryFrom: c.lastEntryFrom, fixedAt: c.fixedAt, updatedAt: c.updatedAt,
});

export const META_MAX_BYTES = 2048;
export const COMMENT_ID = /^pc-[0-9a-f]{10}$/;
export const GROUP_ID = /^pg-[0-9a-f]{10}$/;
/** At most this many comments in one group. */
export const GROUP_MAX = 20;

export const PAGE_CONTEXT_LIMITS: Readonly<Record<keyof PageContext, number>> = {
  url: 500, title: 160, selector: 240, anchor: 120, selectedText: 600, viewport: 160,
};

/** The page origins that may host the widget when the founder has not set any: local dev servers. */
export const DEFAULT_PAGE_ORIGINS: readonly string[] = ["http://localhost:*", "http://127.0.0.1:*"];

/** `scheme://host`, `scheme://host:port` or `scheme://host:*` (CSP source syntax, so it doubles as frame-ancestors). */
const ORIGIN_PATTERN = /^(https?):\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\])(?::(\d{1,5}|\*))?$/;

/** A pattern the founder may allow, normalized to lower case; null when it is not one. */
export function normalizeOriginPattern(value: string): string | null {
  const v = value.trim().toLowerCase().replace(/\/+$/, "");
  const m = ORIGIN_PATTERN.exec(v);
  if (!m) return null;
  if (m[3] && m[3] !== "*" && (Number(m[3]) < 1 || Number(m[3]) > 65535)) return null;
  return v;
}

/** The address a comment is looked at on: where its fix shows if the team said so, else where it was written; only ever http(s). */
export function commentAddress(c: { openUrl: string | null; page: { url?: string } }): string | null {
  for (const url of [c.openUrl, c.page.url]) if (url && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)) return url;
  return null;
}

/**
 * Is a message's origin (a browser's `event.origin`, exactly `scheme://host[:port]`) on the
 * allowlist? `*` matches any port, including none. Anything else — `null`, paths, other
 * schemes, a host that only ends with an allowed one — is refused.
 */
export function pageOriginAllowed(origin: string, allowlist: readonly string[]): boolean {
  if (typeof origin !== "string") return false;
  const m = /^(https?):\/\/([^/:?#]+|\[[^\]/]+\])(?::(\d+))?$/.exec(origin.toLowerCase());
  if (!m) return false;
  const [, scheme, host, port] = m;
  for (const entry of allowlist) {
    const p = /^(https?):\/\/(.+?)(?::(\d+|\*))?$/.exec(entry);
    if (!p || p[1] !== scheme || p[2] !== host) continue;
    if (p[3] === "*") return true;
    if ((p[3] ?? null) === (port ?? null)) return true;
  }
  return false;
}

const clip = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/\s+/g, " ").trim();
  if (!s) return undefined;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** Only known fields, as one-line strings within their limits; unknown fields are dropped. */
export function cleanPageContext(input: unknown): PageContext {
  if (!input || typeof input !== "object") return {};
  const out: PageContext = {};
  for (const key of Object.keys(PAGE_CONTEXT_LIMITS) as Array<keyof PageContext>) {
    const v = clip((input as Record<string, unknown>)[key], PAGE_CONTEXT_LIMITS[key]);
    if (v) out[key] = v;
  }
  if (out.url && !/^https?:\/\//i.test(out.url)) delete out.url;
  return out;
}

/** The page context as short lines: where (title and url), at what (element, anchor, viewport), and the selection. */
export function pageContextLines(context: PageContext): string[] {
  const page = cleanPageContext(context);
  const lines: string[] = [];
  const where = [page.title ? `"${page.title}"` : null, page.url ?? null].filter(Boolean).join(" ");
  if (where) lines.push(`On ${where}`);
  const at = [page.selector ? `element ${page.selector}` : null, page.anchor ? `#${page.anchor.replace(/^#/, "")}` : null, page.viewport ? `viewport ${page.viewport}` : null].filter(Boolean);
  if (at.length) lines.push(`At: ${at.join(" · ")}`);
  if (page.selectedText) lines.push(`Selected: "${page.selectedText}"`);
  return lines;
}

/** The message text the lead reads: a header naming it a page comment (and its kind), the compact context, then the comment. */
export function pageCommentText(text: string, context: PageContext, kind?: string | null): string {
  const head = [kind ? `[Page comment · ${kind}]` : "[Page comment]", ...pageContextLines(context)].join("\n");
  const body = text.trim();
  return body ? `${head}\n\n${body}` : head;
}

// The postMessage contract between a host page and the widget at /embed/comment.
export const EMBED_PROTOCOL = "office-comment";
export const EMBED_VERSION = 1;

/** Host page → widget. Sent after the widget's `ready`, and again whenever the context changes. */
export interface EmbedContextMessage {
  type: "office-comment:context";
  version: 1;
  page?: PageContext;
  /** Where the page should go to show the fix; on the host's own origin, else dropped. */
  openUrl?: string;
  /** Page-specific fields handed back untouched with every status event. */
  meta?: Record<string, unknown>;
  /** A triage kind to preselect in the widget. */
  kind?: string;
  /** A team to preselect when this page origin has no remembered choice. */
  defaultTeamId?: string;
  /** PNG/JPEG/GIF/WebP data URLs the widget uploads and attaches (at most 8). */
  screenshots?: string[];
}

/** One comment a host page sends in a group through the widget (the widget adds its own page context to each). */
export interface EmbedGroupItem {
  text: string;
  kind?: string;
  page?: PageContext;
  openUrl?: string;
  meta?: Record<string, unknown>;
}

/**
 * Host page → widget: act on this page's own comments. `requestId` comes back on the matching
 * `office-comment:result`. Edit, withdraw and answer only reach comments made on the host's origin.
 */
export type EmbedActionMessage =
  | { type: "office-comment:edit"; version: 1; requestId?: string; id: string } & PageCommentEdit
  | { type: "office-comment:withdraw"; version: 1; requestId?: string; id: string; note?: string }
  | { type: "office-comment:answer"; version: 1; requestId?: string; id: string; text: string }
  | { type: "office-comment:verify"; version: 1; requestId?: string; id: string; verdict: CommentVerdict; note?: string }
  | { type: "office-comment:send-group"; version: 1; requestId?: string; teamId?: string; clientId?: string; comments: EmbedGroupItem[] }
  // Marker cards: the founder's free reply, and their choice among an open question's options. `question` is the n of
  // the question entry chosen on (the status event's choices.n): sent again, the same choice is a no-op, and a choice
  // meant for a question that is no longer open is refused rather than taken for the newer one.
  | { type: "office-comment:reply"; version: 1; requestId?: string; id: string; text: string }
  | { type: "office-comment:choose"; version: 1; requestId?: string; id: string; option: string; note?: string; question?: number };

/** Host page → the composer or the thread view: its theme tokens (THEME_TOKENS), applied to that view's own look. */
export interface EmbedThemeMessage { type: "office-comment:theme"; version: 1; tokens: Partial<Record<ThemeToken, string>> }
/** Host page → the thread view (`/embed/thread`): show this comment's conversation. */
export interface EmbedShowMessage { type: "office-comment:show"; version: 1; id: string }

/** Host page → widget: relay status events for this page origin's comments (all of them, or only these ids). */
export interface EmbedWatchMessage {
  type: "office-comment:watch";
  version: 1;
  ids?: string[];
}

/** Widget → host page. `ready` goes to any origin (it carries nothing); the rest only to the accepted host origin. */
export type EmbedOutMessage =
  | { type: "office-comment:ready"; version: 1 }
  | { type: "office-comment:sent"; version: 1; id: string; teamId: string; teamName: string; status: PageCommentStatus }
  | ({ type: "office-comment:status"; version: 1 } & PageCommentEvent)
  | { type: "office-comment:resize"; version: 1; height: number }
  | { type: "office-comment:result"; version: 1; requestId: string | null; action: EmbedAction; ok: true; comments: PageCommentEvent[] }
  | { type: "office-comment:result"; version: 1; requestId: string | null; action: EmbedAction; ok: false; error: string }
  // The thread view says which conversation it shows, and in which state.
  | { type: "office-comment:opened"; version: 1; id: string; state: CommentState }
  | { type: "office-comment:error"; version: 1; error: string };

export type EmbedAction = "edit" | "withdraw" | "answer" | "verify" | "send-group" | "reply" | "choose";

export type AcceptedEmbedMessage =
  | { type: "context"; page: PageContext; openUrl?: string; meta?: Record<string, unknown>; kind?: string; defaultTeamId?: string; screenshots: string[] }
  | { type: "watch"; ids: string[] | null }
  | { type: "edit"; requestId: string | null; id: string; edit: PageCommentEdit }
  | { type: "withdraw"; requestId: string | null; id: string; note?: string }
  | { type: "answer"; requestId: string | null; id: string; text: string }
  | { type: "verify"; requestId: string | null; id: string; verdict: CommentVerdict; note?: string }
  | { type: "send-group"; requestId: string | null; teamId?: string; clientId?: string; comments: Array<{ text: string; kind?: string; page: PageContext; openUrl?: string; meta?: Record<string, unknown> }> }
  | { type: "reply"; requestId: string | null; id: string; text: string }
  | { type: "choose"; requestId: string | null; id: string; option: string; note?: string; question?: number }
  | { type: "theme"; tokens: Partial<Record<ThemeToken, string>> }
  | { type: "show"; id: string };

const sameOrigin = (url: string, origin: string): boolean => {
  try { return new URL(url).origin.toLowerCase() === origin.toLowerCase(); } catch { return false; }
};

/** A JSON object of at most META_MAX_BYTES, or undefined. */
export function cleanMeta(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const json = JSON.stringify(value);
  if (new TextEncoder().encode(json).length > META_MAX_BYTES) return undefined;
  return JSON.parse(json) as Record<string, unknown>;
}

/** A host message the widget accepts: from an allowed origin and well formed; null otherwise. */
export function acceptEmbedMessage(origin: string, data: unknown, allowlist: readonly string[]): AcceptedEmbedMessage | null {
  if (!pageOriginAllowed(origin, allowlist)) return null;
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.version !== EMBED_VERSION) return null;
  if (d.type === "office-comment:theme") return { type: "theme", tokens: cleanTheme(d.tokens) };
  if (d.type === "office-comment:show") return typeof d.id === "string" && COMMENT_ID.test(d.id) ? { type: "show", id: d.id } : null;
  if (d.type === "office-comment:watch") {
    const ids = Array.isArray(d.ids) ? d.ids.filter((id): id is string => typeof id === "string" && COMMENT_ID.test(id)).slice(0, 200) : null;
    return { type: "watch", ids };
  }
  const requestId = typeof d.requestId === "string" && d.requestId.length <= 100 ? d.requestId : null;
  const id = typeof d.id === "string" && COMMENT_ID.test(d.id) ? d.id : null;
  const words = (v: unknown): string | undefined => (typeof v === "string" && v.trim() && v.length <= 6000 ? v : undefined);
  // A page speaks for itself: a url on another origin than the sender's is dropped.
  const ownPage = (v: unknown): PageContext => {
    const page = cleanPageContext(v);
    if (page.url && !sameOrigin(page.url, origin)) delete page.url;
    return page;
  };
  const ownUrl = (v: unknown): string | undefined => (typeof v === "string" && /^https?:\/\//i.test(v) && v.length <= 1000 && sameOrigin(v, origin) ? v : undefined);
  const kind = cleanKind(d.kind);
  if (d.type === "office-comment:edit") {
    if (!id) return null;
    const edit: PageCommentEdit = {};
    const text = words(d.text); const openUrl = ownUrl(d.openUrl); const meta = cleanMeta(d.meta);
    if (text) edit.text = text;
    if (kind) edit.kind = kind;
    if (openUrl) edit.openUrl = openUrl;
    if (meta) edit.meta = meta;
    return { type: "edit", requestId, id, edit };
  }
  if (d.type === "office-comment:withdraw") {
    if (!id) return null;
    const note = words(d.note);
    return { type: "withdraw", requestId, id, ...(note ? { note } : {}) };
  }
  if (d.type === "office-comment:answer") {
    const text = words(d.text);
    return id && text ? { type: "answer", requestId, id, text } : null;
  }
  if (d.type === "office-comment:verify") {
    const verdict = (COMMENT_VERDICTS as readonly unknown[]).includes(d.verdict) ? d.verdict as CommentVerdict : null;
    const note = words(d.note);
    return id && verdict ? { type: "verify", requestId, id, verdict, ...(note ? { note } : {}) } : null;
  }
  if (d.type === "office-comment:reply") {
    const text = words(d.text);
    return id && text ? { type: "reply", requestId, id, text } : null;
  }
  if (d.type === "office-comment:choose") {
    const option = typeof d.option === "string" && /^[a-f]$/.test(d.option) ? d.option : null;
    const note = words(d.note);
    const question = typeof d.question === "number" && Number.isSafeInteger(d.question) && d.question > 0 ? d.question : undefined;
    return id && option ? { type: "choose", requestId, id, option, ...(note ? { note } : {}), ...(question ? { question } : {}) } : null;
  }
  if (d.type === "office-comment:send-group") {
    if (!Array.isArray(d.comments) || !d.comments.length || d.comments.length > GROUP_MAX) return null;
    const comments: Array<{ text: string; kind?: string; page: PageContext; openUrl?: string; meta?: Record<string, unknown> }> = [];
    for (const raw of d.comments as unknown[]) {
      const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const text = words(c.text);
      if (!text) return null;
      const k = cleanKind(c.kind); const openUrl = ownUrl(c.openUrl); const meta = cleanMeta(c.meta);
      comments.push({ text, page: ownPage(c.page), ...(k ? { kind: k } : {}), ...(openUrl ? { openUrl } : {}), ...(meta ? { meta } : {}) });
    }
    const teamId = typeof d.teamId === "string" && /^[\w-]{1,64}$/.test(d.teamId) ? d.teamId : undefined;
    const clientId = typeof d.clientId === "string" && d.clientId.length <= 100 ? d.clientId : undefined;
    return { type: "send-group", requestId, ...(teamId ? { teamId } : {}), ...(clientId ? { clientId } : {}), comments };
  }
  if (d.type !== "office-comment:context") return null;
  const page = ownPage(d.page);
  const openUrl = ownUrl(d.openUrl);
  const meta = cleanMeta(d.meta);
  const screenshots = Array.isArray(d.screenshots)
    ? d.screenshots.filter((s): s is string => typeof s === "string" && /^data:image\/(png|jpeg|gif|webp);base64,/.test(s)).slice(0, 8)
    : [];
  const defaultTeamId = typeof d.defaultTeamId === "string" && /^[\w-]{1,64}$/.test(d.defaultTeamId) ? d.defaultTeamId : undefined;
  return { type: "context", page, ...(openUrl ? { openUrl } : {}), ...(meta ? { meta } : {}), ...(kind ? { kind } : {}), ...(defaultTeamId ? { defaultTeamId } : {}), screenshots };
}
