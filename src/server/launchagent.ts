// The office's LaunchAgent (macOS; founder decision D9, host step 16): a per-user launchd job, off until the founder installs
// it from Settings, that starts the office at login and again after it fails, while the office keeps the Mac from idle sleep
// as long as an agent works. Installing writes one file, ~/Library/LaunchAgents/<LABEL>.plist, and loads nothing: launchd
// reads it at the next login, and restart-office hands the office to it (scripts/restart-office.ts). Removing deletes the
// file; a job loaded beside another office is let go, and the office it runs keeps running until it restarts. Only the live
// office offers it (INBOX_LAUNCHAGENT=1, the account's own HOME, ~/.review-inbox and port 4870), so a scratch office can
// neither install it nor read or touch the live job. Keepers are detached (their own process group), so launchd's stop of the
// office's run, which ends the run's process group, leaves every session running.
//
// Adapted from infinitary @97945c37 (MIT): src/core/helper/serviceLifecycle.ts (agentPlist, jobRunsOf, launchdKeeps, the
// restart's let-go wait), src/core/helper/background.ts (bootPlist: Aqua only, an app's priority, restarted after a failure),
// src/main/startAtBoot.ts (macStartAtBoot: the login agent's file, its log, the off path), src/core/hostEnv.ts
// (mergeSearchPath) and src/core/userBin.ts (readLoginShellPath, parseMarkedPath, installerDirs, the quiet startup).

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LaunchAgentState } from "../shared/types.ts";
import { InboxError } from "./errors.ts";

/** The job's label, and its file's name. */
export const LABEL = "local.review-inbox.office";
/** The opt-in: only an office started with it offers the LaunchAgent (the founder's restart script sets it). */
export const OPT_IN = "INBOX_LAUNCHAGENT";
/** Set by the job's file, so the office knows launchd started it; main.ts takes it out of the environment before anything starts. */
export const RUN_ENV = "INBOX_LAUNCHAGENT_RUN";
/** The live office's port: an office on any other is a scratch one. */
export const LIVE_PORT = 4870;
/** The office's own settings the job's file carries, as the installing office runs with them; nothing else of its environment. */
export const OFFICE_KEYS = [
  "HERDR_BIN_PATH", "HERDR_SOCKET_PATH", "INBOX_CODEX_ACCOUNT_POLLING", "INBOX_PRESENCE_DISCOVERY", "INBOX_BROWSER_CLEANUP",
  "INBOX_STALL_WATCH", "CLAUDE_CONFIG_DIR",
] as const;

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The job's file under `home`. */
export function agentFile(home: string): string {
  return join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
}

export function jobOf(uid: number): string {
  return `gui/${uid}/${LABEL}`;
}

/** What one `launchctl` call answered: `code` is its exit status, absent when it did not exit on its own. */
export type LaunchctlResult = { ok: boolean; output: string; code?: number };
export type Launchctl = (args: readonly string[]) => Promise<LaunchctlResult>;

/** The system's launchctl. */
export const systemLaunchctl: Launchctl = (args) => new Promise((done) => {
  execFile("/bin/launchctl", [...args], { timeout: 5_000, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }, (error, stdout, stderr) => {
    const output = `${stdout ?? ""}${stderr ?? ""}`.trim();
    if (!error) return done({ ok: true, output, code: 0 });
    const code = (error as { code?: unknown }).code;
    done({ ok: false, output: output || error.message, ...(typeof code === "number" ? { code } : {}) });
  });
});

/** launchctl's exit status for a service its domain does not hold. */
const NO_SUCH_SERVICE = 113;

/** The pid of the job's run now, from `launchctl print`; null when none runs. */
export function runPid(print: string): number | null {
  const pid = /^\s*pid = (\d+)\s*$/m.exec(print)?.[1];
  return pid ? Number(pid) : null;
}

