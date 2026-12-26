import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.ts";
import { ItemDetailView } from "./components/ItemDetail.tsx";
import { CrewGuide } from "./components/CrewGuide.tsx";
import { DecisionSheet } from "./components/DecisionSheet.tsx";
import { MachineWarning } from "./components/MachineWarning.tsx";
import { Queue } from "./components/Queue.tsx";
import { CommentsDeskContext, useCommentsDesk } from "./components/CommentsQueue.tsx";
import { AutoApproveToggle } from "./components/AutoApproveToggle.tsx";
import { ReleaseButton } from "./components/ReleaseButton.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { TaskBoard } from "./components/TaskBoard.tsx";
import { TeamBoard } from "./components/TeamBoard.tsx";
import { Settings } from "./components/Settings.tsx";
import { ConversationView } from "./components/ConversationView.tsx";
import { PermissionCard } from "./components/PermissionCard.tsx";
import type { Ticks } from "./changes.ts";
import { useChangeSignal, useInboxState, useItemDetail, usePermissions, useRoute, type Route } from "./hooks.ts";
import { MiniButton, MiniOffice, useMiniWindow } from "./mini/MiniOffice.tsx";
import { waitingOnFounder } from "./mini/model.ts";
import { takesNow, watchUnsent } from "./mini/unsent.ts";
import { useMiniTab } from "./mini/useMiniTab.ts";
import type { MiniTarget } from "../shared/miniwindow.ts";
import type { InboxState, PermissionItem } from "../shared/types.ts";
import { waitingPermissions } from "./permissions.ts";
import { forgetCaughtUp, needsYou, nextAfterResponse, nextNeeding, notePutAway, type Filter, type PutAway } from "./queue.ts";

// The 3D office is loaded only when opened, so the inbox stays light.
const WorldView = lazy(() => import("./world/WorldView.tsx").then((m) => ({ default: m.WorldView })));

/** What the whole page shares, whichever view is open: its state, the comments queue and the small window. */
export function App() {
  const ticks = useChangeSignal();
  const { state, error } = useInboxState(ticks.inbox);
  const [route, navigate] = useRoute();
  // What the office's own sessions ask before a tool call: first in Needs you, for an agent waits on each.
  const permissions = usePermissions(ticks.inbox);
  const mini = useMiniWindow(ticks.mini);
  const desk = useCommentsDesk(route.view === "world" || !!mini.pip);
  const waiting = useMemo(() => (mini.pip ? waitingOnFounder(state, permissions, desk.todo.comments) : null), [mini.pip, state, permissions, desk.todo.comments]);
  // A click in the small window leads into the 3D office, whatever view this page is in: a card or a permission request
  // opens there once the office is drawn (WorldView), a page comment in the comments queue over it.
  const inOffice = route.view === "world";
  const enter = ({ kind, id }: MiniTarget) => navigate({
    view: "world", projectId: null, itemId: kind === "item" ? id : null, permissionId: kind === "permission" ? id : null, commentId: kind === "comment" ? id : null,
  });
  useEffect(watchUnsent, []);
  useMiniTab(!!mini.own?.on, ticks.mini, inOffice, enter);
  useEffect(() => {
    if (!inOffice) return;
    if (route.commentId) { desk.open(route.commentId); navigate({ commentId: null }, true); }
    // The queue would cover what is to open.
    else if (route.itemId || route.permissionId) desk.close();
  }, [inOffice, route.commentId, route.itemId, route.permissionId]);
  return (
    <CommentsDeskContext value={desk}>
      <MiniOffice mini={mini} waiting={waiting} failed={!!error || desk.todo.failed}
        onEnter={enter} canTake={({ kind }) => takesNow(inOffice).includes(kind)}>
        <Views ticks={ticks} state={state} error={error} route={route} navigate={navigate} permissions={permissions} />
        {desk.dialog}
      </MiniOffice>
    </CommentsDeskContext>
  );
}

