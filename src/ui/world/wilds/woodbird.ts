// The woods' small birds: flocks of chaffinches, great tits or blackbirds, step by step. Pure and
// deterministic: no React, no three, no clock; the ground and the trees are passed in, so tests can
// use any wood.
//
// A flock keeps to a site near its home: a tree's crown (each bird on its own twig round the top)
// or a patch of open ground (hopping and pecking). After a while it moves on to another site, the
// birds leaving one after another; when something comes near (the founder walking, or the eagle
// flying in), it flushes, all at once, to a site well away. Flight is each species' own: finches
// and tits bound (a burst of wingbeats, then wings shut, rising and dipping), blackbirds flap and
// glide. A flier turns at a bounded rate and banks into its turns, arcs up over the trip, and
// brakes with its wings spread to land.
import type { WoodClip } from "./avianGait.ts";
import { advance, bearing, ease, hashId, setClip, steer, type Flier } from "./avianMotion.ts";

export type Species = "chaffinch" | "great_tit" | "blackbird";
/** The model's variants, in order (models/woodbirds.glb's `_variant`). */
export const SPECIES: readonly Species[] = ["chaffinch", "great_tit", "blackbird"];
/** Per species: size (instance scale of the model, built at a chaffinch's), flight speed (m/s),
 * flock size (fewest, most), the share of sites on the ground, how it flies (seconds flapping, then
 * bounding or gliding; the dip and rise of each cycle, m), how far a ground hop goes (m), and
 * whether the females differ (a female plumage on the atlas's right half). */
export const WOODBIRD: Readonly<Record<Species, { scale: number; speed: number; flock: [number, number]; ground: number; flap: number; rest: number; dip: number; hop: number; restClip: WoodClip }>> = {
  chaffinch: { scale: 1, speed: 7, flock: [3, 6], ground: 0.45, flap: 0.3, rest: 0.22, dip: 0.14, hop: 0.09, restClip: "bound" },
  great_tit: { scale: 0.92, speed: 6, flock: [2, 5], ground: 0.25, flap: 0.26, rest: 0.2, dip: 0.12, hop: 0.08, restClip: "bound" },
  blackbird: { scale: 1.65, speed: 7.5, flock: [1, 2], ground: 0.7, flap: 0.55, rest: 0.45, dip: 0.05, hop: 0.22, restClip: "glide" },
};

/**
 * The small birds are drawn this many times life size (as the rabbits are, animals.ts RABBIT_SIZE):
 * a 15 cm chaffinch reads as a dot from the chase camera. Proportions stay the model's; hops scale.
 */
export const WOODBIRD_SIZE = 2.2;

/** Flushed nearer than this (m, from the threat to the nearest bird, in 3D). */
export const WB_FLUSH = 5.5;
/** A flushed flock's new site is at least this far from the threat (m). */
export const WB_SAFE = 14;
/** Turn rate in flight (rad/s), and on the final approach; banking per turn rate and its limit. */
export const WB_TURN = 3.2, WB_LAND_TURN = 7, WB_BANK = 0.16, WB_BANK_MAX = 0.75;
/** Climb or descent at most (m/s); how high a trip arcs over its higher end (m). */
export const WB_CLIMB = 3.5, WB_ARC = 1.6;
/** A flight longer than this (s) homes straight in. */
export const WB_HOME = 8;
/** A site is kept between these many seconds before the flock moves on. */
export const WB_DWELL: [number, number] = [14, 34];
/** How fast a bird on a branch tip shuffles round (rad/s). */
export const WB_PERCH_TURN = 3;
/** How far from home a flock's sites may be (m). */
export const WB_RANGE = 26;

/**
 * A tree a bird can perch in. A broadleaf's crown: centre (x, y, z), radii `r` across and `h` up;
 * birds sit on its upper surface. A conifer (`tiers`): cone tiers whose rims (the branch tips) are
 * where birds sit, tier i's rim `r - i * step` out at `y + i * rise` (y the lowest rim's height).
 * A low-poly cone of `sides` turned by `yaw` reaches its rim only at its corners (between them the
 * rim is nearer the trunk, and above it the cone's slope), so birds sit on the corners, facing out:
 * anywhere else on the rim the tier's eave hides a bird from above and its slope cuts through it.
 */
