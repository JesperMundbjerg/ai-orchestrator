// The soft dark patch under each tree and rock outside, where nothing casts a real shadow: one
// instanced draw of blended squares, lying along the ground, a little away from the sun, thinning
// out with distance. Drawn after everything solid and pulled a little towards the eye, so the land's
// facets do not cut into it.
import { DynamicDrawUsage, InstancedMesh, PlaneGeometry, ShaderMaterial, type Object3D } from "three";
import type { Place } from "../wilds/land.ts";
import { STEP, WAIST } from "./stand.ts";

/** Whole up to the first distance, gone by the second. */
export const SHADE_REACH: readonly [number, number] = [70, 112];
export const SHADE_ROOM = 1200;
/** How far each kind's patch goes out from its foot at size 1; other kinds have none. */
const RADIUS: Partial<Record<Place["kind"], number>> = { pine: 2.0, oak: 2.7, rock: 1.35 };
/** Away from the sun (WorldView's light stands at 14, 24, 10), as a share of the radius. */
const AWAY = [-0.23, -0.165] as const;

export class GroundShade {
  readonly mesh: InstancedMesh;
  private readonly root: Object3D;
  private readonly ground: (x: number, z: number) => number;
  private places: Place[] = [];
  /** Each place's patch, worked out once: its slope takes four heights of the land. */
  private readonly lying = new WeakMap<Place, Float32Array>();
  constructor(root: Object3D, ground: (x: number, z: number) => number) {
    this.root = root; this.ground = ground;
    const material = new ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: `
varying vec2 vAt; varying float vStrength;
void main() {
  vAt = uv * 2.0 - 1.0;
  vec4 eye = viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
  float d = length(eye.xyz);
  vStrength = 0.46 * (1.0 - smoothstep(${SHADE_REACH[0].toFixed(1)}, ${SHADE_REACH[1].toFixed(1)}, d));
  gl_Position = projectionMatrix * eye;
  vec4 nearer = projectionMatrix * vec4(eye.xyz * (1.0 - min(0.45, d * 0.2) / d), 1.0);
  gl_Position.z = nearer.z / nearer.w * gl_Position.w;
}`,
      fragmentShader: `
varying vec2 vAt; varying float vStrength;
void main() {
  float r = length(vAt);
  float a = vStrength * (1.0 - smoothstep(0.1, 1.0, r));
  if (a < 0.004) discard;
  gl_FragColor = vec4(0.012, 0.022, 0.012, a);
  #include <colorspace_fragment>
}`,
    });
    this.mesh = new InstancedMesh(new PlaneGeometry(2, 2).rotateX(-Math.PI / 2), material, SHADE_ROOM);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.name = "flora ground shade"; this.mesh.count = 0; this.mesh.frustumCulled = false;
    root.add(this.mesh);
  }
  plant(places: readonly Place[]): void { this.places = places.filter((p) => RADIUS[p.kind]); }
  look(x: number, y: number, z: number): void {
    this.mesh.count = 0;
    for (const p of this.places) {
      if (this.mesh.count >= SHADE_ROOM) break;
      if (Math.hypot(p.x - x, p.y + WAIST - y, p.z - z) > SHADE_REACH[1] + STEP) continue;
      let m = this.lying.get(p);
      if (!m) this.lying.set(p, m = this.lie(p));
      this.mesh.instanceMatrix.array.set(m, this.mesh.count++ * 16);
    }
    const a = this.mesh.instanceMatrix;
    a.clearUpdateRanges(); a.addUpdateRange(0, this.mesh.count * 16); a.needsUpdate = true;
  }
  private lie(p: Place): Float32Array {
    const r = RADIUS[p.kind]! * p.size, x = p.x + AWAY[0] * r, z = p.z + AWAY[1] * r, h = r * 0.6;
    const e = this.ground(x + h, z), w = this.ground(x - h, z), s = this.ground(x, z + h), n = this.ground(x, z - h);
    // Its own x and z axes along the land; up only keeps the matrix whole.
    return new Float32Array([r, (e - w) / 2 / 0.6, 0, 0, 0, 1, 0, 0, 0, (s - n) / 2 / 0.6, r, 0, x, (e + w + s + n) / 4 + 0.03, z, 1]);
  }
  dispose(): void {
    this.root.remove(this.mesh); this.mesh.dispose();
    this.mesh.geometry.dispose(); (this.mesh.material as ShaderMaterial).dispose();
  }
}
