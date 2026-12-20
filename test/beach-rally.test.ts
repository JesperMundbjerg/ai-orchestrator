import { test } from "node:test";
import assert from "node:assert/strict";
import { BONE, BONES, bonePoint } from "../src/ui/world/regions/beach/athlete.ts";
import { BALL_R, COURT, KIND, KIND_NAMES, LANES, makeRally, NET_CLEAR, newFrame, PLAYERS, PUFFS, CLODS, RALLY_BUDGET, rallyAt, sideAt, teamOf, type RallyScript } from "../src/ui/world/regions/beach/rally.ts";
import { SCOREBOARD_BUDGET } from "../src/ui/world/regions/beach/scoreboard.ts";
import { athleteGeometry, ballGeometry, clodGeometry, shadowGeometry, sunbatherGeometry, triangles } from "../src/ui/world/regions/beach/athleteShapes.ts";
import { LOUNGER_TOP, STYLE, SUN_BONE, SUN_LOOKS, SUN_MAX, SUNBATHERS_BUDGET, pageTurn, sunMask, sunPose } from "../src/ui/world/regions/beach/athleteSun.ts";

const SEEDS = Array.from({ length: 24 }, (_, i) => i * 7919 + 3);
// Whole matches with short sets (to 3, the third to 2), so every part of a match (rallies, set
// ends, side switches, the match's end and the loop's seam) is quick to check; test/beach-match
// checks the scoring and a match to 21.
const SHORT = { setTo: 3, lastSetTo: 2, sets: 2 };
const scripts = new Map<number, RallyScript>(SEEDS.map((s) => [s, makeRally(s, { rules: SHORT, outer: s % 2 ? 1 : -1 })]));
const STEP = 1 / 120;

/** Every bone's origin of every athlete, as one flat list. */
const joints = (bones: Float32Array) => {
  const out: number[] = [];
  for (let b = 0; b < PLAYERS * BONES; b++) out.push(bones[b * 16 + 12]!, bones[b * 16 + 13]!, bones[b * 16 + 14]!);
  return out;
};

test("the same seed always plays the same rally, and different seeds play different ones", () => {
  const a = makeRally(42), b = makeRally(42);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
  const fa = newFrame(), fb = newFrame();
  rallyAt(a, 7.3, fa); rallyAt(b, 7.3, fb);
  assert.deepEqual([...fa.bones], [...fb.bones]);
  const plays = new Set(SEEDS.map((s) => scripts.get(s)!.contacts.map((c) => `${KIND_NAMES[c.kind]}${c.player}@${c.t.toFixed(1)}`).join()));
  assert.equal(plays.size, SEEDS.length);
});

