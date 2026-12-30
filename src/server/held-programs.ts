// The programs that hold a finish back, in words a person recognises: what each is, since when it runs and on which port. And
// which of them even the founder's press never stops: the office itself, and an agent at work with what it started.

import { execFile } from "node:child_process";
import { basename } from "node:path";
import type { HeldProgram } from "../shared/types.ts";
import { limit } from "../shared/patience.ts";
import type { KnownProgram } from "./sdk/sdk-source.ts";

/** What a held program is described from: where it runs, that worktree's own dev server port, and who started it and works on. */
export interface Held {
  program: KnownProgram;
  folder: string;
  devPort: number | null;
  agent: string | null;
}

const PATH = [process.env.PATH, "/usr/sbin", "/usr/bin", "/bin"].filter(Boolean).join(":");
const run = (program: string, args: string[]) => new Promise<string>((resolve, reject) => {
  execFile(program, args, { encoding: "utf8", timeout: limit(10_000), maxBuffer: 20_000_000, env: { ...process.env, PATH, LC_ALL: "C" } }, (err, stdout) =>
    // Both exit 1 when there is nothing to say of a pid.
    err && (err.killed || (err.code as unknown) !== 1) ? reject(err) : resolve(stdout));
});

const SHELLS = /^-?(?:zsh|bash|sh|fish|dash|ksh|tcsh)$/;
const RUNNERS = /^(?:node|bun|deno|python[\d.]*|ruby|perl|php)$/i;
const AGENTS = /^(?:claude|codex|pi)$/;

/** The words of a command line that say what runs: the program, or for one that runs a script the script's name. Never its other arguments. */
export function programLabel(command: string, fallback: string): string {
  const app = command.match(/\/([^/]+)\.app\//)?.[1];
  if (app) return app;
  const [first = "", ...rest] = command.split(/\s+/);
  const name = basename(first.replace(/^-/, "").replace(/:$/, "")) || fallback;
  if (!RUNNERS.test(name)) return name;
  const script = rest[0] && !rest[0].startsWith("-") ? basename(rest[0]) : "";
  return script || name;
}

/** Describes `held`, those no press stops first. Rejects when the Mac did not say what they are. */
export async function describeHeld(held: Held[]): Promise<HeldProgram[]> {
  if (!held.length) return [];
  const pids = [...new Set(held.map((h) => h.program.pid))].join(",");
  const [listed, listening] = await Promise.all([
    run("ps", ["-axww", "-o", "pid=,ppid=,tty=,command="]),
    // A port is only a help to recognise it: without an answer the line goes without.
    run("lsof", ["-nP", "-a", "-p", pids, "-iTCP", "-sTCP:LISTEN", "-F", "pn"]).catch(() => ""),
  ]);
  const by = new Map(listed.split("\n").flatMap((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    return m ? [[Number(m[1]), { ppid: Number(m[2]), tty: !/^[?-]+$/.test(m[3]!), command: m[4]! }] as const] : [];
  }));
  const ports = new Map<number, number[]>();
  let of = 0;
  for (const line of listening.split("\n")) {
    if (line.startsWith("p")) of = Number(line.slice(1));
    const port = line.startsWith("n") ? Number(line.match(/:(\d+)$/)?.[1]) : 0;
    if (port && !ports.get(of)?.includes(port)) ports.set(of, [...(ports.get(of) ?? []), port]);
  }
  /** A process and those above it. */
  const line = (pid: number) => {
    const out: number[] = [];
    for (let p = pid; p > 1 && by.has(p) && !out.includes(p); p = by.get(p)!.ppid) out.push(p);
    return out;
  };
  const office = new Set(line(process.pid));
  return held.map(({ program: p, folder, devPort, agent }) => {
    const row = by.get(p.pid);
    const command = row?.command ?? p.command;
    const name = programLabel(command, p.command);
    const own = ports.get(p.pid) ?? [];
    const port = own.find((x) => x === devPort) ?? own[0] ?? null;
    const shell = SHELLS.test(basename(command.split(/\s+/)[0] ?? ""));
    // An agent above the office itself (one that started this office) says nothing of what runs beside it.
    const inTerminal = line(p.pid).some((pid) => !office.has(pid) && AGENTS.test(programLabel(by.get(pid)!.command, "")));
    return {
      pid: p.pid, start: p.start, folder, name, port,
      ownPort: port !== null && port === devPort,
      what: name === "caffeinate" ? "Keeps the Mac awake" : port !== null ? "A server" : /\/[^/]+\.app\//.test(command) ? "An app" : row?.tty ? (shell ? "A terminal" : "A program in a terminal") : "A program",
      since: new Date(p.start).toISOString(),
      kept: agent ? `${agent} started it and still works for the office: ask ${agent} to stop it`
        : p.spared || office.has(p.pid) ? "it is part of the office itself"
        : inTerminal ? "an agent at work in a terminal runs it: finish that agent's work there first" : null,
    };
  }).sort((a, b) => Number(!!b.kept) - Number(!!a.kept));
}

/** One held program as a sentence for an agent: "A server (next), on this worktree's own port 3103, since Monday 28 December, 04:55". */
export function heldWords(p: HeldProgram): string {
  const since = new Date(p.since).toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  return `pid ${p.pid} is ${p.what[0]!.toLowerCase()}${p.what.slice(1)} (${p.name})${p.port === null ? "" : p.ownPort ? `, on this worktree's own port ${p.port}` : `, on port ${p.port}`}, since ${since}`.replace("is keeps the Mac awake", "keeps the Mac awake");
}
