import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BoxGeometry, Color, CylinderGeometry, Euler, IcosahedronGeometry, Matrix4, Quaternion, Vector3, type BufferGeometry, type Group, type InstancedMesh, type MeshStandardMaterial } from "three";
import type { WorldAgent } from "../../shared/types.ts";
import { choosePictures, onFloor, pieceModel, pieceParts, roundAt, stageAt, STAGES, startSeconds, stationModels, stationParts, type Craft, type Hung, type Part, type Shape, type Station, type Stuff } from "./crafts.ts";
import { CraftBatch, forgetCrafts, loadCrafts, loadTools, restoreCrafts, settleCrafts, type Standing, type Tools } from "./crafts/batch.ts";

// The team rooms' craft stations. Every station and piece is drawn by one batched mesh from the
// models of crafts.glb (crafts/batch.ts); until they are here, today's plain shapes stand in, as a few
// instanced meshes. A piece is drawn anew only when it grows a stage, and a potter's wheel and a turner's
// lathe turn while they work.

const GEOMETRY: Record<Shape, BufferGeometry> = {
  box: new BoxGeometry(1, 1, 1),
  round: new CylinderGeometry(0.5, 0.5, 1, 18),
  ball: new IcosahedronGeometry(0.5, 2),
};

const STUFF: Record<Stuff, { roughness: number; metalness?: number }> = {
  wood: { roughness: 0.6 },
  matte: { roughness: 0.85 },
  metal: { roughness: 0.4, metalness: 0.35 },
  clay: { roughness: 0.95 },
  cloth: { roughness: 0.9 },
};

/** How fast they turn (radians a second): slow enough to be seen turning in the few frames a second a resting office draws. */
const TURNS = { wheel: 7, lathe: 11 };

/** How many seconds each station's maker has put in, kept while the office is open, across layouts. */
const worked = new Map<string, number>();
const secondsOn = (s: Station) => worked.get(s.key) ?? startSeconds(s);

/** What stands on each painter's easel, kept as long. */
const hung = new Map<string, Hung>();
const paint = (painters: Station[]) => choosePictures(painters, (s) => roundAt("painting", secondsOn(s)), hung);
/** The model of a station's piece as it stands. */
const pieceOf = (s: Station, stage: number) => pieceModel(s.craft, s.lead, stage, s.seed, hung.get(s.key)?.picture);

/** A part on a station, placed on the floor. */
interface Placed {
  part: Part;
  station: Station;
}

/** Whose maker is working, looked up each frame, so only told apart again when someone starts or stops. */
type Busy = RefObject<Set<string>>;

export function Crafts({ stations: given, agents }: { stations: Station[]; agents: Map<string, WorldAgent> }) {
  // The plan is made again whenever the world changes; the stations are only drawn again when one moves or changes hands.
  const same = useRef<{ sign: string; stations: Station[] }>({ sign: "", stations: [] });
  const sign = given.map((s) => `${s.key}@${s.desk.pos[0].toFixed(3)},${s.desk.pos[1].toFixed(3)},${s.desk.facing.toFixed(3)},${s.desk.scale}:${s.craft}`).join("|");
  if (sign !== same.current.sign) same.current = { sign, stations: given };
  const stations = same.current.stations;
  const busy = useRef<Set<string>>(new Set());
  busy.current = new Set([...agents.values()].filter((a) => a.status === "working").map((a) => a.id));

  const gl = useThree((s) => s.gl);
  const [batch, setBatch] = useState<CraftBatch | null>(null);
  useEffect(() => {
    let made: CraftBatch | null = null, gone = false;
    void loadCrafts().then(async (pack) => {
      if (!pack || gone) return;
      await settleCrafts(pack, gl);
      if (!gone) setBatch((made = new CraftBatch(pack)));
    });
    const restored = () => void restoreCrafts(gl);
    gl.domElement.addEventListener("webglcontextrestored", restored);
    return () => {
      gone = true;
      gl.domElement.removeEventListener("webglcontextrestored", restored);
      (made?.material as MeshStandardMaterial | undefined)?.dispose();
      made?.dispose();
      forgetCrafts();
    };
  }, [gl]);
  const [drawn, plain] = useMemo(() => {
    const has = (s: Station) => !!batch?.models[stationModels(s.craft, s.lead)[0]!.name];
    return [stations.filter(has), stations.filter((s) => !has(s))];
  }, [batch, stations]);
  return (
    <group>
      {batch ? <Modelled batch={batch} stations={drawn} busy={busy} /> : null}
      {plain.length ? <StandIns stations={plain} busy={busy} /> : null}
    </group>
  );
}

