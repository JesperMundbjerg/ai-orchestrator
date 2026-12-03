// The inbox's SQLite store (Node's built-in driver). It lives in the application's data
// directory, never in a project worktree, so switching or deleting a worktree keeps history.

import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { migratePipelines, retainPipelineHistory } from "./pipelines/migration.ts";
import { migrateWaivers } from "./pipelines/waiver.ts";
import { migrateCaptureLeases, migrateLeaseCapacity } from "./leases-schema.ts";
import { migratePageComments } from "./pagecomments-schema.ts";

export function dataDir(): string {
  return process.env.INBOX_DATA_DIR ?? join(homedir(), ".review-inbox");
}

const EVIDENCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id),
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'url', 'document')),
  file TEXT,
  url TEXT,
  sha256 TEXT,
  caption TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  captured_at TEXT NOT NULL
);
`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root TEXT UNIQUE,
  objective TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  activity TEXT NOT NULL DEFAULT '',
  next_milestone TEXT NOT NULL DEFAULT '',
  last_decision TEXT NOT NULL DEFAULT '',
  last_accepted_milestone TEXT NOT NULL DEFAULT '',
  parked INTEGER NOT NULL DEFAULT 0,
  harness TEXT NOT NULL,
  session_id TEXT NOT NULL,
  cwd TEXT,
  -- How replies were last collected for this session; capabilities are learned from these.
  listener_seen_at TEXT,
  boundary_seen_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (harness, session_id)
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  key TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('decide', 'try', 'milestone')),
  revision INTEGER NOT NULL,
  title TEXT NOT NULL,
  request TEXT NOT NULL,
  context TEXT NOT NULL,
  recommendation TEXT NOT NULL,
  options TEXT NOT NULL,
  check_text TEXT NOT NULL,
  preview TEXT,
  pages TEXT,
  blocking INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('needs_attention', 'answer_queued', 'delivered', 'resolved', 'snoozed', 'withdrawn')),
  snoozed_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (task_id, key)
);

CREATE TABLE IF NOT EXISTS item_revisions (
  item_id TEXT NOT NULL REFERENCES items(id),
  revision INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, revision)
);

${EVIDENCE_SCHEMA}

CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id),
  revision INTEGER NOT NULL,
  action TEXT NOT NULL,
  choice TEXT,
  text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'delivered', 'failed', 'stale')),
  error TEXT,
  claimed_at TEXT,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  -- Images you attached (upload ids, JSON), handed to the agent as file paths.
  images TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  task_id TEXT,
  item_id TEXT,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL
);

-- The office world: a team per project (its worktree) or standing, and every agent it has
-- seen, keyed by harness + checkout.
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  hands_to TEXT REFERENCES teams(id) ON DELETE SET NULL,
  path TEXT UNIQUE,
  branch TEXT,
  standing INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  -- The herdr pane a project's first mate was started in: whoever runs there is its lead.
  lead_pane TEXT
);

-- Worktrees a team owns besides its own (its lanes), such as Mission Control's crew checkouts:
-- an agent working in one is on that team, and finishing the team never removes one.
CREATE TABLE IF NOT EXISTS team_worktrees (
  path TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL
);

-- Panes an agent on a team opened with inbox pane for its crew: whoever first runs in one and is
-- placed nowhere joins that team as a member. The record goes once used, or when it is stale.
CREATE TABLE IF NOT EXISTS pane_teams (
  pane_id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  opened_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS world_agents (
  id TEXT PRIMARY KEY,
  identity TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('lead', 'member')),
  first_seen_at TEXT NOT NULL,
  -- Latest observation, for recycling an offline, unplaced agent's first name.
  last_seen_at TEXT,
  -- When it was first seen running in herdr; null for a record nothing ever ran behind.
  ran_at TEXT,
  -- Removed by you while nothing ran behind it; kept so what it said still has a sender.
  removed INTEGER NOT NULL DEFAULT 0
);

-- Everything said in the office: your instructions, agents' messages to each other, handoffs
-- and review verdicts. Who a message goes to is fixed when it is sent; each of them gets a
-- delivery row, typed into their terminal once they are free. Nothing is deleted.
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('instruction', 'message', 'handoff', 'review')),
  from_agent_id TEXT REFERENCES world_agents(id),
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  work_id TEXT REFERENCES work(id),
  client_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  -- An agent's answer to the founder: shown in the office, typed into nobody's terminal.
  to_founder INTEGER NOT NULL DEFAULT 0,
  -- Images you attached (upload ids, JSON), typed to the agent as file paths.
  images TEXT,
  -- Said by the office itself, such as a browser left running: no sender, and not yours.
  from_office INTEGER NOT NULL DEFAULT 0,
  all_leads INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS message_deliveries (
  message_id TEXT NOT NULL REFERENCES messages(id),
  agent_id TEXT NOT NULL REFERENCES world_agents(id),
  state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'delivered', 'failed')),
  error TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (message_id, agent_id)
);

-- Finished work handed from one team to another for review.
CREATE TABLE IF NOT EXISTS work (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  from_agent_id TEXT NOT NULL REFERENCES world_agents(id),
  from_team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  -- Kept when that team is disbanded later, so the record still says where the work went.
  to_team_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('in_review', 'accepted', 'changes_requested')),
  round INTEGER NOT NULL DEFAULT 1,
  reviewer_id TEXT REFERENCES world_agents(id),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS deliveries_state ON message_deliveries (state);
CREATE INDEX IF NOT EXISTS items_state ON items (state);
CREATE INDEX IF NOT EXISTS replies_item ON replies (item_id, state);
CREATE INDEX IF NOT EXISTS events_item ON events (item_id);
`;

