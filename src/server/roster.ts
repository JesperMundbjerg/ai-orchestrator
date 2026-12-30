// Who is in the office: an agent is whatever herdr sees running plus every inbox task not bound to a running agent, kept
// across session restarts by identity. This is the reconcile half of the world: registering a first sighting, reviving, the
// worktree a project is adopted from, the seats in panes the office opened, who leads each team and what everyone is called,
// plus resolving which agent a calling session is. It writes what it learns; the snapshot only shows it (world.ts).

import type { DatabaseSync } from "node:sqlite";
import { afterCommit, atomic } from "./store/atomic.ts";
import { isAbsolute } from "node:path";
import type { InboxState, SessionInput, Team, WorldAgent, WorldState } from "../shared/types.ts";
import type { AgentSource } from "./agent-source.ts";
import type { OfficeInputs } from "./inbox.ts";
import type { Desktops } from "./desktop.ts";
import type { Messages } from "./messages.ts";
import type { Repositories } from "./repositories.ts";
import { MISSING_GRACE_MS, type TeamStore } from "./teamstore.ts";
import { InboxError } from "./errors.ts";
import { FOUNDER } from "./messages.ts";
import { allocateName, NAMES } from "./names.ts";
import { LEAD_WATCH_SESSION } from "./leadwatch.ts";
import { agentId, desktopIdentity, identityOf, liveIdentity, splitIdentity } from "./identity.ts";
import type { Nudges } from "./nudges.ts";

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));

export const NONE: ReadonlySet<string> = new Set();

/** How long a pane opened for a team keeps its record while nothing runs there. */
export const PANE_RECORD_LIFE_MS = 24 * 60 * 60 * 1000;

/** How often an agent's last sighting is written. Names are reused only after days unseen (names.ts NAME_REUSE_MS). */
const LAST_SEEN_WRITE_MS = 60_000;
/**
 * An offline agent nothing holds stays on the floor this long: a task's session after the task last changed or the session
 * last called, a desktop session after it last called (hello, any call, its hooks). Without a bound every session ever seen
 * sits on the floor, and each snapshot costs more as the database ages. Two weeks spans a holiday; a task still waiting on
 * the founder stays regardless, and posting, calling or collecting live brings a session back.
 */
const OFFLINE_MS = 14 * 24 * 60 * 60 * 1000;

type Joined = Omit<WorldAgent, "id" | "name" | "project" | "branch" | "teamId" | "role" | "waitingOnYou" | "doing" | "helpers" | "model" | "sessionName" | "ran"> & { sessionId: string | null };


export interface RosterDeps {
  source: AgentSource | null;
  inbox: () => OfficeInputs;
  now: () => Date;
  repos: Repositories;
  desktops: Desktops;
  teams: TeamStore;
  messages: Messages;
  /** Panes the office does not see yet or any more: an agent being switched to another harness (switch.ts) sets them. */
  hiddenPanes: () => ReadonlySet<string>;
  /** The standing lanes ("project/lane") an agent is the registered running session of (standing.ts). */
  standingHolds: (agent: WorldAgent) => string[];
  /** The office reconciled first, and as it stands. */
  state: () => WorldState;
  snapshot: () => WorldState;
  /** Whatever changed in the office. */
  onChange: (reason: string) => void;
  /** Something the snapshot reads outside the database changed: the next read builds afresh. */
  invalidate: () => void;
  /** Tells someone just made lead what a lead is told (briefs.ts). */
  announceLead: (agentId: string) => void;
  /** The office's reminder ledger: who was told they lead each team (`lead:<team>`). */
  nudges: Nudges;
  /** Who may run while herdr is silent (whereabouts.ts). */
  unseen: () => ReadonlySet<string>;
  /** The agent whose session the office is restarting, when this is that session (sdk/move.ts): herdr may not show it yet. */
  restarting?: (session: SessionInput) => string | null;
}

export class Roster {
  private db: DatabaseSync;
  private source: AgentSource | null;
  private inbox: () => OfficeInputs;
  private now: () => Date;
  private repos: Repositories;
  private desktops: Desktops;
  private store: TeamStore;
  private messages: Messages;
  private hiddenPanes: () => ReadonlySet<string>;
  private standingHolds: (agent: WorldAgent) => string[];
  private readonly startedAt: number;
  private state: () => WorldState;
  private snapshot: () => WorldState;
  private onChange: (reason: string) => void;
  private invalidate: () => void;
  private announceLead: (agentId: string) => void;
  private nudges: Nudges;
  private restarting: NonNullable<RosterDeps["restarting"]>;
  private unseen: () => ReadonlySet<string>;

  constructor(db: DatabaseSync, deps: RosterDeps) {
    this.db = db;
    this.source = deps.source;
    this.inbox = deps.inbox;
    this.now = deps.now;
    this.repos = deps.repos;
    this.desktops = deps.desktops;
    this.store = deps.teams;
    this.messages = deps.messages;
    this.hiddenPanes = deps.hiddenPanes;
    this.standingHolds = deps.standingHolds;
    this.startedAt = this.now().getTime();
    this.state = deps.state;
    this.snapshot = deps.snapshot;
    this.onChange = deps.onChange;
    this.invalidate = deps.invalidate;
    this.announceLead = deps.announceLead;
    this.nudges = deps.nudges;
    this.restarting = deps.restarting ?? (() => null);
    this.unseen = deps.unseen;
  }

