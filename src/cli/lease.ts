// `inbox lease …`: the office-run leases, one per repository and resource, FIFO: `capture` (the headless checker) and
// `land` (the turn on the integration branch).
// Answers at once; --wait keeps asking (idempotent re-acquire keeps the place in line) until it holds the lease or the
// deadline passes, up to MAX_WAIT_SECONDS. A poll that times out or cannot reach the office does not end the wait.

import { parseArgs } from "node:util";
import { AgentClientError, call } from "../shared/agent-client.ts";
import { ALONE_MINUTES, captureMade, DRAIN_MINUTES, LEASE_KINDS, LEASE_RESOURCES, MAX_CAPACITY, MAX_WAIT_SECONDS, type LeaseResource, type LeaseResult } from "../shared/leases.ts";
import { limit } from "../shared/patience.ts";
import type { SessionInput } from "../shared/types.ts";

export const LEASE_HELP = `  RESOURCE is one of ${LEASE_RESOURCES.join(", ")}; each is its own lease per repository (its own holders, queue, limit and
  capacity), shared by every checkout, lane and team of it, and holding one never affects the other:
    capture   the project's headless checker (captures, npm run check, browser tests); hold limit ${LEASE_KINDS.capture.holdMinutes} min by default
    land      the project's turn on its integration branch: hold it while you rebase onto the integration branch, re-run
              the checks and land; small no-run landings acquire it too, briefly, so nobody moves the branch under a
              holder. Hold limit ${LEASE_KINDS.land.holdMinutes} min by default. The office does not enforce it on pushes or the gate:
              the repository's land script opts into it
  inbox lease acquire RESOURCE [--run RUN] [--reason TEXT] [--wait SEC] [--alone]
                                  yours at once when a slot is free (one slot unless its lead raised the capacity), else you
                                  join the queue and the office tells you when it is yours. Exits 0 when you hold it, 3 while
                                  you wait in line. --wait SEC keeps asking until you hold it or SEC seconds pass (at most
                                  7200 = 2 h; more is capped, and it says so). A slow or restarting office does not end the
                                  wait; a refusal (not your team, unknown run) does. The office does not also tell you of a
                                  grant your --wait collects; if nothing collects it, you are told within a minute.
                                  --alone (capture) is for speed measurements only: it takes every slot, so nobody else captures
                                  while the slots empty for you (at most ${DRAIN_MINUTES} min, then you leave the line and are told who still
                                  held one) nor while you hold it (${ALONE_MINUTES} min, renewed only while nobody waits)
  inbox lease release RESOURCE [--if-reason-prefix TEXT] [--pictures N] [--frames N] [--render-seconds S]
                                  done: the next in line gets your slot and is told. With --if-reason-prefix it releases only
                                  when your hold's reason starts with TEXT (case-sensitive, exactly as typed, a trailing space
                                  counts; not empty), checked and released in one step: for an exit hook that must not read
                                  first. Otherwise, or when you hold nothing, it releases nothing, says why and exits 0.
                                  For the capture lease, say what you made: pictures, film frames, and seconds of rendering
                                  alone. The founder sees them on the page comments you had marked working. What you leave out
                                  is shown as not known; a value that is no number is left out, and the release goes through
  inbox lease report RESOURCE [--pictures N] [--frames N] [--render-seconds S]
                                  capture only: what a tool made under a hold its agent took itself. Added to the hold's other
                                  reports and its release; nothing else about the hold changes. Refused when you hold nothing
  inbox lease renew RESOURCE      extend your hold by the project's limit for it; an expired hold passes on
  inbox lease leave RESOURCE      leave the queue
  inbox lease status RESOURCE     holders, since, expiry, run, capacity and queue
  inbox lease revoke RESOURCE --reason TEXT [--holder NAME]
                                  the project's lead only: take it from a holder (--holder names which when several hold it);
                                  holder and queue are told
  inbox lease limit RESOURCE --minutes N         the project's lead only: how long a hold lasts (1–240)
  inbox lease capacity RESOURCE N                the project's lead only: how many agents may hold it at once (1–10, default 1).
                                  Raising it grants waiters at once; lowering it never revokes a holder, it only stops granting
                                  until the holders are below it
      common: --repo PATH (a checkout of the repository; default: where you run it)  --json`;

const ACTIONS = ["acquire", "release", "report", "leave", "renew", "status", "revoke", "limit", "capacity"] as const;
const OPTIONS = {
  run: { type: "string" }, reason: { type: "string" }, "if-reason-prefix": { type: "string" }, wait: { type: "string" }, repo: { type: "string" }, minutes: { type: "string" }, holder: { type: "string" },
  alone: { type: "boolean" }, json: { type: "boolean" }, harness: { type: "string" }, session: { type: "string" }, help: { type: "boolean", short: "h" },
} as const;
const TAKES_VALUE = new Set(Object.entries(OPTIONS).flatMap(([name, o]) => (o.type === "string" ? [`--${name}`] : [])));

