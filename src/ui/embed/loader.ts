// The tiny loader a page includes to get the page-comment widget:
//   <script src="http://localhost:4870/embed/loader.js" data-default-team="TEAM_ID" async></script>
// It adds a "Comment" button that opens the office's widget in an iframe and passes the page's
// context to it with postMessage. No imports: the build emits it as one plain script.
// data-button="none" leaves the button out, for a page that opens the office from its own controls (open, openThread).
// data-offset-top="96" (and data-offset-right) moves the conversation's panel clear of the page's own toolbar: a number
// of px or a length (px, rem, em, vh); openThread(id, {top, right}) does the same for one open. Default 16px each.
// `window.officeComment.open({ selector, selectedText, openUrl, meta, ... })` opens it with more context.
// The widget relays status changes of this page's comments: listen for "office-comment:status" on
// window (detail: the comment's event: id, status, text, kind, groupId, question, answer, openUrl, note,
// commit, verification, followsUp, followUps, meta…). `watch(ids)` narrows that to some ids.
// The page acts on its own comments with promises that settle on the widget's answer:
//   officeComment.edit(id, {text, kind, openUrl, meta}), .withdraw(id, note?), .answer(id, text),
//   .verify(id, "verified" | "still-wrong", note?), .sendGroup([{text, kind, page, openUrl, meta}], {teamId, clientId})
// Marker cards: .openThread(id) opens one comment's conversation as cards in a second panel (the office's /embed/thread),
// .closeThread() (the panel's ✕ does the same; either dispatches "office-comment:closed" {id, by: "button" | "page"} once,
// and the hidden view stops following its comment: "office-comment:opened" comes once per real open), .theme({bg, text, accent, …}) restyles both views and the button with the page's own tokens (theme({})
// restores the office's), and .reply(id, text) / .choose(id, option, note?, question?) act from the page's own UI
// (question: the event's choices.n, so a choice sent twice is a no-op). The page draws its own markers from the
// "office-comment:status" events (meta.pin, state, choices) and calls openThread when one is clicked.
// 📷 in the thread view: .onScreenshot(capture) lets the view ask the page for a screenshot of itself. `capture({panel})`
// returns (or resolves to) a PNG/JPEG/GIF/WebP data: URL, a Blob or a canvas, or null when the founder cancelled; `panel`
// is the conversation's panel, for a page that hides it while it shoots. The view attaches the shot to what the founder
// sends. .onScreenshot(null) withdraws it. Without one, the view's 📷 asks the browser for a screen, window or tab.

type Context = { url?: string; title?: string; selector?: string; anchor?: string; selectedText?: string; viewport?: string };
type Extra = { openUrl?: string; meta?: Record<string, unknown>; kind?: string };

