// The founder's subscription use: the limits' meters, and each agent's and team's tokens this week.
// Nothing here calls a model, and the only account call is Codex's usage read (codexaccount.ts). A meter is what the provider said in the
// headers of a reply an agent was already getting: Claude Code hands it to its statusline command
// (`inbox statusline`), a session the office runs says it in its limit events (from 90% on), Pi's extension forwards Codex's `x-codex-*` headers, and the codex CLI writes
// it into its rollout, with the account's credits beside the limits. Claude Code's own cache of its last `/usage` read (~/.claude.json) is the
// fallback, with its age. Tokens come from the session files each harness keeps, read a slice at a
// time in the background with async reads, so neither drawing the office nor the event loop waits for a
// 2 GB folder; how far each file was read is kept in `usage_files`, so a restart goes on from there.

import type { DatabaseSync } from "node:sqlite";
import { atomic } from "./store/atomic.ts";
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync, type Stats } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Harness, Team, UsageCredits, UsageMeter, UsageShare, UsageView } from "../shared/types.ts";
import type { CrewPause } from "./crewtree.ts";
import type { OfficeNotices } from "./notices.ts";
import { codexCredits, creditsLeft, type CodexCredits, type LimitReading } from "../shared/usage.ts";
import { CODEX_AUTH_PATH, fetchAccount, readCodexAccount, type AccountFetcher } from "./codexaccount.ts";

export type { CodexCredits, LimitReading };

/** Whose limit a reply counted against: Claude Max, or ChatGPT through Codex. */
export type Provider = "claude" | "codex";
export type UsageWindow = UsageMeter["window"];

export interface UsageRoots {
  claude: string;
  codex: string;
  pi: string;
  /** Claude Code's own state file, which caches its last plan-usage read. */
  claudeJson: string;
}

export const USAGE_ROOTS: UsageRoots = {
  claude: join(homedir(), ".claude/projects"),
  codex: join(homedir(), ".codex/sessions"),
  pi: join(homedir(), ".pi/agent/sessions"),
  claudeJson: join(homedir(), ".claude.json"),
};

const WINDOW_MS: Record<UsageWindow, number> = { five_hour: 5 * 3600_000, week: 7 * 86400_000 };
const LABELS: Record<string, string> = {
  "claude.five_hour": "Claude 5-hour",
  "claude.week": "Claude week",
  "codex.five_hour": "Codex 5-hour",
  "codex.week": "Codex week",
};
/** Codex's credits ride on its week meter, which is always shown. */
const CREDITS_ON = "codex.week";
/** Always shown, with no reading yet if need be; Codex's 5-hour meter only once a plan reports one. */
const ALWAYS = ["claude.five_hour", "claude.week", "codex.week"];

/** A reading older than this may be behind: use has moved since, or nobody has run to say. */
export const STALE_MS = 30 * 60_000;
/** A reading that says nothing new is written again only after this, so its age stays right. */
const REWRITE_MS = 60_000;
/** The founder's rule: Claude crew stop starting at this much of the 5-hour window. */
export const PAUSE_AT = 90;

/** Codex's account is asked for its limits this often (and once at start). */
export const ACCOUNT_EVERY_MS = 5 * 60_000;

/** The local sources (Claude Code's cache, the newest Codex rollout) are looked at again no sooner than this. */
const RECHECK_MS = 10_000;
/** The session folders are listed again no sooner than this. */
const RELIST_MS = 15_000;
/** How much of the session files one background step reads. */
const STEP_BYTES = 32 * 1024 * 1024;
/** A line with no end within this many bytes is a giant one, skipped (a tool's output, never usage). */
const CHUNK = 8 * 1024 * 1024;
/** The background reads this much at a time and lets the event loop run between: parsing it takes a few ms. */
const SLICE = 256 * 1024;
/** Claude Code's repeated usage lines of one reply are next to each other: this many recent ones are kept over a restart. */
const SEEN_KEPT = 1000;
/** Files untouched for longer than this cannot hold this week's use. */
const HORIZON_MS = 8 * 86400_000;
const HOUR = 3600_000;

type Entry = Record<string, any>;

/** Tokens for a meter's own count, and a weight closer to what a limit charges: output costs most, a cache read little. */
interface Tally {
  tokens: number;
  weight: number;
}

function tally(input: number, cacheWrite: number, cacheRead: number, output: number): Tally {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  const [i, w, r, o] = [n(input), n(cacheWrite), n(cacheRead), n(output)];
  return { tokens: i + w + o, weight: i + 1.25 * w + 0.1 * r + 5 * o };
}

/** One session file and what has been read of it. */
interface FileState {
  path: string;
  harness: Harness;
  sessionId: string;
  cwd: string | null;
  size: number;
  offset: number;
  /** Inside a line longer than a chunk, which is skipped. */
  skipping: boolean;
  /** Per provider and hour (epoch ms at the hour's start). */
  buckets: Map<string, Tally>;
  /** Claude Code writes a streamed reply once per content block, each with the same usage. */
  seen: Set<string>;
  /** Codex's running total, so a repeated token_count is not counted twice. */
  lastTotal: number;
  /** The file's inode: another file under the same path (rotated, replaced) is read from the start. */
  ino: number;
  /** The offset last saved in `usage_files`; -1 when never saved. */
  saved: number;
}

type Found = { path: string; harness: Harness; sessionId: string };
const NO_CARRY: Buffer[] = [];

