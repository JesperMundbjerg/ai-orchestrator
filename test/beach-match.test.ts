import { test } from "node:test";
import assert from "node:assert/strict";
import { BEACH, matchAt, newState, nextServer, PHASE, PHASE_NAMES, playMatch, SCORE_DELAY, setWon, type MatchPoint, type Rules } from "../src/ui/world/regions/beach/match.ts";
import { makeRally, newFrame, PLAYERS, rallyAt, sideAt, teamOf, type RallyScript } from "../src/ui/world/regions/beach/rally.ts";
import { boardKey, paintBoard, scoreboardPlace, type Paint2D } from "../src/ui/world/regions/beach/scoreboard.ts";

const SEEDS = Array.from({ length: 200 }, (_, i) => i * 104729 + 11);
const matches = SEEDS.map((s) => playMatch(s));
/** Short sets, so a whole match's motion is quick to check. */
const SHORT: Rules = { setTo: 3, lastSetTo: 2, sets: 2 };

/** The match's sets, each its rallies in order. */
const bySet = (m: MatchPoint[]) => {
  const out: MatchPoint[][] = [];
  for (const p of m) (out[p.set] ??= []).push(p);
  return out;
};

test("a set is won at 21 (15 in the third) by two clear, with no cap", () => {
  assert.ok(setWon(21, 19, 21) && setWon(21, 0, 21) && setWon(15, 13, 15) && setWon(30, 28, 21));
  assert.ok(!setWon(21, 20, 21) && !setWon(20, 18, 21) && !setWon(14, 12, 15) && !setWon(29, 28, 21));
  let deuce = 0;
  for (const m of matches) {
    const sets = bySet(m);
    for (const [i, rallies] of sets.entries()) {
      const to = i === 2 ? 15 : 21;
      const lastP = rallies[rallies.length - 1]!;
      const a = lastP.score[0] + (lastP.winner === 0 ? 1 : 0), b = lastP.score[1] + (lastP.winner === 1 ? 1 : 0);
      const [w, l] = a > b ? [a, b] : [b, a];
      assert.ok(w >= to && w - l >= 2, `set ${i + 1} ended ${a}-${b}`);
      assert.ok(w === to || w - l === 2, `set ${i + 1} went on past being won: ${a}-${b}`);
      if (w > to) deuce++;
      // No rally before the last had the set won already; each rally adds one point to its winner.
      rallies.forEach((p, j) => {
        assert.ok(!setWon(p.score[0], p.score[1], to) && !setWon(p.score[1], p.score[0], to));
        assert.equal(p.endsSet, j === rallies.length - 1);
        if (j > 0) {
          const q = rallies[j - 1]!;
          assert.deepEqual(p.score, [q.score[0] + (q.winner === 0 ? 1 : 0), q.score[1] + (q.winner === 1 ? 1 : 0)]);
        } else assert.deepEqual(p.score, [0, 0]);
        // A set point is a rally one team wins the set with if it wins it.
        assert.equal(p.setPoint, setWon(p.score[0] + 1, p.score[1], to) || setWon(p.score[1] + 1, p.score[0], to));
      });
    }
  }
  assert.ok(deuce > 0, "some sets go past 21 (or 15), won by two");
});

test("best of three: the first team to two sets wins, then the match is over", () => {
  let three = 0, two = 0;
  for (const m of matches) {
    const sets = bySet(m), won = [0, 0];
    for (const rallies of sets) won[rallies[rallies.length - 1]!.winner]!++;
    assert.equal(Math.max(...won), 2);
    assert.equal(sets.length, won[0]! + won[1]!);
    const last = m[m.length - 1]!;
    assert.ok(last.endsMatch && m.filter((p) => p.endsMatch).length === 1, "only the last rally ends the match");
    if (sets.length === 3) three++; else two++;
    for (const p of m) assert.equal(p.matchPoint, p.setPoint && (p.sets[0] === 1 && setWon(p.score[0] + 1, p.score[1], p.set === 2 ? 15 : 21) || p.sets[1] === 1 && setWon(p.score[1] + 1, p.score[0], p.set === 2 ? 15 : 21)));
  }
  assert.ok(three > 20 && two > 20, `${two} matches in two sets, ${three} in three`);
});

test("the teams switch sides after each set", () => {
  for (const m of matches) for (const p of m) assert.equal(p.flipped, p.set % 2 === 1, "team 0 on −z in sets 1 and 3, on +z in set 2");
});

