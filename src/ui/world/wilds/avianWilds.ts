// The wilds' birds in the world: where Wilds.tsx's animals put a duck, a group of mallards
// (duck.ts) lives on the lake round it; where they put a bird, a flock of woodland birds
// (woodbird.ts) lives in the trees and on the ground round it. Each model (models/duck.glb,
// models/woodbirds.glb) loads when Wilds.tsx first wants it; until it is ready the low-poly
// stand-in draws its anchors, so no frame lacks them. Each model is one InstancedMesh per level of detail
// (avianFlock.ts): four draw calls for every duck and every small bird.
import type { Group } from "three";
import type { Rect } from "../building.ts";
import type { Animal } from "./animals.ts";
import { away, ground, walkingHeight, WATER, type Chunk } from "./land.ts";
import { Flock, loadFlock } from "./avianFlock.ts";
import { OnDemand } from "./herd.ts";
import { airborne, duckGroup, stepDucks, type Duck, type Lake } from "./duck.ts";
import { flying, stepWoodFlock, woodFlock, type Crown, type WoodFlock, type Woods } from "./woodbird.ts";

/** Nearer than this (m) a duck or small bird draws the near model; further, the far one. */
export const DUCK_NEAR = 20, WOODBIRD_NEAR = 14;
/** Room for every bird of the wilds' animal anchors (MAX_ANIMALS, up to 4 ducks or 6 small birds each). */
export const MAX_DUCKS = 48, MAX_WOODBIRDS = 72;

export interface Threat { x: number; y: number; z: number }

/** The lake as a duck sees it: water deep enough to swim, away from the office. */
export function lakeOf(office: Rect): Lake {
  return { level: WATER, water: (x, z) => ground(x, z, office) < WATER - 0.08 && away(office, x, z) > 6, ground: (x, z) => ground(x, z, office) };
}

/** The woods as a small bird sees them: open dry ground, and the trees of the loaded chunks (shapes.tsx's scenery). */
export function woodsOf(office: Rect, chunks: () => Iterable<Chunk>): Woods {
  return {
    // The surface over water (lakes and the beach sea), never the bed beneath it.
    ground: (x, z) => walkingHeight(x, z, office),
    open: (x, z) => { const h = ground(x, z, office); return h > WATER + 0.15 && away(office, x, z) > 6; },
    trees: (x, z, r) => {
      const out: Crown[] = [];
      for (const c of chunks()) for (const p of c.places) {
        if ((p.kind !== "oak" && p.kind !== "pine") || Math.hypot(p.x - x, p.z - z) > r) continue;
        // An oak's crown: the blob at 4 m (radii 2.1, 1.9, 2); a pine's three seven-sided cone tiers
        // (turned by the place's yaw), rims at 1.4, 2.45, 3.5 m, the corners 1.7, 1.35, 1 m out.
        out.push(p.kind === "oak"
          ? { x: p.x, y: p.y + 4 * p.size, z: p.z, r: 2.05 * p.size, h: 1.9 * p.size }
          : { x: p.x, y: p.y + 1.4 * p.size, z: p.z, r: 1.7 * p.size, h: 0, tiers: 3, step: 0.35 * p.size, rise: 1.05 * p.size, sides: 7, yaw: p.yaw });
      }
      return out;
    },
  };
}

