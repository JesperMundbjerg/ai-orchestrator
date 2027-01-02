import { useMemo } from "react";
import { Color } from "three";
import type { UsageMeter, Work, WorldAgent, WorldTeam } from "../../shared/types.ts";
import { textTexture, type Line } from "./label.ts";
import { lookFor } from "./look.ts";
import { readingNooks, buildingPipelines, place, teamDesks, type BuildingPlan, type Garden, type Rect, type Room, type Wall } from "./building.ts";
import { Furniture, Kit } from "./Furniture.tsx";
import type { Finish as Surface } from "./furniture/shell.ts";
import { Pieces } from "./furniture/Pieces.tsx";
import { stationsFor, studio } from "./crafts.ts";
import { Crafts } from "./Crafts.tsx";
import { furnishGym } from "./Gym.tsx";
import { furnishPingPong } from "./PingPong.tsx";
import { IndoorPlants } from "./garden/Plants.tsx";
import { GardenScene } from "./Garden.tsx";
import { ReviewRoom } from "./ReviewRoom.tsx";
import { meetingLength } from "./meeting.ts";
import { Meters } from "./Meters.tsx";
import { plantGarden, treesRound } from "./planting.ts";
import { Pipeline } from "./Pipeline.tsx";
import { useTexture } from "./useTexture.ts";
import { freeBoard, teamBoard } from "./corkboard.ts";
import { CorkBoard } from "./CorkBoard.tsx";
import { jarSpots } from "./jars.ts";
import { COUCHES, COFFEE, DARTS, POOL } from "./lounge.ts";
import { WALL_H, type Corner, type Vec2 } from "./spatial.ts";

/** The windows run from the sill to the head, in panes this wide at most; the wall (`WALL_H`, open to the sky) goes on above them. */
const SILL = 0.85;
const HEAD = WALL_H * 0.8;
const PANE = 1.6;
/**
 * The team's corkboard on a bay's back wall, twice as wide as tall. From eye height in the hall
 * the name tags of a full bay's front row cover the back wall up to about 4 m, so the board hangs
 * high enough to read over them, its top (about 5.4 m) still under the wall's.
 */
const BOARD_W = 4.4;
const BOARD_Y = 4.2;
/** Planters between the bays and round the lounge: low enough to see every team from the hall. */
const PLANTER_H = 0.75;
/** The meeting rooms' glass walls, two thirds of the outside wall's height. */
const GLASS_H = WALL_H * (2 / 3);
/** The front door's lintel: a door's height, with glass over it up to the windows' head. */
const LINTEL = 2.5;
/** The lounge's sign on its back wall, beside the sofas and clear of the kitchen. */
const SIGN_X = -1.2;

/** What each review room's chairs are covered in: quiet greens and blues in one, warm earths in the other. */
const CHAIRS = [["#8fa39a", "#d8ccb4", "#6f8f93"], ["#d3a24e", "#e2d5bb", "#b9745a"]] as const;
/** The reading nooks' couches, in the nooks' order: two of each kind, no two alike. */
const NOOKS = [["couch-oak", "#c8923c"], ["couch-velvet", "#a04f34"], ["couch-velvet", "#47696e"], ["couch-oak", "#8f9f7d"]] as const;

/** Their rugs: ground, lozenges, hearts and border. */
const NOOK_RUGS: Array<[string, string, string, string]> = [["#dccfb6", "#a3b1aa", "#cda878", "#5f7a77"], ["#dccbb5", "#c9937c", "#d3b57e", "#8c5646"], ["#dad0bc", "#d3b57e", "#96aaa8", "#577079"], ["#dccfb6", "#bcc2a6", "#c9937c", "#76815f"]];

/** The sideboards' doors in the bays, one after the other. */
const DOORS = ["#8f9f8a", "#b9795a", "#6f8b92", "#c4a05c", "#8a8f6c", "#a86f62", "#5f7a86"] as const;

