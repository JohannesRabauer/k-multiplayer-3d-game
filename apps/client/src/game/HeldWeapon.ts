import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Scene } from "@babylonjs/core/scene";
import type { Weapon } from "@scooter-shooter/protocol";

/** Colour of each weapon's tracers, trim and pickup. */
export const WEAPON_COLORS: Readonly<Record<Weapon, string>> = {
  pistol: "#ffd657",
  shotgun: "#ff8c42",
  blaster: "#5dffb0"
};

/** Width, height and depth, then the position of each part. */
type Part = readonly [number, number, number, number, number, number];

const SHAPES: Readonly<
  Record<Weapon, { readonly dark: readonly Part[]; readonly trim: Part }>
> = {
  pistol: {
    dark: [
      [0.12, 0.13, 0.42, 0, 0, 0],
      [0.1, 0.22, 0.11, 0, -0.14, -0.1]
    ],
    trim: [0.13, 0.04, 0.2, 0, 0.05, 0.08]
  },
  shotgun: {
    dark: [
      [0.17, 0.12, 0.95, 0, 0, 0.18],
      [0.13, 0.18, 0.4, 0, -0.08, -0.35]
    ],
    trim: [0.21, 0.1, 0.26, 0, -0.08, 0.3]
  },
  blaster: {
    dark: [
      [0.18, 0.2, 0.7, 0, 0, 0.1],
      [0.1, 0.24, 0.12, 0, -0.18, -0.08]
    ],
    trim: [0.08, 0.08, 0.6, 0, 0.13, 0.16]
  }
};

/** Builds a weapon pointing along +Z, bright enough to be seen from above. */
export function buildWeapon(
  scene: Scene,
  weapon: Weapon,
  name: string
): TransformNode {
  const root = new TransformNode(`${name}-${weapon}`, scene);
  const paint = (hex: string, glow: number): StandardMaterial => {
    const id = `weapon-${hex}`;
    const existing = scene.getMaterialByName(id);
    if (existing instanceof StandardMaterial) {
      return existing;
    }
    const material = new StandardMaterial(id, scene);
    material.diffuseColor = Color3.FromHexString(hex);
    material.emissiveColor = Color3.FromHexString(hex).scale(glow);
    return material;
  };
  const shape = SHAPES[weapon];
  for (const [parts, material] of [
    [shape.dark, paint("#343a4a", 0.2)],
    [[shape.trim], paint(WEAPON_COLORS[weapon], 0.7)]
  ] as const) {
    for (const [width, height, depth, x, y, z] of parts) {
      const mesh = MeshBuilder.CreateBox(
        `${name}-weapon-part`,
        { width, height, depth },
        scene
      );
      mesh.position.set(x, y, z);
      mesh.material = material;
      mesh.parent = root;
      mesh.isPickable = false;
    }
  }
  return root;
}

/** The weapon in a player's right hand. */
export class HeldWeapon {
  readonly #scene: Scene;
  readonly #name: string;
  readonly #parent: AbstractMesh;
  #model: TransformNode | undefined;
  #weapon: Weapon | undefined;

  constructor(scene: Scene, parent: AbstractMesh, name: string) {
    this.#scene = scene;
    this.#parent = parent;
    this.#name = name;
    this.show("pistol");
  }

  get weapon(): Weapon {
    return this.#weapon ?? "pistol";
  }

  show(weapon: Weapon): void {
    if (weapon === this.#weapon) {
      return;
    }
    this.#weapon = weapon;
    this.#model?.dispose(false, false);
    this.#model = buildWeapon(this.#scene, weapon, this.#name);
    this.#model.parent = this.#parent;
    this.#model.position.set(0.47, 0.33, 0.75);
  }

  /** Pushes the weapon back; 0 is at rest. */
  setRecoil(amount: number): void {
    if (this.#model !== undefined) {
      this.#model.position.z = 0.75 - amount * 0.2;
    }
  }

  setVisible(isVisible: boolean): void {
    this.#model?.setEnabled(isVisible);
  }

  getMuzzlePosition(): Vector3 {
    const yaw = this.#parent.rotation.y;
    return this.#parent.position.add(
      new Vector3(
        Math.cos(yaw) * 0.47 + Math.sin(yaw) * 1.1,
        0.33,
        -Math.sin(yaw) * 0.47 + Math.cos(yaw) * 1.1
      )
    );
  }

  dispose(): void {
    this.#model?.dispose(false, false);
    this.#model = undefined;
  }
}
