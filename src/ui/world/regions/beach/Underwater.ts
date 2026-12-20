// The view from under the beach sea: the scene's fog and background swapped for the water's (and
// put back exactly on surfacing), a tint that takes the red out, the surface seen from below with
// its bright window to the sky, shafts of light, caustics on the seabed and sand patches over it, and
// gentle bubbles. Built once by the reef (Reef.tsx); drawn only while the eye is under the water.
import {
  AdditiveBlending, BufferGeometry, Color, CustomBlending, DoubleSide, Float32BufferAttribute, Fog, FrontSide, Group, IcosahedronGeometry,
  InstancedBufferAttribute, InstancedMesh, Mesh, OneFactor, OneMinusSrcAlphaFactor, PlaneGeometry, ShaderMaterial, SrcColorFactor, ZeroFactor,
  type Camera, type Scene, type Texture,
} from "three";
import { rand, type Plan } from "./reef.ts";
import { waterFog } from "./dive.ts";
import { CAUSTIC_GLSL, type ReefUniforms } from "./UnderwaterShaders.ts";

/** Shafts of light round the eye, and bubbles rising from the reef and trailing the eagle. */
export const SHAFTS = 18;
export const BUBBLES = 56;
export const TRAIL = 14;

const FOG_GLSL = /* glsl */ `
uniform vec3 fogColor;
uniform float fogNear;
uniform float fogFar;
`;

/** What the swap keeps of the scene above water, to put back exactly. */
interface Kept { fog: Fog | null; color: Color; near: number; far: number; background: Color | Texture | null }

export interface Underwater {
  /** Everything of the view drawn only under the water. */
  group: Group;
  /** The seabed overlay (sand patches and caustics), drawn with the reef. */
  seabed: Mesh;
  /** A frame under the water: the fog for this depth, the bird's trail of bubbles at `bird`. */
  under(depth: number, bird: { x: number; y: number; z: number }): void;
  /** Surfacing (or the reef going to sleep): the scene's fog and background back exactly as they were. */
  surface(): void;
  dispose(): void;
}

/**
 * Builds the underwater view for a reef at `centre` (world), the seabed overlay over `radius` + a
 * margin draped on `floor`. Its group is placed by the caller at `centre`, so every position here is
 * relative to it (docs/REGIONS.md, rule 2).
 */
