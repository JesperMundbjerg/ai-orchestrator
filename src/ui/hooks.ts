import { useCallback, useEffect, useState } from "react";
import type { InboxState, ItemDetail, PermissionItem } from "../shared/types.ts";
import { api } from "./api.ts";
import { advance, Coalescer, reasonOf, type Ticks } from "./changes.ts";
import { sharedStream } from "./embed/sharedStream.ts";

/**
 * Counters that bump when the service reports a change, one per channel, so each view refetches
 * only for reasons that touch what it shows. A burst is gathered into one bump per 100 ms.
 * The office's tabs share one /api/events connection (embed/sharedStream.ts, DESIGN "One stream per browser"), so a few
 * open tabs never leave the office's own reads waiting behind their streams; one tab alone holds its own, as before.
 */
export function useChangeSignal(): Ticks {
  const [ticks, setTicks] = useState<Ticks>({ inbox: 0, world: 0, machine: 0, conversation: 0, mini: 0 });
  useEffect(() => {
    const coalescer = new Coalescer((reasons) => setTicks((t) => advance(t, reasons)));
    const stop = sharedStream("/api/events", {
      type: "changed",
      event: (data) => coalescer.add(reasonOf(data)),
      // Catch up after a reconnect, or a hand-over between tabs: everything, at once.
      open: () => (coalescer.add(null), coalescer.now()),
    });
    return () => (stop(), coalescer.stop());
  }, []);
  return ticks;
}

export function useInboxState(tick: number): { state: InboxState | null; error: string | null } {
  const [state, setState] = useState<InboxState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.state().then(
      (s) => live && (setState(s), setError(null)),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [tick]);
  return { state, error };
}

export function useItemDetail(itemId: string | null, tick: number): ItemDetail | null {
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  useEffect(() => {
    if (!itemId) return setDetail(null);
    let live = true;
    api.detail(itemId).then((d) => live && setDetail(d), () => live && setDetail(null));
    return () => {
      live = false;
    };
  }, [itemId, tick]);
  return detail?.item.id === itemId ? detail : null;
}

/**
 * What the office's own sessions ask before a tool call (Needs you), read with the inbox. A service that runs no such
 * sessions answers none.
 */
export function usePermissions(tick: number): PermissionItem[] {
  const [permissions, setPermissions] = useState<PermissionItem[]>([]);
  useEffect(() => {
    let live = true;
    api.permissions().then((p) => live && setPermissions(p), () => live && setPermissions([]));
    return () => {
      live = false;
    };
  }, [tick]);
  return permissions;
}

const VIEWS = ["needs", "working", "parked", "teams", "crew", "world", "settings", "conversation"] as const;
export type View = (typeof VIEWS)[number];
export interface Route {
  view: View;
  itemId: string | null;
  projectId: string | null;
  /** A permission request open in Needs you, instead of an item. */
  permissionId: string | null;
  /** A page comment to open in the office's queue; taken out of the address once it is. */
  commentId: string | null;
  /** The agent whose conversation is open (view "conversation"). */
  agentId: string | null;
}

function parse(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const params = new URLSearchParams(query);
  const view = VIEWS.find((v) => v === path) ?? "needs";
  return { view, itemId: params.get("item"), projectId: params.get("project"), permissionId: params.get("permission"), commentId: params.get("comment"), agentId: params.get("agent") };
}

/** The address bar holds the view, the open item and the project filter, so a reload lands in place. */
export function useRoute(): [Route, (next: Partial<Route>, instead?: boolean) => void] {
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const onHash = () => setRoute(parse(location.hash));
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const navigate = useCallback((next: Partial<Route>, instead = false) => {
    const r = { ...parse(location.hash), commentId: null, ...next };
    // One thing is open at a time: opening an item closes a permission request, and the other way round.
    if (next.itemId !== undefined && next.permissionId === undefined) r.permissionId = null;
    if (next.permissionId && next.itemId === undefined) r.itemId = null;
    const params = new URLSearchParams();
    if (r.itemId) params.set("item", r.itemId);
    if (r.permissionId) params.set("permission", r.permissionId);
    if (r.commentId) params.set("comment", r.commentId);
    if (r.projectId) params.set("project", r.projectId);
    if (r.view === "conversation" && r.agentId) params.set("agent", r.agentId);
    const q = params.toString();
    const hash = `#/${r.view}${q ? `?${q}` : ""}`;
    if (!instead) location.hash = hash;
    // In place of the address it is at, so Back does not open the same thing again.
    else { history.replaceState(history.state, "", hash); setRoute(parse(hash)); }
  }, []);
  return [route, navigate];
}
