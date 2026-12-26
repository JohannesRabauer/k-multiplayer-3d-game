import { DEFAULT_GAME_CONFIG } from "@scooter-shooter/game-config";
import type {
  PlayerSnapshot,
  ServerMessage,
  Team
} from "@scooter-shooter/protocol";
import {
  CAR_CIRCLE_RADIUS,
  DASH,
  PICKUP_EFFECTS,
  PICKUP_RADIUS,
  PICKUP_SPOTS,
  PLAYER_RADIUS,
  RoundMatch,
  VEHICLE_ENTER_DISTANCE,
  VEHICLE_SPEED_MULTIPLIER,
  WEAPONS,
  carCircles,
  getSpawn,
  getVehicleExit,
  raycastCircle,
  raycastObstacles,
  resolveMovement,
  resolveVehicleMovement,
  type CircleObstacle
} from "@scooter-shooter/simulation";

import { stepBots } from "./bots.js";
import { listTeam, parkCar, type MatchPlayer, type Room } from "./room.js";

/** Authoritative simulation rate, on the device of the player who hosts. */
export const TICK_RATE_HZ = 20;
export const TICK_INTERVAL_MS = Math.round(1000 / TICK_RATE_HZ);

/** Most input frames processed per player per tick, bounding catch-up. */
const MAX_FRAMES_PER_TICK = 8;
const MOVE_SPEED = DEFAULT_GAME_CONFIG.movement.speedMetersPerSecond;
const MAX_HEALTH = DEFAULT_GAME_CONFIG.health.maximum;
const MATCH = DEFAULT_GAME_CONFIG.match;

/** Longest single step any one frame may be credited, regardless of its claim. */
const MAX_CREDITED_STEP_MS = 100;
/** Unspent movement time a player can bank, which absorbs network bursts. */
const MAX_MOVE_BUDGET_MS = 250;
/** Shots closer together than this share of the fire interval are refused. */
const FIRE_INTERVAL_TOLERANCE = 0.6;
/** Extra reach when checking a request to get into a car: the client decides
 * on its own position, which can be a few frames ahead of the host's. */
const ENTER_LATENCY_ALLOWANCE = 2;
/** Every this many ticks the full match state is sent again. */
const MATCH_STATE_REFRESH_TICKS = TICK_RATE_HZ;
/** How far back a shot may be judged. */
const MAX_REWIND_MS = 400;
const BATTLE_WARMUP_MS = 3_000;

const RAM_DAMAGE = 40;
const RAM_MINIMUM_SPEED = 5;
const RAM_PAUSE_MS = 1_000;

export function respawnPlayer(
  room: Room,
  player: MatchPlayer,
  nowMs: number
): void {
  const spawn = getSpawn(
    player.team,
    listTeam(room, player.team).indexOf(player)
  );
  player.positionX = spawn.x;
  player.positionZ = spawn.z;
  player.velocityX = 0;
  player.velocityZ = 0;
  player.yaw = spawn.yaw;
  // A respawn parks the car back in its bay, so it can never be left wedged
  // somewhere another player needs.
  parkCar(player);
  player.health = MAX_HEALTH;
  player.shield = 0;
  player.weapon = "pistol";
  player.ammo = 0;
  player.boostedUntilMs = 0;
  player.dashBudgetMs = 0;
  player.nextDashAtMs = 0;
  player.isAlive = true;
  player.respawnAtMs = 0;
  player.pendingInputs.length = 0;
  player.lastFrameTimeMs = undefined;
  player.lastBudgetRefillMs = nowMs;
  player.moveBudgetMs = 0;
  player.protectedUntilMs = nowMs + MATCH.spawnProtectionMs;
  player.history.length = 0;
  if (player.bot !== undefined) {
    player.bot.acquiredAtMs = undefined;
    player.bot.waypoint = undefined;
    player.bot.nextThoughtAtMs = 0;
  }
}

function toRespawnMessage(player: MatchPlayer): ServerMessage {
  return {
    type: "respawn",
    playerId: player.playerId,
    position: { x: round(player.positionX), y: 0, z: round(player.positionZ) },
    yaw: round(player.yaw),
    protectionEndsAtMs: Math.round(player.protectedUntilMs)
  };
}

