import { DEFAULT_GAME_CONFIG } from "@scooter-shooter/game-config";
import {
  DEFAULT_SKIN,
  NPC_CARS,
  type ServerMessage,
  type Skin,
  type Team
} from "@scooter-shooter/protocol";
import {
  PICKUP_SPOTS,
  computeBotHitChance,
  findNextWaypoint,
  getBotShotDamage,
  raycastObstacles,
  resolveMovement
} from "@scooter-shooter/simulation";

import {
  TICK_INTERVAL_MS,
  applyHit,
  isLive,
  parkedCarCircles,
  round
} from "./engine.js";
import {
  addPlayer,
  listTeam,
  type BotDifficulty,
  type BotMind,
  type MatchPlayer,
  type Room
} from "./room.js";

const BOT_CONFIG = DEFAULT_GAME_CONFIG.bots;
const PREFERRED_DISTANCE_METERS = 6;
const SHOTS_PER_BURST = 3;
const THINK_INTERVAL_MS = 350;
const MOVING_TARGET_THRESHOLD = 0.8;
/** Below this health a bot looks for a health pack instead of a fight. */
const RETREAT_HEALTH = 40;

const DIFFICULTIES: Readonly<
  Record<
    BotDifficulty,
    {
      readonly accuracy: number;
      readonly damage: number;
      readonly reaction: number;
      readonly speed: number;
    }
  >
> = {
  easy: { accuracy: 0.65, damage: 0.75, reaction: 1.6, speed: 2.7 },
  normal: { accuracy: 1, damage: 1, reaction: 1, speed: 3.4 },
  hard: { accuracy: 1.35, damage: 1.4, reaction: 0.6, speed: 4.3 }
};

const BOT_LOOKS: readonly (readonly [string, Partial<Skin>])[] = [
  ["Rusty", { headwear: "cap", topColor: "#c8553d" }],
  ["Pixel", { headwear: "beanie", topColor: "#7b2cbf" }],
  ["Sir Bolt", { headwear: "knight", topColor: "#6c757d" }],
  ["Turbo", { headwear: "none", glasses: "sunglasses", topColor: "#f48c06" }],
  ["Waffle", { headwear: "tophat", topColor: "#2d6a4f" }],
  ["Biscuit", { headwear: "cap", glasses: "round", topColor: "#0077b6" }],
  ["Gizmo", { headwear: "none", eyeShape: "angry", topColor: "#d00000" }],
  ["Noodle", { headwear: "beanie", top: "hoodie", topColor: "#ffb703" }]
];

export function addBot(room: Room, team: Team, nowMs: number): MatchPlayer {
  const taken = new Set(
    [...room.players.values()].map((player) => player.displayName)
  );
  const index = Math.max(
    0,
    BOT_LOOKS.findIndex(([name]) => !taken.has(name))
  );
  const [displayName, look] = BOT_LOOKS[index] ?? ["Bot", {}];
  const mind: BotMind = {
    acquiredAtMs: undefined,
    nextAttackAtMs: 0,
    nextThoughtAtMs: 0,
    shotsInBurst: 0,
    strafeSign: index % 2 === 0 ? 1 : -1,
    waypoint: undefined
  };
  return addPlayer(room, {
    displayName,
    team,
    bot: mind,
    skin: { ...DEFAULT_SKIN, ...look },
    car: NPC_CARS[index % NPC_CARS.length],
    nowMs
  });
}

export function stepBots(
  room: Room,
  nowMs: number,
  messages: ServerMessage[]
): void {
  const bots = [...room.players.values()].filter(
    (player) => player.bot !== undefined && player.isAlive
  );
  for (const bot of bots) {
    if (bot.bot === undefined) {
      continue;
    }
    if (!isLive(room)) {
      // Freeze between rounds so nobody stakes out a spawn point.
      bot.bot.acquiredAtMs = undefined;
      bot.velocityX = 0;
      bot.velocityZ = 0;
      continue;
    }
    stepBot(room, bot, bot.bot, nowMs, messages);
  }
}

