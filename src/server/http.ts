// The service's HTTP surface: UI endpoints, the agent protocol, a server-sent change stream,
// evidence files and the built UI. It binds to loopback; mutations must be JSON from this
// origin, which keeps unrelated websites (and DNS-rebinding hosts) from driving it.

import { FYI_TO_FOUNDER, URGENT_TO_CREW } from "./messages.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { frameAllowed, inlineProblem, ownAppPage } from "../shared/pages.ts";
import { internalNames } from "../shared/decision.ts";
import type { AgentModel, PageCheck, SessionInput, ShownByComments, SubmitInput, SubmitResult } from "../shared/types.ts";
import {
  agentOperations as protocol, emptySchema, ValidationError, type Schema, type ApiErrorBody,
} from "../shared/agent-protocol.ts";
import * as validation from "./request-validation.ts";
import { claudeHookEvents, claudeModel } from "./activity.ts";
import { Inbox } from "./inbox.ts";
import { InboxError } from "./errors.ts";
import { answerWithGit } from "./gitcache.ts";
import { sendEvidence } from "./evidence.ts";
import { projectQueue } from "./queue.ts";
import { UPLOAD_BODY_LIMIT, videoUploadSchema } from "./uploads.ts";
import type { AutoApprove } from "./autoapprove.ts";
import type { Herdr } from "./herdr.ts";
import type { Machine } from "./machine.ts";
import type { StallWatch } from "./stallwatch.ts";
import type { StandingLanes } from "./standing.ts";
import type { Switches } from "./switch.ts";
import type { Leases } from "./leases.ts";
import { leaseSchemas } from "./leases-protocol.ts";
import { LEASE_RESOURCES } from "../shared/leases.ts";
import type { Usage } from "./usage.ts";
import type { World } from "./world.ts";
import { InputLog, inputLogBatchSchema } from "./inputlog.ts";
import { commentAnswerSchema, commentAskSchema, commentEditSchema, commentGroupSendSchema, commentMatches, commentMoveSchema, commentReleaseSchema, commentReplySchema, commentSeenSchema, commentStatusSchema, commentUnreadSchema, commentFilesSchema, commentVerifySchema, commentWithdrawSchema, pageCommentGroupSchema, pageCommentSchema, pageDefaultTeamSchema, pageOriginsSchema, type PageComments } from "./pagecomments.ts";
import { purgeSchema, type Transcripts } from "./records/transcripts.ts";
import type { MetricsAnswers } from "./metrics/process.ts";
import { metricsQuery } from "./metrics/report.ts";
import { permissionAnswerSchema, type PermissionItems } from "./sdk/permission-items.ts";
import type { SdkSource } from "./sdk/sdk-source.ts";
import type { Moves } from "./sdk/move.ts";
import type { SdkPreview } from "./sdk/preview.ts";
import type { LaunchAgent } from "./launchagent.ts";
import type { ProjectServers } from "./projectserver.ts";
import type { Release } from "./release.ts";
import { COMMENT_ID, commentAddress, commentEvent, pageOriginAllowed, parsePathFilter, parseVerificationFilter } from "../shared/pagecomments.ts";
import { pipelineSchemas, waiverSchemas, overrideSchema, layoutSchema, deliveryHandoffSchema, deliveryReviewSchema, pipelineSubmitSchema, telemetryQuery, telemetryReportSchema } from "./pipelines/protocol.ts";
import { connect, type ChangeBus } from "./office.ts";
import { idsInText, type MarkerMilestones } from "./markers.ts";

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".pdf": "application/pdf", ".md": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".json": "application/json",
};

type Handler = (req: IncomingMessage, body: unknown, params: string[]) => unknown | Promise<unknown>;
type Route = [method: string, pattern: RegExp, handler: Handler];
function route<T>(method: string, pattern: RegExp, schema: Schema<T>, handler: (req: IncomingMessage, body: T, params: string[]) => unknown | Promise<unknown>): Route {
  return [method, pattern, (req, body, params) => handler(req, schema.parse(body), params)];
}

