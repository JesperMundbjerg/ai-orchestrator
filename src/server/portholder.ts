// Who listens on a TCP port of this Mac, asked of lsof: read only, nothing is ever signalled from here.
import { execFile } from "node:child_process";
import type { PortHolder } from "../shared/types.ts";

/** `group` is its process group: a launchd job's processes share the job's pid as theirs. */
export type Listener = PortHolder & { group: number };

const lsof = (args: string[]): Promise<string> => new Promise((done) => {
  // lsof exits 1 when nothing matches, and still prints what it could read.
  execFile("/usr/sbin/lsof", args, { encoding: "utf8", timeout: 5_000, env: { ...process.env, LC_ALL: "C" } }, (_err, out) => done(String(out ?? "")));
});

/** Every process listening on the port, on any address. */
export async function portHolders(port: number): Promise<Listener[]> {
  const found: Listener[] = [];
  for (const line of (await lsof(["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpgc"])).split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") found.push({ pid: Number(value), group: 0, command: "", folder: null });
    else if (line[0] === "g" && found.length) found.at(-1)!.group = Number(value);
    else if (line[0] === "c" && found.length) found.at(-1)!.command = value;
  }
  for (const holder of found) {
    holder.folder = (await lsof(["-a", "-p", String(holder.pid), "-d", "cwd", "-Fn"])).split("\n").find((line) => line[0] === "n")?.slice(1) ?? null;
  }
  return found;
}

/** A holder in words: `node (pid 123) in /folder`. */
export const said = (holder: PortHolder): string => `${holder.command || "a program"} (pid ${holder.pid})${holder.folder ? ` in ${holder.folder}` : ""}`;