  /**
   * Tells the leads the office made itself (appointLeads owes `lead:<team>`) what a lead is told, once the state is
   * settled. One that is no longer its team's lead is not told.
   */
  announceOwed(): void {
    for (const owed of this.nudges.owed("lead")) {
      const teamId = owed.key.slice("lead:".length);
      const lead = this.db.prepare("SELECT 1 FROM world_agents WHERE id = ? AND team_id = ? AND role = 'lead'").get(owed.target, teamId);
      if (lead) this.announce(owed.target, teamId);
      else this.nudges.resolve(owed.key, this.now().getTime());
    }
  }

  /**
   * Tells someone they now lead their team, once per lead (`lead:<team>` in the ledger, said before the notice), so
   * neither a reaction its own notice sets off nor a restart says it twice.
   */
  private announce(agentId: string, teamId: string): void {
    const key = `lead:${teamId}`;
    const said = this.nudges.open(key);
    if (said && said.target === agentId && said.stage >= 1) return;
    this.nudges.say(key, { target: agentId, stage: 1, at: this.now().getTime(), cooldownMs: null });
    this.announceLead(agentId);
  }

  /**
   * Who is in the office and where: the running agents and tasks joined, each with its record (made on a first sighting
   * when `write`), the team it is on (a worktree seen for the first time becomes a project), its seat and its desk.
   * `rows` are the agents' records by identity; `waiting` the tasks the founder is waited on for.
   */
  identify(tasks: InboxState["tasks"], waiting: ReadonlySet<string>, write: boolean): { agents: Joined[]; rows: Map<string, Row>; teams: Team[] } {
    const agents = this.join(tasks, waiting);
    const rows = new Map((this.db.prepare("SELECT * FROM world_agents").all() as Row[]).map((r) => [str(r.identity), r]));
    // Protect the whole snapshot before assigning any name: an old record may return beside a newcomer.
    // Tasks also reserve their agent's name; hidden panes (during a switch) are still running.
    const present = new Set([...agents.map((a) => a.identity), ...(this.source?.live() ?? []).map(liveIdentity)]);
    const protectedIds = new Set([...present].flatMap((identity) => rows.has(identity) ? [str(rows.get(identity)!.id)] : []));
    if (write) {
      // Last seen only names records worth keeping (names.ts reuses one unseen for days): once a minute is plenty,
      // and one write for them all rather than one disk commit per visible agent.
      const now = this.now();
      const lastSeenAt = now.toISOString();
      const stale = new Date(now.getTime() - LAST_SEEN_WRITE_MS).toISOString();
      const due = [...present].flatMap((identity) => {
        const row = rows.get(identity);
        return row && !(str(row.last_seen_at) > stale) ? [row] : [];
      });
      if (due.length) this.db.prepare(`UPDATE world_agents SET last_seen_at = ? WHERE id IN (${due.map(() => "?").join(",")})`)
        .run(lastSeenAt, ...due.map((r) => str(r.id)));
      for (const row of due) row.last_seen_at = lastSeenAt;
      for (const a of agents) if (!rows.has(a.identity)) rows.set(a.identity, this.register(a.identity, rows, protectedIds));
      // Someone you removed stays out while nothing runs behind them; running again brings them back: in herdr, or a desktop
      // session collecting its messages live (which never counts as having run in herdr).
      for (const a of agents) {
        const row = rows.get(a.identity)!;
        if (!a.paneId) {
          if (row.removed && a.status !== "offline") {
            row.removed = 0;
            this.db.prepare("UPDATE world_agents SET removed = 0 WHERE id = ?").run(str(row.id));
          }
          continue;
        }
        const ranIn = this.source?.inOffice?.(a.paneId) ? "office" : "terminal";
        if (row.ran_in !== ranIn) {
          row.ran_in = ranIn;
          this.db.prepare("UPDATE world_agents SET ran_in = ? WHERE id = ?").run(ranIn, str(row.id));
        }
        if (row.removed || !row.ran_at) {
          row.ran_at ??= this.now().toISOString();
          row.removed = 0;
          this.db.prepare("UPDATE world_agents SET ran_at = ?, removed = 0 WHERE id = ?").run(str(row.ran_at), str(row.id));
        }
      }
    }
    // Not reconciled yet (seen since the last reaction): shown once it is, never made up here.
    for (let i = agents.length - 1; i >= 0; i--) {
      const row = rows.get(agents[i]!.identity);
      if (!row || (!agents[i]!.paneId && row.removed)) agents.splice(i, 1);
    }
    // A folder gone missing is held a while; the reconcile that knows who runs may forget it (teamstore.ts).
    const teams = this.store.teams(write, write ? this.runningCwds() : undefined);
    // Someone on a team that is no longer there (forgotten just now, or by another path) is on no team in this pass too,
    // not shown with the old team's id until the next one.
    const known = new Set(teams.map((t) => t.id));
    for (const row of rows.values()) if (row.team_id && !known.has(str(row.team_id))) Object.assign(row, { team_id: null, role: "member" });

    // Working in a project's worktree puts an agent on that project, which is made for a worktree seen for the first time.
    // A worktree a team owns besides its own (a lane) puts the agent on that team instead, and is never made a project.
    if (write) for (const a of agents) {
      const row = rows.get(a.identity)!;
      const checkout = a.cwd ? this.repos.checkout(a.cwd) : null;
      if (row.team_id || !checkout?.linked) continue;
      const team = teams.find((t) => t.path === checkout.top) ?? teams.find((t) => t.worktrees.includes(checkout.top)) ?? this.store.adopt(checkout, teams);
      this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'member' WHERE id = ?").run(team.id, str(row.id));
      Object.assign(row, { team_id: team.id, role: "member" });
    }

    if (write) {
      this.placeInOpenedPanes(agents, rows, teams);
      this.seatLeads(agents, rows, new Set(agents.map((a) => a.identity)));
      this.letGo(agents, rows);
    }
    const seen = new Set(agents.map((a) => a.identity));
    // A standing team keeps its members' desks, and a project its lead's, while they are neither running nor holding a task,
    // unless someone else runs in the same checkout: that one replaced them, so they leave (the record stays, unplaced).
    // A lead is stricter, as a standing team's lead often works in a main checkout other projects' agents run in: it leaves
    // only for a replacement on its own team. A project's offline lead is the other way round and stays while one of that
    // project's own members runs beside it, as that one may take its place and name.
    const running = new Map<string, Set<string>>();
    for (const a of agents) {
      if (!a.paneId || a.status === "offline" || !a.cwd) continue;
      const top = this.repos.top(a.cwd);
      running.set(top, (running.get(top) ?? new Set()).add(str(rows.get(a.identity)?.team_id)));
    }
    for (const row of rows.values()) {
      const team = row.team_id ? teams.find((t) => t.id === row.team_id) : undefined;
      if (!team || row.removed || seen.has(str(row.identity)) || (!team.standing && row.role !== "lead")) continue;
      const [harness, cwd] = splitIdentity(str(row.identity));
      const beside = cwd ? running.get(this.repos.top(cwd)) : undefined;
      if (beside && (row.role !== "lead" || team.standing === beside.has(team.id))) {
        if (write) this.db.prepare("UPDATE world_agents SET team_id = NULL, role = 'member' WHERE id = ?").run(str(row.id));
        Object.assign(row, { team_id: null, role: "member" });
        continue;
      }
      agents.push({ identity: str(row.identity), harness, cwd, status: "offline", title: null, paneId: null, taskIds: [], sessionId: null });
    }
    return { agents, rows, teams };
  }

