import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { call, get } from "../shared/agent-client.ts";
import { limit } from "../shared/patience.ts";
import type { SessionInput, WorldState } from "../shared/types.ts";
import type { PipelineGateInput, PipelineGateResult, PipelineRun, PipelineStatus, PipelineTelemetryView, PipelineValue } from "../shared/pipeline.ts";
import type { PipelineWaiver, WaiverGateResult } from "../shared/waiver.ts";
import { inboxCommand } from "../shared/pipeline-cli.ts";
import { runChecks } from "./pipeline-check.ts";

/** How long the delivery gate's question waits: the guard on every push asks it inside a limit of its own. */
const GATE_ASK_MS = 5000;

interface Flags {
  json?: string; run?: string; base?: string; candidate?: string; checkout?: string; revision?: string; round?: string;
  select?: string[]; notes?: string; report?: string[]; screenshot?: string[]; url?: string[]; check?: string; "exit-code"?: string; "on-base"?: boolean;
  work?: string; "work-round"?: string; "client-id"?: string; operation?: string; repo?: string; ref?: string; delivery?: string; node?: string; reason?: string;
  team?: string; kind?: string; since?: string; limit?: string; complete?: boolean;
}
const integer = (v: unknown, name: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = typeof v === "number" ? v : /^\d+$/.test(String(v)) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
  return n;
};
export async function pipelineCommand(args: string[], flags: Flags, session: SessionInput): Promise<void> {
  let [operation, positionalRun, node, agent] = args;
  if (!["start", "branch", "abandon", "assign", "done", "reopen", "report", "check", "status", "gate", "waiver", "telemetry"].includes(operation ?? "")) throw new Error(`${inboxCommand("pipeline")} start|branch|abandon|assign|done|reopen|report|check|status|gate|waiver|telemetry; --json FILE accepts a full operation payload`);
  // A word past what the operation takes was once dropped unread: zsh never splits an unquoted $S, so seven
  // `--screenshot FILE` pairs built in a loop arrived as one word, and a report went in with only its --report (2026-12-21).
  const takes = operation === "assign" ? 3 : ["done", "report", "reopen", "check"].includes(operation!) ? 2 : 1;
  const extra = args.slice(1 + takes);
  if (extra.length) throw new Error(`${inboxCommand(`pipeline ${operation}`)} takes ${["RUN", "NODE", "AGENT"].slice(0, takes).join(" ")}; nothing was sent, since ${extra.map(w => JSON.stringify(w.length > 120 ? `${w.slice(0, 120)}…` : w)).join(", ")} would not be read. `
    + `A flag inside one word (quoted, or an unquoted $VAR, which zsh never splits) is not a flag: pass each flag and its value as its own word, e.g. a=(); for f in *.png; do a+=(--screenshot "$f"); done; … "\${a[@]}"`);
  if (operation === "telemetry") {
    // Read-only, for any agent: it names no session and changes nothing.
    const query = new URLSearchParams();
    for (const [key, value] of [["run", flags.run ?? positionalRun], ["team", flags.team], ["kind", flags.kind], ["since", flags.since], ["limit", flags.limit]] as const) if (value) query.set(key, value);
    return console.log(JSON.stringify(await get<PipelineTelemetryView>(`/api/pipeline/telemetry${query.size ? `?${query}` : ""}`), null, 2));
  }
  const payload = flags.json ? JSON.parse(readFileSync(flags.json === "-" ? 0 : flags.json, "utf8")) as Record<string, unknown> : {};
  const runId = flags.run ?? positionalRun ?? payload.runId as string | undefined;
  if (operation === "waiver") {
    const clientId = flags["client-id"] ?? payload.clientId as string | undefined ?? randomUUID();
    // Preserve this key if a response is lost: an explicit retry must reuse it.
    console.error(`waiver clientId: ${clientId}`);
    const repo = flags.repo ? resolve(flags.repo) : payload.repo; const ref = flags.ref ?? payload.ref; const candidate = flags.candidate ?? payload.candidate; const reason = flags.reason ?? payload.reason;
    if (!repo || !ref || !candidate || !reason) throw new Error('inbox pipeline waiver --repo PATH --ref dev --candidate SHA --reason "why"');
    const w = await call<PipelineWaiver>("/api/agent/pipeline/waiver", { session, clientId, repo, ref, candidate, reason });
    return console.log(`Waiver ${w.id} (${w.state}): ${w.candidate} to ${w.ref} in ${w.repoRoot}, against ${w.targetRef} at ${w.base}. ${w.state === "requested" ? "The founder decides in the inbox; deliver with no run named once they allow it." : ""}`.trim());
  }
  // A protected delivery that names no run can only be allowed by a founder-granted waiver for exactly this commit.
  if (operation === "gate" && !runId && (flags.delivery ?? payload.delivery ?? "dev") === "dev") {
    const repo = flags.repo ? resolve(flags.repo) : payload.repo; const ref = flags.ref ?? payload.ref; const candidate = flags.candidate ?? payload.candidate;
    if (!repo || !ref || !candidate) throw new Error("name the pipeline run with RUN or --run RUN");
    const result = await call<WaiverGateResult>("/api/agent/pipeline/waiver/gate", { session, repo, ref, candidate, operation: flags.operation ?? payload.operation }, limit(GATE_ASK_MS));
    if (!result.allowed) throw new Error(`delivery refused: ${result.reasons.join("; ")}`);
    return console.log(JSON.stringify(result));
  }
  if (operation !== "start" && operation !== "status" && !runId) throw new Error("name the pipeline run with RUN or --run RUN");
  if (operation === "status") {
    const result = await call<PipelineStatus>("/api/agent/pipeline/status", { session, runId });
    return console.log(result.text);
  }
  const status = operation === "start" ? null : await call<PipelineStatus>("/api/agent/pipeline/status", { session, runId });
  const run = status?.run;
  let checkFailed: string | null = null;
  if (operation === "check") {
    // The office never runs a command: this process does, in the candidate's checkout, and submits what happened.
    const nodeId = flags.node ?? node ?? payload.nodeId as string | undefined;
    const { commands, evidence, failed } = await runChecks(run!, nodeId, {
      how: inboxCommand("pipeline check RUN NODE [--complete] --notes \"result\""), refresh: status!.repin ?? inboxCommand(`pipeline branch ${run!.id} --candidate HEAD --notes "why"`),
    }, { log: line => console.error(line), echo: chunk => process.stderr.write(chunk) });
    payload.evidence = [...(payload.evidence as unknown[] ?? []), ...evidence];
    flags.notes ??= payload.notes as string | undefined ?? `Ran ${commands.join("; ")} at ${run!.candidate.head.slice(0, 10)}`;
    node = nodeId;
    // A failing run is still recorded (as evidence that does not count); only a full pass may complete the step.
    operation = flags.complete && !failed ? "done" : "report";
    if (failed) checkFailed = failed;
  }
  const body: Record<string, unknown> = { ...payload, session, runId };
  if (operation === "gate") {
    const input = { ...body, round: integer(flags.round ?? payload.round, "round") ?? run!.round,
      candidate: flags.candidate ?? payload.candidate ?? run!.candidate.head,
      delivery: flags.delivery ?? payload.delivery ?? "dev", operation: flags.operation ?? payload.operation,
      repo: flags.repo ? resolve(flags.repo) : payload.repo, ref: flags.ref ?? payload.ref,
      nodeId: flags.node ?? payload.nodeId, workId: flags.work ?? payload.workId, workRound: integer(flags["work-round"] ?? payload.workRound, "work-round") };
    const result = await call<PipelineGateResult>("/api/agent/pipeline/gate", input, limit(GATE_ASK_MS));
    if (!result.allowed) throw new Error(`delivery refused: ${result.reasons.join("; ")}`);
    return console.log(JSON.stringify(result));
  }
  body.clientId = flags["client-id"] ?? payload.clientId ?? randomUUID();
  // Preserve this key if a response is lost: an explicit retry must reuse it.
  console.error(`pipeline clientId: ${body.clientId}`);
  if (operation === "start") {
    body.checkout = flags.checkout ? resolve(flags.checkout) : payload.checkout;
    body.base = flags.base ?? payload.base; body.candidate = flags.candidate ?? payload.candidate;
    body.workId = flags.work ?? payload.workId; body.workRound = integer(flags["work-round"] ?? payload.workRound, "work-round");
  } else if (operation === "abandon") {
    // Do not derive a revision from status: retries must send the same payload
    // after closure, including when the original response was lost.
    body.notes = flags.notes ?? payload.notes;
  } else {
    // A base-only retry must not silently acquire the ledger's newer revision.
    body.expectedRevision = integer(flags.revision ?? payload.expectedRevision, "revision") ?? (operation === "branch" && (flags.base ?? payload.base) ? undefined : run!.revision);
    body.nodeId = flags.node ?? node ?? payload.nodeId;
    body.notes = flags.notes ?? payload.notes;
    if (operation === "branch") {
      const selections = { ...(payload.selections as Record<string, PipelineValue> ?? {}) };
      for (const pair of flags.select ?? []) {
        const split = pair.indexOf("="); if (split < 1) throw new Error("--select uses field=value");
        const value = pair.slice(split + 1); selections[pair.slice(0, split)] = value === "true" ? true : value === "false" ? false : value;
      }
      body.selections = selections; body.rationale = flags.notes ?? payload.rationale;
      body.base = flags.base ?? payload.base;
      body.candidate = flags.candidate ?? payload.candidate;
    }
    if (operation === "assign") {
      const name = agent ?? payload.agentId;
      const world = await get<WorldState>("/api/world");
      body.agentId = world.agents.find(a => a.teamId === status!.team.teamId && (a.id === name || a.name.toLowerCase() === String(name).toLowerCase()))?.id ?? name;
    }
    if (operation === "done" || operation === "report") {
      const summary = String(body.notes ?? "");
      body.evidence = [...(payload.evidence as unknown[] ?? []), ...(flags.report ?? []).map(path => ({ kind: "report", summary, path: resolve(path) })),
        ...(flags.screenshot ?? []).map(path => ({ kind: "artifact", summary, path: resolve(path) })), ...(flags.url ?? []).map(url => ({ kind: "artifact", summary, url })),
        ...(flags.check ? [{ kind: "check", summary, command: flags.check, exitCode: flags["exit-code"] === undefined ? undefined : Number(flags["exit-code"]), ...(flags["on-base"] ? { onBase: true } : {}) }] : [])];
    }
  }
  const result = await call<PipelineRun & { note?: string }>(`/api/agent/pipeline/${operation}`, body);
  console.log(JSON.stringify(result, null, 2));
  // A start the office matched to the open run it already made for this checkout, base and candidate says so.
  if (result.note) console.error(`pipeline: ${result.note}`);
  if (checkFailed) throw new Error(`check failed: ${checkFailed}. Recorded, but it does not count; fix it and run ${inboxCommand(`pipeline check ${runId} ${node}`)} again.`);
}
export async function deliveryBinding(session: SessionInput, runId: string | undefined, delivery: "handoff" | "review", options: { candidate?: string; round?: string; node?: string } = {}): Promise<PipelineGateInput | undefined> {
  if (!runId) return undefined;
  const status = await call<PipelineStatus>("/api/agent/pipeline/status", { session, runId });
  const run = status.run!;
  return { runId, delivery, round: integer(options.round, "round") ?? run.round, candidate: options.candidate ?? run.candidate.head, ...(options.node ? { nodeId: options.node } : {}) };
}