const toIso = (v: unknown): string | null => {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === "string" && v) {
    const t = /^\d+(\.\d+)?$/.test(v) ? Number(v) : Date.parse(v);
    if (Number.isFinite(t) && t > 0) return new Date(/^\d+(\.\d+)?$/.test(v) && t < 1e12 ? t * 1000 : t).toISOString();
  }
  return null;
};

/** Codex names a window by its length, not by which of primary/secondary carries it: 300 minutes is the 5-hour one, 10080 the week. */
const windowOfMinutes = (m: unknown): UsageWindow | null => {
  const n = Number(m);
  return n > 0 && n <= 360 ? "five_hour" : n >= 9000 && n <= 11000 ? "week" : null;
};

/**
 * A meter at PAUSE_AT or more holds whatever its age, until its window resets (use only grows
 * until then, and a meter whose window has reset shows 0). Only a reading with no known reset is
 * trusted no longer than it is fresh, so it cannot hold for ever.
 */
const high = (m: UsageMeter | undefined): m is UsageMeter => !!m && m.usedPercent !== null && m.usedPercent >= PAUSE_AT && (m.resetsAt !== null || !m.stale);

/** A meter at this much, and a session refused: that allowance is the one spent (a reading comes with a reply, so it lags a little). */
const SPENT_AT = 98;

const windowOf = (r: LimitReading): UsageWindow | null =>
  r.window === "five_hour" || r.window === "week" ? r.window : windowOfMinutes(r.windowMinutes);

export class Usage {
  private db: DatabaseSync;
  private now: () => Date;
  private roots: UsageRoots;
  private files = new Map<string, FileState>();
  private listedAt = 0;
  private checked = { claudeJson: 0, claudeJsonMtime: -1, codex: 0, codexPath: "", codexSize: -1 };
  private timer: NodeJS.Timeout | null = null;
  /** Counts start/stop, so a background step that ends after a stop does not schedule another. */
  private run = 0;
  /** Whether `usage_files` was read into `files` yet. */
  private loaded = false;
  /** Files dropped since the last save, whose rows go. */
  private dropped = new Set<string>();
  /** Where the Codex login is read from, and how the account is asked; tests replace both. */
  codexAccount: { authPath: string; fetcher: AccountFetcher } = { authPath: CODEX_AUTH_PATH, fetcher: fetchAccount };
  private accountTimer: NodeJS.Timeout | null = null;
  /** Codex's credits as last said, in memory: every Codex reply and the newest rollout say them again. */
  private credits: { value: CodexCredits; asOf: number } | null = null;
  /** Said when a meter's reading changes. */
  onChange: () => void = () => {};

  constructor(db: DatabaseSync, now: () => Date = () => new Date(), roots: UsageRoots = USAGE_ROOTS) {
    this.db = db;
    this.now = now;
    this.roots = roots;
  }

  /** Reads the session files in the background: quickly while catching up, then every few seconds. Resolves once the
   * first reading is done (never rejects: a failed reading is logged). */
  start({ accountPolling = false }: { accountPolling?: boolean } = {}): Promise<void> {
    this.stop();
    const run = ++this.run;
    const step = async () => {
      let behind = false;
      try {
        behind = await this.scanAsync(STEP_BYTES);
      } catch (err) {
        console.error(`usage: ${(err as Error).message}`);
      }
      if (run !== this.run) return; // stopped (or started again) meanwhile
      this.timer = setTimeout(() => void step(), behind ? 250 : 5000);
      this.timer.unref();
    };
    const first = step();
    // No auth-file read and no authenticated request unless explicitly opted in.
    if (accountPolling) {
      void this.readAccount();
      this.accountTimer = setInterval(() => void this.readAccount(), ACCOUNT_EVERY_MS);
      this.accountTimer.unref();
    }
    return first;
  }