export interface Crown { x: number; y: number; z: number; r: number; h: number; tiers?: number; step?: number; rise?: number; sides?: number; yaw?: number }
export interface Woods {
  /** The ground's height, or the water's surface over water: the lowest a bird may be. */
  ground(x: number, z: number): number;
  /** Whether a bird may come down on the ground at (x, z): dry and open. */
  open(x: number, z: number): boolean;
  /** Tree crowns within `r` of (x, z) (centre and radius). */
  trees(x: number, z: number, r: number): Crown[];
}
export interface Threat { x: number; y: number; z: number }

export type Site = { kind: "tree" | "ground"; x: number; y: number; z: number; r: number; tree?: Crown };
export type WoodState = "perch" | "forage" | "wait" | "fly";
export interface Woodbird extends Flier {
  state: WoodState;
  /** Where it is going (its own twig or patch of the site). */
  tx: number; ty: number; tz: number;
  /** Where its trip began, and the trip's length (for the arc). */
  sx: number; sy: number; sz: number; trip: number;
  age: number; speed: number; vy: number;
  /** Ground: seconds to the next hop and hops left in the run; perch: to the next turn. */
  next: number; hops: number;
  /** Perched on a conifer's branch tip: the heading it shuffles round to (out from the trunk). */
  face: number;
  /** The flight's own clock (for flapping, then bounding or gliding). */
  beat: number;
  n: number;
}
export interface WoodFlock {
  id: string; species: Species; variant: number;
  homeX: number; homeZ: number;
  site: Site; dwell: number; age: number; moves: number;
  birds: Woodbird[];
}

/** A flock round a home, from the home's id alone, settled at its first site. */
export function woodFlock(id: string, homeX: number, homeZ: number, woods: Woods): WoodFlock {
  const k = hashId(id, 1);
  const species: Species = k < 0.45 ? "chaffinch" : k < 0.8 ? "great_tit" : "blackbird";
  const s = WOODBIRD[species];
  const n = s.flock[0] + Math.floor(hashId(id, 2) * (s.flock[1] - s.flock[0] + 1));
  const f: WoodFlock = { id, species, variant: SPECIES.indexOf(species), homeX, homeZ, site: { kind: "ground", x: homeX, y: woods.ground(homeX, homeZ), z: homeZ, r: 2 }, dwell: 0, age: 0, moves: 0, birds: [] };
  f.site = chooseSite(f, woods, null);
  f.dwell = dwellOf(f);
  f.age = hashId(id, 3) * f.dwell * 0.8;
  for (let i = 0; i < n; i++) {
    const bid = `${id}/${i}`;
    const female = species !== "great_tit" ? hashId(bid, 4) < 0.45 : hashId(bid, 4) < 0.5;
    const b: Woodbird = {
      id: bid, x: 0, y: 0, z: 0, yaw: hashId(bid, 5) * Math.PI * 2, pitch: 0, roll: 0,
      clip: "perch", t: hashId(bid, 6), from: "perch", fromT: 0, fade: 0,
      female, variant: f.variant, scale: WOODBIRD_SIZE * s.scale * (0.95 + 0.1 * hashId(bid, 7)),
      state: "perch", tx: 0, ty: 0, tz: 0, sx: 0, sy: 0, sz: 0, trip: 0, age: 0, speed: 0, vy: 0, next: 1 + hashId(bid, 8) * 3, hops: 0, beat: 0, n: i, face: 0,
    };
    spot(f, b, woods);
    b.x = b.tx; b.y = b.ty; b.z = b.tz;
    land(f, b);
    b.yaw = b.face;
    f.birds.push(b);
  }
  return f;
}

const dwellOf = (f: WoodFlock) => WB_DWELL[0] + hashId(f.id, 50 + f.moves) * (WB_DWELL[1] - WB_DWELL[0]);

/**
 * The flock's next site: a tree crown or a patch of open ground near home, not where it is now;
 * when fleeing `threat`, at least WB_SAFE from it and on the far side if it can be.
 */
