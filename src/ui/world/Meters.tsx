import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { BufferGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry, InstancedBufferAttribute, Object3D, RingGeometry, type InstancedMesh, type Mesh } from "three";
import type { UsageCredits, UsageMeter } from "../../shared/types.ts";
import type { Garden } from "./building.ts";
import { textTexture } from "./label.ts";
import { creditLook, fallenSeeds, meterLook, meterSpots, perches, RING_OUT, seedlingSpot, SEEDLING_HEIGHT, TONES, TRAY, TRAY_THICK, type MeterLook, type MeterSpot, type Perch } from "./meters.ts";
import { mound, sprout } from "./garden/indoor.ts";
import { SmallPlant } from "./garden/Plants.tsx";
import { usePace } from "./Pace.tsx";
import { SEED, SEEDS, seedGrain } from "./Seed.tsx";

// The usage meters as bird feeders on the east lawn (meters.ts says where and what each shows):
// a glass of seed on a wooden post under a little roof, the seed at what is left of the limit, a
// band and a ground ring in its tone, the ring showing the same share left as the seed. A handful of
// shared shapes; the birds are two instanced draws for every feeder together, and they only hop
// and peck at whatever rate the office is drawn, so they never keep it busy. A meter with credits
// has a seedling at its feeder's foot, grown as far as the credits left.

type V3 = [number, number, number];

const UNIT = new CylinderGeometry(1, 1, 1, 14);
const POST = new CylinderGeometry(1, 1, 1, 6);
const PEBBLE = new IcosahedronGeometry(1, 0);
const BEAK = new ConeGeometry(1, 1, 4).rotateX(Math.PI / 2);
const TRACK = new RingGeometry(1.22, RING_OUT, 40);
const FADED = new Color("#b9bdb6");
const WOOD = "#7a5a3c";
const SHINGLE = "#8a4f34";

/**
 * A feeder's woodwork in one mesh: a turned post with a foot and a collar under the tray, the tray with its rim, the lid, and a roof
 * of shingles in four courses, each shingle its own shade. Faces are flat, so every facet keeps its colour.
 */