/** Puts this frame's time in for a maker at work. Still, the office is drawn a few times a second; a longer gap (a hidden tab) does not count. */
function work(s: Station, busy: Busy, dt: number): boolean {
  const id = s.desk.occupantId;
  if (!id || !busy.current.has(id)) return false;
  worked.set(s.key, secondsOn(s) + Math.min(dt, 0.5));
  return true;
}

/** Every station and its piece in the one batched mesh. */
function Modelled({ batch, stations, busy }: { batch: CraftBatch; stations: Station[]; busy: Busy }) {
  const places = useRef<Array<{ station: Station; stage: number; piece: Standing; turning: Standing[]; angle: number }>>([]);
  const painters = useRef<Station[]>([]);
  const shown = useRef<number | null>(null);
  useLayoutEffect(() => {
    batch.clearStations();
    painters.current = stations.filter((s) => s.craft === "painting");
    paint(painters.current);
    places.current = stations.map((station) => {
      const own = stationModels(station.craft, station.lead).map((m) => batch.stand(m, station.desk));
      const stage = stageAt(station.craft, secondsOn(station));
      const piece = batch.stand(pieceOf(station, stage), station.desk);
      return { station, stage, piece, turning: [...own, piece].filter((s) => s.model.turns), angle: 0 };
    });
  }, [batch, stations]);
  useFrame((_, dt) => {
    for (const p of places.current) {
      const working = work(p.station, busy, dt);
      if (working || shown.current !== null) {
        const stage = shown.current === null ? stageAt(p.station.craft, secondsOn(p.station)) : Math.min(shown.current, STAGES[p.station.craft]);
        if (stage !== p.stage) {
          p.stage = stage;
          // A painter who begins anew chooses what.
          if (stage === 0 && shown.current === null && p.station.craft === "painting") paint(painters.current);
          batch.become(p.piece, pieceOf(p.station, stage));
        }
      }
      if (working && p.turning.length) {
        p.angle = (p.angle + Math.min(dt, 0.5) * TURNS[p.station.craft === "woodturning" ? "lathe" : "wheel"]) % (Math.PI * 2);
        for (const s of p.turning) batch.turn(s, p.angle);
      }
    }
  });
  // The browser check's hook (test/crafts.browser.mjs): every piece held at a stage, and what the mesh draws.
  useEffect(() => {
    if (!new URLSearchParams(location.search).has("wildsMeasure")) return;
    const api = {
      ready: true,
      stage: (n: number | null) => {
        shown.current = n;
        if (n === null) for (const p of places.current) batch.become(p.piece, pieceOf(p.station, (p.stage = stageAt(p.station.craft, secondsOn(p.station)))));
      },
      /** Every canvas with this picture, as far as it has come. */
      picture: (n: number) => {
        for (const p of places.current) if (p.station.craft === "painting") batch.become(p.piece, pieceModel("painting", p.station.lead, p.stage, 0, n));
      },
      hung: () => painters.current.map((s) => hung.get(s.key)!.picture),
      cost: () => ({ stations: places.current.length, standing: batch.standing.length, visible: batch.standing.filter((s) => s.visible).length, simple: batch.standing.filter((s) => s.simple).length, models: Object.fromEntries(Object.entries(batch.models).map(([k, r]) => [k, [r[3] / 3, r[7] / 3]])) }),
    };
    Object.assign(window, { __crafts: api });
    return () => void Reflect.deleteProperty(window, "__crafts");
  }, [batch]);
  return <primitive object={batch} />;
}