/** Whether `launchctl print-disabled gui/<uid>` lists the label as switched off (Login Items, or `launchctl disable`). */
export function switchedOff(printDisabled: string, label = LABEL): boolean {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`"${escaped}"\\s*=>\\s*(?:disabled|true)\\b`).test(printDisabled);
}

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The job's file: node running the office from this checkout, at load and again after any end but a clean exit; in the
 * logged-in session only, never a remote one's; at the priority of an app the person started (unnamed, launchd throttles
 * it and every agent's builds under it); its output appended to the data folder's office.log, as restart-office does.
 */
export function officePlist(o: { execPath: string; root: string; log: string; env: Readonly<Record<string, string>> }): string {
  return jobPlist({ label: LABEL, args: [o.execPath, join(o.root, "src", "server", "main.ts")], folder: o.root, log: o.log, env: o.env,
    keep: ["\t<dict>", "\t\t<key>SuccessfulExit</key>", "\t\t<false/>", "\t</dict>"] });
}

/** A per-user job's file: `keep` is its KeepAlive value, `more` further keys, both as lines. */
export function jobPlist(o: { label: string; args: readonly string[]; folder: string; log: string; env: Readonly<Record<string, string>>; keep: readonly string[]; more?: readonly string[] }): string {
  const env = Object.entries(o.env).sort(([a], [b]) => a.localeCompare(b));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "\t<key>Label</key>",
    `\t<string>${xml(o.label)}</string>`,
    "\t<key>ProgramArguments</key>",
    "\t<array>",
    ...o.args.map((arg) => `\t\t<string>${xml(arg)}</string>`),
    "\t</array>",
    "\t<key>WorkingDirectory</key>",
    `\t<string>${xml(o.folder)}</string>`,
    "\t<key>LimitLoadToSessionType</key>",
    "\t<string>Aqua</string>",
    "\t<key>RunAtLoad</key>",
    "\t<true/>",
    "\t<key>KeepAlive</key>",
    ...o.keep,
    ...(o.more ?? []),
    "\t<key>ProcessType</key>",
    "\t<string>Interactive</string>",
    "\t<key>StandardOutPath</key>",
    `\t<string>${xml(o.log)}</string>`,
    "\t<key>StandardErrorPath</key>",
    `\t<string>${xml(o.log)}</string>`,
    "\t<key>EnvironmentVariables</key>",
    "\t<dict>",
    ...env.flatMap(([key, value]) => [`\t\t<key>${xml(key)}</key>`, `\t\t<string>${xml(value)}</string>`]),
    "\t</dict>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** The program and arguments of a job's file as `jobPlist` writes them. */
export function plistArgs(text: string): string[] {
  const list = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1] ?? "";
  return [...list.matchAll(/<string>([\s\S]*?)<\/string>/g)]
    .map((m) => m[1]!.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
}

/**
 * A path to this node that outlives an upgrade: Homebrew keeps each version in Cellar/<formula>/<version> and removes old
 * ones, while opt/<formula> is always the current one. Taken only when it is there and is this very node now; else as it is.
 */
export function stableNode(execPath: string): string {
  const cellar = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/(.+)$/.exec(execPath);
  if (!cellar) return execPath;
  const kept = join(cellar[1]!, "opt", cellar[2]!, cellar[3]!);
  try { return realpathSync(kept) === realpathSync(execPath) ? kept : execPath; } catch { return execPath; }
}

/** What the job's file gives the office: where it is, the opt-in, launchd's mark, and the office's own settings as `env` has them. */
export function agentEnv(env: NodeJS.ProcessEnv, at: { port: number; dataDir: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of OFFICE_KEYS) if (env[key]) out[key] = env[key]!;
  return { ...out, INBOX_PORT: String(at.port), INBOX_DATA_DIR: at.dataDir, [OPT_IN]: "1", [RUN_ENV]: LABEL };
}

/** KEY=VALUE lines; blank lines, `# comments` and a leading `export` are allowed, and quotes around a value are dropped. */
export function parseEnvFile(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length > 1 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    vars[key] = value;
  }
  return vars;
}

