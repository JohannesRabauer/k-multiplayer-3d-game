import type { Engine } from "@babylonjs/core/Engines/engine";
import type { Scene } from "@babylonjs/core/scene";

const SLOW_FPS = 38;
const SLOW_SECONDS = 4;
/** Loading is always slow and says nothing about the match. */
const SETTLING_MS = 8_000;
/** CSS pixels per drawn pixel once even the plain picture is too slow. */
const COARSE_SCALING = 1.6;

interface BrowserPerformance extends Performance {
  readonly memory?: {
    readonly usedJSHeapSize: number;
  };
}

export class PerformanceMonitor {
  readonly #engine: Engine;
  readonly #mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  readonly #output: HTMLOutputElement;
  readonly #scene: Scene;
  readonly #timer: number;
  readonly #onReducedEffects: (isReduced: boolean) => void;
  readonly #startedAtMs = performance.now();
  #slowSeconds = 0;
  #isReduced = false;
  #isCoarse = false;

  constructor(
    engine: Engine,
    scene: Scene,
    output: HTMLOutputElement,
    searchParameters: URLSearchParams,
    onReducedEffects: (isReduced: boolean) => void = () => undefined
  ) {
    this.#onReducedEffects = onReducedEffects;
    this.#engine = engine;
    this.#output = output;
    this.#scene = scene;

    const debugEnabled = searchParameters.get("debug") === "performance";
    const isLowQuality = searchParameters.get("quality") === "low";
    const reducedEffects = this.#mediaQuery.matches || isLowQuality;

    output.hidden = !debugEnabled;
    this.#applyReducedEffects(reducedEffects);
    if (isLowQuality) {
      this.#drawCoarsely();
    }
    this.#mediaQuery.addEventListener("change", this.#onPreferenceChanged);

    this.#timer = window.setInterval(() => {
      this.#reduceWhenSlow();
      this.#renderStats();
    }, 1_000);
    this.#renderStats();
  }

  dispose(): void {
    window.clearInterval(this.#timer);
    this.#mediaQuery.removeEventListener("change", this.#onPreferenceChanged);
  }

  readonly #onPreferenceChanged = (event: MediaQueryListEvent): void => {
    this.#applyReducedEffects(event.matches);
  };

  /**
   * A few slow seconds in a row turn the effects off for good, and a few more
   * lower the resolution.
   */
  #reduceWhenSlow(): void {
    if (
      this.#isCoarse ||
      document.hidden ||
      performance.now() - this.#startedAtMs < SETTLING_MS
    ) {
      return;
    }
    this.#slowSeconds =
      this.#engine.getFps() < SLOW_FPS ? this.#slowSeconds + 1 : 0;
    if (this.#slowSeconds < SLOW_SECONDS) {
      return;
    }
    this.#slowSeconds = 0;
    if (this.#isReduced) {
      this.#drawCoarsely();
    } else {
      this.#applyReducedEffects(true);
    }
  }

  #drawCoarsely(): void {
    this.#isCoarse = true;
    this.#engine.setHardwareScalingLevel(COARSE_SCALING);
  }

  #applyReducedEffects(enabled: boolean): void {
    this.#isReduced = enabled;
    document.documentElement.dataset.reducedEffects = String(enabled);
    this.#onReducedEffects(enabled);
    this.#scene.particlesEnabled = !enabled;
    this.#scene.postProcessesEnabled = !enabled;
    this.#scene.shadowsEnabled = !enabled;
  }

  #renderStats(): void {
    const browserPerformance = performance as BrowserPerformance;
    const heapMegabytes =
      browserPerformance.memory === undefined
        ? "n/a"
        : (browserPerformance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(0);

    this.#output.value = [
      `${this.#engine.getFps().toFixed(0)} FPS`,
      `${String(this.#scene.getActiveMeshes().length)} active meshes`,
      `${heapMegabytes} MB JS heap`
    ].join(" · ");
  }
}
