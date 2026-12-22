// A project's own server, run by the Mac (macOS; the founder's decision, 22 Dec 2026): a second kind of LaunchAgent beside the
// office's, one per project that declares `mainServer` in its orchestrator.json. The founder installs and removes it from
// Settings; a lead can ask for its project's status and restart. launchd runs it (projectserver-run.ts) whether the office
// does or not, and an office restart never reaches it. What was installed is what runs: a later change of the declaration
// does nothing until the founder installs again, and is shown until then. Only launchctl, on this one job's label, starts or
// stops it; nothing is stopped by name, port or pid. As with the office's own job, only the live office offers it.
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { MainServer, ProjectServerState, WorldAgent } from "../shared/types.ts";
import { InboxError } from "./errors.ts";
import { jobPlist, LIVE_PORT, plistArgs, runPid, stableNode, switchedOff, systemLaunchctl, type Launchctl } from "./launchagent.ts";
import { portHolders, said, type Listener } from "./portholder.ts";
import { checkoutOf } from "./worktrees.ts";

const PREFIX = "local.review-inbox.server.";
const RUNNER = fileURLToPath(new URL("./projectserver-run.ts", import.meta.url));
/** The least time between two starts, so a server that cannot start does not spin. */
const THROTTLE_SECONDS = 30;
/** How long launchd waits after its SIGTERM before it kills: a little over the runner's own STOP_MS. */
const EXIT_SECONDS = 25;
const LOG_LINES = 12;

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The name, once it is safe as a file's name. orchestrator.json's reader is stricter already; no path here relies on that. */
function plainName(project: string): string {
  if (!PLAIN_NAME.test(project)) throw new InboxError(400, `a project's server needs a project name of letters, digits, dots, dashes and underscores that starts with a letter or digit: ${JSON.stringify(project)}`);
  return project;
}
export const serverLabel = (project: string): string => `${PREFIX}${plainName(project)}`;

/** The job's file: the runner with what the project declared, at login and again after any end, exit 0 too (a stopped server may say 0). */
export function serverPlist(o: { project: string; server: MainServer; execPath: string; runner: string; log: string }): string {
  const { folder, command, port, env } = o.server;
  return jobPlist({
    label: serverLabel(o.project), folder, log: o.log, env: {}, keep: ["\t<true/>"],
    args: [o.execPath, o.runner, `--folder=${folder}`, `--command=${command}`, `--port=${port}`, `--env=${env}`, `--log=${o.log}`],
    more: ["\t<key>ThrottleInterval</key>", `\t<integer>${THROTTLE_SECONDS}</integer>`, "\t<key>ExitTimeOut</key>", `\t<integer>${EXIT_SECONDS}</integer>`],
  });
}

/** What an installed file runs, read back from it; null for a file this did not write. */
export function installedServer(text: string): (MainServer & { node: string; runner: string }) | null {
  const [node, runner, ...rest] = plistArgs(text);
  const value = (key: string) => rest.find((arg) => arg.startsWith(`--${key}=`))?.slice(key.length + 3);
  const [folder, command, port, env] = [value("folder"), value("command"), Number(value("port")), value("env")];
  return node && runner && folder && command && port && env ? { node, runner, folder, command, port, env } : null;
}

/** The end of a file, as lines; none when it is not there. */
function lastLines(file: string): string[] {
  let fd: number;
  try { fd = openSync(file, "r"); } catch { return []; }
  try {
    const { size } = fstatSync(fd);
    const bytes = Buffer.alloc(Math.min(size, 16_384));
    readSync(fd, bytes, 0, bytes.length, size - bytes.length);
    // Colours and other terminal codes mean nothing in Settings.
    return bytes.toString("utf8").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).filter((line) => line.trim()).slice(-LOG_LINES).map((line) => line.slice(0, 400));
  } finally { closeSync(fd); }
}

export interface ServerProject { project: string; root: string; server: MainServer }
export interface ProjectServersOptions {
  dataDir: string;
  /** Why this office offers none, or null: the office's own LaunchAgent's answer (LaunchAgent.refusal). */
  refusal: () => string | null;
  /** The projects that declare one now. */
  projects: () => ServerProject[];
  home?: string;
  uid?: number;
  execPath?: string;
  runner?: string;
  launchctl?: Launchctl;
  holders?: (port: number) => Promise<Listener[] | null>;
  /** The main checkout of the repository a folder is in. */
  rootOf?: (folder: string) => string | null;
  /** How often launchd is asked while something is waited for, and how long an answer waits for a quick end. */
  pollMs?: number;
  answerMs?: number;
}

