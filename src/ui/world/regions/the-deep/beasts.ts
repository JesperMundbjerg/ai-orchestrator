// How the deep's animals move, pure: the anglerfish that turns away, the whale on its round, the crabs
// and the shoal. The drawing (life.ts) asks each frame; nothing here knows of three.js.
import { at, HAUNTS, ROUND } from "./plan.ts";

export type V3 = [number, number, number];
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const turn = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Repeatable chance, 0 to 1. */
export const chance = (i: number, salt: number) => { const s = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453; return s - Math.floor(s); };

/** The anglerfish turns away once the eye is this near, and waits again only where it is at least `AFAR` away. Metres. */
export const SHY = 13, AFAR = 24;
/** Free water from a point, rock and wreck: metres. */
export type Free = (x: number, y: number, z: number) => number;

/** The anglerfish: it hangs at one of its places with the lure lit, and goes into the dark, unlit, when somebody comes. */
export class Angler {
  p: V3; yaw = 0; pitch = 0; lure = 1; speed = 0; waiting = true;
  /** How hard its tail beats, 0 to 1. */
  stroke = 0.15;
  place = 0;
  private gone = 0;
  private readonly homes: V3[] = HAUNTS.map(([u, v, h]) => { const q = at(u, v, h); return [q.x, q.y, q.z]; });
  constructor() { this.p = [...this.homes[0]!]; }
  step(t: number, dt: number, eye: V3, free: Free): void {
    const p = this.p, ex = p[0] - eye[0], ey = p[1] - eye[1], ez = p[2] - eye[2], near = Math.hypot(ex, ey, ez), h = Math.min(dt, 0.1);
    if (this.waiting && near < SHY) {
      this.waiting = false; this.gone = 0;
      // Of the places far enough from the eye, the one most nearly straight away from it.
      let best = -Infinity;
      this.homes.forEach((q, i) => {
        if (i === this.place) return;
        const d = Math.hypot(q[0] - eye[0], q[1] - eye[1], q[2] - eye[2]), away = ((q[0] - p[0]) * ex + (q[2] - p[2]) * ez) / (Math.hypot(q[0] - p[0], q[2] - p[2]) * near);
        const score = Math.min(d, AFAR) + away * 9;
        if (score > best) { best = score; this.place = i; }
      });
    }
    const home = this.homes[this.place]!;
    let want: V3, pace: number, quick: number;
    if (this.waiting) {
      // Hanging, drifting a little about its place, its face to whoever is out there.
      want = [home[0] + Math.sin(t * 0.17) * 0.9 - p[0], home[1] + Math.sin(t * 0.23 + 1) * 0.5 - p[1], home[2] + Math.cos(t * 0.14) * 0.9 - p[2]];
      for (let k = 0; k < 3; k++) p[k]! += want[k]! * Math.min(1, h * 0.35);
      this.yaw += turn(Math.atan2(-ez, -ex) + 0.55 * Math.sin(t * 0.11) - this.yaw) * Math.min(1, h * 0.3);
      this.pitch += (-this.pitch) * Math.min(1, h);
      this.speed += (0 - this.speed) * Math.min(1, h * 0.8);
      this.lure += ((near > SHY + 2 ? 1 : 0) - this.lure) * Math.min(1, h * 0.45);
      this.stroke += (0.15 - this.stroke) * Math.min(1, h);
      return;
    }
    this.gone += h;
    want = [home[0] - p[0], home[1] - p[1], home[2] - p[2]];
    const left = Math.hypot(...want) || 1, flee = Math.max(0, 1 - this.gone / 3.5) + (near < 7 ? 0.8 : 0);
    for (let k = 0; k < 3; k++) want[k]! /= left;
    want[0] += (ex / near) * flee * 1.5; want[1] += (ey / near) * flee * 0.5; want[2] += (ez / near) * flee * 1.5;
    // Away from rock and wreck ahead: the way the water opens.
    const here = free(...p);
    if (here < 4) {
      const e = 0.8, push = ((4 - here) / 4) * 2.4;
      const gx = free(p[0] + e, p[1], p[2]) - free(p[0] - e, p[1], p[2]), gy = free(p[0], p[1] + e, p[2]) - free(p[0], p[1] - e, p[2]), gz = free(p[0], p[1], p[2] + e) - free(p[0], p[1], p[2] - e), l = Math.hypot(gx, gy, gz) || 1;
      want[0] += (gx / l) * push; want[1] += (gy / l) * push + push * 0.3; want[2] += (gz / l) * push;
    }
    const flat = Math.hypot(want[0], want[2]);
    quick = 0.9; pace = left < 3 ? 0.7 : near < 9 ? 3.2 : 1.9;
    const off = turn(Math.atan2(want[2], want[0]) - this.yaw);
    this.yaw += Math.sign(off) * Math.min(Math.abs(off), quick * h);
    this.pitch += (Math.atan2(want[1], Math.max(flat, 0.3)) * 0.8 - this.pitch) * Math.min(1, h * 1.2);
    // It gathers way only once it is turned.
    this.speed += (pace * (0.25 + 0.75 * smooth(1.25 - Math.abs(off) / 1.6)) - this.speed) * Math.min(1, h * 0.9);
    const c = Math.cos(this.pitch), s: V3 = [Math.cos(this.yaw) * c, Math.sin(this.pitch), Math.sin(this.yaw) * c], go = this.speed * h;
    for (let k = 0; k < 3; k++) p[k]! += s[k]! * go;
    // Never into the rock, whatever it wanted.
    if (free(...p) < 1.1) { const e = 0.5, x = free(p[0] + e, p[1], p[2]) - free(p[0] - e, p[1], p[2]), y = free(p[0], p[1] + e, p[2]) - free(p[0], p[1] - e, p[2]), z = free(p[0], p[1], p[2] + e) - free(p[0], p[1], p[2] - e), l = Math.hypot(x, y, z) || 1, by = Math.min(0.3, 1.1 - free(...p)) / l; p[0] += x * by; p[1] += y * by; p[2] += z * by; }
    this.lure += (0 - this.lure) * Math.min(1, h * 0.8);
    this.stroke += (Math.min(1, 0.3 + this.speed * 0.3) - this.stroke) * Math.min(1, h * 2);
    if (left < 1.6) { this.waiting = true; }
  }
}