function stepBot(
  room: Room,
  bot: MatchPlayer,
  mind: BotMind,
  nowMs: number,
  messages: ServerMessage[]
): void {
  const enemies = listTeam(room, bot.team === "blue" ? "red" : "blue").filter(
    (player) => player.isAlive
  );
  const target = findTarget(bot, enemies);
  const targetDistance =
    target === undefined ? Infinity : distanceBetween(bot, target);
  const isFighting =
    target !== undefined && targetDistance <= BOT_CONFIG.attackRangeMeters;

  let directionX = 0;
  let directionZ = 0;
  const healthPack =
    bot.health < RETREAT_HEALTH ? findHealthPack(room, bot) : undefined;

  if (
    isFighting &&
    healthPack === undefined &&
    targetDistance <= PREFERRED_DISTANCE_METERS
  ) {
    // Circle the target, backing off a little when too close.
    const forwardX = (target.positionX - bot.positionX) / (targetDistance || 1);
    const forwardZ = (target.positionZ - bot.positionZ) / (targetDistance || 1);
    const retreat = targetDistance < 3 ? 0.6 : 0;
    directionX = -forwardZ * mind.strafeSign - forwardX * retreat;
    directionZ = forwardX * mind.strafeSign - forwardZ * retreat;
    mind.waypoint = undefined;
    if (room.random() < 0.012) {
      mind.strafeSign = mind.strafeSign === 1 ? -1 : 1;
    }
  } else {
    const nearest = [...enemies].sort(
      (left, right) => distanceBetween(bot, left) - distanceBetween(bot, right)
    )[0];
    const goal =
      healthPack ??
      (nearest === undefined
        ? undefined
        : { x: nearest.positionX, z: nearest.positionZ });
    if (goal !== undefined && nowMs >= mind.nextThoughtAtMs) {
      mind.nextThoughtAtMs =
        nowMs + THINK_INTERVAL_MS + room.random() * THINK_INTERVAL_MS;
      mind.waypoint = findNextWaypoint(
        { x: bot.positionX, z: bot.positionZ },
        goal,
        parkedCarCircles(room)
      );
    }
    if (mind.waypoint !== undefined) {
      directionX = mind.waypoint.x - bot.positionX;
      directionZ = mind.waypoint.z - bot.positionZ;
      if (Math.hypot(directionX, directionZ) < 0.3) {
        mind.nextThoughtAtMs = 0;
      }
    }
  }

  moveBot(room, bot, mind, directionX, directionZ);

  if (target !== undefined && isFighting) {
    bot.yaw = Math.atan2(
      target.positionX - bot.positionX,
      target.positionZ - bot.positionZ
    );
    stepAim(room, bot, mind, target, targetDistance, nowMs, messages);
  } else {
    // Losing sight resets the aim, so bots must find their target again.
    mind.acquiredAtMs = undefined;
    if (Math.hypot(bot.velocityX, bot.velocityZ) > 0.5) {
      bot.yaw = Math.atan2(bot.velocityX, bot.velocityZ);
    }
  }
}

function moveBot(
  room: Room,
  bot: MatchPlayer,
  mind: BotMind,
  directionX: number,
  directionZ: number
): void {
  const seconds = TICK_INTERVAL_MS / 1000;
  const length = Math.hypot(directionX, directionZ);
  const step = Math.min(
    length,
    DIFFICULTIES[room.settings.difficulty].speed * seconds
  );
  const scale = length < 1e-3 ? 0 : step / length;
  const resolved = resolveMovement(
    bot.positionX,
    bot.positionZ,
    bot.positionX + directionX * scale,
    bot.positionZ + directionZ * scale,
    parkedCarCircles(room)
  );
  bot.velocityX = (resolved.x - bot.positionX) / seconds;
  bot.velocityZ = (resolved.z - bot.positionZ) / seconds;
  bot.positionX = resolved.x;
  bot.positionZ = resolved.z;
  if (step > 0.01 && Math.hypot(bot.velocityX, bot.velocityZ) < 0.3) {
    // Up against a wall: turn round and look for another way.
    mind.strafeSign = mind.strafeSign === 1 ? -1 : 1;
    mind.nextThoughtAtMs = 0;
  }
}

