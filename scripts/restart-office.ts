// Restarts the office from this checkout in one command: `npm run restart-office [-- --build]`.
// Stops whatever office listens on INBOX_PORT (only if it is `node src/server/main.ts`), starts a
// new one detached with its output appended to office.log in the data directory, and waits until
// it answers. herdr's settings come from the environment, else office.env in the data directory,
// else the running office's own environment. It never stops herdr itself.
// With the office's LaunchAgent installed (src/server/launchagent.ts, from Settings), launchd runs
// the new office instead, from the agent's file: its job is let go and loaded again, which restarts
// it. With the agent removed while it still ran the office, its job is let go first. Sessions keep
// running either way: their keepers are their own process groups.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILT_FROM } from "./lib/land/live.ts";
import { asTheOffice, dataDir } from "../src/server/datadir.ts";
import { CLAUDE_ENV_KEEP } from "../src/server/sdk/claude-env.ts";
import { agentFile, jobOf, LIVE_PORT, OFFICE_KEYS, OPT_IN, parseEnvFile, RUN_ENV, runPid, systemLaunchctl, type Launchctl } from "../src/server/launchagent.ts";

export { parseEnvFile };

// This full-office operations script preserves the founder's existing integrations. Ordinary
// `npm start` opts into none of these. Environment/office.env can override each independently.
export const FOUNDER_INTEGRATIONS = {
  INBOX_CODEX_ACCOUNT_POLLING: "1",
  INBOX_PRESENCE_DISCOVERY: "1",
  INBOX_BROWSER_CLEANUP: "1",
  // Offers the LaunchAgent in Settings; installing it stays the founder's click.
  INBOX_LAUNCHAGENT: "1",
} as const;

export const HERDR_KEYS = ["HERDR_BIN_PATH", "HERDR_SOCKET_PATH"] as const;
type HerdrKey = (typeof HERDR_KEYS)[number];
export type Settings = Record<HerdrKey, string>;

/**
 * What a restart does with launchd: `installed` is the LaunchAgent's file, `loaded` whether launchd holds its job and
 * `jobPid` the pid of the job's run. A listener that is not the job's run is stopped by its pid; the job is let go, which
 * stops its run; launchd starts the office when it loads the file (`bootstrap`), else it is spawned as before.
 */
export function restartPlan(s: { installed: boolean; loaded: boolean; listener: number | null; jobPid: number | null }): { stopListener: boolean; bootout: boolean; bootstrap: boolean } {
  return {
    stopListener: s.listener !== null && !(s.loaded && s.listener === s.jobPid),
    bootout: s.loaded,
    bootstrap: s.installed,
  };
}

/** The variables `ps eww` shows after a process's command, for the keys asked for. */
export function envFromPs(line: string, keys: readonly string[]): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const key of keys) {
    const match = line.match(new RegExp(`(?:^|\\s)${key}=(\\S+)`));
    if (match) vars[key] = match[1]!;
  }
  return vars;
}

/**
 * Each herdr setting from the first place that has it: this environment, office.env, then the
 * running office. What none of them has is named in `missing`.
 */
export function chooseSettings(sources: { env: Record<string, string | undefined>; file: Record<string, string>; running: Record<string, string> }): { settings: Partial<Settings>; missing: HerdrKey[] } {
  const settings: Partial<Settings> = {};
  const missing: HerdrKey[] = [];
  for (const key of HERDR_KEYS) {
    const value = sources.env[key] || sources.file[key] || sources.running[key];
    if (value) settings[key] = value;
    else missing.push(key);
  }
  return { settings, missing };
}

/**
 * The environment of an office started here rather than by launchd: what any program needs, the office's own settings, and
 * office.env. Nothing else of the shell it was typed in: an agent's shell names its session, its pane and a token of its
 * harness, which would then be the office's and reach the programs it starts (herdr, git, a lane's attach command).
 */
export function officeEnv(env: Record<string, string | undefined>, file: Record<string, string>, settings: Partial<Settings>): Record<string, string> {
  const own: Record<string, string> = {};
  for (const key of [...CLAUDE_ENV_KEEP, ...OFFICE_KEYS, OPT_IN, "INBOX_PORT", "INBOX_DATA_DIR"]) if (env[key] !== undefined) own[key] = env[key];
  return { ...FOUNDER_INTEGRATIONS, ...file, ...own, ...settings };
}

