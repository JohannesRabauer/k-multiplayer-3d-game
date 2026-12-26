import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type {
  PlayerSnapshot,
  RoomMember,
  ServerMessage,
  Team
} from "@scooter-shooter/protocol";
import {
  raycastObstacles,
  type CircleObstacle
} from "@scooter-shooter/simulation";

import type { MatchClient } from "../net/MatchClient";
import { describeGoal, type Hud, type RosterEntry } from "../ui/Hud";
import type { Effects } from "./Effects";
import { WEAPON_COLORS } from "./HeldWeapon";
import {
  PICKUP_COLORS,
  PICKUP_LABELS,
  type PickupRenderer
} from "./PickupRenderer";
import { RemotePlayerRenderer } from "./RemotePlayerRenderer";
import type { SoundBoard } from "./SoundBoard";

type MatchState = Extract<ServerMessage, { type: "matchState" }>;

/** How often local input is sent, matching the host's tick. */
const INPUT_SEND_INTERVAL_MS = 50;
/** Prediction error below this is ordinary jitter and left alone. */
const CORRECTION_DEADZONE = 0.35;
/** Beyond this the player is simply put where the host says. */
const HARD_SNAP_DISTANCE = 3;
/** Share of a moderate error removed per snapshot, for a smooth pull-back. */
const CORRECTION_BLEND = 0.3;
const MAX_HISTORY = 120;
/** Eliminations closer together than this count as a combo. */
const COMBO_WINDOW_MS = 4_000;
const COMBO_NAMES = ["", "", "Double!", "Triple!", "Unstoppable!"];
const TEAM_HEX = { blue: "#57c7ff", red: "#ff557c" } as const;

export interface LocalPlayer {
  readonly mesh: Mesh;
  readonly takeMotion: () => {
    readonly x: number;
    readonly z: number;
    readonly dashMs: number;
  };
  readonly getAimYaw: () => number;
  readonly getMuzzlePosition: () => Vector3;
  readonly getVehicle: () => {
    readonly driving: boolean;
    readonly yaw: number;
  };
  readonly onVehicleRejected: () => void;
  readonly onRespawn: () => void;
  readonly onAliveChanged: (isAlive: boolean) => void;
  readonly onSnapshot: (snapshot: PlayerSnapshot) => void;
  readonly onHurt: (amount: number) => void;
  readonly onCarSlot: (slot: number) => void;
}

/**
 * Connects the match to the screen: sends local input, applies what the host
 * reports and shows it. The own character moves at once and is corrected only
 * when host and prediction really disagree. Solo play takes the same path,
 * with the host inside this very page.
 */
export class MatchSession {
  readonly #client: MatchClient;
  readonly #local: LocalPlayer;
  readonly #hud: Hud;
  readonly #effects: Effects;
  readonly #sounds: SoundBoard;
  readonly #pickups: PickupRenderer;
  readonly #others: RemotePlayerRenderer;
  readonly #roster = new Map<string, RosterEntry>();
  readonly #bots = new Set<string>();
  readonly #history: { readonly sequence: number; x: number; z: number }[] = [];

  /** First input sent with driving set, until the host confirms it. */
  #driveRequestSequence: number | undefined;
  #wasDriving = false;
  #state: MatchState | undefined;
  #phaseEndsAtMs = 0;
  #lastSendMs = 0;
  #health = 100;
  #isAlive = true;
  #respawnsAtMs = 0;
  #countdownShown = 0;
  #combo = 0;
  #lastEliminationMs = 0;
  #snapshotsApplied = 0;
  readonly #botShots = { fired: 0, hit: 0, rendered: 0 };
  #lastShotResult = "";

  constructor(
    scene: Scene,
    client: MatchClient,
    local: LocalPlayer,
    tools: {
      readonly hud: Hud;
      readonly effects: Effects;
      readonly sounds: SoundBoard;
      readonly pickups: PickupRenderer;
      readonly onCharacterBuilt: (character: TransformNode) => void;
    }
  ) {
    this.#client = client;
    this.#local = local;
    this.#hud = tools.hud;
    this.#effects = tools.effects;
    this.#sounds = tools.sounds;
    this.#pickups = tools.pickups;
    this.#others = new RemotePlayerRenderer(scene, tools.onCharacterBuilt);

    const match = client.match;
    if (match !== undefined) {
      createTeamRing(scene, local.mesh, match.team);
      this.#others.setLocalPlayerId(match.playerId);
      for (const member of match.members) {
        this.#addMember(member);
      }
    }
  }

