import type { ShownByComments, SubmitInput } from "./types.ts";

/**
 * Soft length caps for what an agent writes to the founder. Past them the agent gets a hint and
 * the item still goes in: a long question is better than none, but it should read like a person
 * asking, not a report.
 */
export const SOFT_CAPS = { title: 100, request: 400 } as const;

/** One-line hints for an item over its soft caps; empty when it is within them. */
export function lengthHints(item: Pick<SubmitInput["item"], "title" | "request">): string[] {
  const hints: string[] = [];
  if (item.title.length > SOFT_CAPS.title) {
    hints.push(`The title is ${item.title.length} characters; keep it to the question itself, about ${SOFT_CAPS.title}.`);
  }
  if (item.request && item.request.length > SOFT_CAPS.request) {
    hints.push(`The request is ${item.request.length} characters; say what you need and what happens if nobody answers in about ${SOFT_CAPS.request}, and move the rest to context.`);
  }
  return hints;
}

/** The first sentence of a text, for a one-line summary. */
export function firstSentence(text: string): string {
  const match = /^.*?[.?!](?=\s|$)/s.exec(text.trim());
  return (match ? match[0] : text).trim();
}

/**
 * The fewest characters a decision's option explanation (its consequence) may have. The founder answers from the card
 * alone, so each option says in plain words what changes, what they get, what it costs or risks and whether it can be
 * undone; a label with a fragment after it ("1 only", "measure first") is refused.
 */
export const MIN_CONSEQUENCE = 50;

/** The most characters a new milestone's context and its `fixed` may each have. */
export const MILESTONE_LIMIT = 280;

/** Why a decision's options are refused for a missing or too short explanation, or null when each has one. */
export function consequenceProblem(options: ReadonlyArray<{ label: string; consequence?: string | null }>): string | null {
  for (const o of options) {
    const length = Array.from((o.consequence ?? "").trim()).length;
    if (length >= MIN_CONSEQUENCE) continue;
    const has = length ? `its explanation is ${length} characters` : "it has no explanation";
    return `option "${o.label}": ${has}; each option needs at least ${MIN_CONSEQUENCE}, so the founder can choose from the card alone. In plain words say what changes, what the founder gets, what it costs or risks, and whether it can be undone (--option "Label: explanation", or { label, consequence })`;
  }
  return null;
}

/** Text with web addresses taken out, so a URL's path is not read as a file path. */
const withoutUrls = (text: string) => text.replace(/\bhttps?:\/\/\S+/gi, " ");

const INTERNAL: ReadonlyArray<{ kind: string; pattern: RegExp; keep?: (match: string) => boolean }> = [
  // A path: absolute, home or relative, or two or more segments ending in a file name with an extension.
  { kind: "file path", pattern: /(?:^|[\s("'`])((?:~|\.{1,2})?\/[\w.@-]+(?:\/[\w.@-]+)*|[\w.@-]+(?:\/[\w.@-]+)+\.[a-z][a-z0-9]{0,5})(?=$|[\s)"'`,;:?!]|\.(?:\s|$))/gi },
  { kind: "file name", pattern: /\b([\w-]+\.(?:tsx?|mjs|cjs|jsx|css|json|md|py|sh|sql|sqlite|ya?ml|toml|lock))\b/gi },
  // A commit hash or an id's hex prefix: 7 to 40 hex characters with at least one digit and one letter.
  { kind: "commit or id", pattern: /\b([0-9a-f]{7,40})\b/gi, keep: (m) => /\d/.test(m) && /[a-f]/i.test(m) },
  { kind: "run or item id", pattern: /\b((?:run|item|task|thread)[-_:#][0-9a-z-]*\d[0-9a-z-]*)\b/gi },
];

/**
 * Internal names in what the founder reads first (title, request, options) that they never see defined: file paths,
 * commit hashes and run or item ids. A warning for the agent, never a refusal; empty when there are none.
 */
export function internalNames(item: { title?: string; request?: string; options?: ReadonlyArray<string | { label?: string; consequence?: string | null }> }): string[] {
  const parts: Array<[string, string]> = [["title", item.title ?? ""], ["request", item.request ?? ""]];
  for (const o of item.options ?? []) parts.push(["options", typeof o === "string" ? o : `${o.label ?? ""} ${o.consequence ?? ""}`]);
  const found = new Map<string, Set<string>>();
  for (const [where, text] of parts) {
    const plain = withoutUrls(text);
    for (const { pattern, keep } of INTERNAL) {
      for (const m of plain.matchAll(pattern)) {
        const name = m[1]!;
        if (keep && !keep(name)) continue;
        if ([...found.keys()].some((seen) => seen !== name && seen.includes(name))) continue;
        if (!found.has(name)) found.set(name, new Set());
        found.get(name)!.add(where);
      }
    }
  }
  if (!found.size) return [];
  const names = [...found].slice(0, 6).map(([name, where]) => `"${name}" (${[...where].join(", ")})`).join(", ");
  return [`the founder answers from the card and never sees these defined: ${names}. Say in plain words what each means, or leave it out (file paths, commit hashes and run or item ids belong in --context or an attachment, if anywhere)`];
}

/** What a milestone its page comments show comes back as: no card, what the founder cannot judge yet, and pictures no comment shows. */
export function shownLine(shown: ShownByComments): string {
  const one = shown.comments.length === 1;
  const lines = [`No card: page ${one ? "comment" : "comments"} ${shown.comments.join(", ")} ${one ? "shows" : "show"} it, and the founder judges it there. It is kept in the history.`];
  if (shown.notFixed.length) lines.push(`Not marked fixed yet, so the founder cannot judge: ${shown.notFixed.join(", ")}.`);
  if (shown.pictures) lines.push(`The founder sees only what is on the comment, not the ${shown.pictures === 1 ? "picture or video" : `${shown.pictures} pictures or videos`} given here. Put them there with a reply on ${one ? "it" : "each"}: the comment tool's media, or inbox comment reply ${one ? shown.comments[0] : "ID"} "what it shows" --image FILE (or --video FILE).`);
  return lines.join(" ");
}