  /**
   * Someone whose team ended (finished, disbanded, or forgotten when its folder went: teamstore.ts forget) leaves the office
   * once nothing runs behind it, as if the founder had removed it: `removed`, out of `agents`, and what still waits for it
   * fails as gone, its senders told (messages.ts failGone). One still running stays in the lounge, marked, and leaves when it
   * stops. Joining a team again keeps it; running again brings anyone back. Only someone offline leaves, so never a standing
   * lane's session (a lane is held by a running pane, standing.ts) nor anyone with a pane. While herdr is
   * configured but not answering, nobody who may run unseen (whereabouts.ts) leaves.
   */
  private letGo(agents: Joined[], rows: Map<string, Row>): void {
    const marked = [...rows.values()].filter((r) => r.left_team_at);
    if (!marked.length) return;
    const unseen = this.unseen();
    const running = new Set([
      ...(this.source?.live() ?? []).map(liveIdentity),
      ...agents.filter((a) => a.paneId || a.status !== "offline").map((a) => a.identity),
    ]);
    const settled: string[] = [];
    const leaving: string[] = [];
    for (const row of marked) {
      if (row.team_id || row.removed) settled.push(str(row.id));
      else if (!running.has(str(row.identity)) && !unseen.has(str(row.id))) {
        leaving.push(str(row.id));
        row.removed = 1;
      } else continue;
      row.left_team_at = null;
    }
    const ids = (list: string[]) => list.map(() => "?").join(",");
    if (settled.length) this.db.prepare(`UPDATE world_agents SET left_team_at = NULL WHERE id IN (${ids(settled)})`).run(...settled);
    if (!leaving.length) return;
    this.db.prepare(`UPDATE world_agents SET removed = 1, left_team_at = NULL, team_id = NULL, role = 'member' WHERE id IN (${ids(leaving)})`).run(...leaving);
    const gone = new Set(leaving);
    for (let i = agents.length - 1; i >= 0; i--) if (gone.has(str(rows.get(agents[i]!.identity)?.id))) agents.splice(i, 1);
  }

  /**
   * The working folders of every agent running now: every agent herdr shows (panes being switched included), and each
   * desktop session that collects its messages live or called the office within the grace a missing folder is held. While
   * herdr is configured but does not answer, everyone who may run unseen (whereabouts.ts) counts as running where it worked;
   * and none at all until the office has run as long as that grace, since herdr and the office's own sessions answer only
   * after the first reconcile: nothing missing may be forgotten before.
   */
  private runningCwds(): string[] | undefined {
    const now = this.now().getTime();
    const blind = !!this.source && !this.source.available();
    if (blind && now - this.startedAt < MISSING_GRACE_MS) return undefined;
    const unseen = blind ? this.unseen() : null;
    const maybe = unseen ? (this.db.prepare("SELECT id, identity FROM world_agents WHERE removed = 0").all() as Row[]).flatMap((r) => {
      const [, cwd] = splitIdentity(str(r.identity));
      return cwd && unseen.has(str(r.id)) ? [cwd] : [];
    }) : [];
    const herdr = (this.source?.live() ?? []).flatMap((a) => (a.cwd ? [a.cwd] : []));
    const desktops = this.desktops.list().filter((d) => d.listening || now - Date.parse(d.lastSpokeAt) < MISSING_GRACE_MS).map((d) => d.cwd);
    return [...herdr, ...desktops, ...maybe];
  }

