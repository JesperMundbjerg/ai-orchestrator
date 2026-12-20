// The woods' small birds (src/ui/world/wilds/woodbird.ts): flocks that sit in tree crowns or hop
// and peck on open ground, move on now and then, and flush when something comes near; fliers turn
// at a bounded rate (never snapping or flipping their heading), bank into turns, climb at a bounded
// rate, bound or flap-glide by species, and always arrive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPECIES, WB_CLIMB, WB_FLUSH, WB_LAND_TURN, WB_SAFE, WB_TURN, WB_BANK_MAX, WOODBIRD, flying, stepWoodFlock, woodFlock, type WoodFlock, type Woods } from '../src/ui/world/wilds/woodbird.ts';

// A wood: a tree every 9 m on a jittered grid (crowns 4-6 m up), open ground between, a pond.
const trees = Array.from({ length: 15 * 15 }, (_, i) => {
  const gx = (i % 15) - 7, gz = Math.floor(i / 15) - 7, j = Math.sin(i * 12.9898) * 43758.5453;
  const f = j - Math.floor(j);
  return i % 3 ? { x: gx * 9 + f * 3, y: 4 + f * 2, z: gz * 9 + (1 - f) * 3, r: 1.6 + f, h: 1.5 + f } : { x: gx * 9 + f * 3, y: 1.4 + f, z: gz * 9 + (1 - f) * 3, r: 1.7, h: 0, tiers: 3, step: 0.35, rise: 1.05 };
});
const pond = (x: number, z: number) => Math.hypot(x - 20, z + 15) < 6;
const woods: Woods = {
  ground: (x, z) => 0.2 * Math.sin(x * 0.1) + 0.1 * Math.cos(z * 0.13),
  open: (x, z) => !pond(x, z) && trees.every((t) => Math.hypot(t.x - x, t.z - z) > 1),
  trees: (x, z, r) => trees.filter((t) => Math.hypot(t.x - x, t.z - z) < r),
};
const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
const far = { x: 900, y: 0, z: 900 };
const flockOf = (species: string, from = 0) => { for (let i = from; ; i++) { const f = woodFlock(`f${i}`, 0, 0, woods); if (f.species === species) return f; } };

test('every species comes in flocks of its own size, settled at a site', () => {
  for (const s of SPECIES) {
    const f = flockOf(s);
    const [lo, hi] = WOODBIRD[s].flock;
    assert.ok(f.birds.length >= lo && f.birds.length <= hi, `${s}: ${f.birds.length}`);
    for (const b of f.birds) {
      assert.ok(b.state === 'perch' || b.state === 'forage');
      assert.equal(b.variant, SPECIES.indexOf(s));
      if (b.state === 'perch') assert.ok(b.y > 1.3, `${b.id} perched at ${b.y.toFixed(1)} m`);
      else { assert.ok(Math.abs(b.y - woods.ground(b.x, b.z)) < 1e-9); assert.ok(woods.open(b.x, b.z)); }
    }
  }
});

function watch(f: WoodFlock, threat: (t: number) => { x: number; y: number; z: number }, seconds: number, dt: number) {
  const stat = { turn: 0, landTurn: 0, climb: 0, roll: 0, flights: 0, longest: 0, trees: 0, ground: 0, rest: new Set<string>(), flushed: 0 };
  const prev = new Map(f.birds.map((b) => [b.id, { yaw: b.yaw, y: b.y, state: b.state, since: 0 }]));
  for (let i = 0; i < seconds / dt; i++) {
    const was = f.moves;
    stepWoodFlock(f, threat(i * dt), dt, woods);
    if (f.moves !== was) { if (f.site.kind === 'tree') stat.trees++; else stat.ground++; }
    for (const b of f.birds) {
      const p = prev.get(b.id)!;
      if (b.state === 'fly' && p.state === 'fly') {
        const final = Math.hypot(b.tx - b.x, b.ty - b.y, b.tz - b.z) < 2.5 || b.age > 8;
        const rate = turned(p.yaw, b.yaw) / Math.min(dt, 0.25);
        if (final) stat.landTurn = Math.max(stat.landTurn, rate); else stat.turn = Math.max(stat.turn, rate);
        stat.climb = Math.max(stat.climb, Math.abs(b.y - p.y) / Math.min(dt, 0.25));
        stat.roll = Math.max(stat.roll, Math.abs(b.roll));
        stat.rest.add(b.clip);
      }
      if (b.state === 'fly' && p.state !== 'fly') { stat.flights++; p.since = 0; }
      if (b.state === 'fly') { p.since += dt; stat.longest = Math.max(stat.longest, p.since); }
      if (b.state !== 'fly' && b.state !== 'wait' && b.state === 'forage') assert.ok(woods.open(b.x, b.z) || Math.hypot(b.x - b.tx, b.z - b.tz) < 1e-6, `${b.id} foraging off open ground`);
      p.yaw = b.yaw; p.y = b.y; p.state = b.state;
    }
  }
  return stat;
}

