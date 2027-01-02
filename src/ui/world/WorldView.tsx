import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Canvas } from "@react-three/fiber";
import { Color } from "three";
import type { InboxState, ItemType, UsageMeter, WorldAgent, WorldState, WorldTeam } from "../../shared/types.ts";
import type { Ticks } from "../changes.ts";
import { api } from "../api.ts";
import { AutoApproveToggle } from "../components/AutoApproveToggle.tsx";
import { ReleaseButton } from "../components/ReleaseButton.tsx";
import { CommentsQueueButton } from "../components/CommentsQueue.tsx";
import { MiniButton } from "../mini/MiniOffice.tsx";
import type { MiniTarget } from "../mini/target.ts";
import { useItemDetail, usePermissions } from "../hooks.ts";
import { waitingFor } from "../permissions.ts";
import { needsYou } from "../queue.ts";
import { SignInWarning } from "../components/SignInWarning.tsx";
import { officeLine } from "../talk/status.ts";
import { Avatar } from "./Avatar.tsx";
import { OfficePeople } from "./people/OfficePeople.tsx";
import { followingQuestions } from "./chat.ts";
import { crafters } from "./crafts.ts";
import { lookFor } from "./look.ts";
import { CALLER, queueOrder, SPAWN, CLEARING_VIEW, type Spot, type Vec2 } from "./spatial.ts";
import { callerIn, planBuilding, routeIn, type BuildingPlan } from "./building.ts";
import { openingTeam, teamView } from "./teamOpen.ts";
import { IDLE_MS, inPark, nextPastime, outForABreak, parkPlan, type Park } from "./park.ts";
import { BuildingOffice } from "./BuildingOffice.tsx";
import { GamePlayback, chooseGames, seatsInLounge, type Games } from "./games.ts";
import { GameContext, GamesScene } from "./Games.tsx";
import { chooseGym, GymPlayback, VISIT, visitAt, type Gym } from "./gym.ts";
import { GymContext, GymScene } from "./Gym.tsx";
import { choosePingPong, PingPlayback, pingTable, type PingPong } from "./pingpong.ts";
import { PingContext, PingScene } from "./PingPong.tsx";
import { partnerLone, placeRegulars } from "./regulars.ts";
import { RegularCard, RegularsScene, type RegularCardInfo } from "./Regulars.tsx";
import { readingNooks } from "./building.ts";
import { meetingPlan, reviewing, type Meetings } from "./meeting.ts";
import { CallerCard, CallerNote } from "./Caller.tsx";
import { Jars } from "./Jars.tsx";
import { AgentPanel, AnswerModal, TeamPanel, TeamsPanel } from "./Panels.tsx";
import { Helpers } from "./Helpers.tsx";
import { Pace, PaceContext } from "./Pace.tsx";
import { Pacer } from "./pace.ts";
import { Player, type FlyTarget } from "./Player.tsx";
import { Outdoors } from "./Outdoors.tsx";
import { OfficeEdge } from "./wilds/OfficeEdge.tsx";
import { AreasMenu } from "./AreasMenu.tsx";
import { Here } from "./minimap/Here.tsx";
import { MiniMap } from "./minimap/MiniMap.tsx";
import { AvatarMenu } from "./avatars/AvatarMenu.tsx";
import { avatarById, avatarChoice } from "./avatars/registry.ts";
import { areaById, type Area } from "./areas.ts";
import { skisHere, skisSnapshot, subscribeSkis } from "./regions/mountain/liftRide.ts";
import { LiftMusicPlayer } from "./audio/LiftMusic.tsx";
import { MusicControl } from "./audio/MusicControl.tsx";
import { calls, GRACE_MS, plan as planTalk, walkMs, type Bubble, type Call, type Visit } from "./visits.ts";

export interface Waiting {
  count: number;
  type: ItemType;
  itemIds: string[];
  /** Every one of them is a reply to read. */
  replied: boolean;
}

const NO_METERS: UsageMeter[] = [];
/**
 * At the clearing, facing north across the garden towards the first team's bay.
 */
const OPENING_VIEW: FlyTarget = { pos: CLEARING_VIEW, yaw: 0, lift: 0.15, seq: 0 };
/** From the clearing, turned so a lead who came over stands left of the card they bring. */
const FACE_CALLER: Vec2 = [SPAWN[0] + 0.3, SPAWN[1] + 0.4];
const FACE_CALLER_YAW = Math.atan2(CALLER[0] - FACE_CALLER[0], FACE_CALLER[1] - CALLER[1]) + 0.05;

