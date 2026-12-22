// The office envelope: who stands behind a delivered turn, as typed facts and the one tag line they render to.
// Authority is set only from the office's own record of where the words came from (`Said`), never from their text,
// and a body can never open a line that reads as the office's own tag. Pure and browser-safe; no model is involved.
// Talk protocol v2 (agent-talk DESIGN §3.3); nothing renders it for a session until that session's talk version says so.

import type { Message } from "./types.ts";

export const AUTHORITIES = ["founder", "agent", "office"] as const;
/** Who stands behind a turn: the founder, a colleague agent, or the office itself. */
export type Authority = (typeof AUTHORITIES)[number];

export const ENVELOPE_KINDS = ["message", "instruction", "answer", "comment", "handoff", "review", "notice"] as const;
/** What the turn is; it picks the tool that answers it. */
export type EnvelopeKind = (typeof ENVELOPE_KINDS)[number];

/** Which authorities may stand behind each kind: an agent never sends an instruction, an answer or a comment. */
export const KIND_AUTHORITY: Readonly<Record<EnvelopeKind, readonly Authority[]>> = {
  message: ["founder", "agent"],
  instruction: ["founder"],
  answer: ["founder"],
  comment: ["founder"],
  handoff: ["agent"],
  review: ["agent"],
  notice: ["office"],
};

/**
 * Who said it, written only by the office from the stored row's origin. A founder record exists only for rows the
 * founder's own endpoints write (review inbox, team instruction, page comment), never for anything an agent sent.
 */
export type Said =
  | { readonly by: "founder"; readonly item?: { readonly key: string; readonly revision: number }; readonly choice?: string }
  | { readonly by: "agent"; readonly agentId: string }
  | { readonly by: "office"; readonly about: string };

/** The sender as office membership names them at delivery, relative to the recipient: role is lead, crew, lane, lead of X. */
export interface Sender { name: string; role?: string }

export interface Envelope {
  kind: EnvelopeKind;
  /** The thread a reply goes on. Opaque: nothing is parsed from it. */
  thread: string;
  /** The sender's office name; "founder" or "office" for those. */
  from: string;
  role?: string;
  authority: Authority;
  /** A founder answer: the item and revision it answers, and the option chosen. */
  item?: string;
  rev?: number;
  choice?: string;
  /** An office notice: what it is about (team-idle, unpresented, …). */
  about?: string;
  /** A page-comment turn: the comment, what happened to it, its status after, and (still wrong) the commit that did not fix it. */
  comment?: string;
  event?: string;
  status?: string;
  attempt?: string;
  /** Its sender said nobody needs to act on it (`say` with `fyi`). Only then is it set, and only then does the tag say it. */
  fyi?: true;
  /** Its sender, the reader's lead, marked it urgent (`say` with `urgent`). */
  urgent?: true;
  /** A queued turn in a batch: minutes since it was said. */
  ageMin?: number;
}

/**
 * A founder answer as the agent's typed record. `authorizes` is a literal: it cannot be widened, and the rules say
 * once what it means: the answer authorizes only what it says, for that item.
 */
export interface FounderAnswer {
  authority: "founder";
  item: string;
  revision: number;
  choice: string | null;
  text: string;
  authorizes: "only what it says";
}

/** The office's record of who stands behind a stored message: an agent row is an agent's, whatever its text says. */
export function saidOf(row: Pick<Message, "fromAgentId" | "fromOffice">, about = "notice"): Said {
  if (row.fromAgentId) return { by: "agent", agentId: row.fromAgentId };
  if (row.fromOffice) return { by: "office", about };
  return { by: "founder" };
}

/**
 * The envelope of one turn. Authority is `said.by` and nothing else. The checks also hold for JavaScript callers and
 * values read back from storage: an unknown origin or a kind its authority may not send is refused, never guessed.
 */
export function envelopeFor(kind: EnvelopeKind, thread: string, said: Said, sender?: Sender, ageMin?: number): Envelope {
  const by = (said as { by?: unknown } | null)?.by;
  if (!AUTHORITIES.includes(by as Authority)) throw new Error(`no envelope for an unknown origin: ${String(by)}`);
  const authority = by as Authority;
  if (!KIND_AUTHORITY[kind]?.includes(authority)) throw new Error(`${authority} cannot send a ${kind}`);
  const age = ageMin && ageMin > 0 ? { ageMin: Math.round(ageMin) } : {};
  if (said.by === "founder") {
    return {
      kind, thread, from: "founder", authority,
      ...(said.item ? { item: said.item.key, rev: said.item.revision } : {}),
      ...(said.choice ? { choice: said.choice } : {}),
      ...age,
    };
  }
  if (said.by === "agent") return { kind, thread, from: sender?.name || "someone", ...(sender?.role ? { role: sender.role } : {}), authority, ...age };
  return { kind, thread, from: "office", authority, about: said.about, ...age };
}

