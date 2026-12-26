import {
  PROTOCOL_VERSION,
  normalizeDisplayName,
  parseClientMessage,
  type CarDesign,
  type ClientMessage,
  type ServerMessage,
  type Skin,
  type Team
} from "@scooter-shooter/protocol";

import { addBot } from "./bots.js";
import {
  buildMatchState,
  buildPickupState,
  resolveFire,
  respawnPlayer,
  stepRoom
} from "./engine.js";
import {
  MAX_BOTS,
  MAX_HUMANS,
  addPlayer,
  countHumans,
  createRoom,
  listTeam,
  toRoomMember,
  type MatchPlayer,
  type MatchSettings,
  type Room
} from "./room.js";

/** A guest that sends nothing for this long is gone. */
export const PLAYER_TIMEOUT_MS = 20_000;
/** Input frames kept per player before the oldest are dropped. */
const MAX_PENDING_INPUTS = 32;

export interface MatchHostOptions {
  readonly settings: MatchSettings;
  /** Shown to everybody; empty for solo play. */
  readonly roomCode: string;
  readonly build: string;
  readonly now?: () => number;
  readonly random?: () => number;
}

export interface HostedConnection {
  /** Hands over one message, exactly as it arrived. */
  receive(message: unknown): void;
  /** The line is gone. */
  disconnect(): void;
}

interface Connection {
  readonly send: (message: ServerMessage) => void;
  readonly close: () => void;
  readonly canTimeOut: boolean;
  clientId: string | undefined;
  displayName: string;
  skin: Skin | undefined;
  car: CarDesign | undefined;
  player: MatchPlayer | undefined;
  lastSeenMs: number;
}

/**
 * Runs one match and everybody's connection to it. It lives in the browser of
 * the player who opened the game. That player is connected in memory and all
 * others over a direct line, but the rules treat them alike.
 */
export class MatchHost {
  readonly #options: MatchHostOptions;
  readonly #now: () => number;
  readonly #room: Room;
  readonly #connections = new Set<Connection>();
  /** Seats of guests whose line broke, so they get their team and score back. */
  readonly #left = new Map<
    string,
    { team: Team; eliminations: number; defeats: number }
  >();