const MADE = { "--pictures": "pictures", "--frames": "frames", "--render-seconds": "renderSeconds" } as const;

/**
 * Takes what a hold made out of the arguments, before they are parsed, so a flag with no value or a wrong one is left out
 * with a line on `log` instead of stopping the release.
 */
export function madeArgs(argv: string[], log: (line: string) => void): { rest: string[]; made: Record<string, number> | undefined } {
  const rest: string[] = [];
  const said: Record<string, number> = {};
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i]!.split(/=(.*)/s, 2) as [string, string | undefined];
    const key = Object.hasOwn(MADE, flag) ? MADE[flag as keyof typeof MADE] : undefined;
    // The value of another flag, such as a reason, is never taken for one of these.
    if (!key) { rest.push(argv[i]!); if (TAKES_VALUE.has(argv[i]!) && i + 1 < argv.length) rest.push(argv[++i]!); continue; }
    const value = inline ?? (argv[i + 1] === undefined || argv[i + 1]!.startsWith("--") ? "" : argv[++i]!);
    const { made } = captureMade({ [key]: value.trim() ? Number(value) : NaN });
    if (made[key] === undefined) log(`inbox lease: ${flag} ${value || "(no value)"} is left out: it is not a ${key === "renderSeconds" ? "number of seconds" : "whole number"}.`);
    else said[key] = made[key];
  }
  return { rest, made: Object.keys(said).length ? said : undefined };
}

/** The arguments after `lease` when it is the command, also behind --harness/--session; else null. */
export function leaseArgs(argv: string[]): string[] | null {
  let i = 0;
  while (argv[i] === "--harness" || argv[i] === "--session") i += 2;
  return argv[i] === "lease" ? [...argv.slice(0, i), ...argv.slice(i + 1)] : null;
}

export async function leaseCommand(argv: string[], session: (harness?: string, sessionId?: string) => SessionInput): Promise<void> {
  const { rest, made } = madeArgs(argv, (line) => console.error(line));
  const { values: flags, positionals } = parseArgs({ args: rest, allowPositionals: true, options: OPTIONS });
  const [action, resource, count] = positionals;
  if (!action || flags.help) return console.log(LEASE_HELP);
  if (!ACTIONS.includes(action as typeof ACTIONS[number])) throw new Error(`inbox lease ${action}: use ${ACTIONS.join(", ")}`);
  if (!LEASE_RESOURCES.includes(resource as LeaseResource)) throw new Error(`inbox lease ${action} needs the resource: ${LEASE_RESOURCES.join(" or ")}${resource ? ` (not ${resource})` : ""}`);
  const body: Record<string, unknown> = { session: session(flags.harness, flags.session), resource, repo: flags.repo };
  if (action === "acquire") Object.assign(body, { run: flags.run, reason: flags.reason, alone: flags.alone });
  else if (flags.alone) throw new Error("inbox lease: --alone belongs to acquire only");
  if (flags["if-reason-prefix"] !== undefined) {
    if (action !== "release") throw new Error("inbox lease: --if-reason-prefix belongs to release only");
    if (!flags["if-reason-prefix"]) throw new Error("inbox lease release --if-reason-prefix needs a non-empty TEXT: an empty one matches every hold (an unset shell variable?); leave the flag out to release unconditionally");
    body.ifReasonPrefix = flags["if-reason-prefix"];
  }
  if (made && action !== "release" && action !== "report") throw new Error("inbox lease: --pictures, --frames and --render-seconds belong to release and report");
  if (made) body.made = made;
  if (action === "revoke") {
    if (!flags.reason?.trim()) throw new Error("inbox lease revoke needs --reason TEXT: the holder and queue are told why");
    body.reason = flags.reason;
    if (flags.holder?.trim()) body.holder = flags.holder.trim();
  }
  if (action === "capacity") {
    const capacity = Number(count);
    if (!count || !Number.isInteger(capacity) || capacity < 1 || capacity > MAX_CAPACITY) throw new Error(`inbox lease capacity ${resource} N needs a whole number from 1 to ${MAX_CAPACITY}`);
    body.capacity = capacity;
  }
  if (action === "limit") {
    const minutes = Number(flags.minutes);
    if (!Number.isInteger(minutes) || minutes < 1) throw new Error(`inbox lease limit ${resource} needs --minutes N`);
    body.minutes = minutes;
  }
  let result = await call<LeaseResult>(`/api/agent/lease/${action}`, body).catch((err) => {
    // An office from before these fields refuses them; the release matters more than what was made.
    if (action !== "release" || !made || !(err instanceof AgentClientError) || !err.details?.some((d) => d.path === "made")) throw err;
    return call<LeaseResult>("/api/agent/lease/release", { ...body, made: undefined });
  });
  if (action === "acquire" && flags.wait) {
    // Asking again tells the office that somebody here will hear the grant, so it does not also tell the agent. Once the
    // process that started this wait is gone (a land killed outright) nobody may: from then on it only looks (status keeps
    // the place in line), and the office tells the agent as if it had not waited.
    const caller = process.ppid;
    // A place for a hold alone can give way: asking for that very place then ends the wait instead of joining at the back.
    if (flags.alone) body.again = result.you.leaseId ?? undefined;
    const look = { session: body.session, resource, repo: body.repo };
    const ask = () => process.ppid === caller ? call<LeaseResult>("/api/agent/lease/acquire", body, limit(POLL_ASK_MS)) : call<LeaseResult>("/api/agent/lease/status", look, limit(POLL_ASK_MS));
    const waited = await waitForLease(result, ask, waitSeconds(flags.wait, (line) => console.error(line)));
    result = waited.result;
    if (waited.polls) console.error(`inbox lease: waited ${formatWaited(waited.waitedMs)}; ${result.you.state === "held" ? "you hold it now" : "still in line"}.`);
  }
  console.log(flags.json ? JSON.stringify(result, null, 2) : result.text);
  if (action === "acquire" && result.you.state !== "held") process.exitCode = 3;
}