  /**
   * An agent placed nowhere that runs in a pane someone on a team opened for its crew (`inbox pane`) joins that
   * team as a member, never its lead. This comes after the worktree rules, so an agent in a project's own worktree
   * or one of its lanes stays where they put it, and the checkout it works in becomes neither a lane nor a project.
   * A record goes once an agent runs in its pane, or a day after the pane was opened.
   */
  private placeInOpenedPanes(agents: Joined[], rows: Map<string, Row>, teams: Team[]): void {
    const cutoff = new Date(this.now().getTime() - PANE_RECORD_LIFE_MS).toISOString();
    this.db.prepare("DELETE FROM pane_teams WHERE opened_at < ?").run(cutoff);
    const opened = new Map((this.db.prepare("SELECT pane_id, team_id FROM pane_teams").all() as Row[]).map((r) => [str(r.pane_id), str(r.team_id)]));
    if (!opened.size) return;
    for (const a of agents) {
      if (!a.paneId || a.status === "offline" || !opened.has(a.paneId)) continue;
      const row = rows.get(a.identity)!;
      const teamId = opened.get(a.paneId)!;
      if (!row.team_id && teams.some((t) => t.id === teamId)) {
        this.db.prepare("UPDATE world_agents SET team_id = ?, role = 'member' WHERE id = ?").run(teamId, str(row.id));
        Object.assign(row, { team_id: teamId, role: "member" });
      }
      this.db.prepare("DELETE FROM pane_teams WHERE pane_id = ?").run(a.paneId);
    }
  }

  /**
   * `inbox pane` run by `session` opened `paneId`: whoever first runs there and is placed nowhere joins the caller's
   * team. Nothing is recorded for a caller on no team.
   */
  paneOpened(session: SessionInput, paneId: unknown): { recorded: boolean } {
    if (typeof paneId !== "string" || !paneId) throw new InboxError(400, "paneOpened needs the new pane's id");
    const team = this.resolve(session).teamId;
    if (!team) return { recorded: false };
    this.db.prepare("INSERT OR REPLACE INTO pane_teams (pane_id, team_id, opened_at) VALUES (?, ?, ?)").run(paneId, team, this.now().toISOString());
    this.onChange("world");
    return { recorded: true };
  }

  /**
   * The agent running in the pane a project's first mate (or a standing team's lead) was started in is its lead, whatever
   * herdr calls it. herdr can lose the name it started the agent with, which makes it a new
   * record; the lead record left offline is folded into it, keeping its name and what was said
   * to it. A lead who is running, such as one you picked, is left alone.
   */
  private seatLeads(agents: Joined[], rows: Map<string, Row>, seen: Set<string>): void {
    const panes = this.db.prepare("SELECT id, lead_pane FROM teams WHERE lead_pane IS NOT NULL").all() as Row[];
    for (const t of panes) {
      const teamId = str(t.id);
      const running = agents.find((a) => a.paneId === str(t.lead_pane) && a.status !== "offline");
      const row = running && rows.get(running.identity);
      if (!row || (row.team_id === teamId && row.role === "lead")) continue;
      const lead = [...rows.values()].find((r) => r.team_id === teamId && r.role === "lead");
      if (lead && seen.has(str(lead.identity))) continue;
      atomic(this.db, () => this.seat(row, teamId, lead ?? null, rows));
    }
  }

  /**
   * Makes `row` the team's lead. With `fold`, the lead record it replaces goes into it: `row`
   * takes its name, and the messages, deliveries and work that were its. Call inside a transaction.
   */
  private seat(row: Row, teamId: string, fold: Row | null, rows?: Map<string, Row>): void {
    if (fold) {
      const [from, to] = [str(fold.id), str(row.id)];
      this.db.prepare("UPDATE OR IGNORE message_deliveries SET agent_id = ? WHERE agent_id = ?").run(to, from);
      this.db.prepare("DELETE FROM message_deliveries WHERE agent_id = ?").run(from);
      this.db.prepare("UPDATE messages SET from_agent_id = ? WHERE from_agent_id = ?").run(to, from);
      this.db.prepare("UPDATE work SET from_agent_id = ? WHERE from_agent_id = ?").run(to, from);
      this.db.prepare("UPDATE work SET reviewer_id = ? WHERE reviewer_id = ?").run(to, from);
      this.db.prepare("DELETE FROM world_agents WHERE id = ?").run(from);
      rows?.delete(str(fold.identity));
      row.name = fold.name;
    }
    this.db.prepare("UPDATE world_agents SET role = 'member' WHERE team_id = ? AND id != ?").run(teamId, str(row.id));
    for (const r of rows?.values() ?? []) if (r.team_id === teamId) r.role = "member";
    this.db.prepare("UPDATE world_agents SET name = ?, team_id = ?, role = 'lead' WHERE id = ?").run(str(row.name), teamId, str(row.id));
    Object.assign(row, { team_id: teamId, role: "lead" });
  }

