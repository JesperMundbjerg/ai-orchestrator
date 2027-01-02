// One court's match as drawn: four athletes and the ball over the sand, with blob shadows and a
// puff of sand where someone dives or lands, and the court's scoreboard. rally.ts says where
// everything is at each moment, match.ts what the score is; this only draws them. Five draw calls
// at most (RALLY_BUDGET): the athletes are one crowd of the world's people (people/crowd.ts; who they
// are and how they follow the rally is athletePeople.ts), then the ball, the shadows and the sand; and the scoreboard's face, one quad with a small canvas
// texture repainted only when the score (or the serve) changes, never per frame.
//
// Mount it under the region's scene root so the region's budget counts it. `court` places the
// court's frame (rally.ts) in the parent's: its centre on the sand at (x, y, z), turned by yaw
// about y (three's rotation.y; local z is the court's length); `outer` is the court's scorer's side
// (local x sign), where its scoreboard stands (scoreboard.ts) and the teams walk round the post.
// While `active` is false the players are hidden and do no work, and the board keeps what it last
// showed; while true it asks the pacer for frames, as the players always move.
//
// Sunbathers: up to twelve people lying on the region's loungers (athleteSun.ts poses them), another
// crowd of the same people, and soft shadows on the cushions; two
// draw calls (SUNBATHERS_BUDGET). Their idle motion is slow, so they ask only for ambling frames.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useState } from "react";
import { CanvasTexture, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, Quaternion, SRGBColorSpace, Vector3, type PerspectiveCamera } from "three";
import { usePace } from "../../Pace.tsx";
import { hazed } from "../../wilds/haze.ts";
import { BONE, BONES } from "./athlete.ts";
import { Crowd, type Person } from "../../people/crowd.ts";
import { PEOPLE } from "../../people/model.ts";
import { shadowDisc, shadowMaterial } from "../../people/shadow.ts";
import { follow, player, sunbather, things } from "./athletePeople.ts";
import { ballGeometry, clodGeometry } from "./athleteShapes.ts";
import { LOUNGER_TOP, SUN_LOOKS, SUN_MAX, sunPose, SUNBATHERS_BUDGET as SUN_BUDGET } from "./athleteSun.ts";
import { matchAt, newState, type MatchState } from "./match.ts";
import { CLODS, makeRally, newFrame, PLAYERS, PUFF_LIFE, PUFFS, rallyAt, RALLY_BUDGET as BUDGET, type RallyScript } from "./rally.ts";
import { BOARD, BOARD_PX, boardKey, paintBoard, scoreboardPlace } from "./scoreboard.ts";

export const RALLY_BUDGET = BUDGET;
export const SUNBATHERS_BUDGET = SUN_BUDGET;

export interface RallyProps {
  court: { x: number; y: number; z: number; yaw: number };
  seed: number;
  /** The court's scorer's side (local x sign): its scoreboard and the way round the post. */
  outer?: 1 | -1;
  active: boolean;
}

// Shared by every rally: built on first use, kept for the page's life like the office's own shapes.
let shared: { ball: ReturnType<typeof ballGeometry>; shadow: ReturnType<typeof shadowDisc>; clod: ReturnType<typeof clodGeometry> } | null = null;
const shapes = () => (shared ??= { ball: ballGeometry(), shadow: shadowDisc(), clod: clodGeometry() });

/** A crowd of the world's people (people/), once their model is here and its shader is ready; null until then. */
function useCrowd(wanted: boolean, name: string, make: () => Person[]): Crowd | null {
  const { gl, camera, scene, invalidate } = useThree();
  const [crowd, setCrowd] = useState<Crowd | null>(null);
  // Asked for the first time somebody is to be seen, and then kept.
  const [asked, setAsked] = useState(wanted);
  if (wanted && !asked) setAsked(true);
  useEffect(() => {
    if (!asked) return;
    let gone = false, made: Crowd | null = null;
    PEOPLE.use(gl).then((model) => {
      if (gone) return;
      made = new Crowd(model, make(), name);
      return made.warm(gl, camera, scene).then(() => { if (!gone) { setCrowd(made); invalidate(); } });
    }).catch((error: unknown) => console.error("the people model did not load", error));
    return () => { gone = true; setCrowd(null); made?.dispose(); PEOPLE.release(); };
  }, [asked, make, name, gl, camera, scene, invalidate]);
  return crowd;
}

