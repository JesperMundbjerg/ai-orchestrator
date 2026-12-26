// The small window that stays on top of everything, so the founder sees that something waits for them wherever they are
// (DESIGN "The small window"). On the founder's Mac it is the office's own (server/mini-window/), and this holds its switch;
// elsewhere it is Chrome's Document Picture-in-Picture: a portal out of the office page, which shows the state the page
// already holds and closes with it. Chrome opens that one only on a click, and after a reload the page offers it again.

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { miniHash, type MiniTarget, type MiniWindowState } from "../../shared/miniwindow.ts";
import { api } from "../api.ts";
import { MiniLive } from "./MiniLive.tsx";
import type { Waiting } from "./model.ts";

interface PictureInPicture { requestWindow(options: { width: number; height: number }): Promise<Window> }
const pictureInPicture = (): PictureInPicture | null =>
  (typeof window === "undefined" ? null : (window as Window & { documentPictureInPicture?: PictureInPicture }).documentPictureInPicture ?? null);

const SIZE = { width: 300, height: 110 };
/** In this tab, while the window is open: found at a page load, the reload closed it. */
const OPEN_KEY = "mini-window.open";
const remembered = () => { try { return sessionStorage.getItem(OPEN_KEY) !== null; } catch { return false; } };
const remember = (open: boolean) => { try { if (open) sessionStorage.setItem(OPEN_KEY, "1"); else sessionStorage.removeItem(OPEN_KEY); } catch { /* no storage: no offer after a reload */ } };

export interface MiniWindow {
  /** There is one to turn on here; false until the office has said whether it has its own. */
  supported: boolean;
  /** The office's own; null where it has none. */
  own: MiniWindowState | null;
  pip: Window | null;
  /** The page was reloaded while the window was open. */
  offer: boolean;
  error: string | null;
  toggle: () => void;
  dismiss: () => void;
}

export function useMiniWindow(tick: number): MiniWindow {
  // undefined until the office has answered.
  const [own, setOwn] = useState<MiniWindowState | null | undefined>(undefined);
  const heard = (s: MiniWindowState) => setOwn(s.offered ? s : null);
  useEffect(() => {
    let live = true;
    api.miniWindow().then((s) => live && heard(s), () => live && setOwn((was) => was ?? null));
    return () => { live = false; };
  }, [tick]);
  const turn = (on: boolean) => {
    setError(null);
    api.setMiniWindow(on).then(heard, (e: Error) => setError(e.message));
  };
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
    supported: !!own || (own === null && !!pictureInPicture()), own: own ?? null, pip, offer: offer && own === null, error: error ?? own?.problem ?? null,
    toggle: () => { if (own) turn(!own.on || own.state === "failed"); else if (pip) pip.close(); else void open(); },
    dismiss: () => { if (own?.problem) turn(false); remember(false); setOffer(false); setError(null); },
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
    <button type="button" className="ghost small mini-button" aria-pressed={mini.own ? mini.own.on : !!mini.pip} onClick={mini.toggle}
      title={mini.own ? (mini.own.on ? "On: it shows whenever you leave this page. Press to turn it off" : "Shows what waits for you, on top of everything, whenever you leave this page") : mini.pip ? "Close the small window" : "Keep what waits for you in a small window on top of everything"}>
      Small window
    </button>
  );
}

/** Holds the window for the whole page, so it stays open from the inbox to the office and back. */
export function MiniOffice({ mini, waiting, failed, onEnter, canTake, children }: {
  mini: MiniWindow; waiting: Waiting | null; failed: boolean; children: ReactNode; onEnter: (target: MiniTarget) => void;
  /** False when opening it here would lose words the founder is writing: it then opens in a tab of its own. */
  canTake: (target: MiniTarget) => boolean;
}) {
  // The click was in the small window, which lets this page come to the front.
  const enter = (target: MiniTarget) => {
    if (!canTake(target)) { mini.pip?.open(`${location.origin}/${miniHash(target)}`, "_blank"); return; }
    window.focus();
    onEnter(target);
  };
  return (
    <Mini value={mini}>
      {children}
      {mini.pip ? createPortal(
        <MiniLive waiting={waiting} failed={failed} onEnter={enter} />,
        mini.pip.document.body,
      ) : mini.offer || mini.error ? (
        <div className="mini-offer" role={mini.error ? "alert" : "status"}>
          <p>{mini.error ? mini.own ? `${mini.error}.` : `The small window did not open: ${mini.error}` : "The small window closed when this page reloaded."}</p>
          <button type="button" className="primary small" onClick={mini.toggle}>{mini.error ? "Try again" : "Open it again"}</button>
          <button type="button" className="ghost small" onClick={mini.dismiss}>{mini.own ? "Turn it off" : "Not now"}</button>
        </div>
      ) : null}
    </Mini>
  );
}
