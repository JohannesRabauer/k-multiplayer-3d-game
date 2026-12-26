import "@babylonjs/core/Culling/ray";

import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Engine } from "@babylonjs/core/Engines/engine";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Scene } from "@babylonjs/core/scene";
import { DEFAULT_GAME_CONFIG } from "@scooter-shooter/game-config";
import { getActiveSkin, type ServerMessage } from "@scooter-shooter/protocol";
import { raycastObstacles } from "@scooter-shooter/simulation";

import { DesktopAimController } from "../input/DesktopAimController";
import { GamepadInput } from "../input/GamepadInput";
import { VirtualJoystick } from "../input/VirtualJoystick";
import type { MatchClient } from "../net/MatchClient";
import { requireElement } from "../ui/elements";
import type { Hud } from "../ui/Hud";
import { AimController } from "./AimController";
import { CarLot } from "./CarLot";
import { loadCar } from "./carStorage";
import { buildCharacter, poseCharacter } from "./CharacterBuilder";
import { createBlocktown } from "./createBlocktown";
import { Effects } from "./Effects";
import { DAYTIMES, Environment } from "./Environment";
import { addCityModel, addVehiclePropModel } from "./GameAssets";
import { HeldWeapon } from "./HeldWeapon";
import { LocalPlayerController } from "./LocalPlayerController";
import { MatchSession } from "./MatchSession";
import { PerformanceMonitor } from "./PerformanceMonitor";
import { PickupRenderer } from "./PickupRenderer";
import { loadSkinLibrary } from "./skinStorage";
import type { SoundBoard } from "./SoundBoard";
import { TopDownCamera } from "./TopDownCamera";
import { VehicleController } from "./VehicleController";
import { WeaponController } from "./WeaponController";

export interface Game {
  readonly scene: Scene;
  readonly session: MatchSession;
  readonly handleMessage: (message: ServerMessage) => void;
}

const SIGHT_RANGE = 14;