/** The whale at a time: where its middle is, which way it looks, and how it leans into its round. */
export function whaleAt(t: number): { p: V3; yaw: number; pitch: number; roll: number } {
  const a = (t / ROUND.seconds) * 2 * Math.PI, spot = (q: number): V3 => { const o = at(ROUND.u + Math.cos(q) * ROUND.along, ROUND.v + Math.sin(q) * ROUND.across, ROUND.h + 1.3 * Math.sin(q * 2 + 0.6)); return [o.x, o.y, o.z]; };
  const p = spot(a), n = spot(a + 0.05);
  return { p, yaw: Math.atan2(n[2] - p[2], n[0] - p[0]), pitch: Math.atan2(n[1] - p[1], Math.hypot(n[0] - p[0], n[2] - p[2])), roll: 0.2 };
}

/** A crab's place on its short walk (0 to 1 there and back) and which way it goes (-1, 0 resting, 1): a few steps, a long rest. */
export function crabWalk(i: number, t: number): { along: number; going: number } {
  const every = 17 + chance(i, 3) * 16, x = t / every + chance(i, 4) * 2, leg = Math.floor(x), f = Math.min(1, (x - leg) * 3.2), there = smooth(f);
  return leg % 2 ? { along: 1 - there, going: f < 1 ? -1 : 0 } : { along: there, going: f < 1 ? 1 : 0 };
}

/** The lanternfish shoal: every fish keeps its own place in a loose ball that goes round the hall, and gives way to the eye. */
export class Shoal {
  readonly at: Float32Array; readonly way: Float32Array;
  readonly count: number;
  constructor(count: number) { this.count = count; this.at = new Float32Array(count * 3); this.way = new Float32Array(count * 3); this.place(0, this.at); }
  /** The shoal's middle. */
  middle(t: number): V3 { const a = t * 0.045 + 2.2, o = at(-2 + Math.cos(a) * 20, -7 + Math.sin(a) * 9, 11 + 5 * Math.sin(a * 2.3)); return [o.x, o.y, o.z]; }
  private place(t: number, out: Float32Array): void {
    for (let i = 0; i < this.count; i++) {
      const c = this.middle(t - chance(i, 1) * 9), r = 2.6 * Math.cbrt(chance(i, 2)), a = chance(i, 5) * 6.283 + t * 0.22 * (chance(i, 6) + 0.4), b = (chance(i, 7) - 0.5) * 2.6 + 0.4 * Math.sin(t * 0.5 + i);
      out[i * 3] = c[0] + Math.cos(a) * r; out[i * 3 + 1] = c[1] + b; out[i * 3 + 2] = c[2] + Math.sin(a) * r;
    }
  }
  private readonly want = new Float32Array(3);
  step(t: number, dt: number, eye: V3): void {
    const h = Math.min(dt, 0.1), { at: p, way: v } = this;
    for (let i = 0; i < this.count; i++) {
      const c = this.middle(t - chance(i, 1) * 9), r = 2.6 * Math.cbrt(chance(i, 2)), a = chance(i, 5) * 6.283 + t * 0.22 * (chance(i, 6) + 0.4), w = this.want, o = i * 3;
      w[0] = c[0] + Math.cos(a) * r; w[1] = c[1] + (chance(i, 7) - 0.5) * 2.6 + 0.4 * Math.sin(t * 0.5 + i); w[2] = c[2] + Math.sin(a) * r;
      const ex = p[o]! - eye[0], ey = p[o + 1]! - eye[1], ez = p[o + 2]! - eye[2], d = Math.hypot(ex, ey, ez) || 1, shy = d < 4.5 ? ((4.5 - d) / 4.5) * 7 : 0;
      let vx = (w[0]! - p[o]!) * 0.9 + (ex / d) * shy, vy = (w[1]! - p[o + 1]!) * 0.9 + (ey / d) * shy, vz = (w[2]! - p[o + 2]!) * 0.9 + (ez / d) * shy;
      const s = Math.hypot(vx, vy, vz), top = shy ? 4 : 1.9, k = s > top ? top / s : 1, q = Math.min(1, h * (shy ? 6 : 2));
      v[o]! += (vx * k - v[o]!) * q; v[o + 1]! += (vy * k - v[o + 1]!) * q; v[o + 2]! += (vz * k - v[o + 2]!) * q;
      for (let j = 0; j < 3; j++) p[o + j]! += v[o + j]! * h;
    }
  }
}
