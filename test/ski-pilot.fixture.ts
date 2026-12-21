// A test pilot for the eagle on skis, as a careful founder would steer: towards a line down the run
// (the middle of the groomed band by default), round the off-piste's obstacles, and off one it
// stands against. Shared by test/offpiste.test.ts and the off-piste browser evidence; it reads only
// the steered state and the fixed obstacles, as the founder reads the screen.
import type { SkiArea } from "../src/ui/world/regions/mountain/ski.ts";
import { EAGLE_R, OBSTACLES } from "../src/ui/world/regions/mountain/offPiste.ts";
import { obstaclesOf } from "../src/ui/world/regions/mountain/obstacles.ts";
import { snowMargin } from "../src/ui/world/regions/mountain/mountain.ts";
import { CLIMB, HERRING, LIMIT, dropAlong, fallLine, runPoint, type Run } from "../src/ui/world/regions/mountain/steer.ts";

/** How far inside the snow's edge plan (x, z) is (snowMargin: 0 at the edge, negative off the snow). */
function edgeMargin(area: SkiArea, x: number, z: number): number {
  return snowMargin(x, z, area.groundAt(x, z), fallLine(area, x, z, FALL).slope);
}
/** Looks this far ahead, and wants this much room beside an obstacle (beyond touching it). */
const AHEAD = 14, ROOM = 0.7, FALL = { yaw: 0, slope: 0 }, POST = { x: 0, z: 0, r: 0 };
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The way home over the snow, as a skier who knows the mountain sees it: a grid of cells CELL metres
 * apart in the world's plan (on the snow and clear of obstacles), each pointing at the next cell on
 * the cheapest way to the bottom of the run (climbing costs, and no steeper than the legs climb).
 * Off the groomed band the pilot follows it, so it never skis into a dead end of snow (the meadow
 * below it on three sides) and back.
 */
