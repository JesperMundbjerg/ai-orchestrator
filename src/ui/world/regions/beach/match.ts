// A beach-volleyball match's score, as pure rules and a pure lookup by time. `playMatch(seed)` says
// who wins each rally of a whole match, who serves it, which side each team plays on and how the
// score stands; rally.ts plays those rallies out, writing down when each is served and won and when
// the teams switch sides, and `matchAt(timeline, t)` reads the score, the server, the sides and the
// phase at any moment of the loop. No three.js, no React; test/beach-match.test.ts checks it.
//
// The rules (FIVB beach, 2 vs 2): every rally wins a point. Sets go to 21 points, the third to 15,
// and are won by 2 clear (no cap); the first team to two sets wins the match. The rally's winner
// serves the next one; a team keeps its server while it keeps winning, and when it wins the serve
// back its other player serves (A1, B1, A2, B2, …). The second set starts with the team that
// received first in the first; the third has a new toss. The teams switch sides of the net when a
// set is won (the founder's rule for the courts: not every 7 points as on tour).
//
// Teams and players as in rally.ts: team 0 is athletes 0 and 1, team 1 is 2 and 3. Team 0 starts the
// match on the −z side; `flipped` is true while it plays on +z.

export interface Rules {
  /** Points to win a set, and the deciding set. */
  setTo: number;
  lastSetTo: number;
  /** Sets to win the match. */
  sets: number;
}
export const BEACH: Rules = { setTo: 21, lastSetTo: 15, sets: 2 };

/** How a rally ends: the attacker's kill, the attacker hits it out, into the net, or is blocked. */
export type End = "kill" | "out" | "net" | "block";
export const ENDS: readonly End[] = ["kill", "out", "net", "block"];

export interface MatchPoint {
  /** 0-based set. */
  set: number;
  server: number;
  winner: number;
  /** The points and sets before this rally. */
  score: readonly [number, number];
  sets: readonly [number, number];
  /** Team 0 plays on +z in this rally. */
  flipped: boolean;
  /** This rally wins its set, and the match. */
  endsSet: boolean;
  endsMatch: boolean;
  /** One team could win the set (or the match) with this rally. */
  setPoint: boolean;
  matchPoint: boolean;
}

/** Whether a set stands won at a to b (by team 0) with `to` points needed. */
export const setWon = (a: number, b: number, to: number) => a >= to && a - b >= 2;

