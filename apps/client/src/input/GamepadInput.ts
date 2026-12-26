export interface GamepadActions {
  readonly onMove: (x: number, y: number) => void;
  readonly onAim: (x: number, y: number) => void;
  readonly onTrigger: (isHeld: boolean) => void;
  readonly onDash: () => void;
  readonly onReload: () => void;
  readonly onVehicle: () => void;
}

const DEAD_ZONE = 0.18;
const BUTTON = { dash: 0, reload: 2, vehicle: 3, bumper: 5, trigger: 7 };

/** Reads the first connected controller once per frame. */
export class GamepadInput {
  readonly #actions: GamepadActions;
  #isActive = false;
  #pressed = new Set<number>();

  constructor(actions: GamepadActions) {
    this.#actions = actions;
  }

  update(): void {
    const pad = navigator.getGamepads().find((candidate) => candidate !== null);
    if (pad === undefined) {
      return;
    }
    const stick = (index: number): readonly [number, number] => {
      const x = pad.axes[index] ?? 0;
      const y = -(pad.axes[index + 1] ?? 0);
      return Math.hypot(x, y) < DEAD_ZONE ? [0, 0] : [x, y];
    };
    const [moveX, moveY] = stick(0);
    const [aimX, aimY] = stick(2);
    const pressed = new Set(
      pad.buttons.flatMap((button, index) => (button.pressed ? [index] : []))
    );

    // Stay out of the way of the other controls until it is used.
    const isUsed =
      pressed.size > 0 || [moveX, moveY, aimX, aimY].some((axis) => axis !== 0);
    if (!isUsed && !this.#isActive) {
      return;
    }
    this.#isActive = isUsed;

    this.#actions.onMove(moveX, moveY);
    if (aimX !== 0 || aimY !== 0) {
      this.#actions.onAim(aimX, aimY);
    }
    const isFiring = pressed.has(BUTTON.trigger) || pressed.has(BUTTON.bumper);
    const wasFiring =
      this.#pressed.has(BUTTON.trigger) || this.#pressed.has(BUTTON.bumper);
    if (isFiring !== wasFiring) {
      this.#actions.onTrigger(isFiring);
    }
    for (const [button, action] of [
      [BUTTON.dash, this.#actions.onDash],
      [BUTTON.reload, this.#actions.onReload],
      [BUTTON.vehicle, this.#actions.onVehicle]
    ] as const) {
      if (pressed.has(button) && !this.#pressed.has(button)) {
        action();
      }
    }
    this.#pressed = pressed;
  }
}