for (const dt of [1 / 60, 0.2]) {
  test(`a calm flock moves between crowns and open ground; its fliers turn and climb within bounds and always arrive (${dt.toFixed(3)} s steps)`, () => {
    for (const s of SPECIES) {
      const f = flockOf(s);
      const st = watch(f, () => far, 240, dt);
      assert.ok(st.flights >= f.birds.length * 3, `${s}: only ${st.flights} flights`);
      assert.ok(st.trees > 0 && st.ground > 0, `${s}: trees ${st.trees}, ground ${st.ground}`);
      assert.ok(st.turn <= WB_TURN + 1e-6, `${s}: turned at ${st.turn.toFixed(2)} rad/s`);
      assert.ok(st.landTurn <= WB_LAND_TURN + 1e-6, `${s}: turned at ${st.landTurn.toFixed(2)} rad/s landing`);
      assert.ok(st.climb <= WB_CLIMB + 2 + 1e-6, `${s}: climbed at ${st.climb.toFixed(2)} m/s`);
      assert.ok(st.roll <= WB_BANK_MAX + 1e-6, `${s}: rolled ${st.roll.toFixed(2)}`);
      assert.ok(st.longest < 12, `${s}: a flight lasted ${st.longest.toFixed(1)} s`);
      assert.ok(st.rest.has(WOODBIRD[s].restClip), `${s}: never ${WOODBIRD[s].restClip}`);
      assert.ok(Math.max(...f.birds.map((b) => Math.hypot(b.x - f.homeX, b.z - f.homeZ))) < 30);
    }
  });
}

test('a flock flushes at once when something comes near and settles well away from it', () => {
  for (const s of SPECIES) {
    const f = flockOf(s, 7);
    // Wait until it is down, then walk (or fly) straight at it.
    let t = 0;
    while (flying(f) || f.birds.some((b) => b.state === 'wait')) { stepWoodFlock(f, far, 1 / 60, woods); t++; }
    const b0 = f.birds[0]!;
    const threat = { x: b0.x + WB_FLUSH - 0.5, y: b0.y, z: b0.z };
    const moves = f.moves;
    stepWoodFlock(f, threat, 1 / 60, woods);
    assert.equal(f.moves, moves + 1, `${s}: did not flush`);
    assert.ok(Math.hypot(f.site.x - threat.x, f.site.z - threat.z) >= WB_SAFE - 1e-6, `${s}: new site ${Math.hypot(f.site.x - threat.x, f.site.z - threat.z).toFixed(1)} m from the threat`);
    for (let i = 0; i < 60 * 15; i++) stepWoodFlock(f, threat, 1 / 60, woods);
    for (const b of f.birds) {
      assert.ok(b.state === 'perch' || b.state === 'forage', `${s}: ${b.id} still ${b.state}`);
      assert.ok(Math.hypot(b.x - threat.x, b.y - threat.y, b.z - threat.z) > WB_FLUSH, `${s}: ${b.id} settled near the threat`);
    }
  }
});

test('the same home gives the same flock, and the same steps the same places', () => {
  const run = () => { const f = woodFlock('same', 3, -4, woods); for (let i = 0; i < 900; i++) stepWoodFlock(f, { x: 3, y: 1, z: -20 + i * 0.03 }, 1 / 30, woods); return f.birds.map((b) => [b.x, b.y, b.z, b.yaw, b.clip, b.t]); };
  assert.deepEqual(run(), run());
});
