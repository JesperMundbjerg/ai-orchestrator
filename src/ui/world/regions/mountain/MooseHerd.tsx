// The mountain's moose (moose.ts, docs/WILDS.md "Moose"): their herd, drawn from models/moose.glb with
// the wilds' instanced cervid herd (wilds/herd.ts), and stepped each frame away from the eagle and the
// skiers on the snow. Mounted beside Ski.tsx by Draw.tsx; its group hangs under the mountain's scene root
// ("Ski mountain", where the region's budget is measured) and is seen when the skiers are (skiStatus.movers).
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { Group, type Object3D } from "three";
import type { Rect } from "../../building.ts";
import { Herd, disposeHerdModel, loadHerd } from "../../wilds/herd.ts";
import type { Animal } from "../../wilds/animals.ts";
import { mountain } from "./region.ts";
import { MOOSE_SHOWN, mooseHomes, settle, shownMoose, stepMoose } from "./moose.ts";
import { POSE, SKIERS, SkiArea, placement } from "./ski.ts";
import { skisHere } from "./liftRide.ts";
import { skiStatus } from "./Ski.tsx";

/** The mountain's root sits at its bounds' min corner (Ski.tsx); the herd's positions are relative to it. */
const OX = mountain.bounds.minX, OZ = mountain.bounds.minZ, ROOT = "Ski mountain";
/** A moose nearer than this is drawn from the near model (the nearest MOOSE_NEAR_MOST of them), the others from the far one. */
export const MOOSE_NEAR = 40, MOOSE_NEAR_MOST = 2;
/** Read by the opt-in wilds measurement hook only: the moose, and whether their model is in. */
export const mooseStatus = { herd: false, shown: 0, moose: [] as Animal[] };

interface State { group: Group; animals: Animal[]; area: SkiArea; herd: Herd | null; requested: boolean; stopped: boolean; last: number; threats: number[]; shown: number[]; p: ReturnType<typeof placement> }

export function MooseHerd({ office }: { office: Rect }) {
  const { scene, camera } = useThree();
  const state = useRef<State | null>(null);

  useEffect(() => {
    const group = new Group();
    group.name = "Ski mountain — moose";
    group.visible = false;
    const s: State = { group, animals: settle(mooseHomes(), office), area: new SkiArea(office), herd: null, requested: false, stopped: false, last: -1, threats: [], shown: [], p: placement() };
    mooseStatus.moose = s.animals;
    state.current = s;
    return () => {
      s.stopped = true;
      s.herd?.dispose();
      group.removeFromParent();
      mooseStatus.herd = false; mooseStatus.shown = 0;
      state.current = null;
    };
  }, [office]);

  useFrame(() => {
    const s = state.current;
    if (!s) return;
    // Under the mountain's root once Ski.tsx has made it (again, if it was made anew).
    if (s.group.parent?.parent !== scene) {
      const root: Object3D | undefined = scene.getObjectByName(ROOT);
      if (root) root.add(s.group);
    }
    s.group.visible = skiStatus.outside && skiStatus.movers && s.group.parent !== null;
    if (!skiStatus.outside) return;
    // The model loads the first time the founder is outside, with the massif; until it is in, none is drawn.
    if (!s.requested) {
      s.requested = true;
      loadHerd("moose", new URL("../../models/moose.glb", import.meta.url).href).then((model) => {
        if (s.stopped) { disposeHerdModel(model); return; }
        s.herd = new Herd(model, [MOOSE_NEAR_MOST, MOOSE_SHOWN], s.group);
        mooseStatus.herd = true;
      }, (e: unknown) => console.error("Moose model failed to load", e));
    }
    if (!s.group.visible) return;
    // They move away from the eagle and from skiers on the snow (not those riding the chairs).
    const seconds = performance.now() / 1000, threats = s.threats, e = skisHere.eagle, p = s.p;
    threats.length = 0;
    threats.push(e.x, e.z);
    for (let i = 0; i < SKIERS; i++) { s.area.skierAt(i, seconds, p); if (p.kind !== POSE.sit) threats.push(p.x, p.z); }
    stepMoose(s.animals, threats, s.last < 0 ? 0 : seconds - s.last, office);
    s.last = seconds;
    if (!s.herd) return;
    const { x, z } = camera.position, herd = s.herd;
    herd.begin();
    const shown = shownMoose(s.animals, x, z, s.shown); // nearest first
    for (let k = 0; k < shown.length; k++) {
      const a = s.animals[shown[k]!]!, lod = k < MOOSE_NEAR_MOST && Math.hypot(a.x - x, a.z - z) < MOOSE_NEAR ? 0 : 1;
      herd.add(lod, a.x - OX, a.y, a.z - OZ, a.yaw, a.pitch ?? 0, a.scale ?? 1, a.clip ?? "stand", a.t ?? 0, a.from ?? "stand", a.fromT ?? 0, a.fade ?? 0, !!a.male);
    }
    herd.end();
    mooseStatus.shown = shown.length;
  });

  return null;
}
