// Marker cards: one page comment's conversation as cards, served at /embed/thread on the office's own origin, an entry of
// its own (thread.html: base.css and thread.css, nothing of the composer's). A host page frames it (the loader's openThread does), says which comment with `office-comment:show`, and
// may pass theme tokens with `office-comment:theme`; the view accepts both only from an allowed page origin, the first one
// staying the host, and shows only a comment made on that origin. Its requests are same-origin, so the office's Origin
// guard is unchanged. It follows the comment on the office's stream (shared with the page's widget and other tabs: sharedStream.ts) and refetches the thread when an entry is added, so the
// page and the office show the same conversation live, while it is shown: `office-comment:hide` (the panel closed) stops
// that until the next show, and `office-comment:opened` is said once per real open, not per redraw. The office renders the same lines its own way (PageComments.tsx).
// The founder's field takes pasted and dropped images (attach.ts), and 📷 adds a screenshot: of the page itself when the
// page takes them on request (bridge.ts, the loader's onScreenshot), else of a screen, window or tab the browser asks for.
// They go, as upload ids, with whatever the field sends: a reply, an answer, a choice's note, Looks right / Still wrong.

import "./base.css";
import "./thread.css";
import { actOn, api, applyTheme, type CommentAction } from "./actions.ts";
import { embedAttachments } from "./attach.ts";
import { canCaptureScreen, captureScreen } from "./images.ts";
import { acceptBridgeMessage, shotRequest } from "./bridge.ts";
import { originStreamUrl, sharedStream } from "./sharedStream.ts";
import { founderViewing } from "./seen.ts";
import { CARD_BADGE, chosenOption, markerLines, markerMoves, markerTurn, showsBadge, type MarkerLine } from "../markerThread.ts";
import { acceptEmbedMessage, commentEvent, mediaUrl, EMBED_VERSION, type EmbedOutMessage, type PageCommentEvent, type PageCommentThread } from "../../shared/pagecomments.ts";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: Array<Node | string | null>): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c): c is Node | string => c !== null));
  return node;
};

const STATE_LABEL: Record<PageCommentThread["state"], string> = {
  draft: "draft", open: "open", working: "working", asked: "asks you", fixed: "fixed: check it", declined: "declined",
  answered: "answered", "still-wrong": "sent back", done: "done", failed: "not delivered",
};