/**
 * The office: every agent as a person you can walk up to. Each project (and standing team) has
 * its own bay; idle agents relax in the garden or lounge, and anyone waiting for you gathers at the clearing.
 */
/** `onConversation`: opens the office's conversation view of an agent whose session the office runs. */
export function WorldView({ state, ticks, opening, onOpened, onLeave, onCrewGuide, onConversation }: { state: InboxState; ticks: Ticks; /** Clicked in the small window: opened here once the office is drawn. */ opening: MiniTarget | null; onOpened: () => void; onLeave: () => void; onCrewGuide: () => void; onConversation: (agentId: string) => void }) {
  const [world, setWorld] = useState<WorldState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [openTeam, setOpenTeam] = useState<string | null>(null);
  const [answering, setAnswering] = useState<string | null>(null);
  // What this chat has already dealt with; the next question never comes back round within it.
  const [handled, setHandled] = useState<string[]>([]);
  const [fly, setFly] = useState<FlyTarget | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const animal = avatarById(useSyncExternalStore(avatarChoice.subscribe, avatarChoice.get)).noun;
  // A jump to a far area is under way: the view is faded out until the land there is drawn.
  const [covered, setCovered] = useState(false);
  // A regular clicked: who they are, and nothing more.
  const [regular, setRegular] = useState<RegularCardInfo | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const pacer = useMemo(() => new Pacer(), []);
  // Questions and the toggle are inbox data; the office has its own channel, which a usage meter also moves.
  const tick = ticks.inbox;
  const detail = useItemDetail(answering, tick);
  const permissions = usePermissions(tick);

  useEffect(() => {
    let live = true;
    api.world().then((w) => live && (setWorld(w), setError(null)), (e: Error) => live && setError(e.message));
    return () => void (live = false);
  }, [ticks.world]);

  const entries = useMemo(() => needsYou(state, "all", null), [state]);
  const queue = useMemo(() => (world ? queueOrder(world.agents, entries.map((e) => e.task.id)) : []), [world, entries]);
  // The office as drawn; the park and meetings place everyone at what they are doing.
  const office = useMemo(() => (world ? planBuilding(world.agents, world.teams, queue) : null), [world, queue]);
  const plan = useMeetings(world, usePark(world, office));
  const waiting = useMemo(() => {
    const out = new Map<string, Waiting>();
    if (!world) return out;
    const byTask = new Map(world.agents.flatMap((a) => a.taskIds.map((t) => [t, a.id] as const)));
    for (const e of entries) {
      const id = byTask.get(e.task.id);
      if (!id) continue;
      const w = out.get(id) ?? { count: 0, type: e.item.type, itemIds: [], replied: true };
      w.replied &&= e.item.toRead !== undefined;
      w.count++;
      w.itemIds.push(e.item.id);
      out.set(id, w);
    }
    return out;
  }, [world, entries]);

  // The team's and the caller's cards are about who is stuck on you: a reply to read stops nobody, and must not
  // stand in for a question in their terminal.
  const asks = useMemo(() => {
    const replies = new Set(entries.flatMap((e) => (e.item.toRead ? [e.item.id] : [])));
    return new Map([...waiting].flatMap(([id, w]) => {
      const itemIds = w.itemIds.filter((i) => !replies.has(i));
      return itemIds.length ? [[id, { ...w, itemIds, count: itemIds.length, type: entries.find((e) => e.item.id === itemIds[0])!.item.type }] as const] : [];
    }));
  }, [waiting, entries]);

  // Agents already here when the office opens are at their places; later arrivals walk in.
  const known = useRef<Set<string> | null>(null);
  const arrivals = useMemo(() => {
    const out = new Set<string>();
    if (!world) return out;
    if (known.current) for (const a of world.agents) if (!known.current.has(a.id)) out.add(a.id);
    known.current = new Set([...(known.current ?? []), ...world.agents.map((a) => a.id)]);
    return out;
  }, [world]);

  const talk = useTalk(world, plan);
  const agents = useMemo(() => new Map((world?.agents ?? []).map((a) => [a.id, a])), [world]);
  const teams = useMemo(() => new Map((world?.teams ?? []).map((t) => [t.id, t])), [world]);
  const selectedAgent = selected ? agents.get(selected) ?? null : null;
  const shownTeam = !selectedAgent && openTeam ? teams.get(openTeam) ?? null : null;
  const { calling, arrived, sendBack } = useCalls(world, agents, plan);
  const walking = calling.filter((c) => !arrived.includes(c));
  // One at a time, once they are here, and not over what you opened yourself.
  const caller = !answering && !selectedAgent && !shownTeam ? arrived[0] ?? null : null;
  // After a question the chat opens the next one waiting: the same agent's first, then the rest of the line.
  const taskAgent = useMemo(() => new Map((world?.agents ?? []).flatMap((a) => a.taskIds.map((t) => [t, a.id] as const))), [world]);
  const asker = detail ? taskAgent.get(detail.task.id) : undefined;
  const following = followingQuestions(entries, answering, handled, asker, taskAgent);
  const closeChat = useCallback(() => (setHandled([]), setAnswering(null)), []);
  const advance = () => {
    const next = following[0]?.item.id ?? null;
    if (!next || !answering) return closeChat();
    setHandled([...handled, answering]);
    setAnswering(next);
  };

  const select = (id: string) => {
    setRegular(null);
    setSelected(id);
    const w = waiting.get(id);
    if (w) setAnswering(w.itemIds[0]!);
  };
  // The people in the office are drawn again only when what they show changes, so what clicking them does keeps one identity.
  const latestSelect = useRef(select);
  latestSelect.current = select;
  const onSelect = useCallback((id: string) => latestSelect.current(id), []);
  const onRegular = useCallback((r: RegularCardInfo) => (setSelected(null), setRegular(r)), []);
  const flyTo = (pos: Vec2, yaw: number) => setFly((f) => ({ pos, yaw, seq: (f?.seq ?? 0) + 1 }));
  // An area flies there when near, and jumps when far (Player decides, from where the view is).
  const goTo = (area: Area) => {
    if (!office) return;
    const p = area.place(office);
    setFly((f) => ({ pos: p.pos, yaw: p.yaw, pitch: p.pitch, lift: p.lift, under: p.under, jumpIfFar: true, seq: (f?.seq ?? 0) + 1 }));
  };

  // A card opens in its window, a permission request in the panel of the agent that asks. One whose agent is not in the
  // office (or that was answered meanwhile) has no place here, and that is said.
  const [unplaced, setUnplaced] = useState(false);
  useEffect(() => {
    if (!opening || !world || !office) return;
    setUnplaced(false);
    setRegular(null);
    if (opening.kind === "item") {
      setHandled([]);
      setAnswering(opening.id);
      return onOpened();
    }
    const asks = permissions.find((p) => p.id === opening.id)?.agent?.id;
    if (asks && agents.has(asks)) {
      closeChat();
      setSelected(asks);
      return onOpened();
    }
    // The requests and the agents are read apart: either may still be on its way.
    const timer = setTimeout(() => { setUnplaced(true); onOpened(); }, 4_000);
    return () => clearTimeout(timer);
  }, [opening?.kind, opening?.id, !!world, !!office, permissions, agents]);

  // When a lead has come over, you turn to face them.
  const faced = useRef<string | null>(null);
  useEffect(() => {
    const key = arrived[0]?.key ?? null;
    if (key && key !== faced.current) flyTo(FACE_CALLER, FACE_CALLER_YAW);
    faced.current = key;
  }, [arrived]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target as HTMLElement).closest("input, textarea, select")) return;
      if (controlsOpen) setControlsOpen(false);
      else if (regular) setRegular(null);
      else if (answering) closeChat();
      else if (selected) setSelected(null);
      else if (openTeam) setOpenTeam(null);
      else if (caller) sendBack(caller.key);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [controlsOpen, regular, answering, selected, openTeam, caller, sendBack, closeChat]);

  useEffect(() => {
    if (!controlsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!controls.current?.contains(e.target as Node)) setControlsOpen(false);
    };
    addEventListener("pointerdown", onPointerDown);
    return () => removeEventListener("pointerdown", onPointerDown);
  }, [controlsOpen]);

  if (!world || !plan || !office) {
    return <div className="empty-page">{error ? `The office did not open (${error}).` : "Opening the office…"}</div>;
  }

  return (
    <div className="world">
      {/* Drawn on demand at the pacer's rate, and at no more than 1.5 device pixels a pixel. */}
      <Canvas shadows frameloop="demand" dpr={[1, 1.5]} camera={{ fov: 62, near: 0.1, far: 160 }} onPointerMissed={() => (setSelected(null), setRegular(null))}>
        <Pace pacer={pacer} />
        <PaceContext value={pacer}>
          <Scene office={office!} plan={plan} world={world} agents={agents} teams={teams} waiting={waiting} arrivals={arrivals} talk={talk} calling={calling} selected={selected} onSelect={onSelect} onRegular={onRegular} fly={fly} onCover={setCovered} />
          <Here />
        </PaceContext>
      </Canvas>
      <div className={covered ? "world-cover on" : "world-cover"} aria-hidden="true" />
      <SkisHere hidden={covered} />
      <LiftMusicPlayer />

      <header className="world-top">
        <button className="ghost small" onClick={onLeave}>← Inbox</button>
        <strong>Office</strong>
        <span className="muted">
          {officeLine(world.agents)}
        </span>
        <span className="spacer" />
        <AutoApproveToggle tick={tick} />
        <AvatarMenu disabled={covered} />
        <div className="world-controls" ref={controls}>
          <button className="ghost small" type="button" aria-expanded={controlsOpen} aria-controls="world-controls-popover" onClick={() => setControlsOpen((open) => !open)}>Controls</button>
          {controlsOpen ? (
            <div className="world-controls-popover" id="world-controls-popover" role="dialog" aria-label="Office controls">
              <kbd>↑</kbd><kbd>↓</kbd> fly forward and back, the way the {animal} points · <kbd>W</kbd><kbd>S</kbd> nose up and down (<kbd>W</kbd> then <kbd>↑</kbd> takes off, <kbd>S</kbd> then <kbd>↑</kbd> lands) · <kbd>A</kbd><kbd>D</kbd> or <kbd>←</kbd><kbd>→</kbd> turn · <kbd>Q</kbd><kbd>E</kbd> sidestep · <kbd>Shift</kbd> fly faster · hold <kbd>B</kbd> to boost with a jetpack · release to hover · drag to swing the camera round your {animal} (it keeps facing its way; moving on, the camera comes back behind) · scroll, pinch or <kbd>+</kbd><kbd>−</kbd> to bring the camera nearer or further (your {animal} stays put; zoom out and drag down to see the building from above) · on the mountain <kbd>K</kbd> puts on skis where you are · on skis <kbd>A</kbd><kbd>D</kbd> steer (or <kbd>←</kbd><kbd>→</kbd>), any other key takes them off · your {animal} stays with the view · click someone
              <MusicControl />
            </div>
          ) : null}
        </div>
        <button className="ghost small" onClick={() => goTo(areaById("front-door")!)} title="Face the open door, then walk into the wilds">Front door ↗</button>
        <AreasMenu onGo={goTo} disabled={covered} />
        <CommentsQueueButton />
        <MiniButton />
        <ReleaseButton tick={tick} />
        {entries.length ? (
          <button className="primary small" onClick={() => setAnswering(entries[0]!.item.id)}>
            <span>{queue.length} in line · {entries[0]!.item.toRead ? "read" : "answer"}<span className="answer-long"> the first</span></span>
          </button>
        ) : null}
      </header>

      <MiniMap plan={office} onGo={goTo} covered={covered} />
      <TeamsPanel
        onCrewGuide={onCrewGuide}
        world={world}
        plan={plan}
        agents={agents}
        onOpen={(id) => {
          // Opening a team only opens its panel: the eagle stays wherever it is (outdoors, on skis, in the air).
          const next = openingTeam(id);
          setSelected(next.selected);
          setOpenTeam(next.openTeam);
          if (next.fly) flyTo(next.fly.pos, next.fly.yaw);
        }}
      />
      {shownTeam ? (
        <TeamPanel
          key={shownTeam.id}
          team={shownTeam}
          world={world}
          agents={agents}
          state={state}
          waiting={asks}
          onAgent={setSelected}
          onAnswer={setAnswering}
          onGo={() => {
            const view = teamView(plan, shownTeam.id);
            if (view) flyTo(view.pos, view.yaw);
          }}
          onClose={() => setOpenTeam(null)}
        />
      ) : null}
      {selectedAgent ? (
        <AgentPanel
          key={selectedAgent.id}
          agent={selectedAgent}
          world={world}
          state={state}
          waiting={waiting.get(selectedAgent.id) ?? null}
          asking={waitingFor(permissions, selectedAgent.id)}
          onConversation={selectedAgent.capabilities?.conversation ? () => onConversation(selectedAgent.id) : null}
          onAnswer={setAnswering}
          onGo={() => {
            const spot = plan.spots.get(selectedAgent.id);
            if (!spot) return;
            // In the garden whoever it is faces a bed, a tree or the path, so you stand beside them along the path instead of in front.
            if (spot.zone === "garden") {
              const f = spot.facing;
              const at: Vec2 = [spot.pos[0] + Math.cos(f) * 2.4 + Math.sin(f) * 0.3, spot.pos[1] - Math.sin(f) * 2.4 + Math.cos(f) * 0.3];
              flyTo(at, Math.atan2(spot.pos[0] - at[0], at[1] - spot.pos[1]));
            } else flyTo([spot.pos[0] + Math.sin(spot.facing) * 2.6, spot.pos[1] + Math.cos(spot.facing) * 2.6], -spot.facing);
          }}
          onClose={() => setSelected(null)}
          onTeam={openTeam && selectedAgent.teamId === openTeam ? () => setSelected(null) : null}
        />
      ) : null}
      {caller ? (
        <CallerCard
          key={caller.key}
          call={caller}
          team={teams.get(caller.teamId)!}
          agents={agents}
          waiting={asks}
          tick={tick}
          onOpen={setSelected}
          onDismiss={() => sendBack(caller.key)}
        />
      ) : null}
      <SignInWarning agents={world?.agents ?? []} floating />
      {!caller && walking[0] ? <CallerNote call={walking[0]} agents={agents} /> : null}
      {regular && !caller && !walking[0] ? <RegularCard card={regular} onClose={() => setRegular(null)} /> : null}
      {unplaced ? (
        <div className="mini-offer" role="status">
          <p>That permission request is answered, or its agent is not in the office.</p>
          <button type="button" className="ghost small" onClick={() => setUnplaced(false)}>Close</button>
        </div>
      ) : null}
      {answering ? (
        <AnswerModal
          detail={detail}
          agent={[...waiting.entries()].find(([, w]) => w.itemIds.includes(answering))?.[0] ?? null}
          agents={agents}
          inLine={entries.some((e) => e.item.id === answering)}
          position={handled.length + 1}
          of={handled.length + 1 + following.length}
          onNext={following.length ? advance : null}
          onDone={advance}
          onClose={closeChat}
        />
      ) : null}
    </div>
  );
}