interface Board { mesh: Mesh; paint: (s: MatchState) => void; key: number }
interface Drawing { root: Group; group: Group; ball: Mesh; shadows: InstancedMesh; puff: InstancedMesh; board: Board; dispose: () => void }

/** The scoreboard's face: one quad in front of its frame (court.ts), its canvas painted on change. */
function buildBoard(script: RallyScript) {
  const canvas = document.createElement("canvas");
  canvas.width = BOARD_PX.width; canvas.height = BOARD_PX.height;
  const g = canvas.getContext("2d")!;
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  const teams = [0, 2].map((p) => ({ kit: script.looks[p]!.kit, trim: script.looks[p]!.trim })) as [{ kit: string; trim: string }, { kit: string; trim: string }];
  const geometry = new PlaneGeometry(BOARD.width, BOARD.height);
  const material = hazed(new MeshBasicMaterial({ map }), "any");
  const mesh = new Mesh(geometry, material);
  mesh.name = "Beach rally — scoreboard";
  const place = scoreboardPlace(script.outer);
  mesh.position.set(place.x, place.y, place.z);
  mesh.rotation.y = place.yaw;
  // Just in front of the frame's back, along the face's own +z.
  mesh.translateZ(0.034);
  const board: Board = { mesh, key: -1, paint: (s) => { paintBoard(g, s, teams); map.needsUpdate = true; } };
  return { board, dispose: () => { geometry.dispose(); material.dispose(); map.dispose(); } };
}

function build(script: RallyScript): Drawing {
  const geo = shapes();
  const group = new Group();
  group.name = "Beach rally";
  group.visible = false;
  const ballMaterial = hazed(new MeshStandardMaterial({ vertexColors: true, roughness: 0.45 }), "any");
  const ball = new Mesh(geo.ball, ballMaterial);
  ball.name = "Beach rally — ball";
  ball.frustumCulled = false;
  const shadow = shadowMaterial();
  const shadows = new InstancedMesh(geo.shadow, shadow.material, PLAYERS + 1);
  shadows.name = "Beach rally — shadows";
  shadows.frustumCulled = false;
  shadows.renderOrder = 1;
  const sandMaterial = hazed(new MeshStandardMaterial({ color: "#d9bd8c", roughness: 1, flatShading: true }), "any");
  const puff = new InstancedMesh(geo.clod, sandMaterial, PUFFS * CLODS);
  puff.name = "Beach rally — sand";
  puff.frustumCulled = false;
  puff.visible = false;
  group.add(ball, shadows, puff);
  // The board stays shown while the players are hidden, with what it last showed.
  const face = buildBoard(script);
  const root = new Group();
  root.name = "Beach match";
  root.add(group, face.board.mesh);
  return {
    root, group, ball, shadows, puff, board: face.board,
    dispose: () => { ballMaterial.dispose(); shadow.material.dispose(); shadow.alpha.dispose(); sandMaterial.dispose(); shadows.dispose(); puff.dispose(); face.dispose(); },
  };
}

