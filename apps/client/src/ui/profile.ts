import type { BotDifficulty, MatchSettings } from "@scooter-shooter/match";
import { normalizeDisplayName } from "@scooter-shooter/protocol";

const NAME_KEY = "scooter-shooter.name";
const SETTINGS_KEY = "scooter-shooter.match";

const FIRST = ["Swift", "Brave", "Lucky", "Neon", "Sunny", "Turbo", "Cosmic"];
const SECOND = ["Fox", "Otter", "Falcon", "Panda", "Comet", "Tiger", "Gecko"];

const DEFAULT_SETTINGS: MatchSettings = {
  mode: "coop",
  bots: 3,
  difficulty: "normal"
};

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage is blocked; the choice then lasts for this visit.
  }
}

function pick(words: readonly string[]): string {
  return words[Math.floor(Math.random() * words.length)] ?? "";
}

/** The player's own name, or a friendly made-up one for the first visit. */
export function loadName(): string {
  const stored = normalizeDisplayName(read(NAME_KEY) ?? "");
  if (stored !== "") {
    return stored;
  }
  const name = `${pick(FIRST)} ${pick(SECOND)}`;
  write(NAME_KEY, name);
  return name;
}

export function saveName(name: string): void {
  write(NAME_KEY, normalizeDisplayName(name));
}

export function loadSettings(): MatchSettings {
  try {
    const stored = JSON.parse(read(SETTINGS_KEY) ?? "null") as unknown;
    if (typeof stored !== "object" || stored === null) {
      return DEFAULT_SETTINGS;
    }
    const { bots, difficulty, mode } = stored as Partial<
      Record<keyof MatchSettings, unknown>
    >;
    return {
      mode: mode === "battle" ? "battle" : "coop",
      bots: typeof bots === "number" ? bots : DEFAULT_SETTINGS.bots,
      difficulty: toDifficulty(difficulty)
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: MatchSettings): void {
  write(SETTINGS_KEY, JSON.stringify(settings));
}

export function toDifficulty(value: unknown): BotDifficulty {
  return value === "easy" || value === "hard" ? value : "normal";
}
