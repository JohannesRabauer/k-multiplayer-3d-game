import { DEFAULT_GAME_CONFIG } from "@scooter-shooter/game-config";

export interface WeaponStats {
  readonly damage: number;
  readonly fireIntervalMs: number;
  readonly pellets: number;
  readonly rangeMeters: number;
  /** Largest random deflection to either side, in radians. */
  readonly spreadRadians: number;
  /** Shots a pickup holds. The pistol reloads for ever instead. */
  readonly ammo: number;
}

const PISTOL = DEFAULT_GAME_CONFIG.pistol;

export const WEAPONS = {
  pistol: {
    ammo: PISTOL.magazineSize,
    damage: PISTOL.damage,
    fireIntervalMs: PISTOL.fireIntervalMs,
    pellets: 1,
    rangeMeters: PISTOL.rangeMeters,
    spreadRadians: 0
  },
  shotgun: {
    ammo: 10,
    damage: 14,
    fireIntervalMs: 750,
    pellets: 6,
    rangeMeters: 13,
    spreadRadians: 0.22
  },
  blaster: {
    ammo: 45,
    damage: 12,
    fireIntervalMs: 110,
    pellets: 1,
    rangeMeters: 28,
    spreadRadians: 0.05
  }
} as const satisfies Record<string, WeaponStats>;

export type WeaponName = keyof typeof WEAPONS;

/** A short burst of speed on foot, on a cooldown. */
export const DASH = {
  cooldownMs: 2_200,
  durationMs: 200,
  speedMultiplier: 3
} as const;
