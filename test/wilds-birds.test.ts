import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BIRD_FLEE_TURN, BIRD_TURN, stepAnimals, type Animal } from '../src/ui/world/wilds/animals.ts';

const office = { minX: -24, maxX: 24, minZ: -22, maxZ: 21 };
const bird = (): Animal => ({ id: 'b', kind: 'bird', x: 200, z: 200, y: 0, yaw: 0, homeX: 200, homeZ: 200, phase: 1, gait: 0, fleeing: false });
const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));

for (const dt of [1 / 60, 0.2]) {
  test(`a loitering bird turns no faster than its limit and keeps near home (${dt.toFixed(3)} s steps)`, () => {
    const a = bird();
    let prev = a.yaw, py = a.y, far = 0, climb = 0;
    for (let i = 0; i < 180 / dt; i++) {
      stepAnimals([a], 1000, 1000, dt, office);
      assert.ok(turned(prev, a.yaw) <= BIRD_TURN * dt + 1e-9, `step ${i} turned ${turned(prev, a.yaw)}`);
      if (i) climb = Math.max(climb, Math.abs(a.y - py) / dt);
      prev = a.yaw; py = a.y;
      far = Math.max(far, Math.hypot(a.x - a.homeX, a.z - a.homeZ));
    }
    assert.ok(far < 8, `strayed ${far} m`);
    assert.ok(climb < 1.5, `height changed ${climb} m/s`);
  });
}

test('a bird that a walker startles flees in a smooth arc and calms only well beyond where it began', () => {
  const a = bird(), walker = { x: 200, z: 197 };
  let prev = a.yaw, started = -1, calmed = -1;
  for (let i = 0; i < 60 * 40; i++) {
    stepAnimals([a], walker.x, walker.z, 1 / 60, office);
    assert.ok(turned(prev, a.yaw) <= BIRD_FLEE_TURN / 60 + 1e-9);
    prev = a.yaw;
    if (a.fleeing && started < 0) started = Math.hypot(a.x - walker.x, a.z - walker.z);
    if (!a.fleeing && started >= 0 && calmed < 0) calmed = Math.hypot(a.x - walker.x, a.z - walker.z);
  }
  assert.ok(started > 0 && started < 4);
  assert.ok(calmed > 8, `calmed at ${calmed} m`);
});

test('a bird beside a walker circling it switches between fleeing and returning slowly, never frame to frame', () => {
  const a = bird();
  let was = a.fleeing, since = 0, quickest = Infinity;
  for (let i = 0; i < 60 * 60; i++) {
    stepAnimals([a], 200 + Math.sin(i / 60) * 3, 200 + Math.cos(i / 60) * 3, 1 / 60, office);
    since += 1 / 60;
    if (a.fleeing !== was) { if (i > 60) quickest = Math.min(quickest, since); since = 0; }
    was = a.fleeing;
  }
  assert.ok(quickest > 1, `switched after only ${quickest} s`);
});

test('a bird banks into its turns, eased and bounded; nothing else rolls', () => {
  const a = bird();
  let prev = a.yaw, roll = 0, maxRoll = 0, step = 0, banked = 0, agree = 0;
  for (let i = 0; i < 60 * 120; i++) {
    stepAnimals([a], 1000, 1000, 1 / 60, office);
    const d = Math.atan2(Math.sin(a.yaw - prev), Math.cos(a.yaw - prev));
    prev = a.yaw;
    step = Math.max(step, Math.abs((a.roll ?? 0) - roll)); roll = a.roll ?? 0;
    maxRoll = Math.max(maxRoll, Math.abs(roll));
    if (Math.abs(d) > 0.005 && Math.abs(roll) > 0.05) { banked++; if (Math.sign(roll) === -Math.sign(d)) agree++; }
  }
  assert.ok(maxRoll > 0.2 && maxRoll <= 0.6 + 1e-9, `rolled up to ${maxRoll}`);
  assert.ok(step < 0.05, `rolled ${step} rad in one 1/60 s step`);
  assert.ok(banked > 1000 && agree / banked > 0.9, `${agree} of ${banked} banked samples leaned into the turn`);
  const deer: Animal = { ...bird(), kind: 'deer' };
  for (let i = 0; i < 100; i++) stepAnimals([deer], 1000, 1000, 0.1, office);
  assert.equal(deer.roll, undefined);
});

