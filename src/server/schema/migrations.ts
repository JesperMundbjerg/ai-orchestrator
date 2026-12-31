// Schema, part 2: the one ordered list of migrations (MIGRATIONS) and the feature migrations in it.
// Only src/server/schema/ holds DDL: services never create or alter tables.
import type { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import type { Harness } from "../../shared/types.ts";
import { desktopIdentity, identityOf, splitIdentity } from "../identity.ts";
import { addColumn, adoptLegacy } from "./legacy.ts";
import { packReceipt } from "../pipelines/receipts.ts";

/**
 * Every schema change, in order: migration N is MIGRATIONS[N - 1] and brings `PRAGMA user_version` to N (db.ts runs
 * them, one transaction each). APPEND ONLY: a database records how many it has had, so renumbering, reordering or
 * editing a shipped entry re-runs or skips steps on existing databases. No DDL lives anywhere else; runtime recovery
 * (an interrupted send) belongs to the owning service, never here.
 */
export const MIGRATIONS: ReadonlyArray<(db: DatabaseSync) => void> = [adoptLegacy, (db) => {
  addColumn(db, "messages", "replay_scope", "TEXT");
  addColumn(db, "messages", "replay_fingerprint", "TEXT");
  addColumn(db, "messages", "replay_work", "TEXT");
  addColumn(db, "replies", "replay_fingerprint", "TEXT");
}, (db) => {
  addColumn(db, "replies", "claim_transport", "TEXT CHECK (claim_transport IN ('pane', 'integration', 'legacy'))");
  addColumn(db, "replies", "claim_owner", "TEXT");
  // Old claims did not record their transport. Never guess that they are safe to reroute.
  db.exec("UPDATE replies SET claim_transport = 'legacy' WHERE claimed_at IS NOT NULL AND claim_transport IS NULL");
}, (db) => {
  addColumn(db, "agent_switches", "effect", "TEXT");
  addColumn(db, "agent_switches", "brief_state", "TEXT CHECK (brief_state IN ('queued', 'sending', 'delivered', 'uncertain'))");
  // Pre-upgrade opening rows may already have allocated a pane whose result was lost.
  // With no intent ledger we must not assume that opening is safe to replay.
  db.exec(`UPDATE agent_switches SET effect = 'legacy_handoff' WHERE step = 'waiting';
    UPDATE agent_switches SET effect = 'opening' WHERE step = 'opening' AND new_pane IS NULL;
    UPDATE agent_switches SET effect = 'starting' WHERE step = 'starting';`);
  db.exec("UPDATE agent_switches SET effect = 'briefing', brief_state = 'uncertain' WHERE step = 'briefing'");
}, (db) => {
  db.exec(`CREATE TABLE IF NOT EXISTS auto_approve (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
  ); INSERT OR IGNORE INTO auto_approve (singleton, enabled) VALUES (1, 0);`);
}, (db) => {
  // Snapshot counts and first-image lookup must search one item's revision, not scan all evidence.
  db.exec("CREATE INDEX IF NOT EXISTS evidence_item_revision_kind ON evidence (item_id, revision, kind)");
}, migratePipelines, (db) => {
  // adoptLegacy gained these after databases had already passed it, so they need a migration of their own.
  addColumn(db, "world_agents", "story_prompt", "INTEGER");
  addColumn(db, "world_agents", "story_asked", "INTEGER");
}, (db) => {
  // When the founder put an item at the back of their queue; NULL for every existing item.
  addColumn(db, "items", "backed_at", "TEXT");
}, retainPipelineHistory, migrateWaivers, (db) => {
  // Inbox automation became a choice of Off, Approve all or QA answers; an Approve all that is on stays Approve all.
  addColumn(db, "auto_approve", "mode", "TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'approve_all', 'qa'))");
  addColumn(db, "auto_approve", "qa_agent_id", "TEXT");
  // The last founder answer (event id) the QA agent has learned from.
  addColumn(db, "auto_approve", "qa_learned_through", "INTEGER NOT NULL DEFAULT 0");
  db.exec("UPDATE auto_approve SET mode = CASE WHEN enabled = 1 THEN 'approve_all' ELSE 'off' END");
  // Who answered: NULL is the founder; the QA agent's answers and the founder's overrides of them are marked.
  addColumn(db, "replies", "answered_by", "TEXT CHECK (answered_by IN ('approve_all', 'qa_agent', 'qa_override'))");
}, (db) => {
  // In manual mode the QA agent's answer is only a prediction of the founder's: never a reply, never delivered.
  // One per revision, compared with the founder's own answer; \`judged\` is the QA agent's verdict on answers in words.
  db.exec(`CREATE TABLE IF NOT EXISTS qa_predictions (
    item_id TEXT NOT NULL REFERENCES items(id), revision INTEGER NOT NULL, agent_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('choose', 'answer', 'accept', 'request_changes')), choice TEXT, text TEXT NOT NULL,
    reason TEXT NOT NULL, learnings TEXT NOT NULL, at TEXT NOT NULL,
    judged TEXT CHECK (judged IN ('match', 'mismatch')), judged_at TEXT,
    PRIMARY KEY (item_id, revision)
  )`);
}, (db) => {
  // The QA agent the office started itself (JSON), so it closes only that one when the founder picks another model or none.
  addColumn(db, "auto_approve", "qa_started", "TEXT");
}, (db) => {
  // The office's Pi pause on a project's lane-routing override (lanerouting.ts): one row per override
  // while paused, and each key it changed with its earlier override value (NULL: the key was absent)
  // and the value it wrote, both as JSON, so lifting restores them after a restart too.
  db.exec(`CREATE TABLE IF NOT EXISTS lane_routing_pauses (
    override TEXT PRIMARY KEY, project TEXT NOT NULL, started_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lane_routing_paused (
    override TEXT NOT NULL REFERENCES lane_routing_pauses(override), section TEXT NOT NULL CHECK (section IN ('runtimes', 'lanes')),
    lane TEXT NOT NULL, previous TEXT, written TEXT NOT NULL, PRIMARY KEY (override, section, lane)
  );`);
}, migrateCaptureLeases, (db) => {
  // The QA agent feature was removed. Automation is Off or Approve all again, kept in `enabled`: a database that was in
  // QA answers comes out Off. Its tables and columns go; every reply, item and event stays, and the history still
  // tells an automatic answer from the founder's by its event. An automatic answer not yet delivered is never sent
  // as the founder's own: it is marked stale and the item waits for the founder again.
  const has = (table: string, column: string) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (has("auto_approve", "mode")) db.exec("UPDATE auto_approve SET enabled = CASE WHEN mode = 'approve_all' THEN 1 ELSE 0 END");
  if (has("replies", "answered_by")) {
    const pending = db.prepare("SELECT DISTINCT item_id FROM replies WHERE answered_by = 'qa_agent' AND state = 'queued'").all().map((r) => String(r.item_id));
    db.exec("UPDATE replies SET state = 'stale' WHERE answered_by = 'qa_agent' AND state = 'queued'");
    for (const id of pending) {
      if (!db.prepare("SELECT 1 FROM replies WHERE item_id = ? AND state = 'queued'").get(id)) {
        db.prepare("UPDATE items SET state = 'needs_attention' WHERE id = ? AND state = 'answer_queued'").run(id);
      }
    }
  }
  db.exec("DROP TABLE IF EXISTS qa_predictions");
  for (const [table, column] of [["auto_approve", "mode"], ["auto_approve", "qa_agent_id"], ["auto_approve", "qa_learned_through"], ["auto_approve", "qa_started"], ["replies", "answered_by"]] as const) {
    if (has(table, column)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}, migratePageComments, migrateLeaseCapacity, (db) => {
  // A milestone says in one or two sentences what was fixed, apart from its short context. Empty for every existing item.
  addColumn(db, "items", "fixed", "TEXT NOT NULL DEFAULT ''");
}, (db) => {
  // 21: the harness session an agent id last ran, as herdr reported it for its live pane (a sessionKey, never the raw id).
  // The only proof that a new agent id is the same session as an old one: pipeline steps follow it (pipelines/assignee.ts).
  db.exec(`CREATE TABLE IF NOT EXISTS world_agent_sessions (
    agent_id TEXT PRIMARY KEY,
    session_key TEXT NOT NULL,
    seen_at TEXT NOT NULL
  )`);
}, (db) => {
  // 22: a page comment marked fixed with a commit not yet on its team's integration branch waits here (status
  // stays working) until that commit is reachable from the branch; then it turns fixed (pagecomments.ts).
  addColumn(db, "page_comments", "landing_commit", "TEXT");
  addColumn(db, "page_comments", "landing_branch", "TEXT");
  addColumn(db, "page_comments", "landing_repo", "TEXT");
}, (db) => {
  // 23: a session outside herdr collects its messages over HTTP (messages.ts `pending`). A queued delivery it was handed
  // stays queued but is the integration's from then on: the herdr typist never types it, and it is handed out again until
  // acknowledged. A pane attempt is the 'sending' state, never handed out. NULL for every existing delivery.
  addColumn(db, "message_deliveries", "claim_transport", "TEXT CHECK (claim_transport IN ('integration'))");
  addColumn(db, "message_deliveries", "claimed_at", "TEXT");
}, (db) => {
  // 24: when a page comment turned fixed (pagecomments.ts): set as it becomes fixed, directly or when its waiting landing
  // flips it, cleared if it leaves fixed. updated_at is not that time (verification and edits move it). BACKFILL: a comment
  // that is already fixed gets its updated_at, the best time the old rows hold (an upper bound, never earlier than the truth).
  addColumn(db, "page_comments", "fixed_at", "TEXT");
  db.exec("UPDATE page_comments SET fixed_at = updated_at WHERE status = 'fixed' AND fixed_at IS NULL");
}, (db) => {
  // 25: still wrong reopens the same page comment (pagecomments.ts verify): each attempt the founder sent back is kept here,
  // in order (n from 1), with what the comment said of it then. released_at/release_note: the founder released without
  // it (it leaves the awaiting list until it turns fixed again). NULL for every existing comment; old follow-up chains stay.
  db.exec(`CREATE TABLE IF NOT EXISTS page_comment_attempts (
    comment_id TEXT NOT NULL REFERENCES page_comments(id), n INTEGER NOT NULL,
    commit_sha TEXT, note TEXT, url TEXT, fixed_at TEXT, by_name TEXT,
    verdict TEXT NOT NULL CHECK (verdict IN ('still-wrong')), verdict_note TEXT, judged_at TEXT NOT NULL,
    PRIMARY KEY (comment_id, n)
  )`);
  addColumn(db, "page_comments", "released_at", "TEXT");
  addColumn(db, "page_comments", "release_note", "TEXT");
}, (db) => {
  // 26: what each agent was last given of its team's merge instruction (unlanded.ts), so a later unlanded reminder can name the
  // merge file instead of repeating it. Kept per agent and checkout, past any one unlanded state; digest is of the text as delivered.
  db.exec(`CREATE TABLE IF NOT EXISTS unlanded_merge_told (
    agent_id TEXT NOT NULL,
    checkout TEXT NOT NULL,
    digest TEXT NOT NULL,
    PRIMARY KEY (agent_id, checkout)
  )`);
}, (db) => {
  // 27: indexes for hot-path lookups (events by kind; the work list by state and age; an agent's deliveries; a run's files and
  // bindings, for their foreign keys), and replies.automatic: 1 for an answer the office queued itself (approve all), so
  // founderDecision reads the reply instead of scanning events. BACKFILL: the rule founderDecision used, any reply.queued
  // event by the system naming the reply, so old automatic answers (approve all's, the removed QA agent's) stay automatic.
  db.exec(`CREATE INDEX IF NOT EXISTS events_kind ON events (kind);
    CREATE INDEX IF NOT EXISTS work_state_updated ON work (state, updated_at);
    CREATE INDEX IF NOT EXISTS deliveries_agent ON message_deliveries (agent_id);
    CREATE INDEX IF NOT EXISTS pipeline_files_run ON pipeline_files (run_id);
    CREATE INDEX IF NOT EXISTS pipeline_item_bindings_run ON pipeline_item_bindings (run_id);`);
  addColumn(db, "replies", "automatic", "INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1))");
  db.exec(`UPDATE replies SET automatic = 1 WHERE id IN (SELECT json_extract(detail, '$.deliveryId') FROM events
    WHERE kind = 'reply.queued' AND actor = 'system')`);
}, (db) => {
  // 28: how far the usage scanner (usage.ts) read each session file, and what it found there, so a restart goes on
  // from there instead of reading a week of transcripts again. ino tells a replaced file; buckets are hourly tallies
  // per provider (JSON), seen the recent reply keys Claude Code repeats (JSON). Rows go when a file leaves the week.
  db.exec(`CREATE TABLE IF NOT EXISTS usage_files (
    path TEXT PRIMARY KEY, harness TEXT NOT NULL, session_id TEXT NOT NULL, cwd TEXT,
    ino INTEGER NOT NULL, size INTEGER NOT NULL, offset INTEGER NOT NULL, skipping INTEGER NOT NULL,
    last_total REAL NOT NULL, buckets TEXT NOT NULL, seen TEXT NOT NULL
  )`);
}, officeTables, oneLeadPerTeam, nudgeLedger, compactPipelines, pageCommentThreads, (db) => {
  // 34: a declined or answered page comment waits for the founder's OK (pagecomments.ts verify) before it is done: awaits_ack
  // is when it was closed that way, cleared by the OK. NULL for every existing comment: old declines and answers stay done.
  addColumn(db, "page_comments", "awaits_ack", "TEXT");
}, (db) => {
  // 35: when a project's folder, or a lane's, was first seen missing (teamstore.ts): the team keeps it for a grace period
  // instead of forgetting it at once, and a restart goes on counting from then. NULL while the folder is there.
  addColumn(db, "teams", "missing_since", "TEXT");
  addColumn(db, "team_worktrees", "missing_since", "TEXT");
}, itemMessages, teamLeavers, markerCards, crewWorktrees, messageThreads, transcriptCopies, finishedRecords, revivedProjects, transcriptGenerations, sdkSessions, sdkSessionNames, sdkPermissions, sessionTalk, crewReports, itemThreads, officeNotices, officeSettings, crewWrites, commentTurns, runRecords, sdkSessionHooks, sdkSessionCarryOns, runTalkCounts, itemMarkers, pageCommentTiming, pipelineLandReports, testSuites, sdkSessionCutTry, messageFyi, commentReads, messageUrgent, agentRanIn, sdkSessionUsageStop, agentTurnEnded, commentWorkStart, sessionPrograms, leaseAlone, commentMoves, captureHolds];

// ── feature migrations, by number ────────────────────────────────────────────────────────────────

/** Append-only migration 7: migration 5 is approve-all, 6 indexes evidence. */
export function migratePipelines(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_pipelines (
      team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
      repo_root TEXT, graph TEXT, layout TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 0, layout_revision INTEGER NOT NULL DEFAULT 0,
      protected INTEGER NOT NULL DEFAULT 0 CHECK (protected IN (0, 1)), observed_hash TEXT
    );
    CREATE TABLE IF NOT EXISTS pipeline_runs (
      id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      snapshot TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pipeline_runs_team ON pipeline_runs (team_id, created_at);
    CREATE TABLE IF NOT EXISTS pipeline_files (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
      file TEXT NOT NULL, sha256 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pipeline_requests (client_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pipeline_work_bindings (
      work_id TEXT NOT NULL REFERENCES work(id) ON DELETE CASCADE, round INTEGER NOT NULL,
      run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL,
      PRIMARY KEY (work_id, round)
    );
    CREATE TABLE IF NOT EXISTS pipeline_item_bindings (
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
      run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL,
      PRIMARY KEY (item_id, revision)
    );
  `);
}

/**
 * Append-only migration 10: run history outlives its team. Migration 7 cascaded a team's
 * deletion (finishing, merging, or a checkout seen missing) into its runs, their files and
 * bindings. Runs keep their original team as provenance without a foreign key, and list in
 * `ledger_team_id`'s Runs (a merge moves that, never the provenance). Nothing cascades from a
 * run any more. SQLite cannot drop a foreign key in place, and dropping a parent table with
 * foreign keys on deletes its children, so the children are copied and dropped first.
 */
export function retainPipelineHistory(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE pipeline_runs_kept (
      id TEXT PRIMARY KEY, team_id TEXT NOT NULL, ledger_team_id TEXT NOT NULL,
      snapshot TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO pipeline_runs_kept (id, team_id, ledger_team_id, snapshot, created_at)
      SELECT id, team_id, team_id, snapshot, created_at FROM pipeline_runs;
    CREATE TABLE pipeline_files_kept (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES pipeline_runs_kept(id),
      file TEXT NOT NULL, sha256 TEXT NOT NULL
    );
    INSERT INTO pipeline_files_kept SELECT id, run_id, file, sha256 FROM pipeline_files;
    CREATE TABLE pipeline_work_bindings_kept (
      work_id TEXT NOT NULL REFERENCES work(id) ON DELETE CASCADE, round INTEGER NOT NULL,
      run_id TEXT NOT NULL REFERENCES pipeline_runs_kept(id), fingerprint TEXT NOT NULL,
      PRIMARY KEY (work_id, round)
    );
    INSERT INTO pipeline_work_bindings_kept SELECT work_id, round, run_id, fingerprint FROM pipeline_work_bindings;
    CREATE TABLE pipeline_item_bindings_kept (
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
      run_id TEXT NOT NULL REFERENCES pipeline_runs_kept(id), fingerprint TEXT NOT NULL,
      PRIMARY KEY (item_id, revision)
    );
    INSERT INTO pipeline_item_bindings_kept SELECT item_id, revision, run_id, fingerprint FROM pipeline_item_bindings;
    DROP TABLE pipeline_files; DROP TABLE pipeline_work_bindings; DROP TABLE pipeline_item_bindings; DROP TABLE pipeline_runs;
    ALTER TABLE pipeline_runs_kept RENAME TO pipeline_runs;
    ALTER TABLE pipeline_files_kept RENAME TO pipeline_files;
    ALTER TABLE pipeline_work_bindings_kept RENAME TO pipeline_work_bindings;
    ALTER TABLE pipeline_item_bindings_kept RENAME TO pipeline_item_bindings;
    CREATE INDEX pipeline_runs_team ON pipeline_runs (team_id, created_at);
    CREATE INDEX pipeline_runs_ledger ON pipeline_runs (ledger_team_id, created_at);
  `);
}

/** Migration 11: the founder-only repair waiver ledger (pipelines/waiver.ts). */
export function migrateWaivers(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS pipeline_waivers (
    id TEXT PRIMARY KEY, repo_common TEXT NOT NULL, repo_root TEXT NOT NULL,
    ref TEXT NOT NULL, target_ref TEXT NOT NULL, candidate TEXT NOT NULL, base TEXT NOT NULL,
    diff_stat TEXT NOT NULL, diff_sha256 TEXT NOT NULL, reason TEXT NOT NULL,
    requested_by TEXT NOT NULL, requested_team_id TEXT, requester_role TEXT NOT NULL CHECK (requester_role IN ('lead', 'crew')),
    client_id TEXT NOT NULL, fingerprint TEXT NOT NULL, item_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('requested', 'granted', 'refused', 'used', 'expired')),
    requested_at TEXT NOT NULL, decided_at TEXT, decided_reply TEXT, expires_at TEXT NOT NULL,
    used_at TEXT, used_by TEXT, used_until TEXT,
    UNIQUE (requested_by, client_id)
  );
  CREATE INDEX IF NOT EXISTS pipeline_waivers_target ON pipeline_waivers (repo_common, ref, candidate);
  CREATE INDEX IF NOT EXISTS pipeline_waivers_item ON pipeline_waivers (item_id);`);
}

/** Migration 16: the office-run capture lease's tables (leases.ts). */
export function migrateCaptureLeases(db: DatabaseSync): void {
  db.exec(`
    -- One row per repository (its Git common dir) and resource, held or free. The hold limit lives here too.
    CREATE TABLE IF NOT EXISTS capture_leases (
      repo TEXT NOT NULL, resource TEXT NOT NULL, root TEXT NOT NULL,
      hold_ms INTEGER,
      lease_id TEXT, holder_id TEXT, holder_name TEXT, run_id TEXT, run_team_id TEXT, reason TEXT,
      queued_at TEXT, granted_at TEXT, expires_at TEXT,
      PRIMARY KEY (repo, resource)
    );
    -- Who waits, in order (seq). An entry's lease id becomes the lease's id when it is granted.
    CREATE TABLE IF NOT EXISTS capture_lease_queue (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      repo TEXT NOT NULL, resource TEXT NOT NULL, lease_id TEXT NOT NULL,
      agent_id TEXT NOT NULL, agent_name TEXT NOT NULL, run_id TEXT, run_team_id TEXT, reason TEXT,
      joined_at TEXT NOT NULL,
      UNIQUE (repo, resource, agent_id)
    );
  `);
}

/**
 * Migration 19. Capacity: how many agents may hold one lease at once (default 1, so nothing changes until a
 * lead sets it). Holders move out of the single holder columns of capture_leases into a table
 * of their own, one row per holder in grant order; the queue keeps its shape. Idempotent.
 */
export function migrateLeaseCapacity(db: DatabaseSync): void {
  const columns = (): string[] => db.prepare("PRAGMA table_info(capture_leases)").all().map((c) => String(c.name));
  if (!columns().includes("capacity")) db.exec("ALTER TABLE capture_leases ADD COLUMN capacity INTEGER NOT NULL DEFAULT 1");
  db.exec(`
    -- Who holds a lease now, in grant order (seq). A holder's lease id is the one it had in the queue.
    CREATE TABLE IF NOT EXISTS capture_lease_holders (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      repo TEXT NOT NULL, resource TEXT NOT NULL, lease_id TEXT NOT NULL,
      agent_id TEXT NOT NULL, agent_name TEXT NOT NULL, run_id TEXT, run_team_id TEXT, reason TEXT,
      queued_at TEXT, granted_at TEXT NOT NULL, expires_at TEXT NOT NULL,
      UNIQUE (repo, resource, agent_id)
    );
  `);
  if (!columns().includes("holder_id")) return;
  db.exec(`INSERT OR IGNORE INTO capture_lease_holders (repo, resource, lease_id, agent_id, agent_name, run_id, run_team_id, reason, queued_at, granted_at, expires_at)
    SELECT repo, resource, lease_id, holder_id, COALESCE(holder_name, ''), run_id, run_team_id, reason, queued_at, COALESCE(granted_at, ''), COALESCE(expires_at, '')
    FROM capture_leases WHERE holder_id IS NOT NULL AND lease_id IS NOT NULL ORDER BY granted_at`);
  for (const column of ["lease_id", "holder_id", "holder_name", "run_id", "run_team_id", "reason", "queued_at", "granted_at", "expires_at"]) {
    db.exec(`ALTER TABLE capture_leases DROP COLUMN ${column}`);
  }
}

/** Migration 18: the page-comment queue (pagecomments.ts). One row per comment: what the page sent, where it stands, and the message that carried it. */
export function migratePageComments(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS page_comments (
      id TEXT PRIMARY KEY,
      team_id TEXT NOT NULL,
      text TEXT NOT NULL,
      page TEXT NOT NULL,
      origin TEXT,
      open_url TEXT,
      fixed_url TEXT,
      meta TEXT,
      images TEXT,
      status TEXT NOT NULL,
      note TEXT,
      commit_sha TEXT,
      by_name TEXT,
      message_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      client_id TEXT UNIQUE,
      fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS page_comments_team ON page_comments (team_id, created_at);
    CREATE INDEX IF NOT EXISTS page_comments_open ON page_comments (status);
  `);
  ensurePageCommentColumns(db);
}

/** kind, group, question/answer, edits, follow-up links and the founder's check: added when missing, by migration 18 and again by 29. */
export function ensurePageCommentColumns(db: DatabaseSync): void {
  const have = new Set((db.prepare("PRAGMA table_info(page_comments)").all() as Array<{ name: string }>).map((c) => String(c.name)));
  if (!have.size) return;
  const columns: Array<[string, string]> = [
    ["kind", "TEXT"], ["group_id", "TEXT"], ["question", "TEXT"], ["answer", "TEXT"], ["revision", "INTEGER NOT NULL DEFAULT 0"],
    ["follows_up", "TEXT"], ["verification", "TEXT"], ["verified_at", "TEXT"],
  ];
  for (const [name, type] of columns) if (!have.has(name)) db.exec(`ALTER TABLE page_comments ADD COLUMN ${name} ${type}`);
  db.exec(`
    CREATE INDEX IF NOT EXISTS page_comments_group ON page_comments (group_id);
    CREATE INDEX IF NOT EXISTS page_comments_follows ON page_comments (follows_up);
  `);
}

/**
 * Migration 29: the tables services used to create in their constructors on every start, outside user_version
 * (world.ts desktop_sessions, finish-cleanup.ts office_workspaces, leadrole.ts, unlanded-merge.ts, unlanded.ts
 * unlanded_watch and its hold columns, switch-handoff.ts) and page_comments' later columns (pagecomments.ts).
 * IDEMPOTENT: every database already past 28 has run those constructors, so each table and column is created
 * only when missing, with the very statements the constructors used; a database that has them all is unchanged.
 */
export function officeTables(db: DatabaseSync): void {
  // Sessions outside herdr (a Claude Code desktop session) that said hello: known like a task's session, without a task.
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_sessions (
      harness TEXT NOT NULL,
      session_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      registered_at TEXT NOT NULL,
      last_spoke_at TEXT NOT NULL,
      PRIMARY KEY (harness, session_id)
    )`);
  // When the session last collected its messages live (`POST /api/agent/messages` mode live): while fresh it is running.
  addColumn(db, "desktop_sessions", "listener_seen_at", "TEXT");
  // Workspaces herdr opened beside a project's worktree when the office made it, by team: finishing the project closes them.
  db.exec(`CREATE TABLE IF NOT EXISTS office_workspaces (
    workspace_id TEXT NOT NULL,
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    repo_root TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, team_id)
  )`);
  // A team's lead role and merge instruction: text, or a file path (leadrole.ts, unlanded-merge.ts).
  db.exec(`CREATE TABLE IF NOT EXISTS team_lead_roles (
      team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
      text TEXT NOT NULL DEFAULT '',
      path TEXT NOT NULL DEFAULT ''
    )`);
  db.exec(`CREATE TABLE IF NOT EXISTS team_merge_instructions (
      team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
      text TEXT NOT NULL DEFAULT '',
      path TEXT NOT NULL DEFAULT ''
    )`);
  // Unlanded work per checkout (unlanded.ts): the state seen, its escalation latches, and the hold on it.
  db.exec(`CREATE TABLE IF NOT EXISTS unlanded_watch (
      checkout TEXT PRIMARY KEY,
      state_key TEXT NOT NULL,
      first_seen INTEGER NOT NULL,
      agent_at INTEGER,
      lead_at INTEGER,
      founder_at INTEGER
    )`);
  for (const [name, type] of [["hold_reason", "TEXT"], ["hold_by", "TEXT"], ["held_at", "INTEGER"], ["resume_at", "INTEGER"]] as const) {
    addColumn(db, "unlanded_watch", name, type);
  }
  // A switch whose handoff the office writes itself (switch-handoff.ts).
  db.exec(`CREATE TABLE IF NOT EXISTS agent_switch_handoffs (
    switch_id TEXT PRIMARY KEY REFERENCES agent_switches(id),
    mode TEXT NOT NULL CHECK (mode IN ('factual'))
  )`);
  ensurePageCommentColumns(db);
}

/**
 * Migration 30: a team has at most one lead, held by the schema (a partial unique index), not only by the code that
 * demotes before it promotes (world.ts). REPAIR FIRST, deterministically, losing nothing: of a team's several leads the
 * one kept is the one not removed, then the one seen most recently (the likeliest to be running and acting as lead),
 * then the one seen first (the office's own rule, longest on the team), then the smallest id. The others become
 * members of the same team; no row, name or message changes otherwise. Idempotent.
 */
export function oneLeadPerTeam(db: DatabaseSync): void {
  db.exec(`UPDATE world_agents SET role = 'member'
    WHERE role = 'lead' AND team_id IS NOT NULL AND id != (
      SELECT k.id FROM world_agents k WHERE k.team_id = world_agents.team_id AND k.role = 'lead'
      ORDER BY k.removed ASC, k.last_seen_at IS NULL, k.last_seen_at DESC, k.first_seen_at ASC, k.id ASC LIMIT 1)`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS world_agents_one_lead ON world_agents (team_id) WHERE role = 'lead'");
}

/**
 * Migration 31: the office's reminders in one ledger (nudges.ts): per episode (`<kind>:<subject>`) who heard its last
 * stage, how many stages were said, when the next may be, the wait that was set from, and when the episode ended.
 * BACKFILL: each mechanism moved onto it brings what its own latch held, so upgrading repeats nothing already said.
 */
export function nudgeLedger(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS nudges (
    key TEXT PRIMARY KEY,
    target TEXT NOT NULL DEFAULT '',
    stage INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER,
    cooldown_ms INTEGER,
    resolved_at INTEGER
  )`);
  // Acknowledgment loops (loops.ts): a pair's last trip, escalated or not, open while its episode's warned latch is set.
  db.exec(`INSERT OR IGNORE INTO nudges (key, target, stage, next_at, cooldown_ms, resolved_at)
    SELECT 'loop:' || t.pair, t.pair, CASE WHEN t.escalated THEN 2 ELSE 1 END, t.last_at + 1800000, 1800000,
      CASE WHEN EXISTS (SELECT 1 FROM message_loops l WHERE l.pair = t.pair AND l.warned = 1) THEN NULL ELSE t.last_at END
    FROM message_loop_trips t`);
  db.exec(`INSERT OR IGNORE INTO nudges (key, target, stage, next_at, cooldown_ms, resolved_at)
    SELECT 'loop:' || pair, pair, 1, last_at + 1800000, 1800000, NULL FROM message_loops WHERE warned = 1`);
  // Undelivered messages (undelivered.ts): an agent whose episode was announced stays latched until its queue drains.
  db.exec(`INSERT OR IGNORE INTO nudges (key, target, stage, next_at, cooldown_ms, resolved_at)
    SELECT 'undelivered:' || agent_id, 'founder', 1, NULL, NULL, NULL FROM undelivered_episodes`);
  // Unpresented work and a whole team idle (unpresented.ts): the project's last reminder of either starts the shared
  // 30-minute cooldown; a whole-team reminder already sent stays latched until the team is seen working again.
  db.exec(`INSERT OR IGNORE INTO nudges (key, target, stage, next_at, cooldown_ms, resolved_at)
    SELECT 'presentation:' || path, '', 1, max(at) + 1800000, 1800000, NULL FROM (
      SELECT path, reminded_at AS at FROM unpresented_work WHERE reminded_at IS NOT NULL
      UNION ALL SELECT path, reminded_at FROM whole_team_idle WHERE reminded_at IS NOT NULL) GROUP BY path`);
  db.exec(`INSERT OR IGNORE INTO nudges (key, target, stage, next_at, cooldown_ms, resolved_at)
    SELECT 'team-idle:' || path, '', 1, NULL, NULL, NULL FROM whole_team_idle WHERE notified = 1`);
  // Unlanded work (unlanded.ts), the state watched now: its chain (agent 1, lead 2, founder 3; next_at counted from the
  // agent being told, by the default timing) and a lead told while the agent waited on the founder. A lead passed over
  // (lead_at 0) is a stage said to nobody.
  db.exec(`INSERT OR IGNORE INTO nudges (key, target, stage, next_at, cooldown_ms, resolved_at)
    SELECT 'unlanded:' || checkout,
      CASE WHEN founder_at IS NOT NULL THEN 'founder' WHEN lead_at IS NULL THEN 'agent' WHEN lead_at = 0 THEN '' ELSE 'lead' END,
      CASE WHEN founder_at IS NOT NULL THEN 3 WHEN lead_at IS NOT NULL THEN 2 ELSE 1 END,
      CASE WHEN founder_at IS NOT NULL THEN NULL WHEN lead_at IS NOT NULL THEN agent_at + 3600000 ELSE agent_at + 900000 END,
      CASE WHEN founder_at IS NOT NULL THEN NULL WHEN lead_at IS NOT NULL THEN 3600000 ELSE 900000 END,
      NULL
    FROM unlanded_watch WHERE agent_at IS NOT NULL`);
  db.exec(`INSERT OR IGNORE INTO nudges (key, target, stage, next_at, cooldown_ms, resolved_at)
    SELECT 'unlanded-waiting:' || checkout, CASE WHEN lead_at = 0 THEN '' ELSE 'lead' END, 1, NULL, NULL, NULL
    FROM unlanded_watch WHERE agent_at IS NULL AND lead_at IS NOT NULL`);
}

/**
 * Migration 32 (founder: "Compact only: store run ids instead of copies and tune the database; keep all history and
 * files"). Removes no row and loses nothing a replay needs:
 * - `pipeline_requests.result`, a full copy of the run per request (142 MB of a 190 MB office), becomes `run_id`,
 *   `revision` and `body`: the same answer less the fields its run keeps for good, deflated (pipelines/receipts.ts).
 *   Every row is rewritten 1:1; a replay answers with exactly the same body as before.
 * - `pipeline_runs` gains `state`, `work_id`, `work_round` and `landed` as virtual columns generated from the snapshot,
 *   so no writer can let them drift, and partial indexes for the queries that filter on them (open runs of a team,
 *   delivered landed runs by work).
 * The space freed is reclaimed by one VACUUM after migrating, which cannot run inside this transaction (office.ts).
 */
export function compactPipelines(db: DatabaseSync): void {
  // Idempotent, like every migration a database whose version was reset re-runs: each part checks it is still to do.
  const columns = (table: string) => new Set((db.prepare(`PRAGMA table_xinfo(${table})`).all() as { name: string }[]).map((c) => c.name));
  if (columns("pipeline_requests").has("result")) {
    db.exec(`CREATE TABLE pipeline_requests_compact (
      client_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, run_id TEXT, revision INTEGER, body BLOB NOT NULL
    )`);
    const snapshots = new Map<string, Record<string, unknown> | null>();
    const snapshotOf = (id: string) => {
      if (!snapshots.has(id)) {
        const row = db.prepare("SELECT snapshot FROM pipeline_runs WHERE id = ?").get(id);
        snapshots.set(id, row ? JSON.parse(String(row.snapshot)) as Record<string, unknown> : null);
      }
      return snapshots.get(id)!;
    };
    const insert = db.prepare("INSERT INTO pipeline_requests_compact (client_id, fingerprint, run_id, revision, body) VALUES (?, ?, ?, ?, ?)");
    for (const row of db.prepare("SELECT client_id, fingerprint, result FROM pipeline_requests").iterate()) {
      const result = JSON.parse(String(row.result)) as unknown;
      const id = typeof (result as { id?: unknown })?.id === "string" ? (result as { id: string }).id : null;
      const receipt = packReceipt(result, id ? snapshotOf(id) : null);
      insert.run(String(row.client_id), String(row.fingerprint), receipt.runId, receipt.revision, receipt.body);
    }
    const count = (table: string) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
    if (count("pipeline_requests_compact") !== count("pipeline_requests")) throw new Error("migration 32: pipeline requests were not all kept");
    db.exec("DROP TABLE pipeline_requests; ALTER TABLE pipeline_requests_compact RENAME TO pipeline_requests;");
  }
  const runs = columns("pipeline_runs");
  const generated: Array<[string, string]> = [
    ["state", "TEXT GENERATED ALWAYS AS (json_extract(snapshot, '$.state')) VIRTUAL"],
    ["work_id", "TEXT GENERATED ALWAYS AS (json_extract(snapshot, '$.workId')) VIRTUAL"],
    ["work_round", "INTEGER GENERATED ALWAYS AS (json_extract(snapshot, '$.workRound')) VIRTUAL"],
    ["landed", "INTEGER GENERATED ALWAYS AS (json_extract(snapshot, '$.landed') IS NOT NULL) VIRTUAL"],
  ];
  for (const [name, definition] of generated) if (!runs.has(name)) db.exec(`ALTER TABLE pipeline_runs ADD COLUMN ${name} ${definition}`);
  db.exec(`CREATE INDEX IF NOT EXISTS pipeline_runs_open ON pipeline_runs (team_id, created_at) WHERE state = 'open';
    CREATE INDEX IF NOT EXISTS pipeline_runs_landed ON pipeline_runs (work_id, work_round) WHERE state = 'delivered' AND landed;`);
}

/** The notes the office itself writes on a withdrawn comment: not the founder's words, so no text in its withdraw entry. */
const OFFICE_WITHDRAW_NOTES = new Set(["withdrawn before it reached the team", "withdrawn by the page", "the group was discarded"]);

/**
 * Migration 33 (founder: page comments become PR-review-style conversation threads). Each comment gets an append-only
 * thread, `page_comment_entries` (pagecomments.ts appends one entry per transition), and `page_path`, the pathname of its
 * page url, for the list's `path` filter. BACKFILL: every existing comment's thread is synthesized from what its row and
 * its still-wrong attempts hold, in conversation order: the comment, each attempt sent back (its fix or answer, then the
 * still-wrong verdict, which keeps the attempt's snapshot so `history` derives from the thread exactly as before), the
 * open question and its answer, the current fix, decline, answer, withdrawal or working note, the founder's verdict, and
 * the comments that follow it up. Times the old rows do not hold (a question's) are the best they do. Then
 * `page_comment_attempts` is dropped: the thread is the one history. No column of page_comments changes value.
 */
export function pageCommentThreads(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS page_comment_entries (
    comment_id TEXT NOT NULL REFERENCES page_comments(id), n INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('comment', 'follow-up', 'question', 'answer', 'reply', 'fix', 'decline', 'verdict', 'withdraw')),
    from_side TEXT NOT NULL CHECK (from_side IN ('founder', 'team')), by_name TEXT,
    text TEXT NOT NULL, explain TEXT, images TEXT, commit_sha TEXT, url TEXT,
    verdict TEXT CHECK (verdict IN ('verified', 'still-wrong')), ref TEXT, attempt TEXT, client_id TEXT, at TEXT NOT NULL,
    PRIMARY KEY (comment_id, n), UNIQUE (comment_id, client_id)
  )`);
  const pageColumns = new Set((db.prepare("PRAGMA table_info(page_comments)").all() as Array<{ name: string }>).map((c) => String(c.name)));
  if (!pageColumns.size) return;
  if (!pageColumns.has("page_path")) addColumn(db, "page_comments", "page_path", "TEXT");
  const setPath = db.prepare("UPDATE page_comments SET page_path = ? WHERE id = ?");
  for (const row of db.prepare("SELECT id, page FROM page_comments WHERE page_path IS NULL").all()) {
    let path: string | null = null;
    try { const url = (JSON.parse(String(row.page ?? "{}")) as { url?: unknown }).url; if (typeof url === "string") path = new URL(url).pathname; } catch { /* no page url */ }
    if (path) setPath.run(path, String(row.id));
  }
  const attemptsTable = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'page_comment_attempts'").get();
  const insert = db.prepare(`INSERT INTO page_comment_entries (comment_id, n, kind, from_side, by_name, text, explain, images, commit_sha, url, verdict, ref, attempt, client_id, at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?)`);
  const s = (v: unknown): string | null => (v == null ? null : String(v));
  type Synth = { kind: string; from: "founder" | "team"; by?: string | null; text?: string | null; images?: string | null; commit?: string | null; url?: string | null; verdict?: string | null; ref?: string | null; attempt?: string | null; at: string };
  for (const r of db.prepare("SELECT * FROM page_comments WHERE id NOT IN (SELECT DISTINCT comment_id FROM page_comment_entries) ORDER BY created_at, rowid").all()) {
    const id = String(r.id);
    const status = String(r.status);
    const updated = String(r.updated_at);
    const out: Synth[] = [{ kind: "comment", from: "founder", text: s(r.text), images: s(r.images), at: String(r.created_at) }];
    const attempts = attemptsTable ? db.prepare("SELECT * FROM page_comment_attempts WHERE comment_id = ? ORDER BY n").all(id) : [];
    for (const a of attempts) {
      const fixedAt = s(a.fixed_at);
      out.push({ kind: fixedAt === null ? "answer" : "fix", from: "team", by: s(a.by_name), text: s(a.note), commit: s(a.commit_sha), url: s(a.url), at: fixedAt ?? String(a.judged_at) });
      out.push({
        kind: "verdict", from: "founder", verdict: "still-wrong", text: s(a.verdict_note), commit: s(a.commit_sha), at: String(a.judged_at),
        attempt: JSON.stringify({ commit: s(a.commit_sha), note: s(a.note), url: s(a.url), fixedAt, by: s(a.by_name) }),
      });
    }
    if (r.question != null) {
      const at = status === "asked" ? updated : String(attempts.at(-1)?.judged_at ?? r.created_at);
      out.push({ kind: "question", from: "team", by: status === "asked" ? s(r.by_name) : null, text: s(r.question), at });
      if (r.answer != null) out.push({ kind: "answer", from: "founder", text: s(r.answer), at });
    }
    const note = s(r.note);
    if (status === "fixed") out.push({ kind: "fix", from: "team", by: s(r.by_name), text: note, commit: s(r.commit_sha), url: s(r.fixed_url), at: s(r.fixed_at) ?? updated });
    else if (status === "working" && r.landing_commit != null) out.push({ kind: "fix", from: "team", by: s(r.by_name), text: note, commit: s(r.commit_sha), url: s(r.fixed_url), at: updated });
    else if (status === "working" && note) out.push({ kind: "reply", from: "team", by: s(r.by_name), text: note, at: updated });
    else if (status === "declined") out.push({ kind: "decline", from: "team", by: s(r.by_name), text: note, at: updated });
    else if (status === "answered") out.push({ kind: "answer", from: "team", by: s(r.by_name), text: note, at: updated });
    else if (status === "withdrawn") out.push({ kind: "withdraw", from: "founder", text: note && !OFFICE_WITHDRAW_NOTES.has(note) ? note : "", at: updated });
    if (r.verification != null) out.push({ kind: "verdict", from: "founder", verdict: s(r.verification), commit: s(r.commit_sha), text: "", at: s(r.verified_at) ?? updated });
    for (const f of db.prepare("SELECT id, text, created_at FROM page_comments WHERE follows_up = ? ORDER BY created_at, rowid").all(id)) {
      out.push({ kind: "follow-up", from: "founder", text: s(f.text), ref: String(f.id), at: String(f.created_at) });
    }
    out.forEach((e, i) => insert.run(id, i + 1, e.kind, e.from, e.by ?? null, e.text ?? "", e.images ?? null, e.commit ?? null, e.url ?? null, e.verdict ?? null, e.ref ?? null, e.attempt ?? null, e.at));
  }
  if (attemptsTable) {
    const kept = Number(db.prepare("SELECT count(*) AS n FROM page_comment_entries WHERE attempt IS NOT NULL").get()!.n);
    const had = Number(db.prepare("SELECT count(*) AS n FROM page_comment_attempts").get()!.n);
    if (kept !== had) throw new Error("migration 33: page comment attempts were not all kept");
    db.exec("DROP TABLE page_comment_attempts");
  }
}

/**
 * Append-only migration 36: the agent's side of an item's conversation (`inbox reply KEY "…"`). The founder's side
 * stays in replies, which carry delivery. kind answer hands the turn back to the founder, interim is a progress line
 * with the answer still owed; settles marks the answer that retired a decision's options because the founder's own
 * words decided it. id is the caller's client id (replay), seen_at when the founder saw it (unread). Never deleted.
 */
export function itemMessages(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS item_messages (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id),
    revision INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('answer', 'interim')),
    settles INTEGER NOT NULL DEFAULT 0 CHECK (settles IN (0, 1)),
    text TEXT NOT NULL,
    replay_fingerprint TEXT NOT NULL,
    created_at TEXT NOT NULL,
    seen_at TEXT
  );
  CREATE INDEX IF NOT EXISTS item_messages_item ON item_messages (item_id, created_at);`);
}

