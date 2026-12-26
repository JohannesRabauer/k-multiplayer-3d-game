export type PickupName = "health" | "shield" | "speed" | "shotgun" | "blaster";

export interface PickupSpot {
  readonly x: number;
  readonly z: number;
  /** What can appear here; one is picked at random each time. */
  readonly kinds: readonly PickupName[];
  readonly respawnMs: number;
}

/** Mirrored left to right, so neither team has the better half. */
export const PICKUP_SPOTS: readonly PickupSpot[] = [
  { x: 0, z: 0, kinds: ["shotgun", "blaster"], respawnMs: 15_000 },
  { x: 0, z: 14, kinds: ["health"], respawnMs: 12_000 },
  { x: 0, z: -14, kinds: ["health"], respawnMs: 12_000 },
  { x: -8, z: 0, kinds: ["speed"], respawnMs: 18_000 },
  { x: 8, z: 0, kinds: ["speed"], respawnMs: 18_000 },
  { x: -14, z: 16.2, kinds: ["shotgun", "blaster"], respawnMs: 20_000 },
  { x: 14, z: 16.2, kinds: ["shotgun", "blaster"], respawnMs: 20_000 },
  { x: -14, z: -16.2, kinds: ["shield"], respawnMs: 20_000 },
  { x: 14, z: -16.2, kinds: ["shield"], respawnMs: 20_000 }
];

export const PICKUP_RADIUS = 1.3;
export const PICKUP_EFFECTS = {
  health: 50,
  shield: 50,
  speedDurationMs: 8_000,
  speedMultiplier: 1.4
} as const;
