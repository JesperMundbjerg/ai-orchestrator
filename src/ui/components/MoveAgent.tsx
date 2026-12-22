import { useState } from "react";
import type { WorldAgent } from "../../shared/types.ts";
import { api } from "../api.ts";
import { moveButton, restartButton } from "../move.ts";

/**
 * Moves the agent's session between its terminal and the office, or restarts a lead in its terminal with or without the
 * office's tools, the same conversation going on; one that fails says where the session runs now.
 */
export function MoveAgent({ agent, onError, className = "ghost small" }: { agent: WorldAgent; onError: (message: string | null) => void; className?: string }) {
  const [running, setRunning] = useState<"move" | "restart" | null>(null);
  const move = moveButton(agent);
  const restart = restartButton(agent);
  const go = (what: "move" | "restart", call: Promise<unknown>) => {
    setRunning(what);
    call.then(() => onError(null), (e: Error) => onError(e.message)).finally(() => setRunning(null));
  };
  return (
    <>
      {move && (
        <button className={className} onClick={() => go("move", api.moveAgent(agent.id, move.to))} disabled={!!running || !move.enabled} title={move.title}>
          {running === "move" ? "Moving…" : move.label}
        </button>
      )}
      {restart && (
        <button className={className} onClick={() => go("restart", api.restartTalk(agent.id, restart.talk))} disabled={!!running || !restart.enabled} title={restart.title}>
          {running === "restart" ? "Restarting…" : restart.label}
        </button>
      )}
    </>
  );
}
