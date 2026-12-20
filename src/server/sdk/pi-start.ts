// What a Pi session in the office starts with: the start flags a herdr start gives `pi` (crewtree.ts startFlags, briefs.ts
// briefFlags, talkflags.ts talkFlags), checked, and the office's own. It loads none of the person's own extensions, as a
// Claude session loads none of their settings: only the office's Pi extension, which gives a session on talk v2 the office's
// tools and hands the founder's replies to its items over as in a terminal, the project's pipeline guard, and the office's
// extension that runs the project's own hooks (pi-project-hooks.ts). Its session
// file is kept in the office's data folder, where it is the session's resume token.

import { fileURLToPath } from "node:url";

/** The office's own Pi extension, from the office's checkout (the same file a person installs for a terminal's Pi). */
export const OFFICE_PI_EXTENSION = fileURLToPath(new URL("../../../integrations/pi/review-inbox.ts", import.meta.url));

/** The office's extension that runs the project's own hooks the office kept for the session (pi-project-hooks.ts). */
export const PI_PROJECT_HOOKS = fileURLToPath(new URL("./pi-project-hooks.ts", import.meta.url));

/** Pi's thinking levels (its `--model <provider/id>:<level>`). */
export const PI_LEVELS: ReadonlySet<string> = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

export interface PiStart {
  /** As Pi names it: `provider/id`. */
  model: string | null;
  effort: string | null;
  /** The flags Pi is started with, checked: `--model`, `--append-system-prompt`, and `--inbox-talk 2` on talk v2. */
  args: string[];
}

/** Reads a herdr start's flags for Pi; any other flag is refused rather than dropped, so nothing a start asks for is lost. */
export function piStart(args: readonly string[]): PiStart {
  const start: PiStart = { model: null, effort: null, args: [] };
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    const value = args[i + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (seen.has(flag)) throw new Error(`${flag} is given twice`);
    seen.add(flag);
    if (flag === "--model") {
      const at = value.lastIndexOf(":");
      const level = at > 0 ? value.slice(at + 1) : "";
      if (PI_LEVELS.has(level)) {
        start.model = value.slice(0, at);
        start.effort = level;
      } else start.model = value;
      if (!/^[\w.@-]+\/[\w.@:/-]+$/.test(start.model)) throw new Error(`a Pi session in the office takes a model as provider/id, not ${value}`);
    } else if (flag === "--inbox-talk") {
      if (value !== "2") throw new Error(`a Pi session in the office talks v2 or today's, not ${value}`);
    } else if (flag !== "--append-system-prompt") throw new Error(`a Pi session in the office does not take ${flag}`);
    start.args.push(flag, value);
    i++;
  }
  return start;
}

/**
 * The office's own flags before a start's: only its extension, the project's pipeline guard when it has one (the
 * installer's generated extension, which a terminal's Pi finds for itself; `pipeline-guard.ts`), with `hooks` the office's
 * extension that runs the project's own hooks (`pi-project-hooks.ts`), its session file in `sessionDir`, and the project's
 * skills as `skills` gives them (`project-skills.ts` piSkillArgs: Pi takes a project's own only in a folder the person
 * trusted).
 */
export function piOfficeArgs(sessionDir: string, guard: string | null = null, hooks = false, skills: readonly string[] = []): string[] {
  return ["--no-extensions", "-e", OFFICE_PI_EXTENSION, ...(guard ? ["-e", guard] : []), ...(hooks ? ["-e", PI_PROJECT_HOOKS] : []), "--session-dir", sessionDir, ...skills];
}
