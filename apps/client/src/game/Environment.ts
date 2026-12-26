import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";

import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Scene } from "@babylonjs/core/scene";

import type { BlocktownMap } from "./createBlocktown";

export const DAYTIMES = ["day", "sunset", "night"] as const;
export type Daytime = (typeof DAYTIMES)[number];

interface Mood {
  readonly sky: string;
  readonly ambient: string;
  readonly ambientIntensity: number;
  readonly sun: string;
  readonly sunIntensity: number;
  readonly sunDirection: readonly [number, number, number];
  readonly shadow: number;
  readonly lamps: number;
  readonly windows: number;
}

const MOODS: Readonly<Record<Daytime, Mood>> = {
  day: {
    sky: "#8fd0f5",
    ambient: "#eaf4ff",
    ambientIntensity: 0.5,
    sun: "#fff3d6",
    sunIntensity: 0.62,
    sunDirection: [-0.6, -1, 0.4],
    shadow: 0.75,
    lamps: 0.1,
    windows: 0.15
  },
  sunset: {
    sky: "#f59a6b",
    ambient: "#ffd2c2",
    ambientIntensity: 0.45,
    sun: "#ffb066",
    sunIntensity: 0.75,
    sunDirection: [-1, -0.75, 0.3],
    shadow: 0.7,
    lamps: 0.7,
    windows: 0.7
  },
  night: {
    sky: "#131c43",
    ambient: "#8fa6ff",
    ambientIntensity: 0.55,
    sun: "#b9c8ff",
    sunIntensity: 0.45,
    sunDirection: [0.5, -1, 0.5],
    shadow: 0.6,
    lamps: 1,
    windows: 0.95
  }
};

const GLOW_THRESHOLD = 0.6;

/** Light, sky, shadows and glow for one time of day. */
export class Environment {
  readonly #glow: GlowLayer;
  readonly #shadows: ShadowGenerator;

  constructor(scene: Scene, map: BlocktownMap, daytime: Daytime) {
    const mood = MOODS[daytime];
    scene.clearColor = Color4.FromColor3(Color3.FromHexString(mood.sky));
    scene.fogMode = Scene.FOGMODE_LINEAR;
    scene.fogColor = Color3.FromHexString(mood.sky);
    scene.fogStart = 34;
    scene.fogEnd = 78;

    const ambient = new HemisphericLight("sky-light", Vector3.Up(), scene);
    ambient.diffuse = Color3.FromHexString(mood.ambient);
    ambient.groundColor = Color3.FromHexString(mood.ambient).scale(0.45);
    ambient.intensity = mood.ambientIntensity;

    const sun = new DirectionalLight(
      "sun",
      new Vector3(...mood.sunDirection),
      scene
    );
    sun.diffuse = Color3.FromHexString(mood.sun);
    sun.intensity = mood.sunIntensity;
    sun.position = new Vector3(...mood.sunDirection).scale(-30);
    // A narrow range keeps the shadow depth precise enough for small things.
    sun.shadowMinZ = 1;
    sun.shadowMaxZ = 100;

    map.lampMaterial.emissiveColor = Color3.FromHexString("#ffe9a8").scale(
      mood.lamps
    );
    map.windowMaterial.emissiveColor = Color3.FromHexString("#ffcf70").scale(
      mood.windows
    );

    this.#shadows = new ShadowGenerator(1024, sun);
    this.#shadows.usePercentageCloserFiltering = true;
    this.#shadows.filteringQuality = ShadowGenerator.QUALITY_LOW;
    this.#shadows.setDarkness(1 - mood.shadow);
    this.#shadows.bias = 0.0015;
    this.#shadows.normalBias = 0.02;
    for (const floor of map.floors) {
      floor.receiveShadows = true;
    }
    for (const block of map.blocks) {
      this.#shadows.addShadowCaster(block);
    }

    this.#glow = new GlowLayer("glow", scene, {
      blurKernelSize: 24,
      mainTextureRatio: 0.35
    });
    // Only real light sources glow. Characters, cars and name plates are
    // slightly self-lit too, and would blur.
    this.#glow.customEmissiveColorSelector = (
      _mesh,
      _subMesh,
      material,
      result
    ) => {
      if (
        material instanceof StandardMaterial &&
        material.diffuseTexture === null &&
        material.emissiveTexture === null
      ) {
        const { b, g, r } = material.emissiveColor;
        if (Math.max(r, g, b) > GLOW_THRESHOLD) {
          result.set(r, g, b, material.alpha);
          return;
        }
      }
      result.set(0, 0, 0, material.alpha);
    };
    this.#glow.intensity = daytime === "day" ? 0.35 : 0.7;
  }

  /** Lets a character or car throw a shadow; disposing it is noticed. */
  addShadow(node: TransformNode): void {
    for (const mesh of node.getChildMeshes()) {
      this.#shadows.addShadowCaster(mesh, false);
      mesh.onDisposeObservable.addOnce(() => {
        this.#shadows.removeShadowCaster(mesh, false);
      });
    }
  }

  setReduced(isReduced: boolean): void {
    this.#glow.isEnabled = !isReduced;
  }
}