  /** Agent id → the session key last written for it, so a snapshot writes only what changed. */
  private sessionKeys = new Map<string, string>();
  /**
   * The harness session a running agent's pane has, as herdr reports it (its agent_session), kept per agent id.
   * Only a live pane's session counts: a task's binding names a session nobody may be running.
   */
  recordSession(agentId: string, key: string): void {
    if (this.sessionKeys.get(agentId) === key) return;
    this.db.prepare(`INSERT INTO world_agent_sessions (agent_id, session_key, seen_at) VALUES (?, ?, ?)
      ON CONFLICT (agent_id) DO UPDATE SET session_key = excluded.session_key, seen_at = excluded.seen_at`).run(agentId, key, this.now().toISOString());
    // Inside a transaction (a pipeline decision looks at the world) the write may be rolled back: remember it only once committed.
    afterCommit(this.db, () => this.sessionKeys.set(agentId, key));
  }

  /**
   * Every team with anyone on it has a lead: the one who has been on it longest, preferring someone running.
   * Someone working in one of its lanes is never appointed: they are crew, and only you make one lead.
   */
  appointLeads(world: WorldAgent[], teams: Team[], rows: Map<string, Row>): void {
    const since = (a: WorldAgent) => str(rows.get(a.identity)?.first_seen_at);
    for (const team of teams) {
      const inLane = (a: WorldAgent) => !!a.cwd && team.worktrees.some((w) => a.cwd === w || a.cwd!.startsWith(`${w}/`));
      const members = world.filter((a) => a.teamId === team.id);
      const candidates = members.filter((a) => !inLane(a));
      if (!candidates.length || members.some((a) => a.role === "lead")) continue;
      const lead = [...candidates].sort((a, b) => Number(!a.paneId) - Number(!b.paneId) || since(a).localeCompare(since(b)))[0]!;
      // Only while the team has no lead in the database either: a lead this snapshot does not show (one lead per team is
      // a unique index, schema migration 30) is kept, never doubled.
      if (!this.db.prepare("UPDATE world_agents SET role = 'lead' WHERE id = ? AND NOT EXISTS (SELECT 1 FROM world_agents WHERE team_id = ? AND role = 'lead')")
        .run(lead.id, team.id).changes) continue;
      lead.role = "lead";
      // Owed, durably: told once the state is settled (announceOwed), also if the office restarts before that.
      this.nudges.owe(`lead:${team.id}`, lead.id, this.now().getTime());
    }
  }

  /**
   * The pane (or handle) a calling session runs in: the one it names, or the one whose session it reports. A session the
   * office runs itself keeps its harness's id off its LiveAgent, so its source says whose it is.
   */
  private paneOf(session: SessionInput, live: readonly { paneId: string | null; harness: string; sessionId: string | null }[]): string | undefined {
    if (session.paneId) return session.paneId;
    const running = live.find((a) => a.harness === session.harness && a.sessionId === session.sessionId)?.paneId;
    if (running) return running;
    return session.harness && session.sessionId ? this.source?.handleOf?.(session.harness, session.sessionId) ?? undefined : undefined;
  }

  /** Activity and two-second effort polls need only the caller, not a drawing of the
   * whole office. Follow current presence (including duplicate identities and hidden
   * panes) and the persisted id: a harness switch can keep an id under a new identity.
   * First sightings and task-only callers still take the normal registration path. */
  activityAgent(session: SessionInput): Pick<WorldAgent, "id" | "cwd"> {
    const live = this.join([]);
    const pane = this.paneOf(session, live);
    const agent = pane ? live.find((a) => a.paneId === pane) : undefined;
    if (agent) {
      const row = this.db.prepare("SELECT id FROM world_agents WHERE identity = ? AND removed = 0 AND ran_at IS NOT NULL")
        .get(agent.identity) as Row | undefined;
      if (row) return { id: str(row.id), cwd: agent.cwd };
    }
    return this.resolve(session);
  }

  /**
   * Refuses a call from a session the office has not picked up again since it started: by its folder or its task it could
   * be taken for someone else, and it is not unknown. Nothing was decided, so the same call may be sent again.
   */
  private known(session: SessionInput): void {
    if (this.source?.pickingUp?.(session)) throw new InboxError(503, "the office has just started and is still picking up its sessions, this one too: try again in a few seconds", "office_starting");
  }

