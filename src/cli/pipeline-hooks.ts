// Explicit, project-local delivery policy: office gates by default, or autonomous delivery
// with local shared-ref safety when the owner selects that mode through the installer.
// This builtin-only module is copied into installed repos so moving the office checkout
// cannot silently disable an installed guard. No user/global harness config is written.
// Tracked output names no machine or checkout path: the committed entrypoints find the main
// checkout's ignored runner, config and node through the Git common dir at run time.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const MARK = "review-inbox-pipeline-guard-v2";
const LEGACY_MARK = "review-inbox-pipeline-guard-v1";
const LOCAL = ".review-inbox-pipeline";
const LAUNCHER = ".claude/hooks/review-inbox-pipeline.sh";
/** Words that make a shell command look like delivery. The launcher adds the policy's own guarded commands. */
const DELIVERY_WORDS = ["push", "merge", "land", "publish", "gh"];
const REINSTALL = "reinstall pipeline hooks from the Review Inbox checkout: bin/inbox pipeline install-hooks <main checkout of this project>";
/** What a hook that cannot reach its guard does: refuse what looks like delivery (a hook that fails to start does not
 * block, so silence would fail open), pass everything else. One line of POSIX sh, shared by the launcher and the
 * committed commands so there is a single matcher; a payload without a command (an edit) is never refused. */
function failClosed(words: Iterable<string>, reason: string): string {
  const pattern = `(^|[^[:alnum:]_])(${[...words].map((w) => w.replace(/[.[\]()*+?{}|^$\\]/g, "\\$&")).join("|")})([^[:alnum:]_]|$)`;
  const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
  return `input=$(cat); if printf '%s' "$input" | grep -Eq ${quote('(^|[^\\])"(command|cmd)"[[:space:]]*:')} && printf '%s' "$input" | grep -Eq ${quote(pattern)}; then printf '%s\\n' ${quote(deny)}; else printf '{}\\n'; fi`;
}
/** Run the launcher of the work tree the hook is in; with no work tree, or no launcher in it, fail closed the same way
 * the launcher does without node. Never exits 127 silently: `git rev-parse` printing nothing used to run `sh /.claude/…`. */
function harnessCommand(root: string, harness: "claude" | "codex"): string {
  const reason = `Protected delivery blocked: the Review Inbox pipeline guard was not found here (outside a Git work tree of the project, or its ${LAUNCHER} is missing). Run delivery from inside the project, or reinstall: bin/inbox pipeline install-hooks <main checkout>.`;
  return `root=${root}; l="$root/${LAUNCHER}"; [ -n "$root" ] && [ -f "$l" ] && exec sh "$l" ${harness}; ${failClosed(DELIVERY_WORDS, reason)}`;
}
/** The committed harness commands: repo-relative, through a POSIX launcher, so a missing node, launcher or work tree still fails closed. */
export const HARNESS_COMMANDS = {
  claude: harnessCommand('${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null)}', "claude"),
  codex: harnessCommand("$(git rev-parse --show-toplevel 2>/dev/null)", "codex"),
};
/** Earlier committed commands, still ours to replace on reinstall: they failed open (exit 127) outside a work tree. */
const PREVIOUS_COMMANDS = [
  `sh "\${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}/${LAUNCHER}" claude`,
  `sh "$(git rev-parse --show-toplevel)/${LAUNCHER}" codex`,
];
const OUTAGE = "Protected delivery blocked: the Review Inbox gate is unavailable or invalid. Restart the office and retry; editing, tests and local commits remain available.";
/** The gate CLI asks again for ~12 s while the office is still reading the checkout from Git (503 git_pending);
 * the spawn must outlast that plus one answer, and the harness hook must outlast the spawn. */
const GATE_TIMEOUT_MS = 30_000;
const HOOK_TIMEOUT_S = 45;
type Operation = "push" | "pr" | "merge" | "land" | "publish";
export type GuardedCommand = { command: string; operation: Operation; ref: string; candidateArgument?: number; checkoutArgument?: number };
/** A fix-comments lane that delivers its own fixes outside office runs, from exactly this checkout (a realpath). */
export type DeliveryLane = { name: string; checkout: string };
export type DeliveryMode = "office" | "autonomous";
/** mainPushRepos: autonomous mode only, the main checkouts (realpaths) whose main/master take ordinary fast-forward pushes and merges. */
export type HookConfig = { marker: string; protectedRefs: string[]; guardedCommands: GuardedCommand[]; inboxCommand: string[]; deliveryMode?: DeliveryMode; lanes?: DeliveryLane[]; policyPaths?: string[]; mainPushRepos?: string[] };
type Boundary = { repo: string; operation: Operation; ref: string; candidate: string; checkout?: string; run?: string; round?: string };
type Json = Record<string, any>;
type Change = { path: string; content: string | null; mode?: number; renameFrom?: string };
type Manifest = { _generated?: string; marker: string; prePush: string; backup: string; wrapper: string; policy?: HookConfig; settings: Record<string, { existed: boolean; hooks: boolean; pre: boolean }> };

function git(repo: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 5000 });
  if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr?.trim() || result.error?.message || "failed"}`);
  return result.stdout.trim();
}
function maybeGit(repo: string, ...args: string[]): string {
  try { return git(repo, ...args); } catch { return ""; }
}
function refName(ref: string): string { return ref.startsWith("refs/") ? ref : `refs/heads/${ref}`; }
function protectedRef(config: HookConfig, ref: string): boolean {
  const name = refName(ref);
  return config.protectedRefs.includes(name) || (config.deliveryMode === "autonomous" && ["refs/heads/main", "refs/heads/master"].includes(name));
}
function jsonFile(path: string): Json {
  if (!existsSync(path)) return {};
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path}: expected a JSON object`);
  return value as Json;
}
function serialized(value: unknown): string { return JSON.stringify(value, null, 2) + "\n"; }
function quote(s: string): string { return `'${s.replaceAll("'", "'\\''")}'`; }
function within(root: string, path: string): boolean {
  const r = relative(root, path);
  return r === "" || (!r.startsWith(".." + "/") && r !== ".." && !isAbsolute(r));
}
// Check every ancestor before writing: project settings may not point into someone's home.
function safePath(root: string, path: string): void {
  if (!within(root, path)) throw new Error(`Not a repo-local path: ${path}`);
  for (let p = path; within(root, p); p = dirname(p)) {
    if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error(`Refusing symlinked hook path: ${p}`);
    if (p === root) break;
  }
}
function rejectGlobal(path: string): void {
  for (const dir of [".claude", ".pi", ".codex"]) {
    if (within(resolve(homedir(), dir), path)) throw new Error(`Never install into global harness settings: ${path}`);
  }
}

// Paths that change when a package manager upgrades node (Homebrew Cellar, nvm/volta/fnm/asdf, node-vX.Y.Z).
const VERSIONED_NODE = /\/(Cellar|versions|\.nvm|\.volta|\.fnm|\.asdf|\.nodenv)\/|\/node[@-]?v?\d+\.\d+\.\d+|\/v\d+\.\d+\.\d+\//;
/** The node path to write into hooks. A Claude hook that fails to start is non-blocking, so a path that
 * vanishes on `brew upgrade` would silently disable the guard. Prefer a non-versioned alias (Homebrew's
 * `opt/<formula>/bin/node`, then `<prefix>/bin/node`) that resolves to the running node; otherwise keep the
 * running node and say so. */