/**
 * Append-only migration 37: `world_agents.left_team_at`, when the team an agent was on ended (finished, disbanded or
 * forgotten as missing; teamstore.ts forget). Such an agent leaves the office once nothing runs behind it (roster.ts letGo).
 * BACKFILL, once (founder's decision team-leftovers-cleanup-rule, 2026-12-14: "Proven plus gone folder"): before this,
 * ending a team only put its members back in the lounge, where they stayed. Marked are agents on no team, not removed, that
 * - the lead ledger (`lead:<team>`, migration 31) names as the lead of a team that no longer exists: the only record that
 *   ties an agent to a team that is gone; or
 * - the office draws on the floor for an inbox task or a desktop session (roster.ts join: a task unparked and changed in
 *   the last 14 days or waiting on the founder, any desktop session) whose working folder no longer exists: a worktree
 *   a finished project removed, where nothing can run again. Records the office no longer draws are left alone.
 * Nobody else is marked, and the roster removes only those of them that nothing runs behind (running again brings anyone back).
 */
export function teamLeavers(db: DatabaseSync): void {
  addColumn(db, "world_agents", "left_team_at", "TEXT");
  const at = new Date().toISOString();
  db.prepare(`UPDATE world_agents SET left_team_at = ?
    WHERE team_id IS NULL AND removed = 0 AND left_team_at IS NULL AND id IN (
      SELECT n.target FROM nudges n WHERE n.key LIKE 'lead:%' AND NOT EXISTS (SELECT 1 FROM teams t WHERE 'lead:' || t.id = n.key))`).run(at);
  const drawn = new Set<string>();
  for (const d of db.prepare("SELECT harness, session_id, cwd FROM desktop_sessions").all()) {
    drawn.add(desktopIdentity(String(d.harness) as Harness, String(d.cwd), String(d.session_id)));
  }
  const recent = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  for (const t of db.prepare(`SELECT harness, session_id, cwd FROM tasks WHERE parked = 0
      AND (updated_at >= ? OR id IN (SELECT task_id FROM items WHERE state = 'needs_attention'))`).all(recent)) {
    drawn.add(identityOf(String(t.harness) as Harness, t.cwd == null ? null : String(t.cwd), String(t.session_id)));
  }
  const mark = db.prepare("UPDATE world_agents SET left_team_at = ? WHERE id = ?");
  for (const r of db.prepare("SELECT id, identity FROM world_agents WHERE team_id IS NULL AND removed = 0 AND left_team_at IS NULL").all()) {
    const [, cwd] = splitIdentity(String(r.identity));
    if (cwd && drawn.has(String(r.identity)) && !existsSync(cwd)) mark.run(at, String(r.id));
  }
}