export function toPlayerSnapshot(
  player: MatchPlayer,
  nowMs: number
): PlayerSnapshot {
  return {
    playerId: player.playerId,
    team: player.team,
    position: { x: round(player.positionX), y: 0, z: round(player.positionZ) },
    velocity: { x: round(player.velocityX), y: 0, z: round(player.velocityZ) },
    yaw: round(player.yaw),
    pitch: 0,
    health: player.health,
    shield: player.shield,
    weapon: player.weapon,
    ammo: player.ammo,
    isBoosted: nowMs < player.boostedUntilMs,
    isProtected: nowMs < player.protectedUntilMs,
    isAlive: player.isAlive,
    lastProcessedInput: player.lastProcessedInput,
    ...(player.carSlot === undefined
      ? {}
      : {
          vehicle: {
            x: round(player.driving ? player.positionX : player.carX),
            z: round(player.driving ? player.positionZ : player.carZ),
            yaw: round(player.carYaw),
            driving: player.driving
          }
        })
  };
}

/** Circles of every car standing still, optionally leaving one player's out. */
export function parkedCarCircles(
  room: Room,
  except?: MatchPlayer
): CircleObstacle[] {
  const circles: CircleObstacle[] = [];
  for (const other of room.players.values()) {
    if (other === except || other.driving || other.carSlot === undefined) {
      continue;
    }
    circles.push(...carCircles(other.carX, other.carZ, other.carYaw));
  }
  return circles;
}

/** True while shots, cars and bots can do damage. */
export function isLive(room: Room): boolean {
  return room.phase === "in_progress";
}

/**
 * Advances the match by a single tick and returns the messages every player
 * must get. Movement is simulated again from each player's own input, so that
 * prediction on their device agrees, but every step is clamped to the rules.
 */
export function stepRoom(room: Room, nowMs: number): readonly ServerMessage[] {
  const messages: ServerMessage[] = [];
  room.tick += 1;

  advancePhase(room, nowMs, messages);

  for (const player of room.players.values()) {
    if (!player.isAlive) {
      if (player.respawnAtMs > 0 && nowMs >= player.respawnAtMs) {
        respawnPlayer(room, player, nowMs);
        messages.push(toRespawnMessage(player));
      }
      player.pendingInputs.length = 0;
      continue;
    }
    if (player.bot === undefined) {
      applyInputs(room, player, nowMs);
    }
  }

  stepBots(room, nowMs, messages);
  stepPickups(room, nowMs, messages);
  if (isLive(room)) {
    stepRamming(room, nowMs, messages);
  }

  for (const player of room.players.values()) {
    player.history.push({
      timeMs: nowMs,
      x: player.positionX,
      z: player.positionZ
    });
    while (
      player.history[0] !== undefined &&
      nowMs - player.history[0].timeMs > MAX_REWIND_MS + TICK_INTERVAL_MS * 2
    ) {
      player.history.shift();
    }
  }

  if (room.tick % MATCH_STATE_REFRESH_TICKS === 0) {
    messages.push(buildMatchState(room, nowMs), buildPickupState(room));
  }

  messages.push({
    type: "snapshot",
    serverTick: room.tick,
    serverTimeMs: Math.round(nowMs),
    players: [...room.players.values()].map((player) =>
      toPlayerSnapshot(player, nowMs)
    )
  });

  return messages;
}

