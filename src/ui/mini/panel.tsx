// The page in the office's own small window (server/mini-window/panel.swift): what the small window shows, read from the
// office itself, with nothing around it. It changes nothing in the office: a click is said to the window's program.

import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { TODO, useComments } from "../components/useComments.ts";
import { useChangeSignal, useInboxState, usePermissions } from "../hooks.ts";
import { MiniLive } from "./MiniLive.tsx";
import { waitingOnFounder } from "./model.ts";
// As a file of its own: shared with the office's bundle it would load before the office's other styles instead of after.
import styles from "../styles.css?url";

interface Program { webkit?: { messageHandlers?: { office?: { postMessage(said: Record<string, string>): void } } } }
const say = (said: Record<string, string>) => (window as Window & Program).webkit?.messageHandlers?.office?.postMessage(said);

function Panel() {
  const tick = useChangeSignal().inbox;
  const { state, error } = useInboxState(tick);
  const permissions = usePermissions(tick);
  const comments = useComments(TODO);
  const waiting = useMemo(() => waitingOnFounder(state, permissions, comments.comments), [state, permissions, comments.comments]);
  const failed = !!error || comments.failed;
  const [over, setOver] = useState(false);
  const known = !!waiting || failed;
  useEffect(() => { if (known) say({ say: "ready" }); }, [known]);
  // The window tells of the pointer: a page in a window without the keyboard is not told of it.
  useEffect(() => {
    const on = () => setOver(true), off = () => setOver(false);
    addEventListener("mini-over", on);
    addEventListener("mini-out", off);
    addEventListener("mini-looked", off);
    return () => { removeEventListener("mini-over", on); removeEventListener("mini-out", off); removeEventListener("mini-looked", off); };
  }, []);
  return (
    <>
      <MiniLive waiting={waiting} failed={failed} onEnter={({ kind, id }) => say({ say: "open", kind, id })} />
      <button type="button" className={`mini-off${over ? " over" : ""}`} aria-label="Turn the small window off" title="Turn off" onClick={() => say({ say: "off" })}>✕</button>
    </>
  );
}

const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: styles });
link.onload = link.onerror = () => createRoot(document.getElementById("root")!).render(<Panel />);
document.head.append(link);
