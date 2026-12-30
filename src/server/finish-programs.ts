// What still runs in a folder a finish removes, and whose it is. The office stops what its own sessions provably started
// (programs.ts) once those sessions are closed by this finish or have ended, and what it saw running under a herdr pane this
// finish closes; it checks the pid and the start time right before each signal. A program of an agent who works on, and one
// nobody is known to have started (the founder's terminal or editor), it never stops by itself: they refuse the finish, by name. The
// founder, shown such strangers in the finish dialog (held-programs.ts), may press to stop exactly those.

import type { AgentSource } from "./agent-source.ts";
import type { FinishCleanup } from "./finish-cleanup.ts";
import { traceNone } from "./programs.ts";
import type { KnownProgram } from "./sdk/sdk-source.ts";
import { within } from "./teamstore.ts";
import { notStartedBy, processesIn, stopProcesses } from "./worktrees.ts";

export interface Stopped {
  program: KnownProgram;
  /** Whose it was, when a session's. */
  by: string | null;
}

/** The parts of what was found: what this finish may stop, what holds it back, and what only waits for one of the first. */
interface Sorted {
  ours: KnownProgram[];
  others: KnownProgram[];
  waiting: KnownProgram[];
}

export class FinishPrograms {
  private readonly source: AgentSource | undefined;
  private readonly cleanup: FinishCleanup | null;
  private readonly nameOf: (agentId: string) => string | undefined;
  /** What ran under a herdr pane this finish closes, by pid, with its start time. */
  private readonly underPanes = new Map<number, string>();
  /** What the founder pressed to stop, checked before anything was closed, by pid, with its start time. */
  private readonly pressed = new Map<number, string>();
  readonly stopped: Stopped[] = [];

  constructor(source: AgentSource | undefined, cleanup: FinishCleanup | null, nameOf: (agentId: string) => string | undefined) {
    this.source = source;
    this.cleanup = cleanup;
    this.nameOf = nameOf;
  }

  /**
   * Before anything is closed: what in `folder` would hold the finish back. The office's own sessions there and what they
   * run now, its own git reads and what runs in a pane about to close are not among it. When herdr cannot say what runs in
   * such a pane nothing is said here: what outlives the panes holds it back after (`stop`).
   */
  async holdingBack(folder: string): Promise<KnownProgram[]> {
    let running = await this.foreign(folder, this.source?.ownProcesses?.(folder) ?? []);
    if (running.length && this.cleanup) {
      const panes = await this.cleanup.paneProcesses();
      if (!panes) return [];
      const outside = await notStartedBy(running, panes);
      for (const p of await traceNone(running.filter((r) => !outside.includes(r)))) this.underPanes.set(p.pid, p.start);
      running = outside;
    }
    return (await this.sort(folder, running)).others;
  }

  /**
   * Once the sessions and panes are closed: stops what is theirs in `folder`, gives the rest a moment to end by itself (what a
   * closed pane ran, a program that only waited for one stopped here), and returns what still runs. Nothing is stopped when
   * the office cannot see what runs or whose it is (`processes_unknown`).
   */
  async stop(folder: string): Promise<KnownProgram[]> {
    for (let looks = 0, stops = 0; ;) {
      const { ours, others, waiting } = await this.sort(folder, await this.foreign(folder, []));
      const left = [...others, ...waiting];
      if (ours.length && stops++ < 3) {
        for (const program of ours) if (!this.stopped.some((s) => s.program.pid === program.pid && s.program.start === program.start)) this.stopped.push({ program, by: this.who(program) });
        await stopProcesses(ours);
      } else if (ours.length + left.length === 0 || looks++ === 4) return [...ours, ...left];
      else await new Promise((r) => setTimeout(r, 500));
    }
  }

  /** The founder pressed to stop these, which the office cannot say who started: `stop` ends them with its own. */
  press(programs: Array<{ pid: number; start: string }>): void {
    for (const p of programs) this.pressed.set(p.pid, p.start);
  }

  /** The name of the agent a program is of, when the office knows it. */
  who(program: KnownProgram): string | null {
    const { owner } = program;
    return owner ? (owner.agentId && this.nameOf(owner.agentId)) || owner.name || "an agent" : null;
  }

  /** What was stopped, from the `from`th on, as the finish says it; empty when nothing was. */
  said(from = 0): string {
    const stopped = this.stopped.slice(from);
    if (!stopped.length) return "";
    const by = new Map<string | null, Set<string>>();
    for (const { program, by: who } of stopped) by.set(who, (by.get(who) ?? new Set()).add(program.command));
    return ` Stopped what was still running there: ${[...by].map(([who, commands]) => `${[...commands].join(", ")}${who ? ` (${who} had started ${commands.size === 1 ? "it" : "them"})` : ""}`).join("; ")}.`;
  }

  /** What runs in `folder` that neither is one of `own`, nor was started by one, nor is the office's own git reading there. */
  private async foreign(folder: string, own: number[]): Promise<Array<{ pid: number; command: string }>> {
    const running = await notStartedBy(await processesIn(folder), own);
    const reads = running.filter((p) => p.command === "git");
    if (!reads.length) return running;
    const others = await notStartedBy(reads, [process.pid]);
    return running.filter((p) => p.command !== "git" || others.includes(p));
  }

  private async sort(folder: string, running: Array<{ pid: number; command: string }>): Promise<Sorted> {
    const known = running.length ? await (this.source?.programsOf?.(running) ?? traceNone(running).then((all) => all.map((p) => ({ ...p, owner: null })))) : [];
    const ours = known.filter((p) => this.mayStop(folder, p));
    const pids = new Set(ours.map((p) => p.pid));
    const stoppedPids = new Set(this.stopped.map((s) => s.program.pid));
    const waits = (p: KnownProgram) => p.waitsFor !== null && (pids.has(p.waitsFor) || stoppedPids.has(p.waitsFor));
    const rest = known.filter((p) => !pids.has(p.pid));
    return { ours, others: rest.filter((p) => !waits(p)), waiting: rest.filter(waits) };
  }

  private mayStop(folder: string, p: KnownProgram): boolean {
    if (p.spared) return false;
    if (this.underPanes.get(p.pid) === p.start || this.pressed.get(p.pid) === p.start) return true;
    const { owner } = p;
    // A session the office no longer runs, left in the folder itself, is ended with it (`releaseIn`).
    return !!owner && (!owner.runs || !!this.cleanup?.closes(owner.handle) || (!this.source?.inOffice?.(owner.handle) && within(owner.cwd, folder)));
  }
}