// ---- The person's search path: launchd starts the office with /usr/bin:/bin:/usr/sbin:/sbin, where claude, git, node and gh
// from Homebrew or a version manager are not, so the person's own shell is asked once, as their terminal would build it.

/** A login shell can stall on a prompt: an ask gets this and no more. */
export const SHELL_ASK_MS = 3_000;
const PATH_MARK = "__REVIEW_INBOX_LOGIN_PATH__";
/** Quiets the usual interactive startup (an update check that asks, a multiplexer that takes over, an instant prompt); never PATH. */
const QUIET_STARTUP_ENV = { DISABLE_AUTO_UPDATE: "true", DISABLE_UPDATE_PROMPT: "true", ZSH_TMUX_AUTOSTART: "false", POWERLEVEL9K_INSTANT_PROMPT: "off" };

export type ShellMiss = "timeout" | "exit" | "unparsable";
export type ShellAnswer = { entries: string[] } | { miss: ShellMiss };

/** The search path between the last pair of marks, or nothing: a greeting or a title sequence lands outside them. */
export function parseMarkedPath(output: string): string[] | undefined {
  const parts = output.split(PATH_MARK);
  if (parts.length < 3) return undefined;
  const entries = (parts[parts.length - 2] ?? "").split(delimiter).map((e) => e.trim()).filter((e) => e.startsWith("/"));
  return entries.length > 0 ? entries : undefined;
}

/**
 * `$SHELL -ilc` (interactive: where nvm and most version managers are set up) or `-lc`, printing only the search path
 * between marks; stdin closed, so a startup file that asks reads end-of-file; in its own process group, so a timeout ends
 * whatever the startup files started. Nothing else of the shell's environment is read. Never throws.
 */
export function readShellPath(env: NodeJS.ProcessEnv, mode: "interactive" | "login", ms = SHELL_ASK_MS): Promise<ShellAnswer> {
  const shell = env.SHELL?.trim() || "/bin/zsh";
  return new Promise((done) => {
    let settled = false;
    let child: ChildProcess;
    const finish = (answer: ShellAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(answer);
    };
    try {
      child = spawn(shell, [mode === "interactive" ? "-ilc" : "-lc", `printf '%s%s%s' '${PATH_MARK}' "$PATH" '${PATH_MARK}'`], {
        env: { ...env, ...QUIET_STARTUP_ENV }, stdio: ["ignore", "pipe", "ignore"], detached: true,
      });
    } catch {
      done({ miss: "exit" });
      return;
    }
    const timer = setTimeout(() => {
      try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
      finish({ miss: "timeout" });
    }, ms);
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => { output += chunk; });
    child.on("error", () => finish({ miss: "exit" }));
    child.on("close", (code) => {
      if (code !== 0) return finish({ miss: "exit" });
      const entries = parseMarkedPath(output);
      finish(entries ? { entries } : { miss: "unparsable" });
    });
  });
}

export type ShellPath = { source: "interactive" | "login" | "process"; entries: string[]; misses: string[] };

/** The interactive shell's path, else the login shell's (asked alongside, so the fallback costs no wait), else none. */
export async function shellPath(env: NodeJS.ProcessEnv, read = readShellPath): Promise<ShellPath> {
  const interactive = read(env, "interactive");
  const login = read(env, "login");
  const first = await interactive;
  if ("entries" in first) return { source: "interactive", entries: first.entries, misses: [] };
  const second = await login;
  if ("entries" in second) return { source: "login", entries: second.entries, misses: [`interactive shell: ${first.miss}`] };
  return { source: "process", entries: [], misses: [`interactive shell: ${first.miss}`, `login shell: ${second.miss}`] };
}

/** Where installers put programs on a Mac, after the shell's path: Homebrew (Apple silicon, Intel), a hand install, MacPorts. */
export function installerDirs(home: string): string[] {
  return ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin"), "/opt/local/bin"];
}

/**
 * The search path every child gets: what the process path has that the shell's lacks (an addition made on purpose keeps its
 * precedence), the shell's path in its order, the installers' folders it lacks, then the rest. Under launchd the process path
 * is only system folders the shell's already holds, so a child sees what the person's terminal would.
 */