function woodwork({ glass: r, height: h, post }: MeterSpot, faded: boolean): BufferGeometry {
  const position: number[] = [], color: number[] = [], c = new Color(), wood = fade(WOOD, faded, 0.4), shingle = fade(SHINGLE, faded, 0.4);
  const shade = (k: number) => 1 + 0.16 * Math.sin(k * 12.9898) * Math.cos(k * 4.1);
  const quad = (a: V3, b: V3, d: V3, e: V3, tint: string, k: number) => {
    c.set(tint).multiplyScalar(shade(k));
    for (const p of [a, b, d, a, d, e]) position.push(...p), color.push(c.r, c.g, c.b);
  };
  const at = (radius: number, y: number, a: number): V3 => [Math.sin(a) * radius, y, Math.cos(a) * radius];
  const turned = (profile: Array<[radius: number, y: number]>, sides: number, tint: string) => {
    for (let i = 0; i + 1 < profile.length; i++) for (let s = 0; s < sides; s++) {
      const [r0, y0] = profile[i]!, [r1, y1] = profile[i + 1]!, a = (s / sides) * 2 * Math.PI, b = ((s + 1) / sides) * 2 * Math.PI;
      // Staves: a side keeps its shade from foot to top.
      quad(at(r0, y0, a), at(r0, y0, b), at(r1, y1, b), at(r1, y1, a), tint, s * 3 + sides);
    }
  };
  const base = post + TRAY_THICK, lid = base + h, tray = r * TRAY;
  turned([[0.075, 0], [0.07, 0.05], [0.045, 0.09], [0.04, post * 0.5], [0.036, post - 0.16], [0.05, post - 0.13], [0.05, post - 0.1], [0.04, post - 0.07], [tray * 0.62, post]], 8, wood);
  turned([[0.03, post], [tray, post], [tray, base + 0.014], [tray * 0.92, base + 0.014], [tray * 0.92, base], [0, base]], 14, wood);
  turned([[0, lid], [r * 1.08, lid], [r * 1.08, lid + 0.024], [0, lid + 0.024]], 14, wood);
  const eaves = r * 1.75, rise = r * 0.84, foot = lid + 0.024, courses = 4, lap = rise * 0.05;
  turned([[0, foot + rise * 0.1], [eaves * 0.97, foot]], 12, wood);
  for (let k = 0; k < courses; k++) {
    const out = eaves * (1 - k / courses), inner = eaves * (1 - (k + 1) / courses) * 0.98, y0 = foot + (rise * k) / courses, y1 = foot + (rise * (k + 1)) / courses, n = 14 - k * 3;
    for (let s = 0; s < n; s++) {
      const a = ((s + (k % 2) / 2) / n) * 2 * Math.PI, b = a + (2 * Math.PI) / n, droop = lap * 0.5 * Math.sin(s * 7.7 + k);
      quad(at(out * 1.02, y0 + lap + droop, a), at(out * 1.02, y0 + lap + droop, b), at(inner, y1 + lap, b), at(inner, y1 + lap, a), shingle, s * 5 + k * 31);
      quad(at(out * 1.02, y0 - lap * 0.4 + droop, a), at(out * 1.02, y0 - lap * 0.4 + droop, b), at(out * 1.02, y0 + lap + droop, b), at(out * 1.02, y0 + lap + droop, a), shingle, s * 5 + k * 31 + 1);
    }
  }
  turned([[r * 0.1, foot + rise * 0.98], [r * 0.13, foot + rise * 1.06], [r * 0.06, foot + rise * 1.13], [0, foot + rise * 1.2]], 7, wood);
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(position, 3)).setAttribute("color", new Float32BufferAttribute(color, 3));
  g.computeVertexNormals();
  return g;
}

/** Colours an instanced mesh, into its colours already on the GPU when it has them: a new attribute on a mesh already drawn shows black. */
function paint(mesh: InstancedMesh, colors: Float32Array) {
  if (mesh.instanceColor && mesh.instanceColor.array.length === colors.length) {
    mesh.instanceColor.array.set(colors);
    mesh.instanceColor.needsUpdate = true;
  } else mesh.instanceColor = new InstancedBufferAttribute(colors, 3);
}

const fade = (hex: string, faded: boolean, by = 0.6) => {
  const c = new Color(hex);
  return `#${(faded ? c.lerp(FADED, by) : c).getHexString()}`;
};

