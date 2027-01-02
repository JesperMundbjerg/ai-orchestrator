// One fisherman fishing: a loop of bait, cast, wait, bite, strike, fight, landing, holding the catch up
// and the bucket or the lake again, no two alike. Every moment says where things should go and springs
// take the body, the rod and the hands there, so nothing ever jumps. The rod is held by the right
// hand, the line always runs from its tip, and what hangs on it (a hook, a fish) swings by gravity.
// Water, splashes and turns belong to the party (party.ts). Lengths in metres, time in seconds.
import { Matrix4, Vector3 } from "three";
import { Figure, newPose, type Pose, type Rest } from "../../people/figure.ts";
import { clamp, ease, mix, random, Spring, v } from "../../people/maths.ts";
import { Fish, FORE, GRIP, Rod, RODS } from "./tackle.ts";
import { WATER } from "./region.ts";

export type Who = "jetty" | "wader" | "rower";
export type Phase = "bait" | "back" | "throw" | "fly" | "settle" | "wait" | "retrieve" | "bite" | "strike" | "fight" | "land" | "net" | "show" | "bucket" | "letgo";
/** What the left hand is at. */
type Left = "crank" | "knee" | "line" | "fish" | "show" | "over" | "into" | "low" | "net" | "netUp" | "netDown" | "hat" | "fore" | "belt";

export interface Spec {
  who: Who;
  /** Where the pelvis is sitting and standing (the seated never stand unless `stands`), and the ankles, in the standing frame. */
  seat: [number, number, number] | null; stand: [number, number, number] | null;
  feet: { L: [number, number, number]; R: [number, number, number] };
  /** Casting: how far, and how far to either side of straight ahead (radians). */
  cast: [number, number]; spread: number;
  /** The bucket's rim middle in the standing frame, if there is one. */
  bucket: [number, number, number] | null;
  /** Where the water is under the standing frame's y 0. */
  water: number;
}

/** What an angler tells the party: something broke the water at a place, this strongly. */
export type Splash = (x: number, z: number, strength: number, ring: boolean) => void;

const G = 9.81, LEADER = 0.5;

export class Angler {
  readonly spec: Spec;
  readonly figure: Figure;
  readonly rod: Rod;
  readonly pose: Pose = newPose();
  /** From the standing frame to the world (the boat's moves). */
  readonly frame = new Matrix4(); private readonly back = new Matrix4();
  phase: Phase = "wait"; t = 0; until = 1e9;
  /** The catch: which fish, whether it goes back, and how big. */
  kind: "trout" | "perch" = "trout"; keeps = false; size = 0.3;
  readonly fish = new Fish();
  /** In the world: the rod's tip, what is at the line's end (the hook, or the fish's mouth), and the float with its lean. */
  readonly tip = new Vector3(); readonly end = new Vector3(); readonly vel = new Vector3();
  readonly float = new Vector3(); readonly floatUp = new Vector3(0, 1, 0);
  /** The line out between tip and float, and how far it hangs or bellies (world, added at its middle). */
  out = 8; readonly belly = new Vector3();
  /** The net's grip and hoop direction in the standing frame, and whether it is in the hand. */
  readonly net = { at: new Vector3(), up: new Vector3(0, 1, 0), face: new Vector3(0, 0, 1), held: 0, near: 0 };
  /** Someone to glance at (the visitor), in the standing frame, or null. */
  visitor: Vector3 | null = null;
  catches = 0;

  private readonly rand: () => number;
  private readonly splash: Splash;
  private readonly target = new Vector3(); private readonly from = new Vector3();
  private readonly up = new Spring(0, 3.2);
  private readonly pitch = new Spring(0.42, 7); private readonly yaw = new Spring(0.05, 5);
  private readonly hold = [new Spring(-0.06, 6), new Spring(-0.37, 6), new Spring(0.32, 6)];
  private readonly bend = new Spring(0.10, 4); private readonly twist = new Spring(0, 4); private readonly side = new Spring(0, 4);
  private readonly load = new Spring(0.02, 16, 0.45); private readonly whip = new Spring(0, 15, 0.22);
  private readonly looks = [new Spring(0, 5), new Spring(1, 5), new Spring(6, 5)];
  private readonly gaze = new Vector3(0, 0, 1);
  private left: Left = "crank"; private was: Left = "crank"; private moved = 1; private reachTime = 0.5;
  private halted = false; private readonly haltAt = new Vector3(); private readonly haltAxis = new Vector3(0, 0, 1); private haltCurl = 0.5; private readonly reachAt = new Vector3();
  private readonly leftAt = new Vector3(); private readonly leftAxis = new Vector3(); private leftCurl = 0.9;
  private spin = 0; private clock = 0; private hang = 1; private pinned = 0; private flight = 1;
  private idle = 4; private idleKind = 0; private glance = 0; private glanceAt = new Vector3(0, 1, 6);
  private nibble = 1e9; private dip = 0; private jumps: number[] = []; private air = -1; private airTime = 0.7; private airFrom = new Vector3(); private airVel = new Vector3();
  private bearing = 0; private far = 8; private sway = 0; private swayTo = 0; private wet = true; private sunk = 0;
  private readonly fishAt = new Vector3(); private ringAt = 0; private netted = 0; private lean = 1.4; private hx = 0;

  constructor(spec: Spec, rest: Rest, seed: number, splash: Splash) {
    this.spec = spec; this.splash = splash;
    this.figure = new Figure(rest);
    this.rod = new Rod(RODS[spec.who]);
    this.rand = random(seed);
    this.clock = this.rand() * 50;
    this.up.x = this.up.goal = spec.seat ? 0 : 1;
  }

  private range(a: number, b: number) { return a + (b - a) * this.rand(); }
  private world(p: Vector3): Vector3 { return p.applyMatrix4(this.frame); }
  private local(p: Vector3): Vector3 { return p.applyMatrix4(this.back); }
  private go(phase: Phase, until: number) { this.phase = phase; this.t = 0; this.until = until; }
  private take(left: Left, time = 0.5) { if (left === this.left) return;
    // Called away half way: on from just where the hand is.
    this.halted = this.moved < 1; if (this.halted) { this.haltAt.copy(this.reachAt); this.haltAxis.copy(this.leftAxis); this.haltCurl = this.leftCurl; }
    this.was = this.left; this.left = left; this.moved = 0; this.reachTime = time; }

