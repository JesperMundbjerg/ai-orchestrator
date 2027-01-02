// The building's own surfaces (floors, carpets, rugs, walls, sills) and the plain boxes that furnish it, as one geometry in
// the furniture's material: one draw call, built when the plan changes. Pure but for three's buffers.
import { BufferAttribute, BufferGeometry, Color } from "three";
import type { Vec2 } from "../spatial.ts";

/** The stuffs of furniture.glb, in its layers' order (scripts/blender/furniture_paint.py). */
export const STUFFS = ["weave", "boucle", "velvet", "leather", "knit", "oak", "walnut", "plaster", "carpet", "metal", "speckle", "rubber"] as const;
export type Stuff = (typeof STUFFS)[number];
/** How many metres one square of a stuff covers, along and across; the same numbers as in the file. */
export const METRES: Record<Stuff, [number, number]> = {
  weave: [0.3, 0.3], boucle: [0.34, 0.34], velvet: [0.4, 0.4], leather: [0.36, 0.36], knit: [0.36, 0.36], oak: [1.3, 0.42], walnut: [1.3, 0.42],
  plaster: [2, 2], carpet: [0.5, 0.5], metal: [0.4, 0.4], speckle: [0.6, 0.6], rubber: [0.6, 0.6],
};
/** Laid in pieces, which the shader cuts: long boards or square tiles (material.ts). Added to the layer. */
export const LAID = { no: 0, boards: 32, tiles: 64 } as const;

export interface Finish { stuff: Stuff; color: string; roughness: number; laid?: keyof typeof LAID; chamfer?: number; relief?: number }

const color = new Color();
/** A colour as the vertices carry it: the square root of its light. */
const tintOf = (hex: string): [number, number, number] => {
  color.set(hex);
  return [color.r, color.g, color.b].map((c) => Math.round(Math.sqrt(c) * 255)) as [number, number, number];
};

type V3 = [number, number, number];

/** A rug's lozenges are about this wide, metres, on every rug. */
const CELL = 0.46;

/** Gathers quads and triangles; positions are the office's own, in metres. */
export class Shell {
  private position: number[] = [];
  private normal: number[] = [];
  private uv: number[] = [];
  private colour: number[] = [];
  private stuff: number[] = [];
  private index: number[] = [];

  get triangles() { return this.index.length / 3; }

  /** A flat polygon, its corners counter-clockwise seen from where its normal points; `open`: how open each corner is to the light. */
  face(corners: V3[], normal: V3, uv: Vec2[], finish: Finish, open: number[] | number = 1, tint = tintOf(finish.color)) {
    const first = this.position.length / 3, metal = finish.stuff === "metal";
    corners.forEach((p, i) => {
      this.position.push(...p);
      this.normal.push(...normal.map((n) => Math.round(n * 127)), 0);
      this.uv.push(...uv[i]!);
      this.colour.push(...tint, Math.round((typeof open === "number" ? open : open[i]!) * 255));
      this.stuff.push(STUFFS.indexOf(finish.stuff) + LAID[finish.laid ?? "no"], Math.round(finish.roughness * 255), metal ? 255 : 0, Math.round((finish.relief ?? 1) * 255));
    });
    for (let i = 2; i < corners.length; i++) this.index.push(first, first + i - 1, first + i);
  }

  /** A level patch in a frame at `pos` turned by `yaw`, its boards or squares running with the frame. */
  flat(pos: Vec2, yaw: number, [x0, z0, x1, z1]: [number, number, number, number], y: number, finish: Finish, tint?: [number, number, number]) {
    const c = Math.cos(yaw), s = Math.sin(yaw), [along, across] = METRES[finish.stuff];
    const corners = ([[x0, z1], [x1, z1], [x1, z0], [x0, z0]] as Vec2[]);
    this.face(corners.map(([x, z]) => [pos[0] + x * c + z * s, y, pos[1] - x * s + z * c]), [0, 1, 0], corners.map(([x, z]) => finish.laid ? [x, z] : [x / along, z / across]), finish, 1, tint);
  }

