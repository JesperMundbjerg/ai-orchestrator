// The marker-cards demo's scene, shared by the runner (run.ts, for looking at it by hand) and the evidence script
// (test/marker-cards.browser.mjs). It starts no office: the caller starts an isolated scratch office through
// scripts/lib/scratch-office.ts and passes its URL. The agent's side is the real CLI (`inbox comment …`) against that
// office, scripted lines and no model; the founder's markers are sent as the page's widget sends them.

import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const LESSON_PATH = "/lessons/kepler-1";
export const media = (name: string) => join(HERE, name);

/** Serves the stand-in lesson page and its orbit drawing on its own port: another origin than the office's. */
export function serveLesson(port: number): Promise<Server> {
  const files: Record<string, [string, string]> = {
    [LESSON_PATH]: ["lesson.html", "text/html; charset=utf-8"],
    "/lessons/orbit.js": ["orbit.js", "text/javascript; charset=utf-8"],
  };
  const server = createServer((req, res) => {
    const file = files[new URL(req.url ?? "/", "http://x").pathname];
    if (!file) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": file[1], "cache-control": "no-store" });
    res.end(readFileSync(join(HERE, file[0])));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

async function call<T>(url: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(url + path, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json() as T & { error?: string };
  if (!res.ok) throw new Error(`${method} ${path}: ${out.error}`);
  return out;
}

/** A standing team "Cosmology" whose lead is the session the agent's CLI speaks for (claude / s-lead, in leadCwd). */
export async function seedTeam(url: string, home: string): Promise<{ teamId: string; leadCwd: string }> {
  const leadCwd = join(home, "lead");
  mkdirSync(leadCwd, { recursive: true });
  await call(url, "POST", "/api/agent/items", { session: { harness: "claude", sessionId: "s-lead", cwd: leadCwd }, project: { name: "lessons" }, item: { type: "milestone", fixed: "Lesson chapter 2 drafted.", title: "Kepler chapter drafted" } });
  const team = await call<{ id: string }>(url, "POST", "/api/world/teams", { name: "Cosmology", standing: true, purpose: "The planets lessons" });
  const world = await call<{ agents: Array<{ id: string; cwd: string | null }> }>(url, "GET", "/api/world");
  const lead = world.agents.find((a) => a.cwd === leadCwd)!;
  await call(url, "PATCH", `/api/world/agents/${lead.id}`, { teamId: team.id, role: "lead", name: "Ada" });
  return { teamId: team.id, leadCwd };
}

/** The founder's marker, sent as the page's widget sends it (same request, page context from the stand-in's origin). */
export async function founderMarker(url: string, teamId: string, pageOrigin: string, input: { text: string; kind: string; meta: Record<string, unknown>; anchor?: string }): Promise<string> {
  const page = { url: `${pageOrigin}${LESSON_PATH}`, title: "Kepler's first law · lesson stand-in", selector: input.anchor ? `#${input.anchor}` : "#stage", viewport: "1280x800" };
  const out = await call<{ id: string }>(url, "POST", `/api/page-comments/teams/${teamId}/comments`, { text: input.text, kind: input.kind, page, openUrl: `${pageOrigin}${LESSON_PATH}#${input.anchor ?? "stage"}`, meta: input.meta });
  return out.id;
}

export type Inbox = (args: string[]) => string;
const as = ["--harness", "claude", "--session", "s-lead"];

/** Reads what waits unread for the agent about a comment, as its landing script does. The CLI exits with 3 when there was something. */
const read = (inbox: Inbox, id: string): string => {
  try { return inbox(["comment", "unread", id, ...as]); } catch (err) {
    const { status, stdout } = err as { status?: number; stdout?: string };
    if (status !== 3) throw err;
    return stdout ?? "";
  }
};
/** Calls a comment fixed as an agent does: what is new about it read first, since fixed over an unread word is refused. */
const markFixed = (inbox: Inbox, id: string, args: string[]): string => {
  read(inbox, id);
  return inbox(["comment", "fixed", id, ...args, ...as]);
};

/** The agent's scripted lines, each an `inbox comment …` call. */
export const agent = {
  read, markFixed,
  /** A finding with an image and a video. */
  finding: (inbox: Inbox, id: string) => inbox(["comment", "reply", id,
    "The star is drawn at the centre of the ellipse. Kepler's first law puts it at a focus, so the planet speeds up and slows down around empty space.",
    "--title", "Finding: the star is not at a focus", "--image", media("orbit-centre.png"), "--caption", "Now: the star at the centre, the focus ringed",
    "--video", media("orbit-centre.webm"), "--caption", "One orbit as the page draws it", ...as]),
  /** The answer to the founder's reply, as a question with options. */
  question: (inbox: Inbox, id: string) => inbox(["comment", "ask", id,
    "What: move the star to the left focus, and how far? Why: the law says focus, and the page says centre. Gain: the speed-up near the star makes sense. Architecture: one constant in the orbit drawing.",
    "--title", "Where should the star go?",
    "--option", "Real eccentricity: the star at the true focus, a strongly squashed orbit as in the text",
    "--option", "Gentler orbit: a rounder ellipse, the star at its focus, easier to read on phones",
    "--recommend", "Real eccentricity", ...as]),
  /** Fixed, please check: the fix with its still. */
  fixed: (inbox: Inbox, id: string) => markFixed(inbox, id, ["--commit", "4c1d2e9a7b", "--note", "The star now sits at the left focus.",
    "--explain", "The orbit drawing takes the focus from the ellipse (√(a² − b²)) instead of its centre.",
    "--title", "Fixed: please check", "--image", media("orbit-focus.png"), "--caption", "After: the star at the left focus"]),
  /** A plan for the chapter the founder wants to plan, offered as a choice. */
  plan: (inbox: Inbox, id: string) => inbox(["comment", "ask", id,
    "What: how chapter 3 (equal areas) should open. Why: you asked to plan it here. Gain: the reader sees the law before the formula. Architecture: one new stage, the orbit drawing reused.",
    "--title", "Plan: chapter 3, equal areas",
    "--option", "Show it first: the swept areas shaded live on the orbit, the formula after",
    "--option", "Formula first: state the law, then a still with two equal areas",
    "--option", "A game: the reader drags the planet and races the clock",
    "--recommend", "Show it first", ...as]),
  /** Working on the chosen plan. */
  working: (inbox: Inbox, id: string) => inbox(["comment", "reply", id, "Good: I'll draft the live shading first and post a short video here when it runs.", ...as]),
};
