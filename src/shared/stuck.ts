import type { WorldAgent } from "./types.ts";

const names = (list: WorldAgent[]) => list.map((a) => a.name).join(" and ");

/**
 * Why the agents holding a team up are stuck, for the team's line, its board and its notification: "Tom waits for your
 * answer", "Tom stopped: usage limit reached" (its session stopped on its own and asks nothing: stoppedWhy), "Tom is stuck
 * at a prompt", or those kinds joined.
 */
export function whyStuck(agents: WorldAgent[]): string {
  const onYou = agents.filter((a) => a.waitingOnYou);
  const stopped = new Map<string, WorldAgent[]>();
  for (const a of agents) if (a.stoppedWhy) stopped.set(a.stoppedWhy, [...(stopped.get(a.stoppedWhy) ?? []), a]);
  const atPrompt = agents.filter((a) => !a.waitingOnYou && !a.stoppedWhy);
  return [
    onYou.length ? `${names(onYou)} ${onYou.length === 1 ? "waits" : "wait"} for your answer` : "",
    ...[...stopped].map(([why, list]) => `${names(list)} stopped: ${why}`),
    atPrompt.length ? `${names(atPrompt)} ${atPrompt.length === 1 ? "is" : "are"} stuck at a prompt` : "",
  ].filter(Boolean).join("; ");
}

/** Why one blocked agent is: "Tom stopped: usage limit reached", or "Tom is stuck at a prompt". */
export function whyBlocked(agent: WorldAgent): string {
  return agent.stoppedWhy ? `${agent.name} stopped: ${agent.stoppedWhy}` : `${agent.name} is stuck at a prompt`;
}
