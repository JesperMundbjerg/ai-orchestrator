// The office's own small window on the Mac (founder, 2026-12-26: it goes away on the office page, comes back when they leave
// it, and has no header; DESIGN "The small window"). A tiny program of the office's (panel.swift) draws only the page at
// /mini/panel, in a window without a bar that floats over every app and never takes the keyboard. Every rule is here: whether
// it shows, where it stands, what a click opens, and the program's life. The two talk in lines of JSON over the program's own
// stdin and stdout, so nothing new listens anywhere, and the program ends when that pipe closes, however the office ended.
// Only the live office offers it; a scratch office may, invisibly and off screen, when its test asks for that.

import { spawn, type ChildProcess } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { MINI_KINDS, miniHash, type MiniTab, type MiniTabAnswer, type MiniTarget, type MiniWindowState } from "../../shared/miniwindow.ts";
import { buildPanel, swiftCompiler } from "./build.ts";
import { NO_PLACES, placeFor, putDown, type Places, type Screen } from "./place.ts";
import { MiniTabs } from "./tabs.ts";

const ON = "mini-window.on";
const PLACES = "mini-window.places";
export const SIZE = { w: 300, h: 110 };
/** After the founder left the office page, before it shows. */
export const SHOW_AFTER_MS = 1_000;
/** A new office waits this long for its tabs to say whether the founder is in one. */
export const SETTLE_MS = 6_000;
/** Chrome is brought forward; a tab that comes into sight by then opens the card, else a new one does. */
export const NEW_TAB_AFTER_MS = 1_500;
/** Its page is drawn well within this, or something is wrong with it. */
export const READY_MS = 20_000;
/** Ended by itself more often than this within the window: it stays down until the founder tries again. */
const CRASHES = 3;
const CRASH_WINDOW_MS = 10 * 60_000;

export type PanelMode = "screen" | "offscreen";
export interface MiniWindowDeps {
  db: DatabaseSync;
  /** Where the program is compiled to. */
  dir: string;
  /** The office's own address, the only one the window loads and opens. */
  url: string;
  /** null: this office offers none. */
  mode: PanelMode | null;
  changed: () => void;
  log: (line: string) => void;
  compiler?: () => Promise<string | null>;
  build?: (dir: string, compiler: string) => Promise<string>;
  run?: (program: string, args: string[]) => ChildProcess;
}

