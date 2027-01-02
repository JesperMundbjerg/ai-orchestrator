// The three together: who stands where, the boat on its little waves, and whose turn it is. One bite at
// a time: when a catch is over, a moment later the next fish takes someone else's bait, so there is
// always something to see and never the same thing three times over. Also what breaks the water
// (rings and drops), as fixed pools the drawing reads. Nothing here draws.
import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import { Angler, type Spec, type Who } from "./angler.ts";
import type { Rest } from "../../people/figure.ts";
import { clamp, random, v } from "../../people/maths.ts";
import { BOAT, BOAT_BUCKET, BUCKET, CHAIR, DECK, JETTY, WADER, WATER, type Station } from "./region.ts";

/** How high the boat lies: its boards stay over the lake however it heels. */
const FLOATS = 0.055;
export const RINGS = 24, DROPS = 48;
export interface Ring { x: number; z: number; age: number; size: number; soft: number }
export interface Drop { at: Vector3; vel: Vector3; age: number; size: number }

const UP = new Vector3(0, 1, 0), ONE = new Vector3(1, 1, 1);
const standing = (s: Station, y: number, out: Matrix4) => out.compose(v(s.x, y, s.z), Q.setFromAxisAngle(UP, s.yaw), ONE);
const Q = new Quaternion(), E = new Euler(0, 0, 0, "YXZ"), TURN = new Matrix4().makeRotationY(Math.PI);

export class Party {
  readonly anglers: Record<Who, Angler>;
  readonly list: Angler[];
  /** The boat and the jetty in the world. */
  readonly boat = new Matrix4(); readonly jetty = new Matrix4(); private readonly wader = new Matrix4(); private readonly rower = new Matrix4();
  readonly rings: Ring[] = Array.from({ length: RINGS }, () => ({ x: 0, z: 0, age: 9, size: 0, soft: 1 }));
  readonly drops: Drop[] = Array.from({ length: DROPS }, () => ({ at: new Vector3(), vel: new Vector3(), age: 9, size: 0 }));
  time = 0; private next = 2.5; private last: Angler | null = null; private ring = 0; private soft = 0.5; private still = false; private drop = 0; private roll = 0; private rollV = 0;
  private readonly rand: () => number;

  /** `bed` is the ground's height where the wader stands; `rest` each person's joints. */
  constructor(rest: Record<Who, Rest>, bed: number, seed: number) {
    this.rand = random(seed);
    standing(JETTY, WATER, this.jetty);
    standing(WADER, bed, this.wader);
    const ankle = (w: Who) => rest[w].foot_L.y, hip = (w: Who) => rest[w].pelvis.y;
    const specs: Spec[] = [
      { who: "jetty", seat: [CHAIR.x, DECK + 0.535, CHAIR.z + 0.00], stand: [CHAIR.x, DECK + hip("jetty") - 0.02, CHAIR.z + 0.42],
        feet: { L: [0.135, DECK + ankle("jetty"), CHAIR.z + 0.47], R: [-0.135, DECK + ankle("jetty"), CHAIR.z + 0.40] },
        cast: [6.5, 9], spread: 0.28, bucket: [BUCKET.x, BUCKET.y + 0.283, BUCKET.z], water: 0 },
      { who: "wader", seat: null, stand: [0, hip("wader") - 0.03, 0], feet: { L: [0.16, ankle("wader"), 0.10], R: [-0.17, ankle("wader"), -0.10] },
        cast: [8, 10.5], spread: 0.26, bucket: null, water: WATER - bed },
      // Seated on the boat's middle thwart, facing its stern: the boat's frame turned half about.
      { who: "rower", seat: [0, 0.30 + 0.115, -0.02], stand: null, feet: { L: [0.15, 0.035 + ankle("rower"), 0.56], R: [-0.16, 0.035 + ankle("rower"), 0.60] },
        cast: [7.5, 10], spread: 0.30, bucket: [-BOAT_BUCKET.x, BOAT_BUCKET.y + 0.283, -BOAT_BUCKET.z], water: 0 },
    ];
    const splash = (x: number, z: number, s: number, ring: boolean) => this.splash(x, z, s, ring);
    this.list = specs.map((s, i) => new Angler(s, rest[s.who], seed * 7 + i * 101 + 1, splash));
    this.anglers = Object.fromEntries(this.list.map((a) => [a.spec.who, a])) as Record<Who, Angler>;
    this.float(0);
    for (const a of this.list) { a.frame.copy(this.frameOf(a.spec.who)); a.begin(); }
  }
  private frameOf(w: Who) { return w === "jetty" ? this.jetty : w === "wader" ? this.wader : this.rower; }