/** The office as one building: an ordinary open-plan office, a team area per team round the hall with its garden, the lounge and kitchen, meeting rooms and reception. */
export function BuildingOffice({ plan, agents, teams, work, queueLength, meters }: { plan: BuildingPlan; agents: Map<string, WorldAgent>; teams: Map<string, WorldTeam>; work: Work[]; queueLength: number; meters: UsageMeter[] }) {
  const { outline, hall } = plan;
  const lounge = plan.rooms.find((r) => r.kind === "lounge")!;
  const meetings = plan.rooms.filter((r) => r.kind === "meeting");
  const kit = useMemo(() => furnish(plan, meters), [plan, meters]);
  // The plan is made again whenever the world changes; the building, its furniture and plants only when something has moved.
  const indoor = useMemo(() => ({ pots: kit.pots, planters: kit.planters }), [JSON.stringify([kit.pots, kit.planters])]);
  const standing = useMemo(() => kit.models, [JSON.stringify(kit.models)]);
  const built = useMemo(() => ({ pieces: kit.pieces, laid: kit.laid }), [JSON.stringify([kit.pieces, kit.laid])]);
  // A craft station for every member of a team, and free ones in the bays no team has yet.
  const stations = [
    ...studio(plan.corners),
    ...plan.rooms.filter((r) => r.kind === "bay" && !r.teamId).flatMap((r) => stationsFor(teamDesks(r, []).desks, `bay@${r.center.join(",")}`)),
  ];
  // The plan is made again whenever the world changes; the garden only grows again when the building's size does.
  const size = JSON.stringify(outline);
  const green = useMemo(() => ({ garden: plan.garden, planting: plantGarden(plan.garden), outside: treesRound(outline) }), [size]);
  return (
    <group>
      <Floor rect={plan.bounds} y={-0.01} color="#b9cba9" />
      <GardenScene garden={green.garden} planting={green.planting} outside={green.outside} />
      <Meters garden={green.garden} meters={meters} />
      <Furniture pieces={built.pieces} laid={built.laid} />
      <Pieces pieces={standing} />
      <IndoorPlants pots={indoor.pots} planters={indoor.planters} />
      <Crafts stations={stations} agents={agents} />
      <Reception plan={plan} />
      <WaitingSign garden={plan.garden} queueLength={queueLength} />
      <LoungeSign room={lounge} />
      {plan.corners.map((c) => (
        <TeamBoard key={c.team.id} corner={c} room={plan.rooms.find((r) => r.teamId === c.team.id)!} agents={agents} teams={teams} work={work} />
      ))}
      {plan.rooms.filter((r) => r.kind === "bay" && !r.teamId).map((r, i) => <FreeBay key={i} room={r} />)}
      {meetings.map((r, i) => <group key={i}>
        <MeetingRoom room={r} n={i + 1} />
        <ReviewRoom room={r} index={i} reviewer={[...agents.values()].find((a) => plan.spots.get(a.id)?.group === `meeting:${i}`) ?? null} />
      </group>)}
      {buildingPipelines(plan).map((p) => (
        <Pipeline key={p.fromTeamId} path={p.path} busy={work.some((w) => w.fromTeamId === p.fromTeamId && w.toTeamId === p.toTeamId && w.state === "in_review")} />
      ))}
    </group>
  );
}

/** A team's carpet: a quiet warm grey with a little of the team's colour in it. */
function carpetFor(teamId: string): string {
  return `#${new Color("#b5afa4").lerp(new Color(lookFor(teamId).shirt), 0.2).getHexString()}`;
}

/**
 * Everything that stands on the floor, as boxes, but the craft stations (Crafts.tsx): what is at the back of every bay, planters,
 * the lounge's sofas and kitchen, the meeting rooms' tables, reception, plants, and the garden's
 * benches. What grows in the garden is Garden.tsx.
 */
