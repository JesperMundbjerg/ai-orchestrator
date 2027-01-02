// The ski area's moving parts as pure functions of time: a chairlift loop and skiers who ride
// it up, carve down the piste in S-turns, queue at the bottom and ride again. No renderer, no
// stored history; every pose is computed from (skier, seconds) into a caller-owned object.
import type { Rect } from "../../building.ts";
import { CHUNK, GRID, ground, height } from "../../wilds/land.ts";
import { BOTTOM, RUN, RUN_LENGTH, RUN_LENGTHS, TOP, between } from "./mountain.ts";

export const CHAIRS = 26;
export const SKIERS = 16;
/** Plan metres a second along the line; a slow fixed-grip double chair. */
export const LIFT_SPEED = 3.5;
/** Half the distance between the up and down cables, and the bull wheels' radius. */
export const GAUGE = 2.6;
/** Cable height above the station floor, where riders get on and off. */
export const STATION_CABLE = 3.35;
/** Grip to the seat surface. */
export const HANGER = 2.75;
/** Lateral offset of each of a double chair's two seats. */
export const SEAT = 0.42;
/** Cable height above the snow along the open spans. */
export const CLEARANCE = 7;
/** Queue lane behind the loading point. */
export const QUEUE = 13;
/** Seconds from stepping off the chair to the top of the piste. */
export const GLIDE = 4.5;
const SKATE = 3;
/** The lift's towers stand about this far apart along the line (moose.ts keeps moose clear of them). */
export const SPAN = 40;
export const POSE = { ski: 0, stand: 1, sit: 2 } as const;
export type PoseKind = (typeof POSE)[keyof typeof POSE];

export interface Support { x: number; z: number; ground: number; cable: number; along: number }
/** Mutable output: a skier's or chair's placement this instant. */
export interface Placement { kind: PoseKind; x: number; y: number; z: number; yaw: number; pitch: number; roll: number }
export const placement = (): Placement => ({ kind: POSE.stand, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0 });

/**
 * Mutable output: how a skier holds their body this instant, beside where they are (skiPose.ts draws it). `sits` and
 * `carves` go from 0 to 1 and back over about a second, so nobody snaps from the chair to their feet or into a turn.
 */
export interface Stance {
  sits: number; carves: number;
  /** How far the skis point to the left of the way down (−1 to 1, − to the right). */
  across: number;
  /** The pole about to touch the snow for the next turn: +1 the left one, −1 the right one, fading to 0. */
  plant: number;
  /** Pushing along on the poles, and the speed down the piste (0 to 1). */
  push: number; speed: number;
}
export const stance = (): Stance => ({ sits: 0, carves: 0, across: 0, plant: 0, push: 0, speed: 0 });

/**
 * How one skier carves the piste: progress down the fall line (pace, m/s at full profile), the
 * S-turns' half-width, wavelength and phase, and an optional lane parallel to the centreline
 * (metres to the right of the way down; the skiers keep to the centreline).
 */
export interface Lane { pace: number; amp: number; wave: number; phase: number; shift?: number }
interface Skier extends Lane { chair: number; seat: number; skiing: number; wait: number }