export function stableNode(execPath = process.execPath): { path: string; warning?: string } {
  const resolved = (p: string) => { try { return realpathSync(p); } catch { return ""; } };
  const real = resolved(execPath) || execPath;
  const candidates: string[] = [];
  const cellar = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/.exec(real);
  if (cellar) candidates.push(`${cellar[1]}/opt/${cellar[2]}/bin/node`, `${cellar[1]}/bin/node`);
  if (!VERSIONED_NODE.test(execPath)) candidates.push(execPath);
  const path = candidates.find((c) => resolved(c) === real);
  if (path) return { path };
  return { path: execPath, warning: `Using the running node ${execPath}: no non-versioned alias (such as /opt/homebrew/opt/node@24/bin/node) resolves to it, so a node upgrade or removal will make the Claude hook fail silently (hook failures do not block). Re-run install-hooks after upgrading node, or run it with a node reached through a stable path.` };
}
function generatedNote(node: string, repo: string): string {
  const note = `GENERATED by the Review Inbox pipeline installer; do not edit. Regenerate with: ${quote(node)} ${quote(fileURLToPath(new URL("../../bin/inbox", import.meta.url)))} pipeline install-hooks ${quote(repo)}`;
  return note.replace(/[\r\n]+/g, " "); // The note lives in single-line comments.
}
/** The note for committed files, which every clone and machine shares: no paths. */
const TRACKED_NOTE = "GENERATED by the Review Inbox pipeline installer; do not edit. Regenerate with: inbox pipeline install-hooks <main checkout>";
/** The main checkout, whose ignored .review-inbox-pipeline/ serves every worktree of this clone. */
function mainCheckout(dir: string): string {
  const common = git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (basename(common) !== ".git") throw new Error(`the Git common dir ${common} is not a main checkout's .git`);
  return dirname(common);
}
// A runner copy made by an earlier install carries our header; never stack headers when re-copying it.
const GENERATED_HEADER = /^\/\/ review-inbox-pipeline-guard-v\d+\n\/\/ GENERATED [^\n]*\n/;

/** Small shell lexer, not a shell evaluator. Literal argv and compound commands only.
 * Indirection/aliases are outside this guardrail's threat model. Never execute input. */
export function shellWords(command: string): string[][] { return shellSegments(command).map((s) => s.words); }
/** The same segments, each with the index of its first word inside a shell comment (its length without one). The words
 * of a comment stay, so a boundary is never missed; only what must be a real argument leaves them out. */
function shellSegments(command: string): { words: string[]; comment: number }[] {
  const parts: { words: string[]; comment: number }[] = []; let words: string[] = []; let word = ""; let started = false; let q = "";
  let commented = false; let comment = Infinity;
  const flush = () => { if (started) words.push(word); word = ""; started = false; };
  const end = () => { flush(); if (words.length) parts.push({ words, comment: Math.min(comment, words.length) }); words = []; comment = commented ? 0 : Infinity; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "\\" && q !== "'") { word += command[++i] ?? ""; started = true; continue; }
    if (q) { if (c === q) q = ""; else word += c; started = true; continue; }
    if (c === "'" || c === '"') { q = c; started = true; continue; }
    if (c === "\n") commented = false;
    if (";&|\n()".includes(c)) { end(); continue; }
    if (/\s/.test(c)) { flush(); continue; }
    if (c === "#" && !started && !commented) { commented = true; comment = words.length; }
    word += c; started = true;
  }
  end();
  return parts;
}
function option(words: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < words.length; i++) for (const name of names) {
    if (words[i] === name) return words[i + 1];
    if (words[i]?.startsWith(name + "=")) return words[i]!.slice(name.length + 1);
  }
  return undefined;
}
/** Run/round named by the segment's own leading env assignments (`FOO=x env BAR=y cmd`); last one wins. */
function inlineRun(words: string[]): { run: string | undefined; round: string | undefined } {
  let run: string | undefined; let round: string | undefined;
  for (const word of words) {
    const m = /^(INBOX_PIPELINE_RUN|INBOX_PIPELINE_ROUND)=(.*)$/.exec(word);
    if (!m) continue;
    if (m[1] === "INBOX_PIPELINE_RUN") run = m[2]; else round = m[2];
  }
  return { run, round };
}
/** A land command's own `--run ID` / `--run=ID`, for a caller that cannot put a variable in front (a lead's seat in the
 * office), and its arguments without it, so the checkout and the SHA are found wherever it stands. Only a whole word
 * counts: not one inside a quoted text, in a comment (from `end`), or right after another `--option`, whose value it is. */