// The founder: "the ducks should not fly around under water". Every lake and the beach sea share one
// surface (WATER) over beds of any depth (the reef's seabed is 10 m down), so a height measured from
// the bed (the low-poly bird once flew at bed + 5 m, 4.4 m under the reef's surface) breaks it. On the
// real terrain, at the deepest water and the beach sea, with the eagle sweeping low to startle them:
// no stand-in, mallard or woodbird is ever below the surface.
import { planBuilding } from '../src/ui/world/building.ts';
import { chunkAt, chunkKey, generate, ground, WATER } from '../src/ui/world/wilds/land.ts';
import { populate } from '../src/ui/world/wilds/animals.ts';
import { lakeOf, woodsOf } from '../src/ui/world/wilds/avianWilds.ts';
import { duckGroup, stepDucks } from '../src/ui/world/wilds/duck.ts';
import { stepWoodFlock, woodFlock } from '../src/ui/world/wilds/woodbird.ts';
import { REEF } from '../src/ui/world/regions/beach/region.ts';

test('no duck or bird is ever under any water surface, the beach sea and the deepest lakes included', () => {
  const world = planBuilding([], [], []).bounds;
  const chunks = new Map<string, ReturnType<typeof generate>>();
  const lake = lakeOf(world), woods = woodsOf(world, () => chunks.values());
  // The deepest water within 300 m (a coarse scan, at least 40 m apart) and the reef.
  const deep: { x: number; z: number; bed: number }[] = [];
  for (let x = -300; x <= 300; x += 12) for (let z = -300; z <= 300; z += 12) {
    const bed = ground(x, z, world);
    if (bed < WATER - 0.5) deep.push({ x, z, bed });
  }
  deep.sort((a, b) => a.bed - b.bed);
  const spots: { x: number; z: number }[] = [{ x: REEF.x, z: REEF.z }, { x: REEF.x + 10, z: REEF.z - 8 }];
  for (const d of deep) if (spots.length < 12 && spots.every((s) => Math.hypot(s.x - d.x, s.z - d.z) > 40)) spots.push(d);
  assert.ok(ground(spots[0]!.x, spots[0]!.z, world) < WATER - 6, 'the reef is deep water');
  let checked = 0;
  for (const s of spots) {
    const [cx, cz] = chunkAt(s.x, s.z);
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) { const k = chunkKey(cx + dx, cz + dz); if (!chunks.has(k)) chunks.set(k, generate(cx + dx, cz + dz, world)); }
    const animals = populate([], s.x, s.z, world);
    const ducks = [...animals].filter((a) => a.kind === 'duck').map((a) => duckGroup(a.id, a.homeX, a.homeZ, lake));
    const flocks = [...animals].filter((a) => a.kind === 'bird').map((a) => woodFlock(a.id, a.homeX, a.homeZ, woods));
    for (let i = 0; i < 900; i++) {
      // The eagle circles low over the water, through the animals' homes.
      const t = i * 0.1, fx = s.x + Math.sin(t * 0.21) * 16, fz = s.z + Math.cos(t * 0.29) * 16;
      const eagle = { x: fx, y: Math.max(WATER, ground(fx, fz, world)) + 1, z: fz };
      stepAnimals(animals, fx, fz, 0.1, world);
      for (const g of ducks) stepDucks(g, eagle, 0.1, lake);
      for (const f of flocks) stepWoodFlock(f, eagle, 0.1, woods);
      const all = [
        ...animals.filter((a) => a.kind === 'duck' || a.kind === 'bird').map((a) => ({ who: `stand-in ${a.kind}`, x: a.x, y: a.y, z: a.z })),
        ...ducks.flat().map((b) => ({ who: `mallard (${b.state})`, x: b.x, y: b.y, z: b.z })),
        ...flocks.flatMap((f) => f.birds.map((b) => ({ who: `${f.species} (${b.state})`, x: b.x, y: b.y, z: b.z }))),
      ];
      for (const b of all) {
        checked++;
        assert.ok(b.y >= WATER - 1e-9, `${b.who} ${(WATER - b.y).toFixed(2)} m under the water at ${b.x.toFixed(1)}, ${b.z.toFixed(1)} (bed ${ground(b.x, b.z, world).toFixed(2)})`);
      }
    }
  }
  assert.ok(checked > 50000, `only ${checked} positions checked`);
});
