import { z } from "zod";

import { carSchema } from "./car.js";
import { skinSchema } from "./skin.js";

export * from "./car.js";
export * from "./skin.js";
export * from "./skinLibrary.js";

export const PROTOCOL_VERSION = 2 as const;

const identifierSchema = z.string().min(1).max(128);
const timestampSchema = z.number().int().nonnegative();
const sequenceSchema = z.number().int().nonnegative();

export const vector2Schema = z
  .object({
    x: z.number(),
    y: z.number()
  })
  .strict();

export const vector3Schema = z
  .object({
    x: z.number(),
    y: z.number(),
    z: z.number()
  })
  .strict();

export const teamSchema = z.enum(["blue", "red"]);
export const matchPhaseSchema = z.enum([
  "waiting_for_players",
  "warmup",
  "in_progress",
  "round_ended",
  "intermission",
  "match_ended"
]);
/** "battle": blue against red with respawns. "coop": all humans against bots. */
export const matchModeSchema = z.enum(["battle", "coop"]);
export const weaponSchema = z.enum(["pistol", "shotgun", "blaster"]);
export const pickupKindSchema = z.enum([
  "health",
  "shield",
  "speed",
  "shotgun",
  "blaster"
]);

export const inputFrameSchema = z
  .object({
    sequence: sequenceSchema,
    clientTimeMs: timestampSchema,
    movement: vector2Schema,
    aimYaw: z.number(),
    aimPitch: z.number(),
    /** Whether the player is behind the wheel of their own car. */
    driving: z.boolean().optional(),
    /** Heading of the car, which is independent of where the player aims. */
    vehicleYaw: z.number().optional(),
    /** Milliseconds of dash speed used since the previous frame. */
    dashMs: z.number().min(0).max(1_000).optional()
  })
  .strict();

export const MAX_DISPLAY_NAME_LENGTH = 16 as const;

const helloSchema = z
  .object({
    type: z.literal("hello"),
    protocolVersion: z.literal(PROTOCOL_VERSION),
    /** Random per page, so a returning guest takes over their old seat. */
    clientId: identifierSchema,
    displayName: z.string().max(64),
    clientBuild: z.string().min(1).max(128)
  })
  .strict();

/**
 * Room codes are the invite mechanism: short enough to read aloud, and drawn
 * from an alphabet without the characters that are easy to confuse by sight.
 */
export const ROOM_CODE_LENGTH = 5 as const;
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789" as const;

export const roomCodeSchema = z
  .string()
  .length(ROOM_CODE_LENGTH)
  .regex(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]+$/u);

/** What somebody typed, as a code: upper case, without look-alikes or spaces. */
export function normalizeRoomCode(value: string): string {
  return Array.from(value.toUpperCase())
    .filter((character) => ROOM_CODE_ALPHABET.includes(character))
    .join("")
    .slice(0, ROOM_CODE_LENGTH);
}