export function openDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(join(file, ".."), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    // Refuse a newer schema before even changing journal mode.
    const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    if (version > MIGRATIONS.length) throw new Error(`database schema ${version} is newer than supported schema ${MIGRATIONS.length}`);
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    for (let next = version + 1; next <= MIGRATIONS.length; next++) {
      db.exec("BEGIN IMMEDIATE");
      try {
        MIGRATIONS[next - 1]!(db);
        db.exec(`PRAGMA user_version = ${next}; COMMIT;`);
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }
    db.exec("PRAGMA journal_mode = WAL;");
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/** Storage alone owns schema adoption. Unversioned databases can contain any of the old
 * constructor-created tables, or a partially completed legacy upgrade. Adopt them atomically. */
function adoptLegacy(db: DatabaseSync): void {
  db.exec(SCHEMA);
  // SQLite cannot widen a CHECK constraint in place. Keep ids and rowids (evidence order)
  // when rebuilding, so old attachment URLs and revisions remain exactly the same.
  const evidenceSchema = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'evidence'").get() as { sql: string };
  if (!evidenceSchema.sql.includes("'video'")) {
    db.exec(`
        ALTER TABLE evidence RENAME TO evidence_before_video;
        ${EVIDENCE_SCHEMA}
        INSERT INTO evidence (rowid, id, item_id, revision, kind, file, url, sha256, caption, source_revision, captured_at)
          SELECT rowid, id, item_id, revision, kind, file, url, sha256, caption, source_revision, captured_at FROM evidence_before_video;
        DROP TABLE evidence_before_video;
      `);
  }
  const columns = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
  const teams = columns("teams");
  if (!teams.has("purpose")) db.exec("ALTER TABLE teams ADD COLUMN purpose TEXT NOT NULL DEFAULT ''");
  if (!teams.has("lead_pane")) db.exec("ALTER TABLE teams ADD COLUMN lead_pane TEXT");
  if (!teams.has("hands_to")) db.exec("ALTER TABLE teams ADD COLUMN hands_to TEXT REFERENCES teams(id) ON DELETE SET NULL");
  // Teams were formed by hand, as a lead with crew or as peers, before a team was a project's
  // worktree. Those teams had no worktree, so they carry on as standing teams, all with a lead.
  if (teams.has("structure")) {
    if (!teams.has("path")) db.exec("ALTER TABLE teams ADD COLUMN path TEXT");
    if (!teams.has("branch")) db.exec("ALTER TABLE teams ADD COLUMN branch TEXT");
    if (!teams.has("standing")) db.exec("ALTER TABLE teams ADD COLUMN standing INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE teams SET standing = 1; ALTER TABLE teams DROP COLUMN structure;");
  }

  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS teams_path ON teams (path)");

  const messages = columns("messages");
  if (!messages.has("to_founder")) db.exec("ALTER TABLE messages ADD COLUMN to_founder INTEGER NOT NULL DEFAULT 0");
  if (!messages.has("images")) db.exec("ALTER TABLE messages ADD COLUMN images TEXT");
  if (!messages.has("from_office")) db.exec("ALTER TABLE messages ADD COLUMN from_office INTEGER NOT NULL DEFAULT 0");
  if (!messages.has("all_leads")) db.exec("ALTER TABLE messages ADD COLUMN all_leads INTEGER NOT NULL DEFAULT 0");
  if (!columns("replies").has("images")) db.exec("ALTER TABLE replies ADD COLUMN images TEXT");
  // An item's walkthrough of pages; before it, an item had one preview, which reads as a one-page walkthrough.
  const agents = columns("world_agents");
  if (!agents.has("story")) db.exec("ALTER TABLE world_agents ADD COLUMN story TEXT");
  // Which story prompt a story answers (NULL: the first, job-focused one) and the newest prompt the agent was asked to retell it under.
  if (!agents.has("story_prompt")) db.exec("ALTER TABLE world_agents ADD COLUMN story_prompt INTEGER");
  if (!agents.has("story_asked")) db.exec("ALTER TABLE world_agents ADD COLUMN story_asked INTEGER");
  if (!agents.has("ran_at")) db.exec("ALTER TABLE world_agents ADD COLUMN ran_at TEXT");
  if (!agents.has("removed")) db.exec("ALTER TABLE world_agents ADD COLUMN removed INTEGER NOT NULL DEFAULT 0");
  if (!agents.has("last_seen_at")) {
    // We did not track last sighting before this. Give existing records a full three-day grace period.
    db.exec("ALTER TABLE world_agents ADD COLUMN last_seen_at TEXT");
    db.prepare("UPDATE world_agents SET last_seen_at = ?").run(new Date().toISOString());
  }
  if (!columns("items").has("pages")) db.exec("ALTER TABLE items ADD COLUMN pages TEXT");

  // Team instructions were their own tables before agents could talk to each other.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'team_orders'").get()) {
    db.exec(`
        INSERT OR IGNORE INTO messages (id, kind, from_agent_id, team_id, text, work_id, client_id, created_at)
          SELECT id, 'instruction', NULL, team_id, text, NULL, client_id, created_at FROM team_orders ORDER BY rowid;
        INSERT OR IGNORE INTO message_deliveries (message_id, agent_id, state, error, updated_at)
          SELECT order_id, agent_id, state, error, updated_at FROM order_deliveries;
        DROP TABLE order_deliveries;
        DROP TABLE team_orders;
      `);
  }
  migrateUnpresented(db);
  db.exec(AUXILIARY_SCHEMA);
}

// Keep migration numbers append-only. Runtime interrupted-send recovery belongs to the
// owning service, not to schema migration. Redundant legacy constructor DDL is harmless.
const MIGRATIONS: Array<(db: DatabaseSync) => void> = [adoptLegacy, (db) => {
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
}];

function addColumn(db: DatabaseSync, table: string, name: string, definition: string): void {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}

/**
 * One harness session, as the office may store and show it: a hash of harness plus session id. The raw
 * session id routes an owner's replies (DESIGN "Only the owner reads its replies"), so it is never stored
 * beside an agent id or put in a run; equal keys mean the same harness and the same session id.
 */
export function sessionKey(harness: string, sessionId: string): string {
  return createHash("sha256").update(`${harness}\0${sessionId}`).digest("hex");
}

/** Canonical request identity: object key order is irrelevant, array order is significant. */
export function requestFingerprint(value: unknown): string {
  const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
    : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)])) : v;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