export function chooseSite(f: WoodFlock, woods: Woods, threat: Threat | null): Site {
  const s = WOODBIRD[f.species];
  const wantGround = hashId(f.id, 100 + f.moves) < s.ground;
  const ok = (x: number, z: number) => (!threat || Math.hypot(x - threat.x, z - threat.z) >= WB_SAFE) && Math.hypot(x - f.site.x, z - f.site.z) > 4;
  const trees = woods.trees(f.homeX, f.homeZ, WB_RANGE).filter((t) => ok(t.x, t.z));
  const pickTree = (): Site | null => {
    if (!trees.length) return null;
    // Fleeing: the furthest from the threat of a few; otherwise any.
    const pool = threat ? [...trees].sort((a, b) => Math.hypot(b.x - threat.x, b.z - threat.z) - Math.hypot(a.x - threat.x, a.z - threat.z)).slice(0, 4) : trees;
    const t = pool[Math.floor(hashId(f.id, 200 + f.moves) * pool.length)]!;
    return { kind: "tree", x: t.x, y: t.y, z: t.z, r: t.r, tree: t };
  };
  const pickGround = (): Site | null => {
    const away = threat ? bearing(threat.x, threat.z, f.homeX, f.homeZ) : hashId(f.id, 300 + f.moves) * Math.PI * 2;
    for (let k = 0; k < 12; k++) {
      const a = away + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.5 + (hashId(f.id, 310 + f.moves * 13 + k) - 0.5) * 0.4;
      const r = 4 + hashId(f.id, 330 + f.moves * 13 + k) * (WB_RANGE - 6);
      const x = (threat ? threat.x + Math.sin(a) * (WB_SAFE + 2 + r * 0.3) : f.homeX + Math.sin(a) * r);
      const z = (threat ? threat.z + Math.cos(a) * (WB_SAFE + 2 + r * 0.3) : f.homeZ + Math.cos(a) * r);
      if (Math.hypot(x - f.homeX, z - f.homeZ) > WB_RANGE + WB_SAFE) continue;
      if (woods.open(x, z) && ok(x, z)) return { kind: "ground", x, y: woods.ground(x, z), z, r: 2.2 };
    }
    return null;
  };
  return (wantGround ? pickGround() ?? pickTree() : pickTree() ?? pickGround()) ?? { ...f.site };
}

/** A bird's own place at the flock's site: a twig round the crown's upper half, or a spot on the ground. */
function spot(f: WoodFlock, b: Woodbird, woods: Woods) {
  const site = f.site, a = hashId(b.id, 400 + f.moves) * Math.PI * 2;
  if (site.kind === "tree" && site.tree) {
    const t = site.tree, k = hashId(b.id, 401 + f.moves);
    if (t.tiers) {
      // On a branch tip at a tier's rim: one of the cone's corners if it has them, each bird of the
      // flock its own (stepping sides + 1 round the tiers x sides corners: 8 of 21 visits all).
      let i = Math.min(t.tiers - 1, Math.floor(k * t.tiers)), at = a;
      if (t.sides) {
        const slots = t.tiers * t.sides, slot = (Math.floor(hashId(f.id, 403 + f.moves) * slots) + b.n * (t.sides + 1)) % slots;
        i = slot % t.tiers;
        at = (t.yaw ?? 0) + Math.floor(slot / t.tiers) * Math.PI * 2 / t.sides;
      }
      const r = t.r - i * (t.step ?? 0);
      b.tx = t.x + Math.sin(at) * r; b.tz = t.z + Math.cos(at) * r; b.ty = t.y + i * (t.rise ?? 0);
    } else {
      // On the crown's upper surface.
      const e = 0.25 + k * 0.95;
      b.tx = t.x + Math.sin(a) * Math.cos(e) * t.r;
      b.tz = t.z + Math.cos(a) * Math.cos(e) * t.r;
      b.ty = t.y + Math.sin(e) * t.h;
    }
  } else {
    const r = Math.sqrt(hashId(b.id, 402 + f.moves)) * site.r;
    let x = site.x + Math.sin(a) * r, z = site.z + Math.cos(a) * r;
    if (!woods.open(x, z)) { x = site.x; z = site.z; }
    b.tx = x; b.tz = z; b.ty = woods.ground(x, z);
  }
}

