import type {
  MatchMode,
  PickupKind,
  ScoreEntry,
  Team,
  Weapon
} from "@scooter-shooter/protocol";
import {
  ARENA_OBSTACLES,
  ARENA_WALL_X,
  ARENA_WALL_Z,
  PICKUP_SPOTS
} from "@scooter-shooter/simulation";

import { PICKUP_COLORS } from "../game/PickupRenderer";
import { requireElement } from "./elements";

export interface RosterEntry {
  readonly name: string;
  readonly team: Team;
}

export interface MapDot {
  readonly x: number;
  readonly z: number;
  readonly kind: "self" | "friend" | "enemy";
}

const FEED_LIFETIME_MS = 5_000;
const FEED_LENGTH = 4;
const TEAM_COLORS = { blue: "#57c7ff", red: "#ff7898" } as const;
const WEAPON_NAMES: Readonly<Record<Weapon, string>> = {
  pistol: "Pistol",
  shotgun: "Shotgun",
  blaster: "Blaster"
};

/** Everything drawn over the 3D view during a match. */
export class Hud {
  readonly #health = requireElement("health-value", HTMLElement);
  readonly #healthBar = requireElement("health-bar", HTMLElement);
  readonly #shieldBar = requireElement("shield-bar", HTMLElement);
  readonly #ammo = requireElement("ammo-value", HTMLElement);
  readonly #ammoCapacity = requireElement("ammo-capacity", HTMLElement);
  readonly #weapon = requireElement("weapon-name", HTMLElement);
  readonly #blueScore = requireElement("blue-score", HTMLElement);
  readonly #redScore = requireElement("red-score", HTMLElement);
  readonly #timer = requireElement("match-timer", HTMLTimeElement);
  readonly #feedback = requireElement("combat-feedback", HTMLElement);
  readonly #matchState = requireElement("match-state", HTMLElement);
  readonly #notice = requireElement("respawn-status", HTMLElement);
  readonly #banner = requireElement("banner", HTMLElement);
  readonly #feed = requireElement("kill-feed", HTMLElement);
  readonly #vignette = requireElement("vignette", HTMLElement);
  readonly #scoreboard = requireElement("scoreboard", HTMLElement);
  readonly #scoreboardTitle = requireElement("scoreboard-title", HTMLElement);
  readonly #scoreboardRows = requireElement("scoreboard-rows", HTMLElement);
  readonly #minimap = requireElement("minimap", HTMLCanvasElement);
  readonly #dashButton = requireElement("dash-action", HTMLButtonElement);
  readonly #boost = requireElement("boost-status", HTMLElement);
  readonly #crosshair = requireElement("crosshair", HTMLElement);
  #bannerTimer = 0;
  #feedbackTimer = 0;
  #shownSeconds = -1;
  #lastMapMs = 0;

  setHealth(health: number, shield: number): void {
    this.#health.textContent = String(health);
    this.#healthBar.style.width = `${String(health)}%`;
    this.#shieldBar.style.width = `${String(shield)}%`;
    this.#vignette.dataset.low = String(health > 0 && health <= 30);
  }