/** Trims a typed name and drops characters that could be read as markup. */
export function normalizeDisplayName(value: string): string {
  const cleaned = value
    .replace(/[<>&"`]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return Array.from(cleaned).slice(0, MAX_DISPLAY_NAME_LENGTH).join("").trim();
}

const joinSchema = z
  .object({
    type: z.literal("join")
  })
  .strict();

const inputBatchSchema = z
  .object({
    type: z.literal("inputBatch"),
    frames: z.array(inputFrameSchema).min(1).max(16)
  })
  .strict();

const fireIntentSchema = z
  .object({
    type: z.literal("fireIntent"),
    inputSequence: sequenceSchema,
    /** Host clock of the moment the shooter had on screen when firing. */
    viewTimeMs: timestampSchema,
    aimDirection: vector3Schema
  })
  .strict();

const setSkinSchema = z
  .object({
    type: z.literal("setSkin"),
    skin: skinSchema
  })
  .strict();

const setCarSchema = z
  .object({
    type: z.literal("setCar"),
    car: carSchema
  })
  .strict();

const heartbeatSchema = z
  .object({
    type: z.literal("heartbeat"),
    clientTimeMs: timestampSchema
  })
  .strict();

const leaveMatchSchema = z
  .object({
    type: z.literal("leaveMatch")
  })
  .strict();

export const clientMessageSchema = z.discriminatedUnion("type", [
  helloSchema,
  joinSchema,
  setSkinSchema,
  setCarSchema,
  inputBatchSchema,
  fireIntentSchema,
  heartbeatSchema,
  leaveMatchSchema
]);

const welcomeSchema = z
  .object({
    type: z.literal("welcome"),
    protocolVersion: z.literal(PROTOCOL_VERSION),
    hostBuild: z.string().min(1).max(128),
    serverTimeMs: timestampSchema
  })
  .strict();

export const roomMemberSchema = z
  .object({
    playerId: identifierSchema,
    displayName: z.string().min(1).max(64),
    team: teamSchema,
    isBot: z.boolean(),
    skin: skinSchema,
    car: carSchema,
    /** The bay this player's car parks in. Bots without a car have none. */
    carSlot: z.number().int().nonnegative().optional()
  })
  .strict();

const joinAcceptedSchema = z
  .object({
    type: z.literal("joinAccepted"),
    playerId: identifierSchema,
    /** Empty in solo play, where there is no room to join. */
    roomCode: z.union([roomCodeSchema, z.literal("")]),
    team: teamSchema,
    serverTick: sequenceSchema,
    members: z.array(roomMemberSchema).max(20)
  })
  .strict();

const playerJoinedSchema = z
  .object({
    type: z.literal("playerJoined"),
    member: roomMemberSchema
  })
  .strict();

const playerLeftSchema = z
  .object({
    type: z.literal("playerLeft"),
    playerId: identifierSchema
  })
  .strict();

const skinChangedSchema = z
  .object({
    type: z.literal("skinChanged"),
    playerId: identifierSchema,
    skin: skinSchema
  })
  .strict();

const carChangedSchema = z
  .object({
    type: z.literal("carChanged"),
    playerId: identifierSchema,
    car: carSchema
  })
  .strict();

const joinRejectedSchema = z
  .object({
    type: z.literal("joinRejected"),
    reason: z.enum(["invalid_request", "room_full"])
  })
  .strict();

export const playerSnapshotSchema = z
  .object({
    playerId: identifierSchema,
    team: teamSchema,
    position: vector3Schema,
    velocity: vector3Schema,
    yaw: z.number(),
    pitch: z.number(),
    health: z.number().int().nonnegative(),
    /** Absorbs damage before health does. */
    shield: z.number().int().nonnegative(),
    weapon: weaponSchema,
    /** Shots left in a picked-up weapon; the pistol never runs out. */
    ammo: z.number().int().nonnegative(),
    isBoosted: z.boolean(),
    isProtected: z.boolean(),
    isAlive: z.boolean(),
    lastProcessedInput: sequenceSchema,
    /** Where the player's car is, and whether they are driving it. */
    vehicle: z
      .object({
        x: z.number(),
        z: z.number(),
        yaw: z.number(),
        driving: z.boolean()
      })
      .strict()
      .optional()
  })
  .strict();

const snapshotSchema = z
  .object({
    type: z.literal("snapshot"),
    serverTick: sequenceSchema,
    serverTimeMs: timestampSchema,
    players: z.array(playerSnapshotSchema).max(20)
  })
  .strict();

const shotResultSchema = z
  .object({
    type: z.literal("shotResult"),
    shooterId: identifierSchema,
    inputSequence: sequenceSchema,
    accepted: z.boolean(),
    weapon: weaponSchema,
    /** One entry per projectile, so every tracer can be drawn. */
    impacts: z
      .array(
        z
          .object({
            point: vector3Schema,
            hitPlayerId: identifierSchema.nullable()
          })
          .strict()
      )
      .max(12)
  })
  .strict();

const damageSchema = z
  .object({
    type: z.literal("damage"),
    attackerId: identifierSchema,
    targetId: identifierSchema,
    amount: z.number().int().positive(),
    cause: z.enum(["shot", "car"]),
    remainingHealth: z.number().int().nonnegative()
  })
  .strict();

const eliminationSchema = z
  .object({
    type: z.literal("elimination"),
    attackerId: identifierSchema,
    targetId: identifierSchema,
    cause: z.enum(["shot", "car"]),
    blueScore: z.number().int().nonnegative(),
    redScore: z.number().int().nonnegative()
  })
  .strict();

const respawnSchema = z
  .object({
    type: z.literal("respawn"),
    playerId: identifierSchema,
    position: vector3Schema,
    yaw: z.number(),
    protectionEndsAtMs: timestampSchema
  })
  .strict();

const pickupStateSchema = z
  .object({
    type: z.literal("pickupState"),
    /** Every item lying around right now; its place follows from the spot. */
    items: z
      .array(
        z
          .object({
            spot: z.number().int().nonnegative(),
            kind: pickupKindSchema
          })
          .strict()
      )
      .max(32)
  })
  .strict();

const pickupTakenSchema = z
  .object({
    type: z.literal("pickupTaken"),
    playerId: identifierSchema,
    spot: z.number().int().nonnegative(),
    kind: pickupKindSchema
  })
  .strict();

export const scoreEntrySchema = z
  .object({
    playerId: identifierSchema,
    eliminations: z.number().int().nonnegative(),
    defeats: z.number().int().nonnegative()
  })
  .strict();

const matchStateSchema = z
  .object({
    type: z.literal("matchState"),
    mode: matchModeSchema,
    round: z.number().int().positive(),
    scoreToWin: z.number().int().positive(),
    scoreboard: z.array(scoreEntrySchema).max(20),
    phase: matchPhaseSchema,
    blueScore: z.number().int().nonnegative(),
    redScore: z.number().int().nonnegative(),
    remainingMs: timestampSchema,
    winningTeam: teamSchema.nullable()
  })
  .strict();

const protocolErrorSchema = z
  .object({
    type: z.literal("protocolError"),
    code: z.enum(["invalid_message", "unsupported_protocol"]),
    fatal: z.boolean()
  })
  .strict();

const roomClosedSchema = z
  .object({
    type: z.literal("roomClosed")
  })
  .strict();

export const serverMessageSchema = z.discriminatedUnion("type", [
  welcomeSchema,
  joinAcceptedSchema,
  joinRejectedSchema,
  playerJoinedSchema,
  playerLeftSchema,
  skinChangedSchema,
  carChangedSchema,
  snapshotSchema,
  shotResultSchema,
  damageSchema,
  eliminationSchema,
  respawnSchema,
  matchStateSchema,
  pickupStateSchema,
  pickupTakenSchema,
  protocolErrorSchema,
  roomClosedSchema
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type InputFrame = z.infer<typeof inputFrameSchema>;
export type MatchMode = z.infer<typeof matchModeSchema>;
export type PickupKind = z.infer<typeof pickupKindSchema>;
export type ScoreEntry = z.infer<typeof scoreEntrySchema>;
export type Weapon = z.infer<typeof weaponSchema>;
export type MatchPhase = z.infer<typeof matchPhaseSchema>;
export type PlayerSnapshot = z.infer<typeof playerSnapshotSchema>;
export type RoomMember = z.infer<typeof roomMemberSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type Team = z.infer<typeof teamSchema>;
export type Vector2 = z.infer<typeof vector2Schema>;
export type Vector3 = z.infer<typeof vector3Schema>;

export function parseClientMessage(value: unknown): ClientMessage {
  return clientMessageSchema.parse(value);
}

export function parseServerMessage(value: unknown): ServerMessage {
  return serverMessageSchema.parse(value);
}
