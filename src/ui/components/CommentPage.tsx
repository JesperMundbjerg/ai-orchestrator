import { useEffect, useRef, useState, type RefObject } from "react";
import { pageOriginAllowed } from "../../shared/pagecomments.ts";
import { ownAppPage } from "../../shared/pages.ts";
import type { PageCheck } from "../../shared/types.ts";
import { api } from "../api.ts";
import { OpenInTab, PageLoading, pageProblem, pageSandbox, SLOW_MS, UNCHECKED } from "./PageFallback.tsx";
import { pageMove } from "./queueOrder.ts";

/**
 * The framed page's script may not take the keyboard by itself, so the words being typed beside it stay where they are.
 * Chrome holds the page to it, except in the seconds after the founder clicked into the page (useKeyboardStays).
 */
const FRAME_ALLOW = "focus-without-user-activation 'none'";

type PolicyDocument = Document & { featurePolicy?: { features(): string[] } };
const focusPolicyHeld = () => !!(document as PolicyDocument).featurePolicy?.features().includes("focus-without-user-activation");

/** Within this of a key or click beside the page, or of the last return, a focus that jumps into the frame is the page's doing (ms). */
const JUST_ACTED_MS = 500;
/** How long after a click in the page its script may still take the focus in spite of the policy: about five seconds (ms). */
const CLICK_LASTS_MS = 6_000;

/**
 * Where the frame's focus policy does not hold, a page that takes the keyboard while the founder writes beside it gives it
 * back: when the focus jumps into the frame right after a key or a click outside it, it returns to where it was, for as
 * long as the page keeps taking it. That is always in a browser that does not know the policy, and in Chrome only just
 * after the founder came back from the page; at any other time a focus that reaches the page there is the founder's own.
 * So is Tab, or a click with the pointer seen over the frame. The pointer not being seen there says nothing: Chrome runs
 * another site's page on its own and may not tell this one. A doubtful case is the founder's, since a click in the page
 * that is undone would send words meant for it here. A key pressed between the jump and the return is lost to the page;
 * only the policy prevents that.
 */
function useKeyboardStays(frame: RefObject<HTMLIFrameElement | null>) {
  useEffect(() => {
    const policy = focusPolicyHeld();
    let held: HTMLElement | null = null;
    let typed = -Infinity;
    let acted = -Infinity;
    let tabbed = false;
    let over = false;
    let inPage = false;
    let cameBack = -Infinity;
    const onFocus = (e: FocusEvent) => {
      if (e.target === frame.current) return;
      held = e.target instanceof HTMLElement ? e.target : null;
      tabbed = false;
      if (inPage) { inPage = false; cameBack = performance.now(); }
    };
    const onKey = (e: KeyboardEvent) => { tabbed = e.key === "Tab"; typed = acted = performance.now(); };
    const onPress = () => { acted = performance.now(); };
    const onOver = (e: PointerEvent) => { over = e.target === frame.current; };
    const onBlur = () => setTimeout(() => {
      if (!frame.current || document.activeElement !== frame.current) return;
      const now = performance.now();
      const founders = tabbed || (policy && now - cameBack > CLICK_LASTS_MS) || (over && now - typed > JUST_ACTED_MS) || now - acted > JUST_ACTED_MS;
      if (founders || !held?.isConnected) { held = null; inPage = true; return; }
      acted = now;
      held.focus({ preventScroll: true });
    });
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("pointerover", onOver, true);
    addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("pointerover", onOver, true);
      removeEventListener("blur", onBlur);
    };
  }, [frame]);
}

/** What a check found that keeps the page out of the frame. One that ends on a redirect stopped before an address the office does not show. */
function commentPageProblem(check: PageCheck): string | null {
  if (check.own) return "This is the office's own page. It cannot be shown inside itself.";
  if (check.framable === false && check.status && check.status >= 300 && check.status < 400) return "This page sends you on to an address the office takes no comments from.";
  return pageProblem(check);
}