test("each rally is a complete point: serve, passes, sets and attacks, ending in a kill, a ball out, in the net or blocked", () => {
  const kinds = new Set<string>(), ends = new Set<string>();
  for (const s of scripts.values()) {
    assert.ok(s.points.length >= 6);
    assert.equal(s.landings.length, s.points.length, "each point ends with the ball on the sand once");
    for (const list of s.actions) for (const a of list) kinds.add(KIND_NAMES[a.kind]!);
    // The rally's grammar on each side: pass/dig/dive, then set, then attack, alternating sides.
    for (let i = 0; i < s.points.length; i++) {
      const from = s.points[i]!.tServe, to = s.landings[i]!.t;
      const touches = s.contacts.filter((c) => c.t >= from - 1e-6 && c.t <= to);
      assert.equal(touches[0]!.kind, KIND.serve);
      const end = s.points[i]!.end;
      ends.add(end);
      // A stuff block is the defenders' one touch, after the attack.
      const block = end === "block" ? touches.pop()! : null;
      if (block) {
        assert.equal(block.kind, KIND.block);
        assert.notEqual(teamOf(block.player), teamOf(touches[touches.length - 1]!.player), "blocked by the other team");
        assert.ok(block.y > COURT.net, "the block's hands over the net");
      }
      for (let j = 1; j < touches.length; j += 3) {
        assert.ok(([KIND.pass, KIND.dig, KIND.dive] as number[]).includes(touches[j]!.kind));
        assert.equal(touches[j + 1]!.kind, KIND.set);
        assert.equal(touches[j + 2]!.kind, KIND.attack);
        assert.equal(teamOf(touches[j]!.player), teamOf(touches[j + 1]!.player), "two touches of one team");
        assert.notEqual(touches[j]!.player, touches[j + 1]!.player, "no player touches twice in a row");
        assert.equal(touches[j + 2]!.player, touches[j]!.player, "the first touch attacks");
        assert.notEqual(teamOf(touches[j]!.player), teamOf(touches[j - 1]!.player), "the ball crossed the net before");
      }
      // The point's winner serves next in its set; a ball out, in the net or blocked is lost by the
      // team that hit it, and lands on the attackers' side unless it went out.
      const last = touches[touches.length - 1]!, l = s.landings[i]!;
      const won = end === "kill" ? teamOf(last.player) : 1 - teamOf(last.player);
      assert.equal(won, s.points[i]!.winner);
      assert.equal(l.out, end === "out");
      const attackers = Math.sign(last.z);
      if (end === "net" || end === "block") assert.equal(Math.sign(l.z), attackers, `seed ${s.seed}: a ${end} ball drops on the attackers' side`);
      if (end === "kill") assert.equal(Math.sign(l.z), -attackers);
      if (!s.points[i]!.endsSet) assert.equal(teamOf(s.points[i + 1]!.server), won);
    }
  }
  for (const k of ["serve", "pass", "set", "attack", "block", "dig", "dive", "watch", "celebrate", "pickup", "carry", "toss", "catch", "walk"]) assert.ok(kinds.has(k), `some rally has a ${k}`);
  assert.deepEqual([...ends].sort(), ["block", "kill", "net", "out"]);
});

test("the ball stays in the court except for the balls hit out on purpose, and always clears the net", () => {
  const f = newFrame();
  for (const s of scripts.values()) {
    for (const l of s.landings) {
      const inside = Math.abs(l.x) <= COURT.halfWidth && Math.abs(l.z) <= COURT.half;
      assert.equal(inside, !l.out, `seed ${s.seed}: landing at (${l.x.toFixed(2)}, ${l.z.toFixed(2)}) ${l.out ? "meant out" : "meant in"}`);
      if (l.out) assert.ok(Math.abs(l.x) <= COURT.halfWidth + 1.3 && Math.abs(l.z) <= COURT.half + 1.4, "out, but not far out");
    }
    for (const c of s.contacts) {
      if (c.kind === KIND.serve) { assert.ok(Math.abs(c.z) > COURT.half - 1, "served from behind the line"); continue; }
      assert.ok(Math.abs(c.x) <= COURT.halfWidth && Math.abs(c.z) <= COURT.half, `seed ${s.seed}: ${KIND_NAMES[c.kind]} in the court`);
    }
    let prev: number[] | null = null;
    for (let t = 0; t < s.duration; t += STEP) {
      rallyAt(s, t, f);
      const [x, y, z] = f.ball;
      assert.ok(y! >= BALL_R - 1e-6 && y! < 11, `seed ${s.seed} t ${t.toFixed(2)}: ball at height ${y}`);
      // Carried round the post at a set's end, too.
      assert.ok(Math.abs(x!) < LANES[1] + 1 && Math.abs(z!) < COURT.half + 2.5, `seed ${s.seed} t ${t.toFixed(2)}: ball near the court`);
      // Carried round the post at a set's end, it passes outside the net.
      if (prev && Math.sign(prev[2]!) !== Math.sign(z!) && prev[2] !== 0 && Math.abs(x!) < LANES[0] - 0.5) {
        // Crossing the net: over its top and between the antennas.
        assert.ok(Math.min(prev[1]!, y!) >= COURT.net + NET_CLEAR - 0.05, `seed ${s.seed} t ${t.toFixed(2)}: crossed the net at ${y!.toFixed(2)} m`);
        assert.ok(Math.abs(x!) < COURT.halfWidth, `seed ${s.seed}: crossed between the antennas`);
      }
      prev = [x!, y!, z!];
    }
  }
});