  getParkedCircles(): readonly CircleObstacle[] {
    return this.#others.getParkedCircles();
  }

  get others(): ReturnType<RemotePlayerRenderer["describe"]> {
    return this.#others.describe();
  }

  get isPlayerAlive(): boolean {
    return this.#isAlive;
  }

  get isLive(): boolean {
    return this.#state?.phase === "in_progress";
  }

  get team(): Team {
    return this.#client.match?.team ?? "blue";
  }

  /** How many other people (not bots) are in the game. */
  get guestCount(): number {
    return this.#roster.size - this.#bots.size - 1;
  }

  /** Plain numbers for the tests and the diagnostics on the page. */
  get telemetry() {
    return {
      botShots: this.#botShots,
      health: this.#health,
      lastShotResult: this.#lastShotResult,
      phase: this.#state?.phase ?? "waiting_for_players",
      score: `${String(this.#state?.blueScore ?? 0)}-${String(this.#state?.redScore ?? 0)}`,
      snapshots: this.#snapshotsApplied
    };
  }

  /** The host's clock at the moment on screen, to judge shots fairly. */
  getViewTimeMs(nowMs: number): number {
    return this.#others.getViewTimeMs(nowMs) ?? Date.now();
  }

  /** Opponents with a clear line from the player, up to a distance. */
  getVisibleOpponents(
    maximumDistance: number
  ): readonly { readonly x: number; readonly z: number }[] {
    const { x, z } = this.#local.mesh.position;
    return this.others.filter((other) => {
      const distance = Math.hypot(other.x - x, other.z - z);
      return (
        other.isAlive &&
        other.team !== this.team &&
        distance <= maximumDistance &&
        distance > 0.01 &&
        raycastObstacles(
          x,
          z,
          (other.x - x) / distance,
          (other.z - z) / distance,
          distance
        ) === undefined
      );
    });
  }

  handleMessage(message: ServerMessage): void {
    switch (message.type) {
      case "snapshot":
        this.#applySnapshot(message);
        return;
      case "matchState":
        this.#applyMatchState(message);
        return;
      case "joinAccepted":
        this.#rejoin(message);
        return;
      case "playerJoined":
        this.#addMember(message.member);
        return;
      case "playerLeft":
        this.#others.remove(message.playerId);
        this.#roster.delete(message.playerId);
        this.#bots.delete(message.playerId);
        return;
      case "carChanged":
        this.#others.setCar(message.playerId, message.car);
        return;
      case "skinChanged":
        this.#others.setSkin(message.playerId, message.skin);
        return;
      case "pickupState":
        this.#pickups.setItems(message.items);
        return;
      case "pickupTaken":
        this.#showPickup(message);
        return;
      case "shotResult":
        this.#showShot(message);
        return;
      case "damage":
        this.#showDamage(message);
        return;
      case "elimination":
        this.#showElimination(message);
        return;
      case "respawn":
        if (message.playerId === this.#localId) {
          this.#respawn(message.position);
        }
        return;
      default:
        return;
    }
  }

