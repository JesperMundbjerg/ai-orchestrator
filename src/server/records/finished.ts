// What finishing a project keeps, so it can be revived (founder decisions 8 and 10, 2026-12-16; sdk-host DESIGN §12.2).
//
// Before this, finishing removed the team row and the agents kept only `left_team_at`; their sessions survived as a hash
// (`world_agent_sessions.session_key`), which nothing can resume. Now a finish records:
// - `finished_projects`: the team's name, purpose, repository, worktree, branch, base, the branch tip and the landing
//   branch's head at finish, its lead and when; and a git ref `refs/office/finished/<team id>` at the tip, so the tip
//   outlives its branch (deleted once merged), a squash or rebase on landing, and `git gc`;
// - `finished_sessions`, one per agent on the team: its harness, how it ran (herdr, desktop), its raw resume token (the
//   Claude session id), model, effort, working folder, branch, the digest of the lead brief the office gives it, and its
//   transcript copy (records/transcripts.ts) with the copy's bytes and sha256.
//
// The raw resume token and the copy's path sit beside an agent id here, and only here and in `transcript_copies`: a
// deliberate change to db.ts's rule that a raw session id is never stored beside an agent id (DESIGN "A finished project
// keeps…"), because a revive needs it. No route, run, world payload or log line serializes them; the view the office shows of them (teams.ts `finishedProjects`) drops them.
//
// The resume pointer per agent adapts infinitary's crewmateResume/crewmateResumeToken (src/core/orchestrator/crewSession.ts
// 167-196), commit 97945c37, MIT © 2026 Infinitary Labs, Inc. (THIRD_PARTY_NOTICES.md): a token per harness, kept with the
// agent it resumes, never guessed.

import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { sessionKey } from "../db.ts";
import type { Harness, Team, WorldAgent } from "../../shared/types.ts";
import type { LiveAgent } from "../agent-source.ts";
import type { DesktopSession } from "../desktop.ts";
import { desktopIdentity, splitIdentity } from "../identity.ts";
import { git } from "../worktrees.ts";
import type { Transcripts } from "./transcripts.ts";

/** The ref a finished project's tip is kept under. */
export const finishedRef = (teamId: string): string => `refs/office/finished/${teamId}`;

/** How an agent ran: in a herdr pane, as a desktop session, or (later) held by the office through the SDK. */
export type Backend = "herdr" | "desktop" | "sdk";

/** One agent of a finishing project, as the office saw it before anything closed. */
export interface FinishedSession {
  agentId: string;
  name: string;
  role: WorldAgent["role"];
  harness: Harness;
  backend: Backend;
  /** The raw token its harness resumes by (Claude's session id); null when the office never learned it. */
  resumeToken: string | null;
  model: string | null;
  effort: string | null;
  cwd: string | null;
  branch: string | null;
  /** sha256 of the lead brief the office gives this agent (briefs.ts leadStartFor); null for crew, whose briefs are their lead's. */
  briefSha: string | null;
  copyPath: string | null;
  copyBytes: number | null;
  copySha256: string | null;
  copiedAt: string | null;
}

/** A finishing project, gathered before anything closes and written with the team's removal. */
export interface FinishedProject {
  teamId: string;
  name: string;
  purpose: string;
  repoRoot: string | null;
  path: string | null;
  branch: string | null;
  /** Where the branch left its landing branch: their merge base at finish. */
  base: string | null;
  tipSha: string | null;
  landing: string | null;
  landingSha: string | null;
  leadAgentId: string | null;
  ref: string | null;
  finishedAt: string;
  sessions: FinishedSession[];
  /** The team it was revived as (teams.ts revive), and when; null until then. */
  revivedTeamId?: string | null;
  revivedAt?: string | null;
}

/** What a record needs of an agent; one the office no longer draws (its pane closed) has only its stored record. */
export type FinishingAgent = Pick<WorldAgent, "id" | "identity" | "name" | "harness" | "cwd" | "branch" | "paneId" | "role"> & Partial<Pick<WorldAgent, "model" | "effort">>;

