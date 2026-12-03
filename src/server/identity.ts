// Who an agent is: its identity string, and the id and the checkout it is known by. Pure; no state.

import { createHash } from "node:crypto";
import type { Harness } from "../shared/types.ts";
import type { LiveAgent } from "./agent-source.ts";

export function agentId(identity: string): string {
  return createHash("sha256").update(identity).digest("hex").slice(0, 12);
}


/** Who a running agent is. A lead's crew shares its checkout, so an agent herdr knows by name is that name in the checkout. */
export function liveIdentity(a: Pick<LiveAgent, "harness" | "cwd" | "sessionId" | "paneId" | "name">): string {
  return `${identityOf(a.harness, a.cwd, a.sessionId ?? a.paneId)}${a.name ? `@${a.name}` : ""}`;
}


/**
 * A desktop session's identity: its checkout, as anyone's, plus a tag from its session id, so it is never the agent herdr
 * runs in that folder or another desktop session there. The tag reads as a herdr name to `splitIdentity`, which keeps the cwd.
 */
export function desktopIdentity(harness: Harness, cwd: string, sessionId: string): string {
  return `${identityOf(harness, cwd, sessionId)}@desktop-${agentId(`${harness}:${sessionId}`)}`;
}

export function identityOf(harness: Harness, cwd: string | null, fallback: string): string {
  return `${harness}:${cwd ?? fallback}`;
}


export function splitIdentity(identity: string): [Harness, string | null] {
  const at = identity.indexOf(":");
  const rest = identity.slice(at + 1).replace(/#\d+$/, "").replace(/@[a-z][a-z0-9_-]*$/, "");
  return [identity.slice(0, at) as Harness, rest.startsWith("/") ? rest : null];
}
