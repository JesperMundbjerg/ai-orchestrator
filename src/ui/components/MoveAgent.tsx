import { useState } from "react";
import type { WorldAgent } from "../../shared/types.ts";
import { api } from "../api.ts";
import { moveButton } from "../move.ts";

/** Moves the agent's session between its terminal and the office, the same conversation going on; a failed move says where it runs now. */
export function MoveAgent({ agent, onError, className = "ghost small" }: { agent: WorldAgent; onError: (message: string | null) => void; className?: string }) {
  const [moving, setMoving] = useState(false);
  const button = moveButton(agent);
  if (!button) return null;
  const move = () => {
    setMoving(true);
    api.moveAgent(agent.id, button.to).then(() => onError(null), (e: Error) => onError(e.message)).finally(() => setMoving(false));
  };
  return (
    <button className={className} onClick={move} disabled={moving || !button.enabled} title={button.title}>
      {moving ? "Moving…" : button.label}
    </button>
  );
}