  stop(): void {
    this.run++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.accountTimer) clearInterval(this.accountTimer);
    this.accountTimer = null;
  }

  /**
   * What claude told a session the office runs, which has no status line to report it. A window over already says nothing, and
   * neither does less than is known of the same window: a line read again after a restart is older than it looks.
   */
  fromSession(reading: { window: UsageWindow; usedPercent: number; resetsAt: number }): boolean {
    if (reading.resetsAt <= this.now().getTime()) return false;
    const known = this.meters().find((m) => m.id === `claude.${reading.window}`);
    if (known?.resetsAt && Date.parse(known.resetsAt) === reading.resetsAt && (known.usedPercent ?? 0) > reading.usedPercent) return false;
    return this.record("claude", [{ ...reading, resetsAt: new Date(reading.resetsAt).toISOString() }], "session");
  }

  /** Asks the Codex account for its limits, as a reading made now (so it wins over an older one). Quiet when it cannot. */
  async readAccount(): Promise<boolean> {
    const at = this.now();
    const readings = await readCodexAccount(this.codexAccount.authPath, this.codexAccount.fetcher, at.getTime());
    return readings.length > 0 && this.record("codex", readings, "codex-account", at);
  }

  /**
   * Keeps what a source said. A reading older than the one kept is ignored, so Claude Code's cache
   * never overwrites the statusline; one that says nothing new only refreshes its age now and then.
   * True when what a meter shows has changed.
   */
  record(provider: Provider, readings: LimitReading[], source: string, asOf: Date = this.now()): boolean {
    let changed = false;
    for (const r of readings) {
      const window = windowOf(r);
      const used = Number(r.usedPercent);
      if (!window || !Number.isFinite(used)) continue;
      const meter = `${provider}.${window}`;
      const percent = Math.round(Math.min(100, Math.max(0, used)) * 10) / 10;
      const resetsAt = toIso(r.resetsAt);
      const kept = this.db.prepare("SELECT * FROM usage_readings WHERE meter = ?").get(meter) as Entry | undefined;
      if (kept && Date.parse(kept.as_of) > asOf.getTime()) continue;
      const same = kept && kept.used_percent === percent && kept.resets_at === resetsAt;
      if (same && asOf.getTime() - Date.parse(kept.as_of) < REWRITE_MS) continue;
      this.db.prepare(`INSERT INTO usage_readings (meter, used_percent, resets_at, as_of, source) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (meter) DO UPDATE SET used_percent = excluded.used_percent, resets_at = excluded.resets_at, as_of = excluded.as_of, source = excluded.source`)
        .run(meter, percent, resetsAt, asOf.toISOString(), source);
      if (!same) changed = true;
    }
    const credits = provider === "codex" ? readings.find((r) => r.credits)?.credits : undefined;
    if (credits && this.noteCredits(credits, asOf)) changed = true;
    if (changed) this.onChange();
    return changed;
  }

  /** Keeps Codex's credits when the reading is no older than the one kept. True when what they show has changed. */
  private noteCredits(value: CodexCredits, asOf: Date): boolean {
    const kept = this.credits;
    if (kept && kept.asOf > asOf.getTime()) return false;
    this.credits = { value: { hasCredits: value.hasCredits ?? null, unlimited: value.unlimited ?? null, balance: value.balance ?? null }, asOf: asOf.getTime() };
    return !kept || JSON.stringify(kept.value) !== JSON.stringify(this.credits.value);
  }

  /** Every meter as it stands now. A window that has reset since its reading shows empty, as not yet confirmed. */
  meters(): UsageMeter[] {
    const rows = new Map((this.db.prepare("SELECT * FROM usage_readings").all() as Entry[]).map((r) => [String(r.meter), r]));
    const ids = [...ALWAYS, ...[...rows.keys()].filter((id) => !ALWAYS.includes(id) && LABELS[id])];
    const meters = ids.map((id) => this.meter(id, rows.get(id)));
    const codexFull = meters.some((m) => m.id.startsWith("codex.") && m.usedPercent !== null && m.usedPercent >= 100);
    return meters.map((m) => (m.id === CREDITS_ON ? { ...m, credits: this.creditsView(codexFull) } : m));
  }

  /** Codex's credits as the office shows them; unknown until a reply or rollout has said. */
  private creditsView(limitReached: boolean): UsageCredits {
    const c = this.credits;
    const left = creditsLeft(c?.value);
    return {
      label: "Codex credits",
      left,
      balance: c?.value.balance ?? null,
      unlimited: c?.value.unlimited === true,
      asOf: c ? new Date(c.asOf).toISOString() : null,
      stale: !!c && this.now().getTime() - c.asOf > STALE_MS,
      inUse: limitReached && left === true,
    };
  }

  private meter(id: string, row: Entry | undefined): UsageMeter {
    const window = id.endsWith(".five_hour") ? "five_hour" : "week";
    const base = { id, label: LABELS[id] ?? id, window } as const;
    if (!row) return { ...base, usedPercent: null, resetsAt: null, asOf: null, stale: false };
    const now = this.now().getTime();
    let resetsAt = row.resets_at ? Date.parse(String(row.resets_at)) : NaN;
    if (Number.isFinite(resetsAt) && resetsAt <= now) {
      // The window has started again since: it is empty but for what nobody has reported yet. The week
      // keeps its weekday and hour; a 5-hour window starts with the next use, so its end is not known.
      while (resetsAt <= now) resetsAt += WINDOW_MS[window];
      return { ...base, usedPercent: 0, resetsAt: window === "week" ? new Date(resetsAt).toISOString() : null, asOf: String(row.as_of), stale: true };
    }
    return {
      ...base,
      usedPercent: Number(row.used_percent),
      resetsAt: Number.isFinite(resetsAt) ? new Date(resetsAt).toISOString() : null,
      asOf: String(row.as_of),
      stale: now - Date.parse(String(row.as_of)) > STALE_MS,
    };
  }

  /**
   * When a spent allowance of the provider resets, by the meters: the first reset ahead among those that read all but full.
   * Null when none does. Only for a session whose harness did not say (sdk/limit-resume.ts).
   */
  spentUntil(provider: Provider): number | null {
    const resets = this.meters().filter((m) => m.id.startsWith(`${provider}.`) && m.usedPercent !== null && m.usedPercent >= SPENT_AT && m.resetsAt).map((m) => Date.parse(m.resetsAt!));
    return resets.length ? Math.min(...resets) : null;
  }

  /**
   * The founder's rule for the crew guide: Claude's 5-hour window, when a reading puts it at
   * PAUSE_AT or more, held until its reset whatever its age. Null otherwise, including with no
   * reading at all.
   */
  claudePause(): { percent: number; resetsAt: string | null } | null {
    const m = this.meters().find((x) => x.id === "claude.five_hour");
    return high(m) ? { percent: m.usedPercent!, resetsAt: m.resetsAt } : null;
  }

  /**
   * The mirror image, for Pi's Codex: any Codex meter (the week, and the 5-hour window when a plan
   * reports one) at PAUSE_AT or more, held as Claude's is. When several are high it holds until the
   * last of them resets.
   */
  codexPause(): { meter: UsageMeter; percent: number; resetsAt: string | null } | null {
    const over = this.meters().filter((m) => m.id.startsWith("codex.") && high(m));
    if (!over.length) return null;
    const last = (m: UsageMeter) => (m.resetsAt ? Date.parse(m.resetsAt) : Infinity);
    const worst = over.reduce((a, b) => (last(b) > last(a) || (last(b) === last(a) && b.usedPercent! > a.usedPercent!) ? b : a));
    // With any high meter's end unknown, so is when it starts again.
    return { meter: worst, percent: worst.usedPercent!, resetsAt: over.some((m) => !m.resetsAt) ? null : worst.resetsAt };
  }

  /**
   * The crew guide's pause, in words a lead reads: why a harness is paused, and until when. Codex's
   * limit pauses Pi (new crew get the Claude backups); Claude's pauses Claude Code. When both are
   * high Claude is kept, the founder's default, and its 5-hour window is also the one that ends sooner.
   */
  crewPause(): CrewPause | null {
    const time = (at: string | null, opts: Intl.DateTimeFormatOptions, tail: string) => (at ? `, until ${new Date(at).toLocaleString("en-GB", opts)}${tail}` : "");
    const x = this.codexPause();
    const credits = x ? this.creditsView(x.percent >= 100) : null;
    if (x && credits!.left !== true) {
      const week = x.meter.window === "week";
      return { harness: "pi", why: `the founder's ${week ? "weekly" : "5-hour"} Codex use is ${Math.round(x.percent)}%${credits!.left === false ? " and no Codex credits are left" : ""}${time(x.resetsAt, { ...(week ? { weekday: "short" as const } : {}), hour: "2-digit", minute: "2-digit" }, " when its window starts again")}` };
    }
    // Codex at its limit with credits left keeps Pi: Codex spends the credits, so only Claude's own limit can pause anyone.
    const onCredits = x ? `the founder's ${x.meter.window === "week" ? "weekly" : "5-hour"} Codex use is ${Math.round(x.percent)}%, so Codex ${credits!.inUse ? "runs" : "will run"} on the founder's Codex credits (${creditsLeftText(credits!)})` : null;
    const p = this.claudePause();
    if (p) return { harness: "claude", why: `the founder's 5-hour Claude use is ${Math.round(p.percent)}%${time(p.resetsAt, { hour: "2-digit", minute: "2-digit" }, " when its window starts again")}${onCredits ? `; ${onCredits}` : ""}` };
    return onCredits ? { harness: "pi", onCredits: true, why: onCredits } : null;
  }

  /**
   * When Claude's 5-hour window and Codex are both at PAUSE_AT or more, the crew guide keeps Claude
   * Code (see crewPause): Pi would meet Codex's limit, which resets later. The founder is told once
   * per Claude pause, since new crew may stop at Claude's limit soon. Only under Mix, the one switch
   * where the guide steers by limits. True when a notice was recorded.
   */
  tellFounder(notices: OfficeNotices, mixed: boolean): boolean {
    if (!mixed) return false;
    const pause = this.claudePause();
    const codex = this.codexPause();
    if (!codex) return false;
    const time = (at: string | null, opts: Intl.DateTimeFormatOptions) => (at ? new Date(at).toLocaleString("en-GB", opts) : null);
    const claudeUntil = pause ? time(pause.resetsAt, { hour: "2-digit", minute: "2-digit" }) : null;
    const codexUntil = time(codex.resetsAt, { weekday: "short", hour: "2-digit", minute: "2-digit" });
    const window = codex.meter.window === "week" ? "week" : "5-hour window";
    const credits = this.creditsView(codex.percent >= 100);
    // With credits left Codex goes on past its limit, so Pi is kept: said once per Codex window.
    if (credits.left === true) {
      return this.tellOnce(notices, `codex-on-credits:${codex.resetsAt ?? "unknown"}`, credits.inUse ? "Codex is running on your credits" : "Codex near its limit, with credits to run on",
        `Codex's ${window} is at ${Math.round(codex.percent)}%${codexUntil ? ` (it resets ${codexUntil})` : ""}, and you have Codex credits (${creditsLeftText(credits)}), so the crew guide keeps starting Pi crew${credits.inUse ? " on credits" : "; Codex spends the credits once the limit is reached"}.${pause ? ` Claude Code is paused instead: your 5-hour Claude use is ${Math.round(pause.percent)}%${claudeUntil ? ` (until ${claudeUntil})` : ""}.` : ""} Pi is paused when no credits are left.`);
    }
    if (!pause) return false;
    return this.tellOnce(notices, `claude-paused-codex-near:${pause.resetsAt ?? codex.resetsAt ?? "unknown"}`, "Claude and Codex both near their limits",
      `Your 5-hour Claude use is ${Math.round(pause.percent)}%${claudeUntil ? ` (until ${claudeUntil})` : ""} and Codex's ${window} is at ${Math.round(codex.percent)}%${codexUntil ? ` (it resets ${codexUntil})` : ""}. The crew guide keeps Claude Code, which starts again sooner, so new crew may stop at its limit soon.`);
  }

  /** Records a notice unless one with this key was already told (latched in `usage_told`). True when it was recorded. */
  private tellOnce(notices: OfficeNotices, key: string, title: string, body: string): boolean {
    const at = this.now().getTime();
    return atomic(this.db, () => {
      const told = this.db.prepare("INSERT OR IGNORE INTO usage_told (key, at) VALUES (?, ?)").run(key, new Date(at).toISOString()).changes > 0;
      if (told) notices.record(title, body, [], at);
      return told;
    });
  }

  /** Claude Code's cache of its last `/usage` read, and the newest Codex rollout's latest limits. Read with the
   * session files (scan), never by a read of the meters: showing the office writes nothing. */
  private readLocal(): void {
    const now = this.now().getTime();
    if (now - this.checked.claudeJson >= RECHECK_MS) {
      this.checked.claudeJson = now;
      try {
        const mtime = statSync(this.roots.claudeJson).mtimeMs;
        if (mtime !== this.checked.claudeJsonMtime) {
          this.checked.claudeJsonMtime = mtime;
          const cached = (JSON.parse(readFileSync(this.roots.claudeJson, "utf8")) as Entry).cachedUsageUtilization as Entry | undefined;
          const u = cached?.utilization as Entry | undefined;
          if (u && typeof cached!.fetchedAtMs === "number") {
            const readings: LimitReading[] = [];
            if (typeof u.five_hour?.utilization === "number") readings.push({ window: "five_hour", usedPercent: u.five_hour.utilization, resetsAt: u.five_hour.resets_at });
            if (typeof u.seven_day?.utilization === "number") readings.push({ window: "week", usedPercent: u.seven_day.utilization, resetsAt: u.seven_day.resets_at });
            this.record("claude", readings, "claude-code-cache", new Date(cached!.fetchedAtMs));
          }
        }
      } catch {
        // no Claude Code here, or the file is being written: tried again later
      }
    }
    if (now - this.checked.codex >= RECHECK_MS) {
      this.checked.codex = now;
      const path = this.newestRollout();
      let size = -1;
      try {
        if (path) size = statSync(path).size;
      } catch {
        // gone meanwhile
      }
      if (path && (path !== this.checked.codexPath || size !== this.checked.codexSize)) {
        this.checked.codexPath = path;
        this.checked.codexSize = size;
        const found = lastRolloutLimits(path);
        if (found) this.record("codex", found.readings, "codex-rollout", found.asOf);
      }
    }
  }

  private newestRollout(): string | null {
    let best: { path: string; mtime: number } | null = null;
    for (const year of list(this.roots.codex).reverse().slice(0, 1)) {
      for (const month of list(join(this.roots.codex, year)).reverse().slice(0, 2)) {
        for (const day of list(join(this.roots.codex, year, month)).reverse().slice(0, 3)) {
          const dir = join(this.roots.codex, year, month, day);
          for (const f of list(dir)) {
            if (!f.startsWith("rollout-") || !f.endsWith(".jsonl")) continue;
            try {
              const mtime = statSync(join(dir, f)).mtimeMs;
              if (!best || mtime > best.mtime) best = { path: join(dir, f), mtime };
            } catch {
              // gone meanwhile
            }
          }
        }
      }
    }
    return best?.path ?? null;
  }

  /**
   * Reads up to `budget` bytes more of the session files touched in the last week. True while there
   * is more to read. Lines are parsed only when they can hold usage. Synchronous: the background uses
   * scanAsync, which reads the same way a slice at a time.
   */
  scan(budget = Infinity): boolean {
    this.readLocal();
    const now = this.now().getTime();
    if (now - this.listedAt >= RELIST_MS) {
      this.listedAt = now;
      const walk = walkSessions(this.roots);
      let next = walk.next();
      while (!next.done) next = walk.next(list(next.value));
      const stats = new Map<string, Stats>();
      for (const f of next.value) {
        try {
          stats.set(f.path, statSync(f.path));
        } catch {
          // gone meanwhile
        }
      }
      this.relist(now, next.value, stats);
    }
    let left = budget;
    for (const f of this.files.values()) {
      if (left <= 0) break;
      left -= this.read(f, left);
    }
    this.save();
    return left <= 0 && [...this.files.values()].some((f) => f.offset < f.size);
  }

  /** scan, without holding the event loop: the folders are listed, and the files read, with async calls. */
  async scanAsync(budget = Infinity): Promise<boolean> {
    this.readLocal();
    const now = this.now().getTime();
    if (now - this.listedAt >= RELIST_MS) {
      this.listedAt = now;
      const walk = walkSessions(this.roots);
      let next = walk.next();
      while (!next.done) next = walk.next(await listAsync(next.value));
      const stats = new Map<string, Stats>();
      for (const f of next.value) {
        try {
          stats.set(f.path, await stat(f.path));
        } catch {
          // gone meanwhile
        }
      }
      this.relist(now, next.value, stats);
    }
    let left = budget;
    for (const f of [...this.files.values()]) {
      if (left <= 0) break;
      if (this.files.get(f.path) !== f) continue; // dropped meanwhile
      left -= await this.readAsync(f, left);
    }
    this.save();
    return left <= 0 && [...this.files.values()].some((f) => f.offset < f.size);
  }

  private relist(now: number, found: Found[], stats: Map<string, Stats>): void {
    this.load();
    const keep = new Set<string>();
    for (const f of found) {
      const st = stats.get(f.path);
      if (!st || now - st.mtimeMs > HORIZON_MS) continue;
      keep.add(f.path);
      const known = this.files.get(f.path);
      // Shorter than what was read, or another file under the name: read again from the start.
      if (known && st.size >= known.offset && known.ino === st.ino) known.size = st.size;
      else this.files.set(f.path, this.fresh(f, st.size, st.ino));
    }
    for (const path of this.files.keys()) {
      if (keep.has(path)) continue;
      this.files.delete(path);
      this.dropped.add(path);
    }
  }

  private fresh(f: Found, size: number, ino: number): FileState {
    return { ...f, cwd: null, size, offset: 0, skipping: false, buckets: new Map(), seen: new Set(), lastTotal: -1, ino, saved: -1 };
  }

  /** What an earlier run had read of each file, before the first listing. */
  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    for (const r of this.db.prepare("SELECT * FROM usage_files").all() as Entry[]) {
      const offset = Number(r.offset);
      this.files.set(String(r.path), {
        path: String(r.path), harness: r.harness as Harness, sessionId: String(r.session_id), cwd: r.cwd === null ? null : String(r.cwd),
        size: Number(r.size), offset, skipping: Number(r.skipping) === 1, lastTotal: Number(r.last_total), ino: Number(r.ino), saved: offset,
        buckets: new Map(JSON.parse(String(r.buckets)) as Array<[string, Tally]>), seen: new Set(JSON.parse(String(r.seen)) as string[]),
      });
    }
  }

  /** Keeps how far each file was read, and what it held, for the next run; files no longer read are forgotten. */
  private save(): void {
    const changed = [...this.files.values()].filter((f) => f.offset !== f.saved);
    if (!changed.length && !this.dropped.size) return;
    atomic(this.db, () => {
      const put = this.db.prepare(`INSERT INTO usage_files (path, harness, session_id, cwd, ino, size, offset, skipping, last_total, buckets, seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (path) DO UPDATE SET harness = excluded.harness, session_id = excluded.session_id,
        cwd = excluded.cwd, ino = excluded.ino, size = excluded.size, offset = excluded.offset, skipping = excluded.skipping,
        last_total = excluded.last_total, buckets = excluded.buckets, seen = excluded.seen`);
      for (const f of changed) {
        put.run(f.path, f.harness, f.sessionId, f.cwd, f.ino, f.size, f.offset, f.skipping ? 1 : 0, f.lastTotal, JSON.stringify([...f.buckets]), JSON.stringify([...f.seen].slice(-SEEN_KEPT)));
      }
      const drop = this.db.prepare("DELETE FROM usage_files WHERE path = ?");
      for (const path of this.dropped) drop.run(path);
    });
    for (const f of changed) f.saved = f.offset;
    this.dropped.clear();
  }

  /** Reads whole lines from where it stopped, at most `budget` bytes; returns the bytes read. */
  private read(f: FileState, budget: number): number {
    if (f.offset >= f.size) return 0;
    let fd: number;
    try {
      fd = openSync(f.path, "r");
    } catch {
      return 0;
    }
    let total = 0;
    try {
      f.size = fstatSync(fd).size;
      let carry = NO_CARRY;
      while (f.offset + carried(carry) < f.size && (total < budget || carry.length)) { // a line begun is read to its end
        const at = f.offset + carried(carry);
        const buffer = Buffer.alloc(Math.min(CHUNK, f.size - at));
        const got = readSync(fd, buffer, 0, buffer.length, at);
        if (!got) break;
        total += got;
        carry = this.take(f, carry, buffer.subarray(0, got));
      }
    } finally {
      closeSync(fd);
    }
    return total;
  }

  /** read, a slice at a time with async reads, so parsing never holds the event loop for long. */
  private async readAsync(f: FileState, budget: number): Promise<number> {
    if (f.offset >= f.size) return 0;
    let fh;
    try {
      fh = await open(f.path, "r");
    } catch {
      return 0;
    }
    let total = 0;
    try {
      f.size = (await fh.stat()).size;
      let carry = NO_CARRY;
      while (f.offset + carried(carry) < f.size && (total < budget || carry.length)) { // a line begun is read to its end
        const at = f.offset + carried(carry);
        const buffer = Buffer.alloc(Math.min(SLICE, f.size - at));
        const { bytesRead: got } = await fh.read(buffer, 0, buffer.length, at);
        if (!got) break;
        total += got;
        // A relist meanwhile may have found the file replaced: its new state is read next step.
        if (this.files.get(f.path) !== f) break;
        carry = this.take(f, carry, buffer.subarray(0, got));
      }
    } finally {
      await fh.close();
    }
    return total;
  }

  /**
   * Takes the next bytes of a file, those after `f.offset` and the `carry` (bytes of a line not yet
   * ended). Parses every line that ends in them and moves `f.offset` past it; returns the new carry.
   * A line with no end within CHUNK bytes of its start is a giant one, skipped to its end. The same
   * however the file is sliced.
   */
  private take(f: FileState, carry: Buffer[], bytes: Buffer): Buffer[] {
    let b = bytes;
    let open = carried(carry);
    for (;;) {
      if (f.skipping) {
        const nl = b.indexOf(10);
        if (nl < 0) {
          f.offset += b.length;
          return NO_CARRY;
        }
        f.skipping = false;
        f.offset += nl + 1;
        b = b.subarray(nl + 1);
      }
      // The line open now: giant when its end is not within CHUNK bytes of its start.
      const nl = b.indexOf(10);
      if ((nl < 0 ? open + b.length : open + nl) < CHUNK) break;
      f.skipping = true;
      f.offset += open;
      open = 0;
      carry = NO_CARRY;
    }
    const end = b.lastIndexOf(10);
    if (end < 0) return b.length ? [...carry, b] : carry;
    // Every later line ends within these bytes, so none is giant; the last, still open, is judged with the next ones.
    const text = (carry.length ? Buffer.concat([...carry, b.subarray(0, end)]) : b.subarray(0, end)).toString("utf8");
    for (const line of text.split("\n")) this.line(f, line);
    f.offset += open + end + 1;
    return end + 1 < b.length ? [b.subarray(end + 1)] : NO_CARRY;
  }

  private line(f: FileState, line: string): void {
    if (f.harness === "claude") {
      if (!line.includes('"usage"')) return;
      const e = parse(line);
      const m = e?.message as Entry | undefined;
      if (e?.type !== "assistant" || !m?.usage) return;
      const key = `${m.id ?? ""}|${e.requestId ?? ""}`;
      if (key !== "|") {
        if (f.seen.has(key)) return;
        f.seen.add(key);
      }
      if (typeof e.cwd === "string") f.cwd ??= e.cwd;
      const u = m.usage as Entry;
      this.add(f, "claude", Date.parse(String(e.timestamp)), tally(u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens, u.output_tokens));
    } else if (f.harness === "pi") {
      if (f.cwd === null && line.includes('"session"')) {
        const e = parse(line);
        if (e?.type === "session" && typeof e.cwd === "string") f.cwd = e.cwd;
      }
      if (!line.includes('"usage"')) return;
      const e = parse(line);
      const m = e?.message as Entry | undefined;
      if (e?.type !== "message" || m?.role !== "assistant" || !m.usage) return;
      // Which subscription the reply counted against: Codex through ChatGPT, or Claude.
      const provider: Provider | null = m.provider === "openai-codex" ? "codex" : m.provider === "anthropic" ? "claude" : null;
      if (!provider) return;
      const u = m.usage as Entry;
      this.add(f, provider, typeof m.timestamp === "number" ? m.timestamp : Date.parse(String(e.timestamp)), tally(u.input, u.cacheWrite, u.cacheRead, u.output));
    } else {
      if (f.cwd === null && line.includes('"session_meta"')) {
        const e = parse(line);
        if (e?.type === "session_meta" && typeof e.payload?.cwd === "string") f.cwd = e.payload.cwd;
      }
      if (!line.includes('"token_count"')) return;
      const e = parse(line);
      const info = e?.payload?.info as Entry | undefined;
      const last = info?.last_token_usage as Entry | undefined;
      if (e?.payload?.type !== "token_count" || !last) return;
      const sum = Number(info!.total_token_usage?.total_tokens);
      if (Number.isFinite(sum)) {
        if (sum === f.lastTotal) return;
        f.lastTotal = sum;
      }
      const cached = Number(last.cached_input_tokens) || 0;
      this.add(f, "codex", Date.parse(String(e.timestamp)), tally((Number(last.input_tokens) || 0) - cached, last.cache_write_input_tokens, cached, last.output_tokens));
    }
  }

  private add(f: FileState, provider: Provider, at: number, t: Tally): void {
    if (!Number.isFinite(at)) return;
    const key = `${provider}|${at - (at % HOUR)}`;
    const b = f.buckets.get(key) ?? { tokens: 0, weight: 0 };
    b.tokens += t.tokens;
    b.weight += t.weight;
    f.buckets.set(key, b);
  }

  /**
   * Each agent's and team's use in the current weekly windows, and the points of the weekly limits
   * it took: its part of a provider's weighted tokens this week, times that provider's weekly meter.
   * A session is an agent's when it is the agent's current session, or the one agent of its harness
   * in that folder; otherwise its folder's team still counts it.
   */
  view(agents: Array<{ id: string; harness: Harness; cwd: string | null; sessionId: string | null; teamId: string | null }>, teams: Team[]): UsageView {
    const meters = this.meters();
    const now = this.now().getTime();
    const week = new Map<Provider, { since: number; percent: number | null }>();
    for (const p of ["claude", "codex"] as const) {
      const m = meters.find((x) => x.id === `${p}.week`);
      const resets = m?.resetsAt ? Date.parse(m.resetsAt) : NaN;
      const since = Number.isFinite(resets) ? resets - WINDOW_MS.week : now - WINDOW_MS.week;
      // A reading from before this window started (it has reset since) says nothing to scale by.
      week.set(p, { since: since - (since % HOUR), percent: m?.usedPercent != null && m.asOf && Date.parse(m.asOf) >= since ? m.usedPercent : null });
    }
    const bySession = new Map(agents.filter((a) => a.sessionId).map((a) => [`${a.harness}:${a.sessionId}`, a]));
    const byFolder = new Map<string, Array<(typeof agents)[number]>>();
    for (const a of agents) if (a.cwd) byFolder.set(`${a.harness}:${a.cwd}`, [...(byFolder.get(`${a.harness}:${a.cwd}`) ?? []), a]);
    const teamOf = (cwd: string | null): string | null => {
      if (!cwd) return null;
      let best: { id: string; length: number } | null = null;
      for (const t of teams) for (const p of [t.path, ...t.worktrees]) {
        if (p && (cwd === p || cwd.startsWith(`${p}/`)) && (!best || p.length > best.length)) best = { id: t.id, length: p.length };
      }
      return best?.id ?? null;
    };
    const totals = new Map<Provider, number>();
    type Sum = { tokens: number; weight: Map<Provider, number>; counts: Map<Provider, number> };
    const agentSums = new Map<string, Sum>();
    const teamSums = new Map<string, Sum>();
    const addTo = (sums: Map<string, Sum>, id: string, p: Provider, b: Tally) => {
      const s = sums.get(id) ?? { tokens: 0, weight: new Map(), counts: new Map() };
      s.tokens += b.tokens;
      s.counts.set(p, (s.counts.get(p) ?? 0) + b.tokens);
      s.weight.set(p, (s.weight.get(p) ?? 0) + b.weight);
      sums.set(id, s);
    };
    for (const f of this.files.values()) {
      const folder = f.cwd ? byFolder.get(`${f.harness}:${f.cwd}`) : undefined;
      const agent = bySession.get(`${f.harness}:${f.sessionId}`) ?? (folder?.length === 1 ? folder[0] : undefined);
      const team = agent?.teamId ?? teamOf(f.cwd);
      for (const [key, b] of f.buckets) {
        const [p, hour] = key.split("|") as [Provider, string];
        if (Number(hour) < week.get(p)!.since) continue;
        totals.set(p, (totals.get(p) ?? 0) + b.weight);
        if (agent) addTo(agentSums, agent.id, p, b);
        if (team) addTo(teamSums, team, p, b);
      }
    }
    const share = (s: Sum): UsageShare => {
      let points: number | null = null;
      const parts: UsageShare["parts"] = [];
      for (const [p, w] of s.weight) {
        const { percent } = week.get(p)!;
        const total = totals.get(p) ?? 0;
        const part = percent === null || !total ? null : (w / total) * percent;
        if (part !== null) points = (points ?? 0) + part;
        parts.push({ meter: `${p}.week`, tokens: s.counts.get(p) ?? 0, share: part === null ? null : Math.round(part * 10) / 10 });
      }
      return { tokens: s.tokens, share: points === null ? null : Math.round(points * 10) / 10, parts };
    };
    return {
      meters,
      agents: Object.fromEntries([...agentSums].map(([id, s]) => [id, share(s)])),
      teams: Object.fromEntries([...teamSums].map(([id, s]) => [id, share(s)])),
    };
  }
}