function landRun(args: string[], end: number): { args: string[]; run: string | undefined } {
  const rest: string[] = []; const runs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    const value = i > 0 && /^--[^=]+$/.test(args[i - 1]!) && args[i - 1] !== "--run";
    if (i >= end || value || (word !== "--run" && !word.startsWith("--run="))) { rest.push(word); continue; }
    if (word !== "--run") { runs.push(word.slice(6)); continue; }
    if (++i >= end || args[i]!.startsWith("--")) throw new Error("--run needs a run id");
    runs.push(args[i]!);
  }
  if (runs.length > 1) throw new Error("--run is given more than once; name one run");
  return { args: rest, run: runs[0] };
}
function sha(repo: string, rev: string): string {
  if (!rev || rev.startsWith("-")) throw new Error("Protected delivery needs a pinned candidate SHA");
  // The hook reads the command before any shell runs it, so `$(git rev-parse HEAD)`, backticks and `$VAR` reach
  // rev-parse unexpanded (the lexer even splits `$(…)` at its parentheses, leaving `$`). Same refusal, plainer reason.
  try { return git(repo, "rev-parse", "--verify", `${rev}^{commit}`); } catch (err) {
    if (/[$`]/.test(rev)) throw new Error("the candidate SHA must be written literally as the full 40-character commit SHA, not as a shell expansion like $(git rev-parse HEAD); run git rev-parse HEAD first, then paste its output into the command");
    throw err;
  }
}

/** Find literal boundaries, resolving cd / git -C and branch switches without changing Git. */
export function commandBoundaries(command: string, cwd: string, config: HookConfig): Boundary[] {
  const boundaries: Boundary[] = []; let repo = cwd; let branch = maybeGit(repo, "symbolic-ref", "--quiet", "HEAD");
  for (const segment of shellSegments(command)) {
    let words = segment.words;
    // Only this segment's prefix names a run: it must not leak to other segments of a compound command.
    const prefix = words; let skip = 0;
    while (words[skip] && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[skip]!) || ["env", "command", "sudo"].includes(words[skip]!))) skip++;
    const named = inlineRun(prefix.slice(0, skip)); words = words.slice(skip);
    if (!words.length) continue;
    if (words[0] === "cd" && words[1]) { repo = resolve(repo, words[1]); branch = maybeGit(repo, "symbolic-ref", "--quiet", "HEAD"); continue; }
    const add = (operation: Operation, ref: string, rev: string, at = repo, checkout = at) => {
      if (!protectedRef(config, ref)) return;
      if (config.deliveryMode !== "autonomous" && ((named.run !== undefined && !/^[A-Za-z0-9._-]+$/.test(named.run)) || (named.round !== undefined && !/^[0-9]+$/.test(named.round)))) throw new Error("INBOX_PIPELINE_RUN / INBOX_PIPELINE_ROUND in the command must be literal values (a run id and a number), not shell expansions; so must --run");
      boundaries.push({ repo: at, operation, ref: refName(ref), candidate: sha(at, rev), checkout, ...named });
    };
    if (basename(words[0]!) === "git") {
      let at = repo; let i = 1; let contextOverride = false;
      while (words[i]?.startsWith("-")) {
        const word = words[i]!;
        if (word === "-C") {
          if (words[i + 1] === undefined) throw new Error("Git -C requires a directory");
          at = resolve(at, words[i + 1]!); i += 2;
        } else if (word.startsWith("-C")) { at = resolve(at, word.slice(2)); i++; }
        else if (["-c", "--git-dir", "--work-tree", "--config-env", "--namespace"].includes(word)) { contextOverride = true; i += 2; }
        else if (word.startsWith("-c") || ["--git-dir=", "--work-tree=", "--config-env=", "--namespace="].some(option => word.startsWith(option))) { contextOverride = true; i++; }
        else i++;
      }
      const verb = words[i++]; const args = words.slice(i);
      if (contextOverride && ["push", "merge"].includes(verb ?? "")) throw new Error("Git context/config overrides require a separate guarded delivery command");
      const current = at === repo ? branch : maybeGit(at, "symbolic-ref", "--quiet", "HEAD");
      if (["checkout", "switch"].includes(verb ?? "")) {
        if (at === repo && args[0] && !args[0].startsWith("-")) branch = refName(args[0]);
        else if (at === repo) branch = ""; // Unknown target: subsequent merge is conservative.
      }
      if (verb === "push") {
        if (config.deliveryMode === "autonomous" && args.includes("--no-verify")) throw new Error("Autonomous delivery keeps the pre-push backstop; --no-verify is refused");
        // pre-push supplies authoritative expanded refspecs, including --all / --mirror.
        // Preflight explicit refspecs; unresolved/default pushes are checked conservatively.
        const positional = args.filter((a) => !a.startsWith("-"));
        const specs = positional.slice(1);
        const unsafe = args.some(a => a === "--mirror" || a.startsWith("--force") || /^-[^-]*[fd]/.test(a));
        const push = (ref: string, rev: string, forced = false) => {
          if (!protectedRef(config, ref)) return;
          if (config.deliveryMode === "autonomous" && (unsafe || forced)) throw new Error("Shared refs require a normal, verified fast-forward push; force, deletion and --no-verify are refused");
          add("push", ref, rev, at);
        };
        if (specs.length && !args.includes("--all") && !args.includes("--mirror")) {
          for (const spec of specs) {
            const [src, target] = spec.replace(/^\+/, "").split(":");
            const dest = target ?? src!;
            if (dest.includes("*")) { for (const ref of config.protectedRefs) push(ref, "HEAD", spec.startsWith("+")); }
            else if (protectedRef(config, dest)) {
              if (!src || args.includes("--delete") || args.includes("-d")) throw new Error("Deleting a protected ref is not pipeline delivery");
              push(dest, src, spec.startsWith("+"));
            }
          }
        } else {
          const upstream = maybeGit(at, "rev-parse", "--symbolic-full-name", "@{upstream}");
          const dest = upstream.replace(/^refs\/remotes\/[^/]+\//, "refs/heads/") || current;
          if (dest && !args.includes("--all") && !args.includes("--mirror")) push(dest, "HEAD");
          else for (const ref of config.protectedRefs) push(ref, "HEAD");
        }
      }
      if (verb === "merge" && !args.some((a) => ["--abort", "--quit"].includes(a))) {
        const targets = current ? [current] : config.protectedRefs;
        if (targets.some((t) => protectedRef(config, t))) {
          if (args.includes("--continue")) throw new Error("Protected merge continuation needs a pinned integration candidate and the canonical guarded landing command");
          const sources = args.filter((a) => !a.startsWith("-"));
          // Backticks split `git rev-parse HEAD` into several sources; send that to sha() for the literal-SHA reason.
          if (sources.length !== 1 && sources.some((a) => /[$`]/.test(a))) sha(at, sources.find((a) => /[$`]/.test(a))!);
          if (sources.length !== 1 || args.some((a) => ["--squash", "--no-commit", "--no-ff"].includes(a))) throw new Error("Protected merge requires one pinned fast-forward candidate; use the canonical guarded landing command for integration merges");
          const candidate = sha(at, sources[0]!);
          if (spawnSync("git", ["-C", at, "merge-base", "--is-ancestor", current || "HEAD", candidate]).status !== 0) throw new Error("Protected non-fast-forward merge needs the canonical guarded landing command and its pinned integration candidate");
          for (const ref of targets) add("merge", ref, candidate, at);
        }
      }
    }
    if (basename(words[0]!) === "gh" && words[1] === "pr" && ["create", "merge"].includes(words[2] ?? "")) {
      // Creating a PR neither updates its base branch nor needs a locally checked-out head.
      if (config.deliveryMode === "autonomous" && words[2] === "create") continue;
      if (option(words, "--repo", "-R")) throw new Error("Cross-repository PR delivery needs an explicit repository-bound release procedure");
      const base = option(words, "--base", "-B") || maybeGit(repo, "symbolic-ref", "refs/remotes/origin/HEAD").replace(/^refs\/remotes\/[^/]+\//, "") || "main";
      if (words[2] === "merge") throw new Error("PR merge requires an explicit pinned release boundary; use the office's release procedure");
      add("pr", base, option(words, "--head", "-H") || "HEAD");
    }
    for (const guarded of config.guardedCommands) {
      const prefix = shellWords(guarded.command)[0]!;
      // Script paths may be absolute (FysikLab calls the main checkout's script).
      if (prefix.every((p, i) => words[i] === p || (p.includes("/") && basename(words[i] ?? "") === basename(p)))) {
        let args = words.slice(prefix.length);
        if (guarded.operation === "land") {
          const own = landRun(args, segment.comment - skip - prefix.length);
          if (own.run !== undefined && named.run !== undefined && own.run !== named.run) throw new Error(`--run names ${own.run || "nothing"} but INBOX_PIPELINE_RUN names ${named.run || "nothing"}; name one run`);
          args = own.args; named.run = own.run ?? named.run;
        }
        const rev = guarded.candidateArgument === undefined ? (guarded.operation === "publish" ? refName(guarded.ref) : "HEAD") : args[guarded.candidateArgument];
        if (!rev) throw new Error(`Guarded ${guarded.operation} needs a pinned candidate`);
        const checkout = guarded.checkoutArgument === undefined ? "." : args[guarded.checkoutArgument];
        if (!checkout) throw new Error(`Guarded ${guarded.operation} needs its candidate checkout`);
        // A bare name is a linked worktree's directory name, as FysikLab's worktree-sync names its checkouts
        // (`land space-shuttle-ekg <sha>`); resolved against the repo it named a directory that does not exist.
        const path = resolve(repo, checkout);
        const linked = existsSync(path) || /[\\/]/.test(checkout) ? [] : maybeGit(repo, "worktree", "list", "--porcelain").split("\n")
          .filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9)).filter((dir) => basename(dir) === checkout);
        add(guarded.operation, guarded.ref, rev, repo, linked.length === 1 ? linked[0]! : path);
      }
    }
  }
  return boundaries;
}

function gate(boundary: Boundary, config: HookConfig, identity: Json): string | null {
  const args = ["pipeline", "gate", "--repo", boundary.repo, "--operation", boundary.operation, "--ref", boundary.ref, "--candidate", boundary.candidate];
  // Harness tool hooks run in the harness's environment, so the guarded command's own env assignments
  // name the run; process env is the fallback (and what a Git-run pre-push inherits from `git push`).
  const run = boundary.run || process.env.INBOX_PIPELINE_RUN;
  // A round belongs to its run: never pair an inline run with the process env's round for another run.
  const round = boundary.round || (!boundary.run || boundary.run === process.env.INBOX_PIPELINE_RUN ? process.env.INBOX_PIPELINE_ROUND : undefined);
  if (run) args.push("--run", run);
  if (round) args.push("--round", round);
  if (identity.harness && identity.session) args.push("--harness", identity.harness, "--session", identity.session);
  const [exe, ...prefix] = config.inboxCommand;
  const result = spawnSync(exe!, [...prefix, ...args], { cwd: boundary.repo, encoding: "utf8", timeout: GATE_TIMEOUT_MS, maxBuffer: 128 * 1024 });
  if (result.status === 0 && !result.error) return null;
  if (result.status === 1) {
    const reason = result.stderr?.trim() || result.stdout?.trim() || "Protected delivery refused by the office pipeline gate.";
    const prefixed = (example: string) => `prefix it with INBOX_PIPELINE_RUN=<run> (and INBOX_PIPELINE_ROUND=<n> if the gate needs a round), e.g. INBOX_PIPELINE_RUN=<run> ${example}. A separate export or an earlier command segment does not carry over.`;
    const hint = run ? "" : `\nName the run in the guarded command itself: ${boundary.operation === "land"
      ? `add --run <run> after the SHA, e.g. node …/worktree-sync.mjs land CHECKOUT SHA --run <run>. This is the form for a lead in the office, whose commands take no variable in front. In a shell you can instead ${prefixed("node …/worktree-sync.mjs land …")}`
      : prefixed(boundary.operation === "push" ? "git push …" : "node …/worktree-sync.mjs land …")}`;
    return `${reason}${hint}\nIf the office is unavailable: Restart the office and retry; editing, tests and local commits remain available.`;
  }
  return `${OUTAGE}${result.stderr?.trim() ? `\n${result.stderr.trim()}` : ""}`;
}
// Lane delivery: a declared fix-comments lane lands its own fixes outside office runs. The class comes
// from the candidate checkout, never from a missing run variable; everything else is run (or waiver)
// delivery and asks the office. Advisory like the rest of these hooks: it stops mistakes, not an owner.
/** Office-mode lanes cannot deliver these policy files; autonomous mode is explicitly owner-enabled. */
export const POLICY_PATHS = ["orchestrator.json", ".review-inbox-pipeline/**", ".claude/hooks/review-inbox-pipeline.mjs", LAUNCHER, ".pi/extensions/review-inbox-pipeline.ts", ".codex/hooks.json"];
const LANE_OPERATIONS: Operation[] = ["push", "land", "publish"];
function laneOf(config: HookConfig, checkout: string | undefined): DeliveryLane | undefined {
  if (!checkout || !Array.isArray(config.lanes)) return undefined;
  let real: string;
  try { real = realpathSync(checkout); } catch { return undefined; } // Unresolvable: never a lane.
  const top = maybeGit(real, "rev-parse", "--show-toplevel");
  const matches = config.lanes.filter((l) => l && typeof l.checkout === "string" && l.checkout === (top ? realpathSync(top) : real));
  return matches.length === 1 ? matches[0] : undefined; // Ambiguous configuration is not a lane.
}
function policyMatch(path: string, patterns: string[]): boolean {
  return patterns.some((p) => p.endsWith("/**") ? path.startsWith(p.slice(0, -2)) : path === p);
}
/** Paths this candidate brings to `ref` beyond what `base` already has; null if Git cannot say (fail closed). */
function touched(repo: string, ref: string, candidate: string, base?: string): string[] | null {
  const branch = ref.replace(/^refs\/heads\//, "");
  const from = base ?? (maybeGit(repo, "rev-parse", "--verify", `refs/remotes/origin/${branch}`) || maybeGit(repo, "rev-parse", "--verify", `refs/heads/${branch}`));
  if (!from) return null;
  try { return git(repo, "diff", "--no-renames", "--name-only", `${from}...${candidate}`).split("\n").filter(Boolean); } catch { return null; }
}
function policyClean(config: HookConfig, repo: string, ref: string, candidate: string, base?: string): boolean {
  const paths = touched(repo, ref, candidate, base);
  return paths !== null && !paths.some((p) => policyMatch(p, [...POLICY_PATHS, ...(config.policyPaths ?? [])]));
}
function landingRecord(repo: string, candidate: string): string | null {
  const common = maybeGit(repo, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return common && /^[0-9a-f]{40,64}$/.test(candidate) ? join(common, "review-inbox-pipeline", "lane-landings", candidate) : null;
}
/** null: not lane delivery, ask the office. "": allowed as lane delivery. Otherwise the refusal. */
function laneDecision(boundary: Boundary, config: HookConfig, run: string | undefined, base?: string): string | null {
  if (!LANE_OPERATIONS.includes(boundary.operation)) return null;
  const lane = laneOf(config, boundary.checkout);
  const record = landingRecord(boundary.repo, boundary.candidate);
  if (lane) {
    if (run) return `Protected delivery blocked: ${lane.name} is a lane checkout, which delivers outside office runs. Deliver run ${run} from the team's own checkout.`;
    if (spawnSync("git", ["-C", lane.checkout, "merge-base", "--is-ancestor", boundary.candidate, "HEAD"]).status !== 0) return `Protected delivery blocked: ${boundary.candidate} is not checked out in lane ${lane.name}'s checkout.`;
    if (!policyClean(config, boundary.repo, boundary.ref, boundary.candidate, base)) return null; // Policy files: only a founder waiver.
    if (record) try { mkdirSync(dirname(record), { recursive: true }); writeFileSync(record, serialized({ lane: lane.name, ref: boundary.ref, at: new Date().toISOString() })); } catch { /* Publication then needs a run or waiver. */ }
    return "";
  }
  // Publication of a lane's landed commit (Git's pre-push, or a publish retry) from the main checkout.
  if (run || !record || !existsSync(record)) return null;
  try { if (jsonFile(record).ref !== boundary.ref) return null; } catch { return null; }
  return policyClean(config, boundary.repo, boundary.ref, boundary.candidate, base) ? "" : null;
}
const MAIN_REFS = ["refs/heads/main", "refs/heads/master"];
/** The repositories the owner exempted from the main/master refusal, as installed; anything malformed exempts nothing. */
function mainPushRepos(config: HookConfig): string[] {
  return config.deliveryMode === "autonomous" && Array.isArray(config.mainPushRepos) ? config.mainPushRepos.filter((r) => typeof r === "string" && isAbsolute(r)) : [];
}
/** A boundary in an exempted repository: an ordinary push or merge, judged by the main checkout its Git common dir
 * names (so its worktrees and subfolders count, and a session in another project reaching in with cd or git -C too).
 * Land, publish and PR merges are never exempt; Git that cannot say which repository this is exempts nothing. */
function mainPushAllowed(config: HookConfig, boundary: Boundary): boolean {
  const repos = mainPushRepos(config);
  if (!repos.length || !["push", "merge"].includes(boundary.operation)) return false;
  try { return repos.includes(realpathSync(mainCheckout(boundary.repo))); } catch { return false; }
}
/** Autonomous mode removes office permission checks, not ref safety. Git's pre-push supplies
 * the authoritative remote tip; a canonical land may integrate a diverged candidate in its
 * disposable checkout, but its eventual push must still fast-forward the shared ref. */
function autonomousDecision(boundary: Boundary, config: HookConfig, base?: string): string | null {
  if (boundary.operation === "pr") return null;
  // An exempted repository's main/master then takes the same checks as any shared integration ref below.
  if (MAIN_REFS.includes(boundary.ref) && !mainPushAllowed(config, boundary)) return "Protected delivery blocked: pushes and merges to main/master remain forbidden in autonomous mode";
  try {
    sha(boundary.repo, boundary.candidate);
    if (boundary.operation === "land") {
      const checkout = boundary.checkout;
      if (checkout && !existsSync(checkout)) return `Protected delivery blocked: landing names checkout ${checkout}, which is neither a directory nor a linked worktree of this repository; give the checkout's path or its worktree name`;
      if (!checkout || realpathSync(git(checkout, "rev-parse", "--path-format=absolute", "--git-common-dir")) !== realpathSync(git(boundary.repo, "rev-parse", "--path-format=absolute", "--git-common-dir"))) return "Protected delivery blocked: landing requires a candidate checkout in this repository";
      if (spawnSync("git", ["-C", checkout, "merge-base", "--is-ancestor", boundary.candidate, "HEAD"]).status !== 0) return "Protected delivery blocked: landing candidate is not in the named checkout's HEAD ancestry";
    }
    if (boundary.operation === "push" && base !== undefined && !/^0+$/.test(base)) {
      if (spawnSync("git", ["-C", boundary.repo, "merge-base", "--is-ancestor", base, boundary.candidate]).status !== 0) return "Protected delivery blocked: shared integration refs require fast-forward updates; fetch the remote tip and integrate it first";
    }
    return null;
  } catch { return "Protected delivery blocked: candidate or checkout unavailable for local ref-safety checks"; }
}
function decide(boundary: Boundary, config: HookConfig, identity: Json, base?: string): string | null {
  if (config.deliveryMode === "autonomous") return autonomousDecision(boundary, config, base);
  const lane = laneDecision(boundary, config, boundary.run || process.env.INBOX_PIPELINE_RUN, base);
  if (lane === "") return null;
  return lane ?? gate(boundary, config, identity);
}
/** Who to tell the gate this call is. FysikLab's bridge replays its .claude hooks from Pi's own process, so this
 * runner can be asked as claude/codex while Pi is the caller; the payload's session_id is then Pi's session UUID,
 * which the office cannot resolve. A real Claude/Codex process carries its own session variable, and only then is
 * the payload's id that harness's. Without it: Pi's session file if the environment has one (Pi's bash tool sets
 * it); else no harness/session at all, so the inbox CLI resolves the caller by HERDR_PANE_ID. Without a pane
 * either, the payload's id is all there is. */
function callerOf(harness: string, session: string): Json {
  const own = harness === "claude" ? process.env.CLAUDE_CODE_SESSION_ID : harness === "codex" ? process.env.CODEX_THREAD_ID : undefined;
  if ((harness === "claude" || harness === "codex") && !own) {
    if (process.env.PI_SESSION_FILE) return { harness: "pi", session: process.env.PI_SESSION_FILE };
    if (process.env.HERDR_PANE_ID) return {};
  }
  return { harness, session };
}
export function guardTool(config: HookConfig, input: Json, cwd: string, harness: string, session = ""): string | null {
  const toolInput = input.tool_input ?? input.input ?? {};
  const command = toolInput.command ?? toolInput.cmd;
  if (typeof command !== "string" && !Array.isArray(command)) return null;
  try {
    for (const boundary of commandBoundaries(Array.isArray(command) ? command.map(quote).join(" ") : command, toolInput.cwd || toolInput.workdir || input.cwd || cwd, config)) {
      const who = callerOf(harness, session || input.session_id);
      const reason = decide(boundary, config, who);
      if (reason) return reason;
    }
    return null;
  } catch (err) { return `Protected delivery blocked: ${(err as Error).message}`; }
}
function identity(): Json {
  if (process.env.CLAUDE_CODE_SESSION_ID) return { harness: "claude", session: process.env.CLAUDE_CODE_SESSION_ID };
  if (process.env.CODEX_THREAD_ID) return { harness: "codex", session: process.env.CODEX_THREAD_ID };
  if (process.env.PI_SESSION_FILE) return { harness: "pi", session: process.env.PI_SESSION_FILE };
  return {};
}
export function guardPrePush(config: HookConfig, input: string, cwd: string): string | null {
  for (const line of input.trim().split("\n").filter(Boolean)) {
    const fields = line.trim().split(/\s+/); const candidate = fields[1]; const ref = fields[2];
    if (fields.length !== 4 || !candidate || !ref) return "Protected delivery blocked: malformed pre-push input";
    if (!protectedRef(config, ref)) continue;
    if (/^0+$/.test(candidate)) return "Protected delivery blocked: deleting a protected ref is not delivery";
    const remote = fields[3]!;
    const reason = decide({ repo: cwd, operation: "push", ref, candidate, checkout: cwd }, config, identity(), config.deliveryMode === "autonomous" ? remote : /^0+$/.test(remote) ? undefined : remote);
    if (reason) return reason;
  }
  return null;
}

function configured(repo: string, inboxCommand: string[]): HookConfig {
  const main = git(repo, "worktree", "list", "--porcelain").split("\n")[0]!.slice("worktree ".length);
  const adapter = jsonFile(join(main, "orchestrator.json")); const hooks = adapter.pipelineHooks ?? {};
  const refs = [...new Set(["dev", "main", "master", adapter.integrationBranch, ...(hooks.protectedRefs ?? [])].filter(Boolean).map(refName))];
  if (!refs.every((r) => /^refs\/heads\/[A-Za-z0-9._/-]+$/.test(r))) throw new Error("pipelineHooks.protectedRefs must name literal branch refs");
  const commands: GuardedCommand[] = hooks.guardedCommands ?? [];
  if (!Array.isArray(commands) || !commands.every((c) => c && typeof c.command === "string" && shellWords(c.command).length === 1 && shellWords(c.command)[0]!.length > 0 && ["land", "publish", "push", "pr", "merge"].includes(c.operation) && typeof c.ref === "string" && (c.candidateArgument === undefined || (Number.isInteger(c.candidateArgument) && c.candidateArgument >= 0)))) throw new Error("Invalid pipelineHooks.guardedCommands");
  for (const c of commands) if (!refs.includes(refName(c.ref))) refs.push(refName(c.ref));
  if (adapter.land || adapter.project === "fysiklab") {
    // `land CHECKOUT SHA`: the checkout decides whether this is a lane's own delivery.
    commands.push({ command: "node .claude/hooks/worktree-sync.mjs land", operation: "land", ref: adapter.integrationBranch || "dev", candidateArgument: 1, checkoutArgument: 0 });
    commands.push({ command: "node .claude/hooks/worktree-sync.mjs publish", operation: "publish", ref: adapter.integrationBranch || "dev" });
    // Accept a directly executable script as well as the usual node invocation.
    commands.push({ command: ".claude/hooks/worktree-sync.mjs land", operation: "land", ref: adapter.integrationBranch || "dev", candidateArgument: 1, checkoutArgument: 0 });
    commands.push({ command: ".claude/hooks/worktree-sync.mjs publish", operation: "publish", ref: adapter.integrationBranch || "dev" });
  }
  return { marker: MARK, protectedRefs: refs, guardedCommands: commands, inboxCommand, ...laneDelivery(main, adapter, hooks.laneDelivery) };
}
/** `pipelineHooks.laneDelivery: { lanes: ["einstein"], policyPaths: [...] }` names which of the adapter's
 * `lanes[]` deliver outside office runs, from their declared worktree. The main checkout never does. */
function laneDelivery(main: string, adapter: Json, declared: unknown): { lanes: DeliveryLane[]; policyPaths: string[] } {
  if (declared === undefined) return { lanes: [], policyPaths: [] };
  const d = declared as Json;
  if (!d || typeof d !== "object" || Array.isArray(d) || !Array.isArray(d.lanes ?? []) || !Array.isArray(d.policyPaths ?? [])) throw new Error("pipelineHooks.laneDelivery must be { lanes: [names], policyPaths: [paths] }");
  const policyPaths: string[] = d.policyPaths ?? [];
  if (!policyPaths.every((p) => typeof p === "string" && p && !p.startsWith("/") && !p.includes("..") && !p.slice(0, -3).includes("*"))) throw new Error("pipelineHooks.laneDelivery.policyPaths must be repo paths, optionally ending in /**");
  const known: Json[] = Array.isArray(adapter.lanes) ? adapter.lanes : [];
  const mainReal = realpathSync(main);
  const lanes = (d.lanes as unknown[]).map((name) => {
    const lane = known.find((l) => l && l.name === name);
    if (typeof name !== "string" || !lane || typeof lane.worktree !== "string") throw new Error(`pipelineHooks.laneDelivery: "${String(name)}" is not a lane with a worktree in orchestrator.json`);
    let checkout: string;
    try { checkout = realpathSync(resolve(main, lane.worktree)); } catch { return null; } // Not on this machine: not a lane here.
    if (checkout === mainReal) throw new Error(`pipelineHooks.laneDelivery: lane ${name} is the main checkout, which delivers only through runs or waivers`);
    if (realpathSync(git(checkout, "rev-parse", "--path-format=absolute", "--git-common-dir")) !== realpathSync(git(main, "rev-parse", "--path-format=absolute", "--git-common-dir"))) throw new Error(`pipelineHooks.laneDelivery: lane ${name}'s worktree belongs to another repository`);
    return { name, checkout };
  }).filter((l): l is DeliveryLane => l !== null);
  if (new Set(lanes.map((l) => l.checkout)).size !== lanes.length) throw new Error("pipelineHooks.laneDelivery: two lanes share one worktree");
  return { lanes, policyPaths };
}
function mergeSettings(path: string, command: string, remove: boolean, original: Manifest["settings"][string] | undefined, owns: (command: unknown) => boolean): string | null {
  const settings = jsonFile(path);
  if (settings.hooks !== undefined && (!settings.hooks || typeof settings.hooks !== "object" || Array.isArray(settings.hooks))) throw new Error(`${path}: hooks must be an object`);
  const hooks = settings.hooks ?? {};
  if (hooks.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse)) throw new Error(`${path}: PreToolUse must be an array`);
  const pre: Json[] = [];
  for (const group of hooks.PreToolUse ?? []) {
    if (!group || !Array.isArray(group.hooks)) throw new Error(`${path}: invalid PreToolUse hook group`);
    const remaining = group.hooks.filter((h: Json) => h.command !== command && !owns(h.command));
    if (remaining.length || !group.hooks.length) pre.push({ ...group, hooks: remaining });
  }
  if (!remove) pre.push({ matcher: ".*", hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_S }] });
  if (pre.length || original?.pre) hooks.PreToolUse = pre; else delete hooks.PreToolUse;
  if (Object.keys(hooks).length || original?.hooks) settings.hooks = hooks; else delete settings.hooks;
  return remove && !original?.existed && !Object.keys(settings).length ? null : serialized(settings);
}

