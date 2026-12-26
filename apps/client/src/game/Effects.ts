import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";

const TRACER_MS = 130;
const TRACER_POOL = 40;
const DEBRIS_POOL = 90;
const GRAVITY = 14;

interface Tracer {
  readonly beam: Mesh;
  readonly flash: Mesh;
  endsAtMs: number;
}

interface Debris {
  readonly mesh: Mesh;
  readonly velocity: Vector3;
  bornAtMs: number;
  endsAtMs: number;
}

/**
 * Tracers, sparks, bursts of cubes and rising numbers. Everything comes from
 * fixed pools, so a busy fight costs no more memory than a quiet one.
 */
export class Effects {
  readonly #scene: Scene;
  readonly #overlay: HTMLElement;
  readonly #observer: Observer<Scene>;
  readonly #tracers: Tracer[] = [];
  readonly #debris: Debris[] = [];
  readonly #materials = new Map<string, StandardMaterial>();
  #nextTracer = 0;
  #nextDebris = 0;
  #lastUpdateMs = performance.now();
  /** Set on slow devices: shots stay visible, decoration goes. */
  isReduced = false;

  constructor(scene: Scene, overlay: HTMLElement) {
    this.#scene = scene;
    this.#overlay = overlay;
    for (let index = 0; index < TRACER_POOL; index += 1) {
      const beam = MeshBuilder.CreateBox("tracer", { size: 1 }, scene);
      const flash = MeshBuilder.CreateSphere(
        "tracer-flash",
        { diameter: 0.42, segments: 6 },
        scene
      );
      this.#tracers.push({ beam, flash, endsAtMs: 0 });
    }
    for (let index = 0; index < DEBRIS_POOL; index += 1) {
      this.#debris.push({
        mesh: MeshBuilder.CreateBox("debris", { size: 1 }, scene),
        velocity: Vector3.Zero(),
        bornAtMs: 0,
        endsAtMs: 0
      });
    }
    for (const mesh of [
      ...this.#tracers.flatMap(({ beam, flash }) => [beam, flash]),
      ...this.#debris.map(({ mesh: cube }) => cube)
    ]) {
      mesh.isPickable = false;
      mesh.setEnabled(false);
    }
    this.#observer = scene.onBeforeRenderObservable.add(() => {
      this.#update(performance.now());
    });
  }

  /** Draws one shot from the muzzle to where it ended. */
  tracer(from: Vector3, to: Vector3, colorHex: string, hasHit: boolean): void {
    const tracer = this.#tracers[this.#nextTracer];
    this.#nextTracer = (this.#nextTracer + 1) % TRACER_POOL;
    const length = Vector3.Distance(from, to);
    if (tracer === undefined || length < 0.05) {
      return;
    }
    const material = this.#material(colorHex);
    tracer.beam.material = material;
    tracer.flash.material = material;
    Vector3.LerpToRef(from, to, 0.5, tracer.beam.position);
    tracer.beam.lookAt(to);
    tracer.beam.scaling.set(0.07, 0.07, length);
    tracer.flash.position.copyFrom(from);
    tracer.beam.setEnabled(true);
    tracer.flash.setEnabled(true);
    tracer.endsAtMs = performance.now() + TRACER_MS;
    this.burst(to, hasHit ? "#ffffff" : colorHex, hasHit ? 6 : 3, 3);
  }

  /** Throws a handful of small cubes into the air. */
  burst(at: Vector3, colorHex: string, count: number, speed: number): void {
    const nowMs = performance.now();
    const material = this.#material(colorHex);
    for (let index = 0; index < (this.isReduced ? 1 : count); index += 1) {
      const piece = this.#debris[this.#nextDebris];
      this.#nextDebris = (this.#nextDebris + 1) % DEBRIS_POOL;
      if (piece === undefined) {
        return;
      }
      const angle = Math.random() * Math.PI * 2;
      const force = speed * (0.4 + Math.random() * 0.6);
      piece.velocity.set(
        Math.cos(angle) * force,
        force * (0.6 + Math.random()),
        Math.sin(angle) * force
      );
      piece.mesh.position.copyFrom(at);
      piece.mesh.material = material;
      piece.mesh.scaling.setAll(0.08 + Math.random() * 0.06 * speed * 0.4);
      piece.mesh.setEnabled(true);
      piece.bornAtMs = nowMs;
      piece.endsAtMs = nowMs + 350 + Math.random() * 350;
    }
  }

  /** Lets a short text rise from a place in the arena. */
  floatText(at: Vector3, text: string, kind: string): void {
    const engine = this.#scene.getEngine();
    const camera = this.#scene.activeCamera;
    if (camera === null) {
      return;
    }
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const point = Vector3.Project(
      at,
      Matrix.IdentityReadOnly,
      this.#scene.getTransformMatrix(),
      camera.viewport.toGlobal(width, height)
    );
    const element = document.createElement("span");
    element.className = "float-text";
    element.dataset.kind = kind;
    element.textContent = text;
    element.style.left = `${String((point.x / width) * 100 + (Math.random() - 0.5) * 2)}%`;
    element.style.top = `${String((point.y / height) * 100)}%`;
    this.#overlay.append(element);
    window.setTimeout(() => {
      element.remove();
    }, 800);
  }

  dispose(): void {
    this.#scene.onBeforeRenderObservable.remove(this.#observer);
    this.#overlay.replaceChildren();
  }

  #material(colorHex: string): StandardMaterial {
    let material = this.#materials.get(colorHex);
    if (material === undefined) {
      material = new StandardMaterial(`effect-${colorHex}`, this.#scene);
      material.emissiveColor = Color3.FromHexString(colorHex);
      material.disableLighting = true;
      this.#materials.set(colorHex, material);
    }
    return material;
  }

  #update(nowMs: number): void {
    const seconds = Math.min(0.05, (nowMs - this.#lastUpdateMs) / 1_000);
    this.#lastUpdateMs = nowMs;
    for (const tracer of this.#tracers) {
      if (tracer.endsAtMs === 0) {
        continue;
      }
      const left = (tracer.endsAtMs - nowMs) / TRACER_MS;
      if (left <= 0) {
        tracer.endsAtMs = 0;
        tracer.beam.setEnabled(false);
        tracer.flash.setEnabled(false);
        continue;
      }
      tracer.beam.scaling.x = 0.08 * left;
      tracer.beam.scaling.y = 0.08 * left;
      tracer.flash.scaling.setAll(left);
    }
    for (const piece of this.#debris) {
      if (piece.endsAtMs === 0) {
        continue;
      }
      if (nowMs >= piece.endsAtMs) {
        piece.endsAtMs = 0;
        piece.mesh.setEnabled(false);
        continue;
      }
      piece.velocity.y -= GRAVITY * seconds;
      piece.mesh.position.addInPlace(piece.velocity.scale(seconds));
      if (piece.mesh.position.y < 0.1) {
        piece.mesh.position.y = 0.1;
        piece.velocity.scaleInPlace(0.5);
        piece.velocity.y = Math.abs(piece.velocity.y);
      }
      piece.mesh.rotation.x += seconds * 9;
      piece.mesh.rotation.y += seconds * 7;
    }
  }
}