// Base speed profile along the piste (a fraction of each skier's pace): push off, cruise, slow into the queue.
export const profile = (u: number) => 0.25 + 0.75 * between(0, 35, u) - 0.68 * between(RUN_LENGTH - 70, RUN_LENGTH - 12, u);
/** Time (at pace 1) to each metre of the centreline; inverted per frame by binary search. */
const RUN_TIME = (() => {
  const out = new Float64Array(Math.ceil(RUN_LENGTH) + 1);
  for (let i = 1; i < out.length; i++) {
    const u = Math.min(i, RUN_LENGTH);
    out[i] = out[i - 1]! + (u - (i - 1)) / profile(i - 0.5);
  }
  return out;
})();
/** Seconds down the whole piste at pace 1. */
export const RUN_DURATION = RUN_TIME[RUN_TIME.length - 1]!;
/** Seconds at pace 1 to plan distance u down the centreline. */
export function runTime(u: number): number {
  const i = Math.max(0, Math.min(RUN_TIME.length - 2, Math.floor(u)));
  return RUN_TIME[i]! + (RUN_TIME[i + 1]! - RUN_TIME[i]!) * Math.max(0, Math.min(1, u - i));
}
/** Plan metres down the centreline after `time` seconds at pace 1. */
export function runProgress(time: number): number {
  if (time >= RUN_DURATION) return RUN_LENGTH;
  let lo = 0, hi = RUN_TIME.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (RUN_TIME[mid]! <= time) lo = mid; else hi = mid; }
  return Math.min(RUN_LENGTH, lo + (time - RUN_TIME[lo]!) / (RUN_TIME[hi]! - RUN_TIME[lo]!));
}
/** The centreline's plan point u metres down it and its unit direction there (shared by the skiers, the eagle and the off-piste). */
export function centre(u: number, out: { x: number; z: number; tx: number; tz: number }) {
  let lo = 0, hi = RUN_LENGTHS.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (RUN_LENGTHS[mid]! <= u) lo = mid; else hi = mid; }
  const t = Math.max(0, Math.min(1, (u - RUN_LENGTHS[lo]!) / (RUN_LENGTHS[hi]! - RUN_LENGTHS[lo]! || 1)));
  const ax = RUN[lo * 2]!, az = RUN[lo * 2 + 1]!, bx = RUN[hi * 2]!, bz = RUN[hi * 2 + 1]!;
  out.x = ax + (bx - ax) * t; out.z = az + (bz - az) * t;
  // Blend neighbouring segment directions so headings turn smoothly through the samples.
  const prev = Math.max(0, lo - 1), next = Math.min(RUN_LENGTHS.length - 1, hi + 1);
  const t0x = bx - RUN[prev * 2]!, t0z = bz - RUN[prev * 2 + 1]!, t1x = RUN[next * 2]! - ax, t1z = RUN[next * 2 + 1]! - az;
  const tx = t0x + (t1x - t0x) * t, tz = t0z + (t1z - t0z) * t, l = Math.hypot(tx, tz) || 1;
  out.tx = tx / l; out.tz = tz / l;
}
/** Turns fade in after the push-off and out before the straight run into the queue. */
const envelope = (u: number) => between(4, 32, u) * (1 - between(RUN_LENGTH - 95, RUN_LENGTH - 55, u));

/** Mesh corners whose heights SkiArea keeps (a power of two). */
const CORNERS = 4096;

export class SkiArea {
  readonly supports: Support[] = [];
  /** Plan length of each cable line, station to station. */
  readonly line: number;
  /** One lap of a chair round the loop, in plan metres and seconds. */
  readonly loop: number;
  readonly period: number;
  readonly ride: number;
  readonly queueSpeed: number;
  readonly skiers: Skier[] = [];
  private readonly dx: number;
  private readonly dz: number;
  private readonly c = { x: 0, z: 0, tx: 0, tz: 0 };
  private readonly grip = placement();
  /** The office the world is laid round (land.ts): its ground and its scenery read it. */
  readonly office: Rect;

