import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";

const MINIMUM_RADIUS = 13;
const MAXIMUM_RADIUS = 27;
/** How far the view shifts towards where the player aims. */
const LOOK_AHEAD_METERS = 1.8;

/**
 * Looks down on the player from a fixed angle. It leans a little towards the
 * aim, follows a teammate while the player is out, and shakes when it hurts.
 */
export class TopDownCamera {
  readonly camera: ArcRotateCamera;
  readonly #anchor: TransformNode;
  readonly #lookAhead = Vector3.Zero();
  readonly #position: Vector3;
  #shake = 0;
  #radius = 18;

  constructor(scene: Scene, player: AbstractMesh) {
    this.#anchor = new TransformNode("camera-anchor", scene);
    this.#position = player.position.clone();
    this.#anchor.position.copyFrom(this.#position);
    this.camera = new ArcRotateCamera(
      "top-down-camera",
      -Math.PI / 2,
      Math.PI / 4,
      this.#radius,
      this.#anchor.position,
      scene
    );
    this.camera.inputs.clear();
    this.camera.lockedTarget = this.#anchor;
    this.camera.checkCollisions = false;
    this.camera.upVector = Vector3.Up();
  }

  zoom(steps: number): void {
    this.#radius = Math.min(
      MAXIMUM_RADIUS,
      Math.max(MINIMUM_RADIUS, this.#radius + steps)
    );
  }

  shake(strength: number): void {
    this.#shake = Math.max(this.#shake, strength);
  }

  update(target: Vector3, aim: Vector3 | undefined, seconds: number): void {
    // Jumps (a respawn, another teammate) are followed at once.
    const isFar = Vector3.DistanceSquared(this.#position, target) > 64;
    Vector3.LerpToRef(
      this.#position,
      target,
      isFar ? 1 : Math.min(1, seconds * 18),
      this.#position
    );
    Vector3.LerpToRef(
      this.#lookAhead,
      aim?.scale(LOOK_AHEAD_METERS) ?? Vector3.ZeroReadOnly,
      Math.min(1, seconds * 3),
      this.#lookAhead
    );
    this.#shake = Math.max(0, this.#shake - seconds * 1.6);
    const wobble = (): number => (Math.random() - 0.5) * this.#shake;
    this.#anchor.position
      .copyFrom(this.#position)
      .addInPlace(this.#lookAhead)
      .addInPlaceFromFloats(wobble(), 0, wobble());
    this.camera.radius +=
      (this.#radius - this.camera.radius) * Math.min(1, seconds * 8);
  }
}