/**
 * The page a comment is on, live, in the queue's one frame. The frame is kept from comment to comment: the same address
 * leaves the page as it is, another #part of it moves within the page, another page loads in the same frame (pageMove).
 * A page is checked before it loads, as an item's pages are, so one that is down or refuses to be framed says so. Only
 * pages of the origins the founder allows page comments from are shown (`origins`, null while they load); any other
 * address, and the office itself, is offered as a link.
 */
export function CommentPage({ id, url, name, origins, hidden }: { id: string; url: string | null; name: string; origins: readonly string[] | null; hidden: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  /** The address the frame was last sent to. */
  const at = useRef<string | null>(null);
  /** The newest check asked for; an older one's answer no longer counts. */
  const asked = useRef(0);
  const [mounted, setMounted] = useState<{ src: string; n: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  useKeyboardStays(frame);

  const own = !!url && ownAppPage(url, location.origin);
  const allowed = !!url && !!origins && pageOriginAllowed(new URL(url).origin, origins);
  const show = url && allowed && !own ? url : null;

  const mount = (src: string) => { at.current = src; setMounted((m) => ({ src, n: (m?.n ?? 0) + 1 })); };
  const load = (src: string, go: () => void) => {
    const n = ++asked.current;
    setProblem(null);
    setChecking(true);
    // If the check itself fails, the frame is tried anyway.
    void api.checkCommentPage(id).catch(() => UNCHECKED).then((check) => {
      if (n !== asked.current) return;
      setChecking(false);
      const found = commentPageProblem(check);
      setProblem(found);
      if (found) { at.current = null; setMounted(null); return; }
      setLoaded(false);
      at.current = src;
      go();
    });
  };
  useEffect(() => {
    const move = show ? pageMove(at.current, show) : null;
    if (show && (move!.kind === "frame" || !frame.current)) return load(show, () => mount(show));
    if (show && move!.kind === "page") {
      // Replaced, not added: the browser's Back stays the office's.
      return load(show, () => (frame.current?.contentWindow ? frame.current.contentWindow.location.replace(move!.url) : mount(show)));
    }
    // Nothing to load, so a check still under way is for a page no longer wanted.
    asked.current++;
    setChecking(false);
    setProblem(null);
    if (!show) { at.current = null; setMounted(null); return; }
    if (move!.kind === "part") { at.current = show; frame.current!.contentWindow?.location.replace(move!.url); }
  }, [show]);
  useEffect(() => () => { asked.current++; }, []);
  const waiting = !!show && !problem && (checking || !loaded);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [waiting, show]);

  const open = url ? <OpenInTab url={url} /> : null;
  return (
    <section className="cq-page" aria-label="The page" hidden={hidden}>
      <div className="walk-bar">
        <div className="walk-title"><strong>{name}</strong></div>
        {show ? <button type="button" className="ghost small" onClick={() => load(show, () => mount(show))} title="Load the page again, at the comment's place">Reload</button> : null}
        {open ? <span className="walk-open">{open}</span> : null}
      </div>
      {!url ? <p className="walk-fallback">This comment came without a page address.</p>
        : own ? <p className="walk-fallback">This is the office's own page. It cannot be shown inside itself. {open}</p>
        : origins && !allowed ? <p className="walk-fallback">The office shows only pages it takes comments from, and {new URL(url).origin} is not one of them. {open}</p>
        : problem ? <p className="walk-fallback">{problem} {open}</p>
        : (
          <div className="cq-stage">
            {!show || waiting ? <PageLoading slow={slow} open={open} /> : null}
            {mounted ? (
              <iframe
                key={mounted.n}
                ref={frame}
                className="frame cq-frame"
                src={mounted.src}
                title={name}
                allow={FRAME_ALLOW}
                sandbox={pageSandbox(mounted.src)}
                onLoad={() => setLoaded(true)}
              />
            ) : null}
          </div>
        )}
    </section>
  );
}
