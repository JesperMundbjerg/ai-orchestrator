import { createContext, useContext, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { BoxGeometry, CylinderGeometry, MeshStandardMaterial, SphereGeometry, type Mesh } from "three";
import type { BuildingPlan } from "./building.ts";
import type { Kit } from "./Furniture.tsx";
import { inSight } from "./Gym.tsx";
import { usePace } from "./Pace.tsx";
import { BALL_BACK, ballAt, ballBack, BALL_R, BALL_REST, BLADE, newPing, PingPlayback, pingTable, TABLE_H } from "./pingpong.ts";

// The ping pong table as drawn: it goes in with the building's furniture (`furnishPingPong`),
// the ball is one small mesh (`PingScene`) and each player holds a paddle (`Paddle`, in Avatar.tsx).

export interface PingTable { playback: PingPlayback; table: ReturnType<typeof pingTable> }
export const PingContext = createContext<PingTable | null>(null);
export const usePing = () => useContext(PingContext);

/** The table, its net and its legs (scripts/blender/furniture_rooms.py). */
export function furnishPingPong(kit: Kit, plan: BuildingPlan) {
  const table = pingTable(plan);
  kit.put("table-tennis", table.center, table.yaw);
}

// Shared by the ball and both paddles.
const BALL = new SphereGeometry(BALL_R, 12, 8);
const BALL_FINISH = new MeshStandardMaterial({ color: "#fbfaf4", emissive: "#fff6dc", emissiveIntensity: 0.35, roughness: 0.4 });
const BLADE_SHAPE = new CylinderGeometry(0.075, 0.075, 0.012, 18);
const RUBBER = new MeshStandardMaterial({ color: "#c2302c", roughness: 0.7 });
const HANDLE_SHAPE = new BoxGeometry(0.026, 0.1, 0.022);
const HANDLE = new MeshStandardMaterial({ color: "#b9895a", roughness: 0.8 });

/** A paddle in the hand: the handle in the fist, the blade on along the forearm, its face forward. */
export function Paddle() {
  return (
    <group position={[0, -0.27, 0]}>
      <mesh geometry={HANDLE_SHAPE} material={HANDLE} position={[0, -0.03, 0]} />
      <mesh name="paddle" geometry={BLADE_SHAPE} material={RUBBER} position={[0, -BLADE, 0]} rotation-x={Math.PI / 2} castShadow />
    </group>
  );
}

/**
 * The ball: in play while both players are at the table, otherwise lying on it by player 0's end, where play starts.
 * When play stops it hops back there from wherever it was. Only a rally and that hop, in view, ask the pacer for frames.
 */
export function PingScene({ plan }: { plan: BuildingPlan }) {
  const ping = usePing();
  const pace = usePace();
  const ball = useRef<Mesh>(null);
  const at = useMemo(newPing, []);
  // Where it was when play last stopped, and when (ms).
  const back = useMemo(() => ({ from: newPing(), at: -Infinity, playing: false }), []);
  const table = useMemo(() => pingTable(plan), [plan]);
  useFrame(({ camera }) => {
    const m = ball.current;
    if (!m) return;
    const seconds = ping?.playback.seconds(Date.now()) ?? null;
    let moving = false;
    if (seconds === null) {
      const now = Date.now();
      if (back.playing) {
        Object.assign(back.from, at);
        back.at = now;
        back.playing = false;
      }
      const u = (now - back.at) / 1000 / BALL_BACK;
      if (u < 1) {
        ballBack(back.from, u, at);
        moving = true;
      } else Object.assign(at, BALL_REST);
    } else {
      ballAt(seconds, at);
      back.playing = moving = true;
    }
    m.position.set(table.center[0] + at.a * table.along[0] + at.c * table.across[0], at.y, table.center[1] + at.a * table.along[1] + at.c * table.across[1]);
    if (moving && inSight(camera, m.position.x, m.position.z)) pace?.moved(performance.now());
  });
  return <mesh ref={ball} name="pingpong-ball" geometry={BALL} material={BALL_FINISH} castShadow />;
}