  /** Sends input and moves everybody else on; call once per frame. */
  update(nowMs: number): void {
    this.#others.update(nowMs);
    this.#pickups.update(nowMs);
    this.#renderClock(nowMs);

    if (nowMs - this.#lastSendMs < INPUT_SEND_INTERVAL_MS) {
      return;
    }
    this.#lastSendMs = nowMs;

    const motion = this.#local.takeMotion();
    const sequence = this.#client.takeInputSequence();
    const vehicle = this.#local.getVehicle();
    if (!vehicle.driving) {
      this.#driveRequestSequence = undefined;
    } else if (!this.#wasDriving) {
      this.#driveRequestSequence = sequence;
    }
    this.#wasDriving = vehicle.driving;
    this.#client.sendInput({
      sequence,
      clientTimeMs: Math.round(nowMs),
      movement: { x: motion.x, y: motion.z },
      aimYaw: this.#local.getAimYaw(),
      aimPitch: 0,
      driving: vehicle.driving,
      vehicleYaw: vehicle.yaw,
      dashMs: Math.min(1_000, motion.dashMs)
    });

    // Remember where prediction put the player when this frame was sent, so a
    // later snapshot can be compared with the same moment in time.
    const { x, z } = this.#local.mesh.position;
    this.#history.push({ sequence, x, z });
    if (this.#history.length > MAX_HISTORY) {
      this.#history.shift();
    }
  }

  dispose(): void {
    this.#others.dispose();
  }

  get #localId(): string | undefined {
    return this.#client.match?.playerId;
  }

  #addMember(member: RoomMember): void {
    this.#roster.set(member.playerId, {
      name: member.displayName,
      team: member.team
    });
    if (member.isBot) {
      this.#bots.add(member.playerId);
    }
    if (member.playerId === this.#localId) {
      if (member.carSlot !== undefined) {
        this.#local.onCarSlot(member.carSlot);
      }
      return;
    }
    this.#others.registerMember(member);
  }

  /** After a lost line, the same match goes on in a new seat. */
  #rejoin(message: Extract<ServerMessage, { type: "joinAccepted" }>): void {
    this.#roster.clear();
    this.#bots.clear();
    this.#others.setLocalPlayerId(message.playerId);
    for (const member of message.members) {
      this.#addMember(member);
    }
    this.#history.length = 0;
    this.#setAlive(true);
  }

  #applySnapshot(message: Extract<ServerMessage, { type: "snapshot" }>): void {
    this.#snapshotsApplied += 1;
    this.#others.applySnapshot(
      message.players,
      message.serverTimeMs,
      performance.now()
    );
    const local = message.players.find(
      (player) => player.playerId === this.#localId
    );
    if (local === undefined) {
      return;
    }
    this.#health = local.health;
    this.#hud.setHealth(local.health, local.shield);
    this.#hud.setBoosted(local.isBoosted);
    this.#setAlive(local.isAlive);
    this.#local.onSnapshot(local);
    if (local.isAlive) {
      this.#checkDrive(local);
      this.#reconcile(local.position, local.lastProcessedInput);
    }
  }

  /**
   * The host only lets a player drive from next to their own car. When it has
   * seen the request and still says the player is on foot, the local car is
   * put back instead of driving where nobody else can see it.
   */
  #checkDrive(local: PlayerSnapshot): void {
    if (
      this.#driveRequestSequence !== undefined &&
      local.lastProcessedInput >= this.#driveRequestSequence &&
      local.vehicle?.driving === false
    ) {
      this.#driveRequestSequence = undefined;
      this.#wasDriving = false;
      this.#local.onVehicleRejected();
    }
  }

  /**
   * Compares the host's position with where prediction had the player when the
   * same input was sent. Only genuine disagreement is corrected, and gently,
   * so latency alone never makes the character rubber-band.
   */
  #reconcile(
    host: { readonly x: number; readonly z: number },
    lastProcessedInput: number
  ): void {
    const predicted =
      lastProcessedInput > 0
        ? this.#history.find((entry) => entry.sequence === lastProcessedInput)
        : undefined;
    const position = this.#local.mesh.position;
    const errorX = host.x - (predicted?.x ?? position.x);
    const errorZ = host.z - (predicted?.z ?? position.z);
    const error = Math.hypot(errorX, errorZ);

    // Without an acknowledged input there is no like-for-like sample; only a
    // large gap (the initial spawn, a round reset) is worth acting on.
    const hardLimit = predicted === undefined ? 1.5 : HARD_SNAP_DISTANCE;
    const share =
      error > hardLimit
        ? 1
        : predicted !== undefined && error > CORRECTION_DEADZONE
          ? CORRECTION_BLEND
          : 0;
    if (share === 0) {
      return;
    }
    position.x += errorX * share;
    position.z += errorZ * share;
    for (const entry of this.#history) {
      entry.x += errorX * share;
      entry.z += errorZ * share;
    }
  }

  #respawn(position: { readonly x: number; readonly z: number }): void {
    this.#history.length = 0;
    this.#driveRequestSequence = undefined;
    this.#wasDriving = false;
    this.#local.onRespawn();
    this.#local.mesh.position.x = position.x;
    this.#local.mesh.position.z = position.z;
    this.#setAlive(true);
  }

  #setAlive(isAlive: boolean): void {
    if (isAlive === this.#isAlive) {
      return;
    }
    this.#isAlive = isAlive;
    this.#local.onAliveChanged(isAlive);
  }

  #applyMatchState(state: MatchState): void {
    const previous = this.#state;
    this.#state = state;
    this.#phaseEndsAtMs = performance.now() + state.remainingMs;
    this.#hud.setScores(state.blueScore, state.redScore);
    this.#hud.setScoreboard(
      describeGoal(state.mode, state.scoreToWin),
      state.scoreboard,
      this.#roster,
      this.#localId
    );
    if (previous?.phase === state.phase) {
      return;
    }

    const hasWon = state.winningTeam === this.team;
    if (state.phase === "in_progress" && previous !== undefined) {
      this.#hud.announce("Go!", "go");
      this.#sounds.countdown(true);
    } else if (state.phase === "round_ended" || state.phase === "match_ended") {
      const what = state.phase === "round_ended" ? "Round" : "Match";
      this.#hud.announce(
        state.winningTeam === null
          ? `${what} drawn`
          : `${what} ${hasWon ? "won" : "lost"}`,
        hasWon ? "win" : "lose"
      );
      this.#sounds.finish(hasWon);
    }
    this.#hud.showScoreboard(state.phase === "match_ended");
    this.#countdownShown = 0;
  }

  #renderClock(nowMs: number): void {
    const state = this.#state;
    if (state === undefined) {
      return;
    }
    const remainingMs = Math.max(0, this.#phaseEndsAtMs - nowMs);
    const seconds = Math.ceil(remainingMs / 1_000);
    const isWaiting = state.phase === "waiting_for_players";
    this.#hud.setTimer(isWaiting ? 0 : remainingMs);

    let text = "";
    let notice = "";
    if (isWaiting) {
      text = "WAITING FOR PLAYERS";
    } else if (state.phase === "warmup" || state.phase === "intermission") {
      text =
        state.mode === "coop"
          ? `ROUND ${String(state.round)} IN ${String(seconds)}`
          : `STARTS IN ${String(seconds)}`;
      notice = describeGoal(state.mode, state.scoreToWin);
      if (seconds <= 3 && seconds > 0 && seconds !== this.#countdownShown) {
        this.#countdownShown = seconds;
        this.#hud.announce(String(seconds));
        this.#sounds.countdown(false);
      }
    } else if (state.phase === "match_ended") {
      text = `NEXT MATCH IN ${String(seconds)}`;
    } else if (!this.#isAlive) {
      notice =
        state.mode === "coop"
          ? "You are out until the next round"
          : `Back in ${String(Math.max(1, Math.ceil((this.#respawnsAtMs - nowMs) / 1_000)))}`;
    }
    this.#hud.setPhase(state.phase, state.round, text);
    this.#hud.setNotice(notice);
  }

  #positionOf(playerId: string): Vector3 | undefined {
    return playerId === this.#localId
      ? this.#local.mesh.position
      : this.#others.getPosition(playerId);
  }

  #distanceTo(position: Vector3): number {
    return Vector3.Distance(position, this.#local.mesh.position);
  }

  #showShot(message: Extract<ServerMessage, { type: "shotResult" }>): void {
    const isOwn = message.shooterId === this.#localId;
    if (!message.accepted) {
      return;
    }
    const isBot = this.#bots.has(message.shooterId);
    const hasHit = message.impacts.some(
      (impact) => impact.hitPlayerId !== null
    );
    if (isBot) {
      this.#botShots.fired += 1;
      this.#botShots.hit += hasHit ? 1 : 0;
    }
    const shooter = this.#positionOf(message.shooterId);
    if (shooter === undefined) {
      return;
    }

    for (const { hitPlayerId, point } of message.impacts) {
      // Hits end on the character on screen, which is a moment behind.
      const target =
        hitPlayerId === null ? undefined : this.#positionOf(hitPlayerId);
      const end =
        target === undefined
          ? new Vector3(point.x, point.y, point.z)
          : target.add(new Vector3(0, 0.2, 0));
      let start = this.#local.getMuzzlePosition();
      if (!isOwn) {
        const direction = end.subtract(shooter);
        direction.y = 0;
        start = shooter
          .add(direction.normalize().scale(0.9))
          .addInPlaceFromFloats(0, 0.3, 0);
      }
      this.#effects.tracer(
        start,
        end,
        isBot && this.#roster.get(message.shooterId)?.team !== this.team
          ? "#ff6a5a"
          : WEAPON_COLORS[message.weapon],
        hitPlayerId !== null
      );
    }
    if (isBot) {
      this.#botShots.rendered += 1;
    }
    if (isOwn) {
      this.#lastShotResult = hasHit ? "target" : "world";
    } else {
      this.#sounds.shot(message.weapon, this.#distanceTo(shooter));
    }
  }

  #showDamage(message: Extract<ServerMessage, { type: "damage" }>): void {
    if (message.targetId === this.#localId) {
      this.#hud.flashHurt();
      this.#sounds.hurt();
      this.#local.onHurt(message.amount);
    } else if (message.attackerId === this.#localId) {
      const target = this.#others.getPosition(message.targetId);
      if (target !== undefined) {
        this.#effects.floatText(
          target.add(new Vector3(0, 1.4, 0)),
          String(message.amount),
          "damage"
        );
      }
      this.#hud.flashHit();
      this.#sounds.hit();
    }
  }

  #showElimination(
    message: Extract<ServerMessage, { type: "elimination" }>
  ): void {
    this.#hud.setScores(message.blueScore, message.redScore);
    this.#hud.addToFeed(
      this.#roster.get(message.attackerId),
      this.#roster.get(message.targetId),
      message.cause
    );
    const place = this.#positionOf(message.targetId);
    const team = this.#roster.get(message.targetId)?.team ?? "red";
    if (place !== undefined) {
      this.#effects.burst(place, TEAM_HEX[team], 16, 7);
      this.#effects.burst(place, "#ffffff", 6, 5);
    }

    const nowMs = performance.now();
    if (message.targetId === this.#localId) {
      this.#respawnsAtMs = nowMs + 3_000;
      this.#combo = 0;
      this.#setAlive(false);
      this.#sounds.defeated();
    } else if (message.attackerId === this.#localId) {
      this.#combo =
        nowMs - this.#lastEliminationMs < COMBO_WINDOW_MS ? this.#combo + 1 : 1;
      this.#lastEliminationMs = nowMs;
      this.#hud.feedback("ELIMINATION", "elimination");
      const combo =
        COMBO_NAMES[Math.min(this.#combo, COMBO_NAMES.length - 1)] ?? "";
      if (combo !== "") {
        this.#hud.announce(combo, "win");
      }
      this.#sounds.elimination();
    }
  }

  #showPickup(message: Extract<ServerMessage, { type: "pickupTaken" }>): void {
    const place = this.#positionOf(message.playerId);
    if (place !== undefined) {
      this.#effects.burst(place, PICKUP_COLORS[message.kind], 8, 4);
    }
    if (message.playerId === this.#localId) {
      this.#hud.feedback(PICKUP_LABELS[message.kind].toUpperCase(), "pickup");
      this.#sounds.pickup(message.kind);
    }
  }
}

/** The same team ring every other device draws under this player. */
function createTeamRing(scene: Scene, player: Mesh, team: Team): void {
  const ring = MeshBuilder.CreateTorus(
    "local-team-ring",
    { diameter: 1.5, thickness: 0.09, tessellation: 24 },
    scene
  );
  ring.parent = player;
  ring.position.y = -1.17;
  ring.isPickable = false;
  const material = new StandardMaterial("local-team-ring-material", scene);
  material.diffuseColor = Color3.Black();
  material.emissiveColor = Color3.FromHexString(TEAM_HEX[team]);
  material.specularColor = Color3.Black();
  material.disableLighting = true;
  ring.material = material;
}