  /** A new place to cast to, in the world. */
  private aim() {
    const d = this.range(...this.spec.cast);
    this.bearing = this.range(-this.spec.spread, this.spec.spread);
    this.target.copy(this.world(v(Math.sin(this.bearing) * d, 0, Math.cos(this.bearing) * d + (this.spec.stand ?? this.spec.seat)![2]))).setY(WATER);
  }
  /** Already fishing as the founder comes: the float out, the line in the water. */
  begin() {
    this.back.copy(this.frame).invert();
    this.aim();
    this.float.copy(this.target); this.end.copy(this.float).y -= 0.8;
    this.wet = true; this.body(1 / 60);
    this.out = this.tip.distanceTo(this.float) * 1.006;
    this.go("wait", 1e9);
    this.idle = this.range(1, 4);
    for (let i = 0; i < 90; i++) this.step(1 / 30);
  }
  get waiting() { return this.phase === "wait"; }
  /** From the bite until the fish is dealt with: one at a time (party.ts). */
  get busy() { return this.phase === "bite" || this.phase === "strike" || this.phase === "fight" || this.phase === "land" || this.phase === "net" || this.phase === "show" || this.phase === "bucket" || this.phase === "letgo"; }

  /** A fish takes the bait. */
  bite() {
    this.kind = this.rand() < 0.55 ? "trout" : "perch";
    this.size = this.kind === "trout" ? this.range(0.29, 0.44) : this.range(0.23, 0.33);
    this.keeps = !!this.spec.bucket && this.size < 0.35;
    this.nibble = 0.15;
    this.go("bite", this.range(1.5, 2.6));
  }
  /** Brings the line in to cast again. */
  again() { this.take("crank"); this.go("retrieve", 1e9); }

  /** On by `dt`, in small steps. */
  update(dt: number, frame: Matrix4) {
    this.frame.copy(frame); this.back.copy(frame).invert();
    const n = Math.max(1, Math.ceil(dt * 60 - 1e-6));
    for (let i = 0; i < n; i++) this.step(dt / n);
  }

  private step(dt: number) {
    this.t += dt; this.clock += dt; this.moved = Math.min(1, this.moved + dt / this.reachTime);
    this.think(dt);
    this.body(dt);
    this.water(dt);
  }