  setAmmo(state: {
    readonly weapon: Weapon;
    readonly ammo: number;
    readonly capacity: number;
    readonly isReloading: boolean;
  }): void {
    this.#ammo.textContent = String(state.ammo);
    this.#ammoCapacity.textContent = state.isReloading
      ? "reloading"
      : `/ ${String(state.capacity)}`;
    this.#weapon.textContent = WEAPON_NAMES[state.weapon];
    this.#weapon.dataset.weapon = state.weapon;
    this.#ammo.parentElement?.setAttribute(
      "aria-label",
      `${WEAPON_NAMES[state.weapon]}, ammunition ${String(state.ammo)} of ${String(state.capacity)}`
    );
  }

  setScores(blue: number, red: number): void {
    this.#blueScore.textContent = String(blue);
    this.#redScore.textContent = String(red);
  }

  setTimer(remainingMs: number): void {
    const total = Math.ceil(Math.max(0, remainingMs) / 1_000);
    if (total === this.#shownSeconds) {
      return;
    }
    this.#shownSeconds = total;
    const seconds = String(total % 60).padStart(2, "0");
    this.#timer.textContent = `${String(Math.floor(total / 60))}:${seconds}`;
    this.#timer.dateTime = `PT${String(total)}S`;
    this.#timer.dataset.urgent = String(total > 0 && total <= 10);
  }

  setPhase(phase: string, round: number, text: string): void {
    this.#matchState.dataset.phase = phase;
    this.#matchState.dataset.round = String(round);
    if (this.#matchState.textContent !== text) {
      this.#matchState.textContent = text;
    }
  }

  /** A line that stays until it is replaced; empty hides it. */
  setNotice(text: string): void {
    this.#notice.hidden = text === "";
    if (this.#notice.textContent !== text) {
      this.#notice.textContent = text;
    }
  }

  setBoosted(isBoosted: boolean): void {
    this.#boost.hidden = !isBoosted;
  }

  setDashCharge(charge: number): void {
    this.#dashButton.style.setProperty("--charge", String(charge));
    this.#dashButton.dataset.ready = String(charge >= 1);
  }

  /** Large words across the screen for a moment. */
  announce(text: string, kind = "info"): void {
    this.#banner.textContent = text;
    this.#banner.dataset.kind = kind;
    this.#banner.dataset.visible = "false";
    // Reading a layout value restarts the animation.
    this.#banner.getBoundingClientRect();
    this.#banner.dataset.visible = "true";
    window.clearTimeout(this.#bannerTimer);
    this.#bannerTimer = window.setTimeout(() => {
      this.#banner.dataset.visible = "false";
    }, 1_600);
  }

  feedback(text: string, kind: string): void {
    this.#feedback.textContent = text;
    this.#feedback.dataset.kind = kind;
    window.clearTimeout(this.#feedbackTimer);
    this.#feedbackTimer = window.setTimeout(() => {
      this.#feedback.textContent = "";
    }, 900);
  }

  flashHit(): void {
    this.#crosshair.dataset.hit = "false";
    this.#crosshair.getBoundingClientRect();
    this.#crosshair.dataset.hit = "true";
  }

  flashHurt(): void {
    this.#vignette.dataset.hurt = "false";
    this.#vignette.getBoundingClientRect();
    this.#vignette.dataset.hurt = "true";
  }

  addToFeed(
    attacker: RosterEntry | undefined,
    target: RosterEntry | undefined,
    cause: "shot" | "car"
  ): void {
    const line = document.createElement("li");
    const name = (entry: RosterEntry | undefined): HTMLElement => {
      const element = document.createElement("strong");
      element.textContent = entry?.name ?? "Somebody";
      element.style.color = TEAM_COLORS[entry?.team ?? "blue"];
      return element;
    };
    line.append(
      name(attacker),
      cause === "car" ? " ran over " : " beat ",
      name(target)
    );
    this.#feed.append(line);
    while (this.#feed.childElementCount > FEED_LENGTH) {
      this.#feed.firstElementChild?.remove();
    }
    window.setTimeout(() => {
      line.remove();
    }, FEED_LIFETIME_MS);
  }

  setScoreboard(
    title: string,
    entries: readonly ScoreEntry[],
    roster: ReadonlyMap<string, RosterEntry>,
    localId: string | undefined
  ): void {
    this.#scoreboardTitle.textContent = title;
    const rows = [...entries]
      .sort(
        (left, right) =>
          right.eliminations - left.eliminations || left.defeats - right.defeats
      )
      .map((entry) => {
        const player = roster.get(entry.playerId);
        const row = document.createElement("tr");
        row.dataset.self = String(entry.playerId === localId);
        for (const [index, text] of [
          player?.name ?? "Player",
          String(entry.eliminations),
          String(entry.defeats)
        ].entries()) {
          const cell = document.createElement(index === 0 ? "th" : "td");
          cell.textContent = text;
          if (index === 0) {
            cell.style.color = TEAM_COLORS[player?.team ?? "blue"];
          }
          row.append(cell);
        }
        return row;
      });
    this.#scoreboardRows.replaceChildren(...rows);
  }

  showScoreboard(isVisible: boolean): void {
    this.#scoreboard.hidden = !isVisible;
  }

  drawMap(
    dots: readonly MapDot[],
    pickups: readonly { readonly spot: number; readonly kind: PickupKind }[],
    nowMs: number
  ): void {
    if (nowMs - this.#lastMapMs < 100) {
      return;
    }
    this.#lastMapMs = nowMs;
    const { height, width } = this.#minimap;
    const context = this.#minimap.getContext("2d");
    if (context === null) {
      return;
    }
    const toX = (x: number): number =>
      ((x + ARENA_WALL_X) / (ARENA_WALL_X * 2)) * width;
    const toY = (z: number): number =>
      ((ARENA_WALL_Z - z) / (ARENA_WALL_Z * 2)) * height;
    context.clearRect(0, 0, width, height);
    context.fillStyle = "rgb(255 255 255 / 28%)";
    for (const block of ARENA_OBSTACLES) {
      context.fillRect(
        toX(block.centerX - block.halfWidth),
        toY(block.centerZ + block.halfDepth),
        (block.halfWidth / ARENA_WALL_X) * width,
        (block.halfDepth / ARENA_WALL_Z) * height
      );
    }
    const dot = (x: number, z: number, radius: number, color: string): void => {
      context.fillStyle = color;
      context.beginPath();
      context.arc(toX(x), toY(z), radius, 0, Math.PI * 2);
      context.fill();
    };
    for (const { kind, spot } of pickups) {
      const place = PICKUP_SPOTS[spot];
      if (place !== undefined) {
        dot(place.x, place.z, 3, PICKUP_COLORS[kind]);
      }
    }
    for (const { kind, x, z } of dots) {
      dot(
        x,
        z,
        kind === "self" ? 6 : 5,
        kind === "self" ? "#ffffff" : kind === "friend" ? "#57c7ff" : "#ff3d68"
      );
    }
  }

  /** Clears what a finished match leaves behind. */
  reset(): void {
    window.clearTimeout(this.#bannerTimer);
    this.#banner.dataset.visible = "false";
    this.#feed.replaceChildren();
    this.#feedback.textContent = "";
    this.#vignette.dataset.hurt = "false";
    this.setNotice("");
    this.setPhase("waiting_for_players", 1, "");
    this.setHealth(100, 0);
    this.setScores(0, 0);
    this.setBoosted(false);
    this.showScoreboard(false);
  }
}

export function describeGoal(mode: MatchMode, scoreToWin: number): string {
  return mode === "coop"
    ? `First to ${String(scoreToWin)} rounds`
    : `First to ${String(scoreToWin)} points`;
}
