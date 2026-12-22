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

export interface RestartButton {
  talk: 1 | 2;
  label: string;
  title: string;
  enabled: boolean;
}

/** The button that restarts a lead in its terminal with the office's tools, or without them again, from its capability. */
export function restartButton(agent: Pick<WorldAgent, "name" | "status" | "capabilities">): RestartButton | null {
  const talk = agent.capabilities?.restartTalk;
  if (!talk) return null;
  const enabled = agent.status === "idle" || agent.status === "done";
  return {
    talk,
    label: talk === 2 ? "Restart with the office's tools" : "Restart without the office's tools",
    title: !enabled
      ? `${agent.name} is busy: restart it once it is idle`
      : talk === 2
        ? "Its terminal pane closes and the same conversation goes on in a new pane, with the office's tools: what it needs before it can move to the office"
        : "Its terminal pane closes and the same conversation goes on in a new pane, talking through the inbox command as before",
    enabled,
  };
}
