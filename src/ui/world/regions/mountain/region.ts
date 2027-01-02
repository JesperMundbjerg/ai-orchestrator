// The ski mountain as a region. It wraps the mountain's own pure functions (mountain.ts) by import
// and changes none of them: the same terrain, colours, snow, tree rules and far massif as before
// the registry. Its drawing and animation are Ski.tsx, entered through Draw.tsx.
import { BOTTOM, MASSIF, TOP, clearOfRuns, mountainGround, onMountain, rise, snowWeight, treeAllowed } from "./mountain.ts";
import { look } from "../place.ts";
import type { Region } from "../types.ts";

type Vec2 = [number, number];

// Where the mountain may change anything, read off mountain.ts (keep these in step with it; the
// bounds-edge and before/after tests in test/regions.test.ts fail if it outgrows them):
// - the massif (`rise` is 0 outside MASSIF), with its colour, snow, rock and forest rules;
// - the dry meadow round the base, BASE_REACH from the bottom station (`onMountain`);
// - the tree-free trail from the office's front door to the base (`treeAllowed`): at most
//   TRAIL_HALF wide at the base and DOOR_REACH at the door, which is always at z > 0.
const BASE_REACH = 110, TRAIL_HALF = 29, DOOR_REACH = 7;
/** The bulk of the massif stands this high above the meadow or more: only pines, and bigger rocks. */
const HIGH = 12;

const LINE = Math.hypot(TOP.x - BOTTOM.x, TOP.z - BOTTOM.z);
const UP: Vec2 = [(TOP.x - BOTTOM.x) / LINE, (TOP.z - BOTTOM.z) / LINE];
/** A plan point from a lift station: `up` metres up the line and `right` metres to its right (the up line's side, as SkiArea.gripAt has it). */
export const fromStation = (station: { x: number; z: number }, up: number, right: number): Vec2 => [station.x + UP[0] * up + UP[1] * right, station.z + UP[1] * up - UP[0] * right];

export const mountain: Region = {
  id: "mountain",
  name: "The ski mountain",
  bounds: {
    minX: Math.min(MASSIF.minX, BOTTOM.x - BASE_REACH, BOTTOM.x - TRAIL_HALF),
    maxX: Math.max(MASSIF.maxX, BOTTOM.x + BASE_REACH, DOOR_REACH),
    minZ: Math.min(MASSIF.minZ, BOTTOM.z - BASE_REACH, -DOOR_REACH),
    maxZ: Math.max(MASSIF.maxZ, BOTTOM.z + BASE_REACH, BOTTOM.z + TRAIL_HALF),
  },
  terrain: {
    height: (x, z, below) => onMountain(x, z, below),
    color: (out, x, z, y, steep) => mountainGround(out, x, z, y, steep),
    snow: snowWeight,
    scenery(c, office) {
      if (c.kind === "pine" || c.kind === "oak") {
        if (!treeAllowed(c.x, c.z, c.y, c.chance, office.maxZ)) return false;
        if (rise(c.x, c.z) > HIGH) c.kind = "pine";
      } else if (c.kind === "rock") {
        if (!clearOfRuns(c.x, c.z)) return false;
        if (rise(c.x, c.z) > HIGH) c.size *= 2.2;
      }
      return true;
    },
    // The massif is the moose's (moose.ts, MooseHerd.tsx): deer keep to the forest. Rabbits are as they were.
    grazers: (kind, x, z) => kind !== "deer" || rise(x, z) <= 0,
  },
  // One 8 m-cell mesh of the massif (about 14k triangles), built once in a worker the first time
  // anyone goes outside (regions/far.ts, farWorker.ts), drawn beyond the hand-over (haze.ts).
  far: { bounds: MASSIF, cell: 8, drop: 0.4, covers: (x, z) => rise(x, z) > 0 },
  // The mountain is the top station, where the founder's skis stand waiting (3.2 m up the line,
  // 2.8 m right of the top station, descent.ts's pair): one click on them and the eagle skis down.
  // The view stands 5 m down the line and 14 m out to its right, clear of the chairs swinging round
  // the bull wheel, looking across the slope at the skis with the station and the lift beside them
  // (a little up, as the slope rises). The lift's base is the bottom station from beside the queue,
  // where a click on a chair rides up.
  areas: [
    { id: "mountain", label: "The mountain", hint: "Top of the run: click the skis to ski down", place: () => look(fromStation(TOP, -5, 14), fromStation(TOP, 3.2, 2.8), 0.05) },
    { id: "lift-base", label: "Lift base", hint: "Click a chair to ride up", place: () => look([BOTTOM.x + 26, BOTTOM.z - 24], [BOTTOM.x - 12, BOTTOM.z + 32], -0.02) },
  ],
  // Ski.tsx: the massif, the lift's structure, the cable, the chairs, the skiers (one crowd of
  // the world's people) and their shadows, the waiting pair, the off-piste's stumps and the crash snow; 26 chairs, 16
  // shadows, 10 clods. The skiers count as all sixteen near, at full size: 304,000 triangles; 33,000 from afar. The off-piste's
  // trees and rocks (offPisteFlora.ts) add three draws with room for 93: the spruces near and from
  // afar, of which each is in one, and the rocks. The moose add 2 calls, 6 instances and 23,600 triangles counted at capacity
  // (room for two near, 9,000 each, and four far, 1,400 each; MooseHerd.tsx draws at most four in
  // all). That is 14 calls, 410,000 triangles and 151 instances; the
  // calls and instances allowed are still the 15 and 183 from when the skiers were three instanced meshes.
  budget: { calls: 15, triangles: 415_000, instances: 183 },
  scene: { root: "Ski mountain", ready: ["Ski mountain — far massif"] },
};