  /**
   * Which agent in the office a calling session is: by its herdr pane, by the session herdr
   * reports running, by harness and checkout, or by the inbox task it posted from.
   */
  resolve(session: SessionInput): WorldAgent {
    this.known(session);
    const state = this.state();
    const restarted = this.restarting(session);
    const own = restarted && state.agents.find((a) => a.id === restarted);
    if (own) return own;
    const live = this.source?.live() ?? [];
    const pane = this.paneOf(session, live);
    const task = this.inbox().tasks.find((t) => t.binding.harness === session.harness && t.binding.sessionId === session.sessionId);
    const seated = pane ? state.agents.find((a) => a.paneId === pane) : undefined;
    // A pane a live agent holds is that agent's, even when the office does not seat it right now (a switch hides it):
    // the checkout's unnamed agent, or a task's, would make the caller someone else.
    const holder = !seated && pane ? live.find((a) => a.paneId === pane) : undefined;
    if (holder) throw new InboxError(409, `pane ${pane} is held by ${holder.name ?? holder.harness} but is not seated in the office right now: try again in a moment`);
    const desktop = !seated ? this.desktops.find(session) : null;
    // Calling is running again: it keeps a desktop session on the floor (OFFLINE_MS), and brings back one that aged off it.
    const spoke = desktop ? this.desktops.spoke(desktop) : false;
    const find = (office: WorldState) => seated
      ?? (desktop ? office.agents.find((a) => a.identity === desktopIdentity(desktop.harness, desktop.cwd, desktop.sessionId)) : undefined)
      ?? (session.harness && session.cwd ? office.agents.find((a) => a.identity === identityOf(session.harness!, session.cwd!, "")) : undefined)
      ?? (task ? office.agents.find((a) => a.taskIds.includes(task.id)) : undefined);
    let found = find(state);
    // A session known only by its task is on the floor while it calls, however old the task (OFFLINE_MS).
    if (task && !desktop && !found?.paneId) {
      const identity = found?.identity ?? identityOf(task.binding.harness, task.binding.cwd, task.binding.sessionId);
      if (this.call(identity) && !found) found = find(this.state());
    }
    // A session someone removed (or that left with its team) runs again by calling: it comes back, as one herdr runs does.
    // So does a desktop session that aged off the floor: its call was just noted.
    if (!found && (desktop || task)) {
      const identity = desktop ? desktopIdentity(desktop.harness, desktop.cwd, desktop.sessionId) : identityOf(task!.binding.harness, task!.binding.cwd, task!.binding.sessionId);
      if (this.db.prepare("UPDATE world_agents SET removed = 0 WHERE identity = ? AND removed = 1").run(identity).changes || spoke) {
        this.invalidate();
        found = find(this.state());
      }
    }
    if (!found) throw new InboxError(404, "the office does not know this session: run inside herdr, or post to the inbox first (a session outside herdr: inbox hello)", "unknown_session");
    return found;
  }

  /**
   * Sessions known only by their task that called the office (resolve), by identity: such a session stays on the
   * floor for OFFLINE_MS after its last call, however old its task. In memory: after a restart it is back on
   * its next call. True when this changes who is on the floor.
   */
  private called = new Map<string, number>();
  private call(identity: string): boolean {
    const now = this.now().getTime();
    for (const [id, at] of this.called) if (now - at >= OFFLINE_MS) this.called.delete(id);
    const fresh = !this.called.has(identity);
    this.called.set(identity, now);
    if (fresh) this.invalidate();
    return fresh;
  }

  /**
   * `POST /api/agent/hello`: makes a session outside herdr (a Claude Code desktop session) known to the office
   * without an inbox task. It is placed by the usual rules: one in a linked worktree joins or adopts that worktree's
   * project. A session herdr runs is left as it is. Any other is a desktop session: an agent of its own keyed by its
   * session id (never merged with a herdr agent or another desktop session in the same folder; its tasks are its own),
   * which stays known, and is never replaced as a lead, once its tasks are gone.
   */
  hello(session: SessionInput): { agentId: string; name: string; team: { id: string; name: string; path: string | null; branch: string | null } | null } {
    const me = this.helloAgent(session);
    const team = me.teamId ? this.snapshot().teams.find((t) => t.id === me.teamId) : undefined;
    return { agentId: me.id, name: me.name, team: team ? { id: team.id, name: team.name, path: team.path, branch: team.branch } : null };
  }

  /**
   * `at`: record a desktop session there instead of its own folder, moving one already known elsewhere (its record goes
   * with it). A desktop team's lead is recorded at the repository's main checkout this way (teams.ts createDesktopTeam).
   */
  helloAgent(session: SessionInput, at?: string): WorldAgent {
    if (!session.harness || !session.sessionId || !session.cwd || !isAbsolute(session.cwd)) {
      throw new InboxError(400, "hello needs the session's harness, session id and full working folder", "invalid_request");
    }
    this.known(session);
    const cwd = at ?? session.cwd;
    if (!this.desktops.find(session)) {
      // A session herdr runs is already known by its pane; hello leaves it as it is.
      const live = this.source?.live() ?? [];
      if (session.paneId || live.some((a) => a.harness === session.harness && a.sessionId === session.sessionId)) return this.resolve(session);
      // Anyone else is a desktop session: an agent of its own, keyed by its session id, never one found by its folder,
      // which may be a herdr agent's or another desktop session's.
      this.desktops.register({ harness: session.harness, sessionId: session.sessionId, cwd });
      this.onChange("world");
    } else if (at) {
      this.desktops.move({ harness: session.harness, sessionId: session.sessionId }, at);
      this.onChange("world");
    }
    return this.resolve(session);
  }

