// A status provider can miss a turn's end. Only observed, unchanged visible output is
// evidence of staleness; elapsed working time alone (or an unreadable pane) never is.
import { createHash } from "node:crypto";
import { readPiScreen } from "./upstream/pi-screen.ts";

export const STALE_WORKING_MS = 3 * 60_000;
export const PANE_SAMPLE_MS = 30_000;
type Agent = { pane_id: string; agent?: string; agent_session?: { value?: string }; agent_status?: string; screen_detection_skipped?: boolean };
type Watch = { identity: string; workingSince: number; sampledAt?: number; unchangedSince?: number; hash?: string; stale: boolean; visibleWorking: boolean; readable: boolean };

export class StaleWorking {
  private watches = new Map<string, Watch>();

  reset(paneId: string): void { this.watches.delete(paneId); }
  isStale(paneId: string): boolean { return this.watches.get(paneId)?.stale ?? false; }
  visibleWorking(paneId: string): boolean { return this.watches.get(paneId)?.visibleWorking ?? false; }
  unreadable(paneId: string): boolean { return this.watches.get(paneId)?.readable === false; }

  async sample(agents: Agent[], queued: ReadonlySet<string>, read: (paneId: string) => Promise<string>, now: () => number, force: ReadonlySet<string> = new Set()): Promise<void> {
    // A stale lifecycle idle signal must not defeat a visible Pi working border either.
    const observed = new Set(agents.filter((a) => a.agent_status === "working"
      || (a.agent === "pi" && (a.agent_status === "idle" || a.agent_status === "done"))).map((a) => a.pane_id));
    for (const pane of this.watches.keys()) if (!observed.has(pane)) this.watches.delete(pane);
    await Promise.all(agents.filter((a) => observed.has(a.pane_id)).map(async (a) => {
      const at = now();
      const identity = `${a.agent}|${a.agent_session?.value}|${a.agent_status}|${a.screen_detection_skipped}`;
      let watch = this.watches.get(a.pane_id);
      if (!watch || watch.identity !== identity) {
        watch = { identity, workingSince: at, stale: false, visibleWorking: false, readable: true };
        this.watches.set(a.pane_id, watch);
      }
      if (!force.has(a.pane_id)) {
        if (!queued.has(a.pane_id) && (a.agent_status !== "working" || at - watch.workingSince < STALE_WORKING_MS)) return;
        if (watch.sampledAt !== undefined && at - watch.sampledAt < PANE_SAMPLE_MS) return;
      }
      watch.sampledAt = at;
      try {
        const text = await read(a.pane_id);
        // A disappearing/empty pane is not proof that it is safe to type.
        if (!text.trim()) throw new Error("empty pane");
        if (this.watches.get(a.pane_id) !== watch) return;
        watch.readable = true;
        const pi = a.agent === "pi" ? readPiScreen(text).kind : null;
        watch.visibleWorking = pi === "working";
        if (pi !== null && pi !== "idle") {
          watch.hash = undefined;
          watch.unchangedSince = undefined;
          watch.stale = false;
          return;
        }
        const hash = createHash("sha256").update(text).digest("hex");
        if (hash !== watch.hash) {
          watch.hash = hash;
          watch.unchangedSince = now();
        }
        watch.stale = now() - watch.unchangedSince! >= STALE_WORKING_MS;
      } catch {
        if (this.watches.get(a.pane_id) !== watch) return;
        watch.readable = false;
        watch.hash = undefined;
        watch.unchangedSince = undefined;
        watch.stale = false;
      }
    }));
  }
}
