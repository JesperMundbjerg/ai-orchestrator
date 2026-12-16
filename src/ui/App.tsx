import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.ts";
import { ItemDetailView } from "./components/ItemDetail.tsx";
import { CrewGuide } from "./components/CrewGuide.tsx";
import { DecisionSheet } from "./components/DecisionSheet.tsx";
import { MachineWarning } from "./components/MachineWarning.tsx";
import { Queue } from "./components/Queue.tsx";
import { AutoApproveToggle } from "./components/AutoApproveToggle.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { TaskBoard } from "./components/TaskBoard.tsx";
import { TeamBoard } from "./components/TeamBoard.tsx";
import { Settings } from "./components/Settings.tsx";
import { useChangeSignal, useInboxState, useItemDetail, useRoute } from "./hooks.ts";
import { forgetCaughtUp, needsYou, nextAfterResponse, nextNeeding, notePutAway, type Filter, type PutAway } from "./queue.ts";

// The 3D office is loaded only when opened, so the inbox stays light.
const WorldView = lazy(() => import("./world/WorldView.tsx").then((m) => ({ default: m.WorldView })));

export function App() {
  const ticks = useChangeSignal();
  // Most views show inbox data; the office and the machine warning have channels of their own.
  const tick = ticks.inbox;
  const { state, error } = useInboxState(tick);
  const [route, navigate] = useRoute();
  const [filter, setFilter] = useState<Filter>("all");
  const detail = useItemDetail(route.itemId, tick);
  const queue = useMemo(() => (state ? needsYou(state, filter, route.projectId) : []), [state, filter, route.projectId]);
  // What you just answered, snoozed or sent back: "next" passes it by until the state shows the change (queue.ts).
  const putAway = useRef<PutAway>(new Map()).current;
  if (state) forgetCaughtUp(putAway, state);

  const selectedItem = state?.items.find((item) => item.id === route.itemId);
  const decisionSheet = route.view === "needs" && (selectedItem?.type === "decide" || (!route.itemId && (filter === "all" || filter === "decide")));

  const openNext = () => {
    const id = nextNeeding(queue, route.itemId, putAway);
    if (id) navigate({ view: "needs", itemId: id });
  };

  // After any response to the open item: on to the next one needing you, or the empty state.
  const afterResponse = () => {
    notePutAway(putAway, queue, route.itemId);
    navigate({ view: "needs", itemId: nextAfterResponse(queue, route.itemId, putAway) });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (route.view === "world" || route.view === "teams" || route.view === "crew" || route.view === "settings" || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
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
        <WorldView state={state} ticks={ticks} onLeave={() => navigate({ view: "needs", itemId: null })} onCrewGuide={() => navigate({ view: "crew", itemId: null })} />
        {/* Under the office's top bar, drawn here so the office itself need not know about the machine. */}
        <MachineWarning tick={ticks.machine} floating />
      </Suspense>
    );
  }

  return (
    <div className="inbox-shell">
      <header className="inbox-top"><strong>Review Inbox</strong><AutoApproveToggle tick={tick} /></header>
    <div className={`app${decisionSheet ? " decisions-app" : ""}`}>
      <Sidebar state={state} route={route} navigate={navigate} />
      {decisionSheet ? (
        <DecisionSheet key={route.projectId ?? "all"} state={state} tick={tick} projectId={route.projectId} selectedId={route.itemId} onOpen={(itemId) => navigate({ itemId })} />
      ) : route.view === "needs" ? (
        <>
          <Queue
            state={state}
            entries={queue}
            filter={filter}
            onFilter={setFilter}
            selectedId={route.itemId}
            projectId={route.projectId}
            onSelect={(itemId) => navigate({ itemId })}
            onNext={openNext}
          />
          <main className="detail">
            {detail ? (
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
