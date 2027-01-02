// A soft round shadow under a person: a radial falloff in a small alpha texture, on a disc of radius 1 lying flat.
import { CircleGeometry, DataTexture, MeshBasicMaterial, RGBAFormat, type BufferGeometry } from "three";

export function shadowDisc(): BufferGeometry {
  const g = new CircleGeometry(1, 18).rotateX(-Math.PI / 2);
  g.deleteAttribute("normal");
  return g;
}

export function shadowMaterial(color = "#3a2a18", opacity = 0.5): { material: MeshBasicMaterial; alpha: DataTexture } {
  const size = 32, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2), a = Math.max(0, 1 - r);
    // An alpha map is read from its green.
    data.fill(Math.round(255 * a * a * (3 - 2 * a)), (y * size + x) * 4, (y * size + x) * 4 + 4);
  }
  const alpha = new DataTexture(data, size, size, RGBAFormat);
  alpha.needsUpdate = true;
  return { material: new MeshBasicMaterial({ color, alphaMap: alpha, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }), alpha };
}