/** Whether the page that frames this view lets it capture the screen (the loader's frame allows display-capture). */
function allowsCapture(): boolean {
  const policy = (document as unknown as { permissionsPolicy?: { allowsFeature(f: string): boolean }; featurePolicy?: { allowsFeature(f: string): boolean } });
  const p = policy.permissionsPolicy ?? policy.featurePolicy;
  return p ? p.allowsFeature("display-capture") : window.parent === window;
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

async function threadView(root: HTMLElement): Promise<void> {
  const framed = window.parent !== window;
  const { origins } = await api<{ origins: string[] }>("/api/page-comments/origins");
  let host: string | null = null;
  let thread: PageCommentThread | null = null;
  let stopFollowing: (() => void) | null = null;
  let shown = { id: "", entries: 0, updatedAt: "" };
  // Shown in the page's panel (between show and hide), and the comment `opened` was last said for: once per real open.
  let visible = false;
  let announced: string | null = null;

  const post = (message: EmbedOutMessage) => {
    if (!framed) return;
    if (message.type === "office-comment:ready") window.parent.postMessage(message, "*");
    else if (host) window.parent.postMessage(message, host);
  };

  // The parts that stay while the thread re-renders, so a half-written reply and its focus survive new entries.
  const head = el("header", { className: "thread-head" });
  const list = el("ol", { className: "entries" });
  const turn = el("div", { className: "turn", role: "status" });
  const checks = el("div", { className: "checks" });
  const field = el("textarea", { className: "say", rows: 2, placeholder: "Write…" });
  field.setAttribute("aria-label", "Your reply");
  const status = el("span", { className: "status" });
  const send = el("button", { type: "button", className: "primary" }, "Reply");
  const fail = (message: string) => { status.className = "status error"; status.textContent = message; };
  const attachments = embedAttachments(() => sendable(), fail);
  // 📷: the page's own screenshot when it takes them on request, else one the browser captures (it asks what to share).
  let pageShots = false;
  const frameShots = canCaptureScreen() && allowsCapture();
  const shoot = el("button", { type: "button", className: "shoot", title: "Add a screenshot" }, "📷");
  shoot.setAttribute("aria-label", "Add a screenshot");
  const foot = el("footer", { className: "answer" }, turn, checks, field, attachments.list, el("div", { className: "row" }, status, el("span", { className: "buttons" }, shoot, send)));
  const card = el("article", { className: "thread", hidden: true }, head, list, foot);
  attachments.wire(field, foot);
  const showShoot = () => { shoot.hidden = !(pageShots || frameShots) || field.disabled; };

  /** Whether the field's send has something to send: words, or (for a reply) images alone. */
  const sendable = () => {
    if (!thread) return false;
    const moves = markerMoves(thread);
    const ok = moves.open && !attachments.uploading() && (!!field.value.trim() || (moves.send === "reply" && attachments.count() > 0));
    send.disabled = !ok;
    return ok;
  };
  field.addEventListener("input", () => void sendable());

  /** Screenshots the page answers, by request id. */
  const shots = new Map<string, (out: { image: string } | { error: string } | { cancelled: true }) => void>();
  /** The page's screenshot, or null when the founder cancelled it there. */
  const pageShot = () => new Promise<string | null>((resolve, reject) => {
    const requestId = `s-${crypto.randomUUID()}`;
    const timer = setTimeout(() => { shots.delete(requestId); reject(new Error("The page did not answer with a screenshot.")); }, 20_000);
    shots.set(requestId, (out) => {
      clearTimeout(timer); shots.delete(requestId);
      if ("image" in out) resolve(out.image); else if ("error" in out) reject(new Error(out.error)); else resolve(null);
    });
    if (host) window.parent.postMessage(shotRequest(requestId), host);
  });
  shoot.addEventListener("click", async () => {
    if (attachments.count() >= 8) return fail("At most 8 images at a time.");
    shoot.disabled = true;
    status.className = "status"; status.textContent = "Taking a screenshot…";
    try {
      if (pageShots) { const image = await pageShot(); if (image) await attachments.addDataUrl(image); }
      else await attachments.add([await captureScreen()]);
      if (status.textContent === "Taking a screenshot…") status.textContent = "";
    } catch (err) {
      // Cancelling the browser's prompt is no error worth showing.
      if ((err as Error).name === "NotAllowedError" || (err as Error).name === "AbortError") status.textContent = "";
      else fail((err as Error).message);
    } finally { shoot.disabled = false; field.focus(); }
  });
  const waiting = el("p", { className: "muted" }, framed ? "Waiting for the page to say which marker to open…" : "This view opens inside a page: its markers open it.");
  root.replaceChildren(waiting, card);

  /** The founder's own moves take the images attached in the view; a move the host page asks for carries none. */
  const act = async (action: CommentAction, own = true) => {
    if (own && attachments.uploading()) { fail("Wait for the images to finish uploading."); return false; }
    status.className = "status"; status.textContent = "Sending…";
    try {
      const out = await actOn(action, host, own ? attachments.ids() : []);
      if (own) attachments.clear();
      post({ type: "office-comment:result", version: EMBED_VERSION, requestId: action.requestId, action: action.type, ok: true, comments: out.map(commentEvent) });
      status.textContent = "";
      await load(action.id);
      return true;
    } catch (err) {
      status.className = "status error"; status.textContent = (err as Error).message;
      return false;
    }
  };

  /** A comment that was not delivered goes to its team again. The view shows only comments of the host's origin (load). */
  const tryAgain = async (id: string, button: HTMLButtonElement) => {
    button.disabled = true;
    status.className = "status"; status.textContent = "Sending…";
    try { await api(`/api/page-comments/${id}/retry`, { method: "POST", body: {} }); status.textContent = ""; }
    catch (err) { fail((err as Error).message); button.disabled = false; }
    await load(id).catch(() => {});
  };

  /** Enter sends what is written (markerMoves): the answer to an open question without options, else a reply. Shift+Enter is a new line. */
  const sendField = async () => {
    const text = field.value.trim();
    if (!thread) return;
    const answering = markerMoves(thread).send === "answer";
    if (!text) {
      if (answering && attachments.count()) fail("Say the answer in words too.");
      if (answering || !attachments.count()) return;
    }
    if (await act(answering ? { type: "answer", requestId: null, id: thread.id, text } : { type: "reply", requestId: null, id: thread.id, text })) field.value = "";
    field.focus();
  };
  field.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void sendField(); } });
  send.addEventListener("click", () => void sendField());

  const media = (line: MarkerLine) => {
    const items = [
      ...(line.card?.media ?? []).map((m) => m.type === "video"
        ? el("figure", {}, el("video", { src: mediaUrl(m), controls: true, muted: true, playsInline: true, preload: "metadata", loop: true }), m.caption ? el("figcaption", {}, m.caption) : null)
        : el("figure", {}, el("a", { href: mediaUrl(m), target: "_blank", rel: "noreferrer" }, el("img", { src: mediaUrl(m), alt: m.caption ?? "Attached image" })), m.caption ? el("figcaption", {}, m.caption) : null)),
      ...line.images.map((id) => el("figure", {}, el("a", { href: `/uploads/${id}`, target: "_blank", rel: "noreferrer" }, el("img", { src: `/uploads/${id}`, alt: "Attached image" })))),
    ];
    return items.length ? el("div", { className: `media${items.length === 1 ? " one" : ""}` }, ...items) : null;
  };

  const options = (line: MarkerLine, chosen: string | null) => {
    const c = line.card;
    if (!c?.options.length) return null;
    return el("ol", { className: "options" }, ...c.options.map((o) => {
      const rec = c.recommend === o.id;
      const body = el("span", { className: "option-body" }, el("b", {}, o.label), rec ? el("span", { className: "rec" }, "recommended") : null, o.consequence ? el("span", { className: "consequence" }, o.consequence) : null);
      if (!line.choosable) return el("li", { className: `option${chosen === o.id ? " chosen" : ""}` }, body);
      const pick = el("button", { type: "button", className: `option${rec ? " recommended" : ""}` }, body);
      pick.setAttribute("aria-label", `Choose ${o.label}`);
      pick.addEventListener("click", () => { void act({ type: "choose", requestId: null, id: thread!.id, option: o.id, question: line.n, ...(field.value.trim() ? { note: field.value.trim() } : {}) }).then((ok) => { if (ok) field.value = ""; }); });
      return el("li", {}, pick);
    }));
  };

  const render = (t: PageCommentThread) => {
    const lines = markerLines(t.entries, t.choices?.n ?? null);
    // Where on the page, briefly: its title and the element (the full context is in the office).
    const where = [t.page.title ? `On "${t.page.title}"` : null, t.page.selector ? `at ${t.page.selector}` : null].filter((l): l is string => !!l);
    head.replaceChildren(el("div", { className: "chips" }, el("span", { className: `chip state-${t.state}` }, STATE_LABEL[t.state]), t.kind ? el("span", { className: "chip kind" }, t.kind) : null, el("span", { className: "team" }, t.teamName)));
    if (where.length) head.append(el("div", { className: "where" }, where.join(" · ")));
    list.replaceChildren(...lines.map((line) => {
      const c = line.card;
      return el("li", { className: `entry ${line.side === "you" ? "from-founder" : "from-team"}${c ? ` card card-${c.type}` : ""}` },
        el("div", { className: "entry-head" }, el("span", { className: "who" }, line.head), line.facts.length ? ` · ${line.facts.join(" · ")}` : "", " · ", el("time", { dateTime: line.at }, clock(line.at))),
        c && showsBadge(c) ? el("div", { className: "badge" }, CARD_BADGE[c.type]) : null,
        c?.title ? el("h2", { className: "card-title" }, c.title) : null,
        line.text ? el("p", { className: "entry-text" }, line.text) : null,
        line.explain ? el("p", { className: "entry-text explain" }, line.explain) : null,
        media(line),
        options(line, chosenOption(t.entries, line.n)),
        line.url ? el("a", { className: "open", href: line.url, target: "_top" }, "Open the fix") : null,
      );
    }));
    const who = markerTurn(t);
    turn.className = `turn ${who.who}`;
    turn.textContent = who.text;
    // The founder's check of a fix, or their OK on a decline or an answer, with the one field: the office offers the same.
    const moves = markerMoves(t);
    checks.replaceChildren();
    if (moves.retry) {
      // What is in the field stays there: trying again sends the comment as it is.
      const again = el("button", { type: "button", className: "primary" }, moves.retry);
      again.addEventListener("click", () => void tryAgain(t.id, again));
      checks.append(again);
    }
    send.classList.toggle("primary", !moves.retry);
    if (moves.ok) {
      const ok = el("button", { type: "button", className: "primary" }, moves.ok);
      // The OK takes what the field holds too: a note, and the images, of what was looked at.
      ok.addEventListener("click", () => void act({ type: "verify", requestId: null, id: t.id, verdict: "verified", ...(field.value.trim() ? { note: field.value.trim() } : {}) }).then((done) => { if (done) field.value = ""; }));
      checks.append(ok);
    }
    if (moves.back) {
      const { label, needs } = moves.back;
      const back = el("button", { type: "button" }, label);
      back.addEventListener("click", () => {
        if (!field.value.trim()) { status.className = "status error"; status.textContent = needs; field.focus(); return; }
        void act({ type: "verify", requestId: null, id: t.id, verdict: "still-wrong", note: field.value.trim() }).then((done) => { if (done) field.value = ""; });
      });
      checks.append(back);
    }
    field.disabled = !moves.open;
    send.textContent = moves.sendLabel;
    sendable();
    showShoot();
    field.placeholder = moves.placeholder;
    waiting.hidden = true;
    card.hidden = false;
    card.dataset.state = t.state;
    // Once per real open: not on the redraws a new entry or the founder's own move causes, and never while hidden.
    if (visible && announced !== t.id) {
      announced = t.id; post({ type: "office-comment:opened", version: EMBED_VERSION, id: t.id, state: t.state });
      // Comment timing: the founder opened a fixed comment's marker (the office keeps the first, once its fix is on dev).
      if (t.status === "fixed" && founderViewing()) void api(`/api/page-comments/${t.id}/seen`, { method: "POST", body: {} }).catch(() => { /* timing only */ });
    }
    requestAnimationFrame(() => { list.lastElementChild?.scrollIntoView({ block: "nearest" }); });
  };

  const load = async (id: string) => {
    const t = await api<PageCommentThread>(`/api/page-comments/${id}`);
    if (!host || t.origin !== host) throw new Error(`comment ${id} was not made on this page's origin`);
    // Images attached on one comment never go with another.
    if (shown.id && shown.id !== id) attachments.clear();
    thread = t;
    shown = { id, entries: t.entryCount, updatedAt: t.updatedAt };
    render(t);
  };

  /**
   * Follows the shown comment on the host origin's stream, the one the page's widget relays (sharedStream.ts: one
   * connection for the page's frames and tabs); a new entry or change refetches it, and so does a stream that (re)opened,
   * which may have missed one.
   */
  const follow = (id: string) => {
    stopFollowing?.();
    stopFollowing = sharedStream(originStreamUrl(host!), {
      event: (data) => {
        const ev = JSON.parse(data) as PageCommentEvent;
        if (ev.id !== shown.id || (ev.entryCount === shown.entries && ev.updatedAt === shown.updatedAt)) return;
        void load(ev.id).catch(() => {});
      },
      open: () => { if (shown.id === id) void load(id).catch(() => {}); },
    });
  };

  window.addEventListener("message", (event) => {
    if (!framed || event.source !== window.parent) return;
    const shot = acceptBridgeMessage(event.origin, event.data, origins);
    if (shot) {
      // Only from the host this view already has: whether 📷 asks the page, the page's answers, and its closing the panel.
      if (!host || host !== event.origin) return;
      if (shot.type === "hide") {
        // Hidden, it follows nothing: no refetches, no events. Shown again, it loads the comment afresh and says opened.
        visible = false; announced = null;
        stopFollowing?.(); stopFollowing = null;
        return;
      }
      if (shot.type === "capture") { pageShots = shot.available; showShoot(); }
      else shots.get(shot.requestId)?.("image" in shot ? { image: shot.image } : "error" in shot ? { error: shot.error } : { cancelled: true });
      return;
    }
    const accepted = acceptEmbedMessage(event.origin, event.data, origins);
    if (!accepted) return;
    if (host && host !== event.origin) return;
    host = event.origin;
    if (accepted.type === "theme") return applyTheme(accepted.tokens);
    if (accepted.type === "show") {
      // The page sends show again with its theme while the panel stays open: the same comment, still shown, is no new open.
      if (visible && shown.id === accepted.id && stopFollowing) return;
      visible = true;
      announced = null;
      void load(accepted.id).then(() => follow(accepted.id), (err: Error) => {
        card.hidden = true; waiting.hidden = false;
        waiting.className = "status error"; waiting.textContent = err.message;
      });
      return;
    }
    if (accepted.type === "reply" || accepted.type === "choose" || accepted.type === "verify" || accepted.type === "answer") void act(accepted, false);
  });

  new ResizeObserver(() => post({ type: "office-comment:resize", version: EMBED_VERSION, height: Math.ceil(document.documentElement.scrollHeight) })).observe(document.body);
  post({ type: "office-comment:ready", version: EMBED_VERSION });
}

const root = document.getElementById("thread")!;
threadView(root).catch((err: Error) => root.replaceChildren(el("p", { className: "status error" }, `The office could not be reached: ${err.message}`)));
