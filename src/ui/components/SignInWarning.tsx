import type { WorldAgent } from "../../shared/types.ts";
import { signInLine } from "../signIn.ts";

/** One line for a sign-in that failed, however many agents it stopped: what to do, and that they then go on by themselves. */
export function SignInWarning({ agents, floating = false }: { agents: WorldAgent[]; floating?: boolean }) {
  const line = signInLine(agents);
  return line ? <section className={`machine-warning${floating ? " floating sign-in" : ""}`} role="status" aria-live="polite"><strong>{line.what}</strong> <span>{line.then}</span></section> : null;
}