/**
 * The leads coming to the clearing, and those already there. Leads calling when the office opens
 * are there already; later ones count as there once they have walked over.
 */
function useCalls(world: WorldState | null, agents: Map<string, WorldAgent>, office: BuildingPlan | null) {
  const [sentBack, setSentBack] = useState<ReadonlySet<string>>(new Set());
  // When each agent became blocked, as this office has seen it; one already blocked when it opens counts from then.
  const since = useRef<Map<string, number>>(new Map());
  const [now, setNow] = useState(Date.now);
  const blockedSince = useMemo(() => {
    const t = Date.now();
    const next = new Map<string, number>();
    for (const a of agents.values()) if (a.status === "blocked") next.set(a.id, since.current.get(a.id) ?? t);
    since.current = next;
    return next;
  }, [agents]);
  // Look again when the earliest crew member still in their grace period has been there long enough.
  useEffect(() => {
    const t = Date.now();
    const due = Math.min(...[...blockedSince.values()].map((s) => s + GRACE_MS).filter((d) => d > t));
    if (!Number.isFinite(due)) return;
    const timer = setTimeout(() => setNow(Date.now()), due - t + 50);
    return () => clearTimeout(timer);
  }, [blockedSince, now]);
  const calling = useMemo(() => (world && office ? calls(world.teams, agents, sentBack, callerIn(office), { blockedSince, now }) : []), [world, agents, sentBack, blockedSince, now, office]);
  // When each lead is at the clearing. Kept per lead, so a call that changes while they stand there does not walk them again.
  const at = useRef<Map<string, number> | null>(null);
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (!office) return;
    const first = !at.current;
    const t = Date.now();
    const next = new Map<string, number>();
    for (const c of calling) {
      const home = office.spots.get(c.leadId);
      next.set(c.leadId, at.current?.get(c.leadId) ?? (first || !home ? t : t + walkMs(home, c.spot, routeIn(office))));
    }
    at.current = next;
    setSeen((n) => n + 1);
    const soonest = Math.min(...[...next.values()].filter((x) => x > t));
    if (!Number.isFinite(soonest)) return;
    const timer = setTimeout(() => setSeen((n) => n + 1), soonest - t + 50);
    return () => clearTimeout(timer);
  }, [calling, office]);
  // `seen` changes whenever `at` does and when someone arrives, so this reads `at` afresh.
  const arrived = useMemo(() => calling.filter((c) => (at.current?.get(c.leadId) ?? Infinity) <= Date.now()), [calling, seen]);
  const sendBack = useCallback((key: string) => setSentBack((s) => new Set([...s, key])), []);
  return { calling, arrived, sendBack };
}