  /** What this moment wants. */
  private think(dt: number) {
    const { t, spec } = this, sits = !!spec.seat, done = t >= this.until;
    const look = (p: Vector3, rate = 5) => { const q = this.local(v().copy(p)); this.looks.forEach((s, i) => { s.goal = q.getComponent(i); s.rate = rate; }); };
    const arms = (x: number, y: number, z: number, rate = 6) => { this.hold[0]!.goal = x; this.hold[1]!.goal = y; this.hold[2]!.goal = z; for (const s of this.hold) s.rate = rate; };
    // Someone behind is heard, not seen: nobody twists round for them.
    const near = this.visitor, seen = near && Math.abs(Math.atan2(near.x, near.z - this.pose.hips.z)) < 1.8 ? near : null;
    const fishYaw = () => { const q = this.local(v().copy(this.end)); return Math.atan2(q.x, q.z - this.pose.hips.z); };
    this.spin = 0; this.pitch.rate = 7; this.yaw.rate = 5;
    this.load.goal = 0.02; this.load.rate = 16; this.side.goal = 0;
    switch (this.phase) {
      case "wait": {
        this.up.goal = sits ? 0 : 1;
        arms(-0.06, -0.37, 0.32);
        this.pitch.goal = (sits ? 0.34 : 0.30) + 0.025 * Math.sin(this.clock * 0.43); this.yaw.goal = this.bearing * 0.8 + 0.03 * Math.sin(this.clock * 0.31);
        this.bend.goal = (sits ? 0.16 : 0.10) + 0.03 * Math.sin(this.clock * 0.37); this.twist.goal = this.bearing * 0.35 + 0.05 * Math.sin(this.clock * 0.23);
        this.side.goal = 0.03 * Math.sin(this.clock * 0.29 + 1);
        // Small things to do while nothing happens.
        this.idle -= dt;
        if (this.idle <= 0) {
          this.idleKind = Math.floor(this.rand() * 5);
          this.idle = this.range(3, 7);
          if (this.idleKind === 0) this.take("hat", 0.95);
          else if (this.idleKind === 1) this.take(sits ? "knee" : "fore", 0.7);
          else this.take("crank", 0.6);
          this.glance = this.rand() < 0.5 ? this.range(1.2, 2.6) : 0;
          if (seen && this.rand() < 0.55) this.glanceAt.copy(seen);
          else this.glanceAt.set(this.range(-9, 9), this.range(0.4, 2.4), this.range(5, 12));
        }
        if (this.idleKind === 2 && this.left === "crank" && this.idle > 2 && this.idle < 2.8) { this.spin = 5; this.out = Math.max(this.tip.distanceTo(this.float) * 1.004, this.out - dt * 0.12); }
        if (this.left === "hat" && this.moved >= 1 && this.idle < 2.4) this.take("crank", 0.6);
        if (this.glance > 0) { this.glance -= dt; this.looks.forEach((s, i) => { s.goal = this.glanceAt.getComponent(i); s.rate = 3.2; }); } else look(this.float, 3.2);
        // A nibble that comes to nothing.
        this.nibble -= dt;
        if (this.nibble < 0) { this.dip = -0.05; this.splash(this.float.x, this.float.z, 0.16, true); this.nibble = this.range(7, 22); }
        break;
      }
      case "bite": {
        look(this.float, 9); this.take("crank", 0.5);
        this.bend.goal = 0.26; this.twist.goal = this.bearing * 0.5;
        this.nibble -= dt;
        if (this.nibble < 0 && t < this.until - 0.5) { this.dip = -this.range(0.07, 0.13); this.splash(this.float.x, this.float.z, 0.25, true); this.nibble = this.range(0.25, 0.6); }
        if (spec.stand) this.up.goal = t > 0.5 ? 1 : 0;
        this.pitch.goal = 0.2;
        // Then it goes under, drawn off to one side.
        if (t > this.until - 0.5) this.sunk = Math.min(1, this.sunk + dt * 2.6);
        if (done) {
          this.splash(this.float.x, this.float.z, 0.5, true);
          this.end.copy(this.float); this.end.y = WATER - 0.55;
          this.fish.size = this.size; this.fish.shown = 1; this.fish.dir.copy(this.end).sub(this.tip).setY(-0.2).normalize(); this.fish.top.set(0, 1, 0);
          this.far = this.flat(this.end); this.hx = this.sway = fishYaw(); this.swayTo = this.sway + this.range(-0.4, 0.4);
          this.go("strike", 0.45);
        }
        break;
      }
      case "strike": {
        this.up.goal = spec.stand ? 1 : 0;
        arms(-0.05, -0.28, 0.30, 11); this.pitch.goal = 1.12; this.pitch.rate = 13; this.bend.goal = -0.08; this.load.goal = 0.72;
        look(this.end, 8);
        this.fight(dt, 0.4);
        if (done) {
          const long = this.range(7.5, 12.5);
          this.jumps = [];
          for (let at = this.range(1.8, 3.2); at < long - 2.2; at += this.range(2.4, 4.5)) if (this.rand() < 0.75) this.jumps.push(at);
          if (!this.jumps.length) this.jumps.push(long * 0.45);
          this.go("fight", long);
        }
        break;
      }
      case "fight": {
        // Pump and wind: the rod comes up, then goes down as the line is taken in.
        const pump = 0.5 + 0.5 * Math.sin(t * 1.9 - 0.6), yaw = fishYaw();
        arms(-0.05, mix(-0.36, -0.25, pump), 0.31); this.pitch.goal = mix(0.72, 1.18, pump); this.yaw.goal = clamp(yaw * 0.75, -0.75, 0.75);
        this.bend.goal = mix(0.12, -0.10, pump); this.twist.goal = clamp(yaw * 0.45, -0.5, 0.5); this.side.goal = 0.05 * Math.sin(t * 1.3);
        this.load.goal = clamp(0.62 + 0.14 * Math.sin(t * 2.3) + 0.10 * Math.sin(t * 5.1 + 1) + 0.05 * Math.sin(t * 11.7), 0.3, 0.86);
        if (pump < 0.5) this.spin = 9;
        if (this.air >= 0) { this.load.goal = 0.22; this.pitch.goal = 0.72; this.spin = 0; }
        look(this.end, 7);
        this.fight(dt, clamp(t / this.until));
        if (done && this.air < 0) {
          this.fishAt.copy(this.end);
          if (spec.who === "wader") { this.take("belt", 0.45); this.go("net", 1e9); this.netted = 0; }
          else { this.out = this.tip.distanceTo(this.end); this.go("land", 1e9); this.wet = false; this.hang = this.out; this.vel.set(0, 0, 0); this.splash(this.end.x, this.end.z, 0.9, true); }
        }
        break;
      }
      case "land": {
        // Swung in: the line comes up short, the rod goes up and back, and the left hand goes out for the line.
        const shoulder = this.shoulder(v()), top = this.local(v().copy(this.tip)), want = clamp(top.y - shoulder.y + 0.16, 0.9, 3);
        this.hang += clamp(want - this.hang, -2.6 * dt, 2.6 * dt);
        this.spin = this.hang > want + 0.05 ? 13 : 0;
        arms(-0.20, -0.20, 0.22); this.bend.goal = 0.10; this.twist.goal = -0.12;
        // The rod goes back past upright until its tip is over the left hand's reach.
        if (t <= dt) this.lean = 1.45;
        this.lean = clamp(this.lean + clamp(top.z - shoulder.z - 0.46, -0.5, 0.5) * 0.9 * dt, 1.1, 2.3);
        this.pitch.goal = this.lean; this.pitch.rate = 4; this.yaw.goal = this.lean < Math.PI / 2 ? 0.12 : -0.05;
        this.load.rate = 6; this.load.goal = clamp(0.20 + this.size * 0.5 + 0.06 * Math.sin(t * 9));
        look(this.end, 7);
        const near = this.local(v().copy(this.end)).distanceTo(shoulder);
        if (t > 0.9 && near < 0.66 && this.left !== "fish") this.take("fish", 0.42);
        if (this.left === "fish" && this.moved > 0.85) this.pinned = Math.min(1, this.pinned + dt * 5);
        if (this.pinned >= 1 && this.inHand() || t > 12) { this.pinned = 1; this.catches++; this.take("show", 0.9); this.go("show", this.range(3, 4.4)); }
        break;
      }
      case "net": {
        // The wader draws it in over the net, lifts, and shows it lying in the mesh.
        arms(-0.20, -0.16, 0.20); this.pitch.goal = 1.30; this.yaw.goal = -0.25; this.twist.goal = 0.16; this.side.goal = 0.10;
        // The net off the belt, and down to the water.
        if (this.left === "belt" && this.moved >= 1) { this.net.held = 1; this.take("net", 0.8); }
        const hoop = this.hoop(v());
        if (this.netted < 1) {
          this.bend.goal = 0.60; this.load.goal = 0.5; this.spin = t < 1.6 ? 9 : 0;
          const k = ease((t - 0.2) / 1.9), to = v().copy(hoop).setY(WATER - 0.10);
          this.end.lerpVectors(this.fishAt, to, k); this.end.y += 0.04 * Math.sin(t * 7) * (1 - k);
          this.swim(dt, v().copy(to).sub(this.fishAt).setY(0), 0.30, 13);
          if ((this.ringAt -= dt) < 0) { this.splash(this.end.x, this.end.z, 0.4, true); this.ringAt = 0.35; }
          if (t > 2.15) { this.netted = 1; this.t = 0; this.take("netUp", 0.9); this.splash(hoop.x, hoop.z, 0.9, true); this.catches++; }
        } else {
          this.bend.goal = 0.10; this.load.goal = 0.03; this.pitch.goal = 0.95; this.out = Math.max(this.out, this.tip.distanceTo(this.end) + 0.3);
          this.lieInNet(dt, hoop);
          const at = this.local(v().copy(this.end));
          if (seen && t > 1.4 && t < 2.6) this.looks.forEach((s, i) => { s.goal = seen.getComponent(i); }); else this.looks.forEach((s, i) => { s.goal = at.getComponent(i); });
          if (t > 3.6) { this.take("netDown", 1.0); this.go("letgo", 2.6); }
        }
        break;
      }
      case "show": {
        arms(-0.20, -0.36, 0.26); this.pitch.goal = 0.98; this.pitch.rate = 3.2; this.yaw.goal = -0.22; this.bend.goal = -0.04; this.twist.goal = 0.10 + 0.10 * Math.sin(t * 1.2); this.side.goal = -0.03;
        const at = this.local(v().copy(this.end));
        if (seen && t > 1.1 && t < 2.9) this.looks.forEach((s, i) => { s.goal = seen.getComponent(i); s.rate = 5; }); else this.looks.forEach((s, i) => { s.goal = at.getComponent(i) - (i === 1 ? 0.1 : 0); s.rate = 5; });
        if (done) {
          if (this.keeps) { this.take("over", 1.0); this.go("bucket", 1e9); }
          else { this.take("low", 0.9); this.go("letgo", spec.stand ? 1.05 : 1.15); }
        }
        break;
      }
      case "bucket": {
        // Sits down again, and it goes tail first into the bucket.
        this.up.goal = 0;
        const rim = v(...spec.bucket!), down = this.left === "into";
        arms(-0.20, -0.30, 0.24); this.pitch.goal = 0.85; this.yaw.goal = -0.25;
        this.bend.goal = down ? 0.50 : 0.22; this.side.goal = down ? 0.34 : 0.12; this.twist.goal = 0.30;
        this.looks.forEach((s, i) => { s.goal = rim.getComponent(i); s.rate = 6; });
        if (!down && t > (spec.stand ? 1.6 : 1.1)) this.take("into", 0.7);
        if (down && this.moved >= 1 && this.pinned > 0) {
          // Let go: it drops the last of the way, under the bucket's water.
          this.pinned = 0; this.vel.set(0, -0.6, 0); this.hang = 9;
          const w = this.world(v(...spec.bucket!)); this.splash(w.x, w.z, -(w.y - 0.10), false);
          this.t = 100;
        }
        if (t >= 100) {
          this.end.y -= dt * 1.4; this.fish.shown = clamp(1 - (t - 100.12) * 7);
          if (t > 100.35) { this.fish.shown = 0; this.rebait(); }
        }
        break;
      }
      case "letgo": {
        if (spec.who === "wader") {
          arms(-0.20, -0.24, 0.22); this.pitch.goal = 0.95; this.bend.goal = this.left === "netDown" ? 0.60 : 0.15; this.side.goal = 0.12; this.twist.goal = 0.16;
          look(this.end, 6);
          const hoop = this.hoop(v());
          if (t < 1.25) this.lieInNet(dt, hoop);
          else if (this.left !== "belt" && this.swimOff(dt, v().set(Math.sin(this.hx), 0, Math.cos(this.hx)).transformDirection(this.frame))) this.take("belt", 0.9);
          // The net goes back in the belt before anything else.
          if (this.left === "belt") { this.bend.goal = 0.12; if (this.moved >= 1) { this.net.held = 0; this.rebait(); } }
        } else {
          // Too big to keep: swung low and let fly back into the lake.
          this.up.goal = spec.stand ? 1 : 0;
          arms(-0.20, -0.30, 0.24); this.pitch.goal = 0.9; this.yaw.goal = -0.25; this.bend.goal = 0.42; this.twist.goal = -0.05;
          look(this.end, 7);
          if (this.pinned > 0 && done) {
            this.pinned = 0; this.air = 0; this.airFrom.copy(this.end); this.hang = 99;
            this.airVel.set(0.15, 1.5, 3.0).transformDirection(this.frame).multiplyScalar(3.3);
          }
          if (this.pinned <= 0) {
            if (this.air >= 0) {
              this.air += dt;
              this.end.copy(this.airFrom).addScaledVector(this.airVel, this.air); this.end.y -= 0.5 * G * this.air * this.air;
              this.fish.dir.copy(this.airVel).addScaledVector(v(0, -G, 0), this.air).normalize(); this.fish.swing = 0.3; this.fish.phase += dt * 24;
              if (this.end.y < WATER) { this.air = -1; this.splash(this.end.x, this.end.z, 1, true); this.t = 0; this.until = 0; this.fishAt.copy(this.airVel).setY(0).normalize(); }
            } else if (this.swimOff(dt, this.fishAt)) this.rebait();
          }
        }
        break;
      }
      case "bait": {
        this.up.goal = sits ? 0 : 1;
        // The hook in the left hand by the chest, a new worm on it.
        arms(-0.17, -0.34, 0.26); this.pitch.goal = 1.02; this.pitch.rate = 4; this.yaw.goal = -0.10; this.bend.goal = 0.20; this.twist.goal = 0;
        this.looks.forEach((s, i) => { s.goal = this.leftAt.getComponent(i); s.rate = 5; });
        if (this.left === "line" && this.moved > 0.8) { this.pinned = Math.min(1, this.pinned + dt * 4); this.fish.shown = 0; }
        if (done && this.inHand()) { this.aim(); this.pinned = 0; this.take("fore", 0.45); this.hang = this.tip.distanceTo(this.end); this.vel.set(0, 0, 0); this.go("back", this.range(1.0, 1.35)); }
        break;
      }
      case "back": {
        // Back over the right shoulder, a short line swinging from the tip.
        if (spec.stand) this.up.goal = 1;
        arms(-0.25, 0.02, 0.10, 7); this.pitch.goal = t < 0.35 ? 1.35 : 2.25; this.pitch.rate = 6; this.yaw.goal = this.bearing * 0.6; this.bend.goal = -0.12; this.twist.goal = -0.35;
        this.hang += clamp(0.95 - this.hang, -2.4 * dt, 2.4 * dt); this.load.goal = 0.05;
        look(this.target, 5);
        if (done && (!spec.stand || this.up.x > 0.9)) this.go("throw", 0.27);
        break;
      }
      case "throw": {
        arms(-0.08, -0.14, 0.36, 16); this.pitch.goal = 0.55; this.pitch.rate = 17; this.yaw.goal = this.bearing; this.bend.goal = 0.18; this.bend.rate = 9; this.twist.goal = 0.15;
        // The blank loads up behind the handle, then springs straight.
        this.whip.goal = t < 0.17 ? 0.75 : -0.1; this.hang = Math.min(this.hang, 0.95);
        look(this.target, 6);
        if (done) {
          this.whip.goal = 0; this.bend.rate = 4;
          const d = v().copy(this.target).sub(this.end);
          this.flight = clamp(Math.hypot(d.x, d.z) / 8.5, 0.85, 1.5);
          this.vel.copy(d).multiplyScalar(1 / this.flight); this.vel.y += 0.5 * G * this.flight;
          this.from.copy(this.end); this.go("fly", this.flight);
        }
        break;
      }
      case "fly": {
        arms(-0.07, -0.33, 0.33); this.pitch.goal = 0.42; this.bend.goal = 0.14; this.twist.goal = this.bearing * 0.4; this.yaw.goal = this.bearing * 0.9;
        const f = Math.min(t, this.flight);
        this.end.copy(this.from).addScaledVector(this.vel, f); this.end.y -= 0.5 * G * f * f;
        this.out = this.tip.distanceTo(this.end) * 1.06; look(this.end, 9);
        if (done) {
          this.wet = true; this.float.copy(this.target); this.dip = -0.16; this.sunk = 0; this.end.copy(this.target).y -= 0.15;
          this.floatUp.set(this.vel.x * 0.1, 0.35, this.vel.z * 0.1).normalize();
          this.splash(this.target.x, this.target.z, 0.55, true);
          this.take("crank", 0.5); this.go("settle", this.range(1.6, 2.3));
        }
        break;
      }
      case "settle": {
        arms(-0.06, -0.37, 0.32); this.pitch.goal = 0.36; look(this.float, 5);
        if (t > 0.6) { this.spin = 7; this.out += (this.tip.distanceTo(this.float) * 1.006 - this.out) * Math.min(1, dt * 2.2); }
        if (spec.stand && t > 0.9) this.up.goal = 0;
        if (done) { this.nibble = this.range(4, 14); this.idle = this.range(2, 5); this.go("wait", 1e9); }
        break;
      }
      case "retrieve": {
        arms(-0.06, -0.34, 0.32); this.pitch.goal = 0.62; this.load.goal = 0.14; this.bend.goal = 0.08; this.spin = 11;
        look(this.float, 5);
        const d = v().copy(this.tip).sub(this.float).setY(0), far = d.length();
        this.float.addScaledVector(d.normalize(), dt * mix(1.4, 2.9, ease(t / 1.2)));
        this.floatUp.lerp(v().copy(d).multiplyScalar(0.9).setY(0.6), Math.min(1, dt * 5));
        if ((this.ringAt -= dt) < 0) { this.splash(this.float.x, this.float.z, 0.22, true); this.ringAt = 0.22; }
        this.out = this.tip.distanceTo(this.float) * 1.002; { const hook = v().copy(this.float).addScaledVector(d, -0.3); hook.y -= 0.2; this.end.lerp(hook, Math.min(1, dt * 5)); }
        if (far < 1.5) { this.wet = false; this.hang = this.tip.distanceTo(this.end); this.vel.set(0, 0.4, 0); this.splash(this.float.x, this.float.z, 0.4, true); this.rebait(); }
        break;
      }
    }
  }