/** The plain shapes: every part of one shape and stuff, however many stations there are, is one draw call. */
function StandIns({ stations, busy }: { stations: Station[]; busy: Busy }) {
  const fixed = useMemo(() => stations.flatMap((station) => stationParts(station.craft, station.lead).map((part) => ({ part, station }))), [stations]);
  const [stages, setStages] = useState<number[]>([]);
  useFrame((_, dt) => {
    let grown = stages.length !== stations.length;
    stations.forEach((s, i) => {
      if (work(s, busy, dt) || grown) grown ||= stageAt(s.craft, secondsOn(s)) !== stages[i];
    });
    if (grown) setStages(stations.map((s) => stageAt(s.craft, secondsOn(s))));
  });
  const pieces = useMemo(() => stations.flatMap((station, i) => pieceParts(station.craft, station.lead, stages[i] ?? 0, station.seed).map((part) => ({ part, station }))), [stations, stages]);
  return (
    <group>
      <PartMeshes placed={fixed} busy={busy} />
      <PartMeshes placed={pieces} busy={busy} />
    </group>
  );
}

/** Parts grouped by shape and stuff, one instanced mesh a group. */
function PartMeshes({ placed, busy }: { placed: Placed[]; busy: RefObject<Set<string>> }) {
  const groups = useMemo(() => {
    const out = new Map<string, Placed[]>();
    for (const p of placed) {
      const k = `${p.part.shape}:${p.part.stuff}`;
      out.set(k, [...(out.get(k) ?? []), p]);
    }
    return [...out.entries()];
  }, [placed]);
  return (
    <group>
      {groups.map(([k, list]) => (
        <Instanced key={`${k}:${list.length}`} placed={list} busy={busy} />
      ))}
    </group>
  );
}

const matrix = new Matrix4();
const position = new Vector3();
const quaternion = new Quaternion();
const scale = new Vector3();
const euler = new Euler(0, 0, 0, "YXZ");

/** Where a part stands on the floor: its station's place and turn, and the station's scale across the floor. */
function place(p: Placed, spin: number) {
  const { part, station } = p;
  const { desk } = station;
  let [x, , z] = part.at;
  if (spin) [x, z] = [x * Math.cos(spin) + z * Math.sin(spin), -x * Math.sin(spin) + z * Math.cos(spin)];
  const [wx, wz] = onFloor(desk, [x, z]);
  position.set(wx, part.at[1], wz);
  euler.set(part.tilt ?? 0, desk.facing + (part.turn ?? 0) + spin, part.roll ?? 0);
  quaternion.setFromEuler(euler);
  scale.set(part.size[0] * desk.scale, part.size[1], part.size[2] * desk.scale);
  return matrix.compose(position, quaternion, scale);
}

