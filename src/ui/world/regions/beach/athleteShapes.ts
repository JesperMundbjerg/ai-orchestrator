// The ball and the sand a player throws up, built once and shared by every rally.
import { BufferAttribute, BufferGeometry, Color, IcosahedronGeometry, SphereGeometry } from "three";
import { BALL_R } from "./rally.ts";

const BALL_COLORS = ["#f2c12e", "#1d4fa3", "#f6f4ee"].map((h) => new Color(h));
/**
 * The ball: three-colour curved panels, like the beach balls in play: each of the six faces of a
 * cube projected on the sphere carries three stripes, each face turned against its neighbours.
 */
export function ballGeometry(): BufferGeometry {
  const g = new SphereGeometry(BALL_R, 18, 12).toNonIndexed();
  g.deleteAttribute("uv");
  const pos = g.getAttribute("position"), n = pos.count, color = new Float32Array(n * 3);
  for (let t = 0; t < n; t += 3) {
    // Colour each triangle by its centre.
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 3; k++) { x += pos.getX(t + k); y += pos.getY(t + k); z += pos.getZ(t + k); }
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    const [major, a, c] = ax >= ay && ax >= az ? [x, y, z] : ay >= az ? [y, z, x] : [z, x, y];
    // Alternate the stripes' direction from face to face, so the panels interlock.
    const across = (major > 0) === (ax >= ay && ax >= az ? true : ay >= az) ? a : c;
    const stripe = Math.min(2, Math.floor(((across / Math.abs(major)) + 1) * 1.5));
    const col = BALL_COLORS[stripe === 1 ? 2 : stripe === 0 ? 0 : 1]!;
    for (let k = 0; k < 3; k++) col.toArray(color, (t + k) * 3);
  }
  g.setAttribute("color", new BufferAttribute(color, 3));
  return g;
}

/** One clod of sand in a puff, a unit across. */
export function clodGeometry(): BufferGeometry {
  const g = new IcosahedronGeometry(0.5, 0);
  g.deleteAttribute("uv");
  return g;
}

/** Triangles in a geometry. */
export const triangles = (g: BufferGeometry) => Math.floor((g.index ? g.index.count : g.getAttribute("position").count) / 3);