  /** Running agents and inbox tasks, joined on their session and merged per identity. */
  join(tasks: InboxState["tasks"], waiting: ReadonlySet<string> = NONE): Joined[] {
    const live = this.source?.live() ?? [];
    const out = new Map<string, Joined>();
    const hidden = this.hiddenPanes();
    for (const a of live) {
      if (hidden.has(a.paneId)) continue;
      const base = liveIdentity(a);
      let identity = base;
      // Two unnamed agents in one checkout are two people.
      for (let n = 2; out.has(identity); n++) identity = `${base}#${n}`;
      out.set(identity, { identity, harness: a.harness, cwd: a.cwd, status: a.status, title: a.title, paneId: a.paneId, taskIds: [], sessionId: a.sessionId, ...(a.stoppedWhy ? { stoppedWhy: a.stoppedWhy } : {}), ...(a.awaitsSignIn ? { awaitsSignIn: a.awaitsSignIn } : {}) });
    }
    const desktops = this.desktops.list();
    const desktopOf = new Map(desktops.map((d) => [`${d.harness}\0${d.sessionId}`, desktopIdentity(d.harness, d.cwd, d.sessionId)]));
    const now = this.now().getTime();
    const recent = new Date(now - OFFLINE_MS).toISOString();
    for (const task of tasks) {
      // The office's own decisions (a stalled team's lead) are asked by nobody in the office.
      if (task.parked || (task.binding.harness === LEAD_WATCH_SESSION.harness && task.binding.sessionId === LEAD_WATCH_SESSION.sessionId)) continue;
      const byPane = task.presence ? [...out.values()].find((a) => a.paneId === task.presence!.paneId) : undefined;
      const known = byPane ?? out.get(desktopOf.get(`${task.binding.harness}\0${task.binding.sessionId}`) ?? identityOf(task.binding.harness, task.binding.cwd, task.binding.sessionId));
      if (!known && task.updatedAt < recent && !waiting.has(task.id) && !((this.called.get(identityOf(task.binding.harness, task.binding.cwd, task.binding.sessionId)) ?? -Infinity) > now - OFFLINE_MS)) continue;
      // A desktop session's task is its own agent's, never that of a herdr agent in the same folder.
      const identity = byPane?.identity ?? desktopOf.get(`${task.binding.harness}\0${task.binding.sessionId}`) ?? identityOf(task.binding.harness, task.binding.cwd, task.binding.sessionId);
      const agent = out.get(identity);
      if (agent) agent.taskIds.push(task.id);
      else out.set(identity, { identity, harness: task.binding.harness, cwd: task.binding.cwd, status: "offline", title: null, paneId: null, taskIds: [task.id], sessionId: task.binding.sessionId });
    }
    // A desktop session is known by its hello, the way a task's session is by its task; herdr never sees it running.
    for (const d of desktops) {
      const identity = desktopIdentity(d.harness, d.cwd, d.sessionId);
      // Collecting its messages live, it is running (free between turns); otherwise it is offline until it next does.
      const status = d.listening ? "idle" : "offline";
      const known = out.get(identity);
      if (known) known.status = status;
      // Offline with no task on the floor, it stays OFFLINE_MS after it last called, as a task's session does.
      else if (d.listening || Date.parse(d.lastSpokeAt) > now - OFFLINE_MS) {
        out.set(identity, { identity, harness: d.harness, cwd: d.cwd, status, title: null, paneId: null, taskIds: [], sessionId: d.sessionId });
      }
    }
    return [...out.values()];
  }

