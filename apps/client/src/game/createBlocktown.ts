import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import {
  BLUE_SPAWNS,
  PARKING_SLOTS,
  RED_SPAWNS
} from "@scooter-shooter/simulation";

export interface BlocktownMap {
  /** Large flat surfaces that show shadows. */
  readonly floors: readonly AbstractMesh[];
  /** Solid blocks that throw shadows. */
  readonly blocks: readonly AbstractMesh[];
  readonly lampMaterial: StandardMaterial;
  readonly windowMaterial: StandardMaterial;
}

interface BoxDefinition {
  readonly color: keyof ReturnType<typeof createMaterials>;
  readonly height: number;
  readonly name: string;
  readonly position: Vector3;
  readonly width: number;
  readonly depth: number;
}

function createMaterials(scene: Scene) {
  const createMaterial = (name: string, color: string): StandardMaterial => {
    const material = new StandardMaterial(name, scene);
    material.diffuseColor = Color3.FromHexString(color);
    material.specularColor = Color3.Black();
    return material;
  };

  return {
    asphalt: createMaterial("blocktown-asphalt", "#394867"),
    blue: createMaterial("blocktown-blue", "#57c7ff"),
    brick: createMaterial("blocktown-brick", "#d97757"),
    concrete: createMaterial("blocktown-concrete", "#d9d7cc"),
    grass: createMaterial("blocktown-grass", "#52b788"),
    red: createMaterial("blocktown-red", "#ff557c"),
    roof: createMaterial("blocktown-roof", "#754668"),
    bay: createMaterial("blocktown-bay", "#4d5d7e"),
    line: createMaterial("blocktown-line", "#f4f1de"),
    sidewalk: createMaterial("blocktown-sidewalk", "#9aa5b1")
  };
}