/** The latest limits in a Codex rollout, from the end back. */
export function lastRolloutLimits(path: string): { readings: LimitReading[]; asOf: Date } | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - 4 * 1024 * 1024);
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
      if (!lines[i]!.includes('"rate_limits"')) continue;
      const e = parse(lines[i]!);
      const limits = e?.payload?.rate_limits as Entry | undefined;
      if (e?.payload?.type !== "token_count" || !limits) continue;
      const readings: LimitReading[] = [];
      const credits = codexCredits(limits.credits);
      for (const w of [limits.primary, limits.secondary] as Entry[]) {
        if (w && typeof w.used_percent === "number") readings.push({ usedPercent: w.used_percent, windowMinutes: w.window_minutes, resetsAt: w.resets_at ?? null, ...(credits ? { credits } : {}) });
      }
      const asOf = new Date(String(e.timestamp));
      if (readings.length && Number.isFinite(asOf.getTime())) return { readings, asOf };
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

/** "61,461 left", "unlimited", "some left" or "none left". */
export function creditsLeftText(c: Pick<UsageCredits, "left" | "balance" | "unlimited">): string {
  if (c.unlimited) return "unlimited";
  if (c.left === null) return "unknown";
  if (c.balance !== null) return c.balance > 0 ? `${Math.floor(c.balance).toLocaleString("en-GB")} left` : "none left";
  return c.left ? "some left" : "none left";
}

