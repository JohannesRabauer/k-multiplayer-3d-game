import "./styles.css";

import { Engine } from "@babylonjs/core/Engines/engine";
import type { MatchSettings } from "@scooter-shooter/match";
import {
  getActiveSkin,
  normalizeDisplayName,
  normalizeRoomCode,
  type ServerMessage
} from "@scooter-shooter/protocol";
import { renderSVG } from "uqr";
import { registerSW } from "virtual:pwa-register";

import { loadCar } from "./game/carStorage";
import { createGame, type Game } from "./game/createGame";
import { loadSkinLibrary } from "./game/skinStorage";
import { SoundBoard } from "./game/SoundBoard";
import { NetworkError } from "./net/errors";
import { MatchClient, type ConnectionStatus } from "./net/MatchClient";
import { CarEditor } from "./ui/CarEditor";
import { requireElement } from "./ui/elements";
import { Hud } from "./ui/Hud";
import {
  loadName,
  loadSettings,
  saveName,
  saveSettings,
  toDifficulty
} from "./ui/profile";
import { SkinEditor } from "./ui/SkinEditor";

const button = (id: string): HTMLButtonElement =>
  requireElement(id, HTMLButtonElement);
const element = (id: string): HTMLElement => requireElement(id, HTMLElement);
const select = (id: string): HTMLSelectElement =>
  requireElement(id, HTMLSelectElement);
const input = (id: string): HTMLInputElement =>
  requireElement(id, HTMLInputElement);

const canvas = requireElement("game-canvas", HTMLCanvasElement);
const entryScreen = element("entry-screen");
const gameShell = element("game-shell");
const statusPanel = element("status-panel");
const statusMessage = element("status-message");
const menuMessage = element("online-message");
const nameInput = input("player-name");
const codeInput = input("join-code");
const modeSelect = select("match-mode");
const botSelect = select("bot-count");
const difficultySelect = select("bot-difficulty");
const invitePanel = element("room-share");
const inviteChip = button("show-invite");
const muteButton = button("mute");
const startButtons = [
  button("offline-training"),
  button("host-game"),
  button("join-game")
];

const hud = new Hud();
const sounds = new SoundBoard();

/** The running match, from the first connection until it is left. */
interface ActiveMatch {
  readonly client: MatchClient;
  engine: Engine | undefined;
  game: Game | undefined;
  /**
   * What happens while the scene still loads. Scores and the roster would
   * otherwise be lost on a slow device.
   */
  readonly waiting: ServerMessage[];
  wakeLock: WakeLockSentinel | undefined;
  stopResize: () => void;
}

const MAX_WAITING_MESSAGES = 256;
let active: ActiveMatch | undefined;

const skinEditor = new SkinEditor({
  root: element("skin-editor"),
  canvas: requireElement("skin-preview", HTMLCanvasElement),
  options: element("skin-options"),
  library: element("skin-library"),
  nameInput: input("skin-name"),
  message: element("skin-message"),
  saveButton: button("skin-save"),
  saveNewButton: button("skin-save-new"),
  deleteButton: button("skin-delete"),
  closeButton: button("skin-close"),
  turnLeftButton: button("skin-turn-left"),
  turnRightButton: button("skin-turn-right"),
  randomButton: button("skin-random")
});
const carEditor = new CarEditor({
  root: element("car-editor"),
  canvas: requireElement("car-preview", HTMLCanvasElement),
  options: element("car-options"),
  presets: element("car-presets"),
  message: element("car-message"),
  saveButton: button("car-save"),
  resetButton: button("car-reset"),
  closeButton: button("car-close"),
  turnLeftButton: button("car-turn-left"),
  turnRightButton: button("car-turn-right"),
  randomButton: button("car-random")
});

function readSettings(): MatchSettings {
  const mode = modeSelect.value === "battle" ? "battle" : "coop";
  const bots = Number(botSelect.value);
  return {
    mode,
    // Playing together against nobody would never start.
    bots: mode === "coop" ? Math.max(1, bots) : bots,
    difficulty: toDifficulty(difficultySelect.value)
  };
}

function describeStatus(status: ConnectionStatus): string {
  switch (status) {
    case "connecting":
      return "Connecting…";
    case "joining":
      return "Joining the game…";
    case "connected":
      return "Connected.";
    case "reconnecting":
      return "Connection lost. Trying again…";
  }
}

function showStatus(text: string, isImportant: boolean): void {
  statusMessage.textContent = text;
  statusPanel.classList.toggle("status-panel--ready", !isImportant);
}

