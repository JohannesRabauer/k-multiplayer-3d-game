import {
  DEFAULT_CAR,
  DEFAULT_SKIN,
  type CarDesign,
  type InputFrame,
  type MatchMode,
  type MatchPhase,
  type PickupKind,
  type RoomMember,
  type Skin,
  type Team,
  type Weapon
} from "@scooter-shooter/protocol";
import {
  MAX_PARKING_SLOTS,
  PICKUP_SPOTS,
  type RoundMatch,
  getParkingSlot
} from "@scooter-shooter/simulation";

export type BotDifficulty = "easy" | "normal" | "hard";

export interface MatchSettings {
  readonly mode: MatchMode;
  readonly bots: number;
  readonly difficulty: BotDifficulty;
}

export const MAX_HUMANS = 8;
export const MAX_BOTS = 8;

/** What a bot remembers between ticks. */
export interface BotMind {
  acquiredAtMs: number | undefined;
  nextAttackAtMs: number;
  nextThoughtAtMs: number;
  shotsInBurst: number;
  strafeSign: 1 | -1;
  waypoint: { readonly x: number; readonly z: number } | undefined;
}

export interface PositionSample {
  readonly timeMs: number;
  readonly x: number;
  readonly z: number;
}

export interface MatchPlayer {
  readonly playerId: string;
  readonly displayName: string;
  readonly bot: BotMind | undefined;
  team: Team;
  skin: Skin;
  car: CarDesign;
  /** Bay the car is assigned to; undefined for a bot without a car. */
  carSlot: number | undefined;
  carX: number;
  carZ: number;
  carYaw: number;
  driving: boolean;
  positionX: number;
  positionZ: number;
  velocityX: number;
  velocityZ: number;
  yaw: number;
  health: number;
  shield: number;
  weapon: Weapon;
  /** Shots left in a picked-up weapon. */
  ammo: number;
  boostedUntilMs: number;
  protectedUntilMs: number;
  dashBudgetMs: number;
  nextDashAtMs: number;
  nextRamAtMs: number;
  isAlive: boolean;
  respawnAtMs: number;
  eliminations: number;
  defeats: number;
  lastProcessedInput: number;
  lastQueuedInput: number;
  pendingInputs: InputFrame[];
  /** Client clock of the last consumed input frame, so steps span ticks. */
  lastFrameTimeMs: number | undefined;
  /** Movement time the player may still spend; refilled from the host clock. */
  moveBudgetMs: number;
  lastBudgetRefillMs: number;
  lastFireMs: number;
  /** Recent positions, to judge shots by what the shooter saw. */
  readonly history: PositionSample[];
}

export interface PickupItem {
  readonly spot: number;
  kind: PickupKind | undefined;
  returnsAtMs: number;
}

export interface Room {
  readonly settings: MatchSettings;
  readonly random: () => number;
  readonly players: Map<string, MatchPlayer>;
  readonly pickups: PickupItem[];
  /** Only in co-op, which is played in rounds. */
  rounds: RoundMatch | undefined;
  tick: number;
  blueScore: number;
  redScore: number;
  phase: MatchPhase;
  phaseEndsAtMs: number;
}

export function createRoom(
  settings: MatchSettings,
  random: () => number
): Room {
  return {
    settings,
    random,
    players: new Map(),
    pickups: PICKUP_SPOTS.map((_, spot) => ({
      spot,
      kind: undefined,
      returnsAtMs: 0
    })),
    rounds: undefined,
    tick: 0,
    blueScore: 0,
    redScore: 0,
    phase: "waiting_for_players",
    phaseEndsAtMs: 0
  };
}

export function createId(): string {
  // Not randomUUID: that is missing on pages served over plain http in a LAN.
  return [...crypto.getRandomValues(new Uint8Array(12))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function listTeam(room: Room, team: Team): MatchPlayer[] {
  return [...room.players.values()].filter((player) => player.team === team);
}

export function countHumans(room: Room): number {
  return [...room.players.values()].filter((player) => player.bot === undefined)
    .length;
}

export function addPlayer(
  room: Room,
  options: {
    readonly displayName: string;
    readonly team: Team;
    readonly bot?: BotMind;
    readonly skin?: Skin | undefined;
    readonly car?: CarDesign | undefined;
    readonly nowMs: number;
  }
): MatchPlayer {
  const player: MatchPlayer = {
    playerId: createId(),
    displayName: options.displayName,
    bot: options.bot,
    team: options.team,
    skin: options.skin ?? { ...DEFAULT_SKIN },
    car: options.car ?? { ...DEFAULT_CAR },
    carSlot: findFreeBay(room, options.team),
    carX: 0,
    carZ: 0,
    carYaw: 0,
    driving: false,
    positionX: 0,
    positionZ: 0,
    velocityX: 0,
    velocityZ: 0,
    yaw: 0,
    health: 100,
    shield: 0,
    weapon: "pistol",
    ammo: 0,
    boostedUntilMs: 0,
    protectedUntilMs: 0,
    dashBudgetMs: 0,
    nextDashAtMs: 0,
    nextRamAtMs: 0,
    isAlive: true,
    respawnAtMs: 0,
    eliminations: 0,
    defeats: 0,
    lastProcessedInput: 0,
    lastQueuedInput: 0,
    pendingInputs: [],
    lastFrameTimeMs: undefined,
    moveBudgetMs: 0,
    lastBudgetRefillMs: options.nowMs,
    lastFireMs: 0,
    history: []
  };
  if (player.carSlot === undefined && options.bot === undefined) {
    // People always get a car; a bot hands over its bay.
    const donor = [...room.players.values()].find(
      (other) => other.bot !== undefined && other.carSlot !== undefined
    );
    player.carSlot = donor?.carSlot;
    if (donor !== undefined) {
      donor.carSlot = undefined;
    }
  }
  parkCar(player);
  room.players.set(player.playerId, player);
  return player;
}

export function parkCar(player: MatchPlayer): void {
  player.driving = false;
  if (player.carSlot === undefined) {
    return;
  }
  const bay = getParkingSlot(player.carSlot);
  player.carX = bay.x;
  player.carZ = bay.z;
  player.carYaw = bay.yaw;
}

/** The first free bay on the team's own side, otherwise any free one. */
function findFreeBay(room: Room, team: Team): number | undefined {
  const taken = new Set(
    [...room.players.values()].map((player) => player.carSlot)
  );
  const bays = Array.from({ length: MAX_PARKING_SLOTS }, (_, bay) => bay);
  const isOwnSide = (bay: number): boolean =>
    getParkingSlot(bay).x < 0 === (team === "blue");
  return (
    bays.find((bay) => isOwnSide(bay) && !taken.has(bay)) ??
    bays.find((bay) => !taken.has(bay))
  );
}

export function toRoomMember(player: MatchPlayer): RoomMember {
  return {
    playerId: player.playerId,
    displayName: player.displayName,
    team: player.team,
    isBot: player.bot !== undefined,
    skin: player.skin,
    car: player.car,
    ...(player.carSlot === undefined ? {} : { carSlot: player.carSlot })
  };
}