/** None of the office's environment but what a Mac program needs. */
const runPanel = (program: string, args: string[]): ChildProcess => spawn(program, args, {
  stdio: ["pipe", "pipe", "pipe"],
  env: Object.fromEntries(["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "__CF_USER_TEXT_ENCODING"].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]!]]))),
});

export class MiniWindow {
  private d: Required<MiniWindowDeps>;
  private compilerAt: Promise<string | null> | null = null;
  private building: Promise<string> | null = null;
  private tabs = new MiniTabs();
  private child: ChildProcess | null = null;
  private phase: MiniWindowState["state"] = "off";
  private problem: string | null = null;
  private ready = false;
  private shown = false;
  private screens: Screen[] = [];
  private crashes: number[] = [];
  private stopped = false;
  /** Tells a start that was overtaken (turned off and on, stopped) from the current one. */
  private round = 0;
  private settledAt = 0;
  private timers: Partial<Record<"show" | "expire" | "tab" | "again" | "ready", ReturnType<typeof setTimeout>>> = {};

  constructor(deps: MiniWindowDeps) {
    this.d = { compiler: swiftCompiler, build: buildPanel, run: runPanel, ...deps };
  }

  // ---- The founder's switch.

  async state(): Promise<MiniWindowState> {
    if (!await this.compiler()) return { offered: false, on: false, state: "off" };
    return { offered: true, on: this.on(), state: this.phase, ...(this.problem ? { problem: this.problem } : {}) };
  }

  async set(on: boolean): Promise<MiniWindowState> {
    if (!await this.compiler()) return this.state();
    this.keep(ON, on);
    this.crashes = [];
    if (on) { this.settledAt = Date.now() + SETTLE_MS; this.launch(); } else this.end();
    this.d.changed();
    return this.state();
  }

  /** With the office: shown again when the founder had left it on. */
  start(): void {
    this.settledAt = Date.now() + SETTLE_MS;
    if (this.d.mode && this.on()) void this.compiler().then((c) => { if (c && !this.stopped) this.launch(); });
  }

  stop(): void {
    this.stopped = true;
    this.end();
  }

  // ---- The office's tabs, and the window's page (whose clicks come through the program).

  report(tab: MiniTab): MiniTabAnswer {
    if (!this.d.mode || !this.on()) return { on: false, open: null };
    const open = this.tabs.report(tab, Date.now());
    if (open) this.clear("tab");
    if (tab.viewing) this.settledAt = 0;
    this.follow();
    return { on: true, open };
  }

  /** A click: the browser comes forward, and the office tab that then is in sight opens it, or else a new tab does. */
  open(target: MiniTarget): void {
    if (!this.tabs.ask(target, Date.now())) return;
    this.tell({ do: "front" });
    this.clear("tab");
    const elsewhere = () => {
      const left = this.tabs.take();
      if (left) this.tell({ do: "tab", url: `${this.d.url}/${miniHash(left)}` });
    };
    if (!this.tabs.any()) return elsewhere();
    this.timers.tab = setTimeout(elsewhere, NEW_TAB_AFTER_MS);
    // A tab that is in sight already hears of it here and asks.
    this.d.changed();
  }

  /** Hidden at once while the founder is in the office; shown a moment after they left it. */
  private follow(): void {
    this.clear("expire");
    const now = Date.now();
    const until = this.tabs.viewingUntil(now);
    if (until !== null) {
      this.clear("show");
      this.timers.expire = setTimeout(() => this.follow(), until - now + 1);
      if (this.shown) { this.shown = false; this.tell({ do: "hide" }); }
      // The app in front now is the browser the office is in: a click brings that one forward.
      else this.tell({ do: "here" });
      return;
    }
    if (this.shown || !this.ready || this.timers.show) return;
    this.timers.show = setTimeout(() => {
      delete this.timers.show;
      if (!this.ready || this.tabs.viewing(Date.now())) return;
      this.shown = true;
      this.tell({ do: "show" });
    }, Math.max(SHOW_AFTER_MS, this.settledAt - now));
  }

  // ---- The program's life.

  private launch(): void {
    if (this.child || this.stopped || !this.d.mode || this.phase === "starting") return;
    this.clear("again");
    const round = ++this.round;
    this.phase = "starting";
    this.problem = null;
    void (async () => {
      const compiler = (await this.compiler())!;
      // Turned off and on while it compiles: the one compile serves both.
      const program = await (this.building ??= this.d.build(this.d.dir, compiler).finally(() => { this.building = null; }));
      if (round !== this.round || this.stopped) return;
      this.follows(this.d.run(program, [this.d.mode!, `${this.d.url}/mini/panel`, `${program}.lock`]));
    })().catch((err: Error) => { if (round === this.round) this.fail(`The small window could not be made: ${err.message}`); });
  }

  private follows(child: ChildProcess): void {
    this.child = child;
    let line = "", said = "";
    child.stdout!.setEncoding("utf8").on("data", (text: string) => {
      const lines = (line + text).split("\n");
      line = lines.pop()!.slice(-10_000);
      for (const l of lines) if (this.child === child) this.hear(l);
    });
    child.stderr!.setEncoding("utf8").on("data", (text: string) => { said = (said + text).slice(-500); });
    // A program that just ended refuses the last line said to it.
    child.stdin!.on("error", () => {});
    let over = false;
    const ended = (why: string) => {
      if (over) return;
      over = true;
      if (this.child !== child) return;
      this.child = null;
      this.gone();
      const now = Date.now();
      this.crashes = [...this.crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
      this.d.log(`small window: it ended by itself (${why})${said ? `: ${said.trim().split("\n").at(-1)}` : ""}`);
      if (this.crashes.length >= CRASHES) return this.fail("The small window keeps closing by itself");
      this.phase = "off";
      this.timers.again = setTimeout(() => { if (this.on()) this.launch(); }, 2_000 * this.crashes.length);
    };
    child.once("error", (err) => ended(err.message));
    child.once("exit", (code, signal) => ended(signal ?? `code ${code}`));
    this.timers.ready = setTimeout(() => {
      if (this.child !== child) return;
      this.end();
      this.fail("The small window's page did not open");
    }, READY_MS);
  }

  private hear(line: string): void {
    let m: Record<string, unknown>;
    try { m = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    if (m.say === "ready") {
      this.ready = true;
      this.clear("ready");
      this.phase = "running";
      this.d.changed();
      this.follow();
    } else if (m.say === "screens") {
      this.screens = m.screens as Screen[];
      this.place();
    } else if (m.say === "moved") {
      this.keep(PLACES, putDown(this.screens, this.places(), { x: Number(m.x), y: Number(m.y), ...SIZE }));
      this.place();
    } else if (m.say === "open" && MINI_KINDS.includes(m.kind as MiniTarget["kind"]) && typeof m.id === "string") {
      this.open({ kind: m.kind as MiniTarget["kind"], id: m.id });
    } else if (m.say === "off") void this.set(false);
    else if (m.say === "log") this.d.log(`small window: ${String(m.text).slice(0, 300)}`);
  }

  private place(): void {
    const at = placeFor(this.screens, this.places(), SIZE);
    if (at) this.tell({ do: "place", ...at });
  }

  private tell(line: Record<string, unknown>): void {
    if (this.child?.stdin?.writable) this.child.stdin.write(`${JSON.stringify(line)}\n`);
  }

  /** Closing its pipe ends it at once; one that does not listen is stopped. */
  private end(): void {
    const child = this.child;
    this.round++;
    this.child = null;
    this.phase = "off";
    this.problem = null;
    this.clear("again");
    this.gone();
    if (!child) return;
    child.stdin?.end();
    const kill = setTimeout(() => child.kill("SIGKILL"), 2_000);
    kill.unref();
    child.once("exit", () => clearTimeout(kill));
  }

  private gone(): void {
    this.ready = this.shown = false;
    this.tabs.take();
    for (const name of ["show", "expire", "tab", "ready"] as const) this.clear(name);
  }

  private fail(problem: string): void {
    this.phase = "failed";
    this.problem = problem;
    this.d.log(`small window: ${problem}`);
    if (!this.stopped) this.d.changed();
  }

  private clear(name: keyof MiniWindow["timers"]): void {
    clearTimeout(this.timers[name]);
    delete this.timers[name];
  }

  private compiler(): Promise<string | null> {
    return this.compilerAt ??= this.d.mode ? this.d.compiler().catch(() => null) : Promise.resolve(null);
  }

  // ---- What is kept over restarts.

  private on(): boolean { return this.kept(ON) === true; }
  private places(): Places { return (this.kept(PLACES) as Places | null) ?? NO_PLACES; }

  private kept(key: string): unknown {
    const row = this.d.db.prepare("SELECT value FROM office_settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : null;
  }

  private keep(key: string, value: unknown): void {
    this.d.db.prepare("INSERT INTO office_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key, JSON.stringify(value), new Date().toISOString());
  }
}

/** The window's page may read what it shows from the office and nothing else: no other address, no route that changes anything. */
export function panelHeaders(host: string): Record<string, string> {
  const reads = ["/api/state", "/api/permissions", "/api/page-comments", "/api/events"].map((p) => `http://${host}${p}`).join(" ");
  return {
    "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src ${reads}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-cache",
  };
}