type Action = "install" | "remove" | "restart";

export class ProjectServers {
  private readonly o: Required<ProjectServersOptions>;
  /** One thing at a time per project; asked meanwhile, another is refused, never raced. */
  private readonly busy = new Map<string, Action>();
  private readonly errors = new Map<string, string>();

  constructor(options: ProjectServersOptions) {
    this.o = {
      home: homedir(), uid: userInfo().uid, execPath: process.execPath, runner: RUNNER, launchctl: systemLaunchctl,
      holders: portHolders, rootOf: (folder) => checkoutOf(folder)?.repoRoot ?? null, pollMs: 250, answerMs: 2_000, ...options,
    };
  }

  private file(project: string): string { return join(this.o.home, "Library", "LaunchAgents", `${serverLabel(project)}.plist`); }
  private log(project: string): string { return join(this.o.dataDir, "servers", `${plainName(project)}.log`); }
  private job(project: string): string { return `gui/${this.o.uid}/${serverLabel(project)}`; }
  private plist(p: ServerProject): string {
    return serverPlist({ project: p.project, server: p.server, execPath: stableNode(this.o.execPath), runner: this.o.runner, log: this.log(p.project) });
  }
  private installed(project: string) {
    try { return installedServer(readFileSync(this.file(project), "utf8")); } catch { return null; }
  }

  /** Every project that declares a server or has one installed, by name. */
  async list(): Promise<ProjectServerState[]> {
    const names = new Set(this.o.projects().map((p) => p.project));
    const folder = join(this.o.home, "Library", "LaunchAgents");
    if (existsSync(folder)) for (const file of readdirSync(folder)) {
      const name = file.startsWith(PREFIX) && file.endsWith(".plist") ? file.slice(PREFIX.length, -".plist".length) : "";
      if (PLAIN_NAME.test(name)) names.add(name); // Any other file is not one the office wrote.
    }
    return Promise.all([...names].sort().map((name) => this.state(name)));
  }

  async state(project: string): Promise<ProjectServerState> {
    const o = this.o;
    const declared = o.projects().find((p) => p.project === project) ?? null;
    const was = this.installed(project);
    const there = existsSync(this.file(project));
    if (!declared && !there) throw new InboxError(404, `${project} declares no mainServer in its orchestrator.json, and none is installed`);
    const refused = o.refusal();
    const busy = this.busy.get(project);
    const error = this.errors.get(project);
    const base: ProjectServerState = {
      project, root: declared?.root ?? null, ...(refused ? { refused } : {}), declared: declared?.server ?? null, plist: declared && this.plist(declared),
      installed: was && { folder: was.folder, command: was.command, port: was.port, env: was.env }, file: this.file(project),
      differs: declared && was ? this.differs(declared, was) : [], status: "off", ...(busy ? { busy } : {}), ...(error ? { error } : {}),
      logFile: this.log(project), log: there ? lastLines(this.log(project)) : [],
    };
    // launchd is asked only by the live office, as for the office's own job.
    if (refused) return base;
    const port = was?.port ?? declared?.server.port;
    const [job, seen] = await Promise.all([there ? o.launchctl(["print", this.job(project)]) : null, port ? o.holders(port) : []]);
    const holders = seen ?? [];
    const pid = job?.ok ? runPid(job.output) : null;
    const other = holders.find((h) => !pid || h.group !== pid);
    const held = other ? { heldBy: { pid: other.pid, command: other.command, folder: other.folder } } : {};
    if (!there) return { ...base, ...held };
    if (!job!.ok) {
      const off = switchedOff((await o.launchctl(["print-disabled", `gui/${o.uid}`])).output, serverLabel(project));
      return { ...base, ...held, status: "stopped", why: off ? "It is switched off in Login Items, so it starts nothing. Switch it on there, then restart it here." : "launchd does not hold it now. It starts at the next login, or when you restart it." };
    }
    if (pid && holders.some((h) => h.group === pid)) return { ...base, status: "running" };
    if (other) return { ...base, ...held, status: "failing", why: `Port ${port} is taken by ${said(other)}. It tries again every ${THROTTLE_SECONDS} seconds and stops nothing.` };
    if (!seen && pid) return { ...base, status: "starting", why: `It has been started. The Mac was too busy to say whether it answers on port ${port}.` };
    const code = Number(/^\s*last exit code = (\d+)/m.exec(job!.output)?.[1] ?? 0);
    const killed = /^\s*last terminating signal = (.+)$/m.exec(job!.output)?.[1];
    if (code || killed) return { ...base, status: "failing", why: `It ended ${killed ? `by a signal (${killed})` : `with exit code ${code}`}${seen ? ` and nothing answers on port ${port}` : ""}. It tries again every ${THROTTLE_SECONDS} seconds.` };
    return { ...base, status: "starting", why: `It has been started, and nothing answers on port ${port} yet. That can take a moment.` };
  }

