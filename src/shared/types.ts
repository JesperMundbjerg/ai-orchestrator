// The domain the service, the UI and the agent CLI share. Agent protocol payloads are the
// `*Input` types; everything else is what the service returns.

export const ITEM_TYPES = ["decide", "try", "milestone"] as const;
/**
 * What a team has that some office tools need (talk protocol v2), so a session never reads a tool it cannot use:
 * `pages` its repository serves pages (a dev server or preview); `comments` page comments can reach it (the same pages);
 * `reviews` it hands work to a team or reviews another's; `pipeline` it has a pipeline.
 */
/** What a team has that some office tools need: `lanes` is a standing team's (its standing sessions). */
export const TEAM_FEATURES = ["pages", "comments", "reviews", "pipeline", "lanes"] as const;
export type TeamFeature = typeof TEAM_FEATURES[number];
/** A program that holds a project's finish back, as the founder is shown it. */
export interface HeldProgram {
  pid: number;
  /** Its OS start time: with the pid it names this one process. */
  start: string;
  folder: string;
  /** "A server", "A terminal", "An app", … */
  what: string;
  name: string;
  since: string;
  port: number | null;
  /** That port is the one the office gave its worktree. */
  ownPort: boolean;
  /** Why the founder's press does not stop it either; null when it does. */
  kept: string | null;
}

/** What holds a finish back, sent with its refusal (`finish_running`). */
export interface HeldFinish {
  programs: HeldProgram[];
  /** Nothing was closed or removed yet; false when the sessions are closed already. */
  untouched: boolean;
}

/** Which office tools a session gets: `lead` answers to the founder (a team's lead, or a session on no team), `crew` to a lead. */
export interface TalkSeat { role: "lead" | "crew"; features: TeamFeature[] }
export type ItemType = (typeof ITEM_TYPES)[number];

/** Human attention, not task progress: an agent can keep working while an item waits. */
export const ITEM_STATES = ["needs_attention", "answer_queued", "delivered", "resolved", "snoozed", "withdrawn"] as const;
export type ItemState = (typeof ITEM_STATES)[number];

/** `stale`: the item changed after this answer was written, so it is held, never delivered. */
export const REPLY_STATES = ["queued", "delivered", "failed", "stale"] as const;
export type ReplyState = (typeof REPLY_STATES)[number];

/** What the user did. `accept` / `request_changes` answer a milestone or a try-it request (Approve /
 * Needs changes), `choose` a decision, `answer` an open question (a decision with no options); `discuss` is free conversation on any type. `tried` is what a
 * try-it request used to be answered with: old replies keep it and stay readable, but it is no longer
 * accepted. `settled` is never the user's to send: the office writes it when the user has verified every page comment a
 * milestone presents (server/markers.ts); it is not an Accept and answers nothing else. */
export const REPLY_ACTIONS = ["choose", "answer", "accept", "request_changes", "tried", "discuss", "settled"] as const;
export type ReplyAction = (typeof REPLY_ACTIONS)[number];

export const HARNESSES = ["pi", "claude", "codex", "manual"] as const;
export type Harness = (typeof HARNESSES)[number];

/** How a reply reaches the owning conversation. */
export type ReplyDelivery =
  | "live" // pushed into the running session
  | "boundary" // handed over at the session's next turn boundary (hook)
  | "pull" // the agent must ask for it (`inbox replies`)
  | "none";

/**
 * What runs a session the office can see: a herdr pane (a terminal), or the office's own SDK session. The service derives
 * capabilities from it; the UI never reads it.
 */
export const AGENT_BACKENDS = ["herdr", "sdk"] as const;
export type AgentBackend = (typeof AGENT_BACKENDS)[number];

/** Where a session's permission prompts are answered: in its terminal, or as Needs-you items in the office. */
export const PERMISSION_ROUTES = ["terminal", "inbox"] as const;
export type PermissionRoute = (typeof PERMISSION_ROUTES)[number];

export interface Capabilities {
  submit: boolean;
  reply: ReplyDelivery;
  /** The agent confirms receipt, so "Delivered" is a fact rather than a hope. */
  ack: boolean;
  /** Bring the owning conversation to the front (via herdr when the session runs in a pane). */
  openConversation: boolean;
  openPreview: boolean;
  /** The office can stop the session's running turn (Stop), rather than a person pressing Esc in its terminal. */
  interrupt: boolean;
  /** Where the session's permission prompts are answered. */
  permissions: PermissionRoute;
  /** Session-only control, advertised by a live integration, with its accepted levels. */
  changeEffort?: { levels: string[] };
  effortUnavailable?: string;
}

/** Live facts about a session from the backend that runs it, when one does. */
export interface Presence {
  source: AgentBackend;
  /** The backend's handle for the session: a herdr pane id, or `sdk:<record id>` for an SDK session (never its raw session id). */
  paneId: string;
  status: "idle" | "working" | "blocked" | "done" | "unknown";
  name: string | null;
  title: string | null;
  seenAt: string;
}

export interface Binding {
  harness: Harness;
  /** Stable session identity: a Pi session file, a Claude session UUID or a Codex thread id. */
  sessionId: string;
  cwd: string | null;
}

export interface Project {
  id: string;
  name: string;
  root: string | null;
  objective: string;
  pinned: boolean;
  createdAt: string;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  objective: string;
  activity: string;
  nextMilestone: string;
  lastDecision: string;
  lastAcceptedMilestone: string;
  parked: boolean;
  binding: Binding;
  capabilities: Capabilities;
  presence: Presence | null;
  createdAt: string;
  updatedAt: string;
  /** Who in the office runs this task and what they are doing, when the office knows (state() and detail() only). */
  agent?: AgentGlance | null;
}

/** An office agent at a glance, for an item's whose-turn line: built only from what the office sees. */
export interface AgentGlance {
  name: string;
  status: Presence["status"] | "offline";
  /** What its harness reports it doing right now ("Bash: npm test"), only while working. */
  doing: string | null;
}

export interface Option {
  id: string;
  label: string;
  consequence: string;
}

export interface Preview {
  url: string;
  viewport: "desktop" | "phone" | null;
  setup: string;
}

/** One step of a walkthrough: a live page to look at, and what to look for on it. */
export interface Page {
  url: string;
  label: string;
  /** What to look at on this page; empty when the label says it. */
  look: string;
}

/** Whether a page answers now, and whether it lets the office frame it (null: not known). */
export interface PageCheck {
  reachable: boolean;
  status: number | null;
  framable: boolean | null;
  /** The page is the Review Inbox's own app, which is never shown inside itself. */
  own: boolean;
  checkedAt: string;
}

export type EvidenceKind = "image" | "video" | "url" | "document";

export interface Evidence {
  id: string;
  itemId: string;
  revision: number;
  kind: EvidenceKind;
  /** Served by the service for stored attachments, or the external URL. */
  href: string;
  caption: string;
  capturedAt: string;
  sourceRevision: string;
}

