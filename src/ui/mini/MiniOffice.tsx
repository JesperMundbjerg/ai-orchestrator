// A small window that stays on top of everything, so the founder sees that something waits for them wherever they are
// (Chrome's Document Picture-in-Picture; DESIGN "The small window"). It is a portal out of the office page: it shows the
// state the page already holds, and closes with the page. Chrome opens it only on a click. After a reload the page offers it again.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MiniContent, type MiniActions } from "./MiniContent.tsx";
import { lookedAt, NO_ARRIVALS, noteArrivals, type Waiting } from "./model.ts";

interface PictureInPicture { requestWindow(options: { width: number; height: number }): Promise<Window> }
const pictureInPicture = (): PictureInPicture | null =>
  (typeof window === "undefined" ? null : (window as Window & { documentPictureInPicture?: PictureInPicture }).documentPictureInPicture ?? null);

const SIZE = { width: 300, height: 110 };
/** In this tab, while the window is open: found at a page load, the reload closed it. */
const OPEN_KEY = "mini-window.open";
const remembered = () => { try { return sessionStorage.getItem(OPEN_KEY) !== null; } catch { return false; } };
const remember = (open: boolean) => { try { if (open) sessionStorage.setItem(OPEN_KEY, "1"); else sessionStorage.removeItem(OPEN_KEY); } catch { /* no storage: no offer after a reload */ } };

export interface MiniWindow {
  supported: boolean;
  pip: Window | null;
  /** The page was reloaded while the window was open. */
  offer: boolean;
  error: string | null;
  toggle: () => void;
  dismiss: () => void;
}

export function useMiniWindow(): MiniWindow {
  const [pip, setPip] = useState<Window | null>(null);
  const [offer, setOffer] = useState(() => !!pictureInPicture() && remembered());
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<Window | null>(null);
  const open = async () => {
    setError(null);
    try {
      const win = await pictureInPicture()!.requestWindow(SIZE);
      latest.current = win;
      dress(win.document);
      win.addEventListener("pagehide", () => {
        setPip((now) => (now === win ? null : now));
        // On a reload this page is gone before the timer runs, so the next one still finds that the window was open.
        setTimeout(() => { if (latest.current === win) remember(false); }, 0);
      });
      remember(true);
      setOffer(false);
      setPip(win);
    } catch (e) { setError((e as Error).message); }
  };
  return {
    supported: !!pictureInPicture(), pip, offer, error,
    toggle: () => { if (pip) pip.close(); else void open(); },
    dismiss: () => { remember(false); setOffer(false); setError(null); },
  };
}

/** The office's own styles, so the window has its colours and type, light and dark. */
function dress(doc: Document) {
  doc.documentElement.lang = "en";
  doc.title = "Waiting for you";
  const style = doc.createElement("style");
  style.textContent = [...document.styleSheets].flatMap((sheet) => { try { return [...sheet.cssRules].map((r) => r.cssText); } catch { return []; } }).join("\n");
  doc.head.append(style);
}

const Mini = createContext<MiniWindow | null>(null);

/** The way in, in the inbox's header and the office's top bar. Nothing where the browser has no such window. */
export function MiniButton() {
  const mini = useContext(Mini);
  if (!mini?.supported) return null;
  return (
    <button type="button" className="ghost small mini-button" aria-pressed={!!mini.pip} onClick={mini.toggle}
      title={mini.pip ? "Close the small window" : "Keep what waits for you in a small window on top of everything"}>
      Small window
    </button>
  );
}

/** Holds the window for the whole page, so it stays open from the inbox to the office and back. */
export function MiniOffice({ mini, waiting, failed, onEntry, onCards, onComments, children }: Omit<MiniActions, "onLooked"> & {
  mini: MiniWindow; waiting: Waiting | null; failed: boolean; children: ReactNode;
}) {
  // The click was in the small window, which lets this page come to the front.
  const front = <A extends unknown[]>(then: (...args: A) => void) => (...args: A) => { window.focus(); then(...args); };
  return (
    <Mini value={mini}>
      {children}
      {mini.pip ? createPortal(
        <MiniLive waiting={waiting} failed={failed} onEntry={front(onEntry)} onCards={front(onCards)} onComments={front(onComments)} />,
        mini.pip.document.body,
      ) : mini.offer || mini.error ? (
        <div className="mini-offer" role={mini.error ? "alert" : "status"}>
          <p>{mini.error ? `The small window did not open: ${mini.error}` : "The small window closed when this page reloaded."}</p>
          <button type="button" className="primary small" onClick={mini.toggle}>{mini.error ? "Try again" : "Open it again"}</button>
          <button type="button" className="ghost small" onClick={mini.dismiss}>Not now</button>
        </div>
      ) : null}
    </Mini>
  );
}

/** The open window: what came since it opened, until the founder has looked, and the minutes passing. */
function MiniLive({ waiting, ...rest }: Omit<MiniActions, "onLooked"> & { waiting: Waiting | null; failed: boolean }) {
  const [arrivals, setArrivals] = useState(NO_ARRIVALS);
  const [now, setNow] = useState(Date.now);
  // By what waits, not by the object: the page draws again for much else.
  const keys = waiting?.entries.map((e) => e.key).join("|");
  useEffect(() => { setArrivals((was) => noteArrivals(was, waiting)); setNow(Date.now()); }, [keys]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    // Back in the office, everything is in front of the founder.
    const looked = () => setArrivals(lookedAt);
    addEventListener("focus", looked);
    addEventListener("pointerdown", looked);
    return () => { clearInterval(timer); removeEventListener("focus", looked); removeEventListener("pointerdown", looked); };
  }, []);
  const onLooked = useMemo(() => () => setArrivals(lookedAt), []);
  return <MiniContent waiting={waiting} fresh={arrivals.fresh} now={now} onLooked={onLooked} {...rest} />;
}