(() => {
  const script = document.currentScript as HTMLScriptElement | null;
  if (!script?.src) return;
  const office = new URL(script.src).origin;
  const defaultTeamId = script.dataset.defaultTeam || undefined;
  const label = script.dataset.label || "Comment";
  const withButton = script.dataset.button !== "none";
  /** A panel offset: px as a number, or a px/rem/em/vh length; anything else is no offset (the default stays). */
  const length = (v: unknown): string | null => {
    if (typeof v === "number") return Number.isFinite(v) && v >= 0 && v < 10000 ? `${v}px` : null;
    const t = typeof v === "string" ? v.trim() : "";
    const m = /^(\d{1,4}(?:\.\d+)?)(px|rem|em|vh)?$/.exec(t);
    return m ? `${m[1]}${m[2] ?? "px"}` : null;
  };
  const offsetTop = length(script.dataset.offsetTop) ?? "16px";
  const offsetRight = length(script.dataset.offsetRight) ?? "16px";
  let frame: HTMLIFrameElement | null = null;
  let extra: Context = {};
  let fields: Extra = {};
  let watching: string[] | null = null;
  let screenshots: string[] = [];
  let ready = false;
  const waiting: Array<() => void> = [];
  let tokens: Record<string, string> | null = null;
  let threadFrame: HTMLIFrameElement | null = null;
  let threadReady = false;
  let threadId: string | null = null;
  const pending = new Map<string, { resolve: (comments: unknown[]) => void; reject: (err: Error) => void }>();
  type Shot = string | Blob | HTMLCanvasElement | null;
  type Capture = (context: { panel: HTMLElement }) => Shot | Promise<Shot>;
  let capture: Capture | null = null;

  const panel = document.createElement("div");
  panel.style.cssText = "position:fixed;right:16px;bottom:64px;width:min(360px,calc(100vw - 32px));height:420px;max-height:calc(100vh - 96px);z-index:2147483646;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.25);overflow:hidden;display:none;background:#f8faf2";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.setAttribute("aria-expanded", "false");
  button.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;font:600 14px system-ui,sans-serif;padding:9px 16px;border-radius:20px;border:0;background:#32613d;color:#fff;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25)";

  const context = (): Context => ({
    url: location.href,
    title: document.title,
    anchor: location.hash ? location.hash.slice(1) : undefined,
    selectedText: String(getSelection() ?? "") || undefined,
    viewport: `${innerWidth}x${innerHeight}`,
    ...extra,
  });
  const send = () => {
    if (tokens) frame?.contentWindow?.postMessage({ type: "office-comment:theme", version: 1, tokens }, office);
    frame?.contentWindow?.postMessage({ type: "office-comment:context", version: 1, page: context(), defaultTeamId, screenshots, ...fields }, office);
    frame?.contentWindow?.postMessage({ type: "office-comment:watch", version: 1, ...(watching ? { ids: watching } : {}) }, office);
  };

  // The thread panel: one comment's conversation as cards, opened on a marker the page draws.
  const threadPanel = document.createElement("div");
  threadPanel.style.cssText = "position:fixed;right:16px;top:16px;width:min(420px,calc(100vw - 32px));height:520px;max-height:calc(100vh - 96px);z-index:2147483646;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.3);overflow:hidden;display:none;background:#f8faf2";
  const closeThreadButton = document.createElement("button");
  closeThreadButton.type = "button";
  closeThreadButton.textContent = "×";
  closeThreadButton.setAttribute("aria-label", "Close the conversation");
  closeThreadButton.style.cssText = "position:absolute;top:6px;right:8px;z-index:1;border:0;background:transparent;font:600 20px system-ui,sans-serif;line-height:1;cursor:pointer;color:inherit;padding:4px 6px";
  threadPanel.append(closeThreadButton);
  /** Tells the thread view whether its 📷 asks this page (onScreenshot) or the browser. */
  const sendCapture = () => { if (threadReady) threadFrame?.contentWindow?.postMessage({ type: "office-comment:capture", version: 1, available: !!capture }, office); };
  const showThread = () => {
    if (!threadFrame?.contentWindow || !threadReady) return;
    if (tokens) threadFrame.contentWindow.postMessage({ type: "office-comment:theme", version: 1, tokens }, office);
    sendCapture();
    if (threadId) threadFrame.contentWindow.postMessage({ type: "office-comment:show", version: 1, id: threadId }, office);
  };
  /** Where the conversation's panel sits: below the page's own toolbar when it says so, never past the window's bottom. */
  const place = (top: string, right: string) => {
    threadPanel.style.top = top;
    threadPanel.style.right = right;
    threadPanel.style.maxHeight = `calc(100vh - ${top} - 16px)`;
    threadPanel.style.width = `min(420px, calc(100vw - ${right} - 16px))`;
  };
  const openThread = (id: string, where: { top?: unknown; right?: unknown } = {}) => {
    threadId = id;
    place(length(where?.top) ?? offsetTop, length(where?.right) ?? offsetRight);
    if (!threadFrame) {
      threadFrame = document.createElement("iframe");
      threadFrame.src = `${office}/embed/thread`;
      threadFrame.title = "Conversation with the team";
      // So the view's 📷 can ask the browser for a screen, window or tab when the page takes no screenshots itself.
      threadFrame.allow = "display-capture";
      threadFrame.style.cssText = "border:0;width:100%;height:100%";
      threadPanel.append(threadFrame);
    }
    showThread();
    threadPanel.style.display = "block";
  };
  /** The view's 📷: the page's own capture, sent back to the view (only to the office's origin) as a data: URL. */
  const screenshot = async (requestId: string) => {
    const answer = (out: { image: string } | { error: string } | { cancelled: true }) => threadFrame?.contentWindow?.postMessage({ type: "office-comment:screenshot", version: 1, requestId, ...out }, office);
    if (!/^[\w-]{1,100}$/.test(requestId)) return;
    if (!capture) return answer({ error: "This page takes no screenshots." });
    try {
      const shot = await capture({ panel: threadPanel });
      if (shot === null || shot === undefined) return answer({ cancelled: true });
      const image = typeof shot === "string" ? shot
        : shot instanceof HTMLCanvasElement ? shot.toDataURL("image/png")
        : await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(shot); });
      answer({ image });
    } catch (err) { answer({ error: `The page's screenshot failed: ${(err as Error)?.message ?? err}` }); }
  };
  const onScreenshot = (next: Capture | null) => { capture = typeof next === "function" ? next : null; sendCapture(); };
  /**
   * Closes the conversation's panel, once: the view is told to hide (it stops following its comment and posts nothing until
   * it is shown again), and the page hears "office-comment:closed" with the comment and who closed it.
   */
  const close_ = (by: "button" | "page") => {
    if (threadPanel.style.display !== "block") return;
    const id = threadId;
    threadPanel.style.display = "none";
    threadId = null;
    threadFrame?.contentWindow?.postMessage({ type: "office-comment:hide", version: 1 }, office);
    dispatchEvent(new CustomEvent("office-comment:closed", { detail: { type: "office-comment:closed", version: 1, id, by } }));
  };
  const closeThread = () => close_("page");
  closeThreadButton.addEventListener("click", () => close_("button"));
  /** The page's own look on the button, the panels and both views; the office drops any token it does not know. */
  const theme = (next: Record<string, string> = {}) => {
    // An empty theme is the office's own look again, so it is sent too.
    const t = tokens = { ...next };
    panel.style.background = threadPanel.style.background = t.bg ?? "#f8faf2";
    closeThreadButton.style.color = t.text ?? "#243322";
    button.style.background = t.accent ?? "#32613d";
    button.style.color = t.onAccent ?? "#fff";
    button.style.fontFamily = t.font ?? "system-ui, sans-serif";
    panel.style.borderRadius = threadPanel.style.borderRadius = t.radius ?? "12px";
    if (ready) send();
    showThread();
  };
  // The widget loads with the page (hidden), so status events reach it before anyone opens the panel.
  const ensureFrame = () => {
    if (frame) return;
    frame = document.createElement("iframe");
    frame.src = `${office}/embed/comment`;
    frame.title = "Comment to a team";
    frame.style.cssText = "border:0;width:100%;height:100%";
    panel.append(frame);
  };

  const open = (more: Context & Extra & { screenshots?: string[] } = {}) => {
    const { screenshots: shots, openUrl, meta, kind, ...rest } = more;
    extra = rest;
    // A preset kind (such as "plan" for a planning conversation) fills the widget's kind field.
    fields = { ...(openUrl ? { openUrl } : {}), ...(meta ? { meta } : {}), ...(kind ? { kind } : {}) };
    screenshots = shots ?? [];
    ensureFrame();
    send();
    panel.style.display = "block";
    button.setAttribute("aria-expanded", "true");
  };
  const close = () => { panel.style.display = "none"; button.setAttribute("aria-expanded", "false"); };

  addEventListener("message", (event) => {
    if (event.origin !== office) return;
    const data = event.data as { type?: string; height?: number } | null;
    if (threadFrame && event.source === threadFrame.contentWindow) {
      // The thread view: ready (then theme and which comment), its size, and what it opened. Its status events are the
      // composer frame's to relay, so the page hears each change once.
      if (data?.type === "office-comment:ready") { threadReady = true; showThread(); }
      else if (data?.type === "office-comment:screenshot-request") void screenshot(String((data as { requestId?: unknown }).requestId ?? ""));
      else if (data?.type === "office-comment:resize" && typeof data.height === "number") threadPanel.style.height = `${Math.min(Math.max(data.height + 8, 240), Math.round(innerHeight * 0.86))}px`;
      if (data?.type === "office-comment:opened" || data?.type === "office-comment:result") dispatchEvent(new CustomEvent(data.type, { detail: data }));
      return;
    }
    if (!frame || event.source !== frame.contentWindow) return;
    if (data?.type === "office-comment:ready") { ready = true; send(); waiting.splice(0).forEach((go) => go()); }
    else if (data?.type === "office-comment:result") {
      const r = data as unknown as { requestId?: string; ok: boolean; comments?: unknown[]; error?: string };
      const p = r.requestId ? pending.get(r.requestId) : undefined;
      if (p && r.requestId) { pending.delete(r.requestId); r.ok ? p.resolve(r.comments ?? []) : p.reject(new Error(r.error ?? "refused")); }
    }
    else if (data?.type === "office-comment:resize" && typeof data.height === "number") panel.style.height = `${Math.min(Math.max(data.height, 200), 640)}px`;
    if (data?.type) dispatchEvent(new CustomEvent(data.type, { detail: data }));
  });
  // A selection is lost on click, so it is taken while the button is pressed.
  let selected = "";
  button.addEventListener("pointerdown", () => { selected = String(getSelection() ?? ""); });
  button.addEventListener("click", () => (panel.style.display === "block" ? close() : open(selected ? { selectedText: selected } : {})));

  /** Asks the widget to act; settles with the comments' events, or the office's refusal. */
  const request = (type: string, body: Record<string, unknown>): Promise<unknown[]> => new Promise((resolve, reject) => {
    const requestId = `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    pending.set(requestId, { resolve, reject });
    const go = () => frame?.contentWindow?.postMessage({ type: `office-comment:${type}`, version: 1, requestId, ...body }, office);
    ensureFrame();
    if (ready) go(); else waiting.push(go);
  });
  const edit = (id: string, patch: Record<string, unknown>) => request("edit", { ...patch, id });
  const withdraw = (id: string, note?: string) => request("withdraw", { id, ...(note ? { note } : {}) });
  const answer = (id: string, text: string) => request("answer", { id, text });
  const verify = (id: string, verdict: "verified" | "still-wrong", note?: string) => request("verify", { id, verdict, ...(note ? { note } : {}) });
  const sendGroup = (comments: unknown[], opts: { teamId?: string; clientId?: string } = {}) => request("send-group", { comments, ...opts });
  const watch = (ids?: string[]) => { watching = ids?.length ? ids : null; ensureFrame(); send(); };
  const reply = (id: string, text: string) => request("reply", { id, text });
  const choose = (id: string, option: string, note?: string, question?: number) => request("choose", { id, option, ...(note ? { note } : {}), ...(question ? { question } : {}) });
  const mount = () => { document.body.append(panel, threadPanel, ...(withButton ? [button] : [])); ensureFrame(); };
  if (document.body) mount(); else addEventListener("DOMContentLoaded", mount);
  (window as unknown as { officeComment: unknown }).officeComment = { open, close, watch, edit, withdraw, answer, verify, sendGroup, reply, choose, openThread, closeThread, theme, onScreenshot };
})();