export interface Item {
  /** Worktree HEAD when this revision was put in front of the founder. */
  presentedHead?: string | null;
  id: string;
  taskId: string;
  key: string;
  type: ItemType;
  revision: number;
  title: string;
  request: string;
  context: string;
  /** Milestones: what was fixed or changed, one or two plain sentences. Empty on older milestones and on other item types. */
  fixed?: string;
  recommendation: string;
  options: Option[];
  check: string;
  preview: Preview | null;
  /** The pages to go through, in order. An item with only a preview has that one page. */
  pages: Page[];
  /** The agent is waiting on this answer, rather than carrying on with other work. */
  blocking: boolean;
  state: ItemState;
  snoozedUntil: string | null;
  /** When the founder put this item at the back of the queue; null if they have not. It still needs them. */
  backedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Reply {
  id: string;
  itemId: string;
  revision: number;
  action: ReplyAction;
  choice: string | null;
  text: string;
  /** Images you attached: upload ids, served at /uploads/<id>. */
  images: string[];
  state: ReplyState;
  error: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

/**
 * The agent's side of an item's conversation, from `inbox reply KEY "…"`. The founder's side is the item's replies.
 * Stored for good, like every message.
 */
export interface ItemMessage {
  id: string;
  itemId: string;
  revision: number;
  /** answer: the agent has answered, the turn is the founder's again; interim: a progress line, its answer still owed. */
  kind: "answer" | "interim";
  /** The founder's own words decided this decision; its options are retired (decide only). */
  settles: boolean;
  text: string;
  createdAt: string;
  /** When the founder saw it; null while unread. */
  seenAt: string | null;
}

/**
 * Whose move an item's conversation waits on, derived from stored facts (shared/thread.ts), never stored:
 * founder (the item needs you), agent (you wrote, the agent owes an answer), answered (you answered; the agent acts),
 * closed (resolved or withdrawn).
 */
export interface ItemThread {
  turn: "founder" | "agent" | "answered" | "closed";
  /** The founder's message the agent owes an answer to (turn agent). */
  waitingOn: string | null;
  /** The newest delivery that failed at the current revision: the founder's move is Retry. */
  failed: string | null;
  /** The agent's newest progress line since the founder's message it owes an answer to. */
  interim: ItemMessage | null;
  /** Agent messages the founder has not seen yet. */
  unread: number;
  /** Messages on the item, both sides. */
  messages: number;
  /** When the agent last wrote on the item. */
  lastAgentAt: string | null;
}

/**
 * One line of an item's conversation as the office timeline shows it, beside what you said to the agent: your reply
 * (with its delivery state) or the agent's answer on the item, with the item it belongs to.
 */
export interface ItemTalk {
  id: string;
  taskId: string;
  item: { id: string; key: string; title: string; type: ItemType };
  createdAt: string;
  /** Yours: the reply, and the label of the option it chose. */
  reply: Reply | null;
  choiceLabel: string | null;
  /** The agent's message on the item. */
  message: ItemMessage | null;
}

export interface HistoryEvent {
  id: number;
  at: string;
  actor: "user" | "agent" | "system";
  taskId: string | null;
  itemId: string | null;
  kind: string;
  detail: Record<string, unknown>;
}

export interface ItemSummary extends Item {
  evidenceCount: number;
  /** Videos attached to the current revision. */
  videoCount?: number;
  thumbnail: string | null;
  lastReply: Reply | null;
  thread: ItemThread;
  /** You answered with words and the agent has replied, unread: in Needs you to be read, the item still answered. */
  toRead?: { answer: Reply; message: ItemMessage };
}

/** What the office can do with an agent's session from its own pages. */
export interface AgentCapabilities extends Pick<Capabilities, "changeEffort" | "effortUnavailable"> {
  /** Its running turn is stopped from the office (Stop). */
  interrupt?: boolean;
  /** Its conversation is read and written in the office's own view: no terminal holds it. */
  conversation?: boolean;
  /**
   * The model its running session is on is changed from the office, from its next request on (a running turn's included).
   * `current` is the model it was started on or last changed to, null when it was given none; `models`, what to offer.
   */
  changeModel?: { current: string | null; models: Array<{ id: string; label: string }> };
  /**
   * Where the founder can move its session, the same conversation going on: `office` (from its terminal, with Claude sessions
   * in the office turned on) or `terminal` (back from the office). Only while it is free does a move go ahead.
   */
  move?: "office" | "terminal";
  /**
   * The talk version the founder can restart a lead's session on, in its terminal, the same conversation going on: 2 gives
   * it the office's tools, which a move into the office needs; 1 takes them away again.
   */
  restartTalk?: 1 | 2;
}

/**
 * The office's LaunchAgent (macOS, Settings): whether the founder installed it, whether launchd holds it and runs this office,
 * and why an office does not offer it. Only the live office offers it.
 */
export interface LaunchAgentState {
  /** The office runs on macOS: elsewhere there is nothing to show. */
  mac: boolean;
  offered: boolean;
  /** Why this office does not offer it (a scratch office, a missing opt-in). */
  refused?: string;
  /** The one file installing writes. */
  file: string;
  installed: boolean;
  /** launchd holds the job now. */
  loaded: boolean;
  /** This office is the job's run. */
  runsThis: boolean;
  /** Installed, but switched off in Login Items (launchd lists it disabled), so it starts nothing. */
  switchedOff: boolean;
  /** While an agent works the office keeps the Mac awake: what it runs on now, or null while nobody works. */
  awake: "mains" | "battery" | null;
  /** Why the installed file should be written again (it names a node an upgrade may remove); absent when it is as installing writes it. */
  older?: string;
}

/** Claude sessions in the office (Settings, a preview, off by default): only while it is on can a session move into the office. */
export interface SdkPreviewState {
  enabled: boolean;
  /** The project hooks each session in the office runs, one entry per live session that has a set. */
  hookSets?: SessionHookSet[];
}

/**
 * Why a hook committed in the project's `.claude/settings.json` is not run in a session in the office: another event than
 * PreToolUse, PostToolUse, PostToolUseFailure, UserPromptSubmit, Stop, SubagentStop, StopFailure or SessionEnd, a hook type other than `command`, no command, the installer's pipeline entry (the office runs
 * that guard itself), a command over 8,192 characters, a matcher that is no regular expression, a time limit not between
 * 1 s and 10 min, more than 64 hooks, a file over 1 MiB, a project file the commit does not hold (it would run the working
 * copy's), an import the commit does not hold or outside the project, or a package import its kept copy cannot reach.
 */
export type HookNotRunWhy = "event" | "type" | "no-command" | "office-guard" | "long-command" | "matcher" | "timeout" | "too-many" | "large-file" | "working-copy" | "import" | "package";

/** The project hooks a session in the office runs: read from its main checkout's commit, each file kept at its fingerprint. */
export interface SessionHookSet {
  agent: string;
  harness: string;
  project: string;
  commit: string;
  /** The first 16 hex characters of the set's fingerprint. */
  fingerprint: string;
  /** Whether the office runs the project's pipeline guard in it (`inbox pipeline install-hooks`). */
  pipelineGuard: boolean;
  /** Why its kept set cannot run, when it cannot: every call it makes is refused. */
  error: string | null;
  runs: { event: string; matcher: string; command: string; timeout: number }[];
  /** Each kept file, with the first 16 hex characters of its SHA-256. */
  files: { path: string; sha256: string }[];
  notRun: { event: string; matcher: string; command: string; why: HookNotRunWhy; detail?: string }[];
}

/** A move that went ahead: the agent's session runs at `runs` now, in the same conversation. */
export interface AgentMoved {
  agentId: string;
  runs: "office" | "terminal";
}

/** What a session waits at in its terminal, as the terminal shows it. */
export interface TerminalAsks {
  pane: string;
  lines: string[];
}

/** A restart that went ahead: the lead's session runs in its terminal, in the same conversation, on this talk version. */
export interface AgentRestarted {
  agentId: string;
  talk: 1 | 2;
}

/** One line of an agent's conversation in the office's conversation view, rendered from its harness's own record. */
export interface ConversationEntry {
  /** Stable from one read to the next. */
  key: string;
  at: string | null;
  /** prompt: what reached the agent; say: its own words; tool: a call it made; result: what the call gave back. */
  kind: "prompt" | "say" | "tool" | "result";
  text: string;
  /** The tool of a call or of its result. */
  tool: string | null;
  /** A result that was an error. */
  error: boolean;
  /** Who a prompt is from, as the office's tag on it says: `founder`, `office`, or an agent's name; null when untagged. */
  from: string | null;
}

export interface AgentConversation {
  agentId: string;
  /** Oldest first. */
  entries: ConversationEntry[];
  /** The session said more before these: only its most recent part is served. */
  earlier: boolean;
}

/**
 * What an SDK session asks before a tool call that would have prompted in its terminal, as the founder sees it in Needs you
 * (src/server/sdk/permission-items.ts). Answered only by the founder's own answer: approve-all never answers one.
 */
export interface PermissionItem {
  id: string;
  /** The session's handle (`sdk:<record id>`), and its agent in the office when it is seated. */
  handle: string;
  agent: { id: string; name: string } | null;
  toolName: string;
  /** Claude's own words for the ask, as it gave them. */
  title: string | null;
  displayName: string | null;
  description: string | null;
  decisionReason: string | null;
  blockedPath: string | null;
  /** A subagent's ask names it. */
  subagent: string | null;
  action: PermissionAction;
  /** "Allow for this session" is offered: claude suggested the rules for it. */
  forSession: boolean;
  state: PermissionState;
  answer: PermissionAnswerGiven | null;
  /** Why it was withdrawn: the turn was stopped, the session ended, or claude no longer asks. */
  withdrawnWhy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const PERMISSION_STATES = ["waiting", "answered", "withdrawn"] as const;
export type PermissionState = (typeof PERMISSION_STATES)[number];

export const PERMISSION_ANSWERS = ["allow", "allow-session", "deny"] as const;
export type PermissionAnswerGiven = { answer: (typeof PERMISSION_ANSWERS)[number]; note: string | null; at: string };

/** The action itself, for the card: a command, a diff the office computed against the file on disk, an MCP call, or the input. */
export type PermissionAction =
  | { kind: "command"; command: string; description: string | null; cwd: string | null }
  | { kind: "edit"; path: string; diff: string; truncated: boolean; note: string | null }
  | { kind: "mcp"; server: string; tool: string; input: string }
  | { kind: "input"; input: string };

export interface InboxState {
  projects: Project[];
  tasks: Task[];
  items: ItemSummary[];
  herdr: "connected" | "unavailable";
}

export interface ItemDetail {
  item: Item;
  task: Task;
  project: Project;
  evidence: Evidence[];
  replies: Reply[];
  /** The agent's messages on the item, oldest first; with replies, the item's conversation. */
  messages: ItemMessage[];
  thread: ItemThread;
  /** As on ItemSummary. */
  toRead?: ItemSummary["toRead"];
  history: HistoryEvent[];
  /** Present when a pipeline run presented this revision for its "Founder approves" step. Approve-all never
   * answers it; only the founder's own Accept counts, and a later message does not withdraw it. */
  pipelineApproval?: { runId: string; accepted: boolean };
}

// ── Agent protocol inputs ────────────────────────────────────────────────────────────────

export interface SessionInput {
  harness?: Harness;
  sessionId?: string;
  cwd?: string;
  /** herdr pane, used to resolve harness and session when the caller cannot name them. */
  paneId?: string;
}

export interface EvidenceInput {
  kind?: EvidenceKind;
  /** A local file the agent explicitly attaches; the service copies it into its own storage. */
  path?: string;
  url?: string;
  caption?: string;
  sourceRevision?: string;
}

export interface SubmitInput {
  session: SessionInput;
  project?: { name?: string; root?: string; objective?: string };
  task?: { title?: string; objective?: string };
  item: {
    /** Stable per task: resubmitting a key revises that item instead of adding a duplicate. */
    key?: string;
    type: ItemType;
    title: string;
    request?: string;
    context?: string;
    /** Milestones: what was fixed or changed, one or two plain sentences (required for a new milestone). */
    fixed?: string;
    recommendation?: string;
    options?: Array<string | Partial<Option>>;
    check?: string;
    preview?: Partial<Preview> | string;
    /** A walkthrough: "Label=URL" or {url, label, look}, in the order to go through them. */
    pages?: Array<string | Partial<Page>>;
    blocking?: boolean;
    evidence?: EvidenceInput[];
    /** Milestones: the team's page comments (pc-…) it presents. They show it, so it makes no card. */
    markers?: string[];
    /** Milestones: what it shows that no page comment covers; it then has a card, for that work. */
    also?: string;
  };
}

/** A milestone its page comments show: it has no card. `notFixed` are those the founder cannot judge yet; `pictures` counts its images and videos, which no comment shows. */
export interface ShownByComments { comments: string[]; notFixed: string[]; pictures: number }

export interface SubmitResult {
  itemId: string;
  taskId: string;
  revision: number;
  /** false when an identical resubmission changed nothing. */
  changed: boolean;
  /** Things the agent should know now, e.g. a page that will not show inline. */
  warnings?: string[];
  /** Set when it made no card, because its page comments show it. */
  shown?: ShownByComments;
}

export interface ActivityInput {
  session: SessionInput;
  activity?: string;
  nextMilestone?: string;
  title?: string;
}

/** What an agent receives: the answer plus enough of the question to act on it alone. */
export interface PendingReply {
  deliveryId: string;
  itemId: string;
  itemKey: string;
  itemTitle: string;
  itemType: ItemType;
  revision: number;
  action: ReplyAction;
  choice: string | null;
  choiceLabel: string | null;
  text: string;
  /** Absolute paths of the images you attached, for the agent to read. */
  images: string[];
  createdAt: string;
  /** The item's thread: on talk v2, `say` on it answers on the item. */
  thread?: string;
  /** The reply as a session on talk v2 reads it: one `<office kind=answer …>` line and the founder's words. Absent for v1. */
  turn?: string;
}

/**
 * An office message waiting for a session outside herdr (`POST /api/agent/messages`): one delivery to the
 * caller's agent, handed out until the session acknowledges it.
 */
export interface PendingMessage {
  /** Stable per message and recipient: `<messageId>:<agentId>`. Dedupe and acknowledge by it. */
  deliveryId: string;
  messageId: string;
  kind: MessageKind;
  /** null when it is from the founder or the office. */
  fromAgentId: string | null;
  /** The sender's office name, "founder" or "office". */
  fromName: string;
  teamId: string | null;
  text: string;
  /** Absolute paths of attached images, for the agent to read. */
  images: string[];
  createdAt: string;
  /** The message as a herdr pane would have it typed: sender's standing, the text, and how to answer. */
  prompt: string;
}

/** The session settled a pending message (`POST /api/agent/messages/ack`). */
export interface MessageAck {
  deliveryId: string;
  messageId: string;
  state: DeliveryState;
  error: string | null;
}

// ── The office world ─────────────────────────────────────────────────────────────────────

/**
 * The agents working on one project. A project is a git worktree: every agent working in it is
 * on the project, and finishing the project removes the worktree. A standing team, such as
 * Mission Control, has no worktree of its own: its agents keep their own checkouts and it is
 * never finished. Every team with anyone in it has one lead, who divides the work.
 */
export interface Team {
  id: string;
  name: string;
  /** What the project is for, in your words. Every agent on it is told this. */
  purpose: string;
  /** The team its finished work goes to for review. */
  handsTo: string | null;
  /** The worktree checkout; null for a standing team. */
  path: string | null;
  branch: string | null;
  standing: boolean;
  /**
   * Worktrees it owns besides its own (its lanes): an agent working in one is on it. Finishing it never removes a lane
   * someone added; a crew worktree the office made for it (`crewWorktrees`) goes with it once its work has landed.
   */
  worktrees: string[];
  /**
   * The worktrees among `worktrees` that the office made for crew (`inbox pane`, `inbox team checkout`), each with the dev
   * server port it hands out there (null when the repository's orchestrator.json names no `devServer`). `inbox pane
   * finish` removes one; finishing the project removes them all. Absent from a service that predates them.
   */
  crewWorktrees?: CrewWorktree[];
  /**
   * Its folders (its own worktree, lanes) that are missing on disk, each since it was first seen missing. The team keeps
   * them, with its settings, lanes and agents, for 10 minutes and while a running agent works inside; a folder that comes
   * back is simply the team's again. Empty or absent while every folder is there.
   */
  missing?: Array<{ path: string; since: string }>;
  createdAt: string;
  /** What its lead is for, in the founder's words; delivered to the lead on every start the office causes. Empty for none. */
  leadRole?: string;
  /** A role file in the team's repository (for example `.claude/skills/mission-control/SKILL.md`), read afresh at each lead start. Empty for none. */
  leadRolePath?: string;
  /** Why that file is not (fully) delivered right now: not found, unreadable, empty or cut. Null when it is, or none is set. */
  leadRoleProblem?: string | null;
  /** How the team lands work, in the founder's words ("land <checkout> <sha>"); given to every lead and crew brief and to an agent that idles with unlanded work. Empty for none. */
  mergeInstruction?: string;
  /** A file in the team's repository (for example `.claude/skills/worktree-sync/SKILL.md`), read afresh each time it is delivered. Empty for none. */
  mergeInstructionPath?: string;
  /** Why that file is not (fully) delivered right now; null when it is, or none is set. */
  mergeInstructionProblem?: string | null;
}

export type AgentRole = "lead" | "member";

/**
 * One agent as the office shows it. Its identity is the harness plus the checkout it works in,
 * not the session, so a lane keeps its name, face and desk when its session is restarted.
 */
export interface WorldAgent {
  /** Short stable id derived from the identity, safe in URLs. */
  id: string;
  identity: string;
  name: string;
  harness: Harness;
  cwd: string | null;
  /** The repository the checkout belongs to. */
  project: string | null;
  /** The branch git says its checkout is on; null without a checkout, or on a detached HEAD. */
  branch: string | null;
  status: Presence["status"] | "offline";
  /** Shown offline, yet last seen in a terminal while the office can see none (herdr closed): it may still run. Absent otherwise. */
  statusUnknown?: true;
  title: string | null;
  paneId: string | null;
  /** Inbox tasks of this agent: their items are what it queues at your desk with. */
  taskIds: string[];
  teamId: string | null;
  role: AgentRole;
  /** It has asked you something in the inbox and says it cannot go on until you answer. */
  waitingOnYou: boolean;
  /**
   * Why its session stopped on its own, in plain words the service fills ("usage limit reached", "account needs attention:
   * billing"): it is blocked, yet asks nothing, neither you (waitingOnYou) nor at a prompt, and still takes messages, the
   * next of which it carries on with. Absent otherwise.
   */
  stoppedWhy?: string;
  /**
   * It stopped because this sign-in failed (its name, as the founder knows it), and carries on by itself once it works again:
   * one line says so for all of them, so it holds no team up and is announced nowhere. Absent otherwise.
   */
  awaitsSignIn?: string;
  /**
   * Its restart stands still because its session asks something in its terminal, or is not ready there: which pane, and the
   * last lines that stand in it, as they are. Only a person answers; until then what is said to it waits. Absent otherwise.
   */
  terminalAsks?: TerminalAsks;
  /** What it is doing right now, from its harness's own events: "Bash: npm test". */
  doing: string | null;
  /** Sub-agents it has running, such as reviewers. */
  helpers: Helper[];
  /** Server-selected safe projector code while reviewing; a reported helper read wins. */
  reviewExcerpt?: ReviewExcerpt | null;
  /**
   * The model its harness last said this session runs, to the office or in its own session file; null when it has not said. A
   * Claude session the office runs: the model claude says it runs, and one it was changed to at once; never an alias.
   */
  model: AgentModel | null;
  capabilities?: AgentCapabilities;
  effort?: AgentEffort;
  /** The name its session goes by in its own harness (Pi's session name, shown in its title), as the harness reported it; null when it has not said. */
  sessionName: string | null;
  /** It has been seen running in herdr; a record that never has is a name with nobody behind it. */
  ran: boolean;
  /**
   * 2 when its session talks through the office's tools and reads typed office turns (talk protocol v2: it said so, or
   * crew_start started it on a talk 2 choice); absent on today's protocol, so a v1 agent reads as before.
   */
  talk?: 2;
}

/**
 * Reported level stays separate from a requested change until the session acknowledges it. A Claude session in a terminal
 * only shows one, read from its transcript: the level its latest reply ran at, null once a /model switch or a restart may
 * have changed it, until the next reply.
 */
export interface AgentEffort {
  current: string | null;
  request: { id: string; level: string; state: "pending" | "confirmed" | "failed"; error?: string } | null;
}
export interface EffortReport {
  current: string;
  levels: string[];
  result?: { id: string; error?: string };
}

/** A model as the harness names it: its own id, and a short label to show. */
export interface AgentModel {
  /** "claude-opus-5-6", or Pi's "anthropic/claude-opus-5-6". */
  id: string;
  /** "Opus 5.6". */
  label: string;
}

/** Reported by an agent's harness to POST /api/agent/events. */
export interface ActivityEvent {
  kind: "tool" | "tool_end" | "idle" | "helper_start" | "helper_stop" | "model" | "session_name" | "effort";
  tool?: string;
  input?: Record<string, unknown>;
  /** The harness's id for one tool call, so its end can be matched to its start. */
  callId?: string;
  helperId?: string;
  helperType?: string;
  /** For "model": the model the harness runs now. */
  model?: AgentModel;
  /** For "session_name": the session's name in its harness now; null or empty when it has none. */
  sessionName?: string | null;
  /** For "effort": read back from the running session, not an assumed setting. */
  effort?: EffortReport;
}

/** A sub-agent working for an agent while it runs. */
export interface Helper {
  id: string;
  /** Its kind, such as "architecture-reviewer". */
  type: string;
  startedAt: string;
  /** Safe, checkout-relative source last viewed by this helper; prepared by the service. */
  excerpt?: ReviewExcerpt | null;
}

export interface ReviewExcerpt {
  /** Event time, for choosing the last read when several reviewers run. */
  viewedAt?: number;
  path: string;
  startLine: number;
  lines: string[];
}

/**
 * Where a team stands, as one word. `blocked` means the team cannot go on without you: its
 * lead is stuck, or someone is and nobody else is still working.
 */
export type TeamStatus = "blocked" | "working" | "idle" | "offline";

export interface WorldTeam extends Team {
  /** Branch commits outside base and the most recently presented HEAD. */
  unpresentedCommits?: number;
  status: TeamStatus;
  /** Who holds the team up, when it is blocked. */
  blockedBy: string[];
  /** Its lead is offline (or it has none) while others have waited on it past the threshold; null otherwise. */
  stalled?: TeamStall | null;
}

/** A team nobody can move: no lead online, and something has waited on it for ten minutes or more (leadwatch.ts). */
export interface TeamStall {
  teamId: string;
  teamName: string;
  /** The offline lead; null when the team has none. */
  leadId: string | null;
  leadName: string | null;
  /** When the oldest thing still waiting on it started waiting (ISO). */
  since: string;
  /** How many things wait: queued messages to its lead, work handed to it for review, pipeline steps reported to its lead. */
  waiting: number;
  /** Who is held up, as the founder reads it: other teams by name, agents by name, and "you" for your own messages. */
  blocking: string[];
  blockingAgentIds: string[];
  /** Its other members, running first: who the founder can make lead. Empty when a desktop session leads it. */
  candidates: Array<{ id: string; name: string; running: boolean }>;
  /**
   * Set only when its lead is a session outside herdr (a Claude Code desktop session): when that session last spoke to
   * the office (ISO). Such a lead is idle between turns, not gone, and the office never offers to replace it.
   */
  leadLastSpokeAt?: string;
}

/** A repository agents work in, where a new project's worktree can be made. */
export interface Repository {
  name: string;
  root: string;
  /** The branch its main checkout is on, which a new project's branch starts from. */
  base: string | null;
  /** What the project says about itself in `orchestrator.json` at its main checkout; null without one, or when it is invalid. */
  adapter: ProjectAdapter | null;
  /** What is wrong with `orchestrator.json`: why it was not read, or keys it ignored. */
  adapterProblems: string[];
}

/**
 * A project's own description, read from `orchestrator.json` in its main checkout: the boundary
 * between the orchestration here and the project (docs/ORCHESTRATION.md). No project code runs here;
 * commands are named for agents' briefs, never run by the service.
 */
export interface ProjectAdapter {
  /** The key in `/api/p/:project`; the repository's folder name when the file does not say. */
  project: string;
  /** Where work lands. */
  integrationBranch: string | null;
  /** Where the project's pages are served, e.g. "http://localhost:3000". */
  preview: { base: string } | null;
  comments: { kinds: string[]; anchor: string[]; charter: string | null; leaseMinutes: number | null } | null;
  decisions: { maxQuestion: number | null } | null;
  /** Check commands by tier ("changed", "full", "release"). */
  checks: Record<string, string>;
  reviewers: { perSlice: string[]; cap: string | null } | null;
  land: { mode: string | null; publish: string | null; setup: string | null } | null;
  /** Commands its lead may run in the office that are neither a check nor landing; present only when the file names some. */
  leadCommands?: string[];
  /** The project's standing agents, by the names its own tools use. */
  lanes: AdapterLane[];
  /** How its dev server takes a port, so each crew worktree gets one of its own; present only when the file names one. */
  devServer?: DevServer | null;
  mainServer?: MainServer | null;
}

/** One of a project's standing lanes as the office sees it: the adapter's name joined to an agent. */
export interface Lane {
  name: string;
  role: string | null;
  /** The office agent behind it; null when nobody matching runs or ever ran. */
  agentId: string | null;
  agentName: string | null;
  harness: Harness | null;
  model: string | null;
  state: "idle" | "working" | "blocked" | "held" | "offline";
  doing: string | null;
  branch: string | null;
  /** Ids of the comments it holds (filled once comments live here). */
  carrying: string[];
  why: string | null;
}

/** GET /api/p/:project/queue: who works the project's queue, and how the queue stands. */
export interface ProjectQueue {
  project: string;
  lanes: Lane[];
  counts: { waiting: number; assigned: number; working: number; held: number; fixed: number };
  held: unknown[];
  paused: boolean;
}

/** A crew worktree the office made for a team, and the dev server port it gave it. */
export interface CrewWorktree {
  path: string;
  /** The port its dev server listens on, which the office handed out and nobody else is given; null when the repository declares no dev server. */
  devPort: number | null;
}

/**
 * How a repository's dev server takes its port (orchestrator.json `devServer`): the office hands each crew worktree its own
 * port from `ports`, passes it to the crew member's pane as the environment variable `env`, and frees it when the worktree
 * goes. `command` is what starts it, told to the crew; the office never runs it.
 */
export interface DevServer {
  /** The first and last port the office may hand out, inclusive. */
  ports: [number, number];
  /** The environment variable the dev server reads its port from. */
  env: string;
  command: string | null;
}

/**
 * The one server a repository runs from its main checkout (orchestrator.json `mainServer`). The founder can have the Mac run
 * it: installed from Settings as its own LaunchAgent (server/projectserver.ts), it runs whether the office does or not.
 */
export interface MainServer {
  /** Where the command runs, absolute, inside the main checkout. */
  folder: string;
  /** What starts it: one line for /bin/sh. */
  command: string;
  port: number;
  /** The environment variable the command gets the port in. */
  env: string;
}

/** Who listens on a port: `folder` is where it runs, when that can be read. */
export interface PortHolder { pid: number; command: string; folder: string | null }

/** A project's server as launchd runs it, for Settings and `inbox server`. */
export interface ProjectServerState {
  project: string;
  /** The repository's main checkout; null when only the installed file is left of the project. */
  root: string | null;
  /** Why this office installs none (a scratch office); absent when it does. */
  refused?: string;
  /** What orchestrator.json declares now, and the whole file installing it would write. */
  declared: MainServer | null;
  plist: string | null;
  /** What was installed: it runs until the founder installs again, whatever the declaration says since. */
  installed: MainServer | null;
  file: string;
  /** What an install now would change of the installed one, a line each. */
  differs: string[];
  /**
   * `off`: not installed. `stopped`: installed, but launchd does not hold it. `starting`: it runs, or runs again in a moment,
   * and nothing answers on the port yet. `failing`: it ended with an error, or something else has the port.
   */
  status: "off" | "stopped" | "starting" | "running" | "failing";
  /** The status in a sentence, when it needs one. */
  why?: string;
  /** Something other than this server listens on its port. */
  heldBy?: PortHolder;
  /** What the office is doing to it now; anything else asked meanwhile is refused. */
  busy?: "install" | "remove" | "restart";
  /** Why the last of those did not work. */
  error?: string;
  logFile: string;
  /** The log's last lines. */
  log: string[];
}

/** What making a crew worktree answers (`inbox pane`, `inbox team checkout`). */
export interface CrewWorktreeMade {
  /** The pane opened in it for the crew member; null for `inbox team checkout`, which opens none. */
  paneId: string | null;
  path: string;
  branch: string;
  /** What it branched from: the repository's integration branch as git has it (`origin/dev`, `dev`), or the main checkout's branch. */
  base: string | null;
  /** Its dev server's port and how to reach it; null when the repository declares no dev server. */
  devServer: { port: number; env: string; url: string; command: string | null } | null;
}

/** A crew member a lead started in one call (`crew_start`): where it runs, on what, and the name it is reached by. */
export interface CrewStarted {
  /** herdr's name for it, which `say` reaches. */
  name: string;
  paneId: string;
  harness: Harness;
  model: string;
  effort: string;
  /** The talk protocol it reads: 2 when the rule's choice gives it the office's tools. */
  talk: 1 | 2;
  /** Its own crew worktree; null for one started in the lead's checkout (`shared`). */
  worktree: CrewWorktreeMade | null;
  /** The thread its task went on, as its lead's message; its reports share it. */
  thread: string;
}

export interface AdapterLane {
  name: string;
  /** Absolute path of the checkout it works in (given relative to the main checkout). */
  worktree: string | null;
  /** The agent's own name, when that differs from `name`: herdr's name for it, or its Pi session name. Matched exactly. */
  agent: string | null;
  harness: Harness | null;
  model: string | null;
  /** "router" for the one that routes comments (Mission Control); otherwise a worker. */
  role: string | null;
  /**
   * The project's own command for its standing session, as argv: the office runs it with
   * `--status --json` to check the lane and `--recover ...` only on an explicit Recover
   * (docs/ORCHESTRATION.md). Null when the lane declares none.
   */
  attach: string[] | null;
}

/** What a lane's attach command answered, by its exit code and its last line of JSON. */
export interface AttachReport {
  state: "connected" | "disconnected" | "busy" | "unavailable" | "refused" | "failed";
  reason: string;
  /** The session the project registered for the lane. */
  registered: { session: string; pane: string | null } | null;
  companion: { pid: number; fresh: boolean; log: string | null } | null;
  /** The registered session's last completed turn, as the project reports it: not proof of any particular work. */
  progressAt: string | null;
  /** On recover: whether anything was written or started. */
  changed: boolean;
}

/** The founder's last explicit recovery of a lane, held only while the service runs. */
export interface LaneRecovery {
  /** `attached`: a status run started after the attach shows that session connected, in that pane and checkout, with a fresh heartbeat. */
  state: "running" | "attached" | "busy" | "unavailable" | "refused" | "failed";
  agentId: string;
  agentName: string;
  session: string;
  pane: string;
  at: string;
  reason: string | null;
  /** The companion's log, when the command named one for a failure. */
  log: string | null;
}

/** GET /api/lanes: a standing lane with an attach command, as the project and the office both see it. */
export interface StandingLane {
  project: string;
  lane: string;
  repository: string;
  worktree: string;
  /** `connected` only when the project says so and the office sees that exact session running; `unknown` is never treated as gone. */
  state: "checking" | "connected" | "disconnected" | "busy" | "unknown";
  reason: string | null;
  checkedAt: string | null;
  registered: {
    session: string;
    pane: string | null;
    agentId: string | null;
    agentName: string | null;
    teamName: string | null;
    role: AgentRole | null;
    running: boolean;
  } | null;
  companionPid: number | null;
  /** The registered session's last completed turn, when the project reports one; informational only. */
  lastTurnAt: string | null;
  /** Running agents in the lane's worktree a recovery may name, leads first. Nobody is made lead by it. */
  candidates: { agentId: string; name: string; teamName: string | null; role: AgentRole; harness: Harness }[];
  recovery: LaneRecovery | null;
}

export const DELIVERY_STATES = ["queued", "sending", "delivered", "failed"] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

/**
 * `instruction`: from you to a team. `message`: one agent to another agent or team.
 * `handoff`: finished work passed to a team to review. `review`: that team's verdict,
 * back to whoever handed it over.
 */
export const MESSAGE_KINDS = ["instruction", "message", "handoff", "review"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export interface Delivery {
  agentId: string;
  state: DeliveryState;
  error: string | null;
  updatedAt: string;
  /** While `sending`: its session has it and has not read it yet, such as in a running turn, which reads it when the tool calls that run have ended. */
  onItsWay?: boolean;
  /** Why it waits, worded for its sender: an urgent message all the same, any message while a usage limit holds (and until when). */
  waits?: string;
  /** While queued for an agent that is offline: who, worded for the sender ("Mission Control's lead (Alma)"). */
  offline?: string;
}

/** Something said in the office, and how it reached each agent it was meant for. */
export interface Message {
  id: string;
  kind: MessageKind;
  /** null when it is from you or the office. */
  fromAgentId: string | null;
  /** The team it was addressed to, when it was addressed to a team. */
  teamId: string | null;
  text: string;
  /** Images you attached: upload ids, served at /uploads/<id>. */
  images: string[];
  workId: string | null;
  createdAt: string;
  deliveries: Delivery[];
  /** An agent's answer or an office notice to you: it goes to nobody's terminal. */
  toFounder: boolean;
  /** Said by the office itself (such as a browser left running), not by you, though it has no agent as sender. */
  fromOffice?: boolean;
  /** Agents concerned by an office-to-founder notice, not terminal recipients. */
  aboutAgentIds?: string[];
  /** One founder instruction shared with the selected project and standing-team leads. */
  allLeads?: boolean;
  /**
   * The thread it belongs to: minted for a new message, inherited by an answer on it (`say` with `thread`). Opaque;
   * always set by the office, absent only on messages built elsewhere.
   */
  thread?: string;
  /** Its sender said nobody needs to act on it (`say` with `fyi`): it comes with the next turn, and starts none for 9 minutes, or at all once the agent has been quiet for an hour. */
  fyi?: boolean;
  /** Its sender, the lead of who it is for, marked it urgent (`say` with `urgent`): it goes into a running turn, as that lead's answer to the member's last word on a thread does unmarked. */
  urgent?: boolean;
  /** A crew member's report to its lead (`report`), as its fields; `text` is the same report as the lead reads it. */
  report?: CrewReport;
  /** An office notice: what it is about, and, where it has one, its line for a session on talk v2 (`text` is today's). */
  notice?: OfficeNotice;
}

/**
 * What an office notice is about (`team-idle`, `unpresented`, `ack-loop`, …), typed on talk v2 as `about=`, and its one
 * line there, naming the office's tools. Without `text`, a session on v2 is typed today's text.
 */
export interface OfficeNotice {
  about: string;
  text?: string;
}

export const REPORT_STATUSES = ["done", "blocked", "progress"] as const;
/** A crew report in the six parts leads ask for, as fields: the lead reads them as one short message on the task's thread. */
export interface CrewReport {
  status: typeof REPORT_STATUSES[number];
  /** Files changed. */
  changed: string[];
  why: string;
  /** Each "command: result". A done report has at least one. */
  verified: string[];
  leftUndone?: string;
  needsOutside?: string;
  questions?: string;
  commit?: string;
  /** The office's check of a done report's commit against the files crew_start gave its member: set by the office, never by the member. */
  check?: ReportCheck;
}

/** What the office found comparing a member's done report's commit with its writes (crew_start's globs). */
export interface ReportCheck {
  writes: string[];
  /** The commits compared, `<from>..<commit>` (short): from where the member's work starts. Absent when it was not checked. */
  range?: string;
  /** How many files that range changes. */
  changed?: number;
  /** The changed files no glob of writes covers, each `path (added|modified|deleted|type changed)`, in diff order. */
  stray: string[];
  /** Why it was not checked, when it was not. */
  unchecked?: string;
}

export interface AllLeadsResult {
  message: Message;
  /** Selected offline leads still have a queued delivery, never silently skipped. */
  queuedOffline: string[];
  /** Teams without a lead cannot receive an instruction. */
  skippedTeams: string[];
}

export const WORK_STATES = ["in_review", "accepted", "changes_requested"] as const;
export type WorkState = (typeof WORK_STATES)[number];

/** A piece of finished work handed from one team to another, and where its review stands. */
export interface Work {
  id: string;
  title: string;
  summary: string;
  fromAgentId: string;
  fromTeamId: string | null;
  toTeamId: string;
  state: WorkState;
  /** How many times it has been handed over; a resubmission after changes adds one. */
  round: number;
  reviewerId: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorldState {
  agents: WorldAgent[];
  teams: WorldTeam[];
  /** The latest messages, newest first. */
  messages: Message[];
  /** What you and the agents said to each other, newest first: kept apart so the office's own talk never pushes it out. */
  withFounder: Message[];
  /** Recent conversation on inbox items, both sides, oldest first: the agents' timelines show it beside withFounder. */
  itemTalk?: ItemTalk[];
  /** Work under review, and the latest reviewed. */
  work: Work[];
  repositories: Repository[];
  herdr: "connected" | "unavailable";
  /** Moving agents to another harness: what each can go to, and the switches under way. */
  switches?: SwitchesView;
  /** The founder's subscription use: the limits' meters, and each agent's and team's tokens this week. */
  usage?: UsageView;
  /** Idle agents whose checkout holds work that has not reached the team's landing branch (unlanded.ts). */
  unlanded?: UnlandedWork[];
}

/** How far the office has taken an idle agent's unlanded work: watching, told the agent, told its lead, told the founder. */
export type UnlandedStage = "watching" | "agent" | "lead" | "founder";

/** One idle agent's checkout with work that is not on the team's landing branch. */
export interface UnlandedWork {
  agentId: string;
  agentName: string;
  teamId: string | null;
  checkout: string;
  branch: string | null;
  /** The branch the team lands work on, as the founder knows it. */
  landing: string;
  /** Changed and untracked files. */
  uncommitted: number;
  /** Commits checked out there that the landing branch does not have. */
  ahead: number;
  /** When the office first saw the checkout in this state while its agents were idle (ISO). */
  since: string;
  stage: UnlandedStage;
}

/**
 * One usage limit as its provider last reported it. The service names it ("Claude week"); the UI
 * shows the label and never branches on which provider it is.
 */
export interface UsageMeter {
  id: string;
  label: string;
  /** 0–100; null when no reading has been seen. */
  usedPercent: number | null;
  /** When the window starts again (ISO); null when not known. */
  resetsAt: string | null;
  /** When the reading was taken (ISO); null when there is none. */
  asOf: string | null;
  /** The reading is old enough that use may have moved since, or its window has reset since. */
  stale: boolean;
  window: "five_hour" | "week";
  /** What the account can spend once this limit is reached; on the one meter of a provider that has credits. */
  credits?: UsageCredits;
}

/** Credits as the provider last reported them. Unknown is null, never 0. */
export interface UsageCredits {
  /** "Codex credits". */
  label: string;
  /** True while some remain (or they are unlimited), false when the provider says none; null when not known. */
  left: boolean | null;
  /** The balance; null when not known (or unlimited). */
  balance: number | null;
  unlimited: boolean;
  /** When the reading was taken (ISO); null when there is none. */
  asOf: string | null;
  stale: boolean;
  /** A limit is reached and work runs on the credits now. */
  inUse: boolean;
}

/** Use in the current weekly window, from the harnesses' own session files. */
export interface UsageShare {
  /** Input, output and cache-write tokens; cache reads are left out (cheap, and they would dwarf the rest). */
  tokens: number;
  /**
   * Estimated points of the weekly limit it took (0–100): its part of its harness's tokens this week
   * times that harness's weekly meter. A team that used both harnesses adds both parts. Null with no
   * weekly reading to scale by.
   */
  share: number | null;
  /** Weekly use split by meter id. Tokens remain known even without a limit reading (share null).
   * Older services may omit tokens; percentages cannot be used to reconstruct them. */
  parts: Array<{ meter: string; share: number | null; tokens?: number }>;
}

export interface UsageView {
  meters: UsageMeter[];
  /** Per agent id. */
  agents: Record<string, UsageShare>;
  /** Per team id. */
  teams: Record<string, UsageShare>;
}

/** What an agent learns about itself and its team from `inbox team`. */
/**
 * A finished project as the office shows it (GET /api/finished): what it was, who ran it and whether each one's
 * conversation can come back. Never a resume token or a transcript's path (records/finished.ts keeps those).
 */
export interface FinishedProjectView {
  teamId: string;
  name: string;
  purpose: string;
  path: string | null;
  branch: string | null;
  /** The branch its work landed on. */
  landing: string | null;
  finishedAt: string;
  /** `conversation`: its exact conversation can be resumed (the harness has it, or the office's copy does). */
  lead: { name: string; harness: Harness; conversation: boolean } | null;
  crew: Array<{ name: string; harness: Harness; conversation: boolean }>;
  /** The team it was revived as, while that team exists. */
  revivedAs: { teamId: string; name: string } | null;
  /** What the office can do with it now; the UI offers Revive only when `revive` is true, and says `reviveUnavailable` otherwise. */
  capabilities: { revive: boolean; reviveUnavailable?: string };
}

/**
 * One session transcript the office holds a copy of (GET /api/transcripts), as anyone may see it: named by `key`, the
 * hash the office keys sessions by, never by its raw id or a path.
 */
export interface TranscriptHolding {
  key: string;
  harness: Harness;
  /** The agent it was, when the office knows. */
  agent: string | null;
  /** The last part of the folder it ran in. */
  folder: string | null;
  /**
   * Finished projects whose record points at this copy to resume their lead's conversation. A purge must name them in
   * `forgo`, after saying they can then no longer resume it.
   */
  projects: Array<{ teamId: string; name: string }>;
  /** On disk: every generation of the copy, its sidecar and its helpers' (subagent) copies. */
  bytes: number;
  /** How many copies there are: one more each time the client's file was rewritten. */
  generations: number;
  firstSeenAt: string;
  copiedAt: string | null;
}

export interface TranscriptHoldings {
  count: number;
  bytes: number;
  /** Biggest first. */
  sessions: TranscriptHolding[];
}

/** What a purge deleted (POST /api/transcripts/purge). */
export interface TranscriptPurgeResult {
  purged: number;
  bytes: number;
}

/** What reviving a finished project did (POST /api/finished/:id/revive). */
export interface ReviveResult {
  ok: true;
  team: Team;
  /** The lead's own conversation was resumed; false when it started fresh with a handoff built from the records. */
  resumed: boolean;
  note: string;
}

export interface TeamBrief {
  agentId: string;
  /** Everything, in reading order. */
  text: string;
  /** What `inbox team` prints: who you are, your team, its members, what waits for you, the pipeline line, other teams. */
  state?: string;
  /** The rest, which `inbox team --brief` prints: the role, merge instruction, crew guide and how to reach people. */
  brief?: string;
  /** What `inbox team protocol` prints: the office's part of a lead's brief for this team, and where the team's own part comes from. */
  protocol?: string;
  /** The session's seat for the office's tools; absent from an office that predates them. */
  talk?: TalkSeat;
}


/** A headless browser running on this machine, with everything under it, and whose it is. */
export interface HeadlessBrowser {
  /** Its main process; Close signals this one only. */
  pid: number;
  /** "Cosmology lesson browser", numbered when a project has several. */
  label: string;
  /** The project (or agent) it was started from, or null when nobody in the office did. */
  project: string | null;
  teamId: string | null;
  /** Percent of one core, all its processes together. */
  cpu: number;
  memoryMb: number;
  pages: number;
  processes: number;
  ageSeconds: number;
  /** Someone on its project is working now. */
  ownerBusy: boolean;
  /** How long its project has had nobody working while it ran. */
  idleMinutes: number;
  /** Why it is one to look at: part of a sustained load, or forgotten but one the office could not close. */
  reasons: Array<"hot" | "forgotten">;
}

export interface MachineState {
  browsers: HeadlessBrowser[];
  totalCpu: number;
  /** Set when headless browsers need looking at: using a lot together, one the office could not close, or too many. */
  warning: { why: Array<"hot" | "forgotten" | "many"> } | null;
  /** Forgotten browsers the office closed today (kept in memory, so since the service started). */
  closedToday: number;
  checkedAt: string;
}

/** Where moving an agent to another harness stands: each step is said as it happens. */
export type SwitchStep = "queued" | "waiting" | "handoff" | "opening" | "starting" | "closing" | "taking_over" | "briefing" | "done" | "failed";

/** One agent moving to another harness: a new session takes over its name, team, role and what waits for it. */
export interface AgentSwitch {
  id: string;
  agentId: string;
  agentName: string;
  from: Harness;
  to: Harness;
  /** The harness it goes to, as people call it. */
  toLabel: string;
  model: string;
  effort: string;
  step: SwitchStep;
  /** What is happening now, or what happened, in a sentence. */
  says: string;
  /** The handoff the agent wrote for the one taking over; null when it was not running. */
  handoff: string | null;
  error: string | null;
  /** Set when it is one of a batch (`inbox switch --all-from`), switched one by one. */
  batchId: string | null;
  startedAt: string;
  updatedAt: string;
}

/** What an agent can be switched to, as the office offers it; `refused` says why not, when it cannot be. */
export interface SwitchOffer {
  harness: Harness;
  label: string;
  model: string;
  effort: string;
  refused: string | null;
}

export interface SwitchesView {
  /** Per agent id, for agents that run on a harness that can be switched. */
  offers: Record<string, SwitchOffer>;
  /** Switches under way, and those finished in the last few minutes. */
  recent: AgentSwitch[];
}

/** A hold on the unlanded-work watch for the state a checkout was in when it was placed: why, who said so, when (ISO). Any change to the state ends it. */
export interface UnlandedHold {
  reason: string;
  by: string;
  at: string;
}

/** Declaration merging, so this stays an addition: set while the entry's state is on hold, and then the office says nothing more about it. */
export interface UnlandedWork {
  held?: UnlandedHold;
}

/** The answer to `inbox unlanded` (list, hold, release): the checkout acted on and its hold now, and what is watched or held for the caller's team. */
export interface UnlandedAnswer {
  checkout: string | null;
  held: UnlandedHold | null;
  items: UnlandedWork[];
}

/** One registry metric over a report's window (server/metrics/registry.ts): null when nothing measures it. */
export interface MetricValue {
  id: string;
  unit: string;
  better: "lower" | "higher";
  describe: string;
  value: number | null;
  /** The samples it is over: landings, runs, calls, comments or items, as its unit says. */
  n: number;
  /** Runs left out of a token sum because their records do not say. */
  unknown?: number;
}

/** What the office measured of one project, or of every project together (`project: "all"`), in a report's window. */
export interface MetricsScope {
  project: string;
  /** The repository's folder name, and the branch its landings were read on; null when no repository is known. */
  repo: string | null;
  landingBranch: string | null;
  /** First-parent commits on the landing branch (plus pipeline landings published elsewhere), and reverts among them; null when the repository could not be read. */
  landings: number | null;
  reverts: number | null;
  runs: number;
  activeMs: number;
  phases: Record<"applyMs" | "gatesMs" | "reviewMs" | "commitMs" | "waitMs" | "setupMs" | "otherMs", number>;
  /** Token sums over the runs whose records say them; `runsWithoutTokens` were left out. */
  tokens: { input: number; output: number; cacheWrite: number; cacheRead: number; fresh: number; runsWithoutTokens: number };
  /** Check calls and time by npm script name or the project's own check command. */
  checks: Record<string, { calls: number; ms: number }>;
  errors: number;
  byTeam: { team: string | null; runs: number; activeMs: number }[];
  byHarness: Record<string, { runs: number; activeMs: number }>;
  /** Runs by the talk version their agent read when measured (null: a session with no agent), for the talk v2 trial. */
  byTalk: MetricsTalk[];
  comments: number;
  stillWrongReturns: number;
  /** From a founder comment to him seeing its fix, per round started in the window (metrics/comments.ts), and per team (its name, or id). */
  commentTiming: MetricsCommentTiming;
  commentTimingByTeam: { team: string; timing: MetricsCommentTiming }[];
  /** Holds of the capture lease given in the window (metrics/captures.ts). */
  captures: MetricsCaptures;
  items: number;
  changesRequested: number;
  metrics: MetricValue[];
}

/** A stage of comment timing: `fixed`, its two parts `waiting` (to the first working mark) and `working`, `on-dev`, `seen`, `verdict`, and `whole` (comment to seen). */
export type CommentStage = "fixed" | "waiting" | "working" | "on-dev" | "seen" | "verdict" | "whole";

/**
 * One stage over the rounds: `n` timed (`open` of them still in it, counted at their age), `unknown` the records cannot
 * time; median, 90th percentile (nearest rank) and slowest of the timed, null when none was.
 */
export interface MetricsStageTime {
  n: number;
  open: number;
  unknown: number;
  medianMs: number | null;
  p90Ms: number | null;
  maxMs: number | null;
}

/**
 * Comment timing over a scope's rounds (a comment, and each time it was sent back as still wrong, is a round): each stage,
 * and how the rounds that reached seen were seen (`marker` or `page` the founder opened, or only his `verdict`).
 * Every comment counts, agents' included: the office cannot tell which ones the founder wrote.
 */
export interface MetricsCommentTiming {
  rounds: number;
  seenBy: { marker: number; page: number; verdict: number };
  stages: Record<CommentStage, MetricsStageTime>;
}

/**
 * Captures over a scope, each hold of the capture lease once: how long they waited and held it (`usedMs` null while none
 * has ended), and the pictures and film frames of those that said, null when none did; `unsaid` ended without saying
 * either. `loose`: those for no page comment.
 */
export interface MetricsCaptures {
  holds: number;
  waitMs: number;
  usedMs: number | null;
  pictures: number | null;
  frames: number | null;
  unsaid: number;
  loose: { team: string | null; agent: string; holds: number; usedMs: number | null }[];
}

/**
 * What a talk version's runs did with the office's tools: Claude Code's ToolSearch calls, the office's own tool calls (Claude
 * `mcp__office__*`, Pi the catalogue's names; Codex not counted) and those whose result was an error, failed or refused.
 * The counts sum the `counted` runs; runs measured before the office counted them are in `runs` only.
 */
export interface MetricsTalk {
  talk: 1 | 2 | null;
  runs: number;
  counted: number;
  toolSearch: number;
  officeCalls: number;
  officeFailed: number;
}

/** `GET /api/metrics`: run metrics from the office's own records, per project and together. No session id, path or text. */
export interface MetricsReport {
  /** Local days, both included. */
  from: string;
  to: string;
  generatedAt: string;
  projects: MetricsScope[];
  all: MetricsScope;
  /**
   * Office runs in the window filed under no team (and, of those, under no project either), and page comments added or
   * sent back in it that are filed under no project: gaps, shown.
   */
  unattributed: { sessions: number; runs: number; withoutProject: number; comments: number };
}

/** An `Expect:` or `Revert-if:` condition on a trailer's metric, checked against its value after the commit; null when unmeasured. */
export interface TrailerCondition {
  op: string;
  number: number;
  met: boolean | null;
}

/** One `Measure:` trailer from a project's landing branch, re-measured by the registry (server/metrics/trailers.ts). */
export interface TrailerMeasure {
  project: string;
  sha: string;
  /** The commit's subject line, at most 120 characters. */
  subject: string;
  committedAt: string;
  /** The id as the trailer wrote it, and the office metric it was measured as when that differs (`@all` is the project). */
  id: string;
  measuredAs?: string;
  metric: string | null;
  unit?: string;
  /** The trailer's own baseline, as written. */
  baseline: string;
  /** The trailer's baseline window in local days, both included; null when it gave none. */
  window?: { from: string; to: string } | null;
  /** The registry's value over the baseline window, and over as long again after the commit (capped at now). */
  before: { value: number | null; n: number } | null;
  after: { value: number | null; n: number } | null;
  /** Whether the after window has fully elapsed. */
  due: boolean;
  expect: TrailerCondition[];
  revertIf: TrailerCondition[];
  verdict: "helped" | "worse" | "no change" | "too few" | "not due" | "unmeasured" | "unparsed";
  note?: string;
  /**
   * The other commits of the project whose trailers measure this metric over an after window overlapping this one's: the
   * effects cannot be told apart. The verdict stands as computed.
   */
  overlaps?: string[];
}

/** `GET /api/metrics/trailers`: every office project's Measure: trailers, re-measured; projects whose repository could not be read listed apart. */
export interface MetricsTrailers {
  generatedAt: string;
  /** Each project read, with how many of its commits carry a Measure: trailer. */
  projects: { project: string; landingBranch: string; commits: number }[];
  unread: string[];
  trailers: TrailerMeasure[];
}