/** The meters' feeders, birds and remaining-usage rings; refresh the reset labels each minute. */
export function Meters({ garden, meters }: { garden: Garden; meters: UsageMeter[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  // Where the feeders stand changes only with which meters there are, not with every new reading.
  const kinds = meters.map((m) => `${m.id}:${m.window}`).join(",");
  const spots = useMemo(() => meterSpots(garden, meters), [garden, kinds]);
  const looks = spots.map((s) => meterLook(meters.find((m) => m.id === s.id)!, now));
  const birdKey = spots.map((s, i) => `${s.id}:${looks[i]!.birds}`).join(",");
  const birds = useMemo(() => spots.flatMap((s, i) => perches(s, looks[i]!.birds)), [spots, birdKey]);
  const emptyKey = spots.map((s, i) => (looks[i]!.empty ? s.id : "")).join(",");
  const fallen = useMemo(() => spots.flatMap((s, i) => (looks[i]!.empty ? fallenSeeds(s) : [])), [spots, emptyKey]);
  return (
    <group>
      {spots.map((s, i) => <Feeder key={s.id} spot={s} look={looks[i]!} />)}
      <Rods key={spots.length} spots={spots} faded={looks.map((l) => l.faded).join(",")} />
      {birds.length ? <Birds key={birds.length} perches={birds} /> : null}
      {fallen.length ? <Fallen key={fallen.length} seeds={fallen} /> : null}
      {spots.map((s) => {
        const credits = meters.find((m) => m.id === s.id)?.credits;
        return credits ? <Seedling key={`credits:${s.id}`} spot={s} credits={credits} now={now} /> : null;
      })}
    </group>
  );
}

function Feeder({ spot, look }: { spot: MeterSpot; look: MeterLook }) {
  const pace = usePace();
  const { glass: r, height: h, post } = spot;
  const base = post + TRAY_THICK;
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const fill = useRef<Mesh>(null);
  const ring = useRef<Mesh>(null);
  const shown = useRef(look.seed);
  const ringShown = useRef<number>(-1);

  const band = useMemo(() => fade(TONES[look.tone], look.faded), [look.tone, look.faded]);
  const seed = look.faded ? fade(SEED, true, 0.35) : "#ffffff";
  const wood = useMemo(() => woodwork(spot, look.faded), [spot, look.faded]);
  useEffect(() => () => wood.dispose(), [wood]);
  // One mutable arc per feeder: no quantisation or geometry allocation while it animates.
  const remaining = useMemo(() => {
    const geometry = new RingGeometry(1.22, RING_OUT, 40, 1, Math.PI / 2);
    geometry.computeBoundingSphere(); // Keep full-ring bounds even when the first reading is empty.
    return geometry;
  }, []);
  useEffect(() => () => remaining.dispose(), [remaining]);
  const tagWidth = Math.min(1100, 70 + look.label.length * 18);
  const tag = useMemo(
    () => textTexture([{ text: look.label, size: 36, color: "#ffffff", weight: 600 }], { width: tagWidth, height: 68, background: "rgba(16,20,28,0.72)", radius: 32 }),
    [look.label, tagWidth],
  );
  useEffect(() => () => tag.dispose(), [tag]);

  useFrame((_, delta) => {
    const mesh = fill.current;
    if (!mesh) return;
    // A changed level runs up or down to its new mark, drawing at full rate until it is there.
    const target = look.seed;
    if (Math.abs(shown.current - target) > 0.002) {
      shown.current += (target - shown.current) * Math.min(1, delta * 2.5);
      pace?.moved(performance.now());
    } else shown.current = target;
    const level = Math.max(shown.current, 0.001);
    mesh.visible = shown.current > 0.004;
    mesh.scale.set(r * 0.94, h * level, r * 0.94);
    mesh.position.y = base + (h * level) / 2;
    // The ring shares the seed's eased value, including refills; time only changes the label.
    if (ring.current) ring.current.visible = shown.current > 0;
    if (ringShown.current !== shown.current) {
      const positions = remaining.getAttribute("position");
      for (let row = 0; row < 2; row++) {
        const radius = row === 0 ? 1.22 : RING_OUT;
        for (let i = 0; i <= 40; i++) {
          const angle = Math.PI / 2 + (i / 40) * shown.current * Math.PI * 2;
          positions.setXY(row * 41 + i, radius * Math.cos(angle), radius * Math.sin(angle));
        }
      }
      positions.needsUpdate = true;
      ringShown.current = shown.current;
    }
  });

  const over = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    setHovered(true);
    pace?.moved(performance.now());
  };
  const out = () => {
    setHovered(false);
    pace?.moved(performance.now());
  };
  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta < 6) setPinned((p) => !p), pace?.moved(performance.now());
  };

  return (
    <group position={[spot.pos[0], 0, spot.pos[1]]}>
      <group onPointerOver={over} onPointerOut={out} onClick={click}>
        <mesh geometry={wood} castShadow receiveShadow>
          <meshStandardMaterial vertexColors roughness={0.9} />
        </mesh>
        <mesh geometry={POST} position={[0, post * 0.55, 0]} scale={[0.052, 0.08, 0.052]}>
          <meshStandardMaterial color={band} roughness={0.5} flatShading />
        </mesh>
        {look.seed > 0 ? (
          <mesh geometry={UNIT} position={[0, base + 0.006, 0]} scale={[r * TRAY * 0.86, 0.012, r * TRAY * 0.86]}>
            <meshStandardMaterial map={seedGrain()} color={seed} roughness={1} />
          </mesh>
        ) : null}
        <mesh ref={fill} geometry={UNIT} position={[0, base, 0]}>
          <meshStandardMaterial map={seedGrain()} color={seed} roughness={1} />
        </mesh>
        <mesh geometry={UNIT} position={[0, base + h / 2, 0]} scale={[r, h, r]}>
          <meshStandardMaterial color="#d6e8ee" transparent opacity={look.faded ? 0.45 : 0.36} roughness={0.08} depthWrite={false} />
        </mesh>
      </group>
      <mesh geometry={TRACK} position={[0, 0.012, 0]} rotation-x={-Math.PI / 2} scale={spot.radius}>
        <meshBasicMaterial color="#2f3a2a" transparent opacity={0.28} depthWrite={false} />
      </mesh>
      <mesh ref={ring} geometry={remaining} position={[0, 0.014, 0]} rotation-x={-Math.PI / 2} scale={spot.radius}>
        <meshBasicMaterial color={band} transparent opacity={look.faded ? 0.45 : 0.9} depthWrite={false} />
      </mesh>
      {hovered || pinned ? (
        <sprite position={[0, base + h + r * 0.84 + 0.3, 0]} scale={[(tagWidth / 68) * 0.2, 0.2, 1]}>
          <spriteMaterial map={tag} transparent depthWrite={false} depthTest={false} fog={false} />
        </sprite>
      ) : null}
    </group>
  );
}