function applyInputs(room: Room, player: MatchPlayer, nowMs: number): void {
  // Movement time is earned from the host's own clock, so nobody can run
  // faster than real time or lose time to a late packet.
  player.moveBudgetMs = Math.min(
    MAX_MOVE_BUDGET_MS,
    player.moveBudgetMs + Math.max(0, nowMs - player.lastBudgetRefillMs)
  );
  player.lastBudgetRefillMs = nowMs;

  const fromX = player.positionX;
  const fromZ = player.positionZ;
  const wasDriving = player.driving;
  const frames = player.pendingInputs.splice(0, MAX_FRAMES_PER_TICK);

  for (const frame of frames) {
    // The step is the client's own gap between frames, measured across ticks
    // so a frame that arrives alone is still credited the time it represents.
    const rawStep =
      player.lastFrameTimeMs === undefined
        ? TICK_INTERVAL_MS
        : frame.clientTimeMs - player.lastFrameTimeMs;
    player.lastFrameTimeMs = frame.clientTimeMs;
    const stepMs = Math.min(
      clamp(rawStep, 0, MAX_CREDITED_STEP_MS),
      player.moveBudgetMs
    );
    player.moveBudgetMs -= stepMs;

    updateDriving(room, player, frame.driving === true, frame.vehicleYaw);

    // Never trust the magnitude a client sends; a unit vector is the most it
    // can ever be worth.
    const magnitude = Math.hypot(frame.movement.x, frame.movement.y);
    const scale = magnitude > 1 ? 1 / magnitude : 1;
    let speed = MOVE_SPEED;
    let effectiveMs = stepMs;
    if (player.driving) {
      speed *= VEHICLE_SPEED_MULTIPLIER;
    } else {
      if (nowMs < player.boostedUntilMs) {
        speed *= PICKUP_EFFECTS.speedMultiplier;
      }
      effectiveMs +=
        spendDash(player, Math.min(frame.dashMs ?? 0, stepMs), nowMs) *
        (DASH.speedMultiplier - 1);
    }
    const distance = (speed * effectiveMs) / 1000;
    const toX = player.positionX + frame.movement.x * scale * distance;
    const toZ = player.positionZ + frame.movement.y * scale * distance;

    const resolved = player.driving
      ? resolveVehicleMovement(
          player.positionX,
          player.positionZ,
          toX,
          toZ,
          player.carYaw,
          parkedCarCircles(room, player)
        )
      : resolveMovement(
          player.positionX,
          player.positionZ,
          toX,
          toZ,
          parkedCarCircles(room)
        );
    player.positionX = resolved.x;
    player.positionZ = resolved.z;
    if (player.driving) {
      player.carX = resolved.x;
      player.carZ = resolved.z;
    }

    player.yaw = frame.aimYaw;
    player.lastProcessedInput = frame.sequence;
  }

  const seconds = TICK_INTERVAL_MS / 1000;
  const isContinuous = wasDriving === player.driving;
  player.velocityX = isContinuous ? (player.positionX - fromX) / seconds : 0;
  player.velocityZ = isContinuous ? (player.positionZ - fromZ) / seconds : 0;
}

/** Returns how much of the wanted dash time the rules allow. */
function spendDash(
  player: MatchPlayer,
  wantedMs: number,
  nowMs: number
): number {
  if (wantedMs <= 0) {
    return 0;
  }
  if (player.dashBudgetMs <= 0 && nowMs >= player.nextDashAtMs) {
    player.dashBudgetMs = DASH.durationMs;
    // A little less than the real cooldown, so jitter never eats a dash.
    player.nextDashAtMs = nowMs + DASH.cooldownMs * 0.9;
  }
  const spent = Math.min(wantedMs, Math.max(0, player.dashBudgetMs));
  player.dashBudgetMs -= spent;
  return spent;
}

/**
 * Applies a client's claim that it is (not) behind the wheel. Getting in needs
 * the player to be next to their own car; getting out parks the car where it
 * stands and puts the player on the nearest free spot beside it.
 */
function updateDriving(
  room: Room,
  player: MatchPlayer,
  wantsToDrive: boolean,
  vehicleYaw: number | undefined
): void {
  if (wantsToDrive && !player.driving && player.carSlot !== undefined) {
    const distance = Math.hypot(
      player.positionX - player.carX,
      player.positionZ - player.carZ
    );
    if (distance <= VEHICLE_ENTER_DISTANCE + ENTER_LATENCY_ALLOWANCE) {
      player.driving = true;
      player.positionX = player.carX;
      player.positionZ = player.carZ;
    }
  } else if (!wantsToDrive && player.driving) {
    player.driving = false;
    const exit = getVehicleExit(
      player.carX,
      player.carZ,
      player.carYaw,
      parkedCarCircles(room, player)
    );
    player.positionX = exit.x;
    player.positionZ = exit.z;
  }

  if (
    player.driving &&
    vehicleYaw !== undefined &&
    Number.isFinite(vehicleYaw)
  ) {
    player.carYaw = vehicleYaw;
  }
}

/** Where a player was at a moment in the recent past. */
function positionAt(
  player: MatchPlayer,
  timeMs: number
): { readonly x: number; readonly z: number } {
  let newer = { timeMs: Infinity, x: player.positionX, z: player.positionZ };
  for (let index = player.history.length - 1; index >= 0; index -= 1) {
    const sample = player.history[index];
    if (sample === undefined) {
      break;
    }
    if (sample.timeMs <= timeMs) {
      const span = newer.timeMs - sample.timeMs;
      const ratio =
        Number.isFinite(span) && span > 0 ? (timeMs - sample.timeMs) / span : 0;
      return {
        x: sample.x + (newer.x - sample.x) * ratio,
        z: sample.z + (newer.z - sample.z) * ratio
      };
    }
    newer = sample;
  }
  return newer;
}