/** Standalone committed entrypoints: only the runtime string import reaches ignored metadata.
 * Embed the same read-only boundary parser plus the installed boundaries (never the inbox command
 * or lane checkouts, which are this machine's paths), so a broken/missing runner or config cannot
 * disable custom refs/commands or block unrelated work. The runner and config are found at run
 * time in the main checkout, through the Git common dir of this file (Claude/Codex) or of the
 * session's cwd (Pi), so every worktree of a clone shares one ignored install.
 * Node's erasable-TS loader makes toString() builtin-only JavaScript here. */
function toolEntrypoint(config: HookConfig, pi: boolean): string {
  const parser = [git, maybeGit, refName, protectedRef, quote, shellWords, shellSegments, option, inlineRun, landRun, sha, commandBoundaries, mainCheckout].map(fn => fn.toString()).join("\n");
  const policy = { marker: config.marker, protectedRefs: config.protectedRefs, guardedCommands: config.guardedCommands, deliveryMode: config.deliveryMode ?? "office" };
  const types = pi ? `type Config = { deliveryMode?: 'office' | 'autonomous'; marker: string; protectedRefs: string[]; guardedCommands: { command: string; operation: string; ref: string; candidateArgument?: number; checkoutArgument?: number }[]; inboxCommand?: string[]; lanes?: { name: string; checkout: string }[]; policyPaths?: string[] };
type Input = { tool_input?: { command?: string | string[]; cmd?: string | string[]; cwd?: string; workdir?: string }; input?: Input['tool_input']; cwd?: string; session_id?: string };
type Guard = (config: Config, input: Input, cwd: string, harness: string, session?: string) => string | null;
type Context = { cwd: string; sessionManager: { getSessionFile(): string | undefined } };
type Pi = { on(event: 'tool_call', handler: (event: Input, ctx: Context) => Promise<{ block: true; reason: string } | undefined>): void };
` : "";
  return `// ${MARK}
// ${TRACKED_NOTE}
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
${pi ? "" : "import { fileURLToPath } from 'node:url';\n"}const POLICY${pi ? ": Config" : ""} = ${JSON.stringify(policy)};
${types}${parser}
function localDir(from${pi ? ": string" : ""}) { return join(mainCheckout(from), ${JSON.stringify(LOCAL)}); }
function missing(from${pi ? ": string" : ""}) {
  let where = 'the main checkout of ' + from;
  try { where = join(localDir(from), 'pipeline-hooks.ts'); } catch { /* No Git: say where we looked from. */ }
  return 'Protected delivery blocked: pipeline guard runner missing at ' + where + '; ${REINSTALL} (runner or config missing or failed to load). Editing, tests and local commits remain available.';
}
function loadConfig(from${pi ? ": string" : ""}) {
  const local = localDir(from);
  if (!existsSync(join(local, 'pipeline-hooks.ts'))) throw new Error('missing runner');
  const config = JSON.parse(readFileSync(join(local, 'config.json'), 'utf8'));
  if ((config.deliveryMode !== undefined && !['office', 'autonomous'].includes(config.deliveryMode)) || ![POLICY.marker, ${JSON.stringify(LEGACY_MARK)}].includes(config.marker) || !Array.isArray(config.protectedRefs) || !config.protectedRefs.every((ref${pi ? ": unknown" : ""}) => typeof ref === 'string') || !Array.isArray(config.guardedCommands) || !config.guardedCommands.every((c${pi ? ": Config['guardedCommands'][number]" : ""}) => c && typeof c.command === 'string' && typeof c.ref === 'string' && ['push', 'pr', 'merge', 'land', 'publish'].includes(c.operation) && (c.candidateArgument === undefined || (Number.isInteger(c.candidateArgument) && c.candidateArgument >= 0))) || !Array.isArray(config.inboxCommand) || !config.inboxCommand.length || !config.inboxCommand.every((arg${pi ? ": unknown" : ""}) => typeof arg === 'string')) throw new Error('invalid pipeline guard config');
  return { config, runner: join(local, 'pipeline-hooks.ts') };
}
async function reasonFor(input${pi ? ": Input" : ""}, cwd${pi ? ": string" : ""}, harness${pi ? ": string" : ""}, from${pi ? ": string" : ""}, session = '')${pi ? ": Promise<string | null>" : ""} {
  try {
    const { config, runner } = loadConfig(from);
    const { guardTool }${pi ? ": { guardTool: Guard }" : ""} = await import(runner);
    if (typeof guardTool !== 'function') throw new Error('invalid pipeline guard runner');
    return guardTool(config, input, cwd, harness, session);
  } catch {
    const toolInput = input.tool_input ?? input.input ?? {};
    const command = toolInput.command ?? toolInput.cmd;
    if (typeof command !== 'string' && !Array.isArray(command)) return null;
    const reason = missing(from);
    try {
      const boundaries = commandBoundaries(Array.isArray(command) ? command.map(quote).join(' ') : command, toolInput.cwd || toolInput.workdir || input.cwd || cwd, POLICY);
      return boundaries.length ? reason : null;
    } catch { return reason; }
  }
}
${pi ? `export default function (pi: Pi) {
  pi.on('tool_call', async (event, ctx) => {
    const reason = await reasonFor(event, ctx.cwd, 'pi', ctx.cwd, ctx.sessionManager.getSessionFile() || '');
    if (reason) return { block: true, reason };
  });
}` : `const HERE = dirname(fileURLToPath(import.meta.url));
const raw = readFileSync(0, 'utf8');
if (process.argv[2] === 'pre-push') {
  let reason;
  try {
    const { config, runner } = loadConfig(HERE);
    const { guardPrePush } = await import(runner);
    if (typeof guardPrePush !== 'function') throw new Error('invalid pipeline guard runner');
    reason = guardPrePush(config, raw, process.cwd());
  } catch {
    reason = raw.trim().split('\\n').filter(Boolean).some(line => {
      const fields = line.trim().split(/\\s+/);
      return fields.length !== 4 || protectedRef(POLICY, fields[2]);
    }) ? missing(HERE) : null;
  }
  if (reason) { console.error(reason); process.exitCode = 1; }
} else {
const input = JSON.parse(raw);
const reason = await reasonFor(input, process.cwd(), process.argv[2] === 'codex' ? 'codex' : 'claude', HERE);
// {} preserves the harness's ordinary approval policy; never auto-allow.
console.log(JSON.stringify(reason ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } } : {}));
}`}
`;
}
/** The committed POSIX launcher both harness commands run. Node is this machine's, so it lives in the
 * main checkout's ignored `.review-inbox-pipeline/node` (PATH as the fallback). A hook that cannot start
 * does not block, so without any node the launcher itself denies every shell command that may be delivery. */
