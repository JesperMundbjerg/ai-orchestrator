// The page-comment widget, served by the office at /embed/comment on its own origin. A host page
// frames it (or the loader does) and passes page context with postMessage; the widget accepts that
// only from a page origin the founder allowed, and its own requests to the office are same-origin,
// so the office's Origin guard never has to make an exception for another site.
// Opened on its own (not framed), it shows the founder the allowed page origins to edit.
// The host page may also act on its own comments through it (edit, withdraw, answer, send a group);
// the widget checks that each comment was made on the host's origin before it asks the office.

import "./base.css";
import "./comment.css";
import { actOn, api, applyTheme } from "./actions.ts";
import { embedAttachments } from "./attach.ts";
import { originStreamUrl, sharedStream } from "./sharedStream.ts";
import { pageSeenReporter } from "./seen.ts";
import {
  acceptEmbedMessage, commentEvent, pageContextLines, CLOSED_COMMENT_STATUSES, EMBED_VERSION, KIND_MAX, SUGGESTED_KINDS,
  type AcceptedEmbedMessage, type EmbedOutMessage, type PageCommentEvent, type PageComment, type PageContext, type PageTeam,
} from "../../shared/pagecomments.ts";

const root = document.getElementById("comment")!;
const framed = window.parent !== window;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/** The host page this widget talks to, once one of its messages was accepted. */
let host: string | null = null;
let page: PageContext = {};
let openUrl: string | undefined;
let meta: Record<string, unknown> | undefined;
let presetKind: string | undefined;
let hostShots: string[] = [];
/** The status stream relayed to the host: every comment from its origin (ids null), or only these. */
let stream: { stop: () => void; ids: string[] | null } | null = null;
let onStatus: (event: PageCommentEvent) => void = () => {};
/** Comments on the host's origin this widget has heard of, by id: questions are answered from here. */
const known = new Map<string, PageCommentEvent>();

/**
 * Relays status changes of the host origin's comments to the host; the office filters by that origin, so ids cannot
 * reach another page's comments. The stream is shared with the page's thread view and the same page's other tabs
 * (sharedStream.ts), so a page holds one connection to the office however many tabs and frames follow it.
 */
function watch(ids: string[] | null): void {
  if (!host) return;
  stream?.stop();
  const stop = sharedStream(originStreamUrl(host, ids), { event: (data) => {
    const event = JSON.parse(data) as PageCommentEvent;
    known.set(event.id, event);
    onStatus(event);
    post({ type: "office-comment:status", version: EMBED_VERSION, ...event });
  } });
  stream = { stop, ids };
}
let allowlist: string[] = [];

function post(message: EmbedOutMessage): void {
  if (!framed) return;
  if (message.type === "office-comment:ready") window.parent.postMessage(message, "*");
  else if (host) window.parent.postMessage(message, host);
}

const rememberKey = (origin: string | null) => `office-comment:team:${origin ?? "office"}`;
const remembered = (origin: string | null) => { try { return localStorage.getItem(rememberKey(origin)); } catch { return null; } };
const remember = (origin: string | null, teamId: string) => { try { localStorage.setItem(rememberKey(origin), teamId); } catch { /* storage may be blocked in a frame */ } };

function teamLabel(t: PageTeam): string {
  const lead = t.lead ? (t.lead.online ? `${t.lead.name}, online` : `${t.lead.name}, offline`) : "no lead";
  return `${t.name} (${lead})`;
}

