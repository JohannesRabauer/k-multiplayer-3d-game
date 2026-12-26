import type { PickupKind, Weapon } from "@scooter-shooter/protocol";

const MUTE_STORAGE_KEY = "scooter-shooter.muted";
/** Sounds farther away than this are not played. */
const HEARING_DISTANCE = 26;

interface Tone {
  readonly type: OscillatorType;
  readonly from: number;
  readonly to: number;
  readonly seconds: number;
  readonly volume: number;
  readonly delay?: number;
}

/** Every sound is made on the spot, so there is nothing to download. */
export class SoundBoard {
  #context: AudioContext | undefined;
  #master: GainNode | undefined;
  #noise: AudioBuffer | undefined;
  #isMuted: boolean;

  constructor() {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(MUTE_STORAGE_KEY);
    } catch {
      // Storage is blocked; the setting then lasts for this visit.
    }
    this.#isMuted = stored === "true";
  }

  get isMuted(): boolean {
    return this.#isMuted;
  }

  toggleMute(): boolean {
    this.#isMuted = !this.#isMuted;
    if (this.#master !== undefined) {
      this.#master.gain.value = this.#isMuted ? 0 : 1;
    }
    try {
      window.localStorage.setItem(MUTE_STORAGE_KEY, String(this.#isMuted));
    } catch {
      // See above.
    }
    return this.#isMuted;
  }

  shot(weapon: Weapon, distance = 0): void {
    const loudness = 1 - distance / HEARING_DISTANCE;
    if (loudness <= 0) {
      return;
    }
    const volume = loudness * loudness;
    if (weapon === "shotgun") {
      this.#hiss(0.22, 0.3 * volume, 900);
      this.#tone({
        type: "square",
        from: 110,
        to: 35,
        seconds: 0.16,
        volume: 0.09 * volume
      });
    } else if (weapon === "blaster") {
      this.#tone({
        type: "sawtooth",
        from: 900,
        to: 260,
        seconds: 0.07,
        volume: 0.035 * volume
      });
    } else {
      this.#hiss(0.07, 0.14 * volume, 1_800);
      this.#tone({
        type: "square",
        from: 170,
        to: 55,
        seconds: 0.08,
        volume: 0.06 * volume
      });
    }
  }

  hit(): void {
    this.#tone({
      type: "triangle",
      from: 1_150,
      to: 850,
      seconds: 0.05,
      volume: 0.1
    });
  }

  hurt(): void {
    this.#tone({
      type: "sawtooth",
      from: 210,
      to: 90,
      seconds: 0.13,
      volume: 0.07
    });
  }

  elimination(): void {
    this.#melody([523, 659, 784], 0.07, 0.09);
  }

  defeated(): void {
    this.#melody([330, 262, 196], 0.12, 0.09);
  }

  pickup(kind: PickupKind): void {
    this.#melody(
      kind === "health"
        ? [523, 784]
        : kind === "shield"
          ? [392, 587]
          : [440, 554, 880],
      0.06,
      0.07
    );
  }

  reload(): void {
    this.#tone({
      type: "square",
      from: 380,
      to: 300,
      seconds: 0.03,
      volume: 0.03
    });
    this.#tone({
      type: "square",
      from: 520,
      to: 600,
      seconds: 0.03,
      volume: 0.03,
      delay: 0.12
    });
  }

  dash(): void {
    this.#hiss(0.16, 0.12, 2_600);
  }

  countdown(isGo: boolean): void {
    this.#tone({
      type: "triangle",
      from: isGo ? 880 : 440,
      to: isGo ? 880 : 440,
      seconds: isGo ? 0.35 : 0.12,
      volume: 0.12
    });
  }

  finish(hasWon: boolean): void {
    this.#melody(
      hasWon ? [523, 659, 784, 1_047] : [392, 349, 311, 262],
      0.15,
      0.1
    );
  }

  dispose(): void {
    void this.#context?.close();
    this.#context = undefined;
    this.#master = undefined;
  }

  #melody(notes: readonly number[], step: number, volume: number): void {
    notes.forEach((note, index) => {
      this.#tone({
        type: "triangle",
        from: note,
        to: note,
        seconds: step * 1.6,
        volume,
        delay: index * step
      });
    });
  }

  #open(): { context: AudioContext; output: GainNode } | undefined {
    if (this.#isMuted) {
      return undefined;
    }
    if (this.#context === undefined || this.#master === undefined) {
      this.#context = new AudioContext();
      this.#master = this.#context.createGain();
      this.#master.connect(this.#context.destination);
    }
    if (this.#context.state === "suspended") {
      void this.#context.resume();
    }
    return { context: this.#context, output: this.#master };
  }

  #tone(tone: Tone): void {
    const audio = this.#open();
    if (audio === undefined) {
      return;
    }
    const { context, output } = audio;
    const start = context.currentTime + (tone.delay ?? 0);
    const end = start + tone.seconds;
    const oscillator = context.createOscillator();
    oscillator.type = tone.type;
    oscillator.frequency.setValueAtTime(tone.from, start);
    oscillator.frequency.exponentialRampToValueAtTime(tone.to, end);
    const gain = context.createGain();
    gain.gain.setValueAtTime(tone.volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0005, end);
    oscillator.connect(gain).connect(output);
    oscillator.start(start);
    oscillator.stop(end);
  }

  #hiss(seconds: number, volume: number, frequency: number): void {
    const audio = this.#open();
    if (audio === undefined) {
      return;
    }
    const { context, output } = audio;
    if (this.#noise === undefined) {
      this.#noise = context.createBuffer(
        1,
        context.sampleRate / 2,
        context.sampleRate
      );
      const samples = this.#noise.getChannelData(0);
      for (let index = 0; index < samples.length; index += 1) {
        samples[index] = Math.random() * 2 - 1;
      }
    }
    const source = context.createBufferSource();
    source.buffer = this.#noise;
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = frequency;
    const gain = context.createGain();
    gain.gain.setValueAtTime(volume, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(
      0.0005,
      context.currentTime + seconds
    );
    source.connect(filter).connect(gain).connect(output);
    source.start();
    source.stop(context.currentTime + seconds);
  }
}