test("the serve: the rally's winner serves next, the same server while it keeps winning, and the partners alternate", () => {
  for (const m of matches) for (const rallies of bySet(m)) {
    // Each team's servers in the order they took the serve: alternating within the team.
    const turns: number[][] = [[], []];
    rallies.forEach((p, j) => {
      if (j > 0) {
        const q = rallies[j - 1]!;
        assert.equal(teamOf(p.server), q.winner, "the winner serves");
        if (q.winner === teamOf(q.server)) assert.equal(p.server, q.server, "a team that wins its serve keeps its server");
      }
      const list = turns[teamOf(p.server)]!;
      if (list[list.length - 1] !== p.server || j === 0) list.push(p.server);
    });
    for (const list of turns) for (let k = 1; k < list.length; k++) assert.notEqual(list[k], list[k - 1], "the partners take turns serving");
  }
  // The second set starts with the team that received first in the first.
  for (const m of matches) { const sets = bySet(m); assert.notEqual(teamOf(sets[1]![0]!.server), teamOf(sets[0]![0]!.server)); }
  // nextServer on its own: a side-out goes to the player who did not serve last for that team.
  const order = [[0, 1], [3, 2]] as const, last = [0, -1];
  assert.equal(nextServer(0, 0, order, last), 0);
  assert.equal(nextServer(0, 1, order, last), 3);
  assert.equal(nextServer(3, 0, order, last), 1);
  assert.equal(nextServer(1, 1, order, last), 2);
  assert.equal(nextServer(2, 0, order, last), 0);
});

test("the same seed always plays the same match, and seeds play different ones", () => {
  assert.deepEqual(playMatch(5), playMatch(5));
  assert.equal(new Set(matches.map((m) => m.map((p) => p.winner).join(""))).size, matches.length);
  const a = makeRally(9, { rules: SHORT }), b = makeRally(9, { rules: SHORT });
  const s = newState(), t = newState();
  for (let x = 0; x < a.duration; x += 0.37) assert.deepEqual(matchAt(a, x, s), matchAt(b, x, t));
});

/** What the board should show at t, worked out from the rallies alone. */
function expected(script: RallyScript, t: number) {
  const pts = script.points;
  let j = -1;
  for (let i = 0; i < pts.length; i++) if (pts[i]!.tEnd + SCORE_DELAY <= t) j = i;
  if (j < 0) return { score: [0, 0], sets: [0, 0] };
  const p = pts[j]!;
  const score = [p.score[0] + (p.winner === 0 ? 1 : 0), p.score[1] + (p.winner === 1 ? 1 : 0)];
  const sets = [p.sets[0] + (p.endsSet && p.winner === 0 ? 1 : 0), p.sets[1] + (p.endsSet && p.winner === 1 ? 1 : 0)];
  // Reset for the next set once the teams stand ready for its first serve.
  const nextServe = j + 1 < pts.length ? pts[j + 1]!.tServe : script.duration + 1.6;
  if (p.endsSet && t >= nextServe - 2.6) return { score: [0, 0], sets: p.endsMatch ? [0, 0] : sets };
  return { score, sets };
}

const shortScripts = [3, 17, 29, 41, 58, 77].map((s) => makeRally(s, { rules: SHORT, outer: s % 2 ? 1 : -1 }));

test("any moment shows a consistent score: the points won so far in the set, and the sets won", () => {
  const s = newState();
  for (const script of [...shortScripts, makeRally(2)]) {
    // A camera arriving at any moment, the loop's repeats included.
    for (let k = 0; k < 4000; k++) {
      const t = ((k * 0.6180339887) % 1) * script.duration;
      const want = expected(script, t);
      matchAt(script, t + script.duration * ((k % 5) - 2), s);
      assert.deepEqual([s.score, s.sets], [want.score, want.sets], `seed ${script.seed} at ${t.toFixed(2)} s`);
    }
    // Walking through the loop, the score only ever goes up by one point at a time within a set.
    let prev = matchAt(script, 0, newState());
    assert.deepEqual([prev.score, prev.sets], [[0, 0], [0, 0]], "the loop starts at 0-0");
    for (let t = 0.05; t < script.duration; t += 0.05) {
      const now = matchAt(script, t, newState());
      const dp = now.score[0] + now.score[1] - prev.score[0] - prev.score[1];
      const ds = now.sets[0] + now.sets[1] - prev.sets[0] - prev.sets[1];
      assert.ok(dp === 0 || (dp === 1 && ds <= 1) || (now.score[0] === 0 && now.score[1] === 0), `seed ${script.seed} at ${t.toFixed(2)}: ${prev.score} → ${now.score}`);
      prev = now;
    }
  }
});

test("the board shows each point as it is won, a set's last point with the set, and 0-0 for the next", () => {
  for (const script of shortScripts) {
    const s = newState();
    for (const p of script.points) {
      matchAt(script, p.tEnd + SCORE_DELAY + 0.01, s);
      assert.deepEqual(s.score, [p.score[0] + (p.winner === 0 ? 1 : 0), p.score[1] + (p.winner === 1 ? 1 : 0)]);
      if (p.endsSet) assert.equal(s.sets[p.winner], p.sets[p.winner]! + 1);
      // At the serve, the score before it, the right server and the sides it is played on.
      matchAt(script, p.tServe, s);
      assert.deepEqual(s.score, p.score);
      assert.deepEqual(s.sets, p.sets);
      assert.equal(s.server, p.server);
      assert.equal(s.flipped, p.flipped);
      assert.equal(s.phase, PHASE.rally);
      matchAt(script, p.tServe - 1.5, s);
      assert.equal(PHASE_NAMES[s.phase], "serve");
    }
  }
});