/**
 * Append-only migration 38 (marker cards):
 * `page_comment_entries.card`, the card a thread entry is presented as (JSON: type, title, media, options, recommend,
 * choice; pagecomments.ts), NULL for every existing entry, which keeps reading as before.
 */
export function markerCards(db: DatabaseSync): void {
  addColumn(db, "page_comment_entries", "card", "TEXT");
}

/**
 * Append-only migration 39: a team's crew worktrees and their dev server ports (teams.ts). `team_worktrees.crew` is 1 for a
 * worktree the office made for crew (`inbox pane`, `inbox team checkout`), which `inbox pane finish` and finishing its
 * project remove; 0 for a lane someone added, which is only ever let go. `dev_port` is the port the office handed it from
 * the repository's `devServer` range, freed with the row; the unique index means no two worktrees are ever given one port.
 * Every existing row stays a lane with no port.
 */
export function crewWorktrees(db: DatabaseSync): void {
  addColumn(db, "team_worktrees", "crew", "INTEGER NOT NULL DEFAULT 0 CHECK (crew IN (0, 1))");
  addColumn(db, "team_worktrees", "dev_port", "INTEGER");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS team_worktrees_dev_port ON team_worktrees (dev_port) WHERE dev_port IS NOT NULL");
}

/**
 * Append-only migration 40 (talk threads): `messages.thread_id`, the thread a message belongs to (messages.ts). A new
 * message mints one (`t` and eight base-36 characters); an answer on a thread inherits it. Every existing message
 * becomes its own thread, `t` and its id without dashes, so no two old messages share one and no minted id equals one.
 */