test("players stay on their own side of the net, and change sides only round the post, outside it", () => {
  const f = newFrame();
  // The post's guy ropes reach 1.6 m out from it, to 6.35 m from the court's middle.
  const outside = LANES[0] - 0.4;
  for (const s of scripts.values()) for (let t = 0; t < s.duration; t += 0.05) {
    rallyAt(s, t, f);
    for (let p = 0; p < PLAYERS; p++) {
      const side = sideAt(s, p, t), x = f.places[p * 3]!, z = f.places[p * 3 + 1]!;
      const round = x * s.outer > outside;
      assert.ok(z * side >= 0.4 - 1e-9 || (round && Math.abs(z) <= 1.6 + 1e-9), `seed ${s.seed} t ${t.toFixed(2)}: athlete ${p} at (${x.toFixed(2)}, ${z.toFixed(2)})`);
      for (const b of [BONE.pelvis, BONE.lFoot, BONE.rFoot, BONE.head]) {
        const bx = f.bones[(p * BONES + b) * 16 + 12]!, bz = f.bones[(p * BONES + b) * 16 + 14]!;
        assert.ok(bz * side > 0.05 || bx * s.outer > outside - 0.4, `seed ${s.seed} t ${t.toFixed(2)}: athlete ${p} bone ${b} at (${bx.toFixed(2)}, ${bz.toFixed(2)})`);
      }
      assert.ok(Math.abs(x) < (round ? LANES[1] + 0.01 : COURT.halfWidth + 3) && Math.abs(z) < COURT.half + 3, `seed ${s.seed} t ${t.toFixed(2)}: athlete ${p} by the court`);
    }
  }
});

/** The most any joint moved between two frames. */
const moved = (a: number[], b: number[]) => {
  let most = 0;
  for (let i = 0; i < a.length; i += 3) most = Math.max(most, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!));
  return most;
};

test("the loop is seamless: nothing jumps anywhere, the wrap from end to start included", () => {
  const f = newFrame(), g = newFrame();
  for (const seed of SEEDS.slice(0, 10)) {
    const s = scripts.get(seed)!;
    let prevBall: number[] | null = null, prevJoints: number[] | null = null;
    // From a little before the end round to well past the start, then the whole loop. A step that
    // moves far is looked at closer: in a sixteenth of the time, anything continuous moves about a
    // sixteenth as far, while a jump stays a jump.
    for (let t = -1; t < s.duration + 0.5; t += STEP) {
      rallyAt(s, t, f);
      const ball = [...f.ball], js = joints(f.bones);
      if (prevBall) {
        const db = Math.hypot(ball[0]! - prevBall[0]!, ball[1]! - prevBall[1]!, ball[2]! - prevBall[2]!);
        const dj = moved(js, prevJoints!);
        if (db > 0.04 || dj > 0.04) {
          rallyAt(s, t - STEP / 16, g);
          const nb = Math.hypot(ball[0]! - g.ball[0]!, ball[1]! - g.ball[1]!, ball[2]! - g.ball[2]!), nj = moved(js, joints(g.bones));
          assert.ok(nb < Math.max(0.01, db / 4), `seed ${seed} t ${t.toFixed(4)}: the ball jumped (${db.toFixed(3)} m, then ${nb.toFixed(3)} m in a sixteenth of the time)`);
          assert.ok(nj < Math.max(0.01, dj / 4), `seed ${seed} t ${t.toFixed(4)}: a joint jumped (${dj.toFixed(3)} m, then ${nj.toFixed(3)} m in a sixteenth of the time)`);
        }
        assert.ok(db < 35 * STEP, `seed ${seed} t ${t.toFixed(3)}: the ball at ${(db / STEP).toFixed(1)} m/s`);
        assert.ok(dj < 30 * STEP, `seed ${seed} t ${t.toFixed(3)}: a joint at ${(dj / STEP).toFixed(1)} m/s`);
      }
      prevBall = ball; prevJoints = js;
    }
    // Exactly the same at the end as at the start.
    const a = newFrame(), b = newFrame();
    rallyAt(s, 0, a); rallyAt(s, s.duration - 1e-9, b);
    assert.ok(Math.hypot(a.ball[0]! - b.ball[0]!, a.ball[1]! - b.ball[1]!, a.ball[2]! - b.ball[2]!) < 1e-4);
    assert.ok(moved(joints(a.bones), joints(b.bones)) < 1e-4);
  }
});