  /** Rings on the water and drops thrown up; `strength` below 0 is a splash at that height (the bucket's). */
  private splash(x: number, z: number, strength: number, ring: boolean) {
    const s = Math.abs(strength), low = strength < 0 ? -s * Math.sign(s) : WATER;
    if (ring) {
      for (let i = 0; i < (s > 0.5 ? 2 : 1); i++) Object.assign(this.rings[this.ring = (this.ring + 1) % RINGS]!, { x, z, age: -0.18 * i, size: 0.35 + s * 1.1, soft: 1 });
    }
    const n = strength < 0 ? 5 : s < 0.3 ? 0 : Math.round(s * s * 18);
    for (let i = 0; i < n; i++) {
      const d = this.drops[this.drop = (this.drop + 1) % DROPS]!, a = this.rand() * 6.283, out = this.rand() * (strength < 0 ? 0.35 : 0.5 + s), k = strength < 0 ? 0.55 : 1;
      d.at.set(x + Math.cos(a) * 0.04, low, z + Math.sin(a) * 0.04); d.vel.set(Math.cos(a) * out, k * (1 + this.rand() * 2.4 * Math.sqrt(Math.min(1, s))), Math.sin(a) * out); d.age = 0; d.size = 0.008 + this.rand() * 0.014;
    }
  }

  /** The boat on the water at this moment: a slow rise, pitch and roll, and it swings a little on its anchor. */
  private float(dt: number) {
    const t = this.time, r = this.anglers?.rower;
    // What the rower does is felt: a strike and a fight heel the boat over.
    const pull = r && (r.phase === "strike" || r.phase === "fight") ? Math.sin(r.rod.pull.x * 0.2) * 0.05 + 0.02 * Math.sin(t * 2.3) : r?.phase === "throw" ? 0.05 : 0;
    this.rollV += ((pull - this.roll) * 9 - this.rollV * 1.1) * dt; this.roll = clamp(this.roll + this.rollV * dt, -0.05, 0.05);
    E.set(0.012 * Math.sin(t * 0.9) + 0.006 * Math.sin(t * 1.7 + 1), BOAT.yaw + 0.05 * Math.sin(t * 0.11), 0.018 * Math.sin(t * 1.15 + 0.6) + this.roll);
    this.boat.compose(v(BOAT.x + 0.08 * Math.sin(t * 0.13), WATER + FLOATS + 0.010 * Math.sin(t * 1.05), BOAT.z + 0.08 * Math.sin(t * 0.17)), Q.setFromEuler(E), ONE);
    this.rower.multiplyMatrices(this.boat, TURN);
  }

  /** On by `dt` seconds; `visitor` is where the founder is, near enough to be looked at, or null. */
  step(dt: number, visitor: Vector3 | null) {
    const d = Math.min(dt, 0.12);
    this.time += d; this.float(d);
    for (const a of this.list) {
      a.visitor = visitor ? this.see(a, visitor) : null;
      a.update(d, this.frameOf(a.spec.who));
    }
    if (!this.list.some((a) => a.busy)) {
      this.next -= d;
      const free = this.list.filter((a) => a.waiting && a.t > 1.5);
      if (this.next <= 0 && free.length) {
        // Someone other than last time, if anyone else is ready.
        const others = free.filter((a) => a !== this.last), from = others.length ? others : free, a = from[Math.floor(this.rand() * from.length)]!;
        a.bite(); this.last = a; this.next = 2 + this.rand() * 4;
      }
    }
    // Now and then someone who has waited long brings the line in and casts again.
    for (const a of this.list) if (a.waiting && a.t > 38 && this.rand() < d / 14) a.again();
    // The lake is never quite still round what stands in it: soft rings from the wader's legs and the boat.
    if ((this.soft -= d) < 0) {
      this.soft = 1.1 + this.rand() * 1.2; this.still = !this.still;
      const at = this.still ? v(WADER.x + (this.rand() - 0.5) * 0.3, 0, WADER.z) : v(this.rand() < 0.5 ? -0.55 : 0.55, 0, (this.rand() - 0.5) * 2.2).applyMatrix4(this.boat);
      Object.assign(this.rings[this.ring = (this.ring + 1) % RINGS]!, { x: at.x, z: at.z, age: 0, size: this.still ? 0.75 : 1.5, soft: 0.35 });
    }
    for (const r of this.rings) r.age += d;
    for (const p of this.drops) if (p.age < 2) { p.age += d; p.vel.y -= 9.81 * d; p.at.addScaledVector(p.vel, d); if (p.at.y < WATER - 0.02) p.age = 9; }
  }
  private readonly seen = new Map<Angler, Vector3>();
  private see(a: Angler, visitor: Vector3) {
    let p = this.seen.get(a);
    if (!p) this.seen.set(a, (p = new Vector3()));
    return p.copy(visitor).applyMatrix4(M.copy(this.frameOf(a.spec.who)).invert());
  }
}
const M = new Matrix4();