const LEAF = "#5fa84f";
const STEM = "#4f8a3c";
const DRY = "#9c7a4a";
/** The flower's, deeper than it looks: its petals are painted near white. */
const GOLD = "#dfa91f";

/**
 * The credits' seedling: a mound of soil, a stem and pairs of leaves up it, a flower on top when
 * the credits are unlimited. It grows to its new height when the credits change; hovering says how
 * many are left and a click pins that.
 */
function Seedling({ spot, credits, now }: { spot: MeterSpot; credits: UsageCredits; now: number }) {
  const pace = usePace();
  const look = creditLook(credits, now);
  const [x, z] = seedlingSpot(spot);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const plant = useRef<Object3D>(null);
  const shown = useRef(look.growth);
  useFrame((_, delta) => {
    if (!plant.current) return;
    if (Math.abs(shown.current - look.growth) > 0.002) {
      shown.current += (look.growth - shown.current) * Math.min(1, delta * 2.5);
      pace?.moved(performance.now());
    } else shown.current = look.growth;
    plant.current.scale.setScalar(shown.current);
  });
  const tagWidth = Math.min(1100, 70 + look.label.length * 18);
  const tag = useMemo(
    () => textTexture([{ text: look.label, size: 36, color: "#ffffff", weight: 600 }], { width: tagWidth, height: 68, background: "rgba(16,20,28,0.72)", radius: 32 }),
    [look.label, tagWidth],
  );
  useEffect(() => () => tag.dispose(), [tag]);
  const h = SEEDLING_HEIGHT;
  const { leaves, bloom, dry, faded } = look;
  const plants = useMemo(() => sprout({ height: h, leaves, bloom, dry, colours: { leaf: fade(dry ? DRY : LEAF, faded), stem: fade(dry ? DRY : STEM, faded), bloom: fade(GOLD, faded) } }), [h, leaves, bloom, dry, faded]);
  const earth = useMemo(() => mound(fade("#6b4f36", faded, 0.4)), [faded]);
  return (
    <group position={[x, 0, z]}>
      <group
        onPointerOver={(e) => (e.stopPropagation(), setHovered(true), pace?.moved(performance.now()))}
        onPointerOut={() => (setHovered(false), pace?.moved(performance.now()))}
        onClick={(e) => {
          e.stopPropagation();
          if (e.delta < 6) setPinned((p) => !p), pace?.moved(performance.now());
        }}
      >
        <SmallPlant plants={earth} />
        <object3D ref={plant}>
          <SmallPlant plants={plants} castShadow />
        </object3D>
        {/* An invisible stalk the height of a full seedling, so a small one is as easy to point at. */}
        <mesh geometry={UNIT} position={[0, h / 2, 0]} scale={[0.09, h, 0.09]} visible={false} />
      </group>
      {hovered || pinned ? (
        <sprite position={[0, h + 0.15, 0]} scale={[(tagWidth / 68) * 0.2, 0.2, 1]}>
          <spriteMaterial map={tag} transparent depthWrite={false} depthTest={false} fog={false} />
        </sprite>
      ) : null}
    </group>
  );
}