interface Route { next: Int32Array; x: Float64Array; z: Float64Array; x0: number; z0: number; nx: number; nz: number }
// (A grid in the world's plan, not the run's frame: far out from the run's centreline, on the inside
// of its bends, the run's frame folds over itself.)
const CELL = 2;
const ROUTES = new WeakMap<SkiArea, Route>();
function routeOf(area: SkiArea): Route {
  let route = ROUTES.get(area);
  if (route) return route;
  // Round everything the run's frame reaches (the run, the off-piste, the snow either side).
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let u = -20; u <= 400; u += 10) for (let s = -110; s <= 120; s += 10) {
    const p = runPoint(area, u, s);
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  const x0 = minX - 10, z0 = minZ - 10, nx = Math.ceil((maxX - minX + 20) / CELL), nz = Math.ceil((maxZ - minZ + 20) / CELL);
  const n = nx * nz, x = new Float64Array(n), z = new Float64Array(n), y = new Float64Array(n), open = new Uint8Array(n), obstacles = obstaclesOf(area);
  for (let ix = 0; ix < nx; ix++) for (let iz = 0; iz < nz; iz++) {
    const i = ix * nz + iz;
    x[i] = x0 + ix * CELL; z[i] = z0 + iz * CELL; y[i] = area.groundAt(x[i]!, z[i]!);
    // (Clear of obstacles by ROOM all round: no way home through a gap too narrow to pass.)
    let clear = obstacles.touching(x[i]!, z[i]!) < 0;
    for (let k = 0; k < 6 && clear; k++) clear = obstacles.touching(x[i]! + Math.sin(k) * ROOM * 1.4, z[i]! + Math.cos(k) * ROOM * 1.4) < 0;
    open[i] = Number(edgeMargin(area, x[i]!, z[i]!) > 0.02 && clear);
  }
  const cost = new Float64Array(n).fill(Infinity), next = new Int32Array(n).fill(-1);
  // A binary heap of cells by cost.
  const heap: number[] = [];
  const push = (i: number) => {
    heap.push(i);
    for (let k = heap.length - 1; k > 0;) { const p = (k - 1) >> 1; if (cost[heap[p]!]! <= cost[heap[k]!]!) break; [heap[p], heap[k]] = [heap[k]!, heap[p]!]; k = p; }
  };
  const pop = () => {
    const top = heap[0]!, last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let k = 0; ;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && cost[heap[l]!]! < cost[heap[m]!]!) m = l; if (r < heap.length && cost[heap[r]!]! < cost[heap[m]!]!) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k]!, heap[m]!]; k = m; }
    }
    return top;
  };
  // Home: the run's bottom, beside the lift's mouth.
  const home = runPoint(area, 299, 10), hx = home.x, hz = home.z;
  for (let i = 0; i < n; i++) if (open[i] && Math.hypot(x[i]! - hx, z[i]! - hz) < 7) { cost[i] = 0; push(i); }
  const done = new Uint8Array(n);
  while (heap.length) {
    const b = pop();
    if (done[b]) continue;
    done[b] = 1;
    const bx = Math.floor(b / nz), bz = b % nz;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const ax = bx + dx, az = bz + dz;
      if ((!dx && !dz) || ax < 0 || ax >= nx || az < 0 || az >= nz) continue;
      const a = ax * nz + az;
      if (!open[a] || done[a]) continue;
      // From a on to b: no steeper up than the legs climb (with a key held), and climbing costs.
      const d = Math.hypot(x[b]! - x[a]!, z[b]! - z[a]!), rise = (y[b]! - y[a]!) / d;
      if (rise > HERRING * 0.9) continue;
      const c = cost[b]! + d * (1 + 6 * Math.max(0, rise));
      if (c < cost[a]!) { cost[a] = c; next[a] = b; push(a); }
    }
  }
  route = { next, x, z, x0, z0, nx, nz };
  ROUTES.set(area, route);
  return route;
}
/** The point `cells` cells on along the way home from plan (x, z), into `out`; false if there is none from there. */
export function homeAt(area: SkiArea, px: number, pz: number, cells: number, out: { x: number; z: number }): boolean {
  const route = routeOf(area), cx = Math.round((px - route.x0) / CELL), cz = Math.round((pz - route.z0) / CELL);
  // The nearest cell on the way home (where it is may be too near the snow's edge, or an obstacle, for one).
  let i = -1;
  for (let ring = 0; ring <= 2 && i < 0; ring++) for (let dx = -ring; dx <= ring && i < 0; dx++) for (let dz = -ring; dz <= ring; dz++) {
    const ix = cx + dx, iz = cz + dz;
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring || ix < 0 || ix >= route.nx || iz < 0 || iz >= route.nz) continue;
    if (route.next[ix * route.nz + iz]! >= 0) { i = ix * route.nz + iz; break; }
  }
  if (i < 0) return false;
  for (let k = 0; k < cells && route.next[i]! >= 0; k++) i = route.next[i]!;
  out.x = route.x[i]!; out.z = route.z[i]!;
  return true;
}
const HOME = { x: 0, z: 0 };

/** Whether skis heading `yaw` from plan (x, z) run clear of every obstacle for AHEAD metres. */
export function clearAhead(x: number, z: number, yaw: number): boolean {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  for (const o of OBSTACLES) {
    const dx = o.x - x, dz = o.z - z;
    if (Math.abs(dx) > AHEAD + 3 || Math.abs(dz) > AHEAD + 3) continue;
    const along = dx * fx + dz * fz, side = dx * fz - dz * fx;
    if (along > -0.2 && along < AHEAD && Math.abs(side) < o.r + EAGLE_R + ROOM) return false;
  }
  return true;
}
/** Whether skis heading `yaw` from (x, z) keep clear of every obstacle (the world's trees and rocks, the lift's towers too) and on the snow for `reach` metres. */
export function openAhead(area: SkiArea, x: number, z: number, yaw: number, reach = AHEAD * 0.6): boolean {
  const fx = Math.sin(yaw), fz = Math.cos(yaw), obstacles = obstaclesOf(area);
  for (let d = 1; d <= reach; d += 1) {
    const px = x + fx * d, pz = z + fz * d;
    if (edgeMargin(area, px, pz) < 0) return false;
    for (let side = -1; side <= 1; side++) if (obstacles.touching(px + fz * side * ROOM, pz - fx * side * ROOM) >= 0) return false;
  }
  return true;
}
/** How far skis heading `yaw` from (x, z) run before touching an obstacle (any: the world's trees and rocks too), up to `reach` metres. */
function roomAhead(area: SkiArea, x: number, z: number, yaw: number, reach = AHEAD): number {
  const fx = Math.sin(yaw), fz = Math.cos(yaw), obstacles = obstaclesOf(area);
  for (let d = 0.5; d <= reach; d += 0.5) if (obstacles.touching(x + fx * d, z + fz * d) >= 0) return d;
  return reach;
}