function launcher(config: HookConfig): string {
  const words = new Set(DELIVERY_WORDS);
  for (const c of config.guardedCommands) for (const w of shellWords(c.command)[0] ?? []) {
    const b = basename(w); if (b.length > 2 && !["node", "npm", "npx", "sh", "bash", "env"].includes(b)) words.add(b);
  }
  const reason = `Protected delivery blocked: no node found for the pipeline guard (neither the main checkout's ${LOCAL}/node nor PATH); ${REINSTALL}. Editing, tests and local commits remain available.`;
  return `#!/bin/sh
# ${MARK}
# ${TRACKED_NOTE}
hooks=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd) || hooks=
common=$(git -C "\${hooks:-.}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || common=
node=
case $common in */.git) [ -r "\${common%/.git}/${LOCAL}/node" ] && IFS= read -r node < "\${common%/.git}/${LOCAL}/node" ;; esac
{ [ -n "$node" ] && [ -x "$node" ]; } || node=$(command -v node 2>/dev/null) || node=
if [ -n "$hooks" ] && [ -f "$hooks/review-inbox-pipeline.mjs" ] && [ -n "$node" ]; then exec "$node" "$hooks/review-inbox-pipeline.mjs" "$1"; fi
${failClosed(words, reason)}
`;
}

