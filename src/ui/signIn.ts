import type { WorldAgent } from "../shared/types.ts";

/** What the founder reads while a sign-in fails: which, and who goes on by themselves once it works. Null when none does. */
export function signInLine(agents: WorldAgent[]): { what: string; then: string } | null {
  const waiting = agents.filter((a) => a.awaitsSignIn);
  if (!waiting.length) return null;
  const which = [...new Set(waiting.map((a) => a.awaitsSignIn!))].join(" and ");
  const names = waiting.map((a) => a.name);
  const who = names.length === 1 ? names[0]! : names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return { what: `The sign-in to ${which} has failed. Sign in again.`, then: `${who} then ${names.length === 1 ? "goes" : "go"} on without you writing to them.` };
}