export function messageThreads(db: DatabaseSync): void {
  addColumn(db, "messages", "thread_id", "TEXT");
  db.exec("UPDATE messages SET thread_id = 't' || replace(id, '-', '') WHERE thread_id IS NULL");
  db.exec("CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread_id)");
}

/**
 * Append-only migration 41: the office's own copies of session transcripts (records/transcripts.ts; founder decision 8,
 * "the office keeps its own byte copy of every session's transcript, until you purge it"). One row per harness session
 * the office has learned of: its client file (`source`, Claude's `<config>/projects/<folder>/<id>.jsonl`), the working
 * folder, how many bytes the copy holds and its state (`pending` until a first pass, `copied`, `no-source` when the
 * client has no file, `diverged` when its file stopped extending the copy, `purged` after an explicit purge).
 * `stamped_source` is the source the sidecar last recorded. The raw session id is kept here, beside no agent id
 * (db.ts sessionKey), and no route serves this table. Never deleted; purge empties the copy and keeps the row.
 */
export function transcriptCopies(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS transcript_copies (
    harness TEXT NOT NULL,
    session_id TEXT NOT NULL,
    cwd TEXT,
    source TEXT,
    stamped_source TEXT,
    bytes INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL CHECK (state IN ('pending', 'copied', 'no-source', 'diverged', 'purged')),
    first_seen_at TEXT NOT NULL,
    copied_at TEXT,
    PRIMARY KEY (harness, session_id)
  )`);
}

/**
 * Append-only migration 42: what finishing a project keeps so it can be revived (records/finished.ts; founder decision 10).
 * `finished_projects`, one per finished project, by the team id it had: name, purpose, repository, worktree, branch, the
 * merge base with its landing branch, the branch tip and the landing branch's head at finish, its lead, the git ref the tip
 * is kept under (`refs/office/finished/<team id>`) and when. `finished_sessions`, one per agent on it: harness, backend
 * (herdr, desktop, sdk), the raw resume token, model, effort, working folder, branch, the lead brief's digest and its
 * transcript copy (path, bytes, sha256, when). The raw token and the paths sit beside an agent id here on purpose (DESIGN
 * "A finished project keeps…"), and no route serves them. Never deleted.
 */
export function finishedRecords(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS finished_projects (
    team_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT '',
    repo_root TEXT,
    path TEXT,
    branch TEXT,
    base TEXT,
    tip_sha TEXT,
    landing TEXT,
    landing_sha TEXT,
    lead_agent_id TEXT,
    ref TEXT,
    finished_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS finished_sessions (
    team_id TEXT NOT NULL REFERENCES finished_projects(team_id),
    agent_id TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('lead', 'member')),
    harness TEXT NOT NULL,
    backend TEXT NOT NULL CHECK (backend IN ('herdr', 'desktop', 'sdk')),
    resume_token TEXT,
    model TEXT,
    effort TEXT,
    cwd TEXT,
    branch TEXT,
    brief_sha TEXT,
    copy_path TEXT,
    copy_bytes INTEGER,
    copy_sha256 TEXT,
    copied_at TEXT,
    PRIMARY KEY (team_id, agent_id)
  );
  CREATE INDEX IF NOT EXISTS finished_projects_at ON finished_projects (finished_at);`);
}