/** Loads the arena and wires controls, match and display together. */
export async function createGame(
  engine: Engine,
  canvas: HTMLCanvasElement,
  client: MatchClient,
  hud: Hud,
  sounds: SoundBoard
): Promise<Game> {
  const shell = requireElement("game-shell", HTMLElement);
  const searchParameters = new URLSearchParams(window.location.search);
  const scene = new Scene(engine);

  const map = createBlocktown(scene);
  const daytime =
    DAYTIMES.find((name) => name === searchParameters.get("daytime")) ??
    pickDaytime(client.match?.roomCode ?? "");
  const environment = new Environment(scene, map, daytime);
  shell.dataset.daytime = daytime;

  // An invisible capsule carries the player; looks and weapon hang on it.
  const player = MeshBuilder.CreateCapsule(
    "player",
    { height: 2.4, radius: 0.55 },
    scene
  );
  player.isVisible = false;
  player.isPickable = false;
  player.position.set(client.match?.team === "red" ? 21 : -21, 1.2, -8);
  const playerVisual = buildCharacter(
    scene,
    player,
    getActiveSkin(loadSkinLibrary()),
    "player-model"
  );
  environment.addShadow(playerVisual);
  const heldWeapon = new HeldWeapon(scene, player, "player");

  const localMember = client.match?.members.find(
    (member) => member.playerId === client.match?.playerId
  );
  const carLot = new CarLot(scene);
  const ownCar = carLot.placeOwn(loadCar(), localMember?.carSlot ?? 0);
  environment.addShadow(ownCar.node);

  const buildings = await loadModels(scene, map.blocks);

  const view = new TopDownCamera(scene, player);
  shell.dataset.cameraMode = "top-down";
  const effects = new Effects(
    scene,
    requireElement("float-layer", HTMLElement)
  );
  const pickups = new PickupRenderer(scene);
  const mover = new LocalPlayerController(scene, player, view.camera, () =>
    carLot.getCircles()
  );
  const vehicle = new VehicleController(
    scene,
    ownCar,
    mover,
    playerVisual,
    requireElement("vehicle-action", HTMLButtonElement)
  );

  const aimJoystickElement = requireElement("aim-joystick", HTMLElement);
  const aim = new AimController(view.camera, player, {
    getAssistTargets: () => session.getVisibleOpponents(SIGHT_RANGE),
    onFireIntentChanged: (isFiring) => {
      aimJoystickElement.dataset.firing = String(isFiring);
      weapons.setTriggerHeld(isFiring);
    }
  });

  const weapons = new WeaponController(scene, heldWeapon, {
    canFire: () => session.isPlayerAlive && session.isLive,
    onAmmoChanged: (state) => {
      hud.setAmmo(state);
    },
    onReload: () => {
      sounds.reload();
    },
    onShot: (weapon) => {
      client.sendFire(
        aim.getAimDirection(),
        session.getViewTimeMs(performance.now())
      );
      sounds.shot(weapon);
      view.shake(weapon === "shotgun" ? 0.35 : 0.08);
    }
  });

  const session: MatchSession = new MatchSession(
    scene,
    client,
    {
      mesh: player,
      takeMotion: () => mover.takeMotion(),
      getAimYaw: () => {
        const direction = aim.getAimDirection();
        return Math.atan2(direction.x, direction.z);
      },
      getMuzzlePosition: () => heldWeapon.getMuzzlePosition(),
      getVehicle: () => ({
        driving: vehicle.isDriving(),
        yaw: vehicle.getYaw()
      }),
      onVehicleRejected: () => {
        vehicle.resetToBay();
      },
      onRespawn: () => {
        vehicle.resetToBay();
        weapons.refill();
      },
      onAliveChanged: (isAlive) => {
        if (!isAlive) {
          vehicle.exitVehicle();
        }
        mover.isFrozen = !isAlive;
        playerVisual.setEnabled(isAlive);
      },
      onSnapshot: (snapshot) => {
        weapons.setWeapon(snapshot.weapon, snapshot.ammo);
        mover.isBoosted = snapshot.isBoosted;
      },
      onHurt: (amount) => {
        view.shake(0.25 + amount / 100);
        if (amount >= 20 && "vibrate" in navigator) {
          navigator.vibrate(40);
        }
      },
      onCarSlot: (slot) => {
        ownCar.slot = slot;
        ownCar.returnToBay();
      }
    },
    {
      hud,
      effects,
      sounds,
      pickups,
      onCharacterBuilt: (character) => {
        environment.addShadow(character);
      }
    }
  );
  carLot.setRemoteCircles(() => session.getParkedCircles());

  const dash = (): void => {
    if (mover.dash(performance.now())) {
      sounds.dash();
      effects.burst(player.position, "#ffffff", 6, 3);
    }
  };
  const moveJoystick = new VirtualJoystick(
    requireElement("movement-joystick", HTMLElement),
    {
      deadZone: DEFAULT_GAME_CONFIG.movement.inputDeadZone,
      onInput: (x, y) => {
        mover.setMoveInput(x, y);
      }
    }
  );
  const aimJoystick = new VirtualJoystick(aimJoystickElement, {
    deadZone: DEFAULT_GAME_CONFIG.movement.inputDeadZone,
    onInput: (x, y) => {
      aim.setAimInput(x, y);
    }
  });
  const desktopAim = new DesktopAimController(
    scene,
    canvas,
    view.camera,
    player,
    aim
  );
  const gamepad = new GamepadInput({
    onMove: (x, y) => {
      mover.setMoveInput(x, y);
    },
    onAim: (x, y) => {
      aim.aimAlong(x, y);
    },
    onTrigger: (isHeld) => {
      aim.setFireIntent(isHeld);
    },
    onDash: dash,
    onReload: () => {
      weapons.reload();
    },
    onVehicle: () => {
      vehicle.toggle();
    }
  });

  const listeners = new AbortController();
  const { signal } = listeners;
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.code === "Tab") {
        event.preventDefault();
        hud.showScoreboard(true);
      } else if (event.repeat) {
        return;
      } else if (event.code === "Space" || event.code.startsWith("Shift")) {
        event.preventDefault();
        dash();
      } else if (event.code === "KeyR") {
        weapons.reload();
      }
    },
    { signal }
  );
  window.addEventListener(
    "keyup",
    (event) => {
      if (event.code === "Tab") {
        hud.showScoreboard(false);
      }
    },
    { signal }
  );
  canvas.addEventListener(
    "wheel",
    (event) => {
      view.zoom(Math.sign(event.deltaY) * 1.5);
    },
    { passive: true, signal }
  );
  // Touch controls appear with the first touch, also on a touch laptop.
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType === "touch") {
        shell.dataset.touch = "true";
      }
    },
    { capture: true, signal }
  );
  const crosshair = requireElement("crosshair", HTMLElement);
  canvas.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType !== "touch") {
        crosshair.style.left = `${String(event.clientX)}px`;
        crosshair.style.top = `${String(event.clientY)}px`;
      }
    },
    { signal }
  );
  requireElement("dash-action", HTMLButtonElement).addEventListener(
    "pointerdown",
    (event) => {
      event.preventDefault();
      dash();
    },
    { signal }
  );

  const sight = createSightLine(scene);
  const performanceMonitor = new PerformanceMonitor(
    engine,
    scene,
    requireElement("performance-stats", HTMLOutputElement),
    searchParameters,
    (isReduced) => {
      environment.setReduced(isReduced);
      effects.isReduced = isReduced;
    }
  );

  let stride = 0;
  scene.onBeforeRenderObservable.add(() => {
    const nowMs = performance.now();
    const seconds = Math.min(0.1, engine.getDeltaTime() / 1_000);
    gamepad.update();
    session.update(nowMs);

    const isAlive = session.isPlayerAlive;
    const isDriving = vehicle.isDriving();
    const others = session.others;
    const direction = aim.getAimDirection();

    stride += mover.speed * seconds * 2.3;
    poseCharacter(playerVisual, stride, Math.min(1, mover.speed / 5));
    heldWeapon.setVisible(isAlive && !isDriving);

    // While out, watch a teammate who is still in the round.
    const teammate = isAlive
      ? undefined
      : others.find((other) => other.isAlive && other.team === session.team);
    view.update(
      teammate === undefined
        ? player.position
        : new Vector3(teammate.x, 1.2, teammate.z),
      isAlive ? direction : undefined,
      seconds
    );
    fadeBuildings(buildings, player.position, seconds);
    sight.update(player.position, direction, isAlive && !isDriving);

    hud.setDashCharge(mover.getDashCharge(nowMs));
    const visible = new Set(session.getVisibleOpponents(40));
    hud.drawMap(
      [
        ...others.flatMap(({ isAlive: isOtherAlive, team, x, z }) =>
          isOtherAlive && team === session.team
            ? [{ x, z, kind: "friend" as const }]
            : []
        ),
        ...[...visible].map(({ x, z }) => ({ x, z, kind: "enemy" as const })),
        { x: player.position.x, z: player.position.z, kind: "self" as const }
      ],
      pickups.items,
      nowMs
    );

    publishTelemetry(shell, {
      session,
      player: player.position,
      aim: direction,
      car: ownCar,
      isDriving
    });
    crosshair.dataset.lastShotResult = session.telemetry.lastShotResult;
  });

  scene.onDisposeObservable.addOnce(() => {
    listeners.abort();
    session.dispose();
    performanceMonitor.dispose();
    vehicle.dispose(scene);
    desktopAim.dispose();
    aimJoystick.dispose();
    aim.dispose();
    weapons.dispose();
    moveJoystick.dispose();
    mover.dispose(scene);
    pickups.dispose();
    effects.dispose();
    hud.reset();
  });

  return {
    scene,
    session,
    handleMessage: (message) => {
      session.handleMessage(message);
    }
  };
}

