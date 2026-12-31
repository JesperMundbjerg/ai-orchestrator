import type { CrewTreeUpdate, CrewTreeState } from "../shared/crewtree.ts";
import type { AgentGiven, AgentStartedAgain, RulesMark } from "../shared/agentgiven.ts";
import type { ReleasePressed, ReleaseView } from "../shared/release.ts";
import type { AgentConversation, AgentMoved, AgentRestarted, LaunchAgentState, ProjectServerState, SdkPreviewState, AgentSwitch, AllLeadsResult, PermissionAnswerGiven, PermissionItem, FinishedProjectView, HeldFinish, HeldProgram, InboxState, Item, ItemDetail, MachineState, PageCheck, Project, Reply, ReplyAction, ReviveResult, StandingLane, TranscriptHoldings, TranscriptPurgeResult, Task, Message, Team, WorldAgent, WorldState } from "../shared/types.ts";

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const out = (await res.json()) as T & { error?: string };
  // The error's code (ApiErrorBody) lets a caller tell one refusal from another.
  if (!res.ok) throw Object.assign(new Error(out.error ?? `${res.status}`), { code: (out as { code?: string }).code, held: (out as { held?: HeldFinish }).held });
  return out;
}

export const api = {
  autoApprove: () => request<{ enabled: boolean; count: number }>("GET", "/api/auto-approve"),
  setAutoApprove: (enabled: boolean) => request<{ enabled: boolean; count: number }>("POST", "/api/auto-approve", { enabled }),
  release: () => request<ReleaseView>("GET", "/api/release"),
  pressRelease: (requestId: string) => request<ReleasePressed>("POST", "/api/release", { requestId }),
  state: () => request<InboxState>("GET", "/api/state"),
  detail: (itemId: string) => request<ItemDetail>("GET", `/api/items/${itemId}`),
  answer: (itemId: string, body: { id: string; revision: number; action: ReplyAction; choice?: string; text?: string; images?: string[] }) =>
    request<Reply>("POST", `/api/items/${itemId}/replies`, body),
  backOfQueue: (itemId: string) => request<Item>("POST", `/api/items/${itemId}/back-of-queue`, {}),
  snooze: (itemId: string, until: Date) => request<Item>("POST", `/api/items/${itemId}/snooze`, { until: until.toISOString() }),
  resolve: (itemId: string) => request<Item>("POST", `/api/items/${itemId}/resolve`, {}),
  checkPage: (itemId: string, index: number) => request<PageCheck>("GET", `/api/items/${itemId}/pages/${index}/check`),
  /** Whether the page a comment is on answers and lets the office frame it. */
  checkCommentPage: (id: string) => request<PageCheck>("GET", `/api/page-comments/${id}/page-check`),
  retry: (replyId: string) => request<Reply>("POST", `/api/replies/${replyId}/retry`, {}),
  /** You saw the agent's messages on an item: its unread marker goes. */
  seen: (itemId: string) => request<{ seen: number }>("POST", `/api/items/${itemId}/seen`, {}),
  updateTask: (taskId: string, patch: Partial<Task>) => request<Task>("PATCH", `/api/tasks/${taskId}`, patch),
  openConversation: (taskId: string) => request<{ ok: true }>("POST", `/api/tasks/${taskId}/open`, {}),
  pin: (projectId: string, pinned: boolean) => request<Project>("POST", `/api/projects/${projectId}/pin`, { pinned }),
  world: () => request<WorldState>("GET", "/api/world"),
  createTeam: (body: { name: string; purpose?: string; handsTo?: string | null; repository?: string; standing?: boolean }) => request<Team>("POST", "/api/world/teams", body),
  updateTeam: (teamId: string, patch: { name?: string; purpose?: string; handsTo?: string | null; leadRole?: string; leadRolePath?: string; mergeInstruction?: string; mergeInstructionPath?: string }) => request<Team>("PATCH", `/api/world/teams/${teamId}`, patch),
  /** `force` finishes past commits not on the integration branch (the branch is kept); uncommitted changes always refuse. `stop`: the programs you were shown and pressed to stop. */
  deleteTeam: (teamId: string, force = false, stop: HeldProgram[] = []) => request<{ ok: true; note: string }>("DELETE", `/api/world/teams/${teamId}`, { ...(force ? { force } : {}), ...(stop.length ? { stop: stop.map(({ pid, start }) => ({ pid, start })) } : {}) }),
  finished: () => request<FinishedProjectView[]>("GET", "/api/finished"),
  revive: (teamId: string) => request<ReviveResult>("POST", `/api/finished/${teamId}/revive`, {}),
  transcripts: () => request<TranscriptHoldings>("GET", "/api/transcripts"),
  purgeTranscripts: (target: ({ keys: string[] } | { all: true }) & { forgo: string[] }) => request<TranscriptPurgeResult>("POST", "/api/transcripts/purge", target),
  teamWorktrees: (teamId: string) => request<{ worktrees: string[]; available: string[] }>("GET", `/api/world/teams/${teamId}/worktrees`),
  addWorktree: (teamId: string, path: string) => request<Team>("POST", `/api/world/teams/${teamId}/worktrees`, { path }),
  removeWorktree: (teamId: string, path: string) => request<Team>("POST", `/api/world/teams/${teamId}/worktrees/remove`, { path }),
  mergeTeam: (teamId: string, into: string) => request<{ ok: true; note: string; team: Team }>("POST", `/api/world/teams/${teamId}/merge`, { into }),
  updateAgent: (agentId: string, patch: { name?: string; teamId?: string | null; role?: "lead" | "member"; takeName?: boolean }) => request<WorldAgent>("PATCH", `/api/world/agents/${agentId}`, patch),
  setEffort: (agentId: string, level: string) => request("POST", `/api/world/agents/${agentId}/effort`, { level }),
  switchAgent: (agentId: string, body: { to?: string; model?: string; effort?: string } = {}) => request<AgentSwitch>("POST", "/api/world/switches", { agent: agentId, ...body }),
  removeAgent: (agentId: string) => request<{ removed: string }>("DELETE", `/api/world/agents/${agentId}`, {}),
  instructTeam: (teamId: string, text: string, images: string[] = []) => request<Message>("POST", `/api/world/teams/${teamId}/messages`, { text, images, clientId: crypto.randomUUID() }),
  tellAllLeads: (body: { text: string; images: string[]; leadIds: string[]; clientId: string }) => request<AllLeadsResult>("POST", "/api/world/all-leads/messages", body),
  retryDelivery: (messageId: string, agentId: string) => request<Message>("POST", `/api/world/messages/${messageId}/deliveries/${agentId}/retry`, {}),
  /** What the office's own sessions ask before a tool call: every one waiting, then the latest settled. */
  permissions: () => request<PermissionItem[]>("GET", "/api/permissions"),
  answerPermission: (id: string, answer: PermissionAnswerGiven["answer"], note?: string) => request<PermissionItem>("POST", `/api/permissions/${id}/answer`, note === undefined ? { answer } : { answer, note }),
  conversation: (agentId: string) => request<AgentConversation>("GET", `/api/world/agents/${agentId}/conversation`),
  interruptAgent: (agentId: string) => request<{ ok: true }>("POST", `/api/world/agents/${agentId}/interrupt`, {}),
  /** The running sessions whose project rules are not the current ones. */
  rulesMarks: () => request<RulesMark[]>("GET", "/api/agent-given"),
  /** What an agent's session was given at its start. */
  agentGiven: (agentId: string) => request<AgentGiven>("GET", `/api/agent-given/${agentId}`),
  /** Starts its session again on the same conversation, with its folder's rules as they are now. */
  restartAgent: (agentId: string) => request<AgentStartedAgain>("POST", `/api/world/agents/${agentId}/restart`, {}),
  moveAgent: (agentId: string, to: "office" | "terminal") => request<AgentMoved>("POST", `/api/world/agents/${agentId}/move`, { to }),
  restartTalk: (agentId: string, talk: 1 | 2) => request<AgentRestarted>("POST", `/api/world/agents/${agentId}/talk`, { talk }),
  sdkPreview: () => request<SdkPreviewState>("GET", "/api/settings/sdk-preview"),
  setSdkPreview: (enabled: boolean) => request<SdkPreviewState>("POST", "/api/settings/sdk-preview", { enabled }),
  launchAgent: () => request<LaunchAgentState>("GET", "/api/settings/launchagent"),
  setLaunchAgent: (on: boolean) => request<LaunchAgentState>("POST", "/api/settings/launchagent", { on }),
  projectServers: () => request<ProjectServerState[]>("GET", "/api/settings/project-servers"),
  projectServer: (project: string, action: "install" | "remove" | "restart") => request<ProjectServerState | null>("POST", `/api/settings/project-servers/${project}`, { action }),
  tellAgent: (agentId: string, text: string, images: string[] = []) => request<Message>("POST", `/api/world/agents/${agentId}/messages`, { text, images, clientId: crypto.randomUUID() }),
  crewTree: () => request<CrewTreeState>("GET", "/api/world/crew-tree"),
  saveCrewTree: (tree: CrewTreeUpdate) => request<CrewTreeState>("PUT", "/api/world/crew-tree", tree),
  lanes: () => request<StandingLane[]>("GET", "/api/lanes"),
  recoverLane: (project: string, lane: string, agentId: string) => request<StandingLane>("POST", `/api/p/${project}/lanes/${lane}/recover`, { agentId }),
  machine: () => request<MachineState>("GET", "/api/machine"),
  closeBrowser: (pid: number) => request<{ ok: true; closed: number }>("POST", `/api/machine/browsers/${pid}/close`, {}),
  /** An image you pasted or dropped, sent as base64; answers and messages then name it by id. */
  upload: (data: string) => request<{ id: string; url: string; size: number }>("POST", "/api/uploads", { data }),
};