  private register(identity: string, known: Map<string, Row>, protectedIds: ReadonlySet<string>): Row {
    const start = parseInt(agentId(identity).slice(0, 8), 16) % NAMES.length;
    const { name, retired } = allocateName([...known.values()].map((r) => ({
      id: str(r.id), name: str(r.name), teamId: r.team_id ? str(r.team_id) : null, lastSeenAt: str(r.last_seen_at),
    })), protectedIds, start, this.now().getTime());
    const at = this.now().toISOString();
    const row = { id: agentId(identity), identity, name, team_id: null, role: "member", first_seen_at: at, last_seen_at: at };
    // Retiring the old display name and giving it to the newcomer are one durable change.
    // Message senders remain agent ids, never names.
    atomic(this.db, () => {
      if (retired) this.db.prepare("UPDATE world_agents SET name = ? WHERE id = ?").run(retired.name, retired.id);
      this.db.prepare("INSERT INTO world_agents (id, identity, name, role, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(row.id, identity, name, row.role, at, at);
    });
    if (retired) for (const old of known.values()) if (old.id === retired.id) old.name = retired.name;
    return row;
  }

  /**
   * Gives an agent a name only it may hold, a standing lane's (panenames.ts): whoever has it now,
   * running or a kept record, gets a newcomer's name instead, in the same durable change.
   */
  claimName(id: string, name: string): void {
    const rows = this.db.prepare("SELECT * FROM world_agents").all() as Row[];
    const records = rows.map((r) => ({ id: str(r.id), name: str(r.name), teamId: r.team_id ? str(r.team_id) : null, lastSeenAt: str(r.last_seen_at) }));
    const kept = new Set(records.map((r) => r.id));
    atomic(this.db, () => {
      for (const other of rows.filter((r) => str(r.id) !== id && str(r.name).toLowerCase() === name.toLowerCase())) {
        const fresh = allocateName(records, kept, parseInt(str(other.id).slice(0, 8), 16) % NAMES.length, this.now().getTime()).name;
        records.push({ id: str(other.id), name: fresh, teamId: null, lastSeenAt: "" });
        this.db.prepare("UPDATE world_agents SET name = ? WHERE id = ?").run(fresh, str(other.id));
      }
      this.db.prepare("UPDATE world_agents SET name = ? WHERE id = ?").run(name, id);
    }, { onCommit: () => this.onChange("world") });
  }

  /** Renames an agent, or seats it in a team. A team has at most one lead. */
  /**
   * `takeName`: making it the lead also folds in the lead it replaces, which must not be running:
   * it takes that lead's name and what was said to it, and the old record goes.
   */
  updateAgent(id: string, patch: { name?: string; teamId?: string | null; role?: string; takeName?: boolean }): WorldAgent {
    const row = this.db.prepare("SELECT * FROM world_agents WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new InboxError(404, `no agent ${id}`);
    if (patch.takeName) return this.takeOver(row);
    if (patch.name !== undefined && !patch.name.trim()) throw new InboxError(400, "an agent needs a name");
    if (patch.name?.trim().toLowerCase() === FOUNDER) throw new InboxError(400, `"${FOUNDER}" is how agents address you`);
    if (patch.name !== undefined && (this.db.prepare("SELECT id, name FROM world_agents WHERE id != ?").all(id) as Row[])
      .some((other) => str(other.name).toLowerCase() === patch.name!.trim().toLowerCase())) {
      throw new InboxError(409, `there is already an agent called ${patch.name.trim()}`);
    }
    if (patch.teamId) this.store.team(patch.teamId);
    if (patch.role !== undefined && patch.role !== "lead" && patch.role !== "member") throw new InboxError(400, `role must be lead or member`);
    const teamId = patch.teamId === undefined ? (row.team_id ? str(row.team_id) : null) : patch.teamId;
    const wasLead = row.role === "lead" && (row.team_id ? str(row.team_id) : null) === teamId;
    // Leaving a team drops the lead role with it.
    const role = !teamId ? "member" : patch.role ?? (patch.teamId !== undefined && patch.teamId !== row.team_id ? "member" : str(row.role));
    atomic(this.db, () => {
      if (role === "lead") this.db.prepare("UPDATE world_agents SET role = 'member' WHERE team_id = ? AND id != ?").run(teamId, id);
      this.db
        .prepare("UPDATE world_agents SET name = coalesce(?, name), team_id = ?, role = ? WHERE id = ?")
        .run(patch.name?.trim() ?? null, teamId, role, id);
    }, { onCommit: () => {
      // Someone made lead is told what a lead is told, once it is so, however the founder or the office made it so.
      if (role === "lead" && !wasLead) this.announce(id, teamId!);
      // No longer this team's lead: becoming it again is told again.
      else if (row.role === "lead" && row.team_id && !(role === "lead" && teamId === str(row.team_id))) {
        if (this.nudges.open(`lead:${str(row.team_id)}`)?.target === id) this.nudges.resolve(`lead:${str(row.team_id)}`, this.now().getTime());
      }
      this.onChange("world");
    } });
    return this.agent(id);
  }

  private takeOver(row: Row): WorldAgent {
    const id = str(row.id);
    const agents = this.state().agents;
    const me = agents.find((a) => a.id === id);
    const teamId = row.team_id ? str(row.team_id) : null;
    if (!me || !teamId) throw new InboxError(409, "only someone on a project can take over its lead");
    const lead = agents.find((a) => a.teamId === teamId && a.role === "lead" && a.id !== id);
    if (!lead) throw new InboxError(409, `${me.name}'s project has no other lead whose name it could take`);
    if (lead.status !== "offline") throw new InboxError(409, `${lead.name} is running, so ${me.name} cannot take their place and name`);
    const fold = this.db.prepare("SELECT * FROM world_agents WHERE id = ?").get(lead.id) as Row;
    atomic(this.db, () => this.seat(row, teamId, fold), { onCommit: () => {
      this.announce(id, teamId);
      this.onChange("world");
    } });
    return this.agent(id);
  }

  /**
   * Takes someone nobody runs out of the office. What it said and handed over keeps it as the
   * sender; messages still waiting for it are dropped, after their senders are told. If it led a team, the team's longest-standing
   * running member leads it next. Refused while it runs, since herdr would bring it straight back.
   */
  removeAgent(id: string): void {
    const agent = this.agent(id);
    const held = this.standingGuard(agent);
    if (held) throw new InboxError(409, held);
    if (agent.paneId || agent.status !== "offline") {
      throw new InboxError(409, `${agent.name} is running in herdr. Close it there first; only someone nothing runs behind can be removed.`);
    }
    this.messages.removing(id, this.snapshot());
    atomic(this.db, () => {
      this.db.prepare("DELETE FROM message_deliveries WHERE agent_id = ? AND state != 'delivered'").run(id);
      this.db.prepare("UPDATE world_agents SET removed = 1, team_id = NULL, role = 'member' WHERE id = ?").run(id);
    }, { onCommit: () => this.onChange("world") });
  }

  /**
   * Why closing, removing or switching `agent` would cut a project's standing lane off, naming
   * what still waits for it; null when it holds none (a lane recovered onto a replacement is not its).
   */
  standingGuard(agent: WorldAgent): string | null {
    const holds = this.standingHolds(agent);
    if (!holds.length) return null;
    const waiting = this.messages.waitingFor(agent.id);
    return `${agent.name} is the standing ${holds.join(" and ")} session${waiting ? ` and ${waiting} ${waiting === 1 ? "message waits" : "messages wait"} for it` : ""}; recover the lane onto its replacement first (inbox lane recover)`;
  }

  /** One agent, reconciled first: it is what a change answers with, and a change may have just placed or appointed it. */
  agent(id: string): WorldAgent {
    const found = this.state().agents.find((a) => a.id === id);
    if (!found) throw new InboxError(404, `no agent ${id}`);
    return found;
  }
}
