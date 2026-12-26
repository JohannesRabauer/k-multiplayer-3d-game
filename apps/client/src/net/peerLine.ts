import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH
} from "@scooter-shooter/protocol";
import type { DataConnection, Peer, PeerOptions } from "peerjs";

import { NetworkError } from "./errors";

/**
 * Browsers cannot look for each other in a Wi-Fi. A small public service
 * (PeerJS) therefore introduces two devices by the game code, and a public
 * address service (STUN) helps them find a way. From then on they talk to each
 * other directly, and no server carries the game.
 */
const ID_PREFIX = "scooter-shooter-2-";
const STUN_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }
];
const CONNECT_TIMEOUT_MS = 15_000;
const RECONNECT_DELAY_MS = 3_000;
const FAST_CHANNEL_ID = 900;
/** With this much still waiting to go out, a newer state replaces this one. */
const FAST_BACKLOG_BYTES = 120_000;
const MAX_CODE_ATTEMPTS = 5;

/** A direct line to one other device. */
export interface PeerLine {
  /** Reliable and in order. */
  send(message: unknown): void;
  /** May get lost or overtaken, but never holds anything else up. */
  sendFast(message: unknown): void;
  close(): void;
  onMessage: (message: unknown) => void;
  onClose: () => void;
}

export interface OpenRoom {
  readonly code: string;
  close(): void;
}

function createCode(): string {
  return [...crypto.getRandomValues(new Uint32Array(ROOM_CODE_LENGTH))]
    .map((value) => ROOM_CODE_ALPHABET[value % ROOM_CODE_ALPHABET.length])
    .join("");
}

/**
 * `?introducer=<port>` uses a service on this very computer, which is how the
 * automated tests connect two browsers. It is ignored on the public site.
 */
function readPeerOptions(): PeerOptions {
  const port = Number(
    new URLSearchParams(window.location.search).get("introducer")
  );
  const isLocalPage = ["localhost", "127.0.0.1"].includes(
    window.location.hostname
  );
  if (isLocalPage && Number.isInteger(port) && port > 0) {
    return {
      config: { iceServers: [] },
      host: window.location.hostname,
      path: "/",
      port,
      secure: false
    };
  }
  return { config: { iceServers: STUN_SERVERS } };
}

async function createPeer(id?: string): Promise<Peer> {
  try {
    const { Peer: PeerClass } = await import("peerjs");
    return id === undefined
      ? new PeerClass(readPeerOptions())
      : new PeerClass(id, readPeerOptions());
  } catch {
    // Without a connection the browser cannot even load this part.
    throw new NetworkError("introducer");
  }
}

/** Opens a room under a new code; `onGuest` gets everybody who joins it. */
export async function openRoom(
  onGuest: (line: PeerLine) => void
): Promise<OpenRoom> {
  for (let attempt = 1; ; attempt += 1) {
    const code = createCode();
    const peer = await createPeer(ID_PREFIX + code);
    const outcome = await new Promise<string>((resolve) => {
      const timer = window.setTimeout(() => {
        resolve("timeout");
      }, CONNECT_TIMEOUT_MS);
      peer.on("open", () => {
        window.clearTimeout(timer);
        resolve("open");
      });
      peer.on("error", (error) => {
        window.clearTimeout(timer);
        resolve(error.type);
      });
    });
    if (outcome !== "open") {
      peer.destroy();
      if (outcome === "unavailable-id" && attempt < MAX_CODE_ATTEMPTS) {
        continue;
      }
      throw new NetworkError("introducer");
    }

    peer.on("connection", (connection) => {
      connection.on("open", () => {
        onGuest(createLine(connection));
      });
    });
    // The service drops quiet guests now and then; the code has to stay valid.
    peer.on("disconnected", () => {
      window.setTimeout(() => {
        if (!peer.destroyed && peer.disconnected) {
          peer.reconnect();
        }
      }, RECONNECT_DELAY_MS);
    });
    return {
      code,
      close: () => {
        // The goodbye still has to get out.
        window.setTimeout(() => {
          peer.destroy();
        }, 300);
      }
    };
  }
}

/** Connects to the device that opened the room with this code. */
export async function callRoom(code: string): Promise<PeerLine> {
  const peer = await createPeer();
  return new Promise<PeerLine>((resolve, reject) => {
    const fail = (error: NetworkError): void => {
      window.clearTimeout(timer);
      peer.destroy();
      reject(error);
    };
    const timer = window.setTimeout(() => {
      fail(new NetworkError(peer.open ? "line" : "introducer"));
    }, CONNECT_TIMEOUT_MS);

    peer.on("error", (error) => {
      fail(
        new NetworkError(
          error.type === "peer-unavailable"
            ? "nobody"
            : error.type === "webrtc"
              ? "line"
              : "introducer"
        )
      );
    });
    peer.on("open", () => {
      const connection = peer.connect(ID_PREFIX + code, {
        reliable: true,
        serialization: "json"
      });
      connection.on("error", () => {
        fail(new NetworkError("line"));
      });
      connection.on("open", () => {
        window.clearTimeout(timer);
        // Introduced: the service is not needed any more.
        peer.disconnect();
        resolve(
          createLine(connection, () => {
            peer.destroy();
          })
        );
      });
    });
  });
}

function createLine(
  connection: DataConnection,
  onEnd: () => void = () => undefined
): PeerLine {
  const link = connection.peerConnection;
  const fast = link.createDataChannel("fast", {
    id: FAST_CHANNEL_ID,
    maxRetransmits: 0,
    negotiated: true,
    ordered: false
  });

  let isOver = false;
  const early: unknown[] = [];
  let handler: ((message: unknown) => void) | undefined;
  const receive = (message: unknown): void => {
    if (isOver) {
      return;
    }
    if (handler === undefined) {
      early.push(message);
    } else {
      handler(message);
    }
  };
  const end = (): void => {
    if (isOver) {
      return;
    }
    isOver = true;
    line.onClose();
    onEnd();
  };

  const line: PeerLine = {
    send: (message) => {
      if (!isOver && connection.open) {
        void connection.send(message);
      }
    },
    sendFast: (message) => {
      if (isOver) {
        return;
      }
      if (fast.readyState !== "open") {
        line.send(message);
      } else if (fast.bufferedAmount < FAST_BACKLOG_BYTES) {
        fast.send(JSON.stringify(message));
      }
    },
    close: () => {
      if (isOver) {
        return;
      }
      isOver = true;
      window.setTimeout(() => {
        connection.close();
        onEnd();
      }, 300);
    },
    get onMessage() {
      return handler ?? (() => undefined);
    },
    set onMessage(next) {
      handler = next;
      for (const message of early.splice(0)) {
        next(message);
      }
    },
    onClose: () => undefined
  };

  fast.onmessage = (event: MessageEvent<unknown>) => {
    if (typeof event.data !== "string") {
      return;
    }
    try {
      receive(JSON.parse(event.data));
    } catch {
      // Not a message of this game.
    }
  };
  connection.on("data", receive);
  connection.on("close", end);
  link.addEventListener("connectionstatechange", () => {
    if (["closed", "failed"].includes(link.connectionState)) {
      end();
    }
  });
  return line;
}