/**
 * Append-only migration 43: a finished project revived (teams.ts revive; founder decision 10). `revived_team_id` is the
 * team it came back as and `revived_at` when; NULL for every project not revived. A project whose revived team is gone
 * (finished again, with its own record) may be revived again.
 */
export function revivedProjects(db: DatabaseSync): void {
  addColumn(db, "finished_projects", "revived_team_id", "TEXT");
  addColumn(db, "finished_projects", "revived_at", "TEXT");
}

/**
 * Append-only migration 44: `transcript_copies.generation`, which copy of a session is current (records/transcripts.ts).
 * A client file that no longer extends the copy (rewritten, or shorter) leaves that copy as it was and starts the next
 * generation, `<id>.<n>.jsonl`, from the file as it is now. 1 for every copy so far.
 */
export function transcriptGenerations(db: DatabaseSync): void {
  addColumn(db, "transcript_copies", "generation", "INTEGER NOT NULL DEFAULT 1");
}

/**
 * Append-only migration 45 (the SDK backend's session records, sdk/sessions.ts): one row per session the office runs itself,
 * written before anything is spawned (`starting`), so a crash leaves a record to clean up by. `id` is the office's own id
 * (the session folder `<data>/sessions/<id>` and the handle `sdk:<id>`). `session_id` is the harness's raw session id, which
 * resume needs: it is kept only here, never served (DESIGN "The raw session id of an SDK session is never served"). The pids
 * and OS start times are the keeper's and the harness's, so clean-up signals only a process that is verifiably the one
 * recorded. One live record per harness session: two processes on one conversation would corrupt its transcript.
 */