/** Whether a process's command line is the office: node running src/server/main.ts (relative or absolute). */
export function isOffice(command: string): boolean {
  const [program, ...args] = command.trim().split(/\s+/);
  if (!program || !/^node(\d+)?$/.test(basename(program))) return false;
  const script = args.find((a) => !a.startsWith("-"));
  return script === "src/server/main.ts" || !!script?.endsWith("/src/server/main.ts");
}

const run = (cmd: string, args: string[]) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};
export const listener = (port: number) => Number(run("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"]).split("\n")[0]) || null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Longer than the stop, the start and the wait for an answer take at most together. */
const AWAKE_S = 60;
/** How the Mac's programs are read and its keep-awake is started; a test gives its own. */
export interface AwakeDeps {
  /** Every process's command line; null when it cannot be read. */
  commands(): string | null;
  /** Starts caffeinate with these arguments. It ends by itself, also after this script. */
  start(args: string[]): void;
}
const systemAwake: AwakeDeps = {
  commands: () => {
    try { return execFileSync("ps", ["-axww", "-o", "command="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000, maxBuffer: 64 * 1024 * 1024 }); }
    catch { return null; }
  },
  start: (args) => {
    const child = spawn("/usr/bin/caffeinate", args, { detached: true, stdio: "ignore" });
    child.on("error", () => {}); // The restart goes on without it.
    child.unref();
  },
};

/**
 * Runs `stop`, which ends the live office with pid `office`, with the Mac kept awake over the restart. The office's own
 * keep-awake (launchagent.ts Awake) ends with it, and the next office takes one only seconds later: an idle Mac slept in
 * between for 6 minutes (2026-12-31). So what the old office held is held on for a minute, from before it stops; an office
 * that held nothing leaves the Mac as it was. Never a reason for a restart to fail.
 */
export async function stopKeptAwake(office: number | null, stop: () => Promise<void>, deps: AwakeDeps = systemAwake): Promise<void> {
  if (office !== null) {
    try {
      const commands = deps.commands();
      const held = commands?.match(new RegExp(`^(?:\\S*/)?caffeinate ((?:-[is] )+)-w ${office}$`, "m"))?.[1];
      // Not readable: held for the minute anyway, which harms nothing.
      if (held || commands === null) deps.start([...(held ?? "-i -s").trim().split(" "), "-t", String(AWAKE_S)]);
    } catch { /* the restart goes on without it */ }
  }
  await stop();
}

async function until(ok: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await ok()) return true;
  return false;
}