/**
 * The plan with whoever is idle out in the garden, at what they are doing there now. A member
 * idle when the office opens is out there already; one who goes idle later goes out once idle
 * for IDLE_MS. It changes as they take up something new, a few at a time.
 */
function usePark(world: WorldState | null, office: BuildingPlan | null): BuildingPlan | null {
  const since = useRef<Map<string, number> | null>(null);
  const [now, setNow] = useState(Date.now);
  const idleSince = useMemo(() => {
    const t = Date.now();
    const first = !since.current;
    const next = new Map<string, number>();
    for (const a of world?.agents ?? []) if (a.status === "idle") next.set(a.id, since.current?.get(a.id) ?? (first ? -Infinity : t));
    if (world) since.current = next;
    return next;
  }, [world]);
  // Who is reviewing depends on the world alone; worked out once, not once for every agent.
  const busyReviewing = useMemo(() => (world ? reviewing(world.agents, world.work) : new Set<string>()), [world]);
  const out = useMemo(() => (world && office ? outForABreak(world.agents.filter((a) => !busyReviewing.has(a.id)), idleSince, now, office.queue) : new Set<string>()), [world, office, idleSince, now, busyReviewing]);
  // Who was where, so those not changing stay put.
  const park = useRef<Park>(new Map());
  const games = useRef<Games>(new Map());
  const gym = useRef<Gym>(new Map());
  const ping = useRef<PingPong>(new Map());
  // Look again when the next member has been idle long enough, or the next one in the garden takes up something new.
  useEffect(() => {
    if (!office) return;
    const t = Date.now();
    const due = Math.min(...[...idleSince.values()].map((s) => s + IDLE_MS).filter((d) => d > t), nextPastime(inPark(office, out), t));
    if (!Number.isFinite(due)) return;
    const timer = setTimeout(() => setNow(Date.now()), due - t + 50);
    return () => clearTimeout(timer);
  }, [office, idleSince, out, now]);
  // And at each visit's end, when the gym moves round: a timer of its own, so it keeps going whatever else changes.
  const [visit, setVisit] = useState(() => visitAt(Date.now()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setVisit(visitAt(Date.now()));
      timer = setTimeout(tick, Math.max(1000, (visitAt(Date.now()) + 1) * VISIT * 1000 - Date.now() + 50));
    };
    timer = setTimeout(tick, Math.max(1000, (visitAt(Date.now()) + 1) * VISIT * 1000 - Date.now() + 50));
    return () => clearTimeout(timer);
  }, []);
  return useMemo(() => {
    if (!office || !world) return office;
    const next = parkPlan(office, out, now, idleSince, park.current);
    park.current = next.park;
    const available = world.agents.filter((a) => !busyReviewing.has(a.id));
    // Someone idle on their own plays ping pong with a regular, rather than darts by themselves.
    const alone = partnerLone(office, available, idleSince, Date.now(), ping.current);
    const free = available.filter((a) => !alone.has(a.id));
    games.current = chooseGames(office, free, idleSince, Date.now(), games.current);
    const spots = new Map(next.plan.spots);
    for (const [id, spot] of games.current) spots.set(id, spot);
    gym.current = chooseGym(office, free, idleSince, Date.now(), gym.current, new Set(games.current.keys()));
    for (const [id, spot] of gym.current) spots.set(id, spot);
    const busy = new Set([...games.current.keys(), ...gym.current.keys()]);
    // One left over after the games and the gym plays a regular too.
    const pair = alone.size ? alone : choosePingPong(office, available, idleSince, Date.now(), ping.current, busy);
    ping.current = pair.size ? pair : partnerLone(office, available, idleSince, Date.now(), ping.current, busy);
    for (const [id, spot] of ping.current) spots.set(id, spot);
    const seats = [...seatsInLounge(office), ...readingNooks(office).flatMap(n => n.seats)];
    const spectators = available.filter(a => !games.current.has(a.id) && !gym.current.has(a.id) && !ping.current.has(a.id) && a.status === "idle" && !a.waitingOnYou && !office.queue.includes(a.id) && (!a.teamId || out.has(a.id)));
    spectators.slice(0, seats.length).forEach((a, i) => spots.set(a.id, seats[i]!));
    return { ...next.plan, spots };
  }, [office, world, out, now, idleSince, visit, busyReviewing]);
}