async function commentForm(): Promise<void> {
  const [{ teams }, origins] = await Promise.all([
    api<{ teams: PageTeam[] }>("/api/page-comments/teams"),
    api<{ origins: string[] }>("/api/page-comments/origins"),
  ]);
  allowlist = origins.origins;

  const select = el("select", { name: "team", id: "team" });
  for (const t of teams) select.append(el("option", { value: t.id }, teamLabel(t)));
  const note = el("div", { className: "team-note" });
  const textarea = el("textarea", { name: "text", id: "text", placeholder: "What should the team know about this page?" });
  const kindInput = el("input", { type: "text", name: "kind", id: "kind", maxLength: KIND_MAX, placeholder: SUGGESTED_KINDS.join(", ") });
  kindInput.setAttribute("list", "kinds");
  const kinds = el("datalist", { id: "kinds" }, ...SUGGESTED_KINDS.map((k) => el("option", { value: k })));
  const questions = el("section", { className: "questions", hidden: true });
  const groupRow = el("div", { className: "row group", hidden: true });
  const context = el("div", { className: "context", hidden: true });
  const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", multiple: true, className: "attach" });
  file.setAttribute("aria-label", "Attach images");
  const status = el("div", { className: "status", role: "status" });
  // Images pasted or dropped into the comment, picked with the file input, or sent by the page as screenshots.
  let clientId = crypto.randomUUID();
  /** This client id has gone out with a group: another team picked before a retry is still the same comment. */
  let offeredToGroup = false;
  const renew = () => { clientId = crypto.randomUUID(); offeredToGroup = false; };
  const attachments = embedAttachments(renew, (message) => { status.className = "status error"; status.textContent = message; });
  const thumbs = attachments.list;
  const send = el("button", { type: "submit", className: "primary" }, "Send");
  const addToGroup = el("button", { type: "button", className: "add-group" }, "Add to group");
  const withdrawLast = el("button", { type: "button", className: "link", hidden: true }, "Withdraw");
  const retryLast = el("button", { type: "button", className: "link", hidden: true }, "Try again");
  const form = el("form",
    {},
    el("label", {}, "Team", select), note,
    context,
    el("label", {}, "Comment", textarea),
    el("label", {}, "Kind (optional)", kindInput), kinds,
    thumbs,
    el("div", { className: "row" }, file, el("span", { className: "buttons" }, addToGroup, send)),
    groupRow,
    el("div", { className: "row" }, status, retryLast, withdrawLast),
  );
  form.style.display = "contents";
  root.replaceChildren(el("h1", {}, "Comment to a team"), questions, form);

  if (!teams.length) {
    select.disabled = true; send.disabled = true; addToGroup.disabled = true;
    note.textContent = "The office has no teams yet.";
  }
  let last: { id: string; teamName: string } | null = null;
  /** The group being collected here: held in the office until it is sent, to the team picked then. */
  let group: { id: string; comments: Set<string> } | null = null;
  const STATUS_WORDS: Record<string, string> = {
    held: "held in the group", queued: "queued", delivered: "delivered to the lead", working: "being worked on", asked: "the lead has a question",
    fixed: "fixed", declined: "declined", answered: "answered", withdrawn: "withdrawn", failed: "not delivered",
  };
  const showLast = (event: PageCommentEvent) => {
    if (!last) return;
    if (event.status === "answered") {
      // The team's answer to a question: shown as the answer itself, neither as an error nor as a fix.
      status.className = "status answer";
      status.textContent = `${last.teamName} answered: ${event.note ?? ""}`;
    } else {
      status.className = event.status === "failed" || event.status === "declined" ? "status error" : "status ok";
      // Not delivered is never worded as sent.
      status.textContent = `${event.status === "failed" ? `Not delivered to ${last.teamName}` : `Sent to ${last.teamName}: ${STATUS_WORDS[event.status] ?? event.status}`}${event.note ? ` (${event.note})` : ""}.`;
    }
    retryLast.hidden = event.status !== "failed";
    withdrawLast.hidden = CLOSED_COMMENT_STATUSES.includes(event.status);
  };
  const showGroup = () => {
    groupRow.hidden = !group;
    if (!group) return groupRow.replaceChildren();
    const held = group.comments.size;
    groupRow.replaceChildren(
      el("span", { className: "muted" }, `${held} held`),
      el("span", { className: "buttons" },
        el("button", { type: "button", onclick: () => void groupAction("discard") }, "Discard"),
        el("button", { type: "button", className: "primary", onclick: () => void groupAction("send") }, `Send group (${held})`)),
    );
  };
  /** A group the office no longer holds (sent or moved elsewhere) is let go, so the next one starts fresh. */
  const dropGoneGroup = (error: string) => {
    if (!/^(group pg-[0-9a-f]+ was already sent|no comment group )/.test(error)) return;
    group = null; showGroup();
  };
  const groupAction = async (action: "send" | "discard") => {
    if (!group) return;
    try {
      const out = await api<{ comments: PageComment[] }>(`/api/page-comments/groups/${group.id}/${action}`, { method: "POST", body: action === "send" && select.value ? { teamId: select.value } : {} });
      group = null; showGroup();
      status.className = "status ok";
      const sent = out.comments.filter((c) => c.status !== "withdrawn");
      status.textContent = action === "send" ? `Sent ${sent.length} as one group to ${sent[0]?.teamName}.` : "The group was discarded.";
      const lost = action === "send" ? sent.find((c) => c.status === "failed") : undefined;
      if (lost) { last = { id: lost.id, teamName: lost.teamName }; showLast(commentEvent(lost)); }
      if (action === "send") for (const c of sent) post({ type: "office-comment:sent", version: EMBED_VERSION, id: c.id, teamId: c.teamId, teamName: c.teamName, status: c.status });
    } catch (err) {
      status.className = "status error"; status.textContent = (err as Error).message;
      dropGoneGroup((err as Error).message);
    }
  };
  /** Open questions from the lead about this page's comments, each with an answer box. */
  const showQuestions = () => {
    const open = [...known.values()].filter((e) => e.status === "asked" && e.question);
    questions.hidden = !open.length;
    questions.replaceChildren(...open.map((e) => {
      const area = el("textarea", { className: "answer", placeholder: "Your answer" });
      area.setAttribute("aria-label", `Answer to ${e.teamName}`);
      const done = el("div", { className: "status", role: "status" });
      const reply = el("button", { type: "button", className: "primary" }, "Answer");
      reply.addEventListener("click", async () => {
        if (!area.value.trim()) return;
        reply.disabled = true;
        try { await api(`/api/page-comments/${e.id}/answer`, { method: "POST", body: { text: area.value } }); }
        catch (err) { done.className = "status error"; done.textContent = (err as Error).message; reply.disabled = false; }
      });
      return el("div", { className: "question" },
        el("div", {}, el("b", {}, `${e.teamName} asks`), ` about “${e.text.slice(0, 80)}${e.text.length > 80 ? "…" : ""}”:`),
        el("p", {}, e.question!), area, el("div", { className: "row" }, done, reply));
    }));
  };
  onStatus = (event) => {
    if (event.id === last?.id) showLast(event);
    showQuestions();
  };
  withdrawLast.addEventListener("click", async () => {
    if (!last) return;
    try { await api(`/api/page-comments/${last.id}/withdraw`, { method: "POST", body: {} }); }
    catch (err) { status.className = "status error"; status.textContent = (err as Error).message; }
  });
  retryLast.addEventListener("click", async () => {
    if (!last) return;
    retryLast.disabled = true;
    try { showLast(commentEvent(await api<PageComment>(`/api/page-comments/${last.id}/retry`, { method: "POST", body: {} }))); }
    catch (err) { status.className = "status error"; status.textContent = (err as Error).message; }
    finally { retryLast.disabled = false; }
  });
  const pick = (preferred?: string) => {
    // The last team for this page origin, else the page's default, else the first team with a lead.
    const want = [remembered(host), preferred, teams.find((t) => t.lead)?.id].find((id) => id && teams.some((t) => t.id === id));
    if (want) select.value = want;
    showNote();
  };
  const showNote = () => {
    const t = teams.find((x) => x.id === select.value);
    note.textContent = !t ? "" : [t.purpose, !t.lead ? "No lead: the comment goes to its crew, if it has any." : t.leadPresent ? null : "The lead is not online; the comment waits in the team's queue."].filter(Boolean).join(" · ");
  };
  const showContext = () => {
    const lines = pageContextLines(page);
    context.hidden = !lines.length;
    context.replaceChildren(...lines.flatMap((line, i) => (i ? [el("br"), line] : [line])));
  };
  attachments.wire(textarea, root);

  select.addEventListener("change", () => { remember(host, select.value); if (!offeredToGroup) renew(); showNote(); });
  textarea.addEventListener("input", renew);
  kindInput.addEventListener("input", renew);
  file.addEventListener("change", async () => {
    const files = Array.from(file.files ?? []);
    file.value = "";
    await attachments.add(files);
  });
  /** Sends the form's comment now, or (hold) adds it to the group being collected; a held group goes along with Send. */
  const submit = async (hold: boolean) => {
    if (!select.value) return;
    if (attachments.uploading()) { status.className = "status error"; status.textContent = "Wait for the images to finish uploading."; return; }
    send.disabled = true; addToGroup.disabled = true;
    status.className = "status"; status.textContent = hold ? "Adding…" : "Sending…";
    try {
      // The same client id on a retry after a lost answer sends nothing twice.
      const kind = kindInput.value.trim();
      const teamId = select.value;
      if (hold || group) offeredToGroup = true;
      const out = await api<PageComment>(`/api/page-comments/teams/${encodeURIComponent(teamId)}/comments`, {
        method: "POST", body: {
          text: textarea.value, page, images: attachments.ids(), clientId, ...(openUrl ? { openUrl } : {}), ...(meta ? { meta } : {}), ...(kind ? { kind } : {}),
          ...(group ? { groupId: group.id } : {}), ...(hold ? { hold: true } : {}),
        },
      });
      remember(host, teamId);
      textarea.value = ""; kindInput.value = presetKind ?? ""; attachments.clear(); renew();
      if (hold) {
        group = { id: out.groupId!, comments: new Set([...group?.comments ?? [], out.id]) };
        status.className = "status ok"; status.textContent = "Added to the group.";
      } else {
        const sentGroup = group;
        group = null;
        last = { id: out.id, teamName: out.teamName };
        showLast(commentEvent(out));
        if (sentGroup && out.status !== "failed") status.textContent = `Sent ${new Set([...sentGroup.comments, out.id]).size} as one group to ${out.teamName}.`;
      }
      showGroup();
      if (!hold) post({ type: "office-comment:sent", version: EMBED_VERSION, id: out.id, teamId: out.teamId, teamName: out.teamName, status: out.status });
      // The host hears this comment's progress even if it never asked to watch.
      if (host && (!stream || stream.ids)) watch([...(stream?.ids ?? []), out.id]);
    } catch (err) {
      status.className = "status error"; status.textContent = (err as Error).message;
      dropGoneGroup((err as Error).message);
      post({ type: "office-comment:error", version: EMBED_VERSION, error: (err as Error).message });
    } finally { send.disabled = !teams.length; addToGroup.disabled = !teams.length; }
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); void submit(false); });
  addToGroup.addEventListener("click", () => void submit(true));

  /** A host page acting on one of its own comments: only one made on the host's origin. */
  const act = async (accepted: Exclude<AcceptedEmbedMessage, { type: "context" } | { type: "watch" } | { type: "theme" } | { type: "show" }>) => {
    const reply = (out: { ok: true; comments: PageCommentEvent[] } | { ok: false; error: string }) =>
      post({ type: "office-comment:result", version: EMBED_VERSION, requestId: accepted.requestId, action: accepted.type, ...out });
    try {
      if (accepted.type === "send-group") {
        const teamId = accepted.teamId ?? select.value;
        if (!teamId) throw new Error("no team to send to");
        const out = await api<{ comments: PageComment[] }>(`/api/page-comments/teams/${encodeURIComponent(teamId)}/groups`, {
          method: "POST", body: { comments: accepted.comments.map((c) => ({ ...c, page: { ...page, ...c.page } })), ...(accepted.clientId ? { clientId: accepted.clientId } : {}) },
        });
        if (host && (!stream || stream.ids)) watch([...(stream?.ids ?? []), ...out.comments.map((c) => c.id)]);
        return reply({ ok: true, comments: out.comments.map(commentEvent) });
      }
      // Still wrong on an old comment returns its follow-up too: the host hears both, the checked comment first.
      const out = await actOn(accepted, host);
      if (out.length > 1 && host && stream?.ids) watch([...stream.ids, ...out.slice(1).map((c) => c.id)]);
      reply({ ok: true, comments: out.map(commentEvent) });
    } catch (err) { reply({ ok: false, error: (err as Error).message }); }
  };

  // Comment timing: the page this widget sits on is open in front of the founder (the office keeps the first per fix on dev).
  const pageSeen = pageSeenReporter((url) => void api("/api/page-comments/seen", { method: "POST", body: { url } }).catch(() => { /* timing only */ }));
  document.addEventListener("visibilitychange", () => pageSeen.visible());
  window.addEventListener("message", (event) => {
    if (!framed || event.source !== window.parent) return;
    const accepted = acceptEmbedMessage(event.origin, event.data, allowlist);
    if (!accepted) {
      if ((event.data as { type?: unknown } | null)?.type === "office-comment:context") {
        status.className = "status error";
        status.textContent = `This page (${event.origin}) is not allowed to pass page context. The founder can allow it at the office's /embed/comment.`;
      }
      return;
    }
    // The first accepted origin is the host for the widget's life: another origin cannot take it over.
    if (host && host !== event.origin) return;
    host = event.origin;
    if (accepted.type === "theme") return applyTheme(accepted.tokens);
    if (accepted.type === "show") return;
    if (accepted.type === "watch") return watch(accepted.ids);
    if (accepted.type !== "context") return void act(accepted);
    page = accepted.page;
    if (page.url) pageSeen.page(page.url);
    openUrl = accepted.openUrl;
    meta = accepted.meta;
    hostShots = accepted.screenshots;
    presetKind = accepted.kind;
    if (presetKind && !kindInput.value) kindInput.value = presetKind;
    showContext();
    pick(accepted.defaultTeamId);
    void (async () => {
      const shots = hostShots;
      hostShots = [];
      for (const s of shots) await attachments.addDataUrl(s);
    })();
  });

  pick();
  new ResizeObserver(() => post({ type: "office-comment:resize", version: EMBED_VERSION, height: Math.ceil(document.documentElement.scrollHeight) })).observe(document.body);
  post({ type: "office-comment:ready", version: EMBED_VERSION });
  // Framed, it may load before anyone opens it, so it does not take the page's focus.
  if (!framed) textarea.focus();
}