  constructor(office: Rect) {
    this.office = office;
    this.line = Math.hypot(TOP.x - BOTTOM.x, TOP.z - BOTTOM.z);
    this.dx = (TOP.x - BOTTOM.x) / this.line; this.dz = (TOP.z - BOTTOM.z) / this.line;
    this.loop = this.line * 2 + Math.PI * 2 * GAUGE;
    this.period = this.loop / LIFT_SPEED;
    this.ride = this.line / LIFT_SPEED;
    // Towers at even spacing, then raised until every span clears the snow (lower near the stations).
    const n = Math.max(1, Math.round(this.line / SPAN));
    for (let i = 0; i <= n; i++) {
      const along = (this.line * i) / n, x = BOTTOM.x + this.dx * along, z = BOTTOM.z + this.dz * along, g = this.lowest(x, z);
      this.supports.push({ x, z, ground: g, cable: g + (i === 0 || i === n ? STATION_CABLE : CLEARANCE + 1), along });
    }
    for (let pass = 0; pass < 40; pass++) {
      let raised = false;
      for (let i = 0; i < n; i++) {
        const a = this.supports[i]!, b = this.supports[i + 1]!;
        for (let k = 1; k < 16; k++) {
          const along = a.along + ((b.along - a.along) * k) / 16;
          const need = this.lowest(BOTTOM.x + this.dx * along, BOTTOM.z + this.dz * along) + this.clearance(along) - (a.cable + ((b.cable - a.cable) * k) / 16);
          if (need <= 0.01) continue;
          for (const s of [a, b]) if (s !== this.supports[0] && s !== this.supports[n]) { s.cable += need + 0.05; raised = true; }
        }
      }
      if (!raised) break;
    }
    // A handful of skiers, some sharing a chair; faster skiers queue longer.
    for (let i = 0; i < SKIERS; i++) {
      const pick = (salt: number) => ((Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453) % 1 + 1) % 1;
      // Progress down the fall line of 5.8-8.6 m/s; the turns take the actual speed to about 8-13 m/s.
      const pace = 5.8 + pick(1) * 2.8, amp = 4.5 + pick(2) * 3.5;
      const skiing = RUN_DURATION / pace;
      this.skiers.push({ chair: Math.floor((i * CHAIRS) / SKIERS + (i % 4 === 3 ? -1 : 0) + CHAIRS) % CHAIRS, seat: i % 2 ? 1 : -1, pace, amp, wave: amp * (5.6 + pick(3) * 2), phase: pick(4) * Math.PI * 2, skiing, wait: this.period - this.ride - GLIDE - skiing - SKATE });
    }
    this.queueSpeed = QUEUE / Math.max(...this.skiers.map((s) => s.wait));
  }

  /** Lowest of the two cable lines' ground below a support or span sample. */
  private lowest(x: number, z: number): number {
    return Math.max(ground(x + this.dz * GAUGE, z - this.dx * GAUGE, this.office), ground(x - this.dz * GAUGE, z + this.dx * GAUGE, this.office));
  }
  /** Low at the stations, so riders step on and off; full clearance over the open slope. */
  private clearance(along: number): number {
    return STATION_CABLE + (CLEARANCE - STATION_CABLE) * between(4, 30, Math.min(along, this.line - along));
  }
  /** Cable height at a plan distance from the bottom station. */
  cableAt(along: number): number {
    const s = this.supports;
    let i = 0;
    while (i < s.length - 2 && s[i + 1]!.along < along) i++;
    const a = s[i]!, b = s[i + 1]!, t = Math.max(0, Math.min(1, (along - a.along) / (b.along - a.along)));
    return a.cable + (b.cable - a.cable) * t;
  }

  /**
   * A grip on the loop at plan distance s from the loading point: up the line on the right
   * (+right of the bottom-to-top direction), round the top wheel, down, round the bottom wheel.
   * kind is unused; yaw faces the direction of travel (model forward is +Z).
   */
  gripAt(s: number, out: Placement): Placement {
    const { dx, dz, line } = this, rx = dz, rz = -dx, wheel = Math.PI * GAUGE;
    s = ((s % this.loop) + this.loop) % this.loop;
    out.pitch = 0; out.roll = 0;
    if (s < line) {
      out.x = BOTTOM.x + dx * s + rx * GAUGE; out.z = BOTTOM.z + dz * s + rz * GAUGE; out.y = this.cableAt(s); out.yaw = Math.atan2(dx, dz);
    } else if (s < line + wheel) {
      const a = (s - line) / GAUGE, c = Math.cos(a), n = Math.sin(a);
      out.x = TOP.x + rx * GAUGE * c + dx * GAUGE * n; out.z = TOP.z + rz * GAUGE * c + dz * GAUGE * n; out.y = this.cableAt(line);
      out.yaw = Math.atan2(-rx * n + dx * c, -rz * n + dz * c);
    } else if (s < line * 2 + wheel) {
      const along = line - (s - line - wheel);
      out.x = BOTTOM.x + dx * along - rx * GAUGE; out.z = BOTTOM.z + dz * along - rz * GAUGE; out.y = this.cableAt(along); out.yaw = Math.atan2(-dx, -dz);
    } else {
      const a = (s - line * 2 - wheel) / GAUGE, c = Math.cos(a), n = Math.sin(a);
      out.x = BOTTOM.x - rx * GAUGE * c - dx * GAUGE * n; out.z = BOTTOM.z - rz * GAUGE * c - dz * GAUGE * n; out.y = this.cableAt(0);
      out.yaw = Math.atan2(rx * n - dx * c, rz * n - dz * c);
    }
    return out;
  }
  /** Chair c's grip at a time in seconds; chairs are evenly spaced round the loop. */
  chairAt(chair: number, seconds: number, out: Placement): Placement {
    return this.gripAt((chair * this.loop) / CHAIRS + seconds * LIFT_SPEED, out);
  }
  /** Seconds since skier i last boarded; each skier boards their own chair once a lap. */
  lap(i: number, seconds: number): number {
    const board = -this.skiers[i]!.chair * this.loop / CHAIRS / LIFT_SPEED;
    return (((seconds - board) % this.period) + this.period) % this.period;
  }