export function rng(seed: number) {
  let a = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The serving rule: who serves next, given who served the rally just played and who won it.
 * `order[team]` is that team's serving order for the set and `last[team]` the index (into it) of
 * its player who served last, or −1; `last` is updated.
 */
export function nextServer(server: number, winner: number, order: readonly (readonly [number, number])[], last: number[]): number {
  if (winner === server >> 1) return server;
  const i = last[winner] === -1 ? 0 : 1 - last[winner]!;
  last[winner] = i;
  return order[winner]![i]!;
}

/** A whole match, rally by rally. Deterministic: the same seed and rules always play the same match. */
export function playMatch(seed: number, rules: Rules = BEACH): MatchPoint[] {
  const rand = rng(seed * 7 + 0x5bd1);
  const out: MatchPoint[] = [];
  const sets: [number, number] = [0, 0];
  // How much stronger team 0 is, for this match (each rally's odds lean on it, a little on momentum).
  const edge = (rand() - 0.5) * 0.16;
  let firstServingTeam = rand() < 0.5 ? 0 : 1;
  for (let set = 0; sets[0] < rules.sets && sets[1] < rules.sets; set++) {
    const last = rules.sets * 2 - 2;
    const to = set === last ? rules.lastSetTo : rules.setTo;
    if (set === 1) firstServingTeam = 1 - firstServingTeam;
    else if (set > 1) firstServingTeam = rand() < 0.5 ? 0 : 1;
    const order = [0, 1].map((team) => (rand() < 0.5 ? [team * 2, team * 2 + 1] : [team * 2 + 1, team * 2]) as [number, number]);
    const lastServed = [-1, -1];
    lastServed[firstServingTeam] = 0;
    let server = order[firstServingTeam]![0]!;
    const score: [number, number] = [0, 0];
    const flipped = set % 2 === 1;
    // A set's form: one team on a run now and then.
    let streak = 0;
    for (;;) {
      // The receiving team wins most rallies (the side-out), about 58 in 100.
      const p0 = (server >> 1 === 0 ? 0.42 : 0.58) + edge + Math.max(-0.1, Math.min(0.1, streak * 0.025));
      const winner = rand() < p0 ? 0 : 1;
      const after: [number, number] = [score[0] + (winner === 0 ? 1 : 0), score[1] + (winner === 1 ? 1 : 0)];
      const endsSet = setWon(after[0], after[1], to) || setWon(after[1], after[0], to);
      const endsMatch = endsSet && sets[winner] + 1 === rules.sets;
      const could = (team: number) => setWon(score[team]! + 1, score[1 - team]!, to);
      const setPoint = could(0) || could(1);
      const matchPoint = (could(0) && sets[0] + 1 === rules.sets) || (could(1) && sets[1] + 1 === rules.sets);
      out.push({ set, server, winner, score: [score[0], score[1]], sets: [sets[0], sets[1]], flipped, endsSet, endsMatch, setPoint, matchPoint });
      streak = winner === 0 ? Math.max(0, streak) + 1 : Math.min(0, streak) - 1;
      score[0] = after[0]; score[1] = after[1];
      if (endsSet) { sets[winner]++; break; }
      server = nextServer(server, winner, order, lastServed);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The match in time.

/** What the scoreboard shows from `t` on: both teams' points and sets. */
export interface BoardEvent { t: number; score: readonly [number, number]; sets: readonly [number, number] }
/** A rally in time: its toss, its serve's contact and when the ball came down. */
export interface TimedPoint extends MatchPoint { tToss: number; tServe: number; tEnd: number; end: End }
export interface Timeline {
  /** The loop's length, seconds. */
  duration: number;
  points: readonly TimedPoint[];
  /** Board changes, in order; the first at 0 (the match's start: 0-0, sets 0-0). */
  board: readonly BoardEvent[];
  /** The side switches: from the first athlete setting off to the last arriving, and when team 0 is across. */
  switches: readonly { t0: number; t1: number; mid: number }[];
  /** After the match point, while the winners celebrate. */
  celebrations: readonly { t0: number; t1: number; match: boolean }[];
}

/** A short wait between the ball landing and the board showing it, as a scorer flips a card. */
export const SCORE_DELAY = 0.8;

export const PHASE = { serve: 0, rally: 1, point: 2, celebrate: 3, switch: 4 } as const;
export type Phase = (typeof PHASE)[keyof typeof PHASE];
export const PHASE_NAMES = Object.keys(PHASE) as (keyof typeof PHASE)[];

export interface MatchState {
  score: [number, number];
  sets: [number, number];
  /** 0-based set being played (or about to be). */
  set: number;
  /** Who serves the rally under way or the next one. */
  server: number;
  /** Team 0 on +z. */
  flipped: boolean;
  phase: Phase;
  /** The rally under way or the next one, an index into `points`. */
  point: number;
}
export const newState = (): MatchState => ({ score: [0, 0], sets: [0, 0], set: 0, server: 0, flipped: false, phase: PHASE.serve, point: 0 });

/** The last index i with key(list[i]) ≤ t, or −1. */
function before<T>(list: readonly T[], t: number, key: (x: T) => number) {
  let lo = -1, hi = list.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (key(list[m]!) <= t) lo = m; else hi = m - 1; }
  return lo;
}

/** The match at time t (any value: the loop repeats) into `out`. Allocates nothing. */
export function matchAt(tl: Timeline, t: number, out: MatchState): MatchState {
  const d = tl.duration;
  t = ((t % d) + d) % d;
  const b = tl.board[Math.max(0, before(tl.board, t, (e) => e.t))]!;
  out.score[0] = b.score[0]; out.score[1] = b.score[1]; out.sets[0] = b.sets[0]; out.sets[1] = b.sets[1];
  // The rally under way or next: the first whose ball has not come down yet.
  const ended = before(tl.points, t, (p) => p.tEnd);
  const next = (ended + 1) % tl.points.length, p = tl.points[next]!;
  out.point = next; out.server = p.server; out.set = p.set;
  let flips = 0;
  for (const s of tl.switches) if (s.mid <= t) flips++;
  out.flipped = flips % 2 === 1;
  if (ended + 1 < tl.points.length && t >= p.tToss) out.phase = PHASE.rally;
  else if (tl.switches.some((s) => t >= s.t0 && t < s.t1)) out.phase = PHASE.switch;
  else if (tl.celebrations.some((c) => t >= c.t0 && t < c.t1)) out.phase = PHASE.celebrate;
  else if (ended + 1 < tl.points.length && t >= p.tServe - 2.2) out.phase = PHASE.serve;
  else if (ended + 1 === tl.points.length && t >= d - 0.6) out.phase = PHASE.serve;
  else out.phase = PHASE.point;
  return out;
}