export function mergeSearchPath(shell: readonly string[], processPath: string | undefined, installers: readonly string[]): string {
  const processEntries = (processPath ?? "").split(delimiter).filter(Boolean);
  const fromShell = new Set(shell);
  const merged: string[] = [];
  const seen = new Set<string>();
  const add = (entry: string) => { if (!seen.has(entry)) { seen.add(entry); merged.push(entry); } };
  for (const entry of processEntries) if (!fromShell.has(entry)) add(entry);
  for (const entry of shell) add(entry);
  for (const entry of installers) add(entry);
  for (const entry of processEntries) add(entry);
  return merged.join(delimiter);
}

/**
 * An office launchd started: office.env fills the settings the job's file does not name (restart-office's order: the
 * environment over office.env), and PATH becomes the person's own, both before anything starts. Returns the log line.
 */
export async function atLogin(env: NodeJS.ProcessEnv, dataDir: string, read = shellPath): Promise<string> {
  const file = join(dataDir, "office.env");
  const kept = existsSync(file) ? parseEnvFile(readFileSync(file, "utf8")) : {};
  let filled = 0;
  for (const [key, value] of Object.entries(kept)) if (env[key] === undefined) { env[key] = value; filled++; }
  const found = await read(env);
  env.PATH = mergeSearchPath(found.entries, env.PATH, installerDirs(env.HOME?.trim() || homedir()));
  const why = found.misses.length ? ` (${found.misses.join("; ")})` : "";
  return `office: started by its LaunchAgent; children search the ${found.source} path, ${found.entries.length} entries${why}; ${filled} settings from office.env`;
}

/**
 * main.ts, before anything starts: whether launchd started this office. Its mark leaves the environment, so no child inherits
 * it, and such an office takes office.env and the person's search path first (`atLogin`).
 */
export async function fromLaunchAgent(env: NodeJS.ProcessEnv, dataDir: string, log: (line: string) => void = console.log, read = shellPath): Promise<boolean> {
  const started = env[RUN_ENV] === LABEL;
  delete env[RUN_ENV];
  if (started) log(await atLogin(env, dataDir, read));
  return started;
}

// ---- The founder's install and removal, from Settings.

function canonical(path: string): string {
  const absolute = resolve(path);
  try { return realpathSync(absolute); } catch { return absolute; }
}

export interface LaunchAgentOptions {
  /** The office's data folder and port. */
  dataDir: string;
  port: number;
  /** Whether launchd started this office (main.ts read RUN_ENV). */
  startedByAgent?: boolean;
  env?: NodeJS.ProcessEnv;
  /** HOME, under which the file goes, and the account's own home, which it must be. */
  home?: string;
  accountHome?: string;
  uid?: number;
  pid?: number;
  platform?: string;
  root?: string;
  execPath?: string;
  launchctl?: Launchctl;
  /** What the office keeps the Mac awake on now, or null while it does not (Awake). */
  awake?: () => Power | null;
}

export class LaunchAgent {
  private readonly o: Required<Omit<LaunchAgentOptions, "awake">> & { awake: () => Power | null };

  constructor(options: LaunchAgentOptions) {
    this.o = {
      startedByAgent: false, env: process.env, home: homedir(), accountHome: userInfo().homedir, uid: userInfo().uid,
      pid: process.pid, platform: process.platform, root: ROOT, execPath: process.execPath, launchctl: systemLaunchctl,
      awake: () => null, ...options,
    };
  }

  get file(): string {
    return agentFile(this.o.home);
  }

