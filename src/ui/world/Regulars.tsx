import { memo, useEffect, useMemo, useRef, useState } from "react";
import { sameProps } from "./sameProps.ts";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { CylinderGeometry, LatheGeometry, MeshStandardMaterial, Vector2, type Group, type PerspectiveCamera } from "three";
import type { BuildingPlan, RouteFn } from "./building.ts";
import { bear, blend, Body, Bottle, HIGH_FIVE, liftRig, playRig, restGesture, restRig, rigOf, samePlace, stride, TO_MOUTH, turn, UP, type Joints } from "./Avatar.tsx";
import { inSight, useGym } from "./Gym.tsx";
import { BENCH_TOP, gestureAt, HIP, newPose, newReach } from "./gym.ts";
import { textTexture } from "./label.ts";
import { usePace } from "./Pace.tsx";
import { STAFF } from "./people/staff.ts";
import { useMember } from "./people/OfficePeople.tsx";
import { Paddle, usePing } from "./PingPong.tsx";
import { ballAt, newPing, newPlayer, PingEase, playerPose } from "./pingpong.ts";
import { cheerAt, coolerAt, cornerWalk, cupAt, highFiveAt, regularLook, scheduleRegulars, VISIT, visitAt, type Placement, type Regulars } from "./regulars.ts";
import type { Vec2 } from "./spatial.ts";

// The regulars as drawn (regulars.ts says who they are and where): each on the agents' rig, with
// no status lamp, a plain light name pill and no panel of their own; and the water cooler's
// bottle; its stand and the mats are the gym's furniture (`furnishGym`). A click shows who they are, never an agent's panel.
// Where they are is worked out again once a visit (a minute), when they all move round.

const WALK_SPEED = 1.6;
const TURN_RATE = 8;

// Shared by everything the regulars bring: one geometry each, one material each finish.
const CUP = new CylinderGeometry(0.035, 0.028, 0.09, 10);
const PAPER = new MeshStandardMaterial({ color: "#f4f1ea", roughness: 0.8 });
const WATER = new MeshStandardMaterial({ color: "#7cc4ef", roughness: 0.15, transparent: true, opacity: 0.8 });
/** The cooler's bottle, neck down in its collar, ribbed, standing on the stand's 1 m. */
const JUG = new LatheGeometry(([[0.03, 1.005], [0.035, 1.03], [0.09, 1.06], [0.13, 1.085], [0.14, 1.11], [0.14, 1.17], [0.134, 1.18], [0.14, 1.19], [0.14, 1.25], [0.134, 1.26], [0.14, 1.27], [0.14, 1.34], [0.13, 1.37], [0.1, 1.385], [0, 1.385]] as const).map(([r, y]) => new Vector2(r, y)), 20);

/** Sitting on a mat: the hips this high off the floor (metres). */
const MAT_SEAT = 0.1;
/** The mats' top. */
const MAT_TOP = 0.016;

export interface RegularCardInfo { name: string; where: "gym" | "pingpong" }

/**
 * The regulars and the cooler's bottle. `regulars` is where the office has put them on its stage
 * (`placeRegulars`): the table's clock goes by those ids, so whoever plays at a free end plays on
 * its home regular's. Where they really are comes from the visit's timetable.
 */
export function RegularsScene({ plan, regulars, walk, onSelect }: { plan: BuildingPlan; regulars: Regulars; walk: RouteFn; onSelect: (card: RegularCardInfo) => void }) {
  const [visit, setVisit] = useState(() => visitAt(Date.now()));
  useEffect(() => {
    const next = (visit + 1) * VISIT * 1000 - Date.now();
    const timer = setTimeout(() => setVisit(visitAt(Date.now())), Math.max(0, next) + 20);
    return () => clearTimeout(timer);
  }, [visit]);
  const placed = useMemo(() => scheduleRegulars(plan, plan.spots, visit), [plan, visit]);
  const keepers = useMemo(() => new Map([...regulars].flatMap(([id, p]) => (p.spot.pingpong !== undefined ? [[p.spot.pingpong, id] as const] : []))), [regulars]);
  const cooler = useMemo(() => coolerAt(plan), [plan.outline, plan.hall]);
  return (
    <group name="regulars">
      <group position={[cooler.pos[0], 0, cooler.pos[1]]} rotation-y={cooler.facing}>
        <mesh geometry={JUG} material={WATER} />
      </group>
      {[...placed.values()].map((p) => <Regular key={p.regular.id} placement={p} keeper={p.spot.pingpong !== undefined ? keepers.get(p.spot.pingpong) ?? null : null} walk={walk} onSelect={onSelect} />)}
    </group>
  );
}