  /** Where skier i is, and in which pose, at a time in seconds. `flat` skips the snow height and slope (plan position only). */
  skierAt(i: number, seconds: number, out: Placement, flat = false): Placement {
    const k = this.skiers[i]!, tau = this.lap(i, seconds), seat = k.seat * SEAT;
    out.pitch = 0; out.roll = 0;
    if (tau < this.ride) {
      const g = this.gripAt(tau * LIFT_SPEED, this.grip);
      out.kind = POSE.sit; out.yaw = g.yaw;
      out.x = g.x + Math.cos(g.yaw) * seat; out.z = g.z - Math.sin(g.yaw) * seat; out.y = g.y - HANGER;
      return out;
    }
    const left = this.gripAt(this.line, this.grip);
    const offX = left.x + Math.cos(left.yaw) * seat, offZ = left.z - Math.sin(left.yaw) * seat;
    if (tau < this.ride + GLIDE) {
      // Off the chair, glide away from the top station to the start of the piste.
      const t = between(0, 1, (tau - this.ride) / GLIDE);
      this.ground(out, POSE.stand, offX + (RUN[0]! - offX) * t, offZ + (RUN[1]! - offZ) * t, Math.atan2(RUN[0]! - offX, RUN[1]! - offZ), flat);
      return out;
    }
    const run = tau - this.ride - GLIDE;
    if (run < k.skiing) return this.carve(k, runProgress(run * k.pace), out, flat);
    // Skate from the end of the piste into a place in the queue, then shuffle forward to board.
    const remaining = this.period - tau, q = Math.min(QUEUE, remaining * this.queueSpeed);
    const lx = BOTTOM.x + this.dz * GAUGE - this.dx * q + Math.cos(Math.atan2(this.dx, this.dz)) * seat;
    const lz = BOTTOM.z - this.dx * GAUGE - this.dz * q - Math.sin(Math.atan2(this.dx, this.dz)) * seat;
    const end = RUN.length - 2, t = between(0, 1, (run - k.skiing) / SKATE);
    const x = RUN[end]! + (lx - RUN[end]!) * t, z = RUN[end + 1]! + (lz - RUN[end + 1]!) * t;
    this.ground(out, POSE.stand, x, z, t < 1 ? Math.atan2(lx - RUN[end]!, lz - RUN[end + 1]!) * (1 - t) + Math.atan2(this.dx, this.dz) * t : Math.atan2(this.dx, this.dz), flat);
    return out;
  }

