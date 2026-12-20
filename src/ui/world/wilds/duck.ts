// The lakes' mallards: what each does, step by step. Pure and deterministic: no React, no three, no
// clock; the water and the ground are passed in, so tests can use any lake.
//
// A group (a pair or a few, drakes and hens) keeps to the water round its home. Calm, each duck
// lives in bouts of its own: paddling about, floating still, dabbling (upended, tail to the sky)
// and preening. When something comes near (the founder walking or flying), the whole group is
// alarmed at once: mostly it springs off the water (a mallard leaps nearly straight up, with a few
// pattering steps), climbs, flies a loop away from the threat and comes down on the water further
// off, skidding to a stop on its feet; sometimes it swims off fast instead. It settles only well
// beyond where the alarm began, so it never flips between the two.
import type { DuckClip } from "./avianGait.ts";
import { advance, bearing, ease, hashId, setClip, steer, wrapAngle, type Flier } from "./avianMotion.ts";

export type DuckState = "swim" | "float" | "dabble" | "preen" | "flee" | "takeoff" | "fly" | "approach" | "splash";
export interface Duck extends Flier {
  group: string;
  homeX: number; homeZ: number;
  state: DuckState;
  /** Seconds in the current state (or bout). */
  age: number;
  /** How long the current bout lasts. */
  span: number;
  bouts: number;
  speed: number; vy: number;
  /** Flight: the loop's centre and radius, the landing point, and how far round it has flown. */
  cx: number; cz: number; radius: number; lx: number; lz: number; flown: number;
}
export interface Lake {
  /** Whether a duck may swim at (x, z). */
  water(x: number, z: number): boolean;
  /** The water's height. */
  level: number;
  /** The ground's height (to keep fliers above it). */
  ground(x: number, z: number): number;
}
export interface Threat { x: number; y: number; z: number }

/** Mallards are drawn this much over life size (a 58 cm drake), about the stand-in's size, to read from the chase camera. */
export const DUCK_SIZE = 1.25;
/** Distances (m): alarmed nearer than ALARM, calm again only beyond CALM. */
export const DUCK_ALARM = 7, DUCK_CALM = 15;
/** Speeds (m/s): paddling, swimming away, flying; turn rates (rad/s) swimming and flying. */
export const DUCK_PADDLE = 0.22, DUCK_ESCAPE = 1.1, DUCK_FLY = 8.5, DUCK_SWIM_TURN = 1.6, DUCK_FLY_TURN = 1.1;
/** Climbing at most (m/s); cruising this high over the ground; the loop's radius. */
export const DUCK_CLIMB = 2, DUCK_CRUISE = 7, DUCK_LOOP = 13;
/** Seconds: the spring off the water, the skid on landing; a flight never lasts longer than DUCK_MAX_FLIGHT. */
export const DUCK_TAKEOFF = 1.1, DUCK_SPLASH = 1.4, DUCK_MAX_FLIGHT = 45;
/** Banking into turns in flight: roll per turn rate, and its limit. */
export const DUCK_BANK = 0.45, DUCK_BANK_MAX = 0.55;
/** The share of alarms a group answers by flying off rather than swimming away. */
export const DUCK_FLY_SHARE = 0.7;

const BOUTS: DuckState[] = ["swim", "swim", "float", "swim", "dabble", "preen", "swim", "float", "dabble"];
const AIRBORNE: DuckState[] = ["takeoff", "fly", "approach"];
export const airborne = (d: Duck) => AIRBORNE.includes(d.state);