/** A sparrow, a blue tit and a robin: body, head, tail and beak. */
const KINDS = [
  ["#8a6a4a", "#6b5a4a", "#5a4632", "#3a3330"],
  ["#e0c454", "#3f6fb0", "#4a6f9a", "#2f2e33"],
  ["#c4612f", "#7a5b41", "#6b5038", "#3a3330"],
];
const BIRD = 1.35;

/**
 * The birds at the feeders: those on the tray turn and peck at the seed; those on the ground peck,
 * and now and then hop a little way round the post. Nothing here asks the office to draw faster.
 */
function Birds({ perches }: { perches: Perch[] }) {
  const parts = useRef<InstancedMesh>(null);
  const beaks = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const tint = (pick: (k: string[]) => string[]) => {
      const list = perches.flatMap((_, i) => pick(KINDS[i % KINDS.length]!));
      const out = new Float32Array(list.length * 3);
      const c = new Color();
      list.forEach((hex, i) => c.set(hex).toArray(out, i * 3));
      return out;
    };
    paint(parts.current!, tint((k) => k.slice(0, 3)));
    paint(beaks.current!, tint((k) => [k[3]!]));
  }, [perches]);

  const { root, part } = useMemo(() => {
    const root = new Object3D();
    const part = new Object3D();
    root.add(part);
    return { root, part };
  }, []);
  useFrame((state) => {
    const t = state.clock.elapsedTime;
    const body = parts.current;
    const beak = beaks.current;
    if (!body || !beak) return;
    const put = (mesh: InstancedMesh, i: number, at: [number, number, number], size: [number, number, number], pitch = 0) => {
      part.position.set(...at);
      part.rotation.set(pitch, 0, 0);
      part.scale.set(...size);
      part.updateMatrixWorld(true);
      mesh.setMatrixAt(i, part.matrixWorld);
    };
    perches.forEach((p, i) => {
      // Two quick pecks every couple of seconds, each bird out of step with the next.
      const cycle = (t / (2.1 + i * 0.37) + i * 0.31) % 1;
      const peck = cycle < 0.24 ? Math.abs(Math.sin((cycle / 0.24) * Math.PI * 2)) : 0;
      let [x, z] = p.pos;
      let y = p.y;
      let yaw = p.yaw;
      if (p.on === "ground") {
        // Every few seconds a short hop to a new spot a little way round the post, there and back.
        const s = t / 3.6 + i * 0.5;
        const step = Math.floor(s);
        const hop = Math.min(1, (s - step) / 0.14);
        const off = (k: number) => 0.3 * Math.sin(k * 2.1 + i);
        const turn = off(step) + (off(step + 1) - off(step)) * hop;
        const [dx, dz] = [p.pos[0] - p.post[0], p.pos[1] - p.post[1]];
        const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
        x = p.post[0] + dx * cos + dz * sin;
        z = p.post[1] - dx * sin + dz * cos;
        y += Math.sin(hop * Math.PI) * 0.05;
        // Hopping back the other way, it faces the way it goes.
        yaw += turn + (off(step + 1) < off(step) && hop < 1 ? Math.PI : 0);
      } else {
        // On the tray it shuffles round a little, now one way, now the other.
        yaw += 0.35 * Math.sin(Math.floor(t / 2.7 + i) * 1.7);
      }
      root.position.set(x, y, z);
      root.rotation.set(peck * (p.on === "ground" ? 0.75 : 0.5), yaw, 0, "YXZ");
      root.scale.setScalar(BIRD);
      root.updateMatrixWorld(true);
      put(body, i * 3, [0, 0.045, 0], [0.042, 0.038, 0.066]);
      put(body, i * 3 + 1, [0, 0.085, 0.045], [0.031, 0.031, 0.031]);
      put(body, i * 3 + 2, [0, 0.055, -0.07], [0.024, 0.008, 0.045], 0.35);
      put(beak, i, [0, 0.082, 0.083], [0.01, 0.01, 0.024]);
    });
    body.instanceMatrix.needsUpdate = true;
    beak.instanceMatrix.needsUpdate = true;
  });

  return (
    <group>
      <instancedMesh ref={parts} args={[PEBBLE, undefined, perches.length * 3]} castShadow frustumCulled={false}>
        <meshStandardMaterial roughness={0.75} flatShading />
      </instancedMesh>
      <instancedMesh ref={beaks} args={[BEAK, undefined, perches.length]} frustumCulled={false}>
        <meshStandardMaterial roughness={0.6} flatShading />
      </instancedMesh>
    </group>
  );
}