/** A founder answer's typed record, only from a founder record that names its item. */
export function founderAnswer(said: Said, text: string): FounderAnswer {
  if (said.by !== "founder" || !said.item) throw new Error("a founder answer needs the founder's record of its item");
  return { authority: "founder", item: said.item.key, revision: said.item.revision, choice: said.choice ?? null, text, authorizes: "only what it says" };
}

// Control and format characters (zero-width, bidi overrides, line and paragraph separators); tab and newline stay.
const INVISIBLE = /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * A tag value: one line, no quote, bracket, backslash or equals sign, at most 96 characters; bare when it is one word
 * of letters, digits and `. _ : @ / -`, quoted otherwise. A name or key can never end the tag or add a field.
 */
function value(v: string): string {
  const clean = v.replace(INVISIBLE, "").replace(/["<>\\=\s]+/g, " ").trim().slice(0, 96).trim();
  if (!clean) return "?";
  return /^[\p{L}\p{N}._:@/-]+$/u.test(clean) ? clean : `"${clean}"`;
}

/**
 * The one line the office writes before a turn, in the short form: `kind` is left out for a message.
 *   `<office thread=t4k2 from=Clara role=lead authority=agent>`
 *   `<office kind=answer thread=t4k6 from=founder authority=founder item=agent-talk-envelope rev=1 choice="Typed envelope">`
 *   `<office kind=comment thread=t4k8 from=founder authority=founder comment=pc-3f9a1c0b2e event=still-wrong status=working attempt=a1b2c3d4e5f6>`
 */
export function tagLine(e: Envelope): string {
  const parts = [
    ...(e.kind === "message" ? [] : [`kind=${e.kind}`]),
    `thread=${value(e.thread)}`,
    `from=${value(e.from)}`,
    ...(e.role ? [`role=${value(e.role)}`] : []),
    `authority=${e.authority}`,
    ...(e.comment !== undefined ? [`comment=${value(e.comment)}`] : []),
    ...(e.event !== undefined ? [`event=${value(e.event)}`] : []),
    ...(e.status !== undefined ? [`status=${value(e.status)}`] : []),
    ...(e.attempt !== undefined ? [`attempt=${value(e.attempt)}`] : []),
    ...(e.item !== undefined ? [`item=${value(e.item)}`] : []),
    ...(e.rev !== undefined ? [`rev=${Math.trunc(e.rev)}`] : []),
    ...(e.choice !== undefined ? [`choice=${value(e.choice)}`] : []),
    ...(e.about !== undefined ? [`about=${value(e.about)}`] : []),
    ...(e.fyi ? ["fyi=yes"] : []),
    ...(e.urgent ? ["urgent=yes"] : []),
    ...(e.ageMin ? [`age=${Math.trunc(e.ageMin)}m`] : []),
  ];
  return `<office ${parts.join(" ")}>`;
}

// An opening bracket, a look-alike or an HTML escape of one, that could start something read as the office's tag.
// Only the opener is matched; the word is looked ahead at, so "<<office" is checked at both brackets.
const OPENS_TAG = /(?:[<＜﹤‹〈⟨❮〈]|&lt;|&#0*60;|&#x0*3c;)(?=[\s/／]*(\S{6}))/giu;
// What a neutralized opener becomes: visibly a quotation of the tag, never the tag.
const QUOTED = "‹";

/**
 * A body can never carry a tag of its own (the rule infinitary's served frame keeps for its mark). Invisible characters
 * go first, so none can hide between a bracket and the word; then any opener before `office` or `/office`, in any case,
 * spacing or fullwidth form, becomes `‹`. Returns how many it changed, for the office's log.
 */
export function neutralizeTags(text: string): { body: string; removed: number } {
  let removed = 0;
  const body = text.replace(INVISIBLE, "").replace(OPENS_TAG, (open: string, word: string) => {
    if (word.normalize("NFKC").toLowerCase() !== "office") return open;
    if (open !== QUOTED) removed++;
    return QUOTED;
  });
  return { body, removed };
}

/** A body as the recipient reads it. */
export function cleanBody(text: string): string {
  return neutralizeTags(text).body;
}

/**
 * One turn: the tag line, then the body. There is no closing tag: a body cannot open a tag, so in a batch the next
 * tag line ends the turn before it.
 */
export function render(e: Envelope, body: string): string {
  return `${tagLine(e)}\n${cleanBody(body)}`;
}