/** A group of ducks round a home on the water: 2-4, drakes and hens, from the home's id alone. */
export function duckGroup(id: string, homeX: number, homeZ: number, lake: Lake): Duck[] {
  const n = 2 + Math.floor(hashId(id, 1) * 3);
  const out: Duck[] = [];
  for (let i = 0; i < n; i++) {
    const a = hashId(id, 10 + i) * Math.PI * 2, r = 0.6 + hashId(id, 20 + i) * 2.2;
    let x = homeX + Math.sin(a) * r, z = homeZ + Math.cos(a) * r;
    if (!lake.water(x, z)) { x = homeX; z = homeZ; }
    // A pair first (a drake and his hen), then either.
    const female = i === 0 ? false : i === 1 ? true : hashId(id, 30 + i) < 0.5;
    const first = BOUTS[Math.floor(hashId(id, 40 + i) * BOUTS.length)]!;
    out.push({
      id: `${id}/${i}`, group: id, homeX, homeZ, x, y: lake.level, z,
      yaw: hashId(id, 50 + i) * Math.PI * 2, pitch: 0, roll: 0,
      clip: clipOf(first), t: hashId(id, 60 + i), from: clipOf(first), fromT: 0, fade: 0,
      female, variant: 0, scale: DUCK_SIZE * (female ? 0.93 : 1),
      state: first, age: hashId(id, 70 + i) * 6, span: boutSpan(`${id}/${i}`, 0), bouts: 0,
      speed: 0, vy: 0, cx: 0, cz: 0, radius: DUCK_LOOP, lx: x, lz: z, flown: 0,
    });
  }
  return out;
}

const boutSpan = (id: string, n: number) => 6 + hashId(id, 100 + n) * 9;
function clipOf(s: DuckState): DuckClip {
  switch (s) {
    case "float": return "float";
    case "dabble": return "dabble";
    case "preen": return "preen";
    case "takeoff": return "takeoff";
    case "fly": return "fly";
    case "approach": return "fly";
    case "splash": return "land";
    default: return "swim";
  }
}

/** Where a group alarmed by `threat` comes down: water well away from it, near home if it can. */
export function landing(d: Duck, threat: Threat, lake: Lake): [number, number] {
  const away = bearing(threat.x, threat.z, d.x, d.z);
  for (let k = 0; k < 16; k++) {
    const turn = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.4;
    const r = DUCK_CALM + 3 + (k % 4) * 3;
    const x = threat.x + Math.sin(away + turn) * r, z = threat.z + Math.cos(away + turn) * r;
    if (lake.water(x, z) && lake.water(x + 1, z) && lake.water(x - 1, z) && lake.water(x, z + 1) && lake.water(x, z - 1)) return [x, z];
  }
  // Nowhere far enough: back where it took off (the threat will have moved on, or it flies again).
  return [d.x, d.z];
}

/**
 * Steps one group of ducks by `dt` seconds. An alarm reaches the whole group; a flight's loop,
 * landing point and choice of flying or swimming are the group's, so the group stays together.
 */
export function stepDucks(group: Duck[], threat: Threat, dt: number, lake: Lake): void {
  if (!group.length) return;
  const step = Math.min(dt, 0.25);
  const near = Math.min(...group.map((d) => Math.hypot(d.x - threat.x, d.y - threat.y, d.z - threat.z)));
  const lead = group[0]!;
  const alarmed = group.some((d) => d.state === "flee" || airborne(d) || d.state === "splash");
  if (!alarmed && near < DUCK_ALARM) {
    const fly = hashId(lead.group, 200 + lead.bouts) < DUCK_FLY_SHARE;
    const [lx, lz] = landing(lead, threat, lake);
    const away = bearing(threat.x, threat.z, lead.x, lead.z);
    group.forEach((d, i) => {
      d.lx = lx + Math.sin(i * 2.1) * 0.9; d.lz = lz + Math.cos(i * 2.1) * 0.9;
      // The loop's centre: off to one side of the line away from the threat, so it flies a curve out and round.
      const side = hashId(d.group, 300 + d.bouts) < 0.5 ? 1 : -1;
      d.cx = d.x + Math.sin(away + side * 1.2) * DUCK_LOOP; d.cz = d.z + Math.cos(away + side * 1.2) * DUCK_LOOP;
      d.radius = DUCK_LOOP; d.flown = 0;
      enter(d, fly ? "takeoff" : "flee");
      // The group springs up one after another.
      d.age = fly ? -i * 0.18 : 0;
      d.bouts++;
    });
  }
  // On the water or above it, never under: every lake and the beach sea share the one surface.
  for (const d of group) { stepDuck(d, threat, step, lake, group); d.y = Math.max(d.y, lake.level); }
}