  /** `inbox server`: the server of the repository the caller works in, and no other; anyone on a team may ask, its lead may restart. */
  async asked(actor: Pick<WorldAgent, "cwd" | "role" | "teamId">, action: "status" | "restart"): Promise<ProjectServerState> {
    if (action === "restart" && (actor.role !== "lead" || !actor.teamId)) throw new InboxError(403, "a team's lead restarts its project's server: ask yours");
    const root = actor.cwd ? this.o.rootOf(actor.cwd) : null;
    const own = this.o.projects().find((p) => p.root === root);
    if (!own) throw new InboxError(404, "the repository you work in declares no mainServer in its orchestrator.json");
    return action === "restart" ? this.restart(own.project) : this.state(own.project);
  }

  private differs(declared: ServerProject, was: NonNullable<ReturnType<typeof installedServer>>): string[] {
    const now = declared.server;
    const out = (["folder", "command", "port", "env"] as const).filter((key) => now[key] !== was[key])
      .map((key) => `${{ folder: "folder", command: "command", port: "port", env: "port variable" }[key]}: ${was[key]} is installed, ${now[key]} is declared now`);
    if (was.node !== stableNode(this.o.execPath) || was.runner !== this.o.runner) out.push("it starts through an older path of the office's own node or files");
    return out;
  }

  /** Writes the declared server's file and starts it. What is installed already is stopped first; any other program on the port is named, and nothing is written. */
  async install(project: string): Promise<ProjectServerState> {
    return this.run(project, "install", async () => {
      const declared = this.o.projects().find((p) => p.project === project);
      if (!declared) throw new InboxError(404, `${project} declares no mainServer in its orchestrator.json`);
      const { folder, port } = declared.server;
      if (port === LIVE_PORT) throw new InboxError(409, `not installed: port ${port} is the office's own`);
      if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new InboxError(409, `not installed: there is no folder ${folder}`);
      const inside = relative(realpathSync(declared.root), realpathSync(folder));
      if (inside === ".." || inside.startsWith("../")) throw new InboxError(409, `not installed: ${folder} leads out of the main checkout`);
      const text = this.plist(declared);
      const job = await this.o.launchctl(["print", this.job(project)]);
      const pid = job.ok ? runPid(job.output) : null;
      const free = async (own: number | null, letGo = false) => {
        const seen = await this.o.holders(port);
        // Not known is not free. Once the old one is let go it no longer refuses: the runner looks again before it starts anything.
        if (!seen && !letGo) throw new InboxError(503, `not installed: the Mac was too busy to say whether port ${port} is free. Try again in a moment`);
        const other = seen?.find((h) => !own || h.group !== own);
        if (other) throw new InboxError(409, `not installed: port ${port} is taken by ${said(other)}. Stop it first; the office stops nothing it did not start`);
      };
      await free(pid);
      return async () => {
        if (job.ok) { await this.letGo(project); await free(null, true); }
        const file = this.file(project);
        mkdirSync(dirname(file), { recursive: true });
        mkdirSync(dirname(this.log(project)), { recursive: true });
        const aside = `${file}.${process.pid}.tmp`;
        writeFileSync(aside, text, { mode: 0o600 });
        renameSync(aside, file);
        await this.load(project);
      };
    });
  }