  constructor(options: MatchHostOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => Date.now());
    this.#room = createRoom(
      {
        ...options.settings,
        bots: Math.max(0, Math.min(MAX_BOTS, options.settings.bots))
      },
      options.random ?? Math.random
    );
  }

  /** The live match, for tests and diagnostics. */
  get room(): Room {
    return this.#room;
  }

  connect(
    send: (message: ServerMessage) => void,
    close: () => void = () => undefined,
    options: { readonly canTimeOut?: boolean } = {}
  ): HostedConnection {
    const connection: Connection = {
      send,
      close,
      canTimeOut: options.canTimeOut ?? true,
      clientId: undefined,
      displayName: "",
      skin: undefined,
      car: undefined,
      player: undefined,
      lastSeenMs: this.#now()
    };
    this.#connections.add(connection);
    return {
      receive: (message) => {
        if (this.#connections.has(connection)) {
          this.#receive(connection, message);
        }
      },
      disconnect: () => {
        this.#drop(connection);
      }
    };
  }

  /** Advances the match by one tick; call this 20 times a second. */
  step(): void {
    const nowMs = this.#now();
    for (const connection of [...this.#connections]) {
      if (
        connection.canTimeOut &&
        nowMs - connection.lastSeenMs > PLAYER_TIMEOUT_MS
      ) {
        this.#drop(connection);
        connection.close();
      }
    }
    if (this.#room.players.size === 0) {
      return;
    }
    for (const message of stepRoom(this.#room, nowMs)) {
      this.#broadcast(message);
    }
  }

  /** Tells everybody that the game is over and hangs up. */
  close(): void {
    this.#broadcast({ type: "roomClosed" });
    for (const connection of this.#connections) {
      connection.close();
    }
    this.#connections.clear();
  }

  #broadcast(message: ServerMessage, except?: Connection): void {
    for (const connection of this.#connections) {
      if (connection.player !== undefined && connection !== except) {
        connection.send(message);
      }
    }
  }

  #receive(connection: Connection, raw: unknown): void {
    const nowMs = this.#now();
    connection.lastSeenMs = nowMs;

    if (isOtherVersion(raw)) {
      connection.send({
        type: "protocolError",
        code: "unsupported_protocol",
        fatal: true
      });
      return;
    }
    let message: ClientMessage;
    try {
      message = parseClientMessage(raw);
    } catch {
      connection.send({
        type: "protocolError",
        code: "invalid_message",
        fatal: false
      });
      return;
    }

    const player = connection.player;
    switch (message.type) {
      case "hello":
        connection.clientId = message.clientId;
        connection.displayName =
          normalizeDisplayName(message.displayName) || "Player";
        connection.send({
          type: "welcome",
          protocolVersion: PROTOCOL_VERSION,
          hostBuild: this.#options.build,
          serverTimeMs: nowMs
        });
        return;
      case "join":
        this.#join(connection, nowMs);
        return;
      case "setSkin":
        connection.skin = message.skin;
        if (player !== undefined) {
          player.skin = message.skin;
          this.#broadcast({
            type: "skinChanged",
            playerId: player.playerId,
            skin: message.skin
          });
        }
        return;
      case "setCar":
        connection.car = message.car;
        if (player !== undefined) {
          player.car = message.car;
          this.#broadcast({
            type: "carChanged",
            playerId: player.playerId,
            car: message.car
          });
        }
        return;
      case "inputBatch":
        if (player === undefined) {
          return;
        }
        // Frames are sent more than once, in case one gets lost on the way.
        for (const frame of message.frames) {
          if (frame.sequence > player.lastQueuedInput) {
            player.lastQueuedInput = frame.sequence;
            player.pendingInputs.push(frame);
          }
        }
        player.pendingInputs.splice(
          0,
          Math.max(0, player.pendingInputs.length - MAX_PENDING_INPUTS)
        );
        return;
      case "fireIntent":
        if (player !== undefined) {
          for (const result of resolveFire(
            this.#room,
            player,
            message,
            nowMs
          )) {
            this.#broadcast(result);
          }
        }
        return;
      case "heartbeat":
        return;
      case "leaveMatch":
        this.#leave(connection);
        return;
    }
  }

  #join(connection: Connection, nowMs: number): void {
    if (connection.clientId === undefined) {
      connection.send({ type: "joinRejected", reason: "invalid_request" });
      return;
    }
    // Somebody whose line broke comes back before the old one timed out.
    for (const other of [...this.#connections]) {
      if (other !== connection && other.clientId === connection.clientId) {
        this.#drop(other);
        other.close();
      }
    }
    this.#leave(connection);
    if (countHumans(this.#room) >= MAX_HUMANS) {
      connection.send({ type: "joinRejected", reason: "room_full" });
      return;
    }

    const seat = this.#left.get(connection.clientId);
    const player = addPlayer(this.#room, {
      displayName: this.#uniqueName(connection.displayName),
      team: seat?.team ?? this.#pickTeam(),
      skin: connection.skin,
      car: connection.car,
      nowMs
    });
    player.eliminations = seat?.eliminations ?? 0;
    player.defeats = seat?.defeats ?? 0;
    respawnPlayer(this.#room, player, nowMs);
    // The others hear about the newcomer first, then about bots changing side.
    this.#broadcast({ type: "playerJoined", member: toRoomMember(player) });
    this.#balanceBots(nowMs);

    connection.send({
      type: "joinAccepted",
      playerId: player.playerId,
      roomCode: this.#options.roomCode,
      team: player.team,
      serverTick: this.#room.tick,
      members: [...this.#room.players.values()].map(toRoomMember)
    });
    connection.player = player;
    connection.send(buildMatchState(this.#room, nowMs));
    connection.send(buildPickupState(this.#room));
  }

  #leave(connection: Connection): void {
    const player = connection.player;
    if (player === undefined) {
      return;
    }
    connection.player = undefined;
    if (connection.clientId !== undefined) {
      this.#left.set(connection.clientId, {
        team: player.team,
        eliminations: player.eliminations,
        defeats: player.defeats
      });
    }
    this.#remove(player);
    if (countHumans(this.#room) > 0) {
      this.#balanceBots(this.#now());
    }
  }

  #remove(player: MatchPlayer): void {
    this.#room.players.delete(player.playerId);
    this.#broadcast({ type: "playerLeft", playerId: player.playerId });
  }

  #drop(connection: Connection): void {
    if (this.#connections.delete(connection)) {
      this.#leave(connection);
    }
  }

  /** Two people called Kim become "Kim" and "Kim 2". */
  #uniqueName(name: string): string {
    const taken = new Set(
      [...this.#room.players.values()].map((player) => player.displayName)
    );
    let candidate = name;
    for (let number = 2; taken.has(candidate); number += 1) {
      candidate = `${name} ${String(number)}`;
    }
    return candidate;
  }

  /** People are spread evenly; in co-op they all stand together. */
  #pickTeam(): Team {
    if (this.#room.settings.mode === "coop") {
      return "blue";
    }
    const people = (team: Team): number =>
      listTeam(this.#room, team).filter((player) => player.bot === undefined)
        .length;
    return people("blue") <= people("red") ? "blue" : "red";
  }

  /** Adds missing bots and moves them until both teams are the same size. */
  #balanceBots(nowMs: number): void {
    const room = this.#room;
    const isBot = (player: MatchPlayer): boolean => player.bot !== undefined;
    const add = (team: Team): void => {
      const bot = addBot(room, team, nowMs);
      respawnPlayer(room, bot, nowMs);
      this.#broadcast({ type: "playerJoined", member: toRoomMember(bot) });
    };
    const smallerTeam = (): Team =>
      listTeam(room, "blue").length < listTeam(room, "red").length
        ? "blue"
        : "red";

    let missing =
      room.settings.bots - [...room.players.values()].filter(isBot).length;
    while (missing > 0) {
      add(room.settings.mode === "coop" ? "red" : smallerTeam());
      missing -= 1;
    }
    if (room.settings.mode === "coop") {
      return;
    }
    for (let moves = 0; moves < MAX_BOTS; moves += 1) {
      const smaller = smallerTeam();
      const larger = smaller === "blue" ? "red" : "blue";
      const bot = listTeam(room, larger).find(isBot);
      if (
        bot === undefined ||
        listTeam(room, larger).length - listTeam(room, smaller).length < 2
      ) {
        return;
      }
      this.#remove(bot);
      add(smaller);
    }
  }
}

function isOtherVersion(raw: unknown): boolean {
  return (
    typeof raw === "object" &&
    raw !== null &&
    "type" in raw &&
    raw.type === "hello" &&
    "protocolVersion" in raw &&
    raw.protocolVersion !== PROTOCOL_VERSION
  );
}
