import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import type { Rect } from "./building.ts";
import { usePace } from "./Pace.tsx";

// The landscape past the office is its own chunk, so the office opens without waiting for it.
const Wilds = lazy(() => import("./wilds/Wilds.tsx").then((m) => ({ default: m.Wilds })));

/** After this long open, the landscape loads anyway, so it is there when you look out of the door. */
const SETTLED_MS = 1500;

/** The wilds, loaded the first time you are outside, or once the office has settled, whichever comes first. */
export function Outdoors({ office }: { office: Rect }) {
  const pace = usePace();
  const [wanted, setWanted] = useState(false);
  const asked = useRef(false);
  const want = () => {
    if (asked.current) return;
    asked.current = true;
    setWanted(true);
  };
  useFrame(() => {
    if (pace?.outdoors) want();
  });
  useEffect(() => {
    const timer = setTimeout(() => (typeof requestIdleCallback === "function" ? requestIdleCallback(want, { timeout: 1000 }) : want()), SETTLED_MS);
    return () => clearTimeout(timer);
  }, []);
  return wanted ? <Suspense fallback={null}><Wilds office={office} /></Suspense> : null;
}
