import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import type { Weapon } from "@scooter-shooter/protocol";
import { DEFAULT_GAME_CONFIG } from "@scooter-shooter/game-config";
import { WEAPONS } from "@scooter-shooter/simulation";

import type { HeldWeapon } from "./HeldWeapon";

const PISTOL = DEFAULT_GAME_CONFIG.pistol;
const RECOIL_MS = 90;

export interface WeaponControllerOptions {
  readonly canFire: () => boolean;
  readonly onAmmoChanged: (state: {
    readonly weapon: Weapon;
    readonly ammo: number;
    readonly capacity: number;
    readonly isReloading: boolean;
  }) => void;
  readonly onReload: () => void;
  readonly onShot: (weapon: Weapon) => void;
}

/**
 * Turns a held trigger into shots at the pace of the current weapon. The
 * pistol has endless ammunition in magazines that this class counts; the host
 * counts the shots of picked-up weapons.
 */
export class WeaponController {
  readonly #held: HeldWeapon;
  readonly #observer: Observer<Scene>;
  readonly #options: WeaponControllerOptions;
  readonly #scene: Scene;
  #magazine: number = PISTOL.magazineSize;
  #specialAmmo = 0;
  #weapon: Weapon = "pistol";
  #isTriggerHeld = false;
  #lastShotAtMs = Number.NEGATIVE_INFINITY;
  #reloadedAtMs = 0;

  constructor(
    scene: Scene,
    held: HeldWeapon,
    options: WeaponControllerOptions
  ) {
    this.#scene = scene;
    this.#held = held;
    this.#options = options;
    this.#report();
    this.#observer = scene.onBeforeRenderObservable.add(() => {
      this.#update(performance.now());
    });
  }

  setTriggerHeld(isHeld: boolean): void {
    this.#isTriggerHeld = isHeld;
    if (isHeld) {
      this.#tryFire(performance.now());
    }
  }

  /** Takes over what the host says the player holds. */
  setWeapon(weapon: Weapon, ammo: number): void {
    if (weapon === this.#weapon && ammo === this.#specialAmmo) {
      return;
    }
    this.#weapon = weapon;
    this.#specialAmmo = ammo;
    this.#held.show(weapon);
    this.#report();
  }

  reload(): void {
    if (
      this.#weapon !== "pistol" ||
      this.#reloadedAtMs > 0 ||
      this.#magazine === PISTOL.magazineSize
    ) {
      return;
    }
    this.#reloadedAtMs = performance.now() + PISTOL.reloadDurationMs;
    this.#options.onReload();
    this.#report();
  }

  /** A fresh start after a respawn. */
  refill(): void {
    this.#magazine = PISTOL.magazineSize;
    this.#reloadedAtMs = 0;
    this.#report();
  }

  dispose(): void {
    this.#scene.onBeforeRenderObservable.remove(this.#observer);
  }

  #update(nowMs: number): void {
    this.#held.setRecoil(
      Math.max(0, 1 - (nowMs - this.#lastShotAtMs) / RECOIL_MS)
    );
    if (this.#reloadedAtMs > 0 && nowMs >= this.#reloadedAtMs) {
      this.refill();
    }
    if (this.#isTriggerHeld) {
      this.#tryFire(nowMs);
    }
  }

  #tryFire(nowMs: number): void {
    if (
      !this.#options.canFire() ||
      nowMs - this.#lastShotAtMs < WEAPONS[this.#weapon].fireIntervalMs
    ) {
      return;
    }
    if (this.#weapon === "pistol") {
      if (this.#reloadedAtMs > 0) {
        return;
      }
      if (this.#magazine === 0) {
        this.reload();
        return;
      }
      this.#magazine -= 1;
    }
    this.#lastShotAtMs = nowMs;
    this.#options.onShot(this.#weapon);
    this.#report();
    if (this.#weapon === "pistol" && this.#magazine === 0) {
      this.reload();
    }
  }

  #report(): void {
    const isPistol = this.#weapon === "pistol";
    this.#options.onAmmoChanged({
      weapon: this.#weapon,
      ammo: isPistol ? this.#magazine : this.#specialAmmo,
      capacity: WEAPONS[this.#weapon].ammo,
      isReloading: isPistol && this.#reloadedAtMs > 0
    });
  }
}