function Instanced({ placed, busy }: { placed: Placed[]; busy: RefObject<Set<string>> }) {
  const ref = useRef<InstancedMesh>(null);
  const { shape, stuff } = placed[0]!.part;
  const spinning = useMemo(() => placed.map((p, i) => (p.part.spin ? i : -1)).filter((i) => i >= 0), [placed]);
  useLayoutEffect(() => {
    const mesh = ref.current!;
    const color = new Color();
    placed.forEach((p, i) => {
      mesh.setMatrixAt(i, place(p, 0));
      mesh.setColorAt(i, color.set(p.part.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [placed]);
  // The wheels of potters at work turn.
  const spin = useRef(new Map<number, number>());
  useFrame((_, dt) => {
    const mesh = ref.current;
    if (!mesh || !spinning.length) return;
    let moved = false;
    for (const i of spinning) {
      const p = placed[i]!;
      if (!p.station.desk.occupantId || !busy.current?.has(p.station.desk.occupantId)) continue;
      const a = (spin.current.get(i) ?? 0) + Math.min(dt, 0.5) * 7;
      spin.current.set(i, a);
      mesh.setMatrixAt(i, place(p, a));
      moved = true;
    }
    if (moved) mesh.instanceMatrix.needsUpdate = true;
  });
  const look = STUFF[stuff];
  return (
    <instancedMesh ref={ref} args={[GEOMETRY[shape], undefined, placed.length]} castShadow receiveShadow>
      <meshStandardMaterial roughness={look.roughness} metalness={look.metalness ?? 0} />
    </instancedMesh>
  );
}

/**
 * What a maker holds in their right hand while they work, in the hand's frame (the arm hangs
 * along -y, the hand at its end): a saw or a hammer, a brush, a mallet, a turning gouge; a potter's
 * hands are on the clay. `hammer` is shown instead of `saw` while a woodworker hammers.
 */
export function HandTool({ craft, tool, saw, hammer }: { craft: Craft; tool: RefObject<Group | null>; saw: RefObject<Group | null>; hammer: RefObject<Group | null> }) {
  const [tools, setTools] = useState<Tools | null>(null);
  useEffect(() => {
    let gone = false;
    void loadTools().then((t) => void (gone || setTools(t)));
    return () => void (gone = true);
  }, []);
  // Shared by everyone who holds one, so never disposed with one of them.
  const held = (name: string) => (tools ? <mesh geometry={tools.geometry.get(`tool-${name}`)} material={tools.material} dispose={null} /> : null);
  return (
    <group ref={tool} position={[0, -0.56, 0]} visible={false}>
      {craft === "woodwork" ? (
        <>
          <group ref={saw}>{held("saw")}</group>
          <group ref={hammer} visible={false}>{held("hammer")}</group>
        </>
      ) : craft === "painting" ? held("brush") : craft === "sculpture" ? held("mallet") : craft === "woodturning" ? held("gouge") : null}
    </group>
  );
}

/** How a maker's arms move at their craft, t in seconds: the rotations of the left and right arm (about x, then z) and the lean of the upper body. */
export function craftPose(craft: Craft, t: number): { left: [number, number]; right: [number, number]; lean: number; hammering: boolean } {
  switch (craft) {
    case "woodwork": {
      // Saw a while, then hammer a while.
      const hammering = t % 10 > 6;
      if (hammering) return { left: [-0.75, 0.1], right: [-1.25 - Math.max(0, Math.sin(t * 7)) * 0.7, 0], lean: 0.15, hammering };
      return { left: [-0.8, 0.15], right: [-0.95 + Math.sin(t * 6) * 0.28, 0], lean: 0.12 + Math.sin(t * 6) * 0.04, hammering };
    }
    case "painting":
      // The brush on the canvas in short strokes, the palette held in the left hand.
      return { left: [-0.65, 0.2], right: [-1.35 + Math.sin(t * 3.1) * 0.12, -0.1 + Math.sin(t * 1.7) * 0.18], lean: 0.02, hammering: false };
    case "pottery":
      // Bent over the wheel, both hands on the clay.
      return { left: [-0.95 + Math.sin(t * 2) * 0.03, 0.2], right: [-0.95 + Math.sin(t * 2 + 1) * 0.03, -0.2], lean: 0.32, hammering: false };
    case "sculpture":
      // A chisel held to the stone, the mallet tapping it.
      return { left: [-1.2, 0.15], right: [-1.15 - Math.max(0, Math.sin(t * 6)) * 0.45, -0.2], lean: 0.08, hammering: false };
    case "woodturning": {
      // The gouge on the rest, its handle low in one hand and the other over its blade, drawn slowly along the piece and back.
      const along = Math.sin(t * 0.8) * 0.08, press = Math.sin(t * 2.3) * 0.015;
      return { left: [-0.9 + press, 0.52 + along], right: [-0.72 + press, -0.36 + along], lean: 0.16, hammering: false };
    }
  }
}
