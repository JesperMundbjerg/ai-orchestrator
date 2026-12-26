// The mark a lead's restart leaves on disk from before its pane closes until it is over (move.ts `restart`), so an office
// that stops in that minute does not leave the lead not running: the next one finds it and resumes the lead, once. And how
// the office tells whether a conversation still runs anywhere on this Mac, which must be sure before it is resumed: two
// processes on one conversation would each write their own half of it.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { within } from "../teamstore.ts";
import { limit } from "../../shared/patience.ts";

export interface RestartMark {
  agentId: string;
  /** The session as it ran before: what it is resumed as. */
  name: string;
  cwd: string;
  sessionId: string;
  model: string | null;
  effort: string | null;
  /** The talk version it ran on, and the one it was being restarted on. */
  was: 1 | 2;
  talk: 1 | 2;
  /** Its new pane, once there is one. */
  pane: string | null;
  /** The talk version the session in that pane was started on: the one it goes to, or on the way back the one it had. */
  on?: 1 | 2;
  /** When the restart began (ms since the epoch). */
  at: number;
  /** An office has resumed it from this mark already: none does so again. */
  tried?: boolean;
}

export interface RestartMarks {
  read(): RestartMark | null;
  write(mark: RestartMark): void;
  clear(): void;
}

export function restartMarks(dir: string): RestartMarks {
  const path = join(dir, "lead-restart.json");
  return {
    read() {
      try {
        const mark = JSON.parse(readFileSync(path, "utf8")) as RestartMark;
        return mark && typeof mark.agentId === "string" && typeof mark.sessionId === "string" && typeof mark.cwd === "string" && typeof mark.name === "string" ? mark : null;
      } catch {
        return null;
      }
    },
    write(mark) {
      writeFileSync(`${path}.new`, JSON.stringify(mark), { mode: 0o600 });
      renameSync(`${path}.new`, path);
    },
    clear: () => rmSync(path, { force: true }),
  };
}

/** What the Mac says of its processes, as the reading below needs it; injected in tests. */
export interface Processes {
  /** `ps -axo pid=,command=`. */
  list(): Promise<string>;
  /** The working folder of a process, or null when it cannot be read. */
  cwd(pid: number): Promise<string | null>;
}

const out = (command: string, args: string[]) => new Promise<string>((resolve, reject) => {
  execFile(command, args, { encoding: "utf8", timeout: limit(10_000), maxBuffer: 20_000_000 }, (err, stdout) => (err && !stdout ? reject(err) : resolve(String(stdout ?? ""))));
});

export const PROCESSES: Processes = {
  list: () => out("ps", ["-axo", "pid=,command="]),
  cwd: async (pid) => /^n(.+)$/m.exec(await out("lsof", ["-a", "-d", "cwd", "-p", String(pid), "-F", "n"]).catch(() => ""))?.[1] ?? null,
};

/** When the Mac last started, in ms since the epoch, as the system says it; null when it cannot be read. */
export async function macStartedAt(read: () => Promise<string> = () => out("/usr/sbin/sysctl", ["-n", "kern.boottime"])): Promise<number | null> {
  const sec = Number(/\bsec = (\d+)/.exec(await read().catch(() => ""))?.[1] ?? 0);
  return sec > 0 ? sec * 1000 : null;
}

/** Whether a command line is a claude itself: by its name, or its installed file. */
function isClaude(command: string): boolean {
  const program = command.split(/ -{1,2}[a-z]/, 1)[0]!.trim();
  return basename(program) === "claude" || /\/claude\/versions\/[^/]+$/.test(program);
}

/** Which conversation the claude with this pid says it has, in the file it keeps of itself while it runs. */
function saysOf(home: string): Map<number, string> {
  const said = new Map<number, string>();
  const folder = join(home, ".claude", "sessions");
  let names: string[] = [];
  try { names = readdirSync(folder); } catch { /* none kept */ }
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    try {
      const one = JSON.parse(readFileSync(join(folder, name), "utf8")) as { pid?: unknown; sessionId?: unknown };
      if (typeof one.pid === "number" && typeof one.sessionId === "string") said.set(one.pid, one.sessionId);
    } catch { /* being written, or not one of these */ }
  }
  return said;
}

const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };

/** A claude that runs on this Mac: the conversations it says it has, in its own file or on its command line, and its folder when asked. */
export interface RunningClaude { sessions: string[]; cwd: () => Promise<string | null> }

/** Every claude that runs on this Mac; null when the list of processes cannot be read. */
export async function runningClaudes(home: string, processes: Processes = PROCESSES): Promise<RunningClaude[] | null> {
  const rows = await table(processes);
  if (!rows) return null;
  const said = saysOf(home);
  return rows.filter((r) => isClaude(r.command)).map(({ pid, command }) => {
    let folder: Promise<string | null> | undefined;
    return { sessions: [...(said.has(pid) ? [said.get(pid)!] : []), ...(command.match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g) ?? [])], cwd: () => folder ??= processes.cwd(pid) };
  });
}

/** Whether it works in `cwd`, or somewhere that cannot be read. */
export async function workingIn(claude: RunningClaude, cwd: string): Promise<boolean> {
  const folder = await claude.cwd();
  return !folder || within(real(folder), real(cwd));
}

async function table(processes: Processes): Promise<Array<{ pid: number; command: string }> | null> {
  const rows = (await processes.list().catch(() => "")).split("\n").flatMap((line) => {
    const [, pid, command] = /^\s*(\d+)\s+(.+)$/.exec(line) ?? [];
    return pid && command ? [{ pid: Number(pid), command }] : [];
  });
  return rows.length ? rows : null;
}

/**
 * Whether a process on this Mac has the conversation: "runs", "no", or why it cannot be told. It runs when a command line
 * names it or a claude says it has it. A claude that says nothing about itself may have it when it works in the checkout.
 */
export async function conversationRuns(sessionId: string, cwd: string, home: string, processes: Processes = PROCESSES): Promise<"runs" | "no" | { unsure: string }> {
  const rows = await table(processes);
  if (!rows) return { unsure: "the Mac's list of processes could not be read" };
  if (rows.some((r) => r.command.includes(sessionId))) return "runs";
  const said = saysOf(home);
  const claudes = rows.filter((r) => isClaude(r.command));
  if (claudes.some((r) => said.get(r.pid) === sessionId)) return "runs";
  for (const { pid } of claudes.filter((r) => !said.has(r.pid))) {
    const folder = await processes.cwd(pid);
    if (!folder || within(real(folder), real(cwd))) return { unsure: `a claude (pid ${pid}) runs ${folder ? "in its checkout" : "where the office cannot see"}, and which conversation it has cannot be told` };
  }
  return "no";
}