function furnish(plan: BuildingPlan, meters: UsageMeter[]) {
  const kit = new Kit();
  const { outline, hall } = plan;
  floors(kit, plan);

  // The bays: at the back a low cabinet under the corkboard with finished work on it, a pegboard of tools and a plant.
  for (const [i, room] of plan.rooms.filter((r) => r.kind === "bay").entries()) {
    const [hw, hd] = room.half;
    kit.put(i % 2 ? "cabinet-shelves" : "cabinet-doors", room.center, room.facing, [0, 0.42 - hd], 0, DOORS[i % DOORS.length]!);
    kit.put(i % 4 < 2 ? "tools-wood" : "tools-paint", room.center, room.facing, [-3.3, 0.4 - hd]);
    // The corkboard's frame, which its face stands in (CorkBoard.tsx).
    kit.put("board-frame", room.center, room.facing, [0, 0.2 - hd], 0, undefined, BOARD_Y - 1.22);
    kit.plant(room.center, room.facing, [hw - 0.5, 0.5 - hd], 1.4);
  }

  // The table each team's usage jars stand on (Jars.tsx).
  for (const s of jarSpots(plan.corners, { meters, agents: {}, teams: {} })) kit.put("jar-table", s.pos, s.facing);

  // Planters wherever the bays and the lounge have a wall: a white trough, and what garden/indoor.ts grows in it.
  for (const w of plan.walls.filter((x) => x.kind === "planter")) {
    const { x, z, length, yaw } = span(w);
    const add = kit.at([x, z], yaw);
    add("white", [0, PLANTER_H / 2, 0], [length, PLANTER_H, 0.34]);
    // A rim of wood round the soil.
    for (const side of [-1, 1]) {
      add("wood", [0, PLANTER_H + 0.015, side * 0.17], [length + 0.02, 0.05, 0.04]);
      add("wood", [side * (length / 2 - 0.01), PLANTER_H + 0.015, 0], [0.04, 0.05, 0.3]);
    }
    kit.planters.push({ pos: [x, z], length, yaw, edge: PLANTER_H });
  }

  // The lounge: sofas round the low table on a rug, and the kitchen along its back and far side.
  const lounge = plan.rooms.find((r) => r.kind === "lounge")!;
  const la = kit.in(lounge);
  const [lw, ld] = lounge.half;
  kit.laid.push({ pos: lounge.center, yaw: lounge.facing, half: [3.7, 3.7], y: 0.01, rug: ["#dccfb6", "#cdbb9c", "#c3bfa8", "#b98f76"] });
  kit.put("table-coffee", lounge.center, lounge.facing, COFFEE);
  kit.put("pool-table", lounge.center, lounge.facing, POOL);
  kit.put("dart-stand", lounge.center, lounge.facing, DARTS);
  COUCHES.forEach((c, i) => kit.put(i ? "couch-boucle" : "couch-leather", lounge.center, lounge.facing, c.pos, c.facing));
  const back = 0.33 - ld;
  const run = lw - 0.8 - 2.3;
  // Cupboards and drawers under an oak worktop, as many as fit, each front a little apart from the next.
  la("white", [2.3 + run / 2, 0.47, back - 0.02], [run, 0.82, 0.56], 0, "#b9b6a4");
  la("metal", [2.3 + run / 2, 0.045, back - 0.03], [run - 0.02, 0.09, 0.5]);
  const fronts = Math.max(1, Math.round(run / 0.6)), wide = run / fronts;
  for (let i = 0; i < fronts; i++) {
    const x = 2.3 + (i + 0.5) * wide;
    for (const [y, h] of i % 3 === 1 ? [[0.755, 0.22], [0.51, 0.25], [0.24, 0.27]] as const : [[0.485, 0.76]] as const) {
      la("white", [x, y, back + 0.27], [wide - 0.006, h - 0.006, 0.022], 0, "#a3ad98");
      if (h > 0.5) la("metal", [x + (i % 2 ? -1 : 1) * (wide / 2 - 0.05), 0.72, back + 0.295], [0.012, 0.16, 0.014], 0, "#c9a25a");
      else la("metal", [x, y + 0.05, back + 0.295], [0.16, 0.012, 0.014], 0, "#c9a25a");
    }
  }
  la("wood", [2.3 + run / 2, 0.9, back], [run, 0.04, 0.66]);
  kit.put("fridge", lounge.center, lounge.facing, [lw - 0.42, back + 0.05]);
  kit.put("coffee-machine", lounge.center, lounge.facing, [2.72, back], 0, undefined, 0.92);
  la("screen", [2.77, 1.245, back + 0.184], [0.14, 0.05, 0.003], 0, "#f0b44c");
  kit.put("kitchen-things", lounge.center, lounge.facing, [lw - 1.25, back], 0, undefined, 0.92);
  // A high table with stools by the kitchen, out of the way of the circle round the lounge's table.
  const tx = lw - 1.9;
  const tz = back + 1.65;
  kit.put("table-high", lounge.center, lounge.facing, [tx, tz]);
  for (const dz of [-0.6, 0.6]) for (const dx of [-0.5, 0.5]) {
    kit.put("stool", lounge.center, lounge.facing, [tx + dx, tz + dz], dx + dz, "#a9622f");
  }
  kit.plant(lounge.center, lounge.facing, [0.8 - lw, 0.6 - ld], 1.5);
  kit.plant(lounge.center, lounge.facing, [0.8 - lw, ld - 1.4], 1.1);

  // Creative review rooms: table and chairs; what the boards show is in ReviewRoom.
  for (const [k, room] of plan.rooms.filter((r) => r.kind === "meeting").entries()) {
    const [hw, hd] = room.half;
    const length = meetingLength(room);
    const chairs = Math.max(2, Math.floor(length / 0.9));
    kit.put("table-meeting", room.center, room.facing, [0, -0.3]);
    // The frames round what ReviewRoom shows, and its projector.
    kit.put("sketch-board", room.center, room.facing, [0.13 - hw, 0], Math.PI / 2, undefined, 2.45 - 1.33);
    kit.put("screen", room.center, room.facing, [0, 0.24 - hd], 0, undefined, 2.6 - 1.45);
    kit.put("projector", room.center, room.facing);
    for (const side of [-1, 1]) for (let i = 0; i < chairs; i++) {
      // Pushed in by people, not by a ruler: each a few degrees off.
      kit.put(k ? "chair-shell" : "chair-task", room.center, room.facing, [side * 0.95, -0.3 - length / 2 + (i + 0.5) * (length / chairs)], -side * (Math.PI / 2) + (((i * 7 + side * 3 + 20) % 5) - 2) * 0.05, CHAIRS[k % 2]![(i * 2 + (side + 1) / 2) % 3]!);
    }
    kit.laid.push({ pos: place(room.center, room.facing, [0, -0.3]), yaw: room.facing, half: [1.75, length / 2 + 0.5], y: 0.014, rug: k ? ["#dccfb6", "#cda878", "#bf8a6e", "#7d6a5a"] : ["#dad2c0", "#b4bfb3", "#96aaa8", "#66787a"] });
    kit.plant(room.center, room.facing, [hw - 0.5, 0.5 - hd], 1.2);
  }

  // Reception: a counter beside the way in, clear of it, with a plant either side of the door.
  const door = plan.frontDoor;
  kit.put("counter", [door.x + 0.9, door.z - 3.2], 0);
  kit.put("chair-task", [door.x + 0.9, door.z - 3.2], 0, [0.64, 0.2], -Math.PI / 2, CHAIRS[0][2]);
  const fa = kit.at([door.x, door.z], 0);
  // The door: two glass doors slid open in steel frames with brass pulls, a beam over them with their rail, and a mat let into the floor.
  fa("metal", [0, LINTEL, 0], [door.width + 0.1, 0.1, 0.32], 0, "#8a8378");
  fa("metal", [0, 2.45, -0.2], [door.width + 1.9, 0.07, 0.07]);
  for (const s of [-1, 1]) {
    const x = s * (door.width / 2 + 0.45);
    fa("glass", [x, 1.2, -0.2], [0.84, 2.34, 0.02]);
    for (const [dx, w] of [[-0.425, 0.05], [0.425, 0.05]] as const) fa("metal", [x + dx, 1.2, -0.2], [w, 2.4, 0.045]);
    for (const [y, h] of [[0.045, 0.09], [2.375, 0.05], [1.0, 0.04]] as const) fa("metal", [x, y, -0.2], [0.8, h, 0.045]);
    fa("metal", [x - s * 0.36, 1.25, -0.255], [0.022, 0.5, 0.022], 0, "#c9a25a");
    for (const y of [1.05, 1.45]) fa("metal", [x - s * 0.36, y, -0.235], [0.016, 0.016, 0.04], 0, "#c9a25a");
  }
  kit.laid.push({ pos: [door.x, door.z - 0.9], yaw: 0, half: [door.width / 2, 0.7], y: 0.012, surface: { stuff: "carpet", color: "#6b6259", roughness: 1 } });
  for (const s of [-1, 1]) {
    fa("metal", [s * (door.width / 2 + 0.012), 0.008, -0.9], [0.024, 0.016, 1.448], 0, "#c9a25a");
    fa("metal", [0, 0.008, -0.9 + s * 0.712], [door.width, 0.016, 0.024], 0, "#c9a25a");
  }
  for (const sx of [-1, 1]) kit.plant([door.x, door.z], 0, [sx * (door.width / 2 + 0.55), -0.55], 1.5);
  // Over the door the outside wall goes on: glass up to the windows' head, and wall above it.
  fa("window", [0, (LINTEL + HEAD) / 2, 0], [door.width, HEAD - LINTEL, 0.04]);
  fa("wall", [0, (HEAD + WALL_H) / 2, 0], [door.width + 0.3, WALL_H - HEAD, 0.3]);

  // The corners where the side rooms meet the north and south ones: a reading nook each.
  for (const [i, nook] of readingNooks(plan).entries()) {
    const [model, color] = NOOKS[i % NOOKS.length]!;
    kit.put(model, nook.center, nook.facing, [0, 0], 0, color);
    kit.put(model === "couch-oak" ? "table-nook" : "table-round", nook.center, nook.facing, [0, 1.6]);
    kit.laid.push({ pos: place(nook.center, nook.facing, [0, 0.95]), yaw: nook.facing, half: [1.45, 1.25], y: 0.01, rug: NOOK_RUGS[i % NOOK_RUGS.length]! });
    kit.plant(nook.center, nook.facing, [1.6, -0.8], 1.6);
    kit.plant(nook.center, nook.facing, [-1.6, -0.8], 1.2);
  }
  // The south-east corner's back, behind its nook: the gym (Gym.tsx).
  furnishGym(kit, plan);
  // The south-west corner's: the ping pong table (PingPong.tsx).
  furnishPingPong(kit, plan);

  outerWalls(kit, plan);
  for (const w of plan.walls.filter((x) => x.kind === "glass")) glassWall(kit, w);
  // The garden's benches, along the walk. The ceiling is open over the garden: the view from where you stand is above ceiling height, so a skylight's frame would cut across it.
  for (const b of plan.garden.benches) kit.put("bench", b.pos, b.facing);

  // The hall: a plant in each corner, clear of the walkway.
  for (const [x, z] of [[hall.minX + 0.5, hall.minZ + 0.5], [hall.maxX - 0.5, hall.minZ + 0.5], [hall.minX + 0.5, hall.maxZ - 0.5], [hall.maxX - 0.5, hall.maxZ - 0.5]] as Vec2[]) {
    kit.plant([x, z], 0, [0, 0], 1.6);
  }
  return kit;
}