/** Everybody in a room gets the same light; solo play varies. */
function pickDaytime(roomCode: string): (typeof DAYTIMES)[number] {
  const seed =
    roomCode === ""
      ? Math.floor(Math.random() * 1_000)
      : Array.from(roomCode).reduce(
          (sum, character) => sum + character.charCodeAt(0),
          0
        );
  return DAYTIMES[seed % DAYTIMES.length] ?? "day";
}

/** A faint line showing where the next shot goes. */
function createSightLine(scene: Scene): {
  update: (from: Vector3, direction: Vector3, isVisible: boolean) => void;
} {
  const line = MeshBuilder.CreateBox("sight-line", { size: 1 }, scene);
  const material = new StandardMaterial("sight-line-material", scene);
  material.emissiveColor = Color3.White();
  material.disableLighting = true;
  material.alpha = 0.16;
  line.material = material;
  line.isPickable = false;
  return {
    update: (from, direction, isVisible) => {
      line.setEnabled(isVisible);
      const length =
        raycastObstacles(
          from.x,
          from.z,
          direction.x,
          direction.z,
          SIGHT_RANGE
        ) ?? SIGHT_RANGE;
      line.scaling.set(0.05, 0.02, length);
      line.position.set(
        from.x + (direction.x * length) / 2,
        0.3,
        from.z + (direction.z * length) / 2
      );
      line.rotation.y = Math.atan2(direction.x, direction.z);
    }
  };
}

interface Building {
  readonly meshes: readonly AbstractMesh[];
  readonly x: number;
  readonly z: number;
  readonly height: number;
}

const BUILDING_HALF_WIDTH = 5;
const BUILDING_HALF_DEPTH = 4;

/** Imported materials insist on being opaque; let visibility decide. */
function allowFading(meshes: readonly AbstractMesh[]): readonly AbstractMesh[] {
  for (const { material } of meshes) {
    if (material !== null) {
      material.transparencyMode = null;
      // Only the outside shows, not every wall behind it.
      material.needDepthPrePass = true;
    }
  }
  return meshes;
}