const LAND_OPTIONS = { candidate: { type: "string" }, rebased: { type: "string" }, onto: { type: "string" }, checked: { type: "string" }, deferred: { type: "string" }, harness: { type: "string" }, session: { type: "string" } } as const;
export const LAND_USAGE = "inbox pipeline land RUN --candidate SHA (--rebased SHA --onto SHA [--checked \"COMMAND\"] | --deferred CLASS)";
/**
 * inbox pipeline land: a landing tool tells the office what it did with a run's candidate, named by its full commit id.
 * `--rebased SHA --onto SHA`: it landed that copy, made by rebasing the candidate onto `onto`; the office records it only
 * when it finds it the same change, and delivers the run as that copy once it is published and every step is done.
 * `--checked COMMAND`: the check the tool ran on the copy, which the run's history names beside the candidate's checks.
 * `--deferred CLASS`: it deferred the landing (run-pinned, rebase-conflict, …). Prints the office's note; a refusal fails.
 */
export async function landReportCommand(argv: string[], sessionFor: (harness?: string, sessionId?: string) => SessionInput): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, options: LAND_OPTIONS, strict: true, allowPositionals: true });
  const [runId, ...extra] = positionals;
  if (!runId || extra.length || !values.candidate || (values.deferred === undefined) === (values.rebased === undefined && values.onto === undefined)
    || (values.deferred !== undefined && values.checked !== undefined)) throw new Error(LAND_USAGE);
  const body = values.deferred !== undefined
    ? { runId, candidate: values.candidate, outcome: "deferred", reason: values.deferred }
    : { runId, candidate: values.candidate, outcome: "rebased", rebased: values.rebased, onto: values.onto, ...(values.checked !== undefined ? { checked: values.checked } : {}) };
  const result = await call<PipelineRun & { note: string }>("/api/agent/pipeline/land", { ...body, session: sessionFor(values.harness, values.session) });
  console.log(JSON.stringify({ runId: result.id, state: result.state, ...(result.landed ? { landed: result.landed } : {}), note: result.note }));
}