export function buildUnderwater(scene: Scene, camera: Camera, centre: Plan, radius: number, water: number, reach: number, uniforms: ReefUniforms, floor: (x: number, z: number) => number, vents: readonly Plan[]): Underwater {
  const group = new Group();
  group.name = "Beach reef — underwater";
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(d: T) => (disposables.push(d), d);
  const fogUniforms = { fogColor: { value: new Color() }, fogNear: { value: 1 }, fogFar: { value: 30 } };

  // The surface seen from below: dark, mirror-still green beyond the critical angle, and inside it
  // Snell's window, the bright sky rippling, ringed by a bright rim.
  const surfaceGeometry = own(new PlaneGeometry(reach * 2 + 160, reach * 2 + 160, 1, 1).rotateX(Math.PI / 2));
  const surfaceMaterial = own(new ShaderMaterial({
    uniforms: { ...uniforms, ...fogUniforms },
    side: FrontSide,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      ${FOG_GLSL}
      ${CAUSTIC_GLSL}
      varying vec3 vWorld;
      void main() {
        vec3 ray = vWorld - cameraPosition;
        float dist = length(ray);
        vec3 v = ray / dist;
        // Ripples: the surface's slope, from a few travelling waves.
        vec2 p = vWorld.xz;
        float t = uTime;
        vec2 slope = vec2(
          cos(p.x * 0.9 + t * 1.3) * 0.5 + cos((p.x + p.y) * 1.7 - t * 1.9) * 0.3 + cos(p.x * 3.1 - p.y * 1.3 + t * 2.7) * 0.15,
          cos(p.y * 1.1 - t * 1.1) * 0.5 + cos((p.y - p.x) * 1.5 + t * 1.7) * 0.3 + cos(p.y * 2.9 + p.x * 1.1 - t * 2.3) * 0.15
        );
        float up = v.y + dot(slope, v.xz) * 0.08;
        // Snell's window: everything above the water squeezed into a cone of about 97 degrees.
        float window = smoothstep(0.62, 0.70, up);
        float rim = smoothstep(0.58, 0.66, up) * (1.0 - smoothstep(0.66, 0.74, up));
        // The sky through the moving surface: crinkled bright light, brightest overhead, and the sun.
        float rip = reefCaustic(p * 3.2 + slope * 0.8, t * 1.8) * 0.7 + reefCaustic(p * 1.3 - slope * 0.4, t * 1.2) * 0.4;
        // Small wavelets, a few per metre: each facet tilts the light through it, so the window crinkles.
        vec2 q = p * 4.0 + slope * 1.5;
        float wav = sin(q.x * 1.3 + t * 2.4 + sin(q.y * 0.9 - t)) * sin(q.y * 1.7 - t * 2.0 + sin(q.x * 1.1 + t * 0.7));
        float facet = smoothstep(-0.6, 0.9, wav + slope.x * 0.3);
        vec3 sky = mix(vec3(0.3, 0.58, 0.66), vec3(0.85, 0.97, 0.95), smoothstep(0.72, 1.0, up));
        sky *= 0.55 + 0.6 * facet + 0.9 * rip;
        float sun = pow(max(0.0, dot(v, normalize(vec3(-0.3, 0.9, -0.2)))), 40.0);
        sky += vec3(1.0, 0.98, 0.9) * sun * 1.2;
        // Beyond the window the surface mirrors the water below, a little lighter where it ripples.
        vec3 mirror = mix(fogColor, vec3(0.02, 0.12, 0.15), 0.3) * (0.95 + 0.25 * rip + 0.1 * slope.y);
        vec3 col = mix(mirror, sky, window) + vec3(0.4, 0.75, 0.75) * rim * 0.3;
        // Far off, it fades into the water itself (the window less, being bright).
        float f = smoothstep(fogNear, fogFar * 1.6, dist);
        gl_FragColor = vec4(mix(col, fogColor, f * (1.0 - window * 0.55)), 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  const surface = new Mesh(surfaceGeometry, surfaceMaterial);
  surface.name = "Beach reef — surface from below";
  surface.position.y = water - 0.02;
  surface.frustumCulled = false;
  group.add(surface);

  // Shafts of light: tall quads round the eye, each turned to face it about the vertical, leaning
  // with the sun (refracted steeper), fading top, bottom, at their edges, close by and far off.
  const shaftGeometry = own(new PlaneGeometry(1, 1, 1, 1).translate(0, -0.5, 0));
  const seeds = new Float32Array(SHAFTS * 4);
  for (let i = 0; i < SHAFTS; i++) { seeds[i * 4] = rand(i, 1, 71); seeds[i * 4 + 1] = rand(i, 2, 71); seeds[i * 4 + 2] = rand(i, 3, 71); seeds[i * 4 + 3] = rand(i, 4, 71); }
  shaftGeometry.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 4));
  const shaftMaterial = own(new ShaderMaterial({
    uniforms: { ...uniforms, ...fogUniforms },
    transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWater;
      attribute vec4 aSeed;
      varying vec2 vUv;
      varying float vFade;
      varying float vDist;
      void main() {
        // A field of shafts 36 m across, wrapping round the eye so it never runs out.
        vec2 tile = vec2(36.0);
        vec2 at = aSeed.xy * tile;
        vec2 rel = mod(at - cameraPosition.xz + tile * 0.5, tile) - tile * 0.5;
        vec2 base = cameraPosition.xz + rel;
        float len = 9.0 + aSeed.z * 9.0;
        float width = 0.8 + aSeed.w * 2.2;
        vec2 lean = vec2(-0.32, -0.22);
        float y = position.y * len;
        vec3 world = vec3(base.x + lean.x * -y, uWater - 0.05 + y, base.y + lean.y * -y);
        // Face the eye about the vertical.
        vec2 toEye = normalize(cameraPosition.xz - world.xz + vec2(1e-4));
        vec2 side = vec2(-toEye.y, toEye.x);
        world.xz += side * position.x * width * (1.0 + 0.6 * -position.y);
        vUv = vec2(position.x + 0.5, -position.y);
        float sway = 0.55 + 0.45 * sin(uTime * (0.35 + aSeed.w * 0.4) + aSeed.x * 40.0);
        vDist = length(world - cameraPosition);
        vFade = sway * smoothstep(2.0, 6.0, length(rel));
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      varying vec2 vUv;
      varying float vFade;
      varying float vDist;
      void main() {
        float edge = 1.0 - abs(vUv.x - 0.5) * 2.0;
        float a = edge * edge * smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.35, 1.0, vUv.y));
        a *= vFade * (1.0 - smoothstep(fogNear, fogFar * 1.1, vDist)) * 0.16;
        gl_FragColor = vec4(vec3(0.7, 1.0, 0.92) * a, 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  const shafts = new InstancedMesh(shaftGeometry, shaftMaterial, SHAFTS);
  shafts.name = "Beach reef — light shafts";
  shafts.frustumCulled = false;
  group.add(shafts);

  // Bubbles: from vents among the reef (relative to its centre) rising to the surface, wobbling;
  // and a short trail from the eagle. All in the vertex shader: nothing to update but the time and the bird.
  const bubbleGeometry = own(new IcosahedronGeometry(1, 1));
  const bubbleMaterial = (trail: boolean) => own(new ShaderMaterial({
    uniforms: { ...uniforms, ...fogUniforms, uBird: { value: [0, 0, 0] }, uBase: { value: 0 } },
    transparent: true, depthWrite: false, blending: AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWater;
      uniform vec3 uBird;
      attribute vec4 aSeed;
      varying float vRim;
      varying float vDist;
      varying float vLife;
      void main() {
        ${trail ? `
        float rise = 2.2;
        float life = fract(uTime * (0.55 + aSeed.z * 0.4) + aSeed.w);
        vec3 origin = uBird + vec3((aSeed.x - 0.5) * 0.5, -0.2, (aSeed.y - 0.5) * 0.5);
        vec3 at = origin + vec3(sin(uTime * 3.0 + aSeed.x * 20.0) * 0.06, life * rise, cos(uTime * 2.6 + aSeed.y * 20.0) * 0.06);
        at.y = min(at.y, uWater - 0.05);
        float size = 0.025 + aSeed.z * 0.035;` : `
        float base = aSeed.y;
        float span = uWater - base;
        float life = fract(uTime * (0.07 + aSeed.z * 0.06) + aSeed.w);
        vec3 origin = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        vec3 at = vec3(origin.x, base + life * span, origin.z);
        at.x += sin(uTime * 2.2 + aSeed.x * 30.0 + life * 9.0) * 0.12 * life;
        at.z += cos(uTime * 1.9 + aSeed.x * 17.0 + life * 7.0) * 0.12 * life;
        float size = (0.03 + aSeed.z * 0.05) * (1.0 + life * 0.8);`}
        vLife = life;
        vec3 world = at + position * size;
        vec3 n = normalize(position);
        vec3 v = normalize(cameraPosition - world);
        vRim = 1.0 - abs(dot(n, v));
        vDist = length(world - cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${FOG_GLSL}
      varying float vRim;
      varying float vDist;
      varying float vLife;
      void main() {
        float a = (0.12 + pow(vRim, 2.0) * 0.8) * (1.0 - smoothstep(fogNear, fogFar, vDist)) * smoothstep(0.0, 0.06, vLife) * (1.0 - smoothstep(0.9, 1.0, vLife));
        gl_FragColor = vec4(vec3(0.85, 1.0, 1.0) * a * 0.6, 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  const bubbleSeeds = (n: number, salt: number, base: (i: number) => number) => {
    const s = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { s[i * 4] = rand(i, 1, salt); s[i * 4 + 1] = base(i); s[i * 4 + 2] = rand(i, 3, salt); s[i * 4 + 3] = rand(i, 4, salt); }
    return new InstancedBufferAttribute(s, 4);
  };
  const ventGeometry = own(bubbleGeometry.clone());
  const ventAt = (i: number) => vents[i % Math.max(1, vents.length)] ?? centre;
  ventGeometry.setAttribute("aSeed", bubbleSeeds(BUBBLES, 81, (i) => { const v = ventAt(i); return floor(v.x, v.z) + 0.2; }));
  const ventBubbles = new InstancedMesh(ventGeometry, bubbleMaterial(false), BUBBLES);
  ventBubbles.name = "Beach reef — bubbles";
  ventBubbles.frustumCulled = false;
  for (let i = 0; i < BUBBLES; i++) {
    const v = ventAt(i);
    const m = ventBubbles.instanceMatrix.array;
    // Only the translation is read (instanceMatrix[3]): the vent, relative to the reef's centre.
    m[i * 16] = 1; m[i * 16 + 5] = 1; m[i * 16 + 10] = 1; m[i * 16 + 15] = 1;
    m[i * 16 + 12] = v.x - centre.x + (rand(i, 9, 82) - 0.5) * 0.3; m[i * 16 + 13] = 0; m[i * 16 + 14] = v.z - centre.z + (rand(i, 10, 82) - 0.5) * 0.3;
  }
  group.add(ventBubbles);
  const trailGeometry = own(bubbleGeometry.clone());
  trailGeometry.setAttribute("aSeed", bubbleSeeds(TRAIL, 91, (i) => rand(i, 2, 91)));
  const trailMaterial = bubbleMaterial(true);
  const trail = new InstancedMesh(trailGeometry, trailMaterial, TRAIL);
  trail.name = "Beach reef — eagle's bubbles";
  trail.frustumCulled = false;
  group.add(trail);

  // The tint: a full-screen multiply that takes the red out, darker below and at the edges.
  const tintGeometry = own(new PlaneGeometry(2, 2));
  const tintMaterial = own(new ShaderMaterial({
    uniforms: { uDepth: { value: 0 } },
    transparent: true, depthTest: false, depthWrite: false,
    blending: CustomBlending, blendSrc: ZeroFactor, blendDst: SrcColorFactor,
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uDepth;
      varying vec2 vUv;
      void main() {
        float d = clamp(uDepth / 12.0, 0.0, 1.0);
        vec3 top = mix(vec3(0.78, 0.97, 0.98), vec3(0.6, 0.88, 0.95), d);
        vec3 low = mix(vec3(0.55, 0.82, 0.88), vec3(0.4, 0.68, 0.8), d);
        vec2 c = vUv - 0.5;
        float vignette = 1.0 - dot(c, c) * 0.9;
        gl_FragColor = vec4(mix(low, top, vUv.y) * vignette, 1.0);
      }`,
  }));
  const tint = new Mesh(tintGeometry, tintMaterial);
  tint.name = "Beach reef — water tint";
  tint.frustumCulled = false;
  tint.renderOrder = 9999;
  group.add(tint);

  // The seabed overlay: a grid draped on the floor over the reef and a margin, drawing pale sand
  // patches and darker rubble over the terrain, and the caustics; it fades out at its edge.
  const span = radius + 10, cells = Math.ceil(span * 2 / 1.0);
  const seabedGeometry = own(new BufferGeometry());
  const pos = new Float32Array((cells + 1) * (cells + 1) * 3);
  for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) {
    const x = -span + (i / cells) * span * 2, z = -span + (j / cells) * span * 2, k = (j * (cells + 1) + i) * 3;
    pos[k] = x; pos[k + 1] = floor(centre.x + x, centre.z + z) + 0.04; pos[k + 2] = z;
  }
  const index: number[] = [];
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const a = j * (cells + 1) + i, b = a + 1, c = a + cells + 1, d = c + 1;
    if (Math.hypot(-span + (i + 0.5) / cells * span * 2, -span + (j + 0.5) / cells * span * 2) > span) continue;
    index.push(a, c, b, b, c, d);
  }
  seabedGeometry.setAttribute("position", new Float32BufferAttribute(pos, 3));
  seabedGeometry.setIndex(index);
  const seabedMaterial = own(new ShaderMaterial({
    uniforms: { ...uniforms, ...fogUniforms, uSpan: { value: span } },
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec2 vLocal;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vLocal = position.xz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWater;
      uniform float uCaustic;
      uniform float uSpan;
      ${FOG_GLSL}
      ${CAUSTIC_GLSL}
      varying vec3 vWorld;
      varying vec2 vLocal;
      float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      void main() {
        float edge = 1.0 - smoothstep(uSpan * 0.7, uSpan, length(vLocal));
        float sand = smoothstep(0.52, 0.62, n(vWorld.xz / 4.0) * 0.7 + n(vWorld.xz / 1.3) * 0.3);
        float rubble = smoothstep(0.6, 0.72, n(vWorld.xz / 2.3 + 17.0)) * (1.0 - sand);
        float grain = 0.9 + 0.1 * n(vWorld.xz * 6.0);
        vec3 col = vec3(0.78, 0.72, 0.55) * grain * sand + vec3(0.2, 0.24, 0.17) * rubble;
        float a = (sand * 0.85 + rubble * 0.6) * edge;
        float depth = max(0.0, uWater - vWorld.y);
        float c = reefCaustic(vWorld.xz, uTime) * exp(-depth * 0.1) * uCaustic * edge;
        vec3 light = col * 0.75 * a + vec3(0.55, 0.8, 0.75) * c * 0.55;
        float fog = smoothstep(fogNear, fogFar, length(vWorld - cameraPosition));
        gl_FragColor = vec4(light, a) * (1.0 - fog);
        #include <colorspace_fragment>
      }`,
  }));
  const seabed = new Mesh(seabedGeometry, seabedMaterial);
  seabed.name = "Beach reef — seabed";
  seabed.frustumCulled = false;

  const water3 = { r: 0, g: 0, b: 0, near: 0, far: 0 };
  const mine = new Color();
  const keptColor = new Color();
  let kept: Kept | null = null;
  const bird = trailMaterial.uniforms.uBird!.value as number[];

  return {
    group, seabed,
    under(depth, at) {
      const fog = scene.fog instanceof Fog ? scene.fog : null;
      if (!kept) {
        // Kept by value (the colours) and by reference (the background object), to put back exactly.
        kept = { fog, color: keptColor, near: fog?.near ?? 0, far: fog?.far ?? 0, background: (scene.background as Color | Texture | null) ?? null };
        if (fog) kept.color.copy(fog.color);
      }
      waterFog(depth, water3);
      mine.setRGB(water3.r, water3.g, water3.b);
      if (fog) { fog.color.copy(mine); fog.near = water3.near; fog.far = water3.far; }
      scene.background = mine;
      fogUniforms.fogColor.value.copy(mine); fogUniforms.fogNear.value = water3.near; fogUniforms.fogFar.value = water3.far;
      tintMaterial.uniforms.uDepth!.value = depth;
      bird[0] = at.x; bird[1] = at.y; bird[2] = at.z;
      void camera;
    },
    surface() {
      if (!kept) return;
      if (kept.fog) { kept.fog.color.copy(kept.color); kept.fog.near = kept.near; kept.fog.far = kept.far; }
      scene.background = kept.background;
      kept = null;
    },
    dispose() {
      this.surface();
      ventBubbles.dispose(); trail.dispose(); shafts.dispose();
      for (const d of disposables) d.dispose();
    },
  };
}