export function sdkSessions(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS sdk_sessions (
    id TEXT PRIMARY KEY,
    harness TEXT NOT NULL CHECK (harness IN ('claude', 'codex', 'pi')),
    session_id TEXT,
    agent_id TEXT,
    team_id TEXT,
    cwd TEXT NOT NULL,
    worktree TEXT,
    model TEXT,
    effort TEXT,
    keeper_pid INTEGER,
    keeper_start TEXT,
    harness_pid INTEGER,
    harness_pgid INTEGER,
    harness_start TEXT,
    state TEXT NOT NULL CHECK (state IN ('starting', 'idle', 'working', 'needs-you', 'stopping', 'cut', 'error', 'ended')),
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX IF NOT EXISTS sdk_sessions_live ON sdk_sessions (state) WHERE state <> 'ended';
  CREATE UNIQUE INDEX IF NOT EXISTS sdk_sessions_one_live ON sdk_sessions (harness, session_id) WHERE session_id IS NOT NULL AND state <> 'ended';`);
}

/**
 * Append-only migration 46: an SDK session's name and seat (sdk/sessions.ts, sdk/sdk-source.ts). The name is the one it was
 * started with and part of its identity in the office (identity.ts liveIdentity), so a session reattached after a restart is
 * the same agent; the seat (`crew` or `lead`) chooses its permission shape again when it is reattached or resumed.
 */
export function sdkSessionNames(db: DatabaseSync): void {
  addColumn(db, "sdk_sessions", "name", "TEXT");
  addColumn(db, "sdk_sessions", "seat", "TEXT");
}

/**
 * Append-only migration 47: an SDK session's permission requests, one row per (session, request id), as the founder's
 * Needs-you items (sdk/permission-items.ts). The answer given is kept as claude takes it (`result`), so a request claude asks
 * again after an office restart is answered the same, never asked twice. `detail` is the item as shown (JSON).
 */
export function sdkPermissions(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS sdk_permissions (
    id TEXT PRIMARY KEY,
    session TEXT NOT NULL REFERENCES sdk_sessions(id),
    request_id TEXT NOT NULL,
    tool_use_id TEXT,
    detail TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'answered', 'withdrawn')),
    answer TEXT,
    result TEXT,
    withdrawn_why TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (session, request_id)
  );
  CREATE INDEX IF NOT EXISTS sdk_permissions_waiting ON sdk_permissions (state) WHERE state = 'waiting';`);
}

/**
 * Append-only migration 48: the talk protocol a session reads (agent-talk DESIGN §4). NULL is today's (v1); 2 is the
 * typed `<office …>` tag and the office's tools. A session says it once its tools are served (`inbox mcp`); every
 * delivery renders in it when typed.
 */
export function sessionTalk(db: DatabaseSync): void {
  addColumn(db, "world_agents", "talk", "INTEGER");
}

/** Append-only migration 49: a crew report's fields (`report`, agent-talk DESIGN §3), as JSON beside the text its lead reads. */
export function crewReports(db: DatabaseSync): void {
  addColumn(db, "messages", "report", "TEXT");
}

/**
 * Append-only migration 50: a founder item's thread (`items.thread_id`, agent-talk DESIGN §3.4). A founder's answer
 * on the item is typed on it for a session on talk v2, and `say` on it answers on the item as `inbox reply` does. A
 * new item mints one (thread-ids.ts); an item from before gets its own, as messages did in migration 40.
 */