export function createInboxServer(inbox: Inbox, herdr: Herdr | null, opts: { port: number; staticDir: string | null; world?: World; machine?: Machine; stalls?: StallWatch; switches?: Switches; usage?: Usage; autoApprove?: AutoApprove; standing?: StandingLanes; leases?: Leases; pageComments?: PageComments; markers?: MarkerMilestones; transcripts?: Transcripts; metrics?: MetricsAnswers; inputLog?: InputLog; bus?: ChangeBus; sdk?: SdkSource; permissions?: PermissionItems; sdkPreview?: SdkPreview; moves?: Moves; launchAgent?: LaunchAgent; projectServers?: ProjectServers; release?: Release }): Server {
  const inputLog = opts.inputLog ?? new InputLog();
  const clients = new Set<ServerResponse>();
  // The office's announcements, wired by its composition root (office.ts); a server made without one wires its own.
  const own = opts.bus ? null : connect({ inbox, herdr, world: opts.world, machine: opts.machine, usage: opts.usage, standing: opts.standing, leases: opts.leases, pageComments: opts.pageComments });
  own?.begin();
  const bus = opts.bus ?? own!.bus;
  bus.subscribe((reason) => {
    for (const res of clients) res.write(`event: changed\ndata: ${JSON.stringify({ reason })}\n\n`);
  });
  const world = opts.world;

  // A page that will not show inline is said at submit time, not discovered by the founder.
  const submitWithWarnings = (req: IncomingMessage, body: SubmitInput & { pipeline?: { runId: string } }) => {
    const actor = body.pipeline ? needWorld().resolve(body.session) : null;
    const snapshot = actor && body.pipeline ? needWorld().pipelines.presentation(actor, body.pipeline.runId) : null;
    // The run binding commits with the item, so approve-all already sees that a pipeline needs the founder's own acceptance.
    const run = actor && body.pipeline ? (r: { itemId: string; revision: number }) => needWorld().pipelines.bindItem(actor, body.pipeline!.runId, r.itemId, r.revision) : undefined;
    // The markers a milestone presents (markers.ts): each its own team's page comment, refused before anything is stored.
    // Its links commit with the item, which is closed there and then: the comments show it. One that says what else it
    // shows (`also`) is a card for that work, linked to none.
    if (body.item.markers?.length && !opts.markers) throw new InboxError(404, "this service links no markers to milestones");
    const named = body.item.markers?.length || (world && idsInText(body.item).length);
    const markers = opts.markers?.check(named ? needWorld().resolve(body.session).teamId : null, body.item, run !== undefined) ?? [];
    const also = body.item.also?.trim();
    let shown: ShownByComments | null = null;
    const bind = run || opts.markers ? (r: { itemId: string; revision: number }) => { run?.(r); shown = opts.markers?.link(r.itemId, r.revision, also ? [] : markers) ?? null; } : undefined;
    const item = {
      ...body.item,
      ...(snapshot ? { context: [body.item.context, snapshot].filter(Boolean).join("\n\n") } : {}),
      ...(also ? { request: [body.item.request, `To judge here: ${also}`].filter(Boolean).join("\n\n") } : {}),
    };
    const submitted = inbox.submit({ ...body, item }, bind);
    const result: SubmitResult = shown ? { ...submitted, shown } : submitted;
    const origin = `http://${req.headers.host ?? "localhost"}`;
    const warnings = [
      ...inbox.item(result.itemId).pages.map((p) => inlineProblem(p.url, origin)).filter((w): w is string => w !== null),
      // A decision is answered from its card alone: names the founder never sees defined are said to the agent, never refused.
      ...(body.item?.type === "decide" ? internalNames(body.item) : []),
    ];
    return warnings.length ? { ...result, warnings } : result;
  };

  const routes: Route[] = [
    // UI
    route("GET", /^\/api\/state$/, emptySchema, () => inbox.state()),
    route("GET", /^\/api\/auto-approve$/, emptySchema, () => needAutoApprove().state()),
    route("POST", /^\/api\/auto-approve$/, validation.autoApproveSchema, (_r, b) => needAutoApprove().setEnabled(b.enabled)),
    // Claude sessions in the office: the founder's preview switch (Settings), off by default.
    route("GET", /^\/api\/settings\/sdk-preview$/, emptySchema, () => needPreview().state()),
    route("POST", /^\/api\/settings\/sdk-preview$/, validation.sdkPreviewSchema, (_r, b) => needPreview().set(b.enabled)),
    // The office's LaunchAgent (macOS): installed and removed by the founder from Settings on the office's own page, never
    // by a request without its origin.
    route("GET", /^\/api\/settings\/launchagent$/, emptySchema, () => needLaunchAgent().state()),
    route("POST", /^\/api\/settings\/launchagent$/, validation.launchAgentSchema, (r, b) => {
      if (!allowedHosts.has(String(r.headers.origin ?? "").replace(/^https?:\/\//, ""))) throw new InboxError(403, "the office's LaunchAgent is installed and removed only from Settings, on the office's own page");
      return b.on ? needLaunchAgent().install() : needLaunchAgent().remove();
    }),
    // The projects' own servers (projectserver.ts): the same rule; a lead asks for its own project's by its session.
    route("GET", /^\/api\/settings\/project-servers$/, emptySchema, () => needProjectServers().list()),
    route("POST", /^\/api\/settings\/project-servers\/([a-z0-9-]+)$/, validation.projectServerSchema, (r, b, [project]) => {
      if (!allowedHosts.has(String(r.headers.origin ?? "").replace(/^https?:\/\//, ""))) throw new InboxError(403, "a project's server is installed and removed only from Settings, on the office's own page; its lead restarts it with inbox server restart");
      return needProjectServers()[b.action](project!);
    }),
    route("POST", /^\/api\/agent\/server$/, validation.serverAskSchema, (_r, b) => needProjectServers().asked(needWorld().resolve(b.session), b.action)),
    // The Release button for the office's own code (release.ts): pressed by the founder on the office's own page, never
    // by a request without its origin, so no agent starts a release.
    route("GET", /^\/api\/release$/, emptySchema, () => needRelease().view()),
    route("POST", /^\/api\/release$/, validation.releaseSchema, (r, b) => {
      if (!allowedHosts.has(String(r.headers.origin ?? "").replace(/^https?:\/\//, ""))) throw new InboxError(403, "a release is started only by the Release button on the office's own page");
      return needRelease().press(b.requestId);
    }),
    route("GET", /^\/api\/items\/([\w-]+)$/, emptySchema, (_r, _b, [id]) => inbox.detail(id!)),
    route("POST", /^\/api\/items\/([\w-]+)\/replies$/, validation.answerSchema, (_r, b, [id]) => inbox.answer(id!, b)),
    route("POST", /^\/api\/items\/([\w-]+)\/snooze$/, validation.snoozeSchema, (_r, b, [id]) => inbox.snooze(id!, b.until)),
    route("POST", /^\/api\/items\/([\w-]+)\/back-of-queue$/, emptySchema, (_r, _b, [id]) => inbox.backOfQueue(id!)),
    route("POST", /^\/api\/items\/([\w-]+)\/resolve$/, emptySchema, (_r, _b, [id]) => inbox.resolve(id!)),
    // The founder saw the agent's messages on an item: its unread marker goes.
    route("POST", /^\/api\/items\/([\w-]+)\/seen$/, emptySchema, (_r, _b, [id]) => inbox.markSeen(id!)),
    route("GET", /^\/api\/items\/([\w-]+)\/preview-check$/, emptySchema, (_r, _b, [id]) => checkPreview(inbox.item(id!).preview?.url)),
    route("GET", /^\/api\/items\/([\w-]+)\/pages\/(\d+)\/check$/, emptySchema, (r, _b, [id, n]) => checkPreview(inbox.item(id!).pages[Number(n)]?.url, `http://${r.headers.host ?? "localhost"}`)),
    route("POST", /^\/api\/replies\/([\w-]+)\/retry$/, emptySchema, (_r, _b, [id]) => inbox.retry(id!)),
    route("PATCH", /^\/api\/tasks\/([\w-]+)$/, validation.taskPatchSchema, (_r, b, [id]) => inbox.updateTask(id!, pickTaskPatch(b))),
    route("POST", /^\/api\/tasks\/([\w-]+)\/open$/, emptySchema, async (_r, _b, [id]) => {
      const { capabilities, presence } = inbox.task(id!);
      // The office's own handle means nothing to herdr, so the capability decides, as it does for the button.
      if (presence && !capabilities.openConversation) throw new InboxError(409, "the office runs this session itself, so it has no terminal to bring to the front");
      if (!herdr || !presence) throw new InboxError(409, "this session is not open in herdr, so it cannot be brought to the front");
      await herdr.openConversation(presence.paneId);
      return { ok: true };
    }),
    route("POST", /^\/api\/projects\/([\w-]+)\/pin$/, validation.pinSchema, (_r, b, [id]) => inbox.setPinned(id!, b.pinned)),
    // An image you paste or drop, as base64 JSON (so the same-origin JSON guard holds); answers and messages name it by id.
    route("POST", /^\/api\/uploads$/, validation.uploadSchema, (_r, b) => inbox.uploads.save(b)),
    // A team's card video (marker cards), copied from a path on this machine: a request with any Origin (a browser, even
    // the office's own page) is refused, so only a local process such as the CLI may name a path.
    route("POST", /^\/api\/uploads\/video$/, videoUploadSchema, (r, b) => {
      if (r.headers.origin) throw new InboxError(403, "a video is attached from the command line, not from a page");
      return inbox.uploads.saveVideo(b);
    }),
    // The office world
    route("GET", /^\/api\/world$/, emptySchema, () => needWorld().snapshot()),
    route("GET", /^\/api\/p\/([a-z][a-z0-9-]*)\/queue$/, emptySchema, (_r, _b, [project]) => projectQueue(needWorld().snapshot(), project!, opts.standing?.registered)),
    // Standing lanes whose project declares an attach command: checked when read, recovered only when asked.
    route("GET", /^\/api\/lanes$/, emptySchema, () => needStanding().list()),
    route("POST", /^\/api\/p\/([a-z][a-z0-9-]*)\/lanes\/([\w-]+)\/check$/, emptySchema, (_r, _b, [project, lane]) => needStanding().check(project!, lane!)),
    route("POST", /^\/api\/p\/([a-z][a-z0-9-]*)\/lanes\/([\w-]+)\/recover$/, validation.laneRecoverSchema, (_r, b, [project, lane]) => needStanding().recover(project!, lane!, b.agentId)),
    route("POST", /^\/api\/world\/teams$/, validation.teamCreateSchema, (_r, b) => needWorld().createTeam(b)),
    route("PATCH", /^\/api\/world\/teams\/([\w-]+)$/, validation.teamPatchSchema, (_r, b, [id]) => needWorld().updateTeam(id!, b)),
    route("DELETE", /^\/api\/world\/teams\/([\w-]+)$/, validation.teamDeleteSchema, (r, b, [id]) => {
      if (b.stop && !allowedHosts.has(String(r.headers.origin ?? "").replace(/^https?:\/\//, ""))) throw new InboxError(403, "programs the office did not start are stopped only by the founder's press, on the office's own page");
      return needWorld().deleteTeam(id!, b);
    }),
    // Finished projects (records/finished.ts): shown without tokens or transcript paths, and revived (founder decision 10).
    route("GET", /^\/api\/finished$/, emptySchema, () => needWorld().finishedProjects()),
    route("POST", /^\/api\/finished\/([\w-]+)\/revive$/, emptySchema, (_r, _b, [id]) => needWorld().revive(id!)),
    // The office's transcript copies (records/transcripts.ts): sizes by hashed session, and the founder's purge.
    route("GET", /^\/api\/transcripts$/, emptySchema, () => needTranscripts().holdings()),
    route("GET", /^\/api\/metrics$/, emptySchema, (r) => needMetrics().report(metricsQuery(new URL(r.url ?? "/", "http://localhost").searchParams))),
    route("GET", /^\/api\/metrics\/trailers$/, emptySchema, (r) => needMetrics().trailers({ project: metricsQuery(new URL(r.url ?? "/", "http://localhost").searchParams).project })),
    route("POST", /^\/api\/transcripts\/purge$/, purgeSchema, (_r, b) => needTranscripts().purgeHoldings(b)),
    // An SDK session's permission requests (Needs you); answered only by the founder, never by approve-all.
    route("GET", /^\/api\/permissions$/, emptySchema, () => needSdk().permissions.list()),
    route("POST", /^\/api\/permissions\/(perm-[0-9a-f-]+)\/answer$/, permissionAnswerSchema, (_r, b, [id]) => needSdk().source.answerPermission(id!, b)),
    // A team's other worktrees (lanes), and folding a project into another; neither touches anything on disk.
    route("GET", /^\/api\/world\/teams\/([\w-]+)\/worktrees$/, emptySchema, (_r, _b, [id]) => needWorld().worktrees(id!)),
    route("POST", /^\/api\/world\/teams\/([\w-]+)\/worktrees$/, validation.worktreeSchema, (_r, b, [id]) => needWorld().addWorktree(id!, b.path)),
    route("POST", /^\/api\/world\/teams\/([\w-]+)\/worktrees\/remove$/, validation.worktreeSchema, (_r, b, [id]) => needWorld().removeWorktree(id!, b.path)),
    route("GET", /^\/api\/world\/teams\/([\w-]+)\/pipeline\/palette$/, emptySchema, (_r, _b, [id]) => needWorld().pipelines.palette(id!)),
    route("GET", /^\/api\/world\/teams\/([\w-]+)\/pipeline$/, emptySchema, (_r, _b, [id]) => needWorld().pipelines.teamView(id!)),
    route("PUT", /^\/api\/world\/teams\/([\w-]+)\/pipeline$/, overrideSchema, (_r, b, [id]) => needWorld().pipelines.saveOverride(id!, b)),
    route("PUT", /^\/api\/world\/teams\/([\w-]+)\/pipeline\/layout$/, layoutSchema, (_r, b, [id]) => needWorld().pipelines.saveLayout(id!, b)),
    route("POST", /^\/api\/agent\/unlanded$/, validation.unlandedSchema, (_r, b) => unlanded(needWorld(), b)),
    route("POST", /^\/api\/agent\/pipeline\/start$/, pipelineSchemas.start, (_r, b) => needWorld().pipelines.start(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/branch$/, pipelineSchemas.branch, (_r, b) => needWorld().pipelines.branch(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/abandon$/, pipelineSchemas.abandon, (_r, b) => needWorld().pipelines.abandon(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/assign$/, pipelineSchemas.assign, (_r, b) => needWorld().pipelines.assign(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/report$/, pipelineSchemas.report, (_r, b) => needWorld().pipelines.report(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/done$/, pipelineSchemas.done, (_r, b) => needWorld().pipelines.done(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/reopen$/, pipelineSchemas.reopen, (_r, b) => needWorld().pipelines.reopen(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/status$/, pipelineSchemas.status, (_r, b) => needWorld().pipelines.status(needWorld().resolve(b.session), b.runId)),
    // Read-only delivery telemetry (gate results, integration, publication, decision waits); never authorizes.
    route("GET", /^\/api\/pipeline\/telemetry$/, emptySchema, (r) => needWorld().pipelines.telemetry.read(telemetryQuery(new URL(r.url ?? "/", "http://localhost").searchParams))),
    route("POST", /^\/api\/agent\/pipeline\/telemetry\/log$/, telemetryReportSchema, (_r, b) => needWorld().pipelines.reportTelemetry(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/gate$/, pipelineSchemas.gate, (_r, b) => needWorld().pipelines.gate(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/land$/, pipelineSchemas.land, (_r, b) => needWorld().pipelines.landReport(needWorld().resolve(b.session), b)),
    // Founder-only exact-SHA repair waivers: the request becomes one inbox decision; the gate answers a delivery that names no run.
    route("POST", /^\/api\/agent\/pipeline\/waiver$/, waiverSchemas.request, (_r, b) => needWorld().waivers.request(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/pipeline\/waiver\/gate$/, waiverSchemas.gate, (_r, b) => needWorld().waivers.gate(needWorld().resolve(b.session), b)),
    route("GET", /^\/api\/world\/teams\/([\w-]+)\/pipeline\/waivers$/, emptySchema, (_r, _b, [id]) => needWorld().waivers.list(needWorld().pipelines.teamView(id!).repoRoot)),
    // The office-run leases (capture, land): one per repository and resource, FIFO; the caller is resolved by session, the repository from its checkout.
    route("POST", /^\/api\/agent\/lease\/acquire$/, leaseSchemas.acquire, (_r, b) => needLeases().acquire(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd, run: b.run, reason: b.reason, alone: b.alone, again: b.again })),
    route("POST", /^\/api\/agent\/lease\/release$/, leaseSchemas.release, (_r, b) => needLeases().release(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd, ifReasonPrefix: b.ifReasonPrefix, made: b.made })),
    route("POST", /^\/api\/agent\/lease\/report$/, leaseSchemas.report, (_r, b) => needLeases().report(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd, made: b.made })),
    route("POST", /^\/api\/agent\/lease\/leave$/, leaseSchemas.leave, (_r, b) => needLeases().leave(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd })),
    route("POST", /^\/api\/agent\/lease\/renew$/, leaseSchemas.renew, (_r, b) => needLeases().renew(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd })),
    route("POST", /^\/api\/agent\/lease\/status$/, leaseSchemas.status, (_r, b) => needLeases().status(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd })),
    route("POST", /^\/api\/agent\/lease\/revoke$/, leaseSchemas.revoke, (_r, b) => needLeases().revoke(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd, reason: b.reason, holder: b.holder })),
    route("POST", /^\/api\/agent\/lease\/capacity$/, leaseSchemas.capacity, (_r, b) => needLeases().setCapacity(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd, capacity: b.capacity })),
    route("POST", /^\/api\/agent\/lease\/limit$/, leaseSchemas.limit, (_r, b) => needLeases().limit(needWorld().resolve(b.session), { resource: b.resource, path: b.repo ?? b.session.cwd, minutes: b.minutes })),
    // `lease` is the capture lease, as before; `leases` every resource the team's repository has used, in LEASE_RESOURCES order.
    route("GET", /^\/api\/world\/teams\/([\w-]+)\/lease$/, emptySchema, (_r, _b, [id]) => ({ lease: needLeases().forTeam(id!, "capture"), leases: LEASE_RESOURCES.map((r) => needLeases().forTeam(id!, r)).filter((v) => v !== null) })),
    route("POST", /^\/api\/world\/teams\/([\w-]+)\/merge$/, validation.mergeSchema, (_r, b, [id]) => needWorld().mergeTeam(id!, b.into)),
    route("POST", /^\/api\/world\/all-leads\/messages$/, validation.allLeadsSchema, (_r, b) => needWorld().messages.tellAllLeads(b)),
    route("POST", /^\/api\/world\/teams\/([\w-]+)\/messages$/, validation.messageSchema, (_r, b, [id]) => needWorld().messages.instruct(id!, b)),
    route("POST", /^\/api\/world\/messages\/([\w-]+)\/deliveries\/([\w-]+)\/retry$/, emptySchema, (_r, _b, [message, agent]) => needWorld().messages.retry(message!, agent!)),
    route("POST", /^\/api\/world\/agents\/([\w-]+)\/effort$/, validation.setEffortSchema, (_r, b, [id]) => needWorld().setEffort(id!, b.level)),
    route("PATCH", /^\/api\/world\/agents\/([\w-]+)$/, validation.agentPatchSchema, (_r, b, [id]) => needWorld().updateAgent(id!, b)),
    route("DELETE", /^\/api\/world\/agents\/([\w-]+)$/, emptySchema, (_r, _b, [id]) => (needWorld().removeAgent(id!), { removed: id })),
    route("POST", /^\/api\/world\/agents\/([\w-]+)\/messages$/, validation.messageSchema, (_r, b, [id]) => needWorld().messages.tell(id!, b)),
    // A session the office runs itself (an SDK session): its conversation, read from its own record, and Stop.
    route("GET", /^\/api\/world\/agents\/([\w-]+)\/conversation$/, emptySchema, (_r, _b, [id]) => needWorld().conversation(id!)),
    route("POST", /^\/api\/world\/agents\/([\w-]+)\/interrupt$/, emptySchema, (_r, _b, [id]) => needWorld().interrupt(id!)),
    // What the sessions the office runs were given at their start (agentgiven.ts): the marks of those whose rules
    // are not the current ones, and one agent's own. That holds its start text, so only the office's own page reads it.
    route("GET", /^\/api\/agent-given$/, emptySchema, () => needSdk().source.given.marks(needWorld().snapshot().agents)),
    route("GET", /^\/api\/agent-given\/([\w-]+)$/, emptySchema, (r, _b, [id]) => {
      if (r.headers["sec-fetch-site"] !== "same-origin") throw new InboxError(403, "what an agent was given is shown only on the office's own page");
      const agent = needWorld().snapshot().agents.find((a) => a.id === id);
      if (!agent) throw new InboxError(404, "no such agent");
      return needSdk().source.given.detail(agent);
    }),
    // Its session moved between its terminal and the office, the same conversation going on.
    route("POST", /^\/api\/world\/agents\/([\w-]+)\/move$/, validation.moveAgentSchema, (_r, b, [id]) => needMoves().move(id!, b.to)),
    // Starts its session in the office again on the same conversation, so that it reads its folder's rules as they are now:
    // the founder's own press, on the office's own page; an agent's request carries no origin.
    route("POST", /^\/api\/world\/agents\/([\w-]+)\/restart$/, emptySchema, (r, _b, [id]) => {
      if (!allowedHosts.has(String(r.headers.origin ?? "").replace(/^https?:\/\//, ""))) throw new InboxError(403, "an agent is restarted only by the founder's press, on the office's own page");
      return needMoves().again(id!);
    }),
    // Restarts a lead in its terminal on the other talk version, before its move into the office or as the way back.
    route("POST", /^\/api\/world\/agents\/([\w-]+)\/talk$/, validation.restartTalkSchema, (_r, b, [id]) => needMoves().restart(id!, b.talk)),
    // The founder's crew tree: which harness and model a lead picks for each crew member.
    route("GET", /^\/api\/world\/crew-tree$/, emptySchema, () => needWorld().crewTree().state()),
    route("PUT", /^\/api\/world\/crew-tree$/, validation.crewTreeSchema, (_r, b) => needWorld().crewTree().save(b)),
    // Moving agents to another harness: one, or everyone on a harness one by one; each reports its progress.
    // The model a running session of the office's own is on, changed live (`inbox agent model NAME MODEL`).
    route("POST", /^\/api\/world\/agent-model$/, protocol.agentModel.request, (_r, b) => needWorld().setModel(b.agent, b.model)),
    route("GET", /^\/api\/world\/switches$/, emptySchema, () => needSwitches().list()),
    route("POST", /^\/api\/world\/switches$/, protocol.switchAgent.request, (_r, b) => needSwitches().start(b.agent, b)),
    route("POST", /^\/api\/world\/switches\/all-from$/, protocol.switchAll.request, (_r, b) => needSwitches().allFrom(b.from, b)),
    route("GET", /^\/api\/world\/switches\/((?!all-from$)[\w-]+)$/, emptySchema, (_r, _b, [id]) => needSwitches().get(id!)),
    // What agents left running on the machine; Close is refused for anything but a listed headless browser.
    route("GET", /^\/api\/machine$/, emptySchema, () => needMachine().state()),
    // The blocks of the office's own event loop, with what ran during each.
    route("GET", /^\/api\/machine\/stalls$/, emptySchema, () => needStalls().state()),
    route("POST", /^\/api\/machine\/browsers\/(\d+)\/close$/, emptySchema, (_r, _b, [pid]) => needMachine().close(Number(pid))),
    // Page comments: any page's comment to a team the office lists, by id; the founder's allowlist of hosting pages.
    route("GET", /^\/api\/page-comments\/teams$/, emptySchema, (r) => needPageComments().teams(new URL(r.url ?? "/", "http://localhost").searchParams.get("for") ?? undefined)),
    route("PUT", /^\/api\/page-comments\/default-team$/, pageDefaultTeamSchema, (_r, b) => needPageComments().setDefaultTeam(b)),
    route("POST", /^\/api\/page-comments\/teams\/([\w-]+)\/comments$/, pageCommentSchema, (_r, b, [id]) => needPageComments().enqueue(id!, b)),
    route("GET", /^\/api\/page-comments$/, emptySchema, (r) => needPageComments().list(commentFilter(r))),
    route("GET", /^\/api\/page-comments\/(pc-[0-9a-f]+)$/, emptySchema, (_r, _b, [id]) => needPageComments().thread(id!)),
    route("GET", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/page-check$/, emptySchema, (r, _b, [id]) => checkCommentPage(needPageComments(), id!, `http://${r.headers.host ?? "localhost"}`)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/status$/, commentStatusSchema, (_r, b, [id]) => needPageComments().setStatus(id!, b)),
    route("POST", /^\/api\/page-comments\/teams\/([\w-]+)\/groups$/, pageCommentGroupSchema, (_r, b, [id]) => needPageComments().enqueueGroup(id!, b)),
    route("POST", /^\/api\/page-comments\/groups\/(pg-[0-9a-f]+)\/send$/, commentGroupSendSchema, (_r, b, [id]) => needPageComments().sendGroup(id!, b)),
    route("POST", /^\/api\/page-comments\/groups\/(pg-[0-9a-f]+)\/discard$/, emptySchema, (_r, _b, [id]) => needPageComments().discardGroup(id!)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/edit$/, commentEditSchema, (_r, b, [id]) => needPageComments().edit(id!, b)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/withdraw$/, commentWithdrawSchema, (_r, b, [id]) => needPageComments().withdraw(id!, b)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/ask$/, commentAskSchema, (_r, b, [id]) => needPageComments().ask(id!, b)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/answer$/, commentAnswerSchema, (_r, b, [id]) => needPageComments().answer(id!, b)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/verify$/, commentVerifySchema, (_r, b, [id]) => needPageComments().verify(id!, b)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/reply$/, commentReplySchema, (_r, b, [id]) => needPageComments().reply(id!, b)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/unread$/, commentUnreadSchema, (_r, b, [id]) => needPageComments().unread(id!, b)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/files$/, commentFilesSchema, (r, b, [id]) => {
      if (r.headers.origin) throw new InboxError(403, "a comment's files are named to an agent on this machine, not to a page");
      return needPageComments().files(id!, b);
    }),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/move$/, commentMoveSchema, (r, b, [id]) => {
      if (r.headers.origin) throw new InboxError(403, "a comment is moved by its team's lead on this machine, not by a page");
      return needPageComments().move(id!, b);
    }),
    // The founder's own press, on the office's page or a page's comment view: an agent's request carries no origin.
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/retry$/, emptySchema, (r, _b, [id]) => {
      if (!allowedHosts.has(String(r.headers.origin ?? "").replace(/^https?:\/\//, ""))) throw new InboxError(403, "a comment that was not delivered is tried again only by the founder, on the office's page or a page's comment view");
      return needPageComments().retry(id!);
    }),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/release-without$/, commentReleaseSchema, (_r, b, [id]) => needPageComments().releaseWithout(id!, b)),
    route("POST", /^\/api\/page-comments\/(pc-[0-9a-f]+)\/seen$/, emptySchema, (_r, _b, [id]) => needPageComments().seen({ id: id! })),
    route("POST", /^\/api\/page-comments\/seen$/, commentSeenSchema, (_r, b) => needPageComments().seen({ url: b.url })),
    route("GET", /^\/api\/page-comments\/awaiting$/, emptySchema, (r) => needPageComments().awaiting(awaitingFilter(r))),
    route("GET", /^\/api\/page-comments\/pace$/, emptySchema, () => needPageComments().pace()),
    route("GET", /^\/api\/page-comments\/origins$/, emptySchema, () => needPageComments().origins()),
    route("PUT", /^\/api\/page-comments\/origins$/, pageOriginsSchema, (_r, b) => needPageComments().setOrigins(b)),
    // Agent protocol
    route("POST", /^\/api\/agent\/items$/, pipelineSubmitSchema, (r, b) => submitWithWarnings(r, b)),
    route("POST", /^\/api\/agent\/activity$/, protocol.activity.request, (_r, b) => inbox.activity(b)),
    route("POST", /^\/api\/agent\/replies$/, protocol.replies.request, (_r, b) => {
      // A session being restarted on another talk version collects nothing: what waits is typed once it reads that version.
      if (opts.moves?.restarting(b.session)) return [];
      const replies = inbox.pendingReplies(b.session, b.mode ?? "pull");
      return world ? world.withTurns(b.session, replies) : replies;
    }),
    // Agent protocol: the office
    route("POST", /^\/api\/agent\/team$/, protocol.team.request, (_r, b) => needWorld().brief(b.session)),
    route("POST", /^\/api\/agent\/pane$/, protocol.pane.request, (_r, b) => needWorld().paneOpened(b.session, b.paneId)),
    route("POST", /^\/api\/agent\/worktree$/, protocol.worktree.request, (_r, b) => needWorld().openWorktree(b.session, b.slug)),
    route("POST", /^\/api\/agent\/worktree\/finish$/, protocol.worktreeFinish.request, (_r, b) => needWorld().finishWorktree(b.session, b.worktree, { force: b.force === true })),
    // A session outside herdr (a Claude Code desktop session): known without a task, and a project it leads itself.
    route("POST", /^\/api\/agent\/hello$/, protocol.hello.request, (_r, b) => needWorld().hello(b.session)),
    route("POST", /^\/api\/agent\/team\/create$/, protocol.createTeam.request, (_r, b) => needWorld().createDesktopTeam(b.session, b)),
    route("POST", /^\/api\/agent\/team\/checkout$/, protocol.teamCheckout.request, async (_r, b) => {
      const { path, branch, base, devServer } = await needWorld().openWorktree(b.session, b.slug, { pane: false });
      return { path, branch, base, devServer };
    }),
    route("POST", /^\/api\/agent\/crew$/, protocol.crew.request, (_r, b) => ({ text: needWorld().crewTree().text({ tools: b.tools === true }) })),
    route("POST", /^\/api\/agent\/crew\/start$/, protocol.crewStart.request, (_r, b) => needWorld().startCrew(b.session, b)),
    route("POST", /^\/api\/agent\/crew\/finish$/, protocol.crewFinish.request, (_r, b) => needWorld().finishCrew(b.session, b.member, { force: b.force === true })),
    route("POST", /^\/api\/agent\/crew\/move$/, protocol.crewMove.request, (_r, b) => needWorld().moveCrew(b.session, b.member, b.to)),
    route("POST", /^\/api\/agent\/crew\/revive$/, protocol.crewRevive.request, (_r, b) => needWorld().reviveCrew(b.session, b.member)),
    route("POST", /^\/api\/agent\/say$/, protocol.say.request, (_r, b) => {
      // On a founder item's thread, saying is answering on the item, as `inbox reply` does.
      if (b.thread && inbox.isItemThread(b.thread)) {
        if (b.fyi) throw new InboxError(400, FYI_TO_FOUNDER);
        if (b.urgent) throw new InboxError(400, URGENT_TO_CREW);
        return inbox.replyOnItem(b.session, { item: b.thread, text: b.text, clientId: b.clientId, interim: b.interim, settles: b.settles }, true);
      }
      if (b.interim || b.settles) throw new InboxError(400, "interim and settles are for answering on a founder item: say on the thread= of its turn");
      return needWorld().messages.say(needWorld().resolve(b.session), b);
    }),
    route("POST", /^\/api\/agent\/report$/, protocol.report.request, (_r, b) => needWorld().messages.report(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/talk$/, protocol.talk.request, (_r, b) => needWorld().messages.setTalk(needWorld().resolve(b.session), b.version)),
    route("POST", /^\/api\/agent\/events$/, protocol.events.request, (_r, b) => needWorld().report(b.session, b.events ?? [])),
    // A plan's limits as a harness was told them in a reply's headers (Claude Code's statusline, Pi's Codex replies).
    route("POST", /^\/api\/agent\/usage$/, protocol.usage.request, (_r, b) => {
      if (!opts.usage) throw new InboxError(404, "this service does not keep usage");
      return { changed: opts.usage.record(b.provider, b.limits, b.provider === "claude" ? "statusline" : "pi-headers") };
    }),
    route("POST", /^\/api\/agent\/effort$/, protocol.effort.request, (_r, b) => needWorld().pollEffort(b.session, b.report)),
    // Claude Code's HTTP hook posts its hook input as is. Valid input answers {}: no decision.
    route("POST", /^\/api\/hooks\/claude$/, validation.claudeHookSchema, (_r, b) => {
      if (world && typeof b.session_id === "string") {
        const { events, helperId } = claudeHookEvents(b);
        // A turn's end, or a session the office has no model for yet, is when the transcript is read.
        const modelFor = !helperId ? (known: AgentModel | null) => (!known || b.hook_event_name === "Stop" || typeof b.model === "string" ? claudeModel(b) : null) : undefined;
        world.report({ harness: "claude", sessionId: b.session_id, cwd: typeof b.cwd === "string" ? b.cwd : undefined }, events, helperId, modelFor);
      }
      // The office's own transcript copy (records/transcripts.ts): learned here, brought up to date at a turn's or session's end.
      if (opts.transcripts && typeof b.session_id === "string") {
        opts.transcripts.seen({ harness: "claude", sessionId: b.session_id, cwd: typeof b.cwd === "string" ? b.cwd : null, source: typeof b.transcript_path === "string" ? b.transcript_path : null });
        if (b.hook_event_name === "Stop" || b.hook_event_name === "SessionEnd") void opts.transcripts.copy("claude", b.session_id).catch(() => {});
      }
      return {};
    }),
    route("POST", /^\/api\/agent\/handoff$/, deliveryHandoffSchema, (_r, b) => needWorld().messages.handoff(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/review$/, deliveryReviewSchema, (_r, b) => needWorld().messages.review(needWorld().resolve(b.session), b)),
    route("POST", /^\/api\/agent\/ack$/, protocol.acknowledge.request, (_r, b) => inbox.acknowledge(b.session, b.deliveryId, b.error)),
    route("POST", /^\/api\/agent\/messages$/, protocol.messages.request, (_r, b) => needWorld().collectMessages(b.session, b.mode ?? "pull")),
    route("POST", /^\/api\/agent\/messages\/ack$/, protocol.acknowledgeMessage.request, (_r, b) => needWorld().acknowledgeMessage(b.session, b.deliveryId, b.error)),
    route("POST", /^\/api\/agent\/withdraw$/, protocol.withdraw.request, (_r, b) => {
      // A waiver request lives on the office's own task, not the asker's: its asker withdraws it by `waiver-<id>` or item id.
      const waiver = world?.waivers.names(b.item) ? world.waivers.withdraw(world.resolve(b.session), b.item) : null;
      return waiver?.itemId ? inbox.item(waiver.itemId) : inbox.closeItem(b.session, b.item, "withdrawn");
    }),
    // Debug: the UI's opt-in input recorder (?inputlog=1); memory only, and only from the office's own page.
    route("GET", /^\/api\/debug\/inputlog$/, emptySchema, () => inputLog.read()),
    route("POST", /^\/api\/debug\/inputlog$/, inputLogBatchSchema, (r, b) => {
      if (!allowedHosts.has(String(r.headers.origin ?? "").replace(/^https?:\/\//, ""))) throw new InboxError(403, "the input log takes batches only from the office's own page");
      return inputLog.add(b.events);
    }),
    route("POST", /^\/api\/agent\/resolve$/, protocol.resolve.request, (_r, b) => inbox.closeItem(b.session, b.item, "resolved")),
    route("POST", /^\/api\/agent\/item-reply$/, protocol.reply.request, (_r, b) => inbox.replyOnItem(b.session, b)),
  ];

  function needAutoApprove(): AutoApprove {
    if (!opts.autoApprove) throw new InboxError(404, "this service has no approve-all setting");
    return opts.autoApprove;
  }

  /** `inbox unlanded`: the caller is the agent its session resolves to; the rules are the watch's (unlanded.ts). */
  function unlanded(w: World, b: { session: SessionInput; action: "list" | "hold" | "release"; reason?: string; path?: string }) {
    const me = w.resolve(b.session);
    if (b.action === "list") return w.unlanded.answer(me);
    const answer = b.action === "hold" ? w.unlanded.hold(me, b.reason ?? "", b.path) : w.unlanded.release(me, b.path);
    w.onChange("world");
    return answer;
  }

  function needWorld(): World {
    if (!world) throw new InboxError(404, "this service runs without the office world");
    return world;
  }

  function needSdk(): { source: SdkSource; permissions: PermissionItems } {
    if (!opts.sdk || !opts.permissions) throw new InboxError(404, "this service runs no SDK sessions");
    return { source: opts.sdk, permissions: opts.permissions };
  }

  function needLaunchAgent(): LaunchAgent {
    if (!opts.launchAgent) throw new InboxError(404, "this service has no LaunchAgent");
    return opts.launchAgent;
  }

  function needProjectServers(): ProjectServers {
    if (!opts.projectServers) throw new InboxError(404, "this service runs no projects' servers");
    return opts.projectServers;
  }

  function needRelease(): Release {
    if (!opts.release) throw new InboxError(404, "this service releases nothing");
    return opts.release;
  }

  function needPreview(): SdkPreview {
    if (!opts.sdkPreview) throw new InboxError(404, "this service runs no SDK sessions");
    return opts.sdkPreview;
  }

  function needMoves(): Moves {
    if (!opts.moves) throw new InboxError(404, "this service cannot move agents between a terminal and the office");
    return opts.moves;
  }

  function needMetrics(): MetricsAnswers {
    if (!opts.metrics) throw new InboxError(404, "this service keeps no run records");
    return opts.metrics;
  }

  function needTranscripts(): Transcripts {
    if (!opts.transcripts) throw new InboxError(404, "this service keeps no transcript copies");
    return opts.transcripts;
  }

  function needSwitches(): Switches {
    if (!opts.switches) throw new InboxError(404, "this service cannot switch agents between harnesses");
    return opts.switches;
  }

  function needStanding(): StandingLanes {
    if (!opts.standing) throw new InboxError(404, "this service does not check standing lanes");
    return opts.standing;
  }

  function needLeases(): Leases {
    if (!opts.leases) throw new InboxError(404, "this service runs no leases");
    return opts.leases;
  }

  function needPageComments(): PageComments {
    if (!opts.pageComments) throw new InboxError(404, "this service takes no page comments");
    return opts.pageComments;
  }

  function needMachine(): Machine {
    if (!opts.machine) throw new InboxError(404, "this service does not watch the machine");
    return opts.machine;
  }

  function needStalls(): StallWatch {
    if (!opts.stalls) throw new InboxError(404, "this service does not watch its own event loop");
    return opts.stalls;
  }

  const allowedHosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]);

  const server = createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host ?? "")) throw new InboxError(403, "unexpected Host header");
      let url: URL;
      try { url = new URL(req.url ?? "/", "http://localhost"); }
      catch { throw new ValidationError("url", "invalid request URL"); }
      const method = req.method ?? "GET";
      const allowed = new Set(routes.filter(([, pattern]) => pattern.test(url.pathname)).map(([m]) => m));
      if (url.pathname === "/api/events" || url.pathname === "/api/page-comments/events") allowed.add("GET");
      if (/^\/api\/pipeline\/evidence\/([\w-]+)$/.test(url.pathname)) { allowed.add("GET"); allowed.add("HEAD"); }
      if (/^\/files\/([\w-]+)$/.test(url.pathname)) { allowed.add("GET"); allowed.add("HEAD"); }
      if (/^\/uploads\/([\w.-]+)$/.test(url.pathname)) { allowed.add("GET"); allowed.add("HEAD"); }
      if (!allowed.size && opts.staticDir && !url.pathname.startsWith("/api/")) allowed.add("GET");
      if (allowed.size && !allowed.has(method)) {
        res.setHeader("allow", [...allowed].join(", "));
        throw new InboxError(405, `method ${method} is not allowed; use ${[...allowed].join(" or ")}`);
      }
      if (method !== "GET" && method !== "HEAD") {
        const origin = req.headers.origin;
        if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ""))) throw new InboxError(403, "cross-origin request refused");
        if (!/^application\/json(?:\s*;|\s*$)/i.test(String(req.headers["content-type"] ?? ""))) throw new InboxError(415, "send application/json");
      }

      if (url.pathname === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write("retry: 2000\n\n");
        clients.add(res);
        const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
        req.on("close", () => {
          clearInterval(ping);
          clients.delete(res);
        });
        return;
      }

      // Page-comment status changes, filtered by team, page origin or ids; first the current state of the newest `limit` (50) that match.
      if (url.pathname === "/api/page-comments/events") {
        const comments = needPageComments();
        const filter = commentFilter(req);
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write("retry: 2000\n\n");
        for (const c of comments.list({ ...filter, limit: Math.min(filter.limit ?? 50, 200) }).comments.reverse()) res.write(`event: comment\ndata: ${JSON.stringify(commentEvent(c))}\n\n`);
        const listener = (event: ReturnType<typeof commentEvent>, c: Parameters<typeof commentMatches>[0], from?: string) => {
          // A stream of one team hears a held comment leave it: the event names the team it went to.
          if (commentMatches(c, filter) || (from && commentMatches({ ...c, teamId: from }, filter))) res.write(`event: comment\ndata: ${JSON.stringify(event)}\n\n`);
        };
        comments.listeners.add(listener);
        const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
        req.on("close", () => {
          clearInterval(ping);
          comments.listeners.delete(listener);
        });
        return;
      }

      const file = url.pathname.match(/^\/files\/([\w-]+)$/);
      if (file && (method === "GET" || method === "HEAD")) {
        const found = inbox.evidenceFile(file[1]!);
        if (!found || !existsSync(found.path)) throw new InboxError(404, "no such attachment");
        return sendEvidence(req, res, found.path, TYPES[extname(found.path).toLowerCase()] ?? "application/octet-stream");
      }

      const pipelineFile = url.pathname.match(/^\/api\/pipeline\/evidence\/([\w-]+)$/);
      if (pipelineFile && (method === "GET" || method === "HEAD")) {
        const path = needWorld().pipelines.evidenceFile(pipelineFile[1]!);
        if (!existsSync(path)) throw new InboxError(404, "no pipeline attachment");
        return sendEvidence(req, res, path, TYPES[extname(path).toLowerCase()] ?? "application/octet-stream");
      }

      const upload = url.pathname.match(/^\/uploads\/([\w.-]+)$/);
      if (upload && (method === "GET" || method === "HEAD")) {
        const found = inbox.uploads.media(upload[1]!);
        if (!found) throw new InboxError(404, "no such upload");
        // A video with byte ranges, so it seeks; an image whole, as before. HEAD answers either with its headers alone.
        if (found.kind === "video") return sendEvidence(req, res, found.path, TYPES[extname(found.path).toLowerCase()] ?? "application/octet-stream");
        return sendFile(res, found.path, { "content-disposition": "inline", "x-content-type-options": "nosniff", "content-security-policy": "sandbox", "cache-control": "private, max-age=31536000, immutable" }, method === "HEAD");
      }

      // The page-comment composer and a comment's conversation as cards (the thread view), framable only by the page
      // origins the founder allowed.
      const embed = url.pathname.match(/^\/embed\/(comment|thread)(?:\.html)?$/);
      if (embed && method === "GET") {
        const path = opts.staticDir ? join(opts.staticDir, "embed", `${embed[1]}.html`) : null;
        if (!path || !existsSync(path)) throw new InboxError(404, "UI not built: run npm run build");
        return sendFile(res, path, needPageComments().embedHeaders());
      }

      for (const [m, pattern, handler] of routes) {
        const match = m === method ? url.pathname.match(pattern) : null;
        if (!match) continue;
        const body = method === "GET" ? {} : await readJson(req, url.pathname === "/api/uploads" ? UPLOAD_BODY_LIMIT : undefined);
        // A request missing Git facts waits briefly for them, then answers "retry" (gitcache.ts): never git on the event loop.
        const out = await answerWithGit(() => handler(req, body, match.slice(1)));
        return sendJson(res, 200, out);
      }

      if (url.pathname.startsWith("/api/")) throw new InboxError(404, "no such endpoint");
      if (opts.staticDir && method === "GET") return serveStatic(res, opts.staticDir, url.pathname);
      throw new InboxError(404, "not found");
    } catch (err) {
      req.resume(); // drain an unread body so a refusal reaches the client instead of a reset
      const status = err instanceof ValidationError ? 400 : err instanceof InboxError ? err.status : 500;
      if (status === 500) console.error(err);
      sendJson(res, status, errorBody(err, status));
    }
  });
  // Clients keep to this figure. At Node's 5 s, a caller blocked for longer (a slow git, a loaded Mac) sends on a connection just closed: ECONNRESET.
  server.keepAliveTimeout = 60_000;
  return server;
}

function awaitingFilter(req: IncomingMessage): { team?: string; origin?: string } {
  const q = new URL(req.url ?? "/", "http://localhost").searchParams;
  return { ...(q.get("team") ? { team: q.get("team")! } : {}), ...(q.get("origin") ? { origin: q.get("origin")! } : {}) };
}

/** `?team=ID&origin=ORIGIN&ids=a,b&status=S&verified=true|false&verification=none,verified,still-wrong&done=true|false&path=/en/x,/da/x&limit=N` for the page-comment list and stream. */
function commentFilter(req: IncomingMessage): Parameters<typeof commentMatches>[1] {
  const q = new URL(req.url ?? "/", "http://localhost").searchParams;
  const ids = q.get("ids")?.split(",").map((s) => s.trim()).filter((s) => COMMENT_ID.test(s));
  const limit = Number(q.get("limit"));
  const verification = q.has("verification") ? parseVerificationFilter(q.get("verification")!) : undefined;
  if (typeof verification === "string") throw new InboxError(400, verification);
  if (verification && q.has("verified")) throw new InboxError(400, "give either verified=true|false or verification=none|verified|still-wrong, not both");
  if (q.has("done") && !["true", "false"].includes(q.get("done")!)) throw new InboxError(400, "done must be true or false");
  const path = q.has("path") ? parsePathFilter(q.get("path")!) : undefined;
  if (typeof path === "string") throw new InboxError(400, path);
  return {
    ...(q.get("team") ? { team: q.get("team")! } : {}),
    ...(q.get("origin") ? { origin: q.get("origin")! } : {}),
    ...(ids?.length ? { ids: ids.slice(0, 200) } : {}),
    ...(q.get("status") ? { status: q.get("status")! } : {}),
    ...(q.get("verified") === "true" || q.get("verified") === "false" ? { verified: q.get("verified") === "true" } : {}),
    ...(verification ? { verification } : {}),
    ...(q.has("done") ? { done: q.get("done") === "true" } : {}),
    ...(path ? { path } : {}),
    ...(Number.isInteger(limit) && limit > 0 ? { limit } : {}),
  };
}

function pickTaskPatch(b: Record<string, unknown>) {
  const out: Record<string, string | boolean> = {};
  for (const key of ["title", "objective", "activity", "nextMilestone", "lastDecision", "lastAcceptedMilestone"] as const) {
    if (typeof b[key] === "string") out[key] = b[key];
  }
  if (typeof b.parked === "boolean") out.parked = b.parked;
  return out;
}

/**
 * Is the item's preview, or one of its pages, answering right now, and will it let the office
 * frame it? Only the item's own http(s) URLs are ever fetched. `framable` is null when unknown,
 * and false for the inbox's own app (`own`), which shows a card instead of itself.
 */
async function checkPreview(url: string | undefined, officeOrigin?: string): Promise<PageCheck> {
  if (!url) throw new InboxError(404, "this item has no such page");
  return checkPage(url, officeOrigin, 4000);
}

/** How long a commented page may take to answer: a dev server may build it first. */
const COMMENT_PAGE_MS = 10_000;

/**
 * The same for the page a comment is on. Only the address kept on that comment is fetched, and only on an origin the
 * founder takes page comments from. A redirect is followed from one such address to the next; one that leaves them is
 * not: the check then ends on the redirect itself (its 3xx status), as a page that is not framed.
 */
async function checkCommentPage(comments: PageComments, id: string, officeOrigin: string): Promise<PageCheck> {
  const url = commentAddress(comments.get(id));
  if (!url) throw new InboxError(404, "this comment came without a page address");
  const { origins } = comments.origins();
  const allowed = (at: string) => pageOriginAllowed(new URL(at).origin, origins);
  if (!allowed(url)) throw Object.assign(new InboxError(403, `the office takes no page comments from ${new URL(url).origin}`), { code: "origin_not_allowed" });
  return checkPage(url, officeOrigin, COMMENT_PAGE_MS, allowed);
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Redirects are followed only with `allowed`, at most five, each to an address it takes. */
async function checkPage(start: string, officeOrigin: string | undefined, ms: number, allowed?: (url: string) => boolean): Promise<PageCheck> {
  const checkedAt = new Date().toISOString();
  const signal = AbortSignal.timeout(ms);
  try {
    let url = start;
    let res = await fetch(url, { method: "GET", redirect: "manual", signal });
    await res.body?.cancel();
    for (let hops = 0; allowed && REDIRECTS.has(res.status) && res.headers.has("location"); hops++) {
      const next = new URL(res.headers.get("location")!, url).href;
      if (hops === 5 || !allowed(next)) return { reachable: true, status: res.status, framable: false, own: false, checkedAt };
      url = next;
      res = await fetch(url, { method: "GET", redirect: "manual", signal });
      await res.body?.cancel();
    }
    const headers = { xFrameOptions: res.headers.get("x-frame-options"), csp: res.headers.get("content-security-policy") };
    const own = officeOrigin ? ownAppPage(url, officeOrigin) : false;
    const framable = officeOrigin ? !own && frameAllowed(headers, new URL(url).origin, officeOrigin) : null;
    return { reachable: res.status < 500, status: res.status, framable, own, checkedAt };
  } catch {
    return { reachable: false, status: null, framable: null, own: false, checkedAt };
  }
}

async function readJson(req: IncomingMessage, limit = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new InboxError(413, limit > 1_000_000 ? "images are limited to 10 MB" : "request body too large");
    chunks.push(chunk as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const err = new InboxError(400, "invalid JSON");
    Object.assign(err, { code: "invalid_json" });
    throw err;
  }
}

const ERROR_CODES: Record<number, string> = {
  400: "invalid_request", 403: "forbidden", 404: "not_found", 405: "method_not_allowed",
  409: "conflict", 413: "payload_too_large", 415: "unsupported_media_type", 422: "invalid_request",
  500: "internal_error", 502: "upstream_error", 503: "unavailable",
};
function errorBody(err: unknown, status: number): ApiErrorBody {
  if (status === 500) return { error: "internal server error", code: "internal_error" };
  if (err instanceof ValidationError) return { error: err.message, code: "invalid_request", details: err.details };
  // Domain modules can add a more specific code/details without changing the old error string.
  const domain = err as InboxError & { code?: string; details?: ApiErrorBody["details"] };
  return { error: domain.message, code: domain.code ?? ERROR_CODES[status] ?? "request_failed", ...(domain.details ? { details: domain.details } : {}), ...(domain.held ? { held: domain.held } : {}) };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendFile(res: ServerResponse, path: string, headers: Record<string, string> = {}, headOnly = false): void {
  res.writeHead(200, { "content-type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream", "content-length": statSync(path).size, ...headers });
  if (headOnly) res.end();
  else createReadStream(path).pipe(res);
}

function serveStatic(res: ServerResponse, dir: string, pathname: string): void {
  let decoded: string;
  try { decoded = decodeURIComponent(pathname); }
  catch { throw new ValidationError("url", "invalid URL encoding"); }
  const target = normalize(join(dir, decoded));
  const inside = target.startsWith(normalize(dir));
  const file = inside && existsSync(target) && statSync(target).isFile() ? target : null;
  // Only client-side routes fall back to the app shell. A missing asset (anything with a file extension)
  // is a 404: answering index.html there makes a tab from before a rebuild fail on a MIME error.
  if (!file && (pathname.startsWith("/assets/") || extname(decoded))) throw new InboxError(404, `no such file: ${pathname}`);
  const index = join(dir, "index.html");
  const path = file ?? index;
  if (!existsSync(path)) throw new InboxError(404, "UI not built: run npm run build, or use npm run dev");
  // The shell names the current build's hashed chunks, so it must be revalidated on every load.
  sendFile(res, path, path === index ? { "cache-control": "no-cache" } : {});
}