export function createBlocktown(scene: Scene): BlocktownMap {
  const root = new TransformNode("blocktown", scene);
  const materials = createMaterials(scene);
  const collisionMeshes: AbstractMesh[] = [];

  const createBox = (definition: BoxDefinition): AbstractMesh => {
    const mesh = MeshBuilder.CreateBox(
      definition.name,
      {
        depth: definition.depth,
        height: definition.height,
        width: definition.width
      },
      scene
    );
    mesh.position.copyFrom(definition.position);
    mesh.material = materials[definition.color];
    mesh.parent = root;
    mesh.checkCollisions = true;
    mesh.freezeWorldMatrix();
    collisionMeshes.push(mesh);
    return mesh;
  };

  createBox({
    color: "grass",
    depth: 36,
    height: 0.4,
    name: "ground",
    position: new Vector3(0, -0.2, 0),
    width: 48
  });

  createBox({
    color: "asphalt",
    depth: 10,
    height: 0.06,
    name: "main-road",
    position: new Vector3(0, 0.03, 0),
    width: 48
  });
  createBox({
    color: "asphalt",
    depth: 36,
    height: 0.06,
    name: "cross-road",
    position: new Vector3(0, 0.04, 0),
    width: 10
  });
  createBox({
    color: "sidewalk",
    depth: 14,
    height: 0.12,
    name: "central-plaza",
    position: new Vector3(0, 0.08, 0),
    width: 14
  });

  const buildings: readonly BoxDefinition[] = [
    {
      color: "brick",
      depth: 8,
      height: 6,
      name: "building-north-west",
      position: new Vector3(-14, 3, 11),
      width: 10
    },
    {
      color: "concrete",
      depth: 8,
      height: 8,
      name: "building-north-east",
      position: new Vector3(14, 4, 11),
      width: 10
    },
    {
      color: "concrete",
      depth: 8,
      height: 7,
      name: "building-south-west",
      position: new Vector3(-14, 3.5, -11),
      width: 10
    },
    {
      color: "brick",
      depth: 8,
      height: 5,
      name: "building-south-east",
      position: new Vector3(14, 2.5, -11),
      width: 10
    }
  ];
  buildings.forEach(createBox);

  const cover: readonly BoxDefinition[] = [
    {
      color: "concrete",
      depth: 1,
      height: 1.25,
      name: "cover-west-north",
      position: new Vector3(-8, 0.625, 3),
      width: 4
    },
    {
      color: "concrete",
      depth: 1,
      height: 1.25,
      name: "cover-west-south",
      position: new Vector3(-8, 0.625, -3),
      width: 4
    },
    {
      color: "concrete",
      depth: 1,
      height: 1.25,
      name: "cover-east-north",
      position: new Vector3(8, 0.625, 3),
      width: 4
    },
    {
      color: "concrete",
      depth: 1,
      height: 1.25,
      name: "cover-east-south",
      position: new Vector3(8, 0.625, -3),
      width: 4
    },
    {
      color: "sidewalk",
      depth: 3,
      height: 1,
      name: "plaza-cover-north",
      position: new Vector3(0, 0.5, 4.5),
      width: 1.2
    },
    {
      color: "sidewalk",
      depth: 3,
      height: 1,
      name: "plaza-cover-south",
      position: new Vector3(0, 0.5, -4.5),
      width: 1.2
    }
  ];
  cover.forEach(createBox);

  const boundaryDefinitions: readonly BoxDefinition[] = [
    {
      color: "roof",
      depth: 0.5,
      height: 2,
      name: "boundary-north",
      position: new Vector3(0, 1, 17.75),
      width: 48
    },
    {
      color: "roof",
      depth: 0.5,
      height: 2,
      name: "boundary-south",
      position: new Vector3(0, 1, -17.75),
      width: 48
    },
    {
      color: "roof",
      depth: 36,
      height: 2,
      name: "boundary-east",
      position: new Vector3(23.75, 1, 0),
      width: 0.5
    },
    {
      color: "roof",
      depth: 36,
      height: 2,
      name: "boundary-west",
      position: new Vector3(-23.75, 1, 0),
      width: 0.5
    }
  ];
  boundaryDefinitions.forEach(createBox);

  // Painted parking bays. They are decoration only; the cars themselves are
  // collided by the shared simulation.
  PARKING_SLOTS.forEach((slot, index) => {
    const bay = MeshBuilder.CreateBox(
      `parking-bay-${String(index + 1)}`,
      { width: 4, height: 0.01, depth: 2.5 },
      scene
    );
    bay.position.set(slot.x, 0.065, slot.z);
    bay.material = materials.bay;
    bay.parent = root;
    bay.freezeWorldMatrix();
    for (const side of [-1, 1]) {
      const line = MeshBuilder.CreateBox(
        `parking-line-${String(index + 1)}-${String(side)}`,
        { width: 4, height: 0.012, depth: 0.08 },
        scene
      );
      line.position.set(slot.x, 0.07, slot.z + side * 1.25);
      line.material = materials.line;
      line.parent = root;
      line.freezeWorldMatrix();
    }
  });

  addRoadMarkings(scene, root, materials.line);
  const { lampMaterial, windowMaterial } = addSurroundings(scene, root);

  const toVector = (spawn: { x: number; z: number }): Vector3 =>
    new Vector3(spawn.x, 0.1, spawn.z);
  const blueSpawnPositions = BLUE_SPAWNS.slice(0, 2).map(toVector);
  const redSpawnPositions = RED_SPAWNS.slice(0, 2).map(toVector);

  for (const [team, positions] of [
    ["blue", blueSpawnPositions],
    ["red", redSpawnPositions]
  ] as const) {
    positions.forEach((position, index) => {
      const marker = MeshBuilder.CreateCylinder(
        `${team}-spawn-${String(index + 1)}`,
        { diameter: 2.25, height: 0.08, tessellation: 24 },
        scene
      );
      marker.position.copyFrom(position);
      marker.material = materials[team];
      marker.parent = root;
      marker.freezeWorldMatrix();
    });
  }

  const isFloor = (mesh: AbstractMesh): boolean =>
    ["ground", "main-road", "cross-road", "central-plaza"].includes(mesh.name);
  mergeDecoration(root, collisionMeshes);
  return {
    floors: collisionMeshes.filter(isFloor),
    blocks: collisionMeshes.filter((mesh) => !isFloor(mesh)),
    lampMaterial,
    windowMaterial
  };
}

/** Turns everything of one color into one mesh, which draws much faster. */
function mergeDecoration(
  root: TransformNode,
  separate: readonly AbstractMesh[]
): void {
  const groups = new Map<string, Mesh[]>();
  for (const mesh of root.getChildMeshes(true)) {
    if (mesh instanceof Mesh && !separate.includes(mesh)) {
      const key = mesh.material?.name ?? "";
      groups.set(key, [...(groups.get(key) ?? []), mesh]);
    }
  }
  for (const [name, meshes] of groups) {
    const merged = Mesh.MergeMeshes(meshes, true, true);
    if (merged !== null) {
      merged.name = `decoration-${name}`;
      merged.parent = root;
      merged.isPickable = false;
      merged.freezeWorldMatrix();
    }
  }
}

function addRoadMarkings(
  scene: Scene,
  root: TransformNode,
  material: StandardMaterial
): void {
  const stripe = (
    x: number,
    z: number,
    width: number,
    depth: number,
    y = 0.075
  ): void => {
    const mesh = MeshBuilder.CreateBox(
      "road-marking",
      { width, height: 0.01, depth },
      scene
    );
    mesh.position.set(x, y, z);
    mesh.material = material;
    mesh.parent = root;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
  };
  for (let x = 10; x <= 22; x += 3) {
    stripe(x, 0, 1.4, 0.14);
    stripe(-x, 0, 1.4, 0.14);
  }
  // A zebra crossing on each of the four roads that meet at the plaza.
  for (let step = -3; step <= 3; step += 1) {
    for (const side of [-1, 1]) {
      stripe(side * 8, step * 1.2, 1.3, 0.55);
      stripe(step * 1.2, side * 8.2, 0.55, 1.3);
    }
  }
}