function stepAim(
  room: Room,
  bot: MatchPlayer,
  mind: BotMind,
  target: MatchPlayer,
  distance: number,
  nowMs: number,
  messages: ServerMessage[]
): void {
  const difficulty = DIFFICULTIES[room.settings.difficulty];
  mind.acquiredAtMs ??= nowMs;
  if (
    nowMs - mind.acquiredAtMs <
      BOT_CONFIG.reactionTimeMs * difficulty.reaction ||
    nowMs < mind.nextAttackAtMs
  ) {
    return;
  }

  mind.shotsInBurst += 1;
  const isBurstOver = mind.shotsInBurst >= SHOTS_PER_BURST;
  mind.nextAttackAtMs =
    nowMs +
    (isBurstOver ? BOT_CONFIG.burstRecoveryMs : BOT_CONFIG.attackIntervalMs) +
    room.random() * 200;
  if (isBurstOver) {
    mind.shotsInBurst = 0;
  }

  const hitChance =
    computeBotHitChance({
      distanceMeters: distance,
      isTargetMoving:
        Math.hypot(target.velocityX, target.velocityZ) > MOVING_TARGET_THRESHOLD
    }) * difficulty.accuracy;
  const isHit = room.random() < hitChance;

  // A missed shot visibly flies past the target instead of vanishing.
  const spread = isHit
    ? 0
    : ((room.random() < 0.5 ? -1 : 1) *
        BOT_CONFIG.missSpreadDegrees *
        (0.6 + room.random() * 0.4) *
        Math.PI) /
      180;
  const angle = bot.yaw + spread;
  const missDistance = distance + 3;
  const flight = isHit
    ? distance
    : (raycastObstacles(
        bot.positionX,
        bot.positionZ,
        Math.sin(angle),
        Math.cos(angle),
        missDistance
      ) ?? missDistance);
  messages.push({
    type: "shotResult",
    shooterId: bot.playerId,
    inputSequence: 0,
    accepted: true,
    weapon: "pistol",
    impacts: [
      {
        point: {
          x: round(bot.positionX + Math.sin(angle) * flight),
          y: 1.35,
          z: round(bot.positionZ + Math.cos(angle) * flight)
        },
        hitPlayerId: isHit ? target.playerId : null
      }
    ]
  });
  if (isHit) {
    applyHit(
      room,
      bot,
      target,
      Math.round(getBotShotDamage() * difficulty.damage),
      "shot",
      nowMs,
      messages
    );
  }
}

/** The nearest enemy with nothing but air in between. */
function findTarget(
  bot: MatchPlayer,
  enemies: readonly MatchPlayer[]
): MatchPlayer | undefined {
  let nearest: MatchPlayer | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const enemy of enemies) {
    const distance = distanceBetween(bot, enemy);
    if (distance >= nearestDistance) {
      continue;
    }
    const isBlocked =
      distance > 1e-3 &&
      raycastObstacles(
        bot.positionX,
        bot.positionZ,
        (enemy.positionX - bot.positionX) / distance,
        (enemy.positionZ - bot.positionZ) / distance,
        distance
      ) !== undefined;
    if (!isBlocked) {
      nearest = enemy;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function findHealthPack(
  room: Room,
  bot: MatchPlayer
): { readonly x: number; readonly z: number } | undefined {
  return room.pickups
    .flatMap((item) => {
      const spot = PICKUP_SPOTS[item.spot];
      return item.kind === "health" && spot !== undefined ? [spot] : [];
    })
    .sort(
      (left, right) =>
        Math.hypot(left.x - bot.positionX, left.z - bot.positionZ) -
        Math.hypot(right.x - bot.positionX, right.z - bot.positionZ)
    )[0];
}

function distanceBetween(left: MatchPlayer, right: MatchPlayer): number {
  return Math.hypot(
    left.positionX - right.positionX,
    left.positionZ - right.positionZ
  );
}