/**
 * Resolves a shot. The client only says where it aimed and which moment it had
 * on screen; the shot starts at the host's own position for the shooter, and
 * targets are put back to where the shooter saw them, so nobody has to aim
 * ahead to make up for the connection.
 */
export function resolveFire(
  room: Room,
  shooter: MatchPlayer,
  request: {
    readonly inputSequence: number;
    readonly viewTimeMs: number;
    readonly aimDirection: { readonly x: number; readonly z: number };
  },
  nowMs: number
): readonly ServerMessage[] {
  const weapon = shooter.weapon;
  const stats = WEAPONS[weapon];
  const length = Math.hypot(request.aimDirection.x, request.aimDirection.z);
  if (
    !isLive(room) ||
    !shooter.isAlive ||
    !(length > 1e-6) ||
    nowMs - shooter.lastFireMs < stats.fireIntervalMs * FIRE_INTERVAL_TOLERANCE
  ) {
    return [
      {
        type: "shotResult",
        shooterId: shooter.playerId,
        inputSequence: request.inputSequence,
        accepted: false,
        weapon,
        impacts: []
      }
    ];
  }

  shooter.lastFireMs = nowMs;
  // Shooting gives up spawn protection, so it cannot be used to attack.
  shooter.protectedUntilMs = 0;
  if (weapon !== "pistol") {
    shooter.ammo -= 1;
    if (shooter.ammo <= 0) {
      shooter.weapon = "pistol";
      shooter.ammo = 0;
    }
  }

  const viewTimeMs = clamp(request.viewTimeMs, nowMs - MAX_REWIND_MS, nowMs);
  const targets = [...room.players.values()]
    .filter(
      (candidate) =>
        candidate.isAlive &&
        candidate.team !== shooter.team &&
        nowMs >= candidate.protectedUntilMs
    )
    .map((player) => ({ player, ...positionAt(player, viewTimeMs) }));

  const aimAngle = Math.atan2(request.aimDirection.x, request.aimDirection.z);
  const impacts: {
    point: { x: number; y: number; z: number };
    hitPlayerId: string | null;
  }[] = [];
  const damage = new Map<MatchPlayer, number>();

  for (let pellet = 0; pellet < stats.pellets; pellet += 1) {
    const angle = aimAngle + (room.random() * 2 - 1) * stats.spreadRadians;
    const directionX = Math.sin(angle);
    const directionZ = Math.cos(angle);
    let distance =
      raycastObstacles(
        shooter.positionX,
        shooter.positionZ,
        directionX,
        directionZ,
        stats.rangeMeters
      ) ?? stats.rangeMeters;
    let hit: MatchPlayer | undefined;
    for (const target of targets) {
      const targetDistance = raycastCircle(
        shooter.positionX,
        shooter.positionZ,
        directionX,
        directionZ,
        target.x,
        target.z,
        target.player.driving ? CAR_CIRCLE_RADIUS : PLAYER_RADIUS,
        distance
      );
      if (targetDistance !== undefined) {
        hit = target.player;
        distance = targetDistance;
      }
    }
    if (hit !== undefined) {
      damage.set(hit, (damage.get(hit) ?? 0) + stats.damage);
    }
    impacts.push({
      point: {
        x: round(shooter.positionX + directionX * distance),
        y: 1.35,
        z: round(shooter.positionZ + directionZ * distance)
      },
      hitPlayerId: hit?.playerId ?? null
    });
  }

  const messages: ServerMessage[] = [
    {
      type: "shotResult",
      shooterId: shooter.playerId,
      inputSequence: request.inputSequence,
      accepted: true,
      weapon,
      impacts
    }
  ];
  for (const [target, amount] of damage) {
    applyHit(room, shooter, target, amount, "shot", nowMs, messages);
  }
  return messages;
}