/** Fades a building while it stands between the camera and the player. */
function fadeBuildings(
  buildings: readonly Building[],
  player: Vector3,
  seconds: number
): void {
  for (const { height, meshes, x, z } of buildings) {
    // The camera looks north at 45 degrees, so a roof hides about as much
    // ground behind the house as the house is high.
    const behind = player.z - (z + BUILDING_HALF_DEPTH);
    const isHiding =
      Math.abs(player.x - x) < BUILDING_HALF_WIDTH + 1.5 &&
      behind > -2 * BUILDING_HALF_DEPTH &&
      behind < height + 0.5;
    const target = isHiding ? 0.28 : 1;
    for (const mesh of meshes) {
      const step = (target - mesh.visibility) * Math.min(1, seconds * 9);
      mesh.visibility =
        Math.abs(target - mesh.visibility) < 0.01
          ? target
          : mesh.visibility + step;
    }
  }
}

async function loadModels(
  scene: Scene,
  blocks: readonly { name: string; layerMask: number }[]
): Promise<readonly Building[]> {
  for (const block of blocks) {
    if (block.name.startsWith("building-") || block.name.startsWith("cover-")) {
      // No camera sees layer 0, but the block still throws its shadow.
      block.layerMask = 0;
    }
  }
  // Each model is stretched to the exact footprint and height of its collision
  // box, so what the player sees is what stops them: no floating roofs, no
  // invisible walls and no walking through a facade.
  const buildings = [
    { model: "building-a", name: "north-west", x: -14, z: 11, height: 6 },
    { model: "building-f", name: "north-east", x: 14, z: 11, height: 8 },
    { model: "building-d", name: "south-west", x: -14, z: -11, height: 7 },
    { model: "building-a", name: "south-east", x: 14, z: -11, height: 5 }
  ] as const;
  const extents = {
    "building-a": { width: 0.884, depth: 0.94, height: 1.293 },
    "building-d": { width: 0.84, depth: 0.9, height: 1.293 },
    "building-f": { width: 0.84, depth: 1.03, height: 1.693 }
  } as const;
  const models = Promise.all(
    buildings.map(({ height, model, name, x, z }) =>
      addCityModel(
        scene,
        model,
        new Vector3(x, 0, z),
        new Vector3(
          10 / extents[model].width,
          height / extents[model].height,
          8 / extents[model].depth
        ),
        `city-building-${name}`
      )
    )
  );
  await Promise.all([
    models,
    addCityModel(
      scene,
      "parasol",
      new Vector3(2.5, 0.14, 2.5),
      new Vector3(2.5, 2.5, 2.5),
      "plaza-parasol"
    ),
    // The crate model is 0.715 m on each side; the cover box is 4 x 1.25 x 1.
    ...[-8, 8].flatMap((x) =>
      [-3, 3].map((z) =>
        addVehiclePropModel(
          scene,
          "box",
          new Vector3(x, 0, z),
          new Vector3(4 / 0.715, 1.25 / 0.715, 1 / 0.715),
          `cover-crates-${String(x)}-${String(z)}`
        )
      )
    ),
    ...[2, 3].map((x) =>
      addVehiclePropModel(
        scene,
        "cone",
        new Vector3(x, 0.06, -4),
        new Vector3(0.54, 0.66, 0.54),
        `traffic-cone-${String(x)}`
      )
    )
  ]);
  return (await models).map((model, index) => ({
    meshes: allowFading(model.getChildMeshes()),
    x: buildings[index]?.x ?? 0,
    z: buildings[index]?.z ?? 0,
    height: buildings[index]?.height ?? 0
  }));
}

/** Puts the state of the game on the page, where the tests can read it. */
function publishTelemetry(
  shell: HTMLElement,
  state: {
    readonly session: MatchSession;
    readonly player: Vector3;
    readonly aim: Vector3;
    readonly car: {
      readonly pose: { readonly x: number; readonly z: number };
      readonly design: unknown;
      readonly slot: number;
    };
    readonly isDriving: boolean;
  }
): void {
  const { aim, car, isDriving, player, session } = state;
  const { botShots, health, phase, score, snapshots } = session.telemetry;
  const others = session.others;
  const point = (x: number, z: number): string =>
    `${x.toFixed(2)},${z.toFixed(2)}`;
  Object.assign(shell.dataset, {
    aimDirection: point(aim.x, aim.z),
    botPositions: others
      .filter((other) => other.isBot)
      .map(({ x, z }) => point(x, z))
      .join(";"),
    botShotEffectsRendered: String(botShots.rendered),
    botShotsFired: String(botShots.fired),
    botShotsHit: String(botShots.hit),
    carDesign: JSON.stringify(car.design),
    carPosition: point(car.pose.x, car.pose.z),
    carSlot: String(car.slot),
    driving: String(isDriving),
    onlineHealth: String(health),
    onlinePhase: phase,
    onlineRemotePlayers: String(others.length),
    onlineRemotes: JSON.stringify(others.filter((other) => !other.isBot)),
    onlineScore: score,
    onlineSnapshots: String(snapshots),
    playerPosition: point(player.x, player.z),
    roundLive: String(session.isLive)
  } satisfies Record<string, string>);
}