  /** Why this office does not offer it, or null for the live office. Removing is refused alike: a scratch office never touches the live job. */
  refusal(): string | null {
    const o = this.o;
    if (o.platform !== "darwin") return "the office starts at login only on macOS";
    if (!["1", "true"].includes(String(o.env[OPT_IN] ?? "").trim().toLowerCase())) return `this office was not started with ${OPT_IN}=1, which the founder's restart script sets`;
    if (canonical(o.home) !== canonical(o.accountHome)) return "this office runs with another HOME than the account's own";
    if (canonical(o.dataDir) !== canonical(join(o.accountHome, ".review-inbox"))) return "this office's data folder is not the live one, ~/.review-inbox";
    if (o.port !== LIVE_PORT) return `this office does not listen on the live port, ${LIVE_PORT}`;
    return null;
  }

  async state(): Promise<LaunchAgentState> {
    const o = this.o;
    const refused = this.refusal();
    const installed = existsSync(this.file);
    const base: LaunchAgentState = {
      mac: o.platform === "darwin", offered: refused === null, ...(refused ? { refused } : {}), file: this.file, installed,
      loaded: false, runsThis: false, switchedOff: false, awake: o.awake(),
    };
    if (installed && !refused) {
      const node = plistArgs(readFileSync(this.file, "utf8"))[0];
      const now = stableNode(o.execPath);
      if (node && node !== now && !existsSync(node)) base.older = `the installed file names a node that is gone (${node}), so it cannot start the office`;
      else if (node && node !== now && stableNode(node) !== node) base.older = `the installed file names one version of node (${node}), which a Homebrew upgrade can remove, and then the office does not start at login`;
    }
    // launchd is asked only by the live office, and only once there is something of it to ask about.
    if (refused || !(installed || o.startedByAgent)) return base;
    const job = await o.launchctl(["print", jobOf(o.uid)]);
    const loaded = job.ok;
    const off = !loaded && installed ? switchedOff((await o.launchctl(["print-disabled", `gui/${o.uid}`])).output) : false;
    return { ...base, loaded, runsThis: loaded && runPid(job.output) === o.pid, switchedOff: off };
  }

  /** Writes the job's file and loads nothing: launchd reads it at the next login, and restart-office hands the office to it. */
  async install(): Promise<LaunchAgentState> {
    const refused = this.refusal();
    if (refused) throw new InboxError(409, `not installed: ${refused}`);
    const o = this.o;
    const text = officePlist({ execPath: stableNode(o.execPath), root: o.root, log: join(o.dataDir, "office.log"), env: agentEnv(o.env, { port: o.port, dataDir: o.dataDir }) });
    mkdirSync(dirname(this.file), { recursive: true });
    const aside = `${this.file}.${o.pid}.tmp`;
    writeFileSync(aside, text, { mode: 0o600 });
    renameSync(aside, this.file);
    return this.state();
  }

  /**
   * Deletes the job's file, so no login starts the office. A job loaded with no run of this office's is let go; the one that
   * runs this office stays loaded, since letting it go would stop the office answering, until the office restarts.
   */
  async remove(): Promise<LaunchAgentState> {
    const refused = this.refusal();
    if (refused) throw new InboxError(409, `not removed: ${refused}`);
    const o = this.o;
    rmSync(this.file, { force: true });
    const job = await o.launchctl(["print", jobOf(o.uid)]);
    if (job.ok && runPid(job.output) !== o.pid) {
      const out = await o.launchctl(["bootout", jobOf(o.uid)]);
      if (!out.ok && (await o.launchctl(["print", jobOf(o.uid)])).code !== NO_SUCH_SERVICE) {
        throw new InboxError(502, `the file is gone, but launchd would not let the job go: ${out.output}`);
      }
    }
    return this.state();
  }
}

// ---- Keeping the Mac awake while an agent works (an office launchd runs only).

export type Power = "mains" | "battery";

export interface AwakeOptions {
  /** Starts the assertion: `caffeinate <flags> -w <office pid>`, which also ends with the office. */
  start?: (flags: string[]) => ChildProcess;
  /** What the Mac runs on; null when it does not say. */
  power?: () => Promise<Power | null>;
  /** How long nobody works before it is let go, so a pause between turns does not flap it. */
  idleMs?: number;
  /** How often the power is looked at again while it is held, and a gap in time looked for. */
  everyMs?: number;
  now?: () => number;
  /** Where each night's record goes; none is kept without it. */
  log?: string;
}