export class Aviary {
  readonly ducks = new Map<string, Duck[]>();
  readonly flocks = new Map<string, WoodFlock>();
  private readonly models: { duck: OnDemand<Flock>; bird: OnDemand<Flock> };
  private readonly lake: Lake;
  private readonly woods: Woods;
  /** `ready` prepares a loaded model's meshes for drawing (herd.ts, warm); `onReady` hears of each one in. */
  constructor(root: Group, office: Rect, chunks: () => Iterable<Chunk>, ready: (flock: Flock) => Promise<Flock>, onReady: () => void) {
    this.lake = lakeOf(office);
    this.woods = woodsOf(office, chunks);
    this.models = {
      duck: new OnDemand("the duck model", async () => ready(new Flock(await loadFlock("duck", new URL("../models/duck.glb", import.meta.url).href), MAX_DUCKS, root)), onReady),
      bird: new OnDemand("the woodbird model", async () => ready(new Flock(await loadFlock("woodbird", new URL("../models/woodbirds.glb", import.meta.url).href), MAX_WOODBIRDS, root)), onReady),
    };
  }
  get duckFlock(): Flock | null { return this.models.duck.value; }
  get woodFlock(): Flock | null { return this.models.bird.value; }
  /** A kind's birds may be seen now (herd.ts, OnDemand). */
  want(kind: "duck" | "bird", now: number): void { this.models[kind].want(now); }
  /** The GPU's memory was lost (herd.ts, OnDemand.reload). */
  reload(): void { this.models.duck.reload(); this.models.bird.reload(); }
  /** Lets go of what nobody has been able to see for a while. */
  rest(now: number): void { this.models.duck.rest(now); this.models.bird.rest(now); }
  /** Whether the model drawing an anchor kind is ready (until then its stand-in draws). */
  ready(kind: Animal["kind"]): boolean { return kind === "duck" ? !!this.duckFlock : kind === "bird" ? !!this.woodFlock : false; }
  /** Keeps a group or flock for each duck and bird anchor, and lets go of those that left. */
  sync(animals: readonly Animal[]): void {
    const live = new Set<string>();
    for (const a of animals) {
      if (a.kind === "duck") {
        live.add(a.id);
        if (!this.ducks.has(a.id)) this.ducks.set(a.id, duckGroup(a.id, a.homeX, a.homeZ, this.lake));
      } else if (a.kind === "bird") {
        live.add(a.id);
        if (this.flocks.has(a.id)) continue;
        const f = woodFlock(a.id, a.homeX, a.homeZ, this.woods);
        // A home with no tree and no open ground near (over a lake): no flock.
        if (f.site.kind === "tree" || this.woods.open(f.site.x, f.site.z)) this.flocks.set(a.id, f);
      }
    }
    for (const id of this.ducks.keys()) if (!live.has(id)) this.ducks.delete(id);
    for (const id of this.flocks.keys()) if (!live.has(id)) this.flocks.delete(id);
  }
  /** Any bird in the air (stepped every frame then, so wingbeats never strobe at the still rate). */
  busy(): boolean {
    for (const g of this.ducks.values()) if (g.some(airborne)) return true;
    for (const f of this.flocks.values()) if (flying(f)) return true;
    return false;
  }
  /** Test-only (the wilds' opt-in instrumentation): the threat in place of the eye ("calm": none), for close-ups and a staged flush. */
  threat: Threat | "calm" | null = null;
  step(threat: Threat, dt: number): void {
    if (this.threat === "calm") threat = { x: threat.x + 1e4, y: threat.y, z: threat.z + 1e4 };
    else if (this.threat) threat = this.threat;
    for (const g of this.ducks.values()) stepDucks(g, threat, dt, this.lake);
    for (const f of this.flocks.values()) stepWoodFlock(f, threat, dt, this.woods);
  }
  /** Writes every bird's instance, the near model within DUCK_NEAR / WOODBIRD_NEAR of the eye. */
  draw(eye: Threat): void {
    const near = (b: { x: number; y: number; z: number }, d: number) => (Math.hypot(b.x - eye.x, b.y - eye.y, b.z - eye.z) < d ? 0 : 1);
    if (this.duckFlock) {
      const f = this.duckFlock;
      f.begin();
      for (const g of this.ducks.values()) for (const b of g) f.add(near(b, DUCK_NEAR), b.x, b.y, b.z, b.yaw, b.pitch, b.roll, b.scale, b.clip, b.t, b.from, b.fromT, b.fade, 0, b.female);
      f.end();
    }
    if (this.woodFlock) {
      const f = this.woodFlock;
      f.begin();
      for (const fl of this.flocks.values()) for (const b of fl.birds) f.add(near(b, WOODBIRD_NEAR), b.x, b.y, b.z, b.yaw, b.pitch, b.roll, b.scale, b.clip, b.t, b.from, b.fromT, b.fade, b.variant, b.female);
      f.end();
    }
  }
  /** Instanced meshes drawn (for the wilds' instrumentation). */
  meshes(): number { return (this.duckFlock?.meshes.length ?? 0) + (this.woodFlock?.meshes.length ?? 0); }
  dispose(): void {
    this.models.duck.dispose(); this.models.bird.dispose();
  }
}