  /** What hangs on the line has come to the left hand. */
  private inHand() { return this.local(v().copy(this.end)).distanceTo(this.leftAt) < 0.06; }
  private rebait() { this.pinned = 0; this.wet = false; this.sunk = 0; this.air = -1; this.vel.set(0, 0, 0); this.hang = Math.max(0.6, this.tip.distanceTo(this.end)); this.take("line", 1.1); this.go("bait", this.range(2.6, 3.8)); }
  /** How far a place is from the fisherman, in plan. */
  private flat(p: Vector3) { const q = this.local(v().copy(p)); return Math.hypot(q.x, q.z - this.pose.hips.z); }
  private shoulder(out: Vector3) { return out.copy(this.figure.at.upper_L); }
  private hoop(out: Vector3) { return this.world(out.copy(this.net.up).normalize().multiplyScalar(0.50).add(this.net.at)); }

  /** The hooked fish: runs to and fro, is brought nearer, leaves the water now and then. */
  private fight(dt: number, done: number) {
    const near = this.spec.who === "wader" ? 1.9 : this.spec.who === "jetty" ? 2.3 : 1.9;
    if (this.air >= 0) {
      this.air += dt;
      this.end.copy(this.airFrom).addScaledVector(this.airVel, this.air); this.end.y -= 0.5 * G * this.air * this.air;
      this.fish.dir.copy(this.airVel).addScaledVector(v(0, -G, 0), this.air).normalize();
      this.fish.swing = 0.42; this.fish.phase += dt * 30; this.fish.curl = 0.5 * Math.sin(this.air * 11);
      if (this.air > 0.1 && this.end.y < WATER - 0.05) { this.air = -1; this.fish.curl = 0; this.splash(this.end.x, this.end.z, 1, true); this.sway = this.hx = this.bearingOf(this.end); this.far = this.flat(this.end); }
      return;
    }
    // Towards one side, then the other, in shorter and shorter runs.
    if (Math.abs(this.hx - this.swayTo) < 0.06 || this.rand() < dt * 0.25) this.swayTo = clamp(this.bearing + this.range(-1, 1) * mix(0.50, 0.22, done) * (this.hx > this.bearing ? -1 : 1) * 1.1, -0.8, 0.8);
    const rate = clamp(this.swayTo - this.hx, -1, 1) * 1.1 + Math.sign(this.swayTo - this.hx) * 0.10;
    this.sway += (rate - this.sway) * Math.min(1, dt * 4);
    this.hx += clamp(this.sway, -0.55, 0.55) * dt;
    const start = Math.max(near + 0.5, Math.hypot(...this.spec.cast) * 0.5 + 2), goal = mix(start, near, ease(done)) + 0.45 * Math.sin(this.t * 1.7);
    this.far += clamp(goal - this.far, -1.9, 1.1) * dt;
    // It comes up fast before it leaves the water.
    const up = this.phase === "fight" && this.jumps.length > 0 && this.t > this.jumps[0]! - 0.5;
    const deep = up ? WATER + 0.02 : WATER - mix(0.55, 0.20, done) - 0.20 * Math.sin(this.t * 1.15);
    const p = this.world(v(Math.sin(this.hx) * this.far, 0, Math.cos(this.hx) * this.far + this.pose.hips.z)).setY(deep), before = v().copy(this.end);
    this.end.lerp(p, Math.min(1, dt * 7));
    const way = v().copy(this.end).sub(before);
    if (way.lengthSq() > 1e-9) this.swim(dt, way, 0.26, 15);
    if ((this.ringAt -= dt) < 0) { this.splash(this.end.x, this.end.z, 0.22 + 0.25 * this.rand(), true); this.ringAt = this.range(0.25, 0.7); }
    if (this.phase === "fight" && this.jumps.length && this.t > this.jumps[0]! && this.end.y > WATER - 0.12) {
      this.jumps.shift(); this.air = 0;
      const h = this.range(0.45, 0.85), side = Math.sign(this.sway || 1);
      this.airFrom.copy(this.end);
      this.airVel.set(side * this.range(0.7, 1.3), 0, this.range(-0.2, 0.5)).transformDirection(this.frame).multiplyScalar(this.range(0.8, 1.4)); this.airVel.y = Math.sqrt(2 * G * h);
      this.splash(this.airFrom.x, this.airFrom.z, 0.95, true);
    }
  }
  private bearingOf(p: Vector3) { const q = this.local(v().copy(p)); return Math.atan2(q.x, q.z - this.pose.hips.z); }
  private swim(dt: number, way: Vector3, swing: number, beat: number) {
    this.fish.dir.lerp(way.normalize(), Math.min(1, dt * 6)).normalize(); this.fish.top.lerp(v(0, 1, 0), Math.min(1, dt * 8));
    this.fish.swing = mix(this.fish.swing, swing, Math.min(1, dt * 6)); this.fish.phase += dt * beat; this.fish.curl *= 1 - Math.min(1, dt * 6);
  }
  /** Off it goes, down and away; true once it is gone from sight. */
  private swimOff(dt: number, way: Vector3): boolean {
    const d = v().copy(way).setY(0).normalize().setY(-0.42);
    this.end.addScaledVector(d, dt * 1.6); this.swim(dt, d, 0.28, 16);
    if (this.end.y < WATER - 0.55) { this.fish.shown = Math.max(0, this.fish.shown - dt * 3); }
    return this.fish.shown <= 0;
  }
  private lieInNet(dt: number, hoop: Vector3) {
    // Across the bag's bottom, curled to it, flapping now and then.
    const across = v().copy(this.net.face).cross(this.net.up).transformDirection(this.frame), down = v().copy(this.net.face).transformDirection(this.frame);
    const flap = Math.max(0, Math.sin(this.clock * 2.1)) ** 3;
    const at = v().copy(hoop).addScaledVector(down, -0.24).addScaledVector(across, this.size * 0.42);
    this.end.lerp(at, Math.min(1, dt * 14));
    this.fish.dir.lerp(v().copy(across).addScaledVector(down, 0.25), Math.min(1, dt * 9)).normalize(); this.fish.top.lerp(v().copy(this.net.up).transformDirection(this.frame).addScaledVector(down, 0.4).normalize(), Math.min(1, dt * 9));
    this.fish.curl = mix(this.fish.curl, 0.30, Math.min(1, dt * 6)); this.fish.swing = 0.03 + 0.25 * flap; this.fish.phase += dt * 22;
  }