export interface GatherInput {
  team: Team;
  /** Everyone on the team the office draws, and anyone working in its folders; the team's other members are read here. */
  agents: FinishingAgent[];
  live: LiveAgent[];
  desktops: DesktopSession[];
  repoRoot: string | null;
  landing: { ref: string; name: string } | null;
  /** The lead brief the office gives an agent now; null when it gives none. */
  briefOf: (agentId: string) => string | null;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (v == null ? null : String(v));
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export class FinishedRecords {
  private db: DatabaseSync;
  private transcripts: Transcripts | null;
  private now: () => Date;

  constructor(db: DatabaseSync, transcripts: Transcripts | null, now: () => Date = () => new Date()) {
    this.db = db;
    this.transcripts = transcripts;
    this.now = now;
  }

  /**
   * Who ran on the project and how to resume each, read while its panes are still open. A session is known by, in order:
   * its live herdr pane, its desktop session, or the session the office last saw the agent run (`world_agent_sessions`,
   * a hash) matched against the sessions whose transcripts the office copies. Nothing is guessed: no match is null.
   */
  gather(input: GatherInput): FinishedProject {
    const { team, repoRoot, landing } = input;
    const rev = (ref: string): string | null => {
      if (!repoRoot) return null;
      try { return git(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) || null; } catch { return null; }
    };
    const tipSha = team.branch ? rev(`refs/heads/${team.branch}`) : null;
    const landingSha = landing ? rev(landing.ref) : null;
    let base: string | null = null;
    if (repoRoot && tipSha && landingSha) {
      try { base = git(repoRoot, ["merge-base", tipSha, landingSha]) || null; } catch { base = null; }
    }
    const seen = new Set<string>();
    const sessions: FinishedSession[] = [];
    // A member the office no longer draws (nothing runs behind it) is still on the team in its stored record.
    const stored = (this.db.prepare("SELECT id, identity, name, role FROM world_agents WHERE team_id = ? AND removed = 0 ORDER BY first_seen_at").all(team.id) as Row[])
      .map((r): FinishingAgent => {
        const [harness, cwd] = splitIdentity(String(r.identity));
        return { id: String(r.id), identity: String(r.identity), name: String(r.name), harness, cwd, branch: null, paneId: null, role: String(r.role) as WorldAgent["role"] };
      });
    for (const a of [...input.agents, ...stored]) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      const live = a.paneId ? input.live.find((l) => l.paneId === a.paneId && l.harness === a.harness) : undefined;
      const desktop = input.desktops.find((d) => d.harness === a.harness && desktopIdentity(d.harness, d.cwd, d.sessionId) === a.identity);
      // An SDK session the office runs itself is known by its own record (its live entry never carries the raw id): by its
      // handle while it runs; once ended, only when no other session of the agent is known.
      const ownSession = !!a.paneId?.startsWith("sdk:");
      const herdrToken = ownSession ? null : live?.sessionId ?? desktop?.sessionId ?? this.lastSession(a);
      const sdk = herdrToken ? null : this.sdkSession(a);
      const token = sdk ? sdk.sessionId : herdrToken;
      const brief = a.role === "lead" ? input.briefOf(a.id) : null;
      const cwd = sdk?.cwd ?? a.cwd;
      sessions.push({
        agentId: a.id, name: a.name, role: a.role, harness: a.harness,
        backend: sdk || ownSession ? "sdk" : desktop && !live ? "desktop" : "herdr",
        resumeToken: token ?? null,
        model: a.model?.id ?? sdk?.model ?? null, effort: a.effort?.current ?? sdk?.effort ?? null, cwd, branch: a.branch ?? (cwd && cwd.startsWith(team.path ?? "\0") ? team.branch : null),
        briefSha: brief ? sha256(brief) : null,
        copyPath: null, copyBytes: null, copySha256: null, copiedAt: null,
      });
    }
    const lead = sessions.find((s) => s.role === "lead") ?? null;
    return {
      teamId: team.id, name: team.name, purpose: team.purpose, repoRoot, path: team.path, branch: team.branch, base, tipSha,
      landing: landing?.name ?? null, landingSha, leadAgentId: lead?.agentId ?? null, ref: null, finishedAt: this.now().toISOString(), sessions,
    };
  }

  /**
   * Brings each session's transcript copy up to date (its panes are closed by now, so this is its last turn) and records
   * the copy's path, size and sha256. A copy that cannot be made leaves the session without one; the finish goes on.
   */
  async copy(project: FinishedProject): Promise<void> {
    if (!this.transcripts) return;
    for (const s of project.sessions) {
      if (s.harness !== "claude" || !s.resumeToken) continue;
      this.transcripts.seen({ harness: "claude", sessionId: s.resumeToken, cwd: s.cwd });
      const outcome = await this.transcripts.copy("claude", s.resumeToken).catch(() => null);
      const copy = this.transcripts.get("claude", s.resumeToken);
      if (!copy || !outcome || copy.bytes === 0 || copy.state === "purged") continue;
      s.copyPath = copy.path;
      s.copyBytes = copy.bytes;
      s.copySha256 = await fileSha256(copy.path).catch(() => null);
      s.copiedAt = copy.copiedAt;
    }
  }

  /** Keeps the tip under `refs/office/finished/<team id>`, before its branch may be deleted. */
  pin(project: FinishedProject): void {
    if (!project.repoRoot || !project.tipSha) return;
    const ref = finishedRef(project.teamId);
    try {
      git(project.repoRoot, ["update-ref", ref, project.tipSha]);
      project.ref = ref;
    } catch {
      project.ref = null;
    }
  }

