// Steering the founder's eagle down the groomed run with A and D: a pure, fixed-step carve.
//
// The state is kept in the run's own frame: metres down the centreline (u), metres right of it (s),
// the skis' angle to the way down (a, positive turned right, as the founder sees it from behind) and
// the speed along the skis (v). The skis carve: they go where they point, never sideways, so turning
// is all the founder decides; gravity does the rest. The pull along the skis is read from the drawn
// snow itself (`SkiArea.groundAt`), so the fall line, not the centreline, is fastest; turning across
// it slows the eagle, pointing back up stops it, and it never climbs on its own. Drag keeps the top
// speed near the skiers' pace.
//
// Every step is H seconds of the skiers' own clock, whatever the frame rate: `stepRun` is a pure
// function of (state, steer) to the next state, and a frame takes as many whole steps as fit (the
// runner in descent.ts draws between the last two). Hands off, the skis first straighten down the
// run, then fall back into the gentle S-turns the descent always had, about the line the eagle is on.
//
// Bounds without walls: within EDGE of either side of the groomed band the snow turns the skis back
// in and takes the outward part out of their motion, so the eagle slides along the edge and turns
// in. Towards the bottom the band's left side moves right, so the eagle finishes in its own lane south
// of the skiers' line and the queue, and runs out to a stop LEAVE metres before the run's end.
//
// Skiers: within AVOID metres the eagle slides aside, away from the skier (across the run), and no
// closer than GAP: a skier closing faster than the slide is undone by pushing the eagle back out
// to GAP, straight away from the skier. The skiers themselves never notice; their motion is theirs.
//
// The top: steering may start at the pair, before the run's own start, so above u = 0 the frame
// carries on straight up the run's first heading (to U_TOP, the pair's level). The top station's
// bull wheel and the low chairs coming into it are kept out of: the eagle slides round them.
import type { Lane, SkiArea } from "./ski.ts";
import { POSE, SKIERS, placement } from "./ski.ts";
import { BOTTOM, RUN_LENGTH, TOP as STATION, between } from "./mountain.ts";

/** Seconds per step: every descent is stepped on this grid of the skiers' clock. */
export const H = 1 / 120;
/** The lane the eagle starts in (and finishes in), metres right of the centreline going down. */
export const LANE = 11.5;
/** The groomed band: soft from EDGE inside its sides, never past LIMIT; at the finish the left side is at FINISH_LEFT. */
export const LIMIT = 17.5, EDGE = 3.5, FINISH_LEFT = 9;
/** The left side moves from -LIMIT to FINISH_LEFT between these distances down the run. */
const HERD_FROM = 175, HERD_TO = 255;
/** The run-out: braking begins LEAVE metres before the run's end and stops within RUN_OUT. */
export const LEAVE = 14, RUN_OUT = 6;
export const U_STOP = RUN_LENGTH - LEAVE;
/** The frame reaches this far above the run's start: the pair's level, a little above. */
export const U_TOP = -13;
/** Kept this far (plan metres) from the top station's bull wheel and from the line's first STATION_DOWN metres below it. */
export const STATION_R = 3.6;
export const STATION_DOWN = 6;
/** Above this far down the run the station is near enough to check. */
const STATION_BELOW = 12;
/** Standing still hands off within this of the run-out (on the flat apron) ends the descent there. */
const STILL = 30;
/** Skiers: slid away from within AVOID, never closer than GAP (plan metres, centre to centre). */
export const AVOID = 8, GAP = 3;
/** Sliding aside: up to NUDGE m/s, judged on where both will be LEAD seconds on as well as where they are. */
const NUDGE = 8, LEAD = 0.6;
/** Gravity, the snow's friction, the air's drag (firmer past TOP m/s, so the top speed stays near the skiers' pace) and the speed a carve scrubs off. */
const G = 9.81, MU = 0.04, DRAG = 0.035, TOP = 8.5, OVER = 0.6, SCRUB = 0.22;
/** The snow's slope is read over this half-length, longer than the skis, so the apron's small bumps don't stop it. */
const SPAN = 2;
/** Within this of level (half a degree uphill; the apron's undulations) counts as the flat, where it may skate. */
const FLAT = -0.008;
/** Turn rate in rad/s standing still (a pivot) and at speed (a carve). */
const PIVOT = 0.8, CARVE = 1.2;
/** The turn eases towards the key held (or let go) over these time constants: weighty, never a snap. */
const TURN_IN = 0.2, TURN_OUT = 0.35;
/** Hands off: seconds for the S-turns to come back, their half-width and wavelength, and how they hold their line. */
const AUTO_IN = 1.6, AMP = 2.5, WAVE = 28, GAIN = 2.5, HOLD = 0.12, HOLD_MOST = 0.3;
/** The edges: how hard they turn the skis back in, and the angle inwards they settle for. */
const EDGE_TURN = 2.2, IN = 0.35;
/** On the flat, pointing down the run, the eagle skates up to V_SKATE; never uphill. */
const SKATE = 1.5, V_SKATE = 3.2;
/** The speed it sets off from the top of its lane with. */
const V0 = 1.5;
/** The lean eases over LEAN_IN seconds; the view's heading follows the skis over VIEW seconds. */
const LEAN_IN = 0.12, LEAN_MOST = 0.85, VIEW = 0.8;
const K = (2 * Math.PI) / WAVE;

