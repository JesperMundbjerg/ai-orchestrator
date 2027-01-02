// The deep as one drawing: its walls, the wreck, what lies round it and what lives there, in one group. `ready`
// resolves once it can be shown without a stall.
import { Group, Vector3, type Camera, type Scene, type WebGLRenderer } from "three";
import { glows, type Glow } from "../deep/look/glow.ts";
import { rockMaterial } from "../deep/look/rock.ts";
import { uniforms, warmLook } from "../deep/look/uniforms.ts";
import { distance } from "../deep/network.ts";
import { addSolid, solidsAt, type Solid } from "../deep/swimSolids.ts";
import { buildWalls, type Walls } from "../deep/networkMesh.ts";
import { floor, type Floor } from "./floor.ts";
import { life, type Life } from "./life.ts";
import { loadModel, type Model } from "./model.ts";
import { BOW, STERN } from "./plan.ts";
import { smoke } from "./smoke.ts";
import { placed, standing, swimming } from "./solids.ts";
import { stuffs, type Stuffs } from "./stuff.ts";
import { wreck, type Wreck } from "./wreck.ts";

export interface Abyss {
  group: Group;
  ready: Promise<void>;
  /** What the animal meets besides the rock; empty until `ready`. */
  solids: Solid[];
  step(eye: Vector3, seconds: number, see: number): void;
  dispose(): void;
}

/** The stone, a little coarser than the space's own: the ship has the triangles (docs/THE-DEEP.md). */
const GRAIN = { cell: 1.35, ledges: 2.8 };
const pause = () => new Promise<void>((r) => setTimeout(r));

export function buildAbyss(gl: WebGLRenderer, scene: Scene, camera: Camera, added: () => void): Abyss {
  const group = new Group(), solids: Solid[] = [], taken: (() => void)[] = [], mine: Glow[] = [];
  const look = { pale: "#6f6a66", dark: "#26252a", silt: "#8d8a80", life: 0.12, silted: 1.6 }, rock = rockMaterial(look, { baked: true }), loose = rockMaterial(look);
  const walls: Walls = buildWalls("the-deep", rock, { added, ...GRAIN });
  group.add(walls.group);
  let gone = false, model: Model | null = null, ship: Wreck | null = null, stuff: Stuffs | null = null, things: Floor | null = null, beasts: Life | null = null, plumes: ReturnType<typeof smoke> | null = null;
  const ready = Promise.all([loadModel(), warmLook(gl)]).then(async ([m]) => {
    if (gone) { m.dispose(); return; }
    model = m;
    // In slices: no one frame does it all.
    stuff = stuffs(m);
    ship = wreck(m, stuff);
    group.add(ship.group);
    for (const [name, place] of [["stern", STERN], ["bow", BOW]] as const) { const g = m.solids.get(name); if (g) solids.push(placed(g, place)); }
    await pause(); if (gone) return;
    // The cabin's own faint light: whatever lives there, behind its windows.
    things = floor(m, stuff, loose, ship.group.children[0]!.localToWorld(new Vector3(-9.5, 13.4, 0)));
    group.add(things.group);
    await pause(); if (gone) return;
    plumes = smoke(things.sources);
    group.add(plumes.group);
    beasts = life(m, (x, y, z) => Math.min(distance(x, y, z), solidsAt(x, y, z)));
    beasts.step(0, 0.016, camera.position as Vector3);
    group.add(beasts.group);
    await pause(); if (gone) return;
    mine.push(...things.glows);
    for (const g of mine) glows.add(g);
    for (const t of [m.timber, m.slope, m.sails]) { gl.initTexture(t); await pause(); if (gone) return; }
    await Promise.all([walls.done, gl.compileAsync(group, camera, scene)]);
    if (gone) return;
    solids.push(...standing(), swimming(uniforms.uDeepTime));
    for (const s of solids) taken.push(addSolid(s));
  });
  return {
    group, ready, solids,
    step(eye, seconds, see) {
      walls.near(eye, see);
      ship?.look(eye);
      if (seconds > 0) beasts?.step(uniforms.uDeepTime.value, seconds, eye);
    },
    dispose() {
      gone = true;
      for (const take of taken) take();
      for (const g of mine) glows.remove(g);
      beasts?.dispose(); plumes?.dispose(); things?.dispose(); stuff?.dispose(); walls.dispose(); rock.dispose(); loose.dispose(); model?.dispose();
      group.removeFromParent();
    },
  };
}