/** Four athletes playing a 2 vs 2 match on one court, the ball, and the court's scoreboard. */
export function Rally({ court, seed, outer = 1, active }: RallyProps) {
  const pace = usePace(), { gl, camera } = useThree();
  const script = useMemo(() => makeRally(seed, { outer }), [seed, outer]);
  const drawing = useMemo(() => build(script), [script]);
  useEffect(() => () => drawing.dispose(), [drawing]);
  const crowd = useCrowd(active, "Beach rally — athletes", useMemo(() => () => script.looks.map(player), [script]));
  useEffect(() => { if (crowd) drawing.group.add(crowd.mesh); return () => { crowd?.mesh.removeFromParent(); }; }, [crowd, drawing]);
  const scratch = useMemo(() => ({ place: new Matrix4(), frame: newFrame(), state: newState(), o: new Object3D(), axis: new Vector3(), zero: new Matrix4().makeScale(0, 0, 0) }), []);
  /** The score now onto the board, if it changed. */
  const scoreAt = (t: number) => {
    const s = matchAt(script, t, scratch.state), key = boardKey(s), b = drawing.board;
    if (key !== b.key) { b.key = key; b.paint(s); }
  };
  useEffect(() => scoreAt(performance.now() / 1000), [drawing]);
  useFrame(() => {
    const d = drawing;
    d.group.visible = active;
    if (!active) return;
    const now = performance.now();
    const { frame, o, axis, zero } = scratch;
    rallyAt(script, now / 1000, frame);
    scoreAt(now / 1000);
    // Each player in view, posed as the rally moves them.
    if (crowd) {
      crowd.from(camera as PerspectiveCamera, gl);
      for (let p = 0; p < PLAYERS; p++) {
        const at = p * BONES * 16, scale = script.looks[p]!.scale;
        if (!crowd.look(p, frame.bones[at + 12]!, frame.bones[at + 13]!, frame.bones[at + 14]!, 1.5)) continue;
        follow(crowd.figure(p), frame.bones, at, scale);
        crowd.write(p, scratch.place.makeScale(scale, scale, scale));
      }
    }
    // The ball and its spin.
    d.ball.position.set(frame.ball[0]!, frame.ball[1]!, frame.ball[2]!);
    axis.set(frame.spin[0]!, frame.spin[1]!, frame.spin[2]!);
    d.ball.quaternion.setFromAxisAngle(axis, frame.spin[3]!);
    // Shadows under each athlete's pelvis and under the ball, wider and fainter the higher they are.
    for (let p = 0; p <= PLAYERS; p++) {
      const at = p * BONES * 16 + BONE.pelvis * 16;
      const x = p < PLAYERS ? frame.bones[at + 12]! : frame.ball[0]!, z = p < PLAYERS ? frame.bones[at + 14]! : frame.ball[2]!;
      const h = p < PLAYERS ? Math.max(0, frame.bones[at + 13]! - 0.9) : frame.ball[1]!;
      const r = p < PLAYERS ? 0.36 + h * 0.2 : 0.1 + h * 0.03;
      o.position.set(x, 0.012, z); o.rotation.set(0, 0, 0); o.scale.set(r, 1, r * (p < PLAYERS ? 1.15 : 1)); o.updateMatrix();
      d.shadows.setMatrixAt(p, o.matrix);
    }
    d.shadows.instanceMatrix.needsUpdate = true;
    // The sand puffs: clods thrown out and falling back.
    let any = false;
    for (let j = 0; j < PUFFS; j++) {
      const age = frame.puffs[j * 4 + 2]!, size = frame.puffs[j * 4 + 3]!;
      for (let c = 0; c < CLODS; c++) {
        const i = j * CLODS + c;
        if (age < 0) { d.puff.setMatrixAt(i, zero); continue; }
        any = true;
        const a = (c / CLODS) * Math.PI * 2 + j * 0.9, v = (0.9 + (c % 3) * 0.45) * size, up = (1.4 + (c % 2) * 0.9) * size;
        const y = Math.max(0.02, up * age - 4.9 * age * age);
        o.position.set(frame.puffs[j * 4]! + Math.cos(a) * v * age, y, frame.puffs[j * 4 + 1]! + Math.sin(a) * v * age);
        o.rotation.set(age * 6 + c, c, 0);
        const s = 0.07 * (0.6 + size * 0.6) * (1 - age / PUFF_LIFE);
        o.scale.set(s, s * 0.7, s); o.updateMatrix();
        d.puff.setMatrixAt(i, o.matrix);
      }
    }
    d.puff.visible = any;
    d.puff.instanceMatrix.needsUpdate = true;
    pace?.moved(now);
  });
  return <primitive object={drawing.root} position={[court.x, court.y, court.z]} rotation={[0, court.yaw, 0]} />;
}

