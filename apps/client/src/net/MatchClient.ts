import {
  MatchHost,
  TICK_INTERVAL_MS,
  createId,
  type MatchSettings
} from "@scooter-shooter/match";
import {
  PROTOCOL_VERSION,
  ROOM_CODE_LENGTH,
  normalizeRoomCode,
  parseServerMessage,
  type CarDesign,
  type ClientMessage,
  type InputFrame,
  type RoomMember,
  type ServerMessage,
  type Skin,
  type Team
} from "@scooter-shooter/protocol";

import { NetworkError } from "./errors";
import { callRoom, openRoom, type PeerLine } from "./peerLine";
import { startTicker } from "./ticker";

export type ConnectionStatus =
  "connecting" | "joining" | "connected" | "reconnecting";

export interface PlayerProfile {
  readonly displayName: string;
  readonly skin: Skin;
  readonly car: CarDesign;
}

export interface MatchClientOptions {
  /** Read on every (re)connection. */
  readonly getProfile: () => PlayerProfile;
  readonly onStatus: (status: ConnectionStatus) => void;
  readonly onMessage: (message: ServerMessage) => void;
  /** The match is over for good, with the reason to show. */
  readonly onEnd: (error: NetworkError) => void;
}

export interface JoinedMatch {
  readonly playerId: string;
  /** Empty in solo play. */
  readonly roomCode: string;
  readonly team: Team;
  readonly members: readonly RoomMember[];
}

/** The way to the match, whether it runs on this device or on another one. */
interface Transport {
  send(message: ClientMessage, isFast: boolean): void;
  close(): void;
}

const HEARTBEAT_INTERVAL_MS = 2_000;
const RESPONSE_TIMEOUT_MS = 12_000;
/** The host sends 20 states a second, so this much silence means trouble. */
const SILENCE_LIMIT_MS = 15_000;
const MAX_RECONNECT_ATTEMPTS = 4;
/** Every frame is sent this many times, in case a packet gets lost. */
const INPUT_COPIES = 3;

/** One per page, so the host recognises this device when it comes back. */
const CLIENT_ID = createId();

/**
 * This player's connection to a match. Hosting (and playing solo) also starts
 * the match itself, right here in the browser; joining connects to the device
 * of whoever hosts.
 */
export class MatchClient {
  readonly #options: MatchClientOptions;
  readonly #waiters = new Set<(message: ServerMessage) => void>();
  readonly #recentFrames: InputFrame[] = [];
  #transport: Transport | undefined;
  #match: JoinedMatch | undefined;
  #isGuest = false;
  #isClosed = false;
  #inputSequence = 0;
  #reconnectAttempts = 0;
  #lastHeardMs = 0;
  #lastSnapshotTick = 0;
  #heartbeat: number | undefined;

  constructor(options: MatchClientOptions) {
    this.#options = options;
  }

  get match(): JoinedMatch | undefined {
    return this.#match;
  }

  /** Whether this device runs the match. */
  get isHost(): boolean {
    return !this.#isGuest;
  }

  takeInputSequence(): number {
    this.#inputSequence += 1;
    return this.#inputSequence;
  }

  async playSolo(settings: MatchSettings): Promise<JoinedMatch> {
    this.#transport = this.#startMatch(settings, "", () => undefined);
    return this.#join();
  }