/** One regular; `keeper` is whose clock their end of the table runs on while they play there. */
interface RegularProps { placement: Placement; keeper: string | null; walk: RouteFn; onSelect: (card: RegularCardInfo) => void }

/** Drawn again only when where they are or who keeps their end changes; `walk` is read only when the spot changes. */
const Regular = memo(RegularView, sameProps<RegularProps>(["walk"]));

function RegularView({ placement, keeper, walk, onSelect }: RegularProps) {
  const { regular, spot, act, visit } = placement;
  const look = useMemo(() => regularLook(regular), [regular]);
  const root = useRef<Group>(null);
  const legs = useRef<[Group | null, Group | null]>([null, null]);
  const arms = useRef<[Group | null, Group | null]>([null, null]);
  const knees = useRef<[Group | null, Group | null]>([null, null]);
  const ankles = useRef<[Group | null, Group | null]>([null, null]);
  const elbows = useRef<[Group | null, Group | null]>([null, null]);
  const head = useRef<Group>(null);
  const upper = useRef<Group>(null);
  const body = useRef<Group>(null);
  const bottle = useRef<Group>(null);
  const joints: Joints = useMemo(() => ({ body, upper, head, legs, knees, ankles, arms, elbows }), []);
  const member = useMember(regular.id, look);
  // They are there when the office opens, and walk when they move round, step aside or come back.
  const motion = useRef({ pos: [...spot.pos] as Vec2, yaw: spot.facing, path: [] as Vec2[], spot, phase: (regular.name.length * 1.7) % 10 });
  const scratch = useMemo(() => ({ pose: newPose(), reach: newReach(), hand: [0, 0, 0] as [number, number, number], player: newPlayer(), ball: newPing(), ease: new PingEase() }), []);
  const [hovered, setHovered] = useState(false);
  const pacer = usePace();
  const gym = useGym();
  const ping = usePing();

  useEffect(() => {
    const m = motion.current;
    if (samePlace(m.spot, spot)) { m.spot = spot; return; }
    // Round the corner they are in along its lane; from one corner to the other by the office's ways.
    m.path = (!m.path.length && cornerWalk(m.spot, spot)) || walk(m.pos, m.spot, spot);
    m.spot = spot;
  }, [spot]);

  useEffect(() => {
    if (!hovered) return;
    document.body.style.cursor = "pointer";
    return () => void (document.body.style.cursor = "");
  }, [hovered]);

  // A light pill with their name and nothing else: no project, harness or status, so they never read as an agent.
  const tag = useMemo(() => textTexture([{ text: regular.name, size: 40, color: "#1d2733", weight: 700 }], { width: 256, height: 72, background: "rgba(255,255,255,0.94)", radius: 36 }), [regular.name]);
  useEffect(() => () => tag.dispose(), [tag]);

  useFrame((state, dt) => {
    const m = motion.current;
    const g = root.current;
    if (!g) return;
    // Out of view they ask for no frames, and keep their walking speed at the still rate's long steps.
    const seen = inSight(state.camera, m.pos[0], m.pos[1]), pace = seen ? pacer : null;
    const step = Math.min(dt, seen ? 0.1 : 0.3);
    let walking = false;
    let remaining = WALK_SPEED * step;
    while (remaining > 0 && m.path.length) {
      const [tx, tz] = m.path[0]!;
      const dx = tx - m.pos[0], dz = tz - m.pos[1];
      const d = Math.hypot(dx, dz);
      if (d < 1e-3) { m.path.shift(); continue; }
      walking = true;
      const move = Math.min(d, remaining);
      m.pos[0] += (dx / d) * move;
      m.pos[1] += (dz / d) * move;
      remaining -= move;
      m.yaw = turn(m.yaw, Math.atan2(dx, dz), TURN_RATE * step);
      if (move >= d) m.path.shift();
    }
    if (!walking) m.yaw = turn(m.yaw, m.spot.facing, TURN_RATE * 0.5 * step);
    const now = performance.now(), ms = Date.now();
    if (walking) pace?.moved(now);
    g.position.set(m.pos[0], 0, m.pos[1]);
    g.rotation.y = m.yaw;
    // Only once their walk to a new place has been set off, so nobody is at two stations at once.
    const there = !walking && !m.path.length && samePlace(m.spot, spot);
    const t = state.clock.elapsedTime + m.phase;

    // The same clocks the agents use: the gym's per lifter, the table's for the pair at it.
    gym?.arrive(regular.id, there && act === "lift", ms, visit);
    if (act === "play" && keeper) ping?.playback.arrive(keeper, there, ms);
    const lift = act === "lift" ? gym?.pose(regular.id, ms, look.height, scratch.pose) ?? null : null;
    if (lift?.moving) pace?.moved(now);
    const rally = ping?.playback.seconds(ms) ?? null;
    // Their partner walking off stops the rally: staying put, they ease out of their swing into standing.
    const easing = scratch.ease.frame(act === "play" ? spot.pingpong : undefined, rally, ms, !walking && !m.path.length);
    if (easing && easing.keep < 1) pace?.moved(now);
    const playing = ping && easing ? playerPose(ping.table, m.pos[0], m.pos[1], m.yaw, easing.end, easing.seconds, look.height, look.build, scratch.player, undefined, easing.keep) : null;

    const [ll, lr] = legs.current, [al, ar] = arms.current, [el, er] = elbows.current;
    if (!ll || !lr || !al || !ar || !el || !er) return;
    let sip = 0;
    if (lift && liftRig(joints, g, m.pos, m.yaw, lift, look, scratch)) {
      // Between sets: their breath back, their arms shaken out, or a sip from the bottle.
      sip = restGesture(joints, lift, t);
      if (gestureAt(lift) > 0) pace?.ambled(now);
    } else if (playing && playRig(joints, g, m.pos, m.yaw, playing, look)) {
      // After a point, the one who won it holds the paddle up high; the free hand may have the ball.
      const cheer = rally !== null ? cheerAt(easing!.end, rally) : 0;
      if (cheer > 0) blend(ar, er, UP, 1, cheer);
    } else {
      restRig(joints);
      g.position.y = walking ? Math.abs(Math.sin(t * 9)) * 0.035 : Math.sin(t * 1.6) * 0.006;
      const swing = walking ? Math.sin(t * 9) * 0.55 : 0;
      const [kl, kr] = knees.current;
      const sat = !walking && act === "sit";
      ll.rotation.x = sat ? -1.45 : swing;
      lr.rotation.x = sat ? -1.45 : -swing;
      if (kl && kr) kl.rotation.x = kr.rotation.x = sat ? 0.55 : 0;
      if (upper.current) upper.current.rotation.x = 0;
      if (head.current) head.current.rotation.set(0, 0, 0);
      al.rotation.set(walking ? -swing * 0.8 : Math.sin(t * 1.3) * 0.04, 0, 0);
      ar.rotation.set(walking ? swing * 0.8 : Math.sin(t * 1.3 + 1) * 0.04, 0, 0);
      if (!walking) {
        if (act === "stretch") {
          // Arms up for a long stretch, then folded over to the toes, round again.
          const c = t % 12;
          const up = Math.min(smooth((c - 0.5) / 0.8), smooth((4.5 - c) / 0.8));
          const fold = Math.min(smooth((c - 6) / 1), smooth((10 - c) / 1));
          blend(ar, er, UP, 1, up);
          blend(al, el, UP, -1, up);
          if (upper.current) upper.current.rotation.x = 1.25 * fold;
          if (up > 0 && up < 1 || fold > 0 && fold < 1) pace?.ambled(now);
        } else if (act === "sit") {
          // Sat on the mat, legs out and knees up a little, leaning back on their hands.
          g.position.y = MAT_SEAT - HIP * look.height + Math.sin(t * 1.6) * 0.004;
          if (upper.current) upper.current.rotation.x = -0.18;
          al.rotation.x = ar.rotation.x = 0.55;
          al.rotation.z = -0.12;
          ar.rotation.z = 0.12;
          if (head.current) head.current.rotation.set(0.1 + Math.sin(t * 0.4) * 0.05, Math.sin(t * 0.3) * 0.3, 0);
        } else if (act === "cooler") {
          const five = placement.partner ? highFiveAt(ms) : 0;
          sip = five > 0 ? 0 : cupAt(ms, regular.name.length * 2.3);
          if (five > 0) blend(ar, er, HIGH_FIVE, 1, five);
          else if (sip > 0) blend(ar, er, TO_MOUTH, 1, sip);
          else if (placement.partner) {
            // Chatting in between: a hand that talks and a nod now and then.
            al.rotation.x = -0.3 + Math.max(0, Math.sin(t * 0.9 + regular.name.length)) * Math.sin(t * 5) * 0.25;
            if (head.current) head.current.rotation.x = Math.sin(t * 1.7) * 0.07;
          }
          if (head.current && sip > 0) head.current.rotation.x = -0.25 * sip;
          if (five > 0 || sip > 0) pace?.ambled(now);
        } else if (act === "watch") {
          // Hands behind the back, following the ball; a cheer after every point.
          al.rotation.x = ar.rotation.x = 0.35;
          if (ping && rally !== null && head.current) {
            const b = ballAt(rally, scratch.ball);
            const tb = ping.table;
            const dx = tb.center[0] + b.a * tb.along[0] + b.c * tb.across[0] - m.pos[0];
            const dz = tb.center[1] + b.a * tb.along[1] + b.c * tb.across[1] - m.pos[1];
            const c = Math.cos(m.yaw), s = Math.sin(m.yaw);
            head.current.rotation.y = Math.max(-1, Math.min(1, Math.atan2(dx * c - dz * s, dx * s + dz * c)));
            const cheer = cheerAt(null, rally);
            if (cheer > 0) {
              blend(ar, er, UP, 1, cheer);
              blend(al, el, UP, -1, cheer);
            }
          }
        }
      }
    }
    if (bottle.current) bottle.current.visible = sip > 0;
    const person = member.current;
    if (!person || !body.current) return;
    const b = person.bearing, mat = !walking && !lift && !playing && act === "sit";
    if (walking) stride(joints, t * 9, 1);
    bear(person, g, look, lift ? (lift.lie ? "lie" : lift.sit ? "sit" : !lift.rest && !lift.carried ? "hang" : "stand") : mat ? "floor" : "stand", lift?.sit ? BENCH_TOP : MAT_TOP);
    b.planted = !lift;
    b.bar = !!lift && lift.grip > 0.5;
    b.loose = lift || playing || sip > 0 || mat ? 0 : 1;
    // The two at the cooler look at each other.
    person.speaking = !walking && act === "cooler" && !!placement.partner;
    STAFF.show(person, body.current, rigOf(joints), t, step, state.camera as PerspectiveCamera, state.gl);
  });

  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta < 6) onSelect({ name: regular.name, where: spot.group === "pingpong" ? "pingpong" : "gym" });
  };
  const held = act === "play" ? <Paddle /> : act === "cooler" ? (
    <group ref={bottle} visible={false} position={[0, -0.3, 0.05]}>
      <mesh geometry={CUP} material={PAPER} />
    </group>
  ) : <Bottle ref={bottle} />;

  return (
    <group ref={root} name={`regular:${regular.name}`} onClick={click} onPointerOver={(e) => (e.stopPropagation(), setHovered(true))} onPointerOut={() => setHovered(false)}>
      <group ref={body} scale={look.height}>
        <Body look={look} legs={legs} knees={knees} ankles={ankles} elbows={elbows} arms={arms} held={held} card={null} head={head} upper={upper} />
      </group>
      <sprite position={[0, 2.25, 0]} scale={[0.85, 0.24, 1]}>
        <spriteMaterial map={tag} transparent depthWrite={false} toneMapped={false} />
      </sprite>
    </group>
  );
}

const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/** Who a clicked regular is: a name and where they come to, and nothing an agent has. */
export function RegularCard({ card, onClose }: { card: RegularCardInfo; onClose: () => void }) {
  return (
    <div
      role="status"
      aria-label={`${card.name}, a regular`}
      style={{ position: "absolute", zIndex: 4, left: "50%", bottom: 24, transform: "translateX(-50%)", maxWidth: "calc(100% - 24px)", display: "flex", alignItems: "center", gap: 10, padding: "8px 8px 8px 16px", borderRadius: 999, background: "var(--panel)", boxShadow: "0 8px 24px rgba(0,0,0,0.2)", fontSize: 13 }}
    >
      <span><strong>{card.name}</strong> · Regular at the {card.where === "gym" ? "gym" : "ping pong table"} <span className="muted">(not an agent)</span></span>
      <button className="ghost small" type="button" aria-label="Close" onClick={onClose}>×</button>
    </div>
  );
}