/** Oak boards through the building, terrazzo in the lobby, carpet squares in the rooms in their team's colour, and rugs. */
function floors(kit: Kit, { outline, hall, rooms, frontDoor: door }: BuildingPlan) {
  const over = (r: Rect, y: number, surface: Surface, yaw = 0) => {
    const half: Vec2 = [(r.maxX - r.minX) / 2, (r.maxZ - r.minZ) / 2];
    kit.laid.push({ pos: [r.minX + half[0], r.minZ + half[1]], yaw, half: yaw ? [half[1], half[0]] : half, y, surface });
  };
  over(outline, 0, { stuff: "oak", laid: "boards", color: "#f3e6d4", roughness: 0.5 });
  over(hall, 0.002, { stuff: "oak", laid: "boards", color: "#f3e6d4", roughness: 0.5 });
  over({ minX: -door.width, maxX: door.width, minZ: hall.maxZ, maxZ: outline.maxZ }, 0.002, { stuff: "speckle", laid: "tiles", color: "#efe8dc", roughness: 0.32 });
  const carpet = (r: Room, color: string) => kit.laid.push({ pos: r.center, yaw: r.facing, half: r.half, y: 0.004, surface: { stuff: "carpet", laid: "tiles", color, roughness: 1 } });
  for (const r of rooms) if (r.kind !== "lounge") carpet(r, r.kind === "meeting" ? "#a7a59d" : r.teamId ? carpetFor(r.teamId) : "#b3ada2");
}

