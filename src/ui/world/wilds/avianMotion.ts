// What the wilds' ducks (duck.ts) and woodland birds (woodbird.ts) share: a bird's drawn state, a
// clip that fades into the next, a heading turned at a bounded rate with a roll into the turn, and
// deterministic per-bird numbers. Pure: no React, no three, no clock.
import { LOOP_SECONDS, type AvianClip } from "./avianGait.ts";

/** What avianFlock.ts draws for one bird. */
export interface Flier {
  id: string;
  x: number; y: number; z: number;
  /** Heading (0 faces +Z, growing turns left), nose-up pitch, roll (positive: right wing down). */
  yaw: number; pitch: number; roll: number;
  clip: AvianClip; t: number; from: AvianClip; fromT: number; fade: number;
  female: boolean; variant: number; scale: number;
}

/** Seconds a clip takes to fade into the next. */
export const CLIP_FADE = 0.25;

/** A number in [0, 1) from a string and a salt: the same every run. */
export function hashId(id: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** `from` turned towards `to` by at most `most` (radians), the short way round. */
export const turnToward = (from: number, to: number, most: number) => from + Math.max(-most, Math.min(most, wrapAngle(to - from)));
/** The heading from (x, z) to (tx, tz) in the wilds' convention (0 faces +Z). */
export const bearing = (x: number, z: number, tx: number, tz: number) => Math.atan2(tx - x, tz - z);
/** Eases `v` towards `to` at rate `k` per second. */
export const ease = (v: number, to: number, k: number, dt: number) => v + (to - v) * Math.min(1, k * dt);

/** Changes a bird's clip, fading the old one out; the same clip keeps its phase. */
export function setClip(b: Flier, clip: AvianClip, t?: number): void {
  if (b.clip === clip) return;
  b.from = b.clip; b.fromT = b.t; b.fade = 1;
  b.clip = clip; b.t = t ?? 0;
}
/** Advances a bird's clip phase by `dt` seconds at `rate` times its loop speed, and its fade. */
export function advance(b: Flier, dt: number, rate = 1): void {
  b.t = (b.t + dt * rate / LOOP_SECONDS[b.clip]) % 1;
  if (b.fade > 0) { b.fromT = (b.fromT + dt / LOOP_SECONDS[b.from]) % 1; b.fade = Math.max(0, b.fade - dt / CLIP_FADE); }
}

/**
 * Turns a flier's heading towards `want` at no more than `rate` rad/s and rolls it into the turn,
 * eased and bounded (turning left, growing yaw, rolls the left wing down: negative roll).
 * Returns the turn made.
 */
export function steer(b: Flier, want: number, rate: number, dt: number, bank: number, bankMax: number): number {
  const before = b.yaw;
  b.yaw = wrapAngle(turnToward(b.yaw, want, rate * dt));
  const turn = wrapAngle(b.yaw - before);
  const roll = dt > 0 ? -Math.max(-bankMax, Math.min(bankMax, (turn / dt) * bank)) : 0;
  b.roll = ease(b.roll, roll, 3, dt);
  return turn;
}