test("each touch meets the ball with the body part that plays it, and the ball leaves from there", () => {
  const f = newFrame(), p = new Float64Array(6);
  for (const s of scripts.values()) for (const c of s.contacts) {
    rallyAt(s, c.t + 1e-7, f);
    assert.ok(Math.hypot(f.ball[0]! - c.x, f.ball[1]! - c.y, f.ball[2]! - c.z) < 1e-3, `seed ${s.seed}: the ball at the ${KIND_NAMES[c.kind]}`);
    const at = c.player * BONES * 16;
    // The nearest of the hands and forearms to the ball.
    let near = Infinity;
    for (const [b, y] of [[BONE.lHand, -0.09], [BONE.rHand, -0.09], [BONE.lFore, -0.18], [BONE.rFore, -0.18]] as const) {
      bonePoint(f.bones, at, b, 0, y, 0, p, 0);
      near = Math.min(near, Math.hypot(p[0]! - c.x, p[1]! - c.y, p[2]! - c.z));
    }
    assert.ok(near < 0.2, `seed ${s.seed}: ${KIND_NAMES[c.kind]} by ${c.player} at ${c.t.toFixed(2)}: hands ${near.toFixed(2)} m from the ball`);
  }
});

test("athletes stand on the sand, leave it only when they jump, and lie on it in a dive", () => {
  const f = newFrame();
  for (const seed of SEEDS.slice(0, 8)) {
    const s = scripts.get(seed)!;
    let airborne = 0, samples = 0;
    for (let t = 0; t < s.duration; t += 0.05) {
      rallyAt(s, t, f);
      for (let p = 0; p < PLAYERS; p++) {
        let low = Infinity;
        for (let b = 0; b < BONES; b++) low = Math.min(low, f.bones[(p * BONES + b) * 16 + 13]!);
        // No bone's joint is under the sand, and the pelvis is never above a jump's height.
        assert.ok(low > -0.02, `seed ${seed} t ${t.toFixed(2)}: athlete ${p} below the sand`);
        const hip = f.bones[(p * BONES + BONE.pelvis) * 16 + 13]!;
        assert.ok(hip < 1.85, `seed ${seed} t ${t.toFixed(2)}: athlete ${p} pelvis at ${hip.toFixed(2)}`);
        if (hip > 1.15) airborne++;
        samples++;
      }
    }
    assert.ok(airborne > 0 && airborne < samples * 0.1, "some jumps, but mostly on the ground");
  }
  // A diving athlete ends up lying: pelvis low, head forward of it.
  for (const s of scripts.values()) {
    const dive = s.contacts.find((c) => c.kind === KIND.dive);
    if (!dive) continue;
    rallyAt(s, dive.t + 0.6, f);
    assert.ok(f.bones[(dive.player * BONES + BONE.pelvis) * 16 + 13]! < 0.4, "lying on the sand");
    return;
  }
  assert.fail("no dive in any rally");
});

test("sand puffs where the ball lands and where someone dives", () => {
  const f = newFrame();
  for (const s of scripts.values()) {
    const l = s.landings[0]!;
    rallyAt(s, l.t + 0.1, f);
    let found = false;
    for (let j = 0; j < PUFFS; j++) if (f.puffs[j * 4 + 2]! >= 0 && Math.hypot(f.puffs[j * 4]! - l.x, f.puffs[j * 4 + 1]! - l.z) < 0.01) found = true;
    assert.ok(found, `seed ${s.seed}: a puff at the landing`);
  }
});