  /** What the left hand holds in `mode`, in the standing frame: a place, an axis and how closed it is. */
  private grip(mode: Left, at: Vector3, axis: Vector3): number {
    const r = this.rod, s = this.figure.at, chest = v(0, 0, 1).applyQuaternion(this.figure.turn.chest).setY(0).normalize(), left = v(chest.z, 0, -chest.x);
    switch (mode) {
      case "crank": r.knob(at, axis); axis.negate(); axis.addScaledVector(r.dir, 0.35).normalize(); return 1;
      case "fore": r.on(FORE, at); axis.copy(r.dir); return 0.95;
      case "knee": at.copy(s.shin_L).lerp(s.thigh_L, 0.30).add(v(0.0, 0.105, 0.02)); axis.set(-0.95, 0, 0.3); return 0.12;
      case "hat": at.copy(s.head).add(v(0.085, 0.13, 0.135).applyQuaternion(this.figure.turn.head)); axis.set(-0.7, 0.5, 0.35).applyQuaternion(this.figure.turn.head); return 0.45;
      case "line": at.copy(s.spine).addScaledVector(chest, 0.35).addScaledVector(left, 0.05).add(v(0, -0.02, 0)); axis.set(-0.6, 0.75, 0.2); return 0.9;
      // The mouth is pinched under the fist, so the body hangs clear of the fingers.
      case "fish": { const e = this.local(v().copy(this.end)); at.copy(e).add(v(0, 0.022, 0)); axis.copy(left).multiplyScalar(-1).addScaledVector(chest, 0.5).normalize(); return 0.85; }
      case "show": at.copy(s.upper_L).addScaledVector(chest, 0.40).addScaledVector(left, 0.05).add(v(0, -0.06 + 0.012 * Math.sin(this.clock * 2.2), 0)); axis.copy(left).multiplyScalar(-1).addScaledVector(chest, 0.35).normalize(); return 1;
      case "over": at.set(...this.spec.bucket!).add(v(-0.02, this.size + 0.14, 0)); axis.set(-0.75, 0, 0.65); return 1;
      case "into": at.set(...this.spec.bucket!).add(v(-0.02, 0.055, 0)); axis.set(-0.75, 0, 0.65); return 1;
      case "low": at.copy(s.spine).addScaledVector(chest, 0.51).addScaledVector(left, 0.12).add(v(0, -0.06, 0)); axis.copy(left).negate(); return 1;
      case "belt": this.belt(at, axis); return 1;
      case "net": case "netDown": at.set(0.20, this.spec.water + 0.34, 0.45); axis.set(-0.05, -0.78, 0.62).normalize(); return 1;
      case "netUp": at.set(0.17, this.spec.water + 0.62, 0.40); axis.set(0.05, 0.10, 1).normalize(); return 1;
    }
  }
  private readonly grasp = new Vector3(); private readonly palm = new Vector3();
  private readonly a0 = new Vector3(); private readonly a1 = new Vector3(); private readonly x0 = new Vector3(); private readonly x1 = new Vector3();

