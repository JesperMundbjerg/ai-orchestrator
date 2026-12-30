// The whose-turn line under a conversation, worded only from facts the office holds: the reply's delivery state, the
// owner's herdr status and what its harness reports it doing, and the times they happened. No model writes it.

import type { AgentGlance, DeliveryState, ItemMessage, ItemThread, Presence, Reply, Task } from "../shared/types.ts";

export type TurnTone = "you" | "them" | "done" | "warn";
/** One line: what it says, whose move it shows, and the failed delivery its Retry resends, if any. */
export interface TurnLine { text: string; tone: TurnTone; retry?: string }

/** The agent's office name when the office knows it, else the name herdr shows, else "the agent". */
export function agentName(task: Pick<Task, "agent" | "presence">): string {
  return task.agent?.name ?? task.presence?.name ?? "the agent";
}

const STATUS: Record<AgentGlance["status"], string | null> = { working: "working", idle: "idle", blocked: "waiting at a prompt", done: "finished a turn", offline: "offline", unknown: null };

/** What the agent is doing right now, as far as the office sees: "working: Bash: npm test", "idle", or nothing. */
export function doingNow(agent: AgentGlance | null | undefined, presence?: Presence | null): string | null {
  const status = agent?.status ?? presence?.status ?? null;
  if (agent?.doing && (status === "working" || status === "unknown")) return `working: ${agent.doing}`;
  return status ? STATUS[status] : null;
}

/** How long since: "just now", "4 min", "2 h", "3 d". */
export function since(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86_400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86_400)} d`;
}

/** "just now", "4 min ago". */
const ago = (iso: string, now: number) => (since(iso, now) === "just now" ? "just now" : `${since(iso, now)} ago`);
const join = (...parts: Array<string | null | false | undefined>) => parts.filter(Boolean).join(" · ");
const quote = (text: string) => `“${text.length > 80 ? `${text.slice(0, 79)}…` : text}”`;

/** Whose move an item's conversation waits on, as one line. */
export function itemTurn({ item, task, replies, messages = [], thread }: { item: { revision: number; state: string; updatedAt: string }; task: Pick<Task, "agent" | "presence">; replies: Reply[]; messages?: ItemMessage[]; thread: ItemThread }, now = Date.now()): TurnLine {
  const name = agentName(task);
  const doing = doingNow(task.agent, task.presence);
  const current = replies.filter((r) => r.revision === item.revision && r.state !== "stale");
  const newest = current.at(-1);
  switch (thread.turn) {
    case "closed":
      return { text: item.state === "withdrawn" ? `${name} withdrew this` : "Handled", tone: "done" };
    case "founder": {
      if (thread.failed) {
        const failed = replies.find((r) => r.id === thread.failed);
        return { text: join(`Not delivered to ${name}${failed?.error ? `: ${failed.error}` : ""}`, "Your move: retry or write again"), tone: "warn", retry: thread.failed };
      }
      // A revision that came after your last word answers it.
      if (!newest && replies.length) return { text: join(`${name} revised it ${ago(item.updatedAt, now)}`, "Your turn"), tone: "you" };
      if (thread.lastAgentAt && (!newest || thread.lastAgentAt >= newest.createdAt)) return { text: join(`${name} answered ${ago(thread.lastAgentAt, now)}`, "Your turn"), tone: "you" };
      return { text: "Your turn", tone: "you" };
    }
    case "agent": {
      const asked = replies.find((r) => r.id === thread.waitingOn);
      if (thread.interim) return { text: join(`${name}: ${quote(thread.interim.text)}`, ago(thread.interim.createdAt, now), doing, "answer still to come"), tone: "them" };
      if (!asked || asked.state === "queued") return { text: join(asked?.error ? `Sent · ${name} picked it up, not confirmed` : `Sent · not with ${name} yet`, doing), tone: "them" };
      if (doing?.startsWith("working")) return { text: join(`Sent · ${name} took it up`, doing), tone: "them" };
      return { text: join(`Waiting for ${name}'s answer`, doing, since(asked.deliveredAt ?? asked.createdAt, now)), tone: "them" };
    }
    case "answered": {
      if (!newest) return { text: "Answered", tone: "done" };
      if (newest.action === "discuss") {
        // Your words settled it, or the agent answered what you wrote after your answer.
        const settled = messages.some((m) => m.settles && m.revision === item.revision);
        return { text: join(settled ? `Settled in conversation · ${name} has it` : `${name} answered ${thread.lastAgentAt ? ago(thread.lastAgentAt, now) : ""}`.trim(), doing), tone: "done" };
      }
      return { text: join("Answered", newest.state === "delivered" ? `${name} took it up` : newest.error ? `${name} picked it up, not confirmed` : `on its way to ${name}`, doing), tone: "done" };
    }
  }
}

/**
 * Whose move a conversation with an agent waits on: your newest line (an office message or a reply on an item) and
 * how far it got, or the agent's newest answer.
 */
export function agentTurn(name: string, agent: AgentGlance | null, newest: { mine: boolean; delivery: DeliveryState | "on-its-way" | "item-queued" | "item-delivered" | "item-failed" | null; at: string } | null, now = Date.now()): TurnLine | null {
  if (!newest) return null;
  const doing = doingNow(agent);
  if (!newest.mine) return { text: join(`${name} answered ${ago(newest.at, now)}`, "Your turn"), tone: "you" };
  switch (newest.delivery) {
    case "failed": case "item-failed": return { text: `Not delivered to ${name} · Your move: retry or write again`, tone: "warn" };
    case "queued": case "item-queued": return { text: join(`Sent · not with ${name} yet`, doing), tone: "them" };
    case "on-its-way": return { text: join(`Waiting to be read · ${name} gets to it when the running step ends`, doing), tone: "them" };
    case "sending": return { text: join(`Sent · typing it to ${name}`, doing), tone: "them" };
    default:
      if (doing?.startsWith("working")) return { text: join(`Sent · ${name} took it up`, doing), tone: "them" };
      return { text: join(`Waiting for ${name}'s answer`, doing, since(newest.at, now)), tone: "them" };
  }
}