/** Compatibility entry point for older additive-presentation migration callers. Database
 * adoption invokes it inside the version transaction; standalone calls are atomic too. */
export function migrateUnpresented(db: DatabaseSync): void {
  const ownsTransaction = !db.isTransaction;
  if (ownsTransaction) db.exec("BEGIN IMMEDIATE");
  try {
    addColumn(db, "items", "presented_head", "TEXT");
    addColumn(db, "items", "presented_path", "TEXT");
    db.exec(`CREATE INDEX IF NOT EXISTS items_presented ON items (presented_path, presented_head, state);
      CREATE TABLE IF NOT EXISTS unpresented_work (
        path TEXT PRIMARY KEY, presented_head TEXT,
        reminded_head TEXT, reminded_at INTEGER, reminded_lead TEXT, reminded_message INTEGER
      );
      CREATE TABLE IF NOT EXISTS whole_team_idle (
        path TEXT PRIMARY KEY, members TEXT, message_after INTEGER,
        notified INTEGER NOT NULL DEFAULT 0, reminded_at INTEGER, head TEXT
      );`);
    addColumn(db, "whole_team_idle", "head", "TEXT");
    if (ownsTransaction) db.exec("COMMIT");
  } catch (err) {
    if (ownsTransaction) db.exec("ROLLBACK");
    throw err;
  }
}

const AUXILIARY_SCHEMA = `
CREATE TABLE IF NOT EXISTS usage_readings (
  meter TEXT PRIMARY KEY, used_percent REAL NOT NULL, resets_at TEXT,
  as_of TEXT NOT NULL, source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_told (key TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS message_loops (
  pair TEXT PRIMARY KEY, sender_id TEXT NOT NULL, last_at INTEGER NOT NULL,
  recent TEXT NOT NULL, warned INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS message_loop_trips (
  pair TEXT PRIMARY KEY, last_at INTEGER NOT NULL, escalated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS office_notices (
  message_id TEXT PRIMARY KEY REFERENCES messages(id), title TEXT NOT NULL,
  agent_ids TEXT NOT NULL, notified INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS undelivered_episodes (agent_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS agent_switches (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, agent_name TEXT NOT NULL, cwd TEXT NOT NULL,
  from_harness TEXT NOT NULL, to_harness TEXT NOT NULL, model TEXT NOT NULL,
  effort TEXT NOT NULL, step TEXT NOT NULL, says TEXT NOT NULL,
  old_pane TEXT, old_name TEXT, new_pane TEXT, new_name TEXT, handoff TEXT,
  asked_at TEXT, error TEXT, batch_id TEXT, seq INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
`;
