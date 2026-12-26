import { useEffect, useMemo, useState } from "react";
import type { MiniTarget } from "../../shared/miniwindow.ts";
import { MiniContent } from "./MiniContent.tsx";
import { lookedAt, NO_ARRIVALS, noteArrivals, type Waiting } from "./model.ts";

/** The open window: what came since it opened, until the founder has looked, and the minutes passing. */
export function MiniLive({ waiting, ...rest }: { waiting: Waiting | null; failed: boolean; onEnter: (target: MiniTarget) => void }) {
  const [arrivals, setArrivals] = useState(NO_ARRIVALS);
  const [now, setNow] = useState(Date.now);
  // By what waits, not by the object: the page draws again for much else.
  const keys = waiting?.entries.map((e) => e.key).join("|");
  useEffect(() => { setArrivals((was) => noteArrivals(was, waiting)); setNow(Date.now()); }, [keys]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    // Back in the office, everything is in front of the founder; the office's own window tells its page so.
    const looked = () => setArrivals(lookedAt);
    const told = ["focus", "pointerdown", "mini-out", "mini-looked"];
    for (const name of told) addEventListener(name, looked);
    return () => { clearInterval(timer); for (const name of told) removeEventListener(name, looked); };
  }, []);
  const onLooked = useMemo(() => () => setArrivals(lookedAt), []);
  return <MiniContent waiting={waiting} fresh={arrivals.fresh} now={now} onLooked={onLooked} {...rest} />;
}