  /** Springs on, then the body, the rod in its right hand, and the left where it is wanted. */
  private body(dt: number) {
    const { pose, spec, figure, rod } = this;
    for (const s of [this.up, this.pitch, this.yaw, ...this.hold, this.bend, this.twist, this.side, this.load, this.whip, ...this.looks]) s.step(dt);
    this.phase !== "throw" && (this.whip.goal = 0);
    const breath = Math.sin(this.clock * 1.5) * 0.008, up = clamp(this.up.x, 0, 1);
    const sit = spec.seat, stand = spec.stand;
    if (sit && stand) {
      // Up from the chair: first the weight comes forward over the feet, then the hips rise.
      const f = ease(up * 1.25), h = ease((up - 0.12) / 0.88);
      pose.hips.set(mix(sit[0], stand[0], f), mix(sit[1], stand[1], h), mix(sit[2], stand[2], f));
    } else pose.hips.set(...(sit ?? stand)!);
    const sway = sit && !stand ? 0 : 0.012;
    pose.hips.x += sway * Math.sin(this.clock * 0.41); pose.hips.z += sway * 0.6 * Math.sin(this.clock * 0.53 + 1);
    const rising = Math.sin(Math.PI * up) * (sit && stand ? 1 : 0);
    pose.tilt = mix(sit ? 0.10 : 0, 0, up) - rising * 0.25; pose.yaw = this.twist.x * 0.25;
    pose.bend = this.bend.x + breath + rising * 0.38; pose.twist = this.twist.x * 0.75; pose.side = this.side.x;
    // What is looked at may pass close by the face: the head follows no faster than a head turns.
    const way = v(this.looks[0]!.x, this.looks[1]!.x, this.looks[2]!.x).sub(figure.at.head).normalize(), apart = this.gaze.angleTo(way), most = dt * 4;
    if (apart > most && dt > 0) this.gaze.lerp(way, most / apart).normalize(); else this.gaze.copy(way);
    pose.look.copy(figure.at.head).addScaledVector(this.gaze, 6);
    for (const n of ["L", "R"] as const) pose.feet[n].at.set(...spec.feet[n]);
    // The right hand, from the middle of the shoulders in the way the body faces.
    const turn = this.twist.x * 0.6, c = Math.cos(turn), s = Math.sin(turn);
    const mid = v().copy(figure.at.upper_L).add(figure.at.upper_R).multiplyScalar(0.5);
    if (dt === 0 || mid.y === 0) mid.copy(pose.hips).y += figure.chestUp;
    const hx = this.hold[0]!.x, hz = this.hold[2]!.x, hand = this.grasp.set(mid.x + hx * c + hz * s, mid.y + this.hold[1]!.x + breath, mid.z - hx * s + hz * c);
    const p = this.pitch.x, y = this.yaw.x;
    rod.dir.set(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p));
    rod.up.set(-Math.sin(y) * Math.sin(p), Math.cos(p), -Math.cos(y) * Math.sin(p));
    rod.crank -= this.spin * dt; rod.load = clamp(this.load.x, 0, 0.95); rod.whip = this.whip.x;
    // The pull on the tip, a moment late: the tip moves the line and the line the tip, and without that they shake.
    const pull = this.local(v().copy(this.wet && this.fish.shown === 0 ? this.float : this.end)).sub(rod.tip), far = pull.length();
    if (far > 0.01) rod.pull.lerp(pull.multiplyScalar(1 / far), 1 - Math.exp(-dt * 9));
    this.arms(hand);
    // A reel the left hand cannot quite reach is brought to it, as anyone would.
    const k = this.left === "crank" || this.left === "fore" ? ease(this.moved) : 0;
    for (let i = 0; i < 3 && k > 0 && figure.short.L > 0.002; i++) this.arms(hand.addScaledVector(v().copy(figure.at.upper_L).sub(pose.hands.L.at).normalize(), figure.short.L * 1.15 * k));
    figure.held("L", this.leftAt);
    this.tip.copy(rod.tip).applyMatrix4(this.frame);
    this.holdNet();
  }
  /** Both arms, and the rod with them, for the right hand at `want`. */
  private arms(want: Vector3) {
    const { pose, figure, rod } = this, hand = this.palm.copy(want);
    pose.hands.R.at.copy(hand); pose.hands.R.axis.copy(rod.dir); pose.hands.R.curl = 0.95;
    figure.solve(pose);
    // The rod is where the hand really is.
    figure.held("R", hand); rod.butt.copy(hand).addScaledVector(rod.dir, -GRIP);
    rod.place();
    // The left: from what it held to what it takes, in a small arc.
    const k = ease(this.moved), a = this.halted ? (this.a0.copy(this.haltAt), this.x0.copy(this.haltAxis), this.haltCurl) : this.grip(this.was, this.a0, this.x0), b = this.grip(this.left, this.a1, this.x1), L = pose.hands.L;
    L.at.lerpVectors(this.a0, this.a1, k); if (!this.halted) L.at.z += Math.sin(Math.PI * k) * 0.05;
    L.axis.copy(this.x0).lerp(this.x1, k); if (L.axis.lengthSq() < 0.05) L.axis.add(v(0, 0.3, 0.3)); L.axis.normalize();
    L.curl = mix(a, b, k) * (1 - 0.55 * Math.sin(Math.PI * k));
    this.reachAt.copy(L.at); this.leftAxis.copy(L.axis); this.leftCurl = L.curl;
    figure.solve(pose);
  }
  /** Where the net sits when it is not in use: its grip in the belt behind the left hip, its hoop up the back. */
  private belt(at: Vector3, up: Vector3) {
    const f = this.figure, q = f.turn.pelvis;
    at.set(0.17, 0.06, -0.175).applyQuaternion(q).add(f.at.pelvis); up.set(-0.20, 1, -0.10).applyQuaternion(q).normalize();
  }
  /** The net: in the belt, or in the left hand. */
  private holdNet() {
    if (this.spec.who !== "wader") return;
    const { net } = this, at = v(), up = v();
    this.belt(at, up);
    net.near += (net.held - net.near) * 0.25;
    net.at.copy(at).lerp(this.leftAt, net.near); net.up.copy(up).lerp(this.leftAxis, net.near).normalize();
    // Its mouth faces the back in the belt and up in use: it turns half about in the hand on the way.
    const half = Math.PI * ease(net.held === 0 ? 0 : this.left === "belt" ? 1 - this.moved : this.was === "belt" ? this.moved : 1);
    const across = v(1, 0, 0); across.addScaledVector(net.up, -across.dot(net.up)).normalize();
    net.face.crossVectors(across, net.up).multiplyScalar(Math.cos(half)).addScaledVector(across, Math.sin(half));
  }

  /** What hangs, flies or floats at the end of the line. */
  private water(dt: number) {
    const { end, vel, tip, float } = this;
    const hanging = !this.wet && this.phase !== "fly" && this.pinned < 1 && !(this.phase === "letgo" || this.phase === "bucket" && this.t >= 100);
    if (this.phase === "strike" || this.phase === "fight" || this.phase === "net" || this.phase === "letgo" && this.spec.who === "wader") this.wet = false;
    const swims = this.phase === "strike" || this.phase === "fight" || this.phase === "net" || this.phase === "letgo" && this.pinned <= 0;
    if (hanging && !swims) {
      // A weight on a string from the rod's tip.
      const was = v().copy(end);
      vel.y -= G * dt; vel.multiplyScalar(1 - (this.phase === "land" ? 2.2 : 0.9) * dt);
      end.addScaledVector(vel, dt);
      const d = v().copy(end).sub(tip), far = d.length();
      if (far > this.hang) end.copy(tip).addScaledVector(d, this.hang / far);
      if (this.phase === "land") {
        // Kept off at arm's length: it never swings into who is catching it.
        const q = this.local(v().copy(end)), least = this.figure.at.upper_L.z + 0.30;
        if (q.z < least) end.copy(this.world(q.setZ(q.z + (least - q.z) * Math.min(1, dt * 20))));
      }
      vel.copy(end).sub(was).multiplyScalar(1 / dt);
      const most = this.phase === "land" ? 3.2 : 14; if (vel.length() > most) vel.setLength(most);
    }
    if (this.pinned > 0) {
      const held = this.world(v().copy(this.leftAt)); held.y -= 0.022;
      // Drawn in to the hand, no faster than a hand can.
      const gap = v().copy(held).sub(end), far = gap.length(), go = this.pinned >= 1 && far < 0.06 ? far : Math.min(far, dt * 3.2);
      if (far > 1e-6) end.addScaledVector(gap, go / far);
      vel.set(0, 0, 0);
    }
    if (this.fish.shown > 0) {
      const f = this.fish;
      if (this.phase === "land" || this.phase === "show" || this.phase === "bucket" || this.phase === "letgo" && this.pinned > 0) {
        // Head up on the line, its tail beating in bursts.
        const up = this.pinned > 0 ? v(0, 1, 0) : v().copy(tip).sub(end).normalize(), burst = Math.max(0, Math.sin(this.clock * 2.7) + 0.35 * Math.sin(this.clock * 7.1));
        f.dir.lerp(up, Math.min(1, dt * 9)).normalize();
        f.top.lerp(v(-0.75, 0, 0.65).transformDirection(this.frame), Math.min(1, dt * 6));
        f.swing = mix(f.swing, this.phase === "bucket" ? 0.05 : 0.04 + 0.20 * burst, Math.min(1, dt * 8)); f.phase += dt * 21; f.curl = mix(f.curl, 0.06 * Math.sin(this.clock * 1.9), Math.min(1, dt * 5));
      }
      f.nose.copy(end);
    }
    // The float: on the water it bobs and stands up; on a hanging or tight line it sits half a metre above the end.
    if (this.wet) {
      this.dip += (0 - this.dip) * Math.min(1, dt * 6);
      if (this.phase !== "retrieve") this.floatUp.lerp(v(0.05 * Math.sin(this.clock * 1.1), 1, 0.05 * Math.sin(this.clock * 0.9 + 2)), Math.min(1, dt * 3.5)).normalize();
      float.y = WATER + 0.012 * Math.sin(this.clock * 1.7) + this.dip - 0.42 * ease(this.sunk);
      if (this.phase === "wait" || this.phase === "settle" || this.phase === "bite") end.lerp(v(float.x, WATER - 0.85, float.z), Math.min(1, dt * 0.9));
    } else {
      const d = v().copy(tip).sub(end), far = d.length();
      float.copy(end).addScaledVector(d, Math.min(LEADER, far * 0.6) / Math.max(far, 1e-4));
      this.floatUp.lerp(d.normalize(), Math.min(1, dt * 14)).normalize();
      if (this.phase !== "fly") this.out = swims && this.phase !== "net" && this.air < 0 ? float.distanceTo(tip) : Math.max(float.distanceTo(tip), Math.min(this.hang - LEADER, 99));
    }
    // The line's belly: a sag when slack, a bow left behind in the air while it flies.
    const apart = tip.distanceTo(float), slack = Math.sqrt(Math.max(0, (this.out - apart) * apart * 0.375));
    const want = this.phase === "fly" ? v(0, 0.35 + 0.4 * Math.sin(Math.PI * clamp(this.t / this.flight)), 0) : v(0, -Math.min(slack, 0.75), 0);
    this.belly.lerp(want, Math.min(1, dt * (this.phase === "fight" || this.phase === "strike" ? 14 : 5)));
  }
}