  /** A box turned by `yaw`: its edges worn round by `chamfer`, its grain along its longest side, darker where it meets the floor. */
  box(at: V3, size: V3, yaw: number, finish: Finish) {
    const c = Math.cos(yaw), s = Math.sin(yaw), half = size.map((v) => v / 2) as V3, [along, across] = METRES[finish.stuff];
    const r = Math.min(finish.chamfer ?? 0, ...half.map((h) => h * 0.5)), tint = tintOf(finish.color);
    const grain = size.indexOf(Math.max(...size)), stands = at[1] - half[1] < 0.05;
    // Where on its stuff it is cut from: by its place, so that two alike differ; a wall's runs on from box to box.
    const cut: Vec2 = finish.stuff === "plaster" ? [0, 0] : [(Math.abs(at[0] * 3.7 + at[2] * 1.9 + at[1]) % 1), (Math.abs(at[0] * 1.3 + at[2] * 5.1 + at[1] * 7) % 1)];
    const world = ([x, y, z]: V3): V3 => [at[0] + x * c + z * s, at[1] + y, at[2] - x * s + z * c];
    const turned = ([x, y, z]: V3): V3 => [x * c + z * s, y, -x * s + z * c];
    const square = (p: V3, axis: number): Vec2 => {
      const others = [0, 1, 2].filter((a) => a !== axis), u = others.includes(grain) ? grain : others[0]!, v = others.find((a) => a !== u)!;
      return [p[u]! / along + cut[0], p[v]! / across + cut[1]];
    };
    const open = (p: V3) => (stands ? Math.min(1, 0.55 + (p[1] + half[1]) * 1.6) : 1);
    const put = (points: V3[], n: V3, axis: number) => {
      // Counter-clockwise from outside.
      const [p, q, t] = points as [V3, V3, V3], e = q.map((v, i) => v - p[i]!), f = t.map((v, i) => v - p[i]!);
      const facing = (e[1]! * f[2]! - e[2]! * f[1]!) * n[0] + (e[2]! * f[0]! - e[0]! * f[2]!) * n[1] + (e[0]! * f[1]! - e[1]! * f[0]!) * n[2];
      const ring = facing < 0 ? [...points].reverse() : points;
      this.face(ring.map(world), turned(n), ring.map((k) => square(k, axis)), finish, ring.map(open), tint);
    };
    for (let axis = 0; axis < 3; axis++) {
      const [a, b] = [0, 1, 2].filter((k) => k !== axis) as [number, number];
      for (const side of [-1, 1]) {
        // Nobody sees what stands on the floor from below.
        if (axis === 1 && side < 0 && stands) continue;
        const n: V3 = [0, 0, 0];
        n[axis] = side;
        const corner = (i: number, j: number): V3 => { const p: V3 = [0, 0, 0]; p[axis] = side * half[axis]!; p[a] = i * (half[a]! - r); p[b] = j * (half[b]! - r); return p; };
        // A tall standing side gets a row a little above the floor, for the shade there to end.
        const low = -half[1] + 0.28;
        if (stands && axis !== 1 && size[1] > 0.7) {
          const at2 = (i: number, y: number): V3 => { const p = corner(1, 1); p[axis === 0 ? 2 : 0] = i * (half[axis === 0 ? 2 : 0]! - r); p[1] = y; return p; };
          put([at2(-1, -half[1]), at2(1, -half[1]), at2(1, low), at2(-1, low)], n, axis);
          put([at2(-1, low), at2(1, low), at2(1, half[1] - r), at2(-1, half[1] - r)], n, axis);
        } else put([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], n, axis);
      }
      if (!r) continue;
      // The edges along this axis, and at the end of the last the corners between them.
      for (const i of [-1, 1]) for (const j of [-1, 1]) {
        const edge = (k: number, ofA: boolean): V3 => { const p: V3 = [0, 0, 0]; p[axis] = k * (half[axis]! - r); p[a] = i * (half[a]! - (ofA ? 0 : r)); p[b] = j * (half[b]! - (ofA ? r : 0)); return p; };
        const n: V3 = [0, 0, 0];
        n[a] = i * Math.SQRT1_2;
        n[b] = j * Math.SQRT1_2;
        put([edge(-1, true), edge(1, true), edge(1, false), edge(-1, false)], n, a);
      }
    }
    if (r) for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
      const k = 1 / Math.sqrt(3), [hx, hy, hz] = half;
      put([[x * hx, y * (hy - r), z * (hz - r)], [x * (hx - r), y * hy, z * (hz - r)], [x * (hx - r), y * (hy - r), z * hz]], [x * k, y * k, z * k], 1);
    }
  }

  /**
   * A flat-woven rug with wool's pile, `width` by `depth`: a bound edge, two borders, a field of lozenges, and a fringe at its two
   * ends. `colours`: ground, lozenges, their hearts, border.
   */
  rug(pos: Vec2, yaw: number, width: number, depth: number, y: number, colours: [string, string, string, string]) {
    const c = Math.cos(yaw), s = Math.sin(yaw), wool: Finish = { stuff: "carpet", color: "#ffffff", roughness: 1 }, tints = colours.map(tintOf), [along, across] = METRES.carpet;
    const world = (x: number, z: number, h = y): V3 => [pos[0] + x * c + z * s, h, pos[1] - x * s + z * c];
    const patch = (points: Vec2[], tint: [number, number, number]) => this.face(points.map(([x, z]) => world(x, z)), [0, 1, 0], points.map(([x, z]) => [x / along, z / across]), wool, 1, tint);
    const ring = (o: number, i: number, tint: [number, number, number]) => {
      const X = width / 2 - o, Z = depth / 2 - o, x = width / 2 - i, z = depth / 2 - i;
      patch([[-X, Z], [X, Z], [x, z], [-x, z]], tint);
      patch([[X, -Z], [-X, -Z], [-x, -z], [x, -z]], tint);
      patch([[X, Z], [X, -Z], [x, -z], [x, z]], tint);
      patch([[-X, -Z], [-X, Z], [-x, z], [-x, -z]], tint);
    };
    ring(0, 0.05, tints[3]!);
    ring(0.05, 0.14, tints[0]!);
    ring(0.14, 0.34, tints[3]!);
    ring(0.34, 0.4, tints[1]!);
    const w = width - 0.8, d = depth - 0.8, nx = Math.max(1, Math.round(w / CELL)), nz = Math.max(1, Math.round(d / CELL));
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const x0 = -w / 2 + (i * w) / nx, x1 = x0 + w / nx, z0 = -d / 2 + (j * d) / nz, z1 = z0 + d / nz, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
      const lozenge = tints[(i + j) % 2 ? 1 : 2]!, k = 0.45, hx = ((x1 - x0) / 2) * k, hz = ((z1 - z0) / 2) * k;
      patch([[x0, z1], [mx, z1], [x0, mz]], tints[0]!);
      patch([[mx, z1], [x1, z1], [x1, mz]], tints[0]!);
      patch([[x1, mz], [x1, z0], [mx, z0]], tints[0]!);
      patch([[mx, z0], [x0, z0], [x0, mz]], tints[0]!);
      // The lozenge's own ring, and its heart.
      const outer: Vec2[] = [[mx, z1], [x1, mz], [mx, z0], [x0, mz]], inner: Vec2[] = [[mx, mz + hz], [mx + hx, mz], [mx, mz - hz], [mx - hx, mz]];
      for (let e = 0; e < 4; e++) patch([outer[e]!, inner[e]!, inner[(e + 1) % 4]!, outer[(e + 1) % 4]!].reverse(), lozenge);
      patch(inner, tints[(i + j) % 2 ? 3 : 0]!);
    }
    // Its edge down to the floor, and the fringe: knotted ends of the warp.
    const edge: Vec2[] = [[-width / 2, depth / 2], [width / 2, depth / 2], [width / 2, -depth / 2], [-width / 2, -depth / 2]];
    edge.forEach((p, e) => {
      const q = edge[(e + 1) % 4]!, n: Vec2 = [(p[0] + q[0]) / width, (p[1] + q[1]) / depth];
      this.face([world(...p, 0), world(...q, 0), world(...q), world(...p)], [n[0] * c + n[1] * s, 0, -n[0] * s + n[1] * c], [[0, 0], [1, 0], [1, 0.03], [0, 0.03]], wool, 0.7, tints[3]!);
    });
    const thread: Finish = { stuff: "knit", color: "#eadfc8", roughness: 1 };
    for (const side of [-1, 1]) for (let i = 0, n = Math.round(width / 0.06); i < n; i++) {
      const x = -width / 2 + 0.03 + (i * (width - 0.06)) / (n - 1), lean = Math.sin(i * 12.9) * 0.018, far = 0.085 + Math.sin(i * 7.3) * 0.014, z = (side * depth) / 2;
      const points: Vec2[] = [[x - 0.007, z], [x + 0.007, z], [x + lean + 0.014, z + side * far], [x + lean - 0.014, z + side * far]];
      this.face((side > 0 ? [...points].reverse() : points).map(([a, b]) => world(a, b, 0.006)), [0, 1, 0], [[0, 0], [0.05, 0], [0.05, 0.3], [0, 0.3]], thread);
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.position), 3));
    g.setAttribute("normal", new BufferAttribute(new Int8Array(this.normal), 4, true));
    g.setAttribute("uv", new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute("color", new BufferAttribute(new Uint8Array(this.colour), 4, true));
    g.setAttribute("stuff", new BufferAttribute(new Uint8Array(this.stuff), 4, true));
    g.setIndex(new BufferAttribute(new Uint32Array(this.index), 1));
    return g;
  }
}