function Views({ ticks, state, error, route, navigate, permissions }: {
  ticks: Ticks; state: InboxState | null; error: string | null; route: Route; navigate: (next: Partial<Route>, instead?: boolean) => void; permissions: PermissionItem[];
}) {
  // Most views show inbox data; the office and the machine warning have channels of their own.
  const tick = ticks.inbox;
  const [filter, setFilter] = useState<Filter>("all");
  const detail = useItemDetail(route.itemId, tick);
  const asking = waitingPermissions(permissions);
  const openPermission = route.permissionId ? permissions.find((p) => p.id === route.permissionId) ?? null : null;
  const queue = useMemo(() => (state ? needsYou(state, filter, route.projectId) : []), [state, filter, route.projectId]);
  // What you just answered, snoozed or sent back: "next" passes it by until the state shows the change (queue.ts).
  const putAway = useRef<PutAway>(new Map()).current;
  if (state) forgetCaughtUp(putAway, state);

  const selectedItem = state?.items.find((item) => item.id === route.itemId);
  const decisionSheet = route.view === "needs" && !route.permissionId && (selectedItem?.type === "decide" || (!route.itemId && (filter === "all" || filter === "decide")));

  const openNext = () => {
    const id = nextNeeding(queue, route.itemId, putAway);
    if (id) navigate({ view: "needs", itemId: id });
  };

  // After answering a permission request: the next one waiting, else the items.
  const afterPermission = (answered: string) => {
    const next = asking.find((p) => p.id !== answered);
    if (next) navigate({ view: "needs", permissionId: next.id });
    else navigate({ view: "needs", itemId: nextNeeding(queue, null, putAway) });
  };

  // After any response to the open item: on to the next one needing you, or the empty state.
  const afterResponse = () => {
    notePutAway(putAway, queue, route.itemId);
    navigate({ view: "needs", itemId: nextAfterResponse(queue, route.itemId, putAway) });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (route.view === "world" || route.view === "conversation" || route.view === "teams" || route.view === "crew" || route.view === "settings" || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      const currentId = (e.target as HTMLElement).closest<HTMLElement>("[data-decision-id]")?.dataset.decisionId ?? route.itemId;
      if (e.key === "n") {
        const id = nextNeeding(queue, currentId, putAway);
        if (id) navigate({ view: "needs", itemId: id });
      }
      // Back of queue: it keeps needing you, but the others come first. A refused request (the item moved on meanwhile) leaves the page to refresh itself.
      if (e.key === "b" && currentId && queue.length > 1 && queue.some((q) => q.item.id === currentId)) {
        void api.backOfQueue(currentId).then(() => {
          notePutAway(putAway, queue, currentId);
          navigate({ view: "needs", itemId: nextAfterResponse(queue, currentId, putAway) });
        }, () => {});
      }
      if ((e.key === "j" || e.key === "k") && queue.length) {
        const at = queue.findIndex((q) => q.item.id === currentId);
        const next = queue[Math.min(queue.length - 1, Math.max(0, at + (e.key === "j" ? 1 : -1)))];
        if (next) navigate({ view: "needs", itemId: next.item.id });
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  if (!state) {
    return <div className="empty-page">{error ? `The inbox service is not answering (${error}). Start it with npm start.` : "Loading…"}</div>;
  }

  if (route.view === "world") {
    return (
      <Suspense fallback={<div className="empty-page">Opening the office…</div>}>
        <WorldView state={state} ticks={ticks} opening={route.itemId ? { kind: "item", id: route.itemId } : route.permissionId ? { kind: "permission", id: route.permissionId } : null} onOpened={() => navigate({ itemId: null, permissionId: null }, true)}
          onLeave={() => navigate({ view: "needs", itemId: null })} onCrewGuide={() => navigate({ view: "crew", itemId: null })} onConversation={(agentId) => navigate({ view: "conversation", agentId })} />
        {/* Under the office's top bar, drawn here so the office itself need not know about the machine. */}
        <MachineWarning tick={ticks.machine} floating />
      </Suspense>
    );
  }

  return (
    <div className="inbox-shell">
      <header className="inbox-top"><strong>Review Inbox</strong><span className="spacer" /><MiniButton /><ReleaseButton tick={tick} /><AutoApproveToggle tick={tick} /></header>
    <div className={`app${decisionSheet || route.view === "conversation" ? " decisions-app" : ""}`}>
      <Sidebar state={state} asking={asking.length} route={route} navigate={navigate} />
      {route.view === "conversation" && route.agentId ? (
        <ConversationView key={route.agentId} agentId={route.agentId} ticks={ticks} permissions={permissions} onBack={() => (history.length > 1 ? history.back() : navigate({ view: "needs", itemId: null }))} />
      ) : decisionSheet ? (
        <DecisionSheet key={route.projectId ?? "all"} state={state} tick={tick} projectId={route.projectId} selectedId={route.itemId} asking={asking} onOpen={(itemId) => navigate({ itemId })} />
      ) : route.view === "needs" ? (
        <>
          <Queue
            state={state}
            entries={queue}
            asking={asking}
            filter={filter}
            onFilter={setFilter}
            selectedId={route.permissionId ?? route.itemId}
            projectId={route.projectId}
            onSelect={(itemId) => navigate({ itemId })}
            onSelectPermission={(permissionId) => navigate({ permissionId })}
            onNext={openNext}
          />
          <main className="detail">
            {route.permissionId ? (
              openPermission ? <PermissionCard key={openPermission.id} item={openPermission} onAnswered={(p) => afterPermission(p.id)} />
                : <div className="empty-detail"><p className="muted">This request is no longer waiting.</p></div>
            ) : detail ? (
              <ItemDetailView key={detail.item.id} detail={detail} onNext={queue.length > 1 ? openNext : null} onDone={afterResponse} />
            ) : (
              <div className="empty-detail">
                {queue.length ? (
                  <button className="primary" onClick={openNext}>Open the next item needing you <kbd>n</kbd></button>
                ) : (
                  <p>Nothing needs you right now. Agents keep working; new results will appear here.</p>
                )}
              </div>
            )}
          </main>
        </>
      ) : route.view === "settings" ? (
        <Settings tick={tick} />
      ) : route.view === "crew" ? (
        <CrewGuide tick={tick} onBack={() => navigate({ view: "teams", itemId: null })} />
      ) : route.view === "teams" ? (
        <TeamBoard state={state} tick={tick} machineTick={ticks.machine} onOffice={() => navigate({ view: "world", itemId: null })} onCrewGuide={() => navigate({ view: "crew", itemId: null })} />
      ) : (
        <TaskBoard state={state} parked={route.view === "parked"} projectId={route.projectId} onOpenItem={(itemId) => navigate({ view: "needs", itemId })} />
      )}
    </div>
    </div>
  );
}
