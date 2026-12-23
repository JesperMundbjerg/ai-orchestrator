import { test } from "node:test";
import assert from "node:assert/strict";
import type { Team, WorldAgent } from "../src/shared/types.ts";
import { DESK_SIZE } from "../src/ui/world/spatial.ts";
import { planBuilding } from "../src/ui/world/building.ts";
import { choosePictures, CRAFTS, crafters, type Hung, LEAD_CRAFTS, pieceParts, PICTURES, roundAt, STAGE_S, stageAt, STAGES, stationParts, studio, type Craft, type Part } from "../src/ui/world/crafts.ts";

const agent = (id: string, extra: Partial<WorldAgent> = {}): WorldAgent => ({
  id, identity: id, name: id, harness: "pi", cwd: null, project: null, branch: null, status: "working", title: null, paneId: null, taskIds: [], teamId: null, role: "member", waitingOnYou: false, doing: null, helpers: [], model: null, sessionName: null, ran: true, ...extra,
});
const team = (id: string): Team => ({ id, name: id, purpose: "", handsTo: null, path: `/repo-${id}`, branch: `worktree-${id}`, standing: false, worktrees: [], createdAt: "" });

function building(crew: number) {
  const teams = [team("a"), team("b"), team("c")];
  const agents = teams.flatMap((t, i) => [agent(`${t.id}-lead`, { teamId: t.id, role: "lead" }), ...Array.from({ length: i ? 3 : crew }, (_, k) => agent(`${t.id}-${k}`, { teamId: t.id }))]);
  return planBuilding(agents, teams, []);
}

/** A part's eight corners in the station's frame, turned as the renderer turns it (y, then x, then z). */
function corners(p: Part): Array<[number, number, number]> {
  const [cy, sy] = [Math.cos(p.turn ?? 0), Math.sin(p.turn ?? 0)];
  const [cx, sx] = [Math.cos(p.tilt ?? 0), Math.sin(p.tilt ?? 0)];
  const [cz, sz] = [Math.cos(p.roll ?? 0), Math.sin(p.roll ?? 0)];
  const out: Array<[number, number, number]> = [];
  for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) for (const c of [-0.5, 0.5]) {
    let [x, y, z] = [a * p.size[0], b * p.size[1], c * p.size[2]];
    [x, y] = [x * cz - y * sz, x * sz + y * cz];
    [y, z] = [y * cx - z * sx, y * sx + z * cx];
    [x, z] = [x * cy + z * sy, -x * sy + z * cy];
    out.push([p.at[0] + x, p.at[1] + y, p.at[2] + z]);
  }
  return out;
}

test("every station, and its piece at every stage, stands inside the footprint of the desk it replaces, under the lamps", () => {
  for (const craft of CRAFTS) for (const lead of [false, true]) {
    if (lead && !LEAD_CRAFTS.includes(craft)) continue;
    const [w, d] = DESK_SIZE[lead ? "lead" : "console"];
    for (let stage = 0; stage <= STAGES[craft]; stage++) for (const seed of [0, 1, 2, 3, 7]) {
      for (const part of [...stationParts(craft, lead), ...pieceParts(craft, lead, stage, seed)]) {
        for (const [x, y, z] of corners(part)) {
          const what = `${lead ? "a lead's" : "a"} ${craft} station at stage ${stage}`;
          assert.ok(Math.abs(x) <= w / 2 + 1e-9 && Math.abs(z) <= d / 2 + 1e-9, `${what} sticks out at ${x.toFixed(2)},${z.toFixed(2)}`);
          assert.ok(y >= -0.03 && y <= 2, `${what} reaches ${y.toFixed(2)} m`);
        }
      }
    }
  }
});

test("a piece changes at every stage while its maker works", () => {
  for (const craft of CRAFTS) for (const lead of [false, true]) {
    for (let stage = 1; stage <= STAGES[craft]; stage++) {
      assert.notDeepEqual(pieceParts(craft, lead, stage, 1), pieceParts(craft, lead, stage - 1, 1), `${craft} at stage ${stage}`);
    }
  }
});

test("a piece grows a stage every STAGE_S of work, stands finished a while, and the next is started", () => {
  for (const craft of CRAFTS) {
    const seen = Array.from({ length: 40 }, (_, i) => stageAt(craft, i * STAGE_S + 1));
    const last = STAGES[craft];
    seen.slice(0, last + 1).forEach((s, i) => assert.equal(s, i, `${craft} after ${i} stages`));
    assert.equal(seen[last + 1], last, `${craft} stands finished`);
    assert.equal(seen[seen.indexOf(last) + 3], 0, `${craft} starts over`);
    assert.ok(seen.every((s) => s >= 0 && s <= last));
  }
});