  /** How skier i holds their body at a time in seconds (where they are is `skierAt`'s). */
  stanceAt(i: number, seconds: number, out: Stance): Stance {
    const k = this.skiers[i]!, tau = this.lap(i, seconds), run = tau - this.ride - GLIDE;
    out.across = out.plant = out.push = out.speed = 0;
    out.sits = tau < this.ride ? 1 : Math.max(1 - between(0, 0.9, tau - this.ride), 1 - between(0, 0.8, this.period - tau));
    out.carves = between(0, 1.2, run) * (1 - between(k.skiing - 1.2, k.skiing, run));
    if (run > 0 && run < k.skiing) {
      const u = runProgress(run * k.pace), w = 2 * Math.PI / k.wave, arg = u * w + k.phase, env = envelope(u);
      const slope = k.amp * env * w * Math.cos(arg), soon = arg + 0.35;
      out.across = -slope / Math.hypot(1, slope);
      // Just before the skis change edge, on the side the next turn goes to.
      out.plant = Math.sign(Math.cos(soon)) * Math.exp(-((Math.sin(soon) / 0.3) ** 2)) * env;
      out.speed = Math.min(1, (k.pace * profile(u)) / 9);
    }
    out.push = between(k.skiing - 1.2, k.skiing, run) * (1 - between(SKATE - 0.8, SKATE, run - k.skiing));
    return out;
  }

  /**
   * The drawn terrain's height (the same triangles as the chunk meshes): land.ts's `ground`, with
   * the heights at the mesh's corners kept in a small direct-mapped memo, since the skiing eagle and
   * the skiers read the same few corners step after step. Exactly `ground`'s answer.
   */
  groundAt(x: number, z: number): number {
    const step = CHUNK / GRID, ix = Math.floor(x / step), iz = Math.floor(z / step), gx = ix * step, gz = iz * step;
    const u = (x - gx) / step, v = (z - gz) / step;
    const a = this.corner(ix, iz), b = this.corner(ix + 1, iz), c = this.corner(ix, iz + 1), d = this.corner(ix + 1, iz + 1);
    return u + v <= 1 ? a + u * (b - a) + v * (c - a) : d + (1 - u) * (c - d) + (1 - v) * (b - d);
  }
  private readonly cornerKeys = new Float64Array(CORNERS).fill(NaN);
  private readonly cornerHeights = new Float64Array(CORNERS);
  private corner(ix: number, iz: number): number {
    const key = ix * 1_048_576 + iz, slot = (Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663)) & (CORNERS - 1);
    if (this.cornerKeys[slot] === key) return this.cornerHeights[slot]!;
    const step = CHUNK / GRID, h = height(ix * step, iz * step, this.office);
    this.cornerKeys[slot] = key; this.cornerHeights[slot] = h;
    return h;
  }

  private ground(out: Placement, kind: PoseKind, x: number, z: number, yaw: number, flat = false) {
    out.kind = kind; out.x = x; out.z = z; out.yaw = yaw; out.y = flat ? 0 : ground(x, z, this.office);
  }

  /**
   * Carving at plan distance u down the centreline: S-turns across the lane, leaning into each turn
   * and pitched with the slope. The skiers and the founder's owl (descent.ts) carve with this one
   * function. `flat` gives only the plan position and heading (no snow height, slope or lean).
   */
  carve(k: Lane, u: number, out: Placement, flat = false): Placement {
    const c = this.c;
    centre(u, c);
    const nx = -c.tz, nz = c.tx, w = 2 * Math.PI / k.wave, arg = u * w + k.phase, env = envelope(u);
    const off = (k.shift ?? 0) + k.amp * env * Math.sin(arg), slope = k.amp * env * w * Math.cos(arg);
    const x = c.x + nx * off, z = c.z + nz * off;
    let fx = c.tx + nx * slope, fz = c.tz + nz * slope;
    const fl = Math.hypot(fx, fz); fx /= fl; fz /= fl;
    this.ground(out, POSE.ski, x, z, Math.atan2(fx, fz), flat);
    out.pitch = 0; out.roll = 0;
    if (flat) return out;
    // Lateral acceleration of the weave, (du/dt)^2 * w'', towards the skier's right is a lean right.
    const speed = k.pace * profile(u), accel = -k.amp * env * w * w * Math.sin(arg) * speed * speed;
    out.roll = Math.max(-0.85, Math.min(0.85, Math.atan2(accel * (nx * -fz + nz * fx), 9.81)));
    const ahead = ground(x + fx, z + fz, this.office), behind = ground(x - fx, z - fz, this.office);
    out.pitch = Math.atan2(behind - ahead, 2);
    return out;
  }
}