  /** Writes the project and its sessions; called inside the transaction that forgets the team. */
  write(project: FinishedProject): void {
    const p = project;
    this.db.prepare(`INSERT OR REPLACE INTO finished_projects (team_id, name, purpose, repo_root, path, branch, base, tip_sha, landing, landing_sha, lead_agent_id, ref, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(p.teamId, p.name, p.purpose, p.repoRoot, p.path, p.branch, p.base, p.tipSha, p.landing, p.landingSha, p.leadAgentId, p.ref, p.finishedAt);
    this.db.prepare("DELETE FROM finished_sessions WHERE team_id = ?").run(p.teamId);
    const insert = this.db.prepare(`INSERT INTO finished_sessions (team_id, agent_id, name, role, harness, backend, resume_token, model, effort, cwd, branch, brief_sha, copy_path, copy_bytes, copy_sha256, copied_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const s of p.sessions) {
      insert.run(p.teamId, s.agentId, s.name, s.role, s.harness, s.backend, s.resumeToken, s.model, s.effort, s.cwd, s.branch, s.briefSha, s.copyPath, s.copyBytes, s.copySha256, s.copiedAt);
    }
  }

  /** One finished project with everything a revive needs, raw tokens included; never served. */
  project(teamId: string): FinishedProject | null {
    const r = this.db.prepare("SELECT * FROM finished_projects WHERE team_id = ?").get(teamId) as Row | undefined;
    if (!r) return null;
    const sessions = (this.db.prepare("SELECT * FROM finished_sessions WHERE team_id = ? ORDER BY role = 'lead' DESC, name").all(teamId) as Row[]).map((s): FinishedSession => ({
      agentId: String(s.agent_id), name: String(s.name), role: String(s.role) as FinishedSession["role"], harness: String(s.harness) as Harness,
      backend: String(s.backend) as Backend, resumeToken: str(s.resume_token), model: str(s.model), effort: str(s.effort), cwd: str(s.cwd),
      branch: str(s.branch), briefSha: str(s.brief_sha), copyPath: str(s.copy_path), copyBytes: s.copy_bytes == null ? null : Number(s.copy_bytes),
      copySha256: str(s.copy_sha256), copiedAt: str(s.copied_at),
    }));
    return {
      teamId: String(r.team_id), name: String(r.name), purpose: String(r.purpose ?? ""), repoRoot: str(r.repo_root), path: str(r.path), branch: str(r.branch),
      base: str(r.base), tipSha: str(r.tip_sha), landing: str(r.landing), landingSha: str(r.landing_sha), leadAgentId: str(r.lead_agent_id),
      ref: str(r.ref), finishedAt: String(r.finished_at), sessions, revivedTeamId: str(r.revived_team_id), revivedAt: str(r.revived_at),
    };
  }

  /** Every finished project's team id, newest first. */
  ids(): string[] {
    return (this.db.prepare("SELECT team_id FROM finished_projects ORDER BY finished_at DESC").all() as Row[]).map((r) => String(r.team_id));
  }

  /** Records that the project came back as `teamId`. */
  markRevived(id: string, teamId: string): void {
    this.db.prepare("UPDATE finished_projects SET revived_team_id = ?, revived_at = ? WHERE team_id = ?").run(teamId, this.now().toISOString(), id);
  }

  /** The session the office last saw `agent` run in a pane, when its transcript is one the office copies. */
  /**
   * The agent's SDK session (sdk_sessions, sdk/sessions.ts): the one behind its handle `sdk:<id>` while it runs, else its
   * newest record, ended or cut, of the same harness. Its raw session id is the resume token, read here and kept only in
   * the finished record.
   */
  private sdkSession(agent: FinishingAgent): { sessionId: string | null; cwd: string; model: string | null; effort: string | null } | null {
    const cols = "session_id, cwd, model, effort, harness";
    const handle = agent.paneId?.startsWith("sdk:") ? agent.paneId.slice(4) : null;
    const row = (handle
      ? this.db.prepare(`SELECT ${cols} FROM sdk_sessions WHERE id = ?`).get(handle)
      : this.db.prepare(`SELECT ${cols} FROM sdk_sessions WHERE agent_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(agent.id)) as Row | undefined;
    if (!row || String(row.harness) !== agent.harness) return null;
    return { sessionId: str(row.session_id), cwd: String(row.cwd), model: str(row.model), effort: str(row.effort) };
  }

  private lastSession(agent: FinishingAgent): string | null {
    const row = this.db.prepare("SELECT session_key FROM world_agent_sessions WHERE agent_id = ?").get(agent.id) as Row | undefined;
    if (!row || !this.transcripts) return null;
    const key = String(row.session_key);
    return this.transcripts.list().find((c) => c.harness === agent.harness && sessionKey(c.harness, c.sessionId) === key)?.sessionId ?? null;
  }
}

function fileSha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
}