async function originsForm(): Promise<void> {
  const current = await api<{ origins: string[]; default: boolean }>("/api/page-comments/origins");
  const area = el("textarea", { name: "origins", id: "origins", value: current.origins.join("\n") });
  const status = el("div", { className: "status", role: "status" }, current.default ? "Local dev servers are allowed until you save a list." : "");
  const save = el("button", { type: "button", className: "primary" }, "Save");
  save.addEventListener("click", async () => {
    try {
      const out = await api<{ origins: string[] }>("/api/page-comments/origins", { method: "PUT", body: { origins: area.value.split(/\s+/).filter(Boolean) } });
      area.value = out.origins.join("\n");
      status.className = "status ok"; status.textContent = "Saved.";
    } catch (err) { status.className = "status error"; status.textContent = (err as Error).message; }
  });
  root.append(el("section", { className: "origins" },
    el("h1", {}, "Pages allowed to host this widget"),
    el("label", {}, "One origin per line: scheme://host, scheme://host:port or scheme://host:*", area),
    el("div", { className: "row" }, status, save),
  ));
}

void (async () => {
  try {
    await commentForm();
    if (!framed) await originsForm();
  } catch (err) {
    root.replaceChildren(el("p", { className: "status error" }, `The office could not be reached: ${(err as Error).message}`));
  }
})();
