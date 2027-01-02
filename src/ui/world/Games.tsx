import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferGeometry, Color, Float32BufferAttribute, type Group, type Mesh } from "three";
import type { BuildingPlan } from "./building.ts";
import { inSight } from "./Gym.tsx";
import { DARTS, localPlace, POOL } from "./lounge.ts";
import { PLAYS, type GamePlayback, type GameSeat } from "./games.ts";
export const GameContext = createContext<GamePlayback | null>(null);
export const useGames = () => useContext(GameContext);
import { usePace } from "./Pace.tsx";
import type { Vec2 } from "./spatial.ts";
import { textTexture } from "./label.ts";
import { useTexture } from "./useTexture.ts";

/** Something turned on a lathe, in one mesh: how thick it is and its colour at each place along it, towards +z; a dart's flights with it. */
function turned(along: Array<[z: number, radius: number, color: string]>, sides: number, flights?: { from: number; to: number; out: number; color: string }) {
  const position: number[] = [], color: number[] = [], index: number[] = [], tint = new Color();
  const put = (x: number, y: number, z: number, of: string) => { position.push(x, y, z); tint.set(of).toArray(color, color.length); return position.length / 3 - 1; };
  for (let k = 0; k + 1 < along.length; k++) {
    const [z0, r0] = along[k]!, [z1, r1, of] = along[k + 1]!;
    if (z0 === z1 && r0 === r1) continue;
    const start = position.length / 3;
    for (let s = 0; s <= sides; s++) for (const [z, r] of [[z0, r0], [z1, r1]] as const) put(Math.cos((s / sides) * 2 * Math.PI) * r, Math.sin((s / sides) * 2 * Math.PI) * r, z, of);
    for (let s = 0; s < sides; s++) index.push(start + s * 2, start + s * 2 + 2, start + s * 2 + 1, start + s * 2 + 1, start + s * 2 + 2, start + s * 2 + 3);
  }
  if (flights) for (let k = 0; k < 4; k++) {
    const x = Math.cos((k + 0.5) * Math.PI / 2) * flights.out, y = Math.sin((k + 0.5) * Math.PI / 2) * flights.out, { from, to, color: of } = flights;
    const [a, b, c, d] = [put(0, 0, from, of), put(x, y, from + (to - from) * 0.4, of), put(x, y, to, of), put(0, 0, to, of)];
    index.push(a!, b!, c!, a!, c!, d!, a!, c!, b!, a!, d!, c!);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(position, 3)).setAttribute("color", new Float32BufferAttribute(color, 3)).setIndex(index);
  g.computeVertexNormals();
  return g;
}
/** What moves when somebody plays: the table and the board are furniture (BuildingOffice.tsx, furniture_games.py). Only the active game, in view, asks the pacer for animation. */
export function GamesScene({ plan }: { plan: BuildingPlan }) {
  const playing=[...plan.spots.values()].flatMap(s=>s.game?[s.game]:[]);
  const pool=playing.filter(g=>g.kind==="pool");
  const darts=playing.find(g=>g.kind==="darts");
  // Where each game is in the office; the darts', halfway along the throw.
  const at=(p:Vec2)=>localPlace(plan.lounge.center,plan.lounge.facing,p);
  return <group position={[plan.lounge.center[0],0,plan.lounge.center[1]]} rotation-y={plan.lounge.facing}>
    <group name="lounge-pool" position={[POOL[0],0,POOL[1]]}>
      <PoolPlay seat={pool.length===2?pool[0]!:null} at={at(POOL)}/>
    </group>
    <group name="lounge-darts" position={[DARTS[0],0,DARTS[1]]}>
      <DartPlay seat={darts??null} at={at([DARTS[0],DARTS[1]+1.2])}/>
    </group>
  </group>;
}
function Score({ text, visible }: {text:string; visible:boolean}) {
  const texture=useTexture(()=>textTexture([{text,size:44,color:"#ffe2a1",weight:800}],{width:320,height:80,background:"#243b36",radius:12}),[text]);
  return <sprite visible={visible} position={[0,2.95,0]} scale={[1.5,0.375,1]}><spriteMaterial map={texture} depthWrite={false}/></sprite>;
}
// Every possible score has a cached sprite; frames only toggle visibility, not React state/textures.
function Scores({ seat, kind }: {seat:GameSeat|null; kind:GameSeat["kind"]}) {
  const root=useRef<Group>(null), games=useGames();
  const labels=useMemo(()=>[...new Set(PLAYS[kind].flatMap(play=>play.map(frame=>frame.score)))].filter(Boolean),[kind]);
  useFrame(()=>{const p=seat?games?.frame(seat,Date.now()):null; root.current?.children.forEach((g,i)=>g.visible=!!p?.active&&p.score===labels[i]);});
  return <group name="game-score" ref={root}>{labels.map(text=><Score key={text} text={text} visible={false}/>)}</group>;
}
function PoolPlay({seat,at}:{seat:GameSeat|null;at:Vec2}) {
  const balls=useRef<Array<Mesh|null>>([]), cue=useRef<Group>(null), pace=usePace(), games=useGames();
  // Tip, ferrule, ash, and a dark butt with a ring let in; its tip is at -z, where it strikes.
  const stick=useMemo(()=>turned([[-0.75,0,"#3f7fa6"],[-0.75,0.0115,"#3f7fa6"],[-0.738,0.012,"#3f7fa6"],[-0.715,0.012,"#f3ecdc"],[0.25,0.017,"#d7b788"],[0.262,0.0172,"#c9a25a"],[0.74,0.021,"#4a2f22"],[0.75,0.018,"#2a2624"],[0.75,0,"#2a2624"]],12),[]);
  useEffect(()=>()=>stick.dispose(),[stick]);
  useFrame(({camera})=>{
    const p=seat?games?.frame(seat,Date.now()):null;
    if(p?.active&&inSight(camera,at[0],at[1]))pace?.moved(performance.now());
    const sign=p?.player===1?-1:1;
    balls.current.forEach((b,i)=>{if(!b)return;const q=p?.active?p.balls[i]!:[i*0.2,1.03,i?0:0.7];b.position.set(q[0]!*sign,q[1]!,q[2]!*sign);});
    if(cue.current){cue.current.visible=!!p?.active&&p.lean>0;cue.current.rotation.y=sign===1?0:Math.PI;cue.current.position.z=sign*(1.15+(p?.cue??0));}
  });
  return <>
    {["#f5efe1","#e5a038"].map((c,i)=><mesh name={`pool-ball:${i}`} key={c} ref={m=>{balls.current[i]=m;}}><sphereGeometry args={[0.065,20,14]}/><meshStandardMaterial color={c} roughness={0.2}/></mesh>)}
    <group name="pool-cue" ref={cue} visible={false}><mesh position={[0,1.05,0.3]} geometry={stick}><meshStandardMaterial vertexColors roughness={0.35}/></mesh></group>
    <Scores seat={seat} kind="pool"/>
  </>;
}
function DartPlay({seat,at}:{seat:GameSeat|null;at:Vec2}) {
  const darts=useRef<Array<Group|null>>([]), pace=usePace(), games=useGames();
  // Its point a little way into the board, which is 0.026 in front of where a dart lands.
  const dart=useMemo(()=>turned([[-0.035,0.001,"#b9bcbe"],[0.005,0.0025,"#b9bcbe"],[0.008,0.0075,"#c9a25a"],[0.06,0.0085,"#c9a25a"],[0.066,0.005,"#c9a25a"],[0.21,0.004,"#2b2d2c"]],8,{from:0.13,to:0.215,out:0.045,color:"#ebae48"}),[]);
  useEffect(()=>()=>dart.dispose(),[dart]);
  useFrame(({camera})=>{const p=seat?games?.frame(seat,Date.now()):null;if(p?.active&&inSight(camera,at[0],at[1]))pace?.moved(performance.now());darts.current.forEach((g,i)=>{if(!g)return; const q=p?.active?p.darts[i]:null;g.visible=!!q;if(q)g.position.set(...q);});});
  return <>{[0,1,2].map(i=><group name={`dart:${i}`} key={i} ref={g=>{darts.current[i]=g;}} visible={false}>
    <mesh geometry={dart}><meshStandardMaterial vertexColors roughness={0.4}/></mesh>
  </group>)}<Scores seat={seat} kind="darts"/></>;
}