/** A look this much later than it was due means the Mac slept in between. */
const SLEPT_MS = 60_000;
/** What the record says of a lock held for a reset alone. */
const WAITS = ", for a usage limit that resets soon: nobody works";
/** Lines of the record kept when an office starts: many nights of them. */
const KEPT_LINES = 1_000;

/** Whether anybody works now. One that stopped at a usage limit, asks something or is free does not, and the Mac may sleep. */
export const anyWorking = (live: readonly { status: string }[]): boolean => live.some((agent) => agent.status === "working");

/** `pmset -g ps` names the source on its first line; it takes a few milliseconds and needs no rights. */
export const powerIn = (output: string): Power | null => (/'AC Power'/.test(output) ? "mains" : /'(Battery|UPS) Power'/.test(output) ? "battery" : null);
const powerNow = (): Promise<Power | null> => new Promise((resolve) => {
  execFile("/usr/bin/pmset", ["-g", "ps"], { timeout: 5_000 }, (err, stdout) => resolve(err ? null : powerIn(stdout)));
});

/**
 * Whether the Mac is fully awake, by `pmset -g systemstate` (milliseconds, no rights): a short background wake (dark wake) has
 * the CPU and network but no "Graphics". Null when it does not say.
 */
export const fullWakeIn = (output: string): boolean | null => {
  const can = /System Capabilities are:([^\n]*)/.exec(output)?.[1];
  return can === undefined ? null : /\bGraphics\b/.test(can);
};
export const fullWakeNow = (): Promise<boolean | null> => new Promise((resolve) => {
  execFile("/usr/bin/pmset", ["-g", "systemstate"], { timeout: 5_000 }, (err, stdout) => resolve(err ? null : fullWakeIn(stdout)));
});
/** A lock held this long with no sleep in between has the Mac awake, whatever its screen: longer than a background wake lasts (3 minutes at most). */
export const HELD_AWAKE_MS = 4 * 60_000;

/**
 * Keeps the Mac awake while any agent works, and, on mains only, while one waits for a usage limit that resets soon
 * (limit-resume.ts resetsSoon); lets it go once neither has been so for `idleMs`. On mains with `-i -s`: `-i` alone
 * (no idle sleep) has no effect on a Mac in a dark wake (IOPMLib.h), so one that fell asleep while everybody waited and woke
 * for a minute slept again under it. On battery, or when the Mac does not say, `-i` alone. Never `-d` or `-u`: the screen
 * goes dark as it always does. Only a child it started is ever signalled. What it did, and each gap in time that means the
 * Mac slept, goes to a small record a person can read.
 */
export class Awake {
  private held: { child: ChildProcess; on: Power; flags: string } | null = null;
  /** Since when it is held with no sleep in between. */
  private heldFrom = 0;
  private wanted = false;
  /** Nobody works: it is wanted only for a reset that is near, so only on mains. */
  private onlyWaits = false;
  private looking = false;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private last = 0;
  private readonly o: Required<Omit<AwakeOptions, "log">> & { log: string | null };

  constructor(options: AwakeOptions = {}) {
    this.o = {
      start: (flags) => spawn("/usr/bin/caffeinate", [...flags, "-w", String(process.pid)], { stdio: "ignore" }),
      power: powerNow, idleMs: 60_000, everyMs: 30_000, now: () => Date.now(), ...options, log: options.log ?? null,
    };
  }

  /** What it is held on now, or null while it is not. */
  holding(): Power | null {
    return this.held?.on ?? null;
  }

  /** How long it has been held with the Mac awake all the while; 0 while it is not. */
  heldMs(): number {
    this.gap();
    return this.held ? this.o.now() - this.heldFrom : 0;
  }

