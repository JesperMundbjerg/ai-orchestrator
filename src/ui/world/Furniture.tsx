import { useLayoutEffect, useRef } from "react";
import { BoxGeometry, Color, Object3D, type InstancedMesh } from "three";
import { place, type Room } from "./building.ts";
import type { Model, Placed } from "./furniture/placed.ts";
import type { Planter, Pot } from "./garden/indoor.ts";
import type { Vec2 } from "./spatial.ts";

// The building's furniture as a few instanced meshes: every box of one finish, however many chairs,
// sofas and planters there are, is one draw call. A piece is built from boxes in its own frame
// and put down on the floor by `Kit`.

export type Finish = "white" | "wood" | "metal" | "fabric" | "screen" | "pot" | "wall" | "frame" | "window" | "glass" | "frosted";

export interface Piece {
  at: [number, number, number];
  size: [number, number, number];
  yaw: number;
  color?: string;
}

export type Pieces = Record<Finish, Piece[]>;

const FINISH: Record<Finish, { color: string; roughness: number; metalness?: number; basic?: boolean; opacity?: number; glow?: number }> = {
  white: { color: "#f1f2f0", roughness: 0.7 },
  wood: { color: "#c9a27a", roughness: 0.55 },
  metal: { color: "#3b4048", roughness: 0.45, metalness: 0.3 },
  fabric: { color: "#ffffff", roughness: 0.95 },
  screen: { color: "#ffffff", roughness: 1, basic: true },
  pot: { color: "#e6e1d8", roughness: 0.8 },
  wall: { color: "#eeeeea", roughness: 0.9 },
  frame: { color: "#8a939c", roughness: 0.5 },
  window: { color: "#d6ecff", roughness: 0.05, opacity: 0.45, glow: 0.55 },
  glass: { color: "#d9ecf8", roughness: 0.05, opacity: 0.18 },
  frosted: { color: "#ffffff", roughness: 0.6, opacity: 0.55 },
};

/** Collects the boxes of the furniture, each placed in the frame of the thing it belongs to. */
export class Kit {
  pieces: Pieces = { white: [], wood: [], metal: [], fabric: [], screen: [], pot: [], wall: [], frame: [], window: [], glass: [], frosted: [] };

  /** The potted plants and the planters' greenery, which garden/Plants.tsx draws. */
  pots: Pot[] = [];
  planters: Planter[] = [];

  /** The modelled pieces, which furniture/Pieces.tsx draws. */
  models: Placed[] = [];

  /** A modelled piece in the frame at `pos` turned by `yaw`, itself turned by `turn` in it. */
  put(model: Model, pos: Vec2, yaw: number, at: Vec2 = [0, 0], turn = 0, color?: string) {
    this.models.push({ model, pos: place(pos, yaw, at), yaw: yaw + turn, ...(color ? { color } : {}) });
  }

  /** A frame on the floor at `pos`, turned by `yaw`: `box` then takes coordinates in it. */
  at(pos: Vec2, yaw: number) {
    const add = (finish: Finish, [x, y, z]: [number, number, number], size: [number, number, number], turn = 0, color?: string) => {
      const [wx, wz] = place(pos, yaw, [x, z]);
      this.pieces[finish].push({ at: [wx, y, wz], size, yaw: yaw + turn, color });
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

/** Every box of every finish, as one instanced mesh a finish. */
export function Furniture({ pieces }: { pieces: Pieces }) {
  return (
    <group>
      {(Object.keys(pieces) as Finish[]).map((f) => (pieces[f].length ? <Boxes key={`${f}:${pieces[f].length}`} finish={f} pieces={pieces[f]} /> : null))}
    </group>
  );
}

const unitBox = new BoxGeometry(1, 1, 1);

function Boxes({ finish, pieces }: { finish: Finish; pieces: Piece[] }) {
  const ref = useRef<InstancedMesh>(null);
  const look = FINISH[finish];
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
  const shadows = look.opacity === undefined && !look.basic;
  return (
    <instancedMesh ref={ref} args={[unitBox, undefined, pieces.length]} castShadow={shadows} receiveShadow={shadows}>
      {look.basic ? (
        <meshBasicMaterial toneMapped={false} />
      ) : (
        <meshStandardMaterial roughness={look.roughness} metalness={look.metalness ?? 0} transparent={look.opacity !== undefined} opacity={look.opacity ?? 1} depthWrite={look.opacity === undefined} emissive={look.color} emissiveIntensity={look.glow ?? 0} />
      )}
    </instancedMesh>
  );
}