  /** Opens a game for others; its code is in the result. */
  async hostRoom(settings: MatchSettings): Promise<JoinedMatch> {
    this.#options.onStatus("connecting");
    let addGuest: (line: PeerLine) => void = (line) => {
      line.close();
    };
    const room = await openRoom((line) => {
      addGuest(line);
    });
    if (this.#isClosed) {
      room.close();
      throw new NetworkError("gone");
    }
    this.#transport = this.#startMatch(
      settings,
      room.code,
      (host) => {
        addGuest = (line) => {
          connectGuest(host, line);
        };
      },
      () => {
        room.close();
      }
    );
    return this.#join();
  }

  /** Joins the game somebody else has opened. */
  async joinRoom(typedCode: string): Promise<JoinedMatch> {
    const code = normalizeRoomCode(typedCode);
    if (code.length !== ROOM_CODE_LENGTH) {
      throw new NetworkError("code");
    }
    this.#isGuest = true;
    await this.#call(code);
    return this.#join();
  }

  sendInput(frame: InputFrame): void {
    this.#recentFrames.push(frame);
    if (this.#recentFrames.length > INPUT_COPIES) {
      this.#recentFrames.shift();
    }
    this.#transport?.send(
      { type: "inputBatch", frames: [...this.#recentFrames] },
      true
    );
  }

  sendFire(
    direction: { readonly x: number; readonly z: number },
    viewTimeMs: number
  ): void {
    this.#transport?.send(
      {
        type: "fireIntent",
        inputSequence: this.#inputSequence,
        viewTimeMs: Math.max(0, Math.round(viewTimeMs)),
        aimDirection: { x: direction.x, y: 0, z: direction.z }
      },
      false
    );
  }

  disconnect(): void {
    if (this.#isClosed) {
      return;
    }
    this.#isClosed = true;
    this.#transport?.send({ type: "leaveMatch" }, false);
    this.#hangUp();
  }

  #startMatch(
    settings: MatchSettings,
    roomCode: string,
    onStarted: (host: MatchHost) => void,
    onClosed: () => void = () => undefined
  ): Transport {
    const host = new MatchHost({ settings, roomCode, build: "web" });
    const stopTicker = startTicker(TICK_INTERVAL_MS, () => {
      host.step();
    });
    const line = host.connect(
      (message) => {
        // Never answer within the call, so both kinds of line behave alike.
        queueMicrotask(() => {
          this.#receive(message);
        });
      },
      undefined,
      { canTimeOut: false }
    );
    onStarted(host);
    return {
      send: (message) => {
        line.receive(message);
      },
      close: () => {
        stopTicker();
        host.close();
        onClosed();
      }
    };
  }

  async #call(code: string): Promise<void> {
    this.#options.onStatus(
      this.#match === undefined ? "connecting" : "reconnecting"
    );
    const line = await callRoom(code);
    if (this.#isClosed) {
      line.close();
      throw new NetworkError("gone");
    }
    line.onClose = () => {
      this.#onLineLost();
    };
    line.onMessage = (raw) => {
      let message: ServerMessage;
      try {
        message = parseServerMessage(raw);
      } catch {
        return;
      }
      this.#receive(message);
    };
    this.#transport = {
      send: (message, isFast) => {
        if (isFast) {
          line.sendFast(message);
        } else {
          line.send(message);
        }
      },
      close: () => {
        line.close();
      }
    };
    this.#lastHeardMs = performance.now();
    window.clearInterval(this.#heartbeat);
    this.#heartbeat = window.setInterval(() => {
      this.#transport?.send(
        { type: "heartbeat", clientTimeMs: Date.now() },
        false
      );
      if (performance.now() - this.#lastHeardMs > SILENCE_LIMIT_MS) {
        this.#onLineLost();
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  async #join(): Promise<JoinedMatch> {
    const { car, displayName, skin } = this.#options.getProfile();
    const send = (message: ClientMessage): void => {
      this.#transport?.send(message, false);
    };
    if (this.#match === undefined) {
      this.#options.onStatus("joining");
    }
    this.#lastSnapshotTick = 0;
    this.#recentFrames.length = 0;
    // A new seat starts counting at zero, so old numbers are no use there.
    this.#inputSequence = 0;
    send({
      type: "hello",
      protocolVersion: PROTOCOL_VERSION,
      clientId: CLIENT_ID,
      displayName,
      clientBuild: "web"
    });
    // Looks go first, so everybody sees the right ones from the start.
    send({ type: "setSkin", skin });
    send({ type: "setCar", car });
    const answer = this.#waitForAnswer();
    send({ type: "join" });
    this.#match = await answer;
    this.#reconnectAttempts = 0;
    this.#options.onStatus("connected");
    return this.#match;
  }

  async #waitForAnswer(): Promise<JoinedMatch> {
    return new Promise<JoinedMatch>((resolve, reject) => {
      const finish = (): void => {
        window.clearTimeout(timer);
        this.#waiters.delete(waiter);
      };
      const waiter = (message: ServerMessage): void => {
        if (message.type === "joinAccepted") {
          finish();
          const match: JoinedMatch = {
            playerId: message.playerId,
            roomCode: message.roomCode,
            team: message.team,
            members: message.members
          };
          // Set here, so the very next message already finds it.
          this.#match = match;
          resolve(match);
        } else if (message.type === "joinRejected") {
          finish();
          reject(new NetworkError("full"));
        } else if (message.type === "protocolError" && message.fatal) {
          finish();
          reject(new NetworkError("version"));
        }
      };
      const timer = window.setTimeout(() => {
        finish();
        reject(new NetworkError("line"));
      }, RESPONSE_TIMEOUT_MS);
      this.#waiters.add(waiter);
    });
  }

  #receive(message: ServerMessage): void {
    if (this.#isClosed) {
      return;
    }
    this.#lastHeardMs = performance.now();
    if (message.type === "snapshot") {
      // On the fast channel an old state can arrive after a newer one.
      if (message.serverTick <= this.#lastSnapshotTick) {
        return;
      }
      this.#lastSnapshotTick = message.serverTick;
    }
    for (const waiter of [...this.#waiters]) {
      waiter(message);
    }
    if (message.type === "roomClosed") {
      this.#end(new NetworkError("gone"));
      return;
    }
    this.#options.onMessage(message);
  }

  #onLineLost(): void {
    if (this.#isClosed || !this.#isGuest || this.#transport === undefined) {
      return;
    }
    this.#hangUp();
    if (this.#match !== undefined) {
      void this.#reconnect(this.#match.roomCode);
    }
  }

  async #reconnect(code: string): Promise<void> {
    this.#options.onStatus("reconnecting");
    this.#reconnectAttempts += 1;
    const delayMs = 500 * 2 ** this.#reconnectAttempts;
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, delayMs);
    });
    if (this.#isClosed) {
      return;
    }
    try {
      await this.#call(code);
      await this.#join();
    } catch (error: unknown) {
      this.#hangUp();
      const reason = error instanceof NetworkError ? error.reason : "line";
      if (this.#reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
        void this.#reconnect(code);
      } else {
        // Nobody answers to the code any more: the host has closed the page.
        this.#end(new NetworkError(reason === "nobody" ? "gone" : reason));
      }
    }
  }

  #end(error: NetworkError): void {
    if (this.#isClosed) {
      return;
    }
    this.#isClosed = true;
    this.#hangUp();
    this.#options.onEnd(error);
  }

  #hangUp(): void {
    window.clearInterval(this.#heartbeat);
    const transport = this.#transport;
    this.#transport = undefined;
    transport?.close();
  }
}

function connectGuest(host: MatchHost, line: PeerLine): void {
  const seat = host.connect(
    (message) => {
      if (message.type === "snapshot") {
        line.sendFast(message);
      } else {
        line.send(message);
      }
    },
    () => {
      line.close();
    }
  );
  line.onClose = () => {
    seat.disconnect();
  };
  line.onMessage = (message) => {
    seat.receive(message);
  };
}