/** Away from the trunk, for a bird on a conifer's branch tip; null anywhere else. */
function outward(f: WoodFlock, b: Woodbird): number | null {
  const t = f.site.kind === "tree" ? f.site.tree : undefined;
  return t?.tiers ? bearing(t.x, t.z, b.x, b.z) : null;
}

function land(f: WoodFlock, b: Woodbird) {
  b.state = f.site.kind === "tree" ? "perch" : "forage";
  setClip(b, b.state === "perch" ? "perch" : "peck", hashId(b.id, 9 + f.moves));
  b.face = outward(f, b) ?? b.yaw;
  b.pitch = 0; b.roll = 0; b.speed = 0; b.vy = 0; b.age = 0;
  b.next = 0.5 + hashId(b.id, 600 + f.moves) * 2;
  b.hops = 0;
}

/** Moves the flock to a new site; the birds leave one after another (all at once when flushed). */
function relocate(f: WoodFlock, woods: Woods, threat: Threat | null) {
  f.moves++;
  f.site = chooseSite(f, woods, threat);
  f.dwell = dwellOf(f);
  f.age = 0;
  for (const b of f.birds) {
    spot(f, b, woods);
    b.state = "wait";
    b.age = 0;
    b.next = threat ? hashId(b.id, 700 + f.moves) * 0.25 : 0.2 + b.n * 0.35 + hashId(b.id, 700 + f.moves) * 0.8;
  }
}

/** Whether any of the flock is in the air. */
export const flying = (f: WoodFlock) => f.birds.some((b) => b.state === "fly");

/** Steps one flock by `dt` seconds. */
export function stepWoodFlock(f: WoodFlock, threat: Threat, dt: number, woods: Woods): void {
  const step = Math.min(dt, 0.25);
  f.age += step;
  const settled = f.birds.every((b) => b.state === "perch" || b.state === "forage");
  const near = Math.min(...f.birds.map((b) => Math.hypot(b.x - threat.x, b.y - threat.y, b.z - threat.z)));
  // Flushed: only birds that are down can be flushed again (a flock in the air keeps to its trip).
  if (settled && near < WB_FLUSH) relocate(f, woods, threat);
  else if (settled && f.age > f.dwell) relocate(f, woods, null);
  // Never under the ground nor under the water (woods.ground is the surface over water).
  for (const b of f.birds) { stepBird(f, b, step, woods); b.y = Math.max(b.y, woods.ground(b.x, b.z)); }
}

