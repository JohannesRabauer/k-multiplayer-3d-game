import { Color3 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Scene } from "@babylonjs/core/scene";
import type { PickupKind } from "@scooter-shooter/protocol";
import { PICKUP_SPOTS } from "@scooter-shooter/simulation";

import { buildWeapon, WEAPON_COLORS } from "./HeldWeapon";

export const PICKUP_COLORS: Readonly<Record<PickupKind, string>> = {
  health: "#5be37d",
  shield: "#57c7ff",
  speed: "#f4e04d",
  shotgun: WEAPON_COLORS.shotgun,
  blaster: WEAPON_COLORS.blaster
};

export const PICKUP_LABELS: Readonly<Record<PickupKind, string>> = {
  health: "+50 health",
  shield: "Shield",
  speed: "Speed boost",
  shotgun: "Shotgun",
  blaster: "Blaster"
};

interface ShownPickup {
  readonly kind: PickupKind;
  readonly model: TransformNode;
}

/** Shows what lies around in the arena: turning, bobbing and easy to spot. */
export class PickupRenderer {
  readonly #scene: Scene;
  readonly #shown = new Map<number, ShownPickup>();
  readonly #pads: Mesh[] = [];

  constructor(scene: Scene) {
    this.#scene = scene;
    for (const [index, spot] of PICKUP_SPOTS.entries()) {
      const pad = MeshBuilder.CreateCylinder(
        `pickup-pad-${String(index)}`,
        { diameter: 1.7, height: 0.05, tessellation: 24 },
        scene
      );
      pad.position.set(spot.x, 0.16, spot.z);
      pad.material = this.#paint(
        PICKUP_COLORS[spot.kinds[0] ?? "health"],
        0.35
      );
      pad.isPickable = false;
      this.#pads.push(pad);
    }
  }

  get items(): readonly { readonly spot: number; readonly kind: PickupKind }[] {
    return [...this.#shown].map(([spot, { kind }]) => ({ spot, kind }));
  }

  setItems(
    items: readonly { readonly spot: number; readonly kind: PickupKind }[]
  ): void {
    const wanted = new Map(items.map(({ kind, spot }) => [spot, kind]));
    for (const [spot, shown] of this.#shown) {
      if (wanted.get(spot) !== shown.kind) {
        shown.model.dispose(false, false);
        this.#shown.delete(spot);
      }
    }
    for (const [spot, kind] of wanted) {
      const place = PICKUP_SPOTS[spot];
      if (place === undefined || this.#shown.has(spot)) {
        continue;
      }
      const model = this.#build(kind, `pickup-${String(spot)}`);
      model.position.set(place.x, 1, place.z);
      this.#shown.set(spot, { kind, model });
    }
  }

  update(nowMs: number): void {
    for (const [spot, { model }] of this.#shown) {
      model.rotation.y = nowMs / 700 + spot;
      model.position.y = 1 + Math.sin(nowMs / 350 + spot) * 0.16;
    }
  }

  dispose(): void {
    this.setItems([]);
    for (const pad of this.#pads) {
      pad.dispose();
    }
  }

  #build(kind: PickupKind, name: string): TransformNode {
    if (kind === "shotgun" || kind === "blaster") {
      const weapon = buildWeapon(this.#scene, kind, name);
      weapon.scaling.setAll(1.7);
      return weapon;
    }
    const root = new TransformNode(name, this.#scene);
    const add = (mesh: Mesh, alpha = 1): Mesh => {
      mesh.parent = root;
      mesh.isPickable = false;
      mesh.material = this.#paint(PICKUP_COLORS[kind], 0.75, alpha);
      return mesh;
    };
    if (kind === "health") {
      const cross = { height: 0.28, depth: 0.28 };
      add(MeshBuilder.CreateBox(name, { ...cross, width: 0.85 }, this.#scene));
      add(
        MeshBuilder.CreateBox(name, { ...cross, width: 0.85 }, this.#scene)
      ).rotation.z = Math.PI / 2;
    } else if (kind === "shield") {
      add(
        MeshBuilder.CreateSphere(
          name,
          { diameter: 0.95, segments: 10 },
          this.#scene
        ),
        0.45
      );
      add(
        MeshBuilder.CreateSphere(
          name,
          { diameter: 0.4, segments: 8 },
          this.#scene
        )
      );
    } else {
      // A lightning bolt out of two slanted bars.
      for (const side of [-1, 1]) {
        const bar = add(
          MeshBuilder.CreateBox(
            name,
            { width: 0.2, height: 0.65, depth: 0.2 },
            this.#scene
          )
        );
        bar.position.set(side * 0.11, side * 0.24, 0);
        bar.rotation.z = -0.55;
      }
    }
    return root;
  }

  #paint(hex: string, glow: number, alpha = 1): StandardMaterial {
    const id = `pickup-${hex}-${String(glow)}-${String(alpha)}`;
    const existing = this.#scene.getMaterialByName(id);
    if (existing instanceof StandardMaterial) {
      return existing;
    }
    const material = new StandardMaterial(id, this.#scene);
    material.diffuseColor = Color3.FromHexString(hex);
    material.emissiveColor = Color3.FromHexString(hex).scale(glow);
    material.specularColor = Color3.Black();
    material.alpha = alpha;
    return material;
  }
}