/** The main checkout a --allow-main-push names, as its realpath; nothing else is accepted, so the stored path is the one the guard compares. */
function exemptRepo(path: string): string {
  let dir: string;
  try { dir = realpathSync(resolve(path)); } catch { throw new Error(`--allow-main-push: ${path} does not exist`); }
  let main: string;
  try { main = realpathSync(mainCheckout(dir)); } catch (err) { throw new Error(`--allow-main-push: ${path} is not a Git checkout with its own .git (${(err as Error).message})`); }
  if (main !== dir) throw new Error(`--allow-main-push names a repository by its main checkout: ${main}, not ${dir}`);
  return main;
}
/** What the installed policy does with main/master, for the install output and --status. */
function describePolicy(config: Partial<HookConfig>): string[] {
  const mode = config.deliveryMode ?? "office";
  const repos = Array.isArray(config.mainPushRepos) ? config.mainPushRepos : [];
  const lines = [`Delivery mode: ${mode}`];
  if (!repos.length) lines.push(`Main/master: ${mode === "autonomous" ? "pushes and merges refused in every repository" : "office-gated"}`);
  else if (mode !== "autonomous") lines.push(`Main/master: office-gated; exempt repositories (inactive outside autonomous mode): ${repos.join(", ")}`);
  else lines.push(`Main/master: fast-forward pushes and merges allowed in ${repos.join(", ")} (force, deletion, --no-verify and gh pr merge still refused); refused in every other repository`);
  return lines;
}
/** Validate a complete plan before touching disk. Existing unrelated settings are retained. */
export function installHooks(path: string, options: { dryRun?: boolean; uninstall?: boolean; deliveryMode?: DeliveryMode; allowMainPush?: string[]; disallowMainPush?: string[]; inboxCommand?: string[]; node?: string; warn?: (message: string) => void } = {}): Change[] {
  const repo = realpathSync(git(resolve(path), "rev-parse", "--show-toplevel")); rejectGlobal(repo);
  const local = join(repo, LOCAL); const manifestPath = join(local, "manifest.json");
  const prior = existsSync(manifestPath) ? jsonFile(manifestPath) as Manifest : undefined;
  // The committed entrypoints look for the install in the main checkout, so that is the only place for one.
  // A linked worktree's own install from before this can still be removed.
  const main = realpathSync(mainCheckout(repo));
  if (main !== repo && !options.uninstall) throw new Error(`Install pipeline hooks on the main checkout (${main}); its worktrees use that install through the Git common dir`);
  if (prior && ![MARK, LEGACY_MARK].includes(prior.marker)) throw new Error("Unrecognised hook manifest; refusing to overwrite");
  if (!prior && existsSync(local)) throw new Error(`${local} exists without our manifest; refusing to overwrite`);
  const runner = join(local, "pipeline-hooks.ts"); const configPath = join(local, "config.json");
  const settingsPaths = [join(repo, ".claude/settings.json"), join(repo, ".codex/hooks.json")];
  const pi = join(repo, ".pi/extensions/review-inbox-pipeline.ts");
  const toolHook = join(repo, ".claude/hooks/review-inbox-pipeline.mjs");
  const launcherPath = join(repo, LAUNCHER); const nodePath = join(local, "node"); const ignorePath = join(local, ".gitignore"); const packagePath = join(local, "package.json");
  let prePush = prior?.prePush || resolve(repo, git(repo, "rev-parse", "--git-path", "hooks/pre-push"));
  prePush = resolve(prePush); rejectGlobal(prePush);
  // A hooksPath outside the checkout is explicit git configuration; honour it, but not symlinks.
  const common = realpathSync(resolve(repo, git(repo, "rev-parse", "--git-common-dir")));
  for (const p of [runner, manifestPath, configPath, nodePath, ignorePath, packagePath, ...settingsPaths, pi, toolHook, launcherPath]) safePath(repo, p);
  if (existsSync(prePush) && lstatSync(prePush).isSymbolicLink()) throw new Error(`Refusing symlinked pre-push hook: ${prePush}`);
  const backup = prior?.backup || `${prePush}.review-inbox-original-${createHash("sha256").update(repo).digest("hex").slice(0, 12)}`;
  let node = options.node;
  if (!node) { const stable = stableNode(); node = stable.path; if (stable.warning && !options.uninstall) options.warn?.(stable.warning); }
  const note = generatedNote(node, repo);
  // Whichever node an earlier install wrote, our own entries are replaced rather than duplicated:
  // v1 called the runner, the first v2 the entrypoint, both by absolute path; now the launcher.
  const owns = (command: unknown): boolean => {
    if (typeof command !== "string") return false;
    if (Object.values(HARNESS_COMMANDS).includes(command) || PREVIOUS_COMMANDS.includes(command)) return true;
    const words = shellWords(command)[0] ?? [];
    return (words.length === 4 && words[1] === runner && ["claude", "codex"].includes(words[2]!) && words[3] === configPath)
      || (words.length === 3 && words[1] === toolHook && ["claude", "codex"].includes(words[2]!));
  };
  const config = options.uninstall ? undefined : configured(repo, options.inboxCommand ?? [node, fileURLToPath(new URL("../../bin/inbox", import.meta.url))]);
  // Re-install may add protection, never silently remove an installed boundary.
  if (prior && config) {
    // v2 retains policy in the manifest too, so reinstall can repair absent/corrupt
    // runtime config without silently dropping custom protection.
    const previous = prior.policy ?? jsonFile(configPath) as HookConfig;
    if (!Array.isArray(previous.protectedRefs) || !Array.isArray(previous.guardedCommands)) throw new Error("Installed pipeline policy missing; restore it or explicitly uninstall/reinstall");
    config.protectedRefs = [...new Set([...previous.protectedRefs, ...config.protectedRefs])];
    // The same boundary may gain a checkoutArgument (lane classification); it is never dropped.
    config.guardedCommands = [...new Map([...previous.guardedCommands, ...config.guardedCommands].map((c) => [JSON.stringify([c.command, c.operation, c.ref, c.candidateArgument]), c])).values()];
    // Lanes are a permission: only the current adapter grants them. Policy paths only accumulate.
    config.policyPaths = [...new Set([...(previous.policyPaths ?? []), ...(config.policyPaths ?? [])])];
    config.deliveryMode = previous.deliveryMode;
    // An exemption is the owner's explicit choice: reinstall keeps it until --disallow-main-push takes it away.
    config.mainPushRepos = previous.mainPushRepos;
  }
  if (config) {
    config.deliveryMode = options.deliveryMode ?? config.deliveryMode ?? "office";
    if (!["office", "autonomous"].includes(config.deliveryMode)) throw new Error("delivery-mode must be office or autonomous");
    const allow = (options.allowMainPush ?? []).map(exemptRepo);
    if (allow.length && config.deliveryMode !== "autonomous") throw new Error("--allow-main-push exempts a repository from the autonomous main/master refusal; it needs --delivery-mode autonomous (office mode gates main/master through the office)");
    const drop = new Set((options.disallowMainPush ?? []).flatMap((p) => { const at = resolve(p); try { return [at, realpathSync(at)]; } catch { return [at]; } }));
    const repos = [...new Set([...(Array.isArray(config.mainPushRepos) ? config.mainPushRepos : []), ...allow])].filter((r) => !drop.has(r));
    if (repos.length) config.mainPushRepos = repos; else delete config.mainPushRepos;
  } else if (options.allowMainPush?.length) throw new Error("--allow-main-push cannot be combined with --uninstall");
  const changes: Change[] = [];
  const settings: Manifest["settings"] = prior?.settings ?? {};
  for (const [i, p] of settingsPaths.entries()) {
    const s = jsonFile(p);
    settings[p] ??= { existed: existsSync(p), hooks: s.hooks !== undefined, pre: s.hooks?.PreToolUse !== undefined };
    if (!options.uninstall || existsSync(p)) changes.push({ path: p, content: mergeSettings(p, i ? HARNESS_COMMANDS.codex : HARNESS_COMMANDS.claude, !!options.uninstall, settings[p], owns) });
  }
  for (const p of [pi, toolHook, launcherPath]) {
    if (existsSync(p) && ![MARK, LEGACY_MARK].some(mark => readFileSync(p, "utf8").replace(/^#!\/bin\/sh\n/, "").replace(/^# /, "// ").startsWith(`// ${mark}\n`))) throw new Error(`Refusing to replace another pipeline entrypoint: ${p}`);
  }
  const originalExecutable = existsSync(backup) ? !!(statSync(backup).mode & 0o111) : !prior && existsSync(prePush) && !!(statSync(prePush).mode & 0o111);
  // Untracked, so it may name this checkout. The node is read from the same local file as the launcher's.
  const noNode = `Protected delivery blocked: no node found for the pipeline guard (neither ${nodePath} nor PATH); ${REINSTALL}.`;
  const wrapper = `#!/bin/sh\n# ${MARK}\n# ${note}\ninput=$(mktemp) || exit 1\ntrap 'rm -f "$input"' EXIT HUP INT TERM\ncat > "$input"\nnode=\n[ -r ${quote(nodePath)} ] && IFS= read -r node < ${quote(nodePath)}\n{ [ -n "$node" ] && [ -x "$node" ]; } || node=$(command -v node) || { echo ${quote(noNode)} >&2; exit 1; }\n"$node" ${quote(toolHook)} pre-push < "$input" || exit $?\n${originalExecutable ? `${quote(backup)} "$@" < "$input"\nexit $?` : "exit 0"}\n`;
  const current = existsSync(prePush) ? readFileSync(prePush, "utf8") : "";
  if (prior && current !== prior.wrapper) throw new Error(`Pre-push changed since installation; keep it and resolve manually: ${prePush}`);
  if (!prior && existsSync(backup)) throw new Error(`A pipeline backup already owns ${backup}; resolve it before installing`);
  if (options.uninstall) {
    if (!prior) return [];
    changes.push({ path: pi, content: null }, { path: toolHook, content: null }, { path: launcherPath, content: null });
    changes.push(existsSync(backup) ? { path: prePush, content: null, renameFrom: backup } : { path: prePush, content: null });
    for (const p of [runner, configPath, nodePath, ignorePath, packagePath, manifestPath]) changes.push({ path: p, content: null });
  } else {
    changes.push({ path: runner, content: `// ${MARK}\n// ${note}\n${readFileSync(fileURLToPath(import.meta.url), "utf8").replace(GENERATED_HEADER, "")}` });
    // Local and ignored (the directory ignores itself): the machine's node, inbox command and lane checkouts.
    changes.push({ path: ignorePath, content: "# Local to this checkout and machine; never commit.\n*\n" }, { path: nodePath, content: `${node}\n` });
    // The runner is a .ts file Node runs directly; without a package.json that says "module" it warns MODULE_TYPELESS_PACKAGE_JSON on every hook call.
    changes.push({ path: packagePath, content: '{"type":"module"}\n' });
    changes.push({ path: configPath, content: serialized({ _generated: note, ...config }) });
    // Committed: no machine or checkout path.
    changes.push({ path: pi, content: toolEntrypoint(config!, true) }, { path: toolHook, content: toolEntrypoint(config!, false) }, { path: launcherPath, content: launcher(config!), mode: 0o755 });
    if (!prior && existsSync(prePush)) changes.push({ path: backup, content: null, renameFrom: prePush });
    changes.push({ path: prePush, content: wrapper, mode: 0o755 });
    changes.push({ path: manifestPath, content: serialized({ _generated: note, marker: MARK, prePush, backup, wrapper, policy: config, settings } satisfies Manifest) });
  }
  // git common dirs (linked worktrees) and configured hooksPath may be outside repo;
  // no writes to any global harness config are permitted even through parent symlinks.
  for (const c of changes) {
    rejectGlobal(c.path);
    let ancestor = c.path;
    while (!existsSync(ancestor)) ancestor = dirname(ancestor);
    if (ancestor !== c.path && !statSync(ancestor).isDirectory()) throw new Error(`Hook parent is not a directory: ${ancestor}`);
    const resolved = resolve(realpathSync(ancestor), relative(ancestor, c.path)); rejectGlobal(resolved);
    if (within(repo, c.path)) safePath(repo, c.path);
    if (within(common, c.path)) safePath(common, c.path);
  }
  if (!options.dryRun) for (const change of changes) {
    if (change.renameFrom) { mkdirSync(dirname(change.path), { recursive: true }); renameSync(change.renameFrom, change.path); }
    else if (change.content === null) { if (existsSync(change.path)) unlinkSync(change.path); }
    else {
      mkdirSync(dirname(change.path), { recursive: true });
      if (!existsSync(change.path) || readFileSync(change.path, "utf8") !== change.content) {
        const temp = `${change.path}.tmp-${process.pid}`;
        writeFileSync(temp, change.content, { mode: change.mode ?? (existsSync(change.path) ? statSync(change.path).mode & 0o777 : 0o644) });
        renameSync(temp, change.path);
      }
      if (change.mode) chmodSync(change.path, change.mode);
    }
  }
  if (!options.dryRun && options.uninstall && prior) {
    try { rmdirSync(local); } catch { /* Keep unrelated files added after installation. */ }
  }
  return changes;
}

/** What is installed for the checkout's repository, read-only: the main checkout's local config (or the manifest's copy). */
export function hookStatus(path: string): { repo: string; installed: boolean; lines: string[] } {
  const repo = realpathSync(mainCheckout(realpathSync(resolve(path))));
  const local = join(repo, LOCAL);
  let policy: Partial<HookConfig> | undefined;
  try { policy = jsonFile(join(local, "config.json")) as Partial<HookConfig>; } catch { /* Fall back to the manifest. */ }
  if (!policy?.marker) try { policy = (jsonFile(join(local, "manifest.json")) as Partial<Manifest>).policy; } catch { policy = undefined; }
  if (!policy?.marker) return { repo, installed: false, lines: [`Pipeline hooks: not installed in ${repo}`] };
  return { repo, installed: true, lines: [`Pipeline hooks: installed in ${repo}`, ...describePolicy(policy)] };
}
const USAGE = "Usage: inbox pipeline install-hooks <main-checkout> [--dry-run] [--uninstall] [--delivery-mode office|autonomous] [--allow-main-push <repo main checkout>]... [--disallow-main-push <repo>]... | --status";
export function installHooksCommand(argv: string[]): void {
  const parsed = parseArgs({ args: argv, allowPositionals: true, options: { "dry-run": { type: "boolean" }, uninstall: { type: "boolean" }, "delivery-mode": { type: "string" },
    "allow-main-push": { type: "string", multiple: true }, "disallow-main-push": { type: "string", multiple: true }, status: { type: "boolean" } } });
  if (parsed.positionals.length !== 1) throw new Error(USAGE);
  if (parsed.values.status) {
    if (Object.keys(parsed.values).length > 1) throw new Error(`--status only reads; ${USAGE}`);
    for (const line of hookStatus(parsed.positionals[0]!).lines) console.log(line);
    return;
  }
  const mode = parsed.values["delivery-mode"];
  if (mode !== undefined && mode !== "office" && mode !== "autonomous") throw new Error("delivery-mode must be office or autonomous");
  const changes = installHooks(parsed.positionals[0]!, { dryRun: parsed.values["dry-run"], uninstall: parsed.values.uninstall, deliveryMode: mode,
    allowMainPush: parsed.values["allow-main-push"], disallowMainPush: parsed.values["disallow-main-push"], warn: (message) => console.error(`warning: ${message}`) });
  for (const change of changes) console.log(`${parsed.values["dry-run"] ? "Would " : ""}${change.renameFrom ? "restore/chain" : change.content === null ? "remove" : "write"} ${change.path}`);
  if (!parsed.values.uninstall) {
    const config = changes.find(c => c.path.endsWith(`/${LOCAL}/config.json`));
    if (config?.content) for (const line of describePolicy(JSON.parse(config.content))) console.log(line);
  }
  if (!parsed.values.uninstall) console.log(`Commit the changed tracked files (${[".claude/settings.json", ".codex/hooks.json", ".claude/hooks/review-inbox-pipeline.mjs", LAUNCHER, ".pi/extensions/review-inbox-pipeline.ts"].join(", ")}); ${LOCAL}/ stays local and ignores itself. Trust/reload project hooks in each harness before delivery. Preflight is not delivery evidence; protected pre-push rechecks every ref.`);
}

function hookMain(): void {
  const [mode, configPath] = process.argv.slice(2);
  if (!configPath) throw new Error(OUTAGE);
  const config = jsonFile(configPath) as HookConfig;
  if ((config.deliveryMode !== undefined && !["office", "autonomous"].includes(config.deliveryMode)) || ![MARK, LEGACY_MARK].includes(config.marker) || !Array.isArray(config.protectedRefs) || !config.inboxCommand?.length) throw new Error(OUTAGE);
  const raw = readFileSync(0, "utf8");
  if (mode === "pre-push") {
    const reason = guardPrePush(config, raw, process.cwd());
    if (reason) { console.error(reason); process.exitCode = 1; }
    return;
  }
  const input = JSON.parse(raw) as Json;
  const reason = guardTool(config, input, process.cwd(), mode === "codex" ? "codex" : "claude");
  // {} leaves ordinary tools and their approval policy untouched (never auto-allow).
  console.log(serialized(reason ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } } : {}).trim());
}
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try { hookMain(); } catch (err) { console.error(`${OUTAGE}\n${(err as Error).message}`); process.exitCode = 2; }
}