/** Takes damage off a player's shield, then health, and settles the score. */
export function applyHit(
  room: Room,
  attacker: MatchPlayer,
  target: MatchPlayer,
  amount: number,
  cause: "shot" | "car",
  nowMs: number,
  messages: ServerMessage[]
): void {
  if (
    !isLive(room) ||
    !target.isAlive ||
    attacker.team === target.team ||
    nowMs < target.protectedUntilMs
  ) {
    return;
  }

  const absorbed = Math.min(target.shield, amount);
  target.shield -= absorbed;
  target.health = Math.max(0, target.health - (amount - absorbed));
  messages.push({
    type: "damage",
    attackerId: attacker.playerId,
    targetId: target.playerId,
    amount,
    cause,
    remainingHealth: target.health
  });
  if (target.health > 0) {
    return;
  }

  target.isAlive = false;
  target.driving = false;
  target.defeats += 1;
  attacker.eliminations += 1;
  if (room.rounds === undefined) {
    target.respawnAtMs = nowMs + MATCH.respawnDelayMs;
    if (attacker.team === "blue") {
      room.blueScore += 1;
    } else {
      room.redScore += 1;
    }
  }
  messages.push({
    type: "elimination",
    attackerId: attacker.playerId,
    targetId: target.playerId,
    cause,
    blueScore: room.blueScore,
    redScore: room.redScore
  });

  if (
    room.rounds !== undefined &&
    listTeam(room, target.team).every((player) => !player.isAlive)
  ) {
    room.rounds.endRound(attacker.team, nowMs);
    syncRounds(room, room.rounds, nowMs);
    messages.push(buildMatchState(room, nowMs));
  }
}

function stepRamming(
  room: Room,
  nowMs: number,
  messages: ServerMessage[]
): void {
  for (const driver of room.players.values()) {
    if (
      !driver.driving ||
      !driver.isAlive ||
      Math.hypot(driver.velocityX, driver.velocityZ) < RAM_MINIMUM_SPEED
    ) {
      continue;
    }
    const circles = carCircles(driver.carX, driver.carZ, driver.carYaw);
    for (const victim of room.players.values()) {
      if (
        victim.driving ||
        victim.team === driver.team ||
        nowMs < victim.nextRamAtMs ||
        !circles.some(
          (circle) =>
            Math.hypot(
              victim.positionX - circle.x,
              victim.positionZ - circle.z
            ) <
            circle.radius + PLAYER_RADIUS + 0.15
        )
      ) {
        continue;
      }
      victim.nextRamAtMs = nowMs + RAM_PAUSE_MS;
      applyHit(room, driver, victim, RAM_DAMAGE, "car", nowMs, messages);
    }
  }
}

function stepPickups(
  room: Room,
  nowMs: number,
  messages: ServerMessage[]
): void {
  let hasChanged = false;
  for (const item of room.pickups) {
    const spot = PICKUP_SPOTS[item.spot];
    if (spot === undefined) {
      continue;
    }
    if (item.kind === undefined) {
      if (nowMs >= item.returnsAtMs) {
        item.kind =
          spot.kinds[Math.floor(room.random() * spot.kinds.length)] ??
          spot.kinds[0];
        hasChanged = true;
      }
      continue;
    }
    for (const player of room.players.values()) {
      if (
        !player.isAlive ||
        player.driving ||
        Math.hypot(player.positionX - spot.x, player.positionZ - spot.z) >
          PICKUP_RADIUS ||
        !applyPickup(player, item.kind, nowMs)
      ) {
        continue;
      }
      messages.push({
        type: "pickupTaken",
        playerId: player.playerId,
        spot: item.spot,
        kind: item.kind
      });
      item.kind = undefined;
      item.returnsAtMs = nowMs + spot.respawnMs;
      hasChanged = true;
      break;
    }
  }
  if (hasChanged) {
    messages.push(buildPickupState(room));
  }
}

/** Returns false when the item would be wasted, so it stays for others. */
function applyPickup(
  player: MatchPlayer,
  kind: NonNullable<Room["pickups"][number]["kind"]>,
  nowMs: number
): boolean {
  switch (kind) {
    case "health":
      if (player.health >= MAX_HEALTH) {
        return false;
      }
      player.health = Math.min(
        MAX_HEALTH,
        player.health + PICKUP_EFFECTS.health
      );
      return true;
    case "shield":
      if (player.shield >= PICKUP_EFFECTS.shield) {
        return false;
      }
      player.shield = PICKUP_EFFECTS.shield;
      return true;
    case "speed":
      player.boostedUntilMs = nowMs + PICKUP_EFFECTS.speedDurationMs;
      return true;
    case "shotgun":
    case "blaster":
      // Bots keep their pistol, so weapons are always left for people.
      if (player.bot !== undefined) {
        return false;
      }
      player.weapon = kind;
      player.ammo = WEAPONS[kind].ammo;
      return true;
  }
}

function resetPickups(room: Room): void {
  for (const item of room.pickups) {
    item.kind = undefined;
    item.returnsAtMs = 0;
  }
}

function respawnAll(
  room: Room,
  nowMs: number,
  messages: ServerMessage[]
): void {
  resetPickups(room);
  for (const player of room.players.values()) {
    respawnPlayer(room, player, nowMs);
    messages.push(toRespawnMessage(player));
  }
}