/**
 * The outside walls: a sill and a head, and windows between them in panes, except behind the
 * bays' corkboards, the meeting rooms' and the lounge's sign, where the wall is solid.
 */
function outerWalls(kit: Kit, plan: BuildingPlan) {
  const solid = plan.rooms
    .map((r) => ({ at: place(r.center, r.facing, [r.kind === "lounge" ? SIGN_X : 0, -r.half[1]]), half: r.kind === "bay" ? BOARD_W / 2 + 0.2 : 1.3 }));
  for (const w of plan.walls.filter((x) => x.kind === "outer")) {
    const { x, z, length, yaw } = span(w);
    const add = kit.at([x, z], yaw);
    add("wall", [0, SILL / 2, 0], [length + 0.3, SILL, 0.3]);
    add("white", [0, 0.055, 0], [length + 0.32, 0.11, 0.33]);
    add("wall", [0, (HEAD + WALL_H) / 2, 0], [length + 0.3, WALL_H - HEAD, 0.3]);
    add("wood", [0, SILL + 0.02, 0], [length, 0.04, 0.36]);
    const panes = Math.max(1, Math.round(length / PANE));
    const pane = length / panes;
    for (let i = 0; i < panes; i++) {
      const t = -length / 2 + (i + 0.5) * pane;
      const at: Vec2 = [x + Math.cos(yaw) * t, z - Math.sin(yaw) * t];
      if (solid.some((s) => Math.hypot(s.at[0] - at[0], s.at[1] - at[1]) < s.half + pane / 2)) {
        add("wall", [t, (SILL + HEAD) / 2, 0], [pane + 0.02, HEAD - SILL, 0.3]);
      } else {
        add("window", [t, (SILL + HEAD) / 2, 0], [pane - 0.08, HEAD - SILL, 0.04]);
        add("frame", [t + pane / 2, (SILL + HEAD) / 2, 0], [0.08, HEAD - SILL, 0.14]);
      }
    }
  }
}

