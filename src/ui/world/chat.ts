/**
 * What the office's answer chat opens after a question: the same agent's other questions first,
 * then the rest of the line, never the one open now or one this chat already dealt with.
 */
export function followingQuestions<E extends { item: { id: string }; task: { id: string } }>(
  waiting: E[],
  open: string | null,
  handled: readonly string[],
  asker: string | undefined,
  agentOf: ReadonlyMap<string, string>,
): E[] {
  const rest = waiting.filter((e) => e.item.id !== open && !handled.includes(e.item.id));
  const theirs = (e: E) => asker !== undefined && agentOf.get(e.task.id) === asker;
  return [...rest.filter(theirs), ...rest.filter((e) => !theirs(e))];
}

const NOUN = { decide: "question", try: "try-it request", milestone: "milestone" } as const;
const WHERE: Record<string, string> = {
  answer_queued: "answered, on its way", delivered: "answered", snoozed: "snoozed", resolved: "handled", withdrawn: "withdrawn", needs_attention: "waiting for you",
};

/**
 * The answer chat's heading. A question in the line says who is asking and, in a chat through several, which one
 * this is; one in the line for its reply says who replied. An item that no longer waits on you (opened from a
 * timeline link) says whose it is and where it stands, and is not counted in the line.
 */
export function answerHeading({ inLine, asker, item, owner, position, of, reply = false }: {
  inLine: boolean;
  reply?: boolean;
  asker: string | null;
  item: { type: keyof typeof NOUN; state: string } | null;
  owner: string | null;
  position: number;
  of: number;
}): { title: string; note: string | null } {
  const title = reply ? (asker ? `${asker} replied` : "A reply to read") : asker ? `${asker} is asking` : "Waiting for you";
  if (inLine) return { title, note: of > 1 ? `${position} of ${of}` : null };
  if (!item) return { title: "Opening…", note: null };
  const noun = NOUN[item.type];
  return { title: owner ? `${owner}'s ${noun}` : `${noun[0]!.toUpperCase()}${noun.slice(1)}`, note: WHERE[item.state] ?? null };
}
