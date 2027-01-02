// Every piece of furniture in the office as one mesh: one draw call for all of them and one for their shadows, which simple
// stand-ins cast. A piece has one version at every distance, so nothing swaps as you come closer.
import { BatchedMesh, Color, Frustum, Matrix4, Sphere, Vector3, type Camera, type MeshStandardMaterial } from "three";
import { furnitureMaterial } from "./material.ts";
import { piece, type FurnitureModel } from "./model.ts";
import type { Placed } from "./placed.ts";

const matrix = new Matrix4(), color = new Color(), frustum = new Frustum();

export class FurnitureBatch extends BatchedMesh {
  private readonly ids = new Map<string, { near: number; cast: number; round: Sphere }>();
  private readonly standing: Array<{ id: number; near: number; cast: number; round: Sphere; visible: boolean }> = [];
  private readonly seen = new Matrix4();
  private casting = false;

  constructor(model: FurnitureModel) {
    const ranges = Object.values(model.models), sum = (a: number, b: number) => ranges.reduce((n, r) => n + r[a]! + r[b]!, 0);
    super(64, sum(1, 5), sum(3, 7), furnitureMaterial(model, true));
    this.name = "furniture";
    this.castShadow = this.receiveShadow = true;
    // look() tests each piece against the view, and only when the view has moved; they are too few for sorting to pay.
    this.sortObjects = this.frustumCulled = this.perObjectFrustumCulled = false;
    this.raycast = () => {};
    for (const [name, r] of Object.entries(model.models)) {
      const near = piece(model, r.slice(0, 4));
      near.computeBoundingSphere();
      this.ids.set(name, { near: this.addGeometry(near), cast: this.addGeometry(piece(model, r.slice(4))), round: near.boundingSphere! });
    }
  }

  /** Stands these in the office, in place of what stood there. */
  furnish(pieces: readonly Placed[]) {
    for (const s of this.standing) this.deleteInstance(s.id);
    this.standing.length = 0;
    this.seen.elements[15] = NaN;
    if (pieces.length > this.maxInstanceCount) this.setInstanceCount(pieces.length);
    for (const { model, pos, yaw, y = 0, color: own = "#ffffff" } of pieces) {
      const shape = this.ids.get(model);
      if (!shape) continue;
      const id = this.addInstance(shape.near);
      this.setMatrixAt(id, matrix.makeRotationY(yaw).setPosition(pos[0], y, pos[1]));
      this.setColorAt(id, color.set(own));
      this.standing.push({ id, near: shape.near, cast: shape.cast, round: new Sphere(shape.round.center.clone().applyAxisAngle(UP, yaw).add(new Vector3(pos[0], y, pos[1])), shape.round.radius), visible: true });
    }
  }

  private look(camera: Camera) {
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (matrix.equals(this.seen)) return;
    this.seen.copy(matrix);
    frustum.setFromProjectionMatrix(matrix);
    for (const s of this.standing) {
      const visible = frustum.intersectsSphere(s.round);
      if (visible !== s.visible) this.setVisibleAt(s.id, (s.visible = visible));
    }
  }

  override onBeforeRender(...args: Parameters<BatchedMesh["onBeforeRender"]>) {
    if (!this.casting) this.look(args[2]);
    super.onBeforeRender(...args);
  }

  override onBeforeShadow(...args: Parameters<BatchedMesh["onBeforeShadow"]>) {
    this.casting = true;
    for (const s of this.standing) {
      this.setGeometryIdAt(s.id, s.cast);
      if (!s.visible) this.setVisibleAt(s.id, true);
    }
    super.onBeforeShadow(...args);
    for (const s of this.standing) {
      this.setGeometryIdAt(s.id, s.near);
      if (!s.visible) this.setVisibleAt(s.id, false);
    }
    this.casting = false;
  }

  override dispose() {
    (this.material as MeshStandardMaterial).dispose();
    return super.dispose();
  }
}
const UP = new Vector3(0, 1, 0);