/** A meeting room's wall: glass in thin frames, with a frosted band at eye height. */
function glassWall(kit: Kit, w: Wall) {
  const { x, z, length, yaw } = span(w);
  const add = kit.at([x, z], yaw);
  add("glass", [0, GLASS_H / 2, 0], [length, GLASS_H, 0.04]);
  add("frosted", [0, 1.3, 0], [length, 0.28, 0.05]);
  for (const y of [0.03, GLASS_H]) add("frame", [0, y, 0], [length + 0.06, 0.06, 0.08]);
  for (const s of [-1, 1]) add("frame", [(s * length) / 2, GLASS_H / 2, 0], [0.06, GLASS_H, 0.08]);
}

/** A small garden sign by the clearing, turned to you: how many are waiting for you. */
function WaitingSign({ garden, queueLength }: { garden: Garden; queueLength: number }) {
  if (queueLength === 0) return null;
  const lines: Line[] = [
    { text: `${queueLength} waiting for you`, size: 50, color: "#ffc658", weight: 800 },
  ];
  const x = 0.8;
  const z = garden.area.maxZ - 0.4;
  return (
    <group>
      <mesh position={[x, 0.55, z]} castShadow>
        <boxGeometry args={[0.07, 1.1, 0.07]} />
        <meshStandardMaterial color="#7a5a40" roughness={0.9} />
      </mesh>
      <Sign lines={lines} size={[512, 110]} width={0.8} height={0.2} position={[x, 1.2, z + 0.04]} />
    </group>
  );
}

