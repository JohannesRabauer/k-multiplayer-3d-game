import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Scalar } from "@babylonjs/core/Maths/math.scalar";
import { Vector2, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { DEFAULT_GAME_CONFIG } from "@scooter-shooter/game-config";
import {
  DASH,
  MAX_MOVE_STEP_MS,
  PICKUP_EFFECTS,
  VEHICLE_SPEED_MULTIPLIER,
  getVehicleExit,
  resolveMovement,
  resolveVehicleMovement,
  type CircleObstacle
} from "@scooter-shooter/simulation";

const VEHICLE_TURN_RATE_RADIANS_PER_SECOND = 3.4;
/** Height of the capsule centre above the floor. */
const CAPSULE_CENTER_HEIGHT = 1.2;

export interface VehiclePose {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

/**
 * Moves the local player (on foot or in their car) with the same collision
 * code the host runs. The walls, buildings and parked cars the player sees
 * are therefore exactly the ones that stop them: there is no second, slightly
 * different physics world to snag on, and online prediction agrees with the
 * authoritative simulation.
 */
export class LocalPlayerController {
  readonly #camera: ArcRotateCamera;
  readonly #getCircles: () => readonly CircleObstacle[];
  readonly #keys = new Set<string>();
  readonly #mesh: AbstractMesh;
  readonly #movementInput = Vector2.Zero();
  readonly #observer: Observer<Scene>;
  /** Movement since it was last reported, so the host repeats it exactly. */
  #reported = { x: 0, z: 0, dashMs: 0, totalMs: 0 };
  #dashRemainingMs = 0;
  #dashReadyAtMs = 0;
  #speed = 0;
  /** Set while a speed pickup works. */
  isBoosted = false;
  /** Set while the player is out of the round. */
  isFrozen = false;
  #vehicleYaw: number | undefined;

  constructor(
    scene: Scene,
    mesh: AbstractMesh,
    camera: ArcRotateCamera,
    getCircles: () => readonly CircleObstacle[] = () => []
  ) {
    this.#camera = camera;
    this.#mesh = mesh;
    this.#getCircles = getCircles;

    // Collisions are resolved by the shared simulation, not by Babylon.
    this.#mesh.checkCollisions = false;

    window.addEventListener("keydown", this.#onKeyDown);
    window.addEventListener("keyup", this.#onKeyUp);
    window.addEventListener("blur", this.#onBlur);

    this.#observer = scene.onBeforeRenderObservable.add(() => {
      this.#update(
        Math.min(scene.getEngine().getDeltaTime(), MAX_MOVE_STEP_MS) / 1_000
      );
    });
  }

  setMoveInput(x: number, y: number): void {
    const input = new Vector2(x, y);
    const magnitude = input.length();
    if (magnitude <= DEFAULT_GAME_CONFIG.movement.inputDeadZone) {
      this.#movementInput.setAll(0);
      return;
    }

    if (magnitude > DEFAULT_GAME_CONFIG.movement.maximumInputMagnitude) {
      input.normalize();
    }
    this.#movementInput.copyFrom(input);
  }

  /**
   * The average world-space direction and the dash time since the last call,
   * which is what the host needs to repeat this movement on its side.
   */
  takeMotion(): {
    readonly x: number;
    readonly z: number;
    readonly dashMs: number;
  } {
    const { dashMs, totalMs, x, z } = this.#reported;
    this.#reported = { x: 0, z: 0, dashMs: 0, totalMs: 0 };
    return totalMs === 0
      ? { x: 0, z: 0, dashMs: 0 }
      : { x: x / totalMs, z: z / totalMs, dashMs };
  }

  /** Current speed in metres per second, for the walking animation. */
  get speed(): number {
    return this.#speed;
  }

  /** Starts a dash if it is ready; returns whether it did. */
  dash(nowMs: number): boolean {
    if (this.isFrozen || this.isDriving() || nowMs < this.#dashReadyAtMs) {
      return false;
    }
    this.#dashRemainingMs = DASH.durationMs;
    this.#dashReadyAtMs = nowMs + DASH.cooldownMs;
    return true;
  }

  /** From 0 (just used) to 1 (ready). */
  getDashCharge(nowMs: number): number {
    return Scalar.Clamp(
      1 - (this.#dashReadyAtMs - nowMs) / DASH.cooldownMs,
      0,
      1
    );
  }

  isDriving(): boolean {
    return this.#vehicleYaw !== undefined;
  }

  /** Where the car being driven is, or undefined on foot. */
  getVehiclePose(): VehiclePose | undefined {
    return this.#vehicleYaw === undefined
      ? undefined
      : {
          x: this.#mesh.position.x,
          z: this.#mesh.position.z,
          yaw: this.#vehicleYaw
        };
  }

  /** Gets in: the player is carried at the car's position from now on. */
  enterVehicle(car: VehiclePose): void {
    this.#vehicleYaw = car.yaw;
    this.#mesh.position.set(car.x, CAPSULE_CENTER_HEIGHT, car.z);
  }

  /** Gets out beside the car and returns where the car is left standing. */
  exitVehicle(): VehiclePose | undefined {
    if (this.#vehicleYaw === undefined) {
      return undefined;
    }
    const car: VehiclePose = {
      x: this.#mesh.position.x,
      z: this.#mesh.position.z,
      yaw: this.#vehicleYaw
    };
    this.#vehicleYaw = undefined;
    const exit = getVehicleExit(car.x, car.z, car.yaw, this.#getCircles());
    this.#mesh.position.set(exit.x, CAPSULE_CENTER_HEIGHT, exit.z);
    return car;
  }

  getPosition(): Vector3 {
    return this.#mesh.position;
  }

  dispose(scene: Scene): void {
    window.removeEventListener("keydown", this.#onKeyDown);
    window.removeEventListener("keyup", this.#onKeyUp);
    window.removeEventListener("blur", this.#onBlur);
    scene.onBeforeRenderObservable.remove(this.#observer);
  }

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    this.#keys.add(event.code);
  };

  readonly #onKeyUp = (event: KeyboardEvent): void => {
    this.#keys.delete(event.code);
  };

  readonly #onBlur = (): void => {
    this.#keys.clear();
    this.#movementInput.setAll(0);
  };

  #update(deltaSeconds: number): void {
    const keyboardX =
      Number(this.#keys.has("KeyD") || this.#keys.has("ArrowRight")) -
      Number(this.#keys.has("KeyA") || this.#keys.has("ArrowLeft"));
    const keyboardY =
      Number(this.#keys.has("KeyW") || this.#keys.has("ArrowUp")) -
      Number(this.#keys.has("KeyS") || this.#keys.has("ArrowDown"));

    const input =
      keyboardX === 0 && keyboardY === 0
        ? this.#movementInput.clone()
        : new Vector2(keyboardX, keyboardY).normalize();

    const cameraForward = this.#camera
      .getForwardRay()
      .direction.multiplyByFloats(1, 0, 1);
    if (cameraForward.lengthSquared() === 0) {
      return;
    }
    cameraForward.normalize();

    const cameraRight = Vector3.Cross(Vector3.Up(), cameraForward).normalize();
    const movement = cameraForward
      .scale(input.y)
      .addInPlace(cameraRight.scale(input.x));

    const dashMs =
      this.#vehicleYaw === undefined
        ? Math.min(this.#dashRemainingMs, deltaSeconds * 1_000)
        : 0;
    this.#dashRemainingMs -= dashMs;
    if (dashMs > 0 && movement.lengthSquared() === 0) {
      // Dashing from a standstill goes where the player looks.
      const facing = this.#mesh.rotation.y;
      movement.set(Math.sin(facing), 0, Math.cos(facing));
    }

    const hasMovement = !this.isFrozen && movement.lengthSquared() > 0;
    this.#reported.totalMs += deltaSeconds * 1_000;
    if (hasMovement) {
      movement.normalize();
      this.#reported.x += movement.x * deltaSeconds * 1_000;
      this.#reported.z += movement.z * deltaSeconds * 1_000;
      this.#reported.dashMs += dashMs;
      if (this.#vehicleYaw !== undefined) {
        const targetAngle = Math.atan2(movement.x, movement.z);
        const delta = Math.atan2(
          Math.sin(targetAngle - this.#vehicleYaw),
          Math.cos(targetAngle - this.#vehicleYaw)
        );
        const maximumTurn = VEHICLE_TURN_RATE_RADIANS_PER_SECOND * deltaSeconds;
        this.#vehicleYaw += Scalar.Clamp(delta, -maximumTurn, maximumTurn);
      }
    }

    // The mesh position is the source of truth, so a respawn or a
    // correction by the host applied from outside is picked up here.
    const fromX = this.#mesh.position.x;
    const fromZ = this.#mesh.position.z;
    const distance =
      DEFAULT_GAME_CONFIG.movement.speedMetersPerSecond *
      (this.#vehicleYaw !== undefined
        ? VEHICLE_SPEED_MULTIPLIER
        : this.isBoosted
          ? PICKUP_EFFECTS.speedMultiplier
          : 1) *
      (deltaSeconds + (dashMs / 1_000) * (DASH.speedMultiplier - 1));
    const toX = fromX + (hasMovement ? movement.x * distance : 0);
    const toZ = fromZ + (hasMovement ? movement.z * distance : 0);

    const resolved =
      this.#vehicleYaw === undefined
        ? resolveMovement(fromX, fromZ, toX, toZ, this.#getCircles())
        : resolveVehicleMovement(
            fromX,
            fromZ,
            toX,
            toZ,
            this.#vehicleYaw,
            this.#getCircles()
          );
    this.#mesh.position.set(resolved.x, CAPSULE_CENTER_HEIGHT, resolved.z);
    if (deltaSeconds > 0) {
      this.#speed =
        Math.hypot(resolved.x - fromX, resolved.z - fromZ) / deltaSeconds;
    }
  }
}