  /** Stops the job and deletes its file; its log stays. */
  async remove(project: string): Promise<ProjectServerState | null> {
    await this.run(project, "remove", async () => {
      if (!existsSync(this.file(project))) throw new InboxError(404, `no server of ${project} is installed`);
      return async () => {
        rmSync(this.file(project), { force: true });
        await this.letGo(project);
      };
    }, false);
    return this.o.projects().some((p) => p.project === project) || existsSync(this.file(project)) ? this.state(project) : null;
  }

  /** Ends the job's run as a stop does, so launchd starts it again; one that launchd does not hold, or that waits for its next try, is started. */
  async restart(project: string): Promise<ProjectServerState> {
    return this.run(project, "restart", async () => {
      if (!existsSync(this.file(project))) throw new InboxError(409, `no server of ${project} is installed; the founder installs it in Settings`);
      return async () => {
        const job = this.job(project);
        const before = await this.o.launchctl(["print", job]);
        if (!before.ok) return this.load(project);
        const pid = runPid(before.output);
        // Never `kickstart -k`: it may kill at once, and a server killed while it writes its cache can leave it broken.
        if (pid) this.must(await this.o.launchctl(["kill", "SIGTERM", job]), "would not stop it");
        else this.must(await this.o.launchctl(["kickstart", job]), "would not start it");
        const next = await this.until(async () => {
          const now = runPid((await this.o.launchctl(["print", job])).output);
          return now !== null && now !== pid;
        }, (EXIT_SECONDS + THROTTLE_SECONDS + 5) * 1000);
        if (!next) throw new InboxError(502, "launchd did not start it again; see the log");
      };
    });
  }

  /**
   * `check` refuses, or gives the work. The work holds the project until it is over; the answer waits for a quick end and
   * else says what is under way. What fails after the answer is kept, and shown until the next one.
   */
  private async run(project: string, action: Action, check: () => Promise<() => Promise<void>>, show = true): Promise<ProjectServerState> {
    const refused = this.o.refusal();
    if (refused) throw new InboxError(409, `not done: ${refused}`);
    const now = this.busy.get(project);
    if (now) throw new InboxError(409, `the office is busy with this server (${now}); try again in a moment`);
    this.busy.set(project, action);
    let work: () => Promise<void>;
    try { work = await check(); } catch (err) { this.busy.delete(project); throw err; }
    this.errors.delete(project);
    let failed: unknown = null;
    const done = work().catch((err: unknown) => {
      failed = err;
      this.errors.set(project, `${action} did not work: ${err instanceof Error ? err.message : String(err)}`);
    }).finally(() => { this.busy.delete(project); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([done, new Promise((wait) => { timer = setTimeout(wait, this.o.answerMs); })]);
    clearTimeout(timer);
    if (failed) throw failed;
    return show ? this.state(project) : null as never;
  }

  private must(out: { ok: boolean; output: string }, what: string): void {
    if (!out.ok) throw new InboxError(502, `launchd ${what}: ${out.output}`);
  }

  private async load(project: string): Promise<void> {
    const off = switchedOff((await this.o.launchctl(["print-disabled", `gui/${this.o.uid}`])).output, serverLabel(project));
    if (off) throw new InboxError(409, "it is switched off in Login Items; switch it on there, then restart it here");
    this.must(await this.o.launchctl(["bootstrap", `gui/${this.o.uid}`, this.file(project)]), "would not start it");
  }

  /** launchd lets the job go: it ends its run, and is waited for, so nothing starts while the old one still has the port. */
  private async letGo(project: string): Promise<void> {
    const job = this.job(project);
    if (!(await this.o.launchctl(["print", job])).ok) return;
    const out = await this.o.launchctl(["bootout", job]);
    if (!(await this.until(async () => !(await this.o.launchctl(["print", job])).ok, (EXIT_SECONDS + 5) * 1000))) {
      throw new InboxError(502, `launchd would not let the old one go: ${out.output || "it still runs"}`);
    }
  }

  private async until(check: () => Promise<boolean>, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    for (;;) {
      if (await check()) return true;
      if (Date.now() >= end) return false;
      await new Promise((next) => setTimeout(next, this.o.pollMs));
    }
  }
}
