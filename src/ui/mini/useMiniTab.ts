// Tells the office whether the founder is in this tab, while its own small window is on, and opens here what was clicked
// there when the office hands it to this tab (server/mini-window/tabs.ts). Focus is asked for, not followed by its events:
// one inside a framed page is this page's too, and leaving the browser from there sends this page none.

import { useEffect, useRef } from "react";
import type { MiniTarget } from "../../shared/miniwindow.ts";
import { api } from "../api.ts";
import { takesNow } from "./unsent.ts";

const LOOK_MS = 400;
/** Well within the office's own patience (VIEWING_MS). */
const AGAIN_MS = 4_000;

export function useMiniTab(on: boolean, tick: number, inOffice: boolean, enter: (target: MiniTarget) => void): void {
  const latest = useRef({ inOffice, enter });
  latest.current = { inOffice, enter };
  const ask = useRef<() => void>(() => {});
  useEffect(() => {
    // A browser under automation is nobody's: it neither hides the founder's window nor opens their cards.
    if (!on || navigator.webdriver) return;
    const tab = crypto.randomUUID();
    let sent = "", at = 0, sending = false, again = false, live = true;
    const seen = () => ({ visible: document.visibilityState === "visible", viewing: document.visibilityState === "visible" && document.hasFocus() });
    // One at a time, each with how it is then, so an older report never lands after a newer one.
    const report = () => {
      if (sending) { again = true; return; }
      const now = seen();
      sending = true;
      sent = JSON.stringify(now);
      at = Date.now();
      api.miniTab({ tab, ...now, takes: takesNow(latest.current.inOffice), gone: false })
        .then(({ open }) => { if (open && live) latest.current.enter(open); }, () => { sent = ""; })
        .finally(() => { sending = false; if (again && live) { again = false; report(); } });
    };
    const look = () => { const now = seen(); if (JSON.stringify(now) !== sent || (now.viewing && Date.now() - at >= AGAIN_MS)) report(); };
    const gone = () => void api.miniTab({ tab, visible: false, viewing: false, takes: [], gone: true }, true).catch(() => {});
    // The tab the founder is in goes first, then any other that can be seen.
    ask.current = () => { const now = seen(); if (now.visible) setTimeout(() => live && report(), now.viewing ? 0 : 150); };
    report();
    const timer = setInterval(look, LOOK_MS);
    document.addEventListener("visibilitychange", report);
    addEventListener("focus", look);
    addEventListener("blur", look);
    addEventListener("pagehide", gone);
    addEventListener("pageshow", look);
    return () => {
      live = false;
      ask.current = () => {};
      clearInterval(timer);
      document.removeEventListener("visibilitychange", report);
      removeEventListener("focus", look);
      removeEventListener("blur", look);
      removeEventListener("pagehide", gone);
      removeEventListener("pageshow", look);
      gone();
    };
  }, [on]);
  useEffect(() => ask.current(), [tick]);
}