function Floor({ rect, y, color }: { rect: Rect; y: number; color: string }) {
  return (
    <mesh rotation-x={-Math.PI / 2} position={[(rect.minX + rect.maxX) / 2, y, (rect.minZ + rect.maxZ) / 2]}>
      <planeGeometry args={[rect.maxX - rect.minX, rect.maxZ - rect.minZ]} />
      <meshStandardMaterial color={color} roughness={0.95} />
    </mesh>
  );
}

/** Where a wall stands and which way it runs. */
function span({ a, b }: Wall) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  return { x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2, length: Math.hypot(dx, dz), yaw: Math.atan2(-dz, dx) };
}

/** A sign on a wall, facing the room it is in. */
function Sign({ lines, size, width, height, position, rotation = 0 }: { lines: Line[]; size: [number, number]; width: number; height: number; position: [number, number, number]; rotation?: number }) {
  const texture = useTexture(() => textTexture(lines, { width: size[0], height: size[1], background: "#2f3b48", radius: 20 }), [JSON.stringify(lines)]);
  return (
    <mesh position={position} rotation-y={rotation}>
      <planeGeometry args={[width, height]} />
      {/* Pulled towards the eye in the depth buffer, as the corkboard's face is (CorkBoard.tsx): a sign close to its wall fights it at a distance. */}
      <meshBasicMaterial map={texture} toneMapped={false} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-8} />
    </mesh>
  );
}

/** A team's corkboard on its bay's back wall, facing the crew and the hall. */
function TeamBoard({ corner, room, agents, teams, work }: { corner: Corner; room: Room; agents: Map<string, WorldAgent>; teams: Map<string, WorldTeam>; work: Work[] }) {
  return (
    <group position={[room.center[0], 0, room.center[1]]} rotation-y={room.facing}>
      <CorkBoard board={teamBoard(corner, agents, teams, work)} width={BOARD_W} position={[0, BOARD_Y, 0.2 - room.half[1]]} />
    </group>
  );
}

/** A bay no team has yet: its stations stand free, and its board says so. */
function FreeBay({ room }: { room: Room }) {
  return (
    <group position={[room.center[0], 0, room.center[1]]} rotation-y={room.facing}>
      <CorkBoard board={freeBoard(`bay@${room.center.join(",")}`)} width={BOARD_W} position={[0, BOARD_Y, 0.2 - room.half[1]]} />
    </group>
  );
}

/** A meeting room's name on its glass front, over the door, readable from the hall. */
function MeetingRoom({ room, n }: { room: Room; n: number }) {
  return (
    <group position={[room.center[0], 0, room.center[1]]} rotation-y={room.facing}>
      <Sign lines={[{ text: `Creative review ${n}`, size: 56, color: "#ffffff", weight: 800 }]} size={[512, 110]} width={1.6} height={0.34} position={[0, 2.5, room.half[1] + 0.04]} />
    </group>
  );
}

function LoungeSign({ room }: { room: Room }) {
  return (
    <group position={[room.center[0], 0, room.center[1]]} rotation-y={room.facing}>
      <Sign lines={[{ text: "Lounge & kitchen", size: 60, color: "#ffffff", weight: 800 }, { text: "coffee and a break", size: 32, color: "#b8c2cc" }]} size={[640, 180]} width={2.2} height={0.62} position={[SIGN_X, 2.3, 0.2 - room.half[1]]} />
    </group>
  );
}

/** The name over the front door, on the inside. */
function Reception({ plan }: { plan: BuildingPlan }) {
  const { x, z } = plan.frontDoor;
  return (
    <group position={[x, 0, z]}>
      <Sign lines={[{ text: "Welcome", size: 60, color: "#ffffff", weight: 800 }]} size={[420, 120]} width={1.4} height={0.4} position={[0, LINTEL + 0.5, -0.17]} rotation={Math.PI} />
    </group>
  );
}
