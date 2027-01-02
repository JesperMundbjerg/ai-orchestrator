import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { BoxGeometry, Color, Object3D, type InstancedMesh } from "three";
import { place, type Room } from "./building.ts";
import { furnitureMaterial } from "./furniture/material.ts";
import { furnitureModel } from "./furniture/model.ts";
import { Shell, type Finish as Surface, type Stuff } from "./furniture/shell.ts";
import type { Model, Placed } from "./furniture/placed.ts";
import type { Planter, Pot } from "./garden/indoor.ts";
import type { Vec2 } from "./spatial.ts";

// The building and what is plainly built in it: floors, walls, cabinets and planters as one mesh in the furniture's stuffs, and
// its glass as a few instanced ones. Modelled pieces are furniture/Pieces.tsx's. Everything is put down on the floor by `Kit`.

export type Finish = "white" | "wood" | "metal" | "fabric" | "screen" | "pot" | "wall" | "frame" | "window" | "glass" | "frosted";

export interface Piece {
  at: [number, number, number];
  size: [number, number, number];
  yaw: number;
  color?: string;
  /** Another stuff than its finish has. */
  stuff?: Stuff;
}

export type Pieces = Record<Finish, Piece[]>;

/** What is solid, made of the furniture's stuffs: one mesh for all of it (furniture/shell.ts). */
const SOLID: Partial<Record<Finish, Surface>> = {
  white: { stuff: "plaster", color: "#f4efe4", roughness: 0.7, chamfer: 0.006, relief: 0.5 },
  wood: { stuff: "oak", color: "#ffffff", roughness: 0.55, chamfer: 0.005 },
  metal: { stuff: "metal", color: "#4b4d50", roughness: 0.5, chamfer: 0.004 },
  fabric: { stuff: "weave", color: "#ffffff", roughness: 0.95, chamfer: 0.006 },
  pot: { stuff: "speckle", color: "#efe7da", roughness: 0.5, chamfer: 0.008 },
  wall: { stuff: "plaster", color: "#f3ecdf", roughness: 0.95 },
  frame: { stuff: "metal", color: "#8b8378", roughness: 0.55 },
};

/** What is seen through, or shines of itself: an instanced mesh each. */
const FINISH: Partial<Record<Finish, { color: string; roughness: number; basic?: boolean; opacity?: number; glow?: number }>> = {
  screen: { color: "#ffffff", roughness: 1, basic: true },
  window: { color: "#d6ecff", roughness: 0.05, opacity: 0.45, glow: 0.55 },
  glass: { color: "#d9ecf8", roughness: 0.05, opacity: 0.18 },
  frosted: { color: "#ffffff", roughness: 0.6, opacity: 0.55 },
};

/** Something level laid on the floor: a floor itself, a carpet or a rug, `half` its sides across and deep. */
export interface Laid { pos: Vec2; yaw: number; half: Vec2; y: number; surface?: Surface; rug?: [string, string, string, string] }

/** Collects the boxes of the furniture, each placed in the frame of the thing it belongs to. */
export class Kit {
  pieces: Pieces = { white: [], wood: [], metal: [], fabric: [], screen: [], pot: [], wall: [], frame: [], window: [], glass: [], frosted: [] };

  /** The potted plants and the planters' greenery, which garden/Plants.tsx draws. */
  pots: Pot[] = [];
  planters: Planter[] = [];

  /** Floors, carpets and rugs. */
  laid: Laid[] = [];

  /** The modelled pieces, which furniture/Pieces.tsx draws. */
  models: Placed[] = [];

  /** A modelled piece in the frame at `pos` turned by `yaw`, itself turned by `turn` in it. */
  put(model: Model, pos: Vec2, yaw: number, at: Vec2 = [0, 0], turn = 0, color?: string, y = 0) {
    this.models.push({ model, pos: place(pos, yaw, at), yaw: yaw + turn, ...(color ? { color } : {}), ...(y ? { y } : {}) });
  }

  /** A frame on the floor at `pos`, turned by `yaw`: `box` then takes coordinates in it. */
  at(pos: Vec2, yaw: number) {
    const add = (finish: Finish, [x, y, z]: [number, number, number], size: [number, number, number], turn = 0, color?: string, stuff?: Stuff) => {
      const [wx, wz] = place(pos, yaw, [x, z]);
      this.pieces[finish].push({ at: [wx, y, wz], size, yaw: yaw + turn, color, stuff });
    };
    return add;
  }

  /** A potted plant in the frame at `pos` turned by `yaw`, growing `height` above its pot's soil. */
  plant(pos: Vec2, yaw: number, at: Vec2, height = 1.2) {
    this.pots.push({ pos: place(pos, yaw, at), height });
  }

  /** A room's own frame: +z towards the hall. */
  in(room: Room) {
    return this.at(room.center, room.facing);
  }
}

/** Everything solid as one mesh, and every finish that is not as one instanced mesh. Give it the same pieces while nothing has moved. */
export function Furniture({ pieces, laid }: { pieces: Pieces; laid: Laid[] }) {
  const shell = useMemo(() => {
    const s = new Shell();
    for (const l of laid) {
      if (l.rug) s.rug(l.pos, l.yaw, l.half[0] * 2, l.half[1] * 2, l.y, l.rug);
      else s.flat(l.pos, l.yaw, [-l.half[0], -l.half[1], l.half[0], l.half[1]], l.y, l.surface!);
    }
    for (const f of Object.keys(SOLID) as Finish[]) {
      const surface = SOLID[f]!;
      for (const p of pieces[f]) s.box(p.at, p.size, p.yaw, { ...surface, ...(p.color ? { color: p.color } : {}), 
        // Wood of another colour than its own is painted.
        ...(p.stuff ? { stuff: p.stuff } : f === "wood" && p.color ? { stuff: "plaster" } : {}) });
    }
    return s.geometry();
  }, [pieces, laid]);
  useEffect(() => () => shell.dispose(), [shell]);
  const material = useMemo(() => furnitureModel && furnitureMaterial(furnitureModel, false), []);
  useEffect(() => () => material?.dispose(), [material]);
  return (
    <group>
      {material ? <mesh name="building" geometry={shell} material={material} castShadow receiveShadow /> : null}
      {(Object.keys(FINISH) as Finish[]).map((f) => (pieces[f].length ? <Boxes key={`${f}:${pieces[f].length}`} finish={f} pieces={pieces[f]} /> : null))}
    </group>
  );
}

const unitBox = new BoxGeometry(1, 1, 1);

function Boxes({ finish, pieces }: { finish: Finish; pieces: Piece[] }) {
  const ref = useRef<InstancedMesh>(null);
  const look = FINISH[finish]!;
  useLayoutEffect(() => {
    const mesh = ref.current!;
    const o = new Object3D();
    const color = new Color();
    pieces.forEach((p, i) => {
      o.position.set(...p.at);
      o.rotation.set(0, p.yaw, 0);
      o.scale.set(...p.size);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
      mesh.setColorAt(i, color.set(p.color ?? look.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [pieces, look]);
  return (
    <instancedMesh ref={ref} args={[unitBox, undefined, pieces.length]}>
      {look.basic ? (
        <meshBasicMaterial toneMapped={false} />
      ) : (
        <meshStandardMaterial roughness={look.roughness} transparent={look.opacity !== undefined} opacity={look.opacity ?? 1} depthWrite={look.opacity === undefined} emissive={look.color} emissiveIntensity={look.glow ?? 0} />
      )}
    </instancedMesh>
  );
}