export function itemThreads(db: DatabaseSync): void {
  addColumn(db, "items", "thread_id", "TEXT");
  db.exec("UPDATE items SET thread_id = 't' || replace(id, '-', '') WHERE thread_id IS NULL");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS items_thread ON items (thread_id)");
}

/**
 * Append-only migration 51: what an office notice is about and its line for a session on talk v2 (`messages.notice`,
 * agent-talk DESIGN §7 step 11), as JSON beside today's text, which a v1 session is still typed. Older notices have none
 * and read as before.
 */
export function officeNotices(db: DatabaseSync): void {
  addColumn(db, "messages", "notice", "TEXT");
}

/**
 * Append-only migration 52: the founder's office settings, one value per key (JSON), a key that is absent being its default.
 * The first is `sdk.preview` (sdk/preview.ts): whether Claude sessions can run in the office.
 */
export function officeSettings(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS office_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
}

/**
 * Append-only migration 53: the files a lead gave a crew member it started with crew_start (`writes`, its globs as JSON) and
 * the commit its checkout was at then (`base`, NULL in a repository without one), so the office checks a done report's
 * commit against them (crewwrites.ts). One row per member; a later start of the same agent replaces it.
 */
export function crewWrites(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS crew_writes (
    agent_id TEXT PRIMARY KEY,
    writes TEXT NOT NULL,
    base TEXT,
    created_at TEXT NOT NULL
  )`);
}

/**
 * Append-only migration 54: a page-comment message keeps the facts of each comment it carries (`messages.comment`, JSON),
 * typed per session at delivery, and `comment_holds` keeps what each talk-v2 delivery gave of a comment to which harness
 * session (a sessionKey, never the raw id): its text at a revision, its open URL, and how long the session's transcript
 * was then (`mark`), past which a compaction means the session no longer holds it (commentturns.ts).
 */
export function commentTurns(db: DatabaseSync): void {
  addColumn(db, "messages", "comment", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS comment_holds (
    message_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    comment_id TEXT NOT NULL,
    session_key TEXT NOT NULL,
    revision INTEGER NOT NULL,
    original INTEGER NOT NULL,
    open TEXT,
    mark INTEGER,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, agent_id, comment_id)
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS comment_holds_session ON comment_holds (comment_id, agent_id, session_key)");
}

/**
 * Append-only migration 55: office-wide run metrics, measured from the sessions' own records (metrics/runs.ts; founder
 * decision on run metrics). `run_sessions`, one per harness session by its sessionKey (never the raw id): whom it is filed
 * under (agent, team, project, role, backend, and how that was known), the repository its folder was in (a fallback, kept
 * apart), its model, its first and last moments, and where the reading has got to (the source's kind, generation and
 * bytes, and the reader's open run as JSON: tool and message ids, phases and counts, never text, a path or a raw id).
 * `runs`, one per run, a prompt to its Stop, by session and start (epoch ms): its local day, time and phases, calls,
 * checks by script name, errors, and tokens (each NULL when unknown; cache reads apart). A run still taking events is
 * written again on each pass (`open`). Never deleted.
 */
export function runRecords(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS run_sessions (
    session_key TEXT PRIMARY KEY,
    harness TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('claude-copy', 'claude', 'pi', 'codex')),
    agent_id TEXT,
    agent_name TEXT,
    team_id TEXT,
    team_name TEXT,
    project TEXT,
    role TEXT,
    backend TEXT,
    attributed_by TEXT CHECK (attributed_by IN ('seen', 'sdk', 'finished', 'session', 'cwd')),
    repo TEXT,
    model TEXT,
    first_at INTEGER,
    last_at INTEGER,
    generation INTEGER NOT NULL DEFAULT 1,
    bytes INTEGER NOT NULL DEFAULT 0,
    state TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runs (
    session_key TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    day TEXT NOT NULL,
    harness TEXT NOT NULL,
    open INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    model TEXT,
    ended_at INTEGER NOT NULL,
    elapsed_ms INTEGER NOT NULL,
    active_ms INTEGER NOT NULL,
    phases TEXT NOT NULL,
    turns INTEGER NOT NULL,
    tool_calls INTEGER NOT NULL,
    check_calls INTEGER NOT NULL,
    errors INTEGER NOT NULL,
    messages INTEGER NOT NULL,
    input INTEGER,
    output INTEGER,
    cache_write INTEGER,
    cache_read INTEGER,
    tokens INTEGER,
    children_total INTEGER NOT NULL,
    children_known INTEGER NOT NULL,
    children_tokens INTEGER,
    checks TEXT NOT NULL,
    PRIMARY KEY (session_key, started_at)
  );
  CREATE INDEX IF NOT EXISTS runs_day ON runs (day);`);
}

/**
 * Append-only migration 56: the project hooks an SDK session runs (sdk/project-hooks.ts), as JSON: the fingerprint of the set
 * kept from its main checkout's commit, that checkout and the commit. A reattached session runs the set it started with;
 * Settings shows which set each session in the office runs.
 */
export function sdkSessionHooks(db: DatabaseSync): void {
  addColumn(db, "sdk_sessions", "hooks", "TEXT");
}

/**
 * Append-only migration 57: how many times in a row the office told a session a restart cut to carry on its turn, with no
 * turn of its ending since (sdk/login-resume.ts). Cleared when a turn ends; at one, a session cut mid-turn again is resumed
 * without being told again, so a turn that takes the Mac down never runs at every login.
 */
export function sdkSessionCarryOns(db: DatabaseSync): void {
  addColumn(db, "sdk_sessions", "carry_ons", "INTEGER NOT NULL DEFAULT 0");
}

/**
 * Append-only migration 58: what a run did with the office's tools (metrics/measure.ts), for the talk v2 trial: its
 * ToolSearch calls, its office tool calls and those that failed or were refused, and the talk version its agent read when
 * the run was measured (world_agents.talk: 2, or 1; NULL when the session has no agent). Runs measured before have NULL
 * counts: not counted, never 0.
 */
export function runTalkCounts(db: DatabaseSync): void {
  addColumn(db, "runs", "tool_search", "INTEGER");
  addColumn(db, "runs", "office_calls", "INTEGER");
  addColumn(db, "runs", "office_failed", "INTEGER");
  addColumn(db, "runs", "talk", "INTEGER");
}

/**
 * Append-only migration 59: the page comments (markers) a milestone presents, named with `--marker` (markers.ts): one row
 * per item and comment, at the revision that named it. Each submission of the item replaces its rows with what it names.
 * Once the founder has verified every linked comment, the office settles the milestone from those verdict rows.
 */
export function itemMarkers(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS item_markers (
    item_id TEXT NOT NULL REFERENCES items(id),
    comment_id TEXT NOT NULL REFERENCES page_comments(id),
    revision INTEGER NOT NULL,
    PRIMARY KEY (item_id, comment_id)
  );
  CREATE INDEX IF NOT EXISTS item_markers_comment ON item_markers (comment_id);`);
}

/**
 * Append-only migration 60: comment timing (founder decision on card 1452e7ce, "Measure it"). Per page comment and round
 * (1, and one more for each still-wrong verdict), when its fix was first found on the team's integration branch and when
 * the founder first saw it (`seen_how`: `marker`, opening the fixed comment's marker, or `page`, opening the page it sits
 * on), each written once (pagecomments.ts). BACKFILL: a comment fixed now whose fix was found on a branch
 * (`landing_branch`) gets its round's `on_dev_at` from `fixed_at`; every other round, and every `seen_at`, stays unknown.
 */
export function pageCommentTiming(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS page_comment_timing (
    comment_id TEXT NOT NULL REFERENCES page_comments(id),
    round INTEGER NOT NULL,
    on_dev_at TEXT,
    seen_at TEXT,
    seen_how TEXT CHECK (seen_how IN ('marker', 'page')),
    PRIMARY KEY (comment_id, round)
  )`);
  db.exec(`INSERT OR IGNORE INTO page_comment_timing (comment_id, round, on_dev_at)
    SELECT c.id, 1 + (SELECT COUNT(*) FROM page_comment_entries e WHERE e.comment_id = c.id AND e.kind = 'verdict' AND e.verdict = 'still-wrong'), c.fixed_at
    FROM page_comments c WHERE c.status = 'fixed' AND c.landing_branch IS NOT NULL AND c.fixed_at IS NOT NULL`);
}

/**
 * Append-only migration 61. What a landing tool told the office about a pipeline run's candidate (`POST /api/agent/pipeline/land`): it landed a
 * rebased copy (`rebased`, made by rebasing the candidate onto `onto`), or it deferred the landing (`reason`, its class).
 * A rebased row is written only once the office has itself found the copy to be the same change (`patch`, the
 * candidate's patch identity) at that round, base and candidate, with `checked`, the check the tool says it ran on the
 * copy; the run is delivered as that copy only once it is on the published integration branch. A deferral starts the manual rebase the office measures until the rebased round.
 */
