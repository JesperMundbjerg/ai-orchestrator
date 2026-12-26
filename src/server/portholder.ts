// Who listens on a TCP port of this Mac, asked of lsof: read only, nothing is ever signalled from here.
import { execFile } from "node:child_process";
import type { PortHolder } from "../shared/types.ts";
import { limit } from "../shared/patience.ts";

/** `group` is its process group: a launchd job's processes share the job's pid as theirs. */
export type Listener = PortHolder & { group: number };

/** What lsof printed; null when it did not finish, so that a loaded Mac never looks like a free port. */
const lsof = (args: string[], program = "/usr/sbin/lsof", timeout = limit(5_000)): Promise<string | null> => new Promise((done) => {
  execFile(program, ["-w", ...args], { encoding: "utf8", timeout, env: { ...process.env, LC_ALL: "C" } }, (err, out, complaint) => {
    // It exits 1 without a word when nothing matches, and still prints what it could read when something does.
    const finished = !err || (err.code === 1 && !err.killed && !err.signal && (out.trim() !== "" || complaint.trim() === ""));
    done(finished ? out : null);
  });
});

/** Every process listening on the port, on any address, without its folder; null when that could not be seen: not known, never nobody. */
export async function portListeners(port: number, program?: string, timeout?: number): Promise<Listener[] | null> {
  const out = await lsof(["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpgc"], program, timeout);
  if (out === null) return null;
  const found: Listener[] = [];
  for (const line of out.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") found.push({ pid: Number(value), group: 0, command: "", folder: null });
    else if (line[0] === "g" && found.length) found.at(-1)!.group = Number(value);
    else if (line[0] === "c" && found.length) found.at(-1)!.command = value;
  }
  return found;
}

/** The same, each with the folder it works in, when that can be read. */
export async function portHolders(port: number): Promise<Listener[] | null> {
  const found = await portListeners(port);
  for (const holder of found ?? []) {
    holder.folder = (await lsof(["-a", "-p", String(holder.pid), "-d", "cwd", "-Fn"]))?.split("\n").find((line) => line[0] === "n")?.slice(1) ?? null;
  }
  return found;
}

/** A holder in words: `node (pid 123) in /folder`. */
export const said = (holder: PortHolder): string => `${holder.command || "a program"} (pid ${holder.pid})${holder.folder ? ` in ${holder.folder}` : ""}`;