export interface Run {
  /** The skiers' clock this state is at (seconds, as performance.now() / 1000). */
  clock: number;
  /** Plan metres down the centreline, and metres right of it going down. */
  u: number;
  s: number;
  /** The skis' angle to the way down the run, positive turned right (radians). */
  a: number;
  /** Speed along the skis, m/s. */
  v: number;
  /** The turn being carved, -1 (hard left) to 1 (hard right), easing towards the key held. */
  turn: number;
  /** How far the hands-off S-turns have come back since a key was let go, 0 to 1. */
  auto: number;
  /** The hands-off S-turns: the line they carve about (metres right of the centreline) and their phase. */
  line: number;
  phase: number;
  /** The skis' heading in the lift's convention (atan2(dx, dz)), and the lean into the turn (positive right). */
  yaw: number;
  lean: number;
  /** The view's heading: the skis' heading, smoothed so a carve doesn't whip the view. */
  view: number;
  /** The run-out's even deceleration once it has begun (m/s²), else 0; done once stopped. */
  brake: number;
  done: boolean;
  /** Steps on which a skier closed in faster than the eagle slid aside, so it was pushed back out to GAP. */
  shoved: number;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const TRACK: Lane = { pace: 1, amp: 0, wave: 1, phase: 0, shift: 0 };
const AT = placement(), SK = placement(), TOP_AT = { u: 0, s: 0 };
const OTHERS = new Float64Array(SKIERS * 4);

/** The plan point s metres right of the centreline at u, and the centreline's heading there (AT.yaw). Reuses AT. */
export function runPoint(area: SkiArea, u: number, s: number) {
  TRACK.shift = s;
  area.carve(TRACK, Math.max(0, u), AT, true);
  // Above the run's start, straight on up its first heading.
  if (u < 0) { AT.x += Math.sin(AT.yaw) * u; AT.z += Math.cos(AT.yaw) * u; }
  return AT;
}
/** (u, s) of a plan point at or above the run's start (exact there, where the frame is straight), written into `out`. */
export function runAt(area: SkiArea, x: number, z: number, out: { u: number; s: number }) {
  const o = runPoint(area, 0, 0), tx = Math.sin(o.yaw), tz = Math.cos(o.yaw), dx = x - o.x, dz = z - o.z;
  out.u = Math.min(0, dx * tx + dz * tz); out.s = dx * -tz + dz * tx;
  return out;
}
/**
 * Pushes (u, s) out of the top station: the bull wheel, with the chairs swinging round it, and the
 * line's first STATION_DOWN metres below it, where the chairs still hang low. Returns the push in
 * metres (0 when clear).
 */
function station(area: SkiArea, at: { u: number; s: number }): number {
  const p = runPoint(area, at.u, at.s), dx = (STATION.x - BOTTOM.x) / area.line, dz = (STATION.z - BOTTOM.z) / area.line;
  const down = clamp(-((p.x - STATION.x) * dx + (p.z - STATION.z) * dz), 0, STATION_DOWN);
  const ox = p.x - (STATION.x - dx * down), oz = p.z - (STATION.z - dz * down), d = Math.hypot(ox, oz);
  if (d >= STATION_R) return 0;
  const tx = Math.sin(p.yaw), tz = Math.cos(p.yaw), push = STATION_R - d;
  // Straight out from the line (to the run's right, the pair's side, when right on it).
  const ux = d > 1e-6 ? ox / d : -tz, uz = d > 1e-6 ? oz / d : tx;
  at.s = clamp(at.s + push * (ux * -tz + uz * tx), -LIMIT, LIMIT);
  at.u = clamp(at.u + push * (ux * tx + uz * tz), U_TOP, RUN_LENGTH);
  return push;
}
/** How fast the centreline turns at u, radians a metre (positive turning left, as yaw grows). */
function bend(area: SkiArea, u: number): number {
  const a = Math.max(0, u - 1), b = Math.min(RUN_LENGTH, u + 1);
  const ya = runPoint(area, a, 0).yaw, yb = runPoint(area, b, 0).yaw;
  return wrap(yb - ya) / (b - a);
}
/** The groomed band's left side at u (metres right of the centreline; negative is left); its right side is LIMIT. */
export const leftAt = (u: number) => -LIMIT + (LIMIT + FINISH_LEFT) * between(HERD_FROM, HERD_TO, u);
/** The hands-off S-turns' half-width at u: fading in after the push-off and out before the run-out. */
const ampAt = (u: number) => AMP * between(4, 30, u) * (1 - between(U_STOP - 60, U_STOP - 25, u));

/** The first steered state, at the top of the eagle's lane, facing down the run; `view` is the heading the view had. */
export function startRun(area: SkiArea, clock: number, view: number): Run {
  const yaw = runPoint(area, 0, LANE).yaw;
  return { clock, u: 0, s: LANE, a: 0, v: V0, turn: 0, auto: 1, line: LANE, phase: 0, yaw, lean: 0, view, brake: 0, done: false, shoved: 0 };
}

export const copyRun = (from: Run, to: Run): Run => Object.assign(to, from);

/**
 * The first steered state when A or D is pressed before the top of the lane, standing at the pair or
 * gliding off: at (x, z), the skis heading `yaw`, moving at `v` along them, the view's heading `view`.
 */
export function startAt(area: SkiArea, clock: number, x: number, z: number, yaw: number, v: number, view: number): Run {
  const at = runAt(area, x, z, { u: 0, s: 0 }), a = wrap(runPoint(area, at.u, at.s).yaw - yaw);
  return { clock, u: at.u, s: at.s, a, v, turn: 0, auto: 0, line: at.s, phase: a >= 0 ? 0 : Math.PI, yaw, lean: 0, view, brake: 0, done: false, shoved: 0 };
}

/**
 * One step of H seconds: from `from` with the founder's steer held (-1 is A, left; 1 is D, right;
 * 0 hands off) to the next state, written into `out` (which may be `from`). Pure: the same state
 * and steer always give the same next state; the skiers are read at the new clock.
 */
export function stepRun(area: SkiArea, from: Run, steer: number, out: Run): Run {
  if (out !== from) copyRun(from, out);
  const r = out;
  r.clock = from.clock + H;
  if (r.done) return r;
  let { u, s, a, v } = r;
  const lo = leftAt(u), hi = LIMIT;
  // What the skis are asked to do: the key held, or hands off, the S-turns' line; in the run-out, straight.
  let command: number;
  if (r.brake > 0) command = clamp(-GAIN * a, -1, 1);
  else if (steer !== 0) {
    command = Math.sign(steer);
    // Let go, the skis straighten first; the S-turns then pick up from here, the way it is turning.
    r.auto = 0; r.line = s; r.phase = a >= 0 ? 0 : Math.PI;
  } else {
    r.auto = Math.min(1, r.auto + H / AUTO_IN);
    const amp = ampAt(u), line = clamp(r.line, lo + EDGE + amp, hi - EDGE - amp);
    const want = line + amp * Math.sin(r.phase), slope = amp * K * Math.cos(r.phase);
    const target = r.auto * (Math.atan(slope) + clamp(HOLD * (want - s), -HOLD_MOST, HOLD_MOST)), most = 0.5 + 0.5 * r.auto;
    command = clamp(GAIN * (target - a), -most, most);
  }
  // Into a turn over TURN_IN; out of one (or through straight into the other way) over TURN_OUT.
  const into = Math.abs(command) > Math.abs(r.turn) && command * r.turn >= 0;
  r.turn += (command - r.turn) * (1 - Math.exp(-H / (into ? TURN_IN : TURN_OUT)));
  // The edges turn the skis back in, until they point IN radians inwards (more, the further it is
  // left of the finish's moving left side, where a skier may have pushed it).
  const right = between(hi - EDGE, hi, s), left = between(lo + EDGE, lo, s), inward = IN + Math.min(0.5, Math.max(0, lo - s) * 0.15);
  const edge = -right * EDGE_TURN * clamp((a + IN) / 0.3, 0, 1) + left * EDGE_TURN * clamp((inward - a) / 0.3, 0, 1);
  const spin = r.turn * (PIVOT + (CARVE - PIVOT) * Math.min(1, v / 5)) + edge;
  a = wrap(a + spin * H);
  // Gravity along the skis, from the snow's own slope under them.
  const at = runPoint(area, u, s), yaw = at.yaw - a, fx = Math.sin(yaw), fz = Math.cos(yaw), e = SPAN;
  const gx = (area.groundAt(at.x + e, at.z) - area.groundAt(at.x - e, at.z)) / (2 * e);
  const gz = (area.groundAt(at.x, at.z + e) - area.groundAt(at.x, at.z - e)) / (2 * e);
  const drop = -(gx * fx + gz * fz), norm = Math.sqrt(1 + drop * drop);
  if (r.brake > 0) v = Math.max(0, v - r.brake * H);
  else {
    let accel = (G * drop) / norm - (MU * G) / norm - DRAG * v * v - OVER * Math.max(0, v - TOP) ** 2 - SCRUB * v * Math.abs(spin);
    if (drop > FLAT && Math.abs(a) < 1) accel += SKATE * Math.max(0, 1 - v / V_SKATE) * (1 - Math.abs(a));
    v = Math.max(0, v + accel * H);
  }
  // Along the run and across it; at an edge the outward part fades out. The band's sides hold it in,
  // and the finish's moving left side carries it along; once outside that (pushed by a skier) it
  // goes no further out, and turns back in.
  const along = v * Math.cos(a) * H;
  let across = v * Math.sin(a) * H;
  across *= across > 0 ? 1 - right : 1 - left;
  const k = bend(area, u), held = (to: number, was: number) => clamp(to, Math.min(leftAt(u), was), hi);
  u = clamp(u + along / Math.max(0.3, 1 + s * k), U_TOP, RUN_LENGTH);
  s = held(s + across, s);
  r.phase += along * K;
  // Out of the skiers' way: slide aside within AVOID (now, or LEAD seconds on), and never closer than GAP.
  const now = r.clock;
  for (let i = 0; i < SKIERS; i++) {
    area.skierAt(i, now, SK, true);
    OTHERS[i * 4] = SK.kind === POSE.sit ? NaN : SK.x; OTHERS[i * 4 + 1] = SK.z;
    area.skierAt(i, now + LEAD, SK, true);
    OTHERS[i * 4 + 2] = SK.kind === POSE.sit ? NaN : SK.x; OTHERS[i * 4 + 3] = SK.z;
  }
  const middle = (leftAt(u) + hi) / 2;
  let p = runPoint(area, u, s), nx = -Math.cos(p.yaw), nz = Math.sin(p.yaw);
  const ex = p.x + Math.sin(p.yaw - a) * v * LEAD, ez = p.z + Math.cos(p.yaw - a) * v * LEAD;
  const nudged = s;
  for (let i = 0; i < SKIERS; i++) {
    const x = OTHERS[i * 4]!, xl = OTHERS[i * 4 + 2]!;
    let dx = Infinity, dz = 0, d = Infinity;
    if (x === x) { dx = p.x - x; dz = p.z - OTHERS[i * 4 + 1]!; d = Math.hypot(dx, dz); }
    if (xl === xl) {
      const lx = ex - xl, lz = ez - OTHERS[i * 4 + 3]!, l = Math.hypot(lx, lz);
      if (l < d) { dx = lx; dz = lz; d = l; }
    }
    if (d >= AVOID) continue;
    const sideways = dx * nx + dz * nz, side = sideways > 0.25 ? 1 : sideways < -0.25 ? -1 : middle >= s ? 1 : -1;
    s += side * NUDGE * (1 - d / AVOID) * H;
  }
  s = held(s, nudged);
  p = runPoint(area, u, s);
  let tx = Math.sin(p.yaw), tz = Math.cos(p.yaw);
  nx = -tz; nz = tx;
  for (let i = 0; i < SKIERS; i++) {
    const x = OTHERS[i * 4]!;
    if (x !== x) continue;
    const dx = p.x - x, dz = p.z - OTHERS[i * 4 + 1]!, d = Math.hypot(dx, dz);
    if (d >= GAP) continue;
    // Straight away from the skier (across the run when right on top of it), back out to GAP; on the
    // groomed run, though maybe past the finish's moving left side.
    const ux = d > 1e-6 ? dx / d : nx * (middle >= s ? 1 : -1), uz = d > 1e-6 ? dz / d : nz * (middle >= s ? 1 : -1), push = GAP - d;
    s = clamp(s + push * (ux * nx + uz * nz), -LIMIT, hi);
    u = clamp(u + (push * (ux * tx + uz * tz)) / Math.max(0.3, 1 + s * k), U_TOP, RUN_LENGTH);
    r.shoved++;
    p = runPoint(area, u, s); tx = Math.sin(p.yaw); tz = Math.cos(p.yaw); nx = -tz; nz = tx;
  }
  // Round the top station, never into it.
  if (u < STATION_BELOW) { TOP_AT.u = u; TOP_AT.s = s; if (station(area, TOP_AT) > 0) { u = TOP_AT.u; s = TOP_AT.s; } }
  // The run-out: an even stop within RUN_OUT, whatever the speed it arrives with. Standing still on
  // the last stretch, hands off a while, it has stopped there.
  if (r.brake === 0 && u >= U_STOP) r.brake = Math.max(0.6, (v * v) / (2 * RUN_OUT));
  if (r.brake === 0 && u >= U_STOP - STILL && steer === 0 && r.auto >= 1 && v < 0.05) { r.brake = 0.6; v = 0; }
  if ((r.brake > 0 && v === 0) || u >= RUN_LENGTH - 0.5) r.done = true;
  // The heading, the lean into the turn (the sideways pull of the carve) and the view following.
  const was = r.yaw;
  r.yaw = p.yaw - a;
  const rightwards = -wrap(r.yaw - was) / H;
  r.lean += (clamp(Math.atan2(v * rightwards, G), -LEAN_MOST, LEAN_MOST) - r.lean) * (1 - Math.exp(-H / LEAN_IN));
  r.view = wrap(r.view + wrap(r.yaw - r.view) * (1 - Math.exp(-H / VIEW)));
  r.u = u; r.s = s; r.a = a; r.v = v;
  return r;
}