/** How steeply the snow falls along heading `yaw` at plan (x, z), read as steer.ts reads it. */
export { dropAlong } from "../src/ui/world/regions/mountain/steer.ts";

/**
 * The key to hold now (-1 A, 1 D, 0 hands off) to head for `target(u)` metres right of the
 * centreline 8 m on or more (the centreline if left out), on the nearest heading that is clear of
 * obstacles and, slow, points well downhill (the off-piste's bumps turn the fall line). From off
 * the run (on the snow beside it) it heads back across. Careless, it heads for the target whatever
 * stands in the way.
 */
export function pilot(area: SkiArea, r: Run | null, target?: (u: number) => number, careless = false): number {
  // At the snow's edge it lets the skis follow it round (a skier going along where the snow ends).
  if (!r || r.done || r.fallen > 0 || (r.rim && r.v > 2)) return 0;
  // (Further ahead the faster it goes, so it doesn't weave.)
  // (runPoint answers in one shared object: read each answer before asking again.)
  const u = Math.max(0, r.u), ahead = Math.max(8, 2.5 * r.v), aim = runPoint(area, u + ahead, target ? target(u + ahead) : 0);
  let toward = Math.atan2(aim.x - r.x, aim.z - r.z);
  const down = runPoint(area, u, 0).yaw;
  // Off the groomed band: along the way home over the snow (round dead ends, back up out of one).
  // (Slow, the next cells: climbing out of a hollow the way home twists, and further on it would cut a corner up a wall.)
  const home = Math.abs(r.s) > LIMIT + 1 && homeAt(area, r.x, r.z, r.v < 3 ? 1 : 4, HOME);
  if (home) toward = Math.atan2(HOME.x - r.x, HOME.z - r.z);
  const off = home ? Math.PI : Math.abs(r.s) > LIMIT ? 1.3 : r.v < 0.5 ? 0.35 : 0.8;
  const want = Math.max(-off, Math.min(off, wrap(down - toward)));
  // The nearest clear heading to the one wanted, either way, up to 1.4 rad off the way down;
  // slow, only one the snow falls along enough to get going.
  const steep = r.v < 1.5 ? 0.12 : -Infinity;
  // None (off the run, where the snow can fall away from it): down the fall line, to get going.
  // (Of two equally near, first the side the skis already point: no ping-pong between them.)
  const side = wrap(down - r.yaw) >= want ? 1 : -1;
  let best = NaN;
  for (let k = 0; k <= (home ? 26 : 12); k++) {
    const a = want + (k % 2 ? side : -side) * Math.ceil(k / 2) * 0.24, b = k === 0 ? want : a;
    // (On the way home it may climb what the legs climb with a key held, and never heads up a
    // steeper slope at speed only to stop on it.)
    if ((home || Math.abs(b) <= 1.4) && (careless || (clearAhead(r.x, r.z, wrap(down - b)) && openAhead(area, r.x, r.z, wrap(down - b)))) && dropAlong(area, r.x, r.z, wrap(down - b)) > (home ? -HERRING * 0.95 : steep)) { best = b; break; }
  }
  // None so open (among trees): on the way home, the nearest the legs climb with a little room and
  // snow on, rather than up a step steeper than they climb.
  for (let k = 0; home && Number.isNaN(best) && k <= 26; k++) {
    const b = want + (k % 2 ? side : -side) * Math.ceil(k / 2) * 0.24, h = wrap(down - b);
    if (roomAhead(area, r.x, r.z, h, 3) >= 2 && edgeMargin(area, r.x + 2 * Math.sin(h), r.z + 2 * Math.cos(h)) > 0 && dropAlong(area, r.x, r.z, h) > -HERRING * 0.95) best = b;
  }
  if (Number.isNaN(best)) best = wrap(down - fallLine(area, r.x, r.z, FALL).yaw);
  // Nothing open ahead at speed (among trees): the heading near the one wanted with the most room before an obstacle.
  if (!careless && r.v > 3 && roomAhead(area, r.x, r.z, wrap(down - best)) < 2 * r.v) {
    let room = -1;
    const base = best;
    for (let k = -6; k <= 6; k++) {
      const b = base + k * 0.15, d = roomAhead(area, r.x, r.z, wrap(down - b)) - Math.abs(k) * 0.3;
      if (d > room) { room = d; best = b; }
    }
  }
  // Slow at the snow's edge (where the white ends, below the snow line): straight back towards its
  // line if the legs can climb that (out of a hollow the snow ends in), else along the edge, the way it falls.
  const m0 = edgeMargin(area, r.x, r.z);
  if (r.v < 2 && m0 < 0.05 && dropAlong(area, r.x, r.z, toward) > -HERRING * 0.95 && edgeMargin(area, r.x + 2 * Math.sin(toward), r.z + 2 * Math.cos(toward)) > 0) best = wrap(down - toward);
  else if (r.v < 2 && m0 < 0.05) {
    const mx = edgeMargin(area, r.x + 0.5, r.z) - edgeMargin(area, r.x - 0.5, r.z), mz = edgeMargin(area, r.x, r.z + 0.5) - edgeMargin(area, r.x, r.z - 0.5);
    const t1 = Math.atan2(-mz, mx), t2 = Math.atan2(mz, -mx);
    best = wrap(down - (dropAlong(area, r.x, r.z, t1) > dropAlong(area, r.x, r.z, t2) ? t1 : t2));
  }
  // Slow against anything (a tree or rock off the run, a tower): round it, whichever side is
  // downhill and stays on the snow; neither (wedged between it and the snow's edge), straight away from it.
  if (r.touch >= 0 && r.v < 2) {
    // Any way round with room (and on the snow) beats none; of those the one the snow falls along most; none, straight away from it.
    // (All round, whichever obstacle it touches now: wedged between two it touches each in turn. Near the skis' heading for choice.)
    const o = obstaclesOf(area).post(r.touch, POST);
    let pick = Math.atan2(r.x - o.x, r.z - o.z), most = -Infinity;
    for (let j = 0; j < 21; j++) {
      const h = (j * Math.PI * 2) / 21;
      if (roomAhead(area, r.x, r.z, h, 4) < 3.5 || edgeMargin(area, r.x + 2 * Math.sin(h), r.z + 2 * Math.cos(h)) <= 0) continue;
      const drop = dropAlong(area, r.x, r.z, h), score = drop - 0.05 * Math.abs(wrap(h - r.yaw));
      if (drop >= -HERRING * 0.95 && score > most) { most = score; pick = h; }
    }
    best = wrap(down - pick);
  }
  // How far the skis are from it once a turn under way eases out (a skier lets go early); A turns
  // them left (the heading grows), D right.
  const off2 = wrap(wrap(down - best) - (r.yaw - r.turn * 0.9));
  // Pointed the way it wants but standing, up a slope the legs climb only with a key held (back out
  // of a dead end of snow): it waggles A and D, herringboning on up.
  if (Math.abs(off2) < 0.08 && r.v < 0.5 && dropAlong(area, r.x, r.z, r.yaw) < -CLIMB && dropAlong(area, r.x, r.z, r.yaw) > -HERRING) return Math.floor(r.clock * 4) % 2 ? -1 : 1;
  return Math.abs(off2) < 0.08 ? 0 : off2 > 0 ? -1 : 1;
}