function resetScores(room: Room): void {
  room.blueScore = 0;
  room.redScore = 0;
  for (const player of room.players.values()) {
    player.eliminations = 0;
    player.defeats = 0;
  }
}

function advancePhase(
  room: Room,
  nowMs: number,
  messages: ServerMessage[]
): void {
  const previousPhase = room.phase;
  const hasBothTeams =
    listTeam(room, "blue").length > 0 && listTeam(room, "red").length > 0;

  if (!hasBothTeams) {
    room.phase = "waiting_for_players";
    room.phaseEndsAtMs = 0;
    room.rounds = undefined;
  } else if (room.settings.mode === "coop") {
    if (room.rounds === undefined) {
      room.rounds = new RoundMatch(nowMs);
      resetScores(room);
    }
    room.rounds.update(nowMs);
    // Also covers the last one standing leaving the game.
    for (const team of ["blue", "red"] as const) {
      if (listTeam(room, team).every((player) => !player.isAlive)) {
        room.rounds.endRound(team === "blue" ? "red" : "blue", nowMs);
      }
    }
    if (room.rounds.consumeRoundReset()) {
      if (room.rounds.getState(nowMs).phase === "warmup") {
        resetScores(room);
      }
      respawnAll(room, nowMs, messages);
    }
    syncRounds(room, room.rounds, nowMs);
  } else {
    advanceBattle(room, nowMs, messages);
  }

  if (room.phase !== previousPhase) {
    messages.push(buildMatchState(room, nowMs));
  }
}

function advanceBattle(
  room: Room,
  nowMs: number,
  messages: ServerMessage[]
): void {
  const startWarmup = (): void => {
    room.phase = "warmup";
    room.phaseEndsAtMs = nowMs + BATTLE_WARMUP_MS;
    resetScores(room);
    respawnAll(room, nowMs, messages);
  };

  if (room.phase === "waiting_for_players") {
    startWarmup();
  } else if (room.phase === "warmup") {
    if (nowMs >= room.phaseEndsAtMs) {
      room.phase = "in_progress";
      room.phaseEndsAtMs = nowMs + MATCH.durationMs;
    }
  } else if (room.phase === "in_progress") {
    if (
      Math.max(room.blueScore, room.redScore) >= MATCH.scoreLimit ||
      nowMs >= room.phaseEndsAtMs
    ) {
      room.phase = "match_ended";
      room.phaseEndsAtMs = nowMs + MATCH.resultDurationMs;
    }
  } else if (nowMs >= room.phaseEndsAtMs) {
    startWarmup();
  }
}

/** Copies the round clock into the room, which is what players are told. */
function syncRounds(room: Room, rounds: RoundMatch, nowMs: number): void {
  const state = rounds.getState(nowMs);
  room.phase = state.phase;
  room.phaseEndsAtMs = nowMs + state.remainingMs;
  room.blueScore = state.blueRoundWins;
  room.redScore = state.redRoundWins;
}

export function buildMatchState(room: Room, nowMs: number): ServerMessage {
  return {
    type: "matchState",
    mode: room.settings.mode,
    round: room.rounds?.getState(nowMs).roundNumber ?? 1,
    scoreToWin: room.rounds?.getRoundsToWin() ?? MATCH.scoreLimit,
    scoreboard: [...room.players.values()].map((player) => ({
      playerId: player.playerId,
      eliminations: player.eliminations,
      defeats: player.defeats
    })),
    phase: room.phase,
    blueScore: room.blueScore,
    redScore: room.redScore,
    remainingMs: Math.max(0, Math.round(room.phaseEndsAtMs - nowMs)),
    winningTeam: findWinner(room, nowMs)
  };
}

function findWinner(room: Room, nowMs: number): Team | null {
  if (room.rounds !== undefined) {
    const state = room.rounds.getState(nowMs);
    if (state.phase === "match_ended") {
      return state.matchWinner;
    }
    return state.phase !== "round_ended" || state.lastRoundWinner === "draw"
      ? null
      : state.lastRoundWinner;
  }
  if (room.phase !== "match_ended" || room.blueScore === room.redScore) {
    return null;
  }
  return room.blueScore > room.redScore ? "blue" : "red";
}

export function buildPickupState(room: Room): ServerMessage {
  return {
    type: "pickupState",
    items: room.pickups.flatMap((item) =>
      item.kind === undefined ? [] : [{ spot: item.spot, kind: item.kind }]
    )
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