function enter(d: Duck, s: DuckState) {
  d.state = s; d.age = 0;
  setClip(d, clipOf(s));
}

function stepDuck(d: Duck, threat: Threat, dt: number, lake: Lake, group: Duck[]) {
  d.age += dt;
  const dist = Math.hypot(d.x - threat.x, d.z - threat.z);
  switch (d.state) {
    case "swim": case "float": case "dabble": case "preen": {
      // Calm bouts; a paddle about the home circle, still otherwise.
      if (d.age > d.span) {
        d.bouts++;
        const next = BOUTS[Math.floor(hashId(d.id, 500 + d.bouts) * BOUTS.length)]!;
        d.span = boutSpan(d.id, d.bouts);
        enter(d, next);
      }
      const lead = d.age * 0.08 + hashId(d.id, 7) * 6.28;
      const tx = d.homeX + Math.sin(lead) * 2.5, tz = d.homeZ + Math.cos(lead) * 2.5;
      const want = d.state === "swim" ? DUCK_PADDLE : 0;
      d.speed = ease(d.speed, want, 1.5, dt);
      if (d.state === "swim") steer(d, bearing(d.x, d.z, tx, tz), DUCK_SWIM_TURN * 0.5, dt, 0, 0);
      swim(d, dt, lake, group);
      advance(d, dt, d.state === "swim" ? 0.6 + d.speed * 2 : 1);
      settle(d, lake, dt);
      return;
    }
    case "flee": {
      // Swimming away fast, until well beyond where it began.
      d.speed = ease(d.speed, DUCK_ESCAPE, 2, dt);
      steer(d, bearing(threat.x, threat.z, d.x, d.z), DUCK_SWIM_TURN, dt, 0, 0);
      swim(d, dt, lake, group);
      advance(d, dt, 0.6 + d.speed * 2);
      settle(d, lake, dt);
      if (dist > DUCK_CALM) { d.span = boutSpan(d.id, ++d.bouts); enter(d, "swim"); }
      return;
    }
    case "takeoff": {
      if (d.age < 0) { advance(d, dt); settle(d, lake, dt); return; } // waiting its turn
      // The run-up: pattering along the water as the speed builds, rising at a shallow slant
      // (about 30 degrees at first, flattening to under 10).
      const a = Math.min(1, d.age / DUCK_TAKEOFF);
      d.vy = 1.4 * (1 - 0.45 * a);
      d.speed = 2.5 + 4 * a;
      d.pitch = ease(d.pitch, 0.32 - 0.17 * a, 6, dt);
      steer(d, bearing(threat.x, threat.z, d.x, d.z), DUCK_FLY_TURN, dt, DUCK_BANK, DUCK_BANK_MAX);
      move(d, dt);
      d.y += d.vy * dt;
      advance(d, dt);
      if (d.age >= DUCK_TAKEOFF) enter(d, "fly");
      return;
    }
    case "fly": case "approach": {
      const cruise = Math.max(lake.level, lake.ground(d.x, d.z)) + DUCK_CRUISE;
      let want: number, targetY: number;
      const toLand = Math.hypot(d.lx - d.x, d.lz - d.z);
      if (d.state === "fly") {
        // Round the loop: steer along the circle's tangent (anticlockwise or clockwise by the side
        // the centre lies), pulled back onto the circle.
        const r = Math.hypot(d.x - d.cx, d.z - d.cz), around = bearing(d.cx, d.cz, d.x, d.z);
        const dir = wrapAngle(d.yaw - around) > 0 ? 1 : -1;
        want = around + dir * (Math.PI / 2 + Math.max(-0.6, Math.min(0.6, (r - d.radius) / d.radius * 1.5)));
        targetY = cruise;
        d.flown += d.speed * dt;
        if (d.flown > 1.6 * Math.PI * d.radius || d.age > DUCK_MAX_FLIGHT * 0.6) enter(d, "approach");
      } else {
        // In to the landing point: down a shallow glide, braking over the last few metres.
        want = bearing(d.x, d.z, d.lx, d.lz);
        targetY = lake.level + Math.min(DUCK_CRUISE, Math.max(0, toLand - 3) * 0.32);
        if (toLand < 7) setClip(d, "land");
      }
      d.speed = ease(d.speed, d.state === "approach" && toLand < 8 ? 3.5 : DUCK_FLY, 1.2, dt);
      steer(d, want, DUCK_FLY_TURN * (d.state === "approach" && toLand < 10 ? 1.6 : 1), dt, DUCK_BANK, DUCK_BANK_MAX);
      const floor = Math.max(lake.level, lake.ground(d.x, d.z)) + (d.state === "approach" && lake.water(d.x, d.z) ? 0 : 1.5);
      d.vy = Math.max(-DUCK_CLIMB, Math.min(DUCK_CLIMB, (Math.max(targetY, floor) - d.y) * 1.2));
      d.pitch = ease(d.pitch, Math.atan2(d.vy, Math.max(1, d.speed)) + (d.clip === "land" ? 0.35 : 0), 4, dt);
      move(d, dt);
      d.y += d.vy * dt;
      advance(d, dt, d.clip === "fly" && d.vy < -0.5 ? 0.6 : 1);
      const down = d.y <= lake.level + 0.05 && lake.water(d.x, d.z);
      if (d.state === "approach" && (down || (toLand < 1.2 && lake.water(d.x, d.z)) || d.age > DUCK_MAX_FLIGHT)) {
        if (lake.water(d.x, d.z)) { d.y = lake.level; enter(d, "splash"); }
        else { d.lx = d.x; d.lz = d.z; d.age = 0; } // no water under it: circle again where it is
      }
      return;
    }
    case "splash": {
      // On the water: a skid on its feet, slowing, the wings folding, then swimming on.
      d.speed = ease(d.speed, 0.2, 2.2, dt);
      d.pitch = ease(d.pitch, 0, 3, dt);
      d.roll = ease(d.roll, 0, 4, dt);
      swim(d, dt, lake, group);
      d.y = lake.level;
      advance(d, dt);
      if (d.age > DUCK_SPLASH) {
        d.span = boutSpan(d.id, ++d.bouts);
        // Still near the threat: swim away; otherwise calm.
        enter(d, dist < DUCK_CALM ? "flee" : "swim");
      }
      return;
    }
  }
}