/** Connects with `connect`, then loads the arena and starts playing. */
async function play(
  mode: "solo" | "online",
  connect: (client: MatchClient) => Promise<unknown>
): Promise<void> {
  if (active !== undefined) {
    return;
  }
  if (!Engine.isSupported()) {
    menuMessage.textContent =
      "This device does not provide the WebGL support required to play.";
    return;
  }
  for (const start of startButtons) {
    start.disabled = true;
  }
  menuMessage.textContent = "";

  const match: ActiveMatch = {
    client: new MatchClient({
      getProfile: () => ({
        displayName: normalizeDisplayName(nameInput.value) || loadName(),
        skin: getActiveSkin(loadSkinLibrary()),
        car: loadCar()
      }),
      onStatus: (status) => {
        if (match.game === undefined) {
          menuMessage.textContent =
            mode === "solo" ? "" : describeStatus(status);
        } else {
          showStatus(describeStatus(status), status !== "connected");
        }
      },
      onMessage: (message) => {
        receive(match, message);
      },
      onEnd: (error) => {
        leave(error.message);
      }
    }),
    engine: undefined,
    game: undefined,
    waiting: [],
    wakeLock: undefined,
    stopResize: () => undefined
  };
  active = match;

  try {
    await connect(match.client);
    await showArena(match, mode);
  } catch (error: unknown) {
    console.error("The match could not start.", error);
    leave(
      error instanceof NetworkError
        ? error.message
        : `The game could not start: ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    for (const start of startButtons) {
      start.disabled = false;
    }
  }
}

function receive(match: ActiveMatch, message: ServerMessage): void {
  if (match.game !== undefined) {
    match.game.handleMessage(message);
    if (message.type === "playerJoined" && !message.member.isBot) {
      hud.announce(`${message.member.displayName} joined`);
    }
    if (message.type === "playerJoined" || message.type === "playerLeft") {
      showInvite(match, match.game.session.guestCount === 0);
    }
    return;
  }
  // A newer snapshot replaces this one, so only events are worth keeping.
  if (message.type !== "snapshot") {
    match.waiting.push(message);
    if (match.waiting.length > MAX_WAITING_MESSAGES) {
      match.waiting.shift();
    }
  }
}

async function showArena(
  match: ActiveMatch,
  mode: "solo" | "online"
): Promise<void> {
  const joined = match.client.match;
  if (joined === undefined || active !== match) {
    return;
  }
  const botCount = joined.members.filter((member) => member.isBot).length;
  entryScreen.hidden = true;
  gameShell.hidden = false;
  gameShell.dataset.botCount = String(botCount);
  gameShell.dataset.mode = mode === "solo" ? "offline" : "online";
  gameShell.dataset.team = joined.team;
  showStatus("Loading the arena…", true);
  prepareInvite(joined.roomCode);
  void keepScreenOn(match);

  const engine = new Engine(canvas, true, {
    adaptToDeviceRatio: true,
    // Opaque, or see-through buildings would show the page behind the game.
    alpha: false,
    antialias: true,
    powerPreference: "high-performance",
    preserveDrawingBuffer: false,
    stencil: false
  });
  match.engine = engine;
  const game = await createGame(engine, canvas, match.client, hud, sounds);
  // The player may have gone back to the menu while the models loaded.
  if ((active as ActiveMatch | undefined) !== match) {
    game.scene.dispose();
    engine.dispose();
    return;
  }
  match.game = game;
  for (const message of match.waiting.splice(0)) {
    receive(match, message);
  }
  showInvite(match, game.session.guestCount === 0);
  showStatus(
    mode === "solo"
      ? `${String(botCount)} training ${botCount === 1 ? "bot" : "bots"} ready`
      : `Game ${joined.roomCode} ready`,
    false
  );

  engine.runRenderLoop(() => {
    game.scene.render();
  });
  const resize = (): void => {
    engine.resize();
  };
  window.addEventListener("resize", resize);
  match.stopResize = () => {
    window.removeEventListener("resize", resize);
  };
}

/** Back to the menu, with a reason if the match ended by itself. */
function leave(message = ""): void {
  const match = active;
  active = undefined;
  if (match !== undefined) {
    match.client.disconnect();
    match.stopResize();
    void match.wakeLock?.release();
    // Without a game the scene is still loading and cleans up when done.
    if (match.game !== undefined) {
      match.engine?.stopRenderLoop();
      match.engine?.dispose();
    }
  }
  gameShell.hidden = true;
  entryScreen.hidden = false;
  menuMessage.textContent = message;
}

/** Phones must not fall asleep in a match, least of all the hosting one. */
async function keepScreenOn(match: ActiveMatch): Promise<void> {
  try {
    match.wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    // Not supported or not allowed; the match works without it.
  }
}

function getInviteLink(code: string): string {
  const link = new URL(window.location.href);
  link.searchParams.set("join", code);
  link.hash = "";
  return link.toString();
}

function prepareInvite(code: string): void {
  element("room-code").textContent = code;
  inviteChip.textContent = `Code ${code}`;
  inviteChip.hidden = code === "";
  invitePanel.hidden = true;
  if (code !== "") {
    element("room-qr").innerHTML = renderSVG(getInviteLink(code), {
      border: 1
    });
  }
}

/** The code stays on screen until the first guest is there. */
function showInvite(match: ActiveMatch, isAlone: boolean): void {
  const code = match.client.match?.roomCode ?? "";
  invitePanel.hidden = code === "" || !match.client.isHost || !isAlone;
}

function registerMenu(): void {
  const settings = loadSettings();
  nameInput.value = loadName();
  modeSelect.value = settings.mode;
  botSelect.value = String(settings.bots);
  difficultySelect.value = settings.difficulty;

  nameInput.addEventListener("change", () => {
    saveName(nameInput.value);
    nameInput.value = loadName();
  });
  for (const field of [modeSelect, botSelect, difficultySelect]) {
    field.addEventListener("change", () => {
      saveSettings(readSettings());
      botSelect.value = String(readSettings().bots);
    });
  }

  button("offline-training").addEventListener("click", () => {
    const chosen = readSettings();
    void play("solo", (client) =>
      client.playSolo({ ...chosen, bots: Math.max(1, chosen.bots) })
    );
  });
  button("host-game").addEventListener("click", () => {
    void play("online", (client) => client.hostRoom(readSettings()));
  });
  const join = (): void => {
    void play("online", (client) => client.joinRoom(codeInput.value));
  };
  button("join-game").addEventListener("click", join);
  codeInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      join();
    }
  });
  button("open-skin-editor").addEventListener("click", () => {
    skinEditor.open();
  });
  button("open-car-editor").addEventListener("click", () => {
    carEditor.open();
  });

  // An invite link fills the code in, so a guest only has to press Join.
  const invited = normalizeRoomCode(
    new URLSearchParams(window.location.search).get("join") ?? ""
  );
  if (invited !== "") {
    codeInput.value = invited;
    menuMessage.textContent = `You are invited to game ${invited}. Press Join.`;
  }
}

function registerGameButtons(): void {
  button("leave-training").addEventListener("click", () => {
    leave();
  });
  inviteChip.addEventListener("click", () => {
    invitePanel.hidden = !invitePanel.hidden;
  });
  button("close-invite").addEventListener("click", () => {
    invitePanel.hidden = true;
  });
  const copyButton = button("copy-invite");
  copyButton.addEventListener("click", () => {
    const link = getInviteLink(element("room-code").textContent);
    navigator.clipboard.writeText(link).then(
      () => {
        copyButton.textContent = "Link copied";
      },
      () => {
        window.prompt("Copy this link:", link);
      }
    );
  });
  const showMute = (): void => {
    muteButton.textContent = sounds.isMuted ? "Sound off" : "Sound on";
    muteButton.setAttribute("aria-pressed", String(sounds.isMuted));
  };
  muteButton.addEventListener("click", () => {
    sounds.toggleMute();
    showMute();
  });
  showMute();
  const scoreButton = button("match-score");
  scoreButton.addEventListener("click", () => {
    hud.showScoreboard(element("scoreboard").hidden !== false);
  });
  // A focused button would react to the space bar, which is for dashing.
  gameShell.addEventListener("click", (event) => {
    if (event.target instanceof HTMLButtonElement) {
      event.target.blur();
    }
  });
  document.addEventListener("visibilitychange", () => {
    // The browser drops the lock whenever the page is hidden.
    if (!document.hidden && active !== undefined) {
      void keepScreenOn(active);
    }
  });
}

registerSW({
  onNeedRefresh() {
    const message = "A new version is ready. Reload the page to get it.";
    if (active === undefined) {
      menuMessage.textContent = message;
    }
  },
  onOfflineReady() {
    statusPanel.dataset.offlineReady = "true";
  }
});

registerMenu();
registerGameButtons();