/** Three thin wooden rods round each feeder's glass, from the tray to the lid, so an empty glass still reads as one: one draw for every feeder. */
function Rods({ spots, faded }: { spots: MeterSpot[]; faded: string }) {
  const ref = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const o = new Object3D();
    const dim = faded.split(",");
    const colors = new Float32Array(spots.length * 3 * 3);
    const c = new Color();
    spots.forEach((s, i) => {
      c.set(fade(WOOD, dim[i] === "true", 0.4));
      for (let k = 0; k < 3; k++) {
        const a = Math.PI / 3 + (k * Math.PI * 2) / 3;
        o.position.set(s.pos[0] + Math.sin(a) * s.glass * 1.03, s.post + TRAY_THICK + s.height / 2, s.pos[1] + Math.cos(a) * s.glass * 1.03);
        o.scale.set(0.012, s.height, 0.012);
        o.updateMatrix();
        mesh.setMatrixAt(i * 3 + k, o.matrix);
        c.toArray(colors, (i * 3 + k) * 3);
      }
    });
    mesh.instanceMatrix.needsUpdate = true;
    paint(mesh, colors);
  }, [spots, faded]);
  if (!spots.length) return null;
  return (
    <instancedMesh ref={ref} args={[POST, undefined, spots.length * 3]} frustumCulled={false}>
      <meshStandardMaterial roughness={0.9} flatShading />
    </instancedMesh>
  );
}

/** The few seeds lying under an empty feeder. */
function Fallen({ seeds }: { seeds: Array<[number, number]> }) {
  const ref = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current!;
    const o = new Object3D();
    const colors = new Float32Array(seeds.length * 3);
    const c = new Color();
    seeds.forEach(([x, z], i) => {
      o.position.set(x, 0.014, z);
      o.rotation.set(0, i * 1.9, 0);
      o.scale.set(0.03, 0.012, 0.019);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
      c.set(SEEDS[i % SEEDS.length]!).toArray(colors, i * 3);
    });
    mesh.instanceMatrix.needsUpdate = true;
    paint(mesh, colors);
  }, [seeds]);
  return (
    <instancedMesh ref={ref} args={[PEBBLE, undefined, seeds.length]} frustumCulled={false}>
      <meshStandardMaterial roughness={0.9} flatShading />
    </instancedMesh>
  );
}