/** Forward along the heading in flight. */
function move(d: Duck, dt: number) {
  d.x += Math.sin(d.yaw) * d.speed * dt;
  d.z += Math.cos(d.yaw) * d.speed * dt;
}

/** Forward along the heading on the water, kept off the shore and a little apart from the group. */
function swim(d: Duck, dt: number, lake: Lake, group: Duck[]) {
  let px = 0, pz = 0;
  for (const o of group) {
    if (o === d || airborne(o)) continue;
    const dx = d.x - o.x, dz = d.z - o.z, r = Math.hypot(dx, dz);
    const apart = 0.5 * DUCK_SIZE;
    if (r > 1e-6 && r < apart) { px += dx / r * (apart - r); pz += dz / r * (apart - r); }
  }
  const nx = d.x + Math.sin(d.yaw) * d.speed * dt + px * dt, nz = d.z + Math.cos(d.yaw) * d.speed * dt + pz * dt;
  if (lake.water(nx, nz)) { d.x = nx; d.z = nz; return; }
  // The shore ahead: stop, and turn towards home.
  d.speed = Math.min(d.speed, 0.05);
  steer(d, bearing(d.x, d.z, d.homeX, d.homeZ), DUCK_SWIM_TURN, dt, 0, 0);
}

/** Afloat: on the water, level, the roll and pitch easing out. */
function settle(d: Duck, lake: Lake, dt: number) {
  d.y = lake.level; d.vy = 0;
  d.pitch = ease(d.pitch, 0, 4, dt);
  d.roll = ease(d.roll, 0, 4, dt);
}