export const answers = async (port: number) => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/api/world`)).status === 200;
  } catch {
    return false;
  }
};

/** The checkout's commit and whether its files are that commit's; null outside git. */
export function checkoutAt(root: string): { sha: string; clean: boolean } | null {
  const sha = run("git", ["-C", root, "rev-parse", "HEAD"]);
  if (!sha) return null;
  const status = spawnSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" });
  return { sha, clean: status.status === 0 && !status.stdout.trim() };
}

/** Says in dist which commit its pages were built from; `clean` false when the files were not that commit's all through. */
export function recordBuild(root: string, before: ReturnType<typeof checkoutAt>): void {
  const after = checkoutAt(root);
  if (before && after) writeFileSync(join(root, "dist", BUILT_FROM), `${JSON.stringify({ sha: after.sha, clean: before.clean && after.clean && before.sha === after.sha })}\n`);
}

/**
 * launchd's side of a restart: whether its job is loaded and which pid runs it. Only for the live office (its port and data
 * folder, as the agent's file names them) on macOS, and only once there is a job to ask about.
 */
async function agentNow(launchctl: Launchctl, live: boolean, listenerEnv: Record<string, string>): Promise<{ installed: boolean; loaded: boolean; jobPid: number | null; job: string; file: string }> {
  const file = agentFile(userInfo().homedir);
  const job = jobOf(userInfo().uid);
  const installed = live && process.platform === "darwin" && existsSync(file);
  // Never installed and not running the office now, or not the live office: launchd is not asked at all.
  if (!installed && !(live && listenerEnv[RUN_ENV])) return { installed, loaded: false, jobPid: null, job, file };
  const print = await launchctl(["print", job]);
  return { installed, loaded: print.ok, jobPid: print.ok ? runPid(print.output) : null, job, file };
}

async function main(launchctl: Launchctl = systemLaunchctl): Promise<string> {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const port = Number(process.env.INBOX_PORT ?? 4870);
  asTheOffice();
  const dir = dataDir();
  const envFile = join(dir, "office.env");
  const logFile = join(dir, "office.log");
  const file = existsSync(envFile) ? parseEnvFile(readFileSync(envFile, "utf8")) : {};

  const pid = listener(port);
  if (pid) {
    const command = run("ps", ["-o", "command=", "-p", String(pid)]);
    if (!isOffice(command)) throw new Error(`Port ${port} is held by something else (pid ${pid}: ${command || "unknown"}); not stopping it.`);
  }
  const runningLine = pid ? run("ps", ["eww", "-o", "command=", "-p", String(pid)]) : "";
  const running = envFromPs(runningLine, HERDR_KEYS);
  const live = port === LIVE_PORT && resolve(dir) === resolve(join(userInfo().homedir, ".review-inbox"));
  const agent = await agentNow(launchctl, live, envFromPs(runningLine, [RUN_ENV]));
  const plan = restartPlan({ installed: agent.installed, loaded: agent.loaded, listener: pid, jobPid: agent.jobPid });
  const { settings, missing } = chooseSettings({ env: process.env, file, running });
  if (!plan.bootstrap && missing.length) throw new Error(`Not restarting: ${missing.join(" and ")} not set. Put ${missing.map((k) => `${k}=…`).join(" and ")} in ${envFile}.`);

  mkdirSync(dir, { recursive: true });
  const log = openSync(logFile, "a");
  if (process.argv.includes("--build")) {
    const before = checkoutAt(root);
    const built = spawnSync(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "build"], { cwd: root, stdio: ["ignore", log, log] });
    if (built.status !== 0) throw new Error(`The build failed; the office was left running. See ${logFile}.`);
    recordBuild(root, before);
  }

  await stopKeptAwake(live ? pid : null, async () => {
    if (plan.stopListener && pid) {
      process.kill(pid, "SIGTERM");
      if (!(await until(() => listener(port) === null, 5000))) {
        process.kill(pid, "SIGKILL");
        if (!(await until(() => listener(port) === null, 3000))) throw new Error(`The office on ${port} (pid ${pid}) would not stop.`);
      }
    }
    if (plan.bootout) {
      // launchd stops the job's run (SIGTERM, then SIGKILL after its 20 s) and lets the label go; it is asked until it has.
      await launchctl(["bootout", agent.job]);
      if (!(await until(async () => !(await launchctl(["print", agent.job])).ok && listener(port) === null, 30_000))) {
        throw new Error(`launchd did not let ${agent.job} go within 30 s; see launchctl print ${agent.job}.`);
      }
    }
  });

  let refused = "";
  if (plan.bootstrap) {
    const loaded = await launchctl(["bootstrap", `gui/${userInfo().uid}`, agent.file]);
    if (loaded.ok) {
      if (!(await until(() => answers(port), 15_000))) throw new Error(`The office its LaunchAgent started did not answer on ${port} within 15 s. See ${logFile} and launchctl print ${agent.job}.`);
      const now = await launchctl(["print", agent.job]);
      return `Office ${pid ? "restarted" : "started"} on ${port} by its LaunchAgent (pid ${runPid(now.output) ?? "unknown"})`;
    }
    // Switched off in Login Items, or refused: the office starts without it, as before it was installed.
    refused = loaded.output || "no reason given";
    if (missing.length) throw new Error(`launchd refused the LaunchAgent (${refused}), and the office cannot start without it: ${missing.join(" and ")} not set. Put ${missing.map((k) => `${k}=…`).join(" and ")} in ${envFile}.`);
  }

  const child = spawn(process.execPath, ["src/server/main.ts"], { cwd: root, env: officeEnv(process.env, file, settings), detached: true, stdio: ["ignore", log, log] });
  let exited: number | null | undefined;
  child.on("exit", (code) => (exited = code));
  const up = await until(async () => exited !== undefined || (await answers(port)), 15_000);
  child.unref();
  if (exited !== undefined) throw new Error(`The office stopped straight away (exit ${exited}). See ${logFile}.`);
  if (!up) throw new Error(`The office (pid ${child.pid}) did not answer on ${port} within 15 s. See ${logFile}.`);
  const without = refused ? ` without its LaunchAgent, which launchd refused (${refused})` : "";
  return `Office ${pid ? "restarted" : "started"} on ${port}${without} (pid ${child.pid})`;
}

if (import.meta.main) {
  main().then(
    (line) => (console.log(line), process.exit(0)),
    (e: Error) => (console.error(e.message), process.exit(1)),
  );
}