export interface SunbathersProps {
  /** Loungers, in the parent's frame: each figure lies along local z, head towards +z, on a surface at y + 0.4. */
  spots: { x: number; y: number; z: number; yaw: number }[];
  active: boolean;
}

interface SunDrawing { group: Group; shadows: InstancedMesh; dispose: () => void }

const everybody = () => SUN_LOOKS.map(sunbather);

function buildSun(): SunDrawing {
  const group = new Group();
  group.name = "Beach sunbathers";
  group.visible = false;
  const shadow = shadowMaterial("#3a2a18", 0.3);
  const shadows = new InstancedMesh(shapes().shadow, shadow.material, SUN_MAX);
  shadows.name = "Beach sunbathers — shadows";
  shadows.frustumCulled = false;
  shadows.renderOrder = 1;
  group.add(shadows);
  return { group, shadows, dispose: () => { shadow.material.dispose(); shadow.alpha.dispose(); shadows.dispose(); } };
}

/** Up to twelve people lying on sun loungers, one on each spot, idling in the sun. */
export function Sunbathers({ spots, active }: SunbathersProps) {
  const pace = usePace(), { gl, camera } = useThree();
  const scratch = useMemo(() => ({ bones: new Float32Array(BONES * 16), place: new Matrix4(), turn: new Quaternion(), at: new Vector3(), size: new Vector3(), up: new Vector3(0, 1, 0) }), []);
  const crowd = useCrowd(active && spots.length > 0, "Beach sunbathers — figures", everybody);
  const drawing = useMemo(buildSun, []);
  useEffect(() => () => drawing.dispose(), [drawing]);
  useEffect(() => { if (crowd) drawing.group.add(crowd.mesh); return () => { crowd?.mesh.removeFromParent(); }; }, [crowd, drawing]);
  const count = Math.min(spots.length, SUN_MAX);
  // The shadows on the loungers only move with the spots.
  useEffect(() => {
    const o = new Object3D();
    for (let i = 0; i < count; i++) {
      const s = spots[i]!;
      o.position.set(s.x, s.y + LOUNGER_TOP + 0.004, s.z); o.rotation.set(0, s.yaw, 0); o.scale.set(0.24, 1, 0.85); o.updateMatrix();
      drawing.shadows.setMatrixAt(i, o.matrix);
    }
    drawing.shadows.count = count;
    drawing.shadows.instanceMatrix.needsUpdate = true;
  }, [drawing, spots, count]);
  useFrame(() => {
    drawing.group.visible = active && count > 0;
    if (!drawing.group.visible) return;
    const now = performance.now(), t = now / 1000;
    if (crowd) {
      const { bones, place, turn, at, size, up } = scratch;
      crowd.from(camera as PerspectiveCamera, gl);
      for (let i = 0; i < SUN_MAX; i++) {
        const s = spots[i], look = SUN_LOOKS[i]!;
        if (!s || i >= count) { crowd.show(i, false); continue; }
        if (!crowd.look(i, s.x, s.y + 0.5, s.z, 1.3)) continue;
        sunPose(look, t, 0, 0, 0, 0, bones, 0);
        const body = crowd.figure(i);
        follow(body, bones, 0, look.scale);
        things(body, bones, 0, look);
        crowd.write(i, place.compose(at.set(s.x, s.y, s.z), turn.setFromAxisAngle(up, s.yaw), size.setScalar(look.scale)));
      }
    }
    pace?.ambled(now);
  });
  return <primitive object={drawing.group} />;
}