export function pipelineLandReports(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS pipeline_land_reports (
    id INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES pipeline_runs(id),
    round INTEGER NOT NULL,
    base TEXT NOT NULL,
    candidate TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('rebased', 'deferred')),
    rebased TEXT,
    onto TEXT,
    patch TEXT,
    checked TEXT,
    reason TEXT,
    agent_id TEXT NOT NULL,
    at TEXT NOT NULL,
    CHECK ((outcome = 'rebased' AND rebased IS NOT NULL AND onto IS NOT NULL AND patch IS NOT NULL AND reason IS NULL)
      OR (outcome = 'deferred' AND reason IS NOT NULL AND rebased IS NULL AND onto IS NULL AND checked IS NULL))
  );
  CREATE INDEX IF NOT EXISTS pipeline_land_reports_run ON pipeline_land_reports (run_id, round);`);
}

/**
 * Append-only migration 62. The office repository's full test suites, as its agents' sessions tell them
 * (metrics/suites.ts): when one ran, in which checkout (its folder's name) and how its end is known. Nothing else of the
 * command or the session is kept. Counting starts with the first suite read after this; nothing is filled in from before.
 */
export function testSuites(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS test_suites (
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    checkout TEXT NOT NULL,
    known TEXT NOT NULL CHECK (known IN ('queue', 'result', 'notice', 'assumed')),
    PRIMARY KEY (started_at, checkout)
  )`);
}

/**
 * Append-only migration 63: a cut session's one automatic start again (sdk/sessions.ts CutTry): `open` until a start at login
 * has had it, then `done`. Every session already cut counts as having had it, since its work may have gone to someone else.
 */
export function sdkSessionCutTry(db: DatabaseSync): void {
  addColumn(db, "sdk_sessions", "cut_try", "TEXT CHECK (cut_try IN ('open', 'done'))");
  db.exec("UPDATE sdk_sessions SET cut_try = 'done' WHERE state = 'cut'");
}

/**
 * Append-only migration 64: a message its sender marked as one nobody needs to act on (`inbox say --fyi`), which starts no
 * turn of its own (messages.ts needsNoAction). 0 for every message before it, and for one that says nothing about it.
 */
export function messageFyi(db: DatabaseSync): void {
  addColumn(db, "messages", "fyi", "INTEGER NOT NULL DEFAULT 0 CHECK (fyi IN (0, 1))");
}

/**
 * Append-only migration 65: how far into a page comment's conversation the office has shown it to an agent who was about to
 * call it fixed (pagecomments.ts unread): the entry `n`, so the same words are shown once and never refuse twice.
 */
export function commentReads(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS page_comment_reads (
    agent_id TEXT NOT NULL, comment_id TEXT NOT NULL REFERENCES page_comments(id), n INTEGER NOT NULL,
    PRIMARY KEY (agent_id, comment_id)
  )`);
}

/**
 * Append-only migration 66: a lead's message to its own crew marked urgent (`inbox say --urgent`), which may go into a running
 * turn; and the hand-over of a delivery written into one (`<session handle> <uuid>`), set while it is `sending`, by which an
 * office that starts again follows it to its end instead of failing it. No older message or delivery has either.
 */
export function messageUrgent(db: DatabaseSync): void {
  addColumn(db, "messages", "urgent", "INTEGER NOT NULL DEFAULT 0 CHECK (urgent IN (0, 1))");
  addColumn(db, "message_deliveries", "handed", "TEXT");
}

/**
 * Append-only migration 67: where an agent was last seen running, in the office or in a terminal (whereabouts.ts), so one that
 * ran in the office can be called gone while herdr does not answer. An older record is the office's when it was not seen
 * again after its last session there ended; any other says nothing until the agent runs again.
 */
export function agentRanIn(db: DatabaseSync): void {
  addColumn(db, "world_agents", "ran_in", "TEXT CHECK (ran_in IN ('office', 'terminal'))");
  db.exec(`UPDATE world_agents SET ran_in = 'office' WHERE EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.agent_id = world_agents.id)
    AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.agent_id = world_agents.id AND s.state NOT IN ('ended', 'cut'))
    AND last_seen_at <= (SELECT max(coalesce(s.ended_at, s.updated_at)) FROM sdk_sessions s WHERE s.agent_id = world_agents.id)`);
}

/**
 * Append-only migration 68: the usage limit a session the office runs stopped on (sdk/sessions.ts UsageStop, JSON), so it
 * carries on once the limit has reset, whichever office runs then. A session standing on one now has no known reset.
 */
export function sdkSessionUsageStop(db: DatabaseSync): void {
  addColumn(db, "sdk_sessions", "usage_stop", "TEXT");
  db.exec(`UPDATE sdk_sessions SET usage_stop = json_object('at', updated_at, 'resetsAt', NULL, 'spent', json('true'), 'tries', 0, 'releasedAt', NULL, 'held', json('false'))
    WHERE state = 'error' AND error = 'rate_limit'`);
}

/**
 * Append-only migration 69: when the office saw an agent's last turn end (messages.ts sawTurns), whatever its harness; NULL
 * while a turn runs, and for one it has not seen free yet. No older record says it, so it starts empty.
 */
export function agentTurnEnded(db: DatabaseSync): void {
  addColumn(db, "world_agents", "turn_ended_at", "TEXT");
}

/**
 * Append-only migration 70: when the team first marked a page comment working in a round (pagecomments.ts workStarted;
 * founder instruction tle1d89f9), so the time from comment to fix splits into waiting and working. No backfill: a round
 * begun before this is unknown. `comments.work-since` keeps when that was, in a database that already has comments: an
 * open round from before it may have been marked with nothing kept, and must not read as still waiting.
 */
export function commentWorkStart(db: DatabaseSync): void {
  addColumn(db, "page_comment_timing", "work_at", "TEXT");
  const now = new Date().toISOString();
  db.prepare(`INSERT OR IGNORE INTO office_settings (key, value, updated_at)
    SELECT 'comments.work-since', ?, ? WHERE EXISTS (SELECT 1 FROM page_comments)`).run(JSON.stringify(now), now);
}

/**
 * Append-only migration 71: the programs the office's own sessions started and left running (programs.ts), each by its pid
 * and OS start time, kept only while it runs. `led`: its process group's leader was seen alive as the session's.
 */
export function sessionPrograms(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS session_programs (
    session TEXT NOT NULL, pid INTEGER NOT NULL, start TEXT NOT NULL, pgid INTEGER NOT NULL, led INTEGER NOT NULL CHECK (led IN (0, 1)),
    PRIMARY KEY (pid, start)
  )`);
}

/**
 * Append-only migration 72: a hold on every place of a lease (leases.ts, `inbox lease acquire capture --alone`): the mark on a
 * hold and on a place in line, and when that place came first in line, since it gives way when the others are not done in time.
 */
export function leaseAlone(db: DatabaseSync): void {
  for (const table of ["capture_lease_holders", "capture_lease_queue"]) addColumn(db, table, "alone", "INTEGER NOT NULL DEFAULT 0 CHECK (alone IN (0, 1))");
  addColumn(db, "capture_lease_queue", "first_at", "TEXT");
}

/**
 * Append-only migration 73: a lead hands a page comment to another team (pagecomments.ts move), and its thread says so
 * with an entry of kind `move`, whose teams are in `moved` (JSON: fromId, from, toId, to; the names as they were). SQLite
 * cannot widen a CHECK, so the table is built again with every row as it was.
 */
export function commentMoves(db: DatabaseSync): void {
  const columns = "comment_id, n, kind, from_side, by_name, text, explain, images, commit_sha, url, verdict, ref, attempt, client_id, at, card";
  db.exec(`CREATE TABLE page_comment_entries_next (
    comment_id TEXT NOT NULL REFERENCES page_comments(id), n INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('comment', 'follow-up', 'question', 'answer', 'reply', 'fix', 'decline', 'verdict', 'withdraw', 'move')),
    from_side TEXT NOT NULL CHECK (from_side IN ('founder', 'team')), by_name TEXT,
    text TEXT NOT NULL, explain TEXT, images TEXT, commit_sha TEXT, url TEXT,
    verdict TEXT CHECK (verdict IN ('verified', 'still-wrong')), ref TEXT, attempt TEXT, client_id TEXT, at TEXT NOT NULL,
    card TEXT, moved TEXT,
    PRIMARY KEY (comment_id, n), UNIQUE (comment_id, client_id)
  );
  INSERT INTO page_comment_entries_next (${columns}) SELECT ${columns} FROM page_comment_entries;
  DROP TABLE page_comment_entries;
  ALTER TABLE page_comment_entries_next RENAME TO page_comment_entries;`);
}

/**
 * Append-only migration 74: what each hold of the capture lease cost and made (metrics/captures.ts), kept for good, since the
 * lease telemetry in `events` is pruned after some weeks. One row per hold, and one per page comment it was for with the
 * comment's round then. `page_comment_timing.work_agent` is who last marked the comment working in a round. No backfill:
 * who had marked a comment when an older capture ran was not kept.
 */
export function captureHolds(db: DatabaseSync): void {
  addColumn(db, "page_comment_timing", "work_agent", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS capture_holds (
    id INTEGER PRIMARY KEY, lease_id TEXT NOT NULL, agent_id TEXT NOT NULL, agent_name TEXT NOT NULL, team_id TEXT,
    kind TEXT, granted_at TEXT NOT NULL, wait_ms INTEGER NOT NULL, ended_at TEXT, held_ms INTEGER,
    pictures INTEGER, frames INTEGER, render_seconds REAL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS capture_holds_open ON capture_holds (lease_id) WHERE ended_at IS NULL;
  CREATE TABLE IF NOT EXISTS capture_hold_comments (
    comment_id TEXT NOT NULL, hold_id INTEGER NOT NULL REFERENCES capture_holds(id) ON DELETE CASCADE, round INTEGER NOT NULL,
    PRIMARY KEY (comment_id, hold_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS capture_hold_comments_hold ON capture_hold_comments (hold_id);`);
}