test("one rally's drawing fits RALLY_BUDGET", () => {
  const athlete = athleteGeometry(), ball = ballGeometry(), shadow = shadowGeometry(), clod = clodGeometry();
  const tris = triangles(athlete) * PLAYERS + triangles(ball) + triangles(shadow) * (PLAYERS + 1) + triangles(clod) * PUFFS * CLODS + SCOREBOARD_BUDGET.triangles;
  assert.ok(tris <= RALLY_BUDGET.triangles, `${tris} triangles`);
  assert.ok(tris > RALLY_BUDGET.triangles * 0.9, `${tris} triangles: the budget should be close to what is drawn`);
  assert.equal(RALLY_BUDGET.instances, PLAYERS + (PLAYERS + 1) + PUFFS * CLODS);
  assert.equal(RALLY_BUDGET.calls, 4 + SCOREBOARD_BUDGET.calls);
  for (const g of [athlete, ball, shadow, clod]) g.dispose();
});

// Sunbathers. A spot is a lounger: the figure lies along its local z, head to +z, on a surface at y + 0.4.
const SPOTS = [{ x: 3, y: 0.35, z: -2, yaw: 0 }, { x: -1, y: 0.2, z: 4, yaw: Math.PI / 2 }, { x: 0, y: 0, z: 0, yaw: -2.3 }];
/** Point (x, y, z) in a spot's own frame. */
const inSpot = (s: (typeof SPOTS)[number], x: number, y: number, z: number) => {
  const dx = x - s.x, dz = z - s.z, c = Math.cos(s.yaw), n = Math.sin(s.yaw);
  return [dx * c - dz * n, y - s.y, dx * n + dz * c] as const;
};

test("twelve sunbathers, each different: the ways of lying, skin, swimwear, sunglasses, hats and books", () => {
  assert.equal(SUN_LOOKS.length, SUN_MAX);
  assert.equal(SUN_MAX, 12);
  assert.deepEqual(new Set(SUN_LOOKS.map((l) => l.style)), new Set(Object.values(STYLE)));
  assert.ok(new Set(SUN_LOOKS.map((l) => l.skin)).size >= 5, "varied skin");
  assert.ok(new Set(SUN_LOOKS.map((l) => l.suit)).size >= 5, "varied swimwear");
  assert.ok(new Set(SUN_LOOKS.map((l) => l.hairColor)).size >= 4, "varied hair");
  for (const has of [(l: (typeof SUN_LOOKS)[number]) => l.glasses, (l: (typeof SUN_LOOKS)[number]) => l.sunHat > 0, (l: (typeof SUN_LOOKS)[number]) => l.book, (l: (typeof SUN_LOOKS)[number]) => l.top, (l: (typeof SUN_LOOKS)[number]) => l.knee >= 0]) {
    const n = SUN_LOOKS.filter(has).length;
    assert.ok(n > 0 && n < SUN_MAX, "some but not all");
  }
  for (const l of SUN_LOOKS) {
    // Books for the readers only, and the bones of what a figure lacks hidden.
    assert.equal(l.book, l.style === STYLE.reader || l.style === STYLE.propped);
    const m = sunMask(l);
    assert.equal(Boolean(m & (1 << SUN_BONE.book)), l.book);
    assert.equal(Boolean(m & (1 << SUN_BONE.hat)), l.sunHat > 0);
    assert.equal(Boolean(m & (1 << SUN_BONE.top)), l.top);
  }
});