test("at a set's end the winners celebrate and all four walk round the post to the other side, outside the court", () => {
  const f = newFrame(), s = newState();
  for (const script of shortScripts) {
    const ends = script.points.filter((p) => p.endsSet);
    assert.equal(script.celebrations.length, ends.length);
    // A switch after every set but the last of a match that ends where it began.
    const flips = ends.filter((p, i) => p.flipped !== (script.points[script.points.indexOf(p) + 1]?.flipped ?? false)).length;
    assert.equal(script.switches.length, flips);
    assert.ok(flips >= 1);
    for (const sw of script.switches) {
      matchAt(script, (sw.t0 + sw.t1) / 2, s);
      assert.equal(PHASE_NAMES[s.phase], "switch");
      for (let p = 0; p < PLAYERS; p++) {
        const crossing = script.crossings[p]!.filter((c) => c >= sw.t0 && c <= sw.t1);
        assert.equal(crossing.length, 1, `seed ${script.seed}: athlete ${p} crosses once in the switch`);
        // Where it crosses, it is outside the post and its guy ropes, on the scorer's side.
        rallyAt(script, crossing[0]!, f);
        const x = f.places[p * 3]!;
        assert.ok(x * script.outer > 6.5, `seed ${script.seed}: athlete ${p} crosses at x ${x.toFixed(2)}`);
      }
    }
    for (const c of script.celebrations) {
      matchAt(script, (c.t0 + c.t1) / 2, s);
      assert.equal(PHASE_NAMES[s.phase], "celebrate");
      const won = script.points.find((p) => p.endsSet && p.tEnd < c.t0 && p.tEnd > c.t0 - 2)!;
      const jumps = script.actions.slice(won.winner * 2, won.winner * 2 + 2).flat().filter((a) => a.kind === 8 && a.tc >= c.t0 - 0.01 && a.tc < c.t1);
      assert.ok(jumps.length >= 2, `seed ${script.seed}: the winners celebrate the set (${jumps.length} jumps)`);
    }
    // At every rally, each athlete plays on its team's side as the match says.
    for (const p of script.points) for (let a = 0; a < PLAYERS; a++) {
      const want = (teamOf(a) === 0 ? -1 : 1) * (p.flipped ? -1 : 1);
      assert.equal(sideAt(script, a, p.tServe), want);
    }
  }
});

test("a whole match to 21 plays through without a seam, the teams back where they began", () => {
  const script = makeRally(1);
  assert.ok(script.points.length >= 70, `${script.points.length} rallies`);
  assert.ok(script.duration > 15 * 60 && script.duration < 45 * 60, `a match of ${(script.duration / 60).toFixed(1)} min`);
  const a = newFrame(), b = newFrame();
  rallyAt(script, 0, a); rallyAt(script, script.duration - 1e-9, b);
  for (let i = 0; i < a.bones.length; i++) assert.ok(Math.abs(a.bones[i]! - b.bones[i]!) < 1e-4);
  for (let p = 0; p < PLAYERS; p++) assert.equal(script.crossings[p]!.length % 2, 0);
  const s = newState();
  assert.deepEqual(matchAt(script, script.duration - 0.01, s).score, [0, 0]);
});

test("rallies end in kills, balls out, in the net and blocks, all of them in a match", () => {
  const script = makeRally(1);
  const ends = new Set(script.points.map((p) => p.end));
  assert.deepEqual([...ends].sort(), ["block", "kill", "net", "out"]);
  for (const p of script.points) {
    const l = script.landings.find((x) => x.t === p.tEnd)!;
    assert.equal(l.end, p.end);
  }
});

test("the scoreboard repaints only when what it shows changes, and paints both teams' points and sets", () => {
  const script = shortScripts[0]!, s = newState();
  let paints = 0, last = -1, frames = 0;
  for (let t = 0; t < script.duration; t += 1 / 60, frames++) {
    const key = boardKey(matchAt(script, t, s));
    if (key !== last) { paints++; last = key; }
  }
  // One paint per point won and one per reset, give or take: nowhere near one a frame.
  assert.ok(paints <= script.points.length * 2 + 4 && paints >= script.points.length, `${paints} paints in ${frames} frames`);
  const texts: string[] = [], fills: string[] = [];
  const g: Paint2D = {
    fillStyle: "", font: "", textAlign: "left", textBaseline: "top", lineWidth: 1, strokeStyle: "",
    fillRect() { fills.push(String(this.fillStyle)); }, fillText(t) { texts.push(t); }, beginPath() {}, arc() {}, fill() { fills.push(String(this.fillStyle)); }, stroke() {},
  };
  paintBoard(g, { score: [14, 12], sets: [1, 0], server: 2 }, [{ kit: "#e23b2e", trim: "#f4f1ea" }, { kit: "#1d6fd1", trim: "#f4f1ea" }]);
  assert.deepEqual(texts, ["14", "12"]);
  assert.ok(fills.includes("#e23b2e") && fills.includes("#1d6fd1"), "each team in its colour");
  // Turned to the stands off the court's −z end, on the scorer's side.
  for (const o of [1, -1] as const) {
    const b = scoreboardPlace(o);
    assert.ok(b.x * o > 8 && Math.cos(b.yaw) < -0.8, "facing −z, towards the stands");
  }
});
