// A small builder for the beach's baked, vertex-coloured geometry: every solid of the region is
// added here once and merged into one geometry (one draw call). Parts are placed through a frame
// (a Matrix4), so a court's pieces are written in the court's own frame and land in the region's.
import { BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry, Matrix4, Quaternion, SphereGeometry, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export type V3 = [number, number, number];
const UP = new Vector3(0, 1, 0);

export class Parts {
  private list: BufferGeometry[] = [];
  /** Where the next parts are placed: the region's frame (identity), or a court's, or a palm's. */
  frame = new Matrix4();
  private color = new Color();

  /** Adds a geometry already shaped and placed in the current frame, in one colour. */
  add(g: BufferGeometry, hex: string | Color) {
    const raw = g.index ? g.toNonIndexed() : g;
    if (raw !== g) g.dispose();
    raw.deleteAttribute("uv");
    raw.deleteAttribute("normal");
    raw.applyMatrix4(this.frame);
    const n = raw.getAttribute("position").count, colors = new Float32Array(n * 3);
    const c = typeof hex === "string" ? this.color.set(hex) : hex;
    for (let i = 0; i < colors.length; i += 3) c.toArray(colors, i);
    raw.setAttribute("color", new Float32BufferAttribute(colors, 3));
    this.list.push(raw);
    return raw;
  }
  /** A box centred at `at`, `size` across, turned by `yaw` about y. */
  box(at: V3, size: V3, hex: string, yaw = 0) {
    const g = new BoxGeometry(size[0], size[1], size[2]);
    if (yaw) g.rotateY(yaw);
    g.translate(at[0], at[1], at[2]);
    return this.add(g, hex);
  }
  /** A round member from a to b (radius ra at a, rb at b). */
  rod(a: V3, b: V3, ra: number, hex: string, sides = 6, rb = ra) {
    const d = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), length = d.length();
    const g = new CylinderGeometry(rb, ra, length, sides, 1, false);
    g.applyQuaternion(new Quaternion().setFromUnitVectors(UP, d.normalize()));
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    return this.add(g, hex);
  }
  /** An upright cylinder standing on `at` (its foot), `h` tall. */
  post(at: V3, h: number, r: number, hex: string, sides = 8) {
    return this.rod(at, [at[0], at[1] + h, at[2]], r, hex, sides);
  }
  cone(at: V3, r: number, h: number, hex: string, sides = 8, open = false) {
    const g = new ConeGeometry(r, h, sides, 1, open);
    g.translate(at[0], at[1] + h / 2, at[2]);
    return this.add(g, hex);
  }
  blob(at: V3, size: V3, hex: string, detail = 0, tilt = 0) {
    const g = new IcosahedronGeometry(1, detail);
    g.scale(size[0], size[1], size[2]);
    if (tilt) g.rotateX(tilt);
    g.translate(at[0], at[1], at[2]);
    return this.add(g, hex);
  }
  ball(at: V3, r: number, hex: string, w = 8, h = 6) {
    const g = new SphereGeometry(r, w, h);
    g.translate(at[0], at[1], at[2]);
    return this.add(g, hex);
  }
  /** A flat, two-sided-by-material ribbon through points, `width` across (perpendicular to `side`). */
  ribbon(points: V3[], width: number[], side: V3, hex: string) {
    const pos: number[] = [];
    const s = new Vector3(...side).normalize();
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i]!, b = points[i + 1]!, wa = width[i]! / 2, wb = width[i + 1]! / 2;
      const a0 = [a[0] - s.x * wa, a[1] - s.y * wa, a[2] - s.z * wa], a1 = [a[0] + s.x * wa, a[1] + s.y * wa, a[2] + s.z * wa];
      const b0 = [b[0] - s.x * wb, b[1] - s.y * wb, b[2] - s.z * wb], b1 = [b[0] + s.x * wb, b[1] + s.y * wb, b[2] + s.z * wb];
      pos.push(...a0, ...b0, ...a1, ...a1, ...b0, ...b1);
    }
    return this.tris(pos, hex);
  }
  /** Raw triangles (x, y, z per corner), in the current frame. */
  tris(pos: number[], hex: string | Color) {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(pos, 3));
    return this.add(g, hex);
  }
  /** Runs `draw` with the frame moved to `at`, turned by `yaw` about y; restores it after. */
  at(at: V3, yaw: number, draw: () => void) {
    const was = this.frame.clone();
    this.frame.multiply(new Matrix4().makeRotationY(yaw).setPosition(at[0], at[1], at[2]));
    draw();
    this.frame.copy(was);
  }
  /** Shadows baked into the sand, in the region's frame (see Caster). */
  casters: Caster[] = [];
  /** A shadow for something at (x, z) of the current frame. */
  cast(kind: Caster["kind"], x: number, z: number, h: number, r: number, dark = 1) {
    const p = new Vector3(x, 0, z).applyMatrix4(this.frame);
    this.casters.push({ kind, x: p.x, z: p.z, h, r, dark });
  }
  get count() { return this.list.length; }
  finish(): BufferGeometry {
    const out = mergeGeometries(this.list)!;
    this.list.forEach((p) => p.dispose());
    this.list = [];
    out.computeVertexNormals();
    out.computeBoundingSphere();
    return out;
  }
}

/** A deterministic random in [0, 1) from integers: the drawing's scatter is the same in every run. */
export function seeded(i: number, salt: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(salt, 668265263) ^ 0x2be4c;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * A shadow baked into the sand (the wilds draw no shadow maps): a soft round blot `r` across at
 * height `h` above the sand, or a line from (x, z) up to `h`. The sand painter (scenerySand.ts)
 * throws each away from the scene's sun, the directional light at (14, 24, 10).
 */
export interface Caster { kind: "blot" | "line" | "crown"; x: number; z: number; h: number; r: number; dark?: number }
/** Plan offset of a shadow per metre of height, away from the sun (at 14, 24, 10), in the region's turned frame (region.ts). */
export const SUN_SHIFT = { x: -10 / 24, z: 14 / 24 };
