export type NetworkFailure =
  "code" | "full" | "gone" | "introducer" | "line" | "nobody" | "version";

const MESSAGES: Readonly<Record<NetworkFailure, string>> = {
  code: "A game code has five characters. Check it and try again.",
  full: "That game is full.",
  gone: "The host has ended the game.",
  introducer:
    "The service that introduces the devices did not answer. Is the internet connected?",
  line: "The two devices cannot reach each other. Join the same Wi-Fi and try again.",
  nobody: "No game with that code. Is the game still open on the other device?",
  version:
    "The two devices run different versions of the game. Reload the page on both."
};

export class NetworkError extends Error {
  readonly reason: NetworkFailure;

  constructor(reason: NetworkFailure) {
    super(MESSAGES[reason]);
    this.name = "NetworkError";
    this.reason = reason;
  }
}