test("in any size of team, every desk is a craft station, neighbours make different things and the lead has a larger one", () => {
  for (const crew of [0, 1, 2, 3, 5, 8, 12, 30, 80, 200]) {
    const plan = building(crew);
    const stations = studio(plan.corners);
    assert.equal(stations.length, plan.corners.reduce((n, c) => n + c.desks.length, 0), `${crew} crew: a station on every desk`);
    const makes = crafters(plan.corners);
    for (const c of plan.corners) {
      const here = stations.filter((s) => c.desks.includes(s.desk));
      const lead = here.filter((s) => s.lead);
      assert.equal(lead.length, 1, `${crew} crew: one lead's station in ${c.team.id}`);
      assert.ok(LEAD_CRAFTS.includes(lead[0]!.craft) && lead[0]!.desk.kind === "lead");
      const crewStations = here.filter((s) => !s.lead);
      crewStations.slice(1).forEach((s, i) => assert.notEqual(s.craft, crewStations[i]!.craft, `${crew} crew: places ${i} and ${i + 1} in ${c.team.id} make the same`));
      if (crewStations.length >= CRAFTS.length) assert.equal(new Set(crewStations.map((s) => s.craft)).size, CRAFTS.length, "a big room has every craft");
      // Everyone in the room makes what their own station is for.
      for (const s of here) if (s.desk.occupantId) assert.equal(makes.get(s.desk.occupantId), s.craft);
    }
    const inRooms = plan.corners.flatMap((c) => c.members.map((m) => m.id));
    assert.equal([...makes.keys()].sort().join(), inRooms.sort().join(), `${crew} crew: every member has a station`);
  }
});

test("the crafts a room starts from differ between teams, so rooms look different", () => {
  const first = new Set<Craft>();
  for (let i = 0; i < 12; i++) {
    const teams = [team(`team-${i}`)];
    const office = planBuilding([agent("l", { teamId: teams[0]!.id, role: "lead" }), agent("c", { teamId: teams[0]!.id })], teams, []);
    first.add(studio(office.corners)[0]!.craft);
  }
  assert.ok(first.size >= 3);
});

test("a maker's next piece begins when the finished one has stood its while", () => {
  for (const craft of CRAFTS) for (let i = 1, before = 0; i < 60; i++) {
    const round = roundAt(craft, i * STAGE_S + 1);
    assert.equal(round > before, stageAt(craft, i * STAGE_S + 1) === 0, `${craft} after ${i} stages`);
    before = round;
  }
});

test("painters near each other never have the same picture, and nobody paints the same one twice in a row, however they start and move", () => {
  for (const crew of [5, 12, 80]) {
    const painters = studio(building(crew).corners).filter((s) => s.craft === "painting");
    const far = (a: (typeof painters)[number], b: (typeof painters)[number]) => Math.hypot(a.desk.pos[0] - b.desk.pos[0], a.desk.pos[1] - b.desk.pos[1]);
    const hung = new Map<string, Hung>(), rounds = new Map(painters.map((s) => [s.key, 0])), seen = new Set<number>();
    for (let step = 0; step < 200; step++) {
      const before = new Map(hung);
      choosePictures(painters, (s) => rounds.get(s.key)!, hung);
      for (const s of painters) {
        const { round, picture } = hung.get(s.key)!, last = before.get(s.key);
        seen.add(picture);
        if (last && last.round !== round) assert.notEqual(picture, last.picture, "the next picture is another");
        if (last && last.round === round) assert.equal(picture, last.picture, "a picture stays until it is finished");
        for (const o of [...painters].filter((o) => o !== s).sort((a, b) => far(a, s) - far(b, s)).slice(0, 6)) assert.notEqual(hung.get(o.key)!.picture, picture, `${crew} crew: neighbours at step ${step}`);
      }
      // Somebody finishes.
      const s = painters[(step * 7) % painters.length]!;
      rounds.set(s.key, rounds.get(s.key)! + 1);
    }
    assert.equal(seen.size, PICTURES.length, "every picture gets painted");
  }
});

test("two painters who are moved together with the same picture do not keep it both", () => {
  const painters = studio(building(12).corners).filter((s) => s.craft === "painting").slice(0, 2);
  const hung = new Map<string, Hung>(painters.map((s) => [s.key, { round: 0, picture: 4 }]));
  choosePictures(painters, () => 0, hung);
  assert.notEqual(hung.get(painters[0]!.key)!.picture, hung.get(painters[1]!.key)!.picture);
});