test("each sunbather lies on its lounger, head to +z, nothing under the lying surface or off its sides", () => {
  const m = new Float32Array(BONES * 16), q = new Float64Array(3);
  for (const s of SPOTS) for (const look of SUN_LOOKS) for (const t of [0, 3.3, 11.7, 40]) {
    sunPose(look, t, s.x, s.y, s.z, s.yaw, m, 0);
    const mask = sunMask(look);
    for (let b = 0; b < BONES; b++) {
      if (!(mask & (1 << b))) continue;
      const [x, y, z] = inSpot(s, m[b * 16 + 12]!, m[b * 16 + 13]!, m[b * 16 + 14]!);
      assert.ok(y > LOUNGER_TOP - 0.02, `style ${look.style} bone ${b} under the surface (${y.toFixed(2)})`);
      assert.ok(Math.abs(x) < 0.45 && Math.abs(z) < 1.15, `style ${look.style} bone ${b} off the lounger at (${x.toFixed(2)}, ${z.toFixed(2)})`);
      assert.ok(y < LOUNGER_TOP + 1, "lying, not standing");
    }
    const head = inSpot(s, m[BONE.head * 16 + 12]!, 0, m[BONE.head * 16 + 14]!), hip = inSpot(s, m[12]!, m[13]!, m[14]!);
    assert.ok(head[2] - hip[2] > 0.4, "head towards +z");
    assert.ok(Math.abs(hip[0]) < 0.01 && Math.abs(hip[2]) < 0.01 && Math.abs(hip[1] - LOUNGER_TOP - 0.1 * look.scale) < 1e-4, "the pelvis in the middle, on the surface");
    if (look.book) {
      // The book between the hands.
      bonePoint(m, 0, BONE.lHand, 0, -0.08, 0, q); const l = [...q];
      bonePoint(m, 0, BONE.rHand, 0, -0.08, 0, q);
      const mid = [(l[0]! + q[0]!) / 2, (l[1]! + q[1]!) / 2, (l[2]! + q[2]!) / 2];
      assert.ok(Math.hypot(mid[0]! - m[SUN_BONE.book * 16 + 12]!, mid[1]! - m[SUN_BONE.book * 16 + 13]!, mid[2]! - m[SUN_BONE.book * 16 + 14]!) < 1e-4);
      assert.ok(Math.hypot(l[0]! - q[0]!, l[1]! - q[1]!, l[2]! - q[2]!) < 0.3, "hands close enough to hold it");
    }
  }
});

test("sunbathers idle gently and smoothly: they breathe, sway and turn pages, but stay put", () => {
  const a = new Float32Array(BONES * 16), b = new Float32Array(BONES * 16), first = new Float32Array(BONES * 16), s = SPOTS[0]!, h = 1 / 60;
  for (const look of SUN_LOOKS) {
    let moved = 0;
    sunPose(look, 0, s.x, s.y, s.z, s.yaw, a, 0);
    first.set(a);
    for (let t = h; t < 30; t += h) {
      sunPose(look, t, s.x, s.y, s.z, s.yaw, b, 0);
      for (let k = 0; k < BONES; k++) {
        // The page snaps back from behind the book's cover to the right-hand pages, out of sight.
        if (k === SUN_BONE.page) continue;
        const d = Math.hypot(b[k * 16 + 12]! - a[k * 16 + 12]!, b[k * 16 + 13]! - a[k * 16 + 13]!, b[k * 16 + 14]! - a[k * 16 + 14]!);
        assert.ok(d < 1.2 * h, `style ${look.style} bone ${k} at ${(d / h).toFixed(2)} m/s, t ${t.toFixed(2)}`);
        moved = Math.max(moved, Math.hypot(b[k * 16 + 12]! - first[k * 16 + 12]!, b[k * 16 + 13]! - first[k * 16 + 13]!, b[k * 16 + 14]! - first[k * 16 + 14]!));
      }
      assert.equal(b[12], a[12]); assert.equal(b[14], a[14]);
      a.set(b);
    }
    assert.ok(moved > 0.02 && moved < 0.6, `style ${look.style} moves ${moved.toFixed(3)} m at most`);
  }
  // A reader turns a page every 9 to 14 seconds.
  const reader = SUN_LOOKS.find((l) => l.book)!;
  let turns = 0, prev = pageTurn(reader, 0);
  for (let t = 0.05; t < 60; t += 0.05) { const p = pageTurn(reader, t); if (prev < 0.5 && p >= 0.5) turns++; prev = p; }
  assert.ok(turns >= 4 && turns <= 7, `${turns} pages a minute`);
});

test("twelve sunbathers' drawing fits SUNBATHERS_BUDGET", () => {
  const g = sunbatherGeometry(), shadow = shadowGeometry();
  const tris = (triangles(g) + triangles(shadow)) * SUN_MAX;
  assert.ok(tris <= SUNBATHERS_BUDGET.triangles && tris > SUNBATHERS_BUDGET.triangles * 0.9, `${tris} triangles`);
  assert.deepEqual([SUNBATHERS_BUDGET.calls, SUNBATHERS_BUDGET.instances], [2, SUN_MAX * 2]);
  g.dispose(); shadow.dispose();
});