/** How long a report may take before the CLI gives up on it; a capture or delivery never waits longer. */
export const TELEMETRY_LOG_TIMEOUT_MS = 2000;
const LOG_OPTIONS = { kind: { type: "string" }, action: { type: "string" }, lease: { type: "string" }, holder: { type: "string" }, run: { type: "string" }, resource: { type: "string" },
  attempt: { type: "string" }, outcome: { type: "string" }, reason: { type: "string" }, at: { type: "string" }, harness: { type: "string" }, session: { type: "string" } } as const;
/**
 * inbox pipeline telemetry log: fire-and-forget. Any problem (bad flags, no session, office down,
 * slow or refusing) is a warning on stderr, never a failing exit, so the caller's capture or
 * delivery goes on. The office validates the event strictly.
 */
export async function telemetryLogCommand(argv: string[], sessionFor: (harness?: string, sessionId?: string) => SessionInput): Promise<void> {
  try {
    const { values } = parseArgs({ args: argv, options: LOG_OPTIONS, strict: true, allowPositionals: false });
    const { harness, session: sessionId, ...event } = values;
    const body = Object.fromEntries(Object.entries(event).filter(([, v]) => v !== undefined));
    const result = await call<{ recorded: string }>("/api/agent/pipeline/telemetry/log", { ...body, session: sessionFor(harness, sessionId) }, TELEMETRY_LOG_TIMEOUT_MS);
    console.log(`recorded ${result.recorded}`);
  } catch (err) {
    console.error(`inbox: telemetry not recorded (continuing): ${err instanceof Error ? err.message : String(err)}`);
  }
}