/** The seconds `--wait` asks for, at most MAX_WAIT_SECONDS; asking for more is said on `log`, with the cap. */
export function waitSeconds(flag: string, log: (line: string) => void): number {
  const asked = Math.max(Number(flag) || 0, 0);
  if (asked > MAX_WAIT_SECONDS) log(`inbox lease: --wait ${flag} is capped at ${MAX_WAIT_SECONDS} s (${MAX_WAIT_SECONDS / 3600} hours); waiting that long at most.`);
  return Math.min(asked, MAX_WAIT_SECONDS);
}

/** Poll every 2 s, every 5 s once the wait is a minute old, to spare the office. */
export const POLL_FAST_MS = 2000;
export const POLL_SLOW_MS = 5000;
export const POLL_SLOW_AFTER_MS = 60_000;
/** How long one poll waits for its answer: the next one asks again, and the wait must not outlast its deadline by much. */
const POLL_ASK_MS = 5000;

export interface WaitEnv {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}
const realEnv: WaitEnv = { now: Date.now, sleep: (ms) => new Promise((done) => setTimeout(done, ms)), log: (line) => console.error(line) };

/** Not an answer from the office: it was slow, unreachable (restarting) or failing on its side. A refusal (4xx) is not. */
export function isTransient(err: unknown): boolean {
  if (!(err instanceof AgentClientError)) return false;
  return err.kind === "timeout" || err.kind === "transport" || (err.kind === "http" && (err.status ?? 0) >= 500);
}

/**
 * Keep asking (`poll` is the idempotent re-acquire) while `first` says queued, until held or `waitSeconds` pass.
 * A transient failure is logged once per streak and the wait goes on; any other error ends it at once.
 * The first poll comes at once, so the office knows from the start that somebody waits here; the last is at the deadline.
 */
export async function waitForLease(first: LeaseResult, poll: () => Promise<LeaseResult>, waitSeconds: number, env: WaitEnv = realEnv): Promise<{ result: LeaseResult; waitedMs: number; polls: number }> {
  const start = env.now();
  const until = start + waitSeconds * 1000;
  let result = first;
  let polls = 0;
  let failing = false;
  while (result.you.state === "queued" && env.now() < until) {
    const elapsed = env.now() - start;
    if (polls) await env.sleep(Math.min(elapsed < POLL_SLOW_AFTER_MS ? POLL_FAST_MS : POLL_SLOW_MS, Math.max(until - env.now(), 0)));
    polls++;
    try {
      result = await poll();
      if (failing) env.log("inbox lease: the office answers again; still waiting.");
      failing = false;
    } catch (err) {
      if (!isTransient(err)) throw err;
      if (!failing) env.log(`inbox lease: ${err instanceof Error ? err.message : "poll failed"}; still waiting (your place in line is kept).`);
      failing = true;
    }
  }
  return { result, waitedMs: env.now() - start, polls };
}

function formatWaited(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