function parse(line: string): Entry | null {
  try {
    return JSON.parse(line) as Entry;
  } catch {
    return null;
  }
}

const carried = (carry: Buffer[]): number => carry.reduce((n, b) => n + b.length, 0);

/**
 * Every session file of the three harnesses: yields each folder to list and is handed its entries,
 * so the sync scan and the async one walk the same way.
 */
function* walkSessions(roots: UsageRoots): Generator<string, Found[], string[]> {
  const found: Found[] = [];
  // Claude Code: <root>/<project>/<session>.jsonl, and its sub-agents' in <session>/subagents/, counted to the session.
  for (const project of yield roots.claude) {
    const dir = join(roots.claude, project);
    for (const f of yield dir) {
      if (f.endsWith(".jsonl")) found.push({ path: join(dir, f), harness: "claude", sessionId: f.slice(0, -6) });
      else for (const sub of yield join(dir, f, "subagents")) if (sub.endsWith(".jsonl")) found.push({ path: join(dir, f, "subagents", sub), harness: "claude", sessionId: f });
    }
  }
  // Pi: its session is the file's path.
  for (const dir of yield roots.pi) for (const f of yield join(roots.pi, dir)) if (f.endsWith(".jsonl")) found.push({ path: join(roots.pi, dir, f), harness: "pi", sessionId: join(roots.pi, dir, f) });
  // Codex: <root>/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl
  for (const year of yield roots.codex) for (const month of yield join(roots.codex, year)) for (const day of yield join(roots.codex, year, month)) {
    const dir = join(roots.codex, year, month, day);
    for (const f of yield dir) {
      const thread = f.match(/^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/)?.[1];
      if (thread) found.push({ path: join(dir, f), harness: "codex", sessionId: thread });
    }
  }
  return found;
}

async function listAsync(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

