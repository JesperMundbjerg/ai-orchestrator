// The sand's close detail, which the terrain's 4 m facets can't carry: one mesh draped exactly
// over the terrain round the courts (its 1 m quads split as the terrain's cells are, on ground()'s
// heights), textured once with a painted canvas: grain, wind ripples, raked run-off, churned and
// footprinted courts, trails of prints to the water, and the scenery's shadows (the wilds draw no
// shadow maps). The same canvas is the bump map, so ripples, rake lines and prints catch the light.
// Its vertex colour darkens the sand at the water and its alpha fades it into the terrain's sand.
import { BufferGeometry, CanvasTexture, Float32BufferAttribute, SRGBColorSpace } from "three";
import { COURT, COURTS, frameU, frameV, sandWeight, toWorldX, toWorldZ } from "./region.ts";
import { BOARDWALK } from "./scenery.ts";
import { seeded, SUN_SHIFT, type Caster } from "./sceneryParts.ts";

/** The draped sand's extent in the region's frame (a multiple of the terrain's 4 m cells). */
export const SAND = { minX: -32, maxX: 24, minZ: -28, maxZ: 28 };
/** The texture's size in pixels: 56 m across, about 2.7 cm a pixel. */
const S = 2048;
const WATER = -0.8;

/** The draped mesh: positions in the region's frame on the world's ground (plus `lift`). */
export function sandGeometry(ground: (x: number, z: number) => number, lift = 0.008): BufferGeometry {
  const nx = SAND.maxX - SAND.minX, nz = SAND.maxZ - SAND.minZ, W = nx + 1;
  const pos = new Float32Array(W * (nz + 1) * 3), uv = new Float32Array(W * (nz + 1) * 2), col = new Float32Array(W * (nz + 1) * 4);
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = SAND.minX + i, z = SAND.minZ + j, y = ground(x, z), k = j * W + i;
    pos.set([x, y + lift, z], k * 3);
    uv.set([i / nx, 1 - j / nz], k * 2);
    // Fade out over the last 4 m of the extent, and wherever the terrain's sand gives way to grass.
    const edge = Math.min(i, nx - i, j, nz - j) / 4;
    const a = Math.min(1, edge) * Math.min(1, sandWeight(toWorldX(x, z), toWorldZ(x, z), y) * 1.25);
    // Damp sand darker within 30 cm of the water, and a pale line of dried foam at its edge.
    const damp = Math.max(0, Math.min(1, 1 - (y - WATER) / 0.3)), foam = Math.max(0, 1 - Math.abs(y - WATER - 0.05) / 0.04);
    const shade = 1 - 0.42 * damp + 0.25 * foam;
    col.set([shade, shade * (1 - 0.03 * damp), shade * (1 - 0.06 * damp), a], k * 4);
  }
  // Each 1 m quad split along the same diagonal as the terrain's cells ((x+1, z) to (x, z+1)), so
  // every triangle lies in one terrain facet's plane: no gaps, no poking through.
  const index: number[] = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
    // Split along a–d: the terrain's cell diagonal, seen in the region's turned frame.
    index.push(a, c, d, a, d, b);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  g.setAttribute("color", new Float32BufferAttribute(col, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** The sand's painted texture, given the shadows to bake in. Built once, on the main thread. */
export function sandTexture(casters: readonly Caster[]): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const g = canvas.getContext("2d")!;
  const ppm = S / (SAND.maxX - SAND.minX);
  const px = (x: number) => (x - SAND.minX) * ppm, pz = (z: number) => (z - SAND.minZ) * ppm;
  let n = 0;
  const r = () => seeded(n++, 77);

  // Base tone, and broad soft patches lighter and darker, as wind sorts the sand.
  g.fillStyle = "#dcc59c";
  g.fillRect(0, 0, S, S);
  for (let k = 0; k < 260; k++) {
    const x = r() * S, y = r() * S, rad = 40 + r() * 220, light = r() > 0.5;
    const grad = g.createRadialGradient(x, y, 0, x, y, rad);
    grad.addColorStop(0, light ? "rgba(246, 230, 200, 0.22)" : "rgba(176, 146, 104, 0.16)");
    grad.addColorStop(1, "rgba(220, 197, 156, 0)");
    g.fillStyle = grad;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }

  // Wind ripples, running roughly along the shore (x), every 9 to 13 cm, wandering and forking.
  const ripple = (y0: number, phase: number, amp: number) => {
    g.beginPath();
    for (let x = -10; x <= S + 10; x += 8) {
      const y = y0 + Math.sin(x * 0.0061 + phase) * amp + Math.sin(x * 0.021 + phase * 2.3) * amp * 0.35;
      if (x === -10) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
  };
  g.lineCap = "round";
  for (let y0 = -40, k = 0; y0 < S + 40; y0 += ppm * (0.09 + r() * 0.04), k++) {
    const phase = k * 0.21 + Math.sin(k * 0.05) * 2, amp = 8 + 6 * Math.sin(k * 0.031);
    g.lineWidth = 1.6; g.strokeStyle = "rgba(150, 120, 80, 0.30)"; ripple(y0 + 1.6, phase, amp);
    g.lineWidth = 1.2; g.strokeStyle = "rgba(255, 244, 220, 0.38)"; ripple(y0, phase, amp);
  }

  // The courts and their run-off: raked smooth (the rake's tines in arcs), then churned and printed.
  for (const c of COURTS) {
    const cx = frameU(c.x, c.z), cz = frameV(c.x, c.z);
    // The court in plan here (the frame): its width along x, its length along z.
    const L = COURT.halfWidth, Wd = COURT.half;
    // Raked: rub the ripples out over the court and 3 m round it, then comb.
    g.fillStyle = "rgba(220, 197, 156, 0.86)";
    roundRect(g, px(cx - L - 3), pz(cz - Wd - 2.6), (2 * L + 6) * ppm, (2 * Wd + 5.2) * ppm, 2 * ppm);
    g.lineWidth = 1.3;
    for (let pass = 0; pass < 9; pass++) {
      const ox = cx + (pass % 2 ? 1 : -1) * 0.6, oz = cz - Wd - 2.5 + pass * 2.5;
      for (let tine = 0; tine < 14; tine++) {
        const rad = (1.6 + tine * 0.06) * ppm;
        g.strokeStyle = tine % 2 ? "rgba(255, 240, 212, 0.35)" : "rgba(140, 110, 72, 0.28)";
        g.beginPath(); g.arc(px(ox), pz(oz), rad, -0.2 + pass * 0.4, 1.8 + pass * 0.4); g.stroke();
      }
    }
    // Churned: darker, dug-up patches where the players move most (near the net, either back court).
    for (let k = 0; k < 90; k++) {
      const side = r() > 0.5 ? 1 : -1, along = side * (0.8 + r() ** 0.8 * (Wd - 0.6)), across = (r() - 0.5) * 2 * (L - 0.3);
      const x = px(cx + across), y = pz(cz + along), rad = (0.25 + r() * 0.9) * ppm;
      const grad = g.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, "rgba(168, 136, 94, 0.30)"); grad.addColorStop(0.7, "rgba(190, 160, 118, 0.14)"); grad.addColorStop(1, "rgba(200, 170, 130, 0)");
      g.fillStyle = grad; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    // Dive marks: long scuffs with a thrown-up lip.
    for (let k = 0; k < 7; k++) {
      const x = cx + (r() - 0.5) * 2 * (L - 0.5), z = cz + (r() - 0.5) * 2 * (Wd - 1), a = r() * Math.PI * 2;
      scuff(g, px(x), pz(z), a, (1.2 + r() * 0.8) * ppm, 0.32 * ppm);
    }
    // Footprints, hundreds, thickest round the players' usual places.
    for (let k = 0; k < 520; k++) {
      const side = r() > 0.5 ? 1 : -1, hot = r() < 0.6;
      const along = side * (hot ? (r() < 0.5 ? 1.2 + r() * 1.5 : 5 + r() * 2.5) : 0.4 + r() * (Wd + 1));
      const across = (r() - 0.5) * 2 * (hot ? L * 0.85 : L + 1.2);
      foot(g, px(cx + across), pz(cz + along), r() * Math.PI * 2, r() > 0.5, ppm);
    }
    // A soft groove beside each tape, where it presses into the sand.
    g.strokeStyle = "rgba(120, 95, 62, 0.35)"; g.lineWidth = 3;
    g.strokeRect(px(cx - L), pz(cz - Wd) + 2, 2 * L * ppm, 2 * Wd * ppm);
  }

  // Trails of prints: from the boardwalk's foot to each court, from the courts to the water, and
  // along the shore.
  const foot0 = BOARDWALK.to;
  trail(g, px, pz, ppm, [[foot0[0], foot0[1]], [3, 12], [0.5, 4], [1, -6]], r);
  trail(g, px, pz, ppm, [[foot0[0], foot0[1]], [12, 13], [16, 6]], r);
  trail(g, px, pz, ppm, [[-12, 6], [-17, 4], [-21, 2.5], [-25, 1]], r);
  trail(g, px, pz, ppm, [[-25, -26], [-25.5, -12], [-24.5, 2], [-25, 18], [-24, 27]], r);
  trail(g, px, pz, ppm, [[-13, -12], [-17, -16], [-17.5, -22]], r);

  // Shadows, thrown away from the sun and soft at the edges.
  for (const c of casters) {
    const k = c.dark ?? 1;
    if (c.kind === "line") {
      const x0 = px(c.x), y0 = pz(c.z), x1 = px(c.x + SUN_SHIFT.x * c.h), y1 = pz(c.z + SUN_SHIFT.z * c.h);
      g.strokeStyle = `rgba(92, 72, 48, ${0.34 * k})`; g.lineWidth = c.r * 2 * ppm; g.lineCap = "round";
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      continue;
    }
    const x = px(c.x + SUN_SHIFT.x * c.h), y = pz(c.z + SUN_SHIFT.z * c.h), rad = c.r * ppm * 1.15;
    if (x < -rad || y < -rad || x > S + rad || y > S + rad) continue;
    if (c.kind === "crown") {
      // A palm's crown: a star of frond shadows round a dark heart.
      g.fillStyle = `rgba(92, 72, 48, ${0.2 * k})`;
      for (let f = 0; f < 11; f++) {
        const a = f * 0.571 + c.x, len = rad * (0.75 + seeded(f, Math.round(c.x * 10)) * 0.35);
        g.beginPath(); g.moveTo(x, y);
        g.quadraticCurveTo(x + Math.cos(a + 0.25) * len * 0.6, y + Math.sin(a + 0.25) * len * 0.6, x + Math.cos(a) * len, y + Math.sin(a) * len);
        g.quadraticCurveTo(x + Math.cos(a - 0.25) * len * 0.6, y + Math.sin(a - 0.25) * len * 0.6, x, y);
        g.fill();
      }
    }
    const grad = g.createRadialGradient(x, y, 0, x, y, rad);
    grad.addColorStop(0, `rgba(92, 72, 48, ${(c.kind === "crown" ? 0.25 : 0.42) * k})`);
    grad.addColorStop(0.65, `rgba(92, 72, 48, ${(c.kind === "crown" ? 0.12 : 0.3) * k})`);
    grad.addColorStop(1, "rgba(92, 72, 48, 0)");
    g.fillStyle = grad; g.beginPath(); g.ellipse(x, y, rad, rad * 0.85, 0.6, 0, Math.PI * 2); g.fill();
  }

  // Grain: speckle every pixel a little, with the odd dark and bright grain.
  const img = g.getImageData(0, 0, S, S), d = img.data;
  let h = 0x9e3779b9;
  for (let i = 0; i < d.length; i += 4) {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    const u = (h >>> 0) / 4294967296, v = (u - 0.5) * 22 + (u > 0.985 ? -40 : u < 0.012 ? 30 : 0);
    d[i] = d[i]! + v; d[i + 1] = d[i + 1]! + v * 0.95; d[i + 2] = d[i + 2]! + v * 0.85;
  }
  g.putImageData(img, 0, 0);

  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath(); g.roundRect(x, y, w, h, r); g.fill();
}

/** One bare footprint: a dished heel and ball, toes, its lip lit on the sun's side. */
function foot(g: CanvasRenderingContext2D, x: number, y: number, a: number, left: boolean, ppm: number) {
  g.save();
  g.translate(x, y); g.rotate(a); if (left) g.scale(-1, 1);
  const L = 0.25 * ppm, W = 0.09 * ppm;
  g.fillStyle = "rgba(250, 236, 208, 0.45)";
  g.beginPath(); g.ellipse(-0.6, -0.9, W * 1.15, L * 0.58, 0.08, 0, Math.PI * 2); g.fill();
  g.fillStyle = "rgba(140, 108, 70, 0.42)";
  g.beginPath(); g.ellipse(0, L * 0.18, W * 0.8, L * 0.3, 0.05, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.ellipse(W * 0.1, -L * 0.22, W, L * 0.3, 0.12, 0, Math.PI * 2); g.fill();
  g.fillStyle = "rgba(128, 98, 62, 0.4)";
  for (let k = 0; k < 4; k++) { g.beginPath(); g.arc(-W * 0.6 + k * W * 0.42, -L * 0.6 + Math.abs(k - 1) * 1.2, W * (k === 0 ? 0.32 : 0.22), 0, Math.PI * 2); g.fill(); }
  g.restore();
}

/** A dive's long scuff: a dug furrow with a pale heap thrown up at its end. */
function scuff(g: CanvasRenderingContext2D, x: number, y: number, a: number, len: number, w: number) {
  g.save(); g.translate(x, y); g.rotate(a);
  const grad = g.createLinearGradient(0, -w, 0, w);
  grad.addColorStop(0, "rgba(150, 118, 78, 0)"); grad.addColorStop(0.5, "rgba(150, 118, 78, 0.42)"); grad.addColorStop(1, "rgba(150, 118, 78, 0)");
  g.fillStyle = grad; g.beginPath(); g.ellipse(0, 0, len / 2, w, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = "rgba(250, 236, 210, 0.4)"; g.beginPath(); g.ellipse(len / 2, 0, w * 0.8, w * 1.2, 0, 0, Math.PI * 2); g.fill();
  g.restore();
}

/** Left and right prints along a path of plan points, about 70 cm a stride. */
function trail(g: CanvasRenderingContext2D, px: (x: number) => number, pz: (z: number) => number, ppm: number, path: number[][], r: () => number) {
  let left = false;
  for (let s = 0; s + 1 < path.length; s++) {
    const [x0, z0] = path[s]!, [x1, z1] = path[s + 1]!, length = Math.hypot(x1! - x0!, z1! - z0!), steps = Math.max(1, Math.round(length / 0.36));
    const a = Math.atan2(z1! - z0!, x1! - x0!);
    for (let k = 0; k < steps; k++) {
      const t = k / steps, side = left ? -0.11 : 0.11;
      const x = x0! + (x1! - x0!) * t - Math.sin(a) * side, z = z0! + (z1! - z0!) * t + Math.cos(a) * side;
      foot(g, px(x), pz(z), a + Math.PI / 2 + (r() - 0.5) * 0.3, left, ppm);
      left = !left;
    }
  }
}