function useMeetings(world: WorldState | null, office: BuildingPlan | null): BuildingPlan | null {
  const previous = useRef<Meetings>(new Map());
  return useMemo(() => {
    if (!world || !office) { previous.current = new Map(); return office; }
    const next = meetingPlan(office, world.agents, world.work, previous.current);
    previous.current = next.meetings;
    return next.plan;
  }, [world, office]);
}

/**
 * Who is walking over to whom and what is being said, from the messages that arrive while the
 * office is open. Messages already there when it opens are history, not a scene.
 */
function useTalk(world: WorldState | null, office: BuildingPlan | null): { visits: Visit[]; bubbles: Bubble[] } {
  const seen = useRef<Set<string> | null>(null);
  const [talk, setTalk] = useState<{ visits: Visit[]; bubbles: Bubble[] }>({ visits: [], bubbles: [] });
  useEffect(() => {
    if (!world || !office) return;
    const ids = world.messages.map((m) => m.id);
    if (!seen.current) {
      seen.current = new Set(ids);
      return;
    }
    const fresh = world.messages.filter((m) => !seen.current!.has(m.id)).reverse();
    if (!fresh.length) return;
    for (const id of ids) seen.current.add(id);
    const now = Date.now();
    const next = planTalk(fresh, office, now);
    setTalk((t) => ({ visits: [...t.visits.filter((v) => v.until > now), ...next.visits], bubbles: [...t.bubbles.filter((b) => b.until > now), ...next.bubbles] }));
  }, [world, office]);
  // Clear what has been said once its time is up.
  useEffect(() => {
    const ends = [...talk.visits, ...talk.bubbles].map((x) => x.until);
    if (!ends.length) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      setTalk((t) => ({ visits: t.visits.filter((v) => v.until > now), bubbles: t.bubbles.filter((b) => b.until > now) }));
    }, Math.max(0, Math.min(...ends) - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [talk]);
  return talk;
}

/** A team's colour, light enough to read on a name tag. */
function tagColor(teamId: string): string {
  return `#${new Color(lookFor(teamId).shirt).lerp(new Color("#ffffff"), 0.35).getHexString()}`;
}

/**
 * "Put on skis": while the eagle is on the mountain (over the ski area, not on its skis or the lift),
 * on screen just under it, so the action sits where the eye already is and the toolbar never shifts.
 * K does the same. The skis go on right below the eagle, or on the nearest skiable snow (the ski
 * area works that out, regions/mountain/anywhere.ts). Only this button re-renders as the eagle moves about.
 */
function SkisHere({ hidden }: { hidden: boolean }) {
  const moved = useSyncExternalStore(subscribeSkis, skisSnapshot);
  const show = moved >= 0 && !hidden;
  useEffect(() => {
    if (!show) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyK" || e.repeat || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      skisHere.putOn?.();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [show]);
  if (!show) return null;
  const where = moved > 2 ? `at the nearest skiable snow, ${moved} m away` : "right below you";
  return (
    <button className="primary world-skis" type="button" title={`Put the skis on ${where}, and ski from there (K)`} onClick={(e) => { e.currentTarget.blur(); skisHere.putOn?.(); }}>
      Put on skis <kbd>K</kbd>
    </button>
  );
}

function Scene({ office, plan, world, agents, teams, waiting, arrivals, talk, calling, selected, onSelect, onRegular, fly, onCover }: {
  /** The office as drawn; `plan` has where everyone is in it. */
  office: BuildingPlan;
  plan: BuildingPlan;
  world: WorldState;
  agents: Map<string, WorldState["agents"][number]>;
  teams: Map<string, WorldTeam>;
  waiting: Map<string, Waiting>;
  arrivals: Set<string>;
  talk: { visits: Visit[]; bubbles: Bubble[] };
  calling: Call[];
  selected: string | null;
  onSelect: (id: string) => void;
  onRegular: (card: RegularCardInfo) => void;
  fly: FlyTarget | null;
  onCover: (covered: boolean) => void;
}) {
  const { minX, maxX, minZ, maxZ } = plan.bounds;
  const gamePlan = { ...plan, spots: new Map([...plan.spots].filter(([id]) => !calling.some(c => c.leadId === id) && !talk.visits.some(v => v.fromId === id))) };
  const players = new Map([...gamePlan.spots].flatMap(([id, s]) => s.game ? [[id, s.game] as const] : []));
  const games = useMemo(() => new GamePlayback(players), [JSON.stringify([...players])]);
  // The regulars at whatever no agent uses. Only the gym's bars and the table see them beside the
  // agents; they are never in the plan's spots, so nothing that lists or counts agents does.
  const regulars = useMemo(() => placeRegulars(plan, plan.spots), [plan]);
  const stage = { ...gamePlan, spots: new Map([...gamePlan.spots, ...[...regulars].map(([id, p]) => [id, p.spot] as const)]) };
  // When each lifter got to their station; kept for the office's life, as lifters come and go.
  const gym = useMemo(() => new GymPlayback(), []);
  // The two at the ping pong table, by end; their rally starts once both are there.
  const pair = [...stage.spots].filter(([, s]) => s.pingpong !== undefined).sort(([, a], [, b]) => a.pingpong! - b.pingpong!).map(([id]) => id);
  const table = pingTable(plan);
  const ping = useMemo(() => ({ playback: new PingPlayback(pair), table }), [JSON.stringify(pair), table.center[0], table.center[1], table.yaw]);
  const walk = useMemo(() => routeIn(plan), [plan]);
  // What each member makes at their station in their team's room.
  const makes = useMemo(() => crafters(office.corners), [office]);
  // The light aims at the origin and its shadow frustum is in the light's own frame, so it is
  // sized to reach the farthest corner of the floor.
  const reach = Math.max(...[minX, maxX].flatMap((x) => [minZ, maxZ].map((z) => Math.hypot(x, z)))) + 2;
  return (
    <GameContext value={games}>
    <GymContext value={gym}>
    <PingContext value={ping}>
      <color attach="background" args={["#dde5ee"]} />
      {/* Far enough that the far side of the building stays clear, from the clearing or from above. */}
      <fog attach="fog" args={["#dde5ee", reach + 10, reach * 2 + 60]} />
      <hemisphereLight args={["#ffffff", "#aeb8c2", 1.1]} />
      <directionalLight
        position={[14, 24, 10]}
        intensity={1.7}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-reach}
        shadow-camera-right={reach}
        shadow-camera-top={reach}
        shadow-camera-bottom={-reach}
        shadow-camera-far={120}
        shadow-bias={-0.0005}
      />
      <OfficeEdge bounds={office.bounds}>
      <BuildingOffice plan={plan} agents={agents} teams={teams} work={world.work} queueLength={plan.queue.length} meters={world.usage?.meters ?? NO_METERS} />
      <GamesScene plan={gamePlan} />
      <GymScene plan={stage} />
      <PingScene plan={stage} />
      <OfficePeople />
      <RegularsScene plan={plan} regulars={regulars} walk={walk} onSelect={onRegular} />
      <Jars corners={office.corners} usage={world.usage} />
      {world.agents.map((a) => {
        const w = waiting.get(a.id);
        // The latest visit wins: someone asked twice walks to the second person.
        const visit = talk.visits.findLast((v) => v.fromId === a.id);
        const home = plan.spots.get(a.id)!;
        // A lead at the clearing stays there; a message they are sent meanwhile waits in their terminal.
        const call: Spot | undefined = calling.find((c) => c.leadId === a.id)?.spot;
        return (
          <group key={a.id}>
            <Avatar
              agent={a}
              spot={call ?? (home.zone === "meeting" ? home : visit?.spot ?? home)}
              enterFrom={arrivals.has(a.id) ? plan.entrance : null}
              waiting={w ? { count: w.count, type: w.type, replied: w.replied } : null}
              selected={selected === a.id}
              onSelect={onSelect}
              bubble={call ? null : visit?.text ?? talk.bubbles.findLast((b) => b.agentId === a.id)?.text ?? null}
              carrying={!call && visit?.kind === "handoff"}
              team={a.teamId && teams.has(a.teamId) ? { name: teams.get(a.teamId)!.name, color: tagColor(a.teamId) } : null}
              walk={walk}
              craft={makes.get(a.id) ?? null}
            />
            {a.helpers.length ? <Helpers helpers={a.helpers} spot={home} /> : null}
          </group>
        );
      })}
      </OfficeEdge>
      <Player bounds={plan.bounds} outline={plan.outline} door={plan.frontDoor} start={OPENING_VIEW} fly={fly} onCover={onCover} />
      <Outdoors office={plan.bounds} />
    </PingContext>
    </GymContext>
    </GameContext>
  );
}