function stepBird(f: WoodFlock, b: Woodbird, dt: number, woods: Woods) {
  const s = WOODBIRD[f.species];
  b.age += dt;
  switch (b.state) {
    case "perch": {
      // Sitting: the head turning (in the clip); now and then a hop round to face another way.
      b.next -= dt;
      if (b.next <= 0) {
        const r = hashId(b.id, 800 + Math.floor(b.age)) - 0.5, out = outward(f, b);
        if (out === null) b.yaw += r * 2.4;
        else b.face = out + r * 1.4;
        b.next = 2.5 + hashId(b.id, 801 + Math.floor(b.age)) * 5;
      }
      // On a conifer's branch tip: shuffled round to face out (its head never into the cone),
      // at most WB_PERCH_TURN.
      if (outward(f, b) !== null) {
        const d = Math.atan2(Math.sin(b.face - b.yaw), Math.cos(b.face - b.yaw));
        b.yaw += Math.max(-WB_PERCH_TURN * dt, Math.min(WB_PERCH_TURN * dt, d));
      }
      advance(b, dt);
      return;
    }
    case "forage": {
      // On the ground: pecking, then a short run of hops; kept to the patch.
      b.next -= dt;
      if (b.clip === "hop") {
        b.x += Math.sin(b.yaw) * s.hop * WOODBIRD_SIZE * dt / 0.3;
        b.z += Math.cos(b.yaw) * s.hop * WOODBIRD_SIZE * dt / 0.3;
        b.y = woods.ground(b.x, b.z);
      }
      if (b.next <= 0) {
        const r = hashId(b.id, 900 + Math.floor(b.age * 10));
        if (b.clip === "hop" && b.hops > 1) { b.hops--; b.next = 0.3; }
        else if (b.clip === "hop") { setClip(b, "peck"); b.next = 1.6 + r * 2.6; }
        else {
          // A new run of hops, turned a little (back towards the patch's middle if it has strayed).
          const home = bearing(b.x, b.z, f.site.x, f.site.z), out = Math.hypot(b.x - f.site.x, b.z - f.site.z) > f.site.r;
          b.yaw = out ? home : b.yaw + (r - 0.5) * 1.6;
          const nx = b.x + Math.sin(b.yaw) * s.hop * WOODBIRD_SIZE * 3, nz = b.z + Math.cos(b.yaw) * s.hop * WOODBIRD_SIZE * 3;
          if (woods.open(nx, nz)) { setClip(b, "hop", 0); b.hops = 1 + Math.floor(r * 3); b.next = 0.3; }
          else { b.yaw = home; b.next = 0.5; }
        }
      }
      advance(b, dt);
      return;
    }
    case "wait": {
      b.next -= dt;
      advance(b, dt);
      if (b.next <= 0) {
        b.state = "fly"; b.age = 0; b.beat = hashId(b.id, 1000 + f.moves) * 0.1;
        b.sx = b.x; b.sy = b.y; b.sz = b.z;
        b.trip = Math.hypot(b.tx - b.x, b.tz - b.z);
        b.speed = s.speed * 0.5;
        b.vy = 1.5;
        setClip(b, "flap");
      }
      return;
    }
    case "fly": {
      const dx = b.tx - b.x, dz = b.tz - b.z, dy = b.ty - b.y;
      const flat = Math.hypot(dx, dz), dist = Math.hypot(flat, dy);
      const final = dist < 2.5 || b.age > WB_HOME;
      // The trip's arc: up over its higher end in the middle, down to the target at the end.
      const done = b.trip > 0.01 ? Math.min(1, 1 - flat / Math.max(b.trip, flat)) : 1;
      const arc = Math.max(b.sy, b.ty) + WB_ARC * Math.min(1, b.trip / 8) * Math.sin(Math.PI * Math.min(1, done * 1.15));
      const targetY = final ? b.ty : Math.max(arc, woods.ground(b.x, b.z) + 1);
      // Bounding or flap-gliding: a burst of beats, then wings shut or spread, rising and dipping.
      b.beat += dt;
      const cycle = s.flap + s.rest, inCycle = b.beat % cycle, flapping = inCycle < s.flap || b.age < 0.4 || final;
      const undulate = final ? 0 : (flapping ? 1 : -1) * s.dip * 2 / (flapping ? s.flap : s.rest);
      b.speed = ease(b.speed, final ? Math.max(1.6, Math.min(s.speed, dist * 1.8)) : s.speed, 3, dt);
      steer(b, bearing(b.x, b.z, b.tx, b.tz), final ? WB_LAND_TURN : WB_TURN, dt, WB_BANK, WB_BANK_MAX);
      b.vy = Math.max(-WB_CLIMB, Math.min(WB_CLIMB, (targetY - b.y) * (final ? 3 : 1.6) + undulate));
      b.pitch = ease(b.pitch, Math.atan2(b.vy, Math.max(1, b.speed)) * 0.6 + (final && dist < 1.2 ? 0.5 : 0), 6, dt);
      if (final && dist < 1.2) {
        // The last of it: straight in, braking with wings spread.
        setClip(b, "glide");
        const k = Math.min(1, b.speed * dt / Math.max(dist, 1e-6));
        b.x += dx * k; b.y += dy * k; b.z += dz * k;
      } else {
        setClip(b, flapping ? "flap" : s.restClip);
        b.x += Math.sin(b.yaw) * b.speed * dt;
        b.z += Math.cos(b.yaw) * b.speed * dt;
        b.y += b.vy * dt;
      }
      advance(b, dt);
      if (Math.hypot(b.tx - b.x, b.ty - b.y, b.tz - b.z) < 0.04) { b.x = b.tx; b.y = b.ty; b.z = b.tz; land(f, b); }
      return;
    }
  }
}
