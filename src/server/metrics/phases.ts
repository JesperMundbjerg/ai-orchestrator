// Which phase of a run a tool call is: applying, checks (FysikLab's "gates"), review (a child agent), commit, waiting,
// setup, or none open (model time). Ported from FysikLab's space-app/lib/dev/metrics/core.mjs (toolPhase, gateKind,
// npmScript; space-shuttle 2026-12-15), copied in, never imported, with two changes: a project's own check commands
// (orchestrator.json `checks`) and other languages' test runners count as checks too; and a check keeps only its kind
// and npm script name, never its arguments or the command. `npm run job -- <script>` (FysikLab's job wrapper) is read as
// the script it runs when the project's package.json names that script, as FysikLab reads it.

export type Phase = "applyMs" | "gatesMs" | "reviewMs" | "commitMs" | "waitMs" | "setupMs" | "otherMs";

export const PHASES: readonly Phase[] = ["applyMs", "gatesMs", "reviewMs", "commitMs", "waitMs", "setupMs", "otherMs"];

/** Real work outranks what merely accompanies it: a run waiting on a lock while an apply is open is applying. */
export const PRIORITY: readonly Phase[] = ["commitMs", "gatesMs", "reviewMs", "applyMs", "setupMs", "waitMs"];

/** Time the run did not own: blocked on something another run or the platform holds. */
const WAIT_COMMAND = /Wait-Process|\bsleep\b|Start-Sleep|\.sync\.lock/;
/** A shell loop that polls until something else finishes. */
const POLL_COMMAND = /(?:^|[;&|]\s*)(?:while|until)\b[^\n]*\b(?:pgrep|sleep)\b/;
/** Getting ready to work: booting a preview, installing or linking dependencies, adding a checkout. */
const SETUP_COMMAND = /\bnpm\b[^\r\n]*\b(install|ci)\b|\bnpm run dev\b|\bdev\.mjs\b|checkout-dependencies|\bgit\b[^\r\n]*\bworktree\b[^\r\n]*\badd\b/;
/** Looking at what a fix renders: verification, counted with the other checks. */
const VERIFY_COMMAND = /visual-probe|\bnpm run matrix\b|visual-probe-storyboard/;
/** The office's default checks beyond FysikLab's: other languages' test runners and a typecheck. */
const OTHER_CHECKS = /\b(pytest|cargo test|go test|tsc)\b/;

/** What a check call was for, and for an npm run which script (names only). */
export interface GateKind {
  kind: string;
  script?: string;
}

/**
 * The npm script a command runs: `npm run -s x` runs x, not "-s"; `npm run job -- x …` and `npm run job -- wait <id>` run
 * the script x when `scripts` (the project's package.json script names) has it, a job id being its script's name with
 * `:` made `-` and a 7-character suffix.
 */
function npmScript(text: string, scripts: readonly string[]): string | null {
  const run = /\bnpm\b[^\n;&|]*?\brun(?:-script)?\s+(?:-[\w-]+\s+)*([\w:][\w:.-]*)([^\n;&|<>]*)/.exec(text);
  if (!run) return null;
  const name = run[1]!;
  if (name !== "job") return name;
  const words = run[2]!.replace(/^\s*--(?=\s|$)/, "").split(/\s+/).filter(Boolean);
  if (words[0] === "--max") words.splice(0, 2);
  const [first = "", ...more] = words;
  const inner = first === "wait" ? scripts.find((n) => `${n.replace(/[^\w.-]+/g, "-")}-` === more[0]?.slice(0, -7)) : scripts.includes(first) ? first : null;
  return inner ?? name;
}

const kindOf = (name: string): string =>
  /probe|matrix|storyboard|filmstrip/.test(name) ? "probe"
  : /^test|^lesson-test|:test\b/.test(name) ? "test"
  : /lint/.test(name) ? "lint"
  : /analy|audit|report|metrics|scan|drift/.test(name) ? "analysis"
  : /^(gates|check|typecheck|tsc)/.test(name) ? "check" : "other";

/**
 * A check call's kind and script. A chain of several scripts is its own key (`npm run a && npm run b`): one tool row
 * cannot say how its time split between them.
 */
export function gateKind(command: string, checks: readonly string[] = [], scripts: readonly string[] = []): GateKind {
  const names = [...new Set(command.split(/&&|\|\||;|\n/).map((part) => npmScript(part, scripts)).filter((n): n is string => n !== null))];
  if (names.length) return { kind: kindOf(names[0]!), script: `npm run ${names.join(" && npm run ")}` };
  if (VERIFY_COMMAND.test(command)) return { kind: "probe" };
  if (/\bnode\b[^\r\n]*--test|\btest:file\b/.test(command)) return { kind: "test" };
  if (/\bnpm\s+(test|t)\b/.test(command)) return { kind: "test", script: "npm test" };
  if (/\bnpm\s+(check|lint|typecheck)\b/.test(command)) {
    const name = /\bnpm\s+(\w+)/.exec(command)![1]!;
    return { kind: kindOf(name), script: `npm ${name}` };
  }
  if (/check-[\w-]+\.mjs/.test(command)) return { kind: "check" };
  const own = checks.find((c) => c && command.includes(c));
  if (own) return { kind: "check", script: own };
  const other = OTHER_CHECKS.exec(command);
  if (other) return { kind: other[1] === "tsc" ? "check" : "test", script: other[1] };
  return { kind: "other" };
}

/** Whether a command is a check: FysikLab's rule, the office's other runners, or one of the project's own commands. */
function isCheck(command: string, checks: readonly string[]): boolean {
  return /\bnpm\b[^\r\n]*\b(gates|check|typecheck|lint|test)\b|\bnode\b[^\r\n]*(--test|check-[\w-]+\.mjs)/.test(command)
    || VERIFY_COMMAND.test(command) || OTHER_CHECKS.test(command) || checks.some((c) => c && command.includes(c));
}

/**
 * The phase a tool call is, by its (lower-cased) name and its command. A child agent is review; a commit, rebase or merge
 * is commit; a poll loop waits; a check is checks; setup and sleeps are their own; everything else applies.
 */
export function toolPhase(name: string, command: string, checks: readonly string[] = []): Phase {
  if (name === "agent" || name === "agents") return "reviewMs";
  if (/\bgit\b[^\r\n]*\b(commit|cherry-pick|merge|rebase)\b|worktree-sync/.test(command)) return "commitMs";
  if (POLL_COMMAND.test(command)) return "waitMs";
  if (isCheck(command, checks)) return "gatesMs";
  if (SETUP_COMMAND.test(command)) return "setupMs";
  if (WAIT_COMMAND.test(command)) return "waitMs";
  return "applyMs";
}
