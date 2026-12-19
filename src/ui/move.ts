// The Move button's words and state, from the agent's `move` capability (never from what runs it): offered only where the
// office offers a move, enabled only while the agent is free, which is when the office lets one go ahead.

import type { WorldAgent } from "../shared/types.ts";

export interface MoveButton {
  to: "office" | "terminal";
  label: string;
  title: string;
  enabled: boolean;
}

export function moveButton(agent: Pick<WorldAgent, "name" | "status" | "capabilities">): MoveButton | null {
  const to = agent.capabilities?.move;
  if (!to) return null;
  const enabled = agent.status === "idle" || agent.status === "done";
  return {
    to,
    label: to === "office" ? "Move to the office" : "Move to its terminal",
    title: !enabled
      ? `${agent.name} is busy: move it once it is idle`
      : to === "office"
        ? "Its terminal pane closes and the same conversation goes on in the office, where you read and answer it"
        : "The office ends its session there and the same conversation goes on in a herdr pane of its own",
    enabled,
  };
}