  /** The office has started: from here the time is watched, also while nobody works. */
  begin(): void {
    if (this.timer) return;
    if (this.o.log) {
      try {
        const lines = readFileSync(this.o.log, "utf8").split("\n");
        if (lines.length > KEPT_LINES) writeFileSync(this.o.log, lines.slice(-KEPT_LINES).join("\n"));
      } catch { /* the first night has none */ }
    }
    this.last = this.o.now();
    this.note("office started");
    this.timer = setInterval(() => this.look(), this.o.everyMs);
    this.timer.unref?.();
  }

  /** `waits`: someone stands on a usage limit that resets soon. */
  update(working: boolean, waits = false): void {
    if (working || waits) {
      if (this.idle) { clearTimeout(this.idle); this.idle = null; }
      this.wanted = true;
      const turned = this.held && this.onlyWaits === working;
      this.onlyWaits = !working;
      // The record says what it is held for, also when that changes under one lock.
      if (turned) this.note(`lock kept${working ? ": an agent works" : WAITS}`);
      if (!this.held) void this.hold();
      return;
    }
    if (!this.wanted || this.idle) return;
    this.idle = setTimeout(() => { this.idle = null; this.letGo("nobody works"); }, this.o.idleMs);
    this.idle.unref?.();
  }

  stop(): void {
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    this.letGo("the office stops");
    if (this.timer) { clearInterval(this.timer); this.timer = null; this.note("office stopped"); }
  }

  /** Every `everyMs`: whether the Mac slept since the last look, and whether what is held fits the power it runs on now. */
  private look(): void {
    this.gap();
    if (this.wanted) void this.hold();
  }

  /** Also asked before the lock changes hands, so a gap is told with what was held during it, not what was taken after waking. */
  private gap(): void {
    if (!this.timer) return;
    const at = this.o.now();
    const from = this.last;
    this.last = at;
    if (at - from >= this.o.everyMs + SLEPT_MS) {
      this.heldFrom = at;
      this.note(`GAP ${clock(from).slice(11)} to ${clock(at).slice(11)} (${Math.round((at - from) / 60_000)} min): the Mac slept, ${this.held ? `though the lock was held (${this.held.flags})` : "no lock held"}`);
    }
  }

  private async hold(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    const power = await this.o.power().catch(() => null).finally(() => { this.looking = false; });
    // One look that says nothing changes nothing that is held.
    const on = power ?? this.held?.on ?? "battery";
    if (!this.wanted) return;
    // Waiting alone holds nothing on battery: what was held for it, or for work now over, goes.
    if (this.onlyWaits && on !== "mains") {
      if (this.held) this.letGo("on battery, and nobody works");
      this.wanted = true; // Still: back on mains, it is held again.
      return;
    }
    if (this.held?.on === on) return;
    this.gap();
    const flags = on === "mains" ? ["-i", "-s"] : ["-i"];
    const before = this.held?.child;
    if (!before) this.heldFrom = this.o.now();
    const child = this.o.start(flags);
    const held = { child, on, flags: flags.join(" ") };
    this.held = held;
    const ended = (): void => {
      if (this.held !== held) return;
      this.gap();
      this.held = null;
      this.note("lock ended by itself");
    };
    child.once("exit", ended);
    child.once("error", ended);
    this.note(`lock taken: ${held.flags}, on ${power ?? "a power source it could not read"}${this.onlyWaits ? WAITS : ""}`);
    // The new one holds before the old one goes, so nothing is let through in between.
    if (before) end(before);
  }

  private letGo(why: string): void {
    this.gap();
    this.wanted = false;
    const held = this.held;
    this.held = null;
    if (!held) return;
    this.note(`lock let go: ${why}`);
    end(held.child);
  }

  private note(what: string): void {
    if (!this.o.log) return;
    try { appendFileSync(this.o.log, `${clock(this.o.now())}  ${what}\n`); } catch { /* the record is a help: a full disk stops nothing */ }
  }
}

function end(child: ChildProcess): void {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
}

/** This Mac's own time, as a person reads it: 2026-12-23 23:10:05. */
function clock(at: number): string {
  const d = new Date(at);
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