/** Repeatable chance, so every device draws the same town. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** Street lamps, trees and a skyline, all outside the walls. */
function addSurroundings(
  scene: Scene,
  root: TransformNode
): { lampMaterial: StandardMaterial; windowMaterial: StandardMaterial } {
  const paint = (name: string, hex: string): StandardMaterial => {
    const material = new StandardMaterial(name, scene);
    material.diffuseColor = Color3.FromHexString(hex);
    material.specularColor = Color3.Black();
    return material;
  };
  const lampMaterial = paint("street-lamp-light", "#fff1c1");
  const windowMaterial = paint("skyline-window", "#ffd98a");
  const post = paint("street-lamp-post", "#2f3647");
  const leaves = [
    paint("leaves-one", "#2f9e6b"),
    paint("leaves-two", "#4fb86c"),
    paint("leaves-three", "#f2a65a")
  ];
  const trunk = paint("trunk", "#7a5236");
  const walls = ["#5b6ea8", "#7b5ea7", "#4a7c9b", "#a86b7f", "#5f7f73"].map(
    (hex, index) => paint(`skyline-${String(index)}`, hex)
  );
  const meadow = paint("meadow", "#3f9d74");

  const finish = (mesh: Mesh, material: StandardMaterial): void => {
    mesh.material = material;
    mesh.parent = root;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
  };
  const box = (
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    material: StandardMaterial
  ): void => {
    const mesh = MeshBuilder.CreateBox(
      "surroundings",
      { width, height, depth },
      scene
    );
    mesh.position.set(x, y, z);
    finish(mesh, material);
  };

  box(0, -0.45, 0, 160, 0.4, 130, meadow);

  for (const [x, z] of [
    [-24.6, 5.6],
    [-24.6, -5.6],
    [24.6, 5.6],
    [24.6, -5.6],
    [-6, 18.6],
    [6, 18.6],
    [-6, -18.6],
    [6, -18.6]
  ] as const) {
    box(x, 2, z, 0.16, 4, 0.16, post);
    const inwardX = Math.abs(x) > 20 ? -Math.sign(x) * 0.6 : 0;
    const inwardZ = Math.abs(x) > 20 ? 0 : -Math.sign(z) * 0.6;
    box(x + inwardX, 4, z + inwardZ, 0.5, 0.18, 0.5, lampMaterial);
  }

  const random = createRandom(11);
  for (let index = 0; index < 44; index += 1) {
    const isSide = index % 2 === 0;
    const sign = index % 4 < 2 ? -1 : 1;
    const along = (random() * 2 - 1) * (isSide ? 20 : 30);
    const away = random() * 2.5;
    const x = isSide ? sign * (26 + away) : along;
    const z = isSide ? along : sign * (20.5 + away);
    if (Math.abs(isSide ? z : x) < 6) {
      continue;
    }
    const size = 0.8 + random() * 0.7;
    box(x, 0.5, z, 0.3, 1.4, 0.3, trunk);
    const crown = MeshBuilder.CreateCylinder(
      "tree-crown",
      {
        diameterTop: 0,
        diameterBottom: 2.4 * size,
        height: 3 * size,
        tessellation: 7
      },
      scene
    );
    crown.position.set(x, 1.1 + 1.5 * size, z);
    finish(crown, leaves[Math.floor(random() * leaves.length)] ?? meadow);
  }

  for (let index = 0; index < 26; index += 1) {
    const isSide = index % 2 === 0;
    const sign = index % 4 < 2 ? -1 : 1;
    const along = -36 + (index / 26) * 72;
    const x = isSide ? sign * (35 + random() * 6) : along;
    const z = isSide ? along * 0.7 : sign * (29 + random() * 6);
    const height = 4 + random() * (z < 0 && !isSide ? 2 : 9);
    const width = 4 + random() * 2.5;
    box(
      x,
      height / 2,
      z,
      width,
      height,
      width,
      walls[Math.floor(random() * walls.length)] ?? meadow
    );
    const faceX = isSide ? x - (Math.sign(x) * width) / 2 : x;
    const faceZ = isSide ? z : z - (Math.sign(z) * width) / 2;
    for (let level = 1.4; level < height - 0.6; level += 1.6) {
      if (random() < 0.7) {
        box(
          faceX,
          level,
          faceZ,
          isSide ? 0.06 : width * 0.6,
          0.55,
          isSide ? width * 0.6 : 0.06,
          windowMaterial
        );
      }
    }
  }
  return { lampMaterial, windowMaterial };
}
